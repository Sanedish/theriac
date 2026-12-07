"""Alerts: security + health events, stored in SQLite, shown in the UI, e-mailed once a mail provider is configured.

Configure in strata.json (or Security › Alerts › Delivery):
    "alerts": {"from": "Theriac <alerts@yourdomain>", "to": ["you@..."],
               "smtp": {"host": "smtp.example.com", "port": 587, "security": "starttls", "user": "...", "password": "..."},
               "min_severity": "warning", "max_per_hour": 12, "digest": "daily", "digest_hour": 8}
Mail goes out over SMTP when smtp.host is set (any provider or a self-hosted server), otherwise through the Resend API
("resend_api_key": "re_..."). Without either everything still works - alerts are kept in the database and listed in
the Alerts view.
"webhooks": ["https://..."] also posts to Discord, Slack, ntfy (by host name) or any other URL as JSON; what each
one gets and how it looks is set per hook (hooks.py, Settings › Webhooks).
"""
import collections
import ipaddress
import json
import re
import smtplib
import ssl
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

import core
import hooks
import mailtpl
from core import CFG, connect, get_meta, log, rows_of, set_meta
from hooks import hook_kind

SEV = {"info": 0, "warning": 1, "critical": 2}
RESEND = "https://api.resend.com/emails"
CHANGE_CODES_PER_HOUR = 10  # e-mail-change codes for the whole instance; sign-in codes have a separate budget
SMTP_SECURITY = {"starttls": 587, "tls": 465, "none": 25}  # default port per mode


def provider(a=None):
    """'smtp', 'resend' or '' - which way e-mail leaves this server: the one chosen under Delivery ("provider"),
    or for older configs without a choice SMTP when a host is set, else Resend; '' while the chosen one lacks its setup."""
    a = CFG["alerts"] if a is None else a
    host = (a.get("smtp") or {}).get("host")
    want = a.get("provider") or ("smtp" if host else "resend")
    return ("smtp" if host else "") if want == "smtp" else ("resend" if a.get("resend_api_key") else "")


def mail_ready(a=None):
    """Sign-in codes and invitations can be sent: a provider and a sender address."""
    a = CFG["alerts"] if a is None else a
    return bool(provider(a) and a.get("from"))


def alert_sender(a=None):
    a = CFG["alerts"] if a is None else a
    if a.get("alert_from"):
        return a["alert_from"]
    address = parseaddr(a.get("from") or "")[1]
    return "corium@" + address.rsplit("@", 1)[1] if "@" in address else a.get("from", "")


def smtp_problem(smtp):
    """Why these SMTP settings must not be used, or "". Checked when they are saved and again on every send.
    Without TLS only a relay on this computer is allowed: the same transport carries sign-in codes, invitation
    and password-reset links, which anyone on the path to a relay elsewhere could read."""
    if (smtp.get("security") or "starttls") != "none":
        return ""
    if smtp.get("user"):
        return "SMTP: a password is never sent unencrypted; use STARTTLS or TLS"
    host = str(smtp.get("host") or "").strip().lower().strip("[]")
    try:
        local = host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        local = False
    return "" if local else ("SMTP without TLS only goes to a relay on this computer (localhost, 127.0.0.1 or ::1); "
                             "use STARTTLS or TLS for %s" % (host or "another server"))


def send_smtp(smtp, sender, recipients, subject, text, body_html):
    msg = EmailMessage()  # its default policy refuses line breaks in headers
    msg["From"], msg["To"], msg["Subject"] = sender, ", ".join(recipients), subject
    msg["Date"], msg["Message-ID"] = formatdate(localtime=True), make_msgid(domain=sender.rpartition("@")[2].strip("> "))
    msg.set_content(text)
    msg.add_alternative(body_html, subtype="html")
    mode = smtp.get("security") if smtp.get("security") in SMTP_SECURITY else "starttls"
    host, port = smtp["host"], int(smtp.get("port") or SMTP_SECURITY[mode])
    problem = smtp_problem(dict(smtp, security=mode))
    if problem:
        raise RuntimeError(problem)
    ctx = ssl.create_default_context()
    try:
        with (smtplib.SMTP_SSL(host, port, timeout=20, context=ctx) if mode == "tls" else smtplib.SMTP(host, port, timeout=20)) as c:
            if mode == "starttls":
                c.starttls(context=ctx)
            if smtp.get("user"):
                c.login(smtp["user"], smtp.get("password") or "")
            c.send_message(msg)
    except (smtplib.SMTPException, OSError) as e:
        raise RuntimeError("SMTP %s:%s: %s" % (host, port, e))


class Alerts(threading.Thread):
    daemon = True

    def __init__(self, metrics, probes, live):
        super().__init__(name="alerts")
        self.metrics, self.probes, self.live = metrics, probes, live
        self.lock = threading.Lock()
        import auth  # auth imports this module
        self.login_fails = auth.Limiter(limit=1 << 30, window=600)  # counted, never blocking; bounded like the limiter
        self.client_key = auth.client_key
        self.state = {}  # last known up/down per component
        self.sent = collections.deque()        # alerts, digests, invites, tests: max_per_hour
        self.sent_codes = collections.deque()  # sign-in codes: their own budget, so a burst of alerts (which
        self.mail_lock = threading.Lock()      # visitors can provoke) never locks anyone out
        self.sent_changes = collections.deque()  # e-mail-change codes: any account can ask for them, so they must
                                                 # not use up the budget every sign-in depends on

    # -- raising
    def raise_(self, kind, severity, title, detail="", key=None, coalesce_minutes=30):
        # titles become e-mail subjects and ntfy headers, and some quote visitor input (a gate user name)
        title = re.sub(r"[\x00-\x1f\x7f]+", " ", str(title)).strip()
        key = key or "%s:%s" % (kind, title)
        db = connect()
        try:
            with db:
                row = db.execute("SELECT id FROM alert WHERE key=? AND ts > ? ORDER BY id DESC LIMIT 1",
                                 [key, time.time() - coalesce_minutes * 60]).fetchone()
                if row:
                    return None
                cur = db.execute("INSERT INTO alert(ts,kind,severity,title,detail,key) VALUES(?,?,?,?,?,?)",
                                 [time.time(), kind, severity, title[:200], detail[:2000], key[:200]])
                return cur.lastrowid
        finally:
            db.close()

    hook = raise_  # signature used by rules.ALERT_HOOK

    def login_failed(self, ip, user):
        n = self.login_fails.fail(ip)
        if n in (5, 20, 100):
            self.raise_("login", "warning" if n < 20 else "critical", "%d failed logins from %s" % (n, ip),
                        "Last attempted user name: %r. Blacklisting after 8 failures in 15 minutes." % user[:40],
                        "loginfail:%s:%d" % (self.client_key(ip), n))

    def account_login_failed(self, user, n, spacing):
        """Failures for one user name across every address: the per-address alert above never fires for guesses
        spread over many addresses."""
        self.raise_("login", "critical" if n >= 50 else "warning", "%d failed sign-ins for %s" % (n, user[:40]),
                    "Wrong passwords for this user name within 15 minutes, from any address. Further attempts for it "
                    "are slowed to one every %d seconds; a browser trusted for the owner's 2FA is not slowed." % spacing,
                    "acctfail:%s:%d" % (user.lower()[:60], n))

    def login_ok(self, ip, user):
        db = connect()
        try:
            seen = db.execute("SELECT 1 FROM audit WHERE action='login' AND ok=1 AND ip=? AND ts < ? LIMIT 1",
                              [ip, time.time() - 5]).fetchone()
        finally:
            db.close()
        if not seen:
            self.raise_("login", "info", "New sign-in from %s" % ip, "User %s signed in from an unknown address!" % user,
                        "newip:%s" % ip, coalesce_minutes=24 * 60)

    # -- periodic checks
    def transition(self, comp, up, title_down, title_up, detail="", severity="critical"):
        prev = self.state.get(comp)
        self.state[comp] = up
        if prev is None or prev == up:
            return
        if up:
            self.raise_("health", "info", title_up, detail, "%s:up:%d" % (comp, time.time() // 60), 0)
        else:
            self.raise_("health", severity, title_down, detail, "%s:down:%d" % (comp, time.time() // 60), 0)

    def checks(self):
        snap = self.metrics.snapshot()
        c, t = snap["caddy"], snap["tunnel"]
        self.transition("caddy", bool(c.get("up")), "Caddy is not responding", "Caddy is back", c.get("error", ""))
        self.transition("tunnel", bool(t.get("up")) and (t.get("ha") or 0) > 0, "Cloudflare tunnel is down",
                        "Cloudflare tunnel is back", t.get("error", ""))
        if t.get("up") and 0 < (t.get("ha") or 0) < 4:
            self.raise_("health", "warning", "Tunnel degraded: %d of 4 edge connections" % t["ha"], "", "tunnel-degraded", 60)
        p = self.probes.snapshot()
        for s in p["storage"][:-1] if len(p["storage"]) > 1 else p["storage"]:
            self.transition("store:" + s["path"], bool(s["ok"]), "Storage offline: %s" % s["path"],
                            "Storage back online: %s" % s["path"], s.get("error", ""))
            if s.get("total") and s["free"] / s["total"] < 0.08:
                self.raise_("health", "warning", "Low disk space on %s" % s["path"], "%.1f %% free (%d GB)" % (
                    s["free"] / s["total"] * 100, s["free"] // 2 ** 30), "lowdisk:" + s["path"], 12 * 60)
        for o in p["origins"]:
            if o.get("ok") is not None:
                self.transition("origin:" + o["hostname"], bool(o["ok"]), "Service down: %s" % o["hostname"],
                                "Service back: %s" % o["hostname"], o.get("error", ""), "warning")
        w = self.live.window(300)  # err_pct leaves probes, blacklisted and suspect clients out
        if w["clean"] >= 50 and w["err_pct"] > 30:
            self.raise_("traffic", "warning", "High error rate: %.0f %% of requests failed in 5 minutes" % w["err_pct"],
                        "%d requests in the last 5 minutes (plus %d from scanners and other suspicious clients, not "
                        "counted). Check the Security and Requests views." % (w["clean"], w["sus"]), "errspike", 60)

    # -- delivery
    def configured(self):
        a = CFG["alerts"]
        return bool(mail_ready(a) and a.get("to"))

    def send(self, subject, text, body_html, kind="mail"):
        a = CFG["alerts"]
        return self.send_to(a["to"], subject, text, body_html, kind=kind)

    def send_to(self, recipients, subject, text, body_html, kind="mail"):
        a = CFG["alerts"]
        now = time.time()
        q, limit = ((self.sent_codes, max(30, int(a.get("max_per_hour") or 12))) if kind == "code"
                    else (self.sent_changes, CHANGE_CODES_PER_HOUR) if kind == "email-change"
                    else (self.sent, int(a.get("max_per_hour") or 12)))
        with self.mail_lock:  # counted before sending: parallel requests cannot all slip under the limit
            while q and q[0] < now - 3600:
                q.popleft()
            if len(q) >= limit:
                raise RuntimeError("hourly e-mail limit reached")
            q.append(now)
        sender = alert_sender(a) if kind == "alert" else a["from"]
        if provider(a) == "smtp":
            send_smtp(a["smtp"], sender, list(recipients or []), subject, text, body_html)
            return
        req = urllib.request.Request(RESEND, method="POST", data=json.dumps({
            "from": sender, "to": list(recipients or []), "subject": subject, "text": text, "html": body_html}).encode(),
            headers={"Authorization": "Bearer " + a["resend_api_key"], "Content-Type": "application/json",
                     "User-Agent": "Theriac/1"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                r.read()
        except urllib.error.HTTPError as e:
            raise RuntimeError("Resend %s: %s" % (e.code, e.read()[:200].decode("utf-8", "replace")))

    def hooks(self):
        return [u for u in CFG["alerts"].get("webhooks") or [] if u]

    def notify(self, subject, text, body_html, severity="warning", event=None):
        """E-mail and every webhook; one channel failing doesn't stop the others. Raises only if all of them fail.
        `event` ("test", {"requested_by": ...}) lets each hook render its own message. Without an event the hooks
        get nothing: hooks.render is the one path that escapes text for each service and filters it for public
        hooks, and alerts reach hooks through automation.deliver, not here."""
        errors, sent = [], 0
        for url in self.hooks() if event and event[0] == "test" else ():
            try:
                hooks.deliver_test(url, event[1].get("requested_by") or "owner")
                sent += 1
            except Exception as e:
                errors.append("%s: %s" % (urllib.parse.urlsplit(url).hostname, e))
        if self.configured():
            try:
                self.send(subject, text, body_html)
                sent += 1
            except Exception as e:
                errors.append("e-mail: %s" % e)
        for e in errors:
            log("alert delivery failed: %s" % e)
        if errors and not sent:
            raise RuntimeError("; ".join(errors))
        return sent

    def deliver(self):
        import automation
        automation.deliver(self)

    def digest(self):
        a = CFG["alerts"]
        if not (self.configured() or self.hooks()) or a.get("digest") not in ("daily", "weekly"):
            return
        lt = time.localtime()
        if lt.tm_hour != int(a.get("digest_hour", 8)) or (a["digest"] == "weekly" and lt.tm_wday != 0):
            return
        db = connect()
        try:
            last = get_meta(db, "digest_sent", 0) or 0
            if time.time() - last < 20 * 3600:
                return
            span = 7 * 86400 if a["digest"] == "weekly" else 86400
            st = core.q_stats({"range": "7d" if span > 86400 else "24h"})
            t = st["totals"]
            al = db.execute("SELECT severity, count(*) FROM alert WHERE ts > ? GROUP BY severity", [time.time() - span]).fetchall()
            bans = db.execute("SELECT count(*) FROM blacklist WHERE created > ?", [time.time() - span]).fetchone()[0]
            with db:
                set_meta(db, "digest_sent", time.time())
        finally:
            db.close()
        n = lambda v: "{:,}".format(int(v or 0))
        alerts_ = ", ".join("%d %s" % (c, s) for s, c in al) or "none"
        figures = {"requests": n(t["reqs"]), "data_served": "%.2f GB" % ((t["bytes"] or 0) / 2 ** 30), "visitors": n(t["uniq"]),
                   "errors_4xx": n(t["e4"]), "errors_5xx": n(t["e5"]), "probes": n(t["scans"]), "suspicious": n(t["sus"]),
                   "suspicious_ips": n(t["sus_ips"]), "bans": n(bans), "alerts": alerts_}
        lines = [("Requests", figures["requests"]), ("Data served", figures["data_served"]), ("Visitors", figures["visitors"]),
                 ("Errors", "%s 4xx, %s 5xx" % (figures["errors_4xx"], figures["errors_5xx"])), ("Probe requests", figures["probes"]),
                 ("Suspicious requests (not in the error counts)", "%s from %s addresses" % (figures["suspicious"], figures["suspicious_ips"])),
                 ("New blacklist entries", figures["bans"]), ("Alerts", alerts_)]
        weekly = span > 86400
        if self.configured():
            try:
                m = mailtpl.build("digest", dict(figures, period="Weekly" if weekly else "Daily", span="week" if weekly else "day",
                                                 **mailtpl.stats_vars(lines)))
                self.send(m["subject"], m["text"], m["html"])
            except Exception as e:
                log("digest failed: %s" % e)
        for url in self.hooks():  # each hook its own figures (public: the public page's) and look
            try:
                hooks.deliver_digest(url, weekly)
            except Exception as e:
                log("digest to %s failed: %s" % (urllib.parse.urlsplit(url).hostname, e))

    def tick(self):
        # One broken health probe or digest must not prevent independent delivery work.
        for name in ("checks", "deliver", "digest"):
            try:
                getattr(self, name)()
            except Exception:
                log("alerts %s error:\n" % name + traceback.format_exc())

    def run(self):
        time.sleep(30)
        while True:
            self.tick()
            time.sleep(30)


def q_alerts(q):
    db = connect()
    try:
        rows = rows_of(db.execute("SELECT * FROM alert ORDER BY id DESC LIMIT ?", [max(10, min(500, int(q.get("limit", 200))))]))
        open_ = db.execute("SELECT severity, count(*) FROM alert WHERE ack=0 GROUP BY severity").fetchall()
    finally:
        db.close()
    a = CFG["alerts"]
    smtp = a.get("smtp") or {}
    return {"alerts": rows, "open": dict(open_), "config": {
        "configured": bool(mail_ready(a) and a.get("to")), "provider": provider(a), "choice": a.get("provider") or "",
        "key_set": bool(a.get("resend_api_key")), "from": a.get("from", ""), "alert_from": a.get("alert_from", ""),
        "default_alert_from": alert_sender(dict(a, alert_from="")), "to": a.get("to", []),
        "smtp": {"host": smtp.get("host", ""), "port": smtp.get("port") or "", "security": smtp.get("security") or "starttls",
                 "user": smtp.get("user", ""), "password_set": bool(smtp.get("password"))},
        "min_severity": a.get("min_severity"), "digest": a.get("digest"), "digest_hour": a.get("digest_hour"),
        "max_per_hour": a.get("max_per_hour"), "max_per_alert_per_hour": a.get("max_per_alert_per_hour", 1),
        "mail_silenced": a.get("mail_silenced", False), "silenced_alerts": a.get("silenced_alerts", []),
        # the URLs carry their own secret (Discord, Slack): only host and format leave the server
        "webhooks": [{"host": urllib.parse.urlsplit(u).hostname, "kind": hook_kind(u)} for u in a.get("webhooks") or []]}}


def ack(ids):
    db = connect()
    try:
        with db:
            if ids == "all":
                db.execute("UPDATE alert SET ack=1 WHERE ack=0")
            else:
                db.executemany("UPDATE alert SET ack=1 WHERE id=?", [(int(i),) for i in ids])
    finally:
        db.close()
    return {"ok": True}

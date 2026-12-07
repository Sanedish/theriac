"""Regressions for the 22 November 2026 source review (report: sessions, revocation, pending sign-ins, activity).

1. A backup restore can't bring back a session, e-mailed code or invite: new backups leave them out, a restore of an
   older one empties them.
2. A sign-out is only reported once the database has it; until then the cache refuses the session, and a cache fill
   that read its row before a revocation can't publish it after.
3. A pending 2FA sign-in started before a revocation or a password change can't finish afterwards.
4. Writing one's own dashboard activity needs account.self, not audit.read.

Later audit findings on the same ground (their ids name the test classes' docstrings):
- reading one's own activity matches the account exactly (audit-like-idor);
- sign-in guessing is budgeted per IPv6 /64 and per user name, with bounded memory and hashing (login-bruteforce-ip-only);
- the password re-check before an e-mail change is budgeted, and e-mail-change codes have their own (email-begin-unthrottled);
- replacing the owner's authenticator app needs the current one (2fa-enable-no-reauth);
- sessions end their lifetime after sign-in however much they are used, and a revocation ends trusted browsers
  (session-no-absolute-lifetime).

Runs on its own or through run_all.py; all files and the database live in a throwaway home.
"""
import io
import os
import pathlib
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from unittest import mock

HOME = tempfile.TemporaryDirectory(prefix="strata-revoke-")
os.environ["STRATA_HOME"] = HOME.name
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import accounts  # noqa: E402
import auth  # noqa: E402
import backup  # noqa: E402
import core  # noqa: E402
import files  # noqa: E402
import strata  # noqa: E402

core.init_db()


def add_account(user, password_hash="h1", role="employee"):
    db = core.connect()
    with db:
        db.execute("INSERT OR REPLACE INTO account(user, email, password_hash, role, created, updated) "
                   "VALUES(?, ?, ?, ?, ?, ?)", (user, user + "@example.test", password_hash, role, time.time(), time.time()))
    db.close()


def rows(table, user=None):
    db = core.connect()
    try:
        if user is None:
            return db.execute("SELECT COUNT(*) FROM %s" % table).fetchone()[0]
        return db.execute("SELECT COUNT(*) FROM %s WHERE user=? COLLATE NOCASE" % table, [user]).fetchone()[0]
    finally:
        db.close()


def seed_auth_state(user):
    db = core.connect()
    with db:
        db.execute("INSERT OR REPLACE INTO session VALUES(?,?,?,?,?,?)",
                   ["h-" + user, user, time.time() + 3600, "127.0.0.1", time.time(), 3600])
        db.execute("INSERT OR REPLACE INTO account_code VALUES(?,?,?,?,?,?)",
                   [user, user + "@example.test", "digest", time.time() + 60, 0, "login"])
        db.execute("INSERT OR REPLACE INTO account_invite(token_hash, user, email, expires, created_by) "
                   "VALUES(?,?,?,?,?)", ["inv-" + user, user, user + "@example.test", time.time() + 3600, "root"])
    db.close()


class FailingDB:
    """A connection whose writes fail (reads work): the session store's DELETE can't reach the database."""

    def __init__(self, real):
        self.real = real

    def execute(self, sql, *a):
        if sql.lstrip().upper().startswith(("DELETE", "INSERT", "UPDATE")):
            raise sqlite3.OperationalError("database is locked")
        return self.real.execute(sql, *a)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def close(self):
        self.real.close()


class BackupTests(unittest.TestCase):
    def test_new_backup_leaves_out_sign_in_state(self):
        add_account("bk1")
        seed_auth_state("bk1")
        buf = io.BytesIO()
        backup.write(buf)
        with zipfile.ZipFile(buf) as z, tempfile.TemporaryDirectory() as d:
            z.extract("strata.db", d)
            snap = sqlite3.connect(os.path.join(d, "strata.db"))
            try:
                for t in backup.AUTH_STATE:
                    self.assertEqual(snap.execute("SELECT COUNT(*) FROM %s" % t).fetchone()[0], 0, t)
                self.assertEqual(snap.execute("SELECT COUNT(*) FROM account WHERE user='bk1'").fetchone()[0], 1)
            finally:
                snap.close()

    def test_restore_of_an_older_backup_brings_back_no_session(self):
        add_account("bk2")
        seed_auth_state("bk2")
        # an older backup: a raw snapshot that still carries the session, the code and the invite
        fd, snap = tempfile.mkstemp(suffix=".db", dir=HOME.name)
        os.close(fd)
        src, dst = core.connect(), sqlite3.connect(snap)
        src.backup(dst)
        dst.close()
        src.close()
        zpath = os.path.join(HOME.name, "old-backup.zip")
        with zipfile.ZipFile(zpath, "w") as z:
            z.write(snap, "strata.db")
            z.writestr("strata.json", "{}")
        os.remove(snap)
        # since the backup: signed out, code used, invite withdrawn
        db = core.connect()
        with db:
            for t in backup.AUTH_STATE:
                db.execute("DELETE FROM %s" % t)
        db.close()
        backup.restore(zpath)
        for t in backup.AUTH_STATE:
            self.assertEqual(rows(t, "bk2"), 0, t)
        self.assertIsNotNone(accounts.get("bk2"))


class RevocationTests(unittest.TestCase):
    def setUp(self):
        self.s = strata.DBSessions(1)

    def test_failed_sign_out_is_reported_and_the_session_stays_refused(self):
        add_account("rv1")
        tok = self.s.create("rv1", "127.0.0.1")
        real = core.connect
        with mock.patch.object(core, "connect", lambda: FailingDB(real())):
            with self.assertRaises(files.FileError) as cm:
                self.s.drop(tok)
        self.assertEqual(cm.exception.code, 503)
        self.assertEqual(rows("session", "rv1"), 1)  # the database still has it...
        self.assertIsNone(self.s.get(tok))           # ...but a cache miss doesn't load it back
        self.assertIsNone(self.s.check(tok))
        self.s.drop(tok)                             # a retry that reaches the database
        self.assertEqual(rows("session", "rv1"), 0)

    def test_failed_drop_user_is_reported_and_refuses_older_sessions_only(self):
        add_account("rv2")
        tok = self.s.create("rv2", "127.0.0.1")
        real = core.connect
        with mock.patch.object(core, "connect", lambda: FailingDB(real())):
            with self.assertRaises(files.FileError):
                self.s.drop_user("RV2")
        self.assertIsNone(self.s.get(tok))
        time.sleep(0.01)
        newer = self.s.create("rv2", "127.0.0.1")  # signing in again afterwards works
        with self.s.lock:
            self.s.by_hash.clear()                 # e.g. a restart of the cache: both come from SQLite
        self.assertIsNone(self.s.get(tok))
        self.assertIsNotNone(self.s.get(newer))
        self.s.drop_user("rv2")
        self.assertEqual(rows("session", "rv2"), 0)

    def test_a_fill_that_read_before_a_revocation_does_not_publish_after(self):
        add_account("rv3")
        tok = self.s.create("rv3", "127.0.0.1")
        with self.s.lock:
            self.s.by_hash.clear()  # the next get() is a cache miss that reads SQLite
        read, go = threading.Event(), threading.Event()
        real = core.connect

        class SlowRead:
            def __init__(self):
                self.db = real()

            def execute(self, sql, *a):
                cur = self.db.execute(sql, *a)
                if sql.startswith("SELECT user, exp"):
                    row = cur.fetchone()
                    read.set()
                    go.wait(5)  # the revocation is attempted now, between the read and the publish

                    class One:
                        def fetchone(self):
                            return row
                    return One()
                return cur

            def close(self):
                self.db.close()

        got = {}
        with mock.patch.object(core, "connect", SlowRead):
            t = threading.Thread(target=lambda: got.setdefault("s", self.s.get(tok)))
            t.start()
            read.wait(5)
        revoker = threading.Thread(target=lambda: self.s.drop_user("rv3"))
        revoker.start()
        time.sleep(0.2)
        self.assertTrue(revoker.is_alive(), "the revocation waits for the fill in progress")
        go.set()
        t.join(5)
        revoker.join(5)
        self.assertIsNone(self.s.get(tok))
        self.assertIsNone(self.s.check(tok))
        self.assertEqual(rows("session", "rv3"), 0)


class PendingLoginTests(unittest.TestCase):
    def pend(self, user):
        tok = strata.App.pending.create(user, "127.0.0.1", ttl=600, step="app", ff=strata.first_factor(user))
        return strata.App.pending.get(tok)

    def test_revocation_ends_a_pending_login_and_its_codes(self):
        add_account("pd1")
        seed_auth_state("pd1")
        p = self.pend("pd1")
        self.assertTrue(strata.pending_current(p))
        strata.revoke_user("pd1")
        self.assertFalse(strata.pending_current(p))
        self.assertEqual(rows("account_code", "pd1"), 0)
        self.assertEqual(rows("session", "pd1"), 0)
        self.assertTrue(strata.pending_current(self.pend("pd1")), "a sign-in started afterwards is fine")

    def test_password_change_ends_a_pending_login(self):
        add_account("pd2", "old-hash")
        p = self.pend("pd2")
        add_account("pd2", "new-hash")  # changed elsewhere (another process, a reset link)
        self.assertFalse(strata.pending_current(p))

    def test_pending_login_without_binding_is_refused(self):
        add_account("pd3")
        tok = strata.App.pending.create("pd3", "127.0.0.1", ttl=600, step="app")
        self.assertFalse(strata.pending_current(strata.App.pending.get(tok)))


class ActivityTests(unittest.TestCase):
    def test_activity_events_need_only_the_own_account(self):
        self.assertEqual(strata.route_cap("/api/audit/events", "POST", {}, {"events": []}), "account.self")
        self.assertEqual(strata.route_cap("/api/audit/other", "GET", {}, {}), "audit.read")
        self.assertEqual(strata.route_cap("/api/logs", "GET", {"source": "activity"}, {}), "audit.read")

    def test_own_activity_is_an_exact_match(self):
        """audit-like-idor: 'My activity' was a substring search, so 'dan' read 'daniel', 'gate:dan' and failed
        sign-ins typed as 'xdanx'."""
        for u in ("dan", "DAN", "daniel", "gate:dan", "xdanx"):
            core.audit("203.0.113.5", u, "login", "/", note="activity-scope")
        h = strata.Handler.__new__(strata.Handler)
        with mock.patch.object(accounts, "has", return_value=False):
            got = h.account_activity("dan", {"user": "", "action": "login", "limit": "500"})["rows"]
        self.assertEqual(sorted(r["user"] for r in got if r["note"] == "activity-scope"), ["DAN", "dan"])
        with mock.patch.object(accounts, "has", return_value=True):  # audit.read keeps the substring search
            got = h.account_activity("root", {"user": "dan", "limit": "500"})["rows"]
        self.assertEqual(len([r for r in got if r["note"] == "activity-scope"]), 5)


class SignInBudgetTests(unittest.TestCase):
    """login-bruteforce-ip-only: guessing budgets per IPv6 /64 and per user name, bounded memory, bounded hashing."""

    def test_ipv6_addresses_share_their_64(self):
        lim = auth.Limiter(limit=8, window=900)
        for i in range(8):
            lim.fail("2001:db8:1:2::%x" % (i + 1))
        self.assertTrue(lim.blocked("2001:db8:1:2:ffff::9"))
        self.assertFalse(lim.blocked("2001:db8:1:3::1"))
        lim.fail("::ffff:203.0.113.7")
        self.assertEqual(lim.recent("203.0.113.7"), 1)

    def test_limiter_memory_is_bounded(self):
        lim = auth.Limiter(limit=8, window=0.01, max_keys=50)
        for i in range(40):
            lim.fail("198.51.100.%d" % i)
        time.sleep(0.03)
        for i in range(40):
            lim.blocked("203.0.113.%d" % i)  # lookups of clients that never failed leave nothing behind
        self.assertFalse(lim.blocked("198.51.100.1"))
        self.assertLessEqual(len(lim.fails), 39)
        lim = auth.Limiter(limit=8, window=900, max_keys=50)
        for i in range(500):
            lim.fail("10.%d.%d.1" % (i // 250, i % 250))
        self.assertLessEqual(len(lim.fails), 50)

    def test_throttle_slows_but_never_locks(self):
        t = auth.Throttle(limit=3, window=900, spacing=0.2)
        for _ in range(3):
            self.assertTrue(t.allow("owner"))
            t.fail("owner")
        self.assertTrue(t.allow("owner"))   # one attempt per spacing past the budget...
        self.assertFalse(t.allow("owner"))  # ...and not two at once
        time.sleep(0.25)
        self.assertTrue(t.allow("owner"))

    def test_hashing_is_bounded(self):
        stored = auth.hash_password("pw")
        with mock.patch.object(auth, "HASH_SLOTS", threading.BoundedSemaphore(1)) as slots:
            slots.acquire()
            with self.assertRaises(auth.Busy):
                auth.verify_password("pw", stored, wait=0.05)
            self.assertFalse(auth.cors_password_ok(stored, "pw"))  # busy counts as a failed key, not a 500
            slots.release()
            self.assertTrue(auth.verify_password("pw", stored))

    def login(self, user, ip, cookie=""):
        h = strata.Handler.__new__(strata.Handler)
        h.client_ip = lambda: ip
        h.headers = {"Cookie": cookie}
        h.body_form = lambda n: {"user": user, "password": "wrong password"}
        h.redirect = lambda dest, cookies=(): dest
        return h.login()

    def test_guesses_from_many_addresses_slow_down_per_account(self):
        add_account("bf1", auth.hash_password("right password"))
        al = mock.Mock()
        with mock.patch.object(strata.App, "accounts_limiter", auth.Throttle(limit=3, window=900, spacing=60)), \
                mock.patch.object(strata.App, "limiter", auth.Limiter()), mock.patch.object(strata.App, "alerts", al), \
                mock.patch.object(strata.time, "sleep"):
            got = [self.login("bf1", "203.0.113.%d" % i) for i in range(5)]
            self.assertEqual(got, ["/login?e=1"] * 4 + ["/login?e=slow"])
            al.account_login_failed.assert_called_once_with("bf1", 3, 60)
            with mock.patch.object(auth, "verify_password") as vp:
                self.assertEqual(self.login("BF1", "198.51.100.1"), "/login?e=slow")
                vp.assert_not_called()  # no hashing for a slowed name
            key = strata.CFG["auth"].setdefault("cookie_secret", "test-secret")
            trust = auth.trust_token(key, "bf1", strata.trust_bind(accounts.get("bf1")))
            self.assertEqual(self.login("bf1", "198.51.100.2", "%s=%s" % (auth.TRUST_COOKIE, trust)), "/login?e=1",
                             "a trusted browser of the account is not slowed")


class EmailChangeTests(unittest.TestCase):
    """email-begin-unthrottled: the password re-check before an e-mail change is budgeted like a sign-in, and
    e-mail-change codes neither use up the sign-in code budget nor go out more than once a minute per account."""

    def test_password_recheck_is_budgeted_per_address_and_account(self):
        add_account("ec1", auth.hash_password("right password"))
        h = strata.Handler.__new__(strata.Handler)
        h.mail_base = lambda: {}
        with mock.patch.object(strata.App, "accounts_limiter", auth.Throttle(limit=3, window=900, spacing=60)), \
                mock.patch.object(strata.App, "limiter", auth.Limiter()), \
                mock.patch.object(accounts, "send_code") as send:
            codes = []
            for i in range(5):  # a stolen session rotating addresses
                try:
                    h.post_routes("ec1", "203.0.113.%d" % i, "/api/account/email/begin",
                                  {"email": "x@example.test", "current": "guess %d" % i})
                except files.FileError as e:
                    codes.append(e.code)
            self.assertEqual(codes, [400, 400, 400, 400, 429])
            for _ in range(8):
                strata.App.limiter.fail("198.51.100.9")
            with self.assertRaises(files.FileError) as cm:  # and the address budget holds on its own
                h.post_routes("ec2", "198.51.100.9", "/api/password", {"current": "x", "new": "y" * 12})
            self.assertEqual(cm.exception.code, 429)
            send.assert_not_called()

    def test_change_codes_leave_the_sign_in_budget_alone(self):
        add_account("ec3")
        a = strata.alerts.Alerts(None, None, None)
        cfg = {"max_per_hour": 2, "smtp": {}, "from": "s@example.com", "provider": "smtp"}
        with mock.patch.dict(core.CFG, {"alerts": cfg}), mock.patch.object(strata.alerts, "mail_ready", return_value=True), \
                mock.patch.object(strata.alerts, "provider", return_value="smtp"), \
                mock.patch.object(strata.alerts, "send_smtp"), mock.patch.object(core, "audit_event"):
            accounts.send_code("ec3", "a@example.test", a, purpose="email-change")
            with self.assertRaises(ValueError):  # a second one within the minute
                accounts.send_code("ec3", "b@example.test", a, purpose="email-change")
            for i in range(strata.alerts.CHANGE_CODES_PER_HOUR - 1):
                accounts.send_code("ec-other%d" % i, "c@example.test", a, purpose="email-change")
            with self.assertRaises(RuntimeError):
                accounts.send_code("ec-more", "d@example.test", a, purpose="email-change")
            accounts.send_code("ec3", "ec3@example.test", a, purpose="login")  # sign-in codes still go out
        self.assertEqual(len(a.sent_codes), 1)



class TwoFactorReplaceTests(unittest.TestCase):
    """2fa-enable-no-reauth: replacing the owner's authenticator app needs a code from the current one (or a
    recovery code), like turning it off; setting one up for the first time needs only the new app's code."""

    def enable(self, current=None):
        secret = auth.totp_secret()
        strata.App.enrol["owner2fa"] = (secret, time.time() + 600)
        h = strata.Handler.__new__(strata.Handler)
        b = {"code": auth._totp(secret, int(time.time() // 30))}
        if current is not None:
            b["current"] = current
        return secret, h.post_routes("owner2fa", "192.0.2.1", "/api/2fa/enable", b)

    def test_replacing_the_app_needs_the_old_factor(self):
        add_account("owner2fa", role="root")
        old = auth.totp_secret()
        _, rec = auth.recovery_codes(1)
        with mock.patch.dict(strata.CFG["auth"], {"totp_secret": old, "totp_last": 0, "recovery": rec}),                 mock.patch.object(strata.App, "limiter", auth.Limiter()), mock.patch.object(core, "save_config"):
            with self.assertRaises(files.FileError) as cm:
                self.enable()
            self.assertEqual(cm.exception.code, 400)
            with self.assertRaises(files.FileError):
                self.enable("000000" if auth._totp(old, int(time.time() // 30)) != "000000" else "111111")
            self.assertEqual(strata.CFG["auth"]["totp_secret"], old)
            _, r = self.enable(auth._totp(old, int(time.time() // 30)))
            self.assertTrue(r["enabled"])
        with mock.patch.dict(strata.CFG["auth"], {"totp_secret": ""}), mock.patch.object(core, "save_config"):
            self.assertTrue(self.enable()[1]["enabled"], "a first app needs no old factor")



class SessionLifetimeTests(unittest.TestCase):
    """session-no-absolute-lifetime: use renews a session only up to its lifetime from sign-in (the owner's too), and
    a revocation also ends the browsers trusted to skip the owner's 2FA step."""

    def test_use_does_not_extend_a_session_past_its_lifetime(self):
        s = strata.DBSessions(1)
        add_account("sl1", role="root")
        tok = s.create("sl1", "127.0.0.1")
        self.assertEqual(s.check(tok), "sl1")

        def signed_in_long_ago(tok):  # more than the hour ago, and used all along (exp is current)
            db = core.connect()
            with db:
                db.execute("UPDATE session SET created=created-3601 WHERE hash=?", [auth.token_hash(tok)])
            db.close()
            with s.lock:
                s.by_hash[auth.token_hash(tok)]["created"] -= 3601
        signed_in_long_ago(tok)
        self.assertIsNone(s.check(tok))
        tok = s.create("sl1", "127.0.0.1")
        signed_in_long_ago(tok)
        with s.lock:
            s.by_hash.clear()  # the same from the database (a restart)
        self.assertIsNone(s.get(tok))
        pend = auth.Sessions(0.1)  # a pending sign-in keeps its own longer ttl
        self.assertIsNotNone(pend.get(pend.create("sl1", "127.0.0.1", ttl=600)))

    def test_revocation_ends_trusted_browsers(self):
        add_account("sl2", "pw-hash", role="root")
        key = "trust-test-key"
        old = auth.trust_token(key, "sl2", "pw-hash|" + (strata.CFG["auth"].get("totp_secret") or ""))
        self.assertTrue(auth.trust_ok(key, old, "sl2", strata.trust_bind(accounts.get("sl2"))),
                        "browsers trusted before this change stay trusted")
        tok = auth.trust_token(key, "sl2", strata.trust_bind(accounts.get("sl2")))
        strata.revoke_user("sl2")  # "sign out everywhere"
        bind = strata.trust_bind(accounts.get("sl2"))
        self.assertFalse(auth.trust_ok(key, tok, "sl2", bind))
        self.assertFalse(auth.trust_ok(key, old, "sl2", bind))
        self.assertTrue(auth.trust_ok(key, auth.trust_token(key, "sl2", bind), "sl2", bind))


if __name__ == "__main__":
    unittest.main(verbosity=2)

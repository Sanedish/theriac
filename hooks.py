"""Webhooks: what each alert webhook receives and how it looks (Discord embeds, Slack, ntfy, any JSON receiver).

The URLs stay a secret list (alerts.webhooks, kept in data/.env: they carry their tokens). Everything else is set per
hook in strata.json under "webhook_profiles", keyed by hook_id(url) - the first 12 hex digits of the URL's SHA-256,
which never reveals the token:

    "webhook_profiles": {"3f9c0a1b2c4d": {
        "name": "#status",
        "format": "auto",                 # auto picks by host name: discord | slack | ntfy | json
        "mode": "public",                 # full | public: public sends only what the public stats page shows
        "events": {"alert": false, "status": true, "digest": true, "live": true, "test": true},
        "min_severity": "",               # "" = the level set under Alerts › Delivery
        "look": {"username": "", "avatar_url": "", "mention": "<@&1234567890>", "mention_on": "critical",
                 "colors": {"info": "#5865F2", "warning": "#F0B232", "critical": "#ED4245", "ok": "#3BA55D"},
                 "footer": "", "link": "https://stats.example.com", "thumbnail": "", "timestamp": true, "compact": false},
        "fields": {"digest": ["requests", ...], "live": ["now", ...]},   # see FIELDS
        "live": {"style": "dashboard", "interval": 5, "range": "24h"},    # dashboard | status
        "templates": {"alert": "", "status": "", "digest": "", "live": "", "test": ""}}}   # "" = built-in

Events
    alert   new alerts, a batch at a time (at or above the hook's level)
    status  a service going down, degraded or coming back, one message each (any level: "back" is info)
    digest  the daily / weekly report (Alerts › Delivery › Summary)
    live    Discord only: one message edited in place every few minutes - a small stats or status board
    test    Send test, and the editor's test button

Templates are the JSON body the hook receives, in the e-mail templates' syntax ({{name}}, {{#name}}...{{/name}},
{{^name}}...{{/name}}). Text values are JSON-escaped; for Discord also markdown-escaped and mention-proof (only the
mentions in look.mention can ping). Lists and objects Theriac builds (fields, figures) go in as JSON. Empty strings,
objects and lists are dropped before sending, so optional parts (avatar, thumbnail, footer) can stay in a template.
For ntfy the body's title / message / priority / tags / click become ntfy's headers.

Public mode works on the variables, never on the template: an alert is rewritten to what the public stats page
would show (a public host or the site going down / coming back, the error-rate alert) or dropped; details, addresses,
user names, paths and the non-public figures (blacklist, alerts) never reach the template, so no template can leak
them. Its figures come from feed.py, the same redacted aggregate as Theriac Telemetry's public page.
"""
import hashlib
import json
import re
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

import core
import mailtpl
from core import CFG, connect, get_meta, log, rows_of, set_meta

EVENTS = {"alert": "New alerts", "status": "Status changes", "digest": "Daily or weekly report",
          "live": "Live board", "test": "Test message"}
FORMATS = ("auto", "discord", "slack", "ntfy", "json")
MODES = ("full", "public")
RANGES = {"24h": "24 h", "7d": "7 days", "30d": "30 days"}
SEV = {"info": 0, "warning": 1, "critical": 2}
SEV_EMOJI = {"info": "\U0001F535", "warning": "\U0001F7E0", "critical": "\U0001F534"}
STATE_EMOJI = {"down": "\U0001F534", "up": "\U0001F7E2", "degraded": "\U0001F7E0"}
STATE_WORD = {"down": "down", "up": "back up", "degraded": "degraded"}
NTFY_PRIORITY = {"info": "3", "warning": "4", "critical": "5"}
NTFY_TAGS = {"info": "information_source", "warning": "warning", "critical": "rotating_light"}
COLORS = {"info": "#5865F2", "warning": "#F0B232", "critical": "#ED4245", "ok": "#3BA55D"}
MAX_TEMPLATE = 20000
ZW = "​"

# key: (label, public, inline). public: also on the public stats page, so a public hook may show it
FIELDS = {
    "now": ("Right now", True, True), "visitors_now": ("Visitors, last 5 min", True, True),
    "services": ("Services", True, True), "tunnel": ("Tunnel", True, True), "storage": ("Storage", True, True),
    "requests": ("Requests", True, True), "data": ("Data served", True, True), "visitors": ("Visitors", True, True),
    "errors": ("Errors", True, True), "error_rate": ("Error rate", True, True), "latency": ("Response time", True, True),
    "uptime": ("Uptime", True, True), "cache": ("Cloudflare cache", True, True), "saved": ("Saved by compression", True, True),
    "bots": ("Bot requests", True, True), "probes": ("Probe requests", True, True),
    "suspicious": ("Suspicious requests", True, True), "bans": ("New blacklist entries", False, True),
    "alerts": ("Alerts", False, True), "downtime": ("Downtime", True, True),
    "incidents": ("Recent incidents", True, False), "countries": ("Top countries", True, False),
    "threats": ("Probes by type", True, False), "sites": ("Sites", True, False), "trend": ("Requests over time", True, False),
}
DIGEST_FIELDS = ["requests", "data", "visitors", "errors", "downtime", "probes", "suspicious", "bans", "alerts", "incidents"]
LIVE_FIELDS = ["now", "visitors_now", "services", "requests", "data", "visitors", "error_rate", "uptime", "downtime",
               "sites", "incidents", "trend"]


# ---------------------------------------------------------------- hooks and their profiles

def hook_kind(url):
    # ponytail: picked by host name; a self-hosted ntfy needs "ntfy" in its host name, everything else gets JSON
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if host in ("discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"):
        return "discord"
    if host == "hooks.slack.com":
        return "slack"
    if host == "ntfy.sh" or "ntfy" in host.split(".")[0]:
        return "ntfy"
    return "json"


def hook_id(url):
    return hashlib.sha256(str(url).encode()).hexdigest()[:12]


def urls():
    return [u for u in CFG["alerts"].get("webhooks") or [] if u]


def url_of(hid):
    return next((u for u in urls() if hook_id(u) == hid), None)


def default_profile():
    return {"name": "", "format": "auto", "mode": "full",
            "events": {"alert": True, "status": False, "digest": True, "live": False, "test": True},
            "min_severity": "",
            "look": {"username": "", "avatar_url": "", "mention": "", "mention_on": "critical", "colors": dict(COLORS),
                     "footer": "", "link": "", "thumbnail": "", "timestamp": True, "compact": False},
            "fields": {"digest": list(DIGEST_FIELDS), "live": list(LIVE_FIELDS)},
            "live": {"style": "dashboard", "interval": 5, "range": "24h"},
            "templates": {e: "" for e in EVENTS}}


def _deep(base, over):
    for k, v in (over or {}).items():
        if k not in base or v is None:
            continue
        if isinstance(base[k], dict) and isinstance(v, dict):
            _deep(base[k], v)
        elif not isinstance(base[k], dict):
            base[k] = v
    return base


def profile(hid):
    """The stored settings of hook `hid` over the defaults (a hook nobody configured keeps the old behaviour)."""
    return _deep(default_profile(), (CFG.get("webhook_profiles") or {}).get(hid))


def fmt_of(url, p):
    return hook_kind(url) if p["format"] == "auto" else p["format"]


_HTTPS = re.compile(r"^https://[^\s\"'<>\\]{1,500}$")
_MENTION = re.compile(r"^(?:\s*(?:<@[!&]?\d{5,25}>|@everyone|@here))+\s*$")


def clean_profile(b):
    """A profile from the editor, checked field by field. ValueError on anything off."""
    if not isinstance(b, dict):
        raise ValueError("the settings must be an object")
    p, s = default_profile(), (lambda v, n: str(v if v is not None else "").strip()[:n])
    p["name"] = s(b.get("name"), 60)
    if (b.get("format") or "auto") not in FORMATS:
        raise ValueError("format is auto, discord, slack, ntfy or json")
    p["format"] = b.get("format") or "auto"
    if (b.get("mode") or "full") not in MODES:
        raise ValueError("privacy is full or public")
    p["mode"] = b.get("mode") or "full"
    ev = b.get("events") if isinstance(b.get("events"), dict) else {}
    p["events"] = {e: bool(ev.get(e, p["events"][e])) for e in EVENTS}
    p["events"]["test"] = True
    if (b.get("min_severity") or "") not in ("",) + tuple(SEV):
        raise ValueError("level is info, warning or critical")
    p["min_severity"] = b.get("min_severity") or ""
    lk, L = b.get("look") if isinstance(b.get("look"), dict) else {}, p["look"]
    L["username"] = s(lk.get("username"), 80)
    if re.search(r"(?i)discord|clyde", L["username"]):
        raise ValueError("Discord refuses bot names containing 'discord' or 'clyde'")
    for k, label in (("avatar_url", "Avatar"), ("thumbnail", "Thumbnail"), ("link", "Link")):
        v = s(lk.get(k), 500)
        if v and not _HTTPS.match(v):
            raise ValueError("%s: an https:// address" % label)
        L[k] = v
    m = s(lk.get("mention"), 200)
    if m and not _MENTION.match(m):
        raise ValueError("Mention: <@&role id>, <@user id>, @here or @everyone (copy the id in Discord's developer mode)")
    L["mention"] = re.sub(r"\s+", " ", m)
    if (lk.get("mention_on") or "critical") not in ("never", "critical", "warning", "all"):
        raise ValueError("mention on: never, critical, warning or all")
    L["mention_on"] = lk.get("mention_on") or "critical"
    cols = lk.get("colors") if isinstance(lk.get("colors"), dict) else {}
    for k in COLORS:
        v = s(cols.get(k), 7) or COLORS[k]
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", v):
            raise ValueError("colours are #rrggbb")
        L["colors"][k] = v.upper()
    L["footer"] = s(lk.get("footer"), 200)
    L["timestamp"] = bool(lk.get("timestamp", True))
    L["compact"] = bool(lk.get("compact", False))
    f = b.get("fields") if isinstance(b.get("fields"), dict) else {}
    for k in ("digest", "live"):
        if isinstance(f.get(k), list):
            p["fields"][k] = list(dict.fromkeys(x for x in f[k] if x in FIELDS))[:25]
    lv = b.get("live") if isinstance(b.get("live"), dict) else {}
    if (lv.get("style") or "dashboard") not in ("dashboard", "status"):
        raise ValueError("board style is dashboard or status")
    p["live"]["style"] = lv.get("style") or "dashboard"
    try:
        p["live"]["interval"] = max(1, min(1440, int(lv.get("interval") or 5)))
    except (TypeError, ValueError):
        raise ValueError("the board interval is a number of minutes")
    if (lv.get("range") or "24h") not in RANGES:
        raise ValueError("the board range is 24h, 7d or 30d")
    p["live"]["range"] = lv.get("range") or "24h"
    t = b.get("templates") if isinstance(b.get("templates"), dict) else {}
    for e in EVENTS:
        v = t.get(e) or ""
        if not isinstance(v, str) or len(v) > MAX_TEMPLATE:
            raise ValueError("a template is text of at most %d characters" % MAX_TEMPLATE)
        p["templates"][e] = v
    return p


def save(hid, body):
    """Check and store a profile: every custom template must render to valid JSON on sample data, and one equal to
    the built-in is stored empty, so it follows later changes of the default."""
    url = url_of(hid)
    if not url:
        raise ValueError("no such webhook")
    p = clean_profile(body)
    fmt = fmt_of(url, p)
    for e in EVENTS:
        src = p["templates"][e]
        if not src.strip() or src.strip() == default_template(fmt, e, p).strip():
            p["templates"][e] = ""
            continue
        render(fmt, e, sample_vars(p, fmt, e), src)  # raises ValueError with the reason
    core.save_config({"webhook_profiles": {hid: p}})
    return p


def reset(hid):
    core.save_config({"webhook_profiles": {hid: None}})
    for k in list(BOARD.last):
        if k == hid:
            BOARD.last.pop(k, None)


# ---------------------------------------------------------------- templates

_D_LOOK = '"username": "{{username}}",\n  "avatar_url": "{{avatar_url}}",\n'
_D_FOOT = ('    "thumbnail": {"url": "{{thumbnail}}"},\n    "footer": {"text": "{{footer}}"},\n'
           '    "timestamp": "{{timestamp}}"\n')
DISCORD = {
    "alert": '{\n  ' + _D_LOOK + '  "content": "{{mention}}",\n  "embeds": [{\n'
             '    "author": {"name": "{{site}}", "url": "{{link}}"},\n'
             '    "title": "{{summary}}",\n    "url": "{{link}}",\n'
             '    "description": "{{description}}",\n    "color": {{color}},\n'
             '    "fields": {{{alerts_fields}}},\n' + _D_FOOT + '  }]\n}\n',
    "status": '{\n  ' + _D_LOOK + '  "content": "{{mention}}",\n  "embeds": [{\n'
              '    "author": {"name": "{{site}}", "url": "{{link}}"},\n'
              '    "title": "{{service}} is {{state_word}}",\n    "url": "{{link}}",\n'
              '    "description": "{{detail}}",\n    "color": {{color}},\n'
              '    "fields": {{{status_fields}}},\n' + _D_FOOT + '  }]\n}\n',
    "digest": '{\n  ' + _D_LOOK + '  "embeds": [{\n'
              '    "author": {"name": "{{site}}", "url": "{{link}}"},\n'
              '    "title": "{{period}} report",\n    "url": "{{link}}",\n'
              '    "description": "The past {{span}} on {{site}}.{{#trend}}\\n`{{trend}}`{{/trend}}",\n'
              '    "color": {{color}},\n    "fields": {{{stats_fields}}},\n' + _D_FOOT + '  }]\n}\n',
    "live": '{\n  ' + _D_LOOK + '  "embeds": [{\n'
            '    "author": {"name": "{{site}}", "url": "{{link}}"},\n'
            '    "title": "{{status_line}}",\n    "url": "{{link}}",\n'
            '    "description": "Live, updated every {{interval}} min. Last update <t:{{unix}}:R>.",\n'
            '    "color": {{color}},\n    "fields": {{{board_fields}}},\n'
            '    "thumbnail": {"url": "{{thumbnail}}"},\n'
            '    "footer": {"text": "{{footer}} · figures for the past {{range_label}}"},\n'
            '    "timestamp": "{{iso}}"\n  }]\n}\n',
    "test": '{\n  ' + _D_LOOK + '  "embeds": [{\n'
            '    "author": {"name": "{{site}}", "url": "{{link}}"},\n'
            '    "title": "Webhook connected",\n'
            '    "description": "{{requested_by}} set up this channel in {{brand}}. It gets: {{events}}.\\n'
            'Privacy: **{{mode}}**.",\n'
            '    "color": {{color_ok}},\n' + _D_FOOT + '  }]\n}\n',
}
DISCORD_COMPACT = {
    "alert": '{\n  ' + _D_LOOK + '  "content": "{{mention}} **{{summary}}**{{#description}}\\n{{description}}{{/description}}'
             '{{#count_many}}\\n{{alerts_md}}{{/count_many}}"\n}\n',
    "status": '{\n  ' + _D_LOOK + '  "content": "{{mention}} **{{service}}** is {{state_word}}'
              '{{#downtime}} after {{downtime}}, down since{{/downtime}}{{^downtime}} since{{/downtime}} <t:{{since}}:t>'
              '{{#reason}} · {{reason}}{{/reason}}"\n}\n',
    "digest": '{\n  ' + _D_LOOK + '  "content": "**{{period}} report** · {{site}}\\n{{stats_md}}"\n}\n',
    "live": '{\n  ' + _D_LOOK + '  "content": "**{{status_line}}** · updated <t:{{unix}}:R>\\n{{board_md}}"\n}\n',
    "test": '{\n  ' + _D_LOOK + '  "content": "Test from {{site}} by {{requested_by}}: this webhook works."\n}\n',
}
SLACK = '{\n  "text": "*{{subject}}*\\n{{body}}"\n}\n'
NTFY = ('{\n  "title": "{{subject}}",\n  "message": "{{body}}",\n  "priority": "{{priority}}",\n'
        '  "tags": "{{tags}}",\n  "click": "{{link}}"\n}\n')
JSON = ('{\n  "source": "strata",\n  "site": "{{site}}",\n  "event": "{{event}}",\n  "severity": "{{severity}}",\n'
        '  "title": "{{subject}}",\n  "message": "{{body}}",\n  "figures": {{{figures}}}\n}\n')


def default_template(fmt, event, p=None):
    if fmt == "discord":
        return (DISCORD_COMPACT if p and p["look"]["compact"] else DISCORD)[event]
    return {"slack": SLACK, "ntfy": NTFY}.get(fmt, JSON)


def fill(src, vals, unknown=None):
    """The e-mail templates' syntax with JSON escaping: strings become JSON string content, lists and objects (the
    ones Theriac builds) go in as JSON."""
    def section(m):
        if m.group(2) not in vals and unknown is not None:
            unknown.add(m.group(2))
        return m.group(3) if mailtpl._truthy(vals.get(m.group(2))) == (m.group(1) == "#") else ""

    for _ in range(20):
        new = mailtpl._SECTION.sub(section, src)
        if new == src:
            break
        src = new

    def var(m):
        name = m.group(1) or m.group(2)
        if name not in vals and unknown is not None:
            unknown.add(name)
        v = vals.get(name)
        if isinstance(v, (list, dict, bool, int, float)) and not isinstance(v, str):
            return json.dumps(v, ensure_ascii=False)
        return json.dumps("" if v is None else str(v), ensure_ascii=False)[1:-1]

    return mailtpl._VAR.sub(var, src)


def prune(v):
    """Drop empty strings, None, empty objects and lists: Discord refuses an empty avatar_url or footer."""
    if isinstance(v, dict):
        out = {k: prune(x) for k, x in v.items()}
        return {k: x for k, x in out.items() if x not in ("", None, {}, [])}
    if isinstance(v, list):
        return [x for x in (prune(x) for x in v) if x not in ("", None, {}, [])]
    return v


def _cut(s, n):
    s = str(s)
    return s if len(s) <= n else s[:n - 1] + "…"


def _color(v):
    if isinstance(v, str) and re.fullmatch(r"#?[0-9a-fA-F]{6}", v.strip()):
        return int(v.strip().lstrip("#"), 16)
    try:
        return max(0, min(0xFFFFFF, int(v)))
    except (TypeError, ValueError):
        return None


def _url(v):
    v = str(v or "").strip()
    return v if re.match(r"^https?://\S+$", v) else ""


def discord_limits(body, allowed):
    """Discord's limits and shape, so a template can't make the whole message bounce: lengths cut, unknown keys
    dropped, mentions limited to the profile's (allowed_mentions always comes from Theriac, never the template)."""
    out = {}
    if body.get("content"):
        out["content"] = _cut(body["content"], 2000)
    if body.get("username"):
        out["username"] = _cut(body["username"], 80)
    if _url(body.get("avatar_url")):
        out["avatar_url"] = _url(body["avatar_url"])
    if body.get("thread_name"):
        out["thread_name"] = _cut(body["thread_name"], 100)
    if body.get("flags") in (4, 4096, 4100):  # suppress embeds / silent message
        out["flags"] = body["flags"]
    embeds = []
    for e in (body.get("embeds") or [])[:10] if isinstance(body.get("embeds"), list) else []:
        if not isinstance(e, dict):
            continue
        x = {}
        for k, n in (("title", 256), ("description", 4096)):
            if e.get(k):
                x[k] = _cut(e[k], n)
        if _url(e.get("url")):
            x["url"] = _url(e["url"])
        if e.get("color") is not None and _color(e["color"]) is not None:
            x["color"] = _color(e["color"])
        if isinstance(e.get("timestamp"), str) and re.match(r"^\d{4}-\d\d-\d\dT", e["timestamp"]):
            x["timestamp"] = e["timestamp"]
        a = e.get("author") if isinstance(e.get("author"), dict) else {}
        if a.get("name"):
            x["author"] = prune({"name": _cut(a["name"], 256), "url": _url(a.get("url")), "icon_url": _url(a.get("icon_url"))})
        f = e.get("footer") if isinstance(e.get("footer"), dict) else {}
        if f.get("text"):
            x["footer"] = prune({"text": _cut(f["text"], 2048), "icon_url": _url(f.get("icon_url"))})
        for k in ("thumbnail", "image"):
            if isinstance(e.get(k), dict) and _url(e[k].get("url")):
                x[k] = {"url": _url(e[k]["url"])}
        fields = []
        for fl in (e.get("fields") or [])[:25] if isinstance(e.get("fields"), list) else []:
            if isinstance(fl, dict) and (fl.get("name") or fl.get("value")):
                fields.append({"name": _cut(fl.get("name") or ZW, 256), "value": _cut(fl.get("value") or ZW, 1024),
                               "inline": bool(fl.get("inline"))})
        if fields:
            x["fields"] = fields
        if any(k in x for k in ("title", "description", "fields", "author", "image", "thumbnail", "footer")):
            embeds.append(x)
    # 6000 characters across all embeds: shorten descriptions first, then drop fields from the end
    size = lambda: sum(len(x.get("title", "")) + len(x.get("description", "")) + len((x.get("footer") or {}).get("text", ""))
                       + len((x.get("author") or {}).get("name", "")) + sum(len(f["name"]) + len(f["value"]) for f in x.get("fields", []))
                       for x in embeds)
    for x in embeds:
        if size() > 6000 and len(x.get("description", "")) > 500:
            x["description"] = _cut(x["description"], max(500, len(x["description"]) - (size() - 6000)))
    while size() > 6000 and any(x.get("fields") for x in embeds):
        last = [x for x in embeds if x.get("fields")][-1]
        last["fields"].pop()
        if not last["fields"]:
            del last["fields"]
    if embeds:
        out["embeds"] = embeds
    if not out.get("content") and not out.get("embeds"):
        raise ValueError("nothing to send: the message has neither content nor an embed")
    out["allowed_mentions"] = allowed
    return out


def allowed_mentions(mention):
    m = str(mention or "")
    return {"parse": ["everyone"] if ("@everyone" in m or "@here" in m) else [],
            "roles": re.findall(r"<@&(\d+)>", m)[:100], "users": re.findall(r"<@!?(\d+)>", m)[:100]}


def render(fmt, event, vals, template=None, unknown=None, p=None):
    """The body for one hook: the template filled, parsed, pruned and (Discord) held to Discord's limits."""
    src = template if template and template.strip() else default_template(fmt, event, p)
    text = fill(src, vals, unknown)
    try:
        body = json.loads(text)
    except ValueError as e:
        line = text.splitlines()[e.lineno - 1] if getattr(e, "lineno", 0) and e.lineno <= len(text.splitlines()) else ""
        raise ValueError("the %s template isn't valid JSON once filled in: %s%s" % (
            EVENTS.get(event, event), e.msg if hasattr(e, "msg") else e,
            " (line %d: %s)" % (e.lineno, line.strip()[:120]) if line else ""))
    if not isinstance(body, dict):
        raise ValueError("the %s template must be a JSON object { ... }" % EVENTS.get(event, event))
    body = prune(body)
    if fmt == "discord":
        body = discord_limits(body, allowed_mentions(vals.get("mention")))
    elif fmt == "slack" and not body.get("text") and not body.get("blocks"):
        raise ValueError("nothing to send: a Slack message needs text or blocks")
    return body


# ---------------------------------------------------------------- variables

def _esc(fmt):
    """Text from alerts can carry visitor input (user names): no markdown, links or mentions from it."""
    if fmt == "discord":
        return lambda s: re.sub(r"([\\*_~`|<>\[\]#])", r"\\\1", str(s if s is not None else "")).replace("@", "@" + ZW)
    if fmt == "slack":
        return lambda s: str(s if s is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return lambda s: str(s if s is not None else "")


def _n(v):
    return "{:,}".format(int(v or 0))


def _bytes(b):
    b = float(b or 0)
    for u in ("B", "KB", "MB", "GB", "TB"):
        if b < 1024 or u == "TB":
            return ("%.0f %s" if u == "B" else "%.1f %s") % (b, u)
        b /= 1024


def _dur(s):
    s = max(0, int(s))
    return "%d s" % s if s < 90 else "%d min" % round(s / 60) if s < 5400 else "%.1f h" % (s / 3600) if s < 172800 \
        else "%.1f days" % (s / 86400)


def spark(vals, n=24):
    vals = [float(v or 0) for v in vals or []]
    if not vals:
        return ""
    k = max(1, -(-len(vals) // n))
    pts = [sum(vals[i:i + k]) for i in range(0, len(vals), k)]
    hi = max(pts) or 1
    return "".join("▁▂▃▄▅▆▇█"[min(7, int(x / hi * 7.999))] for x in pts)


def public_hosts():
    return {h.lower() for h in (CFG.get("public") or {}).get("hosts") or []}


def base_vars(p, fmt, severity="info", color="", sample=False):
    c = mailtpl.common()
    L, public = p["look"], p["mode"] == "public"
    now = time.time()
    rank = {"never": 9, "critical": 2, "warning": 1, "all": 0}[L["mention_on"]]
    v = {"site": c["site"], "brand": c["brand"], "date": c["date"], "accent": c["accent"],
         "dashboard": "" if public else c["dashboard"], "link": L["link"] or ("" if public else c["dashboard"]),
         "username": L["username"], "avatar_url": L["avatar_url"], "thumbnail": L["thumbnail"],
         "unix": str(int(now)), "iso": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
         "mode": p["mode"], "severity": severity, "event": "",
         "mention": L["mention"] if SEV.get(severity, 0) >= rank else "",
         "priority": NTFY_PRIORITY.get(severity, "3"), "tags": NTFY_TAGS.get(severity, ""),
         "events": ", ".join(EVENTS[e].lower() for e in EVENTS if p["events"].get(e) and e != "test") or "nothing yet",
         "sample": "1" if sample else ""}
    v["timestamp"] = v["iso"] if L["timestamp"] else ""
    v["footer"] = _cut(mailtpl.fill(L["footer"], v, "subject"), 2048) if L["footer"] else "%s · %s" % (v["site"], v["brand"])
    for k, h in L["colors"].items():
        v["color_" + k] = int(h[1:], 16)
    acc = c["accent"].lstrip("#")
    v["color_accent"] = int(acc if len(acc) == 6 else "".join(ch * 2 for ch in acc), 16)
    v["color"] = v["color_" + (color or severity)] if ("color_" + (color or severity)) in v else v["color_info"]
    return v


def _classify(row):
    """(component, state) for a health transition alert: down | up | degraded; None for every other alert."""
    key = str(row.get("key") or "")
    m = re.match(r"^(.+):(down|up):\d+$", key)
    if row.get("kind") == "health" and m:
        return m.group(1), m.group(2)
    if key == "tunnel-degraded":
        return "tunnel", "degraded"
    return None


def _service(comp, public):
    if comp == "caddy":
        return "The website" if public else "Caddy (web server)"
    if comp == "tunnel":
        return "The network connection" if public else "Cloudflare tunnel"
    if comp.startswith("store:"):
        return "Storage" if public else "Storage " + comp[6:]
    if comp.startswith("origin:"):
        host = comp[7:]
        return None if public and host.lower() not in public_hosts() else host
    return None if public else comp


# the cause of an outage as a status page names it: a fixed vocabulary (plus an HTTP status code), so the probe's
# own error text - which can name internal addresses, ports and paths - never reaches a public channel
REASONS = [(r"(?:status|http|code|answered)\D{0,4}([45]\d\d)\b", "HTTP %s"), (r"timed? ?out|timeout", "Timeout"),
           (r"refused", "Connection refused"), (r"getaddrinfo|name resolution|nodename|\bdns\b", "DNS failure"),
           (r"ssl|tls|certificate", "TLS error"), (r"reset|aborted|closed|eof", "Connection reset"),
           (r"unreachable|no route", "Host unreachable")]


def reason(detail):
    d = str(detail or "")
    for rx, label in REASONS:
        m = re.search(rx, d, re.I)
        if m:
            return label % m.group(1) if "%s" in label else label
    return "Not responding" if d.strip() else ""


def _like(comp):
    return comp.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _outage_start(comp, ts):
    """The down alert that an up alert at `ts` closes: (its time, its detail), or (None, "")."""
    db = connect()
    try:
        row = db.execute("SELECT ts, detail FROM alert WHERE key LIKE ? ESCAPE '\\' AND ts < ? ORDER BY ts DESC LIMIT 1",
                         [_like(comp) + ":down:%", ts]).fetchone()
    finally:
        db.close()
    return (row[0], row[1] or "") if row else (None, "")


def status_of(row, public):
    c = _classify(row)
    if not c:
        return None
    name = _service(c[0], public)
    if not name:
        return None
    start, why = (_outage_start(c[0], row["ts"]) if c[1] == "up" else (row["ts"], row.get("detail") or ""))
    return {"service": name, "state": c[1], "detail": "" if public else (row.get("detail") or ""),
            "reason": reason(why), "start": start, "end": row["ts"] if c[1] == "up" else None,
            "downtime": _dur(row["ts"] - start) if c[1] == "up" and start else "", "ts": row["ts"],
            "severity": "info" if c[1] == "up" else row.get("severity") or "warning"}


def public_row(row):
    """An alert as the public may see it, or None: transitions of public services (with the cause from REASONS and
    the downtime, like a status page) and the error-rate alert only."""
    st = status_of(row, True)
    if st:
        if st["state"] == "up":
            detail = "Back after %s." % st["downtime"] if st["downtime"] else ""
        else:
            detail = st["reason"]
        return dict(row, title="%s is %s" % (st["service"], STATE_WORD[st["state"]]), detail=detail)
    if row.get("key") == "errspike":
        return dict(row, title="High error rate", detail="")
    return None


def _when(ts, fmt, style="f"):
    """A time: Discord shows <t:...> in each reader's own time zone; elsewhere local time as text."""
    if not ts:
        return ""
    if fmt == "discord":
        return "<t:%d:%s>" % (int(ts), style)
    return time.strftime("%H:%M" if style == "t" else "%Y-%m-%d %H:%M", time.localtime(ts))


def alert_vars(p, fmt, rows, sample=False):
    e, public = _esc(fmt), p["mode"] == "public"
    top = max((r["severity"] for r in rows), key=lambda s: SEV.get(s, 0))
    v = base_vars(p, fmt, top, sample=sample)
    first, n = rows[0], len(rows)
    pre = "Test · " if sample else ""
    summary = pre + (first["title"] if n == 1 else "%d alerts: %s" % (n, first["title"]))
    when = lambda r: time.strftime("%Y-%m-%d %H:%M", time.localtime(r["ts"]))
    text = "\n\n".join("%s  [%s] %s%s" % (when(r), r["severity"].upper(), r["title"], "\n" + r["detail"] if r.get("detail") else "")
                       for r in rows)
    v.update({
        "event": "alert", "count": str(n), "count_many": "1" if n > 1 else "", "plural": "1" if n > 1 else "",
        "title": e(first["title"]), "summary": e(summary), "emoji": SEV_EMOJI.get(top, ""),
        # public rows come from public_row(): their detail is already only a cause or a downtime
        "detail": e(first.get("detail") or ""),
        "description": ((e(first.get("detail") or "") + "\n" if first.get("detail") else "") + _when(first["ts"], fmt))
        if n == 1 else "%d new alerts, the highest level **%s**." % (n, top) if fmt == "discord" else "%d new alerts" % n,
        "alerts_fields": [] if n == 1 else [
            {"name": _cut("%s: %s" % (str(r["severity"]).capitalize(), e(r["title"])), 256),
             "value": ((_cut(e(r["detail"]), 300) + "\n") if r.get("detail") else "") + _when(r["ts"], fmt, "R"),
             "inline": False} for r in rows[:25]],
        "alerts_md": "\n".join("%s: %s%s" % (str(r["severity"]).capitalize(), e(r["title"]),
                                            " – " + _cut(e(r["detail"]), 160) if r.get("detail") else "")
                               for r in rows[:20]),
        "subject": e("[%s] %s" % (v["site"], summary)), "body": e(text), "text": e(text),
        "figures": {},
    })
    return v


def status_vars(p, fmt, st, sample=False):
    e = _esc(fmt)
    color = {"down": "critical", "up": "ok", "degraded": "warning"}[st["state"]]
    v = base_vars(p, fmt, st["severity"], color, sample)
    service = ("Test · " if sample else "") + st["service"]
    up, start, end = st["state"] == "up", st.get("start"), st.get("end")
    if up:
        desc = ("Back after %s, down since %s." % (st["downtime"], _when(start, fmt, "t"))) if st["downtime"] else "Back up."
    else:
        desc = "Down since %s." % _when(start or st["ts"], fmt, "t") if st["state"] == "down" else "Degraded since %s." % _when(st["ts"], fmt, "t")
    if st["detail"]:  # full mode: the probe's own error text
        desc += "\n" + e(st["detail"])
    fields = [{"name": "Started", "value": _when(start or st["ts"], fmt), "inline": True}]
    if up:
        fields += [{"name": "Resolved", "value": _when(end, fmt), "inline": True},
                   {"name": "Duration", "value": st["downtime"] or "unknown", "inline": True}]
    if st.get("reason"):
        fields.append({"name": "Cause", "value": st["reason"], "inline": True})
    plain = ("%s is back up after %s (down %s to %s)%s." % (service, st["downtime"], _when(start, ""), _when(end, ""),
                                                         ", cause: " + st["reason"] if st.get("reason") else "")
             if up and st["downtime"] else "%s is %s since %s%s." % (service, STATE_WORD[st["state"]], _when(start or st["ts"], ""),
                                                                  ", cause: " + st["reason"] if st.get("reason") else ""))
    v.update({"event": "status", "service": e(service), "state": st["state"], "state_word": STATE_WORD[st["state"]],
              "emoji": STATE_EMOJI[st["state"]], "detail": e(st["detail"]), "downtime": st["downtime"],
              "reason": st.get("reason") or "", "description": desc, "status_fields": fields,
              "since": str(int(start or st["ts"])), "started": _when(start or st["ts"], fmt), "resolved": _when(end, fmt),
              "tags": {"down": "red_circle", "up": "white_check_mark", "degraded": "warning"}[st["state"]],
              "subject": e("[%s] %s is %s" % (v["site"], service, STATE_WORD[st["state"]])),
              "body": e(plain + ("\n" + st["detail"] if st["detail"] else "")), "figures": {}})
    v["text"] = v["body"]
    return v


# ---------------------------------------------------------------- figures (digest and live board)

SNAP = None  # (live, metrics, probes), set by start()


def _feed_stats(rng):
    import feed
    return feed.FeedHandler.cache.get("stats:" + rng, 15, lambda: feed.build_stats(rng, SNAP))


SPANS = {"24h": 86400, "7d": 604800, "30d": 2592000}


def _current():
    """comp -> up right now (from the probes), for outages whose "back up" alert never came (Theriac was stopped)."""
    cur = {}
    if SNAP:
        try:
            for o in SNAP[2].snapshot()["origins"]:
                if o.get("ok") is not None:
                    cur["origin:" + o["hostname"]] = bool(o["ok"])
            m = SNAP[1].snapshot()
            cur["caddy"] = bool(m["caddy"].get("up"))
            cur["tunnel"] = bool(m["tunnel"].get("up")) and (m["tunnel"].get("ha") or 0) > 0
        except Exception:
            pass
    return cur


def incidents(span, public, now=None):
    """Outages that touch the past `span` seconds, newest first, as a status page lists them:
    {comp, service, start, end (None while ongoing), reason, detail (full mode only)}. Built from the health alerts:
    a "down" opens one, the next "up" of the same component closes it."""
    now = now or time.time()
    since = now - span
    db = connect()
    try:
        rows = rows_of(db.execute("SELECT id, ts, key, kind, detail FROM alert WHERE kind='health' AND ts > ? "
                                  "AND (key LIKE '%:down:%' OR key LIKE '%:up:%') ORDER BY ts, id", [since - 30 * 86400]))
    finally:
        db.close()
    opened, out = {}, []
    for r in rows:
        c = _classify(r)
        if not c:
            continue
        if c[1] == "down":
            opened.setdefault(c[0], r)
        elif c[0] in opened:
            d = opened.pop(c[0])
            out.append((c[0], d["ts"], r["ts"], d.get("detail")))
    cur = _current()
    out += [(comp, d["ts"], None, d.get("detail")) for comp, d in opened.items() if cur.get(comp) is False]
    res = []
    for comp, start, end, det in out:
        if (end or now) < since:
            continue
        name = _service(comp, public)
        if name:
            res.append({"comp": comp, "service": name, "start": start, "end": end, "reason": reason(det),
                        "detail": "" if public else det or ""})
    return sorted(res, key=lambda x: -x["start"])


def uptime_of(comp, incs, span, now=None):
    now = now or time.time()
    since = now - span
    down = sum(max(0, min(i["end"] or now, now) - max(i["start"], since)) for i in incs if i["comp"] == comp)
    return max(0.0, 100.0 * (1 - down / span))


def _pct(v):
    return "100 %" if v >= 99.995 else "%.2f %%" % v


def figures(rng, public, board=False, fmt="json"):
    """{field key: text}. Public: the redacted aggregate of feed.py (public hosts, no LAN). Full: the digest counts
    every host like the Traffic view, plus blacklist and alerts; the board keeps the feed's numbers (cheaper).
    Outages (downtime, incidents, uptime per site) are status-page information: public hooks get them too."""
    F = {}
    e = _esc(fmt)
    span = SPANS[rng]
    incs = incidents(span, public)
    F["_incidents"] = incs
    if incs:
        total = sum(min(i["end"] or time.time(), time.time()) - max(i["start"], time.time() - span) for i in incs)
        F["downtime"] = "%d incident%s · %s down" % (len(incs), "" if len(incs) == 1 else "s", _dur(total))
        F["incidents"] = "\n".join("%s · %s · %s%s" % (
            e(i["service"]), _when(i["start"], fmt), _dur(i["end"] - i["start"]) if i["end"] else "ongoing",
            " · " + i["reason"] if i["reason"] else "") for i in incs[:6])
    else:
        F["downtime"] = "No incidents"
        F["incidents"] = "None in the past %s" % RANGES[rng]
    st = None
    if SNAP:
        try:
            st = _feed_stats(rng)
        except Exception as e:
            log("webhooks: public figures failed: %s" % e)
    if st:
        t = st["totals"]
        F.update(requests=_n(t["reqs"]), data=_bytes(t["bytes"]), visitors=_n(t["visitors"]),
                 errors="%s 4xx · %s 5xx" % (_n(t["e4"]), _n(t["e5"])),
                 error_rate="%.1f %%" % ((t["e4"] + t["e5"]) * 100.0 / t["clean"]) if t.get("clean") else "",
                 bots=_n(t["bots"]), probes=_n(t["probes"]), suspicious=_n(t["suspicious"]),
                 saved=_bytes(t["saved"]) if t.get("saved") else "")
        if t.get("p50") is not None:
            F["latency"] = "p50 %.0f ms · p95 %.0f ms" % (t["p50"] or 0, t.get("p95") or 0)
        up = ((st.get("uptime") or {}).get("origins_up") or {}).get("pct")
        if up is not None:
            F["uptime"] = "%.2f %%" % up
        cs = [c for c in st.get("countries") or [] if re.fullmatch(r"[A-Z]{2}", c.get("k") or "")][:5]
        tot = sum(c["c"] for c in st.get("countries") or []) or 1
        F["countries"] = " · ".join("%s %.0f %%" % (c["k"], c["c"] * 100.0 / tot) for c in cs)
        th = (st.get("threats") or [])[:3]
        F["threats"] = "\n".join("%s: %s" % (x["k"], _n(x["c"])) for x in th)
        ed = st.get("edge") or {}
        if ed.get("requests"):
            F["cache"] = "%.0f %% of %s" % (ed["cached"] * 100.0 / ed["requests"], _n(ed["requests"]))
        F["trend"] = spark((st.get("series") or {}).get("reqs"))
    if not public and not board:
        q = core.q_stats({"range": rng})
        t = q["totals"]
        F.update(requests=_n(t["reqs"]), data=_bytes(t["bytes"]), visitors=_n(t["uniq"]),
                 errors="%s 4xx · %s 5xx" % (_n(t["e4"]), _n(t["e5"])), probes=_n(t["scans"]),
                 suspicious="%s from %s addresses" % (_n(t["sus"]), _n(t["sus_ips"])))
        if t.get("clean"):
            F["error_rate"] = "%.1f %%" % ((t["e4"] + t["e5"]) * 100.0 / t["clean"])
    if not public:
        span = {"24h": 86400, "7d": 604800, "30d": 2592000}[rng]
        db = connect()
        try:
            al = db.execute("SELECT severity, count(*) FROM alert WHERE ts > ? GROUP BY severity", [time.time() - span]).fetchall()
            F["bans"] = _n(db.execute("SELECT count(*) FROM blacklist WHERE created > ?", [time.time() - span]).fetchone()[0])
        finally:
            db.close()
        F["alerts"] = ", ".join("%d %s" % (c, s) for s, c in al) or "none"
    if board and SNAP:
        import feed
        L = feed.build_live(SNAP)
        F["now"] = "%s req/s · %s/s" % (("%.1f" % L["rps"]).rstrip("0").rstrip("."), _bytes(L["bps"]))
        F["visitors_now"] = _n(L["visitors_5m"])
        sites = L["sites"]
        if not public:  # every probed service, not only the public hosts
            sites = [{"k": o["hostname"], "ok": bool(o["ok"]), "ms": round(o.get("ms") or 0, 1)}
                     for o in SNAP[2].snapshot()["origins"] if o.get("ok") is not None]
        for s in sites:
            s["uptime"] = uptime_of("origin:" + s["k"], incs, span)
        F["_sites"] = sites
        F["services"] = "%d of %d up" % (sum(1 for s in sites if s["ok"]), len(sites)) if sites else ""
        F["sites"] = "\n".join("%s · %s · %s" % (e(s["k"]), ("up, %.0f ms" % s["ms"]) if s["ok"] and s["ms"] else "up" if s["ok"] else "down",
                                                 _pct(s["uptime"])) for s in sites[:15])
        F["tunnel"] = ("%d connections%s" % (L["tunnel_connections"], " · %.0f ms" % L["tunnel_rtt"] if L["tunnel_rtt"] else "")) \
            if L["tunnel"] else "down"
        if L.get("storage_used_pct") is not None:
            F["storage"] = "%.0f %% used%s" % (L["storage_used_pct"], "" if L["storage_online"] else " · offline")
        F["_health"] = "down" if not (L["caddy"] and L["tunnel"]) else "degraded" if any(not s["ok"] for s in sites) else "up"
        F["_down"] = sum(1 for s in sites if not s["ok"])
        F["_total"] = len(sites)
    return F


def stat_fields(p, which, F, fmt):
    e, public = _esc(fmt), p["mode"] == "public"
    out = []
    for k in p["fields"][which]:
        label, pub, inline = FIELDS[k]
        if (public and not pub) or not F.get(k):
            continue
        val = F[k] if k in ("sites", "trend", "countries", "incidents") else e(F[k])  # built (and escaped) here
        if k == "trend" and fmt == "discord":
            val = "`%s`" % val
        out.append({"name": label, "value": _cut(val, 1024), "inline": inline})
    return out


def _figure_vars(p, which, F, fmt):
    fields = stat_fields(p, which, F, fmt)
    public = p["mode"] == "public"
    allowed = {k: F[k] for k in FIELDS if F.get(k) and not (public and not FIELDS[k][1])}
    md = "\n".join(("**%s**: %s" if fmt == "discord" else "*%s*: %s" if fmt == "slack" else "%s: %s") % (f["name"], f["value"].replace("\n", " · "))
                   for f in fields)
    plain = "\n".join("%s: %s" % (f["name"], f["value"].replace("\n", " · ").strip("`")) for f in fields)
    v = {"stats_fields": fields, "stats_md": md, "stats_text": plain, "figures": allowed}
    v.update({k: (F.get(k) or "") for k in FIELDS if not (public and not FIELDS[k][1])})
    return v


def digest_vars(p, fmt, weekly=False, sample=False):
    rng = "7d" if weekly else "24h"
    v = base_vars(p, fmt, "info", "accent", sample)
    F = figures(rng, p["mode"] == "public", fmt=fmt)
    v.update(_figure_vars(p, "digest", F, fmt))
    period = "Weekly" if weekly else "Daily"
    v.update({"event": "digest", "period": period, "span": "week" if weekly else "day", "range_label": RANGES[rng],
              "emoji": "\U0001F4CA", "subject": _esc(fmt)("[%s] %s report" % (v["site"], period)), "body": v["stats_text"],
              "text": v["stats_text"], "tags": "bar_chart"})
    return v


def board_vars(p, fmt, sample=False):
    rng = p["live"]["range"]
    F = figures(rng, p["mode"] == "public", board=True, fmt=fmt)
    health = F.get("_health", "up")
    v = base_vars(p, fmt, {"down": "critical", "degraded": "warning"}.get(health, "info"),
                  {"down": "critical", "degraded": "warning"}.get(health, "ok"), sample)
    v.update(_figure_vars(p, "live", F, fmt))
    e = _esc(fmt)
    sites = F.get("_sites") or []
    line = {"up": "All systems operational", "degraded": "%d of %d services down" % (F.get("_down", 0), F.get("_total", 0)),
            "down": "Major outage"}[health]
    state = lambda s: ("Up · %.0f ms" % s["ms"]) if s["ok"] and s["ms"] else "Up" if s["ok"] else "Down"
    svc = [{"name": e(s["k"]), "value": "%s\n%s uptime" % (state(s), _pct(s.get("uptime", 100.0))), "inline": True}
           for s in sites[:23]]
    svc_md = "\n".join("**%s** · %s · %s" % (e(s["k"]), state(s).lower(), _pct(s.get("uptime", 100.0))) for s in sites[:23])
    # a status page: the services, then what happened in the board's range
    svc.append({"name": "Recent incidents", "value": _cut(F.get("incidents") or "", 1024), "inline": False})
    svc_md += "\n**Recent incidents**\n" + (F.get("incidents") or "")
    status = p["live"]["style"] == "status"
    v.update({"event": "live", "status_emoji": STATE_EMOJI[health], "status_line": line, "health": health,
              "interval": str(p["live"]["interval"]), "range_label": RANGES[rng],
              "services_fields": svc, "services_md": svc_md,
              "board_fields": svc if status else v["stats_fields"], "board_md": svc_md if status else v["stats_md"],
              "subject": e("[%s] %s" % (v["site"], line)), "body": svc_md if status else v["stats_text"]})
    v["text"] = v["body"]
    return v


def test_vars(p, fmt, requested_by="owner"):
    v = base_vars(p, fmt, "info", "ok")
    e = _esc(fmt)
    v.update({"event": "test", "requested_by": e(requested_by), "subject": e("[%s] Test message" % v["site"]),
              "body": e("This is a test from %s, sent by %s. The webhook works." % (v["site"], requested_by)),
              "figures": {}, "tags": "white_check_mark"})
    v["text"] = v["body"]
    return v


def sample_rows():
    host = sorted(public_hosts())[0] if public_hosts() else "status.example.com"
    now = time.time()
    return [{"id": 0, "ts": now - 60, "kind": "health", "severity": "critical", "title": "Service down: %s" % host,
             "detail": "timed out", "key": "origin:%s:down:1" % host},
            {"id": 0, "ts": now - 120, "kind": "login", "severity": "warning", "title": "20 failed logins from 203.0.113.7",
             "detail": "Last attempted user name: 'admin'. The address is locked out after 8 failures in 15 minutes.",
             "key": "loginfail:203.0.113.7:20"},
            {"id": 0, "ts": now - 180, "kind": "media", "severity": "warning", "title": "Media tool missing: gpu",
             "detail": "Install it with media/install.ps1; affected files stay held or unscanned.", "key": "media:gpu"}]


def sample_vars(p, fmt, event, variant="down", user="owner"):
    """Preview data: sample alerts and status changes, this instance's real figures for the report and board."""
    public = p["mode"] == "public"
    if event == "alert":
        rows = [r for r in (public_row(r) if public else r for r in sample_rows()) if r]
        return alert_vars(p, fmt, rows or [dict(sample_rows()[0], title="High error rate", detail="", key="errspike")], True)
    if event == "status":
        host = sorted(public_hosts())[0] if public_hosts() else "status.example.com"
        now, up = time.time(), variant == "up"
        st = {"service": host, "state": variant if variant in STATE_WORD else "down", "ts": now - 60,
              "detail": "" if public or up else "GET https://%s/ timed out" % host, "downtime": "12 min" if up else "",
              "reason": "Timeout", "start": now - 60 - (720 if up else 0), "end": now - 60 if up else None,
              "severity": "info" if up else "warning"}
        return status_vars(p, fmt, st, True)
    if event == "digest":
        return digest_vars(p, fmt, sample=True)
    if event == "live":
        return board_vars(p, fmt, True)
    return test_vars(p, fmt, user)


# ---------------------------------------------------------------- sending

class HookError(RuntimeError):
    def __init__(self, msg, code=0):
        super().__init__(msg)
        self.code = code


def _http(url, method, data, headers, kind):
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise HookError("%s webhook: only http(s) URLs" % kind)
    import files  # here, not at the top: files imports core like we do, and this keeps start-up order untouched
    req = urllib.request.Request(url, data=data, method=method, headers=dict({"User-Agent": "Theriac/1"}, **headers))
    try:  # the pinned opener refuses loopback / private / metadata addresses, also after DNS tricks and redirects
        with files._pinned_opener().open(req, timeout=15) as r:
            return r.read(256 * 1024)
    except urllib.error.HTTPError as e:
        why = ""
        if e.code in (400, 429):  # Discord says which field it refused, or how long to wait; never echoes the token
            try:
                why = e.read(400).decode("utf-8", "replace")
            except Exception:
                pass
        raise HookError("%s webhook answered %s%s" % (kind, e.code, (": " + re.sub(r"\s+", " ", why)[:300]) if why else ""), e.code)


def _with_query(url, **add):
    u = urllib.parse.urlsplit(url)
    q = [(k, v) for k, v in urllib.parse.parse_qsl(u.query) if k not in add] + [(k, v) for k, v in add.items() if v]
    return urllib.parse.urlunsplit((u.scheme, u.netloc, u.path, urllib.parse.urlencode(q), ""))


def header_value(v):
    """One line of ASCII. Titles carry visitor-chosen text (a gate user name, a path); a line break in a header
    makes http.client refuse the whole request, and with it every alert batched with the offending one."""
    return re.sub(r"[\x00-\x1f\x7f]+", " ", str(v or "").encode("ascii", "replace").decode()).strip()


def post(url, fmt, body, method="POST", target=None):
    """Send a rendered body. Returns the parsed answer for Discord's ?wait=true, else None."""
    if fmt == "ntfy":
        headers = {"Content-Type": "text/plain; charset=utf-8"}
        for k, h in (("title", "Title"), ("priority", "Priority"), ("tags", "Tags")):
            if body.get(k):
                headers[h] = header_value(body[k])[:250]
        if _url(body.get("click")):
            headers["Click"] = header_value(body["click"])
        data = str(body.get("message") or body.get("title") or "Theriac").encode()
    else:
        headers, data = {"Content-Type": "application/json"}, json.dumps(body, ensure_ascii=False).encode("utf-8")
    raw = _http(target or url, method, data, headers, fmt)
    try:
        return json.loads(raw) if raw else None
    except ValueError:
        return None


def send(url, event, vals, p=None, hid=None):
    """Render event `event` for this hook and post it."""
    hid = hid or hook_id(url)
    p = p or profile(hid)
    fmt = fmt_of(url, p)
    body = render(fmt, event, vals, p["templates"].get(event), p=p)
    post(url, fmt, body)


# ---------------------------------------------------------------- what alerts.py calls

def deliver_alerts(url, rows, minsev):
    """New alert rows for one hook: status changes on their own, the rest as one batch. Returns the ids sent."""
    hid = hook_id(url)
    p = profile(hid)
    fmt, ev, public = fmt_of(url, p), p["events"], p["mode"] == "public"
    level = SEV.get(p["min_severity"], minsev) if p["min_severity"] else minsev
    statuses, batch, done = [], [], set()
    for r in rows:
        if ev["status"]:
            st = status_of(r, public)
            if st:
                statuses.append((r, st))
                continue
            if _classify(r) and public:
                continue  # a non-public service: not for this channel
        if not ev["alert"] or SEV.get(r["severity"], 0) < level:
            continue
        r2 = public_row(r) if public else r
        if r2:
            batch.append(r2)
    for i, (r, st) in enumerate(statuses[:8]):
        if i:
            time.sleep(0.5)  # Discord: 5 messages per 2 seconds per webhook
        send(url, "status", status_vars(p, fmt, st), p, hid)
        done.add(r["id"])
    if batch:
        send(url, "alert", alert_vars(p, fmt, batch), p, hid)
        done |= {r["id"] for r in batch}
    return done


def deliver_digest(url, weekly):
    hid = hook_id(url)
    p = profile(hid)
    if not p["events"]["digest"]:
        return False
    send(url, "digest", digest_vars(p, fmt_of(url, p), weekly), p, hid)
    return True


def deliver_test(url, requested_by):
    hid = hook_id(url)
    p = profile(hid)
    send(url, "test", test_vars(p, fmt_of(url, p), requested_by), p, hid)
    return True


# ---------------------------------------------------------------- the live board (Discord: one message, edited)

def _msg_url(url, msg):
    u = urllib.parse.urlsplit(url)
    q = [(k, v) for k, v in urllib.parse.parse_qsl(u.query) if k == "thread_id"]
    return urllib.parse.urlunsplit((u.scheme, u.netloc, u.path.rstrip("/") + "/messages/" + str(msg), urllib.parse.urlencode(q), ""))


def board_state(hid):
    db = connect()
    try:
        return get_meta(db, "hooklive:" + hid) or {}
    finally:
        db.close()


def _board_save(hid, state):
    db = connect()
    try:
        with db:
            set_meta(db, "hooklive:" + hid, state)
    finally:
        db.close()


def update_board(url, p=None, repost=False):
    """Edit the board message in place; post a new one the first time, after it was deleted, or on repost (the old
    one is deleted then, so the board moves to the bottom of the channel)."""
    hid = hook_id(url)
    p = p or profile(hid)
    if fmt_of(url, p) != "discord":
        raise HookError("the live board needs a Discord webhook: other services can't edit a message")
    body = render("discord", "live", board_vars(p, "discord"), p["templates"].get("live"), p=p)
    state = board_state(hid)
    if state.get("msg") and not repost:
        edit = {k: v for k, v in body.items() if k not in ("username", "avatar_url", "thread_name", "flags")}
        try:
            post(url, "discord", edit, "PATCH", _msg_url(url, state["msg"]))
            _board_save(hid, dict(state, ts=time.time(), error=""))
            return "edited"
        except HookError as e:
            if e.code not in (404,):
                _board_save(hid, dict(state, error=str(e)[:300]))
                raise
    if state.get("msg") and repost:
        try:
            _http(_msg_url(url, state["msg"]), "DELETE", None, {}, "discord")
        except HookError:
            pass
    r = post(url, "discord", body, "POST", _with_query(url, wait="true")) or {}
    if not re.fullmatch(r"\d{5,25}", str(r.get("id") or "")):
        raise HookError("Discord didn't return the message id")
    _board_save(hid, {"msg": str(r["id"]), "ts": time.time(), "posted": time.time(), "error": ""})
    return "posted"


class LiveBoard(threading.Thread):
    daemon = True

    def __init__(self):
        super().__init__(name="webhooks-live")
        self.last, self.wake = {}, threading.Event()

    def tick(self):
        for url in urls():
            hid = hook_id(url)
            p = profile(hid)
            if not p["events"]["live"] or fmt_of(url, p) != "discord":
                continue
            if time.time() - self.last.get(hid, 0) < p["live"]["interval"] * 60 - 5:
                continue
            self.last[hid] = time.time()
            try:
                update_board(url, p)
            except Exception as e:
                log("webhooks: live board on %s failed: %s" % (urllib.parse.urlsplit(url).hostname, e))

    def run(self):
        time.sleep(40)
        while True:
            try:
                self.tick()
            except Exception:
                log("webhooks live board error:\n" + traceback.format_exc())
            self.wake.wait(20)
            self.wake.clear()


BOARD = LiveBoard()


def start(live, metrics, probes):
    global SNAP
    SNAP = (live, metrics, probes)
    BOARD.start()


# ---------------------------------------------------------------- the editor (Settings › Webhooks)

def state():
    hooks = []
    for u in urls():
        hid = hook_id(u)
        p = profile(hid)
        b = board_state(hid)
        hooks.append({"id": hid, "host": urllib.parse.urlsplit(u).hostname, "kind": hook_kind(u), "format": fmt_of(u, p),
                      "profile": p, "custom": bool((CFG.get("webhook_profiles") or {}).get(hid)),
                      "board": {"posted": b.get("posted"), "updated": b.get("ts"), "error": b.get("error", "")}})
    return {"hooks": hooks, "max": 5, "events": EVENTS, "blank": default_profile(), "fields": {k: {"label": v[0], "public": v[1]} for k, v in FIELDS.items()},
            "ranges": RANGES, "colors": COLORS,
            "defaults": {f: {"compact" if c else "normal": {e: default_template(f, e, {"look": {"compact": c}}) for e in EVENTS}
                             for c in (False, True)} for f in ("discord", "slack", "ntfy", "json")},
            "vars": VARS}


_COMMON = [("site", "This site's name"), ("brand", "The dashboard's name"), ("link", "Link (Look › Link, else the dashboard; public: Link only)"),
           ("username", "Bot name"), ("avatar_url", "Avatar"), ("thumbnail", "Thumbnail"), ("mention", "The mention, when this message's level calls for it"),
           ("color", "The colour for this message (a number)"), ("color_info", "Info colour"), ("color_warning", "Warning colour"),
           ("color_critical", "Critical colour"), ("color_ok", "OK colour"), ("color_accent", "This site's accent colour"),
           ("footer", "Footer text"), ("timestamp", "Now, ISO 8601 (empty with the timestamp off)"), ("iso", "Now, ISO 8601"),
           ("unix", "Now, Unix seconds: <t:{{unix}}:R> shows '2 minutes ago' in Discord"), ("severity", "info, warning or critical"),
           ("subject", "One-line title (plain)"), ("body", "The message as plain text"), ("mode", "full or public"),
           ("priority", "ntfy priority 3-5"), ("tags", "ntfy tags"), ("events", "What this hook gets, in words"), ("sample", "Set in previews and tests")]
_FIG = [("stats_fields", "The figures you picked, as embed fields (JSON)"), ("stats_md", "The figures as markdown lines"),
        ("figures", "Every figure this hook may see, as a JSON object")] + [(k, v[0]) for k, v in FIELDS.items()]
VARS = {
    "alert": _COMMON + [("summary", "The title, or 'n alerts: first title'"), ("title", "The first alert's title"),
                        ("description", "The detail (one alert) or the count and level (several)"), ("detail", "The first alert's detail (full only)"),
                        ("count", "How many alerts"), ("count_many", "Set when there is more than one"), ("emoji", "A coloured circle for the level (not used by default)"),
                        ("alerts_fields", "One embed field per alert (JSON)"), ("alerts_md", "One markdown line per alert")],
    "status": _COMMON + [("service", "The service (public: only public hosts, 'The website', 'Storage')"), ("state", "down, up or degraded"),
                         ("state_word", "down, back up or degraded"), ("emoji", "A coloured circle for the state (not used by default)"),
                         ("downtime", "How long it was down (when back)"), ("reason", "The cause: Timeout, HTTP 502, DNS failure, ..."),
                         ("started", "When the outage began"), ("resolved", "When it ended (back up only)"),
                         ("status_fields", "Started, Resolved, Duration and Cause as embed fields (JSON)"),
                         ("description", "One sentence: down since ... / back after ..."),
                         ("detail", "The probe's own error text (full only)"), ("since", "When the outage began, Unix seconds")],
    "digest": _COMMON + [("period", "Daily or Weekly"), ("span", "day or week"), ("range_label", "24 h or 7 days")] + _FIG,
    "live": _COMMON + [("status_emoji", "A coloured circle for the health (not used by default)"), ("status_line", "All systems operational, ..."),
                       ("health", "up, degraded or down"), ("interval", "Minutes between updates"), ("range_label", "The board's range"),
                       ("board_fields", "Figures (dashboard) or one field per service (status), JSON"), ("board_md", "The same as markdown"),
                       ("services_fields", "One embed field per service (JSON)"), ("services_md", "One line per service")] + _FIG,
    "test": _COMMON + [("requested_by", "Who sent the test")],
}

"""Which Theriac instance this process serves.

One code folder (this one) runs several sites. Everything a site owns lives in its *instance home*:

    <home>/strata.json                 config (site identity, ports, paths) - no secrets
    <home>/data/.env                   every secret (API keys, tokens, hashes), locked to this account
    <home>/data/                       strata.db, media.db, thumbnails, transform cache, process logs
    <home>/generated/cdn.caddy         the rendered CDN site its Caddyfile imports
    <home>/transform/transform.json    written by rules.py for Theriac Transform
    <home>/telemetry/telemetry.json    feed token + listen address of Theriac Telemetry
    <home>/media/media.json            written by media_rules.py for Theriac Media

The home is chosen by `--home <dir>` on the command line or the STRATA_HOME environment variable (the first one
wins), else this code folder itself. It is exported to STRATA_HOME so the processes Theriac starts (media.py,
worker.py) serve the same instance.
"""
import json
import os
import re
import socket
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

CODE = os.path.dirname(os.path.abspath(__file__))


def public_dashboard_origin(value):
    """Normalize an optional HTTPS dashboard origin. Return None for invalid input."""
    value = str(value or "").strip()
    if not value:
        return ""
    if not re.fullmatch(r"(?i)https://[a-z0-9.-]+(?::[0-9]{1,5})?/?", value):
        return None
    url = urlsplit(value)
    host = url.hostname
    if len(host) > 253 or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                                  for label in host.split(".")):
        return None
    try:
        port = url.port
    except ValueError:
        return None
    if port == 0:
        return None
    return "https://" + host + (":%d" % port if port not in (None, 443) else "")


def _from_argv(argv):
    for i, a in enumerate(argv):
        if a == "--home" and i + 1 < len(argv):
            return argv[i + 1]
        if a.startswith("--home="):
            return a.split("=", 1)[1]
    return None


def resolve():
    h = _from_argv(sys.argv) or os.environ.get("STRATA_HOME") or CODE
    return os.path.normpath(os.path.abspath(h))


HOME = resolve()
os.environ["STRATA_HOME"] = HOME
os.environ.setdefault("STRATA_MEDIA_CONFIG", os.path.join(HOME, "media", "media.json"))


def home(*parts):
    """A path inside the instance home."""
    return os.path.join(HOME, *parts)


def code(*parts):
    """A path inside the shared code folder."""
    return os.path.join(CODE, *parts)


def stats_appearance(value, default_accent="", watermark=True):
    """Allow only the dashboard appearance values supported by the public stats page."""
    src = value if isinstance(value, dict) else {}
    choices = {
        "theme": ("auto", "light", "dark"), "lookUi": ("classic", "modern"),
        "lookPalette": ("slate", "graphite", "amoled", "mocha", "forest", "violet", "custom"),
        "density": ("normal", "compact", "comfy"), "font": ("archivo", "system", "mono"),
        "lookBg": ("none", "solid", "dots", "grid", "blueprint", "diagonal", "waves", "hex", "grain"),
    }
    result = {k: src.get(k) if src.get(k) in options else options[0] for k, options in choices.items()}
    if not isinstance(default_accent, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", default_accent):
        default_accent = ""
    for key, default in (("accent", default_accent.lower()), ("lookTint", "#6d5dfc"), ("lookBgColor", "")):
        color = src.get(key)
        result[key] = color.lower() if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", color) else default
    for key, default, low, high in (("radius", 1, 0, 2), ("lookInk", 10, 2, 40), ("lookGlass", 62, 20, 100)):
        number = src.get(key)
        result[key] = number if type(number) is int and low <= number <= high else default
    result["watermark"] = bool(src.get("watermark", watermark))
    return result


# ---------------------------------------------------------------- listeners: one process per port

class ExclusiveHTTPServer(ThreadingHTTPServer):
    """A listener only one process can hold. http.server turns SO_REUSEADDR on, and on Windows that lets a second
    copy of a service (a scheduled task started twice) bind the same port and take part of its requests unnoticed;
    with SO_EXCLUSIVEADDRUSE the second copy gets "address in use" instead. A restart still rebinds at once, even
    with closed connections lingering in TIME_WAIT. Elsewhere SO_REUSEADDR stays: there it never shares a live port,
    it only lets a restart rebind over TIME_WAIT."""
    daemon_threads = True
    allow_reuse_address = os.name != "nt"
    # Every connection gets a thread of its own. Without a socket timeout an idle or trickling client pins that
    # thread for good (a handler that sets its own `timeout` still wins: StreamRequestHandler.setup applies it), and
    # past max_threads the accept loop waits for a free slot instead of spawning more: the backlog absorbs a burst.
    request_timeout = 60
    max_threads = 256

    def __init__(self, *a, **kw):
        self._slots = threading.BoundedSemaphore(self.max_threads)
        super().__init__(*a, **kw)

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def get_request(self):
        conn, addr = super().get_request()
        conn.settimeout(self.request_timeout)
        return conn, addr

    def process_request(self, request, client_address):
        self._slots.acquire()
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()


class TTLCache:
    """Answers of a slow upstream (the feed, the statistics builder), kept `ttl` seconds per key. One caller per
    key computes while the others for that key wait and share its answer; other keys never wait on it. A failure
    is remembered for fail_ttl seconds, so an upstream that is down costs one attempt per few seconds instead of one
    per request; with stale=True the last good answer is served meanwhile."""

    def __init__(self, fail_ttl=5):
        self.fail_ttl = fail_ttl
        self.lock = threading.Lock()
        self.locks, self.v, self.err = {}, {}, {}

    def get(self, key, ttl, fn, stale=False):
        with self.lock:
            key_lock = self.locks.setdefault(key, threading.Lock())
        with key_lock:
            hit, err = self.v.get(key), self.err.get(key)
            if hit and time.time() - hit[0] < ttl:
                return hit[1]
            if not (err and time.time() - err[0] < self.fail_ttl):
                try:
                    val = fn()
                except Exception as e:
                    err = self.err[key] = (time.time(), e)
                else:
                    self.err.pop(key, None)
                    self.v[key] = (time.time(), val)
                    return val
            if stale and hit:
                return hit[1]
            raise err[1]


# ---------------------------------------------------------------- secrets: <home>/data/.env

# Every secret of an instance lives in <home>/data/.env, never in strata.json or the JSON files Theriac writes for its
# helper processes. Highest source first: the process environment (set on the machine) > data/.env > a leftover in
# strata.json (moved into data/.env on the next start). Config path -> variable name; JSON ones hold lists.
SECRETS = {
    ("cloudflare", "api_token"): "CF_API_TOKEN",          # renamed by instance.token_env, see secret_name()
    ("sign_secret",): "STRATA_SIGN_SECRET",
    ("feed_token_hash",): "STRATA_FEED_TOKEN_HASH",
    ("auth", "cookie_secret"): "STRATA_COOKIE_SECRET",
    ("auth", "password_hash"): "STRATA_PASSWORD_HASH",
    ("auth", "cors_password_hash"): "STRATA_CORS_PASSWORD_HASH",
    ("auth", "totp_secret"): "STRATA_TOTP_SECRET",
    ("auth", "recovery"): "STRATA_RECOVERY_HASHES",
    ("auth", "api_keys"): "STRATA_API_KEYS",
    ("alerts", "resend_api_key"): "STRATA_RESEND_API_KEY",
    ("alerts", "smtp", "password"): "STRATA_SMTP_PASSWORD",
    ("alerts", "webhooks"): "STRATA_WEBHOOKS",           # the URLs carry their tokens (Discord, Slack, ntfy)
    ("media", "admin_token"): "STRATA_MEDIA_ADMIN_TOKEN",
    ("usage", "key"): "STRATA_USAGE_KEY",                 # erases this instance's usage statistics at the collector
}
JSON_SECRETS = {("auth", "recovery"), ("auth", "api_keys"), ("alerts", "webhooks")}
FEED_TOKEN = "STRATA_FEED_TOKEN"                          # the telemetry token itself (feed.py, telemetry.py)
_ENV_LINE = re.compile(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$")


def env_path(home_dir=None):
    return os.path.join(home_dir or HOME, "data", ".env")


def env_read(path=None):
    """data/.env as {NAME: value}. NAME=value lines; '#' starts a comment line; one pair of matching outer quotes
    is removed; nothing is expanded. A missing file is empty."""
    out = {}
    try:
        with open(path or env_path(), encoding="utf-8-sig") as f:
            for line in f:
                m = None if line.lstrip().startswith("#") else _ENV_LINE.match(line)
                if m:
                    v = m.group(2)
                    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                        v = v[1:-1]
                    out[m.group(1)] = v
    except FileNotFoundError:
        pass
    return out


def env_get(name, path=None):
    """One secret, machine environment first: (value, "machine" | "env" | "")."""
    if os.environ.get(name):
        return os.environ[name], "machine"
    v = env_read(path).get(name)
    return (v, "env") if v else ("", "")


def env_write(updates, path=None):
    """Set (str) or remove (None / "") variables in data/.env. Every other line and comment stays as it is; the file
    is replaced atomically and locked down before it takes the real name (lock_down)."""
    path = path or env_path()
    for k, v in updates.items():
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", k) or (v and re.search(r"[\r\n\x00]", v)):
            raise ValueError("refusing to write %s to .env" % k)
    try:
        with open(path, encoding="utf-8-sig") as f:
            lines = f.read().splitlines()
    except FileNotFoundError:
        lines = []
    todo, out = dict(updates), []
    for line in lines:
        m = None if line.lstrip().startswith("#") else _ENV_LINE.match(line)
        if m and m.group(1) in todo:
            v = todo.pop(m.group(1))
            if v:
                out.append('%s="%s"' % (m.group(1), v))   # always quoted: env_read strips exactly one pair
            continue
        out.append(line)
    out += ['%s="%s"' % (k, v) for k, v in todo.items() if v]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    if os.path.exists(tmp):
        os.remove(tmp)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out) + "\n")
    lock_down(tmp)
    os.replace(tmp, path)   # a rename on one volume keeps the file's ACL / mode
    lock_down(path)


def lock_down(path):
    """Only this account, SYSTEM and the Administrators group may open the file (Windows: inheritance removed, those
    three granted full control); owner-only 0600 elsewhere. Raises if Windows refuses, so a caller never believes an
    unprotected file is protected."""
    if os.name != "nt":
        os.chmod(path, 0o600)
        return
    import subprocess
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    me = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"], capture_output=True, text=True, creationflags=flags, timeout=15)
    sid = re.search(r"S-1-[\d-]+", me.stdout or "")
    grants = ["*S-1-5-18:F", "*S-1-5-32-544:F"] + (["*%s:F" % sid.group(0)] if sid else [])
    r = subprocess.run(["icacls", path, "/inheritance:r", "/grant:r"] + grants, capture_output=True, text=True,
                       creationflags=flags, timeout=15)
    if r.returncode:
        raise OSError("icacls could not lock down %s: %s" % (path, (r.stdout + r.stderr).strip()[:200]))


def secret_name(path, cfg=None):
    if path == ("cloudflare", "api_token"):
        return ((cfg or {}).get("instance") or {}).get("token_env") or "CF_API_TOKEN"
    return SECRETS[path]


def _walk(d, path, pop=False):
    for k in path[:-1]:
        d = d.get(k) if isinstance(d, dict) else None
    if not isinstance(d, dict) or path[-1] not in d:
        return False, None
    return True, (d.pop(path[-1]) if pop else d[path[-1]])


def split_secrets(d, cfg=None):
    """Take every secret out of the config dict `d` (in place): {variable name: .env text, "" to remove}."""
    found = {}
    for path in SECRETS:
        there, v = _walk(d, path, pop=True)
        if there:
            if path in JSON_SECRETS:
                found[secret_name(path, cfg or d)] = json.dumps(v, separators=(",", ":")) if v else ""
            else:
                found[secret_name(path, cfg or d)] = str(v or "")
    return found


def overlay_secrets(cfg, path=None):
    """Put the secrets from the machine environment and data/.env into the config dict (in place)."""
    env = env_read(path)
    for p in SECRETS:
        name = secret_name(p, cfg)
        raw = os.environ.get(name) or env.get(name)
        if not raw:
            continue
        if p in JSON_SECRETS:
            try:
                raw = json.loads(raw)
            except ValueError:
                continue
        d = cfg
        for k in p[:-1]:
            d = d.setdefault(k, {})
        d[p[-1]] = raw
    return cfg

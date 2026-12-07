"""Verification suite for security hardening, compression, bundling, brand resizing, and auth UX upgrades.

Starts its own isolated temporary Strata instance on ephemeral loopback ports (never touching 8090/8091/8190).
"""
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
import urllib.request

TESTS = os.path.dirname(os.path.abspath(__file__))
CODE = os.path.dirname(TESTS)
VENDOR = os.path.join(CODE, "vendor")
if VENDOR not in sys.path:
    sys.path.insert(0, VENDOR)
if CODE not in sys.path:
    sys.path.insert(0, CODE)

import brotli  # noqa: E402
from PIL import Image  # noqa: E402


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _stub_caddy(bindir):
    os.makedirs(bindir, exist_ok=True)
    stub = os.path.join(bindir, "caddy_stub.py")
    with open(stub, "w", encoding="utf-8") as f:
        f.write(
            'import sys\nargs = sys.argv[1:]\n'
            'if args[:1] == ["hash-password"]:\n    sys.stdin.read()\n    print("$2a$11$" + "x" * 53)\n'
            'elif args[:1] == ["version"]:\n    print("v2.10.2 h1:stub")\n'
            'else:\n    print("Valid configuration")\n'
        )
    if os.name == "nt":
        exe = os.path.join(bindir, "caddy.cmd")
        with open(exe, "w", encoding="utf-8") as f:
            f.write('@"%s" "%s" %%*\r\n' % (sys.executable, stub))
    else:
        exe = os.path.join(bindir, "caddy")
        with open(exe, "w", encoding="utf-8") as f:
            f.write("#!%s\n%s\n" % (sys.executable, open(stub).read()))
        os.chmod(exe, 0o755)
    return exe


class HardeningUnitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp(prefix="strata-scratchpad-hard-")
        cls.home = os.path.join(cls.root, "home")
        os.makedirs(os.path.join(cls.home, "generated"), exist_ok=True)
        os.makedirs(os.path.join(cls.home, "files"), exist_ok=True)
        os.makedirs(os.path.join(cls.home, "data"), exist_ok=True)
        cls.port = _free_port()
        with open(os.path.join(cls.home, "Caddyfile"), "w", encoding="utf-8") as f:
            f.write("# stub\n")
        cfg = {
            "instance": {"id": "hardtest", "name": "hard.example.com", "prefix": "hard_strata",
                         "dry_run": True, "update_repo": "Sanedish/corium", "cdn_listen": ":%d" % _free_port()},
            "listen": "127.0.0.1:%d" % cls.port,
            "feed_listen": "127.0.0.1:%d" % _free_port(),
            "transform_listen": "127.0.0.1:%d" % _free_port(),
            "gate_listen": "127.0.0.1:%d" % _free_port(),
            "media": {"listen": "127.0.0.1:%d" % _free_port()},
            "caddy_exe": _stub_caddy(os.path.join(cls.root, "bin")),
            "caddyfile": os.path.join(cls.home, "Caddyfile"),
            "caddy_metrics": "http://127.0.0.1:1/metrics",
            "cloudflared_metrics": "http://127.0.0.1:1/metrics",
            "cloudflared_config": os.path.join(cls.home, "cloudflared.yml"),
            "access_log": os.path.join(cls.home, "data", "access.log"),
            "storage_paths": [os.path.join(cls.home, "files")],
            "public": {"hosts": ["cdn.hard.example.com"]},
            "auth": {"user": "dev", "password_hash": ""},
        }
        with open(os.path.join(cls.home, "strata.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f)
        os.environ["STRATA_HOME"] = cls.home
        import auth  # noqa: E402
        import core  # noqa: E402
        os.makedirs(os.path.dirname(core.DB_PATH), exist_ok=True)
        core.init_db()
        import strata  # noqa: E402
        cls.strata = strata
        cls.core = core
        cls.auth = auth

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.root, ignore_errors=True)

    def _fake_handler(self, peer_ip, headers=None):
        h = self.strata.Handler.__new__(self.strata.Handler)
        h.client_address = (peer_ip, 55555)
        h.headers = headers or {}
        return h

    def test_client_ip_and_secure_proxy_trust(self):
        h_ext = self._fake_handler("203.0.113.5", {
            "X-Forwarded-For": "1.2.3.4, 127.0.0.1",
            "X-Forwarded-Proto": "https",
        })
        self.assertEqual(h_ext.client_ip(), "203.0.113.5")
        self.assertFalse(h_ext.secure())

        h_lo = self._fake_handler("127.0.0.1", {
            "X-Forwarded-For": "198.51.100.2, 203.0.113.9, 127.0.0.1",
            "X-Forwarded-Proto": "https",
        })
        self.assertEqual(h_lo.client_ip(), "203.0.113.9")
        self.assertTrue(h_lo.secure())

        h_lo2 = self._fake_handler("::1", {"X-Forwarded-For": "198.51.100.7, ::1, 127.0.0.1"})
        self.assertEqual(h_lo2.client_ip(), "198.51.100.7")

    def test_sec_fetch_site_checks(self):
        h = self._fake_handler("127.0.0.1", {
            "Host": "127.0.0.1:%d" % self.port,
            "Origin": "http://127.0.0.1:%d" % self.port,
            "X-Strata": "1",
            "Sec-Fetch-Site": "cross-site",
        })
        self.assertFalse(h.csrf_ok())
        self.assertFalse(h.form_origin_ok())

        h_ok = self._fake_handler("127.0.0.1", {
            "Host": "127.0.0.1:%d" % self.port,
            "Origin": "http://127.0.0.1:%d" % self.port,
            "X-Strata": "1",
            "Sec-Fetch-Site": "same-origin",
        })
        self.assertTrue(h_ok.csrf_ok())
        self.assertTrue(h_ok.form_origin_ok())

    def test_newer_release_requires_https(self):
        repo = self.strata.CFG["instance"].get("update_repo") or "Sanedish/corium"
        self.strata.CFG["instance"]["update_repo"] = repo
        db = self.core.connect()
        try:
            self.core.set_meta(db, "latest_release", {
                "repo": repo, "tag": "v99.0.0", "url": "javascript:alert(1)"
            })
            db.commit()
            self.assertIsNone(self.strata.newer_release())

            self.core.set_meta(db, "latest_release", {
                "repo": repo, "tag": "v99.0.0", "url": "http://github.com/Sanedish/corium"
            })
            db.commit()
            self.assertIsNone(self.strata.newer_release())

            self.core.set_meta(db, "latest_release", {
                "repo": repo, "tag": "v99.0.0", "url": "https://github.com/Sanedish/corium/releases/tag/v99.0.0"
            })
            db.commit()
            rel = self.strata.newer_release()
            self.assertEqual(rel, {"tag": "v99.0.0", "url": "https://github.com/Sanedish/corium/releases/tag/v99.0.0"})
        finally:
            db.close()

    def test_named_release_uses_numeric_update_comparisons(self):
        major, minor, patch = self.core.version_tuple(self.core.VERSION)
        next_tag = f"v{major}.{minor}.{patch + 1}"
        repo = self.core.CFG["instance"]["update_repo"]
        url = f"https://github.com/{repo}/releases/latest"
        db = self.core.connect()
        try:
            for tag in ("v0.5.1", "v" + self.core.VERSION, next_tag):
                with self.subTest(tag=tag):
                    with db:
                        self.core.set_meta(db, "latest_release", {"repo": repo, "tag": tag, "url": url})
                    info = self.strata.instance_info()
                    self.assertEqual(info["version"], self.core.VERSION)
                    self.assertEqual(info["release_name"], self.core.RELEASE_NAME)
                    self.assertEqual(info["release_theme"], self.core.RELEASE_THEME)
                    badge = self.strata.page_vars()["<!--VERSION-->"]
                    self.assertIn(f"Theriac {self.core.VERSION} · {self.core.RELEASE_NAME}", badge)
                    if tag == next_tag:
                        self.assertEqual(info["update"], {"tag": tag, "url": url})
                        self.assertIn(f"{tag} available", badge)
                    else:
                        self.assertIsNone(info["update"])
                        self.assertNotIn("available", badge)
        finally:
            db.close()

    def test_pending_fail_attempt_lockout(self):
        store = self.auth.Sessions(1)
        tok = store.create("dev", "127.0.0.1", ttl=600, step="email")
        for _ in range(4):
            self.assertFalse(store.fail_attempt(tok))
            self.assertIsNotNone(store.get(tok))
        self.assertTrue(store.fail_attempt(tok))
        self.assertIsNone(store.get(tok))


class HardeningHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp(prefix="strata-scratchpad-http-")
        cls.home = os.path.join(cls.root, "home")
        os.makedirs(os.path.join(cls.home, "generated"), exist_ok=True)
        os.makedirs(os.path.join(cls.home, "files"), exist_ok=True)
        os.makedirs(os.path.join(cls.home, "data"), exist_ok=True)
        sys.path.insert(0, CODE)
        os.environ["STRATA_HOME"] = cls.home
        import auth  # noqa: E402
        cls.auth = auth
        cls.port = _free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.password = "correct horse battery staple 42"
        cls.totp_secret = auth.totp_secret()
        cls.recovery_codes, recovery_hashes = auth.recovery_codes()
        cfg = {
            "instance": {"id": "hardhttp", "name": "hard.example.com", "prefix": "hard_strata",
                         "dry_run": True, "cdn_listen": ":%d" % _free_port()},
            "listen": "127.0.0.1:%d" % cls.port,
            "feed_listen": "127.0.0.1:%d" % _free_port(),
            "transform_listen": "127.0.0.1:%d" % _free_port(),
            "gate_listen": "127.0.0.1:%d" % _free_port(),
            "media": {"listen": "127.0.0.1:%d" % _free_port()},
            "caddy_exe": _stub_caddy(os.path.join(cls.root, "bin")),
            "caddyfile": os.path.join(cls.home, "Caddyfile"),
            "caddy_metrics": "http://127.0.0.1:1/metrics",
            "cloudflared_metrics": "http://127.0.0.1:1/metrics",
            "cloudflared_config": os.path.join(cls.home, "cloudflared.yml"),
            "access_log": os.path.join(cls.home, "data", "access.log"),
            "storage_paths": [os.path.join(cls.home, "files")],
            "public": {"hosts": ["cdn.hard.example.com"]},
            "auth": {
                "user": "dev",
                "password_hash": auth.hash_password(cls.password),
                "totp_secret": cls.totp_secret,
                "recovery": recovery_hashes,
                "cors_password_hash": auth.hash_password("cors test pass 7"),
            },
        }
        with open(os.path.join(cls.home, "Caddyfile"), "w", encoding="utf-8") as f:
            f.write("# stub\n")
        with open(os.path.join(cls.home, "strata.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f)

        cls.log = open(os.path.join(cls.root, "server.log"), "w", encoding="utf-8")
        env = dict(os.environ, STRATA_HOME=cls.home)
        cls.proc = subprocess.Popen(
            [sys.executable, os.path.join(CODE, "strata.py"), "--home", cls.home],
            cwd=CODE, env=env, stdout=cls.log, stderr=subprocess.STDOUT,
        )
        import time
        deadline = time.time() + 30
        up = False
        while time.time() < deadline:
            if cls.proc.poll() is not None:
                break
            try:
                urllib.request.urlopen(cls.base + "/login", timeout=2).close()
                up = True
                break
            except Exception:
                time.sleep(0.2)
        if not up:
            cls.proc.terminate()
            cls.log.close()
            raise RuntimeError("strata.py failed to start:\n" + open(os.path.join(cls.root, "server.log")).read())

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.log.close()
        shutil.rmtree(cls.root, ignore_errors=True)

    def call(self, method, path, headers=None, body=None, cookies=None):
        h = {"Origin": self.base}
        if headers:
            h.update(headers)
        if cookies:
            h["Cookie"] = "; ".join("%s=%s" % (k, v) for k, v in cookies.items() if v)
        data = None
        if isinstance(body, dict) and h.get("Content-Type", "").startswith("application/x-www-form-urlencoded"):
            data = urllib.parse.urlencode(body).encode()
        elif isinstance(body, dict):
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        elif isinstance(body, bytes):
            data = body
        req = urllib.request.Request(self.base + path, data=data, headers=h, method=method)
        try:
            r = urllib.request.build_opener(_NoRedirect).open(req, timeout=10)
        except urllib.error.HTTPError as e:
            r = e
        raw = r.read()
        if (r.headers.get("Content-Encoding") or "").lower() == "br" and raw:
            dec = brotli.decompress(raw)
        elif (r.headers.get("Content-Encoding") or "").lower() == "gzip" and raw:
            import gzip
            dec = gzip.decompress(raw)
        else:
            dec = raw
        new_cookies = {}
        for c in (r.headers.get_all("Set-Cookie") or []):
            k, _, v = c.split(";", 1)[0].partition("=")
            new_cookies[k] = v
        return r.status, r.headers, dec, raw, new_cookies

    def login_session(self, use_recovery=False):
        st, h1, _, _, c = self.call(
            "POST", "/login",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            body={"user": "dev", "password": self.password},
        )
        self.assertEqual(st, 303)
        if h1.get("Location") == "/login/2fa":
            if use_recovery:
                code = self.recovery_codes.pop(0)
            else:
                import base64
                import hashlib
                import hmac
                import struct
                import time
                key = base64.b32decode(self.totp_secret.upper() + "=" * (-len(self.totp_secret) % 8))
                ctr = int(time.time() // 30)
                dig = hmac.new(key, struct.pack(">Q", ctr), hashlib.sha1).digest()
                off = dig[-1] & 0x0F
                code = "%06d" % ((struct.unpack(">I", dig[off:off + 4])[0] & 0x7FFFFFFF) % 1000000)
            st_2fa, _, _, _, c2 = self.call(
                "POST", "/login/2fa",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                body={"code": code},
                cookies=c,
            )
            self.assertEqual(st_2fa, 303)
            c.update(c2)
        self.assertIn("hard_strata_session", c)
        st2, h2, _, _, _ = self.call("GET", "/", cookies=c)
        if st2 == 303 and h2.get("Location") == "/privacy":
            st3, _, _, _, _ = self.call(
                "POST", "/privacy/accept",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                body={"accept": "yes"},
                cookies=c,
            )
            self.assertEqual(st3, 303)
        return c

    def test_robots_and_public_fonts(self):
        st, h, dec, _, _ = self.call("GET", "/robots.txt")
        self.assertEqual(st, 200)
        self.assertIn("text/plain", h.get("Content-Type", ""))
        self.assertEqual(dec.decode("utf-8"), "User-agent: *\nDisallow: /\n")

        for fp in ("/fonts/archivo-latin.woff2", "/fonts/inter-latin.woff2"):
            st, _, dec, _, _ = self.call("GET", fp)
            self.assertEqual(st, 200, fp)
            self.assertEqual(dec[:4], b"wOF2", fp)

    def test_login_page_and_csp_and_hsts(self):
        st, h, dec, _, _ = self.call("GET", "/login", headers={"Accept-Encoding": "br", "X-Forwarded-Proto": "https"})
        self.assertEqual(st, 200)
        self.assertEqual(h.get("Content-Encoding"), "br")
        self.assertEqual(h.get("Strict-Transport-Security"), "max-age=31536000")
        csp = h.get("Content-Security-Policy", "")
        self.assertIn("font-src 'self'", csp)
        self.assertIn("object-src 'none'", csp)
        self.assertIn("frame-src 'self'", csp)
        self.assertNotIn("fonts.googleapis.com", csp)
        self.assertNotIn("fonts.gstatic.com", csp)

        html_text = dec.decode("utf-8")
        self.assertIn('<meta name="description"', html_text)
        self.assertIn("<main ", html_text)
        self.assertIn("<h1>", html_text)
        self.assertIn("/auth.css?v=", html_text)
        self.assertIn('class="brand-logo', html_text)      # the site's brand.png, else the inline bar mark
        self.assertNotIn("fonts.googleapis.com", html_text)

    def test_bundles_compression_etag_immutable_and_brand_resize(self):
        cookies = self.login_session()
        st, h, dec, _, _ = self.call("GET", "/", headers={"Accept-Encoding": "br"}, cookies=cookies)
        self.assertEqual(st, 200)
        self.assertEqual(h.get("Content-Encoding"), "br")
        html_text = dec.decode("utf-8")
        self.assertIn("/_bundle/core.css?v=", html_text)
        self.assertIn("/_bundle/core.js?v=", html_text)
        self.assertIn('<h1 id="title"', html_text)
        self.assertNotIn("/vendor/codemirror/", html_text)
        self.assertNotIn("/custom.css", html_text)

        m_css = re.search(r"/_bundle/core\.css\?v=([a-f0-9]+)", html_text)
        m_js = re.search(r"/_bundle/core\.js\?v=([a-f0-9]+)", html_text)
        self.assertIsNotNone(m_css)
        self.assertIsNotNone(m_js)

        for path in ("/_bundle/core.css?v=" + m_css.group(1), "/_bundle/core.js?v=" + m_js.group(1), "/_bundle/codemirror.js"):
            st_b, h_b, _, _, _ = self.call("GET", path, headers={"Accept-Encoding": "br"}, cookies=cookies)
            self.assertEqual(st_b, 200, path)
            self.assertEqual(h_b.get("Content-Encoding"), "br", path)
            if "?v=" in path:
                self.assertIn("immutable", h_b.get("Cache-Control", ""), path)
            else:
                self.assertNotIn("immutable", h_b.get("Cache-Control", ""), path)
            etag = h_b.get("ETag")
            self.assertTrue(etag, path)
            st_304, _, dec_304, _, _ = self.call("GET", path, headers={"If-None-Match": etag}, cookies=cookies)
            self.assertEqual(st_304, 304, path)
            self.assertEqual(dec_304, b"")

        st_w, h_w, dec_w, _, _ = self.call("GET", "/brand.png?w=64", headers={"Accept": "image/webp"})
        self.assertEqual(st_w, 200)
        self.assertEqual(h_w.get("Content-Type"), "image/webp")
        self.assertIn("Accept", h_w.get("Vary", ""))
        with Image.open(io.BytesIO(dec_w)) as im:
            self.assertEqual(im.size, (64, 64))

        st_bare_w, h_bare_w, dec_bare_w, _, _ = self.call("GET", "/brand.png", headers={"Accept": "image/webp"})
        self.assertEqual(st_bare_w, 200)
        self.assertEqual(h_bare_w.get("Content-Type"), "image/webp")
        self.assertIn("Accept", h_bare_w.get("Vary", ""))
        with Image.open(io.BytesIO(dec_bare_w)) as im:
            self.assertEqual(im.size, (96, 96))

        st_p, h_p, dec_p, _, _ = self.call("GET", "/brand.png?w=64", headers={"Accept": "image/png"})
        self.assertEqual(st_p, 200)
        self.assertEqual(h_p.get("Content-Type"), "image/png")
        self.assertIn("Accept", h_p.get("Vary", ""))
        with Image.open(io.BytesIO(dec_p)) as im:
            self.assertEqual(im.size, (64, 64))

    def test_options_logout_csrf_and_ratelimits(self):
        st_opt, h_opt, _, _, _ = self.call("OPTIONS", "/api/me")
        self.assertEqual(st_opt, 204)
        self.assertEqual(h_opt.get("X-Content-Type-Options"), "nosniff")

        st_sfs_login, _, _, _, _ = self.call(
            "POST", "/login",
            headers={"Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "cross-site"},
            body={"user": "dev", "password": self.password},
        )
        self.assertEqual(st_sfs_login, 403)

        cookies = self.login_session(use_recovery=True)
        st_sfs_api, _, _, _, _ = self.call(
            "POST", "/api/prefs",
            headers={"X-Strata": "1", "Sec-Fetch-Site": "cross-site"},
            body={"prefs": {}},
            cookies=cookies,
        )
        self.assertEqual(st_sfs_api, 403)

        # Password endpoint rate-limited after repeated failures
        got_429_pw = False
        for _ in range(15):
            st_pw, _, _, _, _ = self.call(
                "POST", "/api/password",
                headers={"X-Strata": "1"},
                body={"current": "wrong password", "new": "a very strong new pass 99"},
                cookies=cookies,
            )
            if st_pw == 429:
                got_429_pw = True
                break
        self.assertTrue(got_429_pw, "Expected 429 rate limit on /api/password failures")

        # 2FA endpoint rate-limited after repeated failures
        got_429_2fa = False
        for _ in range(5):
            st_2f, _, _, _, _ = self.call(
                "POST", "/api/2fa/recovery",
                headers={"X-Strata": "1"},
                body={"code": "000000"},
                cookies=cookies,
            )
            if st_2f == 429:
                got_429_2fa = True
                break
        self.assertTrue(got_429_2fa, "Expected 429 rate limit on /api/2fa/recovery failures")

        # Logout clears cache + carries common headers
        st_lo, h_lo, _, _, _ = self.call("POST", "/logout", headers={"X-Strata": "1"}, body=b"", cookies=cookies)
        self.assertEqual(st_lo, 204)
        self.assertIn("no-store", h_lo.get("Cache-Control", ""))
        self.assertEqual(h_lo.get("X-Content-Type-Options"), "nosniff")


if __name__ == "__main__":
    unittest.main(verbosity=2)

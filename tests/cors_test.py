"""Cross-origin API use with the CORS password (auth.cors_password_hash) against the DEV instance on 127.0.0.1:8190.

run_all.py sets CORS_PASSWORD below as the instance's CORS password. Checks the preflight, that the password works
from another origin as "api:cors" (Bearer), that it never gets the root-only powers, that it is refused when the
request came through Cloudflare, and that no response allows credentials (cookies). Exit code 1 if any check fails."""
import json
import sys
import urllib.error
import urllib.request
sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from testenv import BASE, HOSTPORT, PORT  # noqa: E402,F401

CORS_PASSWORD = "cors test password 7"  # test value, set by run_all.py
ORIGIN = "http://192.168.1.77:3000"
results = []


def call(method, path, headers=None, body=None):
    h = {"Origin": ORIGIN}
    h.update(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers


def check(name, ok, detail=""):
    results.append(ok)
    print("%s %s%s" % ("PASS" if ok else "FAIL", name, "" if ok else "  -> %s" % detail))


key = {"Authorization": "Bearer " + CORS_PASSWORD}

s, _, h = call("OPTIONS", "/api/me", {"Access-Control-Request-Method": "POST",
                                      "Access-Control-Request-Headers": "authorization, content-type",
                                      "Access-Control-Request-Private-Network": "true"})
check("preflight answers 204", s == 204, s)
check("preflight allows any origin", h.get("Access-Control-Allow-Origin") == "*", dict(h))
check("preflight allows Authorization", "Authorization" in (h.get("Access-Control-Allow-Headers") or ""), dict(h))
check("preflight allows private network", h.get("Access-Control-Allow-Private-Network") == "true", dict(h))
check("preflight never allows credentials", not h.get("Access-Control-Allow-Credentials"), dict(h))

s, b, h = call("GET", "/api/me", key)
check("password works cross-origin", s == 200, (s, b[:200]))
check("API response carries Allow-Origin", h.get("Access-Control-Allow-Origin") == "*", dict(h))
check("API response never allows credentials", not h.get("Access-Control-Allow-Credentials"), dict(h))

s, b, _ = call("GET", "/api/drives", key)
check("password reaches ordinary routes", s == 200, (s, b[:200]))

s, b, _ = call("POST", "/api/prefs", key, {"prefs": {}})  # no X-Strata header: Bearer calls skip the CSRF check
check("password can POST without X-Strata", s != 403, (s, b[:200]))

s, b, _ = call("GET", "/api/accounts", key)
check("password has no root-only powers (accounts)", s == 403, (s, b[:200]))
s, b, _ = call("POST", "/api/ide/x/save", key, {})
check("password has no root-only powers (code)", s == 403, (s, b[:200]))

s, b, h = call("GET", "/api/me", dict(key, **{"Cf-Ray": "8a1b2c3d4e5f-FRA"}))
check("password refused through Cloudflare", s == 401, (s, b[:200]))
check("401 is still readable cross-origin", h.get("Access-Control-Allow-Origin") == "*", dict(h))

s, _, h = call("GET", "/login")
check("pages outside /api/ get no CORS headers", not h.get("Access-Control-Allow-Origin"), dict(h))

s, _, _ = call("POST", "/api/prefs", {"X-Strata": "1"}, {"prefs": {}})
check("no password, no access", s == 401, s)

sys.exit(0 if all(results) else 1)

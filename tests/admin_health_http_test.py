"""HTTP authorization and audit checks, against the disposable run_all instance only."""
import hashlib
import json
import secrets
import sqlite3
import sys
import time
import urllib.error
import urllib.request
sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from testenv import BASE, HOSTPORT, PORT  # noqa: E402,F401

DB = sys.argv[1]
assert 'scratchpad' in DB.replace('\\', '/'), 'disposable database required'


def session(user):
    token = secrets.token_urlsafe(32)
    with sqlite3.connect(DB) as db:
        db.execute('INSERT INTO session VALUES(?,?,?,?,?,?)',
                   [hashlib.sha256(token.encode()).hexdigest(), user, time.time() + 3600, '127.0.0.1', time.time(), 3600])
    return token


def call(method, path, token=None, bearer=None):
    headers = {'X-Strata': '1', 'Origin': BASE}
    if token:
        headers['Cookie'] = 'dev_strata_session=' + token
    if bearer:
        headers['Authorization'] = 'Bearer ' + bearer
    data = b'{}' if method == 'POST' else None
    if data:
        headers['Content-Type'] = 'application/json'
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


root, member = session('dev'), session('lena')
status, result = call('GET', '/api/system/health', root)
assert status == 200 and result['version'] and len(result['packages']) == 4, result
assert call('GET', '/api/system/health', member)[0] == 403
for path in ('/api/system/check-integrity', '/api/system/check-vulnerabilities', '/api/system/check-release'):
    assert call('POST', path, member)[0] == 403, path
    assert call('POST', path, bearer='cors test password 7')[0] == 403, path
status, result = call('POST', '/api/system/check-integrity', root)
assert status == 200 and result['integrity']['status'] == 'not configured', result
with sqlite3.connect(DB) as db:
    assert db.execute("SELECT count(*) FROM audit_event WHERE action='system.integrity-check' AND ok=1").fetchone()[0] >= 1
print('PASS system health authorization and audited integrity check')

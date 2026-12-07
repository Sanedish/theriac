"""HTTP security checks against tests/run_all.py's disposable scratchpad instance."""
import base64
import hashlib
import json
import secrets
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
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


def call(method, path, token=None, bearer=None, body=None, csrf=True):
    headers = {'Origin': BASE}
    if csrf: headers['X-Strata'] = '1'
    if token: headers['Cookie'] = 'dev_strata_session=' + token
    if bearer: headers['Authorization'] = 'Bearer ' + bearer
    data = None
    if method == 'POST':
        headers['Content-Type'] = 'application/json'
        data = json.dumps(body or {}).encode()
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            raw = response.read()
            return response.status, raw, response.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers


root, member = session('dev'), session('lena')
for path in ('/api/design?kind=login', '/api/automation'):
    assert call('GET', path, member)[0] == 403, path
    assert call('GET', path, bearer='cors test password 7')[0] == 403, path
for path in ('/api/design/preview-login', '/api/design/import-html', '/api/design/save', '/api/design/publish', '/api/design/install', '/api/design/uninstall', '/api/automation/retry', '/api/automation/destination'):
    assert call('POST', path, member)[0] == 403, path
    assert call('POST', path, bearer='cors test password 7')[0] == 403, path
assert call('POST', '/api/design/save', root, csrf=False)[0] == 403
assert call('POST', '/api/design/import-html', root, csrf=False, body={'html': '<p>Hi</p>'})[0] == 403
status, raw, _ = call('POST', '/api/design/import-html', root, body={'html': '<h1 style="color:#123456">Welcome</h1>'})
assert status == 200 and json.loads(raw)['nodes'][0]['tag'] == 'h1', raw
assert call('POST', '/api/design/import-html', root, body={'html': '<script>alert(1)</script>'})[0] == 400
# Brand assets are administrator-only and the favicon is served publicly with reset support.
ico = open('static/favicon.ico', 'rb').read()
favicon = base64.b64encode(ico).decode()
assert call('POST', '/api/branding', member, body={'favicon': favicon})[0] == 403
assert call('POST', '/api/branding', root, body={'favicon': base64.b64encode(b'not an icon').decode()})[0] == 415
status, raw, _ = call('POST', '/api/branding', root, body={'favicon': favicon})
assert status == 200 and json.loads(raw)['favicon']
assert call('GET', '/favicon.ico')[1] == ico
assert call('POST', '/api/branding', root, body={'favicon': ''})[0] == 200
assert not json.loads(call('GET', '/api/branding', root)[1])['favicon']
# Publishing appearance is explicit, administrator-only, and saves a public allowlist.
appearance = {'theme': 'dark', 'lookUi': 'modern', 'lookPalette': 'forest', 'accent': '#2F8660',
              'lookBg': 'image', 'bgImage': 'private image', 'density': 'compact', 'radius': 2}
assert call('POST', '/api/branding', member, body={'stats_appearance': appearance})[0] == 403
assert call('POST', '/api/branding', root, body={'stats_appearance': 'dark'})[0] == 400
assert call('POST', '/api/branding', root, csrf=False, body={'stats_appearance': appearance})[0] == 403
status, raw, _ = call('POST', '/api/branding', root, body={'stats_appearance': appearance})
assert status == 200 and json.loads(raw)['stats_appearance']
stored = json.loads((Path(DB).parent.parent / 'strata.json').read_text())['instance']['stats_appearance']
assert stored['theme'] == 'dark' and stored['lookPalette'] == 'forest' and stored['accent'] == '#2f8660'
assert stored['lookBg'] == 'none' and 'bgImage' not in stored
assert call('POST', '/api/branding', root, body={'stats_appearance': None})[0] == 200
assert not json.loads(call('GET', '/api/branding', root)[1])['stats_appearance']
assert call('GET', '/api/design/asset?name=grapes.min.js', root)[0] == 404
status, body, _ = call('POST', '/api/automation/destination', root, body={'destination': 'email', 'paused': True, 'max_attempts': 2})
assert status == 200 and any(d['id'] == 'email' and d['paused'] and d['max_attempts'] == 2 for d in json.loads(body)['destinations'])
assert call('POST', '/api/automation/destination', root, body={'destination': 'email', 'paused': False, 'max_attempts': 11})[0] == 400
project = {'nodes': [{'tag': 'h1', 'style': {'color': '#112233'},
                      'children': [{'tag': 'text', 'text': 'Safe <script>danger</script>'}]}], 'form_position': 'right'}
code, raw, _ = call('POST', '/api/design/save', root, body={'kind': 'login', 'project': project, 'expect': None})
assert code == 200, raw
revision = json.loads(raw)['draft']
assert call('POST', '/api/design/save', root, body={'kind': 'login', 'project': project, 'expect': None})[0] == 400
status, raw, _ = call('POST', '/api/design/preview-login', root, body={'project': project})
assert status == 200 and b'<input disabled' in json.loads(raw)['html'].encode()
assert call('POST', '/api/design/publish', root, body={'revision': revision})[0] == 200
code, page, headers = call('GET', '/login')
assert code == 200 and b'action="/login"' in page and b'name="password"' in page
assert b'class="login-design"' not in page and b'<script>danger' not in page
assert 'script-src' in headers.get('Content-Security-Policy', '')
assert call('POST', '/api/branding', root, body={'login_background': '#112233', 'login_accent': '#224466'})[0] == 200
code, branded, _ = call('GET', '/login')
assert code == 200 and b'#112233' in branded and b'#224466' in branded
assert call('POST', '/api/branding', root, body={'login_background': '', 'login_accent': ''})[0] == 200
assert call('POST', '/api/design/publish', root, body={'revision': None})[0] == 200
body = {'mount': 1, 'path': '/created-by-designer.html', 'text': 'first', 'create': True, 'exclusive_create': True}
assert call('POST', '/api/files/text', root, body=body)[0] == 200
assert call('POST', '/api/files/text', root, body=dict(body, text='second'))[0] == 409
status, raw, _ = call('GET', '/api/files/text?mount=1&path=%2Fcreated-by-designer.html', root)
assert status == 200 and json.loads(raw)['text'] == 'first'
print('PASS design and automation HTTP permissions, CSRF, safe login rendering and reset')

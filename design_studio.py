"""Optional visual editor and restricted, versioned page designs.

The editor's output is a data tree, never executable HTML. Login decoration is rendered in a sandbox;
Theriac owns the credential form. Installation is pinned to a reviewed npm tarball and per-file hashes.
"""
import base64
import hashlib
import html
from html.parser import HTMLParser
import io
import json
import os
import re
import sqlite3
import tarfile
import tempfile
import threading
import time
import urllib.request
import urllib.parse

import core

VERSION = '0.23.9'
URL = 'https://registry.npmjs.org/grapesjs/-/grapesjs-0.23.9.tgz'
TARBALL_SHA512 = 'YUJEETGQDSsz8pSyJCj68EPgYKThDZNoNA9+Lu10/XP/7no86gmKdS+F6kEyL49Yf8H1+KARIvH4K+1acXto3Q=='
ASSETS = {
    'grapes.min.js': ('package/dist/grapes.min.js', '559073c5114f8eb0f8cb788e64b2a204492eb6ecd3b720e3539341f3b2f2d7b9', 1200000),
    'grapes.min.css': ('package/dist/css/grapes.min.css', 'fb55e939b3349c280d68c0617dc87e56baa3eab55ea56a1855db9f5efcc7268d', 100000),
    'LICENSE': ('package/LICENSE', '1a7603ac82661e3ec4f0ad015e37f68ab62c85c725f07659b81760edb459ff8d', 10000),
}
TAGS = {'div', 'section', 'header', 'main', 'footer', 'p', 'h1', 'h2', 'h3', 'h4', 'span', 'strong', 'em', 'b', 'i', 'u', 's', 'ul', 'ol', 'li', 'br', 'img', 'a'}
STYLES = {'color', 'background-color', 'font-size', 'font-family', 'font-weight', 'font-style', 'line-height',
          'letter-spacing', 'text-align', 'text-decoration', 'padding', 'padding-top', 'padding-bottom', 'padding-left',
          'padding-right', 'margin', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right', 'width', 'max-width',
          'min-width', 'height', 'min-height', 'max-height', 'display', 'gap', 'flex', 'flex-direction', 'flex-wrap',
          'align-items', 'justify-content', 'border', 'border-width', 'border-style', 'border-color', 'border-radius',
          'opacity', 'box-shadow'}
MAX_PROJECT = 256 * 1024
INSTALL_LOCK = threading.Lock()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError('The package registry redirected the download; installation stopped')


def asset_dir():
    return os.path.join(core.HOME, 'data', 'design-editor', VERSION)


def safe_asset_dir():
    data_root = os.path.realpath(os.path.join(core.HOME, 'data'))
    expected = os.path.join(data_root, 'design-editor', VERSION)
    target = os.path.realpath(asset_dir())
    if os.path.normcase(target) != os.path.normcase(expected):
        raise ValueError('The editor directory must not redirect outside its instance data folder')
    return target


def asset(name):
    if name not in ASSETS:
        return None
    try:
        path = os.path.join(safe_asset_dir(), name)
        with open(path, 'rb') as f:
            data = f.read(ASSETS[name][2] + 1)
        if len(data) > ASSETS[name][2] or hashlib.sha256(data).hexdigest() != ASSETS[name][1]:
            return None
        return data
    except (OSError, ValueError):
        return None


def installed():
    return all(asset(name) is not None for name in ASSETS)


def install():
    with INSTALL_LOCK:
        return _install()


def _install():
    if installed():
        return
    req = urllib.request.Request(URL, headers={'User-Agent': 'Theriac-design-editor-installer'})
    with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as response:
        archive = response.read(5 * 1024 * 1024 + 1)
    if len(archive) > 5 * 1024 * 1024 or base64.b64encode(hashlib.sha512(archive).digest()).decode() != TARBALL_SHA512:
        raise ValueError('Downloaded editor did not match the pinned SHA-512 digest')
    data = {}
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tf:
        for name, (member, digest, limit) in ASSETS.items():
            entry = tf.getmember(member)
            if not entry.isfile() or entry.size > limit:
                raise ValueError('The editor archive has an invalid file')
            content = tf.extractfile(entry).read(limit + 1)
            if hashlib.sha256(content).hexdigest() != digest:
                raise ValueError('An editor file did not match its pinned SHA-256 digest')
            data[name] = content
    target = safe_asset_dir()
    os.makedirs(target, exist_ok=True)
    for name, content in data.items():
        fd, tmp = tempfile.mkstemp(prefix='.editor-', dir=target)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(content)
            os.replace(tmp, os.path.join(target, name))
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)


def uninstall():
    """Remove only the known optional assets; designs and published pages stay intact."""
    with INSTALL_LOCK:
        target = safe_asset_dir()
        for name in ASSETS:
            path = os.path.join(target, name)
            if os.path.lexists(path):
                os.unlink(path)
        if os.path.isdir(target):
            try:
                os.rmdir(target)  # leave any unrelated files untouched
            except OSError:
                pass


def validate(project):
    if not isinstance(project, dict) or set(project) - {'nodes', 'form_position', 'form_style'}:
        raise ValueError('Invalid design project')
    position = project.get('form_position', 'center')
    if position not in ('left', 'center', 'right'):
        raise ValueError('Invalid sign-in form position')
    form_style = project.get('form_style') or {}
    if not isinstance(form_style, dict) or (form_style and set(form_style) != {'background', 'text', 'accent', 'border', 'radius'}):
        raise ValueError('Invalid sign-in form style')
    if form_style:
        for key in ('background', 'text', 'accent', 'border'):
            if not isinstance(form_style[key], str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', form_style[key]):
                raise ValueError('Form colors must be six-digit hex values')
        radius = form_style['radius']
        if not isinstance(radius, int) or isinstance(radius, bool) or not 0 <= radius <= 32:
            raise ValueError('Form corner radius must be between 0 and 32 pixels')
    counter = [0]

    def node(value, depth):
        counter[0] += 1
        if counter[0] > 250 or depth > 12 or not isinstance(value, dict):
            raise ValueError('The design is too complex')
        tag = value.get('tag')
        if tag == 'text':
            if set(value) - {'tag', 'text'} or not isinstance(value.get('text'), str) or len(value['text']) > 12000:
                raise ValueError('Invalid text in design')
            return {'tag': 'text', 'text': value['text']}
        allowed_keys = {'tag', 'style', 'children'} | ({'src', 'alt'} if tag == 'img' else {'href'} if tag == 'a' else set())
        if tag not in TAGS or set(value) - allowed_keys:
            raise ValueError('Unsupported design element: %s' % str(tag)[:40])
        style = value.get('style') or {}
        children = value.get('children') or []
        if not isinstance(style, dict) or not isinstance(children, list) or (tag in ('br', 'img') and children):
            raise ValueError('Invalid design element')
        clean = {}
        for key, val in style.items():
            if key not in STYLES or not isinstance(val, str) or len(val) > 200:
                raise ValueError('Unsupported style: %s' % str(key)[:60])
            if not re.fullmatch(r'[A-Za-z0-9\s#.,%()\/+\-]+', val) or re.search(r'url\s*\(|expression\s*\(', val, re.I):
                raise ValueError('Unsafe style value for %s' % key)
            clean[key] = val
        result = {'tag': tag, 'style': clean, 'children': [node(x, depth + 1) for x in children]}
        if tag == 'img':
            src, alt = value.get('src'), value.get('alt', '')
            if not isinstance(src, str) or len(src) > 180000 or not isinstance(alt, str) or len(alt) > 200:
                raise ValueError('Invalid image')
            match = re.fullmatch(r'data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)', src)
            if not match:
                raise ValueError('Images must be embedded PNG, JPEG or WebP files')
            try:
                image_data = base64.b64decode(match.group(2), validate=True)
            except ValueError:
                raise ValueError('Invalid image encoding')
            signatures = {'png': image_data.startswith(b'\x89PNG\r\n\x1a\n'),
                          'jpeg': image_data.startswith(b'\xff\xd8\xff'),
                          'webp': image_data.startswith(b'RIFF') and image_data[8:12] == b'WEBP'}
            if len(image_data) > 128 * 1024 or not signatures[match.group(1)]:
                raise ValueError('Image type or size is invalid')
            result.update(src=src, alt=alt)
        if tag == 'a':
            href = value.get('href', '')
            if not isinstance(href, str) or len(href) > 2048 or re.search(r'[\x00-\x20\x7f\\]', href):
                raise ValueError('Invalid link address')
            url = urllib.parse.urlsplit(href)
            local = href.startswith('/') and not href.startswith('//') and not url.netloc and not url.scheme
            secure = url.scheme == 'https' and bool(url.hostname) and not url.username and not url.password
            if not (local or secure):
                raise ValueError('Links must use a local path or an https address')
            result['href'] = href
        return result

    nodes = project.get('nodes')
    if not isinstance(nodes, list):
        raise ValueError('Design elements must be a list')
    result = {'nodes': [node(n, 0) for n in nodes], 'form_position': position, 'form_style': form_style}
    if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > MAX_PROJECT:
        raise ValueError('The design is larger than 256 KB')
    return result



def import_html(source):
    """Parse a restricted HTML fragment into the same validated design tree as the editor."""
    if not isinstance(source, str) or len(source.encode('utf-8')) > MAX_PROJECT:
        raise ValueError('HTML must be a fragment smaller than 256 KB')

    class Fragment(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.root = []
            self.stack = []

        def handle_starttag(self, tag, attrs):
            if tag not in TAGS:
                raise ValueError('Unsupported HTML element: %s' % tag)
            attrs = dict(attrs)
            allowed = {'style'} | ({'src', 'alt'} if tag == 'img' else {'href'} if tag == 'a' else set())
            if set(attrs) - allowed:
                raise ValueError('Unsupported attribute on %s' % tag)
            styles = {}
            for item in (attrs.get('style') or '').split(';'):
                if not item.strip():
                    continue
                if ':' not in item:
                    raise ValueError('Invalid inline style')
                key, value = item.split(':', 1)
                styles[key.strip().lower()] = value.strip()
            node = {'tag': tag, 'style': styles, 'children': []}
            if tag == 'img':
                node.update(src=attrs.get('src', ''), alt=attrs.get('alt', ''))
            if tag == 'a':
                node['href'] = attrs.get('href', '')
            (self.stack[-1]['children'] if self.stack else self.root).append(node)
            if tag not in ('br', 'img'):
                self.stack.append(node)

        def handle_startendtag(self, tag, attrs):
            self.handle_starttag(tag, attrs)
            if tag not in ('br', 'img'):
                self.handle_endtag(tag)

        def handle_endtag(self, tag):
            if not self.stack or self.stack[-1]['tag'] != tag:
                raise ValueError('Mismatched HTML closing tag: %s' % tag)
            self.stack.pop()

        def handle_data(self, data):
            if data:
                (self.stack[-1]['children'] if self.stack else self.root).append({'tag': 'text', 'text': data})

        def handle_decl(self, decl):
            raise ValueError('Use an HTML fragment without a document declaration')

    parser = Fragment()
    parser.feed(source)
    parser.close()
    if parser.stack:
        raise ValueError('Close all HTML elements before adding them')
    return validate({'nodes': parser.root})['nodes']

def render(project):
    project = validate(project)
    def element(n):
        if n['tag'] == 'text':
            return html.escape(n['text']).replace('{', '&#123;').replace('}', '&#125;')
        styles = ';'.join('%s:%s' % (k, v) for k, v in n['style'].items())
        attr = ' style="%s"' % html.escape(styles, quote=True) if styles else ''
        if n['tag'] == 'br':
            return '<br%s>' % attr
        if n['tag'] == 'img':
            return '<img%s src="%s" alt="%s">' % (attr, html.escape(n['src'], quote=True), html.escape(n['alt'], quote=True))
        if n['tag'] == 'a':
            attr += ' href="%s" rel="noopener noreferrer"' % html.escape(n['href'], quote=True).replace('{', '&#123;').replace('}', '&#125;')
        return '<%s%s>%s</%s>' % (n['tag'], attr, ''.join(element(c) for c in n['children']), n['tag'])
    body = ''.join(element(n) for n in project['nodes'])
    return ('<!doctype html><html><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; form-action \'none\'; base-uri \'none\'">'
            '<style>html,body{margin:0;min-height:100%;font-family:system-ui,sans-serif}</style>'
            '</head><body>' + body + '</body></html>')


def state(kind):
    if kind not in ('login', 'error'):
        raise ValueError('Unknown design type')
    db = core.connect()
    db.row_factory = sqlite3.Row
    try:
        state_row = db.execute('SELECT * FROM design_state WHERE kind=?', (kind,)).fetchone()
        revisions = [dict(row) for row in db.execute('SELECT id,created,author FROM design_revision WHERE kind=? ORDER BY id DESC LIMIT 20', (kind,))]
        draft = state_row['draft'] if state_row else None
        published = state_row['published'] if state_row else None
        row = db.execute('SELECT project FROM design_revision WHERE id=? AND kind=?', (draft, kind)).fetchone() if draft else None
        return {'installed': installed(), 'version': VERSION, 'kind': kind, 'draft': draft, 'published': published,
                'project': json.loads(row[0]) if row else {'nodes': [], 'form_position': 'center', 'form_style': {}}, 'revisions': revisions}
    finally:
        db.close()


def save(kind, project, author, expect):
    if kind not in ('login', 'error'):
        raise ValueError('Unknown design type')
    clean = validate(project)
    db = core.connect()
    try:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT draft FROM design_state WHERE kind=?', (kind,)).fetchone()
        current = row[0] if row else None
        if current != expect:
            raise ValueError('The draft changed in another session. Reload before saving.')
        cur = db.execute('INSERT INTO design_revision(kind,project,created,author) VALUES(?,?,?,?)',
                         (kind, json.dumps(clean, ensure_ascii=False, separators=(',', ':')), time.time(), author[:60]))
        db.execute('INSERT INTO design_state(kind,draft,published) VALUES(?,?,NULL) '
                   'ON CONFLICT(kind) DO UPDATE SET draft=excluded.draft', (kind, cur.lastrowid))
        db.commit()
    finally:
        db.close()
    return state(kind)


def publish(revision):
    if revision is not None and (not isinstance(revision, int) or isinstance(revision, bool)):
        raise ValueError('Choose a design revision')
    db = core.connect()
    try:
        with db:
            if revision is not None and not db.execute('SELECT 1 FROM design_revision WHERE id=? AND kind=\'login\'', (revision,)).fetchone():
                raise ValueError('Login design revision not found')
            db.execute("INSERT INTO design_state(kind,draft,published) VALUES('login',NULL,?) "
                       "ON CONFLICT(kind) DO UPDATE SET published=excluded.published", (revision,))
    finally:
        db.close()
    return state('login')


def revision(kind, revision_id):
    if kind not in ('login', 'error') or not isinstance(revision_id, int) or isinstance(revision_id, bool):
        raise ValueError('Choose a design revision')
    db = core.connect()
    try:
        row = db.execute('SELECT project FROM design_revision WHERE id=? AND kind=?', (revision_id, kind)).fetchone()
        if not row:
            raise ValueError('Design revision not found')
        return validate(json.loads(row[0]))
    finally:
        db.close()


def published_login():
    db = core.connect()
    try:
        row = db.execute("SELECT r.project FROM design_state s JOIN design_revision r ON r.id=s.published "
                         "WHERE s.kind='login' AND r.kind='login'").fetchone()
        return validate(json.loads(row[0])) if row else None
    finally:
        db.close()


def decoration(project):
    """Render validated decoration for the real login and its inert preview."""
    project = validate(project)
    position = {'left': 'start', 'center': 'center', 'right': 'end'}[project['form_position']]
    style = project['form_style']
    card = ('.lock{--color-bg:%s;--color-text:%s;--color-accent:%s;--color-divider:%s;'
            'background:%s;color:%s;border-color:%s;border-radius:%dpx;overflow:hidden}' %
            (style['background'], style['text'], style['accent'], style['border'], style['background'],
             style['text'], style['border'], style['radius'])) if style else ''
    markup = '<style>.wrap{justify-items:%s}%s</style>' % (position, card)
    if project['nodes']:
        doc = html.escape(render(project), quote=True)
        markup += '<iframe class="login-design" title="" aria-hidden="true" tabindex="-1" sandbox srcdoc="%s"></iframe>' % doc
    return markup


def login_decoration():
    """Fail safely to the built-in page if a stored design is unavailable or corrupt."""
    try:
        project = published_login()
        return decoration(project) if project else ''
    except Exception:
        core.log('login design unavailable; using built-in sign-in page')
        return ''


def preview_login(project):
    """Preview the same login template with inert fields, no scripts and no network access."""
    project = validate(project)
    static = os.path.join(core.ROOT, 'static')
    with open(os.path.join(static, 'login.html'), encoding='utf-8') as f:
        page = f.read()

    def _read_css(fname):
        try:
            with open(os.path.join(static, fname), encoding='utf-8') as f:
                s = f.read()
        except OSError:
            return ''
        s = re.sub(r'@import\s+url\([^)]*\)\s*;', '', s, flags=re.I)
        return re.sub(r'@font-face\s*\{[^}]*\}', '', s, flags=re.I | re.S)

    styles_css = _read_css('styles.css')
    themes_css = _read_css('themes.css')
    auth_css = _read_css('auth.css')
    custom = core.home_path('custom.css')
    try:
        with open(custom, encoding='utf-8') as f:
            custom_css = f.read(256 * 1024)
    except OSError:
        custom_css = ''
    safe_style = lambda value: re.sub(r'</style', lambda _: '<\\/style', value, flags=re.I)
    page = re.sub(r'<link\s+rel="stylesheet"\s+href="/styles\.css(?:\?[^"]*)?">', lambda _: '<style>' + safe_style(styles_css) + '</style>', page)
    page = re.sub(r'<link\s+rel="stylesheet"\s+href="/themes\.css(?:\?[^"]*)?">', lambda _: '<style>' + safe_style(themes_css) + '</style>', page)
    page = re.sub(r'<link\s+rel="stylesheet"\s+href="/auth\.css(?:\?[^"]*)?">', lambda _: '<style>' + safe_style(auth_css) + '</style>', page)
    page = re.sub(r'<link\s+rel="stylesheet"\s+href="/custom\.css(?:\?[^"]*)?">|<!--CUSTOM_CSS-->', lambda _: '<style>' + safe_style(custom_css) + '</style>', page)
    page = re.sub(r'<script\b[^>]*>.*?</script>', '', page, flags=re.I | re.S)
    page = re.sub(r'<link\s+rel="icon"\s+href="/favicon\.(?:ico|svg)(?:\?[^"]*)?"[^>]*>|<!--FAVICON-->', '', page)
    page = page.replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; frame-src \'self\'; form-action \'none\'; base-uri \'none\'">')
    page = page.replace('</head>', '<style>button:disabled,input:disabled,.btn:disabled{opacity:1}</style></head>')
    page = page.replace('<input ', '<input disabled ').replace('<button ', '<button disabled ').replace(' autofocus', '')
    page = page.replace('action="/login"', 'action=""')
    inst = core.CFG.get('instance') or {}
    brand = html.escape(inst.get('brand') or 'Theriac')
    accent = html.escape(inst.get('accent') or '', quote=True)
    line = inst.get('login_text') or ''
    replacements = {'{{BRAND}}': brand, '{{ACCENT}}': accent, '<!--ERROR-->': '', '<!--LOGIN_APPEARANCE-->': '',
                    '<!--LOGIN_TEXT-->': '<p class="foot">%s</p>' % html.escape(line) if line else '',
                    '<!--LOGIN_DESIGN-->': decoration(project)}
    for key, value in replacements.items():
        page = page.replace(key, value)
    return page


def reset_login_local():
    """Recover the built-in login using local operating-system access; keep every saved revision."""
    if not os.path.isfile(core.DB_PATH):
        raise ValueError('The instance database does not exist')
    db = core.connect()
    try:
        with db:
            db.execute("UPDATE design_state SET published=NULL WHERE kind='login'")
    finally:
        db.close()
    core.audit('local', 'system-cli', 'design.reset-login', 'login', note='local recovery')


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Recover the built-in Theriac login design')
    parser.add_argument('--home', help='instance directory (the same --home used by Theriac)')
    parser.add_argument('--reset-login', action='store_true', required=True, help='restore the built-in login background and form style')
    args = parser.parse_args()
    try:
        reset_login_local()
    except (OSError, sqlite3.Error, ValueError) as e:
        parser.exit(1, 'Could not reset the login design: %s\n' % e)
    print('Built-in login design restored for %s. Saved drafts and custom.css are unchanged.' % core.HOME)

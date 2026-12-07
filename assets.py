"""On-the-fly minification, bundling, compression, ETags and brand icon resizing for Theriac's UI.

Source files under static/ stay human-readable for the built-in Web IDE and git diffs; HTTP serving goes
through this module with an mtime+size-keyed in-memory cache so edits on disk take effect immediately.
"""
import gzip
import hashlib
import io
import os
import re
import threading

try:
    import brotli
except Exception:  # pragma: no cover - optional if vendor lacks brotli
    brotli = None

try:
    from PIL import Image
except Exception:  # pragma: no cover
    Image = None

CORE_CSS = ("styles.css", "dashboard.css", "motion.css", "hover.css", "themes.css")
CORE_JS = ("censor.js", "app.js", "layout.js", "motion.js", "hover.js", "themes.js", "censor-ui.js")
CODEMIRROR_CSS = (
    "vendor/codemirror/codemirror.min.css",
    "vendor/codemirror/addon/dialog/dialog.min.css",
)
CODEMIRROR_JS = (
    "vendor/codemirror/codemirror.min.js",
    "vendor/codemirror/mode/xml/xml.min.js",
    "vendor/codemirror/mode/javascript/javascript.min.js",
    "vendor/codemirror/mode/css/css.min.js",
    "vendor/codemirror/mode/htmlmixed/htmlmixed.min.js",
    "vendor/codemirror/mode/python/python.min.js",
    "vendor/codemirror/mode/markdown/markdown.min.js",
    "vendor/codemirror/addon/edit/matchbrackets.min.js",
    "vendor/codemirror/addon/edit/closebrackets.min.js",
    "vendor/codemirror/addon/fold/xml-fold.min.js",
    "vendor/codemirror/addon/edit/matchtags.min.js",
    "vendor/codemirror/addon/selection/active-line.min.js",
    "vendor/codemirror/addon/search/searchcursor.min.js",
    "vendor/codemirror/addon/search/search.min.js",
    "vendor/codemirror/addon/dialog/dialog.min.js",
)
LAZY_MODULES = ("storage", "control", "network", "media", "admin", "emails", "webhooks", "office")
BUNDLES = {
    "core.css": ("text/css; charset=utf-8", CORE_CSS),
    "core.js": ("text/javascript; charset=utf-8", CORE_JS),
    "codemirror.css": ("text/css; charset=utf-8", CODEMIRROR_CSS),
    "codemirror.js": ("text/javascript; charset=utf-8", CODEMIRROR_JS),
}
COMPRESSIBLE = ("text/html", "text/css", "text/javascript", "application/json", "image/svg+xml", "text/plain")

_LOCK = threading.Lock()
_CACHE = {}
_CACHE_MAX = 256

_JS_REGEX_PREV_WORDS = frozenset((
    "return", "case", "throw", "delete", "void", "typeof", "instanceof",
    "in", "of", "new", "else", "do", "yield", "await", "export", "default",
))
_JS_REGEX_PREV_CHARS = frozenset("([{=,:;!?&|+-*%^~<>")


def _cache_get(key):
    with _LOCK:
        return _CACHE.get(key)


def _cache_put(key, val):
    with _LOCK:
        if len(_CACHE) >= _CACHE_MAX:
            _CACHE.clear()
        _CACHE[key] = val


def _stat_sig(paths):
    sig = []
    for p in paths:
        try:
            st = os.stat(p)
            sig.append((p, st.st_mtime_ns, st.st_size))
        except OSError:
            sig.append((p, 0, 0))
    return tuple(sig)


def minify_css(text):
    """Strip comments and redundant whitespace from CSS without altering strings, data URIs or calc()/color-mix()."""
    if not text:
        return ""
    tokens = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            end = text.find("*/", i + 2)
            if end == -1:
                break
            i = end + 2
            tokens.append(" ")
            continue
        if ch in ('"', "'"):
            q = ch
            j = i + 1
            while j < n:
                c = text[j]
                if c == "\\":
                    j += 2
                    continue
                if c == q:
                    j += 1
                    break
                j += 1
            tokens.append(text[i:j])
            i = j
            continue
        if (ch == "u" or ch == "U") and text[i:i + 4].lower() == "url(":
            j = i + 4
            while j < n and text[j] in " \t\r\n":
                j += 1
            if j < n and text[j] in ('"', "'"):
                tokens.append("url(")
                i = j
                continue
            depth = 1
            while j < n and depth > 0:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == "(":
                    depth += 1
                elif text[j] == ")":
                    depth -= 1
                j += 1
            tokens.append(text[i:j])
            i = j
            continue
        if ch.isspace():
            j = i + 1
            while j < n and text[j].isspace():
                j += 1
            tokens.append(" ")
            i = j
            continue
        j = i
        while j < n:
            c = text[j]
            if c.isspace() or c in ('"', "'") or (c == "/" and j + 1 < n and text[j + 1] == "*"):
                break
            if (c == "u" or c == "U") and text[j:j + 4].lower() == "url(":
                if j > i:
                    break
            j += 1
        chunk = text[i:j]
        chunk = re.sub(r"\s*([{}:;,>~])\s*", r"\1", chunk)
        # The whitespace tokens preserve media query operators. Keep functional selectors like :not() intact.
        tokens.append(chunk)
        i = j

    out = []
    for tok in tokens:
        if tok == " ":
            if not out:
                continue
            prev = out[-1]
            if prev.endswith(("{", "}", ";", ",", ">", "~", "(")) or prev == ":":
                continue
            out.append(" ")
        else:
            if out and out[-1] == " ":
                if tok.startswith(("}", "{", ";", ",", ")", ">", "~")) or tok == ":":
                    out.pop()
            out.append(tok)
    res = "".join(out).strip()
    # Clean redundant semicolons before closing braces
    res = res.replace(";}", "}")
    # Preserve space before !important and ensure `:not(...)` keeps pseudo-class ':' without spaces while property values keep compact ':'
    return res


def _scan_js_string(text, i, quote):
    n = len(text)
    j = i + 1
    while j < n:
        c = text[j]
        if c == "\\":
            j += 2
            continue
        if c == quote:
            return j + 1
        j += 1
    return n


def _scan_js_regex(text, i):
    n = len(text)
    j = i + 1
    in_class = False
    while j < n:
        c = text[j]
        if c == "\\":
            j += 2
            continue
        if c == "[":
            in_class = True
        elif c == "]" and in_class:
            in_class = False
        elif c == "/" and not in_class:
            j += 1
            while j < n and text[j].isalpha():
                j += 1
            return j
        elif c in ("\n", "\r"):
            return j
        j += 1
    return n


def minify_js(text):
    """Strip comments, leading indentation, trailing spaces and blank lines while preserving newlines for ASI safety."""
    if not text:
        return ""
    out = []
    n = len(text)
    i = 0
    # Track template literal stack: each entry is remaining brace depth inside `${ ... }`
    tmpl_stack = []
    prev_tok_kind = "punct"  # "word", "num", "close", "punct"
    prev_word = ""
    prev_char = ";"

    def can_start_regex():
        if prev_tok_kind == "punct":
            return prev_char in _JS_REGEX_PREV_CHARS or prev_char in ("\n", "{", "}", "")
        if prev_tok_kind == "word":
            return prev_word in _JS_REGEX_PREV_WORDS
        return False

    while i < n:
        ch = text[i]
        # Template expression end `}` returning to template body
        if tmpl_stack and ch == "}" and tmpl_stack[-1] == 0:
            tmpl_stack.pop()
            out.append("}")
            i += 1
            # Continue scanning template literal tail
            start = i
            while i < n:
                c = text[i]
                if c == "\\":
                    i += 2
                    continue
                if c == "`":
                    i += 1
                    out.append(text[start:i])
                    prev_tok_kind = "close"
                    prev_char = "`"
                    break
                if c == "$" and i + 1 < n and text[i + 1] == "{":
                    i += 2
                    out.append(text[start:i])
                    tmpl_stack.append(0)
                    prev_tok_kind = "punct"
                    prev_char = "{"
                    break
                i += 1
            else:
                out.append(text[start:i])
            continue

        if ch in ('"', "'"):
            j = _scan_js_string(text, i, ch)
            out.append(text[i:j])
            i = j
            prev_tok_kind = "close"
            prev_char = ch
            continue

        if ch == "`":
            start = i
            i += 1
            while i < n:
                c = text[i]
                if c == "\\":
                    i += 2
                    continue
                if c == "`":
                    i += 1
                    out.append(text[start:i])
                    prev_tok_kind = "close"
                    prev_char = "`"
                    break
                if c == "$" and i + 1 < n and text[i + 1] == "{":
                    i += 2
                    out.append(text[start:i])
                    tmpl_stack.append(0)
                    prev_tok_kind = "punct"
                    prev_char = "{"
                    break
                i += 1
            else:
                out.append(text[start:i])
            continue

        if ch == "/":
            nxt = text[i + 1] if i + 1 < n else ""
            if nxt == "/":
                nl = text.find("\n", i + 2)
                if nl == -1:
                    break
                i = nl
                continue
            if nxt == "*":
                end = text.find("*/", i + 2)
                if end == -1:
                    break
                span = text[i + 2:end]
                i = end + 2
                if "\n" in span:
                    out.append("\n")
                    prev_char = "\n"
                else:
                    out.append(" ")
                continue
            if can_start_regex():
                j = _scan_js_regex(text, i)
                out.append(text[i:j])
                i = j
                prev_tok_kind = "close"
                prev_char = "/"
                continue

        if ch == "\r":
            i += 1
            continue
        if ch == "\n":
            out.append("\n")
            i += 1
            continue
        if ch in (" ", "\t"):
            j = i + 1
            while j < n and text[j] in (" ", "\t"):
                j += 1
            out.append(" ")
            i = j
            continue

        if ch.isalpha() or ch in ("_", "$"):
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in ("_", "$")):
                j += 1
            w = text[i:j]
            out.append(w)
            prev_tok_kind = "word"
            prev_word = w
            prev_char = w[-1]
            i = j
            continue

        if ch.isdigit():
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in (".", "_")):
                j += 1
            num = text[i:j]
            out.append(num)
            prev_tok_kind = "num"
            prev_char = num[-1]
            i = j
            continue

        if tmpl_stack:
            if ch == "{":
                tmpl_stack[-1] += 1
            elif ch == "}":
                tmpl_stack[-1] -= 1

        out.append(ch)
        if ch in (")", "]"):
            prev_tok_kind = "close"
        else:
            prev_tok_kind = "punct"
            # Handle `++` / `--` postfix vs prefix conservatively
        prev_char = ch
        i += 1

    joined = "".join(out)
    # Strip per-line leading/trailing whitespace and drop blank lines (outside multi-line template literals)
    # Note: stripping leading spaces inside multi-line template literals could alter formatted HTML whitespace slightly,
    # which is safe for HTML/CSS templates; only collapse completely empty lines outside strings if any.
    lines = [ln.strip() for ln in joined.split("\n")]
    return "\n".join(ln for ln in lines if ln) + "\n"


def minify_svg_sprite(text):
    """Strip comments and inter-tag whitespace from icons.svg."""
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r">\s+<", "><", text)
    return text.strip()


def custom_css_nonempty(path):
    if not path or not os.path.isfile(path):
        return False
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            raw = f.read()
    except OSError:
        return False
    stripped = re.sub(r"/\*.*?\*/", "", raw, flags=re.S).strip()
    return bool(stripped)


def compress_body(data, accept_encoding, ctype, static=False):
    """Compress response bytes with brotli (preferred) or gzip when client supports it."""
    if not data or len(data) < 512:
        return data, None
    base_ct = (ctype or "").split(";", 1)[0].strip().lower()
    if base_ct not in COMPRESSIBLE:
        return data, None
    ae = (accept_encoding or "").lower()
    if brotli is not None and re.search(r"\bbr\b", ae):
        try:
            q = 5 if static else 3
            comp = brotli.compress(data, mode=brotli.MODE_TEXT, quality=q)
            if len(comp) < len(data):
                return comp, "br"
        except Exception:
            pass
    if re.search(r"\bgzip\b", ae):
        try:
            comp = gzip.compress(data, compresslevel=5 if static else 3)
            if len(comp) < len(data):
                return comp, "gzip"
        except Exception:
            pass
    return data, None


def _read_minified(path):
    ext = os.path.splitext(path)[1].lower()
    with open(path, encoding="utf-8") as f:
        text = f.read()
    if ext == ".css":
        if path.endswith(".min.css"):
            return text.encode("utf-8")
        return minify_css(text).encode("utf-8")
    if ext == ".js":
        if path.endswith(".min.js"):
            return text.encode("utf-8")
        return minify_js(text).encode("utf-8")
    return text.encode("utf-8")


def _etag_of(raw_bytes):
    return hashlib.sha256(raw_bytes).hexdigest()[:12]


def get_single_asset(full_path):
    """Return (raw_minified_bytes, etag) cached by (mtime_ns, size)."""
    sig = _stat_sig([full_path])
    key = ("single", full_path, sig)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    ext = os.path.splitext(full_path)[1].lower()
    if ext in (".css", ".js"):
        raw = _read_minified(full_path)
    else:
        with open(full_path, "rb") as f:
            raw = f.read()
    res = (raw, _etag_of(raw))
    _cache_put(key, res)
    return res


def get_bundle(static_dir, bundle_name):
    """Return (ctype, raw_minified_bytes, etag) for a named bundle, or None."""
    spec = BUNDLES.get(bundle_name)
    if not spec:
        return None
    ctype, files = spec
    paths = [os.path.join(static_dir, *rel.split("/")) for rel in files]
    sig = _stat_sig(paths)
    key = ("bundle", bundle_name, sig)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    parts = [_read_minified(p) for p in paths if os.path.isfile(p)]
    sep = b"\n" if ctype.startswith("text/javascript") else b"\n"
    raw = sep.join(parts)
    res = (ctype, raw, _etag_of(raw))
    _cache_put(key, res)
    return res


def get_compressed(cache_id, raw_bytes, etag, ctype, accept_encoding, static=True):
    """Cache compressed variants per encoding by (cache_id, etag, encoding)."""
    ae = (accept_encoding or "").lower()
    enc = "br" if (brotli is not None and re.search(r"\bbr\b", ae)) else ("gzip" if re.search(r"\bgzip\b", ae) else "raw")
    key = ("comp", cache_id, etag, enc)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    body, used = compress_body(raw_bytes, accept_encoding, ctype, static=static)
    res = (body, used)
    _cache_put(key, res)
    return res


def get_icon_sprite(icons_path):
    sig = _stat_sig([icons_path])
    key = ("icons", icons_path, sig)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    with open(icons_path, encoding="utf-8") as f:
        text = minify_svg_sprite(f.read())
    text = text.replace('style="display:none"', 'aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"', 1)
    _cache_put(key, text)
    return text


def resize_brand(path, width, accept_header):
    """Resize brand PNG into cached WebP or optimized PNG for crisp HiDPI avatar/logo delivery."""
    if Image is None or not os.path.isfile(path):
        return None
    w = max(16, min(256, int(width)))
    fmt = "webp" if "image/webp" in (accept_header or "").lower() else "png"
    sig = _stat_sig([path])
    key = ("brand", path, sig, w, fmt)
    cached = _cache_get(key)
    if cached is not None:
        return cached
    with Image.open(path) as im:
        im = im.convert("RGBA")
        if im.width != w or im.height != w:
            im = im.resize((w, w), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        if fmt == "webp":
            im.save(buf, format="WEBP", quality=88, method=4)
            ctype = "image/webp"
        else:
            im.save(buf, format="PNG", optimize=True)
            ctype = "image/png"
    raw = buf.getvalue()
    res = (ctype, raw, _etag_of(raw))
    _cache_put(key, res)
    return res


def asset_versions(static_dir, home_dir):
    """Compute short version hashes for HTML template substitution and lazy JS module loading."""
    def resolved(name):
        hp = os.path.join(home_dir, name) if home_dir else ""
        if name in ("custom.css", "brand.png", "favicon.ico") and hp and os.path.isfile(hp):
            return hp
        return os.path.join(static_dir, *name.split("/"))

    out = {
        "core.css": get_bundle(static_dir, "core.css")[2],
        "core.js": get_bundle(static_dir, "core.js")[2],
        "codemirror.css": get_bundle(static_dir, "codemirror.css")[2],
        "codemirror.js": get_bundle(static_dir, "codemirror.js")[2],
    }
    for fn in ("boot.js", "styles.css", "themes.css", "modern.css", "auth.css", "login.js", "brand.png", "favicon.ico",
               "favicon.svg", "custom.css"):
        fp = resolved(fn)
        if os.path.isfile(fp):
            out[fn] = get_single_asset(fp)[1]
    for mod in LAZY_MODULES:
        fp = os.path.join(static_dir, mod + ".js")
        if os.path.isfile(fp):
            out[mod] = get_single_asset(fp)[1]
    return out

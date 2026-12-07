#!/usr/bin/env python3
"""Theriac Transform - link modifiers for the CDN (reached only through Caddy's generated rules).

    pythonw transform.py --home <instance home>     (config: <home>/transform/transform.json, see instance.py)

    ?w=400 ?h=300          resize (never upscales)           ?fit=inside|cover|contain|fill
    ?fm=webp|avif|jpeg|png  convert                           ?q=1-100 quality
    ?ver=3                  serve stored version 3 of a file (works for any file type, with Range support)
    X-Strata-Embed: 1       a link-preview crawler on a bare URL: Open Graph tags for Discord, Slack, Telegram...
    ?card=1                 the preview image those tags point at (1500 x 630 JPEG, drawn once per file version)
    X-Strata-Gallery: 1     the URL is a gallery folder: previews may describe the folder (never sent otherwise)
    /_gate                  forward_auth target: checks ?exp=&sig= on signed links (HMAC-SHA256)

Least privilege: reads drive folders (read-only use) and its own cache dir; knows no database, no users, no
tokens except the signing secret. Config comes from transform.json, written by Theriac whenever drives change.
"""
import base64
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import site
import sys
import tempfile
import threading
import warnings

# Task Scheduler starts pythonw without APPDATA, so the per-user site-packages (Pillow) would be invisible
def _roaming_appdata():
    try:  # ask Windows (works even when the environment has no APPDATA / USERPROFILE)
        import ctypes
        buf = ctypes.create_unicode_buffer(520)
        if ctypes.windll.shell32.SHGetFolderPathW(None, 0x1A, None, 0, buf) == 0 and buf.value:
            return buf.value
    except Exception:
        pass
    return os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")


_VENDOR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "vendor")  # <install folder>\vendor
if os.path.isdir(_VENDOR) and _VENDOR not in sys.path:
    sys.path.insert(0, _VENDOR)
_USER_SITE = os.path.join(_roaming_appdata(), "Python", "Python%d%d" % sys.version_info[:2], "site-packages")
_DIAG = {"vendor": _VENDOR, "vendor_exists": os.path.isdir(_VENDOR), "user_site": _USER_SITE, "exists": os.path.isdir(_USER_SITE)}
if os.path.isdir(_USER_SITE) and _USER_SITE not in sys.path:
    site.addsitedir(_USER_SITE)
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import instance  # noqa: E402  (the instance home: --home / STRATA_HOME)
import file_metadata
from media_transcode import AUDIO_INPUTS, DEFAULTS as TRANSCODING, IMAGE_OUTPUTS, FormatRefused, quality, requested_format, resolve_audio_profile

META_LOCK = threading.Lock()
META_IN_FLIGHT = {}


def _meta_conf(c):
    return file_metadata.settings((c or {}).get("metadata") or {})


def _resolve_req_metadata(c, mid, rel, url_path, host):
    meta_conf = _meta_conf(c)
    ov = (c or {}).get("metadata_overrides") or {}
    policy = file_metadata.resolve_policy(meta_conf, mid, rel, ov)
    stamp = file_metadata.render_stamp(meta_conf, host=host, rel=url_path, brand=(c or {}).get("brand") or "")
    return policy, stamp


def _scrubbed_stream_path(src, st, ext, cache_dir, policy, stamp, tools):
    tok = file_metadata.policy_token(policy, stamp)
    key = hashlib.sha1(json.dumps(["meta", src, st.st_size, st.st_mtime, ext, tok]).encode()).hexdigest()
    dst = os.path.join(cache_dir, "meta", key[:2], "%s.%s" % (key, ext))
    if os.path.isfile(dst):
        try:
            os.utime(dst)
        except OSError:
            pass
        return dst
    with META_LOCK:
        ev = META_IN_FLIGHT.get(dst)
        if ev is None:
            ev = META_IN_FLIGHT[dst] = threading.Event()
            leader = True
        else:
            leader = False
    if not leader:
        ev.wait(timeout=120)
        return dst if os.path.isfile(dst) else None
    tmp = "%s.tmp.%d.%d" % (dst, os.getpid(), threading.get_ident())
    try:
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        if file_metadata.scrub_file(src, tmp, ext, policy, stamp, tools=tools) and os.path.isfile(tmp):
            os.replace(tmp, dst)
            return dst
        return None
    except Exception:
        return None
    finally:
        try:
            if os.path.isfile(tmp):
                os.remove(tmp)
        except OSError:
            pass
        with META_LOCK:
            META_IN_FLIGHT.pop(dst, None)
            ev.set()
MEDIA_DIR = os.path.join(os.path.dirname(HERE), "media")
if MEDIA_DIR not in sys.path:
    sys.path.insert(0, MEDIA_DIR)
import audio_stream as audio
import config as media_config
import gpu_compute
CONF_PATH = instance.home("transform", "transform.json")
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif"}
FORMATS = {"webp": ("WEBP", "image/webp"), "avif": ("AVIF", "image/avif"), "jpeg": ("JPEG", "image/jpeg"),
           "jpg": ("JPEG", "image/jpeg"), "png": ("PNG", "image/png")}
SEM = threading.Semaphore(2)
NO_STORE = "private, no-store"
OPEN_RANGE = 2 << 20
_conf = {"mtime": 0, "v": {}}
_secret = {"mtime": None, "v": ""}


def sign_secret():
    """STRATA_SIGN_SECRET from the machine environment or data/.env (never transform.json), re-read on change."""
    try:
        mt = os.path.getmtime(instance.env_path())
    except OSError:
        mt = 0
    if mt != _secret["mtime"]:
        _secret.update(mtime=mt, v=instance.env_get("STRATA_SIGN_SECRET")[0])
    return _secret["v"]


def conf():
    try:
        mt = os.path.getmtime(CONF_PATH)
    except OSError:
        return _conf["v"]
    if mt != _conf["mtime"]:
        with open(CONF_PATH, encoding="utf-8") as f:
            _conf["v"] = json.load(f)
        _conf["mtime"] = mt
    return _conf["v"]


_RX = {}


def cpu_percent():
    """Whole-machine CPU use over half a second, measured like Theriac Media's breaker (None when unknown)."""
    try:
        from media.breaker import SystemSampler
    except Exception:
        return None
    s = SystemSampler()
    s()
    time.sleep(0.5)
    return s()[0]


def housekeeping():
    """Every 30 minutes: keep the cache (resized images, link-preview cards) under cache_max_mb."""
    while True:
        try:
            c = conf()
            if c.get("cache_dir") and os.path.isdir(c["cache_dir"]):
                evict(c["cache_dir"], int(c.get("cache_max_mb") or 2048) << 20)
        except Exception as e:
            print(time.strftime("%H:%M:%S"), "cache eviction failed:", e, flush=True)
        time.sleep(1800)


def overrides(c, mount_id, url_path, is_dir):
    """Link-preview rule settings for a URL (transform.json "previews", written by Theriac): the matching rules merged
    field by field, the most specific pattern last. Title, description and image only come from a pattern naming
    this exact file or folder; colour, card type and on / off also from wildcards (a folder's contents, a drive)."""
    path = urllib.parse.unquote(url_path)
    hits = []
    for r in c.get("previews") or []:
        if r.get("mount") and str(r["mount"]) != str(mount_id):
            continue
        best = None
        for p in r["patterns"]:
            rx = _RX.get(p["rx"]) or _RX.setdefault(p["rx"], re.compile(p["rx"]))
            subject = path if p["re"] else path.lower()
            ok = rx.search(subject) if p["re"] else (rx.match(subject) or (is_dir and rx.match(subject.rstrip("/"))))
            if ok and (best is None or p["weight"] > best["weight"]):
                best = p
        if best:
            hits.append((best["weight"], best["wild"], r["params"]))
    ov = {}
    for _, wild, params in sorted(hits, key=lambda h: h[0]):
        for k, v in params.items():
            if not (wild and k in ("title", "description", "image")):
                ov[k] = v
    return ov


def sign(secret, path, exp):
    msg = "%s\n%d" % (urllib.parse.unquote(path), int(exp))
    mac = hmac.new(secret.encode(), msg.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).decode().rstrip("=")[:32]


def resolve(mount, url_path):
    """(full path, "/a/b.png") or (None, None): the media library's resolver, so both refuse the same names."""
    return media_config.resolve(mount, url_path)


def version_file(mount, rel, n):
    h = hashlib.sha1(rel.encode("utf-8")).hexdigest()
    return os.path.join(os.path.normpath(mount["path"]), ".strata-versions", h[:2], h, "v%d" % n)


def evict(cache_dir, max_bytes):
    """Least recently used first. Windows rarely updates access times, so a cache hit refreshes the file's modified
    time (at most once a day, see audiocard.touch) and the newer of the two counts."""
    files = []
    total = 0
    for dp, dn, fn in os.walk(cache_dir):
        dn[:] = [d for d in dn if not d.startswith(".encode-")]
        for n in fn:
            p = os.path.join(dp, n)
            try:
                st = os.stat(p)
            except OSError:
                continue
            files.append((max(st.st_atime, st.st_mtime), st.st_size, p))
            total += st.st_size
    files.sort()
    while total > max_bytes and files:
        _, size, p = files.pop(0)
        try:
            os.remove(p)
            total -= size
        except OSError:
            pass


def transform(src, st, params, c, client=None, meta_policy=None, stamp=None):
    """Resize/convert src; returns (bytes, content-type). Cached on disk by source identity + parameters."""
    maxd = int(c.get("max_dim", 4096))
    w = int(params["w"]) if params.get("w") else None
    h = int(params["h"]) if params.get("h") else None
    if (w and not 1 <= w <= maxd) or (h and not 1 <= h <= maxd):
        raise ValueError("w/h must be 1-%d" % maxd)
    fit = params.get("fit") or "inside"
    if fit not in ("inside", "cover", "contain", "fill"):
        raise ValueError("fit must be inside, cover, contain or fill")
    q = int(params.get("q") or 82)
    if not 1 <= q <= 100:
        raise ValueError("q must be 1-100")
    fm = (params.get("fm") or "auto").lower()
    if fm not in FORMATS and fm != "auto":
        raise ValueError("fm must be webp, avif, jpeg or png")
    mtok = file_metadata.policy_token(meta_policy, stamp)
    key_parts = [src, st.st_size, st.st_mtime, w, h, fit, q, fm] + ([mtok] if mtok else [])
    key = hashlib.sha1(json.dumps(key_parts).encode()).hexdigest()
    cache_dir = c.get("cache_dir") or instance.home("data", "tcache")
    cpath = os.path.join(cache_dir, key[:2], key)
    for ext, (_, ctype) in FORMATS.items():
        if os.path.exists(cpath + "." + ext):
            with open(cpath + "." + ext, "rb") as f:
                os.utime(cpath + "." + ext)
                return f.read(), ctype, "hit"
    if client is not None and not audio.LIMIT.admit(c.get("transcoding") or TRANSCODING, client):
        raise audio.AudioError(429, "image processing limit reached; try again shortly")
    try:
        data, fm, ctype = encode_image(src, w, h, fit, q, fm, meta_policy=meta_policy, stamp=stamp, c=c)
    finally:
        if client is not None:
            audio.LIMIT.release()
    os.makedirs(os.path.dirname(cpath), exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=os.path.dirname(cpath), delete=False) as f:
        tmp = f.name
        f.write(data)
    try:
        os.replace(tmp, cpath + "." + fm)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    if hash(key) % 50 == 0:
        threading.Thread(target=evict, args=(cache_dir, int(c.get("cache_max_mb", 2048)) << 20), daemon=True).start()
    return data, ctype, "miss"


def _thumb_size(ow, oh, w, h):
    import math
    x, y = int(math.floor(w or ow)), int(math.floor(h or oh))
    if x >= ow and y >= oh:
        return ow, oh
    aspect = ow / float(oh)
    def round_aspect(number, key):
        return max(min(math.floor(number), math.ceil(number), key=key), 1)
    if x / float(y) >= aspect:
        x = round_aspect(y * aspect, key=lambda n: abs(aspect - n / float(y)))
    else:
        y = round_aspect(x / aspect, key=lambda n: 0 if n == 0 else abs(aspect - x / float(n)))
    return x, y


def _gpu_resize_pil(im, tw, th, use_gpu):
    from PIL import Image
    if (tw, th) == im.size:
        return im
    if use_gpu:
        res = gpu_compute.gpu_resize_image(im, tw, th)
        if res is not None:
            return res
    return im.resize((tw, th), Image.LANCZOS)


class MaxMegapixelsError(Exception):
    def __init__(self, mp, limit_mp):
        self.mp = mp
        self.limit_mp = limit_mp
        detail = ("%.1f MP > %d MP limit" % (mp, limit_mp)) if mp is not None else ("> %d MP limit" % limit_mp)
        super().__init__("Image exceeds max MP limit (%s); forwarded to ?nocompress" % detail)


def encode_image(src, w, h, fit, q, fm, meta_policy=None, stamp=None, c=None):
    from PIL import Image, ImageOps
    max_mp = max(1, min(1000, int(((c or {}).get("image") or {}).get("max_mp") or 150)))
    Image.MAX_IMAGE_PIXELS = max_mp * 1_000_000
    if meta_policy is None:
        meta_policy = {"keep_metadata": False, "keep_location": False}
    use_gpu = gpu_compute.is_gpu_enabled(c, default_when_unconfigured=True)
    with SEM:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", Image.DecompressionBombWarning)
                with Image.open(src) as im:
                    mp = (im.width * im.height) / 1_000_000.0
                    if mp > max_mp:
                        raise MaxMegapixelsError(mp, max_mp)
                    src_fmt = (im.format or "PNG").upper()
                    target_fm = {"JPEG": "jpeg", "WEBP": "webp", "AVIF": "avif"}.get(src_fmt, "png") if fm == "auto" else fm
                    pil, ctype = FORMATS[target_fm]
                    animated = bool(getattr(im, "is_animated", False)) and not w and not h and pil == "WEBP"
                    icc = im.info.get("icc_profile")
                    exif_bytes, xmp_bytes, pnginfo, comment_bytes = file_metadata.build_image_metadata(
                        im, pil, meta_policy, stamp, transposed=not animated
                    )
                    if not animated:
                        im = ImageOps.exif_transpose(im)
                    fm = target_fm
                    ow, oh = im.size
                    if w or h:
                        if fit == "cover" and w and h:
                            cw, ch = min(w, ow), min(h, oh)
                            scale = max(cw / float(ow), ch / float(oh))
                            sw, sh = max(1, round(ow * scale)), max(1, round(oh * scale))
                            scaled = _gpu_resize_pil(im, sw, sh, use_gpu)
                            left = max(0, (sw - cw) // 2)
                            top = max(0, (sh - ch) // 2)
                            im = scaled.crop((left, top, left + cw, top + ch))
                        elif fit == "fill" and w and h:
                            im = _gpu_resize_pil(im, w, h, use_gpu)
                        elif fit == "contain" and w and h:
                            iw, ih = _thumb_size(ow, oh, w, h)
                            inner = _gpu_resize_pil(im, iw, ih, use_gpu)
                            mode = "RGBA" if fm in ("png", "webp", "avif") else "RGB"
                            canvas = Image.new(mode, (w, h), (255, 255, 255, 0) if mode == "RGBA" else (255, 255, 255))
                            canvas.paste(inner.convert(mode), ((w - inner.width) // 2, (h - inner.height) // 2))
                            im = canvas
                        else:
                            iw, ih = _thumb_size(ow, oh, w, h)
                            if (iw, ih) != (ow, oh):
                                im = _gpu_resize_pil(im, iw, ih, use_gpu)
                    pil, ctype = FORMATS[fm]
                    if pil == "JPEG" and im.mode not in ("RGB", "L"):
                        bg = Image.new("RGB", im.size, (255, 255, 255))
                        rgba = im.convert("RGBA")
                        bg.paste(rgba, mask=rgba.split()[-1])
                        im = bg
                    elif im.mode in ("P", "LA", "I;16", "I", "F", "CMYK") and not animated:
                        # (an animation stays as it is: convert() would keep only its first frame; the WebP
                        # encoder converts every frame itself)
                        im = im.convert("RGBA" if pil != "JPEG" else "RGB")
                    buf = io.BytesIO()
                    opts = {"quality": q}
                    if pil == "WEBP":
                        opts["method"] = 5
                        if animated:
                            # every frame keeps its own duration (without the list Pillow repeats frame 0's on
                            # all of them); same rules as media/imaging.py _encode_animated
                            durations = []
                            for i in range(im.n_frames):
                                im.seek(i)
                                d = int(im.info.get("duration") or 0)
                                durations.append(d if d > 10 else 100)   # browsers show 0-10 ms frames for 100 ms
                            im.seek(0)
                            opts.update(save_all=True, method=4, duration=durations,
                                        loop=int(im.info.get("loop", 1)))   # no loop extension: played once
                    if pil == "JPEG":
                        opts.update(optimize=True, progressive=True)
                    if pil == "PNG":
                        opts = {"optimize": True}
                    if icc and (pil != "WEBP" or icc[16:20] == b"RGB "):
                        opts["icc_profile"] = icc
                    if pil in ("JPEG", "PNG", "WEBP", "AVIF") and exif_bytes:
                        opts["exif"] = exif_bytes
                    if pil in ("JPEG", "WEBP", "AVIF") and xmp_bytes:
                        opts["xmp"] = xmp_bytes
                    if pil == "JPEG" and comment_bytes:
                        opts["comment"] = comment_bytes
                    if pil == "PNG" and pnginfo is not None:
                        opts["pnginfo"] = pnginfo
                    im.save(buf, pil, **opts)
        except Image.DecompressionBombError as e:
            raise MaxMegapixelsError(None, max_mp) from e
    return buf.getvalue(), fm, ctype


class Handler(BaseHTTPRequestHandler):
    server_version = "StrataTransform"
    sys_version = ""

    def log_message(self, *a):
        pass

    def plain(self, code, msg):
        body = msg.encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if code in (429, 503):
            self.send_header("Retry-After", "15")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            return self.plain(403, "forbidden")
        c = conf()
        u = urllib.parse.urlsplit(self.path)
        if u.path == "/_gate":
            return self.gate(c)
        mount = c.get("mounts", {}).get(self.headers.get("X-Strata-Mount", ""))
        if not mount:
            return self.plain(404, "not found")
        try:
            q = {k: v[-1] for k, v in urllib.parse.parse_qs(u.query, keep_blank_values=True, max_num_fields=64).items()}
        except ValueError:
            return self.plain(400, "too many query modifiers")
        full, rel = resolve(mount, u.path)
        if not full:
            return self.plain(404, "not found")
        if os.path.isdir(full) and self.headers.get("X-Strata-Gallery") == "1" and not q.get("ver") \
                and (self.headers.get("X-Strata-Embed") == "1" or q.get("card")):
            return self.preview(full, None, q, c, u.path)
        src = full
        if q.get("ver"):
            if not re.fullmatch(r"\d{1,6}", q["ver"]):
                return self.plain(400, "ver must be a number")
            src = version_file(mount, rel, int(q["ver"]))
        if not os.path.isfile(src):
            return self.plain(404, "not found")
        st = os.stat(src)
        if not q.get("ver") and q.get("lyrics") == "1":
            return self.lyrics(full, st, c)
        if not q.get("ver") and q.get("art") == "1":
            return self.art(full, st, c)
        if not q.get("ver") and (self.headers.get("X-Strata-Embed") == "1" or q.get("card")):
            return self.preview(full, st, q, c, u.path)
        cache = self.headers.get("X-Strata-Cache") or "public, max-age=31536000, immutable"
        edge = self.headers.get("X-Strata-Edge-Cache") or ""  # Cloudflare-only TTL, sent on successful answers only
        ext = os.path.splitext(full)[1].lower()
        bypass = (q.get("nocompress", "0").lower() in ("", "1", "true", "yes", "on") or
                  "no-transform" in (v.strip() for v in self.headers.get("Cache-Control", "").lower().split(",")))
        if ext[1:] in AUDIO_INPUTS:
            try:
                return self.audio_file(src, st, ext[1:], q, c, cache, edge, bypass)
            except (ValueError, FormatRefused, audio.AudioError) as e:
                return self.plain(getattr(e, "status", 403 if isinstance(e, FormatRefused) else 400), str(e))
            except OSError:   # (a locked or unreadable file: its message names the path, so never echo it)
                return self.plain(503, "audio unavailable; try again shortly")
        mid = self.headers.get("X-Strata-Mount", "")
        host = (self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "").split(",")[0].strip()
        url_path = urllib.parse.unquote(u.path)
        meta_policy, stamp = _resolve_req_metadata(c, mid, rel, url_path, host)
        img_cfg = c.get("image") or {}
        auto_img = bool(img_cfg.get("auto_compress", True))
        auto_fmt = str(img_cfg.get("auto_format") or "webp").lower()
        if auto_fmt not in FORMATS:
            auto_fmt = "webp"
        wants_tf = "f" in q or any(q.get(k) for k in ("w", "h", "fm", "q", "fit"))
        auto_apply = auto_img and ext in IMAGE_EXT and not q.get("ver") and not q.get("card") and not bypass
        if (wants_tf or auto_apply) and not bypass:
            if ext not in IMAGE_EXT:
                return self.plain(415, "image modifiers only apply to images")
            if st.st_size > 150 << 20:
                return self.plain(413, "image too large to transform")
            try:
                client = None
                if "f" in q:
                    opt = c.get("transcoding") or TRANSCODING
                    q["fm"] = requested_format(q, opt, IMAGE_OUTPUTS)
                    q["q"] = quality(q, 82, {"low": 65, "medium": 82, "high": 92}, range(1, 101))
                    client = self.headers.get("X-Strata-Client-Ip", "")
                    cache, edge = NO_STORE, "no-store"
                elif auto_apply and "fm" not in q:
                    q["fm"] = auto_fmt
                data, ctype, state = transform(src, st, q, c, client, meta_policy=meta_policy, stamp=stamp)
            except MaxMegapixelsError as e:
                fwd_q = {k: v for k, v in q.items() if k not in ("f", "fm", "w", "h", "fit", "q")}
                fwd_q["nocompress"] = "1"
                loc = u.path + ("?" + urllib.parse.urlencode(fwd_q) if fwd_q else "")
                msg = str(e).encode("utf-8")
                self.send_response(302)
                self.send_header("Location", loc)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(msg)))
                self.send_header("Cache-Control", NO_STORE)
                self.send_header("Cloudflare-CDN-Cache-Control", "no-store")
                self.send_header("X-Strata-Transform", "nocompress;reason=max_mp_exceeded")
                self.send_header("X-Strata-Error", str(e))
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(msg)
                return
            except FormatRefused as e:
                return self.plain(403, str(e))
            except audio.AudioError as e:
                return self.plain(e.status, str(e))
            except ValueError as e:
                return self.plain(400, str(e))
            except Exception as e:
                return self.plain(422, "could not transform this image (%s)" % e.__class__.__name__)
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache)
            if edge:
                self.send_header("Cloudflare-CDN-Cache-Control", edge)
            self.send_header("ETag", '"%s"' % hashlib.sha1(data).hexdigest()[:20])
            self.send_header("X-Strata-Transform", state)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
            return
        if bypass and wants_tf:
            cache, edge = NO_STORE, "no-store"
        if not q.get("ver") and ext[1:] in file_metadata.SCRUB_EXT and not (meta_policy["keep_metadata"] and meta_policy["keep_location"]):
            cache_dir = c.get("cache_dir") or instance.home("data", "tcache")
            scrubbed = _scrubbed_stream_path(src, st, ext[1:], cache_dir, meta_policy, stamp, c.get("tools") or {})
            if scrubbed:
                src = scrubbed
                st = os.stat(scrubbed)
        return self.stream(src, st, mimetypes.guess_type(full)[0] or "application/octet-stream", cache, edge)

    do_HEAD = do_GET

    def audio_file(self, src, st, ext, q, c, cache, edge, bypass):
        mode = c.get("transcoding") or TRANSCODING
        client = self.headers.get("X-Strata-Client-Ip", "")
        ct = audio.OUTPUT[ext][2] if ext in audio.OUTPUT else mimetypes.guess_type("audio." + ext)[0]
        ct = ct or "application/octet-stream"
        if q.get("audioinfo") == "1":
            info = audio.probe_info(src, st, ext, c)
            body = json.dumps(info, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Cloudflare-CDN-Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
            return
        if "transco" in q:
            t_val = (q.get("transco") or "").strip().lower()
            new_q = [(k, v) for k, v in q.items() if k != "transco" and (k != "f" or not t_val)]
            if t_val:
                new_q.append(("f", t_val))
            url_path = urllib.parse.urlsplit(self.path).path or "/"
            loc = url_path + ("?" + urllib.parse.urlencode(new_q) if new_q else "")
            self.send_response(302)
            self.send_header("Location", loc)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Cloudflare-CDN-Cache-Control", "no-store")
            self.end_headers()
            return
        if q.get("tags") == "1":
            match = re.fullmatch(r"bytes=(\d{1,19})-(\d{1,19})", self.headers.get("Range", ""))
            if (not match or self.headers.get("If-Range")
                    or not 0 <= int(match[2]) - int(match[1]) < OPEN_RANGE):
                return self.plain(400, "audio metadata requires a range of up to 2 MiB")
            return self.stream(src, st, ct, NO_STORE, "no-store")
        if "stream" in q and "full" not in q and not bypass and q.get("dl") != "1":
            if "f" in q:
                raise ValueError("use either segments or an output format")
            return self.audio_segments(src, st, q, c, client)
        fmt = None
        if not bypass and "f" in q:
            req_f = (q.get("f") or "").strip().lower()
            dl_prof = resolve_audio_profile(mode, ext) if q.get("dl") == "1" else None
            if dl_prof and req_f == dl_prof[0] and req_f in audio.OUTPUT:
                fmt = req_f
            else:
                fmt = requested_format(q, mode, audio.OUTPUT)
        profile = None
        if not bypass and fmt is None and q.get("raw") != "1" and q.get("dl") != "1":
            profile = resolve_audio_profile(mode, ext)
        if fmt or profile:
            out = fmt or profile[0]
            rate = audio.bitrate(q, out, mode) if fmt else profile[1]
            variant = audio.derivative(src, st, out, rate, c, client,
                                       generate=bool(fmt) or mode["mode"] == "on-demand",
                                       allow_passthrough=not bool(fmt))
            cache, edge = NO_STORE, "no-store"
            if variant:
                vst = st if variant == src else os.stat(variant)
                vct = ct if variant == src else audio.OUTPUT[out][2]
                disp = self._dl_disposition(src, ext if variant == src else out) if q.get("dl") == "1" else ""
                return self.stream(variant, vst, vct, cache, edge,
                                   cap_open="full" not in q and q.get("dl") != "1",
                                   disposition=disp)
        if bypass:
            cache, edge = NO_STORE, "no-store"
        disp = self._dl_disposition(src, ext) if q.get("dl") == "1" else ""
        return self.stream(src, st, ct, cache, edge,
                           cap_open="full" not in q and q.get("dl") != "1",
                           disposition=disp)

    @staticmethod
    def _dl_disposition(src, ext_out):
        stem = os.path.splitext(os.path.basename(src))[0] or "audio"
        dl_name = "%s.%s" % (stem, ext_out.lstrip("."))
        ascii_name = re.sub(r'[^\x20-\x7e]', '_', dl_name).replace('"', '_').replace('\\', '_')
        return "attachment; filename=\"%s\"; filename*=UTF-8''%s" % (ascii_name, urllib.parse.quote(dl_name))

    def audio_segments(self, src, st, q, c, client):
        part = q["stream"]
        manifest = part in ("1", "hls") and "segv" not in q
        if not manifest and part != "init" and not re.fullmatch(r"\d{1,4}", part):
            return self.plain(400, "invalid audio segment")
        path = audio.cache_file(src, st, "stream", 128, c)
        version = os.path.basename(path).split(".")[0][:20]
        if not manifest and q.get("segv") != version:
            return self.plain(404, "audio segment expired")
        path = audio.derivative(src, st, "stream", 128, c, client, generate=manifest)
        if not path:
            return self.plain(404, "audio segment expired")
        query = {k: q[k] for k in ("sig", "exp", "ver") if k in q}
        query["segv"] = version
        init, segments, url = audio.playlist(path, query)
        if manifest and part == "hls":
            lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-MEDIA-SEQUENCE:0",
                     "#EXT-X-TARGETDURATION:7", '#EXT-X-MAP:URI="%s"' % url("init")]
            for i, (seconds, _, _) in enumerate(segments):
                lines.extend(["#EXTINF:%.6f," % seconds, url(i)])
            data = ("\n".join(lines + ["#EXT-X-ENDLIST", ""])).encode()
            ct = "application/vnd.apple.mpegurl"
        elif manifest:
            data = json.dumps({"init": url("init"), "segments": [[seconds, url(i)] for i, (seconds, _, _) in enumerate(segments)]}).encode()
            ct = "application/json"
        else:
            if part != "init" and int(part) >= len(segments):
                return self.plain(404, "audio segment not found")
            size, offset = init if part == "init" else segments[int(part)][1:]
            with open(path, "rb") as f:
                f.seek(offset)
                data = f.read(size)
            if len(data) != size:
                return self.plain(503, "audio segment unavailable")
            ct = "audio/mp4"
        self.send_response(200)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", NO_STORE)
        self.send_header("Cloudflare-CDN-Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def art(self, path, st, c):
        """Audio player cover (?art=1): the embedded cover or a cover image beside the file, as WebP; 404 when
        there is none. Same URL for every version of the file, so the browser and the edge revalidate it daily
        (the ETag is the file version)."""
        import audiocard
        if os.path.splitext(path)[1].lower() not in audiocard.AUDIO_EXT:
            return self.plain(404, "not found")
        cache_dir = c.get("cache_dir") or instance.home("data", "tcache")
        try:
            data, key = audiocard.cover(path, st, cache_dir)
        except Exception as e:
            return self.plain(422, "could not read the cover (%s)" % e.__class__.__name__)
        etag = '"art-%s"' % key[:16]
        if data is None:
            body = b"no cover"
            self.send_response(404)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=300")
            self.send_header("Cloudflare-CDN-Cache-Control", "max-age=300")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
            return
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/webp")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.send_header("Cloudflare-CDN-Cache-Control", "max-age=86400")
        self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def lyrics(self, path, st, c):
        """Audio player public lyrics lookup (?lyrics=1). External requests run only when audio_player.auto_lyrics is on."""
        import audiocard
        import lyrics
        if os.path.splitext(path)[1].lower() not in audiocard.AUDIO_EXT:
            return self.plain(404, "not found")
        payload = lyrics.lookup(path, st, c)
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Cloudflare-CDN-Cache-Control", "no-store")
        self.send_header("X-Robots-Tag", "noindex")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def preview(self, path, st, q, c, url_path):
        """Link previews. The page answers one client class (crawlers) on a URL that serves the file to everyone
        else, so it must never be stored at the edge; the card URL carries the file version and is cached for good."""
        import audiocard
        import cards
        if self.headers.get("X-Strata-Warm") == "1":  # Theriac drawing ahead of time: never on a busy machine
            cpu = cpu_percent()
            if cpu is not None and cpu > 70:
                return self.plain(503, "busy, try later")
        ov = overrides(c, self.headers.get("X-Strata-Mount", ""), url_path, st is None)
        if ov.get("off"):  # previews switched off here: crawlers get what everyone gets
            if q.get("card") or st is None:
                return self.plain(404, "not found")
            return self.stream(path, st, mimetypes.guess_type(path)[0] or "application/octet-stream", "private, no-store")
        cache_dir = c.get("cache_dir") or instance.home("data", "tcache")
        kind = ov.get("kind", "")
        audio = st is not None and (kind == "audio" or (not kind and os.path.splitext(path)[1].lower() in audiocard.AUDIO_EXT))
        try:
            if audio:
                data, info = audiocard.card(path, st, cache_dir, ov)
            else:
                where = urllib.parse.unquote(url_path.rstrip("/").rsplit("/", 1)[0] + "/")  # the folder it sits in
                keep = servable = None
                if st is None:  # a folder card: leave out what the drive's hide / forbid rules cover, draw no held picture
                    base = urllib.parse.unquote(url_path.rstrip("/")) + "/"
                    keep = cards.rule_filter(base, self.headers.get("X-Strata-Gallery-Hide", ""),
                                             self.headers.get("X-Strata-Gallery-Allow", ""))
                    servable = cards.gate_filter(self.headers.get("X-Strata-Scan", ""), self.headers.get("X-Strata-Mount", ""),
                                                 base, self.headers.get("X-Strata-Scan-Ext", ""))
                data, info = cards.card(path, st, cache_dir, st is None, where, ov, keep, servable)
        except Exception as e:
            return self.plain(422, "could not draw the preview (%s)" % e.__class__.__name__)
        v = info["key"][:12]
        img_cfg = c.get("image") or {}
        auto_img = bool(img_cfg.get("auto_compress", True))
        auto_fmt = str(img_cfg.get("auto_format") or "webp").lower()
        if auto_fmt not in FORMATS:
            auto_fmt = "webp"
        bypass = q.get("nocompress", "0").lower() in ("", "1", "true", "yes", "on")
        if q.get("card"):
            want_fm = (q.get("fm") or (auto_fmt if auto_img and not bypass else "jpeg")).lower()
            if want_fm in ("webp", "avif") and not bypass:
                from PIL import Image
                buf = io.BytesIO()
                with Image.open(io.BytesIO(data)) as cim:
                    cim.save(buf, "WEBP" if want_fm == "webp" else "AVIF", quality=82)
                data, ctype = buf.getvalue(), ("image/webp" if want_fm == "webp" else "image/avif")
            else:
                ctype = "image/jpeg"
            body = data
            cache = "public, max-age=31536000, immutable" if q.get("v") == v else "public, max-age=300"
        else:
            def _with_img_fm(raw_url):
                if not auto_img or not raw_url:
                    return raw_url
                u_p = urllib.parse.urlsplit(raw_url)
                qs = urllib.parse.parse_qs(u_p.query, keep_blank_values=True)
                if any(k in qs for k in ("nocompress", "fm", "f", "_v")):
                    return raw_url
                sep = "&" if u_p.query else "?"
                return "%s%sfm=%s" % (raw_url, sep, urllib.parse.quote(auto_fmt))

            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
            local = re.match(r"(localhost|127\.|10\.|192\.168\.|\[)", host)
            page = "%s://%s%s" % ("http" if local else "https", host, url_path)
            image = ov.get("image") or ""
            if image.startswith("/"):
                image = "%s://%s%s" % ("http" if local else "https", host, urllib.parse.quote(image))
            embed_img = _with_img_fm(image) if image else _with_img_fm(page + "?card=1&v=" + v)
            body = (audiocard if audio else cards).embed_html(info, page, embed_img, host, bool(image))
            ctype, cache = "text/html; charset=utf-8", "private, no-store"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        if ctype.startswith("text/html"):
            self.send_header("Cloudflare-CDN-Cache-Control", "no-store")
            self.send_header("X-Robots-Tag", "noindex")
        self.send_header("ETag", '"%s"' % v)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def stream(self, src, st, ctype, cache, edge="", cap_open=False, disposition=""):
        size = st.st_size
        start, end, code = 0, max(0, size - 1), 200
        m = re.fullmatch(r"bytes=(\d{0,19})-(\d{0,19})", self.headers.get("Range") or "")
        modified = self.date_time_string(st.st_mtime)
        etag = '"%x-%x"' % (st.st_mtime_ns, size)
        if self.headers.get("If-Range", "") not in ("", modified, etag) or self.command == "HEAD":
            m = None
        if m and size and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
                if cap_open and not m.group(2) and end - start + 1 > OPEN_RANGE:
                    end = start + OPEN_RANGE - 1
                    cache, edge = NO_STORE, "no-store"
            else:
                start = max(0, size - int(m.group(2)))
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", "bytes */%d" % size)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            code = 206
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(end - start + 1 if size else 0))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache)
        if edge:
            self.send_header("Cloudflare-CDN-Cache-Control", edge)
        if disposition:
            self.send_header("Content-Disposition", disposition)
        self.send_header("Last-Modified", modified)
        self.send_header("ETag", etag)
        if code == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        if self.command == "HEAD" or not size:
            return
        with open(src, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left:
                buf = f.read(min(left, 1 << 20))
                if not buf:
                    break
                try:
                    self.wfile.write(buf)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    return
                left -= len(buf)

    def gate(self, c):
        uri = self.headers.get("X-Forwarded-Uri") or ""
        u = urllib.parse.urlsplit(uri)
        q = {k: v[-1] for k, v in urllib.parse.parse_qs(u.query).items()}
        try:
            exp = int(q.get("exp", "0"))
        except ValueError:
            exp = 0
        sig = q.get("sig", "")
        secret = sign_secret()
        if not secret or not sig or exp < time.time():
            return self.plain(403, "This link has expired or is not valid." if sig else "A signed link is required.")
        if not hmac.compare_digest(sign(secret, u.path, exp).encode(), sig.encode()):  # bytes: a non-ASCII sig raises on str
            return self.plain(403, "This link is not valid.")
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def refuse(self):
        self.plain(405, "method not allowed")

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = refuse


def diagnose():
    """Written at start-up so a missing Pillow is visible without a console."""
    info = dict(_DIAG, executable=sys.executable, path=sys.path, env={k: os.environ.get(k) for k in ("APPDATA", "USERPROFILE", "HOME", "PYTHONNOUSERSITE")})
    try:
        import PIL
        info["pillow"] = PIL.__version__
    except Exception as e:
        info["pillow_error"] = "%s: %s" % (e.__class__.__name__, e)
    try:
        info["gpu"] = gpu_compute.status()
    except Exception as e:
        info["gpu_error"] = "%s: %s" % (e.__class__.__name__, e)
    try:
        with open(instance.home("transform", "diag.json"), "w", encoding="utf-8") as f:
            json.dump(info, f, indent=1)
    except OSError:
        pass


def main():
    diagnose()
    gst = gpu_compute.status()
    host, port = conf().get("listen", "127.0.0.1:8083").rsplit(":", 1)
    try:
        srv = instance.ExclusiveHTTPServer((host, int(port)), Handler)
    except OSError as e:   # a second copy (a task started twice) stops here instead of sharing the port
        sys.exit("transform: can't listen on %s:%s (%s) - is it already running?" % (host, port, e))
    threading.Thread(target=housekeeping, daemon=True).start()
    threading.Thread(target=audio.prewarm, args=(conf,), daemon=True).start()
    gpu_lbl = "%s (%s)" % (gst.get("device"), gst.get("platform")) if gst.get("available") else "cpu"
    print(time.strftime("%H:%M:%S"), "strata transform on http://%s:%s [gpu: %s]" % (host, port, gpu_lbl), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()

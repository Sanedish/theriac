"""Metadata inspection, scrubbing, CDN replacement stamping, and editing across media and documents."""
import base64
import hashlib
import io
import json
import math
import os
import re
import struct
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile

_ROOT = os.path.dirname(os.path.abspath(__file__))
_VENDOR = os.path.join(_ROOT, "vendor")

SCRUB_IMAGE_EXT = ("jpg", "jpeg", "png", "webp", "avif", "gif", "tif", "tiff")
SCRUB_VIDEO_EXT = ("mp4", "m4v", "mov", "webm", "mkv")
SCRUB_DOC_EXT = ("pdf", "svg", "docx", "xlsx", "pptx", "odt", "ods", "odp")
SCRUB_EXT = SCRUB_IMAGE_EXT + SCRUB_VIDEO_EXT + SCRUB_DOC_EXT
SCRUB_RX = "|".join(SCRUB_EXT)

AUDIO_EDIT_EXT = ("mp3", "m4a", "flac", "opus", "ogg", "wav")
IMAGE_EDIT_EXT = ("jpg", "jpeg", "png", "webp", "avif", "tif", "tiff")
ALL_AUDIO_EXT = tuple("mp3 m4a aac flac ogg oga opus wav aif aiff weba alac wma amr wv ape".split())

STANDARD_FIELDS = ("software", "artist", "copyright", "description", "comment", "source")
PLACEHOLDERS = ("{host}", "{brand}", "{url}", "{path}", "{filename}", "{year}")
CUSTOM_KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.:-]{0,47}$")
CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")
ISO6709_RE = re.compile(r"^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)")
LOC_KEY_RE = re.compile(r"(?:^|[._:-])(gps|location|geolocation|latitude|longitude|lat|lon|lng|xyz|©xyz|city|country|countrycode|state|province|sublocation)(?:$|[._:-])", re.I)

DEFAULTS = {
    "keep_metadata": False,
    "keep_location": False,
    "replace_enabled": True,
    "fields": {
        "software": "{brand}",
        "artist": "{brand}",
        "copyright": "Served by {host}",
        "description": "Pulled from {url}",
        "comment": "Origin: {host}",
        "source": "{url}",
    },
    "custom_fields": {},
}

MAX_IMAGE_PIXELS = 350_000_000
MAX_SCRUB_BYTES = 256 << 20
MAX_VIDEO_BYTES = 512 << 20
MAX_DOC_BYTES = 128 << 20
MAX_SVG_BYTES = 16 << 20
MAX_ZIP_ENTRIES = 5000

VIDEO_DEMUXERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"
AUDIO_DEMUXERS = "mp3,aac,flac,ogg,wav,w64,aiff,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,asf,amr,amrnb,amrwb,wv,ape"
VIDEO_MUXERS = {"mp4": "mp4", "m4v": "mp4", "mov": "mov", "webm": "webm", "mkv": "matroska"}
AUDIO_MUXERS = {
    "mp3": ("mp3", "libmp3lame"),
    "m4a": ("ipod", "aac"),
    "aac": ("adts", "aac"),
    "opus": ("opus", "libopus"),
    "ogg": ("ogg", "libvorbis"),
    "flac": ("flac", "flac"),
    "wav": ("wav", "pcm_s16le"),
}

_XMP_LOC_NAMES = frozenset((
    "gpslatitude", "gpslongitude", "gpsaltitude", "gpsaltituderef", "gpsdatestamp",
    "gpstimestamp", "gpsimgdirection", "gpsimgdirectionref", "gpsspeed", "gpsspeedref",
    "gpsmapdatum", "gpsprocessingmethod", "gpsversionid", "city", "state", "country",
    "countrycode", "location", "locationshown", "locationcreated", "sublocation",
))

_OFFICE_NS = {
    "cp": "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
    "dc": "http://purl.org/dc/elements/1.1/",
    "dcterms": "http://purl.org/dc/terms/",
    "ep": "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties",
    "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
    "meta": "urn:oasis:names:tc:opendocument:xmlns:meta:1.0",
    "rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    "svg": "http://www.w3.org/2000/svg",
}


def _ensure_vendor():
    if os.path.isdir(_VENDOR) and _VENDOR not in sys.path:
        sys.path.insert(0, _VENDOR)


def _sandbox():
    try:
        import sandbox
        return sandbox
    except ImportError:
        from media import sandbox
        return sandbox


def _pil():
    _ensure_vendor()
    from PIL import ExifTags, Image, ImageOps, PngImagePlugin
    return Image, ImageOps, PngImagePlugin, ExifTags


def _pypdf():
    _ensure_vendor()
    import pypdf
    return pypdf


# ---------------------------------------------------------------- settings & policy

def _clean_text(val, limit=300):
    if not isinstance(val, str):
        raise ValueError("metadata field values must be text")
    s = CTRL_RE.sub("", val).strip()
    if len(s) > limit:
        raise ValueError("metadata field value exceeds %d characters" % limit)
    return s


def settings(raw):
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("metadata settings must be an object")
    out = {
        "keep_metadata": raw.get("keep_metadata", DEFAULTS["keep_metadata"]),
        "keep_location": raw.get("keep_location", DEFAULTS["keep_location"]),
        "replace_enabled": raw.get("replace_enabled", DEFAULTS["replace_enabled"]),
        "fields": dict(DEFAULTS["fields"]),
        "custom_fields": {},
    }
    extra = set(raw) - set(DEFAULTS)
    if extra:
        raise ValueError("unknown metadata setting")
    for flag in ("keep_metadata", "keep_location", "replace_enabled"):
        if type(out[flag]) is not bool:
            raise ValueError("%s must be a boolean" % flag)
    fields = raw.get("fields")
    if fields is not None:
        if not isinstance(fields, dict):
            raise ValueError("fields must be an object")
        if not set(fields).issubset(STANDARD_FIELDS):
            raise ValueError("unknown standard metadata field")
        for k in STANDARD_FIELDS:
            if k in fields:
                out["fields"][k] = _clean_text(fields[k])
    custom = raw.get("custom_fields")
    if custom is not None:
        if not isinstance(custom, dict) or len(custom) > 16:
            raise ValueError("custom_fields must be an object with at most 16 entries")
        seen = set()
        for k, v in custom.items():
            if not isinstance(k, str) or not CUSTOM_KEY_RE.fullmatch(k.strip()):
                raise ValueError("invalid custom metadata field name")
            kn = k.strip()
            if kn.lower() in seen:
                raise ValueError("duplicate custom metadata field name")
            seen.add(kn.lower())
            out["custom_fields"][kn] = _clean_text(v)
    return out


def override_key(mount_id, rel):
    parts = [p for p in str(rel or "").replace("\\", "/").split("/") if p]
    return "%s:/%s" % (mount_id, "/".join(parts))


def resolve_policy(conf, mount_id, rel, overrides=None):
    c = conf or DEFAULTS
    g_meta = bool(c.get("keep_metadata", False))
    g_loc = bool(c.get("keep_location", False))
    ov = (overrides or {}).get(override_key(mount_id, rel)) or {}
    r_meta = ov.get("keep_metadata")
    r_loc = ov.get("keep_location")
    if r_meta is not None:
        r_meta = bool(r_meta)
    if r_loc is not None:
        r_loc = bool(r_loc)
    return {
        "keep_metadata": g_meta if r_meta is None else r_meta,
        "keep_location": g_loc if r_loc is None else r_loc,
        "replace_enabled": bool(c.get("replace_enabled", True)),
        "raw_keep_metadata": r_meta,
        "raw_keep_location": r_loc,
        "global_keep_metadata": g_meta,
        "global_keep_location": g_loc,
        "is_override": r_meta is not None or r_loc is not None,
    }


def needs_scrub_route(conf, overrides=None):
    c = conf or DEFAULTS
    if not c.get("keep_metadata", False) or not c.get("keep_location", False):
        return True
    for ov in (overrides or {}).values():
        if ov.get("keep_metadata") is False or ov.get("keep_location") is False:
            return True
    return False


def render_stamp(conf, host="", rel="", brand=""):
    c = conf or DEFAULTS
    if not c.get("replace_enabled", True):
        return {}
    host_s = str(host or "").strip()
    brand_s = str(brand or "").strip() or "Theriac"
    parts = [p for p in str(rel or "").replace("\\", "/").split("/") if p]
    norm_rel = "/" + "/".join(parts)
    filename = parts[-1] if parts else (host_s or "file")
    url = ("https://%s%s" % (host_s, norm_rel)) if host_s else norm_rel
    year = time.strftime("%Y", time.gmtime())
    subs = {
        "{host}": host_s or brand_s,
        "{brand}": brand_s,
        "{url}": url,
        "{path}": norm_rel,
        "{filename}": filename,
        "{year}": year,
    }

    def expand(tmpl):
        val = str(tmpl or "")
        for k, v in subs.items():
            val = val.replace(k, v)
        return CTRL_RE.sub("", val).strip()

    out = {}
    fields = c.get("fields") or DEFAULTS["fields"]
    for k in STANDARD_FIELDS:
        v = expand(fields.get(k, ""))
        if v:
            out[k] = v
    for k, tmpl in (c.get("custom_fields") or {}).items():
        v = expand(tmpl)
        if v:
            out[k] = v
    return out


def policy_token(policy, stamp):
    if not policy:
        return ""
    if not policy["keep_metadata"] and not policy["keep_location"] and not stamp:
        return ""
    raw = json.dumps([bool(policy["keep_metadata"]), bool(policy["keep_location"]), stamp or {}], sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


# ---------------------------------------------------------------- location helpers

def _rational_to_float(val):
    try:
        if isinstance(val, tuple) and len(val) == 2:
            return float(val[0]) / float(val[1]) if val[1] else None
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def gps_to_decimal(gps_ifd):
    if not gps_ifd:
        return None, None
    lat_v, lat_r = gps_ifd.get(2), gps_ifd.get(1)
    lon_v, lon_r = gps_ifd.get(4), gps_ifd.get(3)
    if not (lat_v and lon_v and len(lat_v) == 3 and len(lon_v) == 3):
        return None, None
    dms_lat = [_rational_to_float(x) for x in lat_v]
    dms_lon = [_rational_to_float(x) for x in lon_v]
    if any(x is None for x in dms_lat + dms_lon):
        return None, None
    lat = dms_lat[0] + dms_lat[1] / 60.0 + dms_lat[2] / 3600.0
    lon = dms_lon[0] + dms_lon[1] / 60.0 + dms_lon[2] / 3600.0
    if str(lat_r or "N").upper().startswith("S"):
        lat = -lat
    if str(lon_r or "E").upper().startswith("W"):
        lon = -lon
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None, None
    return round(lat, 6), round(lon, 6)


def parse_iso6709(val):
    m = ISO6709_RE.match(str(val or "").strip())
    if not m:
        return None, None
    try:
        lat, lon = float(m.group(1)), float(m.group(2))
        if -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0:
            return round(lat, 6), round(lon, 6)
    except ValueError:
        pass
    return None, None


def _loc_dict(lat, lon):
    if lat is None or lon is None:
        return None
    return {
        "lat": lat,
        "lon": lon,
        "map_url": "https://www.openstreetmap.org/?mlat=%.6f&mlon=%.6f#map=15/%.6f/%.6f" % (lat, lon, lat, lon),
    }


def _is_location_key(key):
    s = str(key or "").strip()
    sl = s.lower()
    if sl in _XMP_LOC_NAMES:
        return True
    return bool(LOC_KEY_RE.search(sl))


def _xml_local(tag):
    return tag.rsplit("}", 1)[-1].rsplit(":", 1)[-1].lower()


def strip_xmp_location(xmp_bytes):
    if not xmp_bytes:
        return b""
    try:
        root = ET.fromstring(xmp_bytes.decode("utf-8", "replace"))
    except Exception:
        return b""

    def clean(elem):
        for attr in list(elem.attrib):
            if _xml_local(attr) in _XMP_LOC_NAMES or _is_location_key(_xml_local(attr)):
                del elem.attrib[attr]
        for child in list(elem):
            if _xml_local(child.tag) in _XMP_LOC_NAMES or _is_location_key(_xml_local(child.tag)):
                elem.remove(child)
            else:
                clean(child)

    clean(root)
    return ET.tostring(root, encoding="utf-8")


# ---------------------------------------------------------------- images

_STD_EXIF_TAGS = {
    "software": 0x0131,
    "artist": 0x013B,
    "copyright": 0x8298,
    "description": 0x010E,
}


def _decode_user_comment(val):
    if isinstance(val, (bytes, bytearray)):
        raw = bytes(val)
        for prefix in (b"ASCII\x00\x00\x00", b"UNICODE\x00", b"JIS\x00\x00\x00\x00\x00"):
            if raw.startswith(prefix):
                raw = raw[len(prefix):]
                break
        return raw.decode("utf-8", "replace").rstrip("\x00")
    return str(val or "")


def _extract_xmp_source(xmp_bytes):
    if not xmp_bytes:
        return ""
    try:
        root = ET.fromstring(xmp_bytes.decode("utf-8", "replace"))
        for el in root.iter():
            if _xml_local(el.tag) == "source" and (el.text or "").strip():
                return el.text.strip()
            for attr, val in el.attrib.items():
                if _xml_local(attr) == "source" and (val or "").strip():
                    return val.strip()
    except Exception:
        pass
    return ""


def _set_xmp_source(xmp_bytes, source_val):
    dc_ns = _OFFICE_NS["dc"]
    rdf_ns = _OFFICE_NS["rdf"]
    x_ns = "adobe:ns:meta/"
    ET.register_namespace("x", x_ns)
    ET.register_namespace("rdf", rdf_ns)
    ET.register_namespace("dc", dc_ns)
    root = None
    if xmp_bytes:
        try:
            root = ET.fromstring(xmp_bytes.decode("utf-8", "replace"))
        except Exception:
            root = None
    if root is None:
        if not source_val:
            return b""
        root = ET.Element("{%s}xmpmeta" % x_ns)
        rdf = ET.SubElement(root, "{%s}RDF" % rdf_ns)
        desc = ET.SubElement(rdf, "{%s}Description" % rdf_ns)
    else:
        for el in root.iter():
            for child in list(el):
                if _xml_local(child.tag) == "source":
                    el.remove(child)
            for attr in list(el.attrib):
                if _xml_local(attr) == "source":
                    del el.attrib[attr]
        desc = next((el for el in root.iter() if _xml_local(el.tag) == "description"), None)
        if desc is None:
            rdf = next((el for el in root.iter() if _xml_local(el.tag) == "rdf"), None)
            if rdf is None:
                rdf = ET.SubElement(root, "{%s}RDF" % rdf_ns)
            desc = ET.SubElement(rdf, "{%s}Description" % rdf_ns)
    if source_val:
        src_el = ET.SubElement(desc, "{%s}source" % dc_ns)
        src_el.text = source_val
    return ET.tostring(root, encoding="utf-8")


def _apply_stamp_exif(exif_obj, stamp):
    for key, tag in _STD_EXIF_TAGS.items():
        if key in stamp and stamp[key]:
            exif_obj[tag] = stamp[key]


def build_image_metadata(src_im, out_fmt, policy, stamp, transposed=True):
    """Build (exif_bytes, xmp_bytes, pnginfo, comment_bytes) honoring (keep_metadata, keep_location) + stamp."""
    Image, _, PngImagePlugin, _ = _pil()
    keep_meta = bool((policy or {}).get("keep_metadata", False))
    keep_loc = bool((policy or {}).get("keep_location", False))
    stamp = stamp or {}
    fmt = (out_fmt or "PNG").upper()
    fmt = "JPEG" if fmt == "JPG" else fmt

    src_exif = src_im.getexif()
    gps_ifd = dict(src_exif.get_ifd(0x8825)) if src_exif else {}
    xmp_raw = src_im.info.get("xmp")
    if isinstance(xmp_raw, str):
        xmp_raw = xmp_raw.encode("utf-8", "replace")
    elif not isinstance(xmp_raw, (bytes, bytearray)):
        xmp_raw = b""
    else:
        xmp_raw = bytes(xmp_raw)

    # EXIF construction
    if keep_meta:
        out_exif = src_im.getexif()
        exif_sub = dict(out_exif.get_ifd(0x8769)) if out_exif else {}
        if exif_sub:
            out_exif[0x8769] = exif_sub
        if transposed:
            out_exif.pop(0x0112, None)
        if not keep_loc:
            out_exif.pop(0x8825, None)
        elif gps_ifd:
            out_exif[0x8825] = gps_ifd
        exif_bytes = out_exif.tobytes() if (len(out_exif) or gps_ifd and keep_loc) else b""
    else:
        out_exif = Image.Exif()
        _apply_stamp_exif(out_exif, stamp)
        if keep_loc and gps_ifd:
            out_exif[0x8825] = gps_ifd
        exif_bytes = out_exif.tobytes() if len(out_exif) else b""

    # XMP construction
    if keep_meta and xmp_raw:
        xmp_bytes = xmp_raw if keep_loc else strip_xmp_location(xmp_raw)
    elif not keep_meta and stamp.get("source") and fmt in ("JPEG", "WEBP", "AVIF"):
        xmp_bytes = _set_xmp_source(b"", stamp["source"])
    else:
        xmp_bytes = b""

    # Comment construction (JPEG / GIF)
    comment_bytes = b""
    if keep_meta:
        raw_c = src_im.info.get("comment")
        if isinstance(raw_c, bytes):
            comment_bytes = raw_c
        elif isinstance(raw_c, str):
            comment_bytes = raw_c.encode("utf-8", "replace")
    else:
        parts = [stamp[k] for k in ("comment", "source") if stamp.get(k)]
        for k, v in stamp.items():
            if k not in STANDARD_FIELDS and v:
                parts.append("%s: %s" % (k, v))
        if parts:
            comment_bytes = " | ".join(parts).encode("utf-8")
        if stamp.get("comment") and fmt in ("WEBP", "AVIF"):
            sub = dict(out_exif.get_ifd(0x8769)) if 0x8769 in out_exif else {}
            sub[0x9286] = b"ASCII\x00\x00\x00" + stamp["comment"].encode("utf-8")
            out_exif[0x8769] = sub
            exif_bytes = out_exif.tobytes() if len(out_exif) else exif_bytes

    # PNG text chunks
    pnginfo = None
    if fmt == "PNG":
        pi = PngImagePlugin.PngInfo()
        has_chunks = False
        if keep_meta:
            for k, v in (src_im.info or {}).items():
                if not isinstance(k, str) or not isinstance(v, str):
                    continue
                if k == "XML:com.adobe.xmp" or k.lower().startswith("raw profile"):
                    continue
                if not keep_loc and _is_location_key(k):
                    continue
                pi.add_text(k, v)
                has_chunks = True
            if xmp_bytes:
                pi.add_itxt("XML:com.adobe.xmp", xmp_bytes.decode("utf-8", "replace"))
                has_chunks = True
        else:
            label_map = {
                "software": "Software",
                "artist": "Author",
                "copyright": "Copyright",
                "description": "Description",
                "comment": "Comment",
                "source": "Source",
            }
            for k, v in stamp.items():
                if v:
                    pi.add_text(label_map.get(k, k), v)
                    has_chunks = True
        pnginfo = pi if has_chunks else None

    return exif_bytes, xmp_bytes, pnginfo, comment_bytes


def _save_image_with_meta(im, dst, fmt, icc, exif_bytes, xmp_bytes, pnginfo, comment_bytes, frames=None, durations=None, loop=0):
    Image, _, _, _ = _pil()
    fmt = fmt.upper()
    fmt = "JPEG" if fmt == "JPG" else fmt
    opts = {}
    if icc:
        if fmt != "WEBP" or icc[16:20] == b"RGB ":
            opts["icc_profile"] = icc

    def prep(frame):
        if fmt == "JPEG":
            if frame.mode not in ("RGB", "L"):
                bg = Image.new("RGB", frame.size, (255, 255, 255))
                rgba = frame.convert("RGBA")
                bg.paste(rgba, mask=rgba.split()[-1])
                return bg
            return frame
        if fmt in ("WEBP", "AVIF") and frame.mode in ("P", "LA", "I;16", "I", "F", "CMYK"):
            return frame.convert("RGBA")
        if fmt == "PNG" and frame.mode in ("CMYK", "I;16", "I", "F"):
            return frame.convert("RGBA" if "A" in frame.mode else "RGB")
        return frame

    if fmt == "JPEG":
        opts.update(quality=94, optimize=True, progressive=True, exif=exif_bytes)
        if xmp_bytes:
            opts["xmp"] = xmp_bytes
        if comment_bytes:
            opts["comment"] = comment_bytes
    elif fmt == "PNG":
        opts["optimize"] = True
        if exif_bytes:
            opts["exif"] = exif_bytes
        if pnginfo is not None:
            opts["pnginfo"] = pnginfo
    elif fmt == "WEBP":
        opts.update(quality=90, method=4, exif=exif_bytes)
        if xmp_bytes:
            opts["xmp"] = xmp_bytes
    elif fmt == "AVIF":
        opts.update(quality=85, exif=exif_bytes)
        if xmp_bytes:
            opts["xmp"] = xmp_bytes
    elif fmt == "GIF":
        if comment_bytes:
            opts["comment"] = comment_bytes
    elif fmt == "TIFF":
        if exif_bytes:
            opts["exif"] = exif_bytes

    if frames and len(frames) > 1 and fmt in ("GIF", "WEBP", "PNG"):
        prepped = [prep(fr) for fr in frames]
        opts.update(save_all=True, append_images=prepped[1:], duration=durations, loop=loop)
        prepped[0].save(dst, fmt, **opts)
    else:
        prep(im).save(dst, fmt, **opts)


def scrub_image(src, dst, ext, policy, stamp):
    Image, ImageOps, _, _ = _pil()
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    fmt = {"jpg": "JPEG", "jpeg": "JPEG", "png": "PNG", "webp": "WEBP",
           "avif": "AVIF", "gif": "GIF", "tif": "TIFF", "tiff": "TIFF"}.get(ext.lower().lstrip("."))
    if not fmt:
        return False
    try:
        with Image.open(src) as src_im:
            icc = src_im.info.get("icc_profile")
            is_anim = bool(getattr(src_im, "is_animated", False) and getattr(src_im, "n_frames", 1) > 1 and fmt in ("GIF", "WEBP", "PNG"))
            if is_anim:
                frames, durations = [], []
                loop = int(src_im.info.get("loop", 0) or 0)
                for i in range(src_im.n_frames):
                    src_im.seek(i)
                    durations.append(int(src_im.info.get("duration") or 100))
                    frames.append(src_im.copy())
                src_im.seek(0)
                exif_b, xmp_b, pnginfo, comment_b = build_image_metadata(src_im, fmt, policy, stamp, transposed=False)
                _save_image_with_meta(frames[0], dst, fmt, icc, exif_b, xmp_b, pnginfo, comment_b,
                                      frames=frames, durations=durations, loop=loop)
            else:
                exif_b, xmp_b, pnginfo, comment_b = build_image_metadata(src_im, fmt, policy, stamp, transposed=True)
                out_im = ImageOps.exif_transpose(src_im)
                out_im.load()
                _save_image_with_meta(out_im, dst, fmt, icc, exif_b, xmp_b, pnginfo, comment_b)
        return True
    except Exception:
        return False


def inspect_image(path):
    Image, _, _, ExifTags = _pil()
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    entries = []
    lat, lon = None, None
    field_vals = {}
    with Image.open(path) as im:
        entries.append({"group": "FILE", "key": "format", "label": "Format", "value": str(im.format or ""), "location": False})
        entries.append({"group": "FILE", "key": "dimensions", "label": "Dimensions", "value": "%d × %d" % im.size, "location": False})
        entries.append({"group": "FILE", "key": "mode", "label": "Color mode", "value": str(im.mode), "location": False})
        if im.info.get("icc_profile"):
            entries.append({"group": "COLOR", "key": "icc_profile", "label": "ICC profile",
                            "value": "%d bytes" % len(im.info["icc_profile"]), "location": False})
        exif = im.getexif()
        if exif:
            for tid, val in exif.items():
                if tid in (0x8769, 0x8825, 0xA005):
                    continue
                name = str(ExifTags.TAGS.get(tid, tid))
                v_str = "<%d bytes>" % len(val) if isinstance(val, (bytes, bytearray)) else str(val)
                entries.append({"group": "EXIF", "key": name, "label": name, "value": v_str[:400], "location": _is_location_key(name)})
                if tid == 0x0131:
                    field_vals["software"] = v_str
                elif tid == 0x013B:
                    field_vals["artist"] = v_str
                elif tid == 0x8298:
                    field_vals["copyright"] = v_str
                elif tid == 0x010E:
                    field_vals["description"] = v_str
            sub = exif.get_ifd(0x8769)
            if sub:
                for tid, val in sub.items():
                    name = str(ExifTags.TAGS.get(tid, tid))
                    if tid == 0x9286:
                        v_str = _decode_user_comment(val)
                        if v_str:
                            field_vals.setdefault("comment", v_str)
                    else:
                        v_str = "<%d bytes>" % len(val) if isinstance(val, (bytes, bytearray)) else str(val)
                    entries.append({"group": "EXIF", "key": name, "label": name, "value": v_str[:400], "location": _is_location_key(name)})
            gps = exif.get_ifd(0x8825)
            if gps:
                lat, lon = gps_to_decimal(gps)
                for tid, val in gps.items():
                    name = str(ExifTags.GPSTAGS.get(tid, "GPS_%s" % tid))
                    entries.append({"group": "LOCATION", "key": name, "label": name, "value": str(val)[:400], "location": True})
        if im.info.get("comment"):
            c = im.info["comment"]
            c_str = c.decode("utf-8", "replace") if isinstance(c, bytes) else str(c)
            entries.append({"group": "IMAGE", "key": "comment", "label": "Comment", "value": c_str[:400], "location": False})
            field_vals.setdefault("comment", c_str)
        for k, v in (im.info or {}).items():
            if k in ("exif", "xmp", "icc_profile", "comment", "dpi", "jfif", "jfif_version", "jfif_unit", "jfif_density", "loop", "background", "duration", "compression", "resolution"):
                continue
            if isinstance(v, (bytes, bytearray)):
                v_str = "<%d bytes>" % len(v)
            else:
                v_str = str(v)
            is_loc = _is_location_key(k)
            entries.append({"group": "LOCATION" if is_loc else "TEXT", "key": str(k), "label": str(k), "value": v_str[:400], "location": is_loc})
            kl = str(k).lower()
            if kl == "source":
                field_vals.setdefault("source", v_str)
            elif kl == "software":
                field_vals.setdefault("software", v_str)
            elif kl in ("author", "artist"):
                field_vals.setdefault("artist", v_str)
            elif kl == "copyright":
                field_vals.setdefault("copyright", v_str)
            elif kl == "description":
                field_vals.setdefault("description", v_str)
            elif kl == "comment":
                field_vals.setdefault("comment", v_str)
        xmp_raw = im.info.get("xmp")
        if xmp_raw:
            xmp_bytes = bytes(xmp_raw) if isinstance(xmp_raw, (bytes, bytearray)) else str(xmp_raw).encode("utf-8", "replace")
            xmp_text = xmp_bytes.decode("utf-8", "replace")
            xmp_src = _extract_xmp_source(xmp_bytes)
            if xmp_src:
                field_vals.setdefault("source", xmp_src)
            entries.append({"group": "XMP", "key": "xmp", "label": "XMP packet", "value": xmp_text[:400],
                            "location": any(w in xmp_text.lower() for w in ("gpslatitude", "gpslongitude", "photoshop:city"))})
    ext = os.path.splitext(path)[1][1:].lower()
    has_loc = lat is not None or any(e["location"] for e in entries)
    labels = {"software": "Software", "artist": "Artist / Author", "copyright": "Copyright",
              "description": "Description", "comment": "Comment", "source": "Source"}
    editable_fields = [{"key": k, "label": labels[k], "value": field_vals.get(k, ""), "placeholder": ""} for k in STANDARD_FIELDS]
    return {
        "category": "image",
        "format": ext,
        "editable": ext in IMAGE_EDIT_EXT,
        "scrubbable": ext in SCRUB_IMAGE_EXT,
        "has_location": has_loc,
        "location": _loc_dict(lat, lon),
        "has_album_art": False,
        "album_art": None,
        "entries": entries,
        "editable_fields": editable_fields if ext in IMAGE_EDIT_EXT else [],
    }


def edit_image(src, dst, ext, updates, strip_all=False, strip_location=False):
    Image, _, PngImagePlugin, _ = _pil()
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    fmt = {"jpg": "JPEG", "jpeg": "JPEG", "png": "PNG", "webp": "WEBP",
           "avif": "AVIF", "tif": "TIFF", "tiff": "TIFF"}.get(ext.lower().lstrip("."))
    if not fmt:
        raise ValueError("image format metadata is not editable")
    updates = {k: str(v or "").strip() for k, v in (updates or {}).items() if k in STANDARD_FIELDS}
    with Image.open(src) as im:
        icc = im.info.get("icc_profile")
        if strip_all:
            exif_obj = Image.Exif()
            xmp_b = b""
            comment_b = b""
            base_png = {}
        else:
            exif_obj = im.getexif()
            sub = dict(exif_obj.get_ifd(0x8769)) if exif_obj else {}
            if sub:
                exif_obj[0x8769] = sub
            gps = dict(exif_obj.get_ifd(0x8825)) if exif_obj else {}
            if strip_location:
                exif_obj.pop(0x8825, None)
            elif gps:
                exif_obj[0x8825] = gps
            raw_xmp = im.info.get("xmp")
            xmp_b = raw_xmp if isinstance(raw_xmp, bytes) else (raw_xmp.encode("utf-8") if isinstance(raw_xmp, str) else b"")
            if strip_location and xmp_b:
                xmp_b = strip_xmp_location(xmp_b)
            raw_c = im.info.get("comment")
            comment_b = raw_c if isinstance(raw_c, bytes) else (raw_c.encode("utf-8") if isinstance(raw_c, str) else b"")
            base_png = {k: v for k, v in (im.info or {}).items()
                        if isinstance(k, str) and isinstance(v, str) and not (strip_location and _is_location_key(k))}

        for k, tag in _STD_EXIF_TAGS.items():
            if k in updates:
                if updates[k]:
                    exif_obj[tag] = updates[k]
                else:
                    exif_obj.pop(tag, None)
        if "comment" in updates:
            comment_b = updates["comment"].encode("utf-8") if updates["comment"] else b""
            sub = dict(exif_obj.get_ifd(0x8769)) if 0x8769 in exif_obj else {}
            if updates["comment"]:
                sub[0x9286] = b"ASCII\x00\x00\x00" + updates["comment"].encode("utf-8")
            else:
                sub.pop(0x9286, None)
            if sub:
                exif_obj[0x8769] = sub
            else:
                exif_obj.pop(0x8769, None)
        if "source" in updates and fmt != "PNG":
            xmp_b = _set_xmp_source(xmp_b, updates["source"])
        pnginfo = None
        if fmt == "PNG":
            pi = PngImagePlugin.PngInfo()
            png_map = {"software": "Software", "artist": "Author", "copyright": "Copyright",
                       "description": "Description", "comment": "Comment", "source": "Source"}
            for k, lbl in png_map.items():
                if k in updates:
                    base_png.pop(lbl, None)
                    base_png.pop(k, None)
                    if updates[k]:
                        base_png[lbl] = updates[k]
            for k, v in base_png.items():
                if k != "XML:com.adobe.xmp" and not k.lower().startswith("raw profile") and v:
                    pi.add_text(k, v)
            if xmp_b:
                pi.add_itxt("XML:com.adobe.xmp", xmp_b.decode("utf-8", "replace"))
            if base_png or xmp_b:
                pnginfo = pi
        exif_b = exif_obj.tobytes() if len(exif_obj) else b""
        out_im = im.copy()
        _save_image_with_meta(out_im, dst, fmt, icc, exif_b, xmp_b, pnginfo, comment_b)


# ---------------------------------------------------------------- video & audio

def _ffprobe_json(path, demuxers, tools=None):
    sb = _sandbox()
    probe = sb.which("ffprobe", {"tools": tools or {}})
    if not probe:
        return None
    res = sb.run(
        [probe, "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", demuxers,
         "-show_entries", "format=format_name,duration,bit_rate:format_tags:stream=index,codec_type,codec_name,width,height,bit_rate:stream_disposition=attached_pic:stream_tags",
         "-of", "json", "-i", path],
        timeout=8, mem_mb=256, max_output=256 << 10,
    )
    if not res.ok:
        return None
    try:
        return json.loads(res.out)
    except ValueError:
        return None


def video_ffmpeg_metadata_args(probed, policy, stamp, out_fmt="mp4"):
    """Build deterministic FFmpeg metadata flags for (keep_metadata, keep_location) + CDN stamp."""
    keep_meta = bool((policy or {}).get("keep_metadata", False))
    keep_loc = bool((policy or {}).get("keep_location", False))
    stamp = stamp or {}
    fmt_tags = dict(((probed or {}).get("format") or {}).get("tags") or {})
    out_fmt = (out_fmt or "mp4").lower()
    args = []

    if keep_meta and keep_loc:
        return ["-map_metadata", "0"]

    args += ["-map_metadata", "-1"]
    skip_internal = {"major_brand", "minor_version", "compatible_brands", "encoder"}
    if keep_meta and not keep_loc:
        for k, v in fmt_tags.items():
            if k.lower() in skip_internal or _is_location_key(k):
                continue
            args += ["-metadata", "%s=%s" % (k, v)]
    elif not keep_meta and keep_loc:
        for k, v in fmt_tags.items():
            if _is_location_key(k):
                args += ["-metadata", "%s=%s" % (k, v)]

    if not keep_meta and stamp:
        key_map = {
            "software": "encoder",
            "artist": "artist",
            "copyright": "copyright",
            "description": "description",
            "comment": "comment",
            "source": "source",
        }
        for k, v in stamp.items():
            if not v:
                continue
            target_k = key_map.get(k, k)
            if target_k == "encoder":
                args += ["-metadata", "encoding_tool=%s" % v] if out_fmt in ("mp4", "m4v", "mov") else ["-metadata", "encoder=%s" % v]
            else:
                args += ["-metadata", "%s=%s" % (target_k, v)]
    if out_fmt in ("mp4", "m4v", "mov") and any(a for a in args if a != "-map_metadata" and a != "-1"):
        args += ["-movflags", "+use_metadata_tags"]
    return args


def scrub_video(src, dst, ext, policy, stamp, tools=None):
    ext = ext.lower().lstrip(".")
    muxer = VIDEO_MUXERS.get(ext)
    if not muxer:
        return False
    sb = _sandbox()
    ffmpeg = sb.which("ffmpeg", {"tools": tools or {}})
    if not ffmpeg:
        return False
    probed = _ffprobe_json(src, VIDEO_DEMUXERS, tools)
    if not probed or not probed.get("streams"):
        return False
    args = video_ffmpeg_metadata_args(probed, policy, stamp, ext)
    movflags = []
    if ext in ("mp4", "m4v", "mov"):
        # Merge +faststart with +use_metadata_tags cleanly into one -movflags flag.
        use_meta = "+use_metadata_tags" in args
        args = [a for a in args if a not in ("-movflags", "+use_metadata_tags")]
        movflags = ["-movflags", "+faststart+use_metadata_tags" if use_meta else "+faststart"]
    cmd = [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-protocol_whitelist", "file",
           "-format_whitelist", VIDEO_DEMUXERS, "-i", src,
           "-map", "0:v?", "-map", "0:a?", "-map", "0:s?", "-c", "copy", *args, *movflags,
           "-fs", str(MAX_VIDEO_BYTES), "-f", muxer, dst]
    res = sb.run(cmd, timeout=45, mem_mb=512, cpu_pct=50, max_output=64 << 10)
    return bool(res.ok and os.path.isfile(dst) and os.path.getsize(dst) > 0)


def _extract_video_entries(probed, category, ext):
    entries = []
    fmt = probed.get("format") or {}
    if fmt.get("duration"):
        try:
            entries.append({"group": "FILE", "key": "duration", "label": "Duration", "value": "%.2fs" % float(fmt["duration"]), "location": False})
        except ValueError:
            pass
    lat, lon = None, None
    field_vals = {}
    for k, v in (fmt.get("tags") or {}).items():
        if v is None:
            continue
        is_loc = _is_location_key(k)
        if is_loc and lat is None:
            lat, lon = parse_iso6709(v)
        entries.append({"group": "LOCATION" if is_loc else "TAGS", "key": k, "label": k, "value": str(v)[:400], "location": is_loc})
        field_vals.setdefault(k.lower(), str(v))
    art = None
    for s in probed.get("streams") or []:
        if s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") == 1:
            art = {"codec": s.get("codec_name") or "", "width": int(s.get("width") or 0), "height": int(s.get("height") or 0)}
            entries.append({"group": "COVER ART", "key": "attached_pic", "label": "Embedded cover art",
                            "value": "%s (%dx%d)" % (art["codec"].upper(), art["width"], art["height"]), "location": False})
        for k, v in (s.get("tags") or {}).items():
            if v is None:
                continue
            is_loc = _is_location_key(k)
            if is_loc and lat is None:
                lat, lon = parse_iso6709(v)
            entries.append({"group": "LOCATION" if is_loc else "STREAM %s" % s.get("index", 0), "key": k, "label": k, "value": str(v)[:400], "location": is_loc})
            field_vals.setdefault(k.lower(), str(v))
    return entries, lat, lon, field_vals, art


def inspect_video(path, tools=None):
    ext = os.path.splitext(path)[1][1:].lower()
    probed = _ffprobe_json(path, VIDEO_DEMUXERS, tools)
    if not probed:
        return {"category": "video", "format": ext, "editable": False, "scrubbable": ext in SCRUB_VIDEO_EXT,
                "has_location": False, "location": None, "has_album_art": False, "album_art": None,
                "entries": [], "editable_fields": []}
    entries, lat, lon, field_vals, _ = _extract_video_entries(probed, "video", ext)
    fields_spec = [("title", "Title"), ("artist", "Artist"), ("copyright", "Copyright"),
                   ("description", "Description"), ("comment", "Comment")]
    editable_fields = [{"key": k, "label": lbl, "value": field_vals.get(k, ""), "placeholder": ""} for k, lbl in fields_spec]
    return {
        "category": "video",
        "format": ext,
        "editable": ext in VIDEO_MUXERS,
        "scrubbable": ext in SCRUB_VIDEO_EXT,
        "has_location": lat is not None or any(e["location"] for e in entries),
        "location": _loc_dict(lat, lon),
        "has_album_art": False,
        "album_art": None,
        "entries": entries,
        "editable_fields": editable_fields if ext in VIDEO_MUXERS else [],
    }


def edit_video(src, dst, ext, updates, strip_all=False, strip_location=False, tools=None):
    ext = ext.lower().lstrip(".")
    muxer = VIDEO_MUXERS.get(ext)
    if not muxer:
        raise ValueError("video format metadata is not editable")
    sb = _sandbox()
    ffmpeg = sb.which("ffmpeg", {"tools": tools or {}})
    if not ffmpeg:
        raise RuntimeError("FFmpeg is required to edit video metadata")
    probed = _ffprobe_json(src, VIDEO_DEMUXERS, tools) or {}
    fmt_tags = dict(((probed.get("format") or {}).get("tags") or {}))
    updates = {k: str(v or "").strip() for k, v in (updates or {}).items()
               if k in ("title", "artist", "copyright", "description", "comment")}
    new_tags = {} if strip_all else {
        k: v for k, v in fmt_tags.items()
        if k.lower() not in ("major_brand", "minor_version", "compatible_brands", "encoder")
        and not (strip_location and _is_location_key(k))
    }
    for k, v in updates.items():
        if v:
            new_tags[k] = v
        else:
            new_tags.pop(k, None)
    args = ["-map_metadata", "-1"]
    for k, v in new_tags.items():
        args += ["-metadata", "%s=%s" % (k, v)]
    if ext in ("mp4", "m4v", "mov"):
        args += ["-movflags", "+faststart+use_metadata_tags" if new_tags else "+faststart"]
    cmd = [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-protocol_whitelist", "file",
           "-format_whitelist", VIDEO_DEMUXERS, "-i", src,
           "-map", "0:v?", "-map", "0:a?", "-map", "0:s?", "-c", "copy", *args,
           "-fs", str(MAX_VIDEO_BYTES), "-f", muxer, dst]
    res = sb.run(cmd, timeout=45, mem_mb=512, cpu_pct=50, max_output=64 << 10)
    if not res.ok or not os.path.isfile(dst) or os.path.getsize(dst) <= 0:
        raise RuntimeError("could not update video metadata")


def inspect_audio(path, tools=None):
    ext = os.path.splitext(path)[1][1:].lower()
    probed = _ffprobe_json(path, AUDIO_DEMUXERS, tools)
    if not probed:
        return {"category": "audio", "format": ext, "editable": False, "scrubbable": False,
                "has_location": False, "location": None, "has_album_art": False, "album_art": None,
                "entries": [], "editable_fields": []}
    entries, lat, lon, field_vals, art = _extract_video_entries(probed, "audio", ext)
    fields_spec = [
        ("title", "Title"), ("artist", "Artist"), ("album", "Album"), ("album_artist", "Album artist"),
        ("date", "Year / Date"), ("track", "Track"), ("genre", "Genre"), ("comment", "Comment"),
    ]
    editable_fields = [{"key": k, "label": lbl, "value": field_vals.get(k, ""), "placeholder": ""} for k, lbl in fields_spec]
    return {
        "category": "audio",
        "format": ext,
        "editable": ext in AUDIO_EDIT_EXT,
        "scrubbable": False,
        "has_location": lat is not None or any(e["location"] for e in entries),
        "location": _loc_dict(lat, lon),
        "has_album_art": art is not None,
        "album_art": art,
        "entries": entries,
        "editable_fields": editable_fields if ext in AUDIO_EDIT_EXT else [],
    }


def _encode_flac_picture(mime, data):
    mb = mime.encode("ascii", "replace")
    return base64.b64encode(
        struct.pack(">II", 3, len(mb)) + mb + struct.pack(">IIIII", 0, 0, 0, 0, 0) + struct.pack(">I", len(data)) + data
    ).decode("ascii")


def _esc_ffmeta(val):
    return (str(val).replace("\r", "")
            .replace("\\", "\\\\").replace("=", "\\=")
            .replace(";", "\\;").replace("#", "\\#").replace("\n", "\\\n"))


def edit_audio(src, dst, ext, updates, strip_all=False, strip_location=False, tools=None):
    ext = ext.lower().lstrip(".")
    if ext not in AUDIO_EDIT_EXT:
        raise ValueError("audio format metadata is not editable")
    muxer, _ = AUDIO_MUXERS[ext]
    sb = _sandbox()
    ffmpeg = sb.which("ffmpeg", {"tools": tools or {}})
    if not ffmpeg:
        raise RuntimeError("FFmpeg is required to edit audio metadata")
    probed = _ffprobe_json(src, AUDIO_DEMUXERS, tools)
    if not probed or not probed.get("streams"):
        raise RuntimeError("could not probe audio file")
    streams = probed["streams"]
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not a_stream:
        raise RuntimeError("no audio stream found")
    art_stream = next((s for s in streams if s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") == 1), None)

    merged = {}
    if not strip_all:
        for source in (a_stream.get("tags") or {}, (probed.get("format") or {}).get("tags") or {}):
            for k, v in source.items():
                if not k or v is None or k.lower() in ("encoder", "metadata_block_picture"):
                    continue
                if strip_location and _is_location_key(k):
                    continue
                merged[k] = str(v)
    allowed = {"title", "artist", "album", "album_artist", "date", "track", "genre", "comment"}
    for k, v in (updates or {}).items():
        if k in allowed:
            sv = str(v or "").strip()
            for existing in [ek for ek in merged if ek.lower() == k]:
                del merged[existing]
            if sv:
                merged[k] = sv

    a_idx = a_stream.get("index", 0)
    cmd = [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-protocol_whitelist", "file",
           "-format_whitelist", AUDIO_DEMUXERS, "-i", src]
    if ext in ("opus", "ogg"):
        pic_b64 = None
        if art_stream is not None:
            ext_res = sb.run(
                [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-protocol_whitelist", "file",
                 "-format_whitelist", AUDIO_DEMUXERS, "-i", src,
                 "-map", "0:%d" % art_stream["index"], "-c:v", "copy", "-f", "image2pipe", "-"],
                timeout=10, mem_mb=256, max_output=8 << 20,
            )
            if ext_res.ok and ext_res.out_bytes:
                mime = {"png": "image/png", "bmp": "image/bmp", "webp": "image/webp"}.get(art_stream.get("codec_name"), "image/jpeg")
                pic_b64 = _encode_flac_picture(mime, ext_res.out_bytes)
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".txt", dir=os.path.dirname(dst), delete=False) as mf:
            meta_path = mf.name
            mf.write(";FFMETADATA1\n[STREAM]\n")
            for k, v in merged.items():
                mf.write("%s=%s\n" % (_esc_ffmeta(k), _esc_ffmeta(v)))
            if pic_b64:
                mf.write("METADATA_BLOCK_PICTURE=%s\n" % _esc_ffmeta(pic_b64))
        try:
            cmd += ["-protocol_whitelist", "file", "-format_whitelist", "ffmetadata", "-f", "ffmetadata", "-i", meta_path,
                    "-map", "0:%d" % a_idx, "-map_metadata:s:a:0", "1:s:0", "-vn", "-c:a", "copy",
                    "-fs", str(MAX_SCRUB_BYTES), "-f", muxer, dst]
            res = sb.run(cmd, timeout=30, mem_mb=384, cpu_pct=50, max_output=64 << 10)
        finally:
            if os.path.exists(meta_path):
                os.unlink(meta_path)
    else:
        cmd += ["-map", "0:%d" % a_idx, "-map_metadata", "-1", "-c:a", "copy"]
        if art_stream is not None and ext in ("mp3", "m4a", "flac"):
            cmd += ["-map", "0:%d" % art_stream["index"], "-c:v", "copy", "-disposition:v:0", "attached_pic"]
        else:
            cmd += ["-vn"]
        for k, v in merged.items():
            cmd += ["-metadata", "%s=%s" % (k, v)]
        if ext == "mp3":
            cmd += ["-id3v2_version", "3"]
        elif ext == "m4a":
            cmd += ["-movflags", "+faststart"]
        cmd += ["-fs", str(MAX_SCRUB_BYTES), "-f", muxer, dst]
        res = sb.run(cmd, timeout=30, mem_mb=384, cpu_pct=50, max_output=64 << 10)
    if not res.ok or not os.path.isfile(dst) or os.path.getsize(dst) <= 0:
        raise RuntimeError("could not update audio metadata")


# ---------------------------------------------------------------- PDF

_PDF_KEYS = ("Title", "Author", "Subject", "Keywords", "Creator", "Producer")


def inspect_pdf(path):
    entries = []
    field_vals = {}
    editable = True
    try:
        pypdf = _pypdf()
        reader = pypdf.PdfReader(path)
        if reader.is_encrypted:
            try:
                if not reader.decrypt(""):
                    editable = False
            except Exception:
                editable = False
        entries.append({"group": "FILE", "key": "pages", "label": "Pages", "value": str(len(reader.pages)), "location": False})
        for k, v in (reader.metadata or {}).items():
            name = str(k).lstrip("/")
            v_str = str(v)
            entries.append({"group": "PDF INFO", "key": name, "label": name, "value": v_str[:400], "location": _is_location_key(name)})
            if name.lower() in ("title", "author", "subject", "keywords", "creator", "producer"):
                field_vals[name.lower()] = v_str
        try:
            if reader.xmp_metadata:
                entries.append({"group": "XMP", "key": "xmp", "label": "Embedded XMP stream", "value": "Present", "location": False})
        except Exception:
            if "/Metadata" in (reader.root_object or {}):
                entries.append({"group": "XMP", "key": "xmp", "label": "Embedded XMP stream", "value": "Present", "location": False})
    except Exception as e:
        entries.append({"group": "ERROR", "key": "read", "label": "Inspect error", "value": str(e)[:200], "location": False})
        editable = False
    editable_fields = [{"key": k.lower(), "label": k, "value": field_vals.get(k.lower(), ""), "placeholder": ""} for k in _PDF_KEYS]
    return {
        "category": "pdf",
        "format": "pdf",
        "editable": editable,
        "scrubbable": True,
        "has_location": any(e["location"] for e in entries),
        "location": None,
        "has_album_art": False,
        "album_art": None,
        "entries": entries,
        "editable_fields": editable_fields if editable else [],
    }


def _write_pdf_info(reader, dst, info_dict, keep_xmp=False):
    pypdf = _pypdf()
    from pypdf.generic import DictionaryObject, NameObject, TextStringObject
    writer = pypdf.PdfWriter()
    writer.clone_document_from_reader(reader)
    if not keep_xmp:
        writer._root_object.pop("/Metadata", None)
    if info_dict:
        obj = DictionaryObject({NameObject("/" + k.lstrip("/")): TextStringObject(str(v)) for k, v in info_dict.items() if v})
        writer._info = writer._add_object(obj) if len(obj) else None
    else:
        writer._info = None
    with open(dst, "wb") as f:
        writer.write(f)


def scrub_pdf(src, dst, policy, stamp):
    if os.path.getsize(src) > MAX_DOC_BYTES:
        return False
    try:
        pypdf = _pypdf()
        reader = pypdf.PdfReader(src)
        if reader.is_encrypted and not reader.decrypt(""):
            return False
        keep_meta = bool((policy or {}).get("keep_metadata", False))
        if keep_meta:
            info = {str(k).lstrip("/"): str(v) for k, v in (reader.metadata or {}).items() if v}
        else:
            info = {}
            if stamp.get("software"):
                info["Creator"] = stamp["software"]
                info["Producer"] = stamp["software"]
            if stamp.get("artist"):
                info["Author"] = stamp["artist"]
            if stamp.get("description"):
                info["Subject"] = stamp["description"]
            kw = [stamp[k] for k in ("copyright", "comment", "source") if stamp.get(k)]
            if kw:
                info["Keywords"] = "; ".join(kw)
        _write_pdf_info(reader, dst, info, keep_xmp=keep_meta)
        return True
    except Exception:
        return False


def edit_pdf(src, dst, updates, strip_all=False, strip_location=False):
    pypdf = _pypdf()
    reader = pypdf.PdfReader(src)
    if reader.is_encrypted and not reader.decrypt(""):
        raise ValueError("cannot edit encrypted PDF metadata")
    info = {} if strip_all else {str(k).lstrip("/"): str(v) for k, v in (reader.metadata or {}).items() if v}
    for k in _PDF_KEYS:
        kl = k.lower()
        if kl in (updates or {}):
            val = str(updates[kl] or "").strip()
            if val:
                info[k] = val
            else:
                info.pop(k, None)
    _write_pdf_info(reader, dst, info, keep_xmp=False)


# ---------------------------------------------------------------- Office (OOXML / ODF)

_OOXML_CORE_MAP = {
    "title": ("{%s}title" % _OFFICE_NS["dc"], "Title"),
    "creator": ("{%s}creator" % _OFFICE_NS["dc"], "Author / Creator"),
    "subject": ("{%s}subject" % _OFFICE_NS["dc"], "Subject"),
    "description": ("{%s}description" % _OFFICE_NS["dc"], "Description"),
    "keywords": ("{%s}keywords" % _OFFICE_NS["cp"], "Keywords"),
    "lastModifiedBy": ("{%s}lastModifiedBy" % _OFFICE_NS["cp"], "Last modified by"),
}
_OOXML_APP_MAP = {
    "company": ("{%s}Company" % _OFFICE_NS["ep"], "Company"),
    "application": ("{%s}Application" % _OFFICE_NS["ep"], "Application"),
}
_ODF_META_MAP = {
    "title": ("{%s}title" % _OFFICE_NS["dc"], "Title"),
    "creator": ("{%s}creator" % _OFFICE_NS["dc"], "Author / Creator"),
    "subject": ("{%s}subject" % _OFFICE_NS["dc"], "Subject"),
    "description": ("{%s}description" % _OFFICE_NS["dc"], "Description"),
    "keywords": ("{%s}keyword" % _OFFICE_NS["meta"], "Keywords"),
    "application": ("{%s}generator" % _OFFICE_NS["meta"], "Application"),
}


def inspect_office(path, ext):
    entries = []
    field_vals = {}
    is_odf = ext.lower().lstrip(".") in ("odt", "ods", "odp")
    editable = True
    try:
        with zipfile.ZipFile(path, "r") as zf:
            infos = zf.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise ValueError("archive exceeds entry limit")
            names = set(zf.namelist())
            if is_odf and "meta.xml" in names:
                root = ET.fromstring(zf.read("meta.xml").decode("utf-8", "replace"))
                meta_el = root.find("office:meta", _OFFICE_NS)
                if meta_el is not None:
                    rev_map = {tag: key for key, (tag, _) in _ODF_META_MAP.items()}
                    for child in meta_el:
                        lbl = child.tag.rsplit("}", 1)[-1]
                        val = (child.text or "").strip()
                        if val:
                            entries.append({"group": "META", "key": lbl, "label": lbl, "value": val[:400], "location": _is_location_key(lbl)})
                        if child.tag in rev_map:
                            field_vals[rev_map[child.tag]] = val
            elif not is_odf:
                if "docProps/core.xml" in names:
                    root = ET.fromstring(zf.read("docProps/core.xml").decode("utf-8", "replace"))
                    rev_core = {tag: key for key, (tag, _) in _OOXML_CORE_MAP.items()}
                    for child in root:
                        lbl = child.tag.rsplit("}", 1)[-1]
                        val = (child.text or "").strip()
                        if val:
                            entries.append({"group": "CORE", "key": lbl, "label": lbl, "value": val[:400], "location": _is_location_key(lbl)})
                        if child.tag in rev_core:
                            field_vals[rev_core[child.tag]] = val
                if "docProps/app.xml" in names:
                    root = ET.fromstring(zf.read("docProps/app.xml").decode("utf-8", "replace"))
                    rev_app = {tag: key for key, (tag, _) in _OOXML_APP_MAP.items()}
                    for child in root:
                        lbl = child.tag.rsplit("}", 1)[-1]
                        val = (child.text or "").strip()
                        if val:
                            entries.append({"group": "APP", "key": lbl, "label": lbl, "value": val[:400], "location": _is_location_key(lbl)})
                        if child.tag in rev_app:
                            field_vals[rev_app[child.tag]] = val
                if "docProps/custom.xml" in names:
                    entries.append({"group": "CUSTOM", "key": "custom.xml", "label": "Custom properties", "value": "Present", "location": False})
    except Exception as e:
        entries.append({"group": "ERROR", "key": "read", "label": "Inspect error", "value": str(e)[:200], "location": False})
        editable = False
    fmap = _ODF_META_MAP if is_odf else {**_OOXML_CORE_MAP, **_OOXML_APP_MAP}
    editable_fields = [{"key": k, "label": lbl, "value": field_vals.get(k, ""), "placeholder": ""} for k, (_, lbl) in fmap.items()]
    return {
        "category": "office",
        "format": ext.lower().lstrip("."),
        "editable": editable,
        "scrubbable": True,
        "has_location": any(e["location"] for e in entries),
        "location": None,
        "has_album_art": False,
        "album_art": None,
        "entries": entries,
        "editable_fields": editable_fields if editable else [],
    }


def _build_ooxml_core(vals):
    ET.register_namespace("cp", _OFFICE_NS["cp"])
    ET.register_namespace("dc", _OFFICE_NS["dc"])
    ET.register_namespace("dcterms", _OFFICE_NS["dcterms"])
    root = ET.Element("{%s}coreProperties" % _OFFICE_NS["cp"])
    for key, (tag, _) in _OOXML_CORE_MAP.items():
        if vals.get(key):
            el = ET.SubElement(root, tag)
            el.text = vals[key]
    return b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + ET.tostring(root, encoding="utf-8")


def _build_ooxml_app(vals):
    ET.register_namespace("", _OFFICE_NS["ep"])
    root = ET.Element("{%s}Properties" % _OFFICE_NS["ep"])
    for key, (tag, _) in _OOXML_APP_MAP.items():
        if vals.get(key):
            el = ET.SubElement(root, tag)
            el.text = vals[key]
    return b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + ET.tostring(root, encoding="utf-8")


def _build_odf_meta(vals):
    ET.register_namespace("office", _OFFICE_NS["office"])
    ET.register_namespace("meta", _OFFICE_NS["meta"])
    ET.register_namespace("dc", _OFFICE_NS["dc"])
    root = ET.Element("{%s}document-meta" % _OFFICE_NS["office"], {"{%s}version" % _OFFICE_NS["office"]: "1.2"})
    meta = ET.SubElement(root, "{%s}meta" % _OFFICE_NS["office"])
    for key, (tag, _) in _ODF_META_MAP.items():
        if vals.get(key):
            el = ET.SubElement(meta, tag)
            el.text = vals[key]
    return b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="utf-8")


def _rewrite_office_zip(src, dst, is_odf, vals):
    with zipfile.ZipFile(src, "r") as zin:
        infos = zin.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise ValueError("archive exceeds entry limit")
        total = sum(max(0, i.file_size) for i in infos)
        if total > MAX_DOC_BYTES:
            raise ValueError("archive exceeds size limit")
        skip = {"meta.xml"} if is_odf else {"docProps/core.xml", "docProps/app.xml", "docProps/custom.xml"}
        with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED) as zout:
            for info in infos:
                if info.filename in skip:
                    continue
                data = zin.read(info.filename)
                # ODF requires mimetype stored uncompressed first.
                ctype = zipfile.ZIP_STORED if (is_odf and info.filename == "mimetype") else info.compress_type
                zi = zipfile.ZipInfo(info.filename, date_time=(1980, 1, 1, 0, 0, 0))
                zout.writestr(zi, data, compress_type=ctype)
            if is_odf:
                zout.writestr("meta.xml", _build_odf_meta(vals))
            else:
                zout.writestr("docProps/core.xml", _build_ooxml_core(vals))
                zout.writestr("docProps/app.xml", _build_ooxml_app(vals))


def scrub_office(src, dst, ext, policy, stamp):
    if os.path.getsize(src) > MAX_DOC_BYTES:
        return False
    if bool((policy or {}).get("keep_metadata", False)):
        return False  # Preserve unmodified original when keep_metadata is on.
    is_odf = ext.lower().lstrip(".") in ("odt", "ods", "odp")
    vals = {}
    if stamp:
        vals = {
            "creator": stamp.get("artist") or stamp.get("software") or "",
            "description": stamp.get("description") or "",
            "subject": stamp.get("copyright") or "",
            "keywords": stamp.get("source") or "",
            "company": stamp.get("copyright") or "",
            "application": stamp.get("software") or "",
        }
    try:
        _rewrite_office_zip(src, dst, is_odf, vals)
        return True
    except Exception:
        return False


def edit_office(src, dst, ext, updates, strip_all=False):
    is_odf = ext.lower().lstrip(".") in ("odt", "ods", "odp")
    cur = {}
    if not strip_all:
        cur = {f["key"]: f["value"] for f in inspect_office(src, ext)["editable_fields"] if f["value"]}
    for k, v in (updates or {}).items():
        if k in (_ODF_META_MAP if is_odf else {**_OOXML_CORE_MAP, **_OOXML_APP_MAP}):
            sv = str(v or "").strip()
            if sv:
                cur[k] = sv
            else:
                cur.pop(k, None)
    _rewrite_office_zip(src, dst, is_odf, cur)


# ---------------------------------------------------------------- SVG

_SVG_EDITOR_NS = ("inkscape.sourceforge.net", "sodipodi.sourceforge.net", "adobe.com/ns/illustrator")


def inspect_svg(path):
    entries = []
    field_vals = {}
    editable = True
    try:
        if os.path.getsize(path) > MAX_SVG_BYTES:
            raise ValueError("SVG exceeds size limit")
        with open(path, encoding="utf-8", errors="replace") as f:
            root = ET.fromstring(f.read())
        for child in root:
            loc = _xml_local(child.tag)
            if loc == "title" and (child.text or "").strip():
                v = child.text.strip()
                entries.append({"group": "SVG", "key": "title", "label": "Title", "value": v[:400], "location": False})
                field_vals["title"] = v
            elif loc == "desc" and (child.text or "").strip():
                v = child.text.strip()
                entries.append({"group": "SVG", "key": "description", "label": "Description", "value": v[:400], "location": False})
                field_vals["description"] = v
            elif loc == "metadata":
                for sub in child.iter():
                    st = _xml_local(sub.tag)
                    sv = (sub.text or "").strip()
                    if sv and st in ("title", "description", "creator", "rights", "source"):
                        entries.append({"group": "RDF", "key": st, "label": st.capitalize(), "value": sv[:400], "location": False})
                        field_vals.setdefault(st, sv)
    except Exception as e:
        entries.append({"group": "ERROR", "key": "read", "label": "Inspect error", "value": str(e)[:200], "location": False})
        editable = False
    fields_spec = [("title", "Title"), ("description", "Description"), ("creator", "Creator"),
                   ("rights", "Copyright / Rights"), ("source", "Source")]
    editable_fields = [{"key": k, "label": lbl, "value": field_vals.get(k, ""), "placeholder": ""} for k, lbl in fields_spec]
    return {
        "category": "svg",
        "format": "svg",
        "editable": editable,
        "scrubbable": True,
        "has_location": False,
        "location": None,
        "has_album_art": False,
        "album_art": None,
        "entries": entries,
        "editable_fields": editable_fields if editable else [],
    }


def _write_svg_meta(src, dst, vals, keep_title_desc=False):
    ET.register_namespace("", _OFFICE_NS["svg"])
    ET.register_namespace("rdf", _OFFICE_NS["rdf"])
    ET.register_namespace("dc", _OFFICE_NS["dc"])
    with open(src, encoding="utf-8", errors="replace") as f:
        root = ET.fromstring(f.read())

    def clean(elem):
        for attr in list(elem.attrib):
            if any(ns in attr.lower() for ns in _SVG_EDITOR_NS):
                del elem.attrib[attr]
        for child in list(elem):
            tl = _xml_local(child.tag)
            if tl == "metadata" or any(ns in child.tag.lower() for ns in _SVG_EDITOR_NS):
                elem.remove(child)
            elif not keep_title_desc and elem is root and tl in ("title", "desc"):
                elem.remove(child)
            else:
                clean(child)

    clean(root)
    if vals.get("title"):
        t_el = ET.Element("{%s}title" % _OFFICE_NS["svg"])
        t_el.text = vals["title"]
        root.insert(0, t_el)
    if vals.get("description"):
        d_el = ET.Element("{%s}desc" % _OFFICE_NS["svg"])
        d_el.text = vals["description"]
        root.insert(1 if vals.get("title") else 0, d_el)
    rdf_keys = [k for k in ("creator", "rights", "source", "description", "title") if vals.get(k)]
    if rdf_keys:
        meta = ET.Element("{%s}metadata" % _OFFICE_NS["svg"])
        rdf = ET.SubElement(meta, "{%s}RDF" % _OFFICE_NS["rdf"])
        work = ET.SubElement(rdf, "{%s}Work" % _OFFICE_NS["rdf"])
        for k in rdf_keys:
            el = ET.SubElement(work, "{%s}%s" % (_OFFICE_NS["dc"], k))
            el.text = vals[k]
        root.insert(0, meta)
    out = b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="utf-8")
    with open(dst, "wb") as f:
        f.write(out)


def scrub_svg(src, dst, policy, stamp):
    if os.path.getsize(src) > MAX_SVG_BYTES:
        return False
    if bool((policy or {}).get("keep_metadata", False)):
        return False
    vals = {}
    if stamp:
        vals = {
            "creator": stamp.get("artist") or stamp.get("software") or "",
            "rights": stamp.get("copyright") or "",
            "description": stamp.get("description") or "",
            "source": stamp.get("source") or "",
        }
    try:
        _write_svg_meta(src, dst, vals, keep_title_desc=False)
        return True
    except Exception:
        return False


def edit_svg(src, dst, updates, strip_all=False):
    cur = {}
    if not strip_all:
        cur = {f["key"]: f["value"] for f in inspect_svg(src)["editable_fields"] if f["value"]}
    for k in ("title", "description", "creator", "rights", "source"):
        if k in (updates or {}):
            sv = str(updates[k] or "").strip()
            if sv:
                cur[k] = sv
            else:
                cur.pop(k, None)
    _write_svg_meta(src, dst, cur, keep_title_desc=False)


# ---------------------------------------------------------------- unified facade

def inspect_file(path, tools=None):
    ext = os.path.splitext(path)[1][1:].lower()
    if ext in SCRUB_IMAGE_EXT or ext in IMAGE_EDIT_EXT:
        return inspect_image(path)
    if ext in SCRUB_VIDEO_EXT:
        return inspect_video(path, tools)
    if ext in ALL_AUDIO_EXT:
        return inspect_audio(path, tools)
    if ext == "pdf":
        return inspect_pdf(path)
    if ext in ("docx", "xlsx", "pptx", "odt", "ods", "odp"):
        return inspect_office(path, ext)
    if ext == "svg":
        return inspect_svg(path)
    return {
        "category": "other",
        "format": ext,
        "editable": False,
        "scrubbable": False,
        "has_location": False,
        "location": None,
        "has_album_art": False,
        "album_art": None,
        "entries": [],
        "editable_fields": [],
    }


def scrub_file(src, dst, ext, policy, stamp, tools=None):
    ext = (ext or "").lower().lstrip(".")
    if policy.get("keep_metadata") and policy.get("keep_location"):
        return False
    if os.path.getsize(src) > (MAX_VIDEO_BYTES if ext in SCRUB_VIDEO_EXT else MAX_SCRUB_BYTES):
        return False
    if ext in SCRUB_IMAGE_EXT:
        return scrub_image(src, dst, ext, policy, stamp)
    if ext in SCRUB_VIDEO_EXT:
        return scrub_video(src, dst, ext, policy, stamp, tools)
    if ext == "pdf":
        return scrub_pdf(src, dst, policy, stamp)
    if ext in ("docx", "xlsx", "pptx", "odt", "ods", "odp"):
        return scrub_office(src, dst, ext, policy, stamp)
    if ext == "svg":
        return scrub_svg(src, dst, policy, stamp)
    return False


def edit_file_metadata(src, dst, ext, updates=None, strip_all=False, strip_location=False, tools=None):
    ext = (ext or "").lower().lstrip(".")
    if ext in IMAGE_EDIT_EXT:
        edit_image(src, dst, ext, updates, strip_all=strip_all, strip_location=strip_location)
    elif ext in VIDEO_MUXERS:
        edit_video(src, dst, ext, updates, strip_all=strip_all, strip_location=strip_location, tools=tools)
    elif ext in AUDIO_EDIT_EXT:
        edit_audio(src, dst, ext, updates, strip_all=strip_all, strip_location=strip_location, tools=tools)
    elif ext == "pdf":
        edit_pdf(src, dst, updates, strip_all=strip_all, strip_location=strip_location)
    elif ext in ("docx", "xlsx", "pptx", "odt", "ods", "odp"):
        edit_office(src, dst, ext, updates, strip_all=strip_all)
    elif ext == "svg":
        edit_svg(src, dst, updates, strip_all=strip_all)
    else:
        raise ValueError("metadata editing is not supported for .%s files" % (ext or "?"))

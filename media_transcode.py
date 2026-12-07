"""Settings and admission control shared by Media and Transform."""
import ipaddress
import threading
import time
from collections import OrderedDict

AUDIO_INPUTS = tuple("mp3 m4a aac flac ogg oga opus wav aif aiff weba alac wma amr wv ape".split())
AUDIO_OUTPUTS = ("mp3", "m4a", "aac", "opus", "ogg", "flac", "wav")
LOSSLESS_AUDIO_OUTPUTS = ("flac", "wav")
IMAGE_OUTPUTS = ("jpeg", "png", "webp", "avif")
BITRATES = (64, 96, 128, 160, 192, 224, 256, 320)
DEFAULTS = {"mode": "off", "audio_sources": "all", "audio_target": "mp3", "audio_kbps": 256,
            "audio_rules": [], "client_formats": [], "per_minute": 4, "global_per_minute": 16, "jobs": 1}


def settings(raw):
    out = dict(DEFAULTS, **(raw or {}))
    if set(out) != set(DEFAULTS):
        raise ValueError("unknown transcoding setting")
    for key, choices in (("mode", ("off", "on-demand", "static")),
                         ("audio_target", AUDIO_OUTPUTS), ("audio_kbps", BITRATES)):
        if out[key] not in choices:
            raise ValueError("invalid %s" % key)
    if type(out["audio_kbps"]) is not int:
        raise ValueError("audio_kbps must be an integer")
    for key, choices in (("audio_sources", AUDIO_INPUTS), ("client_formats", AUDIO_OUTPUTS + IMAGE_OUTPUTS)):
        items = out[key]
        if key == "audio_sources" and items == "all":
            continue
        if not isinstance(items, list) or any(not isinstance(v, str) or v not in choices for v in items):
            raise ValueError("invalid %s" % key)
        out[key] = list(dict.fromkeys(items))
    rules = out["audio_rules"]
    if not isinstance(rules, list) or len(rules) > 32:
        raise ValueError("invalid audio_rules")
    normalized_rules = []
    for rule in rules:
        if (not isinstance(rule, dict) or not set(rule).issubset({"sources", "target", "kbps"})
                or "sources" not in rule or "target" not in rule):
            raise ValueError("invalid audio rule")
        srcs = rule["sources"]
        if not isinstance(srcs, list) or not srcs or any(not isinstance(v, str) or v not in AUDIO_INPUTS for v in srcs):
            raise ValueError("invalid audio rule sources")
        target = rule["target"]
        if not isinstance(target, str) or target not in AUDIO_OUTPUTS:
            raise ValueError("invalid audio rule target")
        kbps = rule.get("kbps")
        if kbps is None and target in LOSSLESS_AUDIO_OUTPUTS:
            kbps = out["audio_kbps"]
        if type(kbps) is not int or kbps not in BITRATES:
            raise ValueError("invalid audio rule bitrate")
        normalized_rules.append({"sources": list(dict.fromkeys(srcs)), "target": target, "kbps": kbps})
    out["audio_rules"] = normalized_rules
    for key, high in (("per_minute", 60), ("global_per_minute", 120), ("jobs", 4)):
        if type(out[key]) is not int or not 1 <= out[key] <= high:
            raise ValueError("%s must be an integer from 1 to %d" % (key, high))
    return out


def audio_sources(conf):
    sources = conf["audio_sources"]
    return AUDIO_INPUTS if sources == "all" else sources


def covered_audio_sources(conf):
    if conf.get("mode", "off") == "off":
        return []
    sources = conf.get("audio_sources")
    if sources == "all":
        return "all"
    covered = list(sources or [])
    for rule in conf.get("audio_rules") or ():
        covered.extend(rule.get("sources") or ())
    return list(dict.fromkeys(covered))


def resolve_audio_profile(conf, ext):
    if conf.get("mode", "off") == "off":
        return None
    ext = (ext or "").lower().lstrip(".")
    if ext not in AUDIO_INPUTS:
        return None
    for rule in conf.get("audio_rules") or ():
        if ext in (rule.get("sources") or ()):
            target = rule["target"]
            return target, 0 if target in LOSSLESS_AUDIO_OUTPUTS else rule.get("kbps", conf["audio_kbps"])
    sources = conf.get("audio_sources")
    if sources == "all" or ext in (sources or ()):
        target = conf["audio_target"]
        return target, 0 if target in LOSSLESS_AUDIO_OUTPUTS else conf["audio_kbps"]
    return None


class FormatRefused(PermissionError):
    """A client format the owner switched off. Its message is fixed and safe to show; any other PermissionError is
    the operating system's and names a path, so callers answer it with a generic text."""

    def __init__(self):
        super().__init__("this output format is disabled")


def requested_format(q, conf, supported):
    fmt = q["f"].lower()
    fmt = "jpeg" if fmt == "jpg" else fmt
    if q.get("fm"):
        raise ValueError("use one format modifier")
    if fmt not in supported:
        raise ValueError("unsupported output format for this file")
    if fmt not in conf["client_formats"]:
        raise FormatRefused()
    return fmt


def quality(q, default, labels, choices):
    raw = q.get("q") or str(default)
    value = labels.get(raw.lower())
    if value is None and raw.isascii() and raw.isdecimal() and len(raw) <= 3:
        value = int(raw)
    if value not in choices:
        raise ValueError("unsupported quality")
    return value


class Limit:
    """Charge expensive cache misses, collapsing IPv6 privacy addresses to their /64."""
    def __init__(self):
        self.lock = threading.Lock()
        self.buckets = OrderedDict()
        self.running = 0

    def admit(self, conf, client=None):
        with self.lock:
            if self.running >= conf["jobs"]:
                return False
            if client is not None:
                try:
                    addr = ipaddress.ip_address(client)
                    client = str(ipaddress.ip_network((addr, 64), strict=False)) if addr.version == 6 else str(addr)
                except ValueError:
                    client = "unknown"
                now = time.monotonic()
                while self.buckets and next(iter(self.buckets.values()))[0] <= now - 60:
                    self.buckets.popitem(last=False)
                if self.buckets.get(client, (0, 0))[1] >= conf["per_minute"] or self.buckets.get(None, (0, 0))[1] >= conf["global_per_minute"]:
                    return False
                for key in (client, None):
                    start, count = self.buckets.get(key, (now, 0))
                    self.buckets[key] = (start, count + 1)
            self.running += 1
            return True

    def release(self):
        with self.lock:
            self.running -= 1

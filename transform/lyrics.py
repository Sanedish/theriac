"""Theriac Transform lyrics lookup - server-side public lyrics service lookup (LRCLIB).

Reached via `?lyrics=1` on audio files when `audio_player.auto_lyrics` is enabled in Theriac's
Settings > Audio Player (off by default). Local lyrics (embedded ID3/Vorbis/MP4 tags and
sidecar .lrc / .txt files) are handled directly by player/player.html without external requests.
"""
import hashlib
import json
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import audiocard

CACHE_HIT_TTL = 7 * 86400
CACHE_MISS_TTL = 6 * 3600
CACHE_ERROR_TTL = 600     # a failed lookup is not repeated for this track for 10 minutes ...
ERROR_BACKOFF_S = 60      # ... nor any lookup for a minute: LRCLIB rate-limiting us must not be answered with more
MAX_RESP_BYTES = 512 * 1024
TIMEOUT_S = 6
USER_AGENT = "Theriac/1.0 (+https://github.com/Sanedish/corium)"
_LOCK = threading.Semaphore(2)
_FLIGHT_LOCK = threading.Lock()
_IN_FLIGHT = {}           # cache key -> {"done": Event, "payload": ...}: one outbound lookup per track at a time
_backoff = {"until": 0.0}


def _guess_from_name(path):
    base = os.path.splitext(os.path.basename(path))[0].replace("_", " ").strip()
    m = re.match(r"^(.+?)\s+[-––]\s+(.+)$", base)
    if m:
        artist = re.sub(r"^\d{1,3}\s*[.\-]\s*", "", m.group(1)).strip()
        title = re.sub(r"^\d{1,3}\s*[.\-]\s*", "", m.group(2)).strip()
        return title or base, artist
    title = re.sub(r"^\d{1,3}\s*[.\-]\s*", "", base).strip()
    return title or base, ""


def _http_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
        data = resp.read(MAX_RESP_BYTES + 1)
        if len(data) > MAX_RESP_BYTES:
            raise ValueError("lyrics response too large")
        return json.loads(data.decode("utf-8", "replace"))


def _pick_search_match(items, duration):
    if not isinstance(items, list) or not items:
        return None
    best = None
    best_score = -1e9
    for it in items[:15]:
        if not isinstance(it, dict):
            continue
        synced = (it.get("syncedLyrics") or "").strip()
        plain = (it.get("plainLyrics") or "").strip()
        if not synced and not plain and not it.get("instrumental"):
            continue
        score = 100.0 if synced else 40.0 if plain else 5.0
        d = it.get("duration")
        if duration > 0 and isinstance(d, (int, float)) and d > 0:
            diff = abs(float(d) - duration)
            if diff > 15:
                continue
            score -= diff * 3.0
        if score > best_score:
            best_score = score
            best = it
    return best


def fetch_lrclib(title, artist, album="", duration=0.0, requester=_http_json):
    if not title:
        return None
    if artist:
        qs = {"track_name": title, "artist_name": artist}
        if album:
            qs["album_name"] = album
        if duration and duration > 0:
            qs["duration"] = str(int(round(duration)))
        url = "https://lrclib.net/api/get?" + urllib.parse.urlencode(qs)
        try:
            res = requester(url)
            if isinstance(res, dict) and (res.get("syncedLyrics") or res.get("plainLyrics") or res.get("instrumental")):
                return res
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    search_qs = {"track_name": title}
    if artist:
        search_qs["artist_name"] = artist
    else:
        search_qs = {"q": title}
    items = requester("https://lrclib.net/api/search?" + urllib.parse.urlencode(search_qs))
    return _pick_search_match(items, duration)


def lookup(path, st, c, requester=_http_json):
    """Look up lyrics for `path` via LRCLIB only when `audio_player.auto_lyrics` is enabled."""
    if not bool((c.get("audio_player") or {}).get("auto_lyrics", False)):
        return {"allowed": False, "synced": None, "plain": None, "instrumental": False, "source": "disabled"}

    try:
        meta = audiocard.read_tags(path)
    except Exception:
        meta = {"title": "", "artists": [], "album_artist": "", "album": "", "duration": 0.0}
    g_title, g_artist = _guess_from_name(path)
    title = (meta.get("title") or g_title or "").strip()
    artist = (", ".join(meta.get("artists") or []) or meta.get("album_artist") or g_artist or "").strip()
    album = (meta.get("album") or "").strip()
    duration = float(meta.get("duration") or 0.0)

    if not title:
        return {"allowed": True, "synced": None, "plain": None, "instrumental": False, "source": "none"}

    cache_dir = os.path.join(c.get("cache_dir") or "", "lyrics") if c.get("cache_dir") else ""
    key = hashlib.sha256(
        json.dumps([title.lower(), artist.lower(), album.lower(), int(round(duration)), st.st_size], ensure_ascii=False).encode()
    ).hexdigest()[:24]
    cpath = os.path.join(cache_dir, key + ".json") if cache_dir else ""
    cached = _read_cache(cpath)
    if cached:
        return cached
    with _FLIGHT_LOCK:
        slot = _IN_FLIGHT.get(key)
        leader = slot is None
        if leader:
            slot = _IN_FLIGHT[key] = {"done": threading.Event(), "payload": None}
    if not leader:   # the same track is being looked up right now: share that answer
        slot["done"].wait(4 * TIMEOUT_S)
        return slot["payload"] or dict(ERROR_PAYLOAD)
    try:
        slot["payload"] = payload = _fetch(title, artist, album, duration, cache_dir, cpath, requester)
        return payload
    finally:
        with _FLIGHT_LOCK:
            _IN_FLIGHT.pop(key, None)
        slot["done"].set()


ERROR_PAYLOAD = {"allowed": True, "synced": None, "plain": None, "instrumental": False, "source": "error"}


def _read_cache(cpath):
    if not cpath or not os.path.isfile(cpath):
        return None
    try:
        with open(cpath, encoding="utf-8") as f:
            cached = json.load(f)
        ttl = CACHE_ERROR_TTL if cached.get("error") else CACHE_HIT_TTL if cached.get("found") else CACHE_MISS_TTL
        if time.time() - float(cached.get("ts") or 0) < ttl:
            return dict(cached["payload"], allowed=True)
    except Exception:
        pass
    return None


def _fetch(title, artist, album, duration, cache_dir, cpath, requester):
    now = time.time()
    if now < _backoff["until"]:
        return dict(ERROR_PAYLOAD)
    error = False
    with _LOCK:
        try:
            hit = fetch_lrclib(title, artist, album, duration, requester=requester)
        except Exception:
            hit, error = None, True
            _backoff["until"] = time.time() + ERROR_BACKOFF_S
    synced = (hit.get("syncedLyrics") or "").strip() or None if hit else None
    plain = (hit.get("plainLyrics") or "").strip() or None if hit else None
    instrumental = bool(hit.get("instrumental")) if hit else False
    found = bool(synced or plain or instrumental)
    payload = {
        "allowed": True,
        "synced": synced,
        "plain": plain,
        "instrumental": instrumental,
        "source": "error" if error else "lrclib" if found else "none",
    }
    if cpath:
        tmp = None
        try:
            os.makedirs(cache_dir, exist_ok=True)
            with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=cache_dir, suffix=".tmp", delete=False) as f:
                tmp = f.name
                json.dump({"ts": now, "found": found, "error": error, "payload": payload}, f, ensure_ascii=False)
            os.replace(tmp, cpath)
        except OSError:
            if tmp and os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
    return payload

"""Disk-backed audio derivatives and seekable six-second fMP4 segments."""
import base64
import hashlib
import json
import math
import os
import re
import shutil
import struct
import tempfile
import threading
import time
import urllib.parse
import wave

try:
    import pathfix  # noqa: F401
except ImportError:
    pass
import gpu_compute
import sandbox
from media_transcode import BITRATES, DEFAULTS, LOSSLESS_AUDIO_OUTPUTS, Limit, quality, resolve_audio_profile

OUTPUT = {
    "mp3": ("libmp3lame", "mp3", "audio/mpeg"),
    "m4a": ("aac", "ipod", "audio/mp4"),
    "aac": ("aac", "adts", "audio/aac"),
    "opus": ("libopus", "opus", "audio/ogg"),
    "ogg": ("libvorbis", "ogg", "audio/ogg"),
    "flac": ("flac", "flac", "audio/flac"),
    "wav": ("pcm_s16le", "wav", "audio/wav"),
}
OUTPUT_CODEC = {
    "mp3": "mp3",
    "m4a": "aac",
    "aac": "aac",
    "opus": "opus",
    "ogg": "vorbis",
    "flac": "flac",
    "wav": "pcm_s16le",
}
DEMUXERS = "mp3,aac,flac,ogg,wav,w64,aiff,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,asf,amr,amrnb,amrwb,wv,ape"
MAX_BYTES = 256 << 20
MAX_SECONDS = 3600
LIMIT = Limit()
LOCK = threading.Lock()
IN_FLIGHT = set()
_PROBE_CACHE = {}
_ENC_CAP_CACHE = {}


def _has_aac_mf(ffmpeg):
    if os.name != "nt" or not ffmpeg:
        return False
    with LOCK:
        hit = _ENC_CAP_CACHE.get(ffmpeg)
    if hit is not None:
        return hit
    res = sandbox.run([ffmpeg, "-nostdin", "-hide_banner", "-encoders"], timeout=6, mem_mb=256, max_output=256 << 10)
    ok = bool(res.ok and "aac_mf" in (res.out or ""))
    with LOCK:
        _ENC_CAP_CACHE[ffmpeg] = ok
    return ok


def _gpu_preprocess_wav(src, ffmpeg, safe_input, track, fmt, kbps, tmp):
    """Decode `src` audio and run 49-tap Blackman-Harris sinc resampling, surround downmixing, psychoacoustic
    low-pass filtering, peak limiting, and TPDF dithering on the GPU via OpenCL. Returns path to 48kHz 2ch WAV or None."""
    if not gpu_compute.available():
        return None
    in_sr = _int_or_zero(track.get("sample_rate")) or 44100
    in_ch = _int_or_zero(track.get("channels")) or 2
    if not (1 <= in_ch <= 8 and 4000 <= in_sr <= 384000):
        return None
    raw_pcm = None
    if src.lower().endswith(".wav") and track.get("codec_name") == "pcm_s16le":
        try:
            with wave.open(src, "rb") as wf:
                if wf.getsampwidth() == 2 and wf.getnchannels() == in_ch and wf.getframerate() == in_sr:
                    raw_pcm = wf.readframes(wf.getnframes())
        except Exception:
            raw_pcm = None
    if not raw_pcm:
        a_idx = track.get("index", 0)
        dec = sandbox.run(
            [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-threads", "2", *safe_input, "-i", src,
             "-map", "0:%d" % a_idx, "-f", "s16le", "-c:a", "pcm_s16le", "-"],
            timeout=45, mem_mb=384, cpu_pct=50, max_output=180 << 20,
        )
        if not dec.ok or not dec.out_bytes:
            return None
        raw_pcm = dec.out_bytes
    cutoff = gpu_compute.cutoff_hz_for_bitrate("m4a" if fmt == "stream" else fmt, kbps)
    gpu_pcm = gpu_compute.gpu_resample_audio_s16(raw_pcm, in_sr, in_ch, out_sr=48000, cutoff_hz=cutoff)
    if not gpu_pcm:
        return None
    gpu_wav = os.path.join(tmp, "gpu_pcm.wav")
    with open(gpu_wav, "wb") as wf:
        wf.write(gpu_compute.make_wav_s16le_stereo(gpu_pcm, 48000))
    return gpu_wav


class AudioError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def _int_or_zero(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def bitrate(q, fmt, conf):
    if fmt in LOSSLESS_AUDIO_OUTPUTS:
        if q.get("q"):
            raise ValueError("bitrate applies only to lossy audio formats")
        return 0
    return quality(q, conf["audio_kbps"], {"low": 96, "medium": 128, "high": 256}, BITRATES)


def _encode_flac_picture(mime, data):
    mb = mime.encode("ascii", "replace")
    return base64.b64encode(
        struct.pack(">II", 3, len(mb)) + mb + struct.pack(">IIIII", 0, 0, 0, 0, 0) + struct.pack(">I", len(data)) + data
    ).decode("ascii")


def _decode_flac_picture(b64_text):
    if not b64_text or len(b64_text) > 24 << 20:
        return None
    try:
        raw = base64.b64decode(b64_text.strip(), validate=True)
        if len(raw) < 32:
            return None
        pos = 4  # skip picture type
        mime_len = struct.unpack_from(">I", raw, pos)[0]
        pos += 4
        if mime_len > 256 or pos + mime_len + 4 > len(raw):
            return None
        mime = raw[pos:pos + mime_len].decode("ascii", "replace").lower()
        pos += mime_len
        desc_len = struct.unpack_from(">I", raw, pos)[0]
        pos += 4 + desc_len + 16  # skip desc + width/height/depth/colors
        if pos + 4 > len(raw):
            return None
        data_len = struct.unpack_from(">I", raw, pos)[0]
        pos += 4
        if not 0 < data_len <= (16 << 20) or pos + data_len > len(raw):
            return None
        return mime, raw[pos:pos + data_len]
    except Exception:
        return None


def _esc_ffmeta(val):
    return (str(val).replace("\r", "")
            .replace("\\", "\\\\").replace("=", "\\=")
            .replace(";", "\\;").replace("#", "\\#").replace("\n", "\\\n"))


def _merged_audio_tags(probed, track):
    tags = {}
    for source in (track.get("tags") or {}, (probed.get("format") or {}).get("tags") or {}):
        for k, v in source.items():
            if not k or v is None:
                continue
            kl = k.lower()
            if kl in ("encoder", "metadata_block_picture"):
                continue
            tags[k] = v
    return tags


def cache_file(src, st, fmt, kbps, c):
    key = hashlib.sha256(json.dumps([src, st.st_size, st.st_mtime_ns, fmt, kbps, 2]).encode()).hexdigest()
    return os.path.join(c["cache_dir"], "audio", key[:2], key + (".mp4" if fmt == "stream" else "." + fmt))


def passthrough_file(target):
    return target + ".pass"


def cached(path, fmt):
    return os.path.isfile(path) and (fmt != "stream" or os.path.isfile(path + ".m3u8"))


def _probe_file(src, st, c):
    key = (src, st.st_size, st.st_mtime_ns)
    with LOCK:
        hit = _PROBE_CACHE.get(key)
    if hit is not None:
        return dict(hit)
    tools = {"tools": (c or {}).get("tools", {})}
    probe = sandbox.which("ffprobe", tools)
    res = {
        "duration": 0.0,
        "stream_bps": 0,
        "fmt_bps": 0,
        "kbps": 0,
        "sample_rate": 0,
        "channels": 0,
        "codec_name": "",
    }
    if probe and 0 < st.st_size <= MAX_BYTES:
        safe_input = ["-protocol_whitelist", "file", "-format_whitelist", DEMUXERS]
        info = sandbox.run(
            [probe, "-v", "error", *safe_input, "-show_entries",
             "format=duration,bit_rate:stream=codec_type,codec_name,channels,sample_rate,bit_rate",
             "-of", "json", "-i", src],
            timeout=6, mem_mb=256, max_output=256 << 10,
        )
        if info.ok:
            try:
                probed = json.loads(info.out)
                fmt_obj = probed.get("format") or {}
                dur = float(fmt_obj.get("duration") or 0.0)
                if math.isfinite(dur) and dur > 0:
                    res["duration"] = dur
                res["fmt_bps"] = _int_or_zero(fmt_obj.get("bit_rate"))
                streams = probed.get("streams") or []
                track = next((s for s in streams if s.get("codec_type") == "audio"), None)
                if track:
                    res["codec_name"] = str(track.get("codec_name") or "")
                    res["stream_bps"] = _int_or_zero(track.get("bit_rate"))
                    res["sample_rate"] = _int_or_zero(track.get("sample_rate"))
                    res["channels"] = _int_or_zero(track.get("channels"))
            except (ValueError, KeyError, TypeError):
                pass
    bps = res["stream_bps"] or res["fmt_bps"]
    if not bps and res["duration"] > 0:
        bps = int(round((st.st_size * 8.0) / res["duration"]))
    if bps > 0:
        res["kbps"] = max(1, int(round(bps / 1000.0)))
    with LOCK:
        if len(_PROBE_CACHE) >= 4096:
            _PROBE_CACHE.clear()
        _PROBE_CACHE[key] = dict(res)
    return res


def probe_info(src, st, ext, c):
    ext = (ext or "").lstrip(".").lower()
    p = _probe_file(src, st, c)
    src_kbps = p["kbps"]
    conf = (c or {}).get("transcoding") or DEFAULTS
    mode_name = str(conf.get("mode") or "off")
    profile = resolve_audio_profile(conf, ext)
    active = False
    target_fmt = ext
    target_kbps = src_kbps
    actual_kbps = src_kbps
    if profile and mode_name != "off":
        cand_fmt, cand_kbps = profile[0], int(profile[1] or 0)
        cpath = cache_file(src, st, cand_fmt, cand_kbps, c) if (c or {}).get("cache_dir") else ""
        skip = False
        if cpath and os.path.isfile(passthrough_file(cpath)):
            skip = True
        elif ext == cand_fmt and p["codec_name"] == OUTPUT_CODEC.get(cand_fmt):
            if cand_fmt in LOSSLESS_AUDIO_OUTPUTS:
                skip = True
            elif p["stream_bps"] > 0:
                skip = cand_kbps > 0 and p["stream_bps"] <= int(cand_kbps * 1000 * 1.05)
            elif p["duration"] > 0:
                skip = (cand_kbps > 0 and 0 < p["fmt_bps"] <= int(cand_kbps * 1000 * 1.05)
                        and st.st_size <= int(p["duration"] * cand_kbps * 125 * 1.15) + 65536)
        if not skip:
            active = True
            target_fmt = cand_fmt
            target_kbps = cand_kbps
            actual_kbps = cand_kbps
            if cpath and cached(cpath, cand_fmt):
                try:
                    cst = os.stat(cpath)
                    cp = _probe_file(cpath, cst, c)
                    if cp["kbps"] > 0:
                        actual_kbps = cp["kbps"]
                except OSError:
                    pass
    return {
        "source": {
            "format": ext,
            "codec": p["codec_name"],
            "kbps": src_kbps,
            "sample_rate": p["sample_rate"],
            "channels": p["channels"],
            "duration": round(p["duration"], 3),
            "size": st.st_size,
        },
        "transcode": {
            "active": active,
            "format": target_fmt,
            "kbps": target_kbps,
            "actual_kbps": actual_kbps,
            "mode": mode_name,
        },
        "stream": {
            "format": "aac",
            "kbps": 128,
        },
        "gpu": gpu_compute.status(),
    }


def derivative(src, st, fmt, kbps, c, client, generate=True, allow_passthrough=False):
    target = cache_file(src, st, fmt, kbps, c)
    conf = c.get("transcoding") or DEFAULTS
    if cached(target, fmt):
        if fmt == "stream":
            # The two files form one cached variant and should age together.
            os.utime(target + ".m3u8")
        os.utime(target)
        return target
    marker = passthrough_file(target)
    if allow_passthrough and fmt != "stream" and os.path.isfile(marker):
        os.utime(marker)
        return src
    if not generate:
        return None
    if not 0 < st.st_size <= MAX_BYTES:
        raise AudioError(413, "audio source exceeds the 256 MiB limit")
    with LOCK:
        if cached(target, fmt):
            return target
        if allow_passthrough and fmt != "stream" and os.path.isfile(marker):
            return src
        if target in IN_FLIGHT or not LIMIT.admit(conf, client):
            raise AudioError(429, "audio processing limit reached; try again shortly")
        IN_FLIGHT.add(target)
    try:
        return encode(src, st, fmt, kbps, c, target, allow_passthrough=allow_passthrough)
    finally:
        with LOCK:
            IN_FLIGHT.remove(target)
            LIMIT.release()


def encode(src, st, fmt, kbps, c, target, allow_passthrough=False):
    tools = {"tools": c.get("tools", {})}
    probe, ffmpeg = (sandbox.which(name, tools) for name in ("ffprobe", "ffmpeg"))
    if not probe or not ffmpeg:
        raise AudioError(503, "audio processing requires FFmpeg and FFprobe")
    safe_input = ["-protocol_whitelist", "file", "-format_whitelist", DEMUXERS]
    info = sandbox.run([probe, "-v", "error", *safe_input, "-show_entries",
                        "format=duration,bit_rate:format_tags:stream=index,codec_type,codec_name,profile,channels,sample_rate,bit_rate:stream_disposition=attached_pic:stream_tags",
                        "-of", "json", "-i", src],
                       timeout=6, mem_mb=256, max_output=256 << 10)
    try:
        if not info.ok:
            raise ValueError()
        probed = json.loads(info.out)
        seconds = float(probed["format"]["duration"])
        streams = probed.get("streams") or []
        track = next((s for s in streams if s.get("codec_type") == "audio"), None)
        if not track or not math.isfinite(seconds) or seconds <= 0:
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        raise AudioError(422, "could not determine the audio track and its duration") from None
    if seconds > MAX_SECONDS:
        raise AudioError(413, "audio exceeds the 60 minute processing limit")
    if allow_passthrough and fmt != "stream":
        src_ext = os.path.splitext(src)[1][1:].lower()
        if src_ext == fmt and track.get("codec_name") == OUTPUT_CODEC.get(fmt):
            stream_bps = _int_or_zero(track.get("bit_rate"))
            fmt_bps = _int_or_zero(probed["format"].get("bit_rate"))
            # Avoid re-encoding/inflating audio already in the target format at or below target bitrate (or lossless).
            if fmt in LOSSLESS_AUDIO_OUTPUTS:
                skip = True
            elif stream_bps > 0:
                skip = kbps > 0 and stream_bps <= int(kbps * 1000 * 1.05)
            else:
                skip = (kbps > 0 and 0 < fmt_bps <= int(kbps * 1000 * 1.05)
                        and st.st_size <= int(seconds * kbps * 125 * 1.15) + 65536)
            if skip:
                folder = os.path.dirname(target)
                os.makedirs(folder, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=folder, prefix=".pass-", delete=False) as f:
                    tmp_marker = f.name
                try:
                    os.replace(tmp_marker, passthrough_file(target))
                except Exception:
                    if os.path.exists(tmp_marker):
                        os.unlink(tmp_marker)
                    raise
                return src
    if fmt == "wav" and seconds * 48000 * 4 > MAX_BYTES:
        raise AudioError(413, "PCM output would exceed 256 MiB")
    folder = os.path.dirname(target)
    os.makedirs(folder, exist_ok=True)
    if shutil.disk_usage(folder).free < 2 * MAX_BYTES:
        raise AudioError(503, "audio cache disk is low on space")
    art_stream = next(
        (s for s in streams
         if s.get("codec_type") == "video"
         and (s.get("disposition") or {}).get("attached_pic") == 1
         and s.get("codec_name") in ("mjpeg", "png", "bmp", "webp")),
        None,
    )
    art_pic_b64 = None
    if art_stream is None:
        for tag_dict in (track.get("tags") or {}, (probed.get("format") or {}).get("tags") or {}):
            for k, v in tag_dict.items():
                if k.lower() == "metadata_block_picture" and isinstance(v, str) and v.strip():
                    art_pic_b64 = v.strip()
                    break
            if art_pic_b64:
                break
    with tempfile.TemporaryDirectory(prefix=".encode-", dir=folder) as tmp:
        output = os.path.join(tmp, "track.mp4" if fmt == "stream" else "track." + fmt)
        codec, muxer, _ = OUTPUT["m4a" if fmt == "stream" else fmt]
        a_idx = track.get("index", 0)
        copy = (fmt == "stream" and track.get("codec_name") == "aac" and track.get("profile") == "LC"
                and track.get("channels") in (1, 2))
        stream_src = src
        if fmt == "stream" and not copy and (c or {}).get("cache_dir"):
            m4a_cached = cache_file(src, st, "m4a", kbps or 128, c)
            if cached(m4a_cached, "m4a"):
                stream_src = m4a_cached
                a_idx = 0
                copy = True

        use_gpu = not copy and seconds <= 900 and gpu_compute.is_gpu_enabled(c, default_when_unconfigured=True)
        gpu_wav = _gpu_preprocess_wav(src, ffmpeg, safe_input, track, fmt, kbps, tmp) if use_gpu else None

        if fmt == "wav" and gpu_wav and art_stream is None and not art_pic_b64 and not _merged_audio_tags(probed, track):
            os.replace(gpu_wav, output)
        else:
            cmd = [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-threads", "2" if gpu_wav else "1",
                   *safe_input, "-i", stream_src]
            a_map = "0:%d" % a_idx
            if fmt == "stream":
                if gpu_wav:
                    cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                    a_map = "1:a:0"
                cmd += ["-map", a_map, "-map_metadata", "-1", "-map_chapters", "-1", "-vn"]
            elif fmt in ("mp3", "m4a", "flac"):
                if art_stream is not None:
                    if gpu_wav:
                        cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                        a_map = "1:a:0"
                    cmd += ["-map", a_map, "-map", "0:%d" % art_stream["index"],
                            "-map_metadata", "0:s:a:0", "-map_metadata", "0", "-map_chapters", "0"]
                    if art_stream.get("codec_name") in ("mjpeg", "png"):
                        cmd += ["-c:v", "copy"]
                    else:
                        cmd += ["-c:v", "png"]
                    cmd += ["-disposition:v:0", "attached_pic"]
                else:
                    decoded = _decode_flac_picture(art_pic_b64) if art_pic_b64 else None
                    if decoded:
                        mime, pic_bytes = decoded
                        pic_ext = {"image/png": ".png", "image/webp": ".webp", "image/bmp": ".bmp"}.get(mime, ".jpg")
                        pic_path = os.path.join(tmp, "cover" + pic_ext)
                        with open(pic_path, "wb") as pf:
                            pf.write(pic_bytes)
                        cmd += ["-protocol_whitelist", "file", "-i", pic_path]
                        if gpu_wav:
                            cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                            a_map = "2:a:0"
                        cmd += ["-map", a_map, "-map", "1:v:0",
                                "-map_metadata", "0:s:a:0", "-map_metadata", "0", "-map_chapters", "0",
                                "-c:v", "copy" if pic_ext in (".jpg", ".png") else "png",
                                "-disposition:v:0", "attached_pic"]
                    else:
                        if gpu_wav:
                            cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                            a_map = "1:a:0"
                        cmd += ["-map", a_map, "-map_metadata", "0:s:a:0", "-map_metadata", "0",
                                "-map_chapters", "0", "-vn"]
                if fmt == "mp3":
                    cmd += ["-id3v2_version", "3"]
            elif fmt in ("opus", "ogg"):
                pic_b64 = art_pic_b64
                if not pic_b64 and art_stream is not None:
                    ext_res = sandbox.run(
                        [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", *safe_input, "-i", src,
                         "-map", "0:%d" % art_stream["index"], "-c:v", "copy", "-f", "image2pipe", "-"],
                        timeout=10, mem_mb=256, max_output=8 << 20,
                    )
                    if ext_res.ok and ext_res.out_bytes:
                        mime = {"png": "image/png", "bmp": "image/bmp", "webp": "image/webp"}.get(
                            art_stream.get("codec_name"), "image/jpeg")
                        pic_b64 = _encode_flac_picture(mime, ext_res.out_bytes)
                if pic_b64:
                    meta_path = os.path.join(tmp, "meta.txt")
                    merged_tags = _merged_audio_tags(probed, track)
                    lines = [";FFMETADATA1", "[STREAM]"]
                    for k, v in merged_tags.items():
                        lines.append("%s=%s" % (_esc_ffmeta(k), _esc_ffmeta(v)))
                    lines.append("METADATA_BLOCK_PICTURE=%s" % _esc_ffmeta(pic_b64))
                    with open(meta_path, "w", encoding="utf-8") as mf:
                        mf.write("\n".join(lines) + "\n")
                    cmd += ["-protocol_whitelist", "file", "-format_whitelist", "ffmetadata", "-f", "ffmetadata", "-i", meta_path]
                    if gpu_wav:
                        cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                        a_map = "2:a:0"
                    cmd += ["-map", a_map, "-map_metadata:s:a:0", "1:s:0", "-map_chapters", "0", "-vn"]
                else:
                    if gpu_wav:
                        cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                        a_map = "1:a:0"
                    cmd += ["-map", a_map, "-map_metadata", "0:s:a:0", "-map_metadata", "0",
                            "-map_chapters", "0", "-vn"]
            else:
                if gpu_wav:
                    cmd += ["-protocol_whitelist", "file", "-i", gpu_wav]
                    a_map = "1:a:0"
                cmd += ["-map", a_map, "-map_metadata", "0:s:a:0", "-map_metadata", "0",
                        "-map_chapters", "0", "-vn"]
            cmd += ["-t", str(MAX_SECONDS), "-threads", "2" if gpu_wav else "1"]
            if copy or (gpu_wav and fmt == "wav"):
                cmd += ["-c:a", "copy"]
            else:
                use_aac_mf = (codec == "aac" and bool(gpu_wav) and _has_aac_mf(ffmpeg))
                eff_codec = "aac_mf" if use_aac_mf else codec
                if not gpu_wav:
                    cmd += ["-ac", "2", "-ar", "48000"]
                cmd += ["-c:a", eff_codec]
                if kbps:
                    cmd += ["-b:a", str(kbps) + "k"]
                if fmt == "stream" and not use_aac_mf:
                    cmd += ["-profile:a", "aac_low"]
            if fmt == "stream":
                index = os.path.join(tmp, "index.m3u8")
                cmd += ["-f", "hls", "-hls_time", "6",
                        "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", "-hls_flags", "single_file",
                        "-hls_segment_filename", output, index]
            else:
                if fmt == "m4a":
                    cmd += ["-movflags", "+faststart"]
                cmd += ["-fs", str(MAX_BYTES), "-f", muxer, output]
            result = sandbox.run(cmd, timeout=90, mem_mb=384, cpu_pct=50 if gpu_wav else 35, max_output=64 << 10)
            if not result.ok:
                raise AudioError(503 if result.timed_out or result.killed == "sandbox_error" else 422,
                                 "audio processing did not complete")
        if not 0 < os.stat(output).st_size < MAX_BYTES - (1 << 20):
            raise AudioError(413, "audio output exceeds the cacheable size")
        current = os.stat(src)
        if (st.st_size, st.st_mtime_ns) != (current.st_size, current.st_mtime_ns):
            raise AudioError(409, "audio changed during processing")
        os.replace(output, target)
        if fmt == "stream":
            os.replace(index, target + ".m3u8")
    return target


def playlist(path, query):
    """Translate the local FFmpeg byte ranges into public segment URLs on the same protected path."""
    with open(path + ".m3u8", encoding="ascii") as f:
        hls = f.read()
    init = tuple(map(int, re.search(r'BYTERANGE="(\d+)@(\d+)"', hls).groups()))
    segments = [(float(sec), int(size), int(offset)) for sec, size, offset in
                re.findall(r"#EXTINF:([\d.]+),\s*#EXT-X-BYTERANGE:(\d+)@(\d+)", hls)]
    if not segments:
        raise AudioError(503, "audio stream unavailable")

    def url(part):
        return "?" + urllib.parse.urlencode({**query, "stream": part})

    return init, segments, url


def prewarm(read_config):
    """Static mode prepares the configured profile in the background, including files added outside Theriac."""
    while True:
        c = read_config()
        opt = c.get("transcoding") or DEFAULTS
        if opt["mode"] == "static":
            prewarm_batch(c, opt, read_config)
        time.sleep(15 if opt["mode"] != "static" else 300)


def prewarm_batch(c, opt, read_config):
    attempts = 0
    out_dir = os.path.join(c["cache_dir"], "audio")
    size = 0
    for folder, _, names in os.walk(out_dir):
        for name in names:
            try:
                size += os.stat(os.path.join(folder, name)).st_size
            except OSError:
                continue
    # Leave at least half of the shared Transform cache available to interactive requests.
    available = (int(c.get("cache_max_mb", 2048)) << 19) - size
    for mount in c.get("mounts", {}).values():
        if not mount.get("transforms"):
            continue
        root = os.path.realpath(mount["path"])
        for folder, dirs, names in os.walk(root):
            dirs[:] = [d for d in dirs if not d.startswith((".", "_")) and
                       os.path.realpath(os.path.join(folder, d)) == os.path.join(folder, d)]
            for name in names:
                if available < MAX_BYTES or attempts >= 64 or (read_config().get("transcoding") or DEFAULTS) != opt:
                    return
                if name.startswith((".", "_")):
                    continue
                profile = resolve_audio_profile(opt, os.path.splitext(name)[1][1:].lower())
                if not profile:
                    continue
                target, rate = profile
                src = os.path.join(folder, name)
                if os.path.realpath(src) != src:
                    continue
                try:
                    st = os.stat(src)
                    cpath = cache_file(src, st, target, rate, c)
                    if not 0 < st.st_size <= MAX_BYTES or cached(cpath, target) or os.path.isfile(passthrough_file(cpath)):
                        continue
                    attempts += 1
                    path = derivative(src, st, target, rate, c, None, allow_passthrough=True)
                    if path != src:
                        available -= os.stat(path).st_size
                except OSError:
                    continue
                except AudioError as e:
                    if e.status in (429, 503):
                        return
                time.sleep(0.25)

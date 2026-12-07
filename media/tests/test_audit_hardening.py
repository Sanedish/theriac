"""Regressions for the December 2026 media audit: the helper listeners (instance.ExclusiveHTTPServer), Theriac
Transform (metadata scrub, image admission, link-preview cards, lyrics) and the public statistics cache.

Each test names the finding it guards. Nothing here starts a real service: handlers run against a throwaway
config and cache in a temp folder, and outbound calls are stubbed.
"""
import http.server
import os
import socket
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA_DIR = os.path.dirname(HERE)
STRATA = os.path.dirname(MEDIA_DIR)
for _p in (os.path.join(STRATA, "transform"), os.path.join(STRATA, "telemetry"), MEDIA_DIR, STRATA):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import pathfix  # noqa: E402,F401  (vendored Pillow)
import instance  # noqa: E402


class _Quiet(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(204)
        self.end_headers()


class ListenerTimeoutTest(unittest.TestCase):
    """helper-servers-no-timeout: transform, feed and telemetry handlers set no socket timeout of their own, so the
    shared listener class must: an idle connection is dropped instead of pinning its thread for ever."""

    def test_idle_connection_is_closed(self):
        class Srv(instance.ExclusiveHTTPServer):
            request_timeout = 0.5
        srv = Srv(("127.0.0.1", 0), _Quiet)
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        with socket.create_connection(srv.server_address, timeout=5) as s:
            s.sendall(b"GET / HTTP/1.1\r\n")   # never finishes the request
            started = time.time()
            try:
                closed = s.recv(1) == b""
            except ConnectionResetError:
                closed = True
            except socket.timeout:
                closed = False
        self.assertTrue(closed, "the server kept an idle connection open")
        self.assertLess(time.time() - started, 4)

    def test_thread_count_is_bounded(self):
        gate = threading.Event()
        busy = []

        class Slow(_Quiet):
            def do_GET(self):
                busy.append(1)
                gate.wait(5)
                super().do_GET()

        class Srv(instance.ExclusiveHTTPServer):
            max_threads = 2
        srv = Srv(("127.0.0.1", 0), Slow)
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        socks = []
        for _ in range(4):
            s = socket.create_connection(srv.server_address, timeout=5)
            s.sendall(b"GET / HTTP/1.0\r\n\r\n")
            socks.append(s)
        time.sleep(0.5)
        self.assertEqual(len(busy), 2)        # the other two wait in the backlog, no thread yet
        gate.set()
        for s in socks:
            self.assertIn(b"204", s.recv(64))
            s.close()
        self.assertEqual(len(busy), 4)


class TTLCacheTest(unittest.TestCase):
    """telemetry-cache-lock: the statistics page's cache held one lock over every key while it called the feed (up
    to 15 s), and a failing feed was called again for every waiting request."""

    def test_keys_do_not_wait_on_each_other(self):
        cache = instance.TTLCache()
        slow_started, release = threading.Event(), threading.Event()

        def slow():
            slow_started.set()
            release.wait(5)
            return "slow"
        t = threading.Thread(target=cache.get, args=("stats:30d", 20, slow))
        t.start()
        self.addCleanup(t.join)
        self.addCleanup(release.set)
        self.assertTrue(slow_started.wait(5))
        started = time.time()
        self.assertEqual(cache.get("live", 3, lambda: "live"), "live")
        self.assertLess(time.time() - started, 1)

    def test_one_upstream_call_per_key_and_failures_are_remembered(self):
        cache = instance.TTLCache(fail_ttl=60)
        calls = []

        def down():
            calls.append(1)
            time.sleep(0.2)
            raise OSError("feed down")
        errors = []

        def ask():
            try:
                cache.get("live", 3, down)
            except OSError:
                errors.append(1)
        threads = [threading.Thread(target=ask) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual((len(calls), len(errors)), (1, 8))

    def test_stale_answer_while_the_upstream_fails(self):
        cache = instance.TTLCache()
        self.assertEqual(cache.get("k", 0, lambda: "old"), "old")
        self.assertEqual(cache.get("k", 0, lambda: 1 / 0, stale=True), "old")
        with self.assertRaises(ZeroDivisionError):
            cache.get("k", 0, lambda: "new")    # still inside fail_ttl: the remembered failure, no new call
        self.assertEqual(cache.get("k", 0, lambda: "new", stale=True), "old")


class LyricsTest(unittest.TestCase):
    """lyrics-no-negative-cache: a failed LRCLIB lookup was repeated on every ?lyrics=1, and concurrent requests for
    one track each went out."""

    def setUp(self):
        import lyrics
        self.lyrics = lyrics
        getattr(lyrics, "_backoff", {})["until"] = 0.0
        self.dir = tempfile.TemporaryDirectory(prefix="strata-lyrics-")
        self.addCleanup(self.dir.cleanup)
        self.song = os.path.join(self.dir.name, "Some Artist - Some Song.mp3")
        with open(self.song, "wb") as f:
            f.write(b"\0" * 64)
        self.c = {"audio_player": {"auto_lyrics": True}, "cache_dir": os.path.join(self.dir.name, "cache")}

    def test_errors_are_cached_and_back_off(self):
        calls = []

        def down(url):
            calls.append(url)
            raise OSError("429")
        st = os.stat(self.song)
        for _ in range(3):
            self.assertEqual(self.lyrics.lookup(self.song, st, self.c, requester=down)["source"], "error")
        self.assertEqual(len(calls), 1)
        getattr(self.lyrics, "_backoff", {})["until"] = 0.0      # the per-track memory alone also holds
        self.assertEqual(self.lyrics.lookup(self.song, st, self.c, requester=down)["source"], "error")
        self.assertEqual(len(calls), 1)

    def test_one_lookup_per_track_at_a_time(self):
        calls = []

        def slow(url):
            calls.append(url)
            time.sleep(0.3)
            return {"syncedLyrics": "[00:01.00] la", "plainLyrics": "la"}
        st = os.stat(self.song)
        out = []
        threads = [threading.Thread(target=lambda: out.append(self.lyrics.lookup(self.song, st, self.c, requester=slow)))
                   for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(calls), 1)
        self.assertEqual([p["source"] for p in out], ["lrclib"] * 5)
        self.assertEqual([n for n in os.listdir(os.path.join(self.c["cache_dir"], "lyrics")) if n.endswith(".tmp")], [])


class TransformCase(unittest.TestCase):
    """Runs transform.Handler.do_GET in-process against a temp drive and cache: no socket, no Caddy."""

    def setUp(self):
        import transform
        from unittest import mock
        self.tf = transform
        self.dir = tempfile.TemporaryDirectory(prefix="strata-tf-")
        self.addCleanup(self.dir.cleanup)
        self.root = os.path.join(self.dir.name, "drive")
        os.makedirs(self.root)
        self.conf = {"mounts": {"1": {"path": self.root, "prefix": "/"}},
                     "cache_dir": os.path.join(self.dir.name, "cache"), "cache_max_mb": 64}
        patcher = mock.patch.object(transform, "conf", lambda: self.conf)
        patcher.start()
        self.addCleanup(patcher.stop)

    def put(self, name, data):
        p = os.path.join(self.root, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(data)
        return p

    def get(self, path, headers=None, method="GET"):
        import email.message
        import io
        h = self.tf.Handler.__new__(self.tf.Handler)
        h.client_address, h.path, h.command = ("127.0.0.1", 50000), path, method
        h.request_version, h.requestline, h.close_connection = "HTTP/1.1", "%s %s HTTP/1.1" % (method, path), True
        msg = email.message.Message()
        for k, v in dict({"X-Strata-Mount": "1", "Host": "cdn.example"}, **(headers or {})).items():
            msg[k] = v
        h.headers, h.wfile = msg, io.BytesIO()
        h.do_GET()
        raw = h.wfile.getvalue()
        head, _, body = raw.partition(b"\r\n\r\n")
        lines = head.decode("latin-1").split("\r\n")
        hdrs = {}
        for line in lines[1:]:
            k, _, v = line.partition(":")
            hdrs[k.strip().lower()] = v.strip()
        return int(lines[0].split()[1]), hdrs, body


def _jpeg(size=(64, 48), gps=False):
    import io
    from PIL import Image
    im = Image.new("RGB", size, (200, 30, 30))
    exif = Image.Exif()
    exif[0x013B] = "Original Photographer"          # Artist
    if gps:
        exif[0x8825] = {1: "N", 2: (47.0, 22.0, 36.0), 3: "E", 4: (8.0, 32.0, 30.0)}
    buf = io.BytesIO()
    im.save(buf, "JPEG", exif=exif.tobytes())
    return buf.getvalue()


class TransformErrorTextTest(TransformCase):
    """transform-oserror-disclosure: an operating-system PermissionError (a file locked by a sync client) was sent
    to the public visitor as is, with the absolute path of the drive file in it."""

    def test_os_permission_error_is_not_echoed(self):
        from unittest import mock
        self.put("a.jpg", _jpeg())
        self.put("a.mp3", b"ID3" + b"\0" * 64)
        denied = PermissionError(13, "Permission denied", r"P:\storage\private\a.jpg")
        with mock.patch.object(self.tf, "transform", side_effect=denied):
            code, _, body = self.get("/a.jpg?w=10")
        self.assertNotIn(b"storage", body)
        self.assertNotEqual(code, 200)
        with mock.patch.object(self.tf.Handler, "audio_file", side_effect=denied):
            code, _, body = self.get("/a.mp3")
        self.assertNotIn(b"storage", body)
        self.assertEqual(code, 503)

    def test_disabled_format_still_says_so(self):
        self.put("a.jpg", _jpeg())
        self.conf["transcoding"] = dict(self.tf.TRANSCODING, client_formats=[])
        code, _, body = self.get("/a.jpg?f=webp")
        self.assertEqual((code, body), (403, b"this output format is disabled"))


if __name__ == "__main__":
    unittest.main()

"""Audio player: settings drawer, pitch/speed controls, visualizer styles/behavior, color themes,
player styles, persistence & defaults, lyrics (local tags/.lrc + admin-gated auto-fetch), and
Theriac Settings > Audio Player admin panel.

    python tests/audio_player_test.py
"""
import hashlib
import html as html_lib
import http.client
import io
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run_all as ra  # noqa: E402

CODE = ra.CODE
VENDOR = os.path.join(CODE, "vendor")
if os.path.isdir(VENDOR) and VENDOR not in sys.path:
    sys.path.insert(0, VENDOR)
sys.path.insert(0, CODE)
sys.path.insert(0, os.path.join(CODE, "transform"))

CADDY = os.environ.get("STRATA_CADDY") or shutil.which("caddy")
EDGE = os.environ.get("STRATA_BROWSER") or r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
HOST = "cdn.dev.example.com"
FAILS = []


def check(ok, label, detail=""):
    print(("PASS " if ok else "FAIL ") + label + ("" if ok or detail == "" else " - %s" % (detail,)))
    if not ok:
        FAILS.append(label)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def make_wav_bytes(seconds=2.0, rate=8000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = int(seconds * rate)
        wf.writeframes(b"\x00\x00" * frames)
    return buf.getvalue()


def make_id3_mp3_bytes(title="Night Drive", artist="Test Artist", lyrics="[00:00.50]Line one\n[00:01.20]Line two"):
    def frame(fid, data):
        return fid.encode("ascii") + struct.pack(">I", len(data)) + b"\x00\x00" + data

    def txt(s):
        return b"\x03" + s.encode("utf-8")

    uslt = b"\x03eng\x00" + lyrics.encode("utf-8")
    body = frame("TIT2", txt(title)) + frame("TPE1", txt(artist)) + frame("USLT", uslt)
    sz = len(body)
    sync = bytes([(sz >> 21) & 0x7f, (sz >> 14) & 0x7f, (sz >> 7) & 0x7f, sz & 0x7f])
    # minimal valid MPEG1 Layer3 silent frame padding so audio tag reader stops cleanly
    mp3_frame = b"\xff\xfb\x90\x00" + b"\x00" * 413
    return b"ID3\x03\x00\x00" + sync + body + mp3_frame * 4


def make_cover_png(color=(34, 197, 94)):
    from PIL import Image
    img = Image.new("RGB", (64, 64), color)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_lyrics_unit():
    import lyrics as lyr
    tmp = tempfile.mkdtemp(prefix="strata-lyr-unit-")
    try:
        wav_path = os.path.join(tmp, "Test Artist - Midnight Track.wav")
        with open(wav_path, "wb") as f:
            f.write(make_wav_bytes(1.5))
        st = os.stat(wav_path)

        called = []

        def fake_http(url):
            called.append(url)
            if "/api/get" in url:
                return {"syncedLyrics": "[00:00.20]Hello world", "plainLyrics": "Hello world", "instrumental": False}
            return []

        res_off = lyr.lookup(wav_path, st, {"audio_player": {"auto_lyrics": False}, "cache_dir": tmp}, requester=fake_http)
        check(res_off["allowed"] is False and res_off["source"] == "disabled" and len(called) == 0,
              "lyrics.lookup blocks external fetch when auto_lyrics is off", res_off)

        res_on = lyr.lookup(wav_path, st, {"audio_player": {"auto_lyrics": True}, "cache_dir": tmp}, requester=fake_http)
        check(res_on["allowed"] is True and res_on["source"] == "lrclib" and "Hello world" in (res_on["synced"] or ""),
              "lyrics.lookup fetches LRCLIB when auto_lyrics is on", res_on)
        check(len(called) == 1, "lyrics.lookup called LRCLIB once", called)

        # second call must hit cache without calling fake_http
        res_cached = lyr.lookup(wav_path, st, {"audio_player": {"auto_lyrics": True}, "cache_dir": tmp}, requester=fake_http)
        check(res_cached["source"] == "lrclib" and len(called) == 1,
              "lyrics.lookup caches result on disk", (res_cached, called))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_admin_api_and_config():
    root = tempfile.mkdtemp(prefix="strata-scratchpad-ap-")
    proc = None
    try:
        home, files = ra.make_home(root)
        port = free_port()
        tf_port = free_port()
        cfgp = os.path.join(home, "strata.json")
        cfg = json.load(open(cfgp, encoding="utf-8"))
        cfg["listen"] = "127.0.0.1:%d" % port
        cfg["feed_listen"] = "127.0.0.1:%d" % free_port()
        cfg["transform_listen"] = "127.0.0.1:%d" % tf_port
        cfg["gate_listen"] = "127.0.0.1:%d" % free_port()
        cfg["media"]["listen"] = "127.0.0.1:%d" % free_port()
        cfg["instance"]["cdn_listen"] = ":%d" % free_port()
        json.dump(cfg, open(cfgp, "w", encoding="utf-8"), indent=2)

        env = dict(os.environ, STRATA_HOME=home, PYTHONIOENCODING="utf-8")
        # init db + seed mounts/rules + employee account directly in scratchpad db
        seed_code = """
import json, time
import accounts, auth, core, rules
core.init_db()
db = core.connect()
rules.seed(db)
now = time.time()
h = auth.hash_password("correct horse battery staple 42")
pv = accounts.PRIVACY_VERSION
db.execute("INSERT OR IGNORE INTO account(user,email,password_hash,role,permissions,enabled,email_verified,privacy_version,privacy_ts,created,updated) VALUES(?,?,?,?,?,1,1,?,?,?,?)",
           ["dev", "dev@example.test", h, "root", '["*"]', pv, now, now, now])
db.execute("INSERT OR IGNORE INTO account(user,email,password_hash,role,permissions,enabled,email_verified,privacy_version,privacy_ts,created,updated) VALUES(?,?,?,?,?,1,1,?,?,?,?)",
           ["mara", "mara@example.test", h, "employee", json.dumps(["files.read", "analytics.read"]), pv, now, now, now])
db.commit()
db.close()
"""
        subprocess.run([sys.executable, "-c", seed_code], cwd=CODE, env=env, check=True)
        db = os.path.join(home, "data", "strata.db")

        base = "http://127.0.0.1:%d" % port
        proc = subprocess.Popen([sys.executable, os.path.join(CODE, "strata.py"), "--home", home], cwd=CODE, env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(80):
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
                conn.request("GET", "/login")
                conn.getresponse().read()
                conn.close()
                break
            except OSError:
                time.sleep(0.15)

        root_tok = ra.session(db, "dev")
        emp_tok = ra.session(db, "mara")

        def api(method, path, tok, body=None):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            hdrs = {"Cookie": "dev_strata_session=" + tok, "X-Strata": "1", "Origin": base}
            raw = None
            if body is not None:
                hdrs["Content-Type"] = "application/json"
                raw = json.dumps(body).encode()
            conn.request(method, path, raw, hdrs)
            resp = conn.getresponse()
            data = resp.read().decode("utf-8", "replace")
            conn.close()
            return resp.status, (json.loads(data) if data.startswith("{") else data)

        # Add a player rule so cdn.caddy includes player routes
        st_rule, r_rule = api("POST", "/api/serving/rule", root_tok,
                              {"name": "Music", "action": "player", "patterns": ["/music/*"]})
        check(st_rule == 200, "create player rule", (st_rule, r_rule))

        st, res = api("GET", "/api/settings/audio-player", root_tok)
        check(st == 200 and res.get("auto_lyrics") is False, "auto_lyrics is OFF by default", (st, res))

        st_emp, _ = api("GET", "/api/settings/audio-player", emp_tok)
        check(st_emp == 403, "employee cannot read admin audio-player settings", st_emp)

        st_emp_w, _ = api("POST", "/api/settings/audio-player", emp_tok, {"auto_lyrics": True})
        check(st_emp_w == 403, "employee cannot modify admin audio-player settings", st_emp_w)

        gen_off = open(os.path.join(home, "generated", "cdn.caddy"), encoding="utf-8").read()
        check("request_header -X-Strata-Player-Lyrics" in gen_off and "query lyrics=1" in gen_off,
              "cdn.caddy clears X-Strata-Player-Lyrics when off and routes ?lyrics=1")

        st_on, res_on = api("POST", "/api/settings/audio-player", root_tok, {"auto_lyrics": True})
        check(st_on == 200 and res_on.get("auto_lyrics") is True, "admin can enable auto_lyrics", (st_on, res_on))

        gen_on = open(os.path.join(home, "generated", "cdn.caddy"), encoding="utf-8").read()
        tconf = json.load(open(os.path.join(home, "transform", "transform.json"), encoding="utf-8"))
        check("request_header X-Strata-Player-Lyrics 1" in gen_on and tconf.get("audio_player", {}).get("auto_lyrics") is True,
              "cdn.caddy & transform.json reflect auto_lyrics=True", tconf.get("audio_player"))

        # Turn back off
        st_off2, res_off2 = api("POST", "/api/settings/audio-player", root_tok, {"auto_lyrics": False})
        check(st_off2 == 200 and res_off2.get("auto_lyrics") is False, "admin can disable auto_lyrics again", (st_off2, res_off2))

        # Check public page watermark setting in Settings > Branding
        st_br, res_br = api("GET", "/api/branding", root_tok)
        check(st_br == 200 and res_br.get("watermark") is True, "branding watermark is ON by default", (st_br, res_br))
        conn_l = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn_l.request("GET", "/login")
        login_html_on = conn_l.getresponse().read().decode("utf-8", "replace")
        conn_l.close()
        check('id="theriacWatermark"' in login_html_on and "https://github.com/Sanedish/corium" in login_html_on,
              "public /login page includes Erik Theriac watermark when enabled")

        st_br_off, res_br_off = api("POST", "/api/branding", root_tok, {"watermark": False})
        check(st_br_off == 200 and res_br_off.get("watermark") is False, "admin can disable watermark in branding", (st_br_off, res_br_off))
        gen_wm_off = open(os.path.join(home, "generated", "cdn.caddy"), encoding="utf-8").read()
        check("request_header -X-Strata-Watermark" in gen_wm_off, "cdn.caddy strips X-Strata-Watermark when disabled")
        conn_l2 = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn_l2.request("GET", "/login")
        login_html_off = conn_l2.getresponse().read().decode("utf-8", "replace")
        conn_l2.close()
        check('id="theriacWatermark"' not in login_html_off, "public /login page omits watermark when disabled")

        st_br_on, res_br_on = api("POST", "/api/branding", root_tok, {"watermark": True})
        check(st_br_on == 200 and res_br_on.get("watermark") is True, "admin can re-enable watermark in branding", (st_br_on, res_br_on))

        tc = "/api/settings/transcoding"
        st, res = api("GET", tc, root_tok)
        check(st == 200 and res["settings"]["mode"] == "off" and res["settings"]["audio_sources"] == "all"
              and res["settings"]["audio_rules"] == [] and not res["settings"]["client_formats"]
              and "aac" in res["audio"] and "ogg" in res["audio"],
              "automatic and client-selected transcoding start off with AAC/OGG outputs available", (st, res))
        check(api("POST", tc, emp_tok, {"mode": "static"})[0] == 403, "transcoding settings require media permission")
        check(api("POST", tc, root_tok, {"client_formats": ["exe"]})[0] == 400, "unsafe output type rejected")
        check(api("POST", tc, root_tok, {"per_minute": 0})[0] == 400, "invalid rate limit rejected")
        check(api("POST", tc, root_tok, {"audio_rules": [{"sources": [], "target": "mp3", "kbps": 128}]})[0] == 400,
              "empty audio rule sources rejected")
        check(api("POST", tc, root_tok, {"audio_rules": [{"sources": ["flac"], "target": "exe", "kbps": 128}]})[0] == 400,
              "unsafe audio rule output rejected")
        check(api("POST", tc, root_tok, {"audio_rules": [{"sources": ["flac"], "target": "mp3", "kbps": 123}]})[0] == 400,
              "invalid audio rule bitrate rejected")
        source_profile = {
            "audio_sources": "all",
            "audio_target": "mp3",
            "audio_kbps": 128,
            "audio_rules": [
                {"sources": ["flac", "mp3"], "target": "mp3", "kbps": 128},
                {"sources": ["wav"], "target": "opus", "kbps": 96},
            ],
        }
        st, res = api("POST", tc, root_tok, source_profile)
        check(st == 200 and all(res["settings"][key] == value for key, value in source_profile.items()),
              "transcoding accepts Compression Transcoding and per-format rules including same-format", (st, res))

        if os.path.isfile(EDGE):
            admin_profile = tempfile.mkdtemp(prefix="strata-edge-admin-")
            try:
                ui_script = os.path.join(root, "check_admin_ui.mjs")
                with open(ui_script, "w", encoding="utf-8") as f:
                    f.write(r"""
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const base = process.argv[2];
const tok = process.argv[3];
const exe = process.argv[4];
const profile = process.argv[5];

const browser = spawn(exe, ['--headless=new', '--disable-gpu', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, '--window-size=1400,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
let ws;
const errors = [];
try {
  const endpoint = await new Promise((done, reject) => {
    let stderr = '';
    const t = setTimeout(() => reject(new Error('edge start timeout')), 15000);
    browser.stderr.on('data', d => {
      stderr += d;
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(t); done(m[1]); }
    });
  });
  const h = new URL(endpoint).host;
  const tabs = await (await fetch('http://' + h + '/json')).json();
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, rej) => { ws.onopen = done; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) { clearTimeout(p.t); pending.delete(msg.id); msg.error ? p.rej(msg.error) : p.res(msg.result); }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    }
  };
  const call = (m, p = {}) => new Promise((res, rej) => {
    const next = ++id;
    const t = setTimeout(() => { pending.delete(next); rej(new Error(m + ' timeout')); }, 15000);
    pending.set(next, { res, rej, t });
    ws.send(JSON.stringify({ id: next, method: m, params: p }));
  });
  const ev = async (expr) => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Network.setCookie', { name: 'dev_strata_session', value: tok, url: base });
  await call('Page.navigate', { url: base });
  for (let i = 0; i < 60; i++) {
    if (await ev('typeof D !== "undefined" && !!D.me')) break;
    await sleep(100);
  }
  await ev('ACT.setTab("audio-player")');
  for (let i = 0; i < 40; i++) {
    if (await ev(`!!document.querySelector('[data-change="apAutoLyrics"]')`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.querySelector('[data-change="apAutoLyrics"]').checked`), false, 'Admin toggle starts unchecked');
  assert.equal(await ev(`document.querySelector('.settings').innerText.includes('Allow automatic lyrics fetching')`), true);
  await ev(`document.querySelector('[data-change="apAutoLyrics"]').click()`);
  for (let i = 0; i < 40; i++) {
    if (await ev('!!D.audioPlayer && D.audioPlayer.auto_lyrics === true')) break;
    await sleep(100);
  }
  assert.equal(await ev('D.audioPlayer.auto_lyrics'), true, 'Admin UI toggle persists auto_lyrics=true');
  await ev('ACT.setTab("media")');
  for (let i = 0; i < 40; i++) {
    if (await ev('!!document.getElementById("tc_mode")')) break;
    await sleep(100);
  }
  assert.equal(await ev('document.getElementById("tc_mode").value'), 'off');
  assert.equal(await ev('document.getElementById("tc_compression").checked'), true);
  assert.equal(await ev('document.getElementById("tc_default_profile").classList.contains("tc-hidden")'), false);
  assert.equal(await ev('document.querySelectorAll("#tc_rules_list .tc-rule").length'), 2);
  await ev(`document.getElementById('tc_compression').click();`);
  assert.equal(await ev('document.getElementById("tc_default_profile").classList.contains("tc-hidden")'), true);
  await ev(`document.getElementById('tc_compression').click();`);
  assert.equal(await ev('document.getElementById("tc_default_profile").classList.contains("tc-hidden")'), false);
  await ev(`document.querySelector('[data-act="transcodingRuleAdd"]').click();`);
  assert.equal(await ev('document.querySelectorAll("#tc_rules_list .tc-rule").length'), 3);
  await ev(`document.querySelectorAll('#tc_rules_list .tc-rule')[2].querySelector('[data-act="transcodingRuleDel"]').click();`);
  assert.equal(await ev('document.querySelectorAll("#tc_rules_list .tc-rule").length'), 2);
  await ev(`document.querySelector('[data-act="transcodingFormatsGroup"][data-arg="audio:all"]').click();`);
  assert.equal(await ev('document.querySelector("input[name=tc_format][value=aac]").checked && document.querySelector("input[name=tc_format][value=ogg]").checked'), true);
  await ev(`document.querySelector('[data-act="transcodingFormatsGroup"][data-arg="audio:none"]').click();`);
  assert.equal(await ev('document.querySelectorAll("input[name=tc_format][data-group=audio]:checked").length'), 0);
  await ev(`document.querySelector('input[name=tc_format][value=mp3]').click();
    document.querySelector('input[name=tc_format][value=aac]').click();
    document.querySelector('input[name=tc_format][value=ogg]').click();
    document.getElementById('tc_client').value = '2';
    document.querySelector('[data-act=transcodingSave]').click();`);
  for (let i = 0; i < 40; i++) {
    if (await ev('D.transcoding.settings.client_formats.includes("mp3")')) break;
    await sleep(100);
  }
  assert.equal(await ev('D.transcoding.settings.per_minute'), 2);
  assert.equal(await ev('D.transcoding.settings.client_formats.join()'), 'mp3,aac,ogg');
  assert.equal(await ev('D.transcoding.settings.audio_sources'), 'all');
  assert.equal(await ev('D.transcoding.settings.audio_kbps'), 128);
  assert.equal(await ev('D.transcoding.settings.audio_rules.length'), 2);
  assert.equal(errors.length, 0, 'Admin UI JS errors: ' + JSON.stringify(errors));
  console.log('ADMIN_UI_OK');
} finally {
  if (ws) ws.close();
  browser.kill();
  await new Promise(r => browser.exitCode !== null ? r() : browser.once('exit', r));
}
""")
                ui_res = subprocess.run(["node", ui_script, base, root_tok, EDGE, admin_profile],
                                        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=45)
                check(ui_res.returncode == 0 and "ADMIN_UI_OK" in ui_res.stdout,
                      "admin Settings > Audio Player UI toggle", (ui_res.stdout + ui_res.stderr)[-800:])
            finally:
                shutil.rmtree(admin_profile, ignore_errors=True)
    finally:
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(root, ignore_errors=True)


def test_real_caddy_and_browser():
    if not CADDY:
        print("skipped real Caddy + browser player test: no caddy binary")
        return
    root = tempfile.mkdtemp(prefix="strata-scratchpad-caddy-")
    caddy_proc = None
    tf_proc = None
    browser = None
    profile = tempfile.mkdtemp(prefix="strata-edge-ap-")
    try:
        home, files = ra.make_home(root)
        cdn_port = free_port()
        tf_port = free_port()
        cfgp = os.path.join(home, "strata.json")
        cfg = json.load(open(cfgp, encoding="utf-8"))
        cfg["instance"]["cdn_listen"] = ":%d" % cdn_port
        cfg["transform_listen"] = "127.0.0.1:%d" % tf_port
        cfg["caddy_exe"] = CADDY
        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        if ffmpeg and ffprobe:
            cfg["media"] = {"transcoding": {"mode": "on-demand", "audio_kbps": 128,
                                            "client_formats": ["mp3", "opus", "aac", "ogg", "png"],
                                            "per_minute": 16, "global_per_minute": 32},
                            "tools": {"ffmpeg": ffmpeg, "ffprobe": ffprobe}}
        json.dump(cfg, open(cfgp, "w", encoding="utf-8"), indent=2)

        music_dir = os.path.join(files, "music")
        os.makedirs(music_dir, exist_ok=True)
        with open(os.path.join(music_dir, "Artist - Song.wav"), "wb") as f:
            f.write(make_wav_bytes(3.0))
        with open(os.path.join(music_dir, "Artist - Song.lrc"), "w", encoding="utf-8") as f:
            f.write("[00:00.20]First synced line\n[00:01.00]Second synced line\n[00:02.00]Third synced line\n")
        with open(os.path.join(music_dir, "notes.txt"), "w", encoding="utf-8") as f:
            f.write("Unrelated folder note that must not leak into lyrics cfg")
        with open(os.path.join(music_dir, "cover.png"), "wb") as f:
            f.write(make_cover_png((45, 212, 191)))
        with open(os.path.join(music_dir, "TagTrack.mp3"), "wb") as f:
            f.write(make_id3_mp3_bytes())
        with open(os.path.join(music_dir, "O'Brien & Co - Live [2026].wav"), "wb") as f:
            f.write(make_wav_bytes(0.5))
        with open(os.path.join(music_dir, "clip.mp4"), "wb") as f:
            f.write(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isommdatdata")
        if ffmpeg and ffprobe:
            for name, fmt in (("Buffer.wav", "pcm_s16le"), ("Convert.flac", "flac"), ("Static.flac", "flac")):
                subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
                                "-t", "65", "-c:a", fmt, os.path.join(music_dir, name)], check=True)
            for name, fmt, kbps in (("ConvertHigh.mp3", "libmp3lame", "320k"), ("StaticHigh.mp3", "libmp3lame", "320k"),
                                    ("ConvertLow.mp3", "libmp3lame", "96k"), ("Convert.m4a", "aac", "320k"),
                                    ("Convert.aac", "aac", "320k"), ("Convert.opus", "libopus", "320k"),
                                    ("Convert.ogg", "libvorbis", "320k")):
                subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
                                "-t", "8", "-ac", "2", "-c:a", fmt, "-b:a", kbps, os.path.join(music_dir, name)], check=True)

        env = dict(os.environ, STRATA_HOME=home, PYTHONIOENCODING="utf-8")
        seed = """
import accounts, core, rules
core.init_db(); db = core.connect(); rules.seed(db); db.commit(); db.close()
accounts.has = lambda *a, **k: True
rules.save_rule("dev", {"name": "Music Player", "action": "player", "patterns": ["/music/*"]})
rules.write_transform_config(core.mounts(refresh=True))
"""
        subprocess.run([sys.executable, "-c", seed], cwd=CODE, env=env, check=True)

        # Start real Transform
        tf_proc = subprocess.Popen([sys.executable, os.path.join(CODE, "transform", "transform.py"), "--home", home],
                                   cwd=CODE, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(40):
            try:
                s = socket.create_connection(("127.0.0.1", tf_port), timeout=0.5)
                s.close()
                break
            except OSError:
                time.sleep(0.1)

        # Start real Caddy
        caddy_main = os.path.join(home, "Caddyfile.run")
        with open(caddy_main, "w", encoding="utf-8") as f:
            f.write("{\n\tadmin off\n}\nimport %s\n" % os.path.join(home, "generated", "cdn.caddy").replace("\\", "/"))
        caddy_proc = subprocess.Popen([CADDY, "run", "--config", caddy_main, "--adapter", "caddyfile"],
                                      cwd=CODE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(40):
            try:
                s = socket.create_connection(("127.0.0.1", cdn_port), timeout=0.5)
                s.close()
                break
            except OSError:
                time.sleep(0.1)

        # HTTP checks through real Caddy
        conn = http.client.HTTPConnection("127.0.0.1", cdn_port, timeout=5)
        conn.request("GET", "/music/Artist%20-%20Song.wav", headers={
            "Host": HOST, "Sec-Fetch-Dest": "document", "Accept": "text/html"
        })
        resp = conn.getresponse()
        html = resp.read().decode("utf-8", "replace")
        check(resp.status == 200 and 'id="settingsBtn"' in html and 'id="settingsDrawer"' in html,
              "real Caddy templates render player.html", resp.status)
        check('id="theriacWatermark"' in html and "https://github.com/Sanedish/corium" in html
              and "Public page watermark" in html,
              "real Caddy player.html renders Erik Theriac watermark with GitHub link & disable instructions")

        m_cfg = None
        marker = '<script id="cfg" type="application/json">'
        if marker in html:
            raw_cfg = html.split(marker, 1)[1].split("</script>", 1)[0]
            m_cfg = json.loads(raw_cfg)
        check(isinstance(m_cfg, dict) and m_cfg.get("autoLyrics") is False, "rendered cfg has autoLyrics=false", m_cfg)
        check(m_cfg and m_cfg.get("lyrics") == ["Artist - Song.lrc"],
              "rendered cfg lists only matching sidecar lyric file", m_cfg)

        conn.request("GET", "/music/Artist%20-%20Song.wav?lyrics=1", headers={"Host": HOST})
        lyr_resp = conn.getresponse()
        lyr_json = json.loads(lyr_resp.read().decode("utf-8", "replace"))
        check(lyr_resp.status == 200 and lyr_json.get("allowed") is False and lyr_json.get("source") == "disabled",
              "?lyrics=1 returns allowed=false when auto_lyrics is off", lyr_json)

        # yt-dlp compatibility: default yt-dlp requests send a Chrome UA, Accept: text/html,..., and no Sec-Fetch-Dest
        yt_hdrs = {
            "Host": HOST,
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        conn.request("GET", "/music/Artist%20-%20Song.wav", headers=yt_hdrs)
        y_resp = conn.getresponse()
        y_html = y_resp.read().decode("utf-8", "replace")
        check(y_resp.status == 200 and "text/html" in (y_resp.getheader("Content-Type") or ""),
              "yt-dlp GET receives 200 HTML player page", y_resp.status)

        m_title = re.search(r"<title>(.*?)</title>", y_html)
        m_src = re.search(r'<source\s+src="([^"]+)"(?:\s+type="([^"]+)")?', y_html)
        m_og_audio = re.search(r'<meta\s+property="og:audio"\s+content="([^"]+)"', y_html)
        m_og_img = re.search(r'<meta\s+property="og:image"\s+content="([^"]+)"', y_html)
        m_ld = re.search(r'<script\s+type="application/ld\+json">(.*?)</script>', y_html, re.S)
        ld = json.loads(m_ld.group(1)) if m_ld else {}
        src_url = html_lib.unescape(m_src.group(1)) if m_src else ""
        card_url = html_lib.unescape(m_og_img.group(1)) if m_og_img else ""
        check(m_title and "Song \u2013 Artist" in html_lib.unescape(m_title.group(1)),
              "yt-dlp page <title> includes parsed song and artist", m_title.group(1) if m_title else None)
        check(src_url == "/music/Artist%20-%20Song.wav?raw=1" and m_src.group(2) == "audio/wav",
              "yt-dlp HTML5 <source> points at ?raw=1 with audio/wav MIME", (src_url, m_src.group(2) if m_src else None))
        check(m_og_audio and html_lib.unescape(m_og_audio.group(1)) == src_url,
              "yt-dlp OpenGraph og:audio matches ?raw=1", m_og_audio.group(1) if m_og_audio else None)
        check(card_url == "/music/Artist%20-%20Song.wav?card=1",
              "yt-dlp OpenGraph og:image points at ?card=1", card_url)
        check(ld.get("@type") == "AudioObject" and ld.get("name") == "Song"
              and ld.get("contentUrl") == src_url and ld.get("encodingFormat") == "audio/wav"
              and ld.get("thumbnailUrl") == card_url
              and (ld.get("byArtist") or {}).get("name") == "Artist",
              "yt-dlp JSON-LD AudioObject exposes track, media URL, and artist", ld)

        conn.request("HEAD", "/music/Artist%20-%20Song.wav", headers=yt_hdrs)
        h_resp = conn.getresponse()
        h_resp.read()
        check(h_resp.status == 200, "yt-dlp HEAD on audio player URL succeeds", h_resp.status)

        conn.request("GET", src_url, headers={"Host": HOST, "User-Agent": yt_hdrs["User-Agent"]})
        raw_resp = conn.getresponse()
        raw_bytes = raw_resp.read()
        check(raw_resp.status == 200 and (raw_resp.getheader("Content-Type") or "").startswith("audio/")
              and raw_resp.getheader("Accept-Ranges") == "bytes" and raw_bytes.startswith(b"RIFF"),
              "yt-dlp extracted ?raw=1 URL serves valid rangeable audio",
              (raw_resp.status, raw_resp.getheader("Content-Type"), raw_resp.getheader("Accept-Ranges")))

        conn.request("GET", src_url, headers={"Host": HOST, "Range": "bytes=0-31"})
        rng_resp = conn.getresponse()
        rng_bytes = rng_resp.read()
        check(rng_resp.status == 206 and len(rng_bytes) == 32 and rng_bytes.startswith(b"RIFF"),
              "yt-dlp ?raw=1 URL serves 206 Partial Content byte ranges", (rng_resp.status, len(rng_bytes)))

        conn.request("GET", card_url, headers={"Host": HOST, "User-Agent": yt_hdrs["User-Agent"]})
        card_resp = conn.getresponse()
        card_bytes = card_resp.read()
        check(card_resp.status == 200 and (card_resp.getheader("Content-Type") or "").startswith("image/")
              and len(card_bytes) > 100,
              "yt-dlp extracted ?card=1 URL serves thumbnail image",
              (card_resp.status, card_resp.getheader("Content-Type"), len(card_bytes)))

        conn.request("GET", "/music/TagTrack.mp3", headers=yt_hdrs)
        mp3_resp = conn.getresponse()
        mp3_html = mp3_resp.read().decode("utf-8", "replace")
        mp3_ld_m = re.search(r'<script\s+type="application/ld\+json">(.*?)</script>', mp3_html, re.S)
        mp3_ld = json.loads(mp3_ld_m.group(1)) if mp3_ld_m else {}
        check(mp3_resp.status == 200 and '<source src="/music/TagTrack.mp3?raw=1" type="audio/mpeg">' in mp3_html
              and mp3_ld.get("name") == "TagTrack" and "byArtist" not in mp3_ld,
              "yt-dlp MP3 page renders audio/mpeg <source> and title-only JSON-LD", mp3_ld)

        sp_path = "/music/O%27Brien%20%26%20Co%20-%20Live%20%5B2026%5D.wav"
        conn.request("GET", sp_path, headers=yt_hdrs)
        sp_resp = conn.getresponse()
        sp_html = sp_resp.read().decode("utf-8", "replace")
        sp_src_m = re.search(r'<source\s+src="([^"]+)"', sp_html)
        sp_ld_m = re.search(r'<script\s+type="application/ld\+json">(.*?)</script>', sp_html, re.S)
        sp_ld = json.loads(sp_ld_m.group(1)) if sp_ld_m else {}
        sp_src = html_lib.unescape(sp_src_m.group(1)) if sp_src_m else ""
        check(sp_resp.status == 200 and sp_src.startswith("/music/") and sp_src.endswith("?raw=1")
              and sp_ld.get("name") == "Live [2026]" and (sp_ld.get("byArtist") or {}).get("name") == "O'Brien & Co",
              "yt-dlp special characters escape cleanly in HTML and JSON-LD", (sp_src, sp_ld))
        if sp_src:
            conn.request("GET", sp_src, headers={"Host": HOST})
            sp_raw = conn.getresponse()
            sp_raw_bytes = sp_raw.read()
            check(sp_raw.status == 200 and sp_raw_bytes.startswith(b"RIFF"),
                  "yt-dlp extracted special-character ?raw=1 URL resolves back to audio", sp_raw.status)

        conn.request("GET", "/music/clip.mp4", headers=yt_hdrs)
        mp4_resp = conn.getresponse()
        mp4_bytes = mp4_resp.read()
        check(mp4_resp.status == 200 and "text/html" not in (mp4_resp.getheader("Content-Type") or "")
              and b"ftypmp42" in mp4_bytes,
              "yt-dlp direct .mp4 under /music/* bypasses player and serves raw video",
              (mp4_resp.status, mp4_resp.getheader("Content-Type")))
        if ffmpeg and ffprobe:
            def request(path, headers=None):
                conn.request("GET", "/music/" + path, headers={"Host": HOST, **(headers or {})})
                response = conn.getresponse()
                return response.status, dict(response.getheaders()), response.read()

            status, headers, data = request("Buffer.wav?raw=1", {"Range": "bytes=0-"})
            check(status == 206 and len(data) == 2 << 20 and headers.get("Content-Range", "").startswith("bytes 0-2097151/"),
                  "default open-ended audio range is bounded", (status, len(data), headers.get("Content-Range")))
            status, _, full = request("Buffer.wav?full&nocompress", {"Range": "bytes=0-"})
            check(status == 206 and len(full) == os.stat(os.path.join(music_dir, "Buffer.wav")).st_size,
                  "?full honors the complete requested range", (status, len(full)))
            status, headers, manifest = request("Buffer.wav?stream=1")
            check(status == 200 and headers.get("Content-Type") == "application/json",
                  "stream manifest is available", (status, manifest[:200]))
            if status == 200:
                segments = json.loads(manifest)["segments"]
                status, _, first = request("Buffer.wav" + segments[0][1])
                check(len(segments) >= 10 and status == 200 and len(first) < 120000,
                      "65-second audio is served as small independent fragments", (len(segments), status, len(first)))
            status, headers, data = request("Convert.flac")
            check(status == 200 and headers.get("Content-Type") == "audio/mpeg" and 980000 < len(data) < 1100000,
                  "on-demand FLAC profile serves MP3 at 128 kbps", (status, headers.get("Content-Type"), len(data)))
            status_ai, headers_ai, body_ai = request("Convert.flac?audioinfo=1")
            info_ai = json.loads(body_ai.decode("utf-8", "replace")) if status_ai == 200 else {}
            check(status_ai == 200 and (info_ai.get("source") or {}).get("format") == "flac"
                  and (info_ai.get("source") or {}).get("kbps", 0) > 100
                  and (info_ai.get("transcode") or {}).get("active") is True
                  and (info_ai.get("transcode") or {}).get("format") == "mp3"
                  and (info_ai.get("transcode") or {}).get("actual_kbps", 0) > 90,
                  "?audioinfo=1 returns actual source and transcoded bitrates", (status_ai, info_ai))
            status_tr, headers_tr, _ = request("Convert.flac?transco=opus")
            check(status_tr == 302 and headers_tr.get("Location") == "/music/Convert.flac?f=opus",
                  "tampered ?transco=opus redirects 302 to ?f=opus", (status_tr, headers_tr.get("Location")))
            status_dl_tc, headers_dl_tc, data_dl_tc = request("Convert.flac?f=mp3&q=128&dl=1")
            check(status_dl_tc == 200 and headers_dl_tc.get("Content-Type") == "audio/mpeg"
                  and 'filename="Convert.mp3"' in (headers_dl_tc.get("Content-Disposition") or "")
                  and 980000 < len(data_dl_tc) < 1100000,
                  "transcoded download link serves MP3 attachment with .mp3 filename",
                  (status_dl_tc, headers_dl_tc.get("Content-Type"), headers_dl_tc.get("Content-Disposition")))
            status_dl_orig, headers_dl_orig, data_dl_orig = request("Convert.flac?dl=1&nocompress=1")
            check(status_dl_orig == 200 and data_dl_orig.startswith(b"fLaC")
                  and 'filename="Convert.flac"' in (headers_dl_orig.get("Content-Disposition") or ""),
                  "original download link serves native FLAC attachment with .flac filename",
                  (status_dl_orig, data_dl_orig[:4], headers_dl_orig.get("Content-Disposition")))
            for source in ("ConvertHigh.mp3", "Convert.m4a", "Convert.aac", "Convert.opus", "Convert.ogg"):
                status, headers, data = request(source)
                check(status == 200 and headers.get("Content-Type") == "audio/mpeg" and 120000 < len(data) < 140000,
                      "default profile converts %s to MP3 at 128 kbps" % source,
                      (status, headers.get("Content-Type"), len(data)))
            with open(os.path.join(music_dir, "ConvertLow.mp3"), "rb") as f:
                low_orig = f.read()
            status, headers, data = request("ConvertLow.mp3")
            check(status == 200 and headers.get("Content-Type") == "audio/mpeg" and data == low_orig,
                  "same-format lower bitrate MP3 passes through without inflation",
                  (status, headers.get("Content-Type"), len(data), len(low_orig)))
            status, headers, data = request("ConvertHigh.mp3?f=mp3&q=96")
            check(status == 200 and headers.get("Content-Type") == "audio/mpeg" and 90000 < len(data) < 105000,
                  "client can request a different bitrate in the source format", (status, headers.get("Content-Type"), len(data)))
            status, headers, data = request("Convert.m4a?f=opus&q=96")
            check(status == 200 and headers.get("Content-Type") == "audio/ogg" and data.startswith(b"OggS"),
                  "client can choose another permitted output format", (status, headers.get("Content-Type"), data[:8]))
            status, headers, data = request("Convert.flac?f=aac&q=128")
            check(status == 200 and headers.get("Content-Type") == "audio/aac" and len(data) > 100000,
                  "client can request AAC output format", (status, headers.get("Content-Type"), len(data)))
            status, headers, data = request("Convert.flac?f=ogg&q=128")
            check(status == 200 and headers.get("Content-Type") == "audio/ogg" and data.startswith(b"OggS"),
                  "client can request OGG output format", (status, headers.get("Content-Type"), data[:8]))
            status, _, data = request("Convert.flac?f=mp3&nocompress", {"Accept-Encoding": "gzip, zstd"})
            check(status == 200 and data.startswith(b"fLaC"), "?nocompress returns native audio", (status, data[:8]))
            check(request("Convert.flac?f=m4a")[0] == 403, "client output allowlist is enforced")
            check(request("Buffer.wav?raw=1&tags=1")[0] == 400, "metadata cannot download the full audio file")
            status, _, data = request("Buffer.wav?raw=1&tags=1", {"Range": "bytes=0-262143"})
            check(status == 206 and len(data) == 262144, "metadata reads only the requested bytes", (status, len(data)))
            status, headers, data = request("cover.png?f=png&q=medium&w=64&h=32")
            from PIL import Image
            check(status == 200 and headers.get("Content-Type") == "image/png" and Image.open(io.BytesIO(data)).size == (32, 32),
                  "client image format and bounded resize", (status, headers.get("Content-Type")))
            tf_config = os.path.join(home, "transform", "transform.json")
            with open(tf_config, encoding="utf-8") as f:
                config = json.load(f)
            config["transcoding"]["audio_sources"] = []
            config["transcoding"]["audio_rules"] = [
                {"sources": ["flac", "mp3"], "target": "mp3", "kbps": 128},
                {"sources": ["wav"], "target": "opus", "kbps": 96},
            ]
            with open(tf_config + ".tmp", "w", encoding="utf-8") as f:
                json.dump(config, f)
            os.replace(tf_config + ".tmp", tf_config)
            time.sleep(0.05)
            status, headers, data = request("Artist%20-%20Song.wav")
            check(status == 200 and headers.get("Content-Type") == "audio/ogg" and data.startswith(b"OggS"),
                  "per-format rule converts WAV to Opus", (status, headers.get("Content-Type"), data[:8]))
            with open(os.path.join(music_dir, "Convert.m4a"), "rb") as f:
                m4a_orig = f.read()
            status, _, data = request("Convert.m4a")
            check(status == 200 and data == m4a_orig,
                  "unmatched format serves original when Compression Transcoding is off", (status, len(data), len(m4a_orig)))
            config["transcoding"]["audio_sources"] = "all"
            config["transcoding"]["audio_rules"] = []
            config["transcoding"]["mode"] = "static"
            with open(tf_config + ".tmp", "w", encoding="utf-8") as f:
                json.dump(config, f)
            os.replace(tf_config + ".tmp", tf_config)
            cutoff = time.monotonic() + 28
            while time.monotonic() < cutoff:
                status, headers, _ = request("Static.flac")
                mp3_status, _, mp3_data = request("StaticHigh.mp3")
                if (status == 200 and headers.get("Content-Type") == "audio/mpeg"
                        and mp3_status == 200 and 120000 < len(mp3_data) < 140000):
                    break
                time.sleep(0.5)
            check(status == 200 and headers.get("Content-Type") == "audio/mpeg" and mp3_status == 200
                  and 120000 < len(mp3_data) < 140000,
                  "static mode prepares FLAC and recompressed MP3 variants", (status, mp3_status, len(mp3_data)))
        conn.close()

        # Browser verification via headless Edge (if available)
        if os.path.isfile(EDGE):
            node_script = os.path.join(root, "check_player.mjs")
            with open(node_script, "w", encoding="utf-8") as f:
                f.write(r"""
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const url = process.argv[2];
const mp3Url = process.argv[3];
const hostHdr = process.argv[4];
const exe = process.argv[5];
const profile = process.argv[6];

const browser = spawn(exe, ['--headless=new', '--disable-gpu', '--remote-debugging-port=0',
  '--host-resolver-rules=MAP ' + hostHdr + ' 127.0.0.1',
  '--user-data-dir=' + profile, '--window-size=1400,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

let ws;
const errors = [];
try {
  const endpoint = await new Promise((done, reject) => {
    let stderr = '';
    const t = setTimeout(() => reject(new Error('edge start timeout')), 15000);
    browser.stderr.on('data', d => {
      stderr += d;
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(t); done(m[1]); }
    });
  });
  const h = new URL(endpoint).host;
  const tabs = await (await fetch('http://' + h + '/json')).json();
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, rej) => { ws.onopen = done; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) { clearTimeout(p.t); pending.delete(msg.id); msg.error ? p.rej(msg.error) : p.res(msg.result); }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    }
  };
  const call = (m, p = {}) => new Promise((res, rej) => {
    const next = ++id;
    const t = setTimeout(() => { pending.delete(next); rej(new Error(m + ' timeout')); }, 15000);
    pending.set(next, { res, rej, t });
    ws.send(JSON.stringify({ id: next, method: m, params: p }));
  });
  const ev = async (expr) => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Page.navigate', { url });
  for (let i = 0; i < 60; i++) {
    if (await ev('!!document.getElementById("settingsBtn") && document.getElementById("artImg").classList.contains("on")')) break;
    await sleep(100);
  }
  assert(await ev('!!document.getElementById("settingsBtn")'), 'settings cog missing');
  assert.equal(await ev('document.body.classList.contains("has-lyrics")'), false, 'lyrics must be off by default');
  assert.equal(await ev('document.getElementById("chkPulse").checked'), false, 'album pulse must be off by default');
  assert.equal(await ev('document.getElementById("rngBass").value'), '1.45', 'default bass boost raised to 1.45 for pronounced bass hits');
  assert.equal(await ev('!!document.getElementById("theriacWatermark")'), true, 'Theriac Erik watermark present on player page');
  for (let i = 0; i < 40; i++) {
    if (await ev('document.getElementById("fmt").textContent.includes("kbps") && (document.getElementById("favicon")?.href || "").startsWith("data:image/")')) break;
    await sleep(100);
  }
  const dlInfo = await ev(`(() => ({
    search: location.search,
    fmtTag: document.getElementById("fmt").tagName,
    fmtText: document.getElementById("fmt").textContent,
    fmtHref: document.getElementById("fmt").getAttribute("href"),
    tcHidden: document.getElementById("dlTransco").hidden,
    tcText: document.getElementById("dlTransco").textContent,
    tcHref: document.getElementById("dlTransco").getAttribute("href"),
    tcDl: document.getElementById("dlTransco").getAttribute("download"),
    favHref: document.getElementById("favicon")?.href || ""
  }))()`);
  assert(dlInfo.fmtTag === 'A' && dlInfo.fmtText.includes('WAV') && dlInfo.fmtText.includes('kbps') && dlInfo.fmtHref.endsWith('?dl=1&nocompress=1'),
    'original format label is clickable download link with actual bitrate: ' + JSON.stringify(dlInfo));
  assert(dlInfo.favHref.startsWith('data:image/'), 'album cover squared and compressed into favicon data URI: ' + dlInfo.favHref.slice(0, 40));
  if (process.argv[7] === 'segments') {
    assert.equal(dlInfo.search, '?transco=mp3', 'auto-appends ?transco=mp3 in browser URL: ' + dlInfo.search);
    assert(!dlInfo.tcHidden && dlInfo.tcText.includes('MP3') && dlInfo.tcText.includes('128 kbps') && dlInfo.tcHref.endsWith('?f=mp3&q=128&dl=1') && dlInfo.tcDl === 'Artist - Song.mp3',
      'second download link shows active transcoding and bitrate: ' + JSON.stringify(dlInfo));
  }
  assert.equal(await ev('getComputedStyle(document.getElementById("speedTrigger")).display !== "none"'), true, 'speed pill visible by default');

  // Verify transport layout: volume on left, play centered, wide seek bar below
  const geo = await ev(`(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, width: b.width, height: b.height }; };
    return { vol: r(document.querySelector(".vol-wrap")), play: r(document.getElementById("play")),
             loop: r(document.getElementById("loop")), seek: r(document.getElementById("seek")),
             mute: r(document.getElementById("mute")) };
  })()`);
  assert(geo.vol.right < geo.play.left && geo.play.right < geo.loop.left, 'volume left, play center, loop right');
  assert(geo.seek.width > 300 && geo.seek.top > geo.play.top, 'seek bar is wide and below top transport row');
  assert(geo.mute.width >= 18 && geo.mute.height >= 18, 'mute button retains crisp dimensions');

  // Open drawer via cog icon
  await ev('document.getElementById("settingsBtn").click()');
  assert.equal(await ev('document.getElementById("settingsDrawer").classList.contains("open")'), true, 'drawer opens');

  // Verify 3-band EQ presets and sliders
  await ev(`document.querySelector('#eqPresetSeg [data-eq="bass"]').click()`);
  assert.equal(await ev('document.getElementById("rngEqLow").value'), '5', 'bass EQ preset sets low band +5 dB');
  assert.equal(await ev('document.getElementById("valEqLow").textContent'), '+5.0 dB');
  await ev('document.getElementById("resetEqBtn").click()');
  assert.equal(await ev('document.getElementById("rngEqLow").value'), '0', 'resetEqBtn restores flat EQ');

  // Trigger audio graph creation (connects BiquadFilterNodes) via play()
  await ev('document.getElementById("play").click()');
  await ev('document.getElementById("mute").click()');
  assert.equal(await ev('document.body.classList.contains("muted")'), true, 'mute state toggles cleanly');

  // Step -1st semitone and check speed/pitch sync
  await ev(`document.querySelector('#settingsDrawer [data-st="-1"]').click()`);
  const spAfter = await ev('({ rate: document.getElementById("audio").playbackRate, pill: document.getElementById("speedTrigger").textContent })');
  assert(Math.abs(spAfter.rate - Math.pow(2, -1/12)) < 0.002, 'playbackRate should shift by -1st');
  assert.equal(spAfter.pill, '0.94x', 'speedTrigger stays compressed as <>x: ' + spAfter.pill);

  // Toggle Preserve pitch ON
  await ev('document.querySelector("#settingsDrawer .sp-pitch").click()');
  assert.equal(await ev('document.getElementById("audio").preservesPitch'), true, 'preservesPitch toggled on');

  // Test Follow Album theme extracts teal/cyan accent from cover.png
  await ev(`document.querySelector('#themeGrid [data-theme="album"]').click()`);
  const acc = await ev('getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()');
  assert(acc !== '#d71921', 'Follow Album should derive accent from cover.png, got ' + acc);

  // Test Visualizer style & Player style (removed modes stay absent; canvas height tracks CSS height)
  assert.equal(await ev(`!!document.querySelector('#vizStyleSeg [data-viz="radial"]')`), false, 'radial visualizer option removed');
  assert.equal(await ev(`!!document.querySelector('#playerStyleSeg [data-pstyle="card"], #playerStyleSeg [data-pstyle="compact"]')`), false, 'card and compact styles removed');
  await ev('(() => { const r = document.getElementById("rngVizH"); r.value = "32"; r.dispatchEvent(new Event("input")); })()');
  await sleep(100);
  const tallH = await ev('document.getElementById("viz").clientHeight');
  await ev('(() => { const r = document.getElementById("rngVizH"); r.value = "16"; r.dispatchEvent(new Event("input")); })()');
  await ev(`document.querySelector('#vizStyleSeg [data-viz="line"]').click()`);
  assert.equal(await ev('document.body.getAttribute("data-viz")'), 'line');
  await sleep(100);
  const lineDims = await ev('(() => { const c = document.getElementById("viz"); return { ch: c.clientHeight, h: c.height, dpr: Math.min(2, window.devicePixelRatio || 1) }; })()');
  assert(lineDims.ch < tallH && Math.abs(lineDims.h - Math.round(lineDims.ch * lineDims.dpr)) <= 2, 'canvas buffer height tracks CSS height when resizing/switching styles');
  await ev(`document.querySelector('#playerStyleSeg [data-pstyle="CD"]').click()`);
  assert.equal(await ev('document.body.getAttribute("data-style")'), 'CD');

  // Toggle Hide playback controls
  await ev('document.getElementById("chkPlayback").click()');
  assert.equal(await ev('getComputedStyle(document.getElementById("speedTrigger")).display'), 'none', 'hide playback controls');

  // Toggle Show lyrics ON via icon-only mic button inside .controls -> loads Artist - Song.lrc without moving centered .deck
  const btnMeta = await ev('(() => { const lb = document.getElementById("lyricsBtn"), lp = document.getElementById("loop"); return { inCtl: !!lb.closest(".controls"), text: lb.textContent.trim(), lw: Math.round(lb.getBoundingClientRect().width), rw: Math.round(lp.getBoundingClientRect().width) }; })()');
  assert.equal(btnMeta.inCtl, true, 'lyricsBtn sits inside media controls');
  assert.equal(btnMeta.text, '', 'lyricsBtn has no text');
  assert(Math.abs(btnMeta.lw - btnMeta.rw) <= 1, 'lyricsBtn matches loop button dimensions: ' + JSON.stringify(btnMeta));

  const deckBefore = await ev('(() => { const r = document.querySelector(".deck").getBoundingClientRect(); return { left: r.left, width: r.width }; })()');
  await ev('document.getElementById("lyricsBtn").click()');
  for (let i = 0; i < 40; i++) {
    if (await ev('document.querySelectorAll("#lyrBody .lyr-line").length === 3')) break;
    await sleep(100);
  }
  assert.equal(await ev('document.getElementById("lyricsBtn").getAttribute("aria-pressed")'), 'true');
  assert.equal(await ev('document.getElementById("chkLyrics").checked'), true);
  const lbStyle = await ev('(() => { const lb = document.getElementById("lyricsBtn"); return { bg: getComputedStyle(lb).backgroundColor, capFill: getComputedStyle(lb.querySelector(".lyr-shape")).fill, dotDisp: getComputedStyle(lb, "::after").display }; })()');
  assert(lbStyle.bg !== 'rgba(0, 0, 0, 0)' && lbStyle.capFill !== 'none' && lbStyle.dotDisp === 'none', 'active lyrics button fills accent color without dot: ' + JSON.stringify(lbStyle));
  const deckAfter = await ev('(() => { const r = document.querySelector(".deck").getBoundingClientRect(); const lp = document.getElementById("lyricsPanel").getBoundingClientRect(); const cs = getComputedStyle(document.getElementById("lyricsPanel")); const bs = getComputedStyle(document.getElementById("lyrBody")); return { left: r.left, width: r.width, lyrLeft: lp.left, rightEdge: r.right, bg: cs.backgroundColor, mask: bs.maskImage || bs.webkitMaskImage }; })()');
  assert(Math.abs(deckAfter.left - deckBefore.left) < 1 && Math.abs(deckAfter.width - deckBefore.width) < 1, 'lyrics opening must not shift centered deck: ' + JSON.stringify({ deckBefore, deckAfter }));
  assert(deckAfter.lyrLeft >= deckAfter.rightEdge - 1, 'lyrics placed to the right of deck');
  assert.equal(deckAfter.bg, 'rgba(0, 0, 0, 0)', 'lyrics panel has no background');
  assert(deckAfter.mask.includes('linear-gradient'), 'lyrics list has top/bottom fade mask');
  assert.equal(await ev('document.querySelectorAll("#lyrBody .lyr-line").length'), 3, 'sidecar .lrc lines rendered');
  assert.equal(await ev('document.getElementById("lyrSrc").textContent.includes(".lrc")'), true);

  // Hovering #lyricsPanel reveals scale & timing controls (close drawer first so pointer hits lyrics)
  await ev('document.getElementById("drawerClose").click()');
  await sleep(320);
  assert.equal(await ev('getComputedStyle(document.getElementById("lyrTools")).opacity'), '0', 'lyrics tools hidden when not hovered');
  const lpCenter = await ev('(() => { const r = document.getElementById("lyricsPanel").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 30 }; })()');
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lpCenter.x, y: lpCenter.y });
  for (let i = 0; i < 20; i++) {
    if (await ev('parseFloat(getComputedStyle(document.getElementById("lyrTools")).opacity) >= 0.99')) break;
    await sleep(50);
  }
  assert(parseFloat(await ev('getComputedStyle(document.getElementById("lyrTools")).opacity')) >= 0.99, 'lyrics tools appear on hover');
  const sizeBefore = await ev('parseFloat(getComputedStyle(document.querySelector("#lyrBody .lyr-line")).fontSize)');
  await ev('document.getElementById("lyrScaleInc").click()');
  assert.equal(await ev('document.getElementById("lyrScaleReset").textContent'), '110%');
  const sizeAfter = await ev('parseFloat(getComputedStyle(document.querySelector("#lyrBody .lyr-line")).fontSize)');
  assert(sizeAfter > sizeBefore, 'lyric scale increases font size');
  await ev('document.getElementById("lyrScaleReset").click()');
  assert.equal(await ev('document.getElementById("lyrScaleReset").textContent'), '100%');
  await ev('document.getElementById("lyrSyncInc").click()');
  assert.equal(await ev('document.getElementById("lyrSyncReset").textContent'), '+200ms');
  await ev('document.getElementById("lyrSyncReset").click()');
  assert.equal(await ev('document.getElementById("lyrSyncReset").textContent'), '0ms');

  // Click second synced line to seek
  await ev('document.querySelectorAll("#lyrBody .lyr-line")[1].click()');
  assert(Math.abs(await ev('document.getElementById("audio").currentTime') - 1.0) < 0.25, 'clicking synced lyric seeks');

  // Verify Settings drawer tabs (Audio / Look / General) switch visible panes cleanly
  await ev('document.getElementById("settingsBtn").click()');
  await ev('document.querySelector(\'#drawerTabs [data-tab="look"]\').click()');
  assert.equal(await ev('document.getElementById("pane-look").classList.contains("active") && !document.getElementById("pane-look").hidden && document.getElementById("pane-audio").hidden'), true, 'Look tab shows pane-look and hides pane-audio');
  assert.equal(await ev('document.querySelector(\'#drawerTabs [data-tab="look"]\').getAttribute("aria-selected")'), 'true');
  await ev('document.querySelector(\'#drawerTabs [data-tab="general"]\').click()');
  assert.equal(await ev('document.getElementById("pane-general").classList.contains("active") && !document.getElementById("pane-general").hidden && document.getElementById("pane-look").hidden'), true, 'General tab shows pane-general');
  await ev('document.querySelector(\'#drawerTabs [data-tab="audio"]\').click()');
  assert.equal(await ev('document.getElementById("pane-audio").classList.contains("active") && !document.getElementById("pane-audio").hidden && document.getElementById("pane-general").hidden'), true, 'Audio tab restores pane-audio');

  // Persistence check: save defaults at classic/1x, turn persist OFF, modify theme, reload -> defaults win
  await ev('document.getElementById("factoryResetBtn").click()');
  await ev('document.getElementById("defStyle").value = "CD"; document.getElementById("defStyle").dispatchEvent(new Event("change"))');
  await ev('document.getElementById("chkPersist").click()'); // turn persist OFF
  await ev(`document.querySelector('#playerStyleSeg [data-pstyle="immersive"]').click()`);
  await call('Page.reload');
  for (let i = 0; i < 60; i++) {
    if (await ev('!!document.getElementById("settingsBtn")')) break;
    await sleep(100);
  }
  assert.equal(await ev('document.body.getAttribute("data-style")'), 'CD', 'non-persistent reload falls back to userDefaults');

  // Check embedded ID3v2 USLT lyrics on TagTrack.mp3
  await call('Page.navigate', { url: mp3Url });
  for (let i = 0; i < 60; i++) {
    if (await ev('document.getElementById("title").textContent === "Night Drive"')) break;
    await sleep(100);
  }
  await ev('document.getElementById("chkLyrics").click()');
  for (let i = 0; i < 40; i++) {
    if (await ev('document.querySelectorAll("#lyrBody .lyr-line").length === 2')) break;
    await sleep(100);
  }
  assert.equal(await ev('document.querySelectorAll("#lyrBody .lyr-line").length'), 2, 'embedded ID3 USLT LRC lines rendered');

  if (process.argv[7] === 'segments') {
    await call('Page.navigate', { url: new URL('Buffer.wav', url).href });
    for (let i = 0; i < 100; i++) {
      if (await ev('document.getElementById("audio")?.buffered.length > 0')) break;
      await sleep(100);
    }
    const initial = await ev(`(() => {
      const a = document.getElementById('audio'); a.pause();
      return {src: a.src, duration: a.duration, end: a.buffered.length ? a.buffered.end(0) : 0,
        original: performance.getEntriesByType('resource').some(r => r.name.includes('Buffer.wav?raw=') && !r.name.includes('&tags=1'))};
    })()`);
    assert(initial.src.startsWith('blob:') && initial.duration >= 65 && initial.end > 0 && initial.end < 32 && !initial.original,
      'initial playback uses bounded segments: ' + JSON.stringify(initial));
    await ev('document.getElementById("audio").currentTime = 54');
    for (let i = 0; i < 80; i++) {
      if (await ev('document.getElementById("audio").readyState >= 2 && !document.getElementById("audio").seeking')) break;
      await sleep(100);
    }
    assert(await ev('document.getElementById("audio").readyState >= 2 && !document.getElementById("audio").seeking'),
      'audio becomes playable after seeking outside initial buffer');

    // The browser keeps the player open and restores the configured profile in the address bar.
    const previousPage = await ev('performance.timeOrigin');
    await call('Page.navigate', { url: new URL('Artist%20-%20Song.wav?transco=opus', url).href });
    const correctedProfile = `performance.timeOrigin !== ${previousPage}
      && new URLSearchParams(location.search).get('transco') === 'mp3'
      && !!document.getElementById('audio')`;
    for (let i = 0; i < 60; i++) {
      if (await ev(correctedProfile)) break;
      await sleep(100);
    }
    assert(await ev(correctedProfile), 'player did not restore the configured MP3 profile: ' + await ev('location.href'));
  }
  assert.equal(errors.length, 0, 'JS runtime errors: ' + JSON.stringify(errors));
  console.log('BROWSER_OK');
} finally {
  if (ws) ws.close();
  browser.kill();
  await new Promise(r => browser.exitCode !== null ? r() : browser.once('exit', r));
}
""")
            res = subprocess.run(["node", node_script,
                                  "http://%s:%d/music/Artist%%20-%%20Song.wav" % (HOST, cdn_port),
                                  "http://%s:%d/music/TagTrack.mp3" % (HOST, cdn_port),
                                  HOST, EDGE, profile, "segments" if ffmpeg and ffprobe else ""],
                                 capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=45)
            check(res.returncode == 0 and "BROWSER_OK" in res.stdout,
                  "headless Edge player E2E checks", (res.stdout + res.stderr)[-800:])
    finally:
        if caddy_proc:
            caddy_proc.terminate()
            try:
                caddy_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                caddy_proc.kill()
        if tf_proc:
            tf_proc.terminate()
            try:
                tf_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                tf_proc.kill()
        shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(profile, ignore_errors=True)


def test_audio_album_art_preservation():
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not (ffmpeg and ffprobe):
        print("SKIP: ffmpeg/ffprobe not found; skipping album art transcode checks")
        return
    try:
        from PIL import Image
    except ImportError:
        print("SKIP: Pillow not installed; skipping album art generation checks")
        return
    root = tempfile.mkdtemp(prefix="strata-audio-art-")
    try:
        media_dir = os.path.join(CODE, "media")
        if media_dir not in sys.path:
            sys.path.insert(0, media_dir)
        import audio_stream as audio

        cov_jpg = os.path.join(root, "cover.jpg")
        cov_png = os.path.join(root, "cover.png")
        Image.new("RGB", (96, 96), (210, 40, 50)).save(cov_jpg, "JPEG", quality=90)
        Image.new("RGBA", (96, 96), (30, 120, 220, 255)).save(cov_png, "PNG")

        def mk_audio_with_art(dst, cov, fmt_args):
            cmd = [ffmpeg, "-hide_banner", "-v", "error", "-y",
                   "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5",
                   "-i", cov, "-map", "0:a:0", "-map", "1:v:0", "-c:v", "copy",
                   "-disposition:v:0", "attached_pic",
                   "-metadata", "title=Cover Song", "-metadata", "artist=Cover Artist", "-metadata", "album=Cover Album"] + fmt_args + [dst]
            r = subprocess.run(cmd, capture_output=True, text=True)
            check(r.returncode == 0, "ffmpeg fixture created for " + os.path.basename(dst), r.stderr)

        mp3_src = os.path.join(root, "track320.mp3")
        flac_src = os.path.join(root, "track.flac")
        mk_audio_with_art(mp3_src, cov_jpg, ["-c:a", "libmp3lame", "-b:a", "320k", "-id3v2_version", "3"])
        mk_audio_with_art(flac_src, cov_png, ["-c:a", "flac"])

        # OPUS fixture with PNG cover via metadata_block_picture
        import base64, struct
        with open(cov_png, "rb") as f:
            png_bytes = f.read()
        mime_b = b"image/png"
        pic_b64 = base64.b64encode(
            struct.pack(">II", 3, len(mime_b)) + mime_b + struct.pack(">I", 0)
            + struct.pack(">IIIII", 96, 96, 32, 0, len(png_bytes)) + png_bytes
        ).decode("ascii")
        meta_txt = os.path.join(root, "opus.ffmeta")
        with open(meta_txt, "w", encoding="utf-8") as f:
            f.write(";FFMETADATA1\n[STREAM]\ntitle=Opus Title\nartist=Opus Artist\nMETADATA_BLOCK_PICTURE=%s\n" % pic_b64)
        opus_src = os.path.join(root, "track.opus")
        r_opus = subprocess.run([
            ffmpeg, "-hide_banner", "-v", "error", "-y",
            "-f", "lavfi", "-i", "sine=frequency=520:duration=1.5",
            "-f", "ffmetadata", "-i", meta_txt,
            "-map", "0:a:0", "-map_metadata:s:a:0", "1:s:0",
            "-c:a", "libopus", "-b:a", "192k", opus_src
        ], capture_output=True, text=True)
        check(r_opus.returncode == 0, "opus fixture with embedded art created", r_opus.stderr)

        cache_dir = os.path.join(root, "cache")
        conf = {"cache_dir": cache_dir, "tools": {"ffmpeg": ffmpeg, "ffprobe": ffprobe},
                "transcoding": {"mode": "on-demand", "audio_sources": "all", "audio_target": "mp3", "audio_kbps": 128,
                                "jobs": 1, "per_minute": 60, "global_per_minute": 120}}

        def probe_all(p):
            pr = subprocess.run([ffprobe, "-hide_banner", "-v", "error", "-print_format", "json",
                                 "-show_format", "-show_streams", p], capture_output=True, text=True)
            check(pr.returncode == 0, "ffprobe readable for " + os.path.basename(p), pr.stderr)
            d = json.loads(pr.stdout)
            tags = {k.lower(): v for k, v in ((d.get("format") or {}).get("tags") or {}).items()}
            for strm in d.get("streams") or []:
                for tk, tv in (strm.get("tags") or {}).items():
                    tags.setdefault(tk.lower(), tv)
            pics = [s for s in (d.get("streams") or [])
                    if s.get("codec_type") == "video" and ((s.get("disposition") or {}).get("attached_pic") or s.get("codec_name") in ("mjpeg", "png"))]
            return d, tags, pics

        for label, src_p, out_fmt, kbps, exp_title, exp_artist in (
            ("MP3 320->128", mp3_src, "mp3", 128, "Cover Song", "Cover Artist"),
            ("MP3->M4A", mp3_src, "m4a", 128, "Cover Song", "Cover Artist"),
            ("FLAC->OPUS", flac_src, "opus", 128, "Cover Song", "Cover Artist"),
            ("FLAC->OGG", flac_src, "ogg", 128, "Cover Song", "Cover Artist"),
            ("OPUS->MP3", opus_src, "mp3", 128, "Opus Title", "Opus Artist"),
        ):
            out = audio.derivative(src_p, os.stat(src_p), out_fmt, kbps, conf, "127.0.0.1")
            check(out and out != src_p and os.path.isfile(out), label + " produced transcoded file", out)
            _, tags, pics = probe_all(out)
            check(len(pics) >= 1, label + " keeps album art stream", (pics, tags))
            check(tags.get("title") == exp_title and tags.get("artist") == exp_artist,
                  label + " keeps music tags", tags)

        # HLS stream derivative must strip album art and remain audio-only
        stream_mp4 = audio.derivative(mp3_src, os.stat(mp3_src), "stream", 128, conf, "127.0.0.1", generate=True)
        check(os.path.isfile(stream_mp4) and os.path.isfile(stream_mp4 + ".m3u8"), "HLS stream .mp4 + .m3u8 created")
        pr_hls = subprocess.run([ffprobe, "-hide_banner", "-v", "error", "-print_format", "json",
                                 "-show_streams", stream_mp4], capture_output=True, text=True)
        streams = json.loads(pr_hls.stdout).get("streams") or []
        check(streams and all(s.get("codec_type") == "audio" for s in streams),
              "HLS stream segments stay audio-only without video/cover stream", streams)
        import gpu_compute
        if gpu_compute.available():
            gst = gpu_compute.status()
            check(gst["calls_audio"] >= 5, "audio transcodes executed OpenCL/CUDA DSP kernels on GPU", gst)
    finally:
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    test_lyrics_unit()
    test_audio_album_art_preservation()
    test_admin_api_and_config()
    test_real_caddy_and_browser()
    print("DONE:", len(FAILS), "failures")
    sys.exit(1 if FAILS else 0)

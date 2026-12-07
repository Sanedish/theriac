'use strict';
/* Theriac - CDN monitor front end. Renders strata.py's /api/* into the Theriac System Monitor layout.
   Everything that comes from the access log is attacker-controlled (paths, user agents, referrers):
   it only ever reaches the DOM through esc(). Icons: Lucide (ISC), static/icons.svg, inlined into the page by the server. */

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;
// which site this dashboard manages (strata.py fills index.html's meta tag from the instance's strata.json)
const INST = (() => { try { return JSON.parse(document.querySelector('meta[name="strata-instance"]').content); } catch { return {}; } })();
const cdnHost = () => INST.cdn_host || location.hostname;
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
function safeUrl(u, allowRel = false) {
  const s = String(u ?? '').trim();
  if (!s) return '';
  if (allowRel && s.startsWith('/') && !s.startsWith('//')) return s;
  if (!/^https?:/i.test(s)) return '';
  try {
    const p = new URL(s);
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : '';
  } catch { return ''; }
}
const ASSETS = (() => {
  try { return JSON.parse(document.querySelector('meta[name="strata-assets"]')?.content || '{}'); } catch { return {}; }
})();
const MOD_PROMISES = Object.create(null);
const MOD_LOADED = new Set();
const MOD_ERRORS = Object.create(null);
let cmCssPromise = null, cmScriptPromise = null;
function loadScript(src) {
  return new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = src; el.defer = true;
    el.onload = res; el.onerror = () => { el.remove(); rej(new Error('Failed to load ' + src)); };
    document.head.appendChild(el);
  });
}
function loadCss(href) {
  return new Promise((res, rej) => {
    const el = document.createElement('link');
    el.rel = 'stylesheet'; el.href = href;
    el.onload = res; el.onerror = () => { el.remove(); rej(new Error('Failed to load ' + href)); };
    document.head.appendChild(el);
  });
}
function ensureModule(name) {
  if (!name || MOD_LOADED.has(name)) return Promise.resolve(true);
  if (MOD_PROMISES[name]) return MOD_PROMISES[name];
  delete MOD_ERRORS[name];
  const v = ASSETS[name] || '1';
  MOD_PROMISES[name] = loadScript('/' + name + '.js?v=' + encodeURIComponent(v)).then(() => {
    MOD_LOADED.add(name);
    if (S.view === 'settings' || VIEW_MODULE[S.view] === name) {
      render(true);
      VIEW_REFRESH[S.view]?.();
    } else {
      renderNav();
    }
    return true;
  }, (err) => {
    delete MOD_PROMISES[name];
    MOD_ERRORS[name] = true;
    if (S.view === 'settings' || VIEW_MODULE[S.view] === name) render(true);
    else note(err.message, { err: true });
    return false;
  });
  return MOD_PROMISES[name];
}
function ensureModules(names) {
  return Promise.all(names.map((n) => ensureModule(n))).then((r) => r.every(Boolean));
}
window.loadCodeMirror = function loadCodeMirror() {
  const cv = encodeURIComponent(ASSETS['codemirror.css'] || '1');
  const jv = encodeURIComponent(ASSETS['codemirror.js'] || '1');
  if (!cmCssPromise) cmCssPromise = loadCss('/_bundle/codemirror.css?v=' + cv).catch((err) => {
    cmCssPromise = null;
    note(err.message, { err: true });
    throw err;
  });
  if (!cmScriptPromise) cmScriptPromise = loadScript('/_bundle/codemirror.js?v=' + jv).catch((err) => {
    cmScriptPromise = null;
    note(err.message, { err: true });
    throw err;
  });
  return Promise.all([cmCssPromise, cmScriptPromise]);
};

const VIEWS = {
  summary: ['Summary', 'Traffic and health at a glance', 'layout-dashboard'],
  requests: ['Requests', 'Live request log', 'activity'],
  logs: ['Logs', 'Errors, requests and account activity', 'terminal'],
  content: ['Content', 'Most requested files', 'file-text'],
  visitors: ['Visitors', 'Countries, networks and clients', 'earth'],
  insights: ['Insights', 'Patterns over time', 'lightbulb'],
  files: ['Browse', 'Browse and manage your drives', 'folder-open'],
  upload: ['Upload', 'Add files to a drive', 'upload'],
  analyze: ['Analyze', 'Disk usage and growth', 'chart-pie'],
  serving: ['Serving', 'Drives, rules and error pages', 'server'],
  blacklist: ['Blocklist', 'Blocked IPs, countries and clients', 'ban'],
  challenger: ['Challenger', 'Puzzle for browsers, against scrapers', 'shield-check'],
  links: ['Links', 'Short and signed links', 'link'],
  alerts: ['Alerts', 'Security and health events', 'bell'],
  network: ['Network', 'DNS, zone settings and exposed services', 'globe'],
  tunnel: ['Tunnel', 'Cloudflare tunnel connections', 'cable'],
  origins: ['Origins', 'Services behind the tunnel', 'network'],
  compression: ['Compression', 'Precompressed files and savings', 'archive'],
  media: ['Media', 'Image formats and file scanning', 'image'],
  security: ['Scanners', 'Scanners and suspicious requests', 'bug'],
  latency: ['Latency', 'Full request duration and slow paths', 'timer'],
  history: ['History', 'The last 24 hours', 'clock-fading'],
  edge: ['Edge', 'Cloudflare cache and threats', 'cloud'],
  system: ['System', 'Processes, database and retention', 'cpu'],
  accounts: ['Accounts', 'Users, permissions and storage access', 'key-round'],
  // ponytail: Team (office.js) is hidden for now; to bring it back restore this line and 'office' in NAV_GROUPS
  // office: ['Team', 'People, noticeboard and notes', 'users'],
  ide: ['Code', 'Edit Theriac’s source', 'code'],
  settings: ['Settings', 'Your preferences', 'settings'],
  webhooks: ['Webhooks', 'Alerts, status updates and boards for Discord, Slack and more', 'send'],
  // hubs: one sidebar entry, a tab row for their views. S.view is always a view, never a hub.
  traffic: ['Traffic', 'Requests, visitors and content', 'activity'],
  guard: ['Security', 'Blocklist, scanners and alerts', 'shield-alert'],
  health: ['Health', 'Tunnel, origins and the server', 'heart-pulse'],
  drive: ['Files', 'Browse and manage your drives', 'folder-open'],
  site: ['Site', 'Serving, links and compression', 'server'],
};
const HUBS = {
  traffic: ['requests', 'visitors', 'content', 'insights'],
  guard: ['blacklist', 'challenger', 'security', 'alerts'],
  health: ['tunnel', 'origins', 'edge', 'latency', 'history', 'system', 'logs'],
  drive: ['files', 'analyze'],
  site: ['serving', 'links', 'compression', 'media'],
};
const hubOf = (v) => Object.keys(HUBS).find((h) => HUBS[h].includes(v));
const hubTabs = (h) => HUBS[h].filter((v) => canSeeView(v));
const hubTarget = (h) => { const t = hubTabs(h); return t.includes(S.hubLast?.[h]) ? S.hubLast[h] : t[0]; };
// the address bar names the view: /<hub>/<view> or /<view>, from the labels (/truenas/connection, /health/logs).
// go() pushes, render() corrects (a fallback view), boot and Back read it.
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const viewPath = (v) => { const h = hubOf(v); return '/' + (h ? slug(VIEWS[h][0]) + '/' : '') + slug(VIEWS[v][0]); };
const pathView = (p) => { p = p.toLowerCase().replace(/\/+$/, ''); return Object.keys(VIEWS).find((v) => viewPath(v) === p); };
const navLeaves = (ids) => ids.flatMap((id) => (HUBS[id] ? hubTabs(id) : [id]));
// grouped by task. Upload is not listed: the header's Upload button opens it from every view.
const NAV_GROUPS = [
  ['Overview', ['summary']],
  ['Monitor', ['traffic', 'guard', 'health']],
  ['Manage', ['drive', 'site', 'network']],
  ['Admin', ['accounts', 'ide']],
];
const NAV_C = HUBS.site; // media.js appends 'media'
// "work" views (files, team, configuration, administration, settings) have no use for the traffic vitals, time ranges
// or the request filter: they get that height and width back unless Settings › Vitals › Show everywhere is on
const WORK_VIEWS = new Set(['office', 'files', 'upload', 'analyze', 'serving', 'blacklist', 'challenger', 'links', 'alerts', 'network', 'accounts', 'ide', 'settings', 'webhooks']);
const WORK_PAGES = {
  media: () => store.get('md.page', 'overview') === 'settings',
};  // modules: view -> () => true while that view shows a work page (Media › Settings)
const workView = (v = S.view) => WORK_VIEWS.has(v) || !!WORK_PAGES[v]?.();
const NAV_BADGES = [];   // modules push () => ({badges: {view: text}, alerts: {view: true}})
const STATIC_VIEWS = new Set(['settings', 'files', 'upload', 'analyze', 'serving', 'blacklist', 'challenger', 'links', 'alerts', 'network', 'media', 'system', 'logs', 'accounts', 'ide', 'office', 'webhooks']);
const VIEW_MODULE = {
  files: 'storage', upload: 'storage', analyze: 'storage',
  serving: 'control', blacklist: 'control', challenger: 'control', links: 'control', alerts: 'control',
  network: 'network', media: 'media',
  system: 'admin', logs: 'admin', accounts: 'admin', ide: 'admin',
  webhooks: 'webhooks', office: 'office',
};
const OVERLAYS = [];     // modules push () => html (rendered by renderOverlay)
const VIEW_REFRESH = {}; // modules register view -> loader
const SETTINGS_PANELS = []; // modules push () => html
const PALETTE_SOURCES = []; // modules push (q) => [{label, hint, icon, run, group}]
const RANGES = [['live', 'Live'], ['1h', '1 h'], ['6h', '6 h'], ['24h', '24 h'], ['7d', '7 d'], ['30d', '30 d'], ['90d', '90 d']];
const RATES = [500, 1000, 2000, 5000, 10000];
const ACCENTS = [['#ec3013', 'Signal red'], ['#5b4fe8', 'Indigo'], ['#0a84ff', 'Blue'], ['#0f9d7a', 'Teal'], ['#2f9e44', 'Green'],
  ['#e8590c', 'Orange'], ['#d6336c', 'Pink'], ['#9c36b5', 'Violet'], ['#f08c00', 'Amber'], ['#495057', 'Graphite']];
const COLO = {
  TXL: 'Berlin', BER: 'Berlin', FRA: 'Frankfurt', HAM: 'Hamburg', MUC: 'Munich', DUS: 'Düsseldorf', STR: 'Stuttgart',
  AMS: 'Amsterdam', LHR: 'London', MAN: 'Manchester', CDG: 'Paris', MRS: 'Marseille', BRU: 'Brussels', LUX: 'Luxembourg',
  ZRH: 'Zurich', GVA: 'Geneva', VIE: 'Vienna', PRG: 'Prague', WAW: 'Warsaw', BUD: 'Budapest', CPH: 'Copenhagen',
  ARN: 'Stockholm', OSL: 'Oslo', HEL: 'Helsinki', DUB: 'Dublin', MAD: 'Madrid', BCN: 'Barcelona', LIS: 'Lisbon',
  MXP: 'Milan', FCO: 'Rome', ATH: 'Athens', IST: 'Istanbul', KBP: 'Kyiv', RIX: 'Riga', VNO: 'Vilnius', TLL: 'Tallinn',
  ORD: 'Chicago', BOS: 'Boston', IAD: 'Ashburn', EWR: 'Newark', JFK: 'New York', LAX: 'Los Angeles', SJC: 'San Jose',
  SEA: 'Seattle', DFW: 'Dallas', ATL: 'Atlanta', MIA: 'Miami', DEN: 'Denver', PHX: 'Phoenix', YYZ: 'Toronto',
  YVR: 'Vancouver', GRU: 'São Paulo', SIN: 'Singapore', NRT: 'Tokyo', KIX: 'Osaka', HKG: 'Hong Kong', ICN: 'Seoul',
  SYD: 'Sydney', MEL: 'Melbourne', BOM: 'Mumbai', DEL: 'New Delhi', DXB: 'Dubai', JNB: 'Johannesburg', LAN: 'LAN / direct',
};
const KIND = { browser: 'People', player: 'Media players', embed: 'Link previews', bot: 'Bots & tools' };

/* ------------------------------------------------------------------ state + preferences */

const store = {
  get(k, d) { try { const v = localStorage.getItem('strata:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('strata:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
// every key here is a preference: saved in this browser and, with Settings › Preferences › Sync on, in the account
// Settings › Appearance › Themes; boot.js applies them (and moves the unprefixed keys of the first themes build over once)
const LOOK_DEFAULTS = { lookPalette: 'slate', lookTint: '#6d5dfc', lookUi: 'classic', lookBg: 'none', lookBgColor: '', lookInk: 10, lookDim: 20, lookBlur: 0, lookGlass: 62, lookLogo: 'ink' };
const PREFS = {
  view: 'summary', range: 'live', nobots: false, includeEdge: true, rate: 1000, widths: {}, fields: false, scale: null,
  scale115: false, reduceMotion: false, liveMotion: true, detailedLoaders: false, skipPreload: false, theme: 'auto', accent: null, density: 'normal', radius: 1, font: 'archivo',
  zebra: false, navCollapsed: false, navHidden: [], navPinned: [], landing: '', vitals: ['reqs', 'bytes', 'uniq', 'errors', 'latency', 'tunnel'],
  clock24: true, relTimes: true, hiddenPause: true, savedFilters: [], syncPrefs: false, palRecent: [],
  confirmDelete: true, vitalsAll: false, hubLast: {}, navOpen: {}, privacy: false, dca: true, attnAck: {}, attnIgnore: [], // dca: Dynamic Component Attention; attnAck / attnIgnore: silenced issues (healthSev())
  privStart: 'last', privLevels: {}, // Privacy mode (censor.js): does it start on ('last' = as you left it, 'on', 'off'); per category 'hide' | 'mask' | 'show'
  ...LOOK_DEFAULTS, // Settings › Appearance › Themes (themes.js): every key starts with "look" so it can't clash with S's own state
};
const S = {};
for (const [k, d] of Object.entries(PREFS)) S[k] = store.get(k, d);
if (S.privStart === 'on') S.privacy = true; else if (S.privStart === 'off') S.privacy = false; // Settings › Privacy › Start with privacy mode
if (!S.privLevels || typeof S.privLevels !== 'object' || Array.isArray(S.privLevels)) S.privLevels = {};
Object.assign(S, {
  q: '', ipFilter: '', paused: false, scope: 'all', sel: null, selRow: null, insTab: 'request',
  rf: { status: '', method: '', host: '', country: '', kind: '', since: '', min_ms: '' },
  sort: { content: 'c', top: 'c', topDir: 'desc' }, tab: { visitors: 'countries', security: 'scanners', compression: 'files' },
  menu: null, palette: false, pq: '', palIdx: 0, hover: null, dialog: null, dragOver: false, help: false,
  fpath: store.get('fpath', '/'), fsel: new Set(), fanchor: null, ftab: 'files', gkey: 0,
});
try {
  if (S.landing && VIEWS[S.landing] && !sessionStorage.getItem('strata:booted')) S.view = S.landing;
  sessionStorage.setItem('strata:booted', '1');
} catch { /* storage blocked: keep the current view */ }
if (S.view === 'webhooks') { S.view = 'settings'; S.setTab = 'webhooks'; }
if (!VIEWS[S.view]) S.view = 'summary';
// the address the page was opened with: a module may render (and so rewrite the address bar) before boot reads it
const BOOT_PATH = location.pathname;
const D = { live: null, stats: null, req: null, hist: null, edge: null, ip: null, me: null, meAt: 0, fresh: new Set(), maxId: 0,
  files: null, trash: null, audit: null, insights: null, comp: null, palFiles: null,
  presence: {}, office: {},
  viewProgress: {}, viewErrors: {}, queryJobs: {}, statsPending: null, reqStartedAt: 0 };
const meCan = (c) => (D.me?.capabilities || []).includes(c);
const meOwner = () => D.me?.role === 'root' || String(D.me?.user || '').startsWith('api:');
// root/admin, and account-wide capability (/api/me lists exactly what the server allows). Defined here, not in the lazy
// storage.js, because core views use them too (Insights crashed with "hasCap is not defined" before Files had loaded)
const isRootAccount = () => ['root', 'admin'].includes(D.me?.role);
const hasCap = (cap) => !!D.me && (isRootAccount() || (D.me.capabilities || []).includes(cap));
const emDemo = (...a) => (typeof emDemoBtn === 'function' ? emDemoBtn(...a) : '');
let mePromise = null;
async function loadMe(force = false) {
  if (!force && D.me && Date.now() - (D.meAt || 0) <= 30000) return D.me;
  if (mePromise) return mePromise;
  mePromise = (async () => {
    try {
      const first = !D.me;
      D.me = await get('/api/me');
      D.meAt = Date.now();
      window.syncUploadCfg?.();
      if (first && D.me?.user && !D.me.user.startsWith('api:')) startPresence();
      if (D.me?.usage_ask) ensureModule('admin').then((ok) => { if (ok) ACT.offerUsage?.(); });
    } catch { /* protected views will redirect expired sessions */ }
    finally { mePromise = null; }
    return D.me;
  })();
  return mePromise;
}
const U = []; // upload queue
let uploadSeq = 0;

/* Privacy mode (S.privacy, S.privLevels, S.privStart) lives in censor.js (engine: privatize(), pvPlain(), pvx(), pvLearn()) and
   censor-ui.js (Settings › Preferences › Privacy). get() / post() below feed the engine the values the API returns. */
let syncT = 0;
const persist = () => {
  Object.keys(PREFS).forEach((k) => store.set(k, S[k]));
  if (S.syncPrefs) { clearTimeout(syncT); syncT = setTimeout(pushPrefs, 1500); }
};
function prefsSnapshot() { const o = {}; Object.keys(PREFS).forEach((k) => { o[k] = S[k]; }); return o; }
async function pushPrefs() { try { await post('/api/prefs', { prefs: prefsSnapshot(), ts: Date.now() / 1000 }); } catch { /* offline: next change retries */ } }
async function pullPrefs() {
  const before = prefsSnapshot();
  try {
    const r = await get('/api/prefs');
    if (S.syncPrefs && r?.prefs?.syncPrefs) {
      const restoreView = /^\/(?:index\.html)?$/.test(BOOT_PATH) && !before.landing && S.view === before.view;
      const wasPrivacy = S.privacy; // the account's last privacy state does not decide whether this browser starts in privacy mode
      Object.entries(r.prefs).forEach(([k, v]) => {
        if (k === 'view' && (!restoreView || !Object.hasOwn(VIEWS, v) || (D.me && !canSeeView(v)))) return;
        if (Object.hasOwn(PREFS, k) && Object.is(S[k], before[k])) S[k] = v;
      });
      if (!S.privLevels || typeof S.privLevels !== 'object' || Array.isArray(S.privLevels)) S.privLevels = {};
      S.privacy = S.privStart === 'on' ? true : S.privStart === 'off' ? false : wasPrivacy;
      cleanWidths();
      const moved = scaleMigrate(r.prefs);
      Object.keys(PREFS).forEach((k) => store.set(k, S[k]));
      if (moved) pushPrefs();
      applyScale(); applyAppearance(); render(true);
      if (S.view !== before.view) refreshForView();
    }
  } catch { /* not synced */ }
}

/* UI scale: CSS zoom on <html>, 115 % by default (the nightly build's look: 100 % plus a little browser zoom) so every machine starts the same. No auto-fit: browser zoom
   already does that, and a scale that changed with the window made the same page look different everywhere. */
const SCALE_MIN = 0.75, SCALE_MAX = 2, SCALE_DEFAULT = 1.15;
const SCALE_PRESETS = [1, 1.15, 1.25, 1.3, 1.4, 1.5, 1.75];
const clampScale = (v) => Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(v * 100) / 100));
// 130 %, then 100 %, were saved as the default with every other preference: move those to the new default
// once. `prefs` is where the scale came from (this browser, or the account when preferences sync).
function scaleMigrate(prefs) {
  if (prefs.scale115) return false;
  if (S.scale === 1.3 || S.scale === 1) S.scale = SCALE_DEFAULT;
  S.scale115 = true;
  return true;
}
if (typeof S.scale !== 'number') S.scale = SCALE_DEFAULT;
if (scaleMigrate({ scale115: S.scale115 })) { store.set('scale', S.scale); store.set('scale115', true); }
let zoomNow = 1;
function effectiveScale() {
  let z = S.scale;
  if (innerWidth < 760) z = Math.min(z, 1); // a desktop zoom synced to a phone would leave ~300 css px to work with
  return Math.round(z * 1000) / 1000;
}
function applyScale() {
  zoomNow = effectiveScale();
  const r = document.documentElement;
  r.style.zoom = zoomNow === 1 ? '' : String(zoomNow);
  r.style.setProperty('--ui-zoom', String(zoomNow));
  r.classList.toggle('reduce-motion', !!S.reduceMotion);
  r.classList.toggle('flow-off', S.liveMotion === false);
  try { localStorage.setItem('strata:zoom', JSON.stringify(zoomNow)); } catch { /* login page just stays at 100 % */ }
}
const darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
function applyAppearance() {
  const r = document.documentElement;
  if (window.StrataTheme) window.StrataTheme.apply((k, d) => (S[k] == null ? d : S[k])); // palette, interface style, background (boot.js)
  const dark = S.theme === 'dark' || (S.theme === 'auto' && darkQuery && darkQuery.matches);
  r.dataset.theme = dark ? 'dark' : 'light';
  const acc = S.accent || INST.accent;
  if (acc && /^#[0-9a-f]{6}$/i.test(acc)) r.style.setProperty('--color-accent', acc); else r.style.removeProperty('--color-accent');
  r.dataset.density = S.density;
  r.dataset.radius = String(S.radius);
  r.dataset.font = S.font;
  r.dataset.attn = S.dca ? 'on' : 'off'; // Dynamic Component Attention (healthSev())
  const app = $('#app');
  if (app) app.classList.toggle('navc', !!S.navCollapsed);
  const tb = $('#themebtn');
  patch(tb, icon(S.theme === 'auto' ? 'monitor' : S.theme === 'dark' ? 'moon' : 'sun'));
  patch($('#navc'), icon(S.navCollapsed ? 'panel-left' : 'panel-left-close'));
  r.classList.toggle('privacy', !!S.privacy);
  for (const id of PV_IDS) r.setAttribute('data-pv-' + id, pvLevel(id)); // CSS hides thumbnails, avatars and QR codes by these
  pvStatic();
  const pb = $('#privbtn');
  if (pb) {
    patch(pb, icon(S.privacy ? 'eye-off' : 'eye')); pb.classList.toggle('on', !!S.privacy); pb.setAttribute('aria-pressed', S.privacy ? 'true' : 'false');
    pb.title = S.privacy ? 'Privacy mode is on: sensitive information is hidden (Settings › Privacy)' : 'Privacy mode: hide IP addresses, names, paths, keys and other sensitive information';
  }
}
if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', () => { if (S.theme === 'auto') applyAppearance(); });
applyScale();

/* ------------------------------------------------------------------ formatting */

const fmt = {
  n: (v) => (v == null || isNaN(v) ? '–' : Math.round(v).toLocaleString('en-US')),
  n1: (v) => (v == null || isNaN(v) ? '–' : (+v).toFixed(1)),
  bytes(b, d = 1) {
    if (b == null || isNaN(b)) return '–';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0; b = +b;
    while (Math.abs(b) >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (i ? b.toFixed(b >= 100 ? 0 : d) : Math.round(b)) + ' ' + u[i];
  },
  rate: (bps) => (bps == null ? '–' : fmt.bytes(bps) + '/s'),
  ms: (v) => (v == null || isNaN(v) ? '–' : v < 10 ? (+v).toFixed(2) + ' ms' : v < 100 ? (+v).toFixed(1) + ' ms' : fmt.n(v) + ' ms'),
  dur(s) {
    if (s == null || isNaN(s)) return '–';
    s = Math.max(0, s);
    if (s < 60) return Math.round(s) + ' s';
    if (s < 3600) return Math.round(s / 60) + ' m';
    if (s < 86400) return (s / 3600).toFixed(1) + ' h';
    return Math.floor(s / 86400) + ' d ' + String(Math.floor((s % 86400) / 3600)).padStart(2, '0') + ' h';
  },
  ago(ts) { if (!ts) return '–'; const s = Date.now() / 1000 - ts; if (!S.relTimes) return fmt.dt(ts); return s < 5 ? 'now' : s < 0 ? 'in ' + fmt.dur(-s) : fmt.dur(s) + ' ago'; },
  shortAgo(ts) {
    if (!ts || !S.relTimes) return fmt.dt(ts);
    const seconds = Date.now() / 1000 - ts, age = Math.abs(seconds);
    if (age < 5) return 'now';
    const [unit, size] = age >= 86400 ? ['d', 86400] : age >= 3600 ? ['h', 3600] : age >= 60 ? ['m', 60] : ['s', 1];
    const value = Math.floor(age / size) + unit;
    return seconds < 0 ? 'in ' + value : value + ' ago';
  },
  time: (ts) => new Date(ts * 1000).toLocaleTimeString(S.clock24 ? 'en-GB' : 'en-US'),
  hm: (ts) => new Date(ts * 1000).toLocaleTimeString(S.clock24 ? 'en-GB' : 'en-US', { hour: '2-digit', minute: '2-digit' }),
  dt(ts) {
    if (!ts) return '–';
    const d = new Date(ts * 1000);
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + fmt.hm(ts);
  },
  date: (ts) => (ts ? new Date(ts * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '–'),
  pct: (v) => (v == null || isNaN(v) ? '–' : (v >= 10 || v === 0 ? v.toFixed(0) : v.toFixed(1)) + ' %'),
};
const regionNames = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
function cname(cc) { // privacy mode hides the name (censor.js: the Location category)
  if (!cc || cc === 'XX') return 'Unknown';
  if (cc === 'T1') return 'Tor exit';
  try { return pvx('geo', regionNames ? regionNames.of(cc) : cc); } catch { return pvx('geo', cc); }
}
const coloName = (c) => pvx('geo', COLO[String(c || '').slice(0, 3).toUpperCase()] || c || '–');
const share = (a, b) => (b ? (a / b) * 100 : 0);
const RANGE_LABEL = { live: 'last hour', '1h': 'last hour', '6h': 'last 6 h', '24h': 'last 24 h', '7d': 'last 7 days', '30d': 'last 30 days', '90d': 'last 90 days' };
const rangeLabel = () => RANGE_LABEL[S.range] || S.range;
const statsRange = () => (S.range === 'live' ? '1h' : S.range);
const bucketLabel = (step) => (step < 3600 ? step / 60 + ' min' : step < 86400 ? step / 3600 + ' h' : step / 86400 + ' d');

/* ------------------------------------------------------------------ drawing */

function niceMax(arr, floor = 1) {
  let m = floor;
  for (const v of arr || []) if (v != null && v > m) m = v;
  const p = Math.pow(10, Math.floor(Math.log10(m)));
  for (const s of [1, 2, 2.5, 5, 10]) if (s * p >= m) return s * p;
  return m;
}
function pts(arr, w, h, max) {
  const n = arr.length;
  if (n < 2) return '';
  return arr.map((v, i) => (i / (n - 1) * w).toFixed(1) + ',' + (h - Math.min(v || 0, max) / max * h).toFixed(1)).join(' ');
}
function areaPts(arr, w, h, max) { const p = pts(arr, w, h, max); return p ? `0,${h} ${p} ${w},${h}` : ''; }
function segs(v, n, warnAt, cls = '', hot) {
  const pctv = Math.max(0, Math.min(100, v || 0));
  const on = Math.round(pctv / 100 * n);
  const isHot = hot ?? pctv >= warnAt;
  let out = `<div class="segs ${cls}">`;
  for (let i = 0; i < n; i++) out += `<span class="${i < on ? (isHot ? 'warn' : 'on') : ''}"></span>`;
  return out + '</div>';
}
function sparkSvg(arr, { w = 240, h = 76, cls = 'spark', max, stroke = 'var(--color-text)' } = {}) {
  const a = (arr || []).map((v) => v ?? 0);
  const m = max ?? niceMax(a, 1e-9);
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="var(--color-neutral-300)" stroke-width="0.5"></line>
    <polygon points="${areaPts(a, w, h, m)}" fill="color-mix(in srgb, var(--color-text) 11%, transparent)"></polygon>
    <polyline points="${pts(a, w, h, m)}" fill="none" stroke="${stroke}" stroke-width="1.5" vector-effect="non-scaling-stroke"></polyline>
  </svg>`;
}
const RANGE_WINDOW = {
  live: [300, 5, 61], '1h': [3600, 60, 61], '6h': [21600, 300, 73], '24h': [86400, 900, 97],
  '7d': [604800, 3600, 169], '30d': [2592000, 21600, 121], '90d': [7776000, 86400, 91],
};
function outlineRangeWindow(rk = S.range) {
  const [span, step, n] = RANGE_WINDOW[rk] || RANGE_WINDOW['24h'];
  const now = Math.floor(Date.now() / 1000 / step) * step;
  return { t0: now - (n - 1) * step, step, n, span };
}
const OUTLINE_WAVES = {
  traffic: [0.18, 0.22, 0.20, 0.28, 0.36, 0.31, 0.44, 0.56, 0.49, 0.68, 0.62, 0.74, 0.59, 0.52, 0.63, 0.79, 0.71, 0.58, 0.47, 0.53, 0.42, 0.35, 0.39, 0.31],
  trafficBw: [0.14, 0.17, 0.16, 0.24, 0.29, 0.26, 0.37, 0.48, 0.43, 0.58, 0.54, 0.66, 0.53, 0.46, 0.55, 0.69, 0.63, 0.51, 0.40, 0.45, 0.36, 0.29, 0.32, 0.27],
  caddy: [0.22, 0.28, 0.24, 0.34, 0.45, 0.38, 0.31, 0.49, 0.42, 0.36, 0.52, 0.46, 0.39, 0.33, 0.41, 0.35],
  tunnel: [0.16, 0.24, 0.39, 0.31, 0.54, 0.62, 0.48, 0.41, 0.58, 0.67, 0.52, 0.44, 0.49, 0.61, 0.53, 0.42],
  storage: [0.28, 0.26, 0.31, 0.29, 0.44, 0.35, 0.27, 0.29, 0.38, 0.31, 0.26, 0.28, 0.33, 0.29, 0.25, 0.27],
  host: [0.34, 0.39, 0.36, 0.48, 0.52, 0.45, 0.41, 0.56, 0.49, 0.44, 0.47, 0.42, 0.38, 0.43, 0.39, 0.36],
  bytes: [0.20, 0.29, 0.24, 0.42, 0.55, 0.47, 0.64, 0.59, 0.48, 0.69, 0.57, 0.44, 0.51, 0.38, 0.46, 0.34],
  uniq: [0.26, 0.33, 0.38, 0.49, 0.58, 0.66, 0.61, 0.72, 0.68, 0.57, 0.51, 0.43, 0.48, 0.39, 0.42, 0.35],
  threats: [0.10, 0.14, 0.08, 0.32, 0.15, 0.11, 0.46, 0.21, 0.12, 0.19, 0.58, 0.24, 0.14, 0.18, 0.27, 0.16],
  hist: [0.14, 0.34, 0.62, 0.82, 0.68, 0.48, 0.30, 0.18, 0.12, 0.08, 0.05],
};
/* Skeleton shapes are random: every loading episode draws a new, plausible outline (OUTLINE_WAVES only give each
   kind its length and value range). A skeleton that is still on screen keeps its shape: its key is looked up in the
   DOM before the new markup replaces it, so re-renders while loading never make it jump. */
const SKEL = new Map();
function randWave(n, lo, hi, kind = 'smooth') {
  const r = Math.random;
  let v;
  if (kind === 'bell') {                       // a histogram: one lopsided hump
    const c = .18 + r() * .3, s = .1 + r() * .12;
    v = Array.from({ length: n }, (_, i) => { const x = i / (n - 1) - c; return Math.exp(-(x * x) / (2 * s * s) * (x > 0 ? .45 : 1)) + r() * .05; });
  } else if (kind === 'spiky') {               // rare events: a low floor with a few spikes
    v = Array.from({ length: n }, () => r() * .22 + (r() < .22 ? .45 + r() * .55 : 0));
  } else {                                     // traffic-like: a few slow waves, a drift and some jitter
    const parts = [0, 1, 2].map((k) => ({ f: (k + 1) * (.55 + r() * .9), p: r() * 6.283, a: (.6 + r() * .8) / (k + 1) }));
    const tilt = (r() - .5) * 1.2;
    v = Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return parts.reduce((sum, q) => sum + q.a * Math.sin(q.f * 6.283 * t + q.p), 0) + tilt * t + (r() - .5) * .3; });
  }
  const mn = Math.min(...v), span = (Math.max(...v) - mn) || 1;
  return v.map((x) => +(lo + (x - mn) / span * (hi - lo)).toFixed(3));
}
function skelWave(key, n, lo, hi, kind) {
  const old = SKEL.get(key);
  if (old && old.length === n && document.querySelector(`[data-skel="${CSS.escape(key)}"]`)) return old;
  const w = randWave(n, lo, hi, kind);
  SKEL.set(key, w);
  return w;
}
function outlineWave(variant, key = variant) {
  const base = OUTLINE_WAVES[variant] || OUTLINE_WAVES.bytes;
  return skelWave(key, base.length, Math.min(...base), Math.max(...base), variant === 'hist' ? 'bell' : variant === 'threats' ? 'spiky' : 'smooth');
}
function sparkOutlineSvg(variant = 'bytes', { w = 240, h = 76, cls = 'spark', accent = false, key = 'spark:' + variant } = {}) {
  const wave = outlineWave(variant, key);
  return `<svg class="${cls} spark-ghost" data-skel="${esc(key)}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <line class="g-mid" x1="0" y1="${(h * 0.5).toFixed(1)}" x2="${w}" y2="${(h * 0.5).toFixed(1)}"></line>
    <polygon class="g-area" points="${areaPts(wave, w, h, 1)}"></polygon>
    <polyline class="g-line${accent ? ' accent' : ''}" points="${pts(wave, w, h, 1)}"></polyline>
  </svg>`;
}
function histOutlineSvg({ w = 240, h = 76 } = {}) {
  const wave = outlineWave('hist'), bw = w / wave.length;
  return `<svg class="spark hist-ghost" data-skel="hist" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${wave.map((v, i) => {
    const bh = Math.max(4, v * (h - 6)), by = h - bh;
    return `<rect class="${i >= 8 ? 'hot' : ''}" x="${(i * bw + 1.5).toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(2, bw - 3).toFixed(1)}" height="${bh.toFixed(1)}" rx="1"></rect>`;
  }).join('')}</svg>`;
}
function barsOutline(count = 24, phase = 0, { minH = 90 } = {}) {
  const key = 'bars:' + count + ':' + phase, wave = skelWave(key, count, .14, .86, 'smooth');
  const spans = wave.map((v) => `<span class="slab ghost"><i style="height:${Math.round(v * 100)}%"></i></span>`).join('');
  return `<div class="slabs ghost${minH ? ' min-h-90' : ''}" data-skel="${esc(key)}" aria-hidden="true">${spans}</div>`;
}
function heatOutline() {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const dayW = skelWave('heat', 7, .35, 1), hourW = skelWave('heat:h', 24, 0, 1);
  return `<div class="heat heat-ghost" data-skel="heat" aria-hidden="true"><span class="lbl"></span>${Array.from({ length: 24 }, (_, h) => `<span class="lbl jc-center">${h % 3 === 0 ? String(h).padStart(2, '0') : ''}</span>`).join('')}`
    + days.map((d, di) => `<span class="lbl">${d}</span>` + Array.from({ length: 24 }, (_, hi) => {
      const a = 0.04 + 0.18 * hourW[hi] * dayW[di];
      return `<span style="opacity:${a.toFixed(2)}"></span>`;
    }).join('')).join('') + '</div>';
}
function fmtElapsed(s) {
  if (s == null || isNaN(s)) return '';
  return s < 10 ? s.toFixed(1) + ' s' : Math.round(s) + ' s';
}
function formatPendingKey(k) {
  if (!k) return '';
  const [r, ...flags] = String(k).split('&');
  return (RANGE_LABEL[r] || r) + (flags.includes('nobots=1') ? ' (no bots)' : '');
}
const ENGINE_NAMES = {
  rollup: 'Pre-aggregated rollup',
  raw: 'Direct SQLite scan',
  cloudflare: 'Cloudflare GraphQL edge',
  live: 'Live ring buffer',
  sqlite: 'SQLite log table',
  compress: 'Precompression worker & store',
  index: 'Storage index scanner',
};
let loadingTimer = 0;
function syncLoadingTicker() {
  const main = document.getElementById('main');
  const active = main && !hidden() && !!main.querySelector('[data-loading-tick]');
  if (active && !loadingTimer) {
    loadingTimer = setInterval(() => {
      const m = document.getElementById('main');
      if (!m || !m.querySelector('[data-loading-tick]')) { clearInterval(loadingTimer); loadingTimer = 0; return; }
      if (hidden() || mainBusy()) return;
      const ae = document.activeElement;
      if (ae && m.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
      render();
    }, 250);
  } else if (!active && loadingTimer) {
    clearInterval(loadingTimer); loadingTimer = 0;
  }
}
/* Detailed real-time query & sampler telemetry replacing opaque loading copy. Settings › Appearance › Detailed
   loaders (off by default): off, a load shows the animated logo only (ldLogo); errors always get the full card. */
const ldErr = (opts) => { const kind = opts.kind || ''; return opts.error || (kind === 'stats' ? D.statsError : (kind ? D.viewErrors[kind] : null)); };
const ldSimple = (opts = {}) => !S.detailedLoaders && !ldErr(opts);
const ldLogo = (opts = {}, label = opts.title) => `<div class="ld-logo${opts.compact ? ' compact' : ''}${opts.overlay ? ' overlay' : ''}" role="status" aria-label="${esc(label || 'Loading')}">${BRAND_LOADER}</div>`;
function progressPanel(opts = {}) {
  if (ldSimple(opts)) return ldLogo(opts, D.viewProgress?.[opts.kind]?.label || opts.title);
  const kind = opts.kind || '';
  const p = opts.progress || (kind ? D.viewProgress[kind] : null) || (kind === 'stats' ? D.statsProgress : null);
  const job = kind ? D.queryJobs[kind] : null;
  const err = ldErr(opts);
  const retryAct = opts.retryAct || (kind === 'stats' ? 'retryStats' : kind ? 'retryView' : '');
  const retryArg = opts.retryArg ?? (retryAct === 'retryView' ? kind : '');
  const cls = 'ld-card' + (opts.compact ? ' compact' : '') + (opts.overlay ? ' overlay' : '') + (err ? ' err' : '');
  const rk = p?.range || (kind === 'history' ? '24h' : statsRange());
  const rangeTxt = opts.rangeLabel || RANGE_LABEL[rk] || rk;
  const db = D.live?.db;
  const estRows = p?.est_rows, dbRows = p?.db_rows ?? db?.rows;

  if (err) {
    return `<div class="${cls}" role="alert">
      <div class="ld-head">
        <span class="ld-title hot">${icon('circle-alert', 'sm')}<span>${esc(opts.errorTitle || opts.title || 'Request failed')}</span></span>
        ${rangeTxt ? `<span class="ld-pill">${esc(rangeTxt)}</span>` : ''}
      </div>
      <div class="ld-detail hot">${esc(err)}</div>
      <div class="ld-foot">
        ${opts.source ? `<span>Source: <b>${esc(opts.source)}</b></span>` : ''}
        ${retryAct ? `<button type="button" class="btn btn-secondary fs-12 px-10 py-4" data-act="${esc(retryAct)}"${retryArg ? ` data-arg="${esc(retryArg)}"` : ''}>${icon('refresh-cw', 'sm')}Retry</button>` : ''}
      </div>
    </div>`;
  }

  const now = Date.now();
  const deltaPoll = job?.progressAt ? Math.max(0, (now - job.progressAt) / 1000) : 0;
  const baseElapsed = p?.elapsed != null ? p.elapsed + deltaPoll : job?.startedAt ? (now - job.startedAt) / 1000 : opts.startedAt ? (now - opts.startedAt) / 1000 : null;
  const stepElapsed = p?.step_elapsed != null ? p.step_elapsed + deltaPoll : null;
  const measured = p && p.total > 0;
  const pct = measured ? Math.min(100, Math.round(p.done * 100 / p.total)) : null;
  const titleText = p?.label || opts.title || 'Waiting for query response';
  const engineKey = p?.engine || opts.engine || '';
  const engineLabel = engineKey ? (ENGINE_NAMES[engineKey] || engineKey) : '';
  const sourceText = p?.source || opts.source || '';
  const detailText = p?.detail || opts.detail || (measured ? '' : 'Contacting server and waiting for first execution step');

  const chips = [];
  if (engineLabel) chips.push(`<span class="ld-chip eng">${esc(engineLabel)}</span>`);
  if (rangeTxt) chips.push(`<span class="ld-chip">${esc(rangeTxt)}</span>`);
  if (p?.bucket_s) chips.push(`<span class="ld-chip">${esc(bucketLabel(p.bucket_s))} buckets</span>`);
  if (p?.host || opts.host) chips.push(`<span class="ld-chip" data-pv="host">host: ${esc(p?.host || opts.host)}</span>`);
  if (p?.nobots) chips.push('<span class="ld-chip">bots excluded</span>');
  if (kind === 'stats' && D.statsPending && D.statsPending !== job?.key) {
    chips.push(`<span class="ld-chip pend">Queued next: ${esc(formatPendingKey(D.statsPending))}</span>`);
  }

  const facts = [];
  if (sourceText) facts.push(`Table / feed: <b>${esc(sourceText)}</b>`);
  if (estRows != null && estRows > 0) facts.push(`Est. range: <b>~${fmt.n(estRows)}</b> rows`);
  if (dbRows != null) facts.push(`DB size: <b>${fmt.n(dbRows)}</b> rows${db?.size ? ' · ' + esc(fmt.bytes(db.size)) : ''}${db?.first ? ' since ' + esc(fmt.date(db.first)) : ''}`);
  if (p?.tiers) facts.push(`Rollup tiers: <b>${fmt.n(p.tiers.days)} d</b> + <b>${fmt.n(p.tiers.hours)} h</b> (via <b>${esc(p.tiers.series_table)}</b>)`);
  if (measured) {
    const rate = p.elapsed > 0.05 ? (p.done / Math.max(p.elapsed, 0.1)).toFixed(1) + ' steps / s' : '';
    facts.push(`Steps: <b>${p.done} / ${p.total}</b>${rate ? ' (' + esc(rate) + ')' : ''}`);
  }
  if (opts.extraFacts) facts.push(...opts.extraFacts);

  const recent = (p?.recent || []).slice((opts.overlay || opts.compact) ? -1 : -3);
  const upcoming = (p?.upcoming || []).slice(0, (opts.overlay || opts.compact) ? 1 : 3);
  const showTrace = opts.showTrace !== false && (recent.length || upcoming.length || p?.label);
  let traceHtml = '';
  if (showTrace && p) {
    traceHtml = `<div class="ld-trace">
      ${recent.map((r) => `<div class="ld-step done">
        <span class="ld-mark" aria-hidden="true">${icon('check', 'sm')}</span>
        <span class="ld-sname">${esc(r.label)}</span>
        <span class="ld-smeta">${r.rows != null ? fmt.n(r.rows) + ' rows · ' : ''}${esc(r.ms)} ms${r.source ? ' · ' + esc(r.source) : ''}</span>
      </div>`).join('')}
      ${p.label ? `<div class="ld-step active">
        <span class="ld-mark" aria-hidden="true">${icon('loader-circle', 'sm spin')}</span>
        <span class="ld-sname">${esc(p.label)}</span>
        <span class="ld-smeta">${sourceText ? esc(sourceText) : ''}${stepElapsed != null ? (sourceText ? ' · ' : '') + esc(fmtElapsed(stepElapsed)) : ''}</span>
      </div>` : ''}
      ${upcoming.map((lbl) => `<div class="ld-step next">
        <span class="ld-mark" aria-hidden="true">·</span>
        <span class="ld-sname">${esc(lbl)}</span>
        <span class="ld-smeta">queued</span>
      </div>`).join('')}
    </div>`;
  }

  return `<div class="${cls}" role="status" data-loading-tick="1">
    <div class="ld-head">
      <span class="ld-title">${icon('loader-circle', 'sm spin')}<span>${esc(titleText)}</span></span>
      <span class="ld-stat">${pct != null ? `<b>${pct}%</b> · ${p.done}/${p.total}` : ''}${pct != null && baseElapsed != null ? ' · ' : ''}${baseElapsed != null ? `<span class="ld-elapsed">${esc(fmtElapsed(baseElapsed))}</span>` : ''}</span>
    </div>
    ${chips.length ? `<div class="ld-tags">${chips.join('')}</div>` : ''}
    <div class="ld-prog ${measured ? 'determinate' : ''}" role="progressbar" aria-label="${esc(titleText)}" ${measured ? `aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"` : ''}><span${measured ? ` style="width:${pct}%"` : ''}></span></div>
    ${p?.engine_reason ? `<div class="ld-reason">${esc(p.engine_reason)}</div>` : ''}
    ${detailText ? `<div class="ld-detail">${esc(detailText)}${stepElapsed != null && stepElapsed >= 1.5 ? ' · step running for ' + esc(fmtElapsed(stepElapsed)) : ''}${baseElapsed != null && baseElapsed >= 5 && engineKey === 'raw' ? ' · large uncached scans automatically switch to rollups above 250,000 rows' : ''}</div>` : ''}
    ${facts.length ? `<div class="ld-facts">${facts.map((f) => `<span>${f}</span>`).join('')}</div>` : ''}
    ${traceHtml}
  </div>`;
}
// The logo loader (motion.css "loading, by scope"): every loading-wrap carries it, CSS shows it only where the
// loading state stands for a whole view; cards keep the progress card's small spinner.
const BRAND_LOADER = '<span class="brand-loader" role="presentation"><svg viewBox="0 0 360 360" aria-hidden="true"><g transform="rotate(-45 180 180)"><rect x="115.8" y="33.85" width="128.4" height="35.3"></rect><rect x="60.15" y="98.1" width="239.7" height="35.3"></rect><rect x="16.25" y="162.35" width="327.5" height="35.3"></rect><rect x="60.15" y="226.6" width="239.7" height="35.3"></rect><rect x="115.8" y="290.85" width="128.4" height="35.3"></rect></g></svg></span>';
const loading = (msg = 'Waiting for server response', opts = {}) => ldSimple({ compact: true, ...opts })
  ? `<div class="loading-wrap logo-only${opts.pad === false ? ' flush' : ''}" role="status" aria-label="${esc(msg)}">${BRAND_LOADER}</div>`
  : `<div class="loading-wrap${opts.pad === false ? ' flush' : ''}">${BRAND_LOADER}${progressPanel({ compact: true, ...opts, title: msg })}</div>`;
const moduleStatus = (msg, ...names) => {
  const failed = names.filter((name) => MOD_ERRORS[name]);
  if (failed.length) return `<div class="empty" role="status">Couldn’t load this panel.
    <button class="pill" data-act="retryModules" data-arg="${failed.join(',')}">Retry</button></div>`;
  return loading(msg, { source: names.join(' & ') + ' module' });
};
const statsLoading = (msg = 'Executing analytics query', opts = {}) => ldSimple({ kind: 'stats', ...opts })
  ? `<div class="loading-wrap logo-only" role="status" aria-label="${esc(msg)}">${BRAND_LOADER}</div>`
  : `<div class="loading-wrap">${BRAND_LOADER}${progressPanel({ kind: 'stats', source: 'req & rollups', ...opts, title: msg })}</div>`;
const emptyMessage = (msg) => `<div class="empty">${esc(msg)}</div>`;
function ghostRows(cols, count = 4, hints = [], aligns = null) {
  return Array.from({ length: count }, (_, ri) => `<div class="trow ghost-row" style="grid-template-columns:${cols}" aria-hidden="true">${hints.map((h, ci) => `<span class="${(aligns ? aligns[ci] : ci >= hints.length - 1) ? 'r' : ''}">${ri === 0 && h ? esc(h) : '·'}</span>`).join('')}</div>`).join('');
}
function topFilesLoading() {
  const cols = 'minmax(110px, 1fr) minmax(150px, 1.7fr) 70px 80px';
  return `${topFilesHead()}
    <div class="tf-loading">${progressPanel({
      kind: 'stats', compact: true, title: 'Ranking top requested files',
      source: 'req & rollup_path', detail: 'Aggregating successful 2xx & 3xx responses by path and host', showTrace: false,
    })}</div>
    <div class="tf-ghost-list" aria-hidden="true">${Array.from({ length: 5 }, (_, i) => `<div class="tf-grid ghost-row" style="grid-template-columns:${cols}">
      <span class="tf-cell dim">·</span><span class="tf-cell dim">${i === 0 ? 'Waiting for path aggregation…' : '·'}</span><span class="tf-cell tf-value dim">—</span><span class="tf-cell tf-value dim">—</span>
    </div>`).join('')}</div>`;
}
// a set-row whose switch is greyed out in neither state: the page is still loading its state
const loadingRow = (title, desc) => `<div class="set-row"><div class="min-w0"><div class="h800">${esc(title)}</div>
  <div class="small dim">${esc(desc)}</div></div><div class="set-ctl">${icon('loader-circle', 'spin')}
  <label class="sw" style="opacity:.45;cursor:default"><input type="checkbox" disabled><b></b></label></div></div>`;
const emptyState = (ic, title, text, extra = '') => `<div class="empty big">${icon(ic, 'xl')}<div class="h800 fs-15 c-text">${esc(title)}</div><div>${esc(text)}</div>${extra}</div>`;

/* ------------------------------------------------------------------ data */

async function get(url, { signal } = {}) {
  const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal });
  if (r.status === 401) { location.href = '/login'; throw new Error('login required'); }
  if (r.status === 428) { location.href = '/privacy'; throw new Error('privacy notice acceptance required'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
  const j = await r.json();
  pvLearn(j); // privacy mode: the names, paths and hosts in the answer are known before anything is drawn
  return j;
}
async function post(url, body, { signal } = {}) {
  const r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Strata': '1' }, body: JSON.stringify(body || {}), signal });
  if (r.status === 401) { location.href = '/login'; throw new Error('login required'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 428) { location.href = '/privacy'; throw new Error('privacy notice acceptance required'); }
  if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.data = j; throw e; } // data: e.g. self_ban (control.js)
  pvLearn(j);
  return j;
}
// Presence belongs to the whole dashboard, including sessions that never open Team.
function startPresence() {
  const tab = Math.random().toString(36).slice(2, 12);
  const idleAfter = 5 * 60 * 1000;
  let lastInput = Date.now(), lastSent = '', timer = 0;
  async function beat() {
    clearTimeout(timer);
    timer = setTimeout(beat, 30000);
    const state = document.visibilityState === 'visible' && Date.now() - lastInput < idleAfter ? 'active' : 'idle';
    lastSent = state;
    try {
      const r = await post('/api/presence', { tab, state });
      D.presence = r.presence || {};
      if (r.unread) D.office.unread = r.unread;
      if (S.view === 'office' || S.view === 'accounts') render(true);
      else renderNav();
    } catch (e) {
      if (/not found|permission|access/i.test(e.message)) {
        lastSent = 'off'; clearTimeout(timer); timer = setTimeout(beat, 600000);
      }
    }
  }
  const wake = () => { lastInput = Date.now(); if (lastSent === 'idle') beat(); };
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => addEventListener(ev, wake, { passive: true, capture: true }));
  let moveAt = 0;
  addEventListener('pointermove', () => { const now = Date.now(); if (now - moveAt > 5000) { moveAt = now; wake(); } }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') lastInput = Date.now();
    if (lastSent !== 'off') beat();
  });
  addEventListener('pagehide', () => {
    fetch('/api/presence', { method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Strata': '1' }, body: JSON.stringify({ tab, leave: true }) }).catch(() => {});
  });
  beat();
}
// Activity telemetry deliberately records view names and semantic action IDs only; it never records form values,
// keystrokes, clipboard payloads, editor contents, passwords or one-time codes.
let auditEvents = [], auditTimer = 0, auditCurrentView = '', auditViewAt = 0;
function auditQueueEvent(kind, target, seconds) {
  const clean = String(target || '').replace(/[^A-Za-z0-9:_./-]/g, '').slice(0, 120);
  if (!clean) return;
  auditEvents.push({ kind, target: clean, ...(seconds == null ? {} : { seconds }) });
  if (auditEvents.length >= 40) auditFlush();
  else if (!auditTimer) auditTimer = setTimeout(() => { auditTimer = 0; auditFlush(); }, 900);
}
function auditFlush(keepalive = false) {
  clearTimeout(auditTimer); auditTimer = 0;
  if (!auditEvents.length) return;
  const batch = auditEvents.splice(0, 100);
  // delivered only on a 2xx: a server error or a network failure puts the batch back for the next flush (at most 200
  // events wait, in memory only); a 4xx is final, retrying would be refused the same way
  const requeue = () => { auditEvents = batch.concat(auditEvents).slice(-200); };
  fetch('/api/audit/events', { method: 'POST', credentials: 'same-origin', keepalive,
    headers: { 'Content-Type': 'application/json', 'X-Strata': '1' }, body: JSON.stringify({ events: batch })
  }).then(r => { if (r.status >= 500) requeue(); else if (!r.ok) console.warn('activity events refused:', r.status); })
    .catch(requeue);
}
function auditView(view) {
  if (!view || view === auditCurrentView) return;
  if (auditCurrentView && auditViewAt) auditQueueEvent('view-duration', auditCurrentView, Math.round((Date.now() - auditViewAt) / 1000));
  auditCurrentView = view; auditViewAt = Date.now();
  auditQueueEvent('view', view);
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#app, #overlay')) return;
  const el = e.target.closest('[data-act]');
  const target = el ? 'action:' + el.dataset.act : e.target.closest('[id]') ? 'element:' + e.target.closest('[id]').id : 'element:' + e.target.tagName.toLowerCase();
  auditQueueEvent('click', target);
}, true);
document.addEventListener('change', (e) => {
  if (!e.target.closest('#app, #overlay')) return;
  const el = e.target, key = el.dataset.change || el.id || el.name || el.tagName.toLowerCase();
  auditQueueEvent('change', 'field:' + key);
}, true);
document.addEventListener('DOMContentLoaded', () => {
  const overlay = $('#overlay');
  if (!overlay || !window.MutationObserver) return;
  let wasOpen = !!overlay.firstElementChild;
  new MutationObserver(() => {
    const open = !!overlay.firstElementChild;
    if (open !== wasOpen) { auditQueueEvent('overlay', open ? 'overlay:open' : 'overlay:close'); wasOpen = open; }
  }).observe(overlay, { childList: true, subtree: false });
});
window.addEventListener('beforeunload', () => auditFlush(true));
const hidden = () => S.hiddenPause && document.visibilityState === 'hidden';
const makeProgressId = () => {
  const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};
/* Polls /api/stats/progress while long analytics/report requests run so loading views stay truthful. */
async function trackedGet(kind, url, { key = '', onProgress, isStale } = {}) {
  const id = makeProgressId();
  const fullUrl = `${url}${url.includes('?') ? '&' : '?'}progress=${id}`;
  const job = { id, kind, key, url, startedAt: Date.now(), progressAt: 0, polls: 0 };
  D.queryJobs[kind] = job;
  D.viewErrors[kind] = null;
  D.viewProgress[kind] = null;
  if (kind === 'stats') { D.statsError = null; D.statsProgress = null; }
  let tracking = true, timer = 0;
  const track = async () => {
    if (!tracking) return;
    try {
      const p = await get('/api/stats/progress?id=' + id);
      if (tracking && (!isStale || !isStale())) {
        job.polls++;
        if (p && p.available) {
          job.progressAt = Date.now();
          D.viewProgress[kind] = p;
          if (kind === 'stats') D.statsProgress = p;
          if (onProgress) onProgress(p);
          else render();
        }
      }
    } catch { /* main request reports its own errors */ }
    if (tracking) timer = setTimeout(track, job.polls < 4 ? 150 : 350);
  };
  timer = setTimeout(track, 120);
  try {
    return await get(fullUrl);
  } finally {
    tracking = false;
    clearTimeout(timer);
    if (D.queryJobs[kind] === job) delete D.queryJobs[kind];
    if (!isStale || !isStale()) {
      D.viewProgress[kind] = null;
      if (kind === 'stats') D.statsProgress = null;
    }
  }
}
let insightsInFlight = false;
async function pollInsights() {
  if (insightsInFlight) return;
  const curKey = () => `${statsRange()}${S.nobots ? '&nobots=1' : ''}`;
  const key = curKey();
  insightsInFlight = true;
  try {
    const res = await trackedGet('insights', `/api/insights?range=${key}`, {
      key,
      isStale: () => key !== curKey(),
      onProgress: () => { if (!D.insights || D.insights.range !== statsRange()) render(); },
    });
    if (key === curKey()) { D.insights = res; render(); }
  } catch (e) {
    if (key === curKey() && (!D.insights || D.insights.range !== statsRange())) { D.viewErrors.insights = e.message || 'Request failed'; render(); }
  } finally {
    insightsInFlight = false;
    if (key !== curKey()) pollInsights();
  }
}
let compInFlight = false;
async function pollCompression() {
  if (compInFlight) return;
  const range = statsRange();
  compInFlight = true;
  try {
    const res = await trackedGet('compression', `/api/compression?range=${range}`, {
      key: range,
      isStale: () => range !== statsRange(),
      onProgress: () => { if (!D.comp || D.comp.range !== statsRange()) render(); },
    });
    if (range === statsRange()) { D.comp = res; render(); }
  } catch (e) {
    if (range === statsRange() && (!D.comp || D.comp.range !== statsRange())) { D.viewErrors.compression = e.message || 'Request failed'; render(); }
  } finally {
    compInFlight = false;
    if (range !== statsRange()) pollCompression();
  }
}
let online = true;
let ping = null; // ms, round trip of the last /api/live poll (null when not measured)
window.addEventListener('online', () => renderNav());
window.addEventListener('offline', () => renderNav());
async function pollLive() {
  if (!S.paused && !hidden()) {
    const hadMe = !!D.me;
    if (!D.me || Date.now() - (D.meAt || 0) > 30000) { // permissions rarely change; the server enforces them anyway
      await loadMe();
    }
    const analytics = !D.me || D.me.role === 'root' || D.me.role === 'admin' ||
      (D.me.capabilities || []).includes('*') || (D.me.capabilities || []).includes('analytics.read');
    if (analytics) {
      const t0 = performance.now();
      try { D.live = await get('/api/live'); D.liveError = null; online = true; ping = Math.max(1, Math.round(performance.now() - t0)); } catch (e) { D.liveError = e.message || 'Request failed'; online = false; ping = null; }
    } else { D.live = null; online = true; ping = null; }
    if (D.me) {
      const accessible = navLeaves(visibleNav().flatMap(([, ids]) => ids));
      // permissions decide, not the sidebar: Upload and hidden views are not listed there
      if (!canSeeView(S.view)) { S.view = accessible[0] || 'settings'; persist(); auditView(S.view); }
    }
    renderNav();
    render(!hadMe && !!D.me && S.view === 'settings');
  }
  setTimeout(pollLive, S.rate);
}
let statsInFlight = false;
async function pollStats() {
  if (D.me && D.me.role !== 'root' && D.me.role !== 'admin' && !(D.me.capabilities || []).includes('analytics.read') && !(D.me.capabilities || []).includes('*')) return;
  const key = () => `${statsRange()}${S.nobots ? '&nobots=1' : ''}${S.includeEdge === false ? '&edge=0' : ''}`;
  const requested = key();
  if (statsInFlight) { D.statsPending = requested; render(); return; }
  D.statsPending = null;
  statsInFlight = true;
  try {
    const s = await trackedGet('stats', `/api/stats?range=${requested}`, {
      key: requested,
      isStale: () => requested !== key(),
      onProgress: () => { if (!statsReady()) render(); },
    });
    if (requested === key()) { D.stats = s; D.statsError = null; D.viewErrors.stats = null; render(); }
  } catch (e) {
    if (requested === key()) { D.statsError = e.message || 'Request failed'; D.viewErrors.stats = D.statsError; render(); }
  } finally {
    statsInFlight = false;
    if (requested !== key()) pollStats();
    else D.statsPending = null;
  }
}
function reqParams(extra = {}) {
  const p = { limit: 250, scope: S.scope, q: S.q, ip: S.ipFilter };
  Object.entries(S.rf).forEach(([k, v]) => { if (v) p[k] = v; });
  Object.assign(p, extra);
  return Object.entries(p).filter(([, v]) => v !== '' && v != null).map(([k, v]) => k + '=' + enc(v)).join('&');
}
let reqSeq = 0;
async function pollRequests(force) {
  if (D.me && D.me.role !== 'root' && D.me.role !== 'admin' && !(D.me.capabilities || []).includes('analytics.visitors') && !(D.me.capabilities || []).includes('*')) return;
  if (S.view !== 'requests' || ((S.paused || hidden()) && !force)) return;
  if (D.req && D.req.older && !force) return; // the user is paging back: keep their rows
  const seq = ++reqSeq;
  if (!D.req) { D.reqStartedAt = Date.now(); D.viewErrors.requests = null; }
  try {
    const r = await get('/api/requests?' + reqParams());
    if (seq !== reqSeq) return;
    const prev = D.maxId;
    D.fresh = new Set(prev ? r.rows.filter((x) => x.id > prev).map((x) => x.id) : []);
    D.maxId = r.rows.reduce((m, x) => Math.max(m, x.id), prev);
    D.req = r;
    D.reqStartedAt = 0; D.viewErrors.requests = null;
    render();
    D.fresh = new Set();
  } catch (e) {
    if (!D.req && seq === reqSeq) { D.viewErrors.requests = e.message || 'Request failed'; render(); }
  }
}
async function loadOlder() {
  if (!D.req || !D.req.cursor) return;
  try {
    const r = await get('/api/requests?' + reqParams({ before: D.req.cursor, limit: 500 }));
    D.req = { rows: D.req.rows.concat(r.rows), more: r.more, cursor: r.cursor, older: true };
    render(true);
  } catch (e) { note(e.message, { err: true }); }
}
let histInFlight = false;
async function pollHistory() {
  if (histInFlight) return;
  histInFlight = true;
  try {
    D.hist = await trackedGet('history', '/api/history', {
      onProgress: () => { if (!D.hist) render(); },
    });
    render();
  } catch (e) {
    if (!D.hist) { D.viewErrors.history = e.message || 'Request failed'; render(); }
  } finally { histInFlight = false; }
}
let edgeInFlight = false;
const wantsEdge = () => canSeeView('edge') && (S.view === 'edge' || (S.vitals || []).includes('edge'));
async function pollEdge(force) {
  if (edgeInFlight) return;
  edgeInFlight = true;
  try {
    const url = '/api/edge' + (force ? '?force=1' : '');
    D.edge = await (S.view === 'edge' ? trackedGet('edge', url, {
      onProgress: () => { if (!D.edge && S.view === 'edge') render(); },
    }) : get(url));
    D.viewErrors.edge = null;
    render();
  } catch (e) {
    if (!D.edge) { D.viewErrors.edge = e.message || 'Request failed'; render(); }
  } finally { edgeInFlight = false; }
}
async function loadIp(ip) {
  D.ip = null;
  try { const r = await get('/api/ip?ip=' + enc(ip)); if (S.selRow && S.selRow.ip === ip) { D.ip = r; render(); } } catch { /* ignore */ }
}
function refreshForView() {
  if (S.view === 'requests') pollRequests(true);
  if (S.view === 'history') pollHistory();
  if (wantsEdge() && !D.edge) pollEdge();
  if (VIEW_REFRESH[S.view]) VIEW_REFRESH[S.view]();
  if (S.view === 'insights') pollInsights();
  if (S.view === 'compression') pollCompression();
}

/* ------------------------------------------------------------------ chrome */

/* ------------------------------------------------------------------ Dynamic alerts (Dynamic Component Attention)
   Settings › Warnings › Dynamic alerts (S.dca, <html data-attn="on|off">). healthSev() is the one place that decides
   what is wrong right now and how badly; the sidebar badges, the status strip under the header, the vitals tiles and the
   Summary's diagnostic cards all read it, and dashboard.css turns data-sev="crit" | "warn" into emphasis. Healthy diagnostics
   step back (data-kind="health", the Summary's data-tier="support" row). With the setting off nothing here is emitted.
   An issue has a key ('tunnel-down', 'origin:<hostname>', 'errors-warn' ...; severity is part of the key, so a warning that turns
   critical is a new issue). Acknowledge (S.attnAck) = "I know": it stops shouting until the problem is gone, and the next time
   it happens it is new. Ignore (S.attnIgnore) = silence that issue until it is restored (strip, Settings). Both work on one
   issue (its buttons) or on everything in the strip (Acknowledge / Ignore). Silenced issues are listed, never silently lost. */
const worstOf = (...a) => (a.includes('crit') ? 'crit' : a.includes('warn') ? 'warn' : '');
const ATTN_LABEL = { 'tunnel-down': 'Tunnel is down', 'tunnel-edges': 'Tunnel below 4 edges', caddy: 'Caddy is unreachable', 'storage-off': 'Storage offline', 'storage-full': 'Storage nearly full',
  'alerts-crit': 'Critical alerts', 'alerts-open': 'Open alerts', 'errors-crit': 'High error rate', 'errors-warn': 'Raised error rate', 'latency-crit': 'Very slow origin',
  'latency-warn': 'Slow origin', cpu: 'Host CPU high', memory: 'Host memory high' };
// a hostname ignored from the Origins table (right-click) or the strip: greyed out there, left out of "N down" and of the alerts
const originIgnored = (h) => (S.attnIgnore || []).includes('origin:' + h);
const attnLabel = (k) => (k.startsWith('origin:') ? 'Origin ' + k.slice(7) + ' is down' : ATTN_LABEL[k] || k);
function healthSev() {
  const L = D.live, out = { map: {}, items: [], silenced: 0, keys: new Set(), worst: '' };
  if (!S.dca || !L) return out;
  const issues = [];
  const add = (key, comp, sev, text, view, extra) => issues.push({ key, comp, sev, text, view, ...extra });
  const t = L.tunnel || {}, c = L.caddy || {}, h = L.host || {}, a = L.alerts || {}, w = L.win || {};
  const ttfb = L.win5?.ttfb?.p95_ms;
  const down = (L.origins || []).filter((o) => o.ok === false), off = (L.storage || []).filter((s) => !s.ok);
  const s = (n) => (n === 1 ? '' : 's');
  if (t.up === false) add('tunnel-down', 'tunnel', 'crit', 'Tunnel is down', 'tunnel');
  else if (t.up && t.ha != null && t.ha < 4) add('tunnel-edges', 'tunnel', 'warn', `Tunnel on ${t.ha} of 4 edges`, 'tunnel');
  if (c.up === false) add('caddy', 'caddy', 'crit', 'Caddy is unreachable', 'system');
  for (const o of down) add('origin:' + o.hostname, 'origins', 'crit', `${o.hostname} is down`, 'origins', { group: 'origins', name: o.hostname });
  if (off.length) add('storage-off', 'storage', 'crit', 'Storage offline', 'origins');
  if (a.critical) add('alerts-crit', 'alerts', 'crit', `${a.critical} critical alert${s(a.critical)}`, 'alerts');
  else if (a.warning) add('alerts-open', 'alerts', 'warn', `${a.warning} alert${s(a.warning)} open`, 'alerts');
  if (w.err_pct >= 5) add('errors-crit', 'errors', 'crit', `High Error rate (${fmt.n1(w.err_pct)} %)`, 'requests');
  else if (w.err_pct >= 1) add('errors-warn', 'errors', 'warn', `High Error rate (${fmt.n1(w.err_pct)} %)`, 'requests');
  if (ttfb > 1500) add('latency-crit', 'latency', 'crit', `Slow origin · p95 TTFB ${fmt.ms(ttfb)}`, 'latency');
  else if (ttfb > 600) add('latency-warn', 'latency', 'warn', `Slow origin · p95 TTFB ${fmt.ms(ttfb)}`, 'latency');
  if (h.cpu >= 90) add('cpu', 'cpu', 'warn', `Host CPU ${fmt.pct(h.cpu)}`, 'system');
  if (h.mem_total && share(h.mem_used, h.mem_total) >= 92) add('memory', 'memory', 'warn', `Host memory ${fmt.pct(share(h.mem_used, h.mem_total))}`, 'system');
  const full = (L.storage || []).filter((x) => x.ok && x.total && share(x.used, x.total) >= 92);
  if (full.length && !off.length) add('storage-full', 'storage', 'warn', `Storage ${fmt.pct(share(full[0].used, full[0].total))} full`, 'origins');
  const ign = new Set(S.attnIgnore || []), ack = S.attnAck || {}, origins = { sev: 'crit', view: 'origins', keys: [], names: [] };
  for (const i of issues) {
    out.keys.add(i.key);
    if (ign.has(i.key) || Object.hasOwn(ack, i.key)) { out.silenced++; continue; }
    out.map[i.comp] = worstOf(out.map[i.comp], i.sev);
    if (i.group === 'origins') { origins.keys.push(i.key); origins.names.push(i.name); } else out.items.push({ sev: i.sev, text: i.text, view: i.view, keys: [i.key] });
  }
  if (origins.keys.length) {
    const n = origins.keys.length;
    out.items.push({ sev: 'crit', text: `${n} origin${s(n)} down`, view: 'origins', keys: origins.keys, names: origins.names.slice(0, 2), more: Math.max(0, n - 2) });
  }
  out.map.host = worstOf(out.map.cpu, out.map.memory);
  out.items.sort((x, y) => (x.sev === 'crit' ? 0 : 1) - (y.sev === 'crit' ? 0 : 1));
  out.worst = worstOf(...out.items.map((i) => i.sev));
  return out;
}
// which views need attention (sidebar entries and the tab row of a hub); empty with dynamic alerts off
function viewSev() {
  if (!S.dca) return {};
  const m = healthSev().map;
  return { tunnel: m.tunnel, origins: worstOf(m.origins, m.storage), alerts: m.alerts, latency: m.latency, system: worstOf(m.host, m.caddy), requests: m.errors };
}
// the Health group shows a broken heart while something it holds is down (origins, tunnel, storage, Caddy)
const viewIcon = (id) => {
  if (!S.dca || id !== 'health') return VIEWS[id][2];
  const m = healthSev().map;
  return worstOf(m.tunnel, m.origins, m.storage, m.caddy) === 'crit' ? 'heart-crack' : VIEWS[id][2];
};
// the status strip under the header: one slim row, only while an active warning needs attention; an entry opens the view that
// explains it, its check / eye-off buttons acknowledge / ignore just that one, Acknowledge / Ignore act on all of them.
// Silenced warnings are only counted here; they are listed and restored in Settings › Warnings (warningsPanel()).
function renderAttn() {
  const vit = $('#telemetry');
  if (!vit) return;
  let el = $('#attn');
  if (!el) { el = document.createElement('div'); el.id = 'attn'; el.className = 'attn'; el.setAttribute('role', 'status'); vit.before(el); }
  const hs = healthSev();
  if (S.dca && D.live) { // an acknowledgement ends with the problem
    const gone = Object.keys(S.attnAck || {}).filter((k) => !hs.keys.has(k));
    if (gone.length) { gone.forEach((k) => delete S.attnAck[k]); persist(); }
  }
  el.hidden = !hs.items.length;
  el.dataset.sev = hs.worst;
  if (el.hidden) { patch(el, ''); return; }
  const host = (n) => `<span class="attn-n" data-pv="host">${esc(n)}</span>`;
  const chip = (i) => {
    const ok = VIEWS[i.view] && canSeeView(i.view), keys = esc(i.keys.join('|'));
    const names = i.names && i.names.length ? ` <span>${i.names.map(host).join(', ')}${i.more ? ` <span class="attn-n">+${i.more} more</span>` : ''}</span>` : '';
    return `<span class="attn-i" data-sev="${i.sev}"><button class="attn-go" ${ok ? `data-act="go" data-arg="${i.view}" title="Open ${esc(VIEWS[i.view][0])}"` : 'tabindex="-1"'}>${esc(i.text)}${names}${ok ? icon('chevron-right', 'sm') : ''}</button>
      <button class="attn-b" data-act="attnAck" data-arg="${keys}" title="Acknowledge: Suppress alert(s) until the problem is resolved or the failure is repeated">${icon('check', 'sm')}</button>
      <button class="attn-b" data-act="attnIgnore" data-arg="${keys}" title="Ignore: silence this until you restore it in Settings › Warnings">${icon('eye-off', 'sm')}</button></span>`;
  };
  patch(el, `<div class="attn-row"><span class="attn-ic">${icon(hs.worst === 'crit' ? 'circle-alert' : 'triangle-alert')}</span><b class="attn-t">${hs.worst === 'crit' ? 'Warning!' : 'Info:'}</b>
    ${hs.items.map(chip).join('')}
    <span class="attn-end"><button class="attn-w" data-act="attnAck" data-arg="all" title="Acknowledge all warnings">${icon('check', 'sm')}Acknowledge All</button>
      <button class="attn-w" data-act="attnIgnore" data-arg="all" title="Ignore all warnings until restored">${icon('eye-off', 'sm')}Ignore All</button>
      ${hs.silenced ? `<button class="attn-w ghost" data-act="setTab" data-arg="warnings" title="List and restore them in Settings › Warnings">${hs.silenced} silenced${icon('chevron-right', 'sm')}</button>` : ''}</span></div>`);
}
/* Settings › Warnings: what the status strip shows now (acknowledge / ignore each) and every silenced warning, with whether it
   is happening right now and a button that restores it. Labels come from the issue key, so a warning that is not happening any
   more still has a name. Hostnames are tagged for privacy mode. */
function warningsPanel(row) {
  const hs = healthSev(), live = !!D.live && S.dca;   // with attention off nothing is evaluated, so no "happening now"
  const label = (k) => (k.startsWith('origin:') ? `Origin <span data-pv="host">${esc(k.slice(7))}</span> is down` : esc(attnLabel(k)));
  const sevOf = (k) => (/-crit$|^tunnel-down$|^caddy$|^storage-off$|^origin:/.test(k) ? 'crit' : 'warn');
  const wrow = (k, title, desc, ctl) => `<div class="set-row warn-row" data-sev="${sevOf(k)}"><div class="min-w0"><div class="h800"><i class="warn-dot"></i><span class="min-w0">${title}</span></div>
    <div class="small dim">${desc}</div></div><div class="set-ctl">${ctl}</div></div>`;
  const now = (k) => (!live ? '' : hs.keys.has(k) ? ' · <b class="warn-now">happening now</b>' : ' · not happening now');
  const ign = (S.attnIgnore || []).slice(), ack = Object.keys(S.attnAck || {});
  const silenced = ign.map((k) => wrow(k, label(k), 'Ignored · stays quiet until you restore it' + now(k),
      `<button class="pill" data-act="attnUndo" data-arg="${esc(k)}" title="Show this warning again">${icon('undo-2', 'sm')}Restore</button>`))
    .concat(ack.filter((k) => !ign.includes(k)).map((k) => wrow(k, label(k), 'Acknowledged · shows again as new if it goes away and comes back' + now(k),
      `<button class="pill" data-act="attnUndo" data-arg="${esc(k)}" title="Show this warning again now">${icon('undo-2', 'sm')}Restore</button>`)));
  const active = hs.items.flatMap((i) => i.keys.map((k) => wrow(k, label(k), i.keys.length > 1 ? esc(i.text) : 'In the status strip under the header',
    `<button class="pill" data-act="attnAck" data-arg="${esc(k)}" title="Acknowledge: Suppress alert(s) until the problem is resolved or the failure is repeated">${icon('check', 'sm')}Acknowledge</button>
     <button class="pill" data-act="attnIgnore" data-arg="${esc(k)}" title="Ignore: silence this until you restore it in Settings › Warnings">${icon('eye-off', 'sm')}Ignore</button>`)));
  const sw = row('Dynamic alerts', S.dca
      ? 'On: a strip under the header lists what needs attention, and the sidebar, tiles, cards and table rows take its colour while healthy diagnostics step back.'
      : 'Off: the dashboard behaves as it did before: no strip and no extra colouring; only the sidebar badges (“3 down”) and the tables show problems. Ignored hostnames stay grey.',
    toggle(S.dca, 'setDca'));
  return `<section class="panel span2">
      <div class="ph"><h5>${icon('triangle-alert')}Warnings</h5><span class="small dim">${S.syncPrefs ? '(synced to account)' : 'saved in this browser'}</span></div>
      ${sw}
      <p class="small dim set-lead"><b>Acknowledge</b> one when you know about it: it stays quiet while the problem lasts and comes back as new the next time it happens. <b>Ignore</b> one to keep it quiet until you restore it here; right-click a hostname in Health › Origins to ignore it there.</p>
      ${S.dca ? `<div class="set-cat cap">Active:</div>${active.join('') || `<div class="empty small">${live ? 'No active alerts - Herbie is happy!' : 'Waiting for data…'}</div>`}` : ''}
      <div class="set-cat cap">Silenced${silenced.length ? ' · ' + silenced.length : ''}</div>
      ${silenced.join('') || '<div class="empty small">...None</div>'}
      ${silenced.length > 1 ? `<div class="act-row"><button class="pill" data-act="attnRestore">${icon('rotate-ccw', 'sm')}Restore all</button></div>` : ''}
    </section>`;
}

const attnKeys = (arg) => (arg === 'all' ? healthSev().items.flatMap((i) => i.keys) : String(arg).split('|'));

function navItem(id, badge, alert, cls = '', act = 'go', sev = '') {
  const on = S.view === id || hubOf(S.view) === id;
  return `<button class="nav-item ${cls} ${on ? 'on' : ''}" data-nav-category="${hubOf(id) || id}"${sev ? ` data-sev="${sev}"` : ''} data-act="${act}" data-arg="${id}" data-menu="navitem" data-arg2="${id}" title="${esc(VIEWS[id][0])}"${on ? ' aria-current="page"' : ''}>
    <span class="mark"></span>${icon(VIEWS[id][2])}<span>${VIEWS[id][0]}</span><span class="badge ${alert ? 'alert' : ''}">${esc(badge ?? '')}</span></button>`;
}
// a hub is a drop-down in the sidebar: its header (chevron) folds its views in and out; open unless folded by hand
const navOpen = (h) => S.navOpen?.[h] ?? true;
function navHub(h, b, alert, sev = {}) {
  const tabs = hubTabs(h);
  if (tabs.length < 2) return navItem(h, b[h], alert[h], '', 'go', sev[h]);
  const open = navOpen(h), here = hubOf(S.view) === h;
  return `<div class="nav-group" id="navgrp-${h}"><button class="nav-item nav-drop ${here && !open ? 'on' : ''}" data-nav-category="${h}"${sev[h] ? ` data-sev="${sev[h]}"` : ''} data-act="navToggle" data-arg="${h}" aria-expanded="${open}" title="${open ? 'Fold' : 'Unfold'} ${esc(VIEWS[h][0])}">
    <span class="mark"></span>${icon(viewIcon(h))}<span>${esc(VIEWS[h][0])}</span><span class="badge ${!open && alert[h] ? 'alert' : ''}">${open ? '' : esc(b[h] ?? '')}</span>${icon(open ? 'chevron-down' : 'chevron-right', 'chev')}</button>
    ${open ? tabs.map((v) => navItem(v, b[v], alert[v], 'nav-child', 'go', sev[v])).join('') : ''}</div>`;
}
// a view shows when the account holds any of its capabilities (the server enforces each request separately)
const VIEW_NEEDS = { summary: ['analytics.read'], requests: ['analytics.visitors'], logs: ['logs.runtime', 'logs.access', 'audit.read'],
  content: ['analytics.read'], visitors: ['analytics.visitors'], insights: ['analytics.read'], tunnel: ['analytics.read'],
  origins: ['analytics.read'], files: ['files.read'], upload: ['files.upload'], analyze: ['files.analyze'],
  serving: ['serving.read'], blacklist: ['serving.blacklist'], challenger: ['security.bots'], links: ['serving.read', 'serving.links'], alerts: ['alerts.read'],
  network: ['network.read'], media: ['media.read'], compression: ['analytics.read'], security: ['analytics.visitors'],
  latency: ['analytics.read'], history: ['analytics.read'], edge: ['analytics.read'], system: ['system.read'],
  accounts: ['accounts.manage'], ide: ['code.read'], office: ['office.view'], webhooks: ['mail.manage'] };
function canSeeView(v) {
  const caps = D.me && Array.isArray(D.me.capabilities) ? new Set(D.me.capabilities) : null;
  const need = VIEW_NEEDS[v];
  return !caps || !need || need.some((c) => caps.has(c));
}
const canSeeEntry = (id) => (HUBS[id] ? hubTabs(id).length > 0 : canSeeView(id));
// sidebar entries (views and hubs) by group; pinned and hidden apply to entries
function visibleNav() {
  const hiddenV = new Set(S.navHidden || []);
  const groups = [];
  if ((S.navPinned || []).length) groups.push(['Pinned', S.navPinned.filter((v) => VIEWS[v] && canSeeEntry(v))]);
  for (const [title, ids] of NAV_GROUPS) groups.push([title, ids.filter((v) => !hiddenV.has(v) && !(S.navPinned || []).includes(v) && canSeeEntry(v))]);
  groups.push(['', ['settings']]);
  return groups.filter((g) => g[1].length);
}
let lastNavView = null;
function autoLabel(root = document) {
  root.querySelectorAll('button[title]:not([aria-label]), a[title]:not([aria-label])').forEach((el) => {
    if (!el.textContent.trim() && el.getAttribute('title')) el.setAttribute('aria-label', el.getAttribute('title'));
  });
}
function renderNav() {
  const L = D.live, st = D.stats, t = L?.tunnel;
  const originsDown = (L?.origins || []).filter((o) => o.ok === false && !originIgnored(o.hostname)).length + (L?.storage || []).filter((s) => !s.ok).length;
  const b = {
    requests: L ? fmt.n(L.win5.reqs) : '',
    content: st ? fmt.n(st.totals.paths) : '',
    visitors: st ? fmt.n(st.totals.uniq) : '',
    tunnel: t?.up ? `${t.ha}/4` : 'down',
    origins: L ? (originsDown ? originsDown + ' down' : 'ok') : '',
    security: st ? fmt.n(st.scanners.length) : '',
    latency: st ? fmt.ms(st.totals.p95) : '',
    edge: D.edge && !D.edge.configured ? 'setup' : '',
    challenger: D.me ? (D.me.bots ? 'on' : 'off') : '',
    compression: L?.compress?.running ? 'running' : st && st.totals.reqs ? fmt.pct(share(st.totals.encoded, st.totals.reqs)) : '',
  };
  const alert = { tunnel: t && (!t.up || t.ha < 4), origins: originsDown > 0, security: st && st.scanners.length > 0 };
  for (const f of NAV_BADGES) { try { const x = f(); Object.assign(b, x.badges || {}); Object.assign(alert, x.alerts || {}); } catch { /* module not ready */ } }
  const hs = healthSev(), sev = viewSev();
  if (S.dca) { alert.tunnel = !!hs.map.tunnel; alert.origins = !!(hs.map.origins || hs.map.storage); } // a silenced issue stops looking like an alert
  // a hub shows the badge of a tab that needs attention, else its first tab's
  for (const h of Object.keys(HUBS)) {
    const tabs = hubTabs(h), hot = tabs.find((v) => alert[v] && b[v]);
    b[h] = b[hot || tabs[0]]; alert[h] = tabs.some((v) => alert[v]);
    if (S.dca) sev[h] = worstOf(...tabs.map((v) => sev[v]));
  }
  const navEl = $('#nav');
  const navTop = navEl ? navEl.scrollTop : 0;
  const head = (title) => title ? `<div class="cap nav-h">${esc(title)}</div>` : '';
  patch(navEl, visibleNav().map(([title, ids], gi) => `<div class="${gi ? 'nav-deep' : ''}">${head(title)}` +
    ids.map((id) => HUBS[id] ? navHub(id, b, alert, sev) : navItem(id, b[id], alert[id], '', 'go', sev[id])).join('') + '</div>').join(''));
  if (navEl && navTop > 0) navEl.scrollTop = navTop;
  if (navEl && lastNavView !== S.view) {
    const firstRender = lastNavView === null;
    lastNavView = S.view;
    if (!firstRender) {
      requestAnimationFrame(() => { navEl.querySelector('.nav-item.on')?.scrollIntoView({ block: 'nearest' }); });
    }
  }
  autoLabel(navEl);

  const c = $('#conn');
  const up = online && navigator.onLine !== false; // Offline: the server behind this page (or the network) can't be reached
  const connCls = 'conn' + (up ? (S.paused || hidden() ? ' paused' : '') : ' bad');
  if (c.className !== connCls) c.className = connCls;
  patch(c, `<span>${up ? (S.paused ? 'Paused' : hidden() ? 'Idle (tab hidden)' : 'Live' + (ping != null ? ' · ' + ping + ' ms' : '')) : 'Offline'}</span>`);
  const who = D.me?.user || L?.user;
  patch($('#who'), who ? `<button class="who-me" data-act="setTab" data-arg="account" title="Your account">${avatar(who, D.me?.user === who ? D.me.avatar : '', 'sm', !String(who).startsWith('api:'))}<span class="ell">signed in as <b data-pv="user">${esc(who)}</b></span></button><button class="link" data-act="logout">Sign out</button>` : '');
}
function renderHeader() {
  const [title, sub, ic] = VIEWS[S.view];
  const hub = hubOf(S.view), tabs = hub ? hubTabs(hub) : [];
  patch($('#title'), hub ? icon(viewIcon(hub)) + esc(VIEWS[hub][0]) : icon(ic) + esc(title));
  if ($('#sub').textContent !== sub) $('#sub').textContent = sub;
  // one tab needs no tab row
  const ht = $('#hubtabs');
  ht.setAttribute('role', 'tablist');
  ht.hidden = tabs.length < 2;
  const vs = tabs.length < 2 ? {} : viewSev();
  patch(ht, tabs.length < 2 ? '' : tabs.map((v) => `<button class="${v === S.view ? 'on' : ''}"${vs[v] ? ` data-sev="${vs[v]}"` : ''} data-act="go" data-arg="${v}" role="tab" aria-selected="${v === S.view}">${icon(VIEWS[v][2], 'sm')}${esc(VIEWS[v][0])}</button>`).join(''));
  const scope = $('#an-scope'), scopeHTML = S.view === 'analyze' ? window.renderAnalyzeScope?.() : '';
  scope.hidden = !scopeHTML;
  $('#hubbar').hidden = ht.hidden && scope.hidden;
  patch(scope, scopeHTML || '');
  patch($('#ranges'), RANGES.map(([k, l]) => `<button class="${S.range === k ? 'on' : ''}" data-act="range" data-arg="${k}" aria-pressed="${S.range === k}">${l}</button>`).join(''));
  $('#upbtn')?.classList.toggle('ink', hub === 'drive' || S.view === 'upload');
  $('#bots').classList.toggle('ink', S.nobots);
  const botsLbl = S.nobots ? 'Bots hidden' : 'Bots';
  if ($('#bots').querySelector('span').textContent !== botsLbl) $('#bots').querySelector('span').textContent = botsLbl;
  const pbtn = $('#pause');
  pbtn.hidden = STATIC_VIEWS.has(S.view);
  patch(pbtn, icon(S.paused ? 'play' : 'pause'));
  pbtn.classList.toggle('on', S.paused);
  document.title = title + ' · Theriac · ' + pvx('host', INST.name || location.host);
}
function vital(label, unit, val, bar, sub, menu, ic, tip) {
  return `<div class="vital" data-menu="vital" data-arg="${esc(menu || '')}">
    <div class="cap">${ic ? icon(ic, 'sm') : ''}${esc(label)}</div><div class="small dim ell"${tip ? ` title="${esc(tip)}"` : ''}>${esc(unit)}</div>
    <div class="val">${val}</div>${bar}<div class="small dim ell">${sub}</div>${menu === 'latency' && canSeeView('latency') ? `<button type="button" class="vital-go" data-act="go" data-arg="latency" title="Investigate latency" aria-label="Investigate latency">${icon('arrow-right', 'sm')}</button>` : ''}</div>`;
}
function splitUnit(s) { const i = s.lastIndexOf(' '); return i < 0 ? esc(s) : `${esc(s.slice(0, i))}<small>${esc(s.slice(i + 1))}</small>`; }
// the vitals strip is configurable (Settings › Vitals): each tile is one entry here
const VITALS = {
  reqs: ['Requests', (L, st) => { const w = L.win, rMax = niceMax(L.series.reqs, 1); return vital('Requests', 'req/s · last 60 s', esc(fmt.n1(w.rps)), segs(share(w.rps, rMax), 18, 101), `5 min ${fmt.n(L.win5.reqs)} · peak ${fmt.n(Math.max(0, ...L.series.reqs))}/s`, 'reqs', 'activity'); }],
  bytes: ['Bandwidth', (L) => { const t = L.tunnel || {}, bMax = Math.max(1, ...L.series.bytes); return vital('Bandwidth', 'served by Caddy · 60 s', splitUnit(fmt.rate(L.win.bps)), segs(share(L.win.bps, bMax), 18, 101), `tunnel ↑ ${esc(fmt.rate(t.tx_bps))} · ↓ ${esc(fmt.rate(t.rx_bps))}`, 'bytes', 'chart-area'); }],
  uniq: ['Visitors', (L, st) => vital('Visitors', 'unique IPs · 5 min', esc(fmt.n(L.win5.uniq)), segs(Math.min(100, L.win5.uniq * 5), 18, 101), st ? `${esc(rangeLabel())}: ${fmt.n(st.uniq)} · bots ${fmt.pct(share(st.bots, st.reqs))}` : '', 'uniq', 'users')],
  errors: ['Errors', (L, st) => vital('Errors', '4xx + 5xx · % · 60 s · excl. suspicious', esc(fmt.n1(L.win.err_pct)), segs(L.win.err_pct, 18, 25), st ? `${fmt.n(st.e4)} 4xx · ${fmt.n(st.e5)} 5xx · ${fmt.n(st.sus)} suspicious excluded` : '', 'errors', 'circle-alert')],
  latency: ['Latency', (L) => {
    const ttfb = L.win5.ttfb, nas = (L.storage || [])[0];
    const sub = ttfb?.samples ? `p50 ${esc(fmt.ms(ttfb.p50_ms))} · NAS ${esc(fmt.ms(nas?.ms))}` : 'No TTFB samples yet';
    return vital('Latency', 'p95 TTFB · 5 min · origin', splitUnit(fmt.ms(ttfb?.p95_ms)), segs((ttfb?.p95_ms ?? 0) / 10, 18, 50),
      sub, 'latency', 'timer', 'Time from Caddy receiving the request to starting the final response headers. Measured at the origin, before body transfer.');
  }],
  tunnel: ['Tunnel', (L) => { const t = L.tunnel || {}, conns = (t.conns || []).map((c) => String(c.colo || '?').slice(0, 3).toUpperCase()); return vital('Tunnel', t.up ? `${t.ha}/4 edges · RTT` : 'cloudflared', t.up ? splitUnit(fmt.ms(t.rtt)) : '<span class="hot">down</span>', segs(share(t.ha || 0, 4), 18, 101, '', !t.up || t.ha < 4), t.up ? esc(conns.join(' · ')) : esc(t.error || ''), 'tunnel', 'cable'); }],
  cpu: ['Host CPU', (L) => { const h = L.host || {}; return vital('Host CPU', (h.name || 'this machine') + ' · ' + (h.cores || '?') + ' cores', splitUnit(fmt.pct(h.cpu)), segs(h.cpu || 0, 18, 85), 'Caddy ' + fmt.pct((L.caddy || {}).cpu) + ' · tunnel ' + fmt.pct((L.tunnel || {}).cpu), 'cpu', 'cpu'); }],
  memory: ['Memory', (L) => { const h = L.host || {}; const p = share(h.mem_used, h.mem_total); return vital('Memory', 'host RAM in use', splitUnit(fmt.pct(p)), segs(p, 18, 90), esc(fmt.bytes(h.mem_used, 0) + ' of ' + fmt.bytes(h.mem_total, 0)), 'memory', 'memory-stick'); }],
  storage: ['Storage', (L) => { const s = (L.storage || [])[0] || {}; const p = s.total ? share(s.used, s.total) : 0; return vital('Storage', s.path || 'first drive', s.ok ? splitUnit(fmt.bytes(s.free, 0)) : '<span class="hot">offline</span>', segs(p, 18, 90), s.ok ? fmt.pct(p) + ' used · ' + fmt.ms(s.ms) : esc(s.error || ''), 'storage', 'hard-drive'); }],
  alerts: ['Alerts', (L) => { const a = L.alerts || {}, n = (a.critical || 0) + (a.warning || 0); return vital('Alerts', 'open · warning and above', n ? `<span class="hot">${n}</span>` : '0', segs(Math.min(100, n * 20), 18, 1), `${fmt.n(a.critical || 0)} critical · ${fmt.n(a.info || 0)} info · ${fmt.n(L.blacklist)} blacklisted`, 'alerts', 'bell'); }],
  uploads: ['Uploads', () => { const act = U.filter((u) => ['queued', 'uploading', 'finishing'].includes(u.status)); const tot = act.reduce((a, u) => a + u.size, 0), sent = act.reduce((a, u) => a + (typeof sentOf === 'function' ? sentOf(u) : 0), 0); return vital('Uploads', 'this browser', act.length ? esc(fmt.pct(share(sent, tot))) : '–', segs(share(sent, tot || 1), 18, 101), act.length ? fmt.n(act.length) + ' active · ' + fmt.bytes(tot) : 'idle', 'uploads', 'upload'); }],
  edge: ['Edge cache', () => { const e = D.edge; if (!e?.ok) return vital('Edge cache', 'Cloudflare · 24 h', '–', segs(0, 18, 101), e && !e.configured ? 'token needed (Edge view)' : e || D.viewErrors.edge ? 'unavailable' : 'loading…', 'edge', 'cloud'); const { requests, cachedRequests } = edgeTotals(e.hours || []); const ratio = share(cachedRequests, requests); return vital('Edge cache', 'Cloudflare hit ratio · 24 h', splitUnit(fmt.pct(ratio)), segs(ratio, 18, 101), fmt.n(requests) + ' edge requests', 'edge', 'cloud'); }],
};
const VITAL_SEV = { errors: 'errors', latency: 'latency', tunnel: 'tunnel', cpu: 'cpu', memory: 'memory', storage: 'storage', alerts: 'alerts' }; // tile -> healthSev() key
function vTag(k, html, hs) { // Dynamic Component Attention: health tiles carry data-kind, and data-sev when they need attention
  if (!S.dca || !VITAL_SEV[k]) return html;
  const sev = hs.map[VITAL_SEV[k]];
  return html.replace('<div class="vital"', '<div class="vital" data-kind="health"' + (sev ? ` data-sev="${sev}"` : ''));
}
let telemetryOverride = null, telemetryScroller = null, telemetryAuto = false;
const telemetryCollapsible = () => hubOf(S.view) === 'site';
function syncTelemetry() {
  const collapsible = telemetryCollapsible();
  const compact = collapsible && !!(telemetryOverride ?? telemetryAuto), button = $('#vitals-toggle');
  const label = compact ? 'Expand telemetry' : 'Collapse telemetry';
  const banner = $('#telemetry');
  banner.toggleAttribute('data-collapsible', collapsible);
  banner.toggleAttribute('data-compact', compact);
  $('#vitals').toggleAttribute('data-compact', compact);
  button.hidden = !collapsible;
  button.setAttribute('aria-expanded', String(!compact));
  button.setAttribute('aria-label', label);
  button.title = label;
}
function renderVitals() {
  const L = D.live, st = D.stats?.totals;
  renderAttn();
  const list = (S.vitals || []).filter((k) => VITALS[k]).slice(0, 8);
  const el = $('#vitals');
  const app = $('#app');
  if (app && app.dataset.mode !== (workView() ? 'work' : 'monitor')) app.dataset.mode = workView() ? 'work' : 'monitor';
  el.style.setProperty('--vcols', String(Math.max(1, list.length)));
  const show = list.length && (!workView() || S.vitalsAll || ['serving', 'links', 'media'].includes(S.view)) && canSeeView('summary');
  $('#telemetry').hidden = !show;
  delete document.documentElement.dataset.bootMode;
  if (!show) return;
  if (!L) {
    patch(el, list.map((k) => vital(VITALS[k][0], '\u00A0', '–', segs(0, 18, 101), '\u00A0')).join(''));
    return;
  }
  const hsv = healthSev();
  patch(el, list.map((k) => { try { return vTag(k, VITALS[k][1](L, st), hsv); } catch { return vital(VITALS[k][0], '\u00A0', '–', segs(0, 18, 101), '\u00A0'); } }).join(''));
}
function renderFooter() {
  const L = D.live;
  const c = L?.caddy || {}, t = L?.tunnel || {}, db = L?.db || {};
  patch($('#foot'), `
    <span class="row">${icon('database', 'sm')}${fmt.n(db.rows)} requests stored · ${esc(fmt.bytes(db.size))} · since ${esc(fmt.dt(db.first))}</span>
    <span>Caddy ${esc(c.version || '')} ${c.up ? '· up ' + esc(fmt.dur(c.uptime)) : '<b class="hot">unreachable</b>'}</span>
    <span>cloudflared ${esc(t.version || '')} ${t.up ? '· up ' + esc(fmt.dur(t.uptime)) : '<b class="hot">unreachable</b>'}</span>
    <div class="grow"></div>
    ${(INST.siblings || []).map((s) => `<button class="link" data-act="openSibling" data-arg="${esc(s.url)}" title="Open the ${esc(s.name)} dashboard">${esc(s.name)} ↗</button>`).join('')}
    <button class="link" data-act="cycleRate" data-menu="rate" title="Click to change the refresh rate, right-click to pick one">${S.paused ? 'paused · click to resume' : 'every ' + (S.rate < 1000 ? S.rate + ' ms' : S.rate / 1000 + ' s')}</button>
    <span class="clock">${fmt.time(Date.now() / 1000)}</span>`);
}

/* ------------------------------------------------------------------ building blocks */

const TABLES = {}; // key -> {labels, rows} of the last render (Copy / Export as CSV from the table's menu)
function table(key, labels, rows, opts = {}) {
  const columnKinds = (cols) => cols.map((l) => l.pv ?? pvColKind(key, l.t));
  const kinds = columnKinds(labels); // privacy mode masks a cell by its column (censor.js)
  TABLES[key] = opts.csv ? { ...opts.csv, kinds: columnKinds(opts.csv.labels) } : { labels, rows, kinds };
  const widths = labels.map((l, i) => l.pin ? Math.max(l.w, S.widths[key + ':' + i] || 0) : S.widths[key + ':' + i] ?? l.w);
  const hasFlex = labels.some((l) => l.flex);
  const cols = labels.map((l, i) => {
    const w = widths[i];
    return l.flex ? `minmax(${w}px, 1fr)` : w + 'px';
  }).join(' ') + (hasFlex ? '' : ' 1fr');
  const tail = hasFlex ? '' : '<span aria-hidden="true"></span>';
  const head = `<div class="thead" role="row" style="grid-template-columns:${cols}">` + labels.map((l, i) => {
    const active = l.sort && opts.sort === l.sort;
    const sortDir = active ? (opts.desc === false ? 'ascending' : 'descending') : 'none';
    const label = l.h || esc(l.t);
    return `<div role="columnheader"${l.sort ? ` aria-sort="${sortDir}"` : ''} class="${l.a === 'r' ? 'r' : ''}${l.pin ? ' table-pin' : ''}">` +
      (l.sort ? `<button type="button" class="${active ? 'on' : ''}" data-act="sort" data-arg="${key}:${l.sort}">${label}${active ? icon(opts.desc === false ? 'chevron-up' : 'chevron-down', 'sm') : ''}</button>` : `<span>${label}</span>`) +
      `<span class="grip" data-resize="${key}:${i}:${widths[i]}" title="Drag to resize · double-click to reset"></span></div>`;
  }).join('') + tail + '</div>';
  const body = rows.length
    ? rows.map((r) => `<div class="trow ${r.cls || ''}" role="row"${r.cls?.split(' ').includes('click') && r.attrs?.includes('data-act=') ? ' tabindex="0"' : ''} style="grid-template-columns:${cols}" ${r.attrs || ''}>` +
        r.cells.map((c, ci) => `<span role="cell" class="${c.c || ''}${labels[ci]?.pin ? ' table-pin' : ''}"${kinds[ci] ? ` data-pv="${kinds[ci]}"` : ''}${c.title != null ? ` title="${esc(c.title)}"` : ''}${c.tip ? ` data-tip="${esc(c.tip)}"` : ''}>${c.h ?? esc(c.t)}</span>`).join('') + tail +
        (r.detail ? `<div role="cell" class="table-row-detail">${r.detail}</div>` : '') + '</div>').join('')
    : `<div class="empty">${esc(opts.empty || 'Nothing recorded in this range yet.')}</div>`;
  const fit = opts.fit ? ` style="--table-columns:${widths.reduce((a, b) => a + b, 0)}px;--table-gaps:${labels.length - 1}"` : '';
  return `<div class="twrap${opts.fit ? ' twrap-fit' : ''}${S.zebra ? ' zebra' : ''}"${fit} role="table" data-scroll="${key}" data-menu="table" data-arg="${key}">${head}${body}</div>`;
}
// CSV cell: quoted when needed; a leading = + - @ (or tab / CR) gets a ' so a spreadsheet never runs it as a formula
// (request paths, user agents and referers in these exports are written by visitors)
function csvCell(v) {
  v = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
// column widths come from synced or imported preferences: numbers only, they end up in style= and data- attributes
function cleanWidths() {
  const w = {};
  if (S.widths && typeof S.widths === 'object') for (const [k, v] of Object.entries(S.widths)) {
    const n = Number(v);
    if (Number.isFinite(n)) w[String(k).slice(0, 80)] = Math.max(34, Math.min(2000, Math.round(n)));
  }
  S.widths = w;
}
function tableCsv(key) {
  const t = TABLES[key];
  if (!t) return '';
  const strip = (h) => new DOMParser().parseFromString(h, 'text/html').body.textContent;  // inert: loads no images
  const q = csvCell;
  return [t.labels.map((l) => q(l.t)).join(',')].concat(t.rows.map((r) => r.cells.map((c, ci) => q(pvPlain(c.title ?? c.t ?? (c.h ? strip(c.h) : ''), (t.kinds || [])[ci]))).join(','))).join('\n');
}
function saveFile(name, text, type = 'text/csv') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function gauge(k, v, pct, warn = 80, hot) {
  const isHot = hot ?? pct >= warn;
  return `<div class="gauge"><div class="row"><span class="dim ell">${esc(k)}</span><b class="${isHot ? 'hot' : ''}">${esc(v)}</b></div>${segs(pct, 16, warn, 's7', isHot)}</div>`;
}
function auxPanel(a) {
  const logRows = (rows) => (rows || []).map((l) => `<div class="logline"><span title="${esc(l.a)}">${l.path ? pathLabel(l.a) : esc(l.a)}</span><span>${esc(l.b)}</span></div>`).join('');
  const log = logRows(a.log);
  const toggle = a.logToggle;
  const heading = toggle
    ? `<button type="button" class="cap breakdown-toggle" data-act="${toggle.act}" aria-expanded="${toggle.open}" aria-controls="${toggle.id}"><span>${esc(a.logLabel)}</span>${icon('chevron-down', 'sm')}</button>`
    : `<div class="bt-div px-16 pt-10 pb-6 flex-none"><div class="cap">${esc(a.logLabel)}</div></div>`;
  return `<aside class="aside">
    <div class="pad"><div class="cap">${esc(a.kicker)}</div><h5>${esc(a.title)}</h5></div>
    ${a.chart || sparkSvg(a.series, { max: a.max })}
    <div class="px-16 pt-10 pb-4 flex-none">${(a.gauges || []).join('')}</div>
    ${heading}
    <div class="loglines"${toggle ? ` id="${toggle.id}"${toggle.open ? '' : ' hidden'}` : ''}>${log || '<div class="logline"><span>–</span><span></span></div>'}${a.logExtra?.rows.length ?
      `<h6 class="cap log-section">${esc(a.logExtra.label)}</h6>${logRows(a.logExtra.rows)}` : ''}</div>
  </aside>`;
}
function tblView(o) {
  // one bar, like Requests: the view's tabs, then what it shows, then its actions (o.actions) and CSV
  const pill = (t) => `<button class="pill ${t.on ? 'on' : ''}" data-act="${t.act}" data-arg="${esc(t.arg)}">${t.icon ? icon(t.icon, 'sm') : ''}${esc(t.label)}</button>`;
  return `<div class="split" data-panel-state="ready" style="grid-template-columns:1fr 300px">
    <section class="aside">
      <div class="tbar">${(o.tabs || []).map(pill).join('')}<span class="small dim ell" style="flex:1 1 120px;min-width:0;text-align:right">${esc(o.note || '')}</span>
        ${(o.actions || []).map(pill).join('')}<button class="pill" data-act="exportTable" data-arg="${esc(o.key)}" title="Download this table as CSV">${icon('download', 'sm')}CSV</button></div>
      ${table(o.key, o.labels, o.rows, o)}
    </section>
    ${auxPanel(o.aux)}
  </div>`;
}
function tableHeadGhost(key, labels) {
  const hasFlex = labels.some((l) => l.flex);
  const cols = labels.map((l, i) => {
    const w = S.widths[key + ':' + i] ?? l.w;
    return l.flex ? `minmax(${w}px, 1fr)` : w + 'px';
  }).join(' ') + (hasFlex ? '' : ' 1fr');
  const tail = hasFlex ? '' : '<span aria-hidden="true"></span>';
  const head = `<div class="thead" role="row" style="grid-template-columns:${cols}">` + labels.map((l) =>
    `<div role="columnheader" class="${l.a === 'r' ? 'r' : ''}"><span>${esc(l.t)}</span></div>`
  ).join('') + tail + '</div>';
  return { cols, head, tail, aligns: labels.map((l) => l.a === 'r') };
}
function auxLoadingPanel(aux) {
  const svg = aux.hist ? histOutlineSvg() : sparkOutlineSvg(aux.variant || 'bytes', { accent: !!aux.accent, key: 'aux:' + (aux.variant || 'bytes') });
  const gs = (aux.gauges || []).map((k) => `<div class="gauge ghost"><div class="row"><span class="dim ell">${esc(k)}</span><span class="dim">–</span></div>${segs(0, 16, 101, 's7')}</div>`).join('');
  return `<aside class="aside">
    <div class="pad"><div class="cap">${esc(aux.kicker)}</div><h5>${esc(aux.title)}</h5></div>
    ${svg}
    <div class="px-16 pt-10 pb-4 flex-none">${gs}</div>
    <div class="bt-div px-16 pt-10 pb-6 flex-none"><div class="cap">${esc(aux.logLabel)}</div></div>
    <div class="loglines ghost"><div class="logline"><span>Waiting for breakdown…</span><span>–</span></div><div class="logline"><span>·</span><span>–</span></div><div class="logline"><span>·</span><span>–</span></div></div>
  </aside>`;
}
function tblViewLoading(o) {
  const pill = (t) => `<button class="pill ${t.on ? 'on' : ''}" data-act="${t.act}" data-arg="${esc(t.arg)}">${t.icon ? icon(t.icon, 'sm') : ''}${esc(t.label)}</button>`;
  const g = tableHeadGhost(o.key, o.labels);
  const hints = o.labels.map((_, i) => (i === 0 ? 'Waiting for query results…' : ''));
  const progress = o.progress || { kind: o.kind || 'stats' };
  const error = progress.error || D.viewErrors[progress.kind] || (progress.kind === 'stats' && D.statsError);
  return `<div class="split" data-panel-state="${error ? 'error' : 'loading'}" style="grid-template-columns:1fr 300px">
    <section class="aside">
      <div class="tbar">${(o.tabs || []).map(pill).join('')}<span class="small dim ell" style="flex:1 1 120px;min-width:0;text-align:right">${esc(o.note || rangeLabel())}</span></div>
      <div class="twrap ghost-table" role="table">${g.head}${progressPanel(progress)}${ghostRows(g.cols, 4, hints, g.aligns)}</div>
    </section>
    ${auxLoadingPanel(o.aux)}
  </div>`;
}
const cell = (t, c, title, tip) => ({ t, c, title, tip }); // tip: data-tip text for the hover tip (hover.js)
const hcell = (h, c, title) => ({ h, c, title });
function pathLabel(value, prefix = '') {
  const text = String(value || '–'), url = /^[a-z][a-z\d+.-]*:\/\/[^/?#]+/i.exec(text)?.[0] || '';
  const suffixAt = url ? text.slice(url.length).search(/[?#]/) : -1;
  const end = suffixAt < 0 ? text.length : url.length + suffixAt;
  // Keep the last directory name legible for folder targets ending in a slash.
  const trimmed = text.slice(0, end).replace(/[\\/]+$/, '');
  const leafAt = Math.max(url.length, trimmed.lastIndexOf('/') + 1, trimmed.lastIndexOf('\\') + 1);
  return `<span class="path-label"><span class="path-prefix">${esc(prefix + text.slice(0, leafAt))}</span><span class="path-leaf">${esc(text.slice(leafAt, end))}</span><span class="path-suffix">${esc(text.slice(end))}</span></span>`;
}
const pathCell = (value, prefix = '', title = prefix + value) => ({ h: pathLabel(value, prefix), t: prefix + value, title });
const kindTag = (kind) => (kind === 'bot' ? 'dim' : '');
function statusCell(s) { return cell(s, s >= 500 ? 'hot h800' : s >= 400 ? 'hot' : '', ''); }
function statsReady() { return !!D.stats && D.stats.range === statsRange(); }
const engineNote = (o) => (o && o.engine === 'rollup' ? ' · aggregated' : '');

/* ------------------------------------------------------------------ views */

/* The main traffic chart (Summary). Requests on the left axis, bandwidth on the right, real time ticks underneath, a smoothed
   request trend over the raw requests (a soft fill), a thin bandwidth line, an error lane under the plot, average / peak / latest
   markers and a row of figures above that doubles as the legend. The edge locations are their own band in vSummary(), not
   part of the chart. The plot is a stretched SVG (lines only); every label is HTML so text is never distorted. Hovering shows a crosshair, a dot on each series and a tip. */
const niceStep = (m) => { const p = Math.pow(10, Math.floor(Math.log10(m))); for (const s of [1, 2, 2.5, 5, 10]) if (s * p >= m) return s * p; return m; };
function niceBytesStep(m) { // a round step in the binary unit it falls into: 256 KB, 512 KB, 1 MB ...
  const k = Math.max(0, Math.min(5, Math.floor(Math.log(Math.max(m, 1)) / Math.log(1024))));
  const v = m / Math.pow(1024, k);
  for (const s of [1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1024]) if (s >= v) return s * Math.pow(1024, k);
  return m;
}
const tickNum = (v) => (v >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? +(v / 1e3).toFixed(1) + 'k' : String(+v.toFixed(2)));
function tickBytes(v) {
  if (!v) return '0';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return +v.toFixed(1) + ' ' + u[i];
}
function smooth(a, w) { // centred moving average over w buckets
  const h = w >> 1;
  return a.map((_, i) => { let s = 0, c = 0; for (let j = Math.max(0, i - h); j <= Math.min(a.length - 1, i + h); j++) { s += a[j] || 0; c++; } return s / c; });
}
const TICK_IV = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800];
function timeTicks(t0, step, n, maxTicks = 6) { // ticks at round local times: {f: 0..1 along the axis, label}
  const span = (n - 1) * step;
  if (span <= 0) return [];
  const iv = TICK_IV.find((v) => span / v <= maxTicks) || 604800;
  const off = -new Date(t0 * 1000).getTimezoneOffset() * 60;
  const out = [];
  for (let t = Math.ceil((t0 + off) / iv) * iv - off; t <= t0 + span; t += iv) {
    const d = new Date(t * 1000), midnight = d.getHours() === 0 && d.getMinutes() === 0;
    const label = iv < 60 ? fmt.time(t) : iv >= 86400 || (midnight && span > 43200) ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : fmt.hm(t);
    out.push({ f: (t - t0) / span, label });
  }
  return out;
}
/* A range that is still loading shows the skeleton only; it breathes slowly (motion.css). The progress card joins
   once the wait passes TC_WAIT_MS, an error shows at once. tcWait remembers when this wait began. */
const TC_WAIT_MS = 5000;
let tcWait = { key: '', at: 0, timer: 0 };
function tcWaitedLong(key) {
  if (tcWait.key !== key) {
    clearTimeout(tcWait.timer);
    tcWait = { key, at: Date.now(), timer: setTimeout(() => render(), TC_WAIT_MS + 30) };
  }
  return Date.now() - tcWait.at >= TC_WAIT_MS;
}
function tcWaitDone() { clearTimeout(tcWait.timer); tcWait = { key: '', at: 0, timer: 0 }; }
function trafficOutlineChart({ live, warmup = false, samples = 0 } = {}) {
  const W = 1000, H = 400;
  const card = !!(live ? D.liveError : D.statsError) || tcWaitedLong(live ? 'live' : String(S.range));
  const win = outlineRangeWindow(S.range);
  const ticks = timeTicks(win.t0, win.step, win.n);
  const xl = `<div class="tc-xlflow">${ticks.filter((t) => !(live && t.f > 0.9)).map((t) => `<span class="${t.f < 0.04 ? 's' : t.f > 0.96 ? 'e' : ''}" style="left:${(t.f * 100).toFixed(2)}%">${esc(t.label)}</span>`).join('')}</div>`
    + (live ? '<span class="e now" style="left:100%">now</span>' : '');
  const grid = `<line class="g" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}"></line><line class="g" x1="0" y1="1" x2="${W}" y2="1"></line>`;
  const stat = (key, k, v) => `<div class="tc-s"><span class="k"><i class="key ${key}"></i>${k}</span><b class="dim">${v}</b></div>`;
  const tw = outlineWave('traffic', 'tc'), bw = tw.map((v) => Math.max(.02, v * .86 - .01));  // bandwidth follows requests
  const avgY = (H * (1 - tw.reduce((a, b) => a + b, 0) / tw.length)).toFixed(1);
  const laneBars = skelWave('tc-lane', 24, 0, 1, 'spiky').map((v, idx) => {
    if (v < .5) return '';
    const x = (idx / 23 * W).toFixed(1), h = (3 + v * 5).toFixed(1);
    return `<rect x="${x}" y="${(10 - h).toFixed(1)}" width="12" height="${h}"></rect>`;
  }).join('');
  const panelOpts = warmup
    ? {
        kind: 'live', overlay: true, showTrace: false, engine: 'live', rangeLabel: 'last 5 minutes',
        title: `Warming live 1 s ring buffer (${samples} / 2 samples)`,
        source: 'live ring buffer',
        detail: `Waiting for next ${fmtElapsed(S.rate / 1000)} sampler tick so the rate line can connect two points`,
      }
    : live
      ? {
          kind: 'live', overlay: true, showTrace: false, engine: 'live', rangeLabel: 'last 5 minutes',
          title: D.liveError ? 'Live sampler unreachable' : 'Connecting to live metrics sampler',
          source: 'live ring buffer & probes',
          detail: 'Polling per-second traffic buffer (300 s window) along with Caddy, cloudflared and storage health',
          error: D.liveError, retryAct: 'retryView', retryArg: 'live',
        }
      : {
          kind: 'stats', overlay: true,
          title: 'Querying traffic time series',
          source: 'req & rollups',
          detail: 'Evaluating query engine (raw scan vs hourly/daily rollups) and bucketing requests, bytes and errors',
        };
  return `<div class="tc tc-loading">
    <div class="tc-stats">
      ${stat('avg', 'Average', '–')}
      ${stat('pk', 'Peak', '–')}
      ${stat('err', 'Errors', '–')}
      ${stat('bw', 'Bandwidth', '–')}
      ${stat('trend', 'Trend', 'waiting')}
    </div>
    <div class="tc-body">
      <div class="tc-xl">${xl}</div>
      <div class="tc-yl" aria-hidden="true"><span style="bottom:0%">0</span><span style="bottom:50%">50%</span><span style="bottom:100%">pk</span></div>
      <div class="chart tc-plot tc-plot-loading" role="status" aria-label="Loading traffic for ${esc(rangeLabel())}">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-skel="tc" aria-hidden="true">
          ${grid}
          <polygon class="ar ghost" points="${areaPts(tw, W, H, 1)}"></polygon>
          <line class="avg ghost" x1="0" y1="${avgY}" x2="${W}" y2="${avgY}"></line>
          <polyline class="bwline ghost" points="${pts(bw, W, H, 1)}"></polyline>
          <polyline class="lt ghost" points="${pts(tw, W, H, 1)}"></polyline>
        </svg>
        ${card ? `<div class="tc-status-overlay">${progressPanel(panelOpts)}</div>` : ''}
      </div>
      <div class="tc-yr" aria-hidden="true"><span style="bottom:0%">0</span><span style="bottom:50%">–</span><span style="bottom:100%">max</span></div>
      <svg class="tc-lane ghost" viewBox="0 0 ${W} 10" preserveAspectRatio="none" data-skel="tc-lane" aria-hidden="true">${laneBars}</svg>
    </div>
  </div>`;
}
function trafficChart() {
  const live = S.range === 'live';
  const src = live ? D.live?.series : statsReady() ? D.stats.series : null;
  if (!src) return trafficOutlineChart({ live });
  if (src.reqs.length < 2) return trafficOutlineChart({ live, warmup: true, samples: src.reqs.length });
  tcWaitDone();
  const reqs = src.reqs.map((v) => v || 0), bytes = src.bytes.map((v) => v || 0), n = reqs.length;
  const errs = src.e4.map((v, i) => (v || 0) + (src.e5[i] || 0));
  const W = 1000, H = 400, step = src.step;
  const unit = live ? '/s' : ' / ' + bucketLabel(step);
  const rStep = niceStep(Math.max(...reqs, live ? 2 : 5) / 4), rMax = rStep * 4;
  const w = Math.max(3, Math.min(15, Math.round(n / 24))) | 1;                // trend window, in buckets (odd)
  const trend = smooth(reqs, w), bwTrend = smooth(bytes, w);
  const bStep = niceBytesStep(Math.max(...bwTrend, 1024) / 4), bMax = bStep * 4;
  const total = reqs.reduce((a, b) => a + b, 0), avg = total / n;
  const errTotal = errs.reduce((a, b) => a + b, 0);
  const pkV = Math.max(...reqs), pkI = reqs.indexOf(pkV);
  const half = Math.floor(n / 2), mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const m1 = mean(reqs.slice(0, half)), m2 = mean(reqs.slice(half));
  const delta = m1 > 0 ? ((m2 - m1) / m1) * 100 : m2 > 0 ? Infinity : 0;
  const trendTxt = !isFinite(delta) ? '▲ new' : Math.abs(delta) < 3 ? '● flat' : (delta > 0 ? '▲ ' : '▼ ') + Math.abs(delta).toFixed(0) + ' %';
  const yp = (v) => (Math.min(v, rMax) / rMax * 100).toFixed(2);
  const fx = (i) => (i / (n - 1) * 100).toFixed(2);
  const tt = (t) => esc(live ? fmt.time(t) : fmt.dt(t));
  const ticks = timeTicks(src.t0, step, n);

  // two quiet guides (half and full scale, where the axis labels are); time is read from the axis, not from grid lines
  const grid = `<line class="g" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}"></line><line class="g" x1="0" y1="1" x2="${W}" y2="1"></line>`;
  // errors get their own lane under the plot (height = share of the busiest error bucket), so they never cover the lines
  const eMax = Math.max(1, ...errs), ew = Math.max(2, W / n * 0.6);
  let lane = '';
  errs.forEach((e, i) => { if (e > 0) { const h = 3 + 7 * Math.min(1, e / eMax); lane += `<rect x="${Math.max(0, i / (n - 1) * W - ew / 2).toFixed(1)}" y="${(10 - h).toFixed(1)}" width="${ew.toFixed(1)}" height="${h.toFixed(1)}"></rect>`; } });

  let hover = '';
  if (S.hover && S.hover.chart === 'traffic') {
    const i = Math.max(0, Math.min(n - 1, Math.round(S.hover.x * (n - 1))));
    const t = src.t0 + i * step, x = i / (n - 1);
    const side = x > 0.6 ? `right:${((1 - x) * 100 + 1).toFixed(2)}%` : `left:${(x * 100 + 1).toFixed(2)}%`;
    hover = `<div class="cross" style="left:${(x * 100).toFixed(2)}%"></div>
      <i class="tc-dot" style="left:${(x * 100).toFixed(2)}%;bottom:${yp(reqs[i])}%"></i>
      <div class="tip" style="${side}"><b>${tt(t)}${live ? '' : ' +' + esc(bucketLabel(step))}</b><br>
      <i class="k" style="background:var(--tc-req)"></i>${fmt.n(reqs[i])} request${reqs[i] === 1 ? '' : 's'}${esc(unit)}<br>
      <i class="k" style="background:var(--color-accent)"></i>${esc(fmt.bytes(bytes[i]))}${esc(live ? '/s' : '')}<br>
      <i class="k" style="background:var(--tc-err)"></i>${fmt.n(errs[i])} errors${src.uniq && src.uniq[i] != null ? '<br><i class="k"></i>' + fmt.n(src.uniq[i]) + ' visitors' : ''}</div>`;
  }
  const label = `Traffic, ${rangeLabel()}: average ${tickNum(avg)} requests${unit}, peak ${tickNum(pkV)}, ${fmt.n(errTotal)} errors`;
  const yl = [0, 2, 4].map((k) => `<span style="bottom:${k * 25}%">${k ? tickNum(k * rStep) : '0'}</span>`).join('');
  const yr = [0, 2, 4].map((k) => `<span style="bottom:${k * 25}%">${tickBytes(k * bStep)}</span>`).join('');
  const errPct = total ? errTotal / total * 100 : 0;
  const bAvg = bytes.reduce((a, b) => a + b, 0) / n;
  const fig = (v) => (v >= 1e3 ? tickNum(v) : String(+v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)));
  // one row of read-outs that doubles as the legend: each figure carries the mark it has in the plot
  const stat = (key, k, v, sub, title) => `<div class="tc-s"${title ? ` title="${esc(title)}"` : ''}><span class="k"><i class="key ${key}"></i>${k}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const xl = `<div class="tc-xlflow">${ticks.filter((t) => !(live && t.f > 0.9)).map((t) => `<span class="${t.f < 0.04 ? 's' : t.f > 0.96 ? 'e' : ''}" style="left:${(t.f * 100).toFixed(2)}%">${esc(t.label)}</span>`).join('')}</div>`
    + (live ? '<span class="e now" style="left:100%">now</span>' : '');
  // Layers, back to front: raw requests as a soft fill, the average as a faint dashed rule, bandwidth and request trend
  // as separate lines on their labelled axes. Errors sit in the lane underneath; the figures sit above.
  return `<div class="tc">
    <div class="tc-stats">
      ${stat('avg', 'Average', fig(avg), '', `Requests${unit}, averaged over the range`)}
      ${stat('pk', 'Peak', fig(pkV), pkV > 0 ? tt(src.t0 + pkI * step) : '', `Busiest ${live ? 'second' : bucketLabel(step)}`)}
      ${stat('err', 'Errors', fmt.n(errTotal), total ? (errPct < 10 ? errPct.toFixed(1) : errPct.toFixed(0)) + ' %' : '', '4xx and 5xx responses; the red lane under the plot shows when')}
      ${stat('bw', 'Bandwidth', esc(tickBytes(bAvg)), '', `Average sent${live ? ' per second' : unit}; orange line and right axis show smoothed bandwidth`)}
      ${stat('trend', 'Trend', trendTxt, '',
        `Line: requests averaged over ${fmt.dur(w * step)}; shading: every bucket. Arrow: the second half of the range against the first half.`)}
    </div>
    <div class="tc-body">
      <div class="tc-xl">${xl}</div>
      <div class="tc-yl">${yl}</div>
      <div class="chart tc-plot" data-hover="traffic" data-flow="${live ? 'live' : esc(S.range)}|${src.t0}|${step}|${n}" role="img" aria-label="${esc(label)}">
        <div class="tc-clip"><div class="tc-flow">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
          ${grid}
          <polygon class="ar" points="${areaPts(reqs, W, H, rMax)}"></polygon>
          <line class="avg" x1="0" y1="${(H - Math.min(avg, rMax) / rMax * H).toFixed(1)}" x2="${W}" y2="${(H - Math.min(avg, rMax) / rMax * H).toFixed(1)}"></line>
          <polyline class="bwline" points="${pts(bwTrend, W, H, bMax)}"></polyline>
          <polyline class="lt" points="${pts(trend, W, H, rMax)}"></polyline>
        </svg>
        ${pkV > 0 ? `<i class="tc-dot pk" style="left:${fx(pkI)}%;bottom:${yp(pkV)}%"></i>` : ''}
        </div></div>
        ${live ? `<i class="tc-dot now" style="left:100%;bottom:${yp(trend[n - 1])}%"></i>` : ''}
        ${hover}
      </div>
      <div class="tc-yr">${yr}</div>
      <div class="tc-lanebox"><svg class="tc-lane" viewBox="0 0 ${W} 10" preserveAspectRatio="none" aria-hidden="true">${lane}</svg></div>
    </div>
  </div>`;
}
function bigGraph(title, sub, val, arr, readouts, opts = {}) {
  const variant = opts.variant || String(title || '').toLowerCase();
  const hasSeries = !!D.live && Array.isArray(arr) && arr.length >= 2;
  const waitMsg = !D.live ? (D.liveError ? 'Sampler unreachable · retrying' : 'Waiting for live poll…') : 'Collecting 2 s samples…';
  return `<section class="big"${opts.sev ? ` data-sev="${opts.sev}"` : ''} data-menu="graph" data-arg="${esc(title)}">
    <div class="d-flex between items-baseline gap-8"><h5>${esc(title)}</h5>
      <span class="h800 ${opts.hot ? 'hot' : ''} fs-14 nowrap">${esc(val)}</span></div>
    <div class="small dim ell mx-0 mt-1 mb-6">${esc(sub)}</div>
    ${hasSeries ? sparkSvg(arr, { w: 240, h: 64, cls: '', max: opts.max, stroke: opts.hot ? 'var(--color-danger)' : 'var(--color-text)' })
      : `<div class="big-outline" role="status" aria-label="Collecting ${esc(title)} data">${sparkOutlineSvg(variant, { w: 240, h: 64, cls: '', key: 'big:' + variant })}<span class="big-outline-note">${D.liveError ? '' : icon('loader-circle', 'sm spin')}${esc(waitMsg)}</span></div>`}
    <div class="readouts">${readouts.map(([k, v]) => `<div><div class="cap">${esc(k)}</div><div>${esc(v)}</div></div>`).join('')}</div>
  </section>`;
}
/* Top files (Summary): file-type badge (extension + Content-Type), directory-first truncation with bold filename,
   second-line host/category/latency/savings metadata, sticky sortable headers inside the scroller, and per-metric proportion bars. */
const FILE_TYPES = [
  ['image', 'Image', 'file-image', /^(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic)$/],
  ['video', 'Video', 'file-video-camera', /^(mp4|webm|mov|mkv|m4v|avi|ogv|m3u8|ts)$/],
  ['audio', 'Audio', 'file-volume', /^(mp3|ogg|oga|wav|flac|m4a|aac|opus)$/],
  ['script', 'Script', 'file-code', /^(m?js|cjs|map|wasm)$/],
  ['style', 'Stylesheet', 'file-code', /^(css|scss)$/],
  ['font', 'Font', 'file-type', /^(woff2?|ttf|otf|eot)$/],
  ['data', 'Data', 'file-braces', /^(json|xml|csv|ya?ml|toml|ndjson|rss|atom|txt)$/],
  ['doc', 'Document', 'file-text', /^(pdf|md|docx?|xlsx?|pptx?|epub|rtf)$/],
  ['archive', 'Archive', 'file-archive', /^(zip|gz|tgz|tar|7z|rar|bz2|xz|zst|br)$/],
  ['page', 'Page', 'globe', /^(html?|php|aspx?)$/],
];
/* Request inspector: byte ranges and content negotiation. Rows logged before these were recorded have none of the
   four (null), and that is said once instead of four empty lines. */
function reqHeaderRows(r) {
  if (r.byte_range == null && r.content_range == null && r.accept == null && r.content_length == null) return [['Range & Accept', 'not recorded (logged before these headers were kept)']];
  return [
    ['Declared size', r.content_length != null ? fmt.bytes(r.content_length) + (r.content_length !== r.bytes ? ' (Content-Length)' : '') : '– (no Content-Length)'],
    ['Range asked', r.byte_range || '– (whole file)'],
    ['Range sent', r.content_range || (r.byte_range ? '– (whole file sent)' : '–')],
    ['Accept', r.accept || '–', 'agent'],
  ];
}
function fileType(path, ctype = '') {
  const clean = String(path || '').split(/[?#]/)[0];
  const name = clean.split('/').pop(), dot = name.lastIndexOf('.');
  if (/^(robots\.txt|sitemap(?:[_-][\w-]+)?\.xml(?:\.gz)?)$/i.test(name)) return ['crawler', 'Crawler file', 'bot'];
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const t = ext ? FILE_TYPES.find((x) => x[3].test(ext)) : null;
  if (t) return t.slice(0, 3);
  const ct = String(ctype || '').toLowerCase();
  if (ct.startsWith('image/')) return ['image', 'Image', 'file-image'];
  if (ct.startsWith('video/')) return ['video', 'Video', 'file-video-camera'];
  if (ct.startsWith('audio/')) return ['audio', 'Audio', 'file-volume'];
  if (ct.startsWith('font/')) return ['font', 'Font', 'file-type'];
  if (/javascript|ecmascript|wasm/.test(ct)) return ['script', 'Script', 'file-code'];
  if (ct.includes('text/css')) return ['style', 'Stylesheet', 'file-code'];
  if (/json|xml|yaml|csv|event-stream|text\/plain/.test(ct)) return ['data', 'Data', 'file-braces'];
  if (/pdf|msword|document|markdown/.test(ct)) return ['doc', 'Document', 'file-text'];
  if (/zip|gzip|tar|rar|7z|compress|zstd/.test(ct)) return ['archive', 'Archive', 'file-archive'];
  if (/octet-stream/.test(ct)) return ['other', 'Binary', 'file'];
  if (/html|xhtml/.test(ct) || clean === '/' || clean.endsWith('/')) return ['page', 'Page', 'globe'];
  if (!ext && /^\/(api|rest|rpc|graphql|oauth|auth|v\d+)(\/|$)/i.test(clean)) return ['data', 'Endpoint', 'file-braces'];
  if (!ext) return ['page', 'Page', 'globe'];
  return ['other', ext.toUpperCase().slice(0, 6) || 'File', 'file'];
}
function topFilesHead() {
  const key = S.sort.top || 'c', asc = S.sort.topDir === 'asc';
  const b = (k, label, cls) => `<span role="columnheader" aria-sort="${key === k ? (asc ? 'ascending' : 'descending') : 'none'}" class="${cls}"><button type="button" class="ms ${key === k ? 'on' : ''}" data-act="sortTop" data-arg="${k}" title="Sort by ${label.toLowerCase()}">${label}${key === k ? icon(asc ? 'arrow-up' : 'arrow-down', 'sm') : ''}</button></span>`;
  return `<div class="mini-h tf-h tf-grid"><span>Host</span>${b('k', 'Path', '')}${b('c', 'Hits', 'r')}${b('b', 'Sent', 'r')}</div>`;
}
function topFilesHtml(st) {
  const basePaths = (st?.paths || []).slice(0, 40);
  const key = S.sort.top || 'c', asc = S.sort.topDir === 'asc';
  let list = basePaths;
  if (key === 'b' && st?.heavy?.length) {
    const seen = new Set(basePaths.map((p) => (p.host || '') + '\0' + p.k));
    list = basePaths.concat(st.heavy.filter((h) => !seen.has((h.host || '') + '\0' + h.k)));
  }
  const sorted = list.slice().sort((a, b) => {
    const d = key === 'k' ? String(a.k).localeCompare(String(b.k)) : (a[key] || 0) - (b[key] || 0);
    return asc ? d : -d;
  }).slice(0, 40);
  const sumC = sorted.reduce((a, p) => a + (p.c || 0), 0);
  const sumB = sorted.reduce((a, p) => a + (p.b || 0), 0);
  const totalC = Math.max(sumC, st?.totals?.ok || 0);
  const totalB = Math.max(sumB, st?.totals?.ok_bytes || 0);
  const manyHosts = new Set(sorted.map((p) => p.host).filter(Boolean)).size > 1;
  const pctLabel = (v, tot) => {
    if (!tot || !v) return '0%';
    const p = (v * 100) / tot;
    return p < 0.1 ? '<0.1%' : p < 10 ? p.toFixed(1) + '%' : Math.round(p) + '%';
  };
  return sorted.map((p) => {
    const [type, label, ic] = fileType(p.k, p.ctype);
    const dispPath = pvx('path', String(p.k || '/'));
    const dispHost = p.host ? pvx('host', p.host) : '';
    const tip = [
      (dispHost ? dispHost + ' ' : '') + dispPath,
      `Type\t${label}${p.ctype ? ' (' + p.ctype + ')' : ''}`,
      `Hits\t${fmt.n(p.c)} (${pctLabel(p.c, totalC)} of traffic)`,
      `Sent\t${fmt.bytes(p.b)} (${pctLabel(p.b, totalB)} of bytes)`,
      `Avg size\t${p.c ? fmt.bytes(p.b / p.c) : '–'} per hit`,
      p.d > 0 ? `Latency\t${fmt.ms(p.d)} avg` : '',
      p.saved > 0 ? `Saved\t${fmt.bytes(p.saved)} compressed` : '',
      p.u != null ? `Visitors\t${fmt.n(p.u)} unique` : '',
    ].filter(Boolean).join('\n');
    return `<button type="button" class="mini-r tf tf-grid" data-act="filterPath" data-arg="${esc(p.k)}" data-arg2="${esc(p.host)}"${manyHosts && p.host ? ` data-filter-host="${esc(p.host)}"` : ''} data-menu="path" data-tip="${esc(tip)}">
      <span class="tf-cell tf-host">${esc(dispHost || '–')}</span>
      <span class="tf-file"><span class="tfi"${type === 'crawler' ? ' data-ft="crawler"' : ''} aria-hidden="true">${icon(ic, 'sm')}</span><span class="tf-cell">${esc(dispPath)}</span></span>
      <span class="tf-cell tf-value">${fmt.n(p.c)}</span><span class="tf-cell tf-value">${esc(fmt.bytes(p.b))}</span>
    </button>`;
  }).join('');
}
function edgeTotals(hours) {
  const totals = { requests: 0, cachedRequests: 0, bytes: 0, cachedBytes: 0, threats: 0 };
  for (const { sum } of hours) {
    for (const key of Object.keys(totals)) totals[key] += sum?.[key] || 0;
  }
  return totals;
}

function vSummary() {
  const L = D.live, st = statsReady() ? D.stats : null, live = S.range === 'live', hs = healthSev();
  const src = live ? L?.series : st?.series;
  const total = src ? src.reqs.reduce((a, b) => a + b, 0) : 0;
  const bytes = src ? src.bytes.reduce((a, b) => a + b, 0) : 0;
  const colos = (st?.colos || []).filter((c) => c.k);
  const cMax = Math.max(1, ...colos.map((c) => c.c));
  const strip = colos.slice(0, 16).map((c) => `<div class="chip" data-pv="geo" data-menu="colo" data-arg="${esc(c.k)}" title="${esc(coloName(c.k))} · ${fmt.n(c.c)} requests">
      <b>${esc(c.k)}</b><span class="dim ell">${esc(coloName(c.k))}</span>${segs(share(c.c, cMax), 8, 101, 's5')}</div>`).join('');
  const top = st ? topFilesHtml(st) : '';
  const H = L?.hist || {}, c = L?.caddy || {}, t = L?.tunnel || {}, h = L?.host || {}, nas = (L?.storage || [])[0] || {};
  const edgeSuffix = !live && st?.totals?.edge_reqs ? ` · incl. ${fmt.n(st.totals.edge_reqs)} edge` : '';
  return `<div class="col-fill sum">
    <div class="grid2 cols-135 bb-div fill">
      <section class="panel" data-menu="traffic">
        <div class="ph"><h5>${icon('activity')}Origin traffic</h5><span class="small dim ell">${live ? 'live · per second · right-click for options' : esc(rangeLabel()) + (src?.step ? ' · per ' + esc(bucketLabel(src.step)) : '') + edgeSuffix + engineNote(st)}</span>
          <span class="h800 fs-15 nowrap">${src ? fmt.n(total) + ' req · ' + esc(fmt.bytes(bytes)) : '–'}</span></div>
        ${trafficChart()}
      </section>
      <section class="panel top-files-panel">
        <div class="ph"><h5>${icon('file-text')}Top files</h5><div class="tf-ph-meta">${st ? `<span class="small dim">${fmt.n(st.totals.paths)} paths · ${esc(fmt.bytes(st.totals.ok_bytes))} · ${esc(rangeLabel())}</span>` : ''}${canSeeView('content') ? `<button type="button" class="link small" data-act="go" data-arg="content">All files →</button>` : ''}</div></div>
        <div class="scroll" data-scroll="top">${top ? topFilesHead() + `<div class="tf-list ${S.zebra ? 'zebra' : ''}">${top}</div>` : st ? emptyMessage('No successful requests in this range yet.') : topFilesLoading()}</div>
      </section>
    </div>
    ${colos.length ? `<div class="locs"><div class="locs-h"><b>Cloudflare edge locations</b><span class="small dim">${esc(rangeLabel())}</span></div><div class="strip" aria-label="Cloudflare edge locations">${strip}</div></div>` : ''}
    <div class="bigs" data-tier="support">
      ${bigGraph('Caddy', `origin process · % of ${h.cores || '?'} cores`, fmt.pct(c.cpu), H.caddy_cpu,
        [['Memory', fmt.bytes(c.rss)], ['Goroutines', fmt.n(c.goroutines)], ['In flight', fmt.n(c.in_flight)]], { hot: !c.up, sev: hs.map.caddy })}
      ${bigGraph('Tunnel', 'cloudflared egress · all hostnames', fmt.rate(t.tx_bps), H.tunnel_tx,
        [['RTT', fmt.ms(t.rtt)], ['Edges', t.up ? t.ha + ' / 4' : 'down'], ['CPU', fmt.pct(t.cpu)]], { hot: !t.up || t.ha < 4, sev: hs.map.tunnel })}
      ${bigGraph('Storage', 'NAS stat() latency · media share', fmt.ms(nas.ms), H.nas_ms,
        [['Used', nas.total ? fmt.pct(share(nas.used, nas.total)) : '–'], ['Free', fmt.bytes(nas.free)], ['State', nas.ok ? 'online' : nas.error || '–']], { hot: nas.ok === false, sev: hs.map.storage })}
      ${bigGraph('Host', (h.name || 'this machine') + ' · CPU', fmt.pct(h.cpu), H.host_cpu,
        [['Memory', h.mem_total ? fmt.bytes(h.mem_used, 0) + ' / ' + fmt.bytes(h.mem_total, 0) : '–'], ['Cores', fmt.n(h.cores)], ['Uptime', fmt.dur(h.uptime)]], { max: 100, sev: hs.map.host })}
    </div>
  </div>`;
}

const REQ_LABELS = [
  { t: 'Time', w: 66 }, { t: 'Status', w: 48 }, { t: 'Host', w: 150 }, { t: 'Path', w: 300 }, { t: 'Size', w: 72, a: 'r' },
  { t: 'Took', w: 70, a: 'r' }, { t: 'CC', w: 34 }, { t: 'Client', w: 128 }, { t: 'Agent', w: 130 },
];
const REQ_DEEP = [{ t: 'Edge', w: 44 }, { t: 'OS', w: 70 }, { t: 'Type', w: 120 }, { t: 'Enc', w: 50 }, { t: 'Saved', w: 70, a: 'r' }, { t: 'Referrer', w: 140 }, { t: 'Proto', w: 66 }, { t: 'Method', w: 60 }, { t: 'Flag', w: 80 }];
/* Requests search: free text plus bangs (core.py parse_search, which also reports how it read the box). The keys
   here are only the reference list; the server is the one parser. */
const RQ_KEYS = [
  ['cl', 'client', 'Client (browser, player, bot)', 'cl:firefox'], ['qu', 'query', 'Query string', 'qu:gloryhammer'],
  ['pa', 'path', 'Path', 'pa:/images/'], ['ho', 'host', 'Host', 'ho:cdn'], ['ip', 'ip', 'Client address (prefix)', 'ip:203.0.113.'],
  ['st', 'status', 'Status', 'st:4xx'], ['me', 'method', 'Method', 'me:post'], ['co', 'country', 'Country code', 'co:de'],
  ['ki', 'kind', 'Kind: browser, player, embed, bot', 'ki:bot'], ['os', 'os', 'Operating system', 'os:android'],
  ['re', 'ref', 'Referrer', 're:google'], ['ct', 'type', 'Content type', 'ct:video'], ['ua', 'ua', 'Full User-Agent', 'ua:curl'],
  ['ed', 'edge', 'Cloudflare edge', 'ed:fra'], ['en', 'enc', 'Compression', 'en:br'], ['ta', 'tag', 'Tracking tag', 'ta:newsletter'],
  ['mo', 'mods', 'Link modifiers', 'mo:w='], ['fl', 'flag', 'Flagged reason', 'fl:probe'], ['bl', 'blocked', 'Blocked by', 'bl:rule'],
  ['ms', 'took', 'Duration in ms', 'ms:>500'], ['si', 'size', 'Size sent', 'si:>1M'], ['ra', 'range', 'Range asked', 'ra:bytes'],
  ['ac', 'accept', 'Accept header', 'ac:avif'],
];
function reqSearchBar() {
  const s = D.req?.search, terms = s?.terms || [];
  const label = (k) => (RQ_KEYS.find((x) => x[0] === k) || [k, k, k])[2].split(' (')[0].split(':')[0];
  const chips = terms.map((t) => `<span class="rq-chip${t.neg ? ' neg' : ''}"><b>${esc(label(t.key))}</b>${t.neg ? ' not ' : ' '}${esc(t.value)}</span>`).join('')
    + (s?.free ? `<span class="rq-chip"><b>Text</b> ${esc(s.free)}</span>` : '')
    + (s?.unknown || []).map((k) => `<span class="rq-chip warn" title="Not a search key: searched as plain text">${esc(k)}: ?</span>`).join('');
  const help = S.rqHelp ? `<div class="rq-help">
      <div class="small dim">Combine terms with commas or spaces. <code>-cl:bot</code> or <code>cl:!bot</code> excludes, <code>st:403|404</code> matches either,
        <code>*</code> is a wildcard, <code>"…"</code> keeps commas. Numbers: <code>ms:>500</code>, <code>si:1M-5M</code>. Click a key to add it.</div>
      <div class="rq-keys">${RQ_KEYS.map(([k, long, what, ex]) => `<button type="button" class="rq-key" data-act="rqKey" data-arg="${k}" title="${esc(ex)}"><code>${k}:</code><span>${esc(what)}</span><small>${esc(long)} · ${esc(ex)}</small></button>`).join('')}</div>
    </div>` : '';
  return `<div class="rq-search">
    <label class="rq-box">${icon('search', 'sm')}<input id="rq" class="input" type="search" value="${esc(S.q)}" autocomplete="off" spellcheck="false"
      placeholder="Search requests · e.g. cl:firefox, qu:gloryhammer, st:4xx" aria-label="Search requests"></label>
    ${S.q ? `<button class="pill" data-act="clearQ">${icon('x', 'sm')}Clear</button>` : ''}
    <button class="pill ${S.rqHelp ? 'on' : ''}" data-act="rqHelp" aria-expanded="${!!S.rqHelp}" title="Search keys">${icon('keyboard', 'sm')}Keys</button>
    ${chips ? `<div class="rq-chips" aria-label="How the search is read">${chips}</div>` : ''}
  </div>${help}`;
}
function reqFilterBar() {
  const sel = (id, opts, cur, title) => `<select id="${id}" class="input" title="${esc(title)}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const hosts = (D.stats?.hosts || []).map((h) => [h.k, h.k]);
  const active = Object.values(S.rf).filter(Boolean).length;
  return `<div class="tbar px-18 py-6">${icon('funnel', 'sm')}
    ${sel('rf_status', [['', 'any status'], ['2xx', '2xx ok'], ['3xx', '3xx'], ['4xx', '4xx'], ['5xx', '5xx'], ['404', '404'], ['403', '403'], ['429', '429']], S.rf.status, 'Status')}
    ${sel('rf_method', [['', 'any method'], ['GET', 'GET'], ['HEAD', 'HEAD'], ['POST', 'POST'], ['PUT', 'PUT'], ['OPTIONS', 'OPTIONS'], ['DELETE', 'DELETE']], S.rf.method, 'Method')}
    ${sel('rf_host', [['', 'any host']].concat(hosts), S.rf.host, 'Host')}
    ${sel('rf_kind', [['', 'any client'], ['browser', 'People'], ['player', 'Media players'], ['embed', 'Link previews'], ['bot', 'Bots & tools']], S.rf.kind, 'Client kind')}
    ${sel('rf_since', [['', 'any time'], ['300', 'last 5 min'], ['3600', 'last hour'], ['86400', 'last 24 h'], ['604800', 'last 7 days']], S.rf.since, 'Time window')}
    <input id="rf_country" class="input w-52" placeholder="CC" value="${esc(S.rf.country)}" title="Country code" maxlength="2">
    <input id="rf_min_ms" class="input w-64" placeholder="≥ ms" value="${esc(S.rf.min_ms)}" title="Minimum total request duration (ms)">
    ${active ? `<button class="pill" data-act="rfClear">${icon('x', 'sm')}Clear ${active}</button>` : ''}
    <div class="grow"></div>
    ${(S.savedFilters || []).map((f, i) => `<button class="pill" data-act="rfLoad" data-arg="${i}" data-menu="savedFilter" data-arg2="${i}" title="Saved filter · right-click to delete">${icon('bookmark', 'sm')}${esc(f.name)}</button>`).join('')}
    <button class="pill" data-act="rfSave" title="Save the current filters">${icon('star', 'sm')}Save</button>
  </div>`;
}
// A request's query string. r.qs is what the log kept (core.stored_query: as sent, credentials such as the sig of a
// signed link replaced by ***). Rows from before that, or with "log_queries": false, only have the r.query flag plus
// the link modifiers and the tracking tag Theriac itself reads: those show "?…".
const reqQuery = (r) => (r.qs ? '?' + r.qs : r.query ? '?…' : '');
function queryParams(qs) {
  const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
  return String(qs).split('&').filter(Boolean).map((p) => { const i = p.indexOf('='); return i < 0 ? [dec(p), ''] : [dec(p.slice(0, i)), dec(p.slice(i + 1))]; });
}
// data-tip text for the Path cell (hover.js): the path, then one row per parameter
function queryTip(r) {
  if (!r.qs && !r.query) return '';
  const flat = (s) => String(s).replace(/\s+/g, ' ');
  let rows, note = '';
  if (r.qs) {
    const p = queryParams(r.qs);
    rows = [['Query string', p.length === 1 ? '1 parameter' : fmt.n(p.length) + ' parameters']].concat(p.slice(0, 14).map(([k, v]) => [k || '(no name)', v || '(empty)']));
    if (p.length > 14) note = '+ ' + fmt.n(p.length - 14) + ' more';
  } else {
    rows = [['Query string', 'present · not recorded']].concat(r.mods ? [['Modifiers', r.mods.replace(/,/g, ' · ')]] : [], r.tag ? [['Tag', r.tag]] : []);
    note = 'This request was logged before query strings were kept.';
  }
  return [flat(r.path)].concat(rows.map(([k, v]) => flat(k) + '\t' + flat(v)), note).filter(Boolean).join('\n');
}
function requestsLoading(key, labels) {
  const g = tableHeadGhost(key, labels);
  const filters = [S.scope !== 'all' && 'scope: ' + S.scope, S.q && 'query: “' + S.q + '”', S.ipFilter && 'client: ' + S.ipFilter,
    ...Object.entries(S.rf || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].filter(Boolean);
  const panel = progressPanel({
    kind: 'requests', engine: 'sqlite', startedAt: D.reqStartedAt, showTrace: false, rangeLabel: 'newest 250',
    title: D.viewErrors.requests ? 'Couldn’t read access log' : 'Querying newest matching requests',
    source: 'req table (descending id)',
    detail: filters.length ? 'Filtering access log by ' + filters.join(' · ') : 'Reading recent entries from req ordered by newest first',
    extraFacts: [filters.length ? `Active filters: <b>${filters.length}</b>` : 'Filter: <b>all traffic</b>'],
  });
  return `<div class="twrap ghost-table" role="table">${g.head}${panel}${ghostRows(g.cols, 4, ['Querying access log…', ...Array(labels.length - 1).fill('')])}</div>`;
}
function vRequests() {
  const rows = D.req?.rows || [];
  const labels = S.fields ? REQ_LABELS.concat(REQ_DEEP) : REQ_LABELS;
  const key = S.fields ? 'reqDeep' : 'req';
  const trs = rows.map((r) => {
    const cells = [
      cell(fmt.time(r.ts), 'dim', fmt.dt(r.ts)), statusCell(r.status), cell(r.host, 'dim'),
      cell(r.path + reqQuery(r), '', r.path + (r.qs ? '?' + r.qs : ''), queryTip(r)),
      cell(fmt.bytes(r.bytes), 'r dim'),
      cell(fmt.ms(r.dur), 'r ' + (r.dur > 500 ? 'hot' : 'dim')), cell(r.country || '–', 'dim', cname(r.country)),
      cell(r.ip, 'dim'), cell(r.agent, kindTag(r.kind), r.ua),
    ];
    if (S.fields) cells.push(cell(r.colo, 'dim', coloName(r.colo)), cell(r.os, 'dim'), cell(r.ctype, 'dim'), cell(r.enc || '–', r.enc ? '' : 'dim'),
      cell(r.saved ? fmt.bytes(r.saved) : '–', 'r dim'), cell(r.ref, 'dim'), cell(r.proto, 'dim'), cell(r.method, 'dim'), cell(r.sus || '', r.sus ? 'hot' : 'dim'));
    return { cells, cls: 'click' + (S.sel === r.id ? ' sel' : '') + (D.fresh.has(r.id) ? ' fresh' : ''), attrs: `data-act="selReq" data-arg="${r.id}" data-menu="req" data-arg2="${r.id}"` };
  });
  const scopes = [['all', 'All', 'list'], ['people', 'People', 'users'], ['media', 'Media', 'image'], ['compressed', 'Compressed', 'archive'], ['errors', 'Errors', 'circle-alert'], ['bots', 'Bots', 'bot'], ['scan', 'Probes', 'skull']];
  const ins = S.sel && S.selRow ? inspector(S.selRow) : '';
  return `<div class="split" style="grid-template-columns:${ins ? '1fr 360px' : '1fr'}">
    <section class="aside">
      <div class="tbar">
        ${scopes.map(([k, l, ic]) => `<button class="pill ${S.scope === k ? 'on' : ''}" data-act="scope" data-arg="${k}">${icon(ic, 'sm')}${l}</button>`).join('')}
        <button class="pill ${S.fields ? 'on' : ''}" data-act="fields">${icon('rows-3', 'sm')}Deep fields</button>
        ${S.ipFilter ? `<button class="pill on" data-act="clearIp" title="Clear client filter">client ${esc(S.ipFilter)} ${icon('x', 'sm')}</button>` : ''}
        <div class="grow"></div>
        <span class="small dim">${fmt.n(rows.length)} rows · ${D.req && D.req.older ? 'paged back' : S.paused ? 'paused' : 'tailing'}</span>
        <button class="pill" data-act="exportReq" data-arg="csv" title="Download the loaded rows">${icon('download', 'sm')}CSV</button>
        <button class="pill" data-act="exportReq" data-arg="json">${icon('file-braces', 'sm')}JSON</button>
      </div>
      ${reqSearchBar()}
      ${reqFilterBar()}
      ${D.req ? table(key, labels, trs, { empty: 'No requests match. The log fills as traffic arrives through the tunnel.' }) : requestsLoading(key, labels)}
      ${D.req && D.req.more ? `<div class="tbar jc-center bb-0 bt-div"><button class="pill" data-act="loadOlder">${icon('chevron-down', 'sm')}Load 500 older</button>${D.req.older ? `<button class="pill" data-act="reqLive">${icon('activity', 'sm')}Back to live</button>` : ''}</div>` : ''}
    </section>
    ${ins}
  </div>`;
}
function inspector(r) {
  const ip = D.ip;
  const url = 'https://' + r.host + r.path;
  const kv = (pairs) => `<div class="kv">${pairs.map(([k, v, pv]) => `<span>${esc(k)}</span><span${pv ? ` data-pv="${pv}"` : ''}>${esc(v ?? '–')}</span>`).join('')}</div>`;
  let body;
  if (S.insTab === 'client') {
    body = !ip ? loading('Querying client history', {
      engine: 'sqlite', source: 'req index (ip)', rangeLabel: 'all recorded requests',
      detail: 'Aggregating country, requests, errors, probes, agents and top paths for client ' + r.ip,
    }) : kv([
      ['Client', r.ip], ['Country', cname(ip.country) + (ip.country ? ' (' + ip.country + ')' : ''), 'geo'],
      ['Requests', fmt.n(ip.c)], ['Errors', fmt.n(ip.err)], ['Probes', fmt.n(ip.scan)], ['Sent', fmt.bytes(ip.b)],
      ['First seen', fmt.dt(ip.first)], ['Last seen', fmt.ago(ip.last)],
      ['Agents', (ip.agents || []).map((a) => a.k + ' ×' + a.c).join(', ')],
      ...(ip.paths || []).map((p) => [p.status + ' ×' + p.c, p.k, 'path']),
    ]);
  } else {
    body = kv([
      ['Time', fmt.dt(r.ts) + ':' + String(new Date(r.ts * 1000).getSeconds()).padStart(2, '0')], ['URL', url + reqQuery(r)],
      ...(r.query && !r.qs ? [['Query string', 'present · not recorded (logged before query strings were kept)']] : []),
      ['Method', r.method], ['Protocol', r.proto], ['Status', r.status], ['Content type', r.ctype], ['Sent', fmt.bytes(r.bytes)],
      ...reqHeaderRows(r),
      ['TTFB (origin)', fmt.ms(r.ttfb_ms)], ['Total duration', fmt.ms(r.dur)], ['Client', r.ip], ['Country', cname(r.country), 'geo'], ['Edge', r.colo + ' · ' + coloName(r.colo), 'geo'],
      ['Referrer', r.ref, 'path'], ['Client kind', KIND[r.kind] || r.kind], ['Agent', r.agent + (r.os && r.os !== '-' ? ' · ' + r.os : '')],
      ['User-Agent', r.ua || '(empty)', 'agent'], ['Probe', r.scan ? 'yes, matches scanner patterns' : 'no'], ['Flagged', r.sus || 'no'],
      ['Modifiers', r.mods || '–'], ['Tag', r.tag || '–'], ['Blocked by', r.blocked || '–'],
    ]);
  }
  return `<aside class="aside">
    <div class="insp-head">
      <div class="cap red">${esc(r.method)} · ${esc(r.status)}</div>
      <h5 class="mx-0 mt-3 mb-2 fs-17 break-all" data-pv="path">${esc(r.path)}</h5>
      <div class="small dim break-all" data-pv="host">${esc(r.host)}</div>
      <div class="hrow mt-10 f-wrap">
        ${r.method === 'GET' && r.status < 400 ? `<button class="btn btn-primary fs-12 px-10 py-6" data-act="openReq">${icon('external-link', 'sm')}Open</button>` : ''}
        <button class="btn btn-secondary fs-12 px-10 py-6" data-act="filterIp" data-arg="${esc(r.ip)}">${icon('user', 'sm')}Only this client</button>
        <button class="btn btn-secondary fs-12 px-10 py-6" data-act="closeIns">${icon('x', 'sm')}Close</button>
      </div>
    </div>
    <div class="stats2">
      <div><div class="cap">Status</div><div class="v ${r.status >= 400 ? 'hot' : ''}">${esc(r.status)}</div></div>
      <div><div class="cap">Sent</div><div class="v">${esc(fmt.bytes(r.bytes))}</div></div>
      <div><div class="cap">Total duration</div><div class="v">${esc(fmt.ms(r.dur))}</div></div>
      <div><div class="cap">From</div><div class="v" data-pv="geo">${esc(r.country || '–')} via ${esc(r.colo || '–')}</div></div>
    </div>
    <div class="tabs">${['request', 'client'].map((t) => `<button class="${S.insTab === t ? 'on' : ''}" data-act="insTab" data-arg="${t}">${t}</button>`).join('')}</div>
    ${body}
  </aside>`;
}

function vContent() {
  const sort = S.sort.content;
  const labels = [{ t: 'Path', w: 300 }, { t: 'Host', w: 140 }, { t: 'Hits', w: 64, a: 'r', sort: 'c' }, { t: 'Visitors', w: 70, a: 'r', sort: 'u' },
    { t: 'Sent', w: 120, a: 'r', sort: 'b' }, { t: 'Avg', w: 70, a: 'r', sort: 'd' }, { t: 'Type', w: 120 }, { t: 'Last hit', w: 84 }];
  if (!statsReady()) return tblViewLoading({
    key: 'content', labels,
    note: `${rangeLabel()} · awaiting path aggregation`,
    aux: { kicker: 'Egress', title: 'Bandwidth · ' + rangeLabel(), variant: 'bytes', gauges: ['Top content types'], logLabel: 'Heaviest files' },
    progress: { kind: 'stats', title: 'Aggregating requested paths & egress', source: 'req & rollups', detail: 'Ranking top paths, MIME types, heaviest downloads and origin response latency' },
  });
  const st = D.stats, T = st.totals;
  const paths = st.paths.slice().sort((a, b) => (b[sort] || 0) - (a[sort] || 0));
  const bmax = Math.max(1, ...paths.map((p) => p.b));
  const rows = paths.map((p) => ({
    cells: [cell(p.k, '', p.host + p.k), cell(p.host, 'dim'), cell(fmt.n(p.c), 'r h800'), cell(p.u == null ? '–' : fmt.n(p.u), 'r dim'),
      hcell(`<span class="bar" style="width:${Math.max(1, share(p.b, bmax) * 0.4).toFixed(1)}px"></span> ${esc(fmt.bytes(p.b))}`, 'r'),
      cell(fmt.ms(p.d), 'r dim'), cell(p.ctype, 'dim'), cell(fmt.ago(p.last), 'dim')],
    cls: 'click', attrs: `data-act="filterPath" data-arg="${esc(p.k)}" data-menu="path" data-arg2="${esc(p.host)}"`,
  }));
  const ok = Math.max(1, T.ok_bytes);
  return tblView({
    title: 'Most requested', note: `${fmt.n(T.paths)} distinct paths · ${fmt.n(T.ok)} successful requests · ${rangeLabel()}${engineNote(st)}`,
    key: 'content', sort, tabs: [], labels, rows,
    aux: {
      kicker: 'Egress', title: 'Bandwidth · ' + rangeLabel(), series: st.series.bytes,
      gauges: st.ctypes.slice(0, 5).map((c) => gauge(c.k, fmt.bytes(c.b) + ' · ' + fmt.pct(share(c.b, ok)), share(c.b, ok), 101)),
      logLabel: 'Heaviest files', log: st.heavy.map((p) => ({ a: p.k, b: fmt.bytes(p.b) + ' · ×' + fmt.n(p.c) })),
    },
  });
}

function vVisitors() {
  const tab = S.tab.visitors;
  const tabs = [['countries', 'Countries', 'earth'], ['clients', 'Clients', 'monitor'], ['referrers', 'Referrers', 'link-2'], ['hosts', 'Hostnames', 'globe'], ['os', 'Systems', 'cpu']]
    .map(([k, l, ic]) => ({ label: l, icon: ic, act: 'tab', arg: 'visitors:' + k, on: tab === k }));
  const colDefs = {
    countries: [{ t: 'Country', w: 190 }, { t: 'Code', w: 48 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Visitors', w: 70, a: 'r' }, { t: 'Sent', w: 90, a: 'r' }, { t: 'Share', w: 120 }],
    clients: [{ t: 'Client', w: 190 }, { t: 'Kind', w: 110 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Visitors', w: 70, a: 'r' }, { t: 'Sent', w: 90, a: 'r' }, { t: 'Share', w: 120 }],
    referrers: [{ t: 'Referrer', w: 260 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Visitors', w: 70, a: 'r' }, { t: 'Sent', w: 90, a: 'r' }, { t: 'Share', w: 120 }],
    hosts: [{ t: 'Hostname', w: 240 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Visitors', w: 70, a: 'r' }, { t: 'Sent', w: 90, a: 'r' }, { t: 'Share', w: 120 }],
    os: [{ t: 'Operating system', w: 200 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Visitors', w: 70, a: 'r' }, { t: 'Sent', w: 90, a: 'r' }, { t: 'Share', w: 120 }],
  };
  const labels = colDefs[tab] || colDefs.os;
  if (!statsReady()) return tblViewLoading({
    key: 'vis-' + tab, tabs, labels,
    note: `${rangeLabel()} · awaiting visitor query`,
    aux: { kicker: 'Audience', title: 'Unique visitors · ' + rangeLabel(), variant: 'uniq', gauges: ['Browser', 'Media player', 'Embed & RSS', 'Bot'], logLabel: 'Methods' },
    progress: { kind: 'stats', title: 'Aggregating visitor geography, agents & hosts', source: 'req & rollups', detail: 'Counting unique IPs across countries, user agents, referrers, hostnames and OS' },
  });
  const st = D.stats, T = st.totals;
  const bar = (v, max) => hcell(`<span class="bar" style="width:${Math.max(1, share(v, max) * 0.6).toFixed(1)}px"></span> ${fmt.pct(share(v, T.reqs))}`);
  const u = (v) => (v == null ? '–' : fmt.n(v));
  let rows;
  if (tab === 'countries') {
    const m = Math.max(1, ...st.countries.map((c) => c.c));
    rows = st.countries.map((c) => ({ cells: [cell(cname(c.k)), cell(c.k || '–', 'dim'), cell(fmt.n(c.c), 'r h800'), cell(u(c.u), 'r dim'), cell(fmt.bytes(c.b), 'r dim'), bar(c.c, m)], cls: 'click', attrs: `data-act="filterCountry" data-arg="${esc(c.k)}"` }));
  } else if (tab === 'clients') {
    const m = Math.max(1, ...st.agents.map((c) => c.c));
    rows = st.agents.map((c) => ({ cells: [cell(c.k), cell(KIND[c.kind] || c.kind, kindTag(c.kind)), cell(fmt.n(c.c), 'r h800'), cell(u(c.u), 'r dim'), cell(fmt.bytes(c.b), 'r dim'), bar(c.c, m)], cls: 'click', attrs: `data-act="filterText" data-arg="${esc(c.k)}"` }));
  } else if (tab === 'referrers') {
    const m = Math.max(1, ...st.referrers.map((c) => c.c));
    rows = st.referrers.map((c) => ({ cells: [cell(c.k), cell(fmt.n(c.c), 'r h800'), cell(u(c.u), 'r dim'), cell(fmt.bytes(c.b), 'r dim'), bar(c.c, m)], cls: 'click', attrs: `data-act="filterText" data-arg="${esc(c.k)}"` }));
  } else if (tab === 'hosts') {
    const m = Math.max(1, ...st.hosts.map((c) => c.c));
    rows = st.hosts.map((c) => ({ cells: [cell(c.k), cell(fmt.n(c.c), 'r h800'), cell(u(c.u), 'r dim'), cell(fmt.bytes(c.b), 'r dim'), bar(c.c, m)], cls: 'click', attrs: `data-act="filterHost" data-arg="${esc(c.k)}"` }));
  } else {
    const m = Math.max(1, ...st.os.map((c) => c.c));
    rows = st.os.map((c) => ({ cells: [cell(c.k), cell(fmt.n(c.c), 'r h800'), cell(u(c.u), 'r dim'), cell(fmt.bytes(c.b), 'r dim'), bar(c.c, m)] }));
  }
  const kinds = Object.fromEntries(st.kinds.map((k) => [k.k, k]));
  return tblView({
    title: 'Audience', note: `${fmt.n(T.uniq)} unique clients · ${rangeLabel()}${engineNote(st)}`, key: 'vis-' + tab, labels, rows, tabs,
    empty: tab === 'referrers' ? 'No referrers yet. Most CDN hits are direct links and embeds.' : undefined,
    aux: {
      kicker: 'Audience', title: 'Unique visitors · ' + rangeLabel(), series: st.series.uniq,
      gauges: ['browser', 'player', 'embed', 'bot'].map((k) => gauge(KIND[k], fmt.n(kinds[k]?.c || 0) + ' · ' + fmt.pct(share(kinds[k]?.c || 0, T.reqs)), share(kinds[k]?.c || 0, T.reqs), k === 'bot' ? 60 : 101)),
      logLabel: 'Methods', log: st.methods.map((m) => ({ a: m.k, b: fmt.n(m.c) })),
    },
  });
}

function vTunnel() {
  const t = D.live?.tunnel;
  const labels = [{ t: 'Conn', w: 50 }, { t: 'Edge', w: 60 }, { t: 'Location', w: 110 }, { t: 'RTT', w: 70, a: 'r' }, { t: 'Smoothed', w: 76, a: 'r' },
    { t: 'Min', w: 64, a: 'r' }, { t: 'Cwnd', w: 70, a: 'r' }, { t: 'MTU', w: 50, a: 'r' }, { t: 'Lost pkts', w: 70, a: 'r' }, { t: 'Sent', w: 80, a: 'r' }, { t: 'Received', w: 80, a: 'r' }];
  const tabs = [{ label: 'Ingress & restart', icon: 'globe', act: 'go', arg: 'network', on: false }];
  if (!t) return tblViewLoading({
    key: 'tunnel', labels, tabs, note: 'Polling cloudflared metrics endpoint',
    aux: { kicker: 'cloudflared', title: 'Tunnel egress', variant: 'tunnel', gauges: ['HA connections', '404 share since start', 'Proxy errors', 'Process CPU & memory'], logLabel: 'Responses since start' },
    progress: {
      kind: 'live', engine: 'live', rangeLabel: 'live sampler',
      title: D.liveError ? 'Live sampler unreachable' : 'Reading cloudflared Prometheus metrics',
      source: 'cloudflared metrics exporter',
      detail: 'Fetching HA edge registrations, RTT, packet loss, congestion window and egress byte counters',
      error: D.liveError, retryAct: 'retryView', retryArg: 'live',
    },
  });
  if (!t.up) return `<div class="setup"><h5 class="hot">cloudflared metrics unreachable</h5><p>${esc(t.error)}</p><p>Theriac reads <code>${esc(INST.cloudflared_metrics === 'auto' ? 'http://127.0.0.1:20241-20250/metrics (auto)' : INST.cloudflared_metrics)}</code>. If cloudflared restarted on another port, set <code>cloudflared_metrics</code> in <code>${esc(INST.config)}</code>, or pin it with a fixed <code>metrics:</code> address in cloudflared’s config.yml. The Network view can restart the tunnel.</p></div>`;
  const codes = Object.entries(t.codes || {}).sort((a, b) => b[1] - a[1]);
  const tot = codes.reduce((a, [, v]) => a + v, 0);
  const rows = (t.conns || []).map((c) => ({
    cells: [cell('#' + c.id, 'h800'), cell(String(c.colo || '–').toUpperCase(), 'h800'), cell(coloName(c.colo), 'dim'),
      cell(fmt.ms(c.rtt), 'r ' + (c.rtt > 150 ? 'hot' : '')), cell(fmt.ms(c.srtt), 'r dim'), cell(fmt.ms(c.min_rtt), 'r dim'),
      cell(fmt.bytes(c.cwnd), 'r dim'), cell(fmt.n(c.mtu), 'r dim'), cell(fmt.n(c.lost), 'r dim'), cell(fmt.bytes(c.tx), 'r'), cell(fmt.bytes(c.rx), 'r dim')],
    attrs: `data-menu="conn" data-arg="${esc(c.colo)}"`,
  }));
  return tblView({
    title: 'Edge connections', note: `cloudflared ${t.version} · ${t.ha} of 4 HA connections · ${fmt.n(t.registrations)} registrations since start`,
    key: 'tunnel', rows, tabs, labels,
    aux: {
      kicker: 'cloudflared ' + t.version, title: 'Tunnel egress · last ' + Math.round((D.live.hist.tunnel_tx || []).length * 2 / 60) + ' min', series: D.live.hist.tunnel_tx,
      gauges: [
        gauge('HA connections', t.ha + ' / 4', share(t.ha, 4), 101, t.ha < 4),
        gauge('404 share since start', fmt.pct(share(t.codes?.['404'] || 0, tot)), share(t.codes?.['404'] || 0, tot), 50),
        gauge('Proxy errors', fmt.n(t.errors) + ' · ' + fmt.pct(share(t.errors, t.total)), share(t.errors, t.total) * 10, 50),
        gauge('Process CPU / memory', fmt.pct(t.cpu) + ' · ' + fmt.bytes(t.rss), t.cpu || 0, 50),
      ],
      logLabel: `Responses since start · ${fmt.n(tot)} total`,
      logToggle: { id: 'tunnel-responses', act: 'toggleTunnelResponses', open: !S.tunnelResponsesClosed },
      log: codes.map(([k, v]) => ({ a: 'HTTP ' + k, b: fmt.n(v) + ' · ' + fmt.pct(share(v, tot)) })),
    },
  });
}

function vOrigins() {
  const L = D.live;
  const labels = [{ t: 'Hostname', w: 220 }, { t: 'Service', w: 190 }, { t: 'HTTP', w: 56 }, { t: 'Latency', w: 76, a: 'r' }, { t: 'State', w: 100 }, { t: 'Trend', w: 110 }, { t: 'Error', w: 200 }];
  if (!L) return tblViewLoading({
    key: 'origins', labels, note: 'Probing tunnel ingress rules every 15 s',
    aux: { kicker: 'Storage', title: 'media share', variant: 'storage', gauges: ['Mounted volumes'], logLabel: 'Volumes' },
    progress: {
      kind: 'live', engine: 'live', rangeLabel: 'every 15 s',
      title: D.liveError ? 'Live probe snapshot unavailable' : 'Probing tunnel ingress & storage mounts',
      source: 'cloudflared config.yml + HTTP probes',
      detail: 'Testing upstream origin HTTP reachability, response latency history and mounted volume capacity',
      error: D.liveError, retryAct: 'retryView', retryArg: 'live',
    },
  });
  const rows = (L.origins || []).map((o) => {
    const ign = o.hostname !== '*' && originIgnored(o.hostname), bad = o.ok === false && !ign;
    const state = o.ok == null ? '<span class="dim">catch-all</span>'
      : ign ? `<span class="dim ic-inline" title="Ignored: right-click to stop ignoring">${icon('eye-off', 'sm')}<span>ignored${o.ok === false ? ' · down' : ''}</span></span>`
      : o.ok ? `<span class="ok ic-inline">${icon('circle-check', 'sm')}<span>reachable</span></span>` : `<span class="hot h800 ic-inline">${icon('circle-x', 'sm')}<span>DOWN</span></span>`;
    return {
      cells: [cell(o.hostname, 'h800'), cell(o.service, 'dim'), cell(o.status ?? (o.service.startsWith('http_status') ? 'static' : '–'), bad ? 'hot' : ''),
        cell(o.ms == null ? '–' : fmt.ms(o.ms), 'r ' + (o.ms > 250 && !ign ? 'hot' : '')), hcell(state),
        hcell(o.hist && o.hist.length > 1 ? sparkSvg(o.hist, { w: 100, h: 16, cls: '', max: niceMax(o.hist, 1) }).replace('<svg ', '<svg style="width:100px;height:16px;display:block" ') : ''), cell(o.error, ign ? 'dim' : 'hot')],
      attrs: (o.hostname !== '*' ? `data-menu="origin" data-arg="${esc(o.hostname)}"` : '') + (bad ? ' data-sev="crit"' : '') + (ign ? ' data-ignored="1"' : ''),
    };
  });
  const st = L.storage || [];
  const nas = st[0] || {};
  return tblView({
    title: 'Tunnel ingress', note: `${rows.length} rules from cloudflared’s config.yml, checked every 15 s`, key: 'origins', rows,
    actions: [{ label: 'Edit ingress', icon: 'pencil', act: 'go', arg: 'network', on: false }],
    labels: [{ t: 'Hostname', w: 220 }, { t: 'Service', w: 190 }, { t: 'HTTP', w: 56 }, { t: 'Latency', w: 76, a: 'r' }, { t: 'State', w: 100 }, { t: 'Trend', w: 110 }, { t: 'Error', w: 200 }],
    aux: {
      kicker: 'Storage', title: nas.path || 'media share', series: nas.hist,
      gauges: st.map((s) => gauge(s.path + (s.ok ? '' : ' · offline'),
        s.total ? fmt.bytes(s.used, 0) + ' / ' + fmt.bytes(s.total, 0) : s.error || '–', s.total ? share(s.used, s.total) : 100, 90, !s.ok)),
      logLabel: 'Volumes', log: st.map((s) => ({ a: s.path, b: s.ok ? fmt.bytes(s.free) + ' free · ' + fmt.ms(s.ms) : 'offline' })),
    },
  });
}

function vSecurity() {
  const tab = S.tab.security;
  const tabs = [['scanners', 'Scanners', 'skull'], ['notfound', 'Not found', 'search'], ['ips', 'Top clients', 'users']]
    .map(([k, l, ic]) => ({ label: l, icon: ic, act: 'tab', arg: 'security:' + k, on: tab === k }));
  const colDefs = {
    scanners: [{ t: 'Client', w: 130 }, { t: 'CC', w: 36 }, { t: 'Requests', w: 72, a: 'r' }, { t: 'Probes', w: 60, a: 'r' }, { t: 'Flagged as', w: 96 }, { t: 'First', w: 96 }, { t: 'Last', w: 80 }, { t: 'Agent', w: 140 }, { t: 'Sample probe', w: 260 }],
    notfound: [{ t: 'Path', w: 340 }, { t: 'Hits', w: 64, a: 'r' }, { t: 'Clients', w: 64, a: 'r' }, { t: 'Kind', w: 110 }, { t: 'Last', w: 90 }],
    ips: [{ t: 'Client', w: 130 }, { t: 'CC', w: 36 }, { t: 'Requests', w: 72, a: 'r' }, { t: 'Sent', w: 80, a: 'r' }, { t: 'Errors', w: 60, a: 'r' }, { t: 'Probes', w: 60, a: 'r' }, { t: 'Agent', w: 150 }, { t: 'Last', w: 80 }],
  };
  const labels = colDefs[tab] || colDefs.ips;
  if (!statsReady()) return tblViewLoading({
    key: 'sec-' + tab, tabs, labels,
    note: `${rangeLabel()} · scanning probe & suspicious activity`,
    aux: { kicker: 'Threats', title: 'Suspicious requests · ' + rangeLabel(), variant: 'threats', accent: true, gauges: ['Suspicious share', '4xx share (clean)', 'Probe share', 'Bot share', 'Blocked (403)'], logLabel: 'Most probed paths' },
    progress: { kind: 'stats', title: 'Scanning threat surface & scanner probes', source: 'req & rollups', detail: 'Classifying flagged IPs, scanner probe paths, 404 bursts and 403 rejections' },
  });
  const st = D.stats, T = st.totals;
  let rows;
  const ipAttrs = (ip) => `data-act="filterIp" data-arg="${esc(ip)}" data-menu="ip" data-arg2="${esc(ip)}"`;
  if (tab === 'scanners') {
    rows = st.scanners.map((s) => ({ cells: [cell(s.k, 'h800'), cell(s.country || '–', 'dim', cname(s.country)), cell(fmt.n(s.c), 'r'), cell(fmt.n(s.scan), 'r hot h800'), cell(s.why || 'probes', s.why ? 'hot' : 'dim', `${fmt.n(s.sus)} requests left out of error rates`), cell(fmt.dt(s.first), 'dim'), cell(fmt.ago(s.last), 'dim'), cell(s.agent, 'dim'), cell(s.sample || '–', 'dim')], cls: 'click', attrs: ipAttrs(s.k) }));
  } else if (tab === 'notfound') {
    rows = st.notfound.map((p) => ({ cells: [cell(p.k), cell(fmt.n(p.c), 'r h800'), cell(p.u == null ? '–' : fmt.n(p.u), 'r dim'), cell(p.scan ? 'probe' : 'missing file', p.scan ? 'hot' : 'dim'), cell(fmt.ago(p.last), 'dim')], cls: 'click', attrs: `data-act="filterPath" data-arg="${esc(p.k)}"` }));
  } else {
    rows = st.ips.map((s) => ({ cells: [cell(s.k, 'h800'), cell(s.country || '–', 'dim', cname(s.country)), cell(fmt.n(s.c), 'r'), cell(fmt.bytes(s.b), 'r dim'), cell(fmt.n(s.err), 'r ' + (s.err ? 'hot' : 'dim')), cell(fmt.n(s.scan), 'r ' + (s.scan ? 'hot' : 'dim')), cell(s.agent, kindTag(s.kind)), cell(fmt.ago(s.last), 'dim')], cls: 'click', attrs: ipAttrs(s.k) }));
  }
  const probed = st.notfound.filter((p) => p.scan);
  const blocked = (st.statuses.find((s) => s.k === 403) || {}).c || 0;
  return tblView({
    title: 'Threat surface', note: `${fmt.n(T.scans)} probe requests · ${fmt.n(T.sus)} suspicious from ${fmt.n(T.sus_ips)} clients (not in error rates) · ${rangeLabel()} · right-click a client to block it`,
    key: 'sec-' + tab, labels, rows, tabs,
    empty: tab === 'scanners' ? 'No scanners in this range. Probes for .env and the like show up here.' : undefined,
    aux: {
      kicker: 'Threats', title: 'Suspicious requests · ' + rangeLabel(), series: st.series.sus || st.series.e4,
      gauges: [
        gauge('Suspicious share', fmt.pct(share(T.sus, T.reqs)), share(T.sus, T.reqs), 101),
        gauge('4xx share (clean)', fmt.pct(share(T.e4, T.clean)), share(T.e4, T.clean), 40),
        gauge('Probe share', fmt.pct(share(T.scans, T.reqs)), share(T.scans, T.reqs), 20),
        gauge('Bot share', fmt.pct(share(T.bots, T.reqs)), share(T.bots, T.reqs), 60),
        gauge('Blocked (403)', fmt.n(blocked), share(blocked, T.reqs), 101),
      ],
      logLabel: 'Most probed paths', log: probed.map((p) => ({ a: p.k, b: '×' + fmt.n(p.c) + (p.u != null ? ' · ' + fmt.n(p.u) + ' clients' : '') })),
    },
  });
}

function vLatency() {
  const labels = [{ t: 'Path', w: 320 }, { t: 'Host', w: 140 }, { t: 'Hits', w: 60, a: 'r' }, { t: 'Mean', w: 80, a: 'r' }, { t: 'Max', w: 80, a: 'r' }, { t: 'Sent', w: 80, a: 'r' }];
  if (!statsReady()) return tblViewLoading({
    key: 'latency', labels, note: `mean over ≥ 2 hits · ${rangeLabel()}`,
    aux: { kicker: 'Distribution', title: 'Total request duration · ' + rangeLabel(), hist: true, gauges: ['p50', 'p95', 'p99'], logLabel: 'Buckets (ms) · per host' },
    progress: { kind: 'stats', title: 'Computing latency percentiles & histogram', source: 'req & latency buckets', detail: 'Sorting durations for p50, p95, p99 and grouping requests into 11 latency buckets' },
  });
  const st = D.stats, T = st.totals;
  const names = ['<1 ms', '1–5 ms', '5–10 ms', '10–25 ms', '25–50 ms', '50–100 ms', '100–250 ms', '250–500 ms', '0.5–1 s', '1–2.5 s', '≥2.5 s'];
  const hist = names.map((_, i) => (st.latency_hist.find((h) => h.k === i) || {}).c || 0);
  const hmax = Math.max(1, ...hist);
  const chart = `<div class="slabs hv duration-histogram" role="img" aria-label="Distribution of total request duration">${hist.map((v, i) => {
    const color = i >= 8 ? 'var(--color-accent)' : `color-mix(in srgb, var(--color-text) ${35 + i * 5}%, transparent)`;
    const tip = `${names[i]}\nRequests\t${fmt.n(v)}\nShare of requests\t${fmt.pct(share(v, T.reqs))}`;
    return `<span class="slab" data-tip="${esc(tip)}">${v ? `<i style="height:${(v / hmax * 95).toFixed(1)}%;background:${color}"></i>` : ''}</span>`;
  }).join('')}</div>`;
  const rows = st.slowest.map((p) => ({
    cells: [cell(p.k, '', p.host + p.k), cell(p.host, 'dim'), cell(fmt.n(p.c), 'r'), cell(fmt.ms(p.avg), 'r h800 ' + (p.avg > 500 ? 'hot' : '')), cell(fmt.ms(p.max), 'r dim'), cell(fmt.bytes(p.b), 'r dim')],
    cls: 'click', attrs: `data-act="filterPath" data-arg="${esc(p.k)}" data-menu="path" data-arg2="${esc(p.host)}"`,
  }));
  return tblView({
    title: 'Slowest paths', note: `Total duration · mean over ≥ 2 hits · p50 ${fmt.ms(T.p50)} · p95 ${fmt.ms(T.p95)} · p99 ${fmt.ms(T.p99)} · ${rangeLabel()}${engineNote(st)}`, key: 'latency', rows, tabs: [],
    labels: [{ t: 'Path', w: 320 }, { t: 'Host', w: 140 }, { t: 'Hits', w: 60, a: 'r' }, { t: 'Mean', w: 80, a: 'r' }, { t: 'Max', w: 80, a: 'r' }, { t: 'Sent', w: 80, a: 'r' }],
    aux: {
      kicker: 'Distribution', title: 'Total request duration · ' + rangeLabel(), chart,
      gauges: [gauge('p50', fmt.ms(T.p50), T.p50 / 10, 50), gauge('p95', fmt.ms(T.p95), T.p95 / 10, 50), gauge('p99', fmt.ms(T.p99), T.p99 / 10, 50)],
      logLabel: 'Buckets · per host', log: names.map((n, i) => ({ a: n, b: fmt.n(hist[i]) + ' · ' + fmt.pct(share(hist[i], T.reqs)) }))
        .concat(st.latency_hosts.map((h) => ({ a: h.k, b: 'mean ' + fmt.ms(h.avg) + ' · max ' + fmt.ms(h.max) }))),
    },
  });
}

function vHistory() {
  const h = D.hist;
  if (!h) {
    const bands = [
      ['Requests', 'hourly traffic distribution', 0],
      ['Bandwidth', 'bytes transferred per hour', 1.1],
      ['Saved by Brotli', 'precompression bytes saved per hour', 2.0],
      ['Visitors', 'unique IPs per hour', 0.6],
      ['Errors', '4xx & 5xx responses per hour', 2.9],
      ['Latency', 'mean origin response time per hour', 1.7],
    ].map(([label, note, phase]) => `<div class="band"><div class="d-flex between items-baseline mb-4">
      <span class="cap">${esc(label)}</span><span class="small dim">${esc(note)}</span></div>
      ${barsOutline(24, phase)}
      <div class="dim d-flex between fs-95 mt-3"><span>−24 h</span><span>−12 h</span><span>now</span></div></div>`).join('');
    return `<div class="col-fill"><div class="tbar"><span class="small dim">Last 24 hours · access log requests &amp; minute system samples</span></div>
      <section class="col-fill px-18 py-16 oy-auto" data-scroll="hist">
        ${progressPanel({ kind: 'history', rangeLabel: 'last 24 h', title: 'Building 24-hour hourly timeline', source: 'req & rollup_hour + metric', detail: 'Computing 24 hourly bands across requests, bandwidth, Brotli savings, latency, Tunnel RTT, NAS and Caddy CPU' })}
        <div class="sm-bands-ghost">${bands}</div>
      </section></div>`;
  }
  const hourLbl = (i) => fmt.hm(h.hours[i]) + '–' + fmt.hm(h.hours[i] + 3600);
  const band = (label, note, arr, fv, hotFn) => {
    const m = Math.max(1e-9, ...arr.map((v) => v || 0));
    const slabs = arr.map((v, i) => {
      const hot = v != null && hotFn && hotFn(v, i);
      const bg = hot ? 'var(--color-accent)' : `color-mix(in srgb,var(--color-text) ${(40 + (v || 0) / m * 50).toFixed(0)}%,transparent)`;
      return `<span class="slab" data-tip="${esc(hourLbl(i) + '\n' + label + '\t' + (v == null ? 'no data' : fv(v)))}"><i style="height:${v == null || v === 0 ? 0 : Math.max(3, v / m * 100).toFixed(1)}%;background:${bg}"></i></span>`;
    }).join('');
    return `<div class="band"><div class="d-flex between items-baseline mb-4">
      <span class="cap">${esc(label)}</span><span class="small dim">${esc(note)}</span></div>
      <div class="slabs hv">${slabs}</div>
      <div class="dim d-flex between fs-95 mt-3"><span>−24 h</span><span>−12 h</span><span>now</span></div></div>`;
  };
  const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
  const peak = (a) => { let bi = 0; a.forEach((v, i) => { if ((v || 0) > (a[bi] || 0)) bi = i; }); return bi; };
  const mean = (a) => { const v = a.filter((x) => x != null); return v.length ? sum(v) / v.length : null; };
  const pr = peak(h.reqs);
  return `<div class="col-fill"><div class="tbar"><span class="small dim">Last 24 hours · requests from the access log · vitals from minute samples${engineNote(h)}</span></div>
    <section class="col-fill px-18 py-16 oy-auto" data-scroll="hist">
    ${band('Requests', `${fmt.n(sum(h.reqs))} total · peak ${fmt.n(h.reqs[pr])} at ${fmt.hm(h.hours[pr])}`, h.reqs, (v) => fmt.n(v) + ' requests')}
    ${band('Bandwidth', fmt.bytes(sum(h.bytes)) + ' sent', h.bytes, (v) => fmt.bytes(v))}
    ${band('Saved by Brotli', fmt.bytes(sum(h.saved)) + ' not sent thanks to precompression', h.saved, (v) => fmt.bytes(v))}
    ${band('Visitors', 'unique IPs per hour', h.uniq, (v) => fmt.n(v) + ' clients')}
    ${band('Errors', `${fmt.n(sum(h.err))} 4xx/5xx · red where errors exceed half the traffic`, h.err, (v) => fmt.n(v) + ' errors', (v, i) => v > h.reqs[i] / 2)}
    ${band('Latency', 'mean origin time per hour', h.dur, (v) => fmt.ms(v), (v) => v > 500)}
    ${band('Tunnel RTT', 'mean ' + fmt.ms(mean(h.tunnel_rtt)), h.tunnel_rtt, (v) => fmt.ms(v), (v) => v > 150)}
    ${band('NAS latency', 'mean ' + fmt.ms(mean(h.nas_ms)), h.nas_ms, (v) => fmt.ms(v), (v) => v > 250)}
    ${band('Caddy CPU', 'mean ' + fmt.pct(mean(h.caddy_cpu)), h.caddy_cpu, (v) => fmt.pct(v), (v) => v > 50)}
  </section></div>`;
}

function vEdge() {
  const e = D.edge;
  if (!e) {
    const kpiGhost = (k, sub) => `<div><div class="cap">${esc(k)}</div><div class="val dim">–</div><div class="small dim ell">${esc(sub)}</div></div>`;
    const crow = tableHeadGhost('edge', [{ t: 'Country', w: 170 }, { t: 'CC', w: 40 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Sent', w: 80, a: 'r' }, { t: 'Threats', w: 60, a: 'r' }]);
    return `<div class="col-fill">
      <div class="tbar"><span class="small dim">Cloudflare edge analytics · querying GraphQL API</span></div>
      <div class="kpis">
        ${kpiGhost('Requests · 24 h', 'at the Cloudflare edge')}
        ${kpiGhost('Served from cache', 'cached responses')}
        ${kpiGhost('Bandwidth · 24 h', 'to visitors')}
        ${kpiGhost('Cached bandwidth', 'saved on uplink')}
        ${kpiGhost('Threats', 'blocked or challenged')}
        ${kpiGhost('Unique visitors', 'peak hour count')}
      </div>
      <div class="grid2 cols-135 fill">
        <section class="panel oy-auto">
          ${progressPanel({ kind: 'edge', engine: 'cloudflare', rangeLabel: '24 h hourly + 30 d daily', title: 'Querying Cloudflare GraphQL analytics', source: 'Cloudflare GraphQL API', detail: 'Fetching 24-hour hourly cache hit ratios, 30-day totals, threat counts and per-country metrics' })}
          <div class="ph smt-4"><h5>${icon('activity')}Edge requests · 24 h</h5><span class="small dim">cached and other responses</span></div>
          ${barsOutline(24, 0.8)}
          <div class="axis"><span>−24 h</span><span>hourly</span><span>now</span></div>
          <div class="ph smt-4"><h5>${icon('chart-area')}Edge requests · 30 days</h5><span class="small dim">daily distribution outline</span></div>
          ${barsOutline(30, 1.9)}
          <div class="axis"><span>−30 d</span><span>daily</span><span>today</span></div>
        </section>
        <section class="aside">
          <div class="ph ph-pad"><h5>${icon('earth')}Countries at the edge</h5></div>
          <div class="bt-div"></div>
          <div class="twrap ghost-table">${crow.head}${ghostRows(crow.cols, 6, ['Awaiting GraphQL response…', '··', '–', '–', '–'])}</div>
        </section>
      </div>
    </div>`;
  }
  const setup = `<div class="setup">
    <h5>${icon('cloud')}Connect Cloudflare edge analytics</h5>
    <p>Cloudflare shows traffic for the entire zone, including requests served from cache, handled at the edge, or routed to other origins.</p>
    <ol>
      <li>Open <b>dash.cloudflare.com → My Profile → API Tokens → Create Token → Custom token</b>.</li>
      <li>Permissions: <code>Zone · Analytics · Read</code> and <code>Zone · Zone · Read</code>. Zone resources: <code>${esc(INST.zone)}</code> only.</li>
      <li>Put the token in <code>${esc(INST.config)}</code> (or the <code>${esc(INST.token_env)}</code> environment variable) and restart Theriac:</li>
    </ol>
    <pre><code>{
  "cloudflare": { "api_token": "paste-token-here", "zone_name": "${esc(INST.zone)}" }
}</code></pre>
    <p class="dim">The Network view lists the other permissions Theriac can use.</p>
    ${e.configured ? `<p class="hot"><b>Last attempt failed:</b> ${esc(e.error)}</p><button class="btn btn-secondary" data-act="edgeRetry">${icon('refresh-cw', 'sm')}Retry now</button>` : ''}
  </div>`;
  if (!e.configured || !e.ok) return setup;
  const hrs = e.hours || [], days = e.days || [];
  const { requests: req, cachedRequests: creq, bytes: byt, cachedBytes: cbyt, threats: thr } = edgeTotals(hrs);
  const uniq = Math.max(0, ...hrs.map((x) => x.uniq?.uniques || 0));
  const kpi = (k, v, sub, hot) => `<div><div class="cap">${esc(k)}</div><div class="val ${hot ? 'hot' : ''}">${esc(v)}</div><div class="small dim ell">${esc(sub)}</div></div>`;
  const bars = (list, total, cached, label) => {
    const m = Math.max(1, ...list.map(total));
    // .slabs.hv: each bar in a full-height column that carries the hover tip (hover.css / hover.js)
    return `<div class="slabs hv min-h-90">${list.map((x) => {
      const t = total(x) || 0, c = cached(x) || 0, s = x.sum || {}, u = x.uniq?.uniques;
      const tip = [label(x), 'Requests\t' + fmt.n(t),
        `Cache hit\t${fmt.n(c)} · ${fmt.pct(share(c, t))}\tvar(--color-text)`,
        `Other responses\t${fmt.n(t - c)} · ${fmt.pct(share(t - c, t))}\tvar(--color-accent)`,
        'Sent\t' + fmt.bytes(s.bytes) + (s.cachedBytes ? ' · ' + fmt.pct(share(s.cachedBytes, s.bytes)) + ' cached' : ''),
        u != null ? 'Visitors\t' + fmt.n(u) : '', s.threats ? 'Threats\t' + fmt.n(s.threats) : ''].filter(Boolean).join('\n');
      return `<span class="slab" data-tip="${esc(tip)}"><span class="stack" style="height:${Math.max(t ? 3 : 0, t / m * 100).toFixed(1)}%">
        <span style="flex:${c};background:var(--color-text)"></span><span style="flex:${t - c};background:var(--color-accent)"></span></span></span>`;
    }).join('')}</div>`;
  };
  const countries = {};
  hrs.forEach((x) => (x.sum.countryMap || []).forEach((c) => {
    const o = countries[c.clientCountryName] || (countries[c.clientCountryName] = { r: 0, b: 0, t: 0 });
    o.r += c.requests; o.b += c.bytes; o.t += c.threats;
  }));
  const crow = Object.entries(countries).sort((a, b) => b[1].r - a[1].r).slice(0, 40)
    .map(([k, v]) => ({ cells: [cell(cname(k)), cell(k, 'dim'), cell(fmt.n(v.r), 'r h800'), cell(fmt.bytes(v.b), 'r dim'), cell(fmt.n(v.t), 'r ' + (v.t ? 'hot' : 'dim'))] }));
  return `<div class="col-fill">
    <div class="tbar"><span class="small dim">Cloudflare edge analytics · refreshed ${esc(fmt.ago(e.fetched))}</span><div class="grow"></div>
      <button class="pill" data-act="edgeRetry">${icon('refresh-cw', 'sm')}Refresh</button></div>
    <div class="kpis">
      ${kpi('Requests · 24 h', fmt.n(req), 'at the Cloudflare edge')}
      ${kpi('Cached requests', fmt.pct(share(creq, req)), fmt.n(creq) + ' requests counted as cached')}
      ${kpi('Bandwidth · 24 h', fmt.bytes(byt), 'to visitors')}
      ${kpi('Cached bandwidth', fmt.pct(share(cbyt, byt)), fmt.bytes(cbyt) + ' served from cache')}
      ${kpi('Threats', fmt.n(thr), 'blocked or challenged', thr > 0)}
      ${kpi('Unique visitors', fmt.n(uniq), 'peak hour · Cloudflare count')}
    </div>
    <div class="grid2 cols-135 fill">
      <section class="panel oy-auto">
        <div class="ph"><h5>${icon('activity')}Edge requests · 24 complete hours</h5><span class="small dim">cached and other responses</span></div>
        ${bars(hrs, (x) => x.sum.requests, (x) => x.sum.cachedRequests, (x) => { const ts = Date.parse(x.dimensions.datetime) / 1000; return fmt.dt(ts) + ' – ' + fmt.hm(ts + 3600); })}
        <div class="axis"><span>−24 h</span><span>hourly</span><span>now</span></div>
        <div class="ph smt-4"><h5>${icon('chart-area')}Edge requests · 30 days</h5><span class="small dim">${fmt.n(days.reduce((a, x) => a + x.sum.requests, 0))} requests · ${esc(fmt.bytes(days.reduce((a, x) => a + x.sum.bytes, 0)))}</span></div>
        ${bars(days, (x) => x.sum.requests, (x) => x.sum.cachedRequests, (x) => { const d = new Date(x.dimensions.date + 'T00:00'); return isNaN(d) ? x.dimensions.date : d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }); })}
        <div class="axis"><span>−30 d</span><span>daily</span><span>today</span></div>
      </section>
      <section class="aside">
        <div class="ph ph-pad"><h5>${icon('earth')}Countries at the edge</h5></div>
        <div class="bt-div"></div>
        ${table('edge', [{ t: 'Country', w: 170 }, { t: 'CC', w: 40 }, { t: 'Requests', w: 80, a: 'r' }, { t: 'Sent', w: 80, a: 'r' }, { t: 'Threats', w: 60, a: 'r' }], crow)}
      </section>
    </div>
  </div>`;
}

/* ---- insights */

function barList(rows, o) {
  const max = Math.max(1, ...rows.map(o.value));
  const tag = o.button ? 'button' : 'div';
  return rows.map((r) => `<${tag}${o.button ? ' type="button"' : ''} class="bl ${o.hot && o.hot(r) ? 'hot' : ''}" ${o.attrs ? o.attrs(r) : ''}><span class="ell" title="${esc(o.title ? o.title(r) : o.label(r))}">${o.labelHtml ? o.labelHtml(r) : esc(o.label(r))}</span>
    <span class="blbar"><i style="width:${share(o.value(r), max).toFixed(1)}%"></i></span><span class="r small">${esc(o.fmtv(r))}</span></${tag}>`).join('') || '<div class="small dim">No data in this range yet.</div>';
}
const panel = (title, note, body, cls = '', ic = '') => `<section class="panel ${cls}"><div class="ph"><h5>${ic ? icon(ic) : ''}${esc(title)}</h5><span class="small dim ell">${esc(note || '')}</span></div><div class="scroll">${body}</div></section>`;
function vInsights() {
  const I = D.insights;
  if (!I || I.range !== statsRange()) {
    const gbars = (w = [76, 54, 41, 29, 18]) => w.map((p, idx) => `<div class="bl ghost" aria-hidden="true"><span class="dim">${idx === 0 ? 'Waiting for distribution…' : '·'}</span><span class="blbar"><i style="width:${p}%"></i></span><span class="r small dim">–</span></div>`).join('');
    const dayCols = tableHeadGhost('ins-daily', [{ t: 'Date', w: 90 }, { t: 'Requests', w: 70, a: 'r' }, { t: 'Visitors', w: 64, a: 'r' }, { t: 'Sent', w: 76, a: 'r' }, { t: 'Errors', w: 52, a: 'r' }]);
    const dayHints = ['Waiting…', '–', '–', '–', '–'];
    return `<div class="col-fill oy-auto">
      ${progressPanel({ kind: 'insights', title: 'Computing multi-dimensional insights', source: 'req & rollups + library index', detail: 'Building 7×24 activity heatmap, returning visitor cohorts, daily rollups, size histograms and heavy clients' })}
      <div class="ins">
        ${panel('Weekly rhythm', 'requests by weekday × hour · ' + rangeLabel(), heatOutline(), 'span2', 'calendar')}
        ${panel('Visitors & outcomes', rangeLabel(), `<div class="d-flex gap-26 mx-0 mt-4 mb-8"><div><div class="cap">Returning</div><div class="big-num dim">–</div></div><div><div class="cap">New</div><div class="big-num dim">–</div></div></div><div class="stackbar ghost"><i style="flex:6"></i><i style="flex:4"></i></div><div class="small dim">Returning vs new cohorts &amp; 2xx–5xx response shares</div>`, '', 'users')}
        <section class="panel"><div class="ph"><h5>${icon('calendar')}By day</h5></div><div class="twrap ghost-table">${dayCols.head}${ghostRows(dayCols.cols, 5, dayHints)}</div></section>
        ${panel('File types', 'successful requests by extension', gbars(), '', 'file')}
        ${panel('Response sizes', 'bytes on the wire per response', gbars([62, 84, 58, 36, 22]), '', 'ruler')}
      </div>
    </div>`;
  }
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  I.heat.forEach((h) => { grid[(h.d + 6) % 7][h.h] += h.c; });
  const hmax = Math.max(1, ...grid.flat());
  const heat = `<div class="heat"><span class="lbl"></span>${Array.from({ length: 24 }, (_, h) => `<span class="lbl jc-center">${h % 3 === 0 ? String(h).padStart(2, '0') : ''}</span>`).join('')}` +
    grid.map((row, d) => `<span class="lbl">${days[d]}</span>` + row.map((v, h) =>
      `<span title="${days[d]} ${String(h).padStart(2, '0')}:00 · ${fmt.n(v)} requests" style="${v ? `background:color-mix(in srgb,var(--color-accent) ${(25 + v / hmax * 75).toFixed(0)}%,var(--heat0))` : ''}"></span>`).join('')).join('') + '</div>';
  const cls = Object.fromEntries(I.classes.map((c) => [c.k, c.c]));
  const ctot = Math.max(1, I.classes.reduce((a, c) => a + c.c, 0));
  const classBar = `<div class="stackbar">${[[2, 'var(--color-text)'], [3, 'var(--color-neutral-500)'], [4, 'color-mix(in srgb, var(--color-danger) 62%, var(--color-neutral-500))'], [5, 'var(--color-danger)']]
    .map(([k, col]) => cls[k] ? `<i title="${k}xx · ${fmt.n(cls[k])}" style="flex:${cls[k]};background:${col}"></i>` : '').join('')}</div>
    <div class="small dim">${[2, 3, 4, 5].map((k) => `${k}xx ${fmt.pct(share(cls[k] || 0, ctot))}`).join(' · ')}</div>`;
  const ret = `<div class="d-flex gap-26 mx-0 mt-4 mb-8"><div><div class="cap">Returning</div><div class="big-num">${fmt.n(I.returning)}</div></div>
    <div><div class="cap">New</div><div class="big-num">${fmt.n(I.visitors - I.returning)}</div></div></div>
    <div class="stackbar"><i title="Returning · ${fmt.n(I.returning)} · ${fmt.pct(share(I.returning, I.visitors))} of visitors" style="flex:${I.returning || 0};background:var(--color-text)"></i><i title="New · ${fmt.n(I.visitors - I.returning)} · ${fmt.pct(share(I.visitors - I.returning, I.visitors))} of visitors" style="flex:${(I.visitors - I.returning) || 0};background:var(--color-accent)"></i></div>
    <div class="small dim">Returning = seen before this range began (data since ${esc(fmt.dt(D.live?.db?.first))}).</div>
    <div class="cap smt-4">Status classes</div>${classBar}
    <div class="cap smt-4">Protocols (Cloudflare → origin)</div><div class="small">${I.protos.map((p) => esc(p.k || '–') + ' ' + fmt.n(p.c)).join(' · ') || '–'}</div>`;
  const inv = I.inventory;
  const dailyRows = I.daily.slice().reverse().map((d) => ({ cells: [cell(d.k, 'h800'), cell(fmt.n(d.c), 'r'), cell(fmt.n(d.u), 'r dim'), cell(fmt.bytes(d.b), 'r dim'), cell(fmt.n(d.e), 'r ' + (d.e ? 'hot' : 'dim'))] }));
  return `<div class="ins">
    ${panel('Weekly rhythm', 'requests by weekday × hour · local time · ' + rangeLabel() + engineNote(I), heat, 'span2', 'calendar')}
    ${panel('Visitors & outcomes', rangeLabel(), ret, '', 'users')}
    <section class="panel"><div class="ph"><h5>${icon('calendar')}By day</h5><button class="pill" data-act="exportTable" data-arg="ins-daily">${icon('download', 'sm')}CSV</button></div>
      ${table('ins-daily', [{ t: 'Date', w: 90 }, { t: 'Requests', w: 70, a: 'r' }, { t: 'Visitors', w: 64, a: 'r' }, { t: 'Sent', w: 76, a: 'r' }, { t: 'Errors', w: 52, a: 'r' }], dailyRows)}</section>
    ${panel('File types', 'successful requests by extension', barList(I.exts, { label: (r) => r.k, value: (r) => r.c, fmtv: (r) => fmt.n(r.c) + ' · ' + fmt.bytes(r.b) }), '', 'file')}
    ${panel('Response sizes', 'bytes on the wire per response', barList(I.sizes.map((s) => ({ ...s, l: I.size_labels[s.k] })).sort((a, b) => a.k - b.k), { label: (r) => r.l, value: (r) => r.c, fmtv: (r) => fmt.n(r.c) + ' · ' + fmt.bytes(r.b) }), '', 'ruler')}
    ${hasCap('analytics.visitors') ? panel('Heaviest clients', 'by bytes sent · right-click for actions', barList(I.clients, {
      label: (r) => r.k, title: (r) => r.k + ' · ' + cname(r.country) + ' · ' + r.agent,
      labelHtml: (r) => `${esc(r.k)} <span class="dim">${esc(r.country || '')} · ${esc(r.agent)}</span>`,
      value: (r) => r.b, fmtv: (r) => fmt.bytes(r.b), hot: (r) => r.kind === 'bot',
      attrs: (r) => `data-menu="ip" data-arg="${esc(r.k)}" data-act="filterIp" style="cursor:pointer"` }), '', 'user') : ''}
    ${panel('Busiest hours', rangeLabel(), barList(I.busiest, { label: (r) => fmt.dt(r.t), value: (r) => r.c, fmtv: (r) => fmt.n(r.c) + ' req · ' + fmt.n(r.u) + ' vis' }), '', 'flame')}
    ${panel('Content categories', 'served, by bytes', barList(I.cats, { label: (r) => r.k, value: (r) => r.b, fmtv: (r) => fmt.bytes(r.b) + ' · ' + fmt.n(r.c) }), '', 'layers')}
    ${panel('Library by type', inv ? `${fmt.n(inv.files)} files · ${fmt.bytes(inv.bytes)} · scanned ${fmt.ago(inv.ts)}` : 'first scan pending',
      inv ? barList(inv.cats, { label: (r) => r.k + ' · ' + fmt.n(r.c), value: (r) => r.b, fmtv: (r) => fmt.bytes(r.b) }) : '', '', 'hard-drive')}
    ${panel('Library by folder', inv ? `${fmt.n(inv.variants)} Brotli variants · ${fmt.bytes(inv.variant_bytes)}` : '',
      inv ? barList(inv.folders, { label: (r) => r.k + ' · ' + fmt.n(r.c), value: (r) => r.b, fmtv: (r) => fmt.bytes(r.b), attrs: (r) => r.k !== '(root)' ? `data-act="fgo" data-arg="${esc('/' + r.k)}" style="cursor:pointer"` : '' }) : '', '', 'folder')}
    ${panel('Largest files', 'in storage', inv ? barList(inv.largest, { label: (r) => r.k, value: (r) => r.b, fmtv: (r) => fmt.bytes(r.b) }) : '', '', 'file-archive')}
  </div>`;
}

/* ---- compression */

function vCompression() {
  const C = D.comp, tab = S.tab.compression;
  if (!C || C.range !== statsRange()) {
    const compCols = tab === 'files'
      ? [{ t: 'File', w: 340 }, { t: 'Original', w: 86, a: 'r' }, { t: 'Brotli', w: 86, a: 'r' }, { t: 'Saving', w: 70, a: 'r' }, { t: 'Compressed', w: 110 }]
      : tab === 'runs'
        ? [{ t: 'When', w: 110 }, { t: 'Trigger', w: 80 }, { t: 'Scanned', w: 70, a: 'r' }, { t: 'New', w: 50, a: 'r' }, { t: 'In → out', w: 150, a: 'r' }, { t: 'Skipped', w: 64, a: 'r' }, { t: 'Removed', w: 66, a: 'r' }, { t: 'Errors', w: 56, a: 'r' }, { t: 'Took', w: 64, a: 'r' }, { t: 'Note', w: 180 }]
        : [{ t: 'Content type', w: 200 }, { t: 'Requests', w: 76, a: 'r' }, { t: 'Compressed', w: 90, a: 'r' }, { t: 'Sent', w: 86, a: 'r' }, { t: 'Saved (br)', w: 90, a: 'r' }];
    return tblViewLoading({
      key: 'comp-' + tab, kind: 'compression',
      note: 'Querying Brotli store, run log & wire savings',
      tabs: [['files', 'Store', 'archive'], ['runs', 'Run log', 'list'], ['served', 'Served', 'send']].map(([k, label, ic]) => ({ label, icon: ic, act: 'tab', arg: 'compression:' + k, on: tab === k })),
      labels: compCols,
      aux: { kicker: 'Precompression', title: 'Bytes saved · ' + rangeLabel(), variant: 'bytes', gauges: ['Brotli store', 'Responses compressed', 'Saved on wire', 'Not worth compressing'], logLabel: 'Encodings served · ' + rangeLabel() },
      progress: { kind: 'compression', engine: 'compress', title: 'Loading Brotli precompression telemetry', source: 'cfiles, crun & req encodings', detail: 'Counting stored Brotli variants, recent sweep runs and response savings by MIME type' },
    });
  }
  const st = C.status || {}, o = C.originals || {};
  const br = (C.store || []).find((s) => s.k === 'br') || { files: 0, orig: 0, size: 0 };
  const served = Object.fromEntries((C.served || []).map((s) => [s.k, s]));
  const totReq = (C.served || []).reduce((a, s) => a + s.c, 0);
  const encReq = totReq - (served.identity?.c || 0);
  const savedTot = (C.served || []).reduce((a, s) => a + (s.saved || 0), 0);
  let labels, rows;
  if (tab === 'files') {
    labels = [{ t: 'File', w: 340 }, { t: 'Original', w: 86, a: 'r' }, { t: 'Brotli', w: 86, a: 'r' }, { t: 'Saving', w: 70, a: 'r' }, { t: 'Compressed', w: 110 }];
    rows = C.files.map((f) => ({ cells: [pathCell(f.k), cell(fmt.bytes(f.orig), 'r dim'), cell(fmt.bytes(f.br ?? f.best), 'r h800'), cell(fmt.pct(100 - share(f.best, f.orig)), 'r'),
      cell(fmt.shortAgo(f.created), 'dim', f.created ? new Date(f.created * 1000).toISOString() : '')],
      cls: 'click', attrs: `data-act="fgoFile" data-arg="${esc(f.k)}" data-menu="path" data-arg2="${esc(cdnHost())}"` }));
  } else if (tab === 'runs') {
    labels = [{ t: 'When', w: 110 }, { t: 'Trigger', w: 80 }, { t: 'Scanned', w: 70, a: 'r' }, { t: 'New', w: 50, a: 'r' }, { t: 'In → out', w: 150, a: 'r' }, { t: 'Skipped', w: 64, a: 'r' }, { t: 'Removed', w: 66, a: 'r' }, { t: 'Errors', w: 56, a: 'r' }, { t: 'Took', w: 64, a: 'r' }, { t: 'Note', w: 180 }];
    rows = C.runs.map((r) => ({ cells: [cell(fmt.dt(r.ts), 'dim'), cell(r.trigger), cell(fmt.n(r.scanned), 'r dim'), cell(fmt.n(r.compressed), 'r h800'),
      cell(r.bytes_in ? fmt.bytes(r.bytes_in) + ' → ' + fmt.bytes(r.bytes_out) : '–', 'r'), cell(fmt.n(r.skipped), 'r dim'), cell(fmt.n(r.removed), 'r dim'),
      cell(fmt.n(r.errors), 'r ' + (r.errors ? 'hot' : 'dim')), cell(fmt.n1(r.secs) + ' s', 'r dim'), cell(r.note, 'dim')] }));
  } else {
    labels = [{ t: 'Content type', w: 200 }, { t: 'Requests', w: 76, a: 'r' }, { t: 'Compressed', w: 90, a: 'r' }, { t: 'Sent', w: 86, a: 'r' }, { t: 'Saved (br)', w: 90, a: 'r' }];
    rows = C.by_type.map((t) => ({ cells: [cell(t.k), cell(fmt.n(t.c), 'r'), cell(fmt.pct(share(t.enc, t.c)), 'r h800'), cell(fmt.bytes(t.b), 'r dim'), cell(t.saved ? fmt.bytes(t.saved) : '–', 'r')] }));
  }
  const runLine = st.running ? `running (${st.trigger}) · ${fmt.n(st.scanned || 0)} scanned · ${fmt.n(st.done || 0)} compressed · ${st.current || ''}`
    : `idle · next scan ${st.next_scan ? 'in ' + fmt.dur(st.next_scan - Date.now() / 1000) : '–'}`;
  return tblView({
    title: 'Brotli · ' + ({ files: 'Store', runs: 'Run log', served: 'Served' }[tab] || 'Store'),
    note: runLine, key: 'comp-' + tab, labels, rows,
    tabs: [['files', 'Store', 'archive'], ['runs', 'Run log', 'list'], ['served', 'Served', 'send']].map(([k, label, ic]) =>
      ({ label, icon: ic, act: 'tab', arg: 'compression:' + k, on: tab === k })),
    actions: [{ label: st.running ? 'Scanning…' : 'Scan now', icon: 'refresh-cw', act: 'compressRun', arg: '', on: false }],
    empty: tab === 'files' ? 'Nothing precompressed yet. The first scan runs shortly after start.' : undefined,
    aux: {
      kicker: 'Precompression', title: 'Bytes saved · ' + rangeLabel(), series: C.series.saved,
      gauges: [
        gauge('Store · ' + fmt.n(br.files) + ' files', fmt.bytes(br.orig) + ' → ' + fmt.bytes(br.size), 100 - share(br.size, br.orig), 101),
        gauge('Responses compressed', fmt.pct(share(encReq, totReq)), share(encReq, totReq), 101),
        gauge('Saved on the wire', fmt.bytes(savedTot), share(savedTot, savedTot + (served.br?.b || 0)), 101),
        gauge('Not worth compressing', fmt.n(C.skipped) + ' files', share(C.skipped, C.skipped + (o.files || 0)), 101),
      ],
      logLabel: 'Encodings served · ' + rangeLabel(),
      log: (C.served || []).map((s) => ({ a: s.k === 'identity' ? 'identity · uncompressed' : s.k + (s.k === 'br' ? ' · precompressed' : ' · on the fly'), b: fmt.n(s.c) + ' · ' + fmt.bytes(s.b) })),
      logExtra: { label: 'Top saved files', rows: (C.savers || []).slice(0, 10).map((s) => ({ a: s.k, b: 'saved ' + fmt.bytes(s.saved), path: true })) },
    },
  });
}

/* ---- settings */

const seg = (items, cur, act) => `<div class="seg-row">${items.map(([v, l]) =>
  `<button class="${String(cur) === String(v) ? 'on' : ''}" data-act="${act}" data-arg="${esc(v)}">${l}</button>`).join('')}</div>`;
const toggle = (on, act, dis = '') => `<label class="sw" title="${on ? 'On' : 'Off'}"><input type="checkbox" data-change="${act}" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''}><b></b></label>`;
const setRow = (title, desc, control) => `<div class="set-row"><div class="min-w0"><div class="h800">${esc(title)}</div>
  <div class="small dim">${esc(desc)}</div></div><div class="set-ctl">${control}</div></div>`;
function vSettings() {
  const pct = Math.round(S.scale * 100), eff = Math.round(zoomNow * 100);
  const row = setRow;
  const effNote = eff !== pct ? `Showing ${eff} % on this narrow screen.` : 'Browser zoom (Ctrl + and Ctrl −) works too.';
  const acc = S.accent || INST.accent || '#ec3013';
  const allViews = navLeaves(NAV_GROUPS.flatMap(([, ids]) => ids)).map((v) => [hubOf(v), v]);
  const navRows = NAV_GROUPS.map(([g, ids]) => `<div class="cap gh">${esc(g || 'Overview')}</div>` + ids.map((v) => {
    const hid = (S.navHidden || []).includes(v), pin = (S.navPinned || []).includes(v);
    return `<span class="row">${icon(VIEWS[v][2], 'sm')}${esc(VIEWS[v][0])}</span>
      <button class="pill ${pin ? 'on' : ''}" data-act="navPin" data-arg="${v}" title="Pin to the top">${icon(pin ? 'star' : 'star-off', 'sm')}</button>
      <button class="pill ${hid ? '' : 'on'}" data-act="navHide" data-arg="${v}" title="${hid ? 'Hidden' : 'Shown'}">${icon(hid ? 'eye-off' : 'eye', 'sm')}</button>
      <button class="pill" data-act="navMove" data-arg="${v}|-1" title="Move up" ${pin ? '' : 'disabled'}>${icon('chevron-up', 'sm')}</button>
      <button class="pill" data-act="navMove" data-arg="${v}|1" title="Move down" ${pin ? '' : 'disabled'}>${icon('chevron-down', 'sm')}</button>`;
  }).join('')).join('');
  const vitalSlots = Array.from({ length: 8 }, (_, i) => `<select class="input" data-change="vitalSlot" data-arg="${i}">
    <option value="">– empty –</option>${Object.entries(VITALS).map(([k, [l]]) => `<option value="${k}" ${(S.vitals || [])[i] === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`).join('');
  const q = (S.setQ || '').trim(), tab = S.setTab || 'prefs';
  const emails = meOwner() || meCan('mail.manage') || meCan('alerts.config');
  const webhooks = meOwner() || meCan('mail.manage');
  const canBrand = ['root', 'admin'].includes(D.me?.role);
  const canTranscode = meCan('media.manage');
  const modules = new Set();
  if (q || tab === 'account') { modules.add('admin'); modules.add('control'); }
  if (canBrand && (q || tab === 'branding' || tab === 'audio-player')) modules.add('control');
  if (canTranscode && (q || tab === 'media' || tab === 'metadata')) modules.add('control');
  if (emails && (q || tab === 'emails')) { modules.add('control'); modules.add('emails'); }
  if (webhooks && (q || tab === 'webhooks')) modules.add('webhooks');
  for (const name of modules) if (!MOD_LOADED.has(name) && !MOD_ERRORS[name]) ensureModule(name);
  const tabs = [['prefs', 'Preferences', 'sliders-horizontal'], ['account', 'Account', 'user'], ['warnings', 'Warnings', 'triangle-alert']].concat(
    canBrand ? [['branding', 'Branding', 'palette'], ['audio-player', 'Audio Player', 'music']] : [],
    canTranscode ? [['media', 'Media', 'music'], ['metadata', 'Metadata', 'shield']] : [],
    emails ? [['emails', 'E-mails', 'mail']] : [],
    webhooks ? [['webhooks', 'Webhooks', 'send']] : [],
    [['about', 'About', 'info']]
  );
  const head = `<div class="set-head span2"><nav class="hubtabs" role="tablist">${tabs.map(([k, l, ic]) =>
    `<button class="${!q && tab === k ? 'on' : ''}" data-act="setTab" data-arg="${k}" role="tab" aria-selected="${!q && tab === k}">${icon(ic, 'sm')}${l}</button>`).join('')}</nav>
    <label class="set-q">${icon('search')}<input id="setq" class="input" placeholder="Filter settings" value="${esc(S.setQ || '')}" autocomplete="off" spellcheck="false" aria-label="Filter settings"></label></div>`;
  const account = MOD_LOADED.has('admin') && MOD_LOADED.has('control')
    ? SETTINGS_PANELS.map((f) => { try { return f(row, toggle, seg); } catch (e) { return `<section class="panel"><div class="empty">${esc(e.message)}</div></section>`; } }).join('')
    : `<section class="panel span2">${moduleStatus('Loading account settings', 'admin', 'control')}</section>`;
  const transcoding = canTranscode && (q || tab === 'media')
    ? (MOD_LOADED.has('control') ? transcodingPanel(row, toggle) : `<section class="panel span2">${moduleStatus('Loading media settings', 'control')}</section>`)
    : '';
  const metadata = canTranscode && (q || tab === 'metadata')
    ? (MOD_LOADED.has('control') ? metadataPanel(row, toggle) : `<section class="panel span2">${moduleStatus('Loading metadata settings', 'control')}</section>`)
    : '';
  return `<div class="settings" data-scroll="settings">${head}${q || tab === 'account' ? account : ''}${transcoding}${metadata}${q || tab === 'prefs' ? `
    <section class="panel span2">
      <div class="ph"><h5>${icon('palette')}Appearance</h5><span class="small dim">${S.syncPrefs ? '(synced to account)' : 'saved in this browser'}</span></div>
      ${row('Theme', 'Choose between Dark, Light, or Automatic.', seg([['auto', icon('monitor', 'sm') + 'System'], ['light', icon('sun', 'sm') + 'Light'], ['dark', icon('moon', 'sm') + 'Dark']], S.theme, 'setTheme'))}
      ${row('Accent/Highlight', 'Customize how Theriac highlights charts and similar interactions. You can configure this per-instance.',
        `<span class="row" style="gap:6px">${ACCENTS.map(([c, n]) => `<button class="swatch ${acc.toLowerCase() === c ? 'on' : ''}" style="background:${c}" data-act="setAccent" data-arg="${c}" title="${esc(n)}"></button>`).join('')}
         <input type="color" class="input" data-change="accentPick" value="${esc(acc)}" title="Any colour" aria-label="Accent colour" aria-haspopup="dialog"><button class="pill" data-act="setAccent" data-arg="" title="Back to this site's colour">${icon('rotate-ccw', 'sm')}Site default</button></span>`)}
      ${row('Density', 'Row height in tables and panels.', seg([['compact', 'Compact'], ['normal', 'Normal'], ['comfy', 'Comfortable']], S.density, 'setDensity'))}
      ${row('Bevel-/Rounding', '"Sharp.. like a shark.. or soft.. like a.. moth..?"', seg([[0, 'Sharp'], [1, 'Soft'], [2, 'Round']], S.radius, 'setRadius'))}
      ${row('Font', '...Archivo is default. To line up numbers, choose "Mono".', seg([['archivo', 'Archivo'], ['system', 'System'], ['mono', 'Mono']], S.font, 'setFont'))}
      ${row('Stripe Tables?', 'Alternate row shading in long tables.', toggle(S.zebra, 'setZebra'))}
      ${row('Reduce motion', 'Disable row flashing, spinners, transitions, and similar. Recommended for low-power devices.', toggle(S.reduceMotion, 'reduceMotion'))}
      ${row('Smooth live updates', S.reduceMotion ? 'Off while Reduce motion is on.' : 'Charts glide as new data arrives, numbers count to their new value, bars and meters ease. Off: everything updates in one step.', toggle(S.liveMotion !== false && !S.reduceMotion, 'liveMotion', S.reduceMotion ? 'disabled' : ''))}
      ${row('Detailed loaders', 'On: while something loads, a card shows the query, the data source, its steps and timings. Off: the animated logo.', toggle(!!S.detailedLoaders, 'detailedLoaders'))}
      ${row('Always skip pre-loading', 'Off: after a full page load the dashboard waits behind the logo until its data is there. On: it shows at once and fills in as the data arrives.', toggle(!!S.skipPreload, 'skipPreload'))}
      ${row('Dynamic alerts', `${S.dca ? 'On' : 'Off'}. Toggle and manage via Settings › Warnings.`, `<button class="pill" data-act="setTab" data-arg="warnings">${icon('triangle-alert', 'sm')}Warnings${icon('chevron-right', 'sm')}</button>`)}
    </section>
    ${typeof themesPanel === 'function' ? themesPanel(row, toggle, seg) : ''}
    ${typeof privacyPanel === 'function' ? privacyPanel(row, toggle, seg) : ''}
    <section class="panel span2">
      <div class="ph"><h5>${icon('maximize-2')}Interface scale</h5><span class="small dim">default ${Math.round(SCALE_DEFAULT * 100)} %</span></div>
      <div class="scale-hero">
        <div><div class="big-num" id="scale-val">${pct} %</div><div class="small dim">${esc(effNote)}</div></div>
        <div class="scale-demo">Aa<span>Theriac body text at the current size</span></div>
      </div>
      <div class="scale-ctl">
        <button class="pill" data-act="scaleStep" data-arg="-5" title="Smaller">−</button>
        <input type="range" id="scale-range" min="${SCALE_MIN * 100}" max="${SCALE_MAX * 100}" step="5" value="${pct}" aria-label="Interface scale in percent">
        <button class="pill" data-act="scaleStep" data-arg="5" title="Larger">+</button>
      </div>
      <div class="presets">${SCALE_PRESETS.map((p) => `<button class="pill ${Math.round(p * 100) === pct ? 'on' : ''}" data-act="setScale" data-arg="${p}">${Math.round(p * 100)} %${p === SCALE_DEFAULT ? ' · default' : ''}</button>`).join('')}</div>
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('panel-left')}Navigation</h5><span class="small dim">pin and hide entries</span></div>
      ${row('Start in', 'View opened when the dashboard loads.', `<select class="input" data-change="setLanding"><option value="">last used</option>${allViews.map(([, v]) => `<option value="${v}" ${S.landing === v ? 'selected' : ''}>${esc(VIEWS[v][0])}</option>`).join('')}</select>`)}
      ${row('Collapsed sidebar', 'Icons only. Shortcut: [', toggle(S.navCollapsed, 'setNavCollapsed'))}
      <div class="navcfg smt-2">${navRows}</div>
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('gauge')}Vitals strip</h5><span class="small dim">tiles above the traffic pages</span></div>
      ${row('Show everywhere', 'Also on Files, settings pages and Admin.', toggle(S.vitalsAll, 'setVitalsAll'))}
      <div class="form" style="grid-template-columns:1fr 1fr;margin-top:8px">${vitalSlots}</div>
      <div class="act-row"><button class="pill" data-act="vitalsReset">${icon('rotate-ccw', 'sm')}Default six</button><button class="pill" data-act="vitalsNone">${icon('eye-off', 'sm')}Hide the strip</button></div>
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('refresh-cw')}Data & refresh</h5></div>
      ${row('Polling interval', 'How often live data refreshes.', seg(RATES.map((r) => [r, r < 1000 ? r + ' ms' : r / 1000 + ' s']), S.rate, 'setRate'))}
      ${row('Pause in background tabs', 'Saves the server work.', toggle(S.hiddenPause, 'setHiddenPause'))}
      ${row('Default range', 'For charts and tables.', `<select class="input" data-change="setRangeSel">${RANGES.map(([k, l]) => `<option value="${k}" ${S.range === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
      ${row('Include bots in stats', 'Crawlers, scanners and scripts.', toggle(!S.nobots, 'setBots'))}
      ${row('Include Cloudflare edge traffic', 'Merge edge-cached Cloudflare requests and bandwidth into origin traffic and domain logs.', toggle(S.includeEdge !== false, 'setIncludeEdge'))}
      ${row('Deep fields', 'More columns in the request log.', toggle(S.fields, 'setFields'))}
      ${row('Column widths', Object.keys(S.widths).length + ' customised column(s).', `<button class="pill" data-act="resetWidths" ${Object.keys(S.widths).length ? '' : 'disabled'}>Reset</button>`)}
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('clock')}Time & notifications</h5></div>
      ${row('24-hour clock', 'Otherwise 12-hour with AM / PM.', toggle(S.clock24, 'setClock24'))}
      ${row('Relative times', '“5 m ago” instead of a date.', toggle(S.relTimes, 'setRelTimes'))}
      ${row('Ask before deleting', 'Before moving to the trash. Permanent deletes always ask.', toggle(S.confirmDelete, 'setConfirmDelete'))}
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('save')}Preferences</h5></div>
      ${row('Sync to my account', 'Use these preferences in every browser.', toggle(S.syncPrefs, 'setSync'))}
      ${row('Export or import', 'A JSON file with every preference.', `<button class="pill" data-act="prefsExport">${icon('download', 'sm')}Export</button><button class="pill" data-act="prefsImport">${icon('upload', 'sm')}Import…</button>`)}
      ${row('Reset everything', 'Back to the defaults in this browser.', `<button class="pill danger" data-act="resetPrefs">${icon('rotate-ccw', 'sm')}Reset</button>`)}
    </section>
` : ''}${q || tab === 'warnings' ? warningsPanel(row) : ''}${canBrand && (q || tab === 'branding') ? (MOD_LOADED.has('control') ? brandingPanel() : `<section class="panel span2">${moduleStatus('Loading branding controls', 'control')}</section>`) : ''}${canBrand && (q || tab === 'audio-player') ? (MOD_LOADED.has('control') ? audioPlayerPanel(row, toggle) : `<section class="panel span2">${moduleStatus('Loading audio player settings', 'control')}</section>`) : ''}${emails && (q || tab === 'emails') ? (MOD_LOADED.has('emails') && MOD_LOADED.has('control') ? emailsPanel(row) : `<section class="panel span2">${moduleStatus('Loading e-mail templates', 'control', 'emails')}</section>`) : ''}${webhooks && (q || tab === 'webhooks') ? (MOD_LOADED.has('webhooks') ? vWebhooks() : `<section class="panel span2">${moduleStatus('Loading webhook settings', 'webhooks')}</section>`) : ''}${q || tab === 'about' ? aboutPanel(row) : ''}
  </div>`;
}

// Settings › About: I always feel really bad taking others work - even with permissive licenses - so I want
// to give credit where it's due. Thank you to everyone who made these libraries and tools, and for making them open source!
// The list lives in /contribution.json (categories render as dividers, entries in file order).
let CREDITS = {}, CREDITS_FAILED = false, creditsPromise = null;
function loadCredits() {
  if (creditsPromise) return creditsPromise;
  creditsPromise = fetch('/contribution.json', { cache: 'default', credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((j) => {
      // hand-edited file, so normalise defensively: keep only {category: [{name, about, license, url}…]} shapes
      CREDITS = Object.fromEntries(Object.entries(j || {}).filter(([k, v]) => !k.startsWith('_') && Array.isArray(v))
        .map(([k, v]) => [k, v.filter((e) => e && e.name && e.about && e.license && e.url)]).filter(([, v]) => v.length));
      if (S.view === 'settings') render(true);
    })
    .catch(() => { CREDITS_FAILED = true; if (S.view === 'settings') render(true); });
  return creditsPromise;
}
function aboutPanel(row) {
  loadCredits();
  const ext = (href, label) => {
    const u = safeUrl(href);
    return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label);
  };
  return `<section class="panel span2">
      <div class="ph"><h5>${icon('info')}About</h5><span class="small dim">${esc($('.ver')?.textContent || '')}</span></div>
      <div class="about-banner"><div class="about-photo"></div>
        <img class="av lg about-av" src="/media/fallback.jpg" alt="" width="88" height="88" style="object-position:50% 20%">
        <div class="about-body">
        <div class="cap">Theriac is made by:</div><b>Sanedish</b>
        <p>This interface is a solo passion project, and if you enjoy it, I would love for you to star it on GitHub! It would mean the world to me to get this project out to more people! &lt;3</p>
        <div class="acct-actions"><a class="btn btn-secondary" href="https://github.com/Sanedish/corium" target="_blank" rel="noopener noreferrer">${icon('star', 'sm')}<span>Star on GitHub</span></a></div></div></div>
    </section>
    <section class="panel span2">
      ${Object.entries(CREDITS).map(([cat, items]) => `<div class="set-cat cap">${esc(cat)}</div>` +
        items.map((e) => row(e.name, `${e.about} · ${e.license}`, ext(e.url, e.url.replace(/^https:\/\/(www\.)?|\/$/g, '')))).join('')).join('') ||
        (CREDITS_FAILED ? `<div class="empty">Credits could not be loaded.</div>` : `<div class="empty">Loading credits…</div>`)}
    </section>`;
}

function filterSettings() {
  const q = (S.setQ || '').trim().toLowerCase();
  document.querySelectorAll('.settings > .panel').forEach((p) => {
    if (p.querySelector('[data-act="retryModules"]')) { p.hidden = false; return; }
    const head = q && (p.querySelector('h5')?.textContent || '').toLowerCase().includes(q);
    let any = !q || head;
    p.querySelectorAll('.set-row').forEach((r) => { const m = !q || head || r.textContent.toLowerCase().includes(q); r.hidden = !m; any = any || m; });
    if (q && !p.querySelector('.set-row')) any = p.textContent.toLowerCase().includes(q);
    // credits categories: a heading matching the query shows its whole group; one whose rows all miss hides with them
    p.querySelectorAll('.set-cat').forEach((c) => {
      const rows = [];
      for (let n = c.nextElementSibling; n && !n.classList.contains('set-cat'); n = n.nextElementSibling) rows.push(n);
      const hit = !q || head || c.textContent.toLowerCase().includes(q) || rows.some((r) => !r.hidden);
      c.hidden = !hit;
      if (q && c.textContent.toLowerCase().includes(q) && !head) rows.forEach((r) => { r.hidden = false; });
    });
    p.hidden = !any;
  });
  const wh = document.querySelector('.settings > .wh-page');
  if (wh) wh.hidden = !!q && !wh.textContent.toLowerCase().includes(q);
}
document.addEventListener('input', (e) => {
  if (e.target.id !== 'setq') return;
  const was = !!(S.setQ || '').trim();
  S.setQ = e.target.value;
  if (was !== !!S.setQ.trim()) render(true); else filterSettings();
});
const VIEWFN = { settings: vSettings, summary: vSummary, requests: vRequests, content: vContent, visitors: vVisitors, insights: vInsights, tunnel: vTunnel, origins: vOrigins, compression: vCompression, security: vSecurity, latency: vLatency, history: vHistory, edge: vEdge };
for (const [v, mod] of Object.entries(VIEW_MODULE)) {
  if (!VIEWFN[v]) VIEWFN[v] = () => {
    if (!MOD_ERRORS[mod]) ensureModule(mod);
    return moduleStatus(`Loading ${VIEWS[v]?.[0] || v}…`, mod);
  };
}

/* ------------------------------------------------------------------ render loop */

let pointerDown = false, dragging = null;
let userScrollingUntil = 0;

function onUserScroll(e) {
  userScrollingUntil = Date.now() + 650;
  if (e.type !== 'scroll' || !telemetryCollapsible() || telemetryOverride !== null || $('#telemetry').hidden) return;
  const page = e.target === document, el = page ? document.scrollingElement : e.target;
  if (!(el instanceof Element) || (!page && (!$('#main').contains(el) || !el.matches('main, .ctab, .twrap, .ins, .settings, .log-body')))) return;
  if (el.scrollTop >= 32 && !telemetryAuto) {
    telemetryScroller = el; telemetryAuto = true; syncTelemetry(true);
  } else if (el === telemetryScroller && el.scrollTop <= 4 && el.scrollHeight > el.clientHeight && telemetryAuto) {
    telemetryAuto = false; syncTelemetry(true);
  }
}
window.addEventListener('wheel', onUserScroll, { passive: true });
window.addEventListener('touchmove', onUserScroll, { passive: true });
window.addEventListener('scroll', onUserScroll, { passive: true, capture: true });

function isUserScrolling() {
  return Date.now() < userScrollingUntil;
}
window.isUserScrolling = isUserScrolling;

function mainBusy() {
  if (pointerDown || dragging) return true;
  if (isUserScrolling()) return true;
  const sel = window.getSelection();
  return !!(sel && !sel.isCollapsed && $('#main').contains(sel.anchorNode));
}
let rafId = 0, rafForce = false;
function frame(force) { // coalesce pointer-driven redraws to one per animation frame
  rafForce = rafForce || !!force;
  if (!rafId) rafId = requestAnimationFrame(() => { const f = rafForce; rafId = 0; rafForce = false; render(f); });
}
const AFTER_RENDER = []; // modules push () => void (e.g. virtual lists fill their rows)
AFTER_RENDER.push(() => { if (S.view === 'settings') filterSettings(); });
AFTER_RENDER.push(syncLoadingTicker);
/* Tile grids with panels of very different heights (System, Settings, Insights, Network) are packed like masonry:
   in reading order each tile goes into the shortest column (a wide tile into the lowest run of columns), and before
   a full-width tile and at the end the column ends are stretched to one line. Rows are 1 px (.packed), the gap is
   kept as the grid's column gap. Re-packed after every render and whenever a tile or the grid changes size; one
   column (phones) is left to the normal flow. */
const PACK = '.sys-grid, .settings, .ins, .net-overview-grid, .net-settings-grid';
const packSeen = new WeakMap();
const packRO = 'ResizeObserver' in window ? new ResizeObserver((list) => {
  const grids = new Set(list.map((e) => e.target.matches(PACK) ? e.target : e.target.parentElement).filter(Boolean));
  requestAnimationFrame(() => grids.forEach((g) => g.isConnected && packGrid(g)));
}) : null;
function packGrid(g) {
  const items = [...g.children].filter((el) => el.getClientRects().length);
  const unpack = () => { g.classList.remove('packed'); items.forEach((el) => { el.style.gridColumn = el.style.gridRow = ''; el.classList.remove('pk-fill'); }); packSeen.delete(g); };
  // measure in place: tiles keep their rows (align-self: start gives their own height anyway), only the stretched
  // ones let go. Clearing every placement first collapsed the grid for a moment, which cut the scroll position
  // (Settings jumped a few pixels on every redraw); the scroller's position is put back as well, to be sure
  let sc = g; while (sc && !(sc.scrollHeight > sc.clientHeight && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
  const keepTop = sc ? sc.scrollTop : 0;
  g.classList.add('packed');
  items.forEach((el) => el.classList.remove('pk-fill'));
  const cs = getComputedStyle(g);
  const n = cs.gridTemplateColumns.split(' ').filter(Boolean).length;
  if (n < 2 || items.length < 2) return unpack();
  const gap = parseFloat(cs.columnGap) || 0;
  const spanOf = (el) => {
    const s = getComputedStyle(el), a = s.gridColumnStart, b = s.gridColumnEnd;
    if (b === '-1' || a === '1' && b === '-1') return n;
    const m = /span (\d+)/.exec(b) || /span (\d+)/.exec(a);
    return Math.min(n, m ? +m[1] : 1);
  };
  const meta = items.map((el) => ({ el, k: spanOf(el), h: Math.ceil(el.offsetHeight) }));
  const sig = g.clientWidth + '|' + meta.map((m) => m.k + ':' + m.h).join(',');
  const cols = Array(n).fill(0), lastIn = Array(n).fill(null);
  const place = [];
  const level = () => {                                   // stretch every column's last tile to the lowest end
    const bottom = Math.max(...cols);
    lastIn.forEach((p, c) => { if (p && cols[c] < bottom) { p.fill = Math.max(p.fill || 0, bottom); cols[c] = bottom; } });
  };
  for (const m of meta) {
    if (m.k >= n) level();
    let best = 0, top = Infinity;
    for (let c = 0; c + m.k <= n; c++) { const t = Math.max(...cols.slice(c, c + m.k)); if (t < top - .5) { top = t; best = c; } }
    const p = { m, c: best, top, fill: 0 };
    place.push(p);
    for (let c = best; c < best + m.k; c++) { cols[c] = top + m.h + gap; lastIn[c] = p; }
  }
  level();
  for (const p of place) {
    const end = p.fill ? p.fill - gap : p.top + p.m.h;
    p.m.el.style.gridColumn = `${p.c + 1} / span ${p.m.k}`;
    p.m.el.style.gridRow = `${Math.round(p.top) + 1} / span ${Math.max(1, Math.round(end - p.top))}`;
    p.m.el.classList.toggle('pk-fill', !!p.fill);
  }
  if (sc && Math.abs(sc.scrollTop - keepTop) > .5) sc.scrollTop = keepTop;
  if (packRO && packSeen.get(g) !== sig) { packRO.observe(g); items.forEach((el) => packRO.observe(el)); }
  packSeen.set(g, sig);
}
AFTER_RENDER.push(() => document.querySelectorAll('#main :is(' + PACK + ')').forEach(packGrid));
/* A full page load keeps the dashboard hidden behind the large centred logo (index.html .boot-screen, html.booting)
   until the view has its data: no skeleton, loading card or logo left in #main and the first live poll answered
   (an error counts as an answer). Then the site fades in and the entry animations start (motion.js MOTION.enter).
   BOOT_MAX_MS caps the wait; after that the skeletons show as usual. Later loads never come back here. */
const BOOT_PENDING = '.tc-plot-loading, .big-outline, .ghost-table, .ld-card:not(.err), .ld-logo, .loading-wrap, .tf-loading, .ghost-row, .spark-ghost, .hist-ghost, .slabs.ghost, .heat-ghost, .stackbar.ghost, .bl.ghost';
const BOOT_MAX_MS = 12000;
let bootDone = !document.documentElement.classList.contains('booting');
// progress on the boot screen: the live poll, the first render and the loading parts of the view that are done
// (the analytics query counts by its own steps); it only moves forward and stays below 100 % until the page shows
let bootMax = 0, bootShown = 0, bootSkipAt = 0, bootTimer = 0;
const bootT0 = performance.now();
function bootTarget() {
  const main = document.getElementById('main');
  const drawn = !!main?.firstElementChild;
  const pending = drawn ? main.querySelectorAll(BOOT_PENDING).length : 0;
  bootMax = Math.max(bootMax, pending);
  const p = D.statsProgress, sf = statsReady() ? 1 : p && p.total > 0 ? p.done / p.total : 0;
  const parts = !drawn ? 0 : bootMax ? 1 - pending * (1 - sf * .8) / bootMax : 1;
  return 6 + (D.live || D.liveError ? 20 : 0) + (drawn ? 10 : 0) + 63 * parts;
}
// when to offer skipping: 3 s on a quick device with a small log, up to 5 s on a slow one or a large database
function bootSkipDelay() {
  const cores = navigator.hardwareConcurrency || 4, mem = navigator.deviceMemory || 8, rows = D.live?.db?.rows || 0;
  const slow = Math.min(1, Math.max(0, (8 - cores) / 6) * .5 + Math.max(0, (8 - mem) / 6) * .5);
  const big = rows ? Math.min(1, Math.max(0, (Math.log10(rows) - 4) / 3)) : .5;
  return 3000 + 2000 * (slow * .5 + big * .5);
}
function bootTick() {
  if (bootDone) return;
  const scr = document.getElementById('boot-screen');
  const target = Math.min(99, bootTarget());
  if (target > bootShown) bootShown += Math.max(.4, (target - bootShown) * .18);
  const pct = scr?.querySelector('.boot-pct');
  if (pct) pct.textContent = Math.min(99, Math.floor(bootShown)) + ' %';
  const t = performance.now() - bootT0;
  if (t >= 3000 && !bootSkipAt) bootSkipAt = bootSkipDelay();
  if (bootSkipAt && t >= bootSkipAt) scr?.querySelector('.boot-skip')?.classList.add('on');
}
(() => {
  const scr = document.getElementById('boot-screen');
  if (bootDone || !scr) return;
  scr.insertAdjacentHTML('beforeend', '<div class="boot-pct" aria-hidden="true">0 %</div><button type="button" class="boot-skip">Skip pre-loading</button>');
  scr.querySelector('.boot-skip').addEventListener('click', () => bootFinish());
  bootTimer = setInterval(bootTick, 100);
})();
function bootFinish() {
  if (bootDone) return;
  bootDone = true;
  clearInterval(bootTimer);
  const pctEl = document.querySelector('#boot-screen .boot-pct');
  if (pctEl) pctEl.textContent = '100 %';
  const root = document.documentElement, scr = document.getElementById('boot-screen');
  root.classList.remove('booting');
  root.classList.add('booted');
  if (scr) { scr.classList.add('out'); scr.removeAttribute('role'); setTimeout(() => scr.remove(), 900); }
  try { window.MOTION?.enter?.(); } catch (e) { console.error(e); }
  setTimeout(() => root.classList.remove('booted'), 1200);
}
function bootCheck() {
  if (bootDone) return;
  const main = document.getElementById('main');
  if (!main?.firstElementChild || !(D.live || D.liveError) || main.querySelector(BOOT_PENDING)) return;
  requestAnimationFrame(bootFinish); // after this render has fully settled (motion.js runs after AFTER_RENDER)
}
if (!bootDone) setTimeout(bootFinish, BOOT_MAX_MS);
AFTER_RENDER.push(bootCheck);

/* DOM reconciliation / morphing: dynamically refreshes assets in-place without destroying
   scroll containers, active momentum, or image/video elements, eliminating flicker and scroll disruption. */
function nodeKey(node) {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
  // getAttribute, not className: on SVG elements className is an SVGAnimatedString (no .split) - that threw on every
  // icon, made each render fall back to innerHTML and re-created every icon on every poll (the flicker).
  const cls = (node.getAttribute('class') || '').trim().split(/\s+/)[0];
  return node.id ||
         node.dataset?.drag ||
         node.dataset?.arg2 ||
         node.dataset?.arg ||
         node.dataset?.scroll ||
         node.dataset?.act ||
         (cls ? node.tagName + '.' + cls : null);
}

/* Profile picture: the account's own image when it has one (`ver` = version tag from the server, so a new picture is a
   new URL), else its initial on an accent tile. Pictures are re-encoded server-side; colleagues in the office see them.
   `dot` adds the presence dot (online / idle / offline) in a cut-out corner. */
const PRESENCE_LABEL = { online: 'Online', idle: 'Idle', offline: 'Offline' };
function presenceOf(user) {
  const p = (D.presence || {})[user] || (D.presence || {})[String(user).toLowerCase()];
  return p && PRESENCE_LABEL[p.s] ? p : { s: 'offline', seen: null };
}
function avatar(user, ver, size = '', dot = false) {
  const u = String(user || '?');
  const pic = ver ? `<img class="av ${size}" src="/api/avatar?user=${enc(u)}&v=${enc(ver)}" alt="" width="40" height="40" decoding="async" loading="lazy">`
    : `<span class="av ${size}" aria-hidden="true">${esc(pvLevel('user') === 'hide' ? '•' : u.replace(/^api:/, '').slice(0, 1).toUpperCase())}</span>`;
  if (!dot) return pic;
  const p = presenceOf(u), label = PRESENCE_LABEL[p.s] + (p.s === 'offline' && p.seen ? ' · last seen ' + fmt.ago(p.seen) : '');
  return `<span class="avw ${size} ps-${p.s}" title="${esc(label)}">${pic}<i class="pdot" role="img" aria-label="${esc(label)}"></i></span>`;
}

/* Update a persistent region (sidebar, header, vitals, footer) in place. Unchanged markup is a no-op; changed markup is
   morphed, so buttons survive a live refresh - a click whose button was replaced between pointerdown and pointerup
   never fires, which made sidebar / header icons randomly ignore clicks. */
function patch(el, html) {
  html = privatize(html, !!el && /^(?:nav|hubtabs|ranges|title|conn|privbtn|themebtn|pause|navc)$/.test(el.id)); // fixed labels: no dictionary
  if (!el || el._html === html) return;
  el._html = html;
  if (!el.firstChild) { el.innerHTML = html; return; }
  const t = document.createElement('template');
  t.innerHTML = html;
  try { morphChildren(el, t.content); } catch (e) { console.error('patch failed', e); el.innerHTML = html; }
}

function nodesMatch(a, b) {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType === Node.TEXT_NODE) return true;
  if (a.nodeType === Node.ELEMENT_NODE) {
    if (a.tagName !== b.tagName) return false;
    const keyA = nodeKey(a);
    const keyB = nodeKey(b);
    if (keyA && keyB) return keyA === keyB;
    return true;
  }
  return false;
}

// what the template rendered into a form field (value attribute, checked attribute, default-selected options,
// textarea text), as opposed to what the user has typed since
function sameTemplateValue(a, b) {
  if (a.tagName === 'SELECT') {
    const sig = (s) => [...s.options].map((o) => o.value + (o.defaultSelected ? '*' : '')).join('\u0000');
    return sig(a) === sig(b);
  }
  if (a.tagName === 'TEXTAREA') return a.defaultValue === b.defaultValue;
  return a.getAttribute('value') === b.getAttribute('value') && a.hasAttribute('checked') === b.hasAttribute('checked');
}

function morphNode(oldNode, newNode) {
  if (oldNode.nodeType === Node.TEXT_NODE) {
    if (newNode.nodeType === Node.TEXT_NODE && oldNode.textContent !== newNode.textContent) {
      oldNode.textContent = newNode.textContent;
    }
    return;
  }
  if (oldNode.nodeType !== Node.ELEMENT_NODE || newNode.nodeType !== Node.ELEMENT_NODE) return;

  // A field the user edited (data-dirty, set by the input/change listeners) keeps its text through redraws, but only
  // while the template still renders the same value for it: a different template value means another record or newly
  // saved data, and then the template wins. Compared before step 1, which brings the value attributes in line.
  const isField = oldNode.tagName === 'INPUT' || oldNode.tagName === 'TEXTAREA' || oldNode.tagName === 'SELECT';
  if (isField && oldNode.dataset.dirty === '1' && !sameTemplateValue(oldNode, newNode)) delete oldNode.dataset.dirty;

  // 1. Sync attributes (data-dirty is client state that no template emits: it stays until cleared above or on save)
  const oldAttrs = oldNode.attributes;
  const newAttrs = newNode.attributes;
  for (let i = 0; i < newAttrs.length; i++) {
    const attr = newAttrs[i];
    if (oldNode.getAttribute(attr.name) !== attr.value) {
      oldNode.setAttribute(attr.name, attr.value);
    }
  }
  for (let i = oldAttrs.length - 1; i >= 0; i--) {
    const attr = oldAttrs[i];
    if (!newNode.hasAttribute(attr.name) && attr.name !== 'data-dirty') {
      oldNode.removeAttribute(attr.name);
    }
  }

  // 2. Form controls & media: update without losing focus, state, or re-decoding images
  const isInput = oldNode.tagName === 'INPUT' || oldNode.tagName === 'TEXTAREA';
  // Keep unsaved inputs (selected files, user-edited controls, branding) through background redraws.
  if (isInput && (oldNode.type === 'file' || oldNode.dataset.dirty === '1' || (oldNode.id.startsWith('br_') && oldNode.id === newNode.id))) return;
  if (isInput) {
    if (oldNode !== document.activeElement && oldNode.value !== newNode.value) {
      oldNode.value = newNode.value;
    }
    if ((oldNode.type === 'checkbox' || oldNode.type === 'radio') && oldNode.checked !== newNode.checked) {
      oldNode.checked = newNode.checked;
    }
  } else if (oldNode.tagName === 'SELECT') {
    if (oldNode.dataset.dirty === '1') return;
    if (oldNode !== document.activeElement && oldNode.value !== newNode.value) {
      oldNode.value = newNode.value;
    }
  } else if (oldNode.tagName === 'IMG') {
    if (oldNode.getAttribute('src') !== newNode.getAttribute('src')) {
      oldNode.setAttribute('src', newNode.getAttribute('src') || '');
    }
  } else if (oldNode.tagName === 'IFRAME' || oldNode.tagName === 'VIDEO' || oldNode.tagName === 'AUDIO') {
    if (oldNode.getAttribute('src') !== newNode.getAttribute('src')) {
      oldNode.setAttribute('src', newNode.getAttribute('src') || '');
    }
  }

  // 3. Reconcile children
  if (oldNode.id !== 'ide-editor') morphChildren(oldNode, newNode); // CodeMirror owns its editor DOM.
}

function morphChildren(oldParent, newParent) {
  const newChildren = Array.from(newParent.childNodes);
  const oldChildren = Array.from(oldParent.childNodes);

  if (!oldChildren.length && !newChildren.length) return;
  if (!oldChildren.length) {
    for (const nc of newChildren) oldParent.appendChild(nc.cloneNode(true));
    return;
  }
  if (!newChildren.length) {
    oldParent.textContent = '';
    return;
  }

  const oldKeyMap = new Map();
  for (let i = 0; i < oldChildren.length; i++) {
    const k = nodeKey(oldChildren[i]);
    if (k && !oldKeyMap.has(k)) oldKeyMap.set(k, oldChildren[i]);
  }

  for (let newIndex = 0; newIndex < newChildren.length; newIndex++) {
    const newChild = newChildren[newIndex];
    const k = nodeKey(newChild);
    let curOld = oldParent.childNodes[newIndex];

    let match = null;
    if (k && oldKeyMap.has(k)) {
      match = oldKeyMap.get(k);
      oldKeyMap.delete(k);
    } else if (curOld && nodesMatch(curOld, newChild)) {
      match = curOld;
      const curK = nodeKey(curOld);
      if (curK) oldKeyMap.delete(curK);
    }

    if (match) {
      if (match !== curOld) {
        oldParent.insertBefore(match, curOld);
      }
      morphNode(match, newChild);
    } else {
      oldParent.insertBefore(newChild.cloneNode(true), curOld || null);
    }
  }

  while (oldParent.childNodes.length > newChildren.length) {
    oldParent.removeChild(oldParent.lastChild);
  }
}

function render(force) {
  const mainEl = $('#main');
  const viewChanged = mainEl.dataset.view !== S.view;
  if (!force && mainBusy()) return;
  // views with form controls only redraw when something changes (render(true)), not on every poll
  if (!force && STATIC_VIEWS.has(S.view) && !viewChanged) return;
  if (viewChanged) { telemetryOverride = null; telemetryScroller = null; telemetryAuto = false; syncTelemetry(); }
  const keep = {};
  if (!viewChanged && mainEl.firstElementChild) {
    document.querySelectorAll('[data-scroll]').forEach((el) => {
      if (el.scrollTop || el.scrollLeft) keep[el.dataset.scroll] = [el.scrollTop, el.scrollLeft];
    });
  }
  const ae = document.activeElement;
  const keepId = ae && ae.id && mainEl.contains(ae) ? ae.id : null;
  const caret = keepId && typeof ae.selectionStart === 'number' ? [ae.selectionStart, ae.selectionEnd] : null;
  renderNav(); renderHeader(); renderVitals(); renderFooter();

  if (VIEWS[S.view] && location.pathname !== viewPath(S.view)) history.replaceState(null, '', viewPath(S.view) + location.search + location.hash);
  mainEl.dataset.view = S.view;
  let html;
  try { html = (VIEWFN[S.view] || vSummary)(); } catch (e) { html = `<div class="setup"><h5 class="hot">Failed to render – Check console for details.</h5><pre class="code">${esc(e.stack || e.message)}</pre></div>`; console.error(e); }
  html = privatize(html);

  if (viewChanged || !mainEl.firstElementChild) {
    mainEl.innerHTML = html;
  } else {
    try {
      const tmpl = document.createElement('template');
      tmpl.innerHTML = html.trim();
      morphChildren(mainEl, tmpl.content);
    } catch (err) {
      console.warn('DOM morph failed, falling back to innerHTML:', err);
      mainEl.innerHTML = html;
    }
  }

  if (keepId) {
    const el = document.getElementById(keepId);
    if (el) { el.focus(); if (caret) { try { el.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ } } }
  }
  if (!viewChanged) {
    document.querySelectorAll('[data-scroll]').forEach((el) => {
      const k = keep[el.dataset.scroll];
      if (k && (k[0] > 0 || k[1] > 0)) {
        el.scrollTop = k[0];
        el.scrollLeft = k[1];
      }
    });
  }
  autoLabel($('#app'));
  for (const f of AFTER_RENDER) { try { f(); } catch (e) { console.error(e); } }
}
function renderOverlay() {
  let html = '';
  if (S.menu) {
    const m = S.menu;
    html += `<div class="scrim" data-act="closeMenu"><div class="menu" style="left:${m.x}px;top:${m.y}px" data-act="noop">
      <div class="mh"><div class="cap">${esc(m.kicker)}</div><div>${esc(m.title)}</div></div>
      ${m.items.map((it, i) => `<button class="${it.sep ? 'sep' : ''} ${it.danger ? 'danger' : ''}" data-act="menuItem" data-arg="${i}"><span class="lbl ell">${it.icon ? icon(it.icon, 'sm') : ''}<span class="ell">${esc(it.label)}</span></span><small>${esc(it.hint || '')}</small></button>`).join('')}
    </div></div>`;
  }
  if (S.palette) {
    const cmds = paletteCmds();
    S.palIdx = Math.min(S.palIdx, Math.max(0, cmds.length - 1));
    let lastGroup = null;
    html += `<div class="palbg" data-act="closePalette"><div class="pal" data-act="noop" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="pin">${icon('search')}<input id="pq" value="${esc(S.pq)}" placeholder="Go to, run, find a file…" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
      <div class="list">${cmds.map((c, i) => {
        const g = c.group !== lastGroup ? `<div class="cap grp">${esc(c.group || '')}</div>` : '';
        lastGroup = c.group;
        return g + `<button class="${i === S.palIdx ? 'hi' : ''}" data-act="palRun" data-arg="${i}"><span class="lbl">${icon(c.icon || 'chevron-right', 'sm')}<span class="ell">${c.hl || esc(c.label)}</span></span><small>${esc(c.hint || '')}</small></button>`;
      }).join('') || '<div class="empty">Nothing matches.</div>'}</div>
    </div></div>`;
  }
  if (S.help) {
    html += `<div class="palbg" data-act="helpClose"><div class="dlg w-560" data-act="noop"><div class="body"><div class="cap">Keyboard</div><h4>Shortcuts</h4>
      <div class="kbd cols-k150">${[['Ctrl K', 'Command palette'], ['/', 'Filter requests'], ['g + letter', 'Go to view: s summary · r requests · c content · v visitors · i insights · f files · u upload · a analyze · e serving · b blocklist · l links · w alerts · n network · t tunnel · o origins · h history · d edge · p compression · k security · m media · y system · x settings'],
        ['1 – 9', 'Views in sidebar order'], ['[', 'Sidebar'], ['T', 'Theme'], ['Space', 'Pause · Files: preview'], ['Esc', 'Close'], ['Del · F2 · Backspace', 'Files: trash · rename · up'], ['Ctrl V', 'Paste images to upload']].map(([k, v]) => `<span><kbd>${esc(k)}</kbd></span><span>${esc(v)}</span>`).join('')}</div></div>
      <div class="acts"><div class="grow"></div><button class="btn btn-secondary" data-act="helpClose">Close</button></div></div></div>`;
  }
  for (const f of OVERLAYS) { try { html += f() || ''; } catch (e) { console.error(e); } }
  if (S.dialog) {
    const d = S.dialog;
    html += `<div class="palbg" data-act="dlgCancel"><div class="dlg" data-act="noop" role="dialog" aria-modal="true" aria-label="${esc(d.title || 'Confirm')}">
      <div class="body"><div class="cap ${d.danger ? 'red' : ''}">${esc(d.kicker || '')}</div><h4>${esc(d.title || '')}</h4>
        ${d.text ? `<p>${esc(d.text)}</p>` : ''}${d.html || ''}${d.input != null ? `<input id="dlgin" class="input" value="${esc(d.input)}"${d.placeholder ? ` placeholder="${esc(d.placeholder)}"` : ''} autocomplete="off" spellcheck="false">` : ''}
        ${d.check ? `<label class="dlg-check"><input type="checkbox" id="dlgchk" ${d.checkDefault ? 'checked' : ''}> ${esc(d.check)}</label>` : ''}</div>
      <div class="acts"><button id="dlgOk" class="btn ${d.danger ? 'btn-danger-solid' : 'btn-primary'}" data-act="dlgOk">${esc(d.ok || 'OK')}</button>
        ${d.alt ? `<button class="btn btn-secondary" data-act="dlgAlt">${esc(d.alt)}</button>` : ''}
        <div class="grow"></div><button id="dlgCancel" class="btn btn-secondary" data-act="dlgCancel">Cancel</button></div></div></div>`;
  }
  if (S.dragOver) html += `<div class="drop"><div>${icon('upload', 'lg')}Drop to upload into ${esc(typeof dropLabel === 'function' ? dropLabel() : S.fpath)}</div></div>`;
  const dlgFocus = S.dialog && !document.querySelector('#overlay .dlg');
  const had = document.activeElement && document.activeElement.id === 'pq';
  const pos = had ? document.activeElement.selectionStart : null;
  $('#overlay').innerHTML = privatize(html);
  autoLabel($('#overlay'));
  const pq = $('#pq');
  if (pq) { pq.focus(); if (pos != null) pq.setSelectionRange(pos, pos); else pq.select(); }
  const di = $('#dlgin');
  if (di && dlgFocus) {
    di.focus();
    const dot = di.value.lastIndexOf('.');
    di.setSelectionRange(0, dot > 0 ? dot : di.value.length); // select the name, not the extension
  } else if (dlgFocus) {
    const b = document.querySelector(S.dialog?.danger ? '.dlg #dlgCancel' : '.dlg #dlgOk');
    if (b) b.focus();
  }
}

/* toasts: note(msg) or note(msg, {err, ms, action: {label, run}}) - a stack in the corner, with an optional button.
   A caught Error goes in as is (note(e)): get() and post() throw the server's own wording, which says nothing about
   being a failure, so the Error itself is what marks the toast as one. */
let toastSeq = 0;
const TOASTS = new Map();
function note(msg, o = {}) {
  const thrown = msg instanceof Error;
  if (thrown) msg = msg.message || 'Something went wrong';
  // Most callers pass only the error text, so retry loading the page unless they supply an action.
  if (!o.action && /\bfailed to fetch\b/i.test(String(msg))) {
    o = { ...o, err: true, action: { label: 'Retry', run: () => location.reload() } };
  }
  const isErr = !!(thrown || o.err || /^(error|failed|cannot|could not|couldn['’]t)/i.test(String(msg)));
  const html = privatize(`<span>${esc(msg)}</span>${o.action ? `<button type="button" class="tb">${esc(o.action.label)}</button>` : ''}<button type="button" class="tx" title="Dismiss" aria-label="Dismiss notification">${icon('x', 'sm')}</button>`);
  const key = (isErr ? '1:' : '0:') + msg;
  const ms = o.ms ?? (isErr ? 0 : (o.action ? 9000 : 4000));
  announce(msg, isErr);
  for (const existing of TOASTS.values()) {
    if (existing.dataset.key !== key) continue;
    // the same message again (a second 'Saved'): it gets its full time back and a pulse, so it reads as new feedback
    clearTimeout(existing.toastTimer);
    if (ms > 0) existing.toastTimer = setTimeout(existing.toastClose, ms);
    existing.classList.remove('m-again'); void existing.offsetWidth; existing.classList.add('m-again');
    return existing.toastClose;
  }
  const id = ++toastSeq;
  const el = document.createElement('div');
  el.className = 'toast' + (isErr ? ' err' : '');
  el.dataset.key = key;
  el.innerHTML = html;
  const close = () => { if (!TOASTS.has(id)) return; TOASTS.delete(id); clearTimeout(el.toastTimer); el.remove(); };
  el.toastClose = close;
  if (o.action) el.querySelector('.tb').onclick = () => { close(); o.action.run(); };
  el.querySelector('.tx').onclick = close;
  const box = $('#toasts');
  box.appendChild(el);
  TOASTS.set(id, el);
  while (TOASTS.size > 5) { const [k, v] = TOASTS.entries().next().value; TOASTS.delete(k); v.remove(); }
  if (ms > 0) el.toastTimer = setTimeout(close, ms);
  return close;
}
// Screen readers hear toasts through the two live regions in index.html, which exist before anything is said into
// them: a role=status node inserted together with its text is often not announced. Emptying the region first makes
// a repeated message speak again.
function announce(text, urgent) {
  const r = document.getElementById(urgent ? 'sr-alert' : 'sr-status');
  if (!r) return;
  text = pvOn() ? pvPlain(String(text)) : String(text);
  r.textContent = '';
  clearTimeout(r.announceTimer);
  r.announceTimer = setTimeout(() => { r.textContent = text; }, 60);
}
// in-form validation: the message stays next to the field (aria-invalid, aria-describedby) until it is edited,
// instead of a toast that is gone before the form is fixed
function fieldError(input, msg) {
  if (!input) return note(msg, { err: true });
  const id = (input.id || 'field') + '-err';
  let m = document.getElementById(id);
  if (!m) { m = document.createElement('div'); m.id = id; m.className = 'field-err small hot'; m.setAttribute('role', 'alert'); input.insertAdjacentElement('afterend', m); }
  m.textContent = msg;
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', id);
  input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); m.remove(); }, { once: true });
  input.focus();
}
// One action at a time for a whole panel (accounts, team board): state.busy names the running action, so the panel
// renders its buttons disabled and the running one as 'Working…' meanwhile. A failure becomes an error toast.
async function exclusive(state, name, fn) {
  if (state.busy) return;
  state.busy = name; render(true);
  try { await fn(); } catch (e) { note(e); } finally { state.busy = ''; render(true); }
}
async function copy(text, what) {
  if (pvOn()) { // privacy mode: what leaves the page is masked like what is on it
    if (pvLevel('secret') !== 'show' && /key|token|secret|password|recovery|code|otpauth|webhook/i.test(String(what))) { note('Privacy mode is on: keys and secrets are hidden. Turn it off to copy this.'); return; }
    const m = pvPlain(String(text));
    if (m !== String(text)) { text = m; what = String(what) + ' (with privacy mode applied)'; }
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); note('Copied ' + what); return; } catch (e) { /* fall back */ }
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'absolute';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    note(ok ? 'Copied ' + what : 'Clipboard unavailable');
  } catch (e) {
    note('Clipboard unavailable');
  }
}

/* ------------------------------------------------------------------ actions */

function go(view) {
  if (view === 'webhooks') return ACT.setTab('webhooks');
  if (HUBS[view]) view = hubTarget(view);
  if (!VIEWS[view] || !VIEWFN[view]) return;
  auditView(view);
  const hub = hubOf(view);
  if (hub) S.hubLast = { ...S.hubLast, [hub]: view };
  S.view = view; S.menu = null; S.palette = false;
  if (location.pathname !== viewPath(view)) history.pushState(null, '', viewPath(view));
  persist(); renderOverlay(); render(true);
  if (VIEW_MODULE[view] && !MOD_LOADED.has(VIEW_MODULE[view])) ensureModule(VIEW_MODULE[view]);
  else refreshForView();
}
function setRange(r) {
  S.range = r; persist(); render(); pollStats();
  if (S.view === 'insights') pollInsights();
  if (S.view === 'compression') pollCompression();
}
function showRequests(patch) {
  Object.assign(S, { scope: 'all', sel: null, selRow: null }, patch);
  D.req = null;
  $('#q').value = S.q;
  go('requests');
}
function openUrl(host, path) {
  if (!/^[a-z0-9.-]+$/i.test(host) || !String(path).startsWith('/')) return;
  const u = safeUrl('https://' + host + path);
  if (u) window.open(u, '_blank', 'noopener,noreferrer');
}
function setPref(k, v, full = true) { S[k] = v; persist(); applyAppearance(); applyScale(); render(full); if (k === 'privacy') renderOverlay(); }
const ACT = {
  noop() {},
  privacy() { setPref('privacy', !S.privacy); note(S.privacy ? 'Privacy mode on: sensitive information is hidden' : 'Privacy mode off'); },
  go,
  range: setRange,
  retryStats() { D.statsError = null; D.viewErrors.stats = null; pollStats(); render(); },
  retryView(kind) {
    D.viewErrors[kind] = null;
    if (kind === 'insights') pollInsights();
    else if (kind === 'compression') pollCompression();
    else if (kind === 'history') pollHistory();
    else if (kind === 'edge') ACT.edgeRetry();
    else if (kind === 'requests') pollRequests(true);
    else if (kind === 'live') pollLive();
    render();
  },
  bots() { S.nobots = !S.nobots; persist(); render(); pollStats(); note(S.nobots ? 'Bots excluded from aggregate stats' : 'Bots included in aggregate stats'); },
  pause() { S.paused = !S.paused; render(); if (!S.paused) { pollStats(); pollRequests(true); } },
  fields() { S.fields = !S.fields; persist(); render(); },
  cycleRate() {
    if (S.paused) { S.paused = false; render(); return; }
    S.rate = RATES[(RATES.indexOf(S.rate) + 1) % RATES.length]; persist(); render(); note('Refreshing every ' + S.rate + ' ms');
  },
  themeCycle() { const order = ['auto', 'light', 'dark']; setPref('theme', order[(order.indexOf(S.theme) + 1) % 3]); note('Theme: ' + ({ auto: 'Follow System Theme', light: 'light', dark: 'dark' }[S.theme])); },
  navCollapse() { setPref('navCollapsed', !S.navCollapsed); },
  toggleVitals() { if (!telemetryCollapsible()) return; telemetryOverride = !(telemetryOverride ?? telemetryAuto); syncTelemetry(true); },
  navToggle(h) { S.navOpen = { ...S.navOpen, [h]: !navOpen(h) }; persist(); renderNav(); },
  help() { S.help = true; renderOverlay(); },
  helpClose(_, el, e) { if (!e || e.target === el || el.dataset.act === 'helpClose') { S.help = false; renderOverlay(); } },
  siteMenu(_, el, e) { const m = MENUS.site(); const r = el.getBoundingClientRect(); S.menu = Object.assign(m, { x: r.left / zoomNow, y: r.bottom / zoomNow + 4 }); renderOverlay(); },
  openSibling(url) {
    const u = safeUrl(String(url).replace('{host}', location.hostname));
    if (u) window.open(u, '_blank', 'noopener,noreferrer');
  },
  scope(k) { S.scope = k; D.req = null; render(); pollRequests(true); },
  sort(arg) { const [key, s] = arg.split(':'); S.sortDir = S.sortDir || {}; if (S.sort[key] === s) S.sortDir[key] = !S.sortDir[key]; else { S.sort[key] = s; delete S.sortDir[key]; } render(true); },
  toggleTunnelResponses() { S.tunnelResponsesClosed = !S.tunnelResponsesClosed; render(true); },
  tab(arg) { const [view, t] = arg.split(':'); S.tab[view] = t; render(true); },
  setTab(t) {
    S.setTab = t; S.setQ = '';
    if (S.view === 'settings') render(true); else go('settings');
  },
  retryModules(names) {
    ensureModules(names.split(',').filter((name) => MOD_ERRORS[name]));
    render(true);
  },
  async fgoFile(p) {
    if (!MOD_LOADED.has('storage')) {
      if (!(await ensureModule('storage'))) return;
    }
    if (MOD_LOADED.has('storage') && typeof pollFiles === 'function') ACT.fgoFile(p);
  },
  selReq(id) {
    id = +id;
    if (S.sel === id) { S.sel = null; S.selRow = null; render(); return; }
    const row = (D.req?.rows || []).find((r) => r.id === id);
    if (!row) return;
    S.sel = id; S.selRow = row; render(); loadIp(row.ip);
  },
  closeIns() { S.sel = null; S.selRow = null; render(); },
  insTab(t) { S.insTab = t; render(); },
  openReq() { if (S.selRow) openUrl(S.selRow.host, S.selRow.path); },
  filterIp(ip) { showRequests({ ipFilter: ip, q: '' }); },
  filterPath(p, el) {
    if (el?.dataset?.filterHost) S.rf = Object.assign({}, S.rf, { host: el.dataset.filterHost });
    showRequests({ q: p, ipFilter: '' });
  },
  filterText(t) { showRequests({ q: t, ipFilter: '' }); },
  filterCountry(cc) { S.rf = Object.assign({}, S.rf, { country: cc }); showRequests({ q: '', ipFilter: '' }); },
  filterHost(h) { S.rf = Object.assign({}, S.rf, { host: h }); showRequests({ q: '', ipFilter: '' }); },
  clearIp() { S.ipFilter = ''; D.req = null; render(); pollRequests(true); },
  clearQ() { S.q = ''; $('#q').value = ''; const rq = $('#rq'); if (rq) rq.value = ''; D.req = null; render(); pollRequests(true); },
  rqHelp() { S.rqHelp = !S.rqHelp; render(true); },
  rqKey(k) {
    const q = S.q.trim();
    S.q = q + (q && !/,$/.test(q) ? ', ' : '') + k + ':';
    $('#q').value = S.q;
    render(true);
    const rq = $('#rq');
    if (rq) { rq.value = S.q; rq.focus(); rq.setSelectionRange(S.q.length, S.q.length); }
  },
  rfClear() { Object.keys(S.rf).forEach((k) => { S.rf[k] = ''; }); D.req = null; render(true); pollRequests(true); },
  async rfSave() {
    const name = await ask({ kicker: 'Save filter', title: 'Name this filter', input: S.q || S.rf.status || 'my filter', ok: 'Save' });
    if (!name) return;
    S.savedFilters = (S.savedFilters || []).concat([{ name: name.slice(0, 30), q: S.q, scope: S.scope, ip: S.ipFilter, rf: Object.assign({}, S.rf) }]).slice(-12);
    persist(); render(true); note('Saved filter “' + name + '”');
  },
  rfLoad(i) {
    const f = (S.savedFilters || [])[+i]; if (!f) return;
    S.rf = Object.assign({ status: '', method: '', host: '', country: '', kind: '', since: '', min_ms: '' }, f.rf || {});
    showRequests({ q: f.q || '', scope: f.scope || 'all', ipFilter: f.ip || '' });
  },
  loadOlder,
  reqLive() { D.req = null; render(true); pollRequests(true); },
  exportReq(kind) {
    const rows = (D.req?.rows || []).map(pvRow); // privacy mode masks the fields
    if (!rows.length) return note('Nothing loaded to export');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    if (kind === 'json') return saveFile(`requests-${stamp}.json`, JSON.stringify(rows, null, 1), 'application/json');
    const cols = ['id', 'ts', 'host', 'method', 'path', 'qs', 'status', 'bytes', 'dur', 'ip', 'country', 'colo', 'agent', 'kind', 'os', 'ref', 'ctype', 'enc', 'sus', 'ua', 'byte_range', 'content_range', 'accept', 'content_length'];
    const q = csvCell;
    saveFile(`requests-${stamp}.csv`, [cols.join(',')].concat(rows.map((r) => cols.map((c) => q(c === 'ts' ? new Date(r.ts * 1000).toISOString() : r[c])).join(','))).join('\n'));
  },
  exportTable(key) { const csv = tableCsv(key); if (!csv) return note('Nothing to export'); saveFile(key + '.csv', csv); },
  edgeRetry() { D.edge = null; render(); pollEdge(true); },
  // settings
  setScale(v) { S.scale = clampScale(+v); applyScale(); persist(); render(true); },
  scaleStep(d) { ACT.setScale(S.scale + (+d) / 100); },
  reduceMotion(v) { setPref('reduceMotion', !!v); },
  liveMotion(v) { setPref('liveMotion', !!v); },
  detailedLoaders(v) { setPref('detailedLoaders', !!v); },
  skipPreload(v) { setPref('skipPreload', !!v); },
  setTheme(v) { setPref('theme', v); },
  setAccent(v) { setPref('accent', v || null); },
  accentPick(v) { setPref('accent', v); },
  setDensity(v) { setPref('density', v); },
  setRadius(v) { setPref('radius', +v); },
  setFont(v) { setPref('font', v); },
  setZebra(v) { setPref('zebra', !!v); },
  setDca(v) { setPref('dca', !!v); },
  attnAck(arg) { S.attnAck = S.attnAck || {}; attnKeys(arg).forEach((k) => { S.attnAck[k] = 1; }); persist(); render(true); },
  attnIgnore(arg) { const set = new Set(S.attnIgnore || []); attnKeys(arg).forEach((k) => set.add(k)); S.attnIgnore = [...set]; persist(); render(true); },
  attnUndo(k) { if (S.attnAck) delete S.attnAck[k]; S.attnIgnore = (S.attnIgnore || []).filter((x) => x !== k); persist(); render(true); },
  attnRestore() { S.attnAck = {}; S.attnIgnore = []; persist(); render(true); },
  sortTop(k) { // Summary › Top files: a new column sorts, the same column again reverses
    if ((S.sort.top || 'c') === k) S.sort.topDir = S.sort.topDir === 'asc' ? 'desc' : 'asc';
    else { S.sort.top = k; S.sort.topDir = k === 'k' ? 'asc' : 'desc'; }
    render(true);
  },
  setLanding(v) { setPref('landing', v); },
  setNavCollapsed(v) { setPref('navCollapsed', !!v); },
  setRate(v) { S.rate = +v; persist(); render(true); },
  setRangeSel(v) { setRange(v); render(true); },
  setBots(v) { S.nobots = !v; persist(); pollStats(); render(true); },
  setIncludeEdge(v) { S.includeEdge = !!v; persist(); pollStats(); render(true); },
  setFields(v) { S.fields = !!v; persist(); render(true); },
  setHiddenPause(v) { setPref('hiddenPause', !!v); },
  setVitalsAll(v) { S.vitalsAll = !!v; persist(); render(true); },
  setClock24(v) { setPref('clock24', !!v); },
  setRelTimes(v) { setPref('relTimes', !!v); },
  setConfirmDelete(v) { setPref('confirmDelete', !!v); },
  async setSync(v) { S.syncPrefs = !!v; persist(); if (v) { await pushPrefs(); note('Preferences now sync to your account'); } render(true); },
  vitalSlot(v, el) { const i = +el.dataset.arg; const list = (S.vitals || []).slice(); while (list.length <= i) list.push(''); list[i] = v; S.vitals = list.filter(Boolean); persist(); render(true); },
  vitalsReset() { S.vitals = PREFS.vitals.slice(); persist(); render(true); },
  vitalsNone() { S.vitals = []; persist(); render(true); },
  navPin(v) { const p = new Set(S.navPinned || []); p.has(v) ? p.delete(v) : p.add(v); S.navPinned = [...p]; persist(); render(true); },
  navHide(v) { const h = new Set(S.navHidden || []); h.has(v) ? h.delete(v) : h.add(v); S.navHidden = [...h]; persist(); render(true); },
  navMove(arg) {
    const [v, d] = arg.split('|'); const p = (S.navPinned || []).slice(); const i = p.indexOf(v), j = i + (+d);
    if (i < 0 || j < 0 || j >= p.length) return; [p[i], p[j]] = [p[j], p[i]]; S.navPinned = p; persist(); render(true);
  },
  resetWidths() { S.widths = {}; persist(); note('Column widths reset'); render(true); },
  prefsExport() { saveFile('strata-preferences.json', JSON.stringify(prefsSnapshot(), null, 2), 'application/json'); },
  prefsImport() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = async () => {
      try { const o = JSON.parse(await inp.files[0].text()); Object.entries(o).forEach(([k, v]) => { if (Object.hasOwn(PREFS, k)) S[k] = v; }); cleanWidths(); persist(); applyScale(); applyAppearance(); render(true); note('Preferences imported'); } catch (e) { note('Not a Theriac preferences file', { err: true }); }
    };
    inp.click();
  },
  async resetPrefs() {
    const ok = await ask({ kicker: 'Reset preferences', title: 'Reset every Theriac preference in this browser?', ok: 'Reset', text: 'Everything on the Settings page goes back to its default. Only this browser changes.' });
    if (!ok) return;
    try { Object.keys(localStorage).filter((k) => k.startsWith('strata:')).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    if (S.syncPrefs) { try { await post('/api/prefs', { prefs: {}, ts: Date.now() / 1000 }); } catch { /* ignore */ } }
    location.reload();
  },
  async logout() {
    try { await fetch('/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Strata': '1' } }); } finally { location.href = '/login'; }
  },
  async compressRun() {
    try { await post('/api/compress/run'); note('Compression scan queued'); setTimeout(pollCompression, 1500); } catch (e) { note(e.message, { err: true }); }
  },
  dlgOk() {
    const d = S.dialog; if (!d) return;
    const v = d.input != null ? ($('#dlgin')?.value ?? '') : true;
    const c = d.check ? !!$('#dlgchk')?.checked : undefined;
    S.dialog = null; renderOverlay();
    if (d.opener?.isConnected && document.activeElement === document.body) d.opener.focus();
    d.resolve(d.check ? { value: v, checked: c } : v);
  },
  dlgCancel(_, el, e) { if (e && el && e.target !== el && el.classList.contains('palbg')) return; const d = S.dialog; S.dialog = null; renderOverlay(); if (d?.opener?.isConnected) d.opener.focus(); if (d) d.resolve(null); },
  dlgAlt() { const d = S.dialog; if (!d) return; S.dialog = null; renderOverlay(); if (d.opener?.isConnected && document.activeElement === document.body) d.opener.focus(); d.resolve('alt'); },
  palette() { S.palette = true; S.pq = ''; S.palIdx = 0; S.menu = null; D.palFiles = null; renderOverlay(); },
  closePalette(_, el, e) { if (e.target === el) { S.palette = false; renderOverlay(); } },
  palRun(i) {
    const c = paletteCmds()[+i]; S.palette = false; renderOverlay();
    if (!c) return;
    if (c.label) S.palRecent = [c.label].concat((S.palRecent || []).filter((x) => x !== c.label)).slice(0, 8);
    persist(); c.run();
  },
  rowMenu(_, el) {
    const rect = el.getBoundingClientRect();
    openContextMenu(el.closest('[data-menu]'), rect.left, rect.bottom, el);
  },
  closeMenu(_, el, e) { if (e.target === el) dismissMenu(); },
  menuItem(i) { const it = S.menu?.items[+i]; dismissMenu(); it?.run(); },
};

/* ---- sheets (forms in their own DOM node; wrapped by motion.js) */

let sheetTrigger = null;
function openSheet(kicker, title, body, buttons, wide, { className = '', cancel = true } = {}) {
  closeSheet();
  sheetTrigger = document.activeElement;
  const el = document.createElement('div');
  el.id = 'sheet';
  el.className = 'palbg';
  el.innerHTML = privatize(`<div class="dlg sheet ${wide ? 'wide' : ''} ${esc(className)}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="body">${kicker ? `<div class="cap">${esc(kicker)}</div>` : ''}<h4>${esc(title)}</h4>${body}</div>
    <div class="acts">${buttons}${cancel ? '<div class="grow"></div><button class="btn btn-secondary" data-act="sheetClose">Cancel</button>' : ''}</div></div>`);
  document.body.appendChild(el);
  const first = el.querySelector('input, select, textarea');
  if (first) first.focus();
}
function closeSheet() { const el = $('#sheet'); if (el) { el.remove(); if (sheetTrigger?.isConnected) sheetTrigger.focus(); sheetTrigger = null; } }
ACT.sheetClose = closeSheet;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#sheet') && !S.dialog && !e.target.closest('dialog[open]')) {
    e.stopImmediatePropagation(); closeSheet();
  }
}, true);

function ask(o) {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (S.dialog) S.dialog.resolve(null); // a dialog replaced by another counts as cancelled, so nothing waits on it forever
  return new Promise((resolve) => { S.dialog = Object.assign({}, o, { resolve, opener }); S.menu = null; renderOverlay(); });
}

/* ------------------------------------------------------------------ context menus + palette */

const item = (label, hint, run, o = {}) => ({ label, hint, run, sep: o.sep, danger: o.danger, icon: o.icon });
const MENUS = {
  req(id) {
    const r = (D.req?.rows || []).find((x) => x.id === +id);
    if (!r) return null;
    return { kicker: 'Request · ' + r.status, title: r.path, items: [
      item('Inspect', '↵', () => { if (S.sel !== r.id) ACT.selReq(r.id); }, { icon: 'eye' }),
      item('Only this client', r.ip, () => ACT.filterIp(r.ip), { icon: 'user' }),
      item('Only this path', '', () => ACT.filterPath(r.path), { icon: 'file-text' }),
      item('Open in new tab', '', () => openUrl(r.host, r.path), { sep: true, icon: 'external-link' }),
      item('Copy URL', '', () => copy('https://' + r.host + r.path, 'URL'), { icon: 'copy' }),
      item('Copy client IP', '', () => copy(r.ip, r.ip), { icon: 'copy' }),
      item('Copy row as JSON', '', () => copy(JSON.stringify(r, null, 2), 'row as JSON'), { icon: 'file-braces' }),
    ] };
  },
  ip(ip) {
    return { kicker: 'Client', title: ip, items: [
      item('Show its requests', '', () => ACT.filterIp(ip), { icon: 'activity' }),
      item('Copy IP', '', () => copy(ip, ip), { icon: 'copy' }),
      item('Look up on AbuseIPDB', '↗', () => window.open('https://www.abuseipdb.com/check/' + enc(ip), '_blank', 'noopener'), { sep: true, icon: 'external-link' }),
      item('Copy Cloudflare WAF expression', '', () => copy(`(ip.src eq ${ip})`, 'WAF expression'), { icon: 'shield' }),
    ] };
  },
  path(p, host) {
    return { kicker: 'Path', title: p, items: [
      item('Show requests for this path', '', () => ACT.filterPath(p), { icon: 'activity' }),
      item('Open in new tab', '', () => openUrl(host || cdnHost(), p), { icon: 'external-link' }),
      item('Copy URL', '', () => copy('https://' + (host || cdnHost()) + p, 'URL'), { sep: true, icon: 'copy' }),
      item('Copy path', '', () => copy(p, 'path'), { icon: 'copy' }),
      item('Reveal in Files', '', async () => {
        if (!MOD_LOADED.has('storage')) await ensureModule('storage');
        if (MOD_LOADED.has('storage')) ACT.fgoFile(decodeURIComponent(p));
      }, { icon: 'folder-open' }),
    ] };
  },
  colo(c) {
    return { kicker: 'Cloudflare edge', title: c + ' · ' + coloName(c), items: [
      item('Filter requests via ' + c, '', () => { S.rf = Object.assign({}, S.rf, {}); showRequests({ q: c, ipFilter: '' }); }, { icon: 'funnel' }),
      item('Open Tunnel', '', () => go('tunnel'), { icon: 'cable' }),
    ] };
  },
  conn(c) { return MENUS.colo(String(c || '').slice(0, 3).toUpperCase()); },
  origin(h) {
    const ign = originIgnored(h);
    return { kicker: 'Ingress', title: h, items: [
      item('Open https://' + h, '↗', () => openUrl(h, '/'), { icon: 'external-link' }),
      item('Copy hostname', '', () => copy(h, h), { icon: 'copy' }),
      item('Edit ingress', '', () => go('network'), { icon: 'pencil' }),
      ign ? item('Include host in Monitoring', '', () => ACT.attnUndo('origin:' + h), { sep: true, icon: 'eye' })
        : item('Exclude host from Monitoring', 'No Active Alerts', () => ACT.attnIgnore('origin:' + h), { sep: true, icon: 'eye-off' }),
    ] };
  },
  table(key) {
    return { kicker: 'Table', title: key, items: [
      item('Copy as CSV', '', () => copy(tableCsv(key), 'table as CSV'), { icon: 'clipboard-copy' }),
      item('Download CSV', '', () => ACT.exportTable(key), { icon: 'download' }),
      item('Reset column widths', '', () => { Object.keys(S.widths).filter((k) => k.startsWith(key + ':')).forEach((k) => delete S.widths[k]); persist(); render(true); }, { sep: true, icon: 'rotate-ccw' }),
    ] };
  },
  navitem(v) {
    const pin = (S.navPinned || []).includes(v);
    return { kicker: 'Sidebar', title: VIEWS[v][0], items: [
      item('Open', '', () => go(v), { icon: VIEWS[v][2] }),
      item(pin ? 'Unpin' : 'Pin to the top', '', () => ACT.navPin(v), { icon: pin ? 'star-off' : 'star' }),
      v !== 'settings' ? item('Hide from the sidebar', '', () => { ACT.navHide(v); note(VIEWS[v][0] + ' hidden. Settings › Navigation brings it back.'); }, { icon: 'eye-off' }) : null,
      item(S.navCollapsed ? 'Expand the sidebar' : 'Collapse the sidebar', '[', () => ACT.navCollapse(), { sep: true, icon: 'panel-left' }),
    ].filter(Boolean) };
  },
  savedFilter(i) {
    const f = (S.savedFilters || [])[+i];
    if (!f) return null;
    return { kicker: 'Saved filter', title: f.name, items: [
      item('Apply', '', () => ACT.rfLoad(i), { icon: 'funnel' }),
      item('Delete', '', () => { S.savedFilters.splice(+i, 1); persist(); render(true); }, { danger: true, icon: 'trash' }),
    ] };
  },
  site() {
    return { kicker: 'Theriac · ' + (INST.id || 'instance'), title: INST.name || location.host, items: [
      ...(INST.siblings || []).map((s) => item('Open ' + s.name, '↗', () => ACT.openSibling(s.url), { icon: 'external-link' })),
      item('Instance & system', '', () => go('system'), { sep: !!(INST.siblings || []).length, icon: 'cpu' }),
      item('Network & tunnel', '', () => go('network'), { icon: 'globe' }),
      item('Appearance', '', () => go('settings'), { icon: 'palette' }),
    ] };
  },
  graph(title) { return appMenu('Graph', title); },
  vital(key) {
    return { kicker: 'Vital', title: key, items: [
      item('Open Requests', '', () => go('requests'), { icon: 'activity' }),
      item('Open History', '', () => go('history'), { icon: 'clock-fading' }),
      item('Customise the strip…', '', () => go('settings'), { icon: 'sliders-horizontal' }),
      item(S.paused ? 'Resume sampling' : 'Freeze sampling', 'space', () => ACT.pause(), { sep: true, icon: S.paused ? 'play' : 'pause' }),
      item('Refresh rate…', S.rate + ' ms', () => ACT.cycleRate(), { icon: 'refresh-cw' }),
    ] };
  },
  traffic() {
    return { kicker: 'Traffic panel', title: S.range === 'live' ? 'Live · 5 minutes' : rangeLabel(), items: RANGES.map(([k, l]) => item(l + (S.range === k ? '  ·  current' : ''), '', () => setRange(k)))
      .concat([item('Copy series as CSV', '', () => copySeries(), { sep: true, icon: 'clipboard-copy' }), item(S.paused ? 'Resume sampling' : 'Freeze sampling', 'space', () => ACT.pause(), { icon: 'pause' })]) };
  },
  rate() {
    return { kicker: 'Refresh rate', title: 'Currently ' + S.rate + ' ms', items: RATES.map((r, i) => item(r + ' ms' + (r === S.rate ? '  ·  current' : ''), i === 0 ? 'fastest' : i === RATES.length - 1 ? 'calmest' : '', () => { S.rate = r; persist(); render(); })) };
  },
};
function appMenu(kicker = 'Theriac', title = INST.name || 'CDN Monitor') {
  return { kicker, title, items: [
    item('Summary', 'g s', () => go('summary'), { icon: 'layout-dashboard' }), item('Requests', 'g r', () => go('requests'), { icon: 'activity' }), item('Files', 'g f', () => go('files'), { icon: 'folder-open' }),
    item(S.nobots ? 'Include bots in stats' : 'Exclude bots from stats', 'B', () => ACT.bots(), { sep: true, icon: 'bot' }),
    item(S.paused ? 'Resume sampling' : 'Freeze sampling', 'space', () => ACT.pause(), { icon: S.paused ? 'play' : 'pause' }),
    item('Theme: ' + S.theme, 'T', () => ACT.themeCycle(), { icon: 'palette' }),
    item(S.privacy ? 'Turn privacy mode off' : 'Turn privacy mode on', '', () => ACT.privacy(), { icon: S.privacy ? 'eye' : 'eye-off' }),
    item('Copy snapshot as JSON', '', () => copy(JSON.stringify({ live: D.live, stats: D.stats?.totals }, null, 2), 'snapshot'), { sep: true, icon: 'clipboard-copy' }),
  ] };
}
function copySeries() {
  const src = S.range === 'live' ? D.live?.series : D.stats?.series;
  if (!src) return;
  const lines = ['time,requests,bytes,errors'].concat(src.reqs.map((v, i) => `${new Date((src.t0 + i * src.step) * 1000).toISOString()},${v},${src.bytes[i]},${src.e4[i] + src.e5[i]}`));
  copy(lines.join('\n'), src.reqs.length + ' rows as CSV');
}
// fuzzy match: every query character in order; score prefers word starts and contiguous runs
function fuzzy(q, s) {
  if (!q) return { score: 0, hl: esc(s) };
  const lq = q.toLowerCase(), ls = s.toLowerCase();
  let qi = 0, score = 0, last = -2, out = '';
  for (let i = 0; i < s.length; i++) {
    if (qi < lq.length && ls[i] === lq[qi]) {
      score += (i === last + 1 ? 3 : 1) + (i === 0 || /[\s/·:._-]/.test(s[i - 1]) ? 4 : 0);
      out += '<mark>' + esc(s[i]) + '</mark>'; last = i; qi++;
    } else out += esc(s[i]);
  }
  if (qi < lq.length) return null;
  if (ls.includes(lq)) score += 20;
  return { score: score - s.length * 0.02, hl: out };
}
let palFilesT = 0;
function paletteCmds() { // privacy mode: file results and highlighted labels are masked here, the rest by privatize()
  const all = paletteCmds0();
  return !pvOn() ? all : all.map((c) => (c.group === 'Files' ? Object.assign({}, c, { label: pvPlain(c.label, 'file'), hl: undefined, hint: pvPlain(c.hint, 'file') }) : c.hl && pvSensitive(c.label) ? Object.assign({}, c, { hl: undefined }) : c));
}
function paletteCmds0() {
  const order = visibleNav().flatMap(([, ids]) => ids);
  const views = Object.keys(VIEWS).filter((v) => VIEWFN[v]).map((v) => ({ group: 'Go to', icon: VIEWS[v][2], label: VIEWS[v][0], hint: order.indexOf(v) >= 0 && order.indexOf(v) < 9 ? String(order.indexOf(v) + 1) : '', run: () => go(v) }));
  const actions = [
    { label: S.nobots ? 'Include bots in stats' : 'Exclude bots from stats', hint: 'B', icon: 'bot', run: () => ACT.bots() },
    { label: S.fields ? 'Hide deep fields' : 'Show deep fields', hint: 'D', icon: 'rows-3', run: () => ACT.fields() },
    { label: S.paused ? 'Resume sampling' : 'Pause sampling', hint: 'space', icon: S.paused ? 'play' : 'pause', run: () => ACT.pause() },
    { label: 'Show probe requests', hint: 'requests', icon: 'skull', run: () => showRequests({ scope: 'scan', q: '', ipFilter: '' }) },
    { label: 'Show errors', hint: 'requests', icon: 'circle-alert', run: () => showRequests({ scope: 'errors', q: '', ipFilter: '' }) },
    { label: 'Show slow requests (≥ 500 ms)', hint: 'requests', icon: 'timer', run: () => { S.rf.min_ms = '500'; showRequests({ q: '', ipFilter: '' }); } },
    { label: 'Refresh Cloudflare edge data', hint: 'edge', icon: 'cloud', run: () => { go('edge'); ACT.edgeRetry(); } },
    { label: 'Upload files…', hint: 'U', icon: 'upload', run: async () => { go('upload'); await ensureModule('storage'); ACT.fpick && ACT.fpick('upf'); } },
    { label: 'Upload a folder…', hint: 'upload', icon: 'folder-input', run: async () => { go('upload'); await ensureModule('storage'); ACT.fpick && ACT.fpick('updir'); } },
    { label: 'Upload from a URL…', hint: 'upload', icon: 'cloud-download', run: async () => { go('upload'); await ensureModule('storage'); ACT.upFromUrl && ACT.upFromUrl(); } },
    { label: 'Open trash', hint: 'files', icon: 'trash', run: async () => { go('files'); await ensureModule('storage'); ACT.ftab && ACT.ftab('trash'); } },
    { label: 'Expose a local service…', hint: 'network', icon: 'plug', run: async () => { go('network'); await ensureModule('network'); ACT.netTab && ACT.netTab('expose'); } },
    { label: 'Purge Cloudflare cache for URLs…', hint: 'network', icon: 'refresh-cw', run: async () => { await ensureModule('control'); ACT.cfPurgeUrls && ACT.cfPurgeUrls(); } },
    { label: 'Run compression scan now', hint: 'compression', icon: 'archive', run: () => ACT.compressRun() },
    { label: 'Copy snapshot as JSON', hint: '', icon: 'clipboard-copy', run: () => copy(JSON.stringify({ live: D.live, stats: D.stats?.totals }, null, 2), 'snapshot') },
    { label: 'Keyboard shortcuts', hint: '?', icon: 'keyboard', run: () => ACT.help() },
    { label: 'Sign out', hint: 'session', icon: 'log-out', run: () => ACT.logout() },
  ].map((c) => Object.assign({ group: 'Actions' }, c));
  const settings = [
    ...RANGES.map(([k, l]) => ({ label: 'Range: ' + l, hint: S.range === k ? 'current' : '', icon: 'calendar', run: () => setRange(k) })),
    ...['auto', 'light', 'dark'].map((t) => ({ label: 'Theme: ' + ({ auto: 'system', light: 'light', dark: 'dark' }[t]), hint: S.theme === t ? 'current' : '', icon: t === 'dark' ? 'moon' : t === 'light' ? 'sun' : 'monitor', run: () => ACT.setTheme(t) })),
    ...['compact', 'normal', 'comfy'].map((d) => ({ label: 'Density: ' + d, hint: S.density === d ? 'current' : '', icon: 'rows-3', run: () => ACT.setDensity(d) })),
    ...ACCENTS.map(([c, n]) => ({ label: 'Accent: ' + n, hint: c, icon: 'palette', run: () => ACT.setAccent(c) })),
    ...SCALE_PRESETS.map((p) => ({ label: 'Interface scale: ' + Math.round(p * 100) + ' %', hint: Math.round(S.scale * 100) === Math.round(p * 100) ? 'current' : '', icon: 'maximize-2', run: () => ACT.setScale(p) })),
    { label: S.navCollapsed ? 'Expand the sidebar' : 'Collapse the sidebar', hint: '[', icon: 'panel-left', run: () => ACT.navCollapse() },
  ].map((c) => Object.assign({ group: 'Settings' }, c));
  const extra = PALETTE_SOURCES.flatMap((f) => { try { return f(S.pq) || []; } catch { return []; } });
  const q = S.pq.trim();
  let all = views.concat(actions, settings, extra);
  if (!q) {
    const recent = (S.palRecent || []).map((l) => all.find((c) => c.label === l)).filter(Boolean).map((c) => Object.assign({}, c, { group: 'Recent' }));
    return recent.concat(views, actions.slice(0, 8));
  }
  // file search through the index (debounced; results arrive into D.palFiles)
  if (q.length >= 2) {
    if (typeof searchFilesForPalette === 'function') {
      clearTimeout(palFilesT);
      if (!D.palFiles || D.palFiles.q !== q) palFilesT = setTimeout(() => searchFilesForPalette(q), 250);
    } else if (canSeeView('files')) {
      ensureModule('storage').then((ok) => { if (ok && S.palette) renderOverlay(); });
    }
  }
  if (D.palFiles && D.palFiles.q === q) all = all.concat(D.palFiles.items);
  return all.map((c) => { const m = fuzzy(q, c.label); return m ? Object.assign({}, c, { hl: m.hl, score: m.score + (c.group === 'Go to' ? 5 : 0) }) : null; })
    .filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 60)
    .sort((a, b) => ['Go to', 'Actions', 'Files', 'Settings'].indexOf(a.group) - ['Go to', 'Actions', 'Files', 'Settings'].indexOf(b.group));
}

/* ------------------------------------------------------------------ events */

// An action that is still running is not started again for the same control (same act and arg): Enter pressed twice
// or held down fires click as often as a double click does, and pointer-events: none on [aria-busy] stops only the mouse.
const RUNNING_ACTS = new Set();
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  if (el.dataset.act !== 'noop') e.preventDefault();
  if (el.dataset.act === 'noop') { e.stopPropagation(); return; }
  if (el.getAttribute('aria-disabled') === 'true') return;
  const key = el.dataset.act + '\u0000' + (el.dataset.arg ?? '');
  if (RUNNING_ACTS.has(key)) return;
  const r = fn(el.dataset.arg, el, e);
  if (r && typeof r.then === 'function') {
    RUNNING_ACTS.add(key);
    const done = () => { RUNNING_ACTS.delete(key); };
    r.then(done, done);
    if (window.MOTION) window.MOTION.busy(el, r);
  }
});
// toggles / selects with data-change="action": the action gets the new value (checkbox -> boolean)
document.addEventListener('change', (e) => {
  const el = e.target;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) && !el.dataset.change && !['q', 'rq', 'pq', 'setq', 'fq', 'blq', 'lkq', 'net-dns-q'].includes(el.id) && el.closest('#main')) el.dataset.dirty = '1';
  const act = el.closest('[data-change]');
  if (!act || !ACT[act.dataset.change]) return;
  ACT[act.dataset.change](act.type === 'checkbox' ? act.checked : act.value, act, e);
});
function dismissMenu() {
  const opener = S.menu?.opener;
  S.menu = null;
  renderOverlay();
  if (opener?.isConnected) opener.focus();
}
function openContextMenu(el, x, y, opener) {
  const m = el ? MENUS[el.dataset.menu]?.(el.dataset.arg, el.dataset.arg2) : appMenu();
  if (!m?.items.length) return false;
  // Pointer coordinates are in screen px; the menu is positioned inside the zoomed page.
  const z = zoomNow, w = 268, h = 62 + m.items.length * 30, vw = innerWidth / z, vh = innerHeight / z;
  S.menu = Object.assign(m, { x: Math.min(x / z, Math.max(8, vw - w - 8)), y: Math.min(y / z, Math.max(8, vh - h - 8)), opener });
  S.palette = false;
  renderOverlay();
  if (opener) $('#overlay .menu button')?.focus();
  return true;
}
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('input, textarea, .menu, .pal')) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return; // let the browser menu copy selected text
  const el = e.target.closest('[data-menu]');
  if (e.target.closest('#app') && openContextMenu(el, e.clientX, e.clientY)) e.preventDefault();
});
document.addEventListener('pointerdown', (e) => {
  pointerDown = true;
  const g = e.target.closest('[data-resize]');
  if (g) {
    e.preventDefault();
    const [key, i, w0] = g.dataset.resize.split(':');
    dragging = { k: key + ':' + i, x0: e.clientX, w0: +w0 };
  }
});
document.addEventListener('pointermove', (e) => {
  if (dragging) {
    S.widths[dragging.k] = Math.max(34, Math.round(dragging.w0 + (e.clientX - dragging.x0) / zoomNow));
    frame(true);
    return;
  }
  const ch = e.target.closest('[data-hover]');
  if (ch) {
    const r = ch.getBoundingClientRect();
    S.hover = { chart: ch.dataset.hover, x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) };
    if (!pointerDown) frame();
  } else if (S.hover) { S.hover = null; frame(); }
});
const release = () => {
  pointerDown = false;
  if (dragging) { dragging = null; persist(); }
};
document.addEventListener('pointerup', release);
document.addEventListener('pointercancel', release);
window.addEventListener('blur', release);
document.addEventListener('dblclick', (e) => {
  const dbl = e.target.closest('[data-dbl]');
  if (dbl && ACT[dbl.dataset.dbl]) { ACT[dbl.dataset.dbl](dbl.dataset.arg, dbl, e); return; }
  const g = e.target.closest('[data-resize]');
  if (!g) return;
  const [key, i] = g.dataset.resize.split(':');
  delete S.widths[key + ':' + i]; persist(); render(true);
});

/* drag & drop from the PC (files and whole folders) anywhere on the page */
const dragHasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
// Folder drops: the DataTransferItems must be turned into entries synchronously (inside the drop event); the walk
// itself is async. A folder becomes {file, rel: 'folder/sub/name'} items, like an <input webkitdirectory> pick.
function collectDropped(dt) {
  const items = [...(dt.items || [])];
  const picked = items.filter((i) => i.kind === 'file').map((item) => ({ entry: item.webkitGetAsEntry ? item.webkitGetAsEntry() : null, file: item.getAsFile ? item.getAsFile() : null }));
  const entries = picked.map((x) => x.entry).filter(Boolean);
  const loose = picked.filter((x) => !x.entry && x.file).map((x) => x.file);
  const plain = [...(dt.files || [])];
  return (async () => {
    if (!entries.length) return (loose.length ? loose : plain).map((f) => ({ file: f, rel: f.name }));
    const out = [];
    const walk = async (entry, prefix) => {
      if (entry.isFile) out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), rel: prefix + entry.name });
      else if (entry.isDirectory) {
        const reader = entry.createReader();
        for (;;) { // readEntries returns at most ~100 entries per call
          const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          if (!batch.length) break;
          for (const c of batch) await walk(c, prefix + entry.name + '/');
        }
      }
    };
    for (const e of entries) await walk(e, '');
    for (const file of loose) if (!out.some((x) => x.file === file || (x.file.name === file.name && x.file.size === file.size && x.file.lastModified === file.lastModified))) out.push({ file, rel: file.name });
    return out;
  })();
}
document.addEventListener('dragover', (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  if (!S.dragOver) { S.dragOver = true; renderOverlay(); }
});
document.addEventListener('dragleave', (e) => {
  if (S.dragOver && !e.relatedTarget) { S.dragOver = false; renderOverlay(); }
});
document.addEventListener('drop', (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  S.dragOver = false; renderOverlay();
  const t = e.target.closest('[data-dropdir]');
  let p;
  try { p = collectDropped(e.dataTransfer); } catch (err) { note('Could not read dropped files: ' + err.message, { err: true }); return; }
  p.then(async (list) => {
    await ensureModule('storage');
    if (typeof onDropFiles === 'function') onDropFiles(list, t ? t.dataset.dropdir : null);
  }).catch((err) => note('Could not read dropped files: ' + err.message, { err: true }));
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'scale-range') { ACT.setScale(+e.target.value / 100); const r = $('#scale-range'); if (r) r.focus(); return; }
  if (/^rf_/.test(e.target.id || '')) { S.rf[e.target.id.slice(3)] = e.target.value.trim(); D.req = null; render(true); pollRequests(true); return; }
  if (e.target.id !== 'upf' && e.target.id !== 'updir') return;
  const picked = [...e.target.files];
  if (picked.length) {
    const mapped = picked.map((f) => ({ file: f, rel: f.webkitRelativePath || f.name }));
    ensureModule('storage').then((ok) => { if (ok && typeof onDropFiles === 'function') onDropFiles(mapped, null); });
  } else if (S.resumeFor) S.resumeFor = null;
  e.target.value = '';
});
document.addEventListener('paste', (e) => {
  if (!['files', 'upload'].includes(S.view) || (S.view === 'files' && S.ftab !== 'files') || S.editor || S.picker) return;
  if (/^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable) return;
  const cb = e.clipboardData;
  if (!cb) {
    if (S.view === 'files' && S.ftab === 'files' && S.clip) { S.clipPastePending = null; e.preventDefault(); ACT.fpaste(); }
    return;
  }
  const files = [...(cb.files || [])];
  if (!files.length && cb.items) {
    for (const item of cb.items) if (item.kind === 'file') {
      const file = item.getAsFile();
      if (file && !files.some((x) => x === file)) files.push(file);
    }
  }
  if (files.length) {
    S.clipPastePending = null;
    e.preventDefault();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const list = files.map((file, i) => {
      const mimeExt = (file.type.split('/')[1] || 'bin').replace(/[^a-z0-9.+-]/gi, '').slice(0, 8) || 'bin';
      return { file, rel: file.name || `clipboard-${stamp}${files.length > 1 ? '-' + (i + 1) : ''}.${mimeExt}` };
    });
    if (typeof onDropFiles === 'function') onDropFiles(list, null);
    return;
  }
  if (S.view === 'files' && S.ftab === 'files' && S.clip) { S.clipPastePending = null; e.preventDefault(); ACT.fpaste(); }
});
window.addEventListener('beforeunload', (e) => {
  if (U.some((u) => u.status === 'uploading' || u.status === 'queued')) { e.preventDefault(); e.returnValue = ''; }
});
const GO_KEYS = { s: 'summary', r: 'requests', c: 'content', v: 'visitors', i: 'insights', f: 'files', u: 'upload', a: 'analyze', e: 'serving', b: 'blacklist', l: 'links', w: 'alerts', n: 'network', t: 'tunnel', o: 'origins', h: 'history', d: 'edge', y: 'system', x: 'settings', m: 'media', p: 'compression', k: 'security' };
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.target.closest('dialog[open]')) return;
  const modal = S.dialog ? document.querySelector('#overlay .dlg[role="dialog"]')
    : document.querySelector('#sheet [role="dialog"]') || document.querySelector('#overlay [aria-modal="true"]');
  if (!modal) return;
  const controls = [...modal.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
  const first = controls[0], last = controls[controls.length - 1];
  if (!first) return;
  if (!modal.contains(document.activeElement) || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
    e.preventDefault(); (e.shiftKey ? last : first).focus();
  }
}, true);
document.addEventListener('keydown', (e) => {
  if (S.dialog) {
    if (e.key === 'Enter' && e.target?.tagName !== 'TEXTAREA' && document.activeElement?.id !== 'dlgCancel'
        && !(S.dialog.danger && document.activeElement?.id !== 'dlgOk' && document.activeElement?.id !== 'dlgin')) {
      e.preventDefault(); ACT.dlgOk();
    }
    if (e.key === 'Escape') { e.preventDefault(); ACT.dlgCancel(); }
    return;
  }
  const typing = /^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable;
  if (!typing && !S.menu && !S.palette && typeof fileKeys === 'function' && fileKeys(e)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); S.palette ? (S.palette = false, renderOverlay()) : ACT.palette(); return; }
  if (e.key === 'Escape') {
    if (S.fpreview) { e.preventDefault(); ACT.fpreviewClose(); return; }
    if (S.menu) { e.preventDefault(); dismissMenu(); return; }
    if (S.menu || S.palette || S.help) { S.menu = null; S.palette = false; S.help = false; renderOverlay(); }
    else if (typing) e.target.blur();
    else if (S.sel) ACT.closeIns();
    return;
  }
  if (S.palette && e.target.id === 'pq') {
    const n = paletteCmds().length;
    if (e.key === 'ArrowDown') { e.preventDefault(); S.palIdx = (S.palIdx + 1) % Math.max(1, n); renderOverlay(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); S.palIdx = (S.palIdx - 1 + n) % Math.max(1, n); renderOverlay(); }
    if (e.key === 'Enter') { e.preventDefault(); ACT.palRun(S.palIdx); }
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.trow.click[data-act][tabindex]:not([aria-disabled="true"])')) {
    e.preventDefault();
    if (!e.repeat) e.target.click();
    return;
  }
  if (S.gkey && Date.now() - S.gkey < 1200) {
    S.gkey = 0;
    const v = GO_KEYS[e.key.toLowerCase()];
    if (v && VIEWS[v] && VIEWFN[v]) { e.preventDefault(); go(v); }
    return;
  }
  if (e.key === 'g') { S.gkey = Date.now(); return; }
  if (e.key === '/' && $('#q')) { e.preventDefault(); $('#q').focus(); }
  else if (e.key === '?') { e.preventDefault(); ACT.help(); }
  else if (e.key === '[') ACT.navCollapse();
  else if (e.key.toLowerCase() === 't') ACT.themeCycle();
  else if (e.key === 'b') ACT.bots();
  else if (e.key === 'd') ACT.fields();
  else if (e.key === ' ' && !e.target.closest('button, a, summary, [role="button"], [role="tab"], [role="menuitem"], [role="switch"]')) { e.preventDefault(); ACT.pause(); }
  else if (/^[1-9]$/.test(e.key)) { const v = visibleNav().flatMap(([, ids]) => ids)[+e.key - 1]; if (v) go(v); }
  else if (e.key === 'u' && S.view !== 'upload') go('upload');
  else if (e.key === ',') go('settings');
});
window.addEventListener('resize', () => {
  const before = zoomNow;
  applyScale();
  if (zoomNow !== before) { if (S.view === 'settings') render(true); else renderNav(); }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { pollStats(); refreshForView(); } renderNav(); });
let qTimer;
document.addEventListener('input', (e) => {
  if (/^(INPUT|TEXTAREA)$/.test(e.target?.tagName) && !e.target.dataset.change && !['q', 'rq', 'pq', 'setq', 'fq', 'blq', 'lkq', 'net-dns-q', 'log-search', 'log-user', 'log-action'].includes(e.target.id) && e.target.closest('#main')) e.target.dataset.dirty = '1';
  if (e.target.id === 'scale-range') { // readout follows the thumb; zoom is applied on release ('change')
    const v = $('#scale-val'); if (v) v.textContent = e.target.value + ' %';
    return;
  }
  if (e.target.id === 'pq') { S.pq = e.target.value; S.palIdx = 0; renderOverlay(); return; }
  if (e.target.id === 'q' || e.target.id === 'rq') {
    S.q = e.target.value.trim();
    const other = $(e.target.id === 'q' ? '#rq' : '#q'); if (other) other.value = e.target.value; // the header box and the Requests box are one search
    if (S.view !== 'requests') { S.view = 'requests'; persist(); }
    clearTimeout(qTimer);
    ++reqSeq; D.req = null;
    qTimer = setTimeout(() => pollRequests(true), 220);
    render();
  }
});

/* ------------------------------------------------------------------ boot (after the other modules loaded) */

document.addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const tab = e.target?.closest?.('[role="tablist"] [role="tab"]');
  if (!tab) return;
  const list = tab.closest('[role="tablist"]');
  const tabs = [...list.querySelectorAll('[role="tab"]')].filter((el) => !el.disabled && !el.hidden);
  const idx = tabs.indexOf(tab);
  if (tabs.length < 2 || idx < 0) return;
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  e.preventDefault();
  tabs[next].focus();
});

const prefetchNavMod = (el) => {
  const target = el?.closest?.('#nav [data-act="go"], #hubtabs [data-act="go"]')?.dataset?.arg;
  if (!target) return;
  const leaf = HUBS[target] ? hubTarget(target) : target;
  const mod = VIEW_MODULE[leaf];
  if (mod && !MOD_LOADED.has(mod) && !MOD_PROMISES[mod]) ensureModule(mod);
};
document.addEventListener('pointerenter', (e) => prefetchNavMod(e.target), { passive: true, capture: true });
document.addEventListener('focusin', (e) => prefetchNavMod(e.target), { passive: true });

document.addEventListener('DOMContentLoaded', () => {
  applyAppearance();
  const linked = pathView(BOOT_PATH);
  if (/^\/(security\/|settings\/)?webhooks\/?$/i.test(BOOT_PATH) || linked === 'webhooks') {
    S.view = 'settings'; S.setTab = 'webhooks';
  } else if (linked) {
    S.view = HUBS[linked] ? hubTarget(linked) : linked;
  }
  if (S.view === 'webhooks') { S.view = 'settings'; S.setTab = 'webhooks'; }
  if (!VIEWS[S.view] || !VIEWFN[S.view]) S.view = 'summary';
  if (VIEW_MODULE[S.view]) ensureModule(VIEW_MODULE[S.view]);
  addEventListener('popstate', () => { const v = pathView(location.pathname); if (v) go(v); });
  render(true);
  auditView(S.view);
  loadMe().then(() => { renderNav(); renderHeader(); if (S.view === 'settings') render(true); });
  pollLive();
  pollStats();
  if (S.syncPrefs) pullPrefs();
  setInterval(() => { if (!S.paused && !hidden()) pollStats(); }, 10000);
  (function loopRequests() { pollRequests(); setTimeout(loopRequests, S.rate); })();
  setInterval(() => { if (S.view === 'history' && !S.paused && !hidden()) pollHistory(); }, 60000);
  setInterval(() => { if (wantsEdge() && !hidden()) pollEdge(); }, 300000);
  setInterval(() => { if (S.view === 'insights' && !S.paused && !hidden()) pollInsights(); }, 30000);
  setInterval(() => { if (S.view === 'compression' && !S.paused && !hidden()) pollCompression(); }, 5000);
  refreshForView();
});

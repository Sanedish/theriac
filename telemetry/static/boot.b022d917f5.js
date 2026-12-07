'use strict';
/* Applies the saved appearance before the first paint (theme, palette, interface style, background, accent, density, corners,
   font, zoom). Loaded in <head> of every page; the dashboard's Settings › Appearance writes these keys, the instance's own
   accent is the default. window.StrataTheme.apply() is also what the dashboard calls after every change, so there is one
   place that knows how a preference becomes an attribute on <html> (the look itself lives in styles.css and themes.css).
   The theme keys all start with "look": the first build used plain names, and "palette" clashed with the command palette's
   open flag (S.palette), which reset the theme to Slate on every load until the synced preferences arrived. */
(() => {
  const r = document.documentElement;
  // Settings › Appearance › Always skip pre-loading: the dashboard shows at once instead of waiting behind the logo
  try { if (localStorage.getItem('strata:skipPreload') === 'true') r.classList.remove('booting'); } catch { /* storage blocked */ }
  const published = r.hasAttribute('data-appearance') ? JSON.parse(r.dataset.appearance) : null;
  const get = (k, d) => {
    if (published) return published[k] ?? d;
    try { const v = localStorage.getItem('strata:' + k); return v == null ? d : JSON.parse(v); } catch { return d; }
  };
  const meta = document.querySelector('meta[name="strata-accent"]');
  const inst = meta && /^#[0-9a-f]{6}$/i.test(meta.content) ? meta.content : null;
  const HEX = /^#[0-9a-f]{6}$/i;
  const PALETTES = ['slate', 'graphite', 'amoled', 'mocha', 'forest', 'violet', 'custom'];
  const BGS = ['none', 'solid', 'dots', 'grid', 'blueprint', 'diagonal', 'waves', 'hex', 'grain', 'image'];
  const clamp = (v, lo, hi, d) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const dq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;

  /* once: one-time migrations matching app.js defaults before first paint */
  try {
    if (!published && localStorage.getItem('strata:lookMigrated') == null) {
      const old = (k) => get(k, undefined);
      const move = { palette: ['lookPalette', (v) => PALETTES.includes(v)], tint: ['lookTint', (v) => HEX.test(v)],
        ui: ['lookUi', (v) => v === 'modern' || v === 'classic'], bg: ['lookBg', (v) => BGS.includes(v)],
        bgColor: ['lookBgColor', (v) => v === '' || HEX.test(v)], bgInk: ['lookInk', (v) => typeof v === 'number'],
        bgDim: ['lookDim', (v) => typeof v === 'number' && v !== 35], bgBlur: ['lookBlur', (v) => typeof v === 'number'],
        glass: ['lookGlass', (v) => typeof v === 'number' && v !== 80] };
      for (const [from, [to, ok]] of Object.entries(move)) {
        const v = old(from);
        if (v !== undefined && ok(v) && localStorage.getItem('strata:' + to) == null) localStorage.setItem('strata:' + to, JSON.stringify(v));
        localStorage.removeItem('strata:' + from);
      }
      localStorage.setItem('strata:lookMigrated', '1');
    }
  } catch { /* storage blocked: nothing saved to move */ }

  let assetVers = null;
  function readAssets() {
    if (assetVers) return assetVers;
    const m = document.querySelector('meta[name="strata-assets"]');
    if (!m) return null;
    try { assetVers = JSON.parse(m.content || '{}'); } catch { assetVers = {}; }
    return assetVers;
  }

  function ensureModernCss(want = r.dataset.ui === 'modern') {
    const vers = readAssets();
    if (!vers) return null;
    const cur = document.getElementById('modern-css');
    if (!want) {
      if (cur) cur.disabled = true;
      return null;
    }
    if (cur) { cur.disabled = false; return null; }
    const l = document.createElement('link');
    l.id = 'modern-css';
    l.rel = 'stylesheet';
    const v = vers['modern.css'] || '1';
    l.href = '/modern.css?v=' + encodeURIComponent(v);
    l.onerror = () => l.remove();
    const coreCss = document.getElementById('core-css');
    if (coreCss && coreCss.parentNode) coreCss.parentNode.insertBefore(l, coreCss.nextSibling);
    else document.head.appendChild(l);
  }

  /* p: a getter (key, default) over the saved preferences */
  function apply(p) {
    const theme = p('theme', 'auto');
    const dark = theme === 'dark' || (theme === 'auto' && dq && dq.matches);
    r.dataset.theme = dark ? 'dark' : 'light';
    const pal = p('lookPalette', 'slate');
    r.dataset.palette = PALETTES.includes(pal) ? pal : 'slate';
    const tint = p('lookTint', '#6d5dfc');
    if (r.dataset.palette === 'custom' && HEX.test(tint)) r.style.setProperty('--tint', tint); else r.style.removeProperty('--tint');
    r.dataset.ui = p('lookUi', 'classic') === 'modern' ? 'modern' : 'classic';
    ensureModernCss(r.dataset.ui === 'modern');
    let bg = p('lookBg', 'none');
    if (!BGS.includes(bg)) bg = 'none';
    const img = bg === 'image' ? get('bgImage', '') : '';
    if (bg === 'image' && !(typeof img === 'string' && /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.test(img))) bg = 'none'; // the picture lives in this browser only
    r.dataset.bg = bg;
    if (bg === 'image') r.style.setProperty('--bg-image', 'url("' + img + '")'); else r.style.removeProperty('--bg-image');
    const base = p('lookBgColor', '');
    if (bg !== 'none' && bg !== 'image' && HEX.test(base)) r.style.setProperty('--bg-base', base); else r.style.removeProperty('--bg-base'); // '' = the palette's own colour
    r.style.setProperty('--bg-ink', clamp(p('lookInk', 10), 2, 40, 10) + '%');
    r.style.setProperty('--bg-dim', clamp(p('lookDim', 20), 0, 95, 20) + '%');
    r.style.setProperty('--bg-blur', clamp(p('lookBlur', 0), 0, 40, 0) + 'px');
    r.style.setProperty('--glass', clamp(p('lookGlass', 62), 20, 100, 62) + '%');
    const accent = p('accent', null) || inst;
    if (accent && HEX.test(accent)) r.style.setProperty('--color-accent', accent); else r.style.removeProperty('--color-accent');
    r.dataset.density = p('density', 'normal');
    r.dataset.radius = String(p('radius', 1));
    r.dataset.font = p('font', 'archivo');
    r.dataset.attn = p('dca', true) === false ? 'off' : 'on'; // Dynamic Component Attention
    r.dataset.logo = p('lookLogo', 'ink') === 'accent' ? 'accent' : 'ink'; // the loading logo's colour (motion.css)
  }
  window.StrataTheme = { apply, get, ensureModernCss };
  apply(get);
  if (dq && dq.addEventListener) dq.addEventListener('change', () => { if (get('theme', 'auto') === 'auto') apply(get); });
  if (published) return;
  const vw = window.innerWidth || r.clientWidth || 1024;
  if (readAssets()) {
    if (!get('vitalsAll', false)) {
      const workViews = new Set(['office', 'files', 'upload', 'analyze', 'serving', 'blacklist', 'challenger', 'links', 'alerts', 'network', 'accounts', 'ide', 'settings', 'webhooks']);
      const workPaths = ['/files/browse', '/files/analyze', '/upload', '/site/serving', '/site/links', '/security/blocklist', '/security/challenger', '/security/alerts', '/network', '/accounts', '/code', '/settings', '/webhooks'];
      const p = (location.pathname || '').toLowerCase().replace(/\/+$/, '');
      const fallback = !p || p === '/' ? (get('landing', '') || get('view', 'summary')) : '';
      const isWorkPath = workPaths.some((wp) => p === wp || p.startsWith(wp + '/'));
      const isMediaSettings = (p === '/site/media' || fallback === 'media') && get('md.page', 'overview') === 'settings';
      if (isWorkPath || workViews.has(fallback) || isMediaSettings) r.dataset.bootMode = 'work';
    }
    let rawZ = get('scale', null);
    if (rawZ == null) rawZ = 1.15;
    else if (!get('scale115', false) && (rawZ === 1 || rawZ === 1.3)) rawZ = 1.15;
    rawZ = clamp(rawZ, 0.75, 2, 1.15);
    const effZ = vw < 760 ? Math.min(rawZ, 1) : rawZ;
    if (effZ !== 1) { r.style.zoom = String(effZ); r.style.setProperty('--ui-zoom', String(effZ)); }
    else { r.style.removeProperty('zoom'); r.style.setProperty('--ui-zoom', '1'); }
  } else {
    const rawZ = get('zoom', 1);
    const effZ = typeof rawZ === 'number' && isFinite(rawZ) && rawZ >= 0.5 && rawZ <= 3 ? (vw < 760 ? Math.min(rawZ, 1) : rawZ) : 1;
    if (effZ !== 1) { r.style.zoom = String(effZ); r.style.setProperty('--ui-zoom', String(effZ)); }
  }
})();

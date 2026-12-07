'use strict';
/* Theriac storage: file manager for every drive, chunked + resumable uploader, file analyser. Loaded after app.js.
   Everything shown from the server passes through esc(); file names are user data. */

['files', 'upload', 'analyze'].forEach((v) => STATIC_VIEWS.add(v));
Object.assign(S, {
  fmount: store.get('fmount', 1), fgrid: store.get('fgrid', false), ftree: store.get('ftree', false), ftreeExpanded: new Set(['/']), fq: '', clip: null, finsTab: 'details',
  fOffset: Math.max(0, Math.floor(Number(store.get('fOffset', 0)) || 0)), fPageSize: Number(store.get('fPageSize', 250)) || 250,
  upMount: store.get('upMount', 1), upPath: store.get('upPath', '/'), upPolicy: store.get('upPolicy', 'ask'),
  anMount: store.get('anMount', 'all'), anPath: '/', anTab: 'extensions', editor: null, picker: null, resumeFor: null,
});
if (![100, 250, 500].includes(S.fPageSize)) S.fPageSize = 250;
S.sort.files = S.sort.files || 'name';
S.sortDir = S.sortDir || { files: 1 };
Object.assign(D, { drives: null, uploadsSrv: null, an: null, anTree: null, anList: null, dupes: null, jobs: null,
  fsearch: null, info: null, vers: null, filePreview: null, folderTree: Object.create(null) });
const MiB = 1048576;
const UPCFG = { chunk: 32 * MiB, parallel: 3 };
window.syncUploadCfg = () => {
  if (D.me?.upload) {
    UPCFG.chunk = Math.max(1, Math.min(95, D.me.upload.chunk_mb)) * MiB;
    UPCFG.parallel = Math.max(1, Math.min(8, D.me.upload.parallel));
  }
};
window.syncUploadCfg();
// one palette for every chart: a hue per file type at the same lightness and chroma, so no colour shouts
const CAT_COLOR = { image: 'oklch(0.66 0.14 250)', video: 'oklch(0.66 0.15 25)', audio: 'oklch(0.66 0.14 300)', document: 'oklch(0.72 0.14 85)',
  archive: 'oklch(0.66 0.12 195)', web: 'oklch(0.66 0.14 150)', page: 'oklch(0.66 0.14 150)', font: 'oklch(0.68 0.13 350)', '3d': 'oklch(0.7 0.14 55)',
  text: 'oklch(0.62 0.03 250)', other: 'oklch(0.52 0.02 250)' };
const DARK_CATS = new Set(['image', 'video', 'audio', '3d', 'document', 'font']);
const ACCESS = { hide: ['hidden', 'dim'], deny: ['403', 'hot'], password: ['login', 'hot'], signed: ['signed', 'hot'],
  ip_allow: ['IP only', 'hot'], geo_allow: ['geo', 'hot'], geo_deny: ['geo', 'hot'], hotlink: ['hotlink', 'hot'] };

const joinPath = (dir, name) => (dir === '/' || !dir ? '' : dir.replace(/\/$/, '')) + '/' + name;
const parentOf = (p) => p.replace(/\/[^/]*$/, '') || '/';
const rawUrl = (mount, path, dl, ver) => `/api/files/raw?mount=${mount}&path=${enc(path)}${dl ? '&download=1' : ''}${ver ? '&ver=' + ver : ''}`;
const thumbUrl = (mount, path, w) => `/api/files/thumb?mount=${mount}&path=${enc(path)}&w=${w || 240}`;
const served = () => (D.drives?.served || []);
const mountName = (id) => (served().find((m) => m.mount === +id) || {}).name || 'drive ' + id;
// isRootAccount() and hasCap(cap) live in app.js (core views need them before this module loads)
function zoneRoots(mount) {
  if (isRootAccount()) return [{ path: '/', access: 'write', caps: null }];
  return (D.me?.zones || []).filter((z) => +z.mount === +mount).map((z) => ({ path: z.path || '/', access: z.access || 'read', caps: z.effective || [] }));
}
function pathWithin(path, prefix) {
  path = ('/' + String(path || '').split('/').filter(Boolean).join('/')).replace(/\/$/, '') || '/';
  prefix = ('/' + String(prefix || '').split('/').filter(Boolean).join('/')).replace(/\/$/, '') || '/';
  return prefix === '/' || path === prefix || path.startsWith(prefix + '/');
}
// File capabilities at a folder: the union of the zones containing it, each already intersected with the account's
// own grants by the server. null = unrestricted (root / administrators). The server checks every request again.
function fileCaps(path = S.fpath, mount = S.fmount) {
  if (isRootAccount()) return null;
  const caps = new Set();
  zoneRoots(mount).forEach((z) => { if (pathWithin(path, z.path)) z.caps.forEach((c) => caps.add(c)); });
  return caps;
}
const fcan = (cap, path = S.fpath, mount = S.fmount) => { const c = fileCaps(path, mount); return c === null || c.has(cap); };
function activeZoneRoot(path = S.fpath, mount = S.fmount) {
  const roots = zoneRoots(mount);
  return roots.filter((z) => pathWithin(path, z.path)).sort((a, b) => b.path.length - a.path.length)[0] || roots[0] || { path: '/', access: 'read' };
}
function canWriteZone(path = S.fpath, mount = S.fmount) { return fcan('files.upload', path, mount); } // upload destinations
function fullDriveZone(mount = S.fmount) {
  return isRootAccount() || zoneRoots(mount).some((z) => z.path === '/' || !z.path);
}
function writableServed() {
  return served().filter((m) => isRootAccount() || zoneRoots(m.mount).some((z) => z.caps.includes('files.upload')));
}
const fileByName = (n) => (D.files?.files || []).find((f) => f.name === n);
const dirByName = (n) => (D.files?.dirs || []).find((d) => d.name === n);
const save = () => { persist(); ['fmount', 'fgrid', 'ftree', 'fOffset', 'fPageSize', 'upMount', 'upPath', 'upPolicy', 'anMount'].forEach((k) => store.set(k, S[k])); };

async function loadDrives() {
  try {
    if (!D.me) await loadMe(); // zone roots come from /api/me: without it an employee would be left at "/" (403)
    D.drives = await get('/api/drives');
    if (!served().some((m) => m.mount === +S.fmount) && served().length) S.fmount = served()[0].mount;
    const froot = activeZoneRoot(S.fpath, S.fmount).path;
    if (!pathWithin(S.fpath, froot)) S.fpath = froot;
    const writable = writableServed();
    if (!writable.some((m) => m.mount === +S.upMount) && writable.length) S.upMount = writable[0].mount;
    const uroots = zoneRoots(S.upMount).filter((z) => z.access === 'write');
    const uroot = uroots.find((z) => pathWithin(S.upPath, z.path)) || uroots[0];
    if (uroot && !pathWithin(S.upPath, uroot.path)) S.upPath = uroot.path;
  } catch { /* shown by the views */ }
}
/* ================================================================== file manager */

let filesSig = '';
async function pollFiles(force, focus = '') {
  try {
    if (!D.drives) await loadDrives();
    if (D.me && !isRootAccount() && !zoneRoots(S.fmount).some((z) => pathWithin(S.fpath, z.path))) S.fpath = activeZoneRoot(S.fpath, S.fmount).path;
    if (S.ftab === 'trash') D.trash = await get(`/api/files/trash?mount=${S.fmount}`);
    else {
      const focused = focus ? `&focus=${enc(focus)}` : '';
      const f = await get(`/api/files?mount=${S.fmount}&path=${enc(S.fpath)}&sort=${enc(S.sort.files || 'name')}&desc=${S.sortDir.files === -1 ? 1 : 0}&offset=${S.fOffset}&limit=${S.fPageSize}${focused}`);
      if (f.limit && f.offset >= f.total && f.offset > 0) {
        S.fOffset = Math.max(0, Math.floor((f.total - 1) / f.limit) * f.limit);
        store.set('fOffset', S.fOffset);
        return pollFiles(true);
      }
      if (focus) {
        S.fOffset = f.offset || 0;
        store.set('fOffset', S.fOffset);
        const found = f.dirs.some((entry) => entry.name === focus) || f.files.some((entry) => entry.name === focus);
        if (!found) S.fsel.delete(focus);
        else if (f.files.some((entry) => entry.name === focus)) { loadInfo(joinPath(S.fpath, focus)); loadFilePreview(joinPath(S.fpath, focus), f.files.find((entry) => entry.name === focus)); }
      }
      D.files = f;
    }
    [D.audit, D.jobs] = await Promise.all([get('/api/audit'), get('/api/jobs')]);
    const sig = JSON.stringify([D.files, D.trash, D.jobs]);
    if (force || sig !== filesSig) {
      filesSig = sig;
      if (S.view === 'files') {
        if (!force && typeof isUserScrolling === 'function' && isUserScrolling()) {
          setTimeout(() => { if (S.view === 'files') render(true); }, 400);
        } else {
          render(true);
        }
      }
    }

  } catch (e) {
    const root = activeZoneRoot(S.fpath, S.fmount).path;
    if (/not found/.test(e.message) && S.fpath !== root) { S.fpath = root; return pollFiles(true); }
    if (/unknown drive/.test(e.message) && served().length) { S.fmount = served()[0].mount; S.fpath = activeZoneRoot('/', S.fmount).path; return pollFiles(true); }
    note(e);
  }
}
VIEW_REFRESH.files = async () => { if (!D.me) await loadMe(); if (!D.drives) await loadDrives(); pollFiles(true); };
setInterval(() => { if (S.view === 'files' && !S.paused && !S.editor && !S.picker && !S.dialog) pollFiles(); }, 12000);

function accessBadge(state) {
  const a = ACCESS[state];
  return a ? `<span class="acc ${a[1]}">${esc(a[0])}</span>` : '';
}
function extras(f) {
  const x = [];
  if (f.variants && f.variants.br) x.push(`<span class="chip" title="Brotli variant ${esc(fmt.bytes(f.variants.br))}">br −${Math.round(100 - share(f.variants.br, f.size))}%</span>`);
  if (f.versions) x.push(`<span class="chip" title="${f.versions} earlier version(s)">v${f.versions + 1}</span>`);
  if (f.links) x.push(`<span class="chip" title="${f.links} short link(s)">${f.links} link${f.links > 1 ? 's' : ''}</span>`);
  return x.join('');
}
function sortedEntries() {
  const F = D.files;
  return { dirs: F.dirs, files: F.files };
}
function filePager() {
  const F = D.files;
  if (!F) return '';
  const total = F.total || 0, size = F.limit || S.fPageSize, offset = F.offset || 0;
  const first = total ? offset + 1 : 0, last = Math.min(total, offset + size);
  return `<div class="file-pager"><span>${fmt.n(first)}–${fmt.n(last)} of ${fmt.n(total)} items</span><div class="grow"></div>
    <label>Rows <select class="input" data-change="fPageSize" aria-label="Items per page">${[100, 250, 500].map((n) => `<option value="${n}" ${n === size ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <button class="pill" data-act="fpage" data-arg="-1" ${offset <= 0 ? 'disabled' : ''} aria-label="Previous page">${icon('chevron-left', 'sm')}Previous</button>
    <button class="pill" data-act="fpage" data-arg="1" ${offset + size >= total ? 'disabled' : ''} aria-label="Next page">Next${icon('chevron-right', 'sm')}</button></div>`;
}
function crumbs(parts, act = 'fgo') {
  const root = activeZoneRoot(S.fpath, S.fmount).path;
  const base = root.split('/').filter(Boolean), tail = parts.slice(base.length);
  let current = root;
  return `<span class="crumbs" data-pv="file"><button data-act="${act}" data-arg="${esc(root)}" title="Your storage zone">${esc(mountName(S.fmount))}${root !== '/' ? ' · ' + esc(root) : ''}</button>` +
    tail.map((p) => { current = joinPath(current, p); return `<span class="dim">/</span><button data-act="${act}" data-arg="${esc(current)}" data-dropdir="${esc(current)}">${esc(p)}</button>`; }).join('') + '</span>';
}
function vFiles() {
  if (!D.drives) return loading('Reading mounted storage drives', { source: 'files zone registry', detail: 'Fetching configured drives, online health, zone roots and permissions' });
  const roots = zoneRoots(S.fmount), root = activeZoneRoot(S.fpath, S.fmount).path;
  const tabs = served().map((m) => `<button class="pill ${m.mount === +S.fmount ? 'on' : ''}" data-act="fmount" data-arg="${m.mount}" title="${esc(m.path || (m.zone_roots || []).map((z) => z.path).join(', '))}">${esc(m.name)}${m.online === false ? ' · offline' : ''}</button>`).join('');
  const zoneTabs = roots.length > 1 ? `<span class="zone-tabs">${roots.map((z) => `<button class="pill ${z.path === root ? 'on' : ''}" data-act="fgo" data-arg="${esc(z.path)}" title="${esc(z.caps ? 'Allowed here: ' + z.caps.map((c) => c.replace('files.', '')).join(', ') : 'Full access')}">${esc(z.path)}</button>`).join('')}</span>` : '';
  const home = smartCfg().home;
  const topbar = `<div class="tbar ftopbar">
    <div class="ftopbar-drives">${tabs}${zoneTabs}</div>
    <div class="ftopbar-controls">
      <input id="fsearch" class="input fs-125 px-8 py-4 min-w-130 max-w-200" placeholder="Search this drive…" value="${esc(S.fq)}" autocomplete="off" spellcheck="false">
      <button class="pill ${S.smartSort ? 'on' : ''}" data-act="fsmart" title="${esc(S.smartSort
        ? 'On: uploads are sorted into type folders'
        : 'Off: uploads land where you drop them')}${esc(home ? '. Uploads to the drive root go to ' + home.path + '/<type>/' : '')}">Smart-Sort${S.smartSort ? ' ✓' : ''}</button>
      <button class="pill ${S.fgrid ? '' : 'on'}" data-act="fgrid" data-arg="0" title="List">List</button><button class="pill ${S.fgrid ? 'on' : ''}" data-act="fgrid" data-arg="1" title="Thumbnails">Grid</button>
      ${S.ftab === 'files' ? `<button class="pill ${S.ftree ? 'on' : ''}" data-act="ftree" title="Toggle folder navigation">${icon('folder-open', 'sm')} Folders</button>` : ''}
      ${fullDriveZone(S.fmount) && (fcan('files.restore', '/') || fcan('files.purge', '/')) ? `<button class="pill ${S.ftab === 'trash' ? 'on' : ''}" data-act="ftab" data-arg="${S.ftab === 'trash' ? 'files' : 'trash'}">Trash</button>` : ''}
      ${typeof sheetBtn === 'function' && meCan('system.settings') ? sheetBtn('files') : ''}
    </div></div>`;
  if (S.ftab === 'trash') return `<div class="split" style="grid-template-columns:1fr"><section class="aside fmain-aside">${topbar}${trashBody()}</section></div>`;
  const F = D.files;
  const parts = F ? F.parts : S.fpath.split('/').filter(Boolean);
  const n = S.fsel.size, one = n === 1 ? fileByName([...S.fsel][0]) : null, oneDir = n === 1 ? dirByName([...S.fsel][0]) : null;
  const clip = S.clip && fcan(S.clip.mode === 'cut' ? 'files.move' : 'files.copy') ? `<button class="pill on" data-act="fpaste" title="${esc(S.clip.paths.join('\n'))}">Paste ${S.clip.paths.length} (${S.clip.mode})</button>` : '';
  const actions = `<div class="tbar fbar">
    <div class="fbar-nav">${crumbs(parts)}
      <button class="pill" data-act="fup" ${S.fpath === root ? 'disabled' : ''} title="Parent folder (Backspace)">↑</button>
    </div>
    <div class="fbar-actions">
      ${fcan('files.mkdir') ? `<button class="pill" data-act="fmkdir">${icon('folder-plus', 'sm')} Folder</button>` : ''}
      ${fcan('files.edit') ? `<button class="pill" data-act="fnewfile">${icon('file-plus', 'sm')} File</button>` : ''}
      ${fcan('files.upload') ? `<button class="pill on" data-act="fpick" data-arg="upf">${icon('upload', 'sm')} Upload</button>` : ''}
      <span class="fbar-sep"></span>
      ${fcan('files.move') ? `<button class="pill" data-act="fclip" data-arg="cut" ${n ? '' : 'disabled'} title="Ctrl X">Cut</button>` : ''}
      <button class="pill" data-act="fclip" data-arg="copy" ${n ? '' : 'disabled'} title="Ctrl C">Copy</button>${clip}
      ${fcan('files.move') || fcan('files.copy') ? `<button class="pill" data-act="fmoveto" ${n ? '' : 'disabled'}>Move…</button>` : ''}
      ${fcan('files.rename') ? `<button class="pill" data-act="frename" ${n === 1 ? '' : 'disabled'} title="F2">Rename</button>` : ''}
      ${fcan('files.download') ? `<button class="pill" data-act="fdownload" ${n ? '' : 'disabled'}>Download</button>` : ''}
      ${fcan('files.delete') ? `<button class="pill danger" data-act="fdelete" ${n ? '' : 'disabled'} title="Delete">Delete${n > 1 ? ' ' + n : ''}</button>` : ''}
    </div></div>`;
  let body;
  if (S.fq && D.fsearch) body = searchBody();
  else if (!F) body = loading('Listing folder contents', { source: 'filesystem directory scan', rangeLabel: mountName(S.fmount), detail: 'Reading entries, metadata and rules for ' + (S.fpath || '/') });
  else body = S.fgrid ? gridBody() : listBody();
  if (S.ftree) ensureFolderTree();
  // the inspector is a resizable side panel (layout.js); its default grows with the window instead of a fixed 340 px
  const avail = innerWidth / (zoomNow || 1) - (S.navCollapsed ? 58 : 224) - (S.ftree ? 240 : 0);
  const insp = Math.round(Math.min(480, Math.max(320, avail * 0.3)));
  return `<div class="split has-inspector ${S.ftree ? 'has-ftree' : ''}" data-pane="inspector" style="grid-template-columns:${S.ftree ? '240px ' : ''}minmax(0,1fr) ${insp}px">
    ${S.ftree ? folderTree() : ''}<section class="aside fmain-aside">${topbar}${actions}${body}</section>
    ${one && !S.fq ? fileInspector(one) : oneDir && !S.fq ? folderInspector(oneDir) : folderAside()}
  </div>`;
}
function listBody() {
  const { dirs, files: fl } = sortedEntries();
  const rows = [];
  for (const d of dirs) {
    const p = joinPath(S.fpath, d.name);
    rows.push({ cells: [hcell(`<span class="fico dir"></span>${esc(d.name)}`, 'h800'), cell(d.size == null ? '–' : fmt.bytes(d.size), 'r dim', d.files != null ? fmt.n(d.files) + ' files' : ''),
      cell(fmt.dt(d.mtime), 'dim'), cell('folder', 'dim'), hcell(accessBadge(d.access)), cell(d.hits ? fmt.n(d.hits) : '–', 'r'), cell(d.sent ? fmt.bytes(d.sent) : '–', 'r dim'), cell('', '')],
      cls: 'click' + (S.fsel.has(d.name) ? ' sel' : '') + (d.hidden ? ' hid' : ''),
      attrs: `data-act="fsel" data-arg="${esc(d.name)}" data-menu="fitem" data-arg2="${esc(d.name)}" draggable="true" data-drag="${esc(d.name)}" data-dropdir="${esc(p)}"` });
  }
  for (const f of fl) {
    rows.push({ cells: [hcell(`<span class="fico ${esc(f.cat)}"></span>${esc(f.name)}`, '', f.name), cell(fmt.bytes(f.size), 'r'), cell(fmt.dt(f.mtime), 'dim'),
      cell(f.cat, 'dim'), hcell(accessBadge(f.access)), cell(f.hits ? fmt.n(f.hits) : '–', 'r' + (f.hits ? ' h800' : ' dim')), cell(f.sent ? fmt.bytes(f.sent) : '–', 'r dim'), hcell(extras(f))],
      cls: 'click' + (S.fsel.has(f.name) ? ' sel' : '') + (f.hidden ? ' hid' : ''),
      attrs: `data-act="fsel" data-arg="${esc(f.name)}" data-menu="fitem" data-arg2="${esc(f.name)}" draggable="true" data-drag="${esc(f.name)}"` });
  }
  const F = D.files;
  const summary = `${fmt.n(F.total ?? (F.dirs.length + F.files.length))} items · ${fmt.bytes(F.total_bytes ?? (F.files.reduce((a, f) => a + f.size, 0) + F.dirs.reduce((a, d) => a + (d.size || 0), 0)))}`;
  return `<div class="tbar px-18 py-5"><span class="small dim">${esc(summary)} · drag onto a folder to move it, hold Ctrl to copy</span></div>` +
    table('files', [{ t: 'Name', w: 260, sort: 'name' }, { t: 'Size', w: 80, a: 'r', sort: 'size' }, { t: 'Modified', w: 105, sort: 'mtime' }, { t: 'Type', w: 55 },
      { t: 'Access', w: 65 }, { t: 'Hits 30 d', w: 70, a: 'r', sort: 'hits' }, { t: 'Sent 30 d', w: 75, a: 'r', sort: 'sent' }, { t: '', w: 120 }], rows,
    { sort: S.sort.files, desc: S.sortDir.files !== 1, empty: 'Empty folder. Drop files here or use Upload.' }) + filePager();
}
function gridBody() {
  const { dirs, files: fl } = sortedEntries();
  const tile = (x, isDir) => {
    const p = joinPath(S.fpath, x.name);
    const artIcon = isDir ? 'folder-open' : x.cat === 'image' ? 'file-image' : x.cat === 'video' ? 'file-video-camera' : x.cat === 'audio' ? 'file-volume'
      : x.cat === 'web' ? 'file-code' : x.cat === 'text' ? 'file-text' : x.cat === 'archive' ? 'file-archive' : x.cat === 'document' ? 'file-type' : 'file';
    const ext = (x.name.split('.').pop() || '').slice(0, 6).toUpperCase();
    const inner = isDir ? `<div class="file-art folder-art">${icon(artIcon, 'xl')}</div>` : x.cat === 'image'
      ? `<img loading="lazy" alt="Preview of ${esc(x.name)}" src="${esc(thumbUrl(S.fmount, p, 240))}">`
      : `<div class="file-art ${esc(x.cat || 'other')}-art">${icon(artIcon, 'xl')}<span>${esc(ext || 'FILE')}</span></div>`;
    return `<div class="tile ${S.fsel.has(x.name) ? 'sel' : ''} ${x.hidden ? 'hid' : ''}" data-act="fsel" data-arg="${esc(x.name)}" data-menu="fitem" data-arg2="${esc(x.name)}" draggable="true" data-drag="${esc(x.name)}" ${isDir ? `data-dropdir="${esc(p)}"` : ''}>
      <div class="thumb">${inner}${accessBadge(x.access)}</div><div class="tname ell" title="${esc(x.name)}">${esc(x.name)}</div><div class="small dim">${isDir ? (x.size != null ? fmt.bytes(x.size) : 'folder') : fmt.bytes(x.size)}</div></div>`;
  };
  return `<div class="fgrid" data-scroll="fgrid">${dirs.map((d) => tile(d, true)).join('')}${fl.map((f) => tile(f, false)).join('') || (dirs.length ? '' : '<div class="empty">Empty folder.</div>')}</div>` + filePager();
}
function searchBody() {
  const R = D.fsearch;
  const rows = (R.dirs || []).map((d) => ({ cells: [hcell(`<span class="fico dir"></span>${esc(d.path)}`, 'h800'), cell(fmt.bytes(d.size), 'r dim'), cell(fmt.n(d.files) + ' files', 'dim')],
    cls: 'click', attrs: `data-act="fgo" data-arg="${esc(d.path)}"` }))
    .concat((R.files || []).map((f) => ({ cells: [hcell(`<span class="fico ${esc(f.cat)}"></span>${esc(f.path)}`), cell(fmt.bytes(f.size), 'r'), cell(fmt.dt(f.mtime), 'dim')],
      cls: 'click', attrs: `data-act="freveal" data-arg="${esc(f.path)}" data-menu="fpath" data-arg2="${esc(f.path)}"` })));
  return `<div class="tbar" style="padding:5px 18px"><span class="small dim">${fmt.n((R.files || []).length)} files and ${fmt.n((R.dirs || []).length)} folders matching “${esc(S.fq)}” below ${esc(S.fpath)} (from the index) · click to reveal</span>
    <div class="grow"></div><button class="pill" data-act="fsearchclear">Clear search</button></div>` +
    table('fsearch', [{ t: 'Path', w: 520 }, { t: 'Size', w: 90, a: 'r' }, { t: 'Modified', w: 120 }], rows, { empty: 'Nothing found.' });
}
// what happened to Cloudflare's cached copies after a delete / empty (r.cdn from the API)
function cdnNote(c) {
  if (!c) return '';
  if (!c.queued) return c.enabled ? '' : ' · Cloudflare purging is off';
  if (c.pending && c.ok === false) return ' · ⚠ Cloudflare still has cached copies: ' + (c.error || 'purge failed') + ' (queued, retrying)';
  return c.pending ? ' · Cloudflare purge queued' : ' · Cloudflare cache purged';
}
function purgeWarning(c) {
  if (!c || !c.pending || c.ok !== false) return '';
  return `<div class="tbar"><span class="small hot">⚠ ${fmt.n(c.pending)} Cloudflare purge${c.pending === 1 ? '' : 's'} waiting since ${esc(fmt.dt(c.oldest))}: ${esc(c.error || 'purge failed')}.
    Until they go through, deleted files can still be served from Cloudflare’s cache. Queued purges are sent automatically once the token works (restart Theriac after editing strata.json).</span>
    <div class="grow"></div><button class="pill" data-act="cfPurgeRetry">Retry now</button></div>`;
}
function trashBody() {
  const T = D.trash;
  const rows = (T?.items || []).map((i) => ({
    cells: [hcell(`<span class="fico ${i.dir ? 'dir' : ''}"></span>${esc(i.path)}`), cell(i.dir ? fmt.bytes(i.size) + ' (folder)' : fmt.bytes(i.size), 'r dim'), cell(fmt.dt(i.ts), 'dim'), cell(i.user || '', 'dim'),
      cell(i.versions && i.versions.length ? i.versions.length + ' with history' : '', 'dim'), hcell(`<button class="pill" data-act="frestore" data-arg="${esc(i.batch + '|' + i.path)}">Restore</button>`)],
  }));
  return `<div class="tbar"><span class="h800" style="font-size:13px">Trash · ${esc(mountName(S.fmount))}</span><span class="small dim">${T ? fmt.n(T.items.length) + ' items · ' + esc(fmt.bytes(T.bytes)) : ''} · their URLs answer 403 until restored, and 404 once the trash is emptied</span>
    <div class="grow"></div><button class="pill danger" data-act="femptytrash" ${T && T.items.length ? '' : 'disabled'}>Empty trash</button></div>` + purgeWarning(T?.cdn) +
    (T ? table('trash', [{ t: 'Original path', w: 420 }, { t: 'Size', w: 120, a: 'r' }, { t: 'Deleted', w: 120 }, { t: 'By', w: 90 }, { t: 'History', w: 110 }, { t: '', w: 90 }], rows, { empty: 'The trash is empty.' }) : loading('Reading drive trash index', { source: 'trash metadata store', rangeLabel: mountName(S.fmount), detail: 'Listing soft-deleted files, sizes and recoverable version batches' }));
}
function fileInspector(f) {
  const path = joinPath(S.fpath, f.name);
  const ext = f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : '';
  const P = D.filePreview && D.filePreview.path === path ? D.filePreview : null;
  let prev = '';
  if (f.cat === 'image') prev = `<img src="${esc(f.size < 6 * MiB ? rawUrl(S.fmount, path) : thumbUrl(S.fmount, path, 640))}" alt="">`;
  else if (f.cat === 'video') prev = `<video src="${esc(rawUrl(S.fmount, path))}" controls preload="metadata"></video>`;
  else if (f.cat === 'audio') prev = `<audio src="${esc(rawUrl(S.fmount, path))}" controls preload="none"></audio>`;
  else if (['html', 'htm'].includes(ext) && f.size <= 8 * MiB) prev = `<iframe class="html-preview" title="${esc(f.name)} preview" sandbox="" referrerpolicy="no-referrer" src="${esc(rawUrl(S.fmount, path))}"></iframe>`;
  else if (f.text && P && P.text != null) prev = `<div class="code-preview"><div class="code-preview-head"><span>${esc(ext || 'text')} preview</span><span>${P.text.length > 4000 ? 'first 4,000 characters' : 'text preview'}</span></div><pre><code>${esc(P.text.slice(0, 4000))}${P.text.length > 4000 ? '…' : ''}</code></pre></div>`;
  else if (f.text && P && P.error) prev = `<div class="preview-empty">${esc(P.error)}</div>`;
  else if (f.text && f.size > 2 * MiB) prev = '<div class="preview-empty">No preview for text files over 2 MiB.</div>';
  else if (f.text) prev = '<div class="preview-empty">Loading preview…</div>';
  const I = D.info && D.info.path === path ? D.info : null;
  const kv = (pairs) => `<div class="kv">${pairs.filter(Boolean).map(([k, v]) => `<span>${esc(k)}</span><span>${v && v.html ? v.html : esc(v ?? '–')}</span>`).join('')}</div>`;
  const tab = S.finsTab;
  const pubUrl = (D.me?.image_compress !== false && /\.(jpe?g|png|webp|gif|bmp|tiff?|avif)$/i.test(f.name)
    && !/[?&](nocompress|fm|f|_v)(=|&|$)/.test(f.url))
    ? `${f.url}${f.url.includes('?') ? '&' : '?'}fm=${encodeURIComponent(D.me?.image_format || 'webp')}` : f.url;
  let body = '';
  if (tab === 'metadata') {
    body = fileMetadataPanel(f, path);
  } else if (tab === 'versions') {
    const V = D.vers && D.vers.path === path ? D.vers : null;
    body = !V ? loading('Reading version snapshots', { source: 'file versions history', detail: 'Listing preserved revisions and sizes for ' + f.name }) : `<div class="kv cols-1-auto"><span><b>current</b> · ${esc(fmt.bytes(V.current?.size))} · ${esc(fmt.dt(V.current?.mtime))}</span><span></span>
      ${(V.versions || []).map((v) => `<span>v${v.n} · ${esc(fmt.bytes(v.size))} · ${esc(fmt.dt(v.created))} <span class="dim">${esc(v.note || '')}</span></span>
        <span><button class="link" data-act="fvdl" data-arg="${v.n}">download</button> · <button class="link" data-act="fvcopy" data-arg="${esc(v.url)}">link</button> · <button class="link" data-act="fvrestore" data-arg="${v.n}">restore</button> · <button class="link" data-act="fvdel" data-arg="${v.n}">delete</button></span>`).join('') || '<span class="dim">No earlier versions yet. Replacing or editing the file keeps one.</span><span></span>'}
      </div><div class="small dim px-16 pt-0 pb-12">Public link to an old version: add <code>?ver=N</code> to the file URL.</div>`;
  } else if (tab === 'access') {
    const rs = I ? I.access.rules : f.rules || [];
    body = `<div class="kv"><span>State</span><span>${esc(f.access === 'public' ? 'public: anyone can open it' : (ACCESS[f.access] || [f.access])[0])}</span>
      ${rs.map((r) => `<span>Rule</span><span>${esc(r.name)} <span class="dim">(${esc(r.action)})</span></span>`).join('')}</div>
      <div class="act-row px-16 pt-0 pb-14">
        <button class="btn btn-secondary" data-act="fquickrule" data-arg="hide">Hide</button>
        <button class="btn btn-secondary" data-act="fquickrule" data-arg="deny">Forbid</button>
        <button class="btn btn-secondary" data-act="fquickrule" data-arg="password">Password…</button>
        <button class="btn btn-secondary" data-act="fquickrule" data-arg="signed">Signed links only</button>
        <button class="btn btn-secondary" data-act="fquickrule" data-arg="download">Force download</button>
      </div>`;
  } else if (tab === 'preview') {
    body = linkPreviewPanel(path, false);
  } else if (tab === 'links') {
    const ls = I ? I.links : [];
    body = `<div class="kv">${ls.map((l) => `<span>/l/${esc(l.code)}</span><span>${fmt.n(l.clicks)} clicks${l.max_clicks ? ' of ' + l.max_clicks : ''}${l.expires ? ' · until ' + esc(fmt.dt(l.expires)) : ''}</span>`).join('') || '<span class="dim">No short links yet.</span><span></span>'}</div>
      <div class="act-row px-16 pt-0 pb-14"><button class="btn btn-primary" data-act="fshare">New link…</button></div>`;
  } else {
    const img = I && I.image && !I.image.error ? `${I.image.width} × ${I.image.height} ${I.image.format || ''}${I.image.frames > 1 ? ' · ' + I.image.frames + ' frames' : ''}` : null;
    const daily = I && I.daily && I.daily.length ? { html: `<span class="bars-mini">${I.daily.map((d) => `<i title="${esc(d.d)}: ${d.c}" style="height:${Math.max(8, share(d.c, Math.max(...I.daily.map((x) => x.c)))).toFixed(0)}%"></i>`).join('')}</span>` } : 'no hits in 30 days';
    body = kv([['Public URL', { html: `<a class="link" href="${esc(pubUrl)}" target="_blank" rel="noopener">${esc(pubUrl)}</a>` }], ['Modified', fmt.dt(f.mtime)],
      img && ['Image', img], ['Hits by day', daily], ['Last hit', f.last ? fmt.ago(f.last) : 'never (30 d, origin)'],
      I && I.referrers && I.referrers.length && ['Referrers', I.referrers.map((r) => r.k + ' ×' + r.c).join(', ')],
      ['SHA-256', I && I.sha256 ? I.sha256 : { html: '<button class="link" data-act="fhash">compute</button>' }],
      I && I.duplicates && I.duplicates.length && ['Duplicates', I.duplicates.join(', ')],
      ['Brotli', f.variants && f.variants.br ? fmt.bytes(f.variants.br) + ' (−' + fmt.pct(100 - share(f.variants.br, f.size)) + ')' : 'none'],
      ['Caching', f.access !== 'public' ? 'private, no-store (protected)' : 'browsers revalidate, Cloudflare 1 year (purged on change)']]);
  }
  return `<aside class="aside finspector" data-scroll="finspector-all">
    <div class="insp-head">
      <div class="cap red">${esc(f.cat)}${ext ? ' · .' + esc(ext) : ''} ${accessBadge(f.access)}</div>
      <h5 class="fins-name" title="${esc(f.name)}">${esc(f.name)}</h5>
      <div class="small dim break-all">${esc(mountName(S.fmount))} · ${esc(path)}</div>
      <div class="inspector-actions">
        <button class="btn btn-primary" data-act="fopenurl" data-arg="${esc(pubUrl)}">${icon('external-link', 'sm')} Open ↗</button>
        <button class="btn btn-secondary" data-act="fpreview">${icon('eye', 'sm')} Preview</button>
        <button class="btn btn-secondary" data-act="fshare">${icon('share-2', 'sm')} Share…</button>
        <button class="btn btn-secondary" data-act="fcopy" data-arg="${esc(pubUrl)}">${icon('copy', 'sm')} Copy link</button>
        <button class="btn btn-secondary" data-act="fdownload">${icon('download', 'sm')} Download</button>
        ${f.text ? `<button class="btn btn-secondary" data-act="fedit">${icon('pencil', 'sm')} Edit</button>` : ''}
      </div>
    </div>
    ${prev ? `<div class="preview">${prev}</div>` : ''}
    <div class="stats2">
      <div><div class="cap">Size</div><div class="v">${esc(fmt.bytes(f.size))}</div></div>
      <div><div class="cap">Versions</div><div class="v">${f.versions ? f.versions + ' earlier' : '–'}</div></div>
      <div><div class="cap">Hits · 30 d</div><div class="v">${esc(fmt.n(f.hits))}</div></div>
      <div><div class="cap">Sent · 30 d</div><div class="v">${esc(fmt.bytes(f.sent))}</div></div>
    </div>
    <div class="tabs">${['details', 'metadata', 'versions', 'access', 'links', 'preview'].map((t) => `<button class="${tab === t ? 'on' : ''}" data-act="finstab" data-arg="${t}">${t === 'preview' ? 'embed' : t}</button>`).join('')}</div>
    <div class="fins-body">${body}</div>
  </aside>`;
}
OVERLAYS.push(() => {
  const P = S.fpreview;
  if (!P) return '';
  const f = fileByName(P.name), path = P.path;
  if (!f) return `<div class="file-preview-overlay" data-act="fpreviewClose"><div class="file-preview-dialog" data-act="noop"><div class="file-preview-head"><b>${esc(P.name)}</b><button class="icbtn" data-act="fpreviewClose" aria-label="Close preview">${icon('x')}</button></div><div class="preview-empty">This file is no longer in this folder.</div></div></div>`;
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  let content;
  if (f.cat === 'image') content = `<img src="${esc(f.size < 6 * MiB ? rawUrl(S.fmount, path) : thumbUrl(S.fmount, path, 1600))}" alt="${esc(f.name)}">`;
  else if (f.cat === 'video') content = `<video src="${esc(rawUrl(S.fmount, path))}" controls autoplay></video>`;
  else if (f.cat === 'audio') content = `<audio src="${esc(rawUrl(S.fmount, path))}" controls autoplay></audio>`;
  else if (['html', 'htm'].includes(ext) && f.size <= 8 * MiB) content = `<iframe title="${esc(f.name)} preview" sandbox="" referrerpolicy="no-referrer" src="${esc(rawUrl(S.fmount, path))}"></iframe>`;
  else if (f.text && D.filePreview?.path === path && D.filePreview.text != null) content = `<pre><code>${esc(D.filePreview.text.slice(0, 100000))}${D.filePreview.text.length > 100000 ? '\n… (first 100,000 characters)' : ''}</code></pre>`;
  else if (f.text && D.filePreview?.path === path && D.filePreview.loading) content = '<div class="preview-empty">Loading text preview…</div>';
  else if (f.text && D.filePreview?.path === path && D.filePreview.error) content = `<div class="preview-empty">${esc(D.filePreview.error)}</div>`;
  else content = `<div class="preview-empty">No preview for this file type. Open it in a new tab.</div>`;
  return `<div class="file-preview-overlay" data-act="fpreviewClose"><div class="file-preview-dialog" role="dialog" aria-modal="true" aria-label="Preview ${esc(f.name)}" data-act="noop">
    <div class="file-preview-head"><div class="ell"><b>${esc(f.name)}</b><span class="small dim">${esc(fmt.bytes(f.size))}</span></div><div class="act-row"><button class="btn btn-secondary" data-act="fpreviewOpen">Open in new tab</button><button class="icbtn" data-act="fpreviewClose" aria-label="Close preview">${icon('x')}</button></div></div>
    <div class="file-preview-content">${content}</div></div></div>`;
});
// one folder selected: what is inside, clickable - folders open, files open in their folder (selected)
function folderInspector(d) {
  const path = joinPath(S.fpath, d.name);
  const baseUrl = D.files && D.files.base_url;
  const folderUrl = baseUrl ? baseUrl.replace(/\/?$/, '/') + path.split('/').filter(Boolean).map(encodeURIComponent).join('/') + '/' : '';
  const P = D.peek && D.peek.path === path ? D.peek : null;
  const dirs = P && P.dirs ? P.dirs : [], fl = P && P.files ? P.files : [];
  const imgs = fl.filter((f) => f.cat === 'image').slice(0, 8);
  const entry = (x, isDir) => `<div class="logline pointer" data-act="${isDir ? 'fgo' : 'freveal'}" data-arg="${esc(joinPath(path, x.name))}" title="${esc(isDir ? 'Open ' + x.name : 'Show ' + x.name)}">
      <span class="ell"><span class="fico ${isDir ? 'dir' : esc(x.cat)}"></span>${esc(x.name)}</span><span>${isDir ? (x.files != null ? fmt.n(x.files) + ' files' : 'folder') : esc(fmt.bytes(x.size))}</span></div>`;
  const list = !P || P.loading ? `<div class="empty loading">${icon('loader-circle', 'sm spin')}Loading…</div>` : P.error ? `<div class="empty hot">${esc(P.error)}</div>`
    : (dirs.map((x) => entry(x, true)).join('') + fl.map((x) => entry(x, false)).join('')) || '<div class="empty">Empty folder.</div>';
  return `<aside class="aside finspector" data-scroll="finspector-all">
    <div class="insp-head">
      <div class="cap red">folder ${accessBadge(d.access)}</div>
      <h5 class="fins-name" title="${esc(d.name)}">${esc(d.name)}</h5>
      <div class="small dim break-all">${esc(mountName(S.fmount))} · ${esc(path)}</div>
      <div class="inspector-actions">
        <button class="btn btn-primary" data-act="fgo" data-arg="${esc(path)}">${icon('folder', 'sm')} Open folder</button>
        <button class="btn btn-secondary" data-act="fshare">${icon('share-2', 'sm')} Share folder…</button>
        ${folderUrl ? `<button class="btn btn-secondary" data-act="fcopy" data-arg="${esc(folderUrl)}">${icon('copy', 'sm')} Copy URL</button>` : ''}
        <button class="btn btn-secondary" data-act="fdownload">${icon('download', 'sm')} Download</button>
        <button class="btn btn-secondary" data-act="frename">${icon('pencil', 'sm')} Rename</button>
      </div>
    </div>
    <div class="stats2">
      <div><div class="cap">Size</div><div class="v">${d.size != null ? esc(fmt.bytes(d.size)) : '–'}</div></div>
      <div><div class="cap">Files</div><div class="v">${d.files != null ? esc(fmt.n(d.files)) : '–'}</div></div>
      <div><div class="cap">Hits · 30 d</div><div class="v">${esc(fmt.n(d.hits))}</div></div>
      <div><div class="cap">Modified</div><div class="v">${esc(fmt.ago(d.mtime))}</div></div>
    </div>
    ${imgs.length ? `<div class="d-grid cols-4f gap-6 px-16 py-10 flex-none">${imgs.map((f) =>
      `<img loading="lazy" alt="${esc(f.name)}" title="${esc(f.name)}" src="${esc(thumbUrl(S.fmount, joinPath(path, f.name), 160))}" data-act="freveal" data-arg="${esc(joinPath(path, f.name))}" class="w-full square cover r-6 pointer">`).join('')}</div>` : ''}
    <div class="sect"><span class="cap">Link preview</span></div>
    ${linkPreviewPanel(path, true)}
    <div class="sect"><span class="cap">Contents</span><span class="small dim">${P && !P.loading && !P.error ? `${fmt.n(P.total || 0)} total · showing ${fmt.n(dirs.length + fl.length)}` : ''}</span></div>
    <div class="loglines fins-body" data-scroll="fpeek">${list}</div>
  </aside>`;
}
async function loadPeek(path) {
  D.peek = { path, loading: true };
  try {
    const r = await get(`/api/files?mount=${S.fmount}&path=${enc(path)}&sort=name&limit=200`);
    if (D.peek && D.peek.path === path) { D.peek = Object.assign(r, { path }); render(true); }
  } catch (e) { if (D.peek && D.peek.path === path) { D.peek = { path, error: e.message }; render(true); } }
}
function folderTreeKey(path) { return `${S.fmount}:${path}`; }
function treePathList(path) {
  const root = activeZoneRoot(path, S.fmount).path;
  const base = root.split('/').filter(Boolean), parts = path.split('/').filter(Boolean).slice(base.length);
  const out = [root]; let cur = root;
  for (const part of parts) { cur = joinPath(cur, part); out.push(cur); }
  return out;
}
function loadFolderBranch(path) {
  const key = folderTreeKey(path), old = D.folderTree[key];
  if (old && (old.loading || (old.dirs && Date.now() - old.at < 15000))) return;
  D.folderTree[key] = { loading: true };
  get(`/api/files/tree?mount=${S.fmount}&path=${enc(path)}`).then((r) => {
    D.folderTree[key] = { dirs: r.dirs || [], at: Date.now() };
    if (S.view === 'files' && S.ftree) render(true);
  }).catch((e) => {
    D.folderTree[key] = { error: e.message, dirs: [], at: Date.now() };
    if (S.view === 'files' && S.ftree) render(true);
  });
}
function invalidateFolderTree(path, mount = S.fmount) {
  if (+mount !== +S.fmount) return;
  for (const p of treePathList(path || '/')) delete D.folderTree[`${mount}:${p}`];
}
function ensureFolderTree() {
  const root = activeZoneRoot(S.fpath, S.fmount).path;
  S.ftreeExpanded.add(root);
  for (const path of treePathList(S.fpath)) if (S.ftreeExpanded.has(path)) loadFolderBranch(path);
}
function folderTreeBranch(path, depth = 0) {
  if (!S.ftreeExpanded.has(path)) return '';
  const state = D.folderTree[folderTreeKey(path)];
  if (!state || state.loading) return `<div class="ftree-note" style="padding-left:${12 + depth * 15}px">Loading folders…</div>`;
  if (state.error) return `<div class="ftree-note hot" style="padding-left:${12 + depth * 15}px">${esc(state.error)}</div>`;
  return state.dirs.map((d) => {
    const open = S.ftreeExpanded.has(d.path), hasChildren = d.sub !== 0;
    return `<div class="ftree-node"><div class="ftree-row" style="--tree-depth:${depth}">
      ${hasChildren ? `<button class="ftree-toggle" data-act="ftoggle" data-arg="${esc(d.path)}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(d.name)}">${icon(open ? 'chevron-down' : 'chevron-right', 'sm')}</button>` : '<span class="ftree-toggle-spacer"></span>'}
      <button class="ftree-name ${S.fpath === d.path ? 'on' : ''}" data-act="fgo" data-arg="${esc(d.path)}" data-dropdir="${esc(d.path)}" title="${esc(d.path)}">${icon('folder', 'sm')}<span class="ell">${esc(d.name)}</span>${d.bytes != null ? `<small>${esc(fmt.bytes(d.bytes))}</small>` : ''}</button>
      </div>${open ? folderTreeBranch(d.path, depth + 1) : ''}</div>`;
  }).join('') || `<div class="ftree-note" style="padding-left:${12 + depth * 15}px">No subfolders</div>`;
}
function folderTree() {
  const root = activeZoneRoot(S.fpath, S.fmount).path, rootOpen = S.ftreeExpanded.has(root);
  return `<aside class="aside ftree"><div class="ph"><h5>${icon('folder-open')}Folders</h5><button class="pill" data-act="fgo" data-arg="${esc(root)}">Root</button></div>
    <div class="ftree-scroll" data-scroll="ftree"><div class="ftree-row root ${S.fpath === root ? 'on' : ''}">
      <button class="ftree-toggle" data-act="ftoggle" data-arg="${esc(root)}" aria-label="${rootOpen ? 'Collapse' : 'Expand'} root">${icon(rootOpen ? 'chevron-down' : 'chevron-right', 'sm')}</button>
      <button class="ftree-name ${S.fpath === root ? 'on' : ''}" data-act="fgo" data-arg="${esc(root)}" data-dropdir="${esc(root)}" title="Your storage zone">${icon('hard-drive', 'sm')}<span class="ell">${esc(mountName(S.fmount))}${root !== '/' ? ' · ' + esc(root) : ''}</span></button>
      </div>${folderTreeBranch(root)}</div><div class="ftree-foot small dim">Pick a folder in your storage zone.</div></aside>`;
}
function folderAside() {
  const F = D.files, disk = F?.disk, inv = F?.inventory;
  const sel = [...S.fsel];
  const selBytes = sel.reduce((a, n) => a + ((fileByName(n) || {}).size || (dirByName(n) || {}).size || 0), 0);
  const act = (D.audit?.rows || []).slice(0, 25).map((r) => ({ a: (r.ok ? '' : '✕ ') + r.action + (r.target ? ' · ' + r.target : ''), b: fmt.ago(r.ts) }));
  const jobs = (D.jobs?.jobs || []).filter((j) => j.status === 'running' || Date.now() / 1000 - (j.finished || 0) < 300).slice(0, 5);
  const active = U.filter((u) => ['queued', 'uploading', 'paused', 'exists'].includes(u.status));
  return `<aside class="aside">
    <div class="pad"><div class="cap red">${esc(mountName(S.fmount))}</div><h5>${disk ? esc(fmt.pct(share(disk.used, disk.total))) + ' used' : 'Drive'}</h5></div>
    <div style="padding:0 16px 10px;flex:none">${disk ? segs(share(disk.used, disk.total), 24, 90, 's7') : ''}
      <div class="small dim smt-1">${disk ? esc(fmt.bytes(disk.free)) + ' free of ' + esc(fmt.bytes(disk.total)) : ''}</div></div>
    ${sel.length ? `<div class="sect"><span class="cap">Selection</span><span class="small dim">${sel.length} item(s) · ${esc(fmt.bytes(selBytes))}</span></div>` : ''}
    <div class="sect"><span class="cap">Uploads</span><button class="link small" data-act="go" data-arg="upload">open uploader →</button></div>
    <div class="uploads" id="fupmini">${miniQueue()}</div>
    ${jobs.length ? `<div class="sect"><span class="cap">Jobs</span></div><div class="uploads">${jobs.map((j) => `<div class="up ${j.status === 'error' ? 'err' : ''}"><div class="row"><span class="ell">${esc(j.title)}</span><b>${esc(j.status === 'running' ? fmt.pct(share(j.bytes, j.bytes_total || 1)) : j.status)}</b></div>${j.error ? `<div class="small hot">${esc(j.error)}</div>` : ''}<div class="bar2"><i style="width:${(j.status === 'done' ? 100 : share(j.bytes, j.bytes_total || 1)).toFixed(1)}%"></i></div></div>`).join('')}</div>` : ''}
    <div class="sect"><span class="cap">Library · ${inv ? fmt.n(inv.files) + ' files' : 'scanning'}</span><span class="small dim">${inv ? esc(fmt.bytes(inv.bytes)) : ''}</span></div>
    <div class="px-16 pt-0 pb-6 flex-none">${(inv?.cats || []).slice(0, 6).map((c) => gauge(c.k + ' · ' + fmt.n(c.c), fmt.bytes(c.b), share(c.b, inv.bytes), 101)).join('')}</div>
    <div class="sect"><span class="cap">Activity</span></div>
    <div class="loglines" data-scroll="faside">${act.map((l) => `<div class="logline"><span title="${esc(l.a)}">${esc(l.a)}</span><span>${esc(l.b)}</span></div>`).join('') || '<div class="logline"><span>–</span><span></span></div>'}</div>
    ${active.length ? '' : ''}

  </aside>`;
}

/* ---- selection + navigation */

let fileMetaErr = '', fileMetaBusy = false;
function fileMetadataPanel(f, path) {
  const M = D.fileMeta && D.fileMeta.mount === S.fmount && D.fileMeta.path === path ? D.fileMeta : null;
  if (!M && !fileMetaErr) {
    return loading('Inspecting embedded metadata', { source: 'file metadata inspector', detail: 'Reading EXIF, XMP, container and document properties for ' + f.name });
  }
  if (!M) {
    return `<div class="empty">${esc(fileMetaErr)} <button class="pill" data-act="fmetaRetry">Retry</button></div>`;
  }
  const canEdit = fcan('files.edit', path);
  const p = M.policy || {};
  const loc = M.location;
  const hasCoords = loc && typeof loc.lat === 'number' && typeof loc.lon === 'number' && Number.isFinite(loc.lat) && Number.isFinite(loc.lon);
  const osmUrl = hasCoords ? `https://www.openstreetmap.org/?mlat=${loc.lat.toFixed(6)}&mlon=${loc.lon.toFixed(6)}#map=14/${loc.lat.toFixed(6)}/${loc.lon.toFixed(6)}` : '';
  const policyHtml = M.category === 'audio'
    ? `<div class="fmd-note small">Audio album art and music tags are preserved automatically when transcoding (except HLS live stream segments).</div>`
    : `<div class="fmd-policy">
        <div class="fmd-pol-head"><span class="cap">Serving Policy</span><span class="pill ${p.is_override ? 'on' : ''}">${p.is_override ? 'Per-file override' : 'Site defaults'}</span>${p.is_override && canEdit ? '<button type="button" class="pill" data-act="fmetaPolicyReset">Reset to site defaults</button>' : ''}</div>
        <label class="fmd-toggle"><span><b>Keep Metadata</b><small class="dim">Serve embedded metadata as-is (off strips &amp; stamps CDN info)</small></span><span class="sw"><input type="checkbox" id="fmd_keep_meta" data-change="fmetaPolicy"${p.keep_metadata ? ' checked' : ''}${canEdit && !fileMetaBusy ? '' : ' disabled'} aria-label="Keep Metadata for this file"><b></b></span></label>
        <label class="fmd-toggle"><span><b>Keep Location Data</b><small class="dim">Preserve GPS / city / country tags when serving</small></span><span class="sw"><input type="checkbox" id="fmd_keep_loc" data-change="fmetaPolicy"${p.keep_location ? ' checked' : ''}${canEdit && !fileMetaBusy ? '' : ' disabled'} aria-label="Keep Location Data for this file"><b></b></span></label>
      </div>`;
  const locHtml = M.has_location ? `<div class="fmd-alert">
    <div><b>Location metadata detected</b>${hasCoords ? ` · <span class="mono">${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}</span>` : ''}<div class="small dim">${p.keep_location ? 'Currently allowed on serve by policy.' : (M.scrubbable ? 'Stripped automatically when served to visitors.' : 'Embedded on disk; strip directly below.')}</div></div>
    ${osmUrl ? `<a class="pill" href="${esc(osmUrl)}" target="_blank" rel="noopener noreferrer">${icon('external-link', 'sm')} Map</a>` : ''}
  </div>` : '';
  const artHtml = M.has_album_art && M.album_art ? `<div class="fmd-art small"><b>Album art embedded</b> · ${esc(M.album_art.mime || 'image')}${M.album_art.width ? ` · ${M.album_art.width} × ${M.album_art.height}` : ''}${M.album_art.size ? ` · ${esc(fmt.bytes(M.album_art.size))}` : ''}</div>` : '';
  const entries = M.entries || [];
  const entriesHtml = entries.length
    ? `<div class="fmd-table-wrap"><table class="tbl fmd-tbl"><thead><tr><th>Group</th><th>Field</th><th>Value</th></tr></thead><tbody>${entries.map(e =>
        `<tr class="${e.is_location ? 'fmd-loc-row' : ''}"><td><span class="pill">${esc(e.source)}</span></td><td class="mono small">${esc(e.key)}${e.is_location ? ' <span class="pill danger">LOC</span>' : ''}</td><td class="small break-all">${esc(e.value)}</td></tr>`
      ).join('')}</tbody></table></div>`
    : '<div class="small dim px-16 py-8">No embedded metadata tags found in this file.</div>';
  const efList = M.editable_fields || [];
  const editorHtml = M.editable ? `<div class="fmd-editor">
    <div class="fmd-pol-head"><span class="cap">Metadata Editor (${esc((M.format || '').toUpperCase())})</span>${!canEdit ? '<span class="small dim">Read-only permission</span>' : ''}</div>
    <div class="fmd-fields">${efList.map(ef => `<label class="fmd-field"><span class="small">${esc(ef.label)}</span><input class="input fmd-edit-input" data-field="${esc(ef.key)}" value="${esc(ef.value ?? '')}" maxlength="300"${canEdit ? '' : ' disabled'}></label>`).join('')}</div>
    ${canEdit ? `<div class="act-row"><button type="button" class="btn btn-primary" data-act="fmetaSave">Save metadata</button>${M.has_location ? '<button type="button" class="btn btn-secondary" data-act="fmetaStripLoc">Strip location now</button>' : ''}<button type="button" class="btn btn-secondary danger" data-act="fmetaScrubAll">Scrub all metadata now</button></div><div class="small dim">Editing updates the file on disk and keeps the previous copy in Versions.</div>` : ''}
  </div>` : '<div class="small dim px-16 pb-12">Direct in-place metadata editing is not available for this file format.</div>';
  return `<div class="fmd-panel">${policyHtml}${locHtml}${artHtml}<div class="fmd-sec"><span class="cap">Extracted Tags (${entries.length})</span></div>${entriesHtml}${editorHtml}</div>`;
}
async function loadFileMetadata(path) {
  fileMetaErr = '';
  try {
    const r = await get(`/api/files/metadata?mount=${S.fmount}&path=${enc(path)}`);
    if (S.fsel.size === 1 && joinPath(S.fpath, [...S.fsel][0]) === path) { D.fileMeta = r; render(true); }
  } catch (e) {
    if (S.fsel.size === 1 && joinPath(S.fpath, [...S.fsel][0]) === path) { fileMetaErr = e.message; render(true); }
  }
}
async function loadInfo(path) {
  D.info = null; D.vers = null; D.fileMeta = null; fileMetaErr = '';
  try {
    const i = await get(`/api/files/info?mount=${S.fmount}&path=${enc(path)}`);
    if (S.fsel.size === 1 && joinPath(S.fpath, [...S.fsel][0]) === path) { D.info = i; render(true); }
  } catch { /* inspector still shows the listing data */ }
}
async function loadFilePreview(path, file) {
  if (!file || !file.text || file.size > 2 * MiB || ['html', 'htm'].includes((file.name.split('.').pop() || '').toLowerCase())) return;
  if (D.filePreview && D.filePreview.path === path && (D.filePreview.loading || D.filePreview.text != null || D.filePreview.error)) return;
  D.filePreview = { path, loading: true };
  try {
    const r = await get(`/api/files/text?mount=${S.fmount}&path=${enc(path)}`);
    if (S.fsel.size === 1 && joinPath(S.fpath, [...S.fsel][0]) === path) { D.filePreview = { path, text: r.text }; render(true); }
  } catch (e) {
    if (S.fsel.size === 1 && joinPath(S.fpath, [...S.fsel][0]) === path) { D.filePreview = { path, error: e.message }; render(true); }
  }
}
async function loadVersions(path) {
  try { D.vers = Object.assign(await get(`/api/files/versions?mount=${S.fmount}&path=${enc(path)}`), { path }); render(true); } catch (e) { note(e); }
}
function selectedPaths() { return [...S.fsel].map((n) => joinPath(S.fpath, n)); }
function one() { return S.fsel.size === 1 ? [...S.fsel][0] : null; }

Object.assign(ACT, {
  fmount(id) { S.fmount = +id; S.fpath = activeZoneRoot('/', +id).path; S.fOffset = 0; S.fsel = new Set(); S.fq = ''; D.fsearch = null; D.files = null; save(); render(true); pollFiles(true); },
  fgo(path) {
    if (S.view !== 'files') { S.view = 'files'; }
    path = path || '/';
    if (path === '/') path = activeZoneRoot(S.fpath, S.fmount).path;
    if (!isRootAccount() && !(D.me?.zones || []).some((z) => +z.mount === +S.fmount && pathWithin(path, z.path))) {
      note('That folder is outside your storage zones. Ask an administrator for access.', { err: true }); return;
    }
    S.fpath = path; S.fOffset = 0; S.fsel = new Set(); S.fanchor = null; S.ftab = 'files'; S.fq = ''; D.fsearch = null; D.files = null;
    treePathList(S.fpath).forEach((p) => S.ftreeExpanded.add(p));
    store.set('fpath', S.fpath); save(); render(true); pollFiles(true);
  },
  freveal(path) {
    const i = path.lastIndexOf('/'), name = path.slice(i + 1);
    S.view = 'files'; S.fpath = path.slice(0, i) || '/'; S.fOffset = 0; S.fsel = new Set([name]); S.fanchor = name;
    S.ftab = 'files'; S.fq = ''; S.finsTab = 'details'; D.fsearch = null; D.files = null; D.peek = null;
    store.set('fpath', S.fpath); save(); render(true); pollFiles(true, name);
  },
  fup() { const root = activeZoneRoot(S.fpath, S.fmount).path; if (S.fpath !== root) ACT.fgo(parentOf(S.fpath)); },
  fgrid(v) { S.fgrid = v === '1'; save(); render(true); },
  ftree() { S.ftree = !S.ftree; save(); render(true); },
  ftoggle(path) {
    if (S.ftreeExpanded.has(path)) S.ftreeExpanded.delete(path);
    else { S.ftreeExpanded.add(path); loadFolderBranch(path); }
    render(true);
  },
  ftab(t) { S.ftab = t; S.fOffset = 0; S.fsel = new Set(); save(); render(true); pollFiles(true); },
  fpage(delta) {
    const F = D.files; if (!F || S.fq) return;
    const size = F.limit || S.fPageSize, max = Math.max(0, Math.floor(Math.max(0, F.total - 1) / size) * size);
    S.fOffset = Math.max(0, Math.min(max, S.fOffset + Math.sign(+delta) * size));
    store.set('fOffset', S.fOffset); D.files = null; render(true); pollFiles(true);
  },
  fPageSize(value) {
    const size = +value; if (![100, 250, 500].includes(size)) return;
    S.fPageSize = size; S.fOffset = 0; save(); D.files = null; render(true); pollFiles(true);
  },
  fsel(name, el, e) {
    // double click detected here: the first click re-renders the list, so the browser's dblclick often never fires
    const t = Date.now(), multi = !!(e && (e.shiftKey || e.ctrlKey || e.metaKey));
    const lc = S.lastClick;
    S.lastClick = multi ? null : { name, path: S.fpath, t };
    if (!multi && lc && lc.name === name && lc.path === S.fpath && t - lc.t < 450) { S.lastClick = null; return ACT.fopen(name); }
    const all = sortedEntries().dirs.map((d) => d.name).concat(sortedEntries().files.map((f) => f.name));
    if (e && e.shiftKey && S.fanchor != null) {
      const a = all.indexOf(S.fanchor), b = all.indexOf(name);
      S.fsel = new Set(all.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else if (e && (e.ctrlKey || e.metaKey)) {
      S.fsel.has(name) ? S.fsel.delete(name) : S.fsel.add(name);
      S.fanchor = name;
    } else { S.fsel = new Set([name]); S.fanchor = name; }
    S.finsTab = S.fsel.size === 1 ? S.finsTab : 'details';
    render(true);
    if (S.fsel.size === 1 && fileByName(name)) { const jp = joinPath(S.fpath, name); loadInfo(jp); loadFilePreview(jp, fileByName(name)); if (S.finsTab === 'versions') loadVersions(jp); if (S.finsTab === 'metadata') loadFileMetadata(jp); }
    if (S.fsel.size === 1 && dirByName(name) && !(D.peek && D.peek.path === joinPath(S.fpath, name))) loadPeek(joinPath(S.fpath, name));
  },
  fsmart() {
    S.smartSort = !S.smartSort; store.set('smartSort', S.smartSort);
    note(S.smartSort ? 'Smart-Sorting on: uploads go into type folders' : 'Smart-Sorting off: uploads land where you drop them' +
      (smartCfg().home && smartCfg().root_to_home ? ' (drive-root uploads still go to ' + smartCfg().home.path + ')' : ''));
    render(true);
  },
  finstab(t) { S.finsTab = t; render(true); const n = one(); if (n && t === 'versions') loadVersions(joinPath(S.fpath, n)); if (n && t === 'metadata') loadFileMetadata(joinPath(S.fpath, n)); },
  fopen(name) {
    if (dirByName(name)) return ACT.fgo(joinPath(S.fpath, name));
    const f = fileByName(name);
    if (!f) return;
    if (['html', 'htm'].includes((f.name.split('.').pop() || '').toLowerCase())) return ACT.fpreview();
    if (f.text && f.size < 2 * MiB) return openEditor(S.fmount, joinPath(S.fpath, name));
    window.open(rawUrl(S.fmount, joinPath(S.fpath, name)), '_blank', 'noopener');
  },
  fpreview() {
    const name = one(), f = name && fileByName(name);
    if (!f) return;
    const path = joinPath(S.fpath, name);
    S.fpreview = { name, path };
    if (f.text) loadFilePreview(path, f);
    renderOverlay();
  },
  fpreviewClose() { S.fpreview = null; renderOverlay(); },
  fpreviewOpen() {
    const P = S.fpreview;
    if (!P) return;
    const f = fileByName(P.name);
    const url = f && f.access === 'public' ? (safeUrl(f.url) || rawUrl(S.fmount, P.path)) : rawUrl(S.fmount, P.path);
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  fpick(id) { $('#' + id).click(); },
  fopenurl(url) { const u = safeUrl(url); if (u) window.open(u, '_blank', 'noopener,noreferrer'); },
  fcopy(url) { copy(url, 'link'); },
  fvcopy(url) { copy(url, 'version link'); },
  fvdl(n) { const f = one(); if (f) download(rawUrl(S.fmount, joinPath(S.fpath, f), true, n)); },
  async fvrestore(n) {
    const f = one(); if (!f) return;
    const ok = await ask({ kicker: 'Restore version', title: 'Restore v' + n + ' of ' + f + '?', ok: 'Restore', text: 'The current file becomes a new version first, so nothing is lost.' });
    if (!ok) return;
    try { await post('/api/files/version/restore', { mount: S.fmount, path: joinPath(S.fpath, f), n: +n }); note('Restored v' + n); loadVersions(joinPath(S.fpath, f)); pollFiles(true); } catch (e) { note(e); }
  },
  async fvdel(n) {
    const f = one(); if (!f) return;
    const ok = await ask({ kicker: 'Delete version', title: 'Permanently delete v' + n + '?', danger: true, ok: 'Delete version', text: 'The current file is not affected.' });
    if (!ok) return;
    try { await post('/api/files/version/delete', { mount: S.fmount, path: joinPath(S.fpath, f), n: +n }); loadVersions(joinPath(S.fpath, f)); pollFiles(true); } catch (e) { note(e); }
  },
  async fhash() { const f = one(); if (!f) return; note('Hashing…'); try { await post('/api/files/hash', { mount: S.fmount, path: joinPath(S.fpath, f) }); loadInfo(joinPath(S.fpath, f)); } catch (e) { note(e); } },
  async fdownload() {
    const paths = selectedPaths();
    if (!paths.length) return;
    if (paths.length === 1 && fileByName([...S.fsel][0])) return download(rawUrl(S.fmount, paths[0], true));
    try { const z = await post('/api/files/zip', { mount: S.fmount, paths }); download('/api/files/zip/' + z.token); note('Preparing ' + z.name + ' …'); } catch (e) { note(e); }
  },
  async fmkdir() {
    const name = await ask({ kicker: 'New folder', title: 'Create a folder in ' + S.fpath, input: '', ok: 'Create' });
    if (!name) return;
    try { const p = joinPath(S.fpath, name.trim()); await post('/api/files/mkdir', { mount: S.fmount, path: p }); invalidateFolderTree(p); note('Folder created'); pollFiles(true); } catch (e) { note(e); }
  },
  async fnewfile() {
    const name = await ask({ kicker: 'New text file', title: 'Create a file in ' + S.fpath, input: 'untitled.txt', ok: 'Create & edit' });
    if (!name) return;
    const p = joinPath(S.fpath, name.trim());
    try { await post('/api/files/text', { mount: S.fmount, path: p, text: '', create: true }); pollFiles(true); openEditor(S.fmount, p); } catch (e) { note(e); }
  },
  async frename() {
    const old = one(); if (!old) return;
    const f = fileByName(old) || dirByName(old);
    const r = await ask({ kicker: 'Rename or move', title: old, input: old, ok: 'Rename',
      text: 'Type a new name, or a path starting with / to move it.',
      check: f && f.hits ? 'Leave a redirect from the old URL (' + f.hits + ' hits in 30 days)' : null, checkDefault: !!(f && f.hits) });
    const val = r && typeof r === 'object' ? r.value : r;
    if (!val || val === old) return;
    const to = val.startsWith('/') ? val : joinPath(S.fpath, val);
    try { const from = joinPath(S.fpath, old); await post('/api/files/rename', { mount: S.fmount, from, to, redirect: !!(r && r.checked) }); invalidateFolderTree(from); invalidateFolderTree(to); S.fsel = new Set(); note('Renamed to ' + to); pollFiles(true); } catch (e) { note(e); }
  },
  async fdelete() {
    const paths = selectedPaths(); if (!paths.length) return;
    const reason = await ask({ kicker: 'Move to trash', title: paths.length === 1 ? paths[0] : paths.length + ' items', danger: true, ok: 'Move to trash',
      text: 'They go to the trash with their versions, and can be restored from there.', input: '', placeholder: 'Reason, optional. Shown on the error page' });
    if (reason === null) return;
    try { const r = await post('/api/files/delete', { mount: S.fmount, paths, reason: reason.trim() }); paths.forEach((p) => invalidateFolderTree(p)); S.fsel = new Set(); note('Moved ' + r.moved.length + ' item(s) to trash' + cdnNote(r.cdn)); pollFiles(true); } catch (e) { note(e); }
  },
  fclip(mode) { const paths = selectedPaths(); if (!paths.length) return; S.clip = { mode, mount: S.fmount, paths }; note(paths.length + ' item(s) ' + (mode === 'cut' ? 'cut' : 'copied') + '. Open the target folder and paste.'); render(true); },
  async fpaste() {
    const c = S.clip; if (!c) return;
    if (c.mount === S.fmount && c.paths.some((p) => S.fpath === p || S.fpath.startsWith(p + '/'))) return note('Can’t paste a folder into itself');
    if (c.mount === S.fmount && c.paths.every((p) => parentOf(p) === S.fpath)) return note('Items are already in this folder');
    try {
      const r = await post(c.mode === 'cut' ? '/api/files/move' : '/api/files/copy', { mount: c.mount, paths: c.paths, dest_mount: S.fmount, dest: S.fpath });
      c.paths.forEach((p) => invalidateFolderTree(p, c.mount)); invalidateFolderTree(S.fpath);
      if (c.mode === 'cut') S.clip = null;
      note(r.job ? 'Working in the background. Progress is under Jobs.' : 'Done'); pollFiles(true);
      if (r.job) setTimeout(() => pollFiles(true), 1500);
    } catch (e) { note(e); }
  },
  async fmoveto() {
    const paths = selectedPaths(); if (!paths.length) return;
    const dest = await pickFolder({ title: 'Move ' + paths.length + ' item(s) to…', mount: S.fmount, path: S.fpath, allowCopy: true });
    if (!dest) return;
    try { const r = await post(dest.copy ? '/api/files/copy' : '/api/files/move', { mount: S.fmount, paths, dest_mount: dest.mount, dest: dest.path }); paths.forEach((p) => invalidateFolderTree(p)); invalidateFolderTree(dest.path, dest.mount); S.fsel = new Set(); note(r.job ? 'Working in the background. Progress is under Jobs.' : dest.copy ? 'Copied' : 'Moved'); pollFiles(true); } catch (e) { note(e); }
  },
  async frestore(arg) {
    const i = arg.indexOf('|');
    try { const r = await post('/api/files/restore', { mount: S.fmount, batch: arg.slice(0, i), path: arg.slice(i + 1) }); invalidateFolderTree(r.path || arg.slice(i + 1)); note('Restored ' + r.path); pollFiles(true); } catch (e) { note(e); }
  },
  async femptytrash() {
    const ok = await ask({ kicker: 'Empty trash', title: 'Permanently delete everything in the trash of ' + mountName(S.fmount) + '?', danger: true, ok: 'Delete permanently', text: 'This can’t be undone, and their version history goes too.' });
    if (!ok) return;
    try { const r = await post('/api/files/empty-trash', { mount: S.fmount }); note('Trash emptied, ' + fmt.bytes(r.freed) + ' freed' + cdnNote(r.cdn)); pollFiles(true); } catch (e) { note(e); }
  },
  fedit() { const f = one(); if (f) openEditor(S.fmount, joinPath(S.fpath, f)); },
  fshare() { const f = one(); if (f && typeof openLinkEditor === 'function') openLinkEditor({ mount: S.fmount, path: joinPath(S.fpath, f) }); },
  fquickrule(action) {
    const f = one(); if (!f || typeof openRuleEditor !== 'function') return;
    const p = joinPath(S.fpath, f);
    openRuleEditor({ action, mount: S.fmount, patterns: [p], name: ({ hide: 'Hide ', deny: 'Forbid ', password: 'Password: ', signed: 'Signed only: ', download: 'Download: ' }[action] || '') + f, purge: true });
  },
  fsearchclear() { S.fq = ''; S.fOffset = 0; store.set('fOffset', 0); D.fsearch = null; render(true); },
  fmetaRetry() { const n = one(); if (n) loadFileMetadata(joinPath(S.fpath, n)); },
  async fmetaPolicy(_, el) {
    const n = one(); if (!n || fileMetaBusy) return;
    const path = joinPath(S.fpath, n);
    const insp = el?.closest?.('.finspector') || document;
    const km = !!insp.querySelector('#fmd_keep_meta')?.checked;
    const kl = !!insp.querySelector('#fmd_keep_loc')?.checked;
    fileMetaBusy = true; render(true);
    try {
      D.fileMeta = await post('/api/files/metadata/policy', { mount: S.fmount, path, keep_metadata: km, keep_location: kl });
      D.metadata = null;
      note('File metadata policy saved');
    } catch (e) { note(e.message, { err: true }); await loadFileMetadata(path); }
    finally { fileMetaBusy = false; render(true); }
  },
  async fmetaPolicyReset(_, btn) {
    const n = one(); if (!n || fileMetaBusy) return;
    const path = joinPath(S.fpath, n);
    if (btn) btn.disabled = true;
    fileMetaBusy = true;
    try {
      D.fileMeta = await post('/api/files/metadata/policy', { mount: S.fmount, path, reset: true });
      D.metadata = null;
      note('Reset to global site metadata policy');
    } catch (e) { note(e.message, { err: true }); }
    finally { fileMetaBusy = false; render(true); }
  },
  async fmetaSave(_, btn) {
    const n = one(); if (!n || fileMetaBusy) return;
    const path = joinPath(S.fpath, n);
    const insp = btn?.closest?.('.finspector') || document;
    const fields = {};
    for (const inp of insp.querySelectorAll('.fmd-edit-input')) {
      fields[inp.dataset.field] = inp.value;
    }
    if (btn) btn.disabled = true;
    fileMetaBusy = true;
    try {
      const r = await post('/api/files/metadata/edit', { mount: S.fmount, path, fields });
      D.fileMeta = r.metadata; D.vers = null;
      insp.querySelectorAll('[data-dirty]').forEach(x => { delete x.dataset.dirty; });
      note('Embedded metadata saved (previous version kept)' + cdnNote(r.cdn));
      pollFiles(true);
    } catch (e) { note(e.message, { err: true }); }
    finally { fileMetaBusy = false; render(true); }
  },
  async fmetaStripLoc(_, btn) {
    const n = one(); if (!n || fileMetaBusy) return;
    const path = joinPath(S.fpath, n);
    if (btn) btn.disabled = true;
    fileMetaBusy = true;
    try {
      const r = await post('/api/files/metadata/edit', { mount: S.fmount, path, strip_location: true });
      D.fileMeta = r.metadata; D.vers = null;
      note('Location metadata stripped from file' + cdnNote(r.cdn));
      pollFiles(true);
    } catch (e) { note(e.message, { err: true }); }
    finally { fileMetaBusy = false; render(true); }
  },
  async fmetaScrubAll(_, btn) {
    const n = one(); if (!n || fileMetaBusy) return;
    const path = joinPath(S.fpath, n);
    const ok = await ask({ kicker: 'Scrub file metadata', title: `Remove all embedded metadata from ${n}?`, ok: 'Scrub metadata', text: 'The previous copy will be preserved in Versions.' });
    if (!ok) return;
    if (btn) btn.disabled = true;
    fileMetaBusy = true;
    try {
      const r = await post('/api/files/metadata/edit', { mount: S.fmount, path, strip_all: true });
      D.fileMeta = r.metadata; D.vers = null;
      note('All embedded metadata scrubbed' + cdnNote(r.cdn));
      pollFiles(true);
    } catch (e) { note(e.message, { err: true }); }
    finally { fileMetaBusy = false; render(true); }
  },
});
const baseSort = ACT.sort;
ACT.sort = (arg, el, e) => {
  const [key, s] = arg.split(':');
  if (key !== 'files') return baseSort(arg, el, e);
  S.sortDir.files = S.sort.files === s ? -(S.sortDir.files || 1) : (s === 'name' ? 1 : -1);
  S.sort.files = s;
  S.fOffset = 0; store.set('fOffset', 0); persist(); D.files = null; render(true); pollFiles(true);
};
function download(url) { const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }

MENUS.fitem = (name) => {
  if (!S.fsel.has(name)) { S.fsel = new Set([name]); S.fanchor = name; render(true); }
  const d = dirByName(name), f = fileByName(name), path = joinPath(S.fpath, name), multi = S.fsel.size > 1;
  const canShare = fcan('files.share', path);

  const items = d ? [
    item('Open folder', '↵', () => ACT.fgo(path)),
    canShare ? item('Share folder…', '', () => ACT.fshare()) : null,
    fcan('files.analyze', '/') && fullDriveZone() ? item('Analyze this folder', '', () => { S.anMount = S.fmount; S.anPath = path; go('analyze'); }) : null
  ].filter(Boolean) : [
    item('Preview / open', '↵', () => ACT.fopen(name)),
    item('Open public URL', '↗', () => ACT.fopenurl(f.url)),
    item('Copy public link', '', () => copy(f.url, 'link')),
    canShare ? item('Share…', '', () => ACT.fshare()) : null,
    (f.text && fcan('files.edit', path)) ? item('Edit text', '', () => openEditor(S.fmount, path)) : null,
    hasCap('analytics.visitors') ? item('Show requests for this file', '', () => ACT.filterPath(encodeURI(path))) : null
  ].filter(Boolean);

  const extra = [];
  if (fcan('files.download', path)) extra.push(item('Download' + (multi || d ? ' as ZIP' : ''), '', () => ACT.fdownload(), { sep: true }));
  if (fcan('files.move', path)) extra.push(item('Cut', 'Ctrl X', () => ACT.fclip('cut')));
  extra.push(item('Copy', 'Ctrl C', () => ACT.fclip('copy')));
  if (fcan('files.move', path) || fcan('files.copy', path)) extra.push(item('Move / copy to…', '', () => ACT.fmoveto()));
  if (fcan('files.rename', path)) extra.push(item('Rename…', 'F2', () => ACT.frename()));
  if (fcan('files.delete', path)) extra.push(item(multi ? `Move ${S.fsel.size} items to trash` : 'Move to trash', 'Del', () => ACT.fdelete(), { sep: true, danger: true }));

  return { kicker: d ? 'Folder' : 'File · ' + (f ? fmt.bytes(f.size) : ''), title: multi ? S.fsel.size + ' selected' : name, items: items.concat(extra) };
};
MENUS.fpath = (path) => ({ kicker: 'Search result', title: path, items: [item('Reveal in folder', '', () => ACT.freveal(path)), item('Open', '', () => window.open(rawUrl(S.fmount, path), '_blank', 'noopener'))] });

function fileKeys(e) {
  if (S.view !== 'files' || S.ftab !== 'files' || S.editor || S.picker) return false;
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (e.key === 'Delete' && S.fsel.size) { e.preventDefault(); ACT.fdelete(); return true; }
  if (e.key === 'F2' && S.fsel.size === 1) { e.preventDefault(); ACT.frename(); return true; }
  if (e.key === 'Backspace') { e.preventDefault(); ACT.fup(); return true; }
  if (e.key === 'Enter' && S.fsel.size === 1) { e.preventDefault(); ACT.fopen([...S.fsel][0]); return true; }
  if (e.key === ' ' && S.fsel.size === 1) { e.preventDefault(); ACT.fpreview(); return true; }
  if (ctrl && k === 'a') { e.preventDefault(); S.fsel = new Set(sortedEntries().dirs.map((d) => d.name).concat(sortedEntries().files.map((f) => f.name))); render(true); return true; }
  if (ctrl && k === 'c' && S.fsel.size) { e.preventDefault(); ACT.fclip('copy'); return true; }
  if (ctrl && k === 'x' && S.fsel.size) { e.preventDefault(); ACT.fclip('cut'); return true; }
  if (ctrl && k === 'v' && S.clip) {
    const pending = {};
    S.clipPastePending = pending;
    setTimeout(() => { if (S.clipPastePending === pending) { S.clipPastePending = null; ACT.fpaste(); } }, 0);
    return false; // let the paste event give OS files/images priority over Theriac's clipboard
  }
  return false;
}

/* internal drag & drop: rows onto folders = move (Ctrl = copy) */
const STRATA_DND = 'application/x-strata-items';
document.addEventListener('dragstart', (e) => {
  const r = e.target.closest && e.target.closest('[data-drag]');
  if (!r || S.view !== 'files') return;
  const name = r.dataset.drag;
  if (!S.fsel.has(name)) S.fsel = new Set([name]);
  e.dataTransfer.setData(STRATA_DND, JSON.stringify({ mount: S.fmount, paths: selectedPaths() }));
  e.dataTransfer.effectAllowed = 'copyMove';
});
document.addEventListener('dragover', (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes(STRATA_DND)) return;
  const t = e.target.closest('[data-dropdir]');
  document.querySelectorAll('.dropping').forEach((x) => x !== t && x.classList.remove('dropping'));
  if (!t) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move';
  t.classList.add('dropping');
});
document.addEventListener('drop', async (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes(STRATA_DND)) return;
  const t = e.target.closest('[data-dropdir]');
  document.querySelectorAll('.dropping').forEach((x) => x.classList.remove('dropping'));
  if (!t) return;
  e.preventDefault();
  const d = JSON.parse(e.dataTransfer.getData(STRATA_DND) || '{}');
  const dest = t.dataset.dropdir;
  if (!d.paths || d.paths.some((p) => dest === p || dest.startsWith(p + '/'))) return note('Can’t move a folder into itself');
  if (d.paths.every((p) => parentOf(p) === dest)) return;
  try { const r = await post(e.ctrlKey ? '/api/files/copy' : '/api/files/move', { mount: d.mount, paths: d.paths, dest_mount: S.fmount, dest }); d.paths.forEach((p) => invalidateFolderTree(p, d.mount)); invalidateFolderTree(dest); S.fsel = new Set(); note((e.ctrlKey ? 'Copied ' : 'Moved ') + d.paths.length + ' item(s) to ' + dest + (r.job ? ' (in the background)' : '')); pollFiles(true); } catch (err) { note(err); }
});

/* ---- link preview: what Discord, Slack, Telegram... show for a shared link, and this file's or folder's own
   settings (a "preview" rule naming exactly this path; wider rules live in Serving › Access rules) */
const LP_KINDS = [['', 'Automatic'], ['text', 'Code and text'], ['archive', 'Archive'], ['pdf', 'PDF'], ['audio', 'Audio'],
  ['warning', 'Caution'], ['file', 'Other file']];
const lpKey = (path) => S.fmount + '|' + path;
async function loadLinkPreview(path) {
  const k = lpKey(path);
  D.lp = { key: k, path, loading: true };
  try {
    const meta = await get('/api/files/preview?' + new URLSearchParams({ mount: S.fmount, path, meta: 1 }));
    if (D.lp?.key !== k) return;
    D.lp = { key: k, path, meta, draft: Object.assign({}, meta.rule?.params || {}), nonce: Date.now(), dirty: false };
  } catch (e) { if (D.lp?.key === k) D.lp = { key: k, path, error: e.message }; }
  render(true);
}
function lpImageUrl(L) {
  const p = { mount: S.fmount, path: L.path, n: L.nonce };
  if (L.dirty) {  // unsaved: the draft stands in for this path's own rule
    p.draft = JSON.stringify(L.draft);
    if (L.meta.rule) p.skip = L.meta.rule.id;
  }
  return '/api/files/preview?' + new URLSearchParams(p);
}
function linkPreviewPanel(path, isDir) {
  const L = D.lp && D.lp.key === lpKey(path) ? D.lp : null;
  if (!L) { loadLinkPreview(path); return loading('Building link preview card', { source: 'sharing meta & rules', detail: 'Resolving OpenGraph title, description and image overrides' }); }
  if (L.loading) return loading('Building link preview card', { source: 'sharing meta & rules', detail: 'Resolving OpenGraph title, description and image overrides' });
  if (L.error) return `<div class="empty hot">${esc(L.error)}</div>`;
  const M = L.meta, dr = L.draft;
  if (M.native) return '<div class="small dim lp-note">Discord, Slack and the others show pictures, videos and web pages themselves, so Theriac adds no card.</div>';
  if (M.folder_without_gallery) return '<div class="small dim lp-note">Folders get a link preview only inside a Gallery rule. Everywhere else the folder URL is a 404.</div>';
  const off = dr.off === true || (dr.off == null && M.settings.off === true && !M.rule);
  const title = dr.title || M.title, desc = dr.description || M.description;
  const mock = off ? '<div class="lp-off">No preview: the link shows as plain text.</div>'
    : `<div class="lp-mock" style="--lp:${esc(/^#[0-9a-f]{6}$/i.test(dr.color || '') ? dr.color : M.color || '#5865f2')}">
      <div class="cap lp-site">${esc(M.host)}</div><div class="h800 lp-title">${esc(title)}</div>${desc ? `<div class="lp-desc">${esc(desc)}</div>` : ''}
      ${dr.image ? `<div class="lp-imgnote small">Image: ${esc(dr.image)}</div>` : `<img class="lp-img" alt="Preview card" src="${esc(lpImageUrl(L))}">`}</div>`;
  if (!meCan('serving.rules')) return mock;
  return `${mock}
    <div class="form lp-form">
      <label class="dlg-check wide"><input type="checkbox" id="lp_on" ${off ? '' : 'checked'}> Show a link preview</label>
      <label class="wide">Title<input id="lp_title" class="input" value="${esc(dr.title || '')}" placeholder="${esc(M.title || '')}"></label>
      <label class="wide">Description<textarea id="lp_desc" class="input" rows="2" placeholder="${esc(M.description || '')}">${esc(dr.description || '')}</textarea></label>
      <label>Colour<input id="lp_color" class="input" value="${esc(dr.color || '')}" placeholder="${esc(M.color || '#5865f2')}"></label>
      ${isDir ? '' : `<label>Card type<select id="lp_kind" class="input">${LP_KINDS.map(([v, l]) => `<option value="${v}" ${(dr.kind || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
      <label class="wide">Image instead of the card<input id="lp_image" class="input" value="${esc(dr.image || '')}" placeholder="https://… or /path/on/this/site.png"></label>
    </div>
    <div class="act-row lp-acts"><button class="btn btn-secondary" data-act="lpUpdate">Update preview</button><button class="btn btn-primary" data-act="lpSave" data-arg="${isDir ? 1 : 0}">Save</button>${M.rule ? '<button class="btn btn-secondary" data-act="lpReset">Back to automatic</button>' : ''}</div>
    <div class="small dim lp-note">Saved as a Link preview rule for this ${isDir ? 'folder' : 'file'}. Title, description and image apply here only; rules under Serving › Access rules can set colour, card type or switch previews off for whole folders and drives.</div>`;
}
Object.assign(ACT, {
  lpUpdate() { if (!D.lp?.draft) return; D.lp.dirty = true; D.lp.nonce = Date.now(); render(true); },
  async lpSave(isDir) {
    const L = D.lp; if (!L?.meta) return;
    const dr = L.draft, params = {};
    for (const k of ['title', 'description', 'color', 'image', 'kind']) if ((dr[k] || '').trim()) params[k] = dr[k].trim();
    if (dr.off === true) params.off = true;
    else if (L.meta.settings.off === true && !L.meta.rule) params.off = false;  // switch it back on under a folder that has it off
    const name = L.path.split('/').filter(Boolean).pop() || L.path;
    try {
      if (!Object.keys(params).length) { if (L.meta.rule) await post('/api/serving/rule/delete', { id: L.meta.rule.id }); }
      else await post('/api/serving/rule', { id: L.meta.rule?.id, name: 'Link preview: ' + name, mount: S.fmount, action: 'preview',
        patterns: [+isDir ? L.meta.url_path.replace(/\/$/, '') : L.meta.url_path], params });
      note('Link preview saved. Discord and the others refresh their copy within a few hours.');
      loadLinkPreview(L.path);
    } catch (e) { note(e); }
  },
  async lpReset() {
    const L = D.lp; if (!L?.meta?.rule) return;
    try { await post('/api/serving/rule/delete', { id: L.meta.rule.id }); note('Back to the automatic link preview'); loadLinkPreview(L.path); } catch (e) { note(e); }
  },
});
document.addEventListener('change', (e) => {
  if (!D.lp?.draft) return;
  if (e.target.id === 'lp_on') { D.lp.draft.off = e.target.checked ? undefined : true; render(true); }
  if (e.target.id === 'lp_kind') { D.lp.draft.kind = e.target.value; D.lp.dirty = true; D.lp.nonce = Date.now(); render(true); }
});
let searchT;
document.addEventListener('input', (e) => {
  if (e.target.id === 'fsearch') {
    S.fq = e.target.value.trim(); S.fOffset = 0; store.set('fOffset', 0); S.fsel = new Set();
    clearTimeout(searchT);
    if (S.fq.length < 2) { D.fsearch = null; render(true); return; }
    searchT = setTimeout(async () => {
      try { D.fsearch = await get(`/api/files/search?mount=${S.fmount}&q=${enc(S.fq)}&within=${enc(S.fpath)}`); render(true); } catch (err) { note(err); }
    }, 280);
  } else if (e.target.id === 'updest') {
    S.upPath = '/' + e.target.value.replace(/^\/+/, ''); save();
  } else if (/^lp_(title|desc|color|image)$/.test(e.target.id) && D.lp?.draft) {
    D.lp.draft[{ lp_title: 'title', lp_desc: 'description', lp_color: 'color', lp_image: 'image' }[e.target.id]] = e.target.value;
  } else if (e.target.id === 'edtext' && S.editor) {
    S.editor.text = e.target.value;
    const d = $('#eddirty'); if (d) d.textContent = S.editor.text !== S.editor.orig ? '● unsaved' : 'saved';
  }
});
document.addEventListener('keydown', (e) => {
  if (e.target && e.target.id === 'pickSearch' && e.key === 'Enter') {
    e.preventDefault(); ACT.pickApplySearch();
  }
});

/* ---- folder picker (move to / upload destination) */

function pickFolder(o) {
  if (S.picker) S.picker.resolve(null); // replaced, so cancelled: nothing keeps waiting on it
  return new Promise((resolve) => {
    S.picker = { title: o.title, mount: o.mount, path: o.path || '/', dirs: null, total: 0, offset: 0, limit: 200,
      q: '', loadId: 0, resolve, allowCopy: o.allowCopy, copy: false };
    renderOverlay(); pickerLoad();
  });
}
async function pickerLoad() {
  const P = S.picker; if (!P) return;
  const loadId = ++P.loadId;
  P.dirs = null; P.error = ''; renderOverlay();
  try {
    const r = await get(`/api/files?mount=${P.mount}&path=${enc(P.path)}&cat=folder&q=${enc(P.q)}&sort=name&offset=${P.offset}&limit=${P.limit}`);
    if (S.picker === P && loadId === P.loadId) { P.dirs = r.dirs.map((d) => d.name); P.total = r.total || 0; P.offset = r.offset || 0; renderOverlay(); }
  } catch (e) { if (S.picker === P && loadId === P.loadId) { P.error = e.message; P.dirs = []; renderOverlay(); } }
}
OVERLAYS.push(() => {
  const P = S.picker; if (!P) return '';
  const parts = P.path.split('/').filter(Boolean);
  const last = Math.min(P.total, P.offset + P.limit);
  return `<div class="palbg" data-act="pickCancel"><div class="dlg picker" data-act="noop">
    <div class="body"><div class="cap">Choose a folder</div><h4>${esc(P.title)}</h4>
      <div class="tbar px-0 py-6 border-0">${served().map((m) => `<button class="pill ${m.mount === +P.mount ? 'on' : ''}" data-act="pickMount" data-arg="${m.mount}">${esc(m.name)}</button>`).join('')}</div>
      <div class="crumbs mx-0 my-6" data-pv="file"><button data-act="pickGo" data-arg="/">${esc(mountName(P.mount))}</button>${parts.map((p, i) => `<span class="dim">/</span><button data-act="pickGo" data-arg="${esc('/' + parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('')}</div>
      <div class="picker-search"><input id="pickSearch" class="input" value="${esc(P.q)}" placeholder="Find a folder here…" aria-label="Find a folder"><button class="pill on" data-act="pickApplySearch">Search</button>${P.q ? '<button class="pill" data-act="pickClearSearch">Clear</button>' : ''}</div>
      <div class="plist">${P.dirs == null ? `<div class="empty loading">${icon('loader-circle', 'sm spin')}Loading…</div>` : P.error ? `<div class="empty hot">${esc(P.error)}</div>` : P.dirs.map((d) => `<button data-act="pickGo" data-arg="${esc(joinPath(P.path, d))}"><span class="fico dir"></span>${esc(d)}</button>`).join('') || '<div class="empty">No matching folders here.</div>'}</div>
      <div class="picker-pages"><span class="small dim">${P.dirs == null || P.error ? '' : `${fmt.n(P.total ? P.offset + 1 : 0)}–${fmt.n(last)} of ${fmt.n(P.total)} folders`}</span><div class="grow"></div><button class="pill" data-act="pickPage" data-arg="-1" ${P.offset <= 0 ? 'disabled' : ''}>Previous</button><button class="pill" data-act="pickPage" data-arg="1" ${P.offset + P.limit >= P.total ? 'disabled' : ''}>Next</button></div>
      ${P.allowCopy ? `<label class="dlg-check"><input type="checkbox" id="pickcopy" data-change="pickCopy" ${P.copy ? 'checked' : ''}> Copy instead of move</label>` : ''}
    </div>
    <div class="acts"><button class="btn btn-primary" data-act="pickOk">Choose ${esc(mountName(P.mount))}:${esc(P.path)}</button><button class="btn btn-secondary" data-act="pickNew">New folder here</button>
      <div class="grow"></div><button class="btn btn-secondary" data-act="pickCancel">Cancel</button></div></div></div>`;
});
Object.assign(ACT, {
  pickMount(id) { S.picker.mount = +id; S.picker.path = '/'; S.picker.offset = 0; S.picker.q = ''; pickerLoad(); },
  pickGo(p) { S.picker.path = p; S.picker.offset = 0; S.picker.q = ''; pickerLoad(); },
  pickApplySearch() { const P = S.picker; if (!P) return; P.q = ($('#pickSearch')?.value || '').trim(); P.offset = 0; pickerLoad(); },
  pickClearSearch() { const P = S.picker; if (!P) return; P.q = ''; P.offset = 0; pickerLoad(); },
  pickPage(delta) {
    const P = S.picker; if (!P) return;
    const max = Math.max(0, Math.floor(Math.max(0, P.total - 1) / P.limit) * P.limit);
    P.offset = Math.max(0, Math.min(max, P.offset + Math.sign(+delta) * P.limit)); pickerLoad();
  },
  async pickNew() {
    const P = S.picker;
    if (!P) return;
    const name = await ask({ kicker: 'New folder', title: 'Create a folder in ' + (P.path || '/'), input: '', placeholder: 'Folder name', ok: 'Create' });
    if (!name || !name.trim()) return;
    try { const path = joinPath(P.path, name.trim()); await post('/api/files/mkdir', { mount: P.mount, path }); invalidateFolderTree(path, P.mount); P.path = path; pickerLoad(); } catch (e) { note(e); }
  },
  // the choice lives in the model: every pickerLoad() redraws the overlay, and pickOk() removes it before resolving
  pickCopy(v) { if (S.picker) S.picker.copy = !!v; },
  pickOk() { const P = S.picker; if (!P) return; S.picker = null; renderOverlay(); P.resolve({ mount: P.mount, path: P.path, copy: !!P.copy }); },
  pickCancel(_, el, e) { if (e && el && el.classList.contains('palbg') && e.target !== el) return; const P = S.picker; S.picker = null; renderOverlay(); if (P) P.resolve(null); },
});

/* ---- text editor (own DOM node so typing never gets re-rendered away) */

async function openEditor(mount, path) {
  try {
    const t = await get(`/api/files/text?mount=${mount}&path=${enc(path)}`);
    S.editor = { mount, path, text: t.text, orig: t.text, mtime: t.mtime, enc: t.encoding };
    let el = $('#editor');
    if (!el) { el = document.createElement('div'); el.id = 'editor'; document.body.appendChild(el); }
    el.innerHTML = `<div class="editor"><div class="edhead"><div style="min-width:0"><div class="cap red">${esc(mountName(mount))}</div><div class="h800 ell">${esc(path)}</div></div>
        <div class="grow"></div><span class="small dim" id="eddirty">saved</span>
        <button class="btn btn-primary" data-act="edSave">Save (Ctrl S)</button><button class="btn btn-secondary" data-act="edClose">Close</button></div>
      <textarea id="edtext" spellcheck="false" wrap="off"></textarea>
      <div class="edfoot small dim">${esc(t.encoding)} · ${esc(fmt.bytes(t.size))} · each save keeps the previous version</div></div>`;
    $('#edtext').value = t.text;
    $('#edtext').focus();
  } catch (e) { note(e); }
}
Object.assign(ACT, {
  async edSave() {
    const E = S.editor; if (!E) return;
    try {
      const r = await post('/api/files/text', { mount: E.mount, path: E.path, text: E.text, expect_mtime: E.mtime });
      E.orig = E.text; E.mtime = r.mtime;
      const d = $('#eddirty'); if (d) d.textContent = 'saved ' + fmt.time(Date.now() / 1000);
      note('Saved'); if (S.view === 'files') pollFiles(true);
    } catch (e) { note(e); }
  },
  async edClose() {
    const E = S.editor; if (!E) return;
    if (E.text !== E.orig && !await ask({ kicker: 'Editor', title: 'Discard unsaved changes?', danger: true, ok: 'Discard' })) return;
    S.editor = null; const el = $('#editor'); if (el) el.remove();
  },
});
document.addEventListener('keydown', (e) => {
  if (!S.editor) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); ACT.edSave(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); ACT.edClose(); }
  if (e.key === 'Tab' && e.target.id === 'edtext') {
    e.preventDefault();
    const t = e.target, s = t.selectionStart;
    t.setRangeText('\t', s, t.selectionEnd, 'end');
    S.editor.text = t.value;
  }
}, true);

/* ================================================================== Smart-Sorting */
/* Where uploads land by type, and rewriting a website's references when its files move apart.
   'home'    – a drive root (or the home itself / one of its type folders): <home>/<type>/…  (D.me.smartsort.home)
   'project' – any other folder while the Files toggle is on: html stays, <dir>/css, <dir>/js, <dir>/<assets>/<type>/
   Dropped folders are asked about: split by type (references rewritten to the files' new public CDN URLs) or kept. */

const SORT_EXT = {
  gif: 'gif',
  image: 'jpg jpeg jfif pjpeg png apng webp avif bmp ico cur tif tiff heic heif svg psd tga jxl',
  video: 'mp4 m4v webm mkv mov avi wmv flv ts m2ts mts m3u8 ogv 3gp',
  audio: 'mp3 flac wav ogg oga opus m4a aac wma mid midi alac amr wv ape',
  archive: 'zip 7z rar tar gz tgz bz2 xz zst lz4 mrpack jar apk iso',
  html: 'html htm xhtml shtml',
  css: 'css scss sass less',
  js: 'js mjs cjs jsx ts tsx map wasm',
  data: 'json jsonc xml webmanifest yml yaml toml csv tsv',
  font: 'woff woff2 ttf otf eot',
  document: 'pdf doc docx xls xlsx ppt pptx odt ods odp epub rtf',
  '3d': 'blend blend1 fbx obj mtl glb gltf stl ply 3ds dae usd usdz',
  text: 'txt md log srt vtt ass ini cfg conf',
};
const EXT_CAT = {};
Object.entries(SORT_EXT).forEach(([cat, exts]) => exts.split(' ').forEach((x) => { EXT_CAT[x] = cat; }));
const REWRITE_EXT = new Set(['html', 'htm', 'xhtml', 'shtml', 'css', 'js', 'mjs', 'cjs', 'json', 'webmanifest', 'svg', 'xml']);
const MARKUP_EXT = new Set(['html', 'htm', 'xhtml', 'shtml', 'svg', 'xml']);
// folder names that only say "what kind of file" - dropped when a site is split, since the type folder replaces them
const TYPE_DIRS = new Set(['assets', 'asset', 'static', 'img', 'imgs', 'image', 'images', 'pics', 'css', 'style', 'styles',
  'stylesheets', 'js', 'script', 'scripts', 'font', 'fonts', 'media', 'video', 'videos', 'audio', 'sound', 'sounds',
  'gif', 'gifs', 'data', 'json', 'res', 'resources']);
S.smartSort = store.get('smartSort', true);
const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
const sortCat = (name) => (Object.hasOwn(EXT_CAT, extOf(name)) && EXT_CAT[extOf(name)]) || 'other';
const smartCfg = () => (D.me && D.me.smartsort) || { folders: {}, assets: 'assets', root_to_home: true, home: null };
const typeFolder = (cat) => (smartCfg().folders || {})[cat] || cat;

function smartMode(mount, dir) {
  const ss = smartCfg(), h = ss.home;
  if (h && +h.mount === +mount) {
    const typeDirs = Object.keys(SORT_EXT).concat('other').map((c) => joinPath(h.path, typeFolder(c)));
    if ((dir === '/' && ss.root_to_home) || (S.smartSort && (dir === h.path || typeDirs.includes(dir)))) return { mode: 'home', base: h.path };
  }
  return S.smartSort && dir !== '/' ? { mode: 'project', base: dir } : { mode: 'plain', base: dir };
}
function typeDir(mode, cat) {
  if (mode === 'home') return typeFolder(cat);
  if (cat === 'html') return '';
  if (cat === 'css' || cat === 'js' || cat === 'data') return typeFolder(cat);
  return (smartCfg().assets || 'assets') + '/' + typeFolder(cat);
}
function uniqueDest(dest, used) {
  let d = dest, i = 0;
  const dot = dest.lastIndexOf('.') > dest.lastIndexOf('/') ? dest.lastIndexOf('.') : dest.length;
  while (used.has(d.toLowerCase())) d = dest.slice(0, dot) + ` (${++i})` + dest.slice(dot);
  used.add(d.toLowerCase());
  return d;
}
// [{file, rel}] -> [{file, rel, dest, cat}]. split=false keeps dropped folders as they are (below base).
function sortPlan(list, mode, base, split) {
  const used = new Set();
  return list.map((it) => {
    const segs = it.rel.split('/').filter(Boolean), name = segs.pop(), cat = sortCat(name);
    let dest;
    if (segs.length && !split) dest = joinPath(base, segs.concat(name).join('/'));
    else {
      const group = segs.length && mode === 'home' ? [segs[0]] : []; // home: <type>/<site>/…, project: the site is the folder
      const inner = segs.slice(1).filter((s) => !TYPE_DIRS.has(s.toLowerCase()));
      dest = '/' + [base.replace(/^\/+|\/+$/g, ''), typeDir(mode, cat), ...group, ...inner, name].filter(Boolean).join('/');
    }
    return Object.assign({}, it, { dest: uniqueDest(dest, used), cat });
  });
}

function posixResolve(dir, ref) {
  const out = [];
  for (const s of (dir ? dir + '/' : '').concat(ref).split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop(); else out.push(s);
  }
  return out.join('/');
}
const encPath = (p) => p.split('/').map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');
// Replace every reference in the batch's HTML/CSS/JS/JSON/SVG that points at another file of the batch with that
// file's public CDN URL - so the pieces keep finding each other after being sorted into different folders.
async function rewriteBatch(items, mount) {
  const base = ((served().find((m) => m.mount === +mount) || {}).base_url || '').replace(/\/+$/, '');
  if (!base) return { files: 0, refs: 0 };
  const byRel = new Map(), byLower = new Map();
  for (const it of items) {
    const k = it.rel.split('/').filter(Boolean).join('/'), url = base + encPath(it.dest);
    byRel.set(k, url); byLower.set(k.toLowerCase(), url);
  }
  let files = 0, refs = 0;
  for (const it of items) {
    const ext = extOf(it.file.name);
    if (!REWRITE_EXT.has(ext) || it.file.size > 4 * MiB) continue;
    const segs = it.rel.split('/').filter(Boolean); segs.pop();
    const dir = segs.join('/'), root = segs[0] || '';
    let n = 0;
    const map = (raw) => {
      const ref = raw.trim(), m = /^([^?#]*)([?#].*)?$/.exec(ref);
      if (!m || !m[1] || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) || ref.length > 400) return null;
      let p = m[1];
      try { p = decodeURIComponent(p); } catch { /* keep the raw form */ }
      // relative to the referring file, then (JS fetches, root-absolute /paths) relative to the dropped folder
      const tries = p.startsWith('/') ? [posixResolve(root, p.slice(1))] : [posixResolve(dir, p), posixResolve(root, p)];
      for (const k of tries) {
        const hit = byRel.get(k) || byLower.get(k.toLowerCase());
        if (hit) { n++; return hit + (m[2] || ''); }
      }
      return null;
    };
    const orig = await it.file.text();
    let text = orig;
    const inner = (whole, pre, ref, post) => { const r = map(ref); return r ? pre + r + post : whole; };
    const css = (t) => t.replace(/(url\(\s*['"]?)([^'")\s]+)(['"]?\s*\))/gi, inner).replace(/(@import\s+['"])([^'"]+)(['"])/gi, inner);
    if (MARKUP_EXT.has(ext)) {
      text = text.replace(/(\s(?:src|href|poster|data-src|data-href|action|data|xlink:href|content)\s*=\s*)(["'])([^"']*)\2/gi,
        (whole, pre, q, v) => { const r = map(v); return r ? pre + q + r + q : whole; });
      text = text.replace(/(\s(?:srcset|data-srcset)\s*=\s*)(["'])([^"']*)\2/gi, (whole, pre, q, v) =>
        pre + q + v.split(',').map((c) => { const m = /^(\s*)(\S+)(.*)$/.exec(c); const r = m && map(m[2]); return r ? m[1] + r + m[3] : c; }).join(',') + q);
      text = css(text);
    } else if (ext === 'css') text = css(text);
    // quoted strings: inline scripts, JS modules / fetches, JSON and web manifests (only strings naming a batch file)
    if (ext !== 'css') text = text.replace(/(["'`])([^"'`\s<>{}()]{1,400}?)(\1)/g, inner);
    if (text !== orig) {
      it.file = new File([text], it.file.name, { type: it.file.type || 'text/plain', lastModified: it.file.lastModified });
      files++; refs += n;
    }
  }
  return { files, refs };
}
function planSummary(items) {
  const dirs = [...new Set(items.map((it) => parentOf(it.dest)))];
  return dirs.slice(0, 4).join(', ') + (dirs.length > 4 ? ` +${dirs.length - 4} more` : '');
}

/* ================================================================== uploader */

let inflight = 0;
function onDropFiles(list, dir) {
  if (!list.length) return;
  if (S.resumeFor) {
    const s = S.resumeFor; S.resumeFor = null;
    const f = list.length === 1 ? list[0].file : null;
    if (f && f.size === s.size && f.name === s.path.split('/').pop())
      return queueUploads([{ file: f, rel: s.path.split('/').pop() }], s.mount, parentOf(s.path), s.policy === 'ask' ? 'replace' : s.policy);
    note('That file doesn’t match the interrupted upload, so it uploads as a new file.');
  }
  let mount, base;
  if (S.view === 'files' && S.ftab === 'files') { mount = S.fmount; base = dir || S.fpath; }
  else { mount = S.upMount; base = dir || S.upPath; }
  smartQueue(list, mount, base).catch((e) => note('Smart-Sorting failed: ' + e.message, { err: true }));
}
async function smartQueue(list, mount, dir) {
  if (!D.me) await loadMe();
  const sm = smartMode(mount, dir);
  if (sm.mode === 'plain') return queueUploads(list, mount, dir, S.upPolicy);
  const folders = [...new Set(list.filter((x) => x.rel.includes('/')).map((x) => x.rel.split('/')[0]))];
  let split = true;
  if (folders.length) {
    const site = list.some((x) => x.rel.includes('/') && sortCat(x.rel) === 'html');
    const preview = sortPlan(list, sm.mode, sm.base, true);
    const r = await ask({ kicker: 'Smart-Sorting', title: `Split ${folders.length === 1 ? folders[0] : folders.length + ' folders'} into type folders?`,
      text: `${site ? 'This looks like a website. ' : ''}Split puts the files into ${planSummary(preview)} and rewrites the links between them. ` +
        `Keep uploads them unchanged to ${mountName(mount)}:${joinPath(sm.base, folders[0])}${folders.length > 1 ? ' (and the others beside it)' : ''}.`,
      ok: 'Split & rewrite', alt: 'Keep structure' });
    if (!r) return;
    split = r !== 'alt';
  }
  const items = sortPlan(list, sm.mode, sm.base, split);
  const rw = split && items.length > 1 ? await rewriteBatch(items, mount) : { files: 0, refs: 0 };
  queueItems(items, mount, S.upPolicy, `Smart-Sorting: ${items.length} file(s) → ${mountName(mount)}:${planSummary(items)}` +
    (rw.refs ? ` · rewrote ${rw.refs} link(s) in ${rw.files} file(s)` : ''));
}
function dropLabel() {
  const [mount, dir] = S.view === 'files' && S.ftab === 'files' ? [S.fmount, S.fpath] : [S.upMount, S.upPath];
  const sm = smartMode(mount, dir);
  return mountName(mount) + ':' + (sm.mode === 'home' ? sm.base + ' (sorted by type)' : dir + (sm.mode === 'project' ? ' (Smart-Sorting)' : ''));
}
function queueUploads(list, mount, dir, policy) {
  queueItems(list.map((x) => ({ file: x.file, dest: joinPath(dir, x.rel) })), mount, policy, `Queued ${list.length} file(s) for ${mountName(mount)}:${dir}`);
}
function queueItems(items, mount, policy, msg) {
  if (!D.me) loadMe();
  for (const { file, dest } of items) {
    U.push({ id: ++uploadSeq, file, mount: +mount, dest, size: file.size, sent: 0, status: 'queued', policy: policy || 'ask',
      err: '', tries: {}, pending: [], xhrs: {}, prog: {}, sess: null, t0: 0, done: 0 });
  }
  note(msg);
  if (S.view !== 'files' && S.view !== 'upload') go('upload');
  upPump();
}
function upPump() {
  const P = UPCFG.parallel;
  for (const u of U) {
    if (inflight >= P) break;
    if (u.status !== 'uploading' || u.paused || !u.sess) continue;
    while (inflight < P && u.pending.length) sendChunk(u, u.pending.shift());
  }
  for (const u of U) {
    if (inflight >= P) break;
    if (u.status === 'queued') startUpload(u);
  }
  liveSoon();
}
const TRANSIENT = new Set([0, 408, 422, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const UPLOAD_IDLE_MS = 90000;
function backoff(n) { return Math.min(30000, 1000 * 2 ** n); }
async function startUpload(u) {
  u.status = 'uploading'; u.t0 = u.t0 || Date.now(); u.err = '';
  if (u.size <= UPCFG.chunk) return singlePut(u);
  u.initializing = true;
  inflight++;
  try {
    const s = await post('/api/upload/init', { mount: u.mount, path: u.dest, size: u.size, mtime: u.file.lastModified, name: u.file.name, policy: u.policy, chunk_mb: UPCFG.chunk / MiB },
      { signal: AbortSignal.timeout(UPLOAD_IDLE_MS) });
    if (u.status === 'cancelled' || u.status === 'skipped') {
      if (s.id) await post(`/api/upload/${s.id}/abort`, {}).catch(() => {});
      return;
    }
    if (s.skipped) { u.status = 'skipped'; return; }
    u.sess = s; u.dest = s.path; u.chunk = s.chunk;
    const got = new Set(s.received);
    u.pending = [];
    for (let i = 0; i < s.chunks; i++) if (!got.has(i)) u.pending.push(i);
    u.done = got.size;
    u.sent = [...got].reduce((a, i) => a + Math.min(s.chunk, u.size - i * s.chunk), 0);
    if (s.resumed && got.size) note(`Resuming ${u.file.name} at ${fmt.pct(share(u.sent, u.size))}`);
    if (!u.pending.length) finishUpload(u);
  } catch (e) {
    if (u.status === 'cancelled' || u.status === 'skipped') return;
    if (e.message === 'exists') u.status = 'exists';
    else if (/login/.test(e.message)) return;
    else { u.status = 'error'; u.err = e.name === 'TimeoutError' ? 'Upload preparation timed out. Retry to resume.' : e.message; }
  } finally { u.initializing = false; inflight--; upPump(); }
}
function xhrPut(url, body, onprog, done) {
  const x = new XMLHttpRequest();
  x.open('PUT', url);
  x.setRequestHeader('X-Strata', '1');
  x.setRequestHeader('Content-Type', 'application/octet-stream');
  let timer, sent = 0, settled = false;
  const finish = (st, data) => { if (!settled) { settled = true; clearTimeout(timer); done(st, data); } };
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      x.onabort = null;
      x.abort();
      finish(408, { error: 'no upload progress' });
    }, UPLOAD_IDLE_MS);
  };
  x.upload.onprogress = (e) => { if (e.loaded > sent) { sent = e.loaded; watch(); onprog(sent); } };
  x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText || '{}'); } catch { /* not json */ } finish(x.status, j); };
  x.onerror = () => finish(0, { error: 'network error' });
  x.onabort = () => finish(-1, { error: 'aborted' });
  watch();
  try { x.send(body); } catch (e) { queueMicrotask(() => finish(0, { error: e.message })); }
  return x;
}
function sendChunk(u, i) {
  inflight++;
  const session = u.sess;
  const start = i * u.chunk, end = Math.min(u.size, start + u.chunk);
  u.xhrs[i] = xhrPut(`/api/upload/${u.sess.id}/${i}`, u.file.slice(start, end), (n) => { u.prog[i] = n; liveSoon(); }, (st, j) => {
    inflight--;
    if (u.sess !== session) { upPump(); return; }
    delete u.xhrs[i]; delete u.prog[i];
    if (u.status === 'cancelled' || u.status === 'skipped') { upPump(); return; }
    if (st === 200) { u.done++; u.sent += end - start; if (u.done === u.sess.chunks) finishUpload(u); }
    else if (st === 401) { location.href = '/login'; return; }
    else if (st === -1) { if (u.status === 'uploading' || u.paused) u.pending.unshift(i); }
    else if (st === 404) { u.sess = null; u.status = 'queued'; u.sent = 0; u.done = 0; Object.values(u.xhrs).forEach((x) => x.abort()); }
    else if (TRANSIENT.has(st) && (u.tries[i] = (u.tries[i] || 0) + 1) <= 6) {
      u.err = `Chunk ${i + 1} failed (${j.error || 'HTTP ' + st}). Retrying…`;
      setTimeout(() => { if (u.status === 'uploading' && u.sess === session) { u.pending.unshift(i); upPump(); } }, backoff(u.tries[i]));
    } else { u.status = 'error'; u.err = j.error || 'HTTP ' + st; Object.values(u.xhrs).forEach((x) => x.abort()); }
    upPump();
  });
}
function singlePut(u) {
  inflight++;
  u.sent = 0;
  u.xhrs.single = xhrPut(`/api/files/upload?mount=${u.mount}&path=${enc(u.dest)}&policy=${u.policy}`, u.file, (n) => { u.prog.single = n; liveSoon(); }, (st, j) => {
    inflight--; delete u.xhrs.single; delete u.prog.single;
    if (u.status === 'cancelled' || u.status === 'skipped') { upPump(); return; }
    if (st === 200) { u.sent = u.size; uploadDone(u, j); }
    else if (st === 401) { location.href = '/login'; return; }
    else if (st === -1) { if (!u.paused) u.status = 'cancelled'; }
    else if (st === 409 && j.error === 'exists') u.status = 'exists';
    else if (TRANSIENT.has(st) && (u.tries.single = (u.tries.single || 0) + 1) <= 5) {
      u.err = 'Upload failed (' + (j.error || 'HTTP ' + st) + '). Retrying…'; u.status = 'queued-retry';
      setTimeout(() => { if (u.status === 'queued-retry') { u.status = 'queued'; upPump(); } }, backoff(u.tries.single));
    } else { u.status = 'error'; u.err = j.error || 'HTTP ' + st; }
    upPump();
  });
}
async function finishUpload(u) {
  inflight++;
  u.status = 'finishing';
  try { const r = await post(`/api/upload/${u.sess.id}/complete`, {}); if (u.status === 'finishing') uploadDone(u, r); }
  catch (e) { if (u.status === 'finishing') { u.status = 'error'; u.err = e.message; } }
  finally { inflight--; upPump(); }
}
let refreshT;
function uploadDone(u, r) {
  u.status = r && r.skipped ? 'skipped' : 'done'; u.url = r && r.url; u.dest = (r && r.path) || u.dest; u.finished = Date.now();
  if (u.status === 'done') invalidateFolderTree(u.dest, u.mount);
  u.file = null; // let the browser drop the File reference
  clearTimeout(refreshT);
  refreshT = setTimeout(() => { if (S.view === 'files') pollFiles(true); if (S.view === 'upload') loadUploadsSrv(); }, 500);
}
function sentOf(u) { return u.sent + Object.values(u.prog).reduce((a, b) => a + b, 0); }
const speed = { t: 0, b: 0, v: 0 };
let liveT = 0;
function liveSoon() {
  if (liveT) return;
  liveT = setTimeout(() => { liveT = 0; renderUploadsLive(); }, 250);
}
function renderUploadsLive() {
  const total = U.reduce((a, u) => a + sentOf(u), 0);
  const now = Date.now();
  if (speed.t) { const dt = (now - speed.t) / 1000; if (dt > 0.2) { speed.v = speed.v * 0.6 + Math.max(0, (total - speed.b) / dt) * 0.4; speed.t = now; speed.b = total; } }
  else { speed.t = now; speed.b = total; }
  const q = $('#upqueue'); if (q) q.innerHTML = queueRows();
  const t = $('#uptotals'); if (t) t.innerHTML = totalsLine();
  const m = $('#fupmini'); if (m) m.innerHTML = miniQueue();
  renderNav();
}
function statusText(u) {
  const p = share(sentOf(u), u.size || 1);
  return { queued: 'queued', 'queued-retry': 'waiting to retry', uploading: u.initializing ? 'preparing' : u.paused ? 'paused ' + fmt.pct(p) : fmt.pct(p), finishing: 'finishing', done: 'done', skipped: 'skipped (exists)',
    error: 'failed', exists: 'already exists', cancelled: 'cancelled', deleted: 'moved to trash' }[u.status] || u.status;
}
function rowActions(u) {
  if (u.status === 'exists') return `<button class="link" data-act="upPolicy" data-arg="${u.id}|replace">replace</button> · <button class="link" data-act="upPolicy" data-arg="${u.id}|rename">keep both</button> · <button class="link" data-act="upSkip" data-arg="${u.id}">skip</button>`;
  if (u.status === 'error') return u.file ? `<button class="link" data-act="upRetry" data-arg="${u.id}">retry</button> · <button class="link" data-act="upCancel" data-arg="${u.id}">remove</button>` : '';
  if (u.status === 'uploading' || u.status === 'queued' || u.status === 'queued-retry') return (u.sess && !u.paused ? `<button class="link" data-act="upPause" data-arg="${u.id}">pause</button> · ` : u.paused ? `<button class="link" data-act="upResume" data-arg="${u.id}">resume</button> · ` : '') + `<button class="link" data-act="upCancel" data-arg="${u.id}">cancel</button>`;
  if (u.status === 'done') {
    const L = (act, label, cls = '') => `<button class="link${cls}" data-act="${act}" data-arg="${u.id}">${label}</button>`;
    return [u.url ? `<button class="link" data-act="fcopy" data-arg="${esc(u.url)}">copy link</button>` : '',
      fcan('files.rename', u.dest, u.mount) ? L('upRenameDone', 'rename') : '',
      fcan('files.move', u.dest, u.mount) ? L('upMoveDone', 'move') : '',
      fcan('files.delete', u.dest, u.mount) ? L('upDeleteDone', 'delete', ' del') : ''].filter(Boolean).join(' · ');
  }
  return '';
}
function queueRows() {
  if (!U.length) return '<div class="empty">Nothing queued. Drop files or folders anywhere on this page.</div>';
  return U.slice().reverse().slice(0, 300).map((u) => {
    const p = share(sentOf(u), u.size || 1);
    const chunks = u.sess ? `${u.done}/${u.sess.chunks} chunks · ` : '';
    return `<div class="upq ${u.status === 'error' ? 'err' : u.status}"><div class="row"><span class="ell" title="${esc(u.dest)}">${u.status === 'deleted' ? icon('trash', 'sm') + ' ' : ''}<b>${esc(u.dest.split('/').pop())}</b> <span class="dim">${esc(mountName(u.mount))}:${esc(parentOf(u.dest))}</span></span>
      <span class="small nowrap">${esc(chunks)}${esc(fmt.bytes(u.size))} · <b>${esc(statusText(u))}</b></span><span class="small nowrap">${rowActions(u)}</span></div>
      ${u.err ? `<div class="small hot">${esc(u.err)}</div>` : ''}<div class="bar2"><i style="width:${(u.status === 'done' ? 100 : p).toFixed(1)}%"></i></div></div>`;
  }).join('');
}
function totalsLine() {
  const act = U.filter((u) => !['done', 'skipped', 'cancelled', 'deleted'].includes(u.status));
  const bytes = act.reduce((a, u) => a + u.size, 0), sent = act.reduce((a, u) => a + sentOf(u), 0);
  const eta = speed.v > 1 ? (bytes - sent) / speed.v : null;
  return act.length ? `${fmt.n(act.length)} active · ${esc(fmt.bytes(sent))} of ${esc(fmt.bytes(bytes))} · ${esc(fmt.rate(speed.v))}${eta != null ? ' · ' + esc(fmt.dur(eta)) + ' left' : ''}`
    : U.length ? `${fmt.n(U.filter((u) => u.status === 'done').length)} uploaded this session` : '';
}
function miniQueue() {
  const act = U.filter((u) => ['queued', 'queued-retry', 'uploading', 'finishing', 'exists', 'error'].includes(u.status));
  if (!act.length) return `<div class="small dim px-0 pt-4 pb-8">${U.length ? totalsLine() : 'Drop files here to upload them to this folder.'}</div>`;
  return `<div class="small px-0 pt-2 pb-6">${totalsLine()}</div>` + act.slice(0, 6).map((u) => `<div class="up ${u.status === 'error' ? 'err' : ''}"><div class="row"><span class="ell">${esc(u.dest.split('/').pop())}</span><b>${esc(statusText(u))}</b></div><div class="bar2"><i style="width:${share(sentOf(u), u.size || 1).toFixed(1)}%"></i></div></div>`).join('');
}
Object.assign(ACT, {
  upPolicy(arg) { const [id, p] = arg.split('|'); const u = U.find((x) => x.id === +id); if (u) { u.policy = p; u.status = 'queued'; u.err = ''; upPump(); } },
  upSkip(id) { const u = U.find((x) => x.id === +id); if (u) { u.status = 'skipped'; u.file = null; liveSoon(); } },
  upRetry(id) {
    const u = U.find((x) => x.id === +id);
    if (!u?.file) return;
    // Rebuild the pending list from the server's receipts, including any failed or aborted chunk.
    u.sess = null; u.status = 'queued'; u.paused = false; u.err = ''; u.tries = {};
    upPump();
  },
  upPause(id) { const u = U.find((x) => x.id === +id); if (u) { u.paused = true; Object.values(u.xhrs).forEach((x) => x.abort()); liveSoon(); } },
  upResume(id) { const u = U.find((x) => x.id === +id); if (u) { u.paused = false; upPump(); } },
  async upCancel(id) {
    const u = U.find((x) => x.id === +id); if (!u) return;
    u.status = 'cancelled'; u.paused = false; Object.values(u.xhrs).forEach((x) => x.abort());
    if (u.sess) { try { await post(`/api/upload/${u.sess.id}/abort`, {}); } catch { /* already gone */ } }
    u.file = null; liveSoon();
  },
  upPauseAll() { U.forEach((u) => { if (u.status === 'uploading' && u.sess) ACT.upPause(u.id); }); },
  upResumeAll() { U.forEach((u) => { if (u.paused) u.paused = false; }); upPump(); },
  upClear() { for (let i = U.length - 1; i >= 0; i--) if (['done', 'skipped', 'cancelled', 'error', 'deleted'].includes(U[i].status)) U.splice(i, 1); liveSoon(); render(true); },
  async upDeleteDone(id) {
    const u = U.find((x) => x.id === +id); if (!u || u.status !== 'done') return;
    const reason = await ask({ kicker: 'Move to trash', title: u.dest, danger: true, ok: 'Move to trash',
      text: 'It goes to the trash with its versions, and can be restored from there.', input: '', placeholder: 'Reason, optional. Shown on the error page' });
    if (reason === null) return;
    try {
      const r = await post('/api/files/delete', { mount: u.mount, paths: [u.dest], reason: reason.trim() });
      invalidateFolderTree(u.dest, u.mount); u.status = 'deleted'; u.url = '';
      note('Moved to trash' + cdnNote(r.cdn)); liveSoon(); loadUploadsSrv();
    } catch (e) { note(e); }
  },
  async upRenameDone(id) {
    const u = U.find((x) => x.id === +id); if (!u || u.status !== 'done') return;
    const old = u.dest.split('/').pop();
    const r = await ask({ kicker: 'Rename', title: old, input: old, ok: 'Rename',
      text: 'Type a new name. Use Move… to change the folder.', check: 'Leave a redirect from the old URL', checkDefault: false });
    const val = ((r && typeof r === 'object' ? r.value : r) || '').trim();
    if (!val || val === old) return;
    if (val.includes('/')) return note('A name can’t contain “/”. Use Move… to change the folder.', { err: true });
    const to = joinPath(parentOf(u.dest), val);
    try {
      await post('/api/files/rename', { mount: u.mount, from: u.dest, to, redirect: !!(r && r.checked) });
      invalidateFolderTree(u.dest, u.mount); invalidateFolderTree(to, u.mount);
      u.dest = to; u.url = ''; note('Renamed to ' + val); liveSoon();
    } catch (e) { note(e); }
  },
  async upMoveDone(id) {
    const u = U.find((x) => x.id === +id); if (!u || u.status !== 'done') return;
    const dest = await pickFolder({ title: 'Move ' + u.dest.split('/').pop() + ' to…', mount: u.mount, path: parentOf(u.dest) });
    if (!dest) return;
    if (+dest.mount === +u.mount && dest.path === parentOf(u.dest)) return note('It is already in that folder');
    try {
      const r = await post('/api/files/move', { mount: u.mount, paths: [u.dest], dest_mount: dest.mount, dest: dest.path });
      invalidateFolderTree(u.dest, u.mount); invalidateFolderTree(dest.path, dest.mount);
      const name = u.dest.split('/').pop();
      u.mount = +dest.mount; u.dest = joinPath(dest.path, name); u.url = '';
      note(r.job ? 'Working in the background. Progress is under Jobs.' : 'Moved to ' + dest.path); liveSoon();
    } catch (e) { note(e); }
  },
  upMount(id) { S.upMount = +id; S.upPath = zoneRoots(S.upMount).find((z) => z.access === 'write')?.path || '/'; save(); render(true); },
  upPolicyDefault(p) { S.upPolicy = p; save(); render(true); },
  async upBrowse() { const d = await pickFolder({ title: 'Upload destination', mount: S.upMount, path: S.upPath }); if (d) { if (!canWriteZone(d.path, d.mount)) return note('You can’t upload there. Choose a folder you can write to.', { err: true }); S.upMount = d.mount; S.upPath = d.path; save(); render(true); } },
  upHere() { S.upMount = S.fmount; S.upPath = S.fpath; save(); go('upload'); },
  upOpenDest() { S.fmount = S.upMount; ACT.fgo(S.upPath); go('files'); },
  upResumeSrv(id) { const s = (D.uploadsSrv?.sessions || []).find((x) => x.id === id); if (!s) return; S.resumeFor = s; note('Select the same file again to resume ' + s.path.split('/').pop()); $('#upf').click(); },
  async upDiscardSrv(id) { try { await post(`/api/upload/${id}/abort`, {}); loadUploadsSrv(); } catch (e) { note(e); } },
});
async function loadUploadsSrv() {
  try { D.uploadsSrv = await get('/api/uploads'); if (S.view === 'upload') render(true); } catch { /* ignore */ }
}
VIEW_REFRESH.upload = async () => { if (!D.me) await loadMe(); if (!D.drives) await loadDrives(); loadUploadsSrv(); try { D.audit = await get('/api/audit'); } catch { /* ignore */ } render(true); };
function vUpload() {
  if (!D.drives) { if (!D.me) loadMe(); loadDrives(); return loading('Checking writable storage zones', { source: 'files zone registry', detail: 'Resolving upload targets and quota capabilities for this account' }); }
  if (!writableServed().length) return `<div class="admin-page"><section class="panel"><div class="empty big">${icon('shield-alert', 'xl')}<b>You can’t upload anywhere yet.</b><span>Ask an administrator for a storage zone with upload access.</span></div></section></div>`;
  const srv = (D.uploadsSrv?.sessions || []).filter((s) => !U.some((u) => u.sess && u.sess.id === s.id));
  const recent = (D.audit?.rows || []).filter((r) => r.action === 'upload' && r.ok).slice(0, 15);
  const pol = [['ask', 'Ask'], ['replace', 'Replace (keeps a version)'], ['rename', 'Keep both'], ['skip', 'Skip']];
  return `<div class="upview" data-scroll="upview">
    <section class="panel span2">
      <div class="updrop" data-act="fpick" data-arg="upf" data-dropdir="${esc(S.upPath)}">
        <div class="updrop-icon">${icon('upload', 'lg')}</div>
        <div><div class="h800 fs-20">Drop files or folders here</div>
          <div class="small dim">or choose them, or paste with Ctrl+V</div></div>
      </div>
      <div class="act-row"><button class="btn btn-primary" data-act="fpick" data-arg="upf">Choose files…</button><button class="btn btn-secondary" data-act="fpick" data-arg="updir">Choose folder…</button></div>
      <div class="set-row up-destination"><div><div class="h800">Upload to</div><div class="small dim">${esc(mountName(S.upMount))}: enter a path or browse.</div></div>
        <div class="set-ctl hrow items-center f-wrap jc-end">
          ${served().map((m) => `<button class="pill ${m.mount === +S.upMount ? 'on' : ''}" data-act="upMount" data-arg="${m.mount}">${esc(m.name)}</button>`).join('')}
          <input id="updest" class="input w-240 fs-125 px-8 py-5" value="${esc(S.upPath)}" spellcheck="false">
          <button class="pill" data-act="upBrowse">Browse…</button><button class="pill" data-act="upOpenDest">Open</button></div></div>
      <details class="up-options"><summary>More options <span class="small dim">· ${S.smartSort ? 'Smart-Sorting on' : 'Smart-Sorting off'} · collisions: ${esc(S.upPolicy)}</span></summary>
      <div class="up-option-body"><div class="set-row"><div><div class="h800">Smart-Sorting</div><div class="small dim">${esc((() => {
        const sm = smartMode(S.upMount, S.upPath);
        return sm.mode === 'home' ? 'Uploads go into type folders in ' + sm.base + '/.'
          : sm.mode === 'project' ? 'Uploads into ' + S.upPath + ' are sorted by type.'
            : 'Off: files land in the destination as they are.';
      })())}</div></div>
        <div class="set-ctl"><button class="pill ${S.smartSort ? 'on' : ''}" data-act="fsmart">${S.smartSort ? 'On ✓' : 'Off'}</button></div></div>
      <div class="set-row"><div><div class="h800">If a file already exists</div><div class="small dim">“Replace” keeps the old file as a version.</div></div>
        <div class="set-ctl"><div class="seg-row">${pol.map(([k, l]) => `<button class="${S.upPolicy === k ? 'on' : ''}" data-act="upPolicyDefault" data-arg="${k}">${l}</button>`).join('')}</div></div></div>
      <p class="small dim mx-0 mt-10 mb-0">Large files upload in ${UPCFG.chunk / MiB} MiB chunks, ${UPCFG.parallel} at a time, and resume if interrupted. Change this in Settings.</p></div></details>
    </section>
    <section class="panel span2 min-h-260">
      <div class="ph"><h5>${icon('upload')}Queue</h5><span class="small" id="uptotals">${totalsLine()}</span>
        <span class="srow"><button class="pill" data-act="upPauseAll">Pause all</button><button class="pill" data-act="upResumeAll">Resume all</button><button class="pill" data-act="upClear">Clear finished</button></span></div>
      <div id="upqueue" class="scroll" data-scroll="upqueue">${queueRows()}</div>
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('clock')}Unfinished uploads</h5><span class="small dim">kept for ${D.me ? D.me.upload.stale_hours : 48} h</span></div>
      ${srv.length ? srv.map((s) => `<div class="upq"><div class="row"><span class="ell"><b>${esc(s.path.split('/').pop())}</b> <span class="dim">${esc(mountName(s.mount))}:${esc(parentOf(s.path))}</span></span>
        <span class="small">${esc(fmt.bytes(s.bytes_done))} of ${esc(fmt.bytes(s.size))} · ${esc(fmt.ago(s.updated))}</span>
        <span class="small"><button class="link" data-act="upResumeSrv" data-arg="${esc(s.id)}">resume…</button> · <button class="link" data-act="upDiscardSrv" data-arg="${esc(s.id)}">discard</button></span></div>
        <div class="bar2"><i style="width:${share(s.bytes_done, s.size).toFixed(1)}%"></i></div></div>`).join('') : '<div class="empty">None. Interrupted uploads show up here, ready to resume.</div>'}
    </section>
    <section class="panel">
      <div class="ph"><h5>${icon('check')}Recently uploaded</h5></div>
      ${recent.map((r) => `<div class="logline"><span title="${esc(r.target)}">${esc(r.target)}</span><span>${esc(r.note || '')} · ${esc(fmt.ago(r.ts))}</span></div>`).join('') || '<div class="empty">Nothing yet.</div>'}
    </section>
  </div>`;
}
NAV_BADGES.push(() => {
  const act = U.filter((u) => ['queued', 'uploading', 'finishing', 'queued-retry'].includes(u.status));
  const bad = U.filter((u) => u.status === 'error' || u.status === 'exists').length;
  const sent = act.reduce((a, u) => a + sentOf(u), 0), tot = act.reduce((a, u) => a + u.size, 0);
  return { badges: { upload: act.length ? fmt.pct(share(sent, tot || 1)) : bad ? bad + ' need you' : '' }, alerts: { upload: bad > 0 } };
});

/* ================================================================== analyser */

const anMountQuery = () => S.anMount === 'all' ? '' : '&mount=' + S.anMount;
const fetchAnalyzeTree = (mount, path) => get(`/api/analyze/tree?storage=1&mount=${mount}&path=${enc(path)}`);

async function legacyAnalyzeTree(tree, overview, mount, path) {
  // The earlier API accepts one drive at a time and only returns mixed child rows.
  const trees = mount === 'all' && tree.error === 'unknown drive'
    ? await Promise.all(overview.drives.map((drive) => fetchAnalyzeTree(drive.id, '/')))
    : [tree];
  const category = (key) => key !== 'page' && Object.hasOwn(CAT_COLOR, key) ? key : 'other';
  const self = { bytes: 0, files: 0, dirs: 0, categories: {} };
  const nodes = [];
  for (const result of trees) {
    if (result.error || !result.self || !Array.isArray(result.nodes)) {
      throw new Error(result.error || 'The server returned an incomplete folder index.');
    }
    for (const key of ['bytes', 'files', 'dirs']) self[key] += result.self[key];
    for (const [key, bytes] of Object.entries(result.self.cats || {})) {
      const item = self.categories[category(key)] ??= { bytes: 0 };
      item.bytes += bytes;
    }
    for (const row of result.nodes) {
      const node = { ...row, mount: row.mount ?? result.mount };
      if (node.dir) {
        node.cats = {};
        for (const [key, bytes] of Object.entries(row.cats || {})) {
          const name = category(key);
          node.cats[name] = (node.cats[name] || 0) + bytes;
        }
      }
      nodes.push(node);
    }
  }
  if (path === '/') {
    const counts = {};
    for (const { k, b, c } of overview.cats || []) {
      const item = counts[category(k)] ??= { bytes: 0, files: 0 };
      item.bytes += b;
      item.files += c;
    }
    for (const [key, item] of Object.entries(self.categories)) {
      if (counts[key]?.bytes === item.bytes) item.files = counts[key].files;
    }
  }
  nodes.sort((a, b) => b.size - a.size);
  return { mount, path, self, nodes: nodes.slice(0, 300), folders: nodes.filter((row) => row.dir && row.size > 0).slice(0, 8) };
}

let anRequest = 0, anDetailRequest = 0, anScanTs, anRefreshing = false;
async function pollAnalyze(force = false) {
  const request = ++anRequest;
  anRefreshing = true;
  try {
    if (!D.me) await loadMe();
    if (!D.drives) await loadDrives();
    if (!isRootAccount()) {
      const full = served().filter((d) => fullDriveZone(d.mount));
      if (!full.length) { D.an = null; D.anError = 'Analysis needs access to a whole drive. Ask an administrator for one.'; render(true); return; }
      if (!full.some((d) => +d.mount === +S.anMount)) {
        S.anMount = full[0].mount; S.anPath = '/';
      }
    }
    const m = S.anMount, path = S.anPath, scanTs = D.live?.compress?.last_ts;
    D.anError = '';
    const [overview, response] = await Promise.all([
      get(`/api/analyze/overview?since=${scanTs || 0}${force ? '&force=1' : ''}${anMountQuery()}`),
      fetchAnalyzeTree(m, path),
    ]);
    if (request !== anRequest) return;
    const tree = Array.isArray(response.folders) ? response : await legacyAnalyzeTree(response, overview, m, path);
    if (request !== anRequest || m !== S.anMount || path !== S.anPath) return;
    const mountChanged = D.anTree?.mount !== tree.mount;
    if (mountChanged) { D.anList = null; D.dupes = null; }
    const indexChanged = scanTs !== anScanTs;
    D.an = overview; D.anTree = tree; anScanTs = scanTs;
    if (S.view === 'analyze') {
      render(true);
      if (mountChanged || indexChanged || force || (S.anTab === 'dupes' && !D.dupes) ||
          (S.anTab === 'cold' && D.anList?.kind !== 'cold')) await loadAnalyzeDetail();
    }
  } catch (e) { if (request === anRequest) note(e); }
  finally { if (request === anRequest) anRefreshing = false; }
}
VIEW_REFRESH.analyze = pollAnalyze;
setInterval(() => {
  if (S.view !== 'analyze' || anRefreshing) return;
  const sc = D.live?.compress;
  if (sc?.last_ts && sc.last_ts !== anScanTs && !sc.hashing) pollAnalyze();
}, 2000);

async function loadAnalyzeDetail() {
  const tab = S.anTab, mount = S.anMount;
  if (tab !== 'dupes' && tab !== 'cold') return;
  const request = ++anDetailRequest;
  try {
    const detail = await get(tab === 'dupes' ? `/api/analyze/dupes?mount=${mount}` : '/api/analyze/list?kind=cold' + anMountQuery());
    if (request !== anDetailRequest || tab !== S.anTab || mount !== S.anMount || S.view !== 'analyze') return;
    if (tab === 'dupes') D.dupes = detail;
    else D.anList = { ...detail, kind: 'cold' };
    render(true);
  } catch (e) { if (request === anDetailRequest) note(e); }
}

/* ---- charts: inline SVG and flat boxes, no library. The legend or labels carry the values. */
function donut(items, o) {
  const slices = items.filter((i) => i.v > 0);
  const total = slices.reduce((a, i) => a + i.v, 0);
  let off = 25; // the first slice starts at 12 o'clock
  const arcs = slices.map((i) => {
    const p = share(i.v, total);
    const c = `<circle${o.side ? ` data-an-category="${i.k}"` : ''} cx="21" cy="21" r="15.9155" fill="none" stroke="${i.color}" stroke-width="6" stroke-dasharray="${p.toFixed(3)} ${(100 - p).toFixed(3)}" stroke-dashoffset="${off.toFixed(3)}"><title>${esc(i.k + ' · ' + o.fmtv(i.v) + ' · ' + fmt.pct(p))}</title></circle>`;
    off -= p;
    return c;
  }).join('');
  const [big, small] = o.center || [];
  if (!items.length || (!total && !o.side)) return '<div class="empty">Nothing here yet.</div>';
  const ring = total ? arcs : '<circle cx="21" cy="21" r="15.9155" fill="none" stroke="var(--color-divider)" stroke-width="6"/>';
  const svg = `<svg class="dv-donut" viewBox="0 0 42 42" role="img" aria-label="${esc(o.label || 'Share by type')}">${ring}${big ? `<text x="21" y="21.4" font-size="4.6" font-weight="800">${esc(big)}</text><text x="21" y="26" font-size="2.6" opacity=".6">${esc(small || '')}</text>` : ''}</svg>`;
  if (o.side) {
    const legend = items.map((i) => {
      const p = share(i.v, total);
      return `<button type="button" class="dv-row an-category" data-an-legend="${i.k}" data-act="anList" data-arg="cat|${i.k}" style="--category:${i.color}">
        <i></i><span class="an-category-name ell">${i.k}${i.files == null ? '' : ` <small>${anFileCount(i.files)}</small>`}</span>
        <b class="r">${esc(o.fmtv(i.v))}</b><span>${fmt.pct(p)}</span>
        <span class="an-category-bar" aria-hidden="true"><i style="width:${p.toFixed(1)}%"></i></span>
      </button>`;
    }).join('');
    return `<div class="dv-side">${svg}<div class="dv-legend">${legend}</div></div>`;
  }
  const rows = items.map((i) => `<div class="dv-row"><i style="background:${i.color}"></i><span class="ell" title="${esc(i.k)}">${esc(i.k)}</span><b>${esc(o.fmtv(i.v))}</b><span>${fmt.pct(share(i.v, total))}</span></div>`).join('');
  return `${svg}<div>${rows}</div>`;
}
function columns(items, fmtv) {
  const max = niceMax(items.map((i) => i.v), 1);
  return `<div class="dv-box"><span class="ymax">${esc(fmtv(max))}</span><div class="dv-cols">${items.map((i) => `<div class="dv-col" title="${esc(i.k + ' · ' + fmtv(i.v) + (i.sub ? ' · ' + i.sub : ''))}"><span class="dv-bar" style="height:${share(i.v, max).toFixed(1)}%"><i style="flex:1;background:${i.color}"></i></span></div>`).join('')}</div></div>
    <div class="dv-x">${items.map((i) => `<span><b>${esc(i.k)}</b><small>${esc(fmtv(i.v))}</small></span>`).join('')}</div>`;
}
// folders as columns, each stacked by file type; a click opens the folder
function stackCols(rows, categories, showDrive) {
  if (!rows.length) return '<div class="empty">No child folders with indexed data.</div>';
  const tallest = rows[0].size;
  const max = Math.ceil(tallest * 1.08);
  const label = (r) => (S.anMount === 'all' ? mountName(r.mount) + ':' : '') + r.path;
  return `<div class="dv-fill"><div class="dv-box fill an-stack"><span class="ymax">${esc(fmt.bytes(max))}</span>
    <div class="an-stack-grid" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="dv-cols">${rows.map((r) => `<button type="button" class="dv-col" data-act="anGoM" data-arg="${esc(r.mount + '|' + r.path)}" aria-label="${esc('Open ' + label(r) + ' · ' + fmt.bytes(r.size))}" title="${esc(label(r) + ' · ' + fmt.bytes(r.size))}">
      <span class="dv-bar" style="height:${share(r.size, max).toFixed(1)}%">${categories.filter(({ k }) => r.cats[k] > 0).map(({ k, color }) => `<i data-an-category="${k}" style="flex:${r.cats[k]};background:${color}" title="${esc(k + ' · ' + fmt.bytes(r.cats[k]))}"></i>`).join('')}</span>
    </button>`).join('')}</div></div>
    <div class="dv-x">${rows.map((r) => `<span title="${esc(label(r))}"><b data-pv="file">${esc(r.name)}</b><small>${esc(fmt.bytes(r.size))}</small>${showDrive ? `<small>${esc(mountName(r.mount))}</small>` : ''}</span>`).join('')}</div></div>`;
}

function highlightAnalyzeCategory(event) {
  const legend = event.target.closest('[data-an-legend]');
  if (!legend) return;
  const grid = legend.closest('.angrid');
  const next = event.type === 'pointerout' || event.type === 'focusout'
    ? (event.relatedTarget?.closest?.('[data-an-legend]') || grid.querySelector(event.type === 'pointerout'
      ? '[data-an-legend]:focus-visible' : '[data-an-legend]:hover'))?.dataset.anLegend
    : legend.dataset.anLegend;
  for (const slice of grid.querySelectorAll('[data-an-category]')) {
    slice.classList.toggle('muted-slice', !!next && slice.dataset.anCategory !== next);
  }
}
for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
  document.addEventListener(type, highlightAnalyzeCategory);
}
/* ---- layout: drag the gutters between the overview panels and above the details. */
const AN = Object.assign({ h: null, c: [1, 1.5, 1] }, store.get('anLayout', {}));
if (!Array.isArray(AN.c) || AN.c.length !== 3 || AN.c.some((w) => !(w > 0))) AN.c = [1, 1.5, 1];
const anFrame = () => $('#main .angrid');
let anDrag = null;
document.addEventListener('pointerdown', (e) => {
  const g = e.target.closest && e.target.closest('[data-an-grip]');
  const grid = anFrame();
  if (!g || !grid || e.button !== 0) return;
  e.preventDefault();
  const panels = [...grid.children].filter((c) => c.matches('.panel'));
  anDrag = { k: g.dataset.anGrip, x0: e.clientX, y0: e.clientY, w: panels.map((p) => p.offsetWidth), h: grid.offsetHeight, g };
  g.classList.add('drag');
  try { g.setPointerCapture(e.pointerId); } catch { /* old browser */ }
});
document.addEventListener('pointermove', (e) => {
  const grid = anDrag && anFrame();
  if (!grid) return;
  const z = typeof zoomNow === 'number' && zoomNow > 0 ? zoomNow : 1, d = anDrag;
  if (d.k === 'h') {
    const min = parseFloat(getComputedStyle(grid).minHeight);
    const max = Math.max(min, $('#main .an-page').clientHeight);
    AN.h = Math.round(Math.min(max, Math.max(min, d.h + (e.clientY - d.y0) / z)));
    grid.style.height = AN.h + 'px';
  } else {
    const i = +d.k, sum = d.w[i] + d.w[i + 1], w = d.w.slice();
    w[i] = Math.min(sum - 150, Math.max(150, d.w[i] + (e.clientX - d.x0) / z)); w[i + 1] = sum - w[i];
    AN.c = w.map((x) => Math.round(x * 10) / 10);
    grid.style.gridTemplateColumns = AN.c.map((x) => `minmax(0,${x}fr)`).join(' 8px ');
  }
});
const anDragEnd = () => { if (!anDrag) return; anDrag.g.classList.remove('drag'); anDrag = null; store.set('anLayout', AN); };
document.addEventListener('pointerup', anDragEnd);
document.addEventListener('pointercancel', anDragEnd);
document.addEventListener('dblclick', (e) => {
  const g = e.target.closest && e.target.closest('[data-an-grip]');
  if (!g) return;
  if (g.dataset.anGrip === 'h') AN.h = null; else AN.c = [1, 1.5, 1];
  store.set('anLayout', AN); render(true);
});
// the drive drop-down closes on any click elsewhere and on Escape
document.addEventListener('click', (e) => { if (D.anDD && !e.target.closest('.an-dd')) { D.anDD = false; render(true); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && D.anDD) { D.anDD = false; render(true); } });

const AN_TABS = [['extensions', 'Extensions'], ['largest', 'Largest files'], ['dupes', 'Duplicates'], ['cold', 'Cold data'],
  ['cleanup', 'Cleanup'], ['delivery', 'Delivery'], ['age', 'Age & sizes'], ['hot', 'Hot files'], ['drives', 'Drives']];
const AN_FOLDER_COLS = [{ t: 'Name', w: 74, flex: true, sort: 'name', pv: 'file' },
  { t: 'Size', w: 66, a: 'r', sort: 'size' }, { t: 'Share', w: 49, a: 'r' }];
const anOverview = () => String(D.anTree?.mount) === String(S.anMount) ? D.an : null;
const anReady = () => anOverview() && D.anTree.path === S.anPath;
const anFileCount = (n) => fmt.n(n) + (n === 1 ? ' file' : ' files');

window.renderAnalyzeScope = function () {
  if (!D.me || D.anError) return '';
  const sc = D.live?.compress || {};
  const driveName = S.anMount === 'all' ? 'All drives' : mountName(S.anMount);
  const driveOpts = served().filter((m) => isRootAccount() || fullDriveZone(m.mount)).map((m) => [m.mount, m.name]);
  if (isRootAccount()) driveOpts.unshift(['all', 'All drives']);
  const scans = (anOverview()?.drives || []).map((d) => d.scanned).filter(Boolean);
  const freshness = scans.length ? (scans.length > 1 ? 'oldest index ' : 'index ') + fmt.ago(Math.min(...scans)) : 'Index pending';
  const status = sc.hashing ? 'Hashing duplicates…' : sc.running ? 'Scanning… ' + fmt.n(sc.scanned || 0) : freshness;
  return `<div class="an-dd"><button type="button" class="an-dd-btn" data-act="anDD" aria-haspopup="listbox" aria-expanded="${!!D.anDD}"
    aria-label="Volume: ${esc(driveName)}" title="Choose the volume to analyze">${icon('hard-drive', 'sm')}<span class="ell">${esc(driveName)}</span>${icon('chevron-down', 'sm')}</button>
    ${D.anDD ? `<div class="an-dd-list" role="listbox" aria-label="Volumes">${driveOpts.map(([v, n]) => {
      const selected = String(v) === String(S.anMount);
      return `<button type="button" role="option" aria-selected="${selected}" class="${selected ? 'on' : ''}" data-act="anMount" data-arg="${v}">${esc(n)}</button>`;
    }).join('')}</div>` : ''}</div>
    <span class="an-freshness small dim">${esc(status)}</span>
    <button type="button" class="pill" data-act="anReload" title="${hasCap('system.compression') ? 'Rescan the file index' : 'Refresh the indexed totals'}">${icon('refresh-cw', 'sm')}Reload</button>`;
};

function anKpi(label, value, detail, { tab = '', severity = '', quiet = false, title = '' } = {}) {
  const active = tab && S.anTab === tab;
  const body = `<span class="cap">${esc(label)}</span><span class="val">${esc(value)}</span><span class="small dim"${tab === 'largest' ? ' data-pv="file"' : ''}${title ? ` title="${esc(title)}"` : ''}>${esc(detail)}</span>`;
  const cls = `an-kpi${quiet ? ' quiet' : ''}`;
  const tone = severity ? ` data-severity="${severity}"` : '';
  return tab ? `<button type="button" class="${cls}"${tone} data-act="anTab" data-arg="${tab}" aria-pressed="${!!active}" aria-controls="an-diagnostics">${body}</button>`
    : `<div class="${cls}"${tone}>${body}</div>`;
}

function analyzeKpis(A) {
  const t = A?.totals, ov = A?.overhead || {}, dup = A?.duplicates, limit = A?.delivery.over_cache_limit;
  const overhead = Object.values(ov).reduce((a, v) => a + v.bytes, 0);
  const severity = (bytes) => bytes > 0 && (bytes >= t.bytes * .25 ? 'critical' : bytes >= t.bytes * .10 ? 'warning' : '');
  const largest = A?.largest[0]?.path;
  return `<div class="kpis an-kpis">
    ${anKpi('Stored', t ? fmt.bytes(t.bytes) : '—', t ? anFileCount(t.files) + ' · ' + fmt.n(t.folders) + ' folders' : 'Reading file index')}
    ${anKpi('Largest file', t ? fmt.bytes(t.largest) : '—', largest?.split('/').pop() || '', { tab: 'largest', title: largest })}
    ${anKpi('Duplicates', dup ? fmt.bytes(dup.wasted) : '—', dup ? fmt.n(dup.groups) + ' groups · ' + fmt.n(dup.files) + ' files' : '', { tab: 'dupes', severity: severity(dup?.wasted), title: dup && `${fmt.n(dup.hashed)} of ${fmt.n(dup.candidates)} candidates hashed` })}
    ${anKpi('Cold at origin', t ? fmt.pct(share(A.cold.b, t.bytes)) : '—', t ? fmt.bytes(A.cold.b) + ' · 90 days' : '', { tab: 'cold' })}
    ${anKpi('Theriac overhead', t ? fmt.bytes(overhead) : '—', t ? fmt.bytes(ov.trash?.bytes || 0) + ' trash' : '', { tab: 'cleanup', severity: severity(overhead) })}
    ${anKpi('Surpassing Cache Limit', limit ? fmt.n(limit.c) : '—', '> 512 MB · uncached', { quiet: limit?.c === 0, severity: limit?.c > 0 ? 'warning' : '' })}
  </div>`;
}

function analyzeFolderTable(tree, showDrive) {
  const sort = S.sort.anfolder || 'size';
  const asc = sort === 'name' ? !S.sortDir?.anfolder : !!S.sortDir?.anfolder;
  const rows = [...tree.nodes].sort((a, b) => {
    const order = sort === 'name' ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.size - b.size;
    return asc ? order : -order;
  });
  return table('anfolder', AN_FOLDER_COLS, rows.map((r) => ({
    cls: 'click', attrs: `data-act="${r.dir ? 'anGoM' : 'anRevealM'}" data-arg="${esc(r.mount + '|' + r.path)}"`,
    cells: [hcell(`<span class="an-node">${icon(r.dir ? 'folder' : 'file', 'sm')}<span class="ell">${esc(r.name)}</span>
      ${showDrive ? `<small class="ell dim">${esc(mountName(r.mount))}</small>` : ''}</span>`, '', r.path),
      cell(fmt.bytes(r.size), 'r h800'), cell(fmt.pct(share(r.size, tree.self.bytes)), 'r dim')],
  })), { empty: 'Empty folder', sort, desc: !asc });
}

function vAnalyze() {
  if (D.anError) return `<div class="admin-page"><section class="panel"><div class="empty big">${icon('shield-alert', 'xl')}<b>Analyze scope required</b><span>${esc(D.anError)}</span></div></section></div>`;
  const A = anOverview(), tree = anReady() ? D.anTree : null;
  const here = tree?.self, parts = S.anPath.split('/').filter(Boolean);
  const showDrive = S.anMount === 'all' && A?.drives.length > 1;
  const categories = Object.entries(here?.categories || {}).map(([k, item]) => ({ k, v: item.bytes, files: item.files, color: CAT_COLOR[k] })).sort((a, b) => b.v - a.v);
  const crumbs = `<div class="an-path crumbs" aria-label="Folder path"><button type="button" data-act="anGo" data-arg="/" aria-current="${parts.length ? 'false' : 'location'}">${esc(S.anMount === 'all' ? 'All drives' : mountName(S.anMount))}</button>
    ${parts.map((p, i) => `<span aria-hidden="true" class="dim">/</span><button type="button" data-act="anGo" data-arg="${esc('/' + parts.slice(0, i + 1).join('/'))}" data-pv="file" aria-current="${i === parts.length - 1 ? 'location' : 'false'}">${esc(p)}</button>`).join('')}</div>`;
  const gstyle = `style="--an-category-rows:${categories.length};${AN.h ? `height:${AN.h}px;` : ''}grid-template-columns:${AN.c.map((w) => `minmax(0,${w}fr)`).join(' 8px ')}"`;
  const pending = '<div class="empty">Reading file index…</div>';
  return `<div class="col-fill an-page" data-scroll="an-page">
    ${analyzeKpis(A)}
    <div class="grid2 angrid" ${gstyle}>
      <section class="panel an-type">
        <div class="ph"><h5>${icon('chart-pie')}By type</h5></div>
        ${here ? donut(categories, { fmtv: fmt.bytes, side: true, center: [fmt.bytes(here.bytes), anFileCount(here.files)], label: 'Space by file type in this folder' }) : pending}
      </section>
      <div class="an-grip" data-an-grip="0" role="separator" aria-orientation="vertical" aria-label="Resize panels" title="Drag to resize · double-click to reset"></div>
      <section class="panel">
        <div class="ph"><h5>${icon('folder-open')}Largest folders</h5><span class="small dim">Direct children · click to open</span></div>
        ${tree ? stackCols(tree.folders, categories, showDrive) : pending}
      </section>
      <div class="an-grip" data-an-grip="1" role="separator" aria-orientation="vertical" aria-label="Resize panels" title="Drag to resize · double-click to reset"></div>
      <section class="panel an-here">
        <div class="ph"><h5>${icon('folder')}This folder</h5>${here ? `<span class="small dim">${esc(fmt.bytes(here.bytes))} · ${anFileCount(here.files)} · ${fmt.n(here.dirs)} folders</span>` : ''}</div>
        ${crumbs}
        ${tree ? analyzeFolderTable(tree, showDrive) : pending}
        ${tree && tree.mount !== 'all' ? '<div class="act-row"><button type="button" class="btn btn-secondary" data-act="anOpenFiles">Open in Files</button></div>' : ''}
      </section>
    </div>
    <div class="an-hgrip" data-an-grip="h" role="separator" aria-orientation="horizontal" aria-label="Resize rows" title="Drag to resize · double-click to reset"></div>
    <section class="an-bottom" id="an-diagnostics" aria-label="Storage diagnostics" tabindex="-1">
      <div class="tbar" role="group" aria-label="Diagnostics">${AN_TABS.map(([k, l]) => `<button type="button" class="pill ${S.anTab === k ? 'on' : ''}" data-act="anTab" data-arg="${k}" aria-pressed="${S.anTab === k}">${l}</button>`).join('')}</div>
      <div class="antab">${A ? anTabBody() : pending}</div>
    </section>
  </div>`;
}

function pathRows(rows, extra) {
  return rows.map((r) => ({ cells: [cell(mountName(r.mount), 'dim'), cell(r.path, '', r.path), cell(fmt.bytes(r.size), 'r h800'), cell(fmt.dt(r.mtime), 'dim'), cell(r.cat || '', 'dim')].concat(extra ? extra(r) : []),
    cls: 'click', attrs: `data-act="anRevealM" data-arg="${esc(r.mount + '|' + r.path)}"` }));
}
const PATH_LABELS = [{ t: 'Drive', w: 110 }, { t: 'Path', w: 460 }, { t: 'Size', w: 90, a: 'r' }, { t: 'Modified', w: 120 }, { t: 'Type', w: 70 }];
function anTabBody() {
  const A = D.an, tab = S.anTab;
  const filtered = D.anList?.title ? `<section class="panel"><div class="ph"><h5>${esc(D.anList.title)}</h5></div>${table('anlist', PATH_LABELS, pathRows(D.anList.rows))}</section>` : '';
  if (tab === 'extensions') {
    const label = (r) => r.k ? '.' + r.k : '(no extension)';
    return filtered + `<section class="panel an-extensions"><div class="ph"><h5>${icon('file-text')}Extensions</h5><span class="small dim">Click to list files</span></div>
      ${barList(A.exts, { button: true, label, labelHtml: (r) => `${esc(label(r))} <small>${anFileCount(r.c)}</small>`,
        value: (r) => r.b, fmtv: (r) => fmt.bytes(r.b), attrs: (r) => `data-act="anList" data-arg="ext|${esc(r.k || '')}"` })}
    </section>`;
  }
  if (tab === 'largest') return table('anlargest', PATH_LABELS, pathRows(A.largest));
  if (tab === 'dupes') {
    const G = D.dupes;
    if (!G) return loading('Grouping duplicate SHA-256 hashes', { engine: 'index', source: 'file_index hash table', detail: 'Grouping identical content digests across indexed drives to compute reclaimable bytes' });
    if (!G.groups.length) return `<div class="empty">No duplicates among ${fmt.n(A.duplicates.hashed)} hashed files.</div>`;
    return G.groups.map((g) => `<div class="dupe"><div class="ph"><h5>${fmt.n(g.n)} copies · ${esc(fmt.bytes(g.size))} each</h5><span class="small hot">${esc(fmt.bytes(g.wasted))} wasted</span></div>
      ${g.items.map((it, i) => `<div class="logline"><span title="${esc(it.path)}">${i === 0 ? '<b>oldest</b> · ' : ''}${esc(it.drive || '')}:${esc(it.path)}</span><span><button class="link" data-act="anRevealM" data-arg="${esc(it.mount + '|' + it.path)}">reveal</button>${i ? ` · <button class="link" data-act="anTrash" data-arg="${esc(it.mount + '|' + it.path)}">move to trash</button>` : ''}</span></div>`).join('')}</div>`).join('');
  }
  if (tab === 'cold') {
    const L = D.anList && D.anList.kind === 'cold' ? D.anList : null;
    return `<div class="tbar" style="border:0"><span class="small dim">Files nobody requested from the origin in 90 days, largest first. Cloudflare answers cached files without asking the origin, so popular cached media can look cold here. Check Health › Edge before deleting.</span></div>` +
      (L ? table('ancold', PATH_LABELS, pathRows(L.rows)) : loading('Matching indexed files against 90-day req history', { engine: 'sqlite', source: 'file_index & req', rangeLabel: '90-day check', detail: 'Finding large stored files with zero origin hits over the last 90 days' }));
  }
  if (tab === 'cleanup') {
    const overhead = A.overhead || {};
    const usage = [['trash', 'Trash'], ['versions', 'File versions'], ...Object.keys(overhead)
      .filter((k) => k !== 'trash' && k !== 'versions').map((k) => [k, k])];
    return `<section class="panel"><div class="ph"><h5>${icon('hard-drive')}Theriac overhead</h5></div>
      ${usage.map(([k, label]) => `<div class="logline"><span>${esc(label)} <span class="dim">· ${fmt.n(overhead[k]?.files || 0)} files</span></span><b>${esc(fmt.bytes(overhead[k]?.bytes || 0))}</b></div>`).join('')}
    </section>` + Object.entries(A.cleanup).map(([name, c]) => `<div class="dupe"><div class="ph"><h5>${esc(name)} · ${fmt.n(c.c)}</h5><span class="small dim">${esc(fmt.bytes(c.b))} · ${esc(c.why)}</span>
      ${c.items.length && !c.items[0].dir ? `<button class="pill danger" data-act="anTrashMany" data-arg="${esc(name)}">Move listed to trash</button>` : ''}</div>
      ${c.items.slice(0, 40).map((it) => `<div class="logline"><span title="${esc(it.path)}">${esc(mountName(it.mount))}:${esc(it.path)}</span><span>${it.dir ? 'folder' : esc(fmt.bytes(it.size))} · <button class="link" data-act="anRevealM" data-arg="${esc(it.mount + '|' + it.path)}">reveal</button></span></div>`).join('') || '<div class="small dim">Nothing found.</div>'}</div>`).join('');
  }
  if (tab === 'delivery') {
    const d = A.delivery;
    return `<div class="grid2 cols-3">
      <section class="panel"><div class="ph"><h5>${icon('cloud')}Surpassing Cloudflare's Cache limit:</h5></div><div class="big-num">${fmt.n(d.over_cache_limit.c)}</div><div class="small dim">${esc(fmt.bytes(d.over_cache_limit.b))} in files over 512 MB. These assume you are running a free plan, which limits caching to a size of 512MB/File max.</div>
        <div class="act-row"><button class="btn btn-secondary" data-act="anList" data-arg="over_cache_limit|">List Items</button></div></section>
      <section class="panel"><div class="ph"><h5>${icon('film')}Video:</h5></div><div class="big-num">${fmt.n(d.video.c)}</div><div class="small dim">...totalling ${esc(fmt.bytes(d.video.b))}. Cloudflare's regular CDN is not intended to be used as an unrestricted video delivery service, and performing so regardless is against their Policy. Please consider using Stream or R2 if scaling is required. <a class="link" href="https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/" target="_blank" rel="noopener">Cloudflare’s policy ↗</a></div>
        <div class="act-row"><button class="btn btn-secondary" data-act="anList" data-arg="video|">List Items</button></div></section>
      <section class="panel"><div class="ph"><h5>${icon('hard-drive')}Over 100 MB</h5></div><div class="big-num">${fmt.n(d.over_upload_limit.c)}</div><div class="small dim">${esc(fmt.bytes(d.over_upload_limit.b))}. Too large for one Cloudflare request. The uploader splits them into chunks.</div></section>
    </div>` + filtered;
  }
  if (tab === 'age') {
    const col = (rows, color) => columns(rows.map((r) => ({ k: r.k, v: r.b, sub: fmt.n(r.c) + ' files', color })), fmt.bytes);
    return `<div class="grid2 cols-2">
      <section class="panel"><div class="ph"><h5>${icon('clock')}By last modified</h5><span class="small dim">space per age</span></div>${col(A.ages, CAT_COLOR.image)}</section>
      <section class="panel"><div class="ph"><h5>${icon('scale')}By file size</h5><span class="small dim">space per size class</span></div>${col(A.sizes, CAT_COLOR.document)}</section></div>`;
  }
  if (tab === 'hot') {
    return `<div class="tbar border-0"><span class="small dim">Most bytes served by the origin in 90 days, cache hits not counted.</span></div>` +
      table('anhot', PATH_LABELS.concat([{ t: 'Requests', w: 80, a: 'r' }, { t: 'Sent', w: 90, a: 'r' }]), pathRows(A.hot, (r) => [cell(fmt.n(r.hits), 'r'), cell(fmt.bytes(r.sent), 'r h800')]));
  }
  return `<div class="grid2 cols-3">${A.drives.map((d) => `<section class="panel"><div class="ph"><h5>${esc(d.name)}</h5><span class="small dim">${esc(d.kind)}${d.enabled ? '' : ' · disabled'}</span></div>
      <div class="small dim" style="word-break:break-all">${esc(d.path)}</div>
      ${d.disk ? donut([{ k: 'Used', v: d.disk.used, color: 'var(--color-accent)' }, { k: 'Free', v: d.disk.free, color: 'var(--color-neutral-300)' }],
        { fmtv: fmt.bytes, center: [fmt.pct(share(d.disk.used, d.disk.total)), 'of ' + fmt.bytes(d.disk.total)], label: 'Disk used and free' }) : '<div class="small hot">offline</div>'}
      <div class="cap smt-2">Indexed</div><div class="h800">${esc(fmt.bytes(d.bytes))} · ${fmt.n(d.files)} files</div>
      <span class="mix smt-2">${Object.entries(d.cats || {}).sort((a, b) => b[1] - a[1]).map(([c, b]) => `<i title="${esc(c)} ${esc(fmt.bytes(b))}" style="flex:${b};background:${CAT_COLOR[c] || CAT_COLOR.other}"></i>`).join('')}</span>
      <div class="small dim smt-2">scanned ${esc(fmt.ago(d.scanned))}</div></section>`).join('')}</div>`;
}
function openAnalyzeFolder(mount, path) {
  if (String(mount) !== String(S.anMount)) { S.anMount = mount; save(); }
  if (D.anList?.kind === 'cat') D.anList = null;
  S.anPath = path;
  render(true);
  return pollAnalyze();
}
Object.assign(ACT, {
  anMount(m) {
    if (!isRootAccount()) {
      const allowed = served().filter((d) => fullDriveZone(d.mount));
      if (m === 'all') m = allowed[0]?.mount;
      else if (!allowed.some((d) => +d.mount === +m)) return note('You can’t analyze that drive. Ask an administrator for access.', { err: true });
    }
    D.anDD = false;
    if (String(m) === String(S.anMount) && S.anPath === '/') { render(true); return; }
    return openAnalyzeFolder(m === 'all' ? 'all' : +m, '/');
  },
  anDD() { D.anDD = !D.anDD; render(true); },
  async anReload() {
    if (hasCap('system.compression')) await ACT.compressRun();
    await pollAnalyze(true);
  },
  anGo(p) {
    if (p !== S.anPath) return openAnalyzeFolder(S.anMount, p);
  },
  anGoM(arg) {
    const i = arg.indexOf('|'), m = +arg.slice(0, i);
    return openAnalyzeFolder(m, arg.slice(i + 1));
  },
  anRevealM(arg) { const i = arg.indexOf('|'); S.fmount = +arg.slice(0, i); go('files'); ACT.freveal(arg.slice(i + 1)); },
  anOpenFiles() { S.fmount = S.anMount; go('files'); ACT.fgo(S.anPath); },
  anTab(t, el) {
    anDetailRequest++;
    S.anTab = t; D.anList = null; render(true);
    if (el?.closest('.an-kpis')) {
      $('#an-diagnostics').focus({ preventScroll: true });
      $('#an-diagnostics').scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    if (anOverview()) return loadAnalyzeDetail();
  },
  async anList(arg) {
    const split = arg.indexOf('|'), kind = arg.slice(0, split), value = arg.slice(split + 1);
    const mount = S.anMount, path = S.anPath, tab = kind === 'cat' ? 'extensions' : S.anTab;
    const request = ++anDetailRequest;
    if (S.anTab !== tab) { S.anTab = tab; D.anList = null; render(true); }
    try {
      const r = await get(`/api/analyze/list?kind=${kind}&value=${enc(value)}` + anMountQuery() + (kind === 'cat' ? '&path=' + enc(path) : ''));
      if (request !== anDetailRequest || mount !== S.anMount || path !== S.anPath || tab !== S.anTab || S.view !== 'analyze') return;
      const extTitle = value ? 'Files with .' + value : 'Files without an extension';
      D.anList = { ...r, kind, title: { ext: extTitle, cat: 'Category: ' + value, over_cache_limit: 'Files over 512 MB', video: 'Video files' }[kind] };
      render(true);
      if (kind === 'cat') $('#an-diagnostics').scrollIntoView({ block: 'start', behavior: 'instant' });
    } catch (e) { if (request === anDetailRequest) note(e); }
  },
  async anTrash(arg) {
    const i = arg.indexOf('|'), mount = +arg.slice(0, i), p = arg.slice(i + 1);
    const ok = await ask({ kicker: 'Duplicate', title: 'Move this copy to the trash?', text: p, danger: true, ok: 'Move to trash' });
    if (!ok) return;
    try { await post('/api/files/delete', { mount, paths: [p] }); note('Moved to trash'); ACT.anTab('dupes'); } catch (e) { note(e); }
  },
  async anTrashMany(name) {
    const c = D.an.cleanup[name]; if (!c) return;
    const items = c.items.filter((x) => !x.dir);
    const ok = await ask({ kicker: 'Cleanup', title: `Move ${items.length} ${name.toLowerCase()} to the trash?`, danger: true, ok: 'Move to trash', text: 'They can be restored from each drive’s trash until you empty it.' });
    if (!ok) return;
    const by = {};
    items.forEach((x) => { (by[x.mount] = by[x.mount] || []).push(x.path); });
    try { for (const [m, paths] of Object.entries(by)) await post('/api/files/delete', { mount: +m, paths }); note('Moved ' + items.length + ' file(s) to trash'); pollAnalyze(); } catch (e) { note(e); }
  },
});

VIEWFN.files = vFiles;
VIEWFN.upload = vUpload;
VIEWFN.analyze = vAnalyze;
MENUS.upload = () => null;
loadDrives();

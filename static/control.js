'use strict';
/* Theriac control: serving (drives, access rules, site, config history), blacklist, links, alerts, security settings.
   Loaded after app.js and storage.js. Every change goes through Theriac's API, which validates the resulting Caddy
   config before applying it - an invalid change is refused and nothing is touched. */

['serving', 'blacklist', 'challenger', 'links', 'alerts'].forEach((v) => STATIC_VIEWS.add(v));
Object.assign(S, { srvTab: store.get('srvTab', 'drives'), blFilter: 'active', blQ: '', alFilter: 'open' });
Object.assign(D, { serv: null, cf: null, alerts: null, histView: null, testRes: null, twofa: null });
const CC_RE = /^[A-Z]{2}$/;
const EXPIRY = [['', 'never'], ['3600', '1 hour'], ['86400', '24 hours'], ['604800', '7 days'], ['2592000', '30 days'], ['custom', 'custom…']];
const ACTION_HELP = {
  allow: 'Always serve what matches. Use it for an exception to a broader hide, forbid or protect rule of the same scope.',
  hide: 'Answers 404 with your normal “not found” page, so the file looks like it does not exist.',
  deny: 'Answers 403 Forbidden.',
  password: 'Asks for a username and password. Not cached by Cloudflare.',
  signed: 'Only signed links work, until they expire.',
  ip_allow: 'Only these addresses get in. Not cached by Cloudflare.',
  geo_allow: 'Only these countries get in. Not cached by Cloudflare.',
  geo_deny: 'Visitors from these countries get 403. Not cached by Cloudflare.',
  hotlink: 'Other sites can’t embed these files. Not cached by Cloudflare.',
  download: 'Browsers download the file instead of showing it.',
  cache: 'Sets caching for these paths, instead of the drive’s.',
  redirect: 'Sends visitors elsewhere (301 permanent or 302 temporary).',
  gallery: 'Matching folders open as a thumbnail gallery with a viewer instead of a 404. /folder/* covers the folder and every sub-folder; files are served exactly as before. Listings are never cached by Cloudflare, thumbnails use the drive’s ?w= modifiers. Switch the rule off to hide the gallery again.',
  player: 'Desktop and tablet browsers opening a matching audio file (mp3, flac, m4a, ogg, opus, wav, alac…) get a visualizer page with the cover art, title and artist instead of the bare file. Phones, embedded players, link previews and ?dl=1 still get the file; ?raw=1 always does. Cloudflare stops caching the bare URL (it caches ?raw=1 instead). Tick “Purge” below so older cached copies stop being served.',
  challenge: 'Makes browsers solve a short puzzle (Anubis) before they get a matching page, which slows scrapers down. Needs Anubis set up and switched on under Security › Challenger; until then this rule does nothing. Matching files Cloudflare has cached skip its cache (more traffic reaches your server). Link-preview crawlers are not challenged.',
  preview: 'What Discord, Slack and the others show for a shared link. The most specific matching rule wins, field by field. Title, description and image apply only to patterns naming one exact file or folder; colour, card type and “no preview” also work for folders (/folder/*) and whole drives (/*). Pictures, videos and web pages keep the platforms’ own embeds.',
};

async function loadServ() {
  try { D.serv = await get('/api/serving'); } catch (e) { note(e); }
}
async function loadCf() {
  try { D.cf = await get('/api/cloudflare'); } catch { /* optional */ }
}
function refreshControl() { if (STATIC_VIEWS.has(S.view)) render(true); }
VIEW_REFRESH.serving = async () => { await loadServ(); refreshControl(); };
VIEW_REFRESH.blacklist = async () => { await loadServ(); refreshControl(); loadCf().then(refreshControl); if (!D.stats) pollStats(); };
VIEW_REFRESH.links = async () => { await loadServ(); refreshControl(); };
VIEW_REFRESH.alerts = async () => { try { D.alerts = await get('/api/alerts'); } catch (e) { note(e); } refreshControl(); };
setInterval(() => { if ((S.view === 'blacklist' || S.view === 'links') && !S.paused && !$('#sheet')) loadServ().then(refreshControl); }, 20000);
setInterval(() => { if (S.view === 'alerts' && !S.paused) VIEW_REFRESH.alerts(); }, 15000);

// preview: show the diff of the Caddy config first; throws 'cancelled' if the user backs out (the sheet stays open)
async function mutate(url, body, okMsg, preview) {
  if (preview && !(await reviewDiff(url, body))) throw new Error('cancelled');
  try {
    const r = await post(url, body);
    if (okMsg) note(okMsg + (r.apply && r.apply.changed ? ' · Caddy updated (' + r.apply.sha + ')' : ''));
    await loadServ();
    refreshControl();
    return r;
  } catch (e) {
    if (e.data?.self_ban && !body?.confirm_self && await confirmSelfBan(e.data.self_ban)) return mutate(url, Object.assign({}, body, { confirm_self: true }), okMsg);
    note(e.data?.self_ban ? 'Not blocked' : e); throw e;
  }
}
/* The server answers 409 + self_ban when a block would cover an address this account uses (strata.py self_ban_guard):
   say which and why, and only go ahead on an explicit "Block anyway" (Cancel has the focus). */
function confirmSelfBan(hits) {
  const one = hits.length === 1;
  const list = hits.map((h) => `<li><code>${esc(h.value)}</code> <span class="dim">· ${esc(h.why)}</span></li>`).join('');
  return ask({ kicker: 'Blocklist', danger: true, ok: 'Block anyway',
    title: one ? 'Block your own address?' : `Block ${hits.length} of your own addresses?`,
    html: `<ul class="small" style="margin:6px 0 10px;padding-left:18px">${list}</ul>
      <p>You would be shut out of this site, its CDN and the public dashboard from ${one ? 'that address' : 'those addresses'} until the entry is removed. To undo it, remove the entry from another device or network.</p>` });
}
async function reviewDiff(url, body) {
  let diff;
  try { diff = (await post(url, Object.assign({}, body, { preview: true }))).diff; } catch (e) { note(e); return false; }
  if (!diff) return true; // the change doesn't touch the Caddy config
  const cls = (l) => (l.startsWith('+++') || l.startsWith('---') ? 'dim' : { '+': 'add', '-': 'del', '@': 'dim' }[l[0]] || '');
  return !!(await ask({ kicker: 'Caddy config', title: 'Apply these changes?', ok: 'Apply',
    html: `<pre class="diff">${diff.split('\n').map((l) => `<span class="${cls(l)}">${esc(l)}</span>`).join('\n')}</pre>` }));
}
const mountOpts = (sel, withAll) => (withAll ? `<option value="">all drives</option>` : '') +
  (D.serv?.mounts || []).map((m) => `<option value="${m.id}" ${String(sel) === String(m.id) ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
const mName = (id) => ((D.serv?.mounts || []).find((m) => m.id === id) || {}).name || (id ? 'drive ' + id : 'all drives');
// def: preselected lifetime in seconds when there is no expiry yet (new share links default to D.me.links.default_days)
function expiryFields(prefix, exp, def) {
  const pick = !exp && def && EXPIRY.some(([v]) => v === String(def)) ? String(def) : '';
  if (!exp && def && !pick) exp = Date.now() / 1000 + +def;
  return `<select id="${prefix}_exp" class="input">${EXPIRY.map(([v, l]) => `<option value="${v}" ${(!exp && v === pick) ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input id="${prefix}_expat" class="input" type="datetime-local" style="display:${exp ? 'inline-block' : 'none'}" value="${exp ? new Date(exp * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}">`;
}
function readExpiry(prefix) {
  const v = $('#' + prefix + '_exp').value, at = $('#' + prefix + '_expat').value;
  if (v === 'custom' || (!v && at && $('#' + prefix + '_expat').style.display !== 'none')) return at ? new Date(at).getTime() / 1000 : null;
  return v ? Date.now() / 1000 + +v : null;
}

document.addEventListener('change', (e) => {
  const id = e.target.id || '';
  if (/_exp$/.test(id)) { const at = $('#' + id + 'at'); if (at) at.style.display = e.target.value === 'custom' ? 'inline-block' : 'none'; }
  if (id === 'r_action') { const box = $('#r_params'); if (box) box.innerHTML = ruleParams(e.target.value, {}); const h = $('#r_help'); if (h) h.textContent = ACTION_HELP[e.target.value] || ''; }
  // a preset select only fills in the text field next to it, then goes back to "presets…"
  if (id === 'r_cachepre' && e.target.value) { $('#p_cache').value = e.target.value; e.target.value = ''; }
  if (id === 'd_cachepre' && e.target.value) { $('#d_cache').value = e.target.value; e.target.value = ''; }
  if (id === 'd_edgepre' && e.target.value !== '-') { $('#d_edge').value = e.target.value; e.target.value = '-'; }
  if (id === 'd_kind') {
    const k = e.target.value;
    document.querySelectorAll('.d-files').forEach((x) => { x.style.display = k === 'files' ? '' : 'none'; });
    document.querySelectorAll('.d-local').forEach((x) => { x.style.display = k === 'proxy' ? 'none' : ''; });
    document.querySelectorAll('.d-proxy').forEach((x) => { x.style.display = k === 'proxy' ? '' : 'none'; });
    document.querySelectorAll('.d-prefix').forEach((x) => { x.style.display = k === 'page' ? 'none' : ''; });
  }
  if (id === 'g_mode') { const box = $('#g_login'); if (box) box.style.display = e.target.value === 'login' ? '' : 'none'; }
  if (id === 'bl_kind') blValueHint();
  if (id.startsWith('m_') || id.startsWith('l_')) linkPreview();
});
document.addEventListener('input', (e) => {
  const id = e.target.id || '';
  if (id.startsWith('m_') || id.startsWith('l_')) linkPreview();
  if (id === 'blq') { S.blQ = e.target.value.trim().toLowerCase(); clearTimeout(ACT._blq); ACT._blq = setTimeout(() => render(true), 200); }
});

/* ================================================================== serving */

function vServing() {
  const V = D.serv;
  if (!V) return loading('Reading Caddy serving configuration – Running low on RedBull....', { source: 'serving rules & Caddyfile', detail: 'Fetching custom headers, route rules, access rules and generated Caddy config – Please wait.' });
  const tabs = [['drives', 'Drives'], ['rules', 'Access rules'], ['site', 'Site'], ['config', 'Caddy config & history'], ['test', 'Test a URL']];
  const sv = V.serving || {};
  let body;
  if (S.srvTab === 'rules') body = rulesTab(V);
  else if (S.srvTab === 'site') body = siteTab(V);
  else if (S.srvTab === 'config') body = configTab(V);
  else if (S.srvTab === 'test') body = testTab();
  else body = drivesTab(V);
  return `<div class="col-fill">
    <div class="tbar">${tabs.map(([k, l]) => `<button class="pill ${S.srvTab === k ? 'On' : ''}" data-act="srvTab" data-arg="${k}">${l}</button>`).join('')}
      <div class="grow"></div><span class="small dim">live config ${esc(sv.sha || '–')} · ${esc(sv.reason || '')} · ${esc(fmt.ago(sv.ts))}</span></div>
    <div class="ctab" data-scroll="srv-${S.srvTab}">${body}</div></div>`;
}
function drivesTab(V) {
  const csvRows = V.mounts.map((m) => ({
    cells: [cell(m.name, 'h800'), cell(m.kind === 'proxy' ? 'service' : m.kind, 'dim'), cell(m.path, m.error ? 'hot' : '', m.error || m.path), cell(m.kind === 'page' ? '/ only' : m.prefix, 'dim'),
      cell(m.hosts.join(', '), 'dim'), cell(m.kind === 'proxy' ? '–' : m.cache + (m.edge_cache ? ' · Cloudflare: ' + m.edge_cache : ''), 'dim'),
      m.kind === 'proxy' ? gateCell(m.gate) : cell([m.precompress ? 'br' : '', m.transforms ? 'modifiers' : '', m.browse ? 'listing' : ''].filter(Boolean).join(', ') || '–', 'dim'),
      cell(m.disk ? fmt.bytes(m.disk.free) + ' free' : m.kind === 'proxy' ? '' : 'offline', m.disk || m.kind === 'proxy' ? 'r dim' : 'r hot'),
      cell(m.index ? fmt.bytes(m.index.bytes) + ' · ' + fmt.n(m.index.files) : '–', 'r dim'),
      m.maint?.on ? cell('maint', 'hot', 'Maintenance ' + m.maint.code + (m.maint.eta ? ', back ' + fmt.dt(m.maint.eta) : '')) : cell(m.enabled ? 'On' : 'Off', m.enabled ? '' : 'hot'),
      hcell(`<button class="pill" data-act="driveEdit" data-arg="${m.id}">Edit</button> <button class="pill ${m.maint?.on ? 'On' : ''}" data-act="driveMaint" data-arg="${m.id}">Maintenance</button> <button class="pill danger" data-act="driveDelete" data-arg="${m.id}">Remove</button>`)],
  }));
  const rows = csvRows.map(({ cells: [name, type, location, prefix, hosts, cache, features, disk, indexed, state, actions] }) => ({
    cells: [hcell(`<span class="drive-name"><b class="ell">${esc(name.t)}</b><span class="acc dim">${esc(type.t)}</span></span>`, '', name.t),
      ...[location, prefix, hosts, cache, features].map((c) => ({ ...c, title: c.title ?? c.t })),
      hcell(`<span class="drive-storage"><span class="${disk.c.includes('hot') ? 'hot' : 'dim'}">${esc(disk.t || '–')}</span><span class="dim">${esc(indexed.t)}</span></span>`, '',
        `Disk: ${disk.t || '–'}\nIndexed: ${indexed.t}`), state, { ...actions, c: 'drive-actions' }],
  }));
  const labels = [{ t: 'Name', w: 105, flex: true }, { t: 'Folder / upstream', w: 103, flex: true }, { t: 'URL prefix', w: 55 },
    { t: 'Hostnames', w: 80, flex: true }, { t: 'Cache-Control', w: 78, flex: true }, { t: 'Features', w: 65, flex: true },
    { t: 'Disk / indexed', w: 80 }, { t: 'On', w: 32 }, { t: 'Actions', w: 210, a: 'r', pin: true }];
  const csv = { labels: ['Name', 'Type', 'Folder / upstream', 'URL prefix', 'Hostnames', 'Cache-Control', 'Features', 'Disk', 'Indexed', 'On', ''].map((t) => ({ t })), rows: csvRows };
  return `<div class="tbar"><span class="small dim">A drive is a folder (local disk, NAS share…) or a proxied service that Caddy serves on some hostnames. Files drives get precompression, link modifiers and appear in Files / Analyze.</span>
      <div class="grow"></div><button class="pill on" data-act="driveEdit" data-arg="">Add drive</button></div>` +
    table('srv-drives', labels, rows, { csv, fit: true });
}
// maintenance mode: the drive's hosts / prefix answer a 5xx with the maintenance page and these texts
function openMaintEditor(m) {
  const mt = Object.assign({ on: false, code: 503, what: '', who: '', eta: null, lan: false }, m.maint || {});
  const local = (t) => new Date(t * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  openSheet('Maintenance', m.name, `
    <div class="form">
      <label class="dlg-check wide"><input type="checkbox" id="mt_on" ${mt.on ? 'checked' : ''}> Maintenance on</label>
      <label>Status<select id="mt_code" class="input">${[[503, '503 Unavailable'], [502, '502 Bad gateway'], [504, '504 Timeout'], [500, '500 Server error']].map(([c, l]) => `<option value="${c}" ${mt.code === c ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Back at<input id="mt_eta" class="input" type="datetime-local" value="${mt.eta ? local(mt.eta) : ''}"></label>
      <label class="wide">What happened?<textarea id="mt_what" class="input" rows="3" maxlength="600" placeholder="e.g. We are moving to a new server">${esc(mt.what)}</textarea></label>
      <label class="wide">Who is affected?<input id="mt_who" class="input" maxlength="300" value="${esc(mt.who)}" placeholder="e.g. Everyone using ${esc(m.hosts[0] || 'this site')}"></label>
      <label class="dlg-check wide"><input type="checkbox" id="mt_lan" ${mt.lan ? 'checked' : ''}> Keep serving the LAN normally</label>
      <div class="wide small dim">Shown on the maintenance page. Set it under Site, error pages.</div>
    </div>`, `<button class="btn btn-primary" data-act="maintSave" data-arg="${m.id}">Save & apply</button>`, true);
}
function gateCell(g) {
  g = g || { mode: 'public', users: [] };
  if (g.mode !== 'login') return cell('public, no login', 'hot');
  const tf = g.users.filter((u) => u.totp).length;
  return cell(`login · ${g.users.length} user${g.users.length === 1 ? '' : 's'}${tf ? ' · 2FA ' + tf : ''}${(g.public || []).length ? ' · ' + g.public.length + ' public paths' : ''} · ${g.sessions || 0} signed in`, 'dim',
    g.users.map((u) => u.user + (u.totp ? ' (2FA)' : '')).concat((g.public || []).map((p) => 'public: ' + p)).join('\n'));
}
function gateUserRow(u) {
  return `<div class="g_row hrow mb-6 items-center"><input class="input g_user fill" placeholder="user" value="${esc(u.user || '')}" maxlength="40" autocomplete="off">
    <input class="input g_pass flex-13" type="password" placeholder="${u.user ? '(unchanged)' : 'password, 12+ characters'}" autocomplete="new-password">
    <label class="dlg-check" title="Ask for a code from an authenticator app (TOTP)"><input type="checkbox" class="g_totp" ${u.totp ? 'checked' : ''}> 2FA</label>
    <button class="link" data-act="gDelUser" title="Remove">✕</button></div>`;
}
function rulesTab(V) {
  const rows = V.rules.map((r, i) => {
    const p = r.params || {};
    const detail = r.action === 'password' ? (p.users || []).map((u) => u.user).join(', ') : r.action === 'ip_allow' ? (p.ips || []).join(', ')
      : r.action.startsWith('geo') ? (p.countries || []).join(', ') : r.action === 'hotlink' ? (p.domains || []).join(', ') : r.action === 'cache' ? p.value
      : r.action === 'redirect' ? p.code + ' → ' + p.to : r.action === 'player' && p.placeholders ? 'backgrounds: ' + p.placeholders
      : r.action === 'challenge' ? (p.downloads ? 'every request' : 'browsers and gallery pages') : p.reason ? '“' + p.reason + '”' : '';
    return {
      attrs: `data-menu="accessRule" data-arg="${r.id}"`,
      cells: [hcell(`<button class="link" data-act="ruleMove" data-arg="${r.id}|-1" ${i ? '' : 'disabled'}>▲</button> <button class="link" data-act="ruleMove" data-arg="${r.id}|1" ${i < V.rules.length - 1 ? '' : 'disabled'}>▼</button>`),
        cell(r.name, 'h800'), cell(mName(r.mount), 'dim'), cell(r.patterns.join('  '), '', r.patterns.join('\n')), hcell(`<span class="acc ${r.action === 'allow' ? 'dim' : 'hot'}">${esc(r.action)}</span>`),
        cell(detail || '', 'dim', detail), cell(fmt.n(r.hits), 'r'), cell(r.last_hit ? fmt.ago(r.last_hit) : '–', 'dim'), cell(r.expires ? (r.active ? 'until ' + fmt.dt(r.expires) : 'expired') : '', r.active ? 'dim' : 'hot'),
        hcell(`<button class="pill ${r.enabled ? 'On' : ''}" data-act="ruleToggle" data-arg="${r.id}">${r.enabled ? 'On' : 'Off'}</button>`),
        hcell(`<button class="pill" data-act="ruleEdit" data-arg="${r.id}">Edit</button> ${r.builtin ? '' : `<button class="pill danger" data-act="ruleDelete" data-arg="${r.id}">Delete</button>`}`)],
    };
  });
  return `<div class="tbar"><span class="small dim">Rules apply top to bottom after the blacklist. Patterns are URL paths: <code>/folder/*</code>, <code>*.psd</code>, <code>/exact/file.png</code>, or <code>re:</code> + regex. Allow rules carve exceptions out of the others. “Hits” counts requests the rule refused.</span>
      <div class="grow"></div><button class="pill on" data-act="ruleEdit" data-arg="">Add rule</button><button class="pill" data-act="rulePreset" data-arg="only">Only serve selected folders…</button></div>` +
    table('srv-rules', [{ t: '', w: 50 }, { t: 'Name', w: 200 }, { t: 'Scope', w: 110 }, { t: 'Patterns', w: 230 }, { t: 'Action', w: 80 }, { t: 'Details', w: 200 },
      { t: 'Hits', w: 60, a: 'r' }, { t: 'Last', w: 80 }, { t: 'Expires', w: 120 }, { t: '', w: 50 }, { t: '', w: 140 }], rows, { empty: 'No rules yet.' });
}
MENUS.accessRule = (id) => {
  const rules = D.serv?.rules || [];
  const index = rules.findIndex((r) => r.id === +id);
  const r = rules[index];
  if (!r || !meCan('serving.rules')) return null;
  return { kicker: 'Access rule', title: r.name, items: [
    item('Edit', '', () => ACT.ruleEdit(id), { icon: 'pencil' }),
    item(r.enabled ? 'Disable' : 'Enable', '', () => ACT.ruleToggle(id)),
    index > 0 ? item('Move up', '', () => ACT.ruleMove(id + '|-1')) : null,
    index < rules.length - 1 ? item('Move down', '', () => ACT.ruleMove(id + '|1')) : null,
    r.builtin ? null : item('Delete', '', () => ACT.ruleDelete(id), { sep: true, danger: true, icon: 'trash' }),
  ].filter(Boolean) };
};
function siteTab(V) {
  const s = V.site;
  return `<div class="settings cols-2"><section class="panel">
    <div class="ph"><h5>${icon('circle-alert')}Error pages</h5><a class="pill" href="/design-editor.html?kind=error">Page builder</a></div>
    <div class="set-row"><div><div class="h800">Drive</div><div class="small dim">Where your error pages are stored. More paths after a space are fallbacks.</div></div>
      <div class="set-ctl"><select id="s_emount" class="input">${mountOpts(s.error_mount)}</select></div></div>
    <div class="set-row"><div><div class="h800">Assets folder</div><div class="small dim">Served on every host. Pages are plain files; Theriac passes them the reason in a response header.</div></div>
      <div class="set-ctl"><input id="s_eassets" class="input" value="${esc(s.error_assets || '')}" placeholder="/_errors" style="width:180px"></div></div>
    ${[['s_epage', '404 Not found', 'Missing and hidden files.', s.error_page, '404'], ['s_epage403', '403 Forbidden', 'Blocked requests and files in the trash.', s.error_page_403, '403'],
      ['s_epage500', '500 Server error', 'A drive or Theriac failed. Empty: plain text.', s.error_page_500, '500'],
      ['s_epage502', '502 Service down', 'A proxied service isn’t answering. Empty: plain text.', s.error_page_502, '502'],
      ['s_epage503', '503 Unavailable', 'A service is overloaded. Empty: the 502 page.', s.error_page_503, '503'],
      ['s_epage504', '504 Timeout', 'A service answers too slowly. Empty: the 502 page.', s.error_page_504, '504'],
      ['s_epagemaint', 'Maintenance', 'Drives in maintenance mode. Empty: the 5xx page.', s.error_page_maintenance, 'maintenance']].map(([id, label, sub, val, code]) => `
    <div class="set-row"><div><div class="h800">${label}</div><div class="small dim">${sub}</div></div>
      <div class="set-ctl srow"><input id="${id}" class="input" value="${esc(val || '')}" placeholder="/errors/${code}.html" style="width:180px"><button class="pill" data-act="errorPageEdit" data-arg="${id}" data-code="${code}">${icon('pencil', 'sm')} Edit</button><button class="pill" data-act="errorPagePreview" data-arg="${id}" title="Open in a new tab">${icon('external-link', 'sm')} Preview</button></div></div>`).join('')}
    <div class="ph"><h5>${icon('globe')}Other hosts</h5></div>
    <div class="set-row"><div><div class="h800">Unknown hostname</div><div class="small dim">Text answered for hosts no drive serves.</div></div>
      <div class="set-ctl"><input id="s_unknown" class="input w-240" value="${esc(s.unknown_host)}"></div></div>
    <div class="ph"><h5>${icon('send')}Responses</h5></div>
    <div class="set-row"><div><div class="h800">Response compression</div><div class="small dim">Compress responses on the fly.</div></div>
      <div class="set-ctl"><label class="dlg-check"><input type="checkbox" id="s_gzip" ${s.encode.includes('gzip') ? 'checked' : ''}> gzip</label><label class="dlg-check"><input type="checkbox" id="s_zstd" ${s.encode.includes('zstd') ? 'checked' : ''}> zstd</label></div></div>
    <div class="set-row"><div><div class="h800">Security headers</div><div class="small dim">Send nosniff and hide the Server header.</div></div>
      <div class="set-ctl"><label class="dlg-check"><input type="checkbox" id="s_nosniff" ${s.nosniff ? 'checked' : ''}> nosniff</label><label class="dlg-check"><input type="checkbox" id="s_hide" ${s.hide_server ? 'checked' : ''}> hide Server</label></div></div>
    <div class="act-row"><button class="btn btn-primary" data-act="siteSave">Save & apply</button></div>
  </section><section class="panel">
    <div class="ph"><h5>${icon('eye-off')}Not logged</h5><span class="small dim">polling paths left out of the stats</span></div>
    ${(s.quiet || []).map((q) => `<div class="logline"><span>${esc(q.host)}</span><span>${esc(q.paths.join(' '))}</span></div>`).join('')}
    <div class="ph smt-3"><h5>${icon('file-text')}Log</h5></div><div class="small dim">${esc(s.log_file)} · roll ${esc(s.roll_size)} · keep ${esc(s.roll_keep)} files / ${esc(s.roll_keep_for)}</div>
    <div class="ph smt-3"><h5>${icon('link')}Short-link prefix</h5></div><div class="small dim">${esc(s.link_prefix)}&lt;code&gt; on every CDN hostname</div>
  </section></div>`;
}
function configTab(V) {
  const shown = D.histView ? D.histView.content : V.generated;
  const rows = V.history.map((h) => ({ cells: [cell('#' + h.id, 'dim'), cell(fmt.dt(h.ts), 'dim'), cell(h.user, 'dim'), cell(h.reason), cell(h.sha, 'dim'), cell(h.ok ? 'applied' : 'refused', h.ok ? '' : 'hot', h.error),
    hcell(`<button class="pill" data-act="histView" data-arg="${h.id}">View</button> ${h.ok ? `<button class="pill" data-act="histRestore" data-arg="${h.id}">Restore</button>` : ''}`)] }));
  return `<div class="grid2" style="grid-template-columns:1.2fr 1fr;flex:1;min-height:0">
    <section class="panel"><div class="ph"><h5>${D.histView ? 'Revision #' + D.histView.id : 'Live: generated/cdn.caddy'}</h5><span class="srow">${D.histView ? '<button class="pill" data-act="histView" data-arg="">Show live</button>' : ''}<button class="pill" data-act="srvApply">Re-apply now</button><button class="pill" data-act="fcopy" data-arg="${esc(shown)}">Copy</button></span></div>
      <pre class="code" data-scroll="caddytext">${esc(shown)}</pre></section>
    <section class="panel"><div class="ph"><h5>${icon('clock')}History</h5><span class="small dim">every change, applied or refused</span></div>
      ${table('srv-hist', [{ t: '#', w: 50 }, { t: 'When', w: 110 }, { t: 'By', w: 80 }, { t: 'Change', w: 220 }, { t: 'SHA', w: 130 }, { t: 'Result', w: 70 }, { t: '', w: 140 }], rows)}</section></div>`;
}
function testTab() {
  const R = D.testRes;
  return `<div class="settings cols-2"><section class="panel">
    <div class="ph"><h5>${icon('search')}What would happen?</h5><span class="small dim">evaluated against the current rules</span></div>
    <div class="set-row"><div class="h800">URL</div><div class="set-ctl"><input id="t_url" class="input w-360" value="${esc((R && R.url) || 'https://' + cdnHost() + '/')}"></div></div>
    <div class="set-row"><div class="h800">Client IP</div><div class="set-ctl"><input id="t_ip" class="input w-200" value="${esc((R && R.ip) || '')}" placeholder="e.g. 203.0.113.7"></div></div>
    <div class="set-row"><div class="h800">Country</div><div class="set-ctl"><input id="t_cc" class="input w-80" value="${esc((R && R.cc) || '')}" placeholder="DE"></div></div>
    <div class="set-row"><div class="h800">User agent</div><div class="set-ctl"><input id="t_ua" class="input w-300" value="${esc((R && R.ua) || 'Mozilla/5.0 Chrome/140')}"></div></div>
    <div class="set-row"><div class="h800">Referer</div><div class="set-ctl"><input id="t_ref" class="input w-300" value="${esc((R && R.ref) || '')}" placeholder="https://other.site/page"></div></div>
    <div class="act-row"><button class="btn btn-primary" data-act="srvTest">Test</button></div>
  </section><section class="panel"><div class="ph"><h5>${icon('check')}Result</h5></div>
    ${R ? `<div class="big-num fs-24">${esc(R.result)}</div>${(R.steps || []).map((s) => `<div class="logline"><span>${esc(s)}</span><span></span></div>`).join('')}` : '<div class="empty">Enter a URL and press Test.</div>'}
  </section></div>`;
}

/* drive editor */
function driveEditor(m) {
  m = m || { kind: 'files', name: '', path: '', prefix: '/', hosts: (INST.hosts || []).filter((h) => h !== INST.stats_host), cache: 'public, no-cache', edge_cache: 'public, max-age=31536000', precompress: 1, transforms: 1, browse: 0, enabled: 1 };
  const g = m.gate || { mode: 'login', hours: 12, users: [] };
  const caches = [['public, no-cache', 'revalidate every time (deletes take effect at once)'], ['public, max-age=300', '5 minutes'], ['public, max-age=3600', '1 hour'], ['public, max-age=86400', '1 day'], ['public, max-age=31536000, immutable', '1 year, immutable (deleted files stay in browsers)'], ['no-store', 'never cache']];
  const edges = [['public, max-age=31536000', '1 year (purged on every change)'], ['public, max-age=86400', '1 day'], ['', 'same as Cache-Control']];
  openSheet(m.id ? 'Edit drive' : 'Add drive', m.id ? m.name : 'New drive', `
    <div class="form">
      <label>Type<select id="d_kind" class="input"><option value="files" ${m.kind === 'files' ? 'selected' : ''}>Folder of files</option><option value="page" ${m.kind === 'page' ? 'selected' : ''}>Page – only the bare / of the hosts</option><option value="proxy" ${m.kind === 'proxy' ? 'selected' : ''}>Proxy – forward to a local service</option></select></label>
      <label>Name<input id="d_name" class="input" value="${esc(m.name)}" placeholder="e.g. Archive disk"></label>
      <label class="wide">Folder, or a service’s LAN address (IP:port)<span class="srow"><input id="d_path" class="input" value="${esc(m.path)}" placeholder="D:/media, //nas/share or 192.168.1.35:8080" style="flex:1"><button class="pill d-local" data-act="fsBrowse" data-arg="${esc(m.path || '')}">Browse…</button></span></label>
      <div id="d_browse" class="wide"></div>
      <label class="d-prefix" style="${m.kind === 'page' ? 'display:none' : ''}">URL prefix<input id="d_prefix" class="input" value="${esc(m.prefix || '/')}" placeholder="/ (whole hostname) or /azura"></label>
      <label class="wide">Hostnames (space or comma separated)<input id="d_hosts" class="input" value="${esc(m.hosts.join(', '))}"></label>
      <div class="wide d-proxy form" style="padding:0;${m.kind === 'proxy' ? '' : 'display:none'}">
        <label class="dlg-check wide"><input type="checkbox" id="d_strip" ${m.strip === 0 ? '' : 'checked'}> Strip the URL prefix before forwarding. Turn off only for apps set up with that base path (they get /azura/…).</label>
        <label>Access<select id="g_mode" class="input"><option value="login" ${g.mode !== 'public' ? 'selected' : ''}>Login required (Theriac gate)</option><option value="public" ${g.mode === 'public' ? 'selected' : ''}>Public – anyone on the internet</option></select></label>
        <label>Session length (hours)<input id="g_hours" class="input" type="number" min="1" max="168" value="${esc(g.hours || 12)}"></label>
        <div id="g_login" class="wide" style="${g.mode === 'public' ? 'display:none' : ''}">
          <div class="small dim mb-6">Who may sign in. With 2FA, a QR code shows once after saving.</div>
          <div id="g_users">${(g.users.length ? g.users : [{}]).map(gateUserRow).join('')}</div>
          <button class="pill" data-act="gAddUser">+ user</button>
          <label class="wide smt-2">Public paths – no login (one per line, full URL paths, * = wildcard; e.g. a radio's /listen/*)
            <textarea id="g_public" class="input" rows="3" placeholder="/listen/*&#10;/public/*">${esc((g.public || []).join('\n'))}</textarea></label></div>
      </div>
      <label class="wide d-local">Cache-Control (browsers)<span class="srow"><select id="d_cachepre" class="input preset" aria-label="Cache-Control presets"><option value="">presets…</option>${caches.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select><input id="d_cache" class="input" value="${esc(m.cache || '')}" style="flex:1"></span></label>
      <label class="wide d-local">Cloudflare cache (edge only, sent as Cloudflare-CDN-Cache-Control)<span class="srow"><select id="d_edgepre" class="input preset" aria-label="Cloudflare cache presets"><option value="-">presets…</option>${edges.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select><input id="d_edge" class="input" value="${esc(m.edge_cache || '')}" placeholder="empty = Cloudflare follows Cache-Control" style="flex:1"></span></label>
      <div class="wide d-local" style="display:flex;gap:16px;flex-wrap:wrap">
        <label class="dlg-check"><input type="checkbox" id="d_pre" ${m.precompress ? 'checked' : ''}> Brotli precompression</label>
        <label class="dlg-check d-files"><input type="checkbox" id="d_tf" ${m.transforms ? 'checked' : ''}> Link modifiers (?w ?fm ?ver)</label>
        <label class="dlg-check d-files"><input type="checkbox" id="d_browse_on" ${m.browse ? 'checked' : ''}> Directory listing</label>
        <label class="dlg-check"><input type="checkbox" id="d_en" ${m.enabled ? 'checked' : ''}> Enabled</label></div>
      <label class="wide">Note<input id="d_note" class="input" value="${esc(m.note || '')}"></label>
    </div><p class="small dim">New hostnames also need a tunnel route and a DNS record: this only changes Caddy.</p>`,
  `<button class="btn btn-primary" data-act="driveSave" data-arg="${m.id || ''}">Save & apply</button>`, true);
}
async function fsBrowse(path) {
  const box = $('#d_browse'); if (!box) return;
  try {
    const [dr, ls] = await Promise.all([get('/api/drives'), path ? get('/api/fs?path=' + enc(path)) : Promise.resolve(null)]);
    box.innerHTML = `<div class="fsb"><div class="tbar px-0 py-6 border-0">${dr.drives.map((d) => `<button class="pill" data-act="fsBrowse" data-arg="${esc(d.path)}" title="${esc(d.kind)} ${d.total ? fmt.bytes(d.free) + ' free' : ''}">${esc(d.path)} ${esc(d.label || '')}</button>`).join('')}
      ${dr.served.map((s) => `<button class="pill" data-act="fsBrowse" data-arg="${esc(s.path)}">${esc(s.name)}</button>`).join('')}</div>
      ${ls ? `<div class="small h800 mx-0 my-4">${esc(ls.path)} <button class="link" data-act="fsPick" data-arg="${esc(ls.path)}">use this folder</button>${ls.parent ? ` · <button class="link" data-act="fsBrowse" data-arg="${esc(ls.parent)}">up</button>` : ''}</div>
        <div class="plist max-h-26vh">${ls.dirs.map((d) => `<button data-act="fsBrowse" data-arg="${esc(ls.path.replace(/[\\/]$/, '') + '\\' + d)}"><span class="fico dir"></span>${esc(d)}</button>`).join('') || '<div class="empty">No sub-folders.</div>'}</div>` : ''}</div>`;
  } catch (e) { box.innerHTML = `<div class="small hot">${esc(e.message)}</div>`; }
}

/* rule editor */
const REASON_ACTIONS = ['hide', 'deny', 'ip_allow', 'geo_allow', 'geo_deny', 'hotlink'];  // rules that answer 403 / 404
function ruleParams(action, p) {
  return ruleActionParams(action, p) + (REASON_ACTIONS.includes(action)
    ? `<label class="wide">Reason, optional. Shown on the error page<input id="p_reason" class="input" maxlength="600" value="${esc((p || {}).reason || '')}" placeholder="e.g. Removed at the owner’s request"></label>` : '');
}
function ruleActionParams(action, p) {
  p = p || {};
  if (action === 'password') {
    const users = (p.users && p.users.length ? p.users : [{ user: '' }]);
    return `<label class="wide">Realm (shown in the login prompt)<input id="p_realm" class="input" value="${esc(p.realm || 'Protected')}"></label>
      <div class="wide" id="p_users">${users.map((u, i) => `<div class="hrow mb-6"><input class="input p_user fill" placeholder="user" value="${esc(u.user || '')}"><input class="input p_pass fill" type="password" placeholder="${u.user ? '(unchanged)' : 'password'}" autocomplete="new-password"></div>`).join('')}</div>
      <div class="wide"><button class="pill" data-act="pAddUser">+ user</button></div>`;
  }
  if (action === 'ip_allow') return `<label class="wide">Allowed IPs or ranges (one per line)<textarea id="p_ips" class="input" rows="4">${esc((p.ips || []).join('\n'))}</textarea></label>`;
  if (action === 'geo_allow' || action === 'geo_deny') return `<label class="wide">Country codes (DE, AT, US… T1 = Tor, XX = unknown)<input id="p_cc" class="input" value="${esc((p.countries || []).join(', '))}"></label>`;
  if (action === 'hotlink') return `<label class="wide">Sites allowed to embed (one per line; your own hosts are always allowed)<textarea id="p_domains" class="input" rows="3">${esc((p.domains || []).join('\n'))}</textarea></label>`;
  if (action === 'cache') return `<label class="wide">Cache-Control<span class="srow"><select id="r_cachepre" class="input preset" aria-label="Cache-Control presets"><option value="">presets…</option><option>no-store</option><option>public, max-age=3600</option><option>public, max-age=86400</option><option>public, max-age=31536000, immutable</option></select><input id="p_cache" class="input" value="${esc(p.value || '')}" style="flex:1"></span></label>`;
  if (action === 'redirect') return `<label class="wide">Target URL or path<input id="p_to" class="input" value="${esc(p.to || '')}" placeholder="https://… or /new/path"></label>
    <label>Type<select id="p_code" class="input"><option value="302" ${p.code !== 301 ? 'selected' : ''}>302 temporary</option><option value="301" ${p.code === 301 ? 'selected' : ''}>301 permanent</option></select></label>`;
  if (action === 'player') return `<label class="wide">Backgrounds for files without cover art (a folder on this drive)<input id="p_bg" class="input" value="${esc(p.placeholders || '')}" placeholder="/share/eric/placeholders"></label>`;
  if (action === 'challenge') return `<label class="dlg-check wide"><input type="checkbox" id="p_dl" ${p.downloads ? 'checked' : ''}> Also challenge direct file requests (downloads, embedded images and audio)</label>
    <div class="wide small hot">Breaks curl, download managers, media players, Range requests and hotlinked images: none of them can solve a puzzle. Leave it off to challenge only people opening a page.</div>`;
  if (action === 'preview') return `<label class="dlg-check wide"><input type="checkbox" id="p_off" ${p.off ? 'checked' : ''}> No link preview (crawlers get the plain file)</label>
    <label class="wide">Title<input id="p_title" class="input" value="${esc(p.title || '')}" placeholder="automatic"></label>
    <label class="wide">Description<input id="p_desc" class="input" value="${esc(p.description || '')}" placeholder="automatic"></label>
    <label>Colour<input id="p_color" class="input" value="${esc(p.color || '')}" placeholder="#3572a5"></label>
    <label>Card type<select id="p_kind" class="input">${[['', 'Automatic'], ['text', 'Code and text'], ['archive', 'Archive'], ['pdf', 'PDF'], ['audio', 'Audio'], ['warning', 'Caution'], ['file', 'Other file']].map(([v, l]) => `<option value="${v}" ${(p.kind || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="wide">Image instead of the card<input id="p_image" class="input" value="${esc(p.image || '')}" placeholder="https://… or /path/on/this/site.png"></label>`;
  return '';
}
function openRuleEditor(r) {
  r = Object.assign({ name: '', mount: '', patterns: [], action: 'deny', params: {}, enabled: 1, note: '' }, r || {});
  if (!D.serv) { loadServ().then(() => openRuleEditor(r)); return; }
  const protective = ['hide', 'deny', 'password', 'signed', 'ip_allow', 'geo_allow', 'geo_deny', 'hotlink'];
  openSheet(r.id ? 'Edit rule' : 'New access rule', r.id ? r.name : 'Rule', `
    <div class="form">
      <label class="wide">Name<input id="r_name" class="input" value="${esc(r.name)}" placeholder="e.g. Private client folders"></label>
      <label>Scope<select id="r_mount" class="input">${mountOpts(r.mount, true)}</select></label>
      <label>Action<select id="r_action" class="input">${Object.entries(D.serv.actions).map(([k, l]) => `<option value="${k}" ${r.action === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <div class="wide small dim" id="r_help">${esc(ACTION_HELP[r.action] || '')}</div>
      <label class="wide">Path patterns (one per line)<textarea id="r_pats" class="input" rows="3" placeholder="/clients/*&#10;*.psd">${esc(r.patterns.join('\n'))}</textarea></label>
      <div id="r_params" class="form wide" style="padding:0">${ruleParams(r.action, r.params)}</div>
      <label>Expires<span class="srow">${expiryFields('r', r.expires)}</span></label>
      <label class="dlg-check" style="align-self:end"><input type="checkbox" id="r_en" ${r.enabled ? 'checked' : ''}> Enabled</label>
      <label class="wide">Note<input id="r_note" class="input" value="${esc(r.note || '')}"></label>
      <label class="dlg-check wide"><input type="checkbox" id="r_purge" ${r.purge || (!r.id && protective.includes(r.action)) ? 'checked' : ''}> Purge matching files from Cloudflare’s cache</label>
    </div>`, `<button class="btn btn-primary" data-act="ruleSave" data-arg="${r.id || ''}">Save & apply</button>`, true);
}
window.openRuleEditor = openRuleEditor;
function readRule(id) {
  const action = $('#r_action').value;
  const params = {};
  if (action === 'password') {
    params.realm = $('#p_realm').value;
    params.users = [...document.querySelectorAll('#p_users > div')].map((row) => ({ user: row.querySelector('.p_user').value.trim(), password: row.querySelector('.p_pass').value })).filter((u) => u.user);
  } else if (action === 'ip_allow') params.ips = $('#p_ips').value;
  else if (action === 'geo_allow' || action === 'geo_deny') params.countries = $('#p_cc').value;
  else if (action === 'hotlink') params.domains = $('#p_domains').value;
  else if (action === 'cache') params.value = $('#p_cache').value;
  else if (action === 'redirect') { params.to = $('#p_to').value; params.code = $('#p_code').value; }
  else if (action === 'player') params.placeholders = $('#p_bg').value;
  else if (action === 'challenge') params.downloads = $('#p_dl').checked;
  else if (action === 'preview') {
    if ($('#p_off').checked) params.off = true;
    for (const [k, id] of [['title', 'p_title'], ['description', 'p_desc'], ['color', 'p_color'], ['kind', 'p_kind'], ['image', 'p_image']]) params[k] = $('#' + id).value;
  }
  if (REASON_ACTIONS.includes(action)) params.reason = $('#p_reason')?.value || '';
  return { id: id ? +id : undefined, name: $('#r_name').value, mount: $('#r_mount').value || null, action, patterns: $('#r_pats').value,
    params, expires: readExpiry('r'), enabled: $('#r_en').checked, note: $('#r_note').value, purge: $('#r_purge').checked };
}

Object.assign(ACT, {
  srvTab(t) { S.srvTab = t; store.set('srvTab', t); D.histView = null; render(true); },
  driveEdit(id) { driveEditor(id ? D.serv.mounts.find((m) => m.id === +id) : null); },
  fsBrowse(p) { fsBrowse(p); },
  fsPick(p) { $('#d_path').value = p.replace(/\\/g, '/'); $('#d_browse').innerHTML = ''; },
  async driveSave(id) {
    const body = { id: id ? +id : undefined, kind: $('#d_kind').value, name: $('#d_name').value, path: $('#d_path').value, prefix: $('#d_prefix') ? $('#d_prefix').value : '/',
      hosts: $('#d_hosts').value, cache: $('#d_cache').value, edge_cache: $('#d_edge') ? $('#d_edge').value : undefined, precompress: $('#d_pre').checked, transforms: $('#d_tf').checked, browse: $('#d_browse_on').checked,
      enabled: $('#d_en').checked, note: $('#d_note').value };
    if (body.kind === 'proxy') {
      body.strip = $('#d_strip').checked;
      body.gate = { mode: $('#g_mode').value, hours: +$('#g_hours').value || 12, public: $('#g_public').value,
        users: [...document.querySelectorAll('#g_users .g_row')].map((r) => ({ user: r.querySelector('.g_user').value.trim(), password: r.querySelector('.g_pass').value, totp: r.querySelector('.g_totp').checked })).filter((u) => u.user) };
      if (body.gate.mode === 'public') {
        const ok = await ask({ kicker: 'Public service', title: 'Anyone on the internet can open ' + (body.path || 'this service'), danger: true, ok: 'Make it public',
          text: 'Without the Theriac login, anyone with the URL sees what it shows. Only do this for services meant to be public.' });
        if (!ok) return;
      }
    }
    try {
      const r = await mutate('/api/serving/mount', body, 'Drive saved', true);
      closeSheet(); if (typeof loadDrives === 'function') loadDrives();
      if (r && r.enrol && r.enrol.length) {
        openSheet('Two-factor setup', 'Scan these now. They are shown only once.', r.enrol.map((x) => `<div style="margin:10px 0"><div class="h800">${esc(x.user)}</div>
          <div style="background:#fff;display:inline-block;padding:6px;border-radius:8px;width:190px">${x.qr}</div>
          <div class="small dim" style="word-break:break-all">${esc(x.secret)} · <button class="link" data-act="gCopy" data-arg="${esc(x.uri)}">copy otpauth link</button></div></div>`).join(''),
        '', true);
      }
    } catch { /* note shown */ }
  },
  gAddUser() { $('#g_users').insertAdjacentHTML('beforeend', gateUserRow({})); },
  gDelUser(_, el) { const row = el && el.closest('.g_row'); if (row) row.remove(); },
  gCopy(uri) { copy(uri, 'otpauth link'); },
  async driveDelete(id) {
    const m = D.serv.mounts.find((x) => x.id === +id);
    const ok = await ask({ kicker: 'Remove drive', title: 'Stop serving ' + m.name + '?', danger: true, ok: 'Remove', text: 'Caddy stops serving it and its rules are removed. The files on disk stay.' });
    if (ok) { try { await mutate('/api/serving/mount/delete', { id: +id }, 'Drive removed'); if (typeof loadDrives === 'function') loadDrives(); } catch { /* shown */ } }
  },
  ruleEdit(id) { openRuleEditor(id ? JSON.parse(JSON.stringify(D.serv.rules.find((r) => r.id === +id))) : null); },
  driveMaint(id) { const m = (D.serv?.mounts || []).find((x) => x.id === +id); if (m) openMaintEditor(m); },
  async maintSave(id) {
    const eta = $('#mt_eta').value;
    try {
      await mutate('/api/serving/maintenance', { id: +id, on: $('#mt_on').checked, code: +$('#mt_code').value, what: $('#mt_what').value,
        who: $('#mt_who').value, eta: eta ? new Date(eta).getTime() / 1000 : null, lan: $('#mt_lan').checked }, $('#mt_on').checked ? 'Maintenance on' : 'Maintenance off', true);
      closeSheet();
    } catch { /* shown */ }
  },
  async ruleSave(id) { try { await mutate('/api/serving/rule', readRule(id), 'Rule saved', true); closeSheet(); if (S.view === 'files' && typeof pollFiles === 'function') pollFiles(true); } catch { /* shown */ } },
  async ruleDelete(id) {
    const r = D.serv.rules.find((x) => x.id === +id);
    const ok = await ask({ kicker: 'Delete rule', title: r.name, danger: true, ok: 'Delete' });
    if (ok) { try { await mutate('/api/serving/rule/delete', { id: +id }, 'Rule deleted'); } catch { /* shown */ } }
  },
  async ruleToggle(id) {
    const r = JSON.parse(JSON.stringify(D.serv.rules.find((x) => x.id === +id)));
    r.enabled = !r.enabled;
    if (r.action === 'password') r.params.users = r.params.users.map((u) => ({ user: u.user }));
    try { await mutate('/api/serving/rule', r, r.enabled ? 'Rule enabled' : 'Rule disabled'); } catch { /* shown */ }
  },
  async ruleMove(arg) { const [id, d] = arg.split('|'); try { await mutate('/api/serving/rule/move', { id: +id, delta: +d }, 'Order changed'); } catch { /* shown */ } },
  pAddUser() { $('#p_users').insertAdjacentHTML('beforeend', '<div class="hrow mb-6"><input class="input p_user fill" placeholder="user"><input class="input p_pass fill" type="password" placeholder="password" autocomplete="new-password"></div>'); },
  async rulePreset() {
    const m = await pickFolder({ title: 'Only serve this folder: the rest of the drive answers 404', mount: (D.serv.mounts.find((x) => x.kind === 'files') || {}).id, path: '/' });
    if (!m) return;
    try {
      await mutate('/api/serving/rule', { name: 'Only ' + m.path, mount: m.mount, action: 'allow', patterns: [m.path.replace(/\/$/, '') + '/*'] }, '');
      await mutate('/api/serving/rule', { name: 'Hide everything else', mount: m.mount, action: 'hide', patterns: ['/*'] }, 'Only ' + m.path + ' is served now');
    } catch { /* shown */ }
  },
  // opens an error page in the Files editor; creates it from the default page if it doesn't exist
  async errorPageEdit(id, el) {
    const code = el.dataset.code;
    const mount = $('#s_emount').value, input = $('#' + id);
    if (!input.value.trim()) input.value = `/errors/${code}.html`;
    const path = input.value.trim().split(/\s+/)[0];  // the main page, not its fallbacks
    if (!mount) return note('Pick a drive first', { err: true });
    let text;  // the default page from static/errors/ (403, 404, 502 - the 502 one for every 5xx), copied to the drive
    try { const r = await fetch('/errors/' + (['403', '404'].includes(code) ? code : '502') + '.html', { cache: 'no-cache' }); if (!r.ok) throw new Error(); text = await r.text(); }
    catch { return note("Couldn't load the default page. Reload and try again.", { err: true }); }
    try { await post('/api/files/text', { mount, path, text, create: true }); note(`Created ${path}. Save the site settings to use it.`); }
    catch (e) { if (!/exists/.test(e.message)) return note(e.message, { err: true }); }
    openEditor(mount, path);
  },
  errorPagePreview(id) {
    const mount = $('#s_emount').value, path = $('#' + id).value.trim().split(/\s+/)[0];
    if (!mount || !path) return note('Pick a drive and a page first', { err: true });
    window.open(rawUrl(mount, path), '_blank', 'noopener');
  },
  async siteSave() {
    const enc2 = [$('#s_gzip').checked ? 'gzip' : null, $('#s_zstd').checked ? 'zstd' : null].filter(Boolean);
    try { await mutate('/api/serving/site', { error_mount: $('#s_emount').value, error_page: $('#s_epage').value, error_page_403: $('#s_epage403').value, error_page_500: $('#s_epage500').value, error_page_502: $('#s_epage502').value, error_page_503: $('#s_epage503').value, error_page_504: $('#s_epage504').value, error_page_maintenance: $('#s_epagemaint').value, error_assets: $('#s_eassets').value, unknown_host: $('#s_unknown').value, encode: enc2, nosniff: $('#s_nosniff').checked, hide_server: $('#s_hide').checked }, 'Site settings saved', true); } catch { /* shown */ }
  },
  async histView(id) {
    if (!id) { D.histView = null; return render(true); }
    try { const r = await get('/api/serving/history/' + id); D.histView = { id, content: r.content }; render(true); } catch (e) { note(e); }
  },
  async histRestore(id) {
    const ok = await ask({ kicker: 'Restore revision', title: 'Put revision #' + id + ' live?', ok: 'Restore', text: 'Caddy runs that config again. The next change rebuilds it from your current rules.' });
    if (!ok) return;
    try { const r = await post('/api/serving/rollback', { id: +id }); note(r.note); await loadServ(); render(true); } catch (e) { note(e); }
  },
  async srvApply() { try { const r = await post('/api/serving/apply', {}); note(r.changed ? 'Re-applied ' + r.sha : 'Already live'); await loadServ(); render(true); } catch (e) { note(e); } },
  async srvTest() {
    const q = { url: $('#t_url').value, ip: $('#t_ip').value, country: $('#t_cc').value, ua: $('#t_ua').value, referer: $('#t_ref').value };
    try { const r = await get('/api/serving/test?' + new URLSearchParams(q)); D.testRes = Object.assign(r, { url: q.url, ip: q.ip, cc: q.country, ua: q.ua, ref: q.referer }); render(true); } catch (e) { note(e); }
  },
});

/* ================================================================== blacklist */

function blValueHint() {
  const k = $('#bl_kind') && $('#bl_kind').value, v = $('#bl_value');
  if (!v) return;
  const lists = { agent: D.serv?.agent_classes, browser: D.serv?.browsers, os: D.serv?.oses };
  const dl = $('#bl_list');
  dl.innerHTML = (lists[k] || (k === 'country' ? ['CN', 'RU', 'KP', 'T1', 'XX'] : [])).map((x) => `<option value="${esc(x)}">`).join('');
  v.placeholder = { ip: '203.0.113.7', cidr: '198.51.100.0/24', country: 'two letters, e.g. RU', asn: 'e.g. 14061', ua_contains: 'text in the user agent', ua_regex: 'regex (RE2)',
    agent: 'bots / previews / players / empty', browser: 'e.g. Firefox', os: 'e.g. Android', referer: 'example.com', path: '*.php or /wp-*' }[k] || '';
}
function vBlacklist() {
  const V = D.serv;
  if (!V) return loading('Querying active IP blacklist', { source: 'blacklist table & Cloudflare sync', detail: 'Fetching blocked client CIDRs, expiry timers and enforcement reasons' });
  const now = Date.now() / 1000;
  const act = (b) => b.enabled && (!b.expires || b.expires > now);
  const f = S.blFilter;
  let list = V.blacklist.filter((b) => f === 'all' || (f === 'active' && act(b)) || (f === 'auto' && b.source === 'autoban') || (f === 'expired' && b.expires && b.expires < now) || (f === 'Off' && !b.enabled));
  if (S.blQ) list = list.filter((b) => (b.value + ' ' + (b.note || '') + ' ' + b.kind).toLowerCase().includes(S.blQ));
  const edge = V.edge || {};
  const canManage = meCan('serving.blacklist');
  const rows = list.map((b) => ({ attrs: `data-menu="blockEntry" data-arg="${b.id}"`, cells: [cell(V.bl_kinds[b.kind] || b.kind, 'dim'), cell(b.value + (b.kind === 'country' ? ' · ' + cname(b.value) : ''), 'h800'), cell(b.action, b.action === 'block' ? '' : 'dim'), cell(b.scope, 'dim'),
    cell(fmt.n(b.hits), 'r' + (b.hits ? ' h800' : ' dim')), cell(b.last_hit ? fmt.ago(b.last_hit) : '–', 'dim'), cell(b.source || '', b.source === 'autoban' ? 'hot' : 'dim'),
    cell(fmt.dt(b.created), 'dim'), cell(b.expires ? (b.expires > now ? fmt.dur(b.expires - now) + ' left' : 'expired') : 'never', b.expires && b.expires < now ? 'hot' : 'dim'), cell(b.note || '', 'dim', b.note),
    hcell(canManage ? `<button class="pill ${b.enabled ? 'On' : ''}" data-act="blToggle" data-arg="${b.id}">${b.enabled ? 'On' : 'Off'}</button> <button class="pill" data-act="rowMenu" aria-label="Blocklist entry actions">⋯</button> <button class="pill danger" data-act="blDelete" data-arg="${b.id}" aria-label="Delete blocklist entry">✕</button>` : '')] }));
  const kinds = Object.entries(V.bl_kinds);
  const scanners = (D.stats?.scanners || []).filter((s) => !V.blacklist.some((b) => b.value === s.k && act(b))).slice(0, 12);
  const caps = D.cf?.caps || {};
  const ab = D.me?.autoban || {};
  const edgeStatus = edge.unblock_pending ? (edge.error ? 'Unblock awaiting Cloudflare' : 'Unblock syncing to Cloudflare…')
    : edge.ok ? 'Synced · Last ' + fmt.ago(edge.ts) : edge.disabled ? 'Sync disabled'
    : caps.lists?.ok === false || caps.waf?.ok === false ? 'Needs token permissions' : edge.error ? 'Not synced' : 'Checking…';
  return `<div class="split" style="grid-template-columns:1fr 330px"><section class="aside">
    <div class="tbar">
      <select id="bl_kind" class="input fs-12 p-4">${kinds.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
      <input id="bl_value" class="input w-190 fs-125 px-8 py-5" list="bl_list" placeholder="203.0.113.7"><datalist id="bl_list"></datalist>
      <select id="bl_action" class="input fs-12 p-4"><option value="block">block</option><option value="challenge">challenge (edge)</option></select>
      <select id="bl_scope" class="input fs-12 p-4"><option value="both">origin + edge</option><option value="origin">origin only</option><option value="edge">edge only</option></select>
      <span class="d-flex gap-4">${expiryFields('bl', null)}</span>
      <input id="bl_note" class="input w-130 fs-125 px-8 py-5" placeholder="note">
      <button class="pill on" data-act="blAdd">Add</button><button class="pill" data-act="blImport">Import list…</button>
    </div>
    <div class="tbar" style="padding:6px 18px">${[['active', 'Active'], ['auto', 'Auto-bans'], ['expired', 'Expired'], ['Off', 'Disabled'], ['all', 'All']].map(([k, l]) => `<button class="pill ${f === k ? 'On' : ''}" data-act="blFilter" data-arg="${k}">${l}</button>`).join('')}
      <input id="blq" class="input" placeholder="filter…" value="${esc(S.blQ)}" style="width:160px;font-size:12px;padding:4px 7px"><div class="grow"></div>
      <span class="small dim">${fmt.n(V.blacklist.filter(act).length)} active · LAN / private addresses are never blocked · hits = blocked requests seen at the origin</span></div>
    ${table('bl', [{ t: 'Type', w: 140 }, { t: 'Value', w: 220 }, { t: 'Action', w: 70 }, { t: 'Where', w: 70 }, { t: 'Hits', w: 60, a: 'r' }, { t: 'Last hit', w: 80 }, { t: 'Source', w: 70 },
      { t: 'Added', w: 110 }, { t: 'Expires', w: 90 }, { t: 'Note', w: 200 }, { t: '', w: 130 }], rows, { empty: 'Nothing here. Add an entry above, or right-click a client in Requests / Security.' })}
  </section>
  <aside class="aside">
    <div class="pad"><div class="cap red">Cloudflare Edge...</div><h5>${esc(edgeStatus)}</h5></div>
    <div class="small px-16 pt-0 pb-10">
      ${edge.ok && !edge.unblock_pending ? `${fmt.n(edge.ips)} IPs and ranges · ${fmt.n(edge.rules)} WAF rules${edge.overflow ? ' · <span class="hot">expression too long, some entries origin-only</span>' : ''}` : `<span class="dim">${esc(edge.error || '')}${edge.retry_in ? ' · Automatic retry scheduled' : ''}</span>`}
      <p class="logline"></p>
      ${['lists', 'waf', 'purge'].map((k) => caps[k] ? `<div class="logline"><span>${esc({ lists: 'IP list:', waf: 'WAF custom rules:', purge: 'Cache purge:' }[k])}</span><span class="${caps[k].ok ? '' : 'hot'}">${caps[k].ok ? 'Ok' : caps[k].ok === false ? 'missing' : 'untested'}</span></div>` : '').join('')}
      ${(caps.lists && !caps.lists.ok) || (caps.waf && !caps.waf.ok) ? `<p>Add to the API token (dash.cloudflare.com › My Profile › API Tokens › edit): <b>${esc(D.cf.perms.lists)}</b>, <b>${esc(D.cf.perms.waf)}</b>, <b>${esc(D.cf.perms.purge)}</b>.</p>` : ''}
      <div class="act-row"><button class="btn btn-secondary" data-act="cfSync">Sync now</button><button class="btn btn-secondary" data-act="cfRecheck">Re-check</button></div>
    </div>
    <div class="sect"><span class="cap">Auto-ban</span><span class="small ${ab.enabled ? '' : 'hot'}">${ab.enabled ? 'On' : 'Off'}</span></div>
    <div style="padding:0 16px 8px" class="small dim">${ab.enabled ? `IPs probing ${ab.probes} distinct paths (.env, wp-login…) within ${ab.window_minutes} min can be banned for ${ab.ban_hours} h.` : 'Scanners are not banned automatically.'} <button class="link" data-act="pageSheet" data-arg="autoban">(click to change)</button></div>
    <div class="sect"><span class="cap">Challenger</span><span class="small ${D.me?.bots ? '' : 'dim'}">${D.me?.bots ? 'On' : 'Off'}</span></div>
    <div style="padding:0 16px 8px" class="small dim">${D.me?.bots ? 'Challenge suspicious requests with an Anubis Bot-Maze.' : `Optional: make browsers solve a puzzle before serving your domain.`} ${meOwner() ? '<button class="link" data-act="go" data-arg="challenger">(open challenger tab)</button>' : ''}</div>
    <div class="sect"><span class="cap">Top scanners (${esc(rangeLabel())})</span></div>
    <div class="loglines">${scanners.map((s) => `<div class="logline"><span title="${esc(s.agent || '')}">${esc(s.k)} ${esc(s.country || '')} · ${fmt.n(s.scan)} probes</span><span><button class="link" data-act="blQuick" data-arg="${esc('ip|' + s.k + '|86400')}">ban 24 h</button> · <button class="link" data-act="blQuick" data-arg="${esc('ip|' + s.k + '|')}">ban</button></span></div>`).join('') || '<div class="logline"><span class="dim">No Scanners – The seas are calm, too calm...</span><span></span></div>'}</div>
  </aside></div>`;
}
Object.assign(ACT, {
  blFilter(f) { S.blFilter = f; render(true); },
  async blAdd() {
    const body = { kind: $('#bl_kind').value, value: $('#bl_value').value, action: $('#bl_action').value, scope: $('#bl_scope').value, expires: readExpiry('bl'), note: $('#bl_note').value };
    if (!body.value.trim()) return note('Enter what to block');
    try { await mutate('/api/serving/bl', body, 'Blocked ' + body.value); } catch { /* shown */ }
  },
  async blQuick(arg) {
    const [kind, value, secs] = arg.split('|');
    try { await mutate('/api/serving/bl', { kind, value, expires: secs ? Date.now() / 1000 + +secs : null, note: 'Blocked through Theriac-UI' }, 'Blocked ' + value); } catch { /* shown */ }
  },
  blToggle(id) {
    const b = D.serv?.blacklist.find((x) => x.id === +id);
    if (b) return setBlockEnabled(id, !b.enabled);
  },
  blEdit(id) {
    const b = D.serv?.blacklist.find((x) => x.id === +id);
    if (!b || !meCan('serving.blacklist')) return;
    const options = (pairs, selected) => pairs.map(([v, label]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
    const at = b.expires ? new Date(b.expires * 1000) : null;
    const local = at ? new Date(+at - at.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/:00$/, '') : '';
    openSheet('Blocklist', 'Edit entry', `<div class="form">
      <label>Type<select class="input" id="ble_kind">${options(Object.entries(D.serv.bl_kinds), b.kind)}</select></label>
      <label>Value<input class="input" id="ble_value" value="${esc(b.value)}"></label>
      <label>Action<select class="input" id="ble_action">${options([['block', 'Block'], ['challenge', 'Challenge (edge)']], b.action)}</select></label>
      <label>Where<select class="input" id="ble_scope">${options([['both', 'Origin + edge'], ['origin', 'Origin only'], ['edge', 'Edge only']], b.scope)}</select></label>
      <label>Expires (blank means never)<input class="input" id="ble_expires" type="datetime-local" step="1" value="${local}"></label>
      <label class="wide">Note<input class="input" id="ble_note" maxlength="300" value="${esc(b.note || '')}"></label>
    </div>`, `<button class="btn btn-primary" data-act="blSave" data-arg="${b.id}" data-expires="${b.expires || ''}">Save</button>`);
  },
  async blSave(id, button) {
    if (!meCan('serving.blacklist')) return;
    const sheet = button.closest('#sheet');
    const at = $('#ble_expires');
    if (!at.reportValidity()) return;
    const expires = at.value === at.defaultValue ? +button.dataset.expires || null : at.value ? new Date(at.value).getTime() / 1000 : null;
    const body = { id: +id, kind: $('#ble_kind').value, value: $('#ble_value').value, action: $('#ble_action').value,
      scope: $('#ble_scope').value, expires, note: $('#ble_note').value };
    if (!body.value.trim()) return note('Enter what to block');
    button.disabled = true;
    try {
      await mutate('/api/serving/bl', body, 'Blocklist entry updated');
      if (sheet.isConnected) closeSheet();
    } catch { /* shown */ }
    finally { button.disabled = false; }
  },
  async blDelete(id) { try { await mutate('/api/serving/bl/delete', { ids: [+id] }, 'Removed'); } catch { /* shown */ } },
  blImport() {
    openSheet('Import to the blocklist', 'Paste a list', `<div class="form">
      <label>Type<select id="bi_kind" class="input">${Object.entries(D.serv.bl_kinds).map(([k, l]) => `<option value="${k}" ${k === 'ip' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Expires<span class="srow">${expiryFields('bi', null)}</span></label>
      <label class="wide">One entry per line (# starts a comment)<textarea id="bi_text" class="input" rows="10" placeholder="203.0.113.7&#10;198.51.100.0/24  # scanner range"></textarea></label>
      <label class="wide">Note<input id="bi_note" class="input" value="import ${new Date().toISOString().slice(0, 10)}"></label></div>`,
    '<button class="btn btn-primary" data-act="blImportGo">Import</button>');
  },
  async blImportGo(_, __, ___, confirmSelf = false) {
    try {
      const body = { kind: $('#bi_kind').value, text: $('#bi_text').value, note: $('#bi_note').value, expires: readExpiry('bi'), scope: 'both' };
      if (confirmSelf) body.confirm_self = true;
      let r;
      try { r = await post('/api/serving/bl/bulk', body); } catch (e) {
        if (!e.data?.self_ban || confirmSelf) throw e;
        if (await confirmSelfBan(e.data.self_ban)) return ACT.blImportGo(_, __, ___, true);
        return note('Nothing imported');
      }
      note('Imported ' + r.added + (r.errors.length ? ', ' + r.errors.length + ' rejected' : ''));
      if (r.errors.length) { closeSheet(); await loadServ(); render(true); await ask({ kicker: 'Blocklist import', title: r.errors.length + ' entries were rejected', html: '<pre class="code" style="max-height:240px;overflow:auto">' + esc(r.errors.join(String.fromCharCode(10))) + '</pre>', ok: 'Close' }); return; }
      closeSheet(); await loadServ(); render(true);
    } catch (e) { note(e.message, { err: true }); }
  },
  async cfSync() { try { await post('/api/cloudflare/sync', {}); note('Cloudflare sync queued'); setTimeout(() => { loadServ().then(refreshControl); }, 6000); } catch (e) { note(e); } },
  async cfRecheck() { D.cf = null; render(true); await loadCf(); render(true); },
});
async function setBlockEnabled(id, enabled) {
  if (!meCan('serving.blacklist')) return;
  try {
    await mutate('/api/serving/bl/toggle', { id: +id, enabled }, enabled ? 'Enabled' : 'Entry disabled');
    if (!enabled && D.serv?.edge?.unblock_pending) {
      setTimeout(() => { if (S.view === 'blacklist') loadServ().then(refreshControl); }, 5000);
    }
  } catch { /* shown */ }
}
MENUS.blockEntry = (id) => {
  const b = D.serv?.blacklist.find((x) => x.id === +id);
  if (!b || !meCan('serving.blacklist')) return null;
  return { kicker: 'Blocklist', title: b.value, items: [
    b.enabled ? item('Unblock', '', () => setBlockEnabled(id, false), { icon: 'shield' })
      : !b.expires || b.expires > Date.now() / 1000 ? item('Enable', '', () => setBlockEnabled(id, true), { icon: 'shield' }) : null,
    item('Edit', '', () => ACT.blEdit(id), { icon: 'pencil' }),
    b.kind === 'ip' ? item('Report on AbuseIPDB', '↗', () => window.open('https://www.abuseipdb.com/report?ip=' + enc(b.value), '_blank', 'noopener,noreferrer'), { icon: 'external-link' }) : null,
    b.kind === 'ip' && canSeeView('requests') ? item('Show its requests', '', () => ACT.filterIp(b.value), { icon: 'activity' }) : null,
    item('Copy value', '', () => copy(b.value, 'value'), { sep: true, icon: 'copy' }),
  ].filter(Boolean) };
};
function ipRange(ip) {
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::/48';
  const p = ip.split('.'); return p.length === 4 ? p.slice(0, 3).join('.') + '.0/24' : ip;
}
const baseIpMenu = MENUS.ip;
MENUS.ip = (ip) => {
  const m = baseIpMenu(ip);
  if (!meCan('serving.blacklist')) return m;
  m.items = m.items.filter((i) => !/Caddy block rule|WAF expression/.test(i.label)).concat([
    item('Block ' + ip, '', () => ACT.blQuick('ip|' + ip + '|'), { sep: true, danger: true }),
    item('Block for 24 hours', '', () => ACT.blQuick('ip|' + ip + '|86400'), { danger: true }),
    item('Block range ' + ipRange(ip), '', () => ACT.blQuick('cidr|' + ipRange(ip) + '|'), { danger: true }),
  ]);
  return m;
};
const baseReqMenu = MENUS.req;
MENUS.req = (id) => {
  const m = baseReqMenu(id);
  const r = (D.req?.rows || []).find((x) => x.id === +id);
  if (!m || !r || !meCan('serving.blacklist')) return m;
  m.items = m.items.filter((i) => !/Caddy block rule/.test(i.label)).concat([
    item('Block client ' + r.ip, '', () => ACT.blQuick('ip|' + r.ip + '|'), { sep: true, danger: true }),
    item('Block range ' + ipRange(r.ip), '', () => ACT.blQuick('cidr|' + ipRange(r.ip) + '|'), { danger: true }),
    r.ua ? item('Block this user agent', '', () => ACT.blQuick('ua_contains|' + r.ua.slice(0, 120) + '|'), { danger: true }) : null,
    r.country && CC_RE.test(r.country) ? item('Block country ' + r.country, '', () => ACT.blQuick('country|' + r.country + '|'), { danger: true }) : null,
  ].filter(Boolean));
  return m;
};

/* ================================================================== links */

function vLinks() {
  const V = D.serv;
  if (!V) return loading('Querying short links & analytics', { source: 'links table', detail: 'Loading active short URLs, target destinations, hit counts and expiry dates' });
  const rows = V.links.map((l) => ({ cells: [cell(l.code, 'h800'), pathCell(l.short), pathCell(l.url || l.path, l.url ? '' : mName(l.mount) + ':', l.target), cell(Object.entries(l.mods || {}).map(([k, v]) => k + '=' + v).join(' '), 'dim'),
    cell(fmt.n(l.clicks) + (l.max_clicks ? ' / ' + fmt.n(l.max_clicks) : ''), 'r h800'), cell(l.last_click ? fmt.ago(l.last_click) : '–', 'dim'),
    cell(l.status, l.status === 'active' ? '' : 'hot'), cell(l.expires ? fmt.dt(l.expires) : 'never', 'dim'), cell(l.note || '', 'dim'),
    hcell(`<button class="pill" data-act="fcopy" data-arg="${esc(l.short)}">Copy</button> <button class="pill" data-act="linkAlias" data-arg="${esc(l.code)}" title="Another random short code for the same target">Alias</button> <button class="pill" data-act="linkEdit" data-arg="${esc(l.code)}">Edit</button> <button class="pill" data-act="linkStats" data-arg="${esc(l.code)}">Clicks</button> <button class="pill danger" data-act="linkDelete" data-arg="${esc(l.code)}">✕</button>`)] }));
  return `<div style="flex:1;min-height:0;display:flex;flex-direction:column">
    <div class="tbar"><span class="small dim">Short links are logged 302 redirects Cloudflare does not cache, so every click is counted. They can carry modifiers (<code>?w= ?h= ?fit= ?fm= ?q=</code> resize/convert images, <code>?dl=1</code> download, <code>?ver=N</code> old version, <code>?v=</code> cache-bust, <code>?t=</code> tracking tag), expire, or stop after N clicks.</span>
      <div class="grow"></div>${meCan('system.settings') ? sheetBtn('links') : ''}<button class="pill on" data-act="linkEdit" data-arg="">New link</button></div>
    ${table('links', [{ t: 'Code', w: 90 }, { t: 'Short URL', w: 155 }, { t: 'Target', w: 300, flex: true }, { t: 'Modifiers', w: 150 }, { t: 'Clicks', w: 80, a: 'r' }, { t: 'Last', w: 80 },
      { t: 'Status', w: 80 }, { t: 'Expires', w: 110 }, { t: 'Note', w: 205, flex: true }, { t: '', w: 290 }], rows, { fit: true, empty: 'No links yet. In Files, select a file and use Share…' })}</div>`;
}
function linkBase() {
  const lm = $('#l_kind') && $('#l_kind').value === 'url' ? null : D.serv?.mounts.find((m) => m.id === +($('#l_mount') || {}).value);
  if (!lm) return ($('#l_url') || {}).value || '';
  const host = (lm.hosts.find((h) => h.startsWith('cdn.')) || lm.hosts[0]);
  return 'https://' + host + (lm.prefix === '/' ? '' : lm.prefix) + encodeURI(($('#l_path') || {}).value || '/');
}
function linkMods() {
  const mods = {};
  ['w', 'h', 'q', 'ver', 'v', 't'].forEach((k) => { const el = $('#m_' + k); if (el && el.value.trim()) mods[k] = el.value.trim(); });
  ['fit', 'fm'].forEach((k) => { const el = $('#m_' + k); if (el && el.value) mods[k] = el.value; });
  if ($('#m_dl') && $('#m_dl').checked) mods.dl = '1';
  return mods;
}
function linkPreview() {
  const box = $('#l_preview'); if (!box) return;
  const q = new URLSearchParams(linkMods()).toString();
  const u = linkBase() + (q ? (linkBase().includes('?') ? '&' : '?') + q : '');
  box.textContent = u;
  const ext = $('#l_kind') && $('#l_kind').value === 'url';
  document.querySelectorAll('.l-int').forEach((x) => { x.style.display = ext ? 'none' : ''; });
  document.querySelectorAll('.l-ext').forEach((x) => { x.style.display = ext ? '' : 'none'; });
}
// default lifetime of a new share link (Links › Settings; 0 = never)
const shareSeconds = () => Math.round(((D.me && D.me.links && D.me.links.default_days) ?? 7) * 86400) || null;
function randomCode(n = 7) { // no look-alikes (0/O, 1/l/I)
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint32Array(n));
  return [...r].map((x) => abc[x % abc.length]).join('');
}
function openLinkEditor(o, retried) {
  // one load attempt only: retrying on failure re-requested /api/serving forever for accounts without access
  if (!D.serv) { if (!retried) loadServ().then(() => openLinkEditor(o, true)); return; }
  const l = o && o.code ? o : Object.assign({ code: '', mount: (o && o.mount) || (D.serv.mounts.find((m) => m.kind === 'files') || {}).id, path: (o && o.path) || '/', url: '', mods: {}, max_clicks: null, expires: null, note: '' }, o || {});
  const md = l.mods || {};
  const sel = (id, vals, cur) => `<select id="${id}" class="input">${vals.map(([v, t]) => `<option value="${v}" ${String(cur || '') === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  openSheet(l.code ? 'Edit link' : 'Share', l.code ? '/l/' + l.code : (l.path || 'New link'), `
    <div class="share-dialog-layout">
      <!-- Direct & Target info -->
      <div class="share-card share-target-card">
        <div class="share-card-head">
          <div class="cap">Share target</div>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <label style="flex:1;min-width:140px">Target type<select id="l_kind" class="input smt-1"><option value="file" ${l.url ? '' : 'selected'}>File / folder on drive</option>${!D.me || (D.me.capabilities || []).includes('serving.links') ? `<option value="url" ${l.url ? 'selected' : ''}>External URL</option>` : ''}</select></label>
            <label class="l-int" style="flex:1;min-width:140px">Drive<select id="l_mount" class="input smt-1">${mountOpts(l.mount)}</select></label>
          </div>
          <label class="wide l-int smt-2">Path<input id="l_path" class="input" value="${esc(l.path || '')}" style="margin-top:3px"></label>
          <label class="wide l-ext" style="display:none;margin-top:6px">URL<input id="l_url" class="input" value="${esc(l.url || '')}" placeholder="https://…" style="margin-top:3px"></label>
        </div>
        <div class="share-url-box smt-2">
          <div class="code small ell" id="l_preview" style="flex:1;padding:8px 10px"></div>
          <button class="btn btn-secondary" data-act="linkCopyDirect" style="flex:none">Copy direct link</button>
        </div>
      </div>

      <!-- Short tracked link options -->
      <div class="share-card">
        <div class="share-card-head">
          <div class="cap">Short link</div>
          <div class="small dim">Counts clicks and can expire.</div>
        </div>
        <div class="share-grid smt-2">
          <label>Short code
            <span class="srow"><input id="l_code" class="input" value="${esc(l.code || '')}" placeholder="Auto-generated" style="flex:1"><button class="pill" data-act="linkRandom" title="Random code">🎲 Random</button></span>
          </label>
          <label>Expiration
            <span class="srow">${expiryFields('l', l.expires, l.code ? null : shareSeconds())}</span>
          </label>
          <label>Max clicks
            <input id="l_max" class="input" value="${esc(l.max_clicks || '')}" placeholder="Unlimited">
          </label>
          <label>Internal note
            <input id="l_note" class="input" value="${esc(l.note || '')}" placeholder="Optional reminder">
          </label>
        </div>
        <div class="smt-2">
          <label class="dlg-check" style="cursor:pointer;display:inline-flex;gap:6px;align-items:center;font-size:12.5px"><input type="checkbox" id="m_dl" ${md.dl ? 'checked' : ''}> Force file download (instead of inline display)</label>
        </div>
      </div>

      <!-- Signed time-limited link -->
      <div class="share-card l-int">
        <div class="share-card-head">
          <div class="cap">Signed link</div>
          <div class="small dim">Opens paths that allow signed links only.</div>
        </div>
        <div class="d-flex gap-8 items-center mt-8 f-wrap">
          ${sel('l_signdur', [['3600', 'for 1 hour'], ['86400', 'for 24 hours'], ['604800', 'for 7 days'], ['2592000', 'for 30 days']], ['3600', '86400', '604800', '2592000'].includes(String(shareSeconds())) ? String(shareSeconds()) : '604800')}
          <button class="btn btn-secondary" data-act="linkSign">Create signed link</button>
        </div>
        <div class="code small" id="l_signed" style="margin-top:8px;display:none"></div>
      </div>

      <!-- Optional image & CDN transformations -->
      <details class="share-card share-modifiers-card">
        <summary style="cursor:pointer;font-weight:700;font-size:12px;color:var(--color-text)">Image &amp; CDN modifiers <span class="small dim">(Resize, format conversion, cache-bust)</span></summary>
        <div class="share-grid smt-3">
          <label>Width<input id="m_w" class="input" value="${esc(md.w || '')}" placeholder="px"></label>
          <label>Height<input id="m_h" class="input" value="${esc(md.h || '')}" placeholder="px"></label>
          <label>Fit${sel('m_fit', [['', 'inside (default)'], ['cover', 'cover (crop)'], ['contain', 'contain (pad)'], ['fill', 'fill (stretch)']], md.fit)}</label>
          <label>Format${sel('m_fm', [['', 'original'], ['webp', 'WebP'], ['avif', 'AVIF'], ['jpeg', 'JPEG'], ['png', 'PNG']], md.fm)}</label>
          <label>Quality<input id="m_q" class="input" value="${esc(md.q || '')}" placeholder="1–100"></label>
          <label>Version<input id="m_ver" class="input" value="${esc(md.ver || '')}" placeholder="old version number"></label>
          <label>Cache-bust<input id="m_v" class="input" value="${esc(md.v || '')}" placeholder="?v="></label>
          <label>Tracking tag<input id="m_t" class="input" value="${esc(md.t || '')}" placeholder="?t=social"></label>
        </div>
      </details>
    </div>`, `<button class="btn btn-primary" data-act="linkSave" data-arg="${esc(l.code || '')}">${l.code ? 'Save link' : 'Create short link'}</button>`, true);
  linkPreview();
}
window.openLinkEditor = openLinkEditor;
Object.assign(ACT, {
  linkEdit(code) { openLinkEditor(code ? JSON.parse(JSON.stringify(D.serv.links.find((l) => l.code === code))) : null); },
  async linkSave(orig) {
    const ext = $('#l_kind').value === 'url';
    const body = { original_code: orig || undefined, code: $('#l_code').value.trim(), mount: ext ? null : +$('#l_mount').value, path: ext ? '' : $('#l_path').value,
      url: ext ? $('#l_url').value : '', mods: linkMods(), max_clicks: $('#l_max').value || null, expires: readExpiry('l'), note: $('#l_note').value };
    try {
      const r = await mutate('/api/serving/link', body, 'Link saved');
      const l = (D.serv.links || []).find((x) => x.code === r.result);
      if (l) copy(l.short, 'short link');
      closeSheet(); if (S.view === 'files' && typeof pollFiles === 'function') pollFiles(true);
    } catch { /* shown */ }
  },
  linkCopyDirect() { copy($('#l_preview').textContent, 'direct link'); },
  linkRandom() { const el = $('#l_code'); if (el) { el.value = randomCode(); el.focus(); } },
  async linkAlias(code) { // another random short code for the same target (default lifetime)
    try {
      const r = await mutate('/api/serving/link/alias', { code }, 'Alias created');
      const l = (D.serv.links || []).find((x) => x.code === r.result);
      if (l) copy(l.short, 'alias link');
    } catch { /* shown */ }
  },
  async linkSign() {
    try {
      const r = await post('/api/serving/sign', { mount: +$('#l_mount').value, path: $('#l_path').value, seconds: +$('#l_signdur').value, mods: linkMods() });
      $('#l_signed').textContent = r.url + '  (valid until ' + fmt.dt(r.expires) + ')';
      copy(r.url, 'signed link');
    } catch (e) { note(e.message, { err: true }); }
  },
  async linkDelete(code) { const ok = await ask({ kicker: 'Delete link', title: '/l/' + code, danger: true, ok: 'Delete', text: 'The short URL stops working.' }); if (ok) { try { await mutate('/api/serving/link/delete', { code }, 'Link deleted'); } catch { /* shown */ } } },
  linkStats(code) { showRequests({ q: '/l/' + code, ipFilter: '' }); },
});

/* ================================================================== alerts */

function vAlerts() {
  const A = D.alerts;
  if (!A) return loading('Querying alert log & webhook rules', { source: 'alert table & webhooks config', detail: 'Loading open/acknowledged health alerts, thresholds and notification targets' });
  const list = A.alerts.filter((a) => S.alFilter === 'all' || !a.ack);
  const silenced = new Set(A.config.silenced_alerts || []);
  const canSilence = meCan('alerts.config');
  const sevCls = (s) => s === 'info' ? 'dim' : s === 'warning' ? 'warn' : 'hot';
  const rows = list.map((a) => ({ attrs: `data-menu="alertEntry" data-arg="${a.id}"`, cells: [cell(fmt.dt(a.ts), 'dim'), hcell(`<span class="acc ${sevCls(a.severity)}">${esc(a.severity)}</span>`), cell(a.kind, 'dim'), cell(a.title, 'h800', a.title),
    cell(a.detail, 'dim', a.detail), cell(a.sent === 1 ? 'sent' : a.sent === 2 ? 'not mailed' : A.config.configured ? 'pending' : '–', 'dim'),
    hcell(`${a.ack ? '<span class="dim small">done</span>' : `<button class="pill" data-act="alAck" data-arg="${a.id}">Done</button>`} ${canSilence && a.key ? `<button class="pill" data-act="alSilence" data-arg="${esc(a.key)}" title="${silenced.has(a.key) ? 'Restore alert e-mail choice' : 'Silence this alert key'}">${silenced.has(a.key) ? 'Restore' : 'Silence'}</button>` : ''}`)] }));
  const c = A.config, hooks = (c.webhooks || []).map((h) => h.host), can = meCan('alerts.config');
  // delivery state sits in the toolbar: a plain line once set up, a banner that opens the settings while nothing is
  const state = c.configured || hooks.length
    ? `<span class="small dim ell" style="flex:1">${c.configured ? `E-mailed to ${esc(c.to.join(', '))} via ${c.provider === 'smtp' ? 'SMTP' : 'Resend'} · ${esc(c.min_severity)} and above` : ''}${c.configured && hooks.length ? ' · ' : ''}${hooks.length ? 'Sent to ' + esc(hooks.join(', ')) : ''}</span>`
    : can ? `<button class="al-banner" data-act="pageSheet" data-arg="delivery">${icon('triangle-alert', 'sm')}Action needed! Click to configure e-mail delivery</button>`
      : '<span class="al-banner">E-mail delivery is not set up. Ask the owner.</span>';
  return `<div class="split" style="grid-template-columns:1fr"><section class="aside">
    <div class="tbar">${[['open', 'Open'], ['all', 'All']].map(([k, l]) => `<button class="pill ${S.alFilter === k ? 'On' : ''}" data-act="alFilter" data-arg="${k}">${l}</button>`).join('')}
      ${state}<button class="pill" data-act="alAckAll">Mark all done</button>${can ? sheetBtn('delivery', 'Delivery') : ''}</div>
    ${table('alerts', [{ t: 'When', w: 110 }, { t: 'Level', w: 80 }, { t: 'Kind', w: 80 }, { t: 'Alert', w: 320 }, { t: 'Detail', w: 360 }, { t: 'Delivery', w: 110 }, { t: '', w: 145 }], rows,
      { empty: 'No open alerts. Failed logins, auto-bans, outages, low disk space and error spikes show up here.' })}</section></div>`;
}
MENUS.alertEntry = (id) => {
  const a = D.alerts?.alerts.find((x) => x.id === +id);
  if (!a) return null;
  const silenced = (D.alerts.config.silenced_alerts || []).includes(a.key);
  return { kicker: 'Alert', title: a.title, items: [
    !a.ack && meCan('alerts.ack') ? item('Mark done', '', () => ACT.alAck(id), { icon: 'check' }) : null,
    a.key && meCan('alerts.config') ? item(silenced ? 'Restore notifications' : 'Silence notifications', '', () => ACT.alSilence(a.key)) : null,
    item('Copy alert', '', () => copy([a.title, a.detail].filter(Boolean).join('\n'), 'alert'), { icon: 'copy' }),
  ].filter(Boolean) };
};
Object.assign(ACT, {
  alFilter(f) { S.alFilter = f; render(true); },
  async alAck(id) { try { await post('/api/alerts/ack', { ids: [+id] }); VIEW_REFRESH.alerts(); } catch (e) { note(e.message, { err: true }); } },
  async alAckAll() { try { await post('/api/alerts/ack', { ids: 'all' }); VIEW_REFRESH.alerts(); } catch (e) { note(e.message, { err: true }); } },
  async alSilence(key) {
    try {
      const silenced = !(D.alertsCfg?.silenced_alerts || D.alerts?.config?.silenced_alerts || []).includes(key);
      const r = await post('/api/alerts/silence', { key, silenced });
      D.alerts = r; D.alertsCfg = r.config;
      note(silenced ? 'Alert silenced' : 'Alert restored'); render(true);
    } catch (e) { note(e.message, { err: true }); }
  },
});
NAV_BADGES.push(() => {
  const L = D.live || {};
  const al = L.alerts || {};
  const n = (al.critical || 0) + (al.warning || 0);
  return { badges: { alerts: n ? String(n) : al.info ? String(al.info) : '', blacklist: L.blacklist ? fmt.n(L.blacklist) : '' }, alerts: { alerts: n > 0 } };
});

/* ================================================================== page settings
   Each section that used to live on Settings is a rows() function. Account security stays on Settings › Account;
   the rest opens in a sheet from the page it configures. Sheets sit outside #main, so a poll never redraws a
   half-typed form. Every section shows only when the account may save it (the server checks again). */

const numIn = (id, v, w = 64) => `<input id="${id}" class="input" value="${esc(v ?? '')}" style="width:${w}px">`;

// Settings › Account (admin.js adds the profile panel)
SETTINGS_PANELS.push((row) => {
  const me = D.me;
  if (!me) { loadMe().then(() => render(true)); return '<section class="panel span2"><div class="empty">Loading your account…</div></section>'; }
  const owner = meOwner();
  return `<section class="panel">
    <div class="ph"><h5>${icon('lock')}Sign-in</h5><span class="small dim">${owner ? '(Owner Account)' : 'your account'}</span></div>
    ${owner ? row('Authenticator app', me.totp ? `Replaces the e-mailed code. ${me.recovery_left} recovery codes left.` : 'Use an app instead of e-mailed codes.',
      me.totp ? '<button class="pill" data-act="tfRecovery">New recovery codes</button> <button class="pill danger" data-act="tfDisable">Turn off</button>' : '<button class="pill on" data-act="tfBegin">Set up</button>') : ''}
    ${emDemo('login_code') ? row('Sign-in code e-mail', 'What accounts without an authenticator app get after their password.', emDemo('login_code')) : ''}
    ${row('Password', '(changing this will sign out all sessions)', '<button class="pill" data-act="pwChange">Change…</button>')}
    ${row('Sessions', (owner ? fmt.n(me.sessions) + ' active - ' : '') + 'Kept across restarts' + (me.session_hours ? `, ${esc(me.session_hours)} h at most.` : '.'), `<button class="pill" data-act="logout">${icon('log-out', 'sm')}Sign out</button>`)}
  </section>`;
});

let alertSettingsLoading = false, alertSettingsError = '';
function emailConfigPanel(row) {
  if (!meCan('alerts.config')) return '';
  if (!D.alertsCfg && !alertSettingsLoading && !alertSettingsError) {
    alertSettingsLoading = true;
    get('/api/alerts').then((r) => { D.alertsCfg = r.config; }).catch((e) => { alertSettingsError = e.message; })
      .finally(() => { alertSettingsLoading = false; if (S.view === 'settings') render(true); });
  }
  const cfg = D.alertsCfg;
  if (!cfg) return `<section class="panel span2"><div class="ph"><h5>${icon('bell')}Alert e-mail</h5></div>
    <div class="empty">${alertSettingsError ? `Couldn’t load alert settings: ${esc(alertSettingsError)} <button class="pill" data-act="emailConfigRetry">Retry</button>` : 'Loading alert settings…'}</div></section>`;
  return `<section class="panel span2">
    <div class="ph"><h5>${icon('bell')}Alert e-mail</h5><span class="small dim">provider and recipients: Security › Alerts › Delivery</span></div>
    ${row('Mail silenced alerts', 'Silence alert keys on the Alerts tab. Choose whether they still send e-mail.', `<select id="n_silenced" class="input"><option value="1" ${cfg.mail_silenced === true ? 'selected' : ''}>Yes</option><option value="0" ${cfg.mail_silenced !== true ? 'selected' : ''}>No</option></select>`)}
    ${row('Per-alert limit', 'Maximum notifications for the same alert key in a rolling hour. Excess alerts remain in the log.', `<input id="n_per_alert" class="input" type="number" min="1" max="100" value="${esc(cfg.max_per_alert_per_hour ?? 1)}" style="width:68px"> per hour`)}
    ${row('Hourly mail limit', 'All alert, summary, invitation and test e-mails share this hourly limit. Sign-in codes have a separate minimum budget.', `<input id="n_per_hour" class="input" type="number" min="1" max="10000" value="${esc(cfg.max_per_hour ?? 12)}" style="width:78px"> e-mails`)}
    ${(cfg.silenced_alerts || []).length ? row('Silenced alert keys', 'Restore a key to show its alerts normally.', cfg.silenced_alerts.map((key) => `<button class="pill" data-act="alSilence" data-arg="${esc(key)}">${esc(key)} · Restore</button>`).join(' ')) : ''}
    ${meOwner() ? row('Alert sender alias', 'Used only for alert e-mails. Leave empty for ' + (cfg.default_alert_from || 'corium@example.com') + '. Your provider must allow this address.', `<input id="n_alias" class="input" type="email" value="${esc(cfg.alert_from || '')}" placeholder="${esc(cfg.default_alert_from || 'corium@example.com')}" style="width:260px">`) : ''}
    <div class="act-row"><button class="btn btn-primary" data-act="emailConfigSave">Save alert e-mail settings</button></div>
  </section>`;
}
let nProvider = 'smtp'; // the Custom SMTP / Resend switch in the open Delivery sheet
function notifyRows(row) {
  const cfg = D.alertsCfg || {}, owner = meOwner(), sm = cfg.smtp || {};
  nProvider = cfg.choice || cfg.provider || (cfg.key_set ? 'resend' : 'smtp');
  const only = (p, html) => `<div data-prov="${p}" ${nProvider === p ? '' : 'hidden'}>${html}</div>`;
  return `${row('To', 'Comma separated.', `<input id="n_to" class="input" value="${esc((cfg.to || []).join(', '))}" style="width:260px">`)}
    ${row('E-mail alerts from', 'Lower levels stay on the Alerts tab.', `<select id="n_sev" class="input">${['info', 'warning', 'critical'].map((s) => `<option ${cfg.min_severity === s ? 'selected' : ''}>${s}</option>`).join('')}</select>${emDemo('alert', 'Demo')}`)}
    ${row('Summary e-mail', 'A report of the past day or week.', `<select id="n_dig" class="input">${['Off', 'daily', 'weekly'].map((s) => `<option ${cfg.digest === s ? 'selected' : ''}>${s}</option>`).join('')}</select> at <input id="n_hour" class="input" value="${esc(cfg.digest_hour ?? 8)}" style="width:44px">:00${emDemo('digest', 'Demo')}`)}
    ${owner ? row('Sender', 'An address your mail provider lets you send from. It also sends sign-in codes, so only the owner can change it.', `<input id="n_from" class="input" value="${esc(cfg.from || '')}" placeholder="Theriac &lt;alerts@example.com&gt;" style="width:260px">`) : ''}
    ${owner ? row('E-mail provider', 'Any mail provider’s SMTP server or your own, or the Resend API.',
      `<div class="seg-row" id="n_prov">${[['smtp', 'Custom SMTP'], ['resend', 'Resend']].map(([k, l]) => `<button class="${nProvider === k ? 'on' : ''}" data-act="nProv" data-arg="${k}">${l}</button>`).join('')}</div>`) : ''}
    ${owner ? only('smtp', row('SMTP server', 'Host, port and encryption, from your provider’s settings.',
      `<input id="n_smtp_host" class="input" value="${esc(sm.host || '')}" placeholder="smtp.example.com" spellcheck="false" style="width:170px"><input id="n_smtp_port" class="input" value="${esc(sm.port || '')}" placeholder="587" inputmode="numeric" style="width:58px">
       <select id="n_smtp_sec" class="input">${[['starttls', 'STARTTLS'], ['tls', 'TLS'], ['none', 'None (relay on this computer)']].map(([k, l]) => `<option value="${k}" ${(sm.security || 'starttls') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`)) : ''}
    ${owner ? only('smtp', row('SMTP sign-in', sm.password_set ? 'Password set. Leave it empty to keep it.' : 'Leave both empty for a server that needs no sign-in.',
      `<input id="n_smtp_user" class="input" value="${esc(sm.user || '')}" placeholder="user name" autocomplete="off" spellcheck="false" style="width:130px"><input id="n_smtp_pw" class="input" type="password" placeholder="${sm.password_set ? '•••••• (unchanged)' : 'password'}" autocomplete="new-password" style="width:124px">`)) : ''}
    ${owner ? only('resend', row('Resend API key', (cfg.key_set ? 'Set. Leave empty to keep it.' : 'Not set.') + ' The sender must be on a domain verified in Resend.', `<input id="n_key" class="input" type="password" placeholder="${cfg.key_set ? '•••••• (unchanged)' : 're_…'}" autocomplete="off" style="width:200px">`)) : ''}
    ${owner ? row('Webhooks', ((cfg.webhooks || []).length ? 'Set: ' + cfg.webhooks.map((h) => `${h.host} (${h.kind})`).join(', ') + '. Leave empty to keep them.' : 'Discord, Slack, ntfy or any URL (sent as JSON). One per line.'),
      `<textarea id="n_hooks" class="input" rows="2" placeholder="https://ntfy.sh/my-topic" spellcheck="false" style="width:260px"></textarea>`) : ''}
    ${owner && typeof vWebhooks === 'function' ? row('Webhook messages', 'What each webhook gets and how it looks: Discord embeds, public mode, status updates, a live stats board. Managed under Settings › Webhooks.', `<button class="pill" data-act="whOpenTab" title="Configure webhooks in Settings">${icon('send', 'sm')}Settings › Webhooks</button>`) : ''}`;
}
function uploadRows(row) {
  const me = D.me;
  return `<div class="cap smt-2">Uploads</div>
    ${row('Chunk size', 'Size of each upload request. Keep it under 100 MB for Cloudflare.', numIn('u_chunk', me.upload.chunk_mb, 60) + ' MiB')}
    ${row('Parallel requests', 'Chunks uploaded at the same time.', numIn('u_par', me.upload.parallel, 60))}
    ${row('Versions kept', 'Earlier versions kept per file.', numIn('u_keep', me.versions_keep, 60))}`;
}
function smartsortRows(row, toggle) {
  const ss = D.me.smartsort || {};
  const drives = (typeof served === 'function' ? served() : []).filter((m) => m.kind !== 'page');
  return `<div class="cap smt-4">Smart-Sorting</div>
    ${row('Home folder', 'Uploads to a drive root go here, sorted into type folders.', `<select id="ss_mount" class="input">${drives.map((m) => `<option value="${m.mount}" ${ss.home && +ss.home.mount === m.mount ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select> ${numIn('ss_home', ss.home ? ss.home.path : '', 150)}`)}
    ${row('Drive root to home', 'Off: uploads to a drive root stay there.', toggle(ss.root_to_home, 'ssRoot'))}
    ${row('Assets folder', 'In other folders, non-code files go into this folder, by type. HTML stays put.', numIn('ss_assets', ss.assets || 'assets', 120))}
    <div class="form" style="grid-template-columns:repeat(3,1fr)">${Object.entries(ss.folders || {}).map(([c, f]) => `<label>${esc(c)}<input class="input ss_f" data-cat="${esc(c)}" value="${esc(f)}"></label>`).join('')}</div>`;
}
function autobanRows(row, toggle) {
  const ab = D.me.autoban || {};
  return `${row('Auto-ban', 'Bans at the origin and, when the token allows it, at Cloudflare.', toggle(ab.enabled, 'abToggle'))}
    ${row('Distinct probe paths', 'Denied paths such as .env and wp-login.php from one IP.', numIn('ab_probes', ab.probes, 60))}
    ${row('Within', 'Minutes the probes have to fall into.', numIn('ab_win', ab.window_minutes, 60) + ' min')}
    ${row('Ban length', 'The ban expires on its own.', numIn('ab_hours', ab.ban_hours, 60) + ' h')}`;
}
// Security › Challenger › Settings (owner): the values behind the set-up on the page. After a change, Restart Anubis there.
function botRows(row, toggle) {
  const b = D.bots;
  return `${row('Address', 'Where Anubis listens on this PC. Another instance of Theriac needs its own.', numIn('bt_bind', b.bind, 150))}
    ${row('Program', 'anubis.exe (anubis on Linux). Filled in by Install; set it by hand to use an Anubis you installed yourself.', numIn('bt_exe', b.exe, 300))}
    ${row('Difficulty', 'Leading zeros the puzzle needs: 4 is Anubis’ default; each step is about 16 times more work for the visitor.', numIn('bt_diff', b.difficulty, 48))}
    ${row('Anubis’ own lists', 'Also deny known AI scrapers and let real search engines through.', toggle(b.defaults, 'botDefaults'))}
    ${row('Cookie domain', 'Optional, e.g. example.com (no port): one pass for all your subdomains.', numIn('bt_cookie', b.cookie_domain, 150))}
    ${row('Metrics', 'Prometheus metrics: add this address as a scrape target (see the README).', `<code>${esc(b.prometheus)}</code>`)}`;
}

/* ================================================================== challenger (Anubis set-up and status) */

VIEW_REFRESH.challenger = async () => {
  try { D.bots = await get('/api/bots'); } catch (e) { note(e); }
  await loadServ(); refreshControl();
};
setInterval(() => { if (S.view === 'challenger' && !S.paused && !D.botBusy && !$('#sheet')) VIEW_REFRESH.challenger(); }, 10000);
// Under Attack Mode counts down live: the state poll above refreshes the numbers, this only re-renders the text
setInterval(() => { if (S.view === 'challenger' && D.bots?.under_attack && !D.botBusy && !$('#sheet')) render(true); }, 30000);
function vChallenger() {
  const b = D.bots;
  if (!b) return loading('Checking Anubis bot challenger status', { source: 'bot challenger service & metrics', detail: 'Testing worker process, Unix/TCP listener, signing key and Under Attack timer' });
  const busy = D.botBusy, dis = busy || !meOwner() ? 'disabled' : '';
  const rules = (D.serv?.rules || []).filter((r) => r.action === 'challenge'), live = rules.filter((r) => r.enabled);
  const run = b.answers ? 'working' : b.reachable ? 'answers, but not as Anubis' : 'not running';
  const done = b.exe && b.key_exists && b.enabled && (b.dry_run || (b.task_installed && b.answers));
  const uaLeft = b.under_attack_left || 0, ua = b.under_attack;
  const step = (n, title, desc, ctl) => `<div class="challenger-step"><span class="challenger-step-number">${n}</span>${setRow(title, desc, ctl)}</div>`;
  const row = setRow; // same local alias vSettings uses
  // the one switch: set up everything (install, key, task, start) and make sure a global challenge rule exists
  const status = !b.enabled ? 'Protection off' : b.dry_run ? 'Demo mode' : !b.answers ? 'Needs attention' : ua ? 'Under Attack Mode' : !live.length ? 'No active rules' : 'Protection active';
  const healthy = b.enabled && b.answers && live.length;
  const activate = `<section class="panel challenger-activation">
    <div class="ph"><h5>${icon('shield-check')}Browser protection</h5><span class="challenger-status ${healthy ? 'is-active' : ''}"><i></i>${status}</span>
      ${meOwner() ? sheetBtn('bots') : ''}</div>
    ${row('Activate protection', done ? 'Anubis is configured. Your Serving rules decide which pages are challenged.'
        : 'Installs Anubis, creates its key, starts the service and adds a rule to challenge every page.',
      busy ? `<span class="small dim" style="margin-right:10px">${esc(busy)}</span>${icon('loader-circle', 'spin')}
              <label class="sw" style="opacity:.45;cursor:default;margin-left:10px"><input type="checkbox" ${b.enabled ? 'checked' : ''} disabled><b></b></label>`
           : toggle(b.enabled && (b.dry_run || b.answers), 'botActivate', dis))}
    ${row('Challenge download tools', 'Include cURL, wget and other direct connections. Also applies during Under Attack Mode.',
      toggle(b.auto_downloads, 'botDownloads', dis || !b.enabled))}
  </section>`;
  const uaBtn = `<button class="btn danger challenger-emergency-button" data-act="botUnderAttack" ${dis || !b.enabled ? 'disabled' : ''}>${icon('triangle-alert', 'sm')}Activate emergency protection</button>`;
  const underAttack = `<section class="panel challenger-emergency ${ua ? 'is-active' : ''}">
    <div class="ph"><h5>${icon('triangle-alert')}Under Attack Mode</h5><span class="challenger-emergency-badge">${ua ? 'Emergency active' : 'Emergency control'}</span></div>
    <div class="challenger-emergency-copy"><span class="challenger-duration">${ua ? esc(fmt.dur(uaLeft)) : '1 hour'}</span><p>Increase Anubis challenge difficulty and complexity across all hosts for 60 minutes. Normal settings are automatically restored when the timer ends.</p></div>
    ${ua ? row('Stronger challenges are active', 'Difficulty ' + b.difficulty + ' (normal: ' + b.rest_difficulty + '). Direct download tools are challenged across every host.',
      `<button class="pill" data-act="botUaStretch" data-arg="3600" ${dis}>+1 h</button>
       <button class="pill" data-act="botUaStretch" data-arg="-900" ${dis}>−15 min</button>
       <button class="pill danger" data-act="botUaEnd" ${dis}>Reduce now</button>`)
      : row('Applies to every host', 'Raises puzzle difficulty to ' + anubisDifficulty(b) + ' and challenges direct download tools.' + (!b.enabled ? ' Activate protection first to use this mode.' : ''), uaBtn)}
  </section>`;
  // what the switch used to be: the individual steps, still there for the odd case (no download for this system,
  // Anubis not answering, a path you installed yourself). The rule row links to Serving › Rules.
  const advanced = `<section class="panel challenger-advanced">
    <div class="ph"><h5>${icon('settings')}Setup &amp; diagnostics</h5><span class="small dim">Service details and manual controls</span></div>
    ${step(1, 'Program', b.exe ? b.exe : b.asset ? `Anubis ${b.tested} from github.com, about 25 MB. Theriac checks the file against the SHA-256 GitHub publishes for it and unpacks only the program and its licence into this instance’s .private folder.`
      : 'There is no Anubis download for this system. Install it yourself and set its path under Settings.',
    b.exe ? `<span class="h800 ${b.version ? '' : 'hot'}">${esc(b.version || 'file missing')}</span>`
      : `<button class="pill on" data-act="botInstall" ${dis || (b.asset ? '' : 'disabled')}>Install Anubis ${esc(b.tested)}</button>`)}
    ${step(2, 'Key and policy', 'A signing key for the pass cookies (never shown or logged) and the rules Anubis follows. Theriac writes both, and rewrites the policy when you change settings.',
      `<span class="h800 ${b.key_exists && b.policy_exists ? '' : 'dim'}">${b.key_exists && b.policy_exists ? 'ready' : 'made by activation'}</span>`)}
    ${step(3, 'Start-up task', b.dry_run ? 'Demo instance: nothing is registered or started here.' : b.task_installed ? `Registered as “${b.task}”. Anubis starts with this PC and again after a failure.`
      : `Registers “${b.task}” so Anubis starts with this PC, and starts it now.`,
    `<span class="h800 ${b.task_installed ? '' : 'dim'}">${b.task_installed ? 'registered' : 'not registered'}</span>
      <button class="pill" data-act="botTask" ${dis || (b.exe && !b.dry_run ? '' : 'disabled')}>${b.task_installed ? 'Register again' : 'Register and start'}</button>
      <button class="pill danger" data-act="botTaskRemove" ${dis || (b.task_installed ? '' : 'disabled')}>Remove</button>`)}
    ${step(4, 'Running', `Anubis listens on ${b.bind}, on this PC only.`,
      `<span class="h800 ${b.enabled && !b.answers && !b.dry_run ? 'hot' : b.answers ? '' : 'dim'}">${esc(run)}</span> <button class="pill" data-act="botCheck" ${busy ? 'disabled' : ''}>Check</button>
      <button class="pill" data-act="botRestart" ${dis || (b.task_installed ? '' : 'disabled')}>Restart</button>
      <button class="pill" data-act="botStop" ${dis || (b.task_installed ? '' : 'disabled')}>Stop</button>`)}
    ${step(5, 'Rules', live.length ? live.map((r) => (r.name === 'Automatic bot challenge' ? '' : r.name + ' (' + (r.patterns || []).join(' ') + ')')).filter(Boolean).join(', ') + (rules.length > live.length ? ' · ' + (rules.length - live.length) + ' switched off' : '')
      || 'The automatic rule challenges every page.'
      : rules.length ? 'All Bot challenge rules are switched off.' : 'No challenge rule yet.',
    `<button class="pill" data-act="botRuleAdd" ${dis}>Challenge all pages</button> <button class="pill" data-act="go" data-arg="serving">Edit rules</button>`)}
  </section>`;
  const n = b.counts || {}, total = Object.values(n).reduce((a, x) => a + x, 0);
  return `<div class="challenger-page">
    <div class="challenger-top">${activate}${underAttack}</div>
    <section class="panel challenger-traffic">
      <div class="ph"><h5>${icon('activity')}Challenge activity</h5><span class="small dim">${b.counts ? 'Reported by Anubis' : b.dry_run ? 'Metrics unavailable in demo mode' : 'Waiting for Anubis metrics'}</span></div>
      <div class="challenger-metrics">${['CHALLENGE', 'ALLOW', 'DENY', 'TOTAL'].map((k) => `<div><span class="cap">${{ CHALLENGE: 'Challenged', ALLOW: 'Allowed', DENY: 'Denied', TOTAL: 'Total decisions' }[k]}</span><strong>${b.counts ? fmt.n(k === 'TOTAL' ? total : n[k] || 0) : '–'}</strong></div>`).join('')}</div>
    </section>
    ${b.enabled && !b.answers && !b.dry_run ? '<div class="challenger-warning">Anubis is not responding. Challenged pages currently return a 502 error. Check the service below.</div>' : ''}
    ${advanced}
    ${D.botLog?.length ? `<section class="panel challenger-log"><div class="ph"><h5>${icon('info')}Last setup</h5></div><pre>${D.botLog.map(esc).join('\n')}</pre></section>` : ''}
    <div class="challenger-note">${icon('info')}<p>Challenged files bypass Cloudflare’s cache, so more requests reach your server. Link previews, signed links and Allow rules are exempt. Challenges slow scrapers; they do not restrict access.</p></div>
  </div>`;
}
const anubisDifficulty = (b) => Math.max(b.rest_difficulty ?? b.difficulty ?? 4, 6);
function linkRows(row, toggle) {
  const lk = D.me.links || {}, ab = lk.abuse || {};
  return `${row('Default lifetime', 'New share links expire after this many days. 0 means never.', numIn('lk_days', lk.default_days ?? 7) + ' days')}
    ${row('Abuse guard', 'Expire a short link early on strong signs of abuse. You get an alert.', toggle(ab.enabled, 'lkGuard'))}
    ${row('One address', 'Clicks from one IP within 10 minutes.', numIn('lk_ip', ab.per_ip_10m))}
    ${row('Click flood', 'Clicks within 10 minutes.', numIn('lk_flood', ab.clicks_10m))}
    ${row('Spread', 'Countries within an hour.', numIn('lk_cc', ab.countries_1h))}
    ${row('Bots', 'Share of bot clicks, once an hour has at least this many clicks. Link previews don’t count.',
      numIn('lk_botpct', Math.round((ab.bot_share ?? 0.8) * 100), 52) + ' % of ≥ ' + numIn('lk_botmin', ab.bot_min, 52))}`;
}
// Network › Cache: only switches and buttons, so it can sit on the page itself
function cloudflarePanel(row, toggle) {
  if (!D.cf && !D.cfLoading) { D.cfLoading = true; loadCf().then(() => { D.cfLoading = false; render(true); }); }
  const cf = D.cf, caps = cf?.caps, q = cf?.queue;
  const capRow = (k) => caps[k] ? row({ zone: 'Zone access', lists: 'IP list (edge blocklist)', waf: 'WAF custom rules (edge blocklist)', cache_rules: 'Cache rules (link previews)', purge: 'Cache purge' }[k],
    caps[k].ok ? 'Working.' : caps[k].ok === false ? 'Missing permission: ' + (caps[k].need || '') : 'Not tested yet. Runs with the first purge.',
    `<span class="${caps[k].ok ? '' : 'hot'} h800">${caps[k].ok ? 'Ok' : caps[k].ok === false ? 'missing' : '–'}</span>`) : '';
  return netPanel('Cloudflare', 'Uses CF_API_TOKEN from data/.env', `
    ${caps ? ['zone', 'lists', 'waf', 'cache_rules', 'purge'].map(capRow).join('') : '<div class="empty">Checking the token…</div>'}
    ${row('Edge blocklist', 'Push the blocklist to Cloudflare.', toggle(cf ? cf.edge_enabled : true, 'cfEdge'))}
    ${row('Automatic purges', 'Purge a file’s URLs, with every ?variant, when it is replaced, renamed, deleted or protected.', toggle(cf ? cf.autopurge : true, 'cfAuto'))}
    ${q ? row('Purge queue', q.pending ? `${fmt.n(q.pending)} waiting since ${fmt.dt(q.oldest)}.${q.ok === false ? ' Last error: ' + q.error : ''}` : 'Empty. Every purge went through.',
      `<span class="${q.pending && q.ok === false ? 'hot' : ''} h800">${fmt.n(q.pending)}</span> <button class="pill" data-act="cfPurgeRetry" ${q.pending ? '' : 'disabled'}>Retry now</button>`) : ''}
    ${row('Purge now', 'Clear URLs from Cloudflare’s cache.', '<button class="pill" data-act="cfPurgeUrls">Purge URLs…</button> <button class="pill danger" data-act="cfPurgeAll">Purge everything</button>')}`, 'cloud');
}
// Settings › Branding: one name, sign-in line, logo and stylesheet for everyone on this site (administrators only)
function brandingRows() {
  const b = D.branding;
  return `<div class="form branding-form"><label class="wide">Dashboard name<input id="br_name" class="input" value="${esc(b.brand)}" maxlength="40" placeholder="Theriac"></label>
    <label class="wide">Sign-in text, shown under the form<input id="br_login" class="input" value="${esc(b.login_text)}" maxlength="300"></label>
    <label class="wide">Logo: a square PNG up to 256 KB<input id="br_logo" class="input" type="file" accept="image/png"></label>
    ${b.logo ? '<label class="dlg-check wide"><input type="checkbox" id="br_logo_reset"> Back to the Theriac logo</label>' : ''}
    <label class="wide">Browser icon: ICO up to 256 KB<input id="br_favicon" class="input" type="file" accept=".ico,image/x-icon,image/vnd.microsoft.icon"></label>
    ${b.favicon ? '<label class="dlg-check wide"><input type="checkbox" id="br_favicon_reset"> Back to the Theriac browser icon</label>' : ''}
    <div class="wide"><h4>Sign-in page appearance</h4><p class="small dim">Use the site defaults or choose colors for the sign-in and verification pages.</p></div>
    <div class="branding-color-row wide"><label class="dlg-check"><input type="checkbox" id="br_bg_enabled" ${b.login_background ? 'checked' : ''}> Use a custom background color</label><input type="color" class="branding-color" id="br_bg" value="${esc(b.login_background || '#f4f3f1')}" aria-label="Sign-in background color"></div>
    <div class="branding-color-row wide"><label class="dlg-check"><input type="checkbox" id="br_accent_enabled" ${b.login_accent ? 'checked' : ''}> Use a custom accent color</label><input type="color" class="branding-color" id="br_accent" value="${esc(b.login_accent || '#ec3013')}" aria-label="Sign-in accent color"></div>
    <label class="wide">Public stats page appearance
      <select id="br_stats" class="input">
        ${b.stats_appearance ? '<option value="keep">Keep published appearance</option>' : ''}
        <option value="default">Use site defaults</option>
        <option value="publish">Publish my current appearance</option>
      </select>
      <span class="small dim">Shares your theme, interface style, palette, accent, typeface, density, corners and built-in background with stats page visitors.</span>
    </label>
    <div class="wide"><h4>Public page watermark</h4><p class="small dim">Show a subtle “powered by THERIAC” Erik watermark in the bottom-left corner of public pages (audio player, gallery, error pages, public stats and sign-in).</p></div>
    <label class="dlg-check wide"><input type="checkbox" id="br_watermark" ${b.watermark !== false ? 'checked' : ''}> Public page watermark</label>
    <label class="wide">Custom CSS, loaded after the built-in styles and applied across the site<textarea id="br_css" class="input mono" rows="14" spellcheck="false" placeholder=":root { --color-accent: #0a7; }">${esc(b.css)}</textarea></label></div>`;
}
document.addEventListener('input', (e) => { if (e.target.id === 'br_bg' && $('#br_bg_enabled')) $('#br_bg_enabled').checked = true; if (e.target.id === 'br_accent' && $('#br_accent_enabled')) $('#br_accent_enabled').checked = true; });
let brandingLoading = false, brandingError = '';
function brandingPanel() {
  if (!D.branding && !brandingLoading && !brandingError) {
    brandingLoading = true;
    get('/api/branding').then(b => { D.branding = b; }).catch(e => { brandingError = e.message; })
      .finally(() => { brandingLoading = false; if (S.view === 'settings') render(true); });
  }
  const content = D.branding ? brandingRows() + '<div class="act-row"><button class="btn btn-primary" data-act="brSave">Save branding</button></div>' :
    brandingError ? `<div class="empty">Couldn’t load branding: ${esc(brandingError)} <button class="pill" data-act="brRetry">Retry</button></div>` : '<div class="empty">Loading branding…</div>';
  return `<section class="panel span2"><div class="ph"><h5>${icon('palette')}Site branding</h5><span class="small dim">Applies to everyone on this site</span></div>${content}</section>`;
}
Object.assign(ACT, {
  brRetry() { brandingError = ''; render(true); },
  async brSave() {
    try {
      const body = { brand: $('#br_name').value, login_text: $('#br_login').value, css: $('#br_css').value, login_background: $('#br_bg_enabled').checked ? $('#br_bg').value : '', login_accent: $('#br_accent_enabled').checked ? $('#br_accent').value : '', watermark: $('#br_watermark') ? $('#br_watermark').checked : true };
      const stats = $('#br_stats').value;
      if (stats === 'publish') {
        const keys = ['theme', 'lookUi', 'lookPalette', 'lookTint', 'accent', 'font', 'density', 'radius', 'lookBg', 'lookBgColor', 'lookInk', 'lookGlass'];
        body.stats_appearance = Object.fromEntries(keys.map(key => [key, S[key]]));
      } else if (stats === 'default' && D.branding.stats_appearance) {
        body.stats_appearance = null;
      }
      const read = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(new Error('Could not read ' + file.name)); r.readAsDataURL(file); });
      for (const key of ['logo', 'favicon']) {
        const file = $('#br_' + key).files[0];
        if (file) body[key] = await read(file);
        else if ($('#br_' + key + '_reset')?.checked) body[key] = '';
      }
      await post('/api/branding', body); note('Branding saved'); setTimeout(() => location.reload(), 400); return true;
    } catch (e) { note('Couldn’t save the branding: ' + e.message); }

  },
});
// Settings › Audio Player: site-wide lyrics fetching policy (administrators only)
let audioPlayerLoading = false, audioPlayerError = '', audioPlayerBusy = false;
let transcodingLoading = false, transcodingError = '';
function tcRuleRow(rule, sources, audio, bitrates) {
  const srcs = rule?.sources || [];
  const target = rule?.target || 'mp3';
  const kbps = rule?.kbps || 128;
  const lossless = ['flac', 'wav'].includes(target);
  return `<div class="tc-rule">
    <div class="tc-rule-sources">${sources.map(v => `<label class="dlg-check"><input type="checkbox" class="tc-rule-src" value="${esc(v)}"${srcs.includes(v) ? ' checked' : ''}> ${esc(v.toUpperCase())}</label>`).join('')}</div>
    <div class="tc-rule-top">
      <span class="small dim">Convert to</span>
      <select class="input tc-rule-target" aria-label="Rule output format" data-change="transcodingRuleTarget">${audio.map(v => `<option value="${esc(v)}"${v === target ? ' selected' : ''}>${esc(v.toUpperCase())}</option>`).join('')}</select>
      <select class="input tc-rule-rate" aria-label="Rule output bitrate"${lossless ? ' disabled' : ''}>${bitrates.map(v => `<option value="${esc(v)}"${v === kbps ? ' selected' : ''}>${esc(v)} kbps</option>`).join('')}</select>
      <button type="button" class="pill danger tc-rule-del" data-act="transcodingRuleDel">Remove</button>
    </div>
  </div>`;
}
function transcodingPanel(row, toggle) {
  if (!D.transcoding && !transcodingLoading && !transcodingError) {
    transcodingLoading = true;
    get('/api/settings/transcoding').then(r => { D.transcoding = r; }).catch(e => { transcodingError = e.message; })
      .finally(() => { transcodingLoading = false; if (S.view === 'settings') render(true); });
  }
  if (!D.transcoding) return `<section class="panel span2"><div class="ph"><h5>Transcoding</h5></div>
    <div class="empty">${transcodingError ? `${esc(transcodingError)} <button class="pill" data-act="transcodingRetry">Retry</button>` : 'Loading media settings…'}</div></section>`;
  const { settings: s, audio, sources, images, bitrates, gpu } = D.transcoding;
  const gpuBadge = gpu && gpu.available
    ? `<span class="pill on" title="OpenCL/CUDA GPU audio resampling, filtering, downmixing &amp; Lanczos-3 image scaling active">GPU Offload: ${esc(gpu.device || 'Active')}${gpu.platform ? ' (' + esc(gpu.platform) + ')' : ''}</span>`
    : `<span class="pill">CPU Only</span>`;
  const compression = s.audio_sources === 'all';
  const rules = Array.isArray(s.audio_rules) && s.audio_rules.length
    ? s.audio_rules
    : (!compression && Array.isArray(s.audio_sources) && s.audio_sources.length
        ? [{ sources: s.audio_sources, target: s.audio_target, kbps: s.audio_kbps }]
        : []);
  const choices = (id, items, selected, attrs = '') => `<select class="input" id="${id}" ${attrs}>${items.map(([v, label]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const fmtToggles = (group, items, selected) => `<div class="tc-fmt-group">
    <div class="tc-fmt-actions">
      <button type="button" class="pill" data-act="transcodingFormatsGroup" data-arg="${group}:all">All</button>
      <button type="button" class="pill" data-act="transcodingFormatsGroup" data-arg="${group}:none">None</button>
    </div>
    <div class="tc-toggles">${items.map(v => `<label class="tc-fmt"><span>${esc(v.toUpperCase())}</span><span class="sw"><input type="checkbox" name="tc_format" data-group="${group}" value="${esc(v)}"${selected.includes(v) ? ' checked' : ''} aria-label="Allow ${esc(v.toUpperCase())} requests"><b></b></span></label>`).join('')}</div>
  </div>`;
  const number = (id, v, max) => `<input class="input w-80" type="number" min="1" max="${max}" id="${id}" value="${esc(v)}">`;
  const rulesDesc = compression
    ? 'Optional per-format overrides for specific inputs. Compression Transcoding handles all other audio files.'
    : 'Compression Transcoding is off: only audio files matching a rule below are transcoded automatically.';
  const imgCompress = D.transcoding.image_compress !== false;
  const imgFormat = D.transcoding.image_format || 'webp';
  const imgMaxMp = D.transcoding.image_max_mp || 150;
  return `<section class="panel span2" id="transcoding-settings"><div class="ph"><h5>Transcoding</h5>${gpuBadge}</div>
    <div class="set-cat cap">Image Compression</div>
    ${row('Auto-compress images', 'On by default: automatically compress every served image and attach ?fm= to image links and embeds unless ?nocompress is present.',
      `<label class="sw" title="${imgCompress ? 'On' : 'Off'}"><input type="checkbox" id="tc_img_compress"${imgCompress ? ' checked' : ''} aria-label="Auto-compress images"><b></b></label>`)}
    ${row('Default image format', 'Format flag automatically attached to image links and used when serving uncompressed URLs.',
      choices('tc_img_format', [['webp', 'WEBP'], ['avif', 'AVIF'], ['jpeg', 'JPEG']], imgFormat, 'aria-label="Default image format"'))}
    ${row('Max image megapixels', 'Images exceeding this MP limit (for example 108–300 MP camera photos) forward to ?nocompress instead of failing.',
      number('tc_img_max_mp', imgMaxMp, 1000))}
    <div class="set-cat cap">Audio Transcoding</div>
    ${row('Mode', 'Off disables automatic audio conversion. On demand converts on first request. Static pre-generates files in the background.',
      choices('tc_mode', [['off', 'Off'], ['on-demand', 'On demand'], ['static', 'Static']], s.mode, 'aria-label="Transcoding mode"'))}
    <div class="set-cat cap">Compression Transcoding</div>
    ${row('Compression Transcoding', 'Apply 1 output format and 1 quality as the default for all audio files (including higher-bitrate same-format files, e.g. MP3 320 → MP3 128).',
      `<label class="sw" title="${compression ? 'On' : 'Off'}"><input type="checkbox" id="tc_compression" data-change="transcodingCompression"${compression ? ' checked' : ''} aria-label="Compression Transcoding"><b></b></label>`)}
    <div class="set-row${compression ? '' : ' tc-hidden'}" id="tc_default_profile"><div class="min-w0"><div class="h800">Default output and quality</div>
      <div class="small dim">MP3, M4A, AAC, Opus and OGG use the selected bitrate. FLAC and WAV are lossless.</div></div>
      <div class="set-ctl">${choices('tc_target', audio.map(v => [v, v.toUpperCase()]), s.audio_target, 'aria-label="Default audio format" data-change="transcodingTarget"')}${choices('tc_rate', bitrates.map(v => [v, v + ' kbps']), s.audio_kbps, 'aria-label="Default audio bitrate"' + (['flac', 'wav'].includes(s.audio_target) ? ' disabled' : ''))}</div></div>
    <div class="set-cat cap">Format Rules</div>
    <div class="set-row tc-rules-row" id="tc_rules_block">
      <div class="tc-rules-head">
        <div class="min-w0"><div class="h800">Per-format rules</div><div class="small dim" id="tc_rules_desc">${esc(rulesDesc)}</div></div>
        <div class="set-ctl"><button type="button" class="pill" data-act="transcodingRuleAdd">+ Add rule</button></div>
      </div>
      <div id="tc_rules_list" class="tc-rules">${rules.length ? rules.map(r => tcRuleRow(r, sources, audio, bitrates)).join('') : '<div class="small dim tc-rules-empty">No per-format rules configured.</div>'}</div>
    </div>
    <div class="set-cat cap">Requestable Formats</div>
    ${row('Audio outputs', 'Toggle which audio formats clients may request with ?f= (for example, ?f=mp3&q=128).', fmtToggles('audio', audio, s.client_formats))}
    ${row('Image outputs', 'Toggle which image formats clients may request with ?f= (for example, ?f=png&w=640).', fmtToggles('images', images, s.client_formats))}
    <div class="set-cat cap">Processing Limits</div>
    ${row('New jobs per client per minute', 'Applies to expensive cache misses. Cached variants do not count.', number('tc_client', s.per_minute, 60))}
    ${row('New jobs per minute per service', 'Shared across clients within each processing service.', number('tc_global', s.global_per_minute, 120))}
    ${row('Concurrent jobs per service', 'Limits simultaneous processing. Additional requests can retry later.', number('tc_jobs', s.jobs, 4))}
    <div class="act-row"><button class="btn btn-primary" data-act="transcodingSave">Save transcoding settings</button></div></section>`;
}
Object.assign(ACT, {
  transcodingRetry() { transcodingError = ''; render(true); },
  transcodingCompression(on, el) {
    if (el) el.dataset.dirty = '1';
    $('#tc_default_profile')?.classList.toggle('tc-hidden', !on);
    const desc = $('#tc_rules_desc');
    if (desc) {
      desc.textContent = on
        ? 'Optional per-format overrides for specific inputs. Compression Transcoding handles all other audio files.'
        : 'Compression Transcoding is off: only audio files matching a rule below are transcoded automatically.';
    }
  },
  transcodingTarget(target, el) {
    if (el) el.dataset.dirty = '1';
    $('#tc_rate').disabled = ['flac', 'wav'].includes(target);
  },
  transcodingRuleAdd() {
    const list = $('#tc_rules_list');
    if (!list || !D.transcoding) return;
    list.querySelector('.tc-rules-empty')?.remove();
    const { sources, audio, bitrates } = D.transcoding;
    const rule = { sources: ['flac'], target: $('#tc_target')?.value || 'mp3', kbps: +($('#tc_rate')?.value || 128) };
    list.insertAdjacentHTML('beforeend', tcRuleRow(rule, sources, audio, bitrates));
  },
  transcodingRuleDel(_, button) {
    const rule = button.closest('.tc-rule');
    const list = $('#tc_rules_list');
    if (rule) rule.remove();
    if (list && !list.querySelector('.tc-rule')) {
      list.innerHTML = '<div class="small dim tc-rules-empty">No per-format rules configured.</div>';
    }
  },
  transcodingRuleTarget(target, el) {
    if (el) el.dataset.dirty = '1';
    const rate = el.closest('.tc-rule')?.querySelector('.tc-rule-rate');
    if (rate) rate.disabled = ['flac', 'wav'].includes(target);
  },
  transcodingFormatsGroup(arg, button) {
    const [group, mode] = String(arg || '').split(':');
    const panel = button.closest('#transcoding-settings');
    if (!panel || !group) return;
    const on = mode === 'all';
    panel.querySelectorAll(`input[name=tc_format][data-group="${group}"]`).forEach(input => {
      input.checked = on;
      input.dataset.dirty = '1';
    });
  },
  async transcodingSave(_, button) {
    const panel = button.closest('#transcoding-settings');
    if (![...panel.querySelectorAll('input[type=number]')].every(input => input.reportValidity() && input.value)) return;
    const checked = name => [...panel.querySelectorAll(`input[name=${name}]:checked`)].map(input => input.value);
    const audioRules = [];
    for (const rowEl of panel.querySelectorAll('.tc-rule')) {
      const srcs = [...rowEl.querySelectorAll('.tc-rule-src:checked')].map(input => input.value);
      if (!srcs.length) return note('Select at least one source format for each rule', { err: true });
      audioRules.push({
        sources: srcs,
        target: rowEl.querySelector('.tc-rule-target').value,
        kbps: +rowEl.querySelector('.tc-rule-rate').value,
      });
    }
    const sources = $('#tc_compression').checked ? 'all' : [];
    button.disabled = true;
    try {
      D.transcoding = await post('/api/settings/transcoding', { mode: $('#tc_mode').value, audio_sources: sources,
        audio_target: $('#tc_target').value, audio_kbps: +$('#tc_rate').value, audio_rules: audioRules,
        client_formats: checked('tc_format'), per_minute: +$('#tc_client').value,
        global_per_minute: +$('#tc_global').value, jobs: +$('#tc_jobs').value,
        image_compress: !!$('#tc_img_compress')?.checked,
        image_format: $('#tc_img_format')?.value || 'webp',
        image_max_mp: +($('#tc_img_max_mp')?.value || 150) });
      if (D.me) {
        D.me.image_compress = D.transcoding.image_compress !== false;
        D.me.image_format = D.transcoding.image_format || 'webp';
      }
      panel.querySelectorAll('[data-dirty]').forEach(el => { delete el.dataset.dirty; });
      note('Transcoding settings saved'); render(true);
    } catch (e) { note(e.message, { err: true }); }
    finally { button.disabled = false; }
  },
});
let metadataLoading = false, metadataError = '';
const MD_LABELS = {
  software: ['Software / Encoder', 'Written to EXIF Software, PNG Software, PDF Producer and video encoder tool tags.'],
  artist: ['Artist / Author', 'Written to EXIF Artist, PNG Author, PDF Author, Office creator and SVG metadata.'],
  copyright: ['Copyright / Rights', 'Written to EXIF Copyright, PNG Copyright, SVG rights and container copyright tags.'],
  description: ['Description', 'Written to EXIF ImageDescription, PNG Description, PDF Subject and video description tags.'],
  comment: ['Comment', 'Written to JPEG/GIF comments, EXIF UserComment, PNG Comment and video comments.'],
  source: ['Source URL', 'Written to XMP Source, PNG Source, PDF/Office source metadata and video source tags.'],
};
function mdCustomRow(key = '', value = '') {
  return `<div class="md-custom-row">
    <input class="input md-custom-key" placeholder="field_name (e.g. X-CDN-Node)" value="${esc(key)}" maxlength="48" spellcheck="false" aria-label="Custom metadata key">
    <input class="input md-custom-val" placeholder="Value or {host} / {brand} / {url}" value="${esc(value)}" maxlength="300" aria-label="Custom metadata value">
    <button type="button" class="pill danger md-custom-del" data-act="metadataCustomDel">Remove</button>
  </div>`;
}
function mdStampPreviewHtml(fields, custom) {
  const host = (D.metadata?.hosts?.[0]) || location.host || 'cdn.example.com';
  const brand = D.metadata?.brand || 'Theriac';
  const rel = '/gallery/photo.jpg';
  const url = `https://${host}${rel}`;
  const year = String(new Date().getUTCFullYear());
  const subs = { '{host}': host, '{brand}': brand, '{url}': url, '{path}': rel, '{filename}': 'photo.jpg', '{year}': year };
  const expand = v => Object.entries(subs).reduce((s, [k, rep]) => s.split(k).join(rep), String(v || '')).trim();
  const rows = [];
  for (const k of (D.metadata?.standard_fields || Object.keys(MD_LABELS))) {
    const val = expand(fields?.[k]);
    if (val) rows.push([MD_LABELS[k]?.[0] || k, val]);
  }
  for (const [k, v] of Object.entries(custom || {})) {
    const kn = String(k || '').trim(), val = expand(v);
    if (kn && val) rows.push([kn, val]);
  }
  return rows.length
    ? rows.map(([k, v]) => `<div class="md-prev-item"><span class="cap">${esc(k)}</span><code class="md-prev-val">${esc(v)}</code></div>`).join('')
    : '<div class="small dim">No CDN fields configured — stripped files will contain zero replacement tags.</div>';
}
function mdCollectCustom(panel) {
  const out = {};
  for (const rowEl of panel.querySelectorAll('.md-custom-row')) {
    const k = rowEl.querySelector('.md-custom-key')?.value?.trim() || '';
    const v = rowEl.querySelector('.md-custom-val')?.value || '';
    if (k || v.trim()) out[k] = v;
  }
  return out;
}
function mdUpdatePreview(panel) {
  const box = panel?.querySelector('#md_preview');
  if (!box) return;
  const fields = {};
  for (const k of (D.metadata?.standard_fields || Object.keys(MD_LABELS))) {
    fields[k] = panel.querySelector('#md_f_' + k)?.value || '';
  }
  box.innerHTML = mdStampPreviewHtml(fields, mdCollectCustom(panel));
}
function metadataPanel(row) {
  if (!D.metadata && !metadataLoading && !metadataError) {
    metadataLoading = true;
    get('/api/settings/metadata').then(r => { D.metadata = r; }).catch(e => { metadataError = e.message; })
      .finally(() => { metadataLoading = false; if (S.view === 'settings') render(true); });
  }
  if (!D.metadata) return `<section class="panel span2" id="metadata-settings"><div class="ph"><h5>${icon('shield')}Metadata &amp; Location Privacy</h5></div>
    <div class="empty">${metadataError ? `${esc(metadataError)} <button class="pill" data-act="metadataRetry">Retry</button>` : 'Loading metadata settings…'}</div></section>`;
  const s = D.metadata.settings || {};
  const overrides = D.metadata.overrides || [];
  const placeholders = (D.metadata.placeholders || []).map(p => `<code>${esc(p)}</code>`).join(' ');
  const stdKeys = D.metadata.standard_fields || Object.keys(MD_LABELS);
  const customEntries = Object.entries(s.custom_fields || {});
  const ovBadge = (v) => v === null ? '<span class="pill">Inherit</span>' : (v ? '<span class="pill on">Keep</span>' : '<span class="pill danger">Scrub</span>');
  return `<section class="panel span2" id="metadata-settings">
    <div class="ph"><h5>${icon('shield')}Metadata &amp; Location Privacy</h5><span class="small dim">Default privacy policy for served images, videos, PDFs, Office docs and SVGs (?nocompress does not bypass)</span></div>
    <div class="set-cat cap">Global Serving Policy</div>
    ${row('Keep Metadata', 'Off by default: non-audio files have embedded EXIF, XMP, PDF, Office and container tags removed when served. Independent of Keep Location Data. Audio transcoding always keeps album art and music tags.',
      `<label class="sw" title="${s.keep_metadata ? 'On' : 'Off'}"><input type="checkbox" id="md_keep_meta"${s.keep_metadata ? ' checked' : ''} aria-label="Keep Metadata"><b></b></label>`)}
    ${row('Keep Location Data', 'Off by default: strips GPS coordinates, location XMP fields, city/country tags and video ISO 6709 location atoms even when Keep Metadata is on. Override per file in Files › Inspector › Metadata.',
      `<label class="sw" title="${s.keep_location ? 'On' : 'Off'}"><input type="checkbox" id="md_keep_loc"${s.keep_location ? ' checked' : ''} aria-label="Keep Location Data"><b></b></label>`)}
    <div class="set-cat cap">CDN Replacement Stamp</div>
    ${row('Replace stripped metadata with CDN info', 'When Keep Metadata is off, stamp files with identifying information from the CDN URL they were pulled from.',
      `<label class="sw" title="${s.replace_enabled ? 'On' : 'Off'}"><input type="checkbox" id="md_replace" data-change="metadataReplaceToggle"${s.replace_enabled ? ' checked' : ''} aria-label="Replace stripped metadata with CDN info"><b></b></label>`)}
    <div id="md_replace_fields" class="md-replace-wrap${s.replace_enabled ? '' : ' tc-hidden'}">
      <div class="set-row"><div class="min-w0"><div class="h800">Template placeholders</div><div class="small dim">Expanded per request before files are served. Leave any field empty to omit it.</div></div><div class="md-ph-list">${placeholders}</div></div>
      ${stdKeys.map(k => row(MD_LABELS[k]?.[0] || k, MD_LABELS[k]?.[1] || '',
        `<input class="input md-input" id="md_f_${esc(k)}" value="${esc((s.fields || {})[k] ?? '')}" maxlength="300" aria-label="${esc(MD_LABELS[k]?.[0] || k)}">`)).join('')}
      <div class="set-row md-custom-block">
        <div class="tc-rules-head">
          <div class="min-w0"><div class="h800">Custom metadata fields</div><div class="small dim">Written into PNG text chunks, PDF /Info keys, SVG meta tags and media container tags (up to 16).</div></div>
          <div class="set-ctl"><button type="button" class="pill" data-act="metadataCustomAdd">+ Add field</button></div>
        </div>
        <div id="md_custom_list" class="md-custom-list">${customEntries.length ? customEntries.map(([k, v]) => mdCustomRow(k, v)).join('') : '<div class="small dim md-custom-empty">No custom metadata fields configured.</div>'}</div>
      </div>
      <div class="set-row md-preview-wrap">
        <div class="min-w0"><div class="h800">Live stamp preview</div><div class="small dim">Previewed for <code>https://${esc((D.metadata.hosts && D.metadata.hosts[0]) || location.host || 'cdn.example.com')}/gallery/photo.jpg</code></div></div>
        <div id="md_preview" class="md-preview">${mdStampPreviewHtml(s.fields, s.custom_fields)}</div>
      </div>
    </div>
    <div class="act-row"><button class="btn btn-primary" id="metadataSave" data-act="metadataSave">Save metadata settings</button></div>
    <div class="set-cat cap">Per-File Policy Overrides</div>
    <div class="md-overrides">
      ${overrides.length ? `<table class="tbl md-ov-tbl"><thead><tr><th>Drive</th><th>Path</th><th>Keep Metadata</th><th>Keep Location Data</th><th></th></tr></thead><tbody>
        ${overrides.map(ov => `<tr><td>${esc(ov.mount_name)}</td><td class="mono small break-all">${esc(ov.path)}</td><td>${ovBadge(ov.keep_metadata)}</td><td>${ovBadge(ov.keep_location)}</td><td class="r"><button type="button" class="pill" data-act="metadataOverrideDel" data-arg="${esc(ov.mount + '|' + ov.path)}">Reset</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="small dim px-16 pb-12">No per-file overrides yet. Toggle Keep Metadata or Keep Location Data for individual files under Files › Inspector › Metadata.</div>'}
    </div>
  </section>`;
}
document.addEventListener('input', (e) => {
  const panel = e.target?.closest?.('#metadata-settings');
  if (panel && (e.target.id?.startsWith('md_f_') || e.target.classList?.contains('md-custom-key') || e.target.classList?.contains('md-custom-val'))) {
    mdUpdatePreview(panel);
  }
});
Object.assign(ACT, {
  metadataRetry() { metadataError = ''; render(true); },
  metadataReplaceToggle(on, el) {
    if (el) el.dataset.dirty = '1';
    $('#md_replace_fields')?.classList.toggle('tc-hidden', !on);
  },
  metadataCustomAdd(_, button) {
    const panel = button.closest('#metadata-settings');
    const list = panel?.querySelector('#md_custom_list');
    if (!list) return;
    if (list.querySelectorAll('.md-custom-row').length >= 16) return note('At most 16 custom metadata fields allowed', { err: true });
    list.querySelector('.md-custom-empty')?.remove();
    list.dataset.dirty = '1';
    list.insertAdjacentHTML('beforeend', mdCustomRow());
    mdUpdatePreview(panel);
  },
  metadataCustomDel(_, button) {
    const panel = button.closest('#metadata-settings');
    const list = panel?.querySelector('#md_custom_list');
    button.closest('.md-custom-row')?.remove();
    if (list) {
      list.dataset.dirty = '1';
      if (!list.querySelector('.md-custom-row')) list.innerHTML = '<div class="small dim md-custom-empty">No custom metadata fields configured.</div>';
    }
    mdUpdatePreview(panel);
  },
  async metadataOverrideDel(arg, button) {
    const i = String(arg || '').indexOf('|');
    if (i < 1) return;
    button.disabled = true;
    try {
      D.metadata = await post('/api/settings/metadata/override-delete', { mount: +arg.slice(0, i), path: arg.slice(i + 1) });
      note('Per-file metadata override cleared'); render(true);
    } catch (e) { note(e.message, { err: true }); }
    finally { button.disabled = false; }
  },
  async metadataSave(_, button) {
    const panel = button.closest('#metadata-settings');
    if (!panel) return;
    const fields = {};
    for (const k of (D.metadata?.standard_fields || Object.keys(MD_LABELS))) {
      fields[k] = panel.querySelector('#md_f_' + k)?.value || '';
    }
    const customFields = {};
    for (const rowEl of panel.querySelectorAll('.md-custom-row')) {
      const k = rowEl.querySelector('.md-custom-key')?.value?.trim() || '';
      const v = rowEl.querySelector('.md-custom-val')?.value || '';
      if (!k && !v.trim()) continue;
      if (!k) return note('Enter a field name for every custom metadata row', { err: true });
      customFields[k] = v;
    }
    button.disabled = true;
    try {
      D.metadata = await post('/api/settings/metadata', {
        keep_metadata: !!panel.querySelector('#md_keep_meta')?.checked,
        keep_location: !!panel.querySelector('#md_keep_loc')?.checked,
        replace_enabled: !!panel.querySelector('#md_replace')?.checked,
        fields,
        custom_fields: customFields,
      });
      panel.querySelectorAll('[data-dirty]').forEach(el => { delete el.dataset.dirty; });
      note('Metadata settings saved'); render(true);
    } catch (e) { note(e.message, { err: true }); }
    finally { button.disabled = false; }
  },
});
if (typeof PALETTE_SOURCES !== 'undefined') {
  PALETTE_SOURCES.push(() => meCan('media.manage')
    ? [{ label: 'Metadata & Location Privacy', hint: 'settings', icon: 'shield', group: 'Settings', run: () => ACT.setTab('metadata') }]
    : []);
}
function audioPlayerPanel(row, toggle) {
  if (!D.audioPlayer && !audioPlayerLoading && !audioPlayerError) {
    audioPlayerLoading = true;
    get('/api/settings/audio-player').then(ap => { D.audioPlayer = ap; }).catch(e => { audioPlayerError = e.message; })
      .finally(() => { audioPlayerLoading = false; if (S.view === 'settings') render(true); });
  }
  const ap = D.audioPlayer;
  const content = ap
    ? row('Allow automatic lyrics fetching',
        'Off by default. Lets the server look up lyrics from public lyrics services (LRCLIB) for tracks without local embedded tags or sidecar (.lrc / .txt) files. Visitors still choose in the player whether to display lyrics.',
        toggle(!!ap.auto_lyrics, 'apAutoLyrics', audioPlayerBusy ? 'disabled' : ''))
    : audioPlayerError
      ? `<div class="empty">Couldn’t load audio player settings: ${esc(audioPlayerError)} <button class="pill" data-act="apRetry">Retry</button></div>`
      : '<div class="empty">Loading audio player settings…</div>';
  return `<section class="panel span2"><div class="ph"><h5>${icon('music')}Audio Player</h5><span class="small dim">Applies to audio player pages on this site</span></div>${content}</section>`;
}
Object.assign(ACT, {
  apRetry() { audioPlayerError = ''; render(true); },
  async apAutoLyrics(v) {
    if (audioPlayerBusy) return;
    audioPlayerBusy = true;
    try {
      D.audioPlayer = await post('/api/settings/audio-player', { auto_lyrics: !!v });
      note(D.audioPlayer.auto_lyrics ? 'Automatic lyrics fetching enabled' : 'Automatic lyrics fetching disabled');
    } catch (e) {
      note('Couldn’t save audio player settings: ' + e.message, { err: true });
    } finally {
      audioPlayerBusy = false;
      if (S.view === 'settings') render(true);
    }
  },
});
if (typeof PALETTE_SOURCES !== 'undefined') {
  PALETTE_SOURCES.push(() => ['root', 'admin'].includes(D.me?.role)
    ? [{ label: 'Audio Player', hint: 'settings', icon: 'music', group: 'Settings', run: () => ACT.setTab('audio-player') }]
    : []);
}
// key: [kicker, title, load, rows, save actions, extra buttons, wide]
const PAGE_SHEETS = {
  delivery: ['Alerts', 'Delivery', async () => { D.alertsCfg = (await get('/api/alerts')).config; }, notifyRows, ['nSave'],
    () => `<button class="btn btn-secondary" data-act="nTest" ${D.alertsCfg?.configured || D.alertsCfg?.webhooks?.length ? '' : 'disabled'}>Send test</button>${D.alertsCfg?.key_set && meOwner() ? '<button class="btn btn-secondary" data-act="nClear">Remove key</button>' : ''}${D.alertsCfg?.webhooks?.length && meOwner() ? '<button class="btn btn-secondary" data-act="nClearHooks">Remove webhooks</button>' : ''}`],
  autoban: ['Blocklist', 'Auto-ban', loadMe, autobanRows, ['abSave']],
  bots: ['Challenger', 'Settings', async () => { D.bots = await get('/api/bots'); }, botRows, ['botSave'], null, true],
  links: ['Links', 'Link settings', loadMe, linkRows, ['lkSave']],
  files: ['Files', 'Upload settings', async () => { await loadMe(); if (!D.drives) await loadDrives(); },
    (row, toggle) => uploadRows(row) + (D.me.smartsort ? smartsortRows(row, toggle) : ''), ['uSave', 'ssSave']],
};
const sheetBtn = (k, label = 'Settings') => `<button class="pill" data-act="pageSheet" data-arg="${k}" title="${esc(PAGE_SHEETS[k][1])}">${icon('settings', 'sm')}${esc(label)}</button>`;
Object.assign(ACT, {
  async pageSheet(k) {
    const [kicker, title, load, rows, , extra, wide] = PAGE_SHEETS[k];
    try { await load(); } catch (e) { return note('Couldn’t load the settings: ' + e.message); }
    openSheet(kicker, title, rows(setRow, toggle), `<button class="btn btn-primary" data-act="sheetSave" data-arg="${k}">Save</button>${extra ? extra() : ''}`, wide);
  },
  // the save actions return true on success; the sheet stays open on an error so nothing typed is lost
  async sheetSave(k) {
    let ok = true;
    for (const a of PAGE_SHEETS[k][4]) if (!$('#sheet') || !(await ACT[a]())) { ok = false; break; }
    if (ok) closeSheet();
  },
});
Object.assign(ACT, {
  async ssSave() {
    const folders = {};
    document.querySelectorAll('.ss_f').forEach((el) => { folders[el.dataset.cat] = el.value.trim(); });
    const home = $('#ss_home').value.trim();
    try {
      D.me = await post('/api/settings/smartsort', { home: home ? { mount: +$('#ss_mount').value, path: home } : null, assets: $('#ss_assets').value.trim(), folders });
      note('Smart-Sorting saved'); render(true); return true;
    } catch (e) { note('Couldn’t save Smart-Sorting: ' + e.message); }
  },
  async ssRoot(v) { try { D.me = await post('/api/settings/smartsort', { root_to_home: !!v }); render(true); } catch (e) { note(e.message, { err: true }); render(true); } },
  async lkSave() {
    try {
      D.me = await post('/api/settings/links', { default_days: +$('#lk_days').value || 0, per_ip_10m: +$('#lk_ip').value, clicks_10m: +$('#lk_flood').value,
        countries_1h: +$('#lk_cc').value, bot_min: +$('#lk_botmin').value, bot_share: (+$('#lk_botpct').value || 80) / 100 });
      note('Link settings saved'); render(true); return true;
    } catch (e) { note('Couldn’t save the link settings: ' + e.message); }
  },
  async lkGuard(v) { try { D.me = await post('/api/settings/links', { abuse_enabled: !!v }); render(true); } catch (e) { note(e.message, { err: true }); render(true); } },
});
Object.assign(ACT, {
  async tfBegin() {
    try {
      const r = await post('/api/2fa/begin', {});
      openSheet('Authenticator app', 'To proceed, scan this QR code with your authenticator app.', `<div class="twofa">${r.qr ? `<img alt="QR code" src="data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(r.qr)))}">` : ''}
        <div><p class="small">...or enter this key:</p><div class="code">${esc(r.secret.replace(/(.{4})/g, '$1 ').trim())}</div>
        <label class="wide d-grid gap-5 mt-12">Apps Security Code:<input id="tf_code" class="input fs-22 ls-code w-170" inputmode="numeric" autocomplete="one-time-code"></label></div></div>`,
      '<button class="btn btn-primary" data-act="tfEnable">Turn on</button>');
    } catch (e) { note(e.message, { err: true }); }
  },
  async tfEnable() {
    try {
      const r = await post('/api/2fa/enable', { code: $('#tf_code').value });
      openSheet('Authenticator app is on', 'Save your recovery codes', `<p class="small">If you lose your phone, each code works once instead of a code from the app. They are shown only now.</p><div class="code">${r.recovery.map(esc).join('<br>')}</div>`,
        `<button class="btn btn-primary" data-act="fcopy" data-arg="${esc(r.recovery.join('\n'))}">Copy codes</button>`);
      D.me = null; if (S.view === 'settings') render(true);
    } catch (e) { note(e.message, { err: true }); }
  },
  async tfDisable() {
    const code = await ask({ kicker: 'Turn off the authenticator app', title: 'Enter a current code or a recovery code', input: '', ok: 'Turn off', danger: true });
    if (!code) return;
    try { await post('/api/2fa/disable', { code }); note('Authenticator app is off'); D.me = null; render(true); } catch (e) { note(e); }
  },
  async tfRecovery() {
    const code = await ask({ kicker: 'New recovery codes', title: 'Enter a code from the app', input: '', ok: 'Create' });
    if (!code) return;
    try { const r = await post('/api/2fa/recovery', { code }); openSheet('Recovery codes', 'New codes (the old ones stop working)', `<div class="code">${r.recovery.map(esc).join('<br>')}</div>`, `<button class="btn btn-primary" data-act="fcopy" data-arg="${esc(r.recovery.join('\n'))}">Copy codes</button>`); D.me = null; } catch (e) { note(e); }
  },
  pwChange() {
    openSheet('Password', 'Change your password', `<div class="form"><label class="wide">Current password<input id="pw_cur" class="input" type="password" autocomplete="current-password"></label>
      <label class="wide">New password (at least 12 characters)<input id="pw_new" class="input" type="password" autocomplete="new-password"></label>
      <label class="wide">Repeat<input id="pw_new2" class="input" type="password" autocomplete="new-password"></label></div>`, '<button class="btn btn-primary" data-act="pwSave">Change password</button>');
  },
  async pwSave() {
    if ($('#pw_new').value !== $('#pw_new2').value) return fieldError($('#pw_new2'), 'The new passwords don’t match');
    try { await post('/api/password', { current: $('#pw_cur').value, new: $('#pw_new').value }); closeSheet(); location.href = '/login'; } catch (e) { note(e); }
  },
  emailConfigRetry() { alertSettingsError = ''; render(true); },
  async emailConfigSave() {
    const perAlert = Number($('#n_per_alert')?.value), perHour = Number($('#n_per_hour')?.value);
    if (!Number.isInteger(perAlert) || perAlert < 1 || perAlert > 100 ||
        !Number.isInteger(perHour) || perHour < 1 || perHour > 10000) {
      return note('Choose 1–100 notifications per alert and 1–10,000 e-mails per hour', { err: true });
    }
    const body = { mail_silenced: $('#n_silenced').value === '1', max_per_alert_per_hour: perAlert, max_per_hour: perHour };
    if ($('#n_alias')) body.alert_from = $('#n_alias').value.trim();
    try {
      const r = await post('/api/alerts/config', body);
      D.alertsCfg = r.config; if (D.alerts) D.alerts = r;
      note('Alert e-mail settings saved'); render(true);
    } catch (e) { note('Couldn’t save: ' + e.message, { err: true }); }
  },
  async nSave() {
    const body = { to: $('#n_to').value, min_severity: $('#n_sev').value, digest: $('#n_dig').value, digest_hour: +$('#n_hour').value || 8 };
    if ($('#n_from')) body.from = $('#n_from').value; // sender + key: root only (they deliver sign-in codes)
    if ($('#n_key')?.value) body.resend_api_key = $('#n_key').value.trim();
    if ($('#n_prov')) body.provider = nProvider;
    if ($('#n_smtp_host')) body.smtp = { host: $('#n_smtp_host').value.trim(), port: +$('#n_smtp_port').value || 0, security: $('#n_smtp_sec').value, user: $('#n_smtp_user').value.trim(), password: $('#n_smtp_pw').value };
    if ($('#n_hooks')?.value.trim()) body.webhooks = $('#n_hooks').value;
    try { const r = await post('/api/alerts/config', body); D.alertsCfg = r.config; note('Delivery settings saved'); render(true); return true; } catch (e) { note('Couldn’t save: ' + e.message); }
  },
  nProv(p) { // switch in place: a re-render would drop what was typed
    nProvider = p;
    document.querySelectorAll('#n_prov button').forEach((b) => b.classList.toggle('On', b.dataset.arg === p));
    document.querySelectorAll('#sheet [data-prov]').forEach((el) => { el.hidden = el.dataset.prov !== p; });
  },
  async nClear() { try { const r = await post('/api/alerts/config', { clear_key: true }); D.alertsCfg = r.config; render(true); } catch (e) { note(e); } },
  async nTest() { try { await post('/api/alerts/test', {}); note('Test message sent'); } catch (e) { note(e); } },
  whOpenTab() { closeSheet(); ACT.setTab('webhooks'); },
  async nClearHooks() { try { const r = await post('/api/alerts/config', { webhooks: '' }); D.alertsCfg = r.config; closeSheet(); note('Webhooks removed'); } catch (e) { note(e); } },
  async uSave() { try { D.me = await post('/api/settings/upload', { chunk_mb: +$('#u_chunk').value, parallel: +$('#u_par').value, versions_keep: +$('#u_keep').value }); await loadMe(); note('Upload settings saved'); render(true); return true; } catch (e) { note('Couldn’t save the upload settings: ' + e.message); } },
  async botPost(body, ok) {
    try { D.bots = await post('/api/settings/bots', body); await loadMe(); note(ok); render(true); return true; } catch (e) { note('Couldn’t save bot protection: ' + e.message); render(true); }
  },
  botToggle(on) { return ACT.botPost({ enabled: !!on }, on ? 'Bot protection is on' : 'Bot protection is off'); },
  // the one switch: everything from download to a global challenge rule, whatever is missing
  async botActivate(on) {
    if (!on) { const r = await ACT.botPost({ enabled: false }, 'Bot protection is off'); return r; }
    const b = D.bots;
    const ok = await ask({ kicker: 'Challenger', title: 'Activate Anubis?', ok: 'Activate', text: (b.exe ? 'Uses ' + b.exe + '. ' : 'Downloads Anubis ' + b.tested + ' (about 25 MB) from github.com and checks it against GitHub’s SHA-256. ')
      + (b.dry_run ? 'Demo instance: creates the key and policy and switches protection on; registers and starts nothing.'
        : 'Creates the key and policy, registers “' + b.task + '” to start with this PC, starts it, and challenges every page once it answers. Your existing rules stay.') });
    if (!ok) { render(true); return; }
    await ACT.botRun('Activating: ' + (b.exe ? '' : 'downloading, ') + 'starting, checking…', async () => {
      const r = await post('/api/bots/setup', { downloads: !!document.querySelector('[data-change="botDownloads"]')?.checked });
      D.botLog = r.log; note('Anubis is protecting your sites');
    });
  },
  async botDownloads(on) {
    try { D.bots = await post('/api/bots/auto-downloads', { downloads: !!on }); note(on ? 'Direct connections are challenged too' : 'Only browsers are challenged'); render(true); }
    catch (e) { note('Couldn’t save: ' + e.message); render(true); }
  },
  async botUnderAttack() {
    const ok = await ask({ kicker: 'Challenger', title: 'Under Attack Mode for one hour?', danger: true, ok: 'Activate',
      text: 'The hardest puzzle and challenges for direct download tools (cURL, wget, …) on every site of this instance. Real search engines are still let through. It ends by itself; you can stretch or reduce it any time.' });
    if (!ok) return;
    await ACT.botRun('Activating Under Attack Mode…', async () => { D.bots = await post('/api/bots/under-attack', { seconds: 3600 }); note('Under Attack Mode is on for one hour'); });
  },
  async botUaStretch(seconds) {
    try { D.bots = await post('/api/bots/under-attack', { seconds: Math.max(0, (D.bots.under_attack_left || 0) + +seconds) }); note(+seconds > 0 ? 'Under Attack Mode extended' : 'Under Attack Mode shortened'); render(true); }
    catch (e) { note('Couldn’t save: ' + e.message); render(true); }
  },
  async botUaEnd() {
    try { D.bots = await post('/api/bots/under-attack', { seconds: 0 }); note('Under Attack Mode is off – the checkbox is back in charge'); render(true); }
    catch (e) { note('Couldn’t save: ' + e.message); render(true); }
  },
  botDefaults(on) { return ACT.botPost({ defaults: !!on }, 'Saved'); },
  async botSave() {
    const ok = await ACT.botPost({ bind: $('#bt_bind').value, exe: $('#bt_exe').value, difficulty: +$('#bt_diff').value, cookie_domain: $('#bt_cookie').value },
      D.bots.task_installed ? 'Saved. Restart Anubis (step 4) for the change to take effect' : 'Saved');
    return ok;
  },
  async botCheck() { try { D.bots = await get('/api/bots'); render(true); const b = D.bots; note(b.answers ? 'Anubis answers' : b.reachable ? 'Something answers, but not Anubis' : 'Nothing listens on ' + b.bind); } catch (e) { note(e); } },
  // one long call at a time; the page says what it is doing and reloads the state afterwards, whatever happened
  async botRun(msg, fn) {
    if (D.botBusy) return;
    D.botBusy = msg; render(true);
    try { await fn(); } catch (e) { note(e); } finally {
      D.botBusy = '';
      try { D.bots = await get('/api/bots'); await loadMe(); await loadServ(); } catch { /* shown by the next refresh */ }
      render(true);
    }
  },
  async botSetup() {
    const b = D.bots;
    const ok = await ask({ kicker: 'Challenger', title: 'Set up bot protection?', ok: 'Set up', text: (b.exe ? 'Uses ' + b.exe + '. ' : 'Downloads Anubis ' + b.tested + ' (about 25 MB) from github.com and checks it against GitHub’s SHA-256. ')
      + (b.dry_run ? 'Demo instance: creates the key and policy and switches protection on; registers and starts nothing.'
        : 'Creates the key and policy, registers “' + b.task + '” to start with this PC, starts it, and switches protection on once Anubis answers. Nothing is challenged until a Bot challenge rule exists.') });
    if (ok) await ACT.botRun('Setting up: ' + (b.exe ? '' : 'downloading, ') + 'starting, checking…', async () => { const r = await post('/api/bots/setup', {}); D.botLog = r.log; note('Bot protection is on'); });
  },
  async botInstall() {
    await ACT.botRun('Downloading Anubis ' + D.bots.tested + '…', async () => { await post('/api/bots/install', {}); D.botLog = ['Downloaded Anubis ' + D.bots.tested + '; the checksum matched']; note('Anubis installed'); });
  },
  async botTask() {
    const b = D.bots;
    const ok = await ask({ kicker: 'Challenger', title: (b.task_installed ? 'Register Anubis again?' : 'Register Anubis to start with this PC?'), ok: 'Register and start',
      text: 'Runs ' + b.exe + ' at boot, as the other Theriac services do, and starts it now' + (b.task_installed ? ' (it restarts if it is running)' : '') + '.' });
    if (ok) await ACT.botRun('Registering and starting Anubis…', async () => { await post('/api/bots/task', {}); note('Start-up task registered'); });
  },
  async botTaskRemove() {
    const ok = await ask({ kicker: 'Challenger', title: 'Remove the start-up task?', danger: true, ok: 'Remove', text: 'Stops Anubis and takes “' + D.bots.task + '” out of the start-up tasks. The program, key and settings stay.' });
    if (ok) await ACT.botRun('Removing the start-up task…', async () => { await post('/api/bots/task/remove', {}); note('Start-up task removed'); });
  },
  botRestart() { return ACT.botRun('Restarting Anubis…', async () => { await post('/api/bots/restart', {}); note('Anubis restarted'); }); },
  botStop() { return ACT.botRun('Stopping Anubis…', async () => { await post('/api/bots/stop', {}); note('Anubis stopped'); }); },
  async botRuleAdd() {
    const ok = await ask({ kicker: 'Challenger', title: 'Challenge every page on all drives?', ok: 'Add the rule',
      text: 'Adds the rule “Bot challenge” (/*, all drives). Browsers opening a page or a gallery folder solve the puzzle first; direct file requests are not challenged. You can narrow or remove it under Serving › Rules.' });
    if (!ok) return;
    try { await mutate('/api/serving/rule', { name: 'Bot challenge', action: 'challenge', patterns: ['/*'], params: { downloads: false } }, 'Rule added'); } catch { /* shown */ }
  },
  async abToggle(v) { try { await post('/api/settings/autoban', { enabled: !!v }); await loadMe(); render(true); } catch (e) { note(e.message, { err: true }); render(true); } },
  async abSave() { try { await post('/api/settings/autoban', { probes: +$('#ab_probes').value, window_minutes: +$('#ab_win').value, ban_hours: +$('#ab_hours').value }); await loadMe(); note('Auto-ban saved'); render(true); return true; } catch (e) { note('Couldn’t save auto-ban: ' + e.message); } },
  async cfEdge(v) { try { D.cf = await post('/api/cloudflare/settings', { edge_enabled: !!v }); render(true); } catch (e) { note(e.message, { err: true }); render(true); } },
  async cfAuto(v) { try { D.cf = await post('/api/cloudflare/settings', { autopurge: !!v }); render(true); } catch (e) { note(e.message, { err: true }); render(true); } },
  async cfPurgeRetry() {
    try {
      D.cf = await post('/api/cloudflare/purge-retry', {});
      const q = D.cf.queue || {};
      note(q.pending ? q.pending + ' purge(s) still waiting' + (q.ok === false ? ': ' + (q.error || '') : '') : 'Queued Cloudflare purges sent');
      if (S.ftab === 'trash' && typeof pollFiles === 'function') pollFiles(true);
      render(true);
    } catch (e) { note(e.message, { err: true }); }
  },
  cfPurgeUrls() { openSheet('Cloudflare', 'Purge URLs from the cache', `<div class="form"><label class="wide">One URL per line<textarea id="cf_urls" class="input" rows="8" placeholder="https://${esc(cdnHost())}/file.png"></textarea></label></div>`, '<button class="btn btn-primary" data-act="cfPurgeGo">Purge</button>'); },
  async cfPurgeGo() { try { const r = await post('/api/cloudflare/purge', { urls: $('#cf_urls').value.split(/\s+/).filter(Boolean) }); note('Purged ' + r.purged + ' URL(s)'); closeSheet(); } catch (e) { note(e); } },
  async cfPurgeAll() { const ok = await ask({ kicker: 'Cloudflare', title: 'Purge the entire cache of the zone?', danger: true, ok: 'Purge everything', text: 'Every visitor hits the origin until the cache refills.' }); if (ok) { try { await post('/api/cloudflare/purge-all', {}); note('Cache purged'); } catch (e) { note(e); } } },
});

VIEWFN.serving = vServing;
VIEWFN.blacklist = vBlacklist;
VIEWFN.challenger = vChallenger;
VIEWFN.links = vLinks;
VIEWFN.alerts = vAlerts;

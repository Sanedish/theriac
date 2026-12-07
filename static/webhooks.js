/* Settings › Webhooks (hooks.py), in the look of the other settings pages.
     Webhooks         every webhook as a card (name, service, what it sends, who reads it); pick one, or add one
     Channel          the picked one: its address (new only), name, service, and who reads the channel
     What it sends    its jobs as switches; a job that is on shows its own settings right under it
     Look             sender, message style and mentions (Discord), or just the link (other services)
   The preview sits beside the form (sticky) with the message JSON under Advanced; on narrow screens it follows the
   form. One bar at the bottom saves (Discard / Save / Deploy); Remove lives on the channel, Send on the preview.
   Deploy saves and sends: the board when there is one, else a short message saying what the channel will get.
   Owner only, like E-mails: a hook receives security alerts. The webhook addresses never come back from the server. */

const WH = { data: null, loading: false, id: null, p: null, orig: null, newUrl: '', event: 'alert', variant: 'down', cm: null,
  quiet: false, timer: 0, seq: 0, done: '', drag: null };
const WH_FMT = { discord: 'Discord', slack: 'Slack', ntfy: 'ntfy', json: 'JSON' };
const WH_JOBS = [
  ['alert', 'Alerts', 'Every new alert as it happens: outages, failed sign-ins, bans, low disk space.'],
  ['status', 'Status updates', 'A short message when a site goes down and when it is back, with the cause and how long it was down.'],
  ['statuspage', 'Status page', 'One message kept up to date: each site up or down, its uptime and the recent incidents.'],
  ['board', 'Stats board', 'One message kept up to date: a small live dashboard of your traffic.'],
  ['digest', 'Reports', 'A summary of the past day or week, at the hour set under Alerts › Delivery.'],
];
const WH_EVENT_LABEL = { alert: 'Alert', status: 'Status', digest: 'Report', live: 'Board', test: 'Deploy message' };
const whCan = () => meOwner() || meCan('mail.manage');
const whHook = (id) => (WH.data?.hooks || []).find((h) => h.id === id);
const whClone = (o) => JSON.parse(JSON.stringify(o));
const whKind = (url) => { try { const h = new URL(url).hostname.toLowerCase(); return /(^|\.)discord(app)?\.com$/.test(h) ? 'discord' : h === 'hooks.slack.com' ? 'slack' : h === 'ntfy.sh' || h.split('.')[0].includes('ntfy') ? 'ntfy' : 'json'; } catch { return 'json'; } };
const whFmtOf = (p, id, url) => p.format !== 'auto' ? p.format : id === 'new' ? whKind(url) : whHook(id)?.kind || 'json';
const whFmt = () => WH.p ? whFmtOf(WH.p, WH.id, WH.newUrl) : 'json';
const whDefault = (ev) => WH.data?.defaults?.[whFmt()]?.[WH.p.look.compact && whFmt() === 'discord' ? 'compact' : 'normal']?.[ev] || '';
const whJobOn = (j, p = WH.p) => j === 'statuspage' ? p.events.live && p.live.style === 'status' : j === 'board' ? p.events.live && p.live.style === 'dashboard' : !!p.events[j];
const whJobsOf = (p) => WH_JOBS.filter(([j]) => whJobOn(j, p)).map(([, l]) => l);
const whEvents = () => ['alert', 'status', 'digest', 'live'].filter((e) => WH.p.events[e]).concat('test');
const whGet = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const whUrlOk = () => WH.id !== 'new' || /^https?:\/\/[^\s/]+\S*$/.test(WH.newUrl);
const whDirty = () => !!WH.p && (WH.id === 'new' ? !!WH.newUrl : JSON.stringify(WH.p) !== JSON.stringify(WH.orig));
// a row whose setting differs from what is saved gets the accent bar, like Media › Settings
// 'job:<name>' compares whether that job is on (the status page and the stats board share events.live and live.style)
const whChanged = (keys) => WH.id !== 'new' && !!WH.orig && keys.some((k) => k.startsWith('job:') ? whJobOn(k.slice(4), WH.p) !== whJobOn(k.slice(4), WH.orig)
  : JSON.stringify(whGet(WH.p, k)) !== JSON.stringify(whGet(WH.orig, k)));

async function whLoad() { WH.data = await get('/api/webhooks'); }
function whStart(id) {
  if (id === 'new') {
    WH.id = 'new'; WH.newUrl = ''; WH.p = whClone(WH.data.blank);
    WH.p.mode = 'public'; WH.p.events = { alert: false, status: true, digest: false, live: false, test: true };
  } else {
    const h = whHook(id); if (!h) return;
    WH.id = id; WH.p = whClone(h.profile);
  }
  WH.orig = whClone(WH.p);
  const ev = whEvents(); WH.event = ev[0]; WH.variant = 'down'; WH.done = '';
}

// ---------------------------------------------------------------- the page

function vWebhooks() {
  if (!whCan()) return '<section class="panel span2"><div class="empty">Only the owner sets up webhooks: they receive security alerts.</div></section>';
  if (!WH.data) {
    if (!WH.loading) {
      WH.loading = true;
      whLoad().then(() => { if (!WH.id) whStart(WH.data.hooks[0]?.id || 'new'); })
        .catch((e) => note('Couldn’t load the webhooks: ' + e.message)).finally(() => { WH.loading = false; if (S.view === 'webhooks' || (S.view === 'settings' && S.setTab === 'webhooks')) render(true); });
    }
    return '<section class="panel span2"><div class="empty">Loading webhooks…</div></section>';
  }
  if (!WH.p) whStart(WH.data.hooks[0]?.id || 'new');
  setTimeout(whMount, 0);
  return `<div class="wh-page span2" data-scroll="webhooks">
    <section class="panel wh-listpanel" id="wh_list">${whList()}</section>
    <div class="wh-body">
      <div class="wh-col" id="wh_form">${whPanels()}</div>
      <aside class="wh-side" aria-label="Preview">
        <section class="panel wh-prevpanel">
          <div class="ph"><h5>${icon('eye')}Preview</h5><span id="wh_send">${whSendBtn()}</span></div>
          <p class="small dim wh-lede">Sample alerts with this site’s real figures. Nothing is sent until you press Send or Deploy.</p>
          <div class="seg-row wh-evtabs" id="wh_evtabs" role="tablist" aria-label="Message to preview">${whEvTabs()}</div>
          <div class="wh-prev" id="wh_prev" aria-live="polite"><div class="empty">Rendering…</div></div>
          <div class="em-warn" id="wh_warn" hidden></div>
          <details class="em-help wh-adv" id="wh_tpl"><summary>${icon('code', 'sm')}Advanced: the message JSON <span class="dim" id="wh_tpl_state"></span></summary>
            <div class="em-bar"><span class="small dim">What is sent for <b id="wh_tpl_ev"></b>. Click a variable to insert it.</span><div class="grow"></div>
              <button class="pill" data-act="whTplDefault" title="Back to the built-in message">${icon('rotate-ccw', 'sm')}Built-in</button></div>
            <div class="em-cm" id="wh_cm"></div>
            <div class="em-vars" id="wh_vars"></div></details>
        </section>
      </aside>
    </div>
    <div class="wh-savebar" id="wh_deploy" role="status">${whBarHtml()}</div>
  </div>`;
}

const whOpt = (v, items) => items.map(([k, l]) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${esc(l)}</option>`).join('');
// sizes, not pixel widths: s (a number), m (a name), l (an address); full width on phones
const whIn = (id, v, ph = '', size = 'm', extra = '') => `<input id="${id}" class="input wh-in-${size}" value="${esc(v ?? '')}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off" ${extra}>`;
const whSw = (on, act, arg, dis = '', label = '') => `<label class="sw" title="${on ? 'On' : 'Off'}"><input type="checkbox" ${act ? `data-change="${act}" data-arg="${arg}"` : `id="${arg}"`} ${on ? 'checked' : ''} ${dis} ${label ? `aria-label="${esc(label)}"` : ''}><b></b></label>`;
const whSeg = (cur, items, act, label = '') => `<div class="seg-row" role="group" ${label ? `aria-label="${esc(label)}"` : ''}>${items.map(([v, l]) => `<button type="button" class="${String(cur) === String(v) ? 'on' : ''}" data-act="${act}" data-arg="${v}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join('')}</div>`;
// one label / control row; cls 'wh-stack' puts the control under the label at full width (addresses, figure lists)
const whRow = (keys, title, desc, ctl, cls = '', forId = '') => `<div class="set-row ${cls}${whChanged(keys) ? ' wh-changed' : ''}" data-keys="${esc(keys.join(' '))}"><div class="min-w0">${forId ? `<label class="h800" for="${forId}">${esc(title)}</label>` : `<div class="h800">${esc(title)}</div>`}
  ${desc ? `<div class="small dim">${desc}</div>` : ''}</div>${ctl ? `<div class="set-ctl">${ctl}</div>` : ''}</div>`;
const WH_COLS = [['info', 'Info'], ['warning', 'Warning'], ['critical', 'Critical'], ['ok', 'OK']];
const whCap = (t, first = false) => `<div class="cap wh-cap${first ? ' first' : ''}">${esc(t)}</div>`;
const whPanel = (ic, title, side, body, cls = '') => `<section class="panel wh-panel ${cls}"><div class="ph"><h5>${icon(ic)}${esc(title)}</h5>${side}</div>${body}</section>`;
const whTag = (t, cls = '') => `<span class="tag wh-tag ${cls}">${t}</span>`;

// ---------------------------------------------------------------- the webhooks, as cards

function whCard(h) {
  const on = WH.id === h.id, p = on ? WH.p : h.profile, jobs = whJobsOf(p), pub = p.mode === 'public';
  const err = h.board?.error && p.events.live;
  return `<button type="button" class="wh-hook${on ? ' on' : ''}" data-act="whPick" data-arg="${h.id}" role="tab" aria-selected="${on}">
    <span class="wh-hook-top"><b class="ell wh-hook-name">${esc(p.name || h.host)}</b>${whTag(icon(pub ? 'globe' : 'lock', 'sm') + (pub ? 'Public' : 'Private'), pub ? 'pub' : '')}</span>
    <span class="small dim ell">${esc(WH_FMT[whFmtOf(p, h.id)] || 'JSON')} · ${esc(h.host)}</span>
    <span class="small ell wh-hook-jobs ${jobs.length ? '' : 'dim'}">${err ? `<span class="wh-bad">${icon('triangle-alert', 'sm')}Board failed · </span>` : ''}${esc(jobs.length ? jobs.join(' · ') : 'Nothing switched on')}</span>
    <span class="wh-dot" title="Unsaved changes" aria-hidden="true"></span>
  </button>`;
}
function whList() {
  const d = WH.data, n = d.hooks.length, isNew = WH.id === 'new';
  // the one being added shows as a card of its own until it is saved
  const draft = isNew ? `<div class="wh-hook wh-hook-new on" aria-current="true">
      <span class="wh-hook-top"><b class="ell wh-hook-name">${esc(WH.p.name || 'New webhook')}</b>${whTag('new')}</span>
      <span class="small dim ell">${WH.newUrl ? esc(WH_FMT[whFmtOf(WH.p, 'new', WH.newUrl)]) + ' · not saved yet' : 'Paste its address below'}</span></div>` : '';
  const full = n >= d.max;
  const side = `<span class="wh-ph-side"><span class="small dim">${n ? `${n} of ${d.max}` : 'none yet'}${full ? ' · remove one to add another' : ''}</span>
    <button type="button" class="pill${n ? '' : ' acc'}" data-act="whPick" data-arg="new" ${full || isNew ? 'disabled' : ''} title="${full ? `${d.max} is the most there can be` : 'Discord, Slack, ntfy or any JSON receiver'}">${icon('plus', 'sm')}Add a webhook</button></span>`;
  return `<div class="ph"><h5>${icon('send')}Webhooks</h5>${side}</div>
    ${n || isNew ? `<div class="wh-hooks" role="tablist" aria-label="Webhooks">${d.hooks.map(whCard).join('')}${draft}</div>`
    : '<p class="small dim wh-lede">Send alerts, status updates, a status page or a live stats board to Discord, Slack, ntfy or any JSON receiver.</p>'}`;
}

// ---------------------------------------------------------------- the form for the picked one

function whJobSettings(j) {
  const d = WH.data, p = WH.p, h = whHook(WH.id), pub = p.mode === 'public', isNew = WH.id === 'new';
  if (j === 'alert') {
    return whRow(['min_severity'], 'Send alerts from', p.events.status ? 'Outages go out as status updates, so they aren’t repeated here.' : 'Lower levels stay in the Alerts view.',
      `<select id="wh_sev" class="input">${whOpt(p.min_severity, [['', 'Alerts › Delivery’s level'], ['info', 'Info and up'], ['warning', 'Warning and up'], ['critical', 'Critical only']])}</select>`, '', 'wh_sev')
      + (pub ? `<div class="wh-hint">${icon('info', 'sm')}<span>This channel is public: alerts shrink to “site is down / back up” for your public hosts and the error-rate alert. Everything else is left out.</span></div>` : '');
  }
  if (j === 'digest') return whRow(['fields.digest'], 'Figures', 'In this order. Drag a figure, or use its arrows, to move it.', whChips('digest'), 'wh-stack');
  if (j === 'statuspage' || j === 'board') {
    const st = j === 'statuspage', b = h?.board || {};
    return whRow(['live.interval'], 'Update every', 'Minutes between edits of the message, 1 to 1440.',
      whIn('wh_interval', p.live.interval, '', 's', 'inputmode="numeric" aria-describedby="wh_interval_u"') + '<span class="small dim" id="wh_interval_u">min</span>', '', 'wh_interval')
      + whRow(['live.range'], st ? 'Uptime over' : 'Totals over', st ? 'The range of the uptime and the incident list.' : 'The range of the totals.',
        `<select id="wh_range" class="input">${whOpt(p.live.range, Object.entries(d.ranges))}</select>`, '', 'wh_range')
      + (st ? '' : whRow(['fields.live'], 'Figures', 'On the board, in this order. Drag a figure, or use its arrows, to move it.', whChips('live'), 'wh-stack'))
      + (!isNew && b.posted ? whRow([], 'The message in the channel', `Posted ${esc(fmt.dt(b.posted))}${b.updated ? ', last updated ' + esc(fmt.dt(b.updated)) : ''}.`
        + (b.error ? `<div class="wh-bad">${icon('triangle-alert', 'sm')}Last update failed: ${esc(b.error)}</div>` : ''),
        `<button type="button" class="pill" data-act="whRepost" title="Delete it and post a fresh copy at the bottom of the channel">${icon('arrow-down', 'sm')}Move to the bottom</button>`) : '');
  }
  return '';
}

function whPanels() {
  const d = WH.data, p = WH.p, hookFmt = whFmt(), dis = hookFmt === 'discord', pub = p.mode === 'public', isNew = WH.id === 'new';
  const h = whHook(WH.id);
  // Channel: which webhook this is, and who reads it
  const chan = (isNew ? whRow([], 'Address', 'In Discord: channel settings › Integrations › Webhooks › New Webhook › Copy Webhook URL. Slack, ntfy and any JSON receiver work too.',
      whIn('wh_url', WH.newUrl, 'https://discord.com/api/webhooks/…', 'l', 'type="url" inputmode="url"'), 'wh-stack', 'wh_url') : '')
    + whRow(['name'], 'Name', 'Only shown here, to tell your webhooks apart.', whIn('wh_name', p.name, '#status', 'm', 'maxlength="60"'), '', 'wh_name')
    + whRow(['format'], 'Service', isNew && !WH.newUrl ? 'Auto: worked out from the address.' : `Auto: ${WH_FMT[whFmtOf({ format: 'auto' }, WH.id, WH.newUrl)]}, from the address.`,
      `<select id="wh_format" class="input">${whOpt(p.format, [['auto', 'Auto'], ['discord', 'Discord'], ['slack', 'Slack'], ['ntfy', 'ntfy'], ['json', 'JSON']])}</select>`, '', 'wh_format')
    + whRow(['mode'], 'Who reads this channel', pub ? 'The public, like a status page: your public sites up or down, when, for how long and why. No addresses, user names, paths or internal services.'
      : 'Only you and your team: everything, with details such as addresses, user names and error messages.',
    whSeg(p.mode, [['full', icon('lock', 'sm') + 'Private'], ['public', icon('globe', 'sm') + 'Public']], 'whMode', 'Who reads this channel'));
  const chanSide = isNew ? '<span class="small dim">new · not saved yet</span>'
    : `<span class="wh-ph-side"><span class="small dim ell">${esc(WH_FMT[hookFmt])} · ${esc(h?.host || '')}</span>
      <button type="button" class="pill danger" data-act="whRemove" title="Stop sending to this webhook">${icon('trash', 'sm')}Remove</button></span>`;
  // What it sends: each job, and right under it the settings it uses
  const liveOn = p.events.live ? (p.live.style === 'status' ? 'statuspage' : 'board') : '';
  const jobs = WH_JOBS.map(([j, l, t]) => {
    const live = j === 'statuspage' || j === 'board', off = live && !dis, on = whJobOn(j);
    const keys = live ? ['job:' + j] : ['events.' + j];
    let desc = esc(t);
    if (off) desc = 'Discord only: other services can’t edit a message in place.';
    else if (live && !on && liveOn) desc += ` <span class="wh-note">Replaces the ${liveOn === 'board' ? 'stats board' : 'status page'}: a webhook keeps one such message.</span>`;
    const sub = on ? whJobSettings(j) : '';
    return `<div class="wh-job${on ? ' on' : ''}${off ? ' off' : ''}">${whRow(keys, l, desc, (off ? whTag('Discord only') : '') + whSw(on, 'whJobT', j, off ? 'disabled' : '', l))}
      ${sub ? `<div class="wh-sub">${sub}</div>` : ''}</div>`;
  }).join('');
  const jobsTxt = whJobsOf(p);
  // Look: only what the jobs use
  let look;
  if (dis) {
    look = whCap('Sender', true)
      + whRow(['look.username'], 'Bot name', 'Empty: the name set in Discord.', whIn('wh_user', p.look.username, '', 'm', 'maxlength="80"'), '', 'wh_user')
      + whRow(['look.avatar_url'], 'Avatar', 'An https:// image. Empty: the one set in Discord.', whIn('wh_avatar', p.look.avatar_url, 'https://…/logo.png', 'l'), '', 'wh_avatar')
      + whRow(['look.link'], 'Link', 'Where titles link to, e.g. your public stats page.', whIn('wh_link', p.look.link, 'https://stats.example.com', 'l'), '', 'wh_link')
      + whCap('Messages')
      + whRow(['look.compact'], 'Style', p.look.compact ? 'One plain line per message.' : 'Cards with a coloured bar, a title and fields.',
        whSeg(p.look.compact ? 1 : 0, [[0, 'Cards'], [1, 'One line']], 'whCompact', 'Message style'))
      + (p.look.compact ? '' : whRow(['look.colors'], 'Colours', `The bar beside each card, in order: ${WH_COLS.map(([k, t]) => `<b class="wh-lg" id="wh_lg_${k}" style="color:${esc(p.look.colors[k])}">${t}</b>`).join(' · ')}.`,
        `<span class="wh-cols">${WH_COLS.map(([k, t]) => `<input type="color" id="wh_col_${k}" class="input" value="${esc(p.look.colors[k])}" title="${t}" aria-label="${t} colour">`).join('')}<button type="button" class="pill wh-col-reset" data-act="whColReset" title="Back to Discord’s colours" aria-label="Back to Discord’s colours">${icon('rotate-ccw', 'sm')}</button></span>`)
        + whRow(['look.footer'], 'Footer', 'Empty: site name · dashboard name.', whIn('wh_footer', p.look.footer, '', 'm', 'maxlength="200"'), '', 'wh_footer')
        + whRow(['look.thumbnail'], 'Thumbnail', 'A small https:// image at the top right of cards.', whIn('wh_thumb', p.look.thumbnail, 'https://…', 'l'), '', 'wh_thumb')
        + whRow(['look.timestamp'], 'Time under cards', 'Shown in each reader’s own time zone.', whSw(p.look.timestamp, '', 'wh_ts', '', 'Time under cards')));
    if (p.events.alert || p.events.status) {
      look += whCap('Notify people')
        + whRow(['look.mention'], 'Mention', 'A role &lt;@&amp;id&gt;, a user &lt;@id&gt;, @here or @everyone. Nothing else in a message can ping.', whIn('wh_mention', p.look.mention, '<@&123456789012345678>', 'm'), '', 'wh_mention')
        + whRow(['look.mention_on'], 'Mention on', 'Outages count as warnings.', `<select id="wh_mention_on" class="input">${whOpt(p.look.mention_on, [['critical', 'Critical alerts'], ['warning', 'Warnings and outages'], ['all', 'Every message'], ['never', 'Never']])}</select>`, '', 'wh_mention_on');
    }
  } else {
    look = whRow(['look.link'], 'Link', 'Sent along with each message, e.g. your public stats page.', whIn('wh_link', p.look.link, 'https://stats.example.com', 'l'), '', 'wh_link')
      + `<p class="small dim wh-lede">${esc(WH_FMT[hookFmt])} messages use the service’s own look. Discord webhooks also get a bot name, avatar, colours and mentions.</p>`;
  }
  return whPanel('hash', 'Channel', chanSide, chan)
    + whPanel('list-checks', 'What it sends', `<span class="small dim">${jobsTxt.length ? `${jobsTxt.length} of ${WH_JOBS.length} on` : 'nothing yet: switch on at least one'}</span>`, jobs, 'wh-jobs')
    + whPanel('palette', 'Look', `<span class="small dim">${dis ? 'how messages look in Discord' : 'how messages are sent'}</span>`, look);
}

// the figures of a report or board: numbered chips in order; drag, arrows or × to change them
function whChips(which) {
  const F = WH.data.fields, picked = WH.p.fields[which], pub = WH.p.mode === 'public';
  const chips = picked.map((k, i) => {
    const label = F[k]?.label || k, hidden = pub && !F[k]?.public;
    return `<li class="wh-chip${hidden ? ' off' : ''}" draggable="true" data-figs="${which}" data-i="${i}" title="${hidden ? 'Not public: left out of this channel' : 'Drag to move'}">
      <span class="wh-chip-n" aria-hidden="true">${i + 1}</span><span class="wh-chip-l">${esc(label)}</span>
      <button type="button" data-act="whChipMove" data-arg="${which}|${i}|-1" ${i ? '' : 'disabled'} aria-label="Move ${esc(label)} earlier" title="Earlier">${icon('chevron-left', 'sm')}</button><button type="button" data-act="whChipMove" data-arg="${which}|${i}|1" ${i < picked.length - 1 ? '' : 'disabled'} aria-label="Move ${esc(label)} later" title="Later">${icon('chevron-right', 'sm')}</button><button type="button" class="x" data-act="whChipDel" data-arg="${which}|${i}" aria-label="Remove ${esc(label)}" title="Remove">${icon('x', 'sm')}</button></li>`;
  }).join('');
  const rest = Object.keys(F).filter((k) => !picked.includes(k) && !(pub && !F[k].public));
  return `<div class="wh-figs"><ol class="wh-chips">${chips || '<li class="small dim wh-none">No figures yet: add one.</li>'}</ol>
    ${rest.length ? `<select class="input wh-chip-add" data-change="whChipAdd" data-arg="${which}" aria-label="Add a figure"><option value="">＋ Add a figure</option>${rest.map((k) => `<option value="${k}">${esc(F[k].label)}</option>`).join('')}</select>` : ''}</div>`;
}

function whEvTabs() {
  const tabs = [];
  for (const e of whEvents()) {
    if (e === 'status') tabs.push(['status:down', 'Down'], ['status:up', 'Back up']);
    else tabs.push([e + ':down', WH_EVENT_LABEL[e]]);
  }
  return tabs.map(([k, l]) => `<button type="button" role="tab" class="${WH.event + ':' + WH.variant === k ? 'on' : ''}" aria-selected="${WH.event + ':' + WH.variant === k}" data-act="whEvent" data-arg="${k}">${esc(l)}</button>`).join('');
}
const whSendBtn = () => WH.id === 'new' ? '' : `<button type="button" class="pill" data-act="whTest" title="Send the message shown below to the channel, with sample data">${icon('send', 'sm')}Send this</button>`;

function whBarHtml() {
  const isNew = WH.id === 'new', h = whHook(WH.id), jobs = whJobsOf(WH.p), dirty = whDirty(), urlOk = whUrlOk();
  const n = isNew ? 0 : document.querySelectorAll('#wh_form .wh-changed').length;
  const what = isNew && !urlOk ? (WH.newUrl ? 'That isn’t a web address yet: it starts with https://.' : 'Paste the webhook’s address to add it.')
    : !jobs.length ? 'Switch on at least one job to deploy.'
      : WH.p.events.live && whFmt() === 'discord' ? `Deploy saves and ${h?.board.posted ? 'updates' : 'posts'} the ${WH.p.live.style === 'status' ? 'status page' : 'stats board'} in the channel.`
        : 'Deploy saves and sends one message saying what this channel will get.';
  const head = isNew ? 'New webhook' : dirty ? (n ? `${n} unsaved change${n === 1 ? '' : 's'}` : 'Unsaved changes') : 'All saved';
  const cancel = isNew ? (WH.data.hooks.length ? '<button type="button" class="btn btn-secondary" data-act="whCancel">Cancel</button>' : '')
    : dirty ? '<button type="button" class="btn btn-secondary" data-act="whDiscard" title="Back to what is saved">Discard</button>' : '';
  return `<span class="wh-state"><span class="wh-state-dot" aria-hidden="true"></span><span class="min-w0"><span class="h800">${esc(head)}</span>
      <span class="small dim wh-state-msg">${esc(WH.done || what)}</span></span></span>
    <span class="wh-acts">${cancel}
      <button type="button" class="btn btn-secondary" data-act="whSave" ${(isNew ? urlOk : dirty) ? '' : 'disabled'} title="${isNew ? 'Add it without sending anything' : 'Save without sending anything'}">${icon('save', 'sm')}Save</button>
      <button type="button" class="btn btn-primary" data-act="whDeploy" ${jobs.length && urlOk ? '' : 'disabled'} title="Save, then show it in the channel">${icon('send', 'sm')}Deploy</button></span>`;
}

// ---------------------------------------------------------------- reading the form, redrawing parts of it

function whCollect() {
  const p = WH.p, set = (id, fn) => { const el = $('#' + id); if (el) fn(el); };
  set('wh_url', (el) => { WH.newUrl = el.value.trim(); });
  set('wh_name', (el) => { p.name = el.value; });
  set('wh_format', (el) => { p.format = el.value; });
  set('wh_sev', (el) => { p.min_severity = el.value; });
  set('wh_user', (el) => { p.look.username = el.value; });
  set('wh_avatar', (el) => { p.look.avatar_url = el.value.trim(); });
  set('wh_mention', (el) => { p.look.mention = el.value.trim(); });
  set('wh_mention_on', (el) => { p.look.mention_on = el.value; });
  set('wh_link', (el) => { p.look.link = el.value.trim(); });
  set('wh_thumb', (el) => { p.look.thumbnail = el.value.trim(); });
  set('wh_footer', (el) => { p.look.footer = el.value; });
  for (const k of ['info', 'warning', 'critical', 'ok']) set('wh_col_' + k, (el) => { p.look.colors[k] = el.value.toUpperCase(); });
  set('wh_ts', (el) => { p.look.timestamp = el.checked; });
  set('wh_interval', (el) => { p.live.interval = Math.max(1, Math.min(1440, parseInt(el.value, 10) || 5)); });
  set('wh_range', (el) => { p.live.range = el.value; });
  return p;
}
// redraws keep the keyboard focus on the control that was used, when it is still there
function whRedraw() {
  const a = document.activeElement, key = a && $('#wh_form')?.contains(a) ? (a.id ? '#' + a.id : a.dataset.act ? `[data-act="${a.dataset.act}"][data-arg="${CSS.escape(a.dataset.arg || '')}"]` : a.dataset.change ? `[data-change="${a.dataset.change}"][data-arg="${CSS.escape(a.dataset.arg || '')}"]` : '') : '';
  const f = $('#wh_form'); if (f) f.innerHTML = whPanels();
  if (key) { const el = $('#wh_form ' + key); if (el && !el.disabled) el.focus({ preventScroll: true }); }
  if (!whEvents().includes(WH.event)) { WH.event = whEvents()[0]; WH.variant = 'down'; }
  const t = $('#wh_evtabs'); if (t) t.innerHTML = whEvTabs();
  whListDraw(); whBar(); whTplShow();
}
function whListDraw() { const l = $('#wh_list'); if (l) l.innerHTML = whList(); }
// the marks follow the typing without redrawing the form (that would take the cursor away)
function whMarks() {
  document.querySelectorAll('#wh_form .set-row[data-keys]').forEach((r) => {
    const keys = r.dataset.keys ? r.dataset.keys.split(' ') : [];
    r.classList.toggle('wh-changed', keys.length > 0 && whChanged(keys));
  });
}
function whBar() {
  const b = $('#wh_deploy'); if (!b) return;
  const dirty = whDirty();
  b.innerHTML = whBarHtml(); b.classList.toggle('dirty', dirty);
  $('.wh-hook.on')?.classList.toggle('dirty', dirty && WH.id !== 'new');
  whFit();
}
// the sticky preview fits between the top of Settings' scroll box and the save bar
function whFit() {
  const page = $('.wh-page'), bar = $('#wh_deploy'), box = page?.closest('.settings');
  if (!page || !bar || !box) return;
  page.style.setProperty('--wh-side-h', Math.max(320, box.clientHeight - bar.offsetHeight - 6) + 'px');
}
window.addEventListener('resize', () => whFit());
function whTouched() { WH.done = ''; whMarks(); whBar(); clearTimeout(WH.timer); WH.timer = setTimeout(whPreview, 350); }

function whMount() {
  const page = $('.wh-page');
  if (!page) return;
  if (page.dataset.wired === WH.id) { if (!$('#wh_cm .CodeMirror') && !$('#wh_cm textarea')) whMountCm(); whBar(); return; }
  page.dataset.wired = WH.id;
  const form = $('#wh_form');
  form.addEventListener('input', (e) => {
    if (e.target.id?.startsWith('wh_col_')) { const lg = $('#wh_lg_' + e.target.id.slice(7)); if (lg) lg.style.color = e.target.value; }  // the legend follows the picker
    if (!e.target.matches('input:not([type=checkbox]):not([type=color])')) return;
    const before = whFmt();
    whCollect();
    if (e.target.id === 'wh_url' && before !== whFmt()) {  // a pasted Discord address: Discord's settings and jobs appear
      const pos = e.target.selectionStart;
      whRedraw();
      const u = $('#wh_url'); if (u) { u.focus(); u.setSelectionRange(pos, pos); }
    }
    if (e.target.id === 'wh_name') { const n = $('.wh-hook.on .wh-hook-name'); if (n) n.textContent = WH.p.name || (WH.id === 'new' ? 'New webhook' : whHook(WH.id)?.host || ''); }
    else if (e.target.id === 'wh_url') whListDraw();
    whTouched();
  });
  form.addEventListener('change', (e) => {
    if (e.target.dataset.change) return;  // switches and the figure picker have their own actions
    whCollect();
    if (e.target.id === 'wh_format') whRedraw();
    if (e.target.id === 'wh_interval') e.target.value = WH.p.live.interval;  // show the value that is kept (1 to 1440)
    whTouched();
  });
  // figures: drag a chip onto another to put it there (the arrows do the same without a mouse)
  form.addEventListener('dragstart', (e) => {
    const c = e.target.closest?.('.wh-chip'); if (!c) return;
    WH.drag = { w: c.dataset.figs, i: +c.dataset.i }; c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.dataset.i);
  });
  form.addEventListener('dragover', (e) => {
    const c = e.target.closest?.('.wh-chip'); if (!c || !WH.drag || c.dataset.figs !== WH.drag.w) return;
    e.preventDefault(); form.querySelectorAll('.wh-chip.over').forEach((x) => x !== c && x.classList.remove('over')); c.classList.add('over');
  });
  form.addEventListener('dragleave', (e) => { e.target.closest?.('.wh-chip')?.classList.remove('over'); });
  form.addEventListener('drop', (e) => {
    const c = e.target.closest?.('.wh-chip'); if (!c || !WH.drag || c.dataset.figs !== WH.drag.w) return;
    e.preventDefault();
    const L = WH.p.fields[WH.drag.w], to = +c.dataset.i, [k] = L.splice(WH.drag.i, 1);
    L.splice(to, 0, k); WH.drag = null; whCollect(); whRedraw(); whTouched();
  });
  form.addEventListener('dragend', () => { WH.drag = null; form.querySelectorAll('.wh-chip').forEach((x) => x.classList.remove('dragging', 'over')); });
  whMountCm();
  whTplShow();
  whBar();
  whPreview();
}
function whMountCm() {
  const host = $('#wh_cm');
  if (!host) return;
  const tpl = $('#wh_tpl');
  const mountCm = () => {
    host.innerHTML = '';
    WH.cm = CodeMirror(host, { value: '', mode: { name: 'javascript', json: true }, lineNumbers: true, lineWrapping: true, matchBrackets: true,
      autoCloseBrackets: true, indentUnit: 2, tabSize: 2, inputStyle: 'contenteditable' });
    WH.cm.on('change', whTplChanged);
    whTplShow();
  };
  if (window.CodeMirror) {
    mountCm();
    tpl?.addEventListener('toggle', () => WH.cm?.refresh?.());
  } else {
    host.innerHTML = '<textarea class="input mono em-ta" spellcheck="false" aria-label="Message JSON"></textarea>';
    const ta = host.firstChild;
    WH.cm = { getValue: () => ta.value, setValue: (v) => { ta.value = v; }, refresh() {}, focus: () => ta.focus(),
      replaceSelection: (t) => { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); whTplChanged(); } };
    ta.addEventListener('input', whTplChanged);
    whTplShow();
    const upgradeCm = () => {
      if (window.CodeMirror) { mountCm(); return; }
      window.loadCodeMirror?.().then(() => { if ($('#wh_cm') === host) mountCm(); }, () => {});
    };
    if (tpl?.open) upgradeCm();
    else tpl?.addEventListener('toggle', () => { if (tpl.open) upgradeCm(); }, { once: true });
  }
}
function whTplShow() {
  if (!WH.cm || !WH.p) return;
  WH.quiet = true; WH.cm.setValue(WH.p.templates[WH.event] || whDefault(WH.event)); WH.quiet = false;
  const st = $('#wh_tpl_state'); if (st) st.textContent = WH.p.templates[WH.event] ? '· customised' : '';
  const ev = $('#wh_tpl_ev'); if (ev) ev.textContent = (WH.data.events[WH.event] || WH.event).toLowerCase();
  const vars = $('#wh_vars');
  if (vars) vars.innerHTML = (WH.data.vars[WH.event] || []).map(([n, dsc]) => `<button class="em-var" data-act="whInsert" data-arg="${esc(n)}" title="Insert at the cursor"><code>{{${esc(n)}}}</code><span>${esc(dsc)}</span></button>`).join('');
}
function whTplChanged() {
  if (WH.quiet || !WH.cm) return;
  const val = WH.cm.getValue();
  WH.p.templates[WH.event] = val.trim() === whDefault(WH.event).trim() ? '' : val;
  const st = $('#wh_tpl_state'); if (st) st.textContent = WH.p.templates[WH.event] ? '· customised' : '';
  whTouched();
}

async function whPreview() {
  if (!WH.p || !$('#wh_prev')) return;
  whCollect();
  const seq = ++WH.seq, w = $('#wh_warn');
  if (WH.id === 'new' && !/^https?:\/\/\S+/.test(WH.newUrl)) {
    $('#wh_prev').innerHTML = '<div class="empty">Paste the webhook’s address to see a preview.</div>'; w.hidden = true; return;
  }
  try {
    const body = { profile: WH.p, event: WH.event, variant: WH.variant };
    if (WH.id === 'new') body.url = WH.newUrl; else body.id = WH.id;
    const r = await post('/api/webhooks/preview', body);
    if (seq !== WH.seq) return;
    $('#wh_prev').innerHTML = r.body ? (r.format === 'discord' ? whDiscord(r.body) : `<pre class="wh-json">${esc(JSON.stringify(r.body, null, 2))}</pre>`) : '<div class="empty">Nothing to show.</div>';
    const warn = [r.error, r.unknown?.length ? 'Not a variable here (left empty): ' + r.unknown.join(', ') : ''].filter(Boolean).join(' · ');
    w.hidden = !warn; w.textContent = warn;
  } catch (e) { if (seq === WH.seq) { w.hidden = false; w.textContent = 'No preview: ' + e.message; } }
}

// ---------------------------------------------------------------- a Discord look-alike, for the preview only

function whMd(s) {
  let out = esc(String(s || ''));
  const keep = [];
  out = out.replace(/\\(&lt;|&gt;|&amp;|&quot;|&#39;|[\\*_~`|[\]#])/g, (m, c) => { keep.push(c); return `\u0000${keep.length - 1}\u0000`; });
  const when = (t, f) => {
    const d = new Date(t * 1000), s2 = Math.round((Date.now() - d) / 1000);
    if (f === 'R') return s2 < 45 ? 'just now' : s2 < 90 ? 'a minute ago' : s2 < 5400 ? Math.round(s2 / 60) + ' minutes ago' : s2 < 129600 ? Math.round(s2 / 3600) + ' hours ago' : d.toLocaleDateString();
    if (f === 't') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleString([], { dateStyle: 'long', timeStyle: 'short' });
  };
  out = out.replace(/```([\s\S]+?)```/g, '<pre>$1</pre>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/__(.+?)__/g, '<u>$1</u>').replace(/\*(.+?)\*/g, '<i>$1</i>').replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/&lt;t:(-?\d+)(?::([tTdDfFR]))?&gt;/g, (m, t, f) => `<span class="wh-time">${esc(when(+t, f))}</span>`)
    .replace(/&lt;@&amp;(\d+)&gt;/g, '<span class="wh-ment">@role</span>').replace(/&lt;@!?(\d+)&gt;/g, '<span class="wh-ment">@user</span>')
    .replace(/@(everyone|here)\b/g, '<span class="wh-ment">@$1</span>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<span class="wh-link">$1</span>')
    .replace(/^&gt; (.*)$/gm, '<span class="wh-quote">$1</span>').replace(/\n/g, '<br>');
  return out.replace(/\u0000(\d+)\u0000/g, (m, i) => keep[+i]);
}

function whDiscord(b) {
  const name = b.username || 'Theriac', now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const embeds = (b.embeds || []).map((e) => {
    const col = e.color != null ? '#' + Number(e.color).toString(16).padStart(6, '0') : 'var(--wh-line)';
    const fields = (e.fields || []).map((f) => `<div class="wh-f ${f.inline ? 'in' : ''}"><div class="wh-fn">${whMd(f.name)}</div><div class="wh-fv">${whMd(f.value)}</div></div>`).join('');
    return `<div class="wh-embed" style="border-left-color:${col}"><div class="wh-eb">
      ${e.author ? `<div class="wh-author">${esc(e.author.name)}</div>` : ''}
      ${e.title ? `<div class="wh-title ${e.url ? 'link' : ''}">${whMd(e.title)}</div>` : ''}
      ${e.description ? `<div class="wh-desc">${whMd(e.description)}</div>` : ''}
      ${fields ? `<div class="wh-fields">${fields}</div>` : ''}
      ${e.image ? '<div class="wh-img">image</div>' : ''}
      ${e.footer || e.timestamp ? `<div class="wh-foot">${esc(e.footer?.text || '')}${e.footer && e.timestamp ? ' • ' : ''}${e.timestamp ? 'Today at ' + now : ''}</div>` : ''}
      </div>${e.thumbnail ? '<div class="wh-thumb" title="Thumbnail (loaded by Discord)">img</div>' : ''}</div>`;
  }).join('');
  return `<div class="wh-dc"><div class="wh-av">${esc(name.slice(0, 1).toUpperCase())}</div><div class="wh-main">
    <div class="wh-head"><b>${esc(name)}</b><span class="wh-app">APP</span><span class="wh-when">Today at ${now}</span></div>
    ${b.content ? `<div class="wh-content">${whMd(b.content)}</div>` : ''}${embeds}</div></div>`;
}

// ---------------------------------------------------------------- actions

async function whSaveProfile() {
  whCollect();
  if (WH.id === 'new') {
    if (!whUrlOk()) throw new Error('paste the webhook’s address first');
    const before = new Set(WH.data.hooks.map((h) => h.id));
    WH.data = await post('/api/webhooks/add', { url: WH.newUrl, profile: WH.p });
    const h = WH.data.hooks.find((x) => !before.has(x.id));
    if (h) WH.id = h.id;
  } else {
    WH.data = await post('/api/webhooks/save', { id: WH.id, profile: WH.p });
  }
  WH.p = whClone(whHook(WH.id).profile); WH.orig = whClone(WH.p);
}
const whLeave = async () => !whDirty() || ask({ kicker: 'Webhooks', title: WH.id === 'new' ? 'Drop the new webhook?' : 'Leave without saving?', ok: 'Leave',
  text: WH.id === 'new' ? 'It isn’t added yet: the address you pasted is lost.' : 'Your changes to this webhook are lost.' });

Object.assign(ACT, {
  async whPick(id) {
    if (id === WH.id || !(await whLeave())) return;
    whStart(id); render(true);
    if (id === 'new') setTimeout(() => $('#wh_url')?.focus(), 0);
  },
  async whCancel() { if (await whLeave()) { whStart(WH.data.hooks[0]?.id || 'new'); render(true); } },
  whJobT(on, el) {
    whCollect();
    const j = el.dataset.arg, p = WH.p;
    if (j === 'statuspage' || j === 'board') {
      const style = j === 'statuspage' ? 'status' : 'dashboard';
      if (on) { p.events.live = true; p.live.style = style; } else if (p.live.style === style) p.events.live = false;
    } else p.events[j] = !!on;
    if (on) { WH.event = j === 'statuspage' || j === 'board' ? 'live' : j; WH.variant = 'down'; }
    whRedraw(); whTouched();
  },
  whMode(m) { whCollect(); WH.p.mode = m; whRedraw(); whTouched(); },
  whCompact(v) { whCollect(); WH.p.look.compact = v === '1'; whRedraw(); whTouched(); },
  whColReset() { whCollect(); WH.p.look.colors = whClone(WH.data.colors); whRedraw(); whTouched(); },
  whChipAdd(v, el) { if (!v) return; whCollect(); WH.p.fields[el.dataset.arg].push(v); whRedraw(); whTouched(); $(`#wh_form .wh-chip-add[data-arg="${el.dataset.arg}"]`)?.focus(); },
  whChipDel(a) { const [w, i] = a.split('|'); whCollect(); WH.p.fields[w].splice(+i, 1); whRedraw(); whTouched(); },
  whChipMove(a) {
    const [w, i, d] = a.split('|').map((x, j) => (j ? +x : x)), L = WH.p.fields[w];
    if (L[i + d] === undefined) return;
    whCollect(); [L[i], L[i + d]] = [L[i + d], L[i]]; whRedraw(); whTouched();
    // keep the keyboard on the chip that moved: its arrow in the same direction, now one place further
    const b = $(`#wh_form [data-act="whChipMove"][data-arg="${w}|${i + d}|${d}"]`) || $(`#wh_form [data-act="whChipMove"][data-arg="${w}|${i + d}|${-d}"]`);
    b?.focus({ preventScroll: true });
  },
  whEvent(a, el) {
    [WH.event, WH.variant] = a.split(':');
    el?.parentElement?.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b === el); b.setAttribute('aria-selected', b === el); });
    whTplShow(); whPreview();
  },
  whInsert(name) { if (!WH.cm) return; WH.cm.replaceSelection('{{' + name + '}}'); WH.cm.focus(); },
  whTplDefault() { WH.p.templates[WH.event] = ''; whTplShow(); whTouched(); },
  whDiscard() { WH.p = whClone(WH.orig); WH.done = ''; whRedraw(); whPreview(); },
  async whSave() {
    const wasNew = WH.id === 'new';
    try { await whSaveProfile(); WH.done = wasNew ? 'Added. Nothing was sent yet: Deploy shows it in the channel.' : 'Saved. Nothing was sent.'; render(true); note(wasNew ? 'Webhook added' : 'Webhook saved'); } catch (e) { note('Couldn’t save: ' + e.message); }
  },
  async whDeploy() {
    const wasNew = WH.id === 'new';
    try {
      if (wasNew) await whSaveProfile();
      whCollect();
      const r = await post('/api/webhooks/deploy', { id: WH.id, profile: WH.p });
      WH.data = r; WH.p = whClone(whHook(WH.id).profile); WH.orig = whClone(WH.p);
      WH.done = /^board/.test(r.done) ? `Deployed: the ${WH.p.live.style === 'status' ? 'status page' : 'stats board'} was ${r.done.split(' ')[1]} in the channel.` : 'Deployed: a confirmation message was sent to the channel.';
      render(true); note(WH.done);
    } catch (e) {
      note('Couldn’t deploy: ' + e.message);
      WH.done = (wasNew && WH.id !== 'new' ? 'Saved, but sending failed: ' : 'Deploy failed: ') + e.message;
      if (wasNew && WH.id !== 'new') render(true); else whBar();  // the webhook was added: show it in the list
    }
  },
  async whRepost() {
    try { WH.data = await post('/api/webhooks/deploy', { id: WH.id, profile: whCollect(), repost: true }); WH.p = whClone(whHook(WH.id).profile); WH.orig = whClone(WH.p); WH.done = 'Moved the board to the bottom of the channel.'; render(true); }
    catch (e) { note('Couldn’t repost: ' + e.message); }
  },
  async whTest() {
    whCollect();
    try { await post('/api/webhooks/test', { id: WH.id, profile: WH.p, event: WH.event, variant: WH.variant }); note('Sent to the channel (sample data)'); }
    catch (e) { note('Couldn’t send: ' + e.message); }
  },
  async whRemove() {
    const h = whHook(WH.id);
    if (!h || !(await ask({ kicker: 'Webhooks', title: `Stop sending to ${h.profile.name || h.host}?`, danger: true, ok: 'Remove',
      text: 'The address and its settings are deleted here. The webhook itself stays in Discord (or wherever it lives) until you delete it there.' }))) return;
    try { WH.data = await post('/api/webhooks/remove', { id: WH.id }); D.alertsCfg = null; whStart(WH.data.hooks[0]?.id || 'new'); render(true); note('Webhook removed'); } catch (e) { note(e); }
  },
});

// ---------------------------------------------------------------- registration: Settings › Webhooks

VIEWS.webhooks = ['Webhooks', 'Alerts, status updates and boards for Discord, Slack and more', 'send'];
VIEW_NEEDS.webhooks = ['mail.manage'];
STATIC_VIEWS.add('webhooks');   // a form: only redrawn by this module
WORK_VIEWS.add('webhooks');
VIEWFN.webhooks = vWebhooks;
VIEW_REFRESH.webhooks = () => {};
if (typeof PALETTE_SOURCES !== 'undefined') {
  PALETTE_SOURCES.push((q) => whCan() ? [{ label: 'Webhooks', hint: 'settings', icon: 'send', group: 'Settings', run: () => ACT.setTab('webhooks') }] : []);
}

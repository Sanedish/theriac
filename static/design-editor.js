'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const kind = 'error';
  let state, editor, busy = false, dirty = false, previewTimer, previewSequence = 0;
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  $('kind').value = kind;
  $('kind').onchange = () => {
    if (dirty && !confirm('Switch pages? Unsaved changes in the current canvas will be lost.')) { $('kind').value = kind; return; }
    dirty = false;
    location.href = '/design-editor.html?kind=' + $('kind').value;
  };
  const notify = (msg, error = false) => { $('notice').textContent = msg; $('notice').style.color = error ? '#b00020' : ''; };
  const request = async (url, body) => {
    const options = body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Strata': '1' }, body: JSON.stringify(body) };
    const r = await fetch(url, { ...options, credentials: 'same-origin' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
  };
  const htmlEscape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const decode = text => { const el = document.createElement('textarea'); el.innerHTML = String(text || ''); return el.value; };
  function asComponent(n) {
    if (n.tag === 'text') return { type: 'textnode', content: htmlEscape(n.text) };
    const out = { tagName: n.tag, style: n.style || {}, components: (n.children || []).map(asComponent) };
    if (n.tag === 'img') { out.type = 'image'; out.attributes = { src: n.src, alt: n.alt || '' }; }
    if (n.tag === 'a') { out.type = 'link'; out.attributes = { href: n.href }; }
    return out;
  }
  function asNode(component) {
    if (component.get('type') === 'textnode') return { tag: 'text', text: decode(component.get('content')) };
    const children = component.components().map(asNode);
    if (!children.length && component.get('content')) children.push({ tag: 'text', text: decode(component.get('content')) });
    const classRules = component.getClasses().map(name => editor.Css.getRule('.' + CSS.escape(name))).filter(Boolean);
    const idRule = editor.Css.getRule('#' + CSS.escape(component.getId()));
    const style = Object.assign({}, ...classRules.map(rule => rule.getStyle()), idRule ? idRule.getStyle() : {}, component.getStyle() || {});
    const tag = String(component.get('tagName') || 'div').toLowerCase();
    const result = { tag, style, children };
    if (tag === 'img') { const attrs = component.getAttributes(); result.src = attrs.src || component.get('src') || ''; result.alt = attrs.alt || ''; }
    if (tag === 'a') result.href = component.getAttributes().href || '';
    return result;
  }
  const formStyle = () => $('form-custom').checked ? {
    background: $('form-bg').value, text: $('form-text').value, accent: $('form-accent').value,
    border: $('form-border').value, radius: Number($('form-radius').value),
  } : {};
  const project = () => ({ nodes: editor.getWrapper().components().map(asNode), form_position: $('position').value, form_style: formStyle() });
  function updateContrast() {
    $('form-colors').hidden = !$('form-custom').checked;
    if (!$('form-custom').checked) { $('contrast-warning').textContent = ''; return; }
    const luminance = hex => {
      const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(x => x <= 0.04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
      return c[0] * .2126 + c[1] * .7152 + c[2] * .0722;
    };
    const a = luminance($('form-bg').value), b = luminance($('form-text').value), contrast = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    $('contrast-warning').textContent = contrast < 4.5 ? `Text contrast is ${contrast.toFixed(1)}:1; choose colors with at least 4.5:1 for normal text.` : `Text contrast is ${contrast.toFixed(1)}:1. Check buttons, focus and error states in the preview too.`;
  }
  ['form-custom', 'form-bg', 'form-text'].forEach(id => $(id).addEventListener('input', updateContrast));
  function updateOverlay() {
    const overlay = $('canvas-login-overlay');
    overlay.hidden = kind !== 'login';
    if (kind !== 'login') return;
    overlay.style.justifyContent = { left: 'flex-start', center: 'center', right: 'flex-end' }[$('position').value];
    const fs = formStyle(), card = overlay.querySelector('.canvas-form');
    const bg = fs.background || '#f3f2f2', text = fs.text || '#201e1d', accent = fs.accent || '#ec3013', border = fs.border || '#201e1d';
    card.style.background = bg; card.style.color = text; card.style.borderColor = border; card.style.borderRadius = (fs.radius || 0) + 'px';
    overlay.querySelector('.canvas-form-head').style.borderColor = border;
    overlay.querySelectorAll('.canvas-input').forEach(el => { el.style.borderColor = border; });
    overlay.querySelector('.canvas-bars i').style.background = accent;
    overlay.querySelector('.canvas-button').style.background = accent;
  }
  async function refreshPreview() {
    if (!editor) return;
    const sequence = ++previewSequence;
    $('preview-status').textContent = 'Updating preview…';
    try {
      const result = await request(kind === 'login' ? '/api/design/preview-login' : '/api/design/render', { project: project() });
      if (sequence !== previewSequence) return;
      $('preview-frame').srcdoc = result.html;
      $('preview-status').textContent = 'Preview is up to date';
      $('preview-status').classList.remove('error');
    } catch (e) {
      if (sequence !== previewSequence) return;
      $('preview-status').textContent = 'Preview unavailable: ' + e.message;
      $('preview-status').classList.add('error');
    }
  }
  function schedulePreview() {
    if (!editor) return;
    updateOverlay();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 350);
  }
  ['position', 'form-custom', 'form-bg', 'form-text', 'form-accent', 'form-border', 'form-radius'].forEach(id => $(id).addEventListener('input', schedulePreview));
  const updateRevisions = () => {
    const select = $('revision'); select.replaceChildren(new Option('Choose a revision', ''));
    (state.revisions || []).forEach(r => select.add(new Option(`#${r.id} · ${new Date(r.created * 1000).toLocaleString()} · ${r.author}${r.id === state.published ? ' · published' : ''}`, r.id)));
  };
  function loadProject(p) {
    editor.setComponents((p.nodes || []).map(asComponent));
    $('position').value = p.form_position || 'center';
    const fs = p.form_style || {};
    $('form-custom').checked = !!fs.background;
    $('form-bg').value = fs.background || '#f3f2f2'; $('form-text').value = fs.text || '#201e1d';
    $('form-accent').value = fs.accent || '#ec3013'; $('form-border').value = fs.border || '#201e1d'; $('form-radius').value = fs.radius ?? 0;
    updateContrast();
  }
  async function loadEditor() {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/api/design/asset?name=grapes.min.css'; document.head.append(css);
    await new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = '/api/design/asset?name=grapes.min.js';
      script.onload = resolve; script.onerror = () => reject(new Error('Could not load the verified editor files.'));
      document.head.append(script);
    });
    editor = grapesjs.init({
      container: '#editor', height: '100%', storageManager: false, telemetry: false,
      avoidInlineStyle: false, cssIcons: '', selectorManager: { componentFirst: true }, panels: { defaults: [] },
      blockManager: { appendTo: '#blocks', blocks: [
        { id: 'section', label: 'Section', content: '<section style="padding:40px"><h1>Heading</h1><p>Write your message here.</p></section>' },
        { id: 'heading', label: 'Heading', content: '<h1>Heading</h1>' },
        { id: 'paragraph', label: 'Text', content: '<p>Write your message here.</p>' },
        { id: 'box', label: 'Box', content: '<div style="padding:24px"><p>Content</p></div>' },
      ] },
      styleManager: { appendTo: '#styles', sectors: [
        { name: 'Layout', open: true, properties: ['display', 'width', 'max-width', 'height', 'min-height', 'margin', 'padding'] },
        { name: 'Typography', open: true, properties: ['font-family', 'font-size', 'font-weight', 'color', 'text-align', 'line-height'] },
        { name: 'Appearance', open: true, properties: ['background-color', 'border-radius', 'opacity'] },
      ] },
    });
    $('add-section').onclick = () => editor.addComponents('<section style="padding:40px"><h1>Heading</h1><p>Write your message here.</p></section>');
    $('add-heading').onclick = () => editor.addComponents('<h1>Heading</h1>');
    $('add-text').onclick = () => editor.addComponents('<p>Write your message here.</p>');
    $('add-link').onclick = () => {
      const href = prompt('Link address: enter a local path such as / or an https URL.', '/'); if (href === null) return;
      const label = prompt('Link text', 'Back to home'); if (label === null) return;
      editor.addComponents({ type: 'link', tagName: 'a', attributes: { href }, components: [{ type: 'textnode', content: htmlEscape(label) }] });
    };
    $('add-image').onchange = async e => {
      const file = e.target.files?.[0]; if (!file) return;
      try {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 128 * 1024) throw new Error('Choose a PNG, JPEG or WebP image up to 128 KB.');
        const alt = prompt('Describe the image for screen readers. Leave blank for a decorative image.', '');
        if (alt === null) return;
        const src = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Could not read image.')); reader.readAsDataURL(file); });
        editor.addComponents({ type: 'image', tagName: 'img', attributes: { src, alt: alt.slice(0, 200) } });
        notify('Image added. Images are embedded in the design and do not contact an external server.');
      } catch (err) { notify(err.message, true); } finally { e.target.value = ''; }
    };
    $('add-html').onclick = () => run($('add-html'), async () => {
      const result = await request('/api/design/import-html', { html: $('custom-html').value });
      editor.addComponents(result.nodes.map(asComponent));
      $('custom-html').value = '';
      notify('HTML added to the canvas. Save a draft to keep it.');
    });
    $('undo').onclick = () => editor.UndoManager.undo();
    $('redo').onclick = () => editor.UndoManager.redo();
    $('delete').onclick = () => { const selected = editor.getSelected(); if (selected && selected !== editor.getWrapper()) selected.remove(); };
    loadProject(state.project); updateRevisions();
    editor.on('update', () => { dirty = true; schedulePreview(); });
    const selectionChanged = () => { const selected = editor.getSelected(); const hasSelection = !!selected && selected !== editor.getWrapper(); $('styles').hidden = !hasSelection; $('select-hint').hidden = hasSelection; };
    editor.on('component:selected', selectionChanged); editor.on('component:deselected', selectionChanged); selectionChanged();
    ['position', 'form-custom', 'form-bg', 'form-text', 'form-accent', 'form-border', 'form-radius'].forEach(id => $(id).addEventListener('input', () => { dirty = true; }));
    schedulePreview();
    request('/api/instance').then(info => { $('canvas-brand').textContent = info.brand || 'THERIAC'; }).catch(() => {});
    $('setup').hidden = true; $('workspace').hidden = false; $('top-actions').hidden = false; $('license').hidden = false;
    requestAnimationFrame(() => editor.refresh());
    $('publish').hidden = kind !== 'login'; $('reset').hidden = kind !== 'login'; $('position-label').hidden = kind !== 'login';
    $('form-options').hidden = kind !== 'login';
    $('download').hidden = kind !== 'error'; $('save-file').hidden = kind !== 'error';
    $('error-options').hidden = kind !== 'error';
    if (kind === 'error') document.querySelector('.preview-note').textContent = 'Preview the page here, then save a new file or download its HTML.';
    if (kind === 'error') {
      try {
        const serving = await request('/api/serving');
        const drives = (serving.mounts || []).filter(m => m.kind === 'files' && m.enabled);
        const select = $('error-drive'); select.replaceChildren(new Option('Choose a drive', ''));
        drives.forEach(m => select.add(new Option(m.name || `Drive ${m.id}`, String(m.id))));
        if (serving.site?.error_mount) select.value = String(serving.site.error_mount);
      } catch (e) { notify('Could not load error-page drives: ' + e.message, true); }
    }
    $('explanation').textContent = kind === 'login'
      ? 'Design the background around the protected sign-in form. Select the form position above. Save a draft before publishing.'
      : 'Save a new HTML file on the error-page drive or download it. Then select that file under Serving → Site → Error pages; saving here does not change site settings.';
  }
  async function run(button, action) {
    if (busy) return;
    busy = true; button.disabled = true;
    try { await action(); } catch (e) { notify(e.message, true); }
    finally { busy = false; button.disabled = false; }
  }
  $('install').onclick = () => run($('install'), async () => {
    if (!confirm('Download the pinned GrapesJS package from registry.npmjs.org and install it in this instance?')) return;
    notify('Downloading and verifying the editor…'); state = await request('/api/design/install', { kind }); await loadEditor(); notify('Editor installed.');
  });
  $('uninstall').onclick = () => run($('uninstall'), async () => {
    if (!confirm('Uninstall the optional GrapesJS files from this instance? Saved designs and the saved drafts will remain.')) return;
    await request('/api/design/uninstall', { kind }); location.reload();
  });
  $('save').onclick = () => run($('save'), async () => {
    state = await request('/api/design/save', { kind, project: project(), expect: state.draft }); dirty = false; updateRevisions(); notify(`Draft #${state.draft} saved locally.`);
  });
  $('publish').onclick = () => run($('publish'), async () => {
    if (!state.draft) throw new Error('Save a draft first.');
    if (!confirm(`Publish saved draft #${state.draft}? Unsaved changes are not included. The existing login page will change for this instance.`)) return;
    state = await request('/api/design/publish', { revision: state.draft }); updateRevisions(); notify(`Login design #${state.published} published.`);
  });
  $('reset').onclick = () => run($('reset'), async () => {
    if (!confirm('Restore the built-in login page? Saved designs remain available.')) return;
    state = await request('/api/design/publish', { revision: null }); updateRevisions(); notify('Built-in login page restored.');
  });
  $('load-revision').onclick = () => run($('load-revision'), async () => {
    const id = +$('revision').value;
    if (!id) throw new Error('Choose a revision first.');
    if (!confirm('Replace the design currently open in the editor? Unsaved changes will be lost.')) return;
    const result = await request(`/api/design/revision?kind=${kind}&id=${id}`); loadProject(result.project); schedulePreview(); notify(`Revision #${id} loaded. Save it as a new draft to keep it.`);
  });
  $('preview').onclick = () => run($('preview'), async () => { await refreshPreview(); });
  $('save-file').onclick = () => run($('save-file'), async () => {
    const mount = $('error-drive').value, path = $('error-path').value.trim();
    if (!mount || !path.startsWith('/') || !path.toLowerCase().endsWith('.html')) throw new Error('Choose a drive and an absolute .html path.');
    const name = $('error-drive').selectedOptions[0]?.textContent || mount;
    if (!confirm(`Create ${path} on ${name}? Parent folders may be created. Existing files will not be overwritten, and site settings will not change.`)) return;
    const result = await request('/api/design/render', { project: project() });
    await request('/api/files/text', { mount, path, text: result.html, create: true, exclusive_create: true });
    notify(`Created ${path}. Select it under Serving → Site → Error pages to use it.`);
  });
  $('download').onclick = () => run($('download'), async () => {
    const result = await request('/api/design/render', { project: project() });
    const url = URL.createObjectURL(new Blob([result.html], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'theriac-error-page.html'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); notify('Error page downloaded. Upload it to your error-page drive and select it in Serving.');
  });
  $('title').textContent = 'Page builder';
  request(`/api/design?kind=${kind}`).then(async result => {
    state = result;
    if (state.installed) await loadEditor(); else $('setup').hidden = false;
  }).catch(e => notify(e.message, true));
})();

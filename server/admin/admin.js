// Notch admin (/admin): the old admin pages (/, /mcp, /activity, /robots, /devices) in one window that looks like
// Notch Desktop. Same APIs, same admin PIN (header x-admin-pin, kept in localStorage "notchPin").
// Strict CSP: no inline scripts, no inline styles, no on*= attributes; events are bound here.
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get: (k, d = '') => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};
const LOCKED = new Error('locked');
let PIN = store.get('notchPin', '');
let started = false;

// ---------------- helpers in the app's style ----------------

const row = (title, sub, control = '', cls = '') => `<div class="row ${cls}"><div class="grow"><div>${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${control}</div>`;
const group = (title, rows) => `${title ? `<div class="group-title">${title}</div>` : ''}<div class="group">${rows.join('')}</div>`;
const sw = (id, on, attrs = '') => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} ${attrs}><span></span></label>`;
const pill = (text, cls = '') => `<span class="pill ${cls}">${esc(text)}</span>`;
const loadingRow = () => row('<span class="sub">Loading…</span>', '');
const emptyRow = (text) => row(`<span class="sub">${text}</span>`, '');
const EYE_SVG = '<svg viewBox="0 0 24 24"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.1 3.9M6.6 6.6C3.9 8.4 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const pwField = (id, attrs) => `<div class="pwrap"><input id="${id}" type="password" ${attrs}><button type="button" class="peye" data-peye="${id}" title="Show" aria-label="Show">${EYE_SVG}</button></div>`;
function bindEyes(root) {
  $$('[data-peye]', root).forEach((b) => {
    b.addEventListener('click', () => {
      const inp = document.getElementById(b.dataset.peye);
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      b.innerHTML = show ? EYE_OFF_SVG : EYE_SVG;
      b.title = show ? 'Hide' : 'Show';
      b.setAttribute('aria-label', b.title);
      inp.focus();
    });
  });
}
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('on'), 2200);
}
const ago = (t) => {
  if (!t) return '';
  const s = Date.now() / 1000 - t;
  return s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const day = (t) => (t ? new Date(t * 1000).toLocaleDateString() : '—');
const mins = (m) => (m >= 1440 ? `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h` : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------------- modal ----------------

let modalDone = null;
function showModal(html, cls = '') {
  $('#modalCard').className = `modal-card ${cls}`;
  $('#modalCard').innerHTML = html;
  $('#modal').hidden = false;
  $$('[data-x]', $('#modalCard')).forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.x === 'ok')));
  bindEyes($('#modalCard'));
  const f = $('#modalCard [data-x="ok"]') || $('#modalCard [data-x]');
  if (f) setTimeout(() => f.focus(), 30);
}
function closeModal(ok = false) {
  $('#modal').hidden = true;
  const d = modalDone;
  modalDone = null;
  if (d) d(ok);
}
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(false); });
function confirmBox(title, text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    showModal(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="actions"><button class="btn" data-x="no">Cancel</button><button class="btn ${danger ? 'danger-fill' : 'primary'}" data-x="ok">${esc(okLabel)}</button></div>`);
    modalDone = resolve;
  });
}
function alertBox(title, text) {
  return new Promise((resolve) => {
    showModal(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="actions"><button class="btn primary" data-x="ok">OK</button></div>`);
    modalDone = resolve;
  });
}

// ---------------- talking to the server ----------------

async function api(method, path, body) {
  let r;
  try {
    r = await fetch(path, {
      method, cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-admin-pin': PIN },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    setHeader(null);
    throw new Error('Server not reachable');
  }
  if (r.status === 401) { lockScreen(PIN ? "That PIN didn't work." : ''); throw LOCKED; }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || `Error ${r.status}`);
  return data;
}
// audio and other files: fetched with the PIN, played from a blob: address (CSP: media-src 'self' blob:)
async function blobUrl(path) {
  let r;
  try { r = await fetch(path, { headers: { 'x-admin-pin': PIN }, cache: 'no-store' }); } catch { throw new Error('Server not reachable'); }
  if (r.status === 401) { lockScreen(PIN ? "That PIN didn't work." : ''); throw LOCKED; }
  if (!r.ok) { const t = await r.text().catch(() => ''); const e = new Error(t.replace(/^\{"detail":"|"\}$/g, '') || `Error ${r.status}`); e.status = r.status; throw e; }
  return URL.createObjectURL(await r.blob());
}
let AUDIO = null;
function playUrl(url) {
  if (AUDIO) { AUDIO.pause(); if (AUDIO.src.startsWith('blob:')) URL.revokeObjectURL(AUDIO.src); }
  AUDIO = new Audio(url);
  AUDIO.play().catch(() => {});
}
async function playPath(path, missing) {
  try { playUrl(await blobUrl(path)); } catch (e) { if (e !== LOCKED) alertBox('Can\'t play that', missing || e.message); }
}
// run something; show what went wrong as a toast (a refused PIN already shows the PIN screen)
async function run(fn) {
  try { return await fn(); } catch (e) { if (e !== LOCKED) toast(e.message || String(e)); return undefined; }
}

// ---------------- header, theme, sidebar ----------------

function setHeader(o) {
  const dot = $('#dot');
  const st = $('#stateText');
  if (!o) { dot.className = 'dot warn'; st.textContent = 'Server not reachable'; return; }
  dot.className = `dot ${o.device ? 'ok' : 'bad'}`;
  st.textContent = o.device ? 'Robot online' : 'Robot offline';
  dot.title = st.textContent;
}
const THEMES = ['system', 'light', 'dark'];
function applyTheme() {
  const t = store.get('notchAdminTheme', 'system');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  $('#themeBtn').title = `Appearance: ${t[0].toUpperCase()}${t.slice(1)}`;
}
$('#themeBtn').addEventListener('click', () => {
  const t = THEMES[(THEMES.indexOf(store.get('notchAdminTheme', 'system')) + 1) % THEMES.length];
  store.set('notchAdminTheme', t);
  applyTheme();
  toast(`Appearance: ${t}`);
  if (current && SEC[current].redraw) SEC[current].redraw();
});
function setSide(off) {
  document.body.classList.toggle('side-off', off);
  $('#sideToggle').title = off ? 'Show the sidebar' : 'Hide the sidebar';
  store.set('notchAdminSideOff', off ? '1' : '0');
}
$('#sideToggle').addEventListener('click', () => setSide(!document.body.classList.contains('side-off')));

// ---------------- the PIN screen (the app's welcome screen) ----------------

function lockScreen(msg) {
  stopPoll();
  if (current && SEC[current].leave) SEC[current].leave();
  let el = $('#welcome');
  if (!el) {
    el = document.createElement('div');
    el.id = 'welcome';
    el.className = 'welcome';
    el.innerHTML = `<div class="wbox"><span class="mark xl" aria-hidden="true"><i></i><i></i></span>
      <div class="wstep">Admin</div>
      <h1 class="wtitle">Notch admin</h1>
      <p class="wlead">Enter the admin PIN (<code>ADMIN_PIN</code> in the server's .env) to look after Notch, its robots and its customers.</p>
      ${pwField('pinIn', 'placeholder="Admin PIN" autocomplete="current-password" spellcheck="false"')}
      <div class="serr" id="pinErr" hidden></div>
      <button class="btn primary wide" id="pinGo">Unlock</button>
      <div class="wfoot">The PIN stays in this browser until you press Lock.</div></div>`;
    document.body.appendChild(el);
    document.body.classList.add('welcoming');
    bindEyes(el);
    $('#pinGo').addEventListener('click', unlock);
    $('#pinIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); });
    setTimeout(() => $('#pinIn').focus(), 50);
  }
  if (msg) { $('#pinErr').textContent = msg; $('#pinErr').hidden = false; }
}
async function unlock() {
  const pin = $('#pinIn').value.trim();
  const err = (m) => { $('#pinErr').textContent = m; $('#pinErr').hidden = false; };
  $('#pinGo').disabled = true;
  let r;
  try { r = await fetch('/api/panel/overview', { headers: { 'x-admin-pin': pin }, cache: 'no-store' }); } catch { r = null; }
  $('#pinGo').disabled = false;
  if (!r) { err('The server is not reachable.'); return; }
  if (r.status === 401) { err("That PIN didn't work."); $('#pinIn').select(); return; }
  if (!r.ok) { const d = await r.json().catch(() => ({})); err(d.detail || `Error ${r.status}`); return; }
  PIN = pin;
  store.set('notchPin', pin);
  try { sessionStorage.removeItem('notchAdminLocked'); } catch { /* */ }
  $('#welcome').remove();
  document.body.classList.remove('welcoming');
  setHeader(await r.json().catch(() => null));
  if (!started) start(); else show(current || 'overview', true);
}
$('#lockBtn').addEventListener('click', () => {
  store.del('notchPin');
  try { sessionStorage.setItem('notchAdminLocked', '1'); } catch { /* */ }
  if (current && SEC[current].leave) SEC[current].leave();
  location.reload();                              // nothing of what was on screen stays in the page
});

// ---------------- sections ----------------

let current = '';
let pollT = null;
let pollBusy = false;
function stopPoll() { clearInterval(pollT); pollT = null; }
function show(name, reload = false) {
  if (!SEC[name]) name = 'overview';
  if (current && current !== name && SEC[current].leave) SEC[current].leave();
  const s = SEC[name];
  const changed = current !== name;
  current = name;
  stopPoll();
  $$('#side [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
  let el = $(`#sec-${name}`);
  if (!el) {
    el = document.createElement('div');
    el.id = `sec-${name}`;
    el.className = `sinner${s.wide ? ' wide' : ''}`;
    el.innerHTML = s.html();
    $('#scroll').appendChild(el);
    bindEyes(el);
    if (s.bind) s.bind(el);
  }
  $$('#scroll > .sinner').forEach((x) => { x.hidden = x !== el; });
  if (changed) $('#scroll').scrollTop = 0;
  if (location.hash.slice(1) !== name) history.replaceState(null, '', `#${name}`);
  document.title = `${s.title} · Notch admin`;
  if (changed || reload) run(s.load);
  if (s.every) {
    pollT = setInterval(async () => {
      if (pollBusy || document.hidden) return;
      pollBusy = true;
      try { await run(s.tick || s.load); } finally { pollBusy = false; }
    }, s.every);
  }
}
$$('#side [data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (started && h && h !== current) show(h); });

const SEC = {};

// ---------------- Overview ----------------

const OV = { volTest: null, lastLoaded: false };
SEC.overview = {
  title: 'Overview',
  every: 5000,
  html: () => `<h1>Overview</h1><p class="lead">How Notch is doing right now. Updates every few seconds while you're here.</p>
    <div class="group-title">Status</div><div class="group" id="ovStatus">${loadingRow()}</div>
    ${group('Robot volume', [row('Volume', 'Notch says a few words at the new level. Also in the apps, and by voice: “louder”.', '<div id="volCtl" class="volctl"><span class="sub">Loading…</span></div>')])}
    ${group('Make Notch say something', [`<div class="row"><input type="text" id="sayText" class="flex" placeholder="e.g. Testing one two three" maxlength="300"><button class="btn primary" id="sayGo">Say it</button></div>`])}
    <div class="group-title hrow"><span>Last thing you said</span><button class="link" id="lastRefresh">Refresh</button></div>
    <div class="group">${row('From the mic', 'Raw, as the robot sent it.', '<audio id="aRaw" controls preload="none"></audio>')}
      ${row('Cleaned', 'What was sent to speech-to-text.', '<audio id="aClean" controls preload="none"></audio>')}</div>
    <div class="group-title hrow"><span>Connected apps</span><button class="link" id="ovReloadAll">Reload all apps</button></div>
    <div class="group" id="ovApps">${loadingRow()}</div>
    <div class="group-title">Recent errors</div><div class="group" id="ovErrs">${loadingRow()}</div>`,
  bind(el) {
    $('#sayGo', el).addEventListener('click', say);
    $('#sayText', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') say(); });
    $('#lastRefresh', el).addEventListener('click', () => run(loadLast));
    $('#ovReloadAll', el).addEventListener('click', () => reloadApp('all'));
    $('#ovApps', el).addEventListener('click', (e) => { const b = e.target.closest('[data-reload]'); if (b) reloadApp(b.dataset.reload); });
    $('#volCtl', el).addEventListener('click', (e) => {
      const st = e.target.closest('[data-vstep]');
      const lv = e.target.closest('[data-vlevel]');
      if (st) vol({ step: Number(st.dataset.vstep) });
      if (lv) vol({ level: Number(lv.dataset.vlevel) });
    });
  },
  async load() {
    await SEC.overview.tick();
    if (!OV.lastLoaded) { OV.lastLoaded = true; await loadLast(); }
  },
  async tick() {
    const [o, v] = await Promise.all([api('GET', '/api/panel/overview'), api('GET', '/api/panel/volume').catch(() => null)]);
    setHeader(o);
    const [costMain, costMore] = [String(o.cost || '').split(' (')[0], (String(o.cost || '').split(' (')[1] || '').replace(')', '')];
    const val = (t) => `<span class="vt">${esc(t)}</span>`;
    $('#ovStatus').innerHTML = [
      row('Robot', o.device ? 'Connected to this server.' : 'Not connected to this server.', pill(o.device ? 'Connected' : 'Not connected', o.device ? 'ok' : 'bad')),
      row('Server', 'Time since the server last started.', val(`up ${mins(o.uptime_min || 0)}`)),
      row('Cost today', `Estimate${costMore ? `: ${esc(costMore)}` : ''}. The Claude Console has the exact bill.`, val(costMain)),
      row('Voice', 'What Notch sounds like.', val(o.voice)),
      row('Hearing', 'Speech-to-text service and mode.', val(o.stt)),
      row('Voice detector', 'Tells speech from silence.', val(o.vad || '—')),
      row('Brain', 'The model that answers.', val(o.brain)),
    ].join('');
    $('#ovApps').innerHTML = (o.apps || []).map((a) => row(esc(a.name),
      `${a.ready ? `<span class="ok-t">${a.tools.length} tools</span>` : '<span class="bad-t">Offline</span>'}${a.error ? ` · <span class="err mono">${esc(a.error)}</span>` : ''}
       ${a.tools.length ? `<div class="tools-line">${a.tools.map((t) => esc(t.split('__').pop())).join(', ')}</div>` : ''}`,
      a.name.includes('(computer:') ? '' : `<button class="btn small" data-reload="${esc(a.name)}">Reload tools</button>`)).join('') || emptyRow('No apps connected. Add one on the Apps page.');
    $('#ovErrs').innerHTML = (o.errors || []).length ? o.errors.map((e) => `<div class="note mono err">${esc(`${e.time}  ${e.text}`)}</div>`).join('') : emptyRow('None');
    if (v) drawVol(v);
  },
};
function drawVol(v) {
  const box = $('#volCtl');
  if (!box || !v || !v.levels) return;
  box.innerHTML = `<button class="icon small" data-vstep="-1" title="Quieter" aria-label="Quieter"><svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
    <div class="vbar">${Array.from({ length: v.levels }, (_, i) => `<i class="${i < v.level ? 'on' : ''}" data-vlevel="${i + 1}" title="${i + 1} of ${v.levels}"></i>`).join('')}</div>
    <button class="icon small" data-vstep="1" title="Louder" aria-label="Louder"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg></button>
    <b class="vnum">${v.level}</b><span class="vdb">${v.db > 0 ? '+' : ''}${Math.round(v.db || 0)} dB</span>`;
}
async function vol(body) {
  await run(async () => { drawVol(await api('POST', '/api/panel/volume', body)); });
  clearTimeout(OV.volTest);                          // after you stop clicking: Notch says a few words at that level
  OV.volTest = setTimeout(() => run(() => api('POST', '/api/panel/volume', { test: true })), 700);
}
async function say() {
  const t = $('#sayText').value.trim();
  if (!t) return;
  await run(async () => { await api('POST', '/api/panel/say', { text: t }); $('#sayText').value = ''; toast('Notch is saying it'); });
}
async function loadLast() {
  for (const [id, w] of [['aRaw', 'raw'], ['aClean', 'clean']]) {
    const a = $(`#${id}`);
    try {
      const u = await blobUrl(`/api/panel/last/${w}.wav?t=${Date.now()}`);
      if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
      a.src = u;
    } catch (e) { if (e === LOCKED) throw e; a.title = 'Nothing recorded yet'; }
  }
}
async function reloadApp(name) {
  await run(async () => {
    await api('POST', `/api/mcp/${encodeURIComponent(name)}/reload`);
    toast('Reconnecting… new tools show up in a few seconds.');
    setTimeout(() => {
      if (current === 'overview') run(SEC.overview.tick);
      if (current === 'apps') run(SEC.apps.load);
    }, 3000);
  });
}

// ---------------- Conversation ----------------

SEC.conversation = {
  title: 'Conversation',
  html: () => `<h1>Conversation</h1><p class="lead">What Notch heard and said (the last 40 exchanges). Tool details are on Activity.</p>
    <div class="group-title hrow"><span>Latest at the bottom</span><button class="link" id="convRefresh">Refresh</button></div>
    <div class="convo" id="convo"><div class="hint">Loading…</div></div>`,
  bind(el) { $('#convRefresh', el).addEventListener('click', () => run(SEC.conversation.load)); },
  async load() {
    const d = await api('GET', '/api/panel/history');
    $('#convo').innerHTML = (d.items || []).map((m) => (m.role === 'user'
      ? `<div class="msg you">${esc(m.text)}</div>`
      : `<div class="msg notch">${m.emotion ? `<span class="tag">${esc(m.emotion)}</span><br>` : ''}${esc(m.text)}</div>`)).join('') || '<p class="hint">Nothing yet.</p>';
    $('#scroll').scrollTop = $('#scroll').scrollHeight;
  },
};

// ---------------- Memory ----------------

const MEM = { dirty: false };
SEC.memory = {
  title: 'Memory',
  html: () => `<h1>Memory</h1><p class="lead">What Notch knows about you, and the things you asked it to remember. Notch reads both before every answer.</p>
    ${group('What Notch knows about you', [`<div class="row stack"><div class="sub">Edit freely: “## Section” headings, one “- fact” per line.</div><textarea id="memLife" class="big" spellcheck="false"></textarea></div>`])}
    ${group('Things you asked it to remember', [`<div class="row stack"><div class="sub">One item per line. Delete a line to remove it.</div><textarea id="memNotes" class="big" spellcheck="false"></textarea></div>`])}
    <div class="savebar"><button class="btn primary" id="memSave">Save memory</button><button class="btn" id="memUndo">Undo changes</button><span class="msg-t" id="memMsg"></span></div>`,
  bind(el) {
    $$('textarea', el).forEach((t) => t.addEventListener('input', () => { MEM.dirty = true; $('#memMsg').textContent = 'Not saved yet'; }));
    $('#memSave', el).addEventListener('click', () => run(async () => {
      const r = await api('POST', '/api/panel/memory', { life_md: $('#memLife').value, notes_raw: $('#memNotes').value });
      if (r.ok) { MEM.dirty = false; $('#memMsg').textContent = 'Saved. Notch uses it from the next answer.'; toast('Memory saved'); } else $('#memMsg').textContent = 'Not saved';
    }));
    $('#memUndo', el).addEventListener('click', () => { MEM.dirty = false; run(SEC.memory.load); });
  },
  async load() {
    if (MEM.dirty) return;                      // keep what you were typing when you come back to this page
    const m = await api('GET', '/api/panel/memory');
    $('#memLife').value = m.life_md || '';
    $('#memNotes').value = m.notes_raw || '';
    $('#memMsg').textContent = '';
  },
};

// ---------------- Activity ----------------

const ACT = { since: 0, n: 0, statusKey: '' };
SEC.activity = {
  title: 'Activity',
  wide: true,
  every: 1500,
  html: () => `<h1>Activity</h1><p class="lead">What's happening, live: what Notch heard, said and did, tool calls and their results, errors.</p>
    <div class="group-title">Status</div><div class="group"><div class="row"><div class="pills" id="actPills"><span class="sub">Loading…</span></div></div>
      <div class="row"><div class="grow ctl left">
        <label class="ctl left"><span class="switch sm"><input type="checkbox" id="actResults" checked><span></span></span><span>Tool results</span></label>
        <label class="ctl left"><span class="switch sm"><input type="checkbox" id="actFollow" checked><span></span></span><span>Follow newest</span></label>
        <span class="sub err" id="actErr"></span></div>
        <button class="btn small" id="actClear">Clear view</button></div></div>
    <div class="group-title">Log</div><div class="group alog" id="actLog"><div class="note hint" id="actWait">Waiting for activity…</div></div>`,
  bind(el) {
    $('#actClear', el).addEventListener('click', () => { $('#actLog').innerHTML = ''; ACT.n = 0; });
    $('#actPills', el).addEventListener('click', (e) => { const p = e.target.closest('[data-job]'); if (p) showJob(p.dataset.job); });
  },
  async load() { await SEC.activity.tick(); },
  async tick() {
    let d;
    try { d = await api('GET', `/api/activity?since=${ACT.since}`); } catch (e) { if (e !== LOCKED) $('#actErr').textContent = e.message; throw e; }
    $('#actErr').textContent = '';
    const s = d.status;
    const key = JSON.stringify(s);
    if (key !== ACT.statusKey) {
      ACT.statusKey = key;
      const p = (cls, label, value, title = '', job = '') => `<span class="pill ${cls}${job ? ' click' : ''}" title="${esc(title)}"${job ? ` data-job="${esc(job)}"` : ''}>${esc(label)}: <b>${esc(value)}</b></span>`;
      $('#actPills').innerHTML = [
        p(s.device ? 'ok' : 'bad', 'Robot', s.device ? 'connected' : 'not connected'),
        p(String(s.vad).startsWith('silero') ? 'ok' : 'warn', 'Voice detector', s.vad ?? '—'),
        p('', 'Haiku', s.cost, 'Estimated from token counts; the Claude Console has the exact bill'),
        ...s.apps.map((a) => p(a.ready ? 'ok' : 'bad', a.name, a.ready ? `${a.tools} tools` : 'offline', a.error || '')),
        ...s.jobs.map((j) => p(j.status === 'done' ? 'ok' : j.status === 'running' ? 'warn' : 'bad', `Claude job #${j.id}`, j.status, `${j.task} (click for the full report)`, String(j.id))),
      ].join('');
      setHeader({ device: s.device });
    }
    const log = $('#actLog');
    let added = 0;
    for (const e of d.items) {
      ACT.since = Math.max(ACT.since, e.t);
      if (e.kind === 'result' && !$('#actResults').checked) continue;
      const r = document.createElement('div');
      r.className = `arow2 ${String(e.kind).replace(/[^a-z_-]/gi, '')}${e.kind === 'heard' ? ' turn' : ''}`;
      r.innerHTML = `<span class="t">${esc(e.time)}</span><span class="k">${esc(e.kind)}</span><span class="x">${esc(e.text)}</span>`;
      log.appendChild(r);
      added++;
      ACT.n++;
    }
    if (added) {
      const w = $('#actWait');
      if (w) w.remove();
      while (ACT.n > 2000 && log.firstChild) { log.firstChild.remove(); ACT.n--; }
      if ($('#actFollow').checked) $('#scroll').scrollTop = $('#scroll').scrollHeight;
    }
  },
};
async function showJob(id) {
  await run(async () => {
    const j = await api('GET', `/api/claude_jobs/${encodeURIComponent(id)}`);
    showModal(`<h2>Claude job #${esc(id)}</h2><pre>${esc(j.text)}</pre><div class="actions end"><button class="btn primary" data-x="ok">Close</button></div>`, 'wide');
  });
}

// ---------------- Settings ----------------

const SET = { fields: {}, dirty: false };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-');
SEC.settings = {
  title: 'Settings',
  html: () => `<h1>Settings</h1><p class="lead">Saved settings apply straight away (no restart) and are kept in data/settings.json. Voice and volume can also be changed by talking to Notch: “change your voice to Dennis”, “louder”.</p>
    <div class="jumps" id="setJumps"></div><div id="setForm"><div class="group">${loadingRow()}</div></div>
    <div class="savebar"><button class="btn primary" id="setSave">Save</button><button class="btn" id="setUndo">Undo changes</button><span class="msg-t" id="setMsg"></span></div>`,
  bind(el) {
    $('#setForm', el).addEventListener('input', () => { SET.dirty = true; $('#setMsg').textContent = 'Not saved yet'; });
    $('#setForm', el).addEventListener('change', () => { SET.dirty = true; $('#setMsg').textContent = 'Not saved yet'; });
    $('#setJumps', el).addEventListener('click', (e) => { const b = e.target.closest('[data-jump]'); if (b) { const g = document.getElementById(b.dataset.jump); if (g) g.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    $('#setSave', el).addEventListener('click', () => run(saveSettings));
    $('#setUndo', el).addEventListener('click', () => { SET.dirty = false; run(SEC.settings.load); });
  },
  async load() {
    if (SET.dirty) return;
    const [s, v] = await Promise.all([api('GET', '/api/panel/settings'), api('GET', '/api/panel/voices').catch(() => ({ voices: [] }))]);
    SET.fields = s.settings;
    const groups = {};
    for (const [k, f] of Object.entries(SET.fields)) (groups[f.group || 'Other'] = groups[f.group || 'Other'] || []).push([k, f]);
    $('#setJumps').innerHTML = Object.keys(groups).map((g) => `<button class="chip" data-jump="g-${slug(g)}">${esc(g)}</button>`).join('');
    $('#setForm').innerHTML = Object.entries(groups).map(([g, list]) => `<div class="group-title" id="g-${slug(g)}">${esc(g)}</div><div class="group">${list.map(([k, f]) => settingRow(k, f, v.voices || [])).join('')}</div>`).join('');
    $('#setMsg').textContent = '';
  },
};
function settingRow(k, f, voiceList) {
  const opts = (list, value) => {
    const all = list.includes(value) || value == null || value === '' ? list : [value, ...list];
    return all.map((c) => `<option value="${esc(c)}"${String(c) === String(value) ? ' selected' : ''}>${esc(c)}</option>`).join('');
  };
  const name = `<span class="mono">${esc(k)}</span>`;
  if (k === 'voice' && voiceList.length) {
    const ids = voiceList.map((x) => x.id);
    const all = ids.includes(f.value) || !f.value ? voiceList : [{ id: f.value, desc: '' }, ...voiceList];
    return row(esc(f.label), `${name} · previews on the Voice page`, `<select data-k="${k}">${all.map((x) => `<option value="${esc(x.id)}" title="${esc(x.desc)}"${x.id === f.value ? ' selected' : ''}>${esc(x.id)}</option>`).join('')}</select>`);
  }
  if (f.choices) return row(esc(f.label), name, `<select data-k="${k}">${opts(f.choices, f.value)}</select>`);
  if (f.type === 'bool') return row(esc(f.label), name, `<label class="switch"><input type="checkbox" data-k="${k}"${f.value ? ' checked' : ''}><span></span></label>`);
  if (k === 'vocab') return `<div class="row stack"><div class="grow"><div>${esc(f.label)}</div><div class="sub">${name} · comma separated; the right spelling first, what it hears in brackets.</div></div><textarea data-k="${k}" class="small" spellcheck="false" placeholder="Kokoon (cocoon, cucumber), KL-P01, Anurag">${esc(f.value)}</textarea></div>`;
  if (f.type === 'str') return row(esc(f.label), name, `<input type="text" class="mid" data-k="${k}" value="${esc(f.value)}" spellcheck="false">`);
  return row(esc(f.label), name, `<input type="number" step="any" data-k="${k}" value="${esc(f.value)}">`);
}
async function saveSettings() {
  const body = {};
  for (const [k, f] of Object.entries(SET.fields)) {
    const el = $(`#setForm [data-k="${k}"]`);
    if (!el) continue;
    const val = f.type === 'bool' ? el.checked : el.value;
    if (String(val) !== String(f.value ?? '')) body[k] = val;
  }
  if (!Object.keys(body).length) { $('#setMsg').textContent = 'Nothing changed.'; return; }
  const r = await api('POST', '/api/panel/settings', body);
  if (r.ok) {
    SET.dirty = false;
    const n = Object.keys(r.saved || body).length;
    await SEC.settings.load();
    $('#setMsg').textContent = `Saved ${n} setting${n === 1 ? '' : 's'}.`;
    toast('Saved');
  } else {
    $('#setMsg').textContent = '';
    alertBox('Not saved', r.error || 'That did not work.');
  }
}

// ---------------- Voice ----------------

const VO = { voices: [], current: '', gender: '' };
SEC.voice = {
  title: 'Voice',
  html: () => `<h1>Voice</h1><p class="lead">How Notch sounds. Preview plays in this browser and changes nothing; Use switches Notch's voice straight away.</p>
    ${group('', [
    row('Voice type', '', '<div class="seg" id="fGender"><button data-v="" class="on">Any</button><button data-v="male">Male</button><button data-v="female">Female</button></div>'),
    row('Accent', '', '<select id="fAccent"><option value="">Any</option></select>'),
    row('Model', 'Saved as soon as you change it.', '<select id="fModel"><option value="inworld-tts-2-flash">TTS-2 Flash (fastest)</option><option value="inworld-tts-2">TTS-2 (most expressive)</option></select>'),
    row('Speed', 'Saved when you let go.', '<div class="ctl"><input type="range" id="fSpeed" min="0.7" max="1.5" step="0.05"><span class="val" id="fSpeedV"></span></div>'),
    row('Preview sentence', 'Optional. Empty = “Hi, I\'m Notch…”.', '<input type="text" id="pvText" class="mid" maxlength="200" placeholder="e.g. Ooh nice, fifty prints done!">'),
    row('All English voices', 'Not just the favourites.', sw('allVoices', false)),
  ])}
    <div class="group-title" id="vCount">Voices</div><div class="group" id="voiceList">${loadingRow()}</div>`,
  bind(el) {
    $('#fGender', el).addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      VO.gender = b.dataset.v;
      $$('#fGender button').forEach((x) => x.classList.toggle('on', x === b));
      showVoices();
    });
    $('#fAccent', el).addEventListener('change', showVoices);
    $('#allVoices', el).addEventListener('change', () => run(SEC.voice.load));
    $('#fModel', el).addEventListener('change', (e) => setVoiceOpt('voice_model', e.target.value));
    $('#fSpeed', el).addEventListener('input', (e) => { $('#fSpeedV').textContent = `${(+e.target.value).toFixed(2)}×`; });
    $('#fSpeed', el).addEventListener('change', (e) => setVoiceOpt('speed', e.target.value));
    $('#voiceList', el).addEventListener('click', async (e) => {
      const pv = e.target.closest('[data-pv]');
      const use = e.target.closest('[data-use]');
      if (pv) {
        pv.disabled = true;
        pv.textContent = 'Loading…';
        try {
          playUrl(await blobUrl(`/api/panel/voices/preview?voice=${encodeURIComponent(pv.dataset.pv)}&text=${encodeURIComponent($('#pvText').value)}`));
        } catch (err) { if (err !== LOCKED) alertBox('Preview failed', err.message); }
        pv.disabled = false;
        pv.textContent = 'Preview';
      }
      if (use) {
        await run(async () => {
          const r = await api('POST', '/api/panel/settings', { voice: use.dataset.use });
          if (!r.ok) { alertBox('Not saved', r.error || ''); return; }
          VO.current = use.dataset.use;
          showVoices();
          toast(`Notch now speaks as ${use.dataset.use}`);
        });
      }
    });
  },
  async load() {
    const all = $('#allVoices').checked ? 1 : 0;
    const [v, st] = await Promise.all([api('GET', `/api/panel/voices?all=${all}`), api('GET', '/api/panel/settings')]);
    VO.voices = v.voices || [];
    VO.current = v.current;
    const accents = [...new Set(VO.voices.map((x) => x.accent || 'Not stated'))].sort();
    const keep = $('#fAccent').value;
    $('#fAccent').innerHTML = `<option value="">Any</option>${accents.map((a) => `<option${a === keep ? ' selected' : ''}>${esc(a)}</option>`).join('')}`;
    if (st.settings.voice_model) $('#fModel').value = st.settings.voice_model.value;
    if (st.settings.speed) { $('#fSpeed').value = st.settings.speed.value; $('#fSpeedV').textContent = `${(+st.settings.speed.value).toFixed(2)}×`; }
    showVoices();
  },
};
function showVoices() {
  const g = VO.gender;
  const a = $('#fAccent').value;
  const list = VO.voices.filter((x) => (!g || x.gender === g) && (!a || (x.accent || 'Not stated') === a));
  $('#vCount').textContent = `Voices · ${list.length} of ${VO.voices.length}`;
  $('#voiceList').innerHTML = list.map((x) => row(`${esc(x.id)}${x.id === VO.current ? ` ${pill('In use', 'ok')}` : ''}`,
    `${esc([x.gender, x.accent !== 'Not stated' ? x.accent : '', x.age].filter(Boolean).join(' · '))}${x.desc ? `<br>${esc(x.desc)}` : ''}`,
    `<div class="ctl"><button class="btn small" data-pv="${esc(x.id)}">Preview</button>${x.id === VO.current ? '' : `<button class="btn small primary" data-use="${esc(x.id)}">Use</button>`}</div>`)).join('')
    || emptyRow('No voices match. Turn on “All English voices” or loosen the filters.');
}
async function setVoiceOpt(key, value) {
  await run(async () => {
    const r = await api('POST', '/api/panel/settings', { [key]: value });
    if (!r.ok) alertBox('Not saved', r.error || ''); else toast('Saved');
  });
}

// ---------------- Apps (MCP servers) ----------------

const APPS = { servers: [] };
SEC.apps = {
  title: 'Apps',
  html: () => `<h1>Apps</h1><p class="lead">MCP servers Notch's brain can use directly. Changes apply to the next thing you say.</p>
    <div class="group-title">Add an app</div><div class="group">
      ${row('Name', 'What Notch calls it.', '<input type="text" id="mcpName" class="mid" placeholder="kokoon" spellcheck="false">')}
      ${row('MCP server address', '', '<input type="text" id="mcpUrl" class="mid" placeholder="https://example.com/mcp" spellcheck="false">')}
      ${row('Token (Bearer)', 'If it needs one. Leave empty if none.', pwField('mcpToken', 'class="mid" placeholder="leave empty if none" autocomplete="off"'))}
      ${row('Check the connection', 'Notch connects and lists the tools it finds. Nothing is saved yet.', '<button class="btn primary" id="mcpTest">Check connection</button>')}
      <div id="mcpResult"></div></div>
    <div class="group-title hrow"><span>Connected apps</span><button class="link" id="mcpReloadAll">Reload all apps (fetch new tools)</button></div>
    <div id="mcpList"><div class="group">${loadingRow()}</div></div>`,
  bind(el) {
    $('#mcpReloadAll', el).addEventListener('click', () => reloadApp('all'));
    $('#mcpTest', el).addEventListener('click', () => run(testNewApp));
    $('#mcpList', el).addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) run(() => appAction(b)); });
  },
  async load() {
    const { servers } = await api('GET', '/api/mcp');
    APPS.servers = servers;
    $('#mcpList').innerHTML = servers.length ? servers.map((s, i) => {
      const st = s.enabled ? s.status : 'Off';
      const cls = st === 'connected' ? 'ok' : String(st).startsWith('not connected') ? 'bad' : st === 'connecting' ? 'warn' : '';
      return `<div class="group" data-i="${i}">
        ${row(`<b class="t">${esc(s.name)}</b>`, `<span class="mono">${esc(s.url)}</span>`, `<span class="pill ${cls}" title="${esc(st)}">${esc(st.length > 40 ? `${st.slice(0, 40)}…` : st)}${s.source === '.env' ? ' · from .env' : ''}</span>`)}
        ${row(s.tools && s.tools.length ? 'Allowed tools' : 'All tools allowed', `${s.tools && s.tools.length ? esc(s.tools.join(', ')) : ''}${s.has_token ? `${s.tools && s.tools.length ? ' · ' : ''}token saved` : ''}`,
    `<div class="ctl"><button class="btn small" data-act="reload">Reload tools</button>${s.source === '.env' ? '' : `<button class="btn small" data-act="check">Check &amp; choose tools</button>
            <button class="btn small" data-act="toggle">${s.enabled ? 'Turn off' : 'Turn on'}</button><button class="btn small danger" data-act="remove">Remove</button>`}</div>`)}
        ${s.source === '.env' ? '<div class="note hint">Set in .env. Edit it there.</div>' : ''}
        <div class="out"></div></div>`;
    }).join('') : `<div class="group">${emptyRow('No apps connected yet.')}</div>`;
  },
};
function toolsBox(tools, picked) {
  const all = !picked || picked.length === 0;
  return `<div class="tpick">${tools.map((t) => `<label><input type="checkbox" value="${esc(t.name)}"${all || picked.includes(t.name) ? ' checked' : ''}><span>${esc(t.name)}<small>${esc(t.description)}</small></span></label>`).join('')}</div>`;
}
const pickedIn = (el) => $$('.tpick input:checked', el).map((i) => i.value);
const allIn = (el) => $$('.tpick input', el).length;
function showCheck(el, res, picked = null) {
  let h = res.ok ? `<div class="note ok-t">Connected: ${res.tools.length} tools found. Untick any Notch shouldn't use.</div>` : `<div class="note err">Couldn't connect: ${esc(res.error)}</div>`;
  if (res.warning) h += `<div class="note warn-t">Heads up: ${esc(res.warning)}</div>`;
  if (res.ok) h += toolsBox(res.tools, picked);
  el.innerHTML = h;
}
async function testNewApp() {
  const name = $('#mcpName').value.trim();
  const url = $('#mcpUrl').value.trim();
  const token = $('#mcpToken').value.trim();
  const box = $('#mcpResult');
  if (!name || !url) { box.innerHTML = '<div class="note err">Add a name and an address first.</div>'; return; }
  box.innerHTML = '<div class="note hint">Checking…</div>';
  const res = await api('POST', '/api/mcp/test', { url, token });
  showCheck(box, res);
  if (!res.ok) return;
  box.insertAdjacentHTML('beforeend', '<div class="row"><div class="grow"></div><button class="btn primary" id="mcpSaveNew">Save and turn on</button></div>');
  $('#mcpSaveNew').addEventListener('click', () => run(async () => {
    const picked = pickedIn(box);
    if (!picked.length) { alertBox('Pick at least one tool', 'Tick the tools Notch may use.'); return; }
    await api('POST', '/api/mcp', { name, url, token, tools: picked.length === allIn(box) ? [] : picked, enabled: true });
    $('#mcpName').value = ''; $('#mcpUrl').value = ''; $('#mcpToken').value = '';
    box.innerHTML = '<div class="note ok-t">Saved. Notch connects on the next thing you say.</div>';
    toast('App saved');
    await SEC.apps.load();
  }));
}
async function appAction(b) {
  const card = b.closest('[data-i]');
  const s = APPS.servers[Number(card.dataset.i)];
  const out = $('.out', card);
  const act = b.dataset.act;
  if (act === 'reload') {
    out.innerHTML = '<div class="note hint">Reconnecting and fetching tools…</div>';
    await api('POST', `/api/mcp/${encodeURIComponent(s.name)}/reload`);
    setTimeout(() => run(SEC.apps.load), 3000);
  } else if (act === 'remove') {
    if (await confirmBox(`Remove ${s.name}?`, 'Notch stops using this app. You can add it again later.', 'Remove', true)) {
      await api('DELETE', `/api/mcp/${encodeURIComponent(s.name)}`);
      toast(`${s.name} removed`);
      await SEC.apps.load();
    }
  } else if (act === 'toggle') {
    await api('POST', '/api/mcp', { name: s.name, url: s.url, tools: s.tools, enabled: !s.enabled });
    toast(s.enabled ? `${s.name} turned off` : `${s.name} turned on`);
    await SEC.apps.load();
  } else if (act === 'check') {
    out.innerHTML = '<div class="note hint">Checking…</div>';
    const res = await api('POST', '/api/mcp/test', { url: s.url, name: s.name });
    showCheck(out, res, s.tools);
    if (!res.ok) return;
    out.insertAdjacentHTML('beforeend', '<div class="row"><div class="grow"></div><button class="btn primary" data-save>Save tool choice</button></div>');
    $('[data-save]', out).addEventListener('click', () => run(async () => {
      const picked = pickedIn(out);
      if (!picked.length) { alertBox('Pick at least one tool', 'Or use Turn off instead.'); return; }
      await api('POST', '/api/mcp', { name: s.name, url: s.url, tools: picked.length === allIn(out) ? [] : picked, enabled: s.enabled });
      toast('Tool choice saved');
      await SEC.apps.load();
    }));
  }
}

// ---------------- Wake word ----------------

const WK = { on: false, since: 0, pts: [], th: 0.9, evKey: '' };
SEC.wake = {
  title: 'Wake word',
  wide: true,
  every: 400,
  html: () => `<h1>Wake word</h1><p class="lead">Say “Hey Notch” (or let the TV play) and watch. The coloured line is how sure the chip is that it heard “Hey Notch”; it wakes when it crosses the dashed line. Grey is how loud the mic is. Below: every wake, and what happened next.</p>
    <div class="group-title">Live scores</div><div class="group">
      ${row('Live scores from the chip', '<span id="wkNow">Off. The chip only sends scores while this page asks for them.</span>', '<button class="btn primary" id="wkBtn">Start live scores</button>')}
      <div class="row stack"><canvas class="cv tall" id="wkCanvas" height="180"></canvas>
        <div class="legend"><span><i class="l-b"></i>how sure the chip is</span><span><i class="l-a"></i>mic loudness</span><span><i class="l-c"></i>wakes above this line</span></div></div></div>
    <div class="group-title">Wakes</div><div class="group" id="wkEvents">${emptyRow('none yet')}</div>
    <div class="group-title hrow"><span>Review: clips saved as noise automatically <span id="wkRevCount"></span></span><button class="link" id="wkRevRefresh">Refresh</button></div>
    <div class="group"><div class="note hint">When Notch wakes up and the voice isn't yours, the start of that clip lands here. Play each one:
      <b>Noise</b> files it with your noise clips, <b>It was me</b> moves it to your “Hey Notch” clips (you said it and didn't carry on),
      <b>Remove</b> keeps it out of training (moved to review/removed, not deleted). Anything still here is exported as noise.</div>
      <div id="wkReview">${emptyRow('nothing to review')}</div></div>
    <div class="group-title">Would these words count as “Hey Notch”?</div><div class="group">
      <div class="row"><input type="text" id="wkText" class="flex" placeholder="e.g. hey nach add a task"><button class="btn" id="wkCheckGo">Check</button></div>
      <div class="note hidden" id="wkCheck"></div></div>`,
  bind(el) {
    $('#wkBtn', el).addEventListener('click', () => run(wakeToggle));
    $('#wkRevRefresh', el).addEventListener('click', () => run(wakeReview));
    $('#wkCheckGo', el).addEventListener('click', () => run(wakeCheck));
    $('#wkText', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') run(wakeCheck); });
    $('#wkEvents', el).addEventListener('click', (e) => { const b = e.target.closest('[data-rid]'); if (b) playPath(`/api/panel/recordings/${encodeURIComponent(b.dataset.rid)}/raw.wav`, 'Recording not found (only the last 30 are kept).'); });
    $('#wkReview', el).addEventListener('click', (e) => {
      const p = e.target.closest('[data-revplay]');
      const s = e.target.closest('[data-revsort]');
      if (p) playPath(`/api/wake/review/${encodeURIComponent(p.dataset.revplay)}.wav`, 'That clip is gone.');
      if (s) run(() => wakeRevSort(s));
    });
  },
  async load() { await Promise.all([SEC.wake.tick(), wakeReview()]); },
  async tick() {
    const d = await api('GET', `/api/wake/state?since=${WK.since}`);
    for (const s of d.scores) { WK.pts.push(s); WK.since = Math.max(WK.since, s.ts); if (s.th) WK.th = s.th; }
    const cut = Date.now() / 1000 - 30;
    WK.pts = WK.pts.filter((p) => p.ts > cut);
    const last = WK.pts[WK.pts.length - 1];
    if (!d.connected) $('#wkNow').textContent = 'Notch is not connected';
    else if (WK.on && last) $('#wkNow').textContent = `score ${last.score.toFixed(2)} · loudness ${last.db} dB${last.listening ? '' : ' · not listening (busy)'}`;
    wakeDraw();
    wakeEvents(d.events || []);
  },
  redraw: () => wakeDraw(),
  leave() { if (WK.on) { WK.on = false; api('POST', '/api/wake/stream', { on: false }).catch(() => {}); } },   // left the page: stop the chip streaming
};
async function wakeToggle() {
  const r = await api('POST', '/api/wake/stream', { on: !WK.on });
  if (!r.ok) { $('#wkNow').textContent = r.error; return; }
  WK.on = r.streaming;
  $('#wkBtn').textContent = WK.on ? 'Stop live scores' : 'Start live scores';
  $('#wkBtn').classList.toggle('primary', !WK.on);
  if (!WK.on) $('#wkNow').textContent = 'Stopped';
}
function wakeDraw() {
  const c = $('#wkCanvas');
  if (!c || !c.clientWidth) return;
  c.width = c.clientWidth;
  c.height = c.clientHeight;
  const g = c.getContext('2d');
  const W = c.width;
  const H = c.height;
  g.clearRect(0, 0, W, H);
  const now = Date.now() / 1000;
  const x = (t) => W - ((now - t) / 30) * W;
  g.font = `11px ${cssVar('--sans') || 'sans-serif'}`;
  g.setLineDash([5, 4]);
  g.strokeStyle = cssVar('--warn');
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, H - WK.th * H); g.lineTo(W, H - WK.th * H); g.stroke();
  g.setLineDash([]);
  g.fillStyle = cssVar('--ink3');
  g.fillText(`wakes above ${WK.th.toFixed(2)}`, 6, H - WK.th * H - 4);
  const line = (val, color) => {
    g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
    WK.pts.forEach((p, i) => { const y = H - val(p) * H; if (i) g.lineTo(x(p.ts), y); else g.moveTo(x(p.ts), y); });
    g.stroke();
  };
  line((p) => Math.max(0, (p.db + 80) / 80), cssVar('--ink3'));
  line((p) => p.score, cssVar('--accent'));
}
function wakeEvents(ev) {
  const key = JSON.stringify(ev);
  if (key === WK.evKey) return;                   // unchanged: keep the buttons under the mouse
  WK.evKey = key;
  if (!ev.length) { $('#wkEvents').innerHTML = emptyRow('None yet. Say “Hey Notch”.'); return; }
  $('#wkEvents').innerHTML = `<div class="tscroll"><table class="tbl"><tr><th>Time</th><th>Sure</th><th>Loud</th><th>Chip</th><th>Heard</th><th>Server decided</th><th></th></tr>${ev.map((e) => `<tr>
    <td class="nw">${esc(e.t)}</td><td>${esc(e.score ?? '')}</td><td class="nw">${e.db != null ? `${esc(e.db)} dB` : ''}</td>
    <td>${e.device === 'ok' ? '<span class="ok-t">woke</span>' : `<span class="bad-t">${esc(e.device)}</span>`}</td>
    <td>${esc(e.heard ?? (e.device === 'ok' ? '…' : ''))}</td><td>${esc(e.verdict ?? (e.device === 'ok' ? 'waiting…' : ''))}</td>
    <td class="r">${e.rid ? `<button class="btn small" data-rid="${esc(e.rid)}" title="Play" aria-label="Play">▶</button>` : ''}</td></tr>`).join('')}</table></div>`;
}
async function wakeCheck() {
  const r = await api('POST', '/api/wake/check', { text: $('#wkText').value });
  const box = $('#wkCheck');
  box.classList.remove('hidden');
  box.innerHTML = r.found ? `<span class="ok-t">Yes, counts as “Hey Notch”.</span> ${r.rest ? `Question: <b>${esc(r.rest)}</b>` : '(nothing after it: waits for your question)'}`
    : '<span class="bad-t">No “Hey Notch” found</span>: the server would let Haiku decide if it was meant for Notch.';
}
async function wakeReview() {
  const d = await api('GET', '/api/wake/review');
  const items = d.items || [];
  $('#wkRevCount').textContent = items.length ? `(${items.length})` : '';
  if (!items.length) { $('#wkReview').innerHTML = emptyRow('Nothing to review.'); return; }
  const when = (t) => new Date(t * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('#wkReview').innerHTML = `<div class="tscroll"><table class="tbl"><tr><th>When</th><th>Heard after it</th><th>Voice</th><th></th></tr>${items.map((i) => `<tr>
    <td class="nw">${esc(when(i.t))}</td><td>${esc(i.heard || '(nothing understood)')}</td><td>${i.score == null ? '' : Number(i.score).toFixed(2)}</td>
    <td class="r"><button class="btn small" data-revplay="${esc(i.name)}" title="Play" aria-label="Play">▶</button>
      <button class="btn small" data-revsort="${esc(i.name)}" data-to="noise">Noise</button>
      <button class="btn small" data-revsort="${esc(i.name)}" data-to="positive">It was me</button>
      <button class="btn small danger" data-revsort="${esc(i.name)}" data-to="remove">Remove</button></td></tr>`).join('')}</table></div>`;
}
async function wakeRevSort(b) {
  b.disabled = true;
  const r = await api('POST', `/api/wake/review/${encodeURIComponent(b.dataset.revsort)}`, { to: b.dataset.to });
  if (!r.ok) alertBox('That did not work', r.error || ''); else toast(b.dataset.to === 'remove' ? 'Removed' : b.dataset.to === 'noise' ? 'Filed as noise' : 'Moved to your “Hey Notch” clips');
  await wakeReview();
}

// ---------------- Voice ID ----------------

SEC.voiceid = {
  title: 'Voice ID',
  wide: true,
  html: () => `<h1>Voice ID</h1><p class="lead">Notch answers only you. Tick 5–10 recordings where ONLY you are talking (different times of day, near and a bit further away are best),
      then press “This is me”. Every recording then gets a score: how much it sounds like you (you are usually 0.6–0.8, other people 0–0.3).
      Anything below the threshold gets no answer. Talk to Notch first if the list is short: it keeps your last 30 sentences.</p>
    <div class="group-title">Your voice</div><div class="group">
      <div class="row"><div class="grow"><div>Profile</div><div class="sub" id="vidStatus">Loading…</div></div><button class="link" id="vidToSettings">Voice ID settings</button></div>
      ${row('Add the ticked recordings', 'Tick recordings in the list below where only you are talking.', '<div class="ctl"><button class="btn primary" id="vidEnroll">This is me</button><button class="btn" id="vidRefresh">Refresh</button><button class="btn danger" id="vidClear">Forget my voice</button></div>')}
      <div class="note hidden" id="vidMsg"></div></div>
    <div class="group-title">Learned automatically <span id="vidAutoCount"></span></div><div class="group">
      <div class="note hint"><span class="ok-t">best</span> = very sure it's you, already in use. <span class="warn-t">medium</span> = fairly sure, NOT used until you keep it.
        Listen (▶) and remove anything that isn't only you. Checked once a day is plenty.</div>
      ${row('Review', '', '<div class="ctl"><button class="btn primary" id="vidKeepAll">Keep all unchecked</button><button class="btn" id="vidKeep">Keep ticked</button><button class="btn danger" id="vidRemove">Remove ticked</button></div>')}
      <div id="vidAuto">${emptyRow('—')}</div></div>
    <div class="group-title">Recordings</div><div class="group" id="vidList">${loadingRow()}</div>`,
  bind(el) {
    $('#vidEnroll', el).addEventListener('click', () => run(vidEnroll));
    $('#vidRefresh', el).addEventListener('click', () => run(SEC.voiceid.load));
    $('#vidClear', el).addEventListener('click', () => run(vidClear));
    $('#vidKeepAll', el).addEventListener('click', () => run(() => vidReview('keep', 'all')));
    $('#vidKeep', el).addEventListener('click', () => run(() => vidReview('keep')));
    $('#vidRemove', el).addEventListener('click', () => run(() => vidReview('remove')));
    $('#vidToSettings', el).addEventListener('click', () => { show('settings'); setTimeout(() => { const g = document.getElementById('g-voice-id'); if (g) g.scrollIntoView({ block: 'start' }); }, 400); });
    el.addEventListener('click', (e) => {
      const r = e.target.closest('[data-vrid]');
      const s = e.target.closest('[data-sid]');
      if (r) playPath(`/api/panel/recordings/${encodeURIComponent(r.dataset.vrid)}/raw.wav`, 'Recording not found (only the last 30 are kept).');
      if (s) playPath(`/api/voiceid/sample/${encodeURIComponent(s.dataset.sid)}.wav`, 'Sample audio not found.');
    });
  },
  async load() {
    $('#vidList').innerHTML = emptyRow('Scoring…');
    const d = await api('GET', '/api/voiceid/state');
    vidAutoRender(d);
    $('#vidStatus').innerHTML = `${d.enrolled ? `<span class="ok-t">Your voice: ${esc(d.enrolled)} samples saved.</span>` : '<span class="bad-t">No voice saved yet: tick your recordings and press “This is me”.</span>'}
      Mode: <b>${esc(d.mode)}</b>, threshold <b>${esc(d.threshold)}</b>. Model: ${esc(d.status)}`;
    if (!d.items.length) { $('#vidList').innerHTML = emptyRow('No recordings yet. Talk to Notch first.'); return; }
    $('#vidList').innerHTML = `<div class="tscroll"><table class="tbl"><tr><th></th><th>Time</th><th>What it heard</th><th>Sounds like you</th><th></th></tr>${d.items.map((r) => {
      const s = r.score;
      const cls = s === null || s === undefined ? '' : (s >= d.threshold ? 'ok-t' : 'bad-t');
      const shown = s === null || s === undefined ? (d.enrolled ? 'too short' : '–') : s.toFixed(2);
      return `<tr><td><input type="checkbox" class="tick vidPick" value="${esc(r.id)}" aria-label="Pick"></td><td class="nw">${esc(r.time)}</td>
        <td>${esc(r.text || '(nothing heard)')} <span class="sub">${esc(r.seconds)}s</span></td><td><span class="${cls}">${shown}</span></td>
        <td class="r"><button class="btn small" data-vrid="${esc(r.id)}" title="Play" aria-label="Play">▶</button></td></tr>`;
    }).join('')}</table></div>`;
  },
};
function vidAutoRender(d) {
  const a = d.auto || [];
  const todo = a.filter((x) => !x.reviewed).length;
  $('#vidAutoCount').textContent = a.length ? `(${todo} to check)` : '';
  if (!d.auto_on) { $('#vidAuto').innerHTML = emptyRow('Auto-learning is off (Settings › Voice ID).'); return; }
  if (!a.length) { $('#vidAuto').innerHTML = emptyRow(`Nothing learned yet. It adds sentences it is sure are you (best above ${esc(d.best)}, medium above ${esc(d.medium)}).`); return; }
  $('#vidAuto').innerHTML = `<div class="tscroll"><table class="tbl"><tr><th></th><th>When</th><th>What you said</th><th>Level</th><th>Status</th><th></th></tr>${a.map((x) => `<tr>
    <td><input type="checkbox" class="tick vidAutoPick" value="${esc(x.id)}" aria-label="Pick"></td><td class="nw">${esc(`${String(x.day || '').slice(5)} ${x.time || ''}`)}</td>
    <td>${esc(x.text || '')} <span class="sub">${esc(x.secs)}s</span></td>
    <td class="nw">${x.tier === 'best' ? '<span class="ok-t">best</span>' : '<span class="warn-t">medium</span>'} <span class="sub">${Number(x.score).toFixed(2)}</span></td>
    <td>${x.reviewed ? '<span class="sub">checked</span>' : (x.status === 'kept' ? 'in use, check' : '<b>waiting for you</b>')}</td>
    <td class="r"><button class="btn small" data-sid="${esc(x.id)}" title="Play" aria-label="Play">▶</button></td></tr>`).join('')}</table></div>`;
}
function vidMsg(html) { const m = $('#vidMsg'); m.classList.remove('hidden'); m.innerHTML = html; }
async function vidEnroll() {
  const rids = $$('.vidPick:checked').map((c) => c.value);
  if (!rids.length) { vidMsg('Tick some recordings first.'); return; }
  vidMsg('Learning your voice (the first time it downloads a 26 MB model)…');
  const r = await api('POST', '/api/voiceid/enroll', { rids });
  vidMsg(r.ok ? `<span class="ok-t">Added ${esc(r.added)} samples${r.skipped ? ` (${esc(r.skipped)} too short)` : ''}.</span>` : `<span class="bad-t">Nothing added: ${esc(r.status)}</span>`);
  await SEC.voiceid.load();
}
async function vidClear() {
  if (!await confirmBox('Forget your voice?', 'Notch forgets your voice profile and the samples it learned. You can enrol again any time.', 'Forget my voice', true)) return;
  await api('POST', '/api/voiceid/clear');
  toast('Voice profile forgotten');
  await SEC.voiceid.load();
}
async function vidReview(action, ids) {
  let list = ids;
  if (!list) list = $$('.vidAutoPick:checked').map((c) => c.value);
  if (Array.isArray(list) && !list.length) { alertBox('Tick some samples first', 'Use the boxes on the left of the learned samples.'); return; }
  if (action === 'remove' && !await confirmBox(`Remove ${list.length} sample${list.length === 1 ? '' : 's'}?`, 'They stop being used for your voice, and their audio is deleted.', 'Remove', true)) return;
  const r = await api('POST', '/api/voiceid/review', { action, ids: list });
  toast(`${action === 'keep' ? 'Kept' : 'Removed'} ${r.changed ?? ''}`.trim());
  await SEC.voiceid.load();
}

// ---------------- Recordings ----------------

SEC.recordings = {
  title: 'Recordings',
  html: () => `<h1>Recordings</h1><p class="lead">The last things you said (newest first): what the mic sent, and what speech-to-text got after clean-up.</p>
    <div class="group-title hrow"><span>Newest first</span><button class="link" id="recRefresh">Refresh</button></div>
    <div class="group" id="recList">${loadingRow()}</div>`,
  bind(el) {
    $('#recRefresh', el).addEventListener('click', () => run(SEC.recordings.load));
    $('#recList', el).addEventListener('click', (e) => { const b = e.target.closest('[data-play]'); if (b) playPath(b.dataset.play, 'Recording not found.'); });
  },
  async load() {
    const d = await api('GET', '/api/panel/recordings');
    $('#recList').innerHTML = (d.items || []).map((r) => row(esc(r.text || '(nothing heard)'),
      `${esc(`${r.date} ${r.time}`)} · ${esc(r.seconds)} s${r.note ? ` · ${esc(r.note)}` : ''}`,
      `<div class="ctl"><button class="btn small" data-play="/api/panel/recordings/${encodeURIComponent(r.id)}/raw.wav">▶ What the mic sent</button>
        <button class="btn small" data-play="/api/panel/recordings/${encodeURIComponent(r.id)}/clean.wav">▶ After clean-up</button></div>`)).join('')
      || emptyRow('Nothing yet. Talk to Notch and refresh.');
  },
};

// ---------------- Audio lab ----------------

const LAB_KNOBS = [
  { k: 'hpf', label: 'Cut rumble below (Hz)', min: 0, max: 300, step: 10, help: 'fans, desk thumps; 0 = off' },
  { k: 'lpf', label: 'Cut hiss above (Hz)', min: 0, max: 8000, step: 250, help: '0 = off' },
  { k: 'gate', label: 'Silence quiet parts', min: 0, max: 0.2, step: 0.01, help: '0 = off; can chop soft words' },
  { k: 'noise', label: 'Noise removal', options: ['off', 'rnnoise', 'deepfilter'] },
  { k: 'keep', label: 'Original kept after noise removal', min: 0, max: 0.5, step: 0.05, help: 'more = more natural, less clean' },
  { k: 'dereverb', label: 'Room echo removal', options: ['off', 'light', 'strong'] },
  { k: 'clarity', label: 'Consonant boost (dB)', min: 0, max: 12, step: 1, help: 'clearer t/k/s' },
  { k: 'level', label: 'Voice loudness after clean-up (dBFS)', min: -30, max: -6, step: 1, help: '-14 = loud, -20 = the old level' },
];
const LAB = { params: {}, res: null, audio: {}, playing: null, timer: null, ready: false };
SEC.lab = {
  title: 'Audio lab',
  wide: true,
  html: () => `<h1>Audio lab</h1><p class="lead">Tune the clean-up on a real recording. Talk to Notch (or hold the button and say a test sentence), then pick that recording here.
      Every change re-processes it instantly; play it, compare the numbers, or transcribe both. “Apply to Notch” saves the knobs.</p>
    ${group('Recording', ['<div class="row"><select id="labRec" class="flexsel"></select><button class="btn" id="labRecs">Newest recordings</button></div>'])}
    <div class="group-title">Knobs</div><div class="group"><div id="labKnobs"></div>
      ${row('Settings', '<span id="labMsg">“Current Notch settings” resets the knobs; “Apply to Notch” saves them.</span>', '<div class="ctl"><button class="btn" id="labReset">Current Notch settings</button><button class="btn primary" id="labApply">Apply to Notch</button></div>')}</div>
    <div class="group-title">Result</div><div class="group">
      <div class="row"><div class="grow ctl left"><button class="btn" id="labPlayRaw">▶ Mic (raw)</button><button class="btn primary" id="labPlayOut">▶ Processed</button>
        <button class="btn" id="labAB">⇄ A/B while playing</button><button class="btn" id="labStop" title="Stop" aria-label="Stop">■</button></div><span class="sub" id="labTime"></span></div>
      <div class="row stack"><canvas class="cv" id="labCanvas" height="150"></canvas>
        <div class="legend"><span>loudness over time:</span><span><i class="l-a"></i>mic</span><span><i class="l-b"></i>processed</span></div></div>
      <div class="tscroll"><table class="tbl" id="labTable"></table></div>
      ${row('Transcribe both', '<span id="labSttMsg">Sends the mic and the processed version to speech-to-text.</span>', '<button class="btn" id="labTranscribe">Transcribe both</button>')}
      <div id="labStt"></div></div>`,
  bind(el) {
    $('#labKnobs', el).innerHTML = LAB_KNOBS.map((o) => row(esc(o.label), o.help ? esc(o.help) : '', o.options
      ? `<select id="lk_${o.k}">${o.options.map((x) => `<option>${x}</option>`).join('')}</select>`
      : `<div class="ctl"><input type="range" id="lk_${o.k}" min="${o.min}" max="${o.max}" step="${o.step}"><span class="val" id="lv_${o.k}"></span></div>`)).join('');
    for (const o of LAB_KNOBS) {
      const inp = $(`#lk_${o.k}`, el);
      const on = () => { LAB.params[o.k] = o.options ? inp.value : +inp.value; labShowVals(); clearTimeout(LAB.timer); LAB.timer = setTimeout(() => run(labRun), 350); };
      inp.addEventListener('input', on);
      inp.addEventListener('change', on);
    }
    $('#labRec', el).addEventListener('change', () => run(labRun));
    $('#labRecs', el).addEventListener('click', () => run(labLoadRecs));
    $('#labReset', el).addEventListener('click', () => run(async () => { LAB.params = await api('GET', '/api/lab/defaults'); labShowVals(); await labRun(); }));
    $('#labApply', el).addEventListener('click', () => run(async () => {
      const r = await api('POST', '/api/lab/apply', { params: LAB.params });
      $('#labMsg').innerHTML = r.ok ? '<span class="ok-t">Saved. Notch uses these from the next thing you say.</span>' : `<span class="bad-t">${esc(r.error)}</span>`;
      if (r.ok) toast('Applied to Notch');
    }));
    $('#labPlayRaw', el).addEventListener('click', () => labPlay('raw'));
    $('#labPlayOut', el).addEventListener('click', () => labPlay('out'));
    $('#labAB', el).addEventListener('click', labAB);
    $('#labStop', el).addEventListener('click', labStop);
    $('#labTranscribe', el).addEventListener('click', () => run(labTranscribe));
  },
  async load() {
    if (!LAB.ready) { LAB.ready = true; LAB.params = await api('GET', '/api/lab/defaults'); labShowVals(); }
    await labLoadRecs();
  },
  redraw: () => labDraw(),
  leave: () => labStop(),
};
function labShowVals() {
  for (const o of LAB_KNOBS) {
    const v = LAB.params[o.k];
    if (v === undefined) continue;
    $(`#lk_${o.k}`).value = v;
    const lv = $(`#lv_${o.k}`);
    if (lv) lv.textContent = v;
  }
}
async function labLoadRecs() {
  const d = await api('GET', '/api/panel/recordings');
  const keep = $('#labRec').value;
  $('#labRec').innerHTML = (d.items || []).map((r) => `<option value="${esc(r.id)}"${r.id === keep ? ' selected' : ''}>${esc(`${r.time} · ${r.seconds}s · ${r.text || '(nothing heard)'}`)}</option>`).join('')
    || '<option value="">No recordings yet: talk to Notch first</option>';
  await labRun();
}
function b64Url(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([u8], { type: 'audio/wav' }));
}
async function labRun() {
  const rid = $('#labRec').value;
  if (!rid) return;
  $('#labTime').textContent = 'processing…';
  const r = await api('POST', '/api/lab/process', { rid, params: LAB.params });
  if (!r.ok) { $('#labTime').textContent = r.error; return; }
  LAB.res = r;
  const wasPlaying = LAB.playing;
  const pos = wasPlaying ? LAB.audio[wasPlaying].currentTime : 0;
  labStop();
  for (const w of ['raw', 'out']) {
    if (LAB.audio[w]) URL.revokeObjectURL(LAB.audio[w].src);
    LAB.audio[w] = new Audio(b64Url(r[`${w}_wav`]));
  }
  $('#labTime').textContent = `took ${r.timing.filters + r.timing.cleanup} ms (filters ${r.timing.filters}, clean-up ${r.timing.cleanup})`;
  const line = (name, key, unit, better) => {
    const a = r.raw[key];
    const b = r.out[key];
    const diff = b - a;
    const good = better === 'up' ? diff > 0.5 : better === 'down' ? diff < -0.5 : false;
    return `<tr><td class="dim">${name}</td><td>${esc(a)}${unit}</td><td><b class="${good ? 'ok-t' : ''}">${esc(b)}${unit}</b></td></tr>`;
  };
  $('#labTable').innerHTML = `<tr><th></th><th>Mic</th><th>Processed</th></tr>${line('Background noise', 'noise_db', ' dB', 'down')}${line('Voice level', 'voice_db', ' dB', '')}
    ${line('Voice above noise', 'gap_db', ' dB', 'up')}${line('Consonant range (1–3 kHz vs 300–1000 Hz)', 'highs_db', ' dB', 'up')}
    ${line('Loudest point', 'peak_db', ' dBFS', '')}${line('Clipped samples', 'clipped', '', 'down')}`;
  labDraw();
  if (wasPlaying) { LAB.audio[wasPlaying].currentTime = pos; labPlay(wasPlaying, true); }
}
function labDraw() {
  const c = $('#labCanvas');
  if (!c || !c.clientWidth || !LAB.res) return;
  c.width = c.clientWidth;
  c.height = c.clientHeight;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.font = `11px ${cssVar('--sans') || 'sans-serif'}`;
  const line = (env, color) => {
    g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
    env.forEach((v, i) => { const x = (i / Math.max(1, env.length - 1)) * c.width; const y = c.height - ((v + 80) / 80) * c.height; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
  };
  for (const db of [-60, -40, -20]) {
    const y = c.height - ((db + 80) / 80) * c.height;
    g.fillStyle = cssVar('--line'); g.fillRect(0, y, c.width, 1);
    g.fillStyle = cssVar('--ink3'); g.fillText(`${db} dB`, 6, y - 3);
  }
  line(LAB.res.raw.envelope, cssVar('--ink3'));
  line(LAB.res.out.envelope, cssVar('--accent'));
}
function labPlay(w, keep) {
  if (!LAB.res) return;
  if (!keep) labStop();
  if (AUDIO) AUDIO.pause();
  LAB.playing = w;
  if (!keep) LAB.audio[w].currentTime = 0;
  LAB.audio[w].play().catch(() => {});
  LAB.audio[w].onended = () => { LAB.playing = null; };
}
function labStop() { for (const w of ['raw', 'out']) if (LAB.audio[w]) LAB.audio[w].pause(); LAB.playing = null; }
function labAB() {
  if (!LAB.playing) { labPlay('raw'); return; }
  const from = LAB.playing;
  const to = from === 'raw' ? 'out' : 'raw';
  const t = LAB.audio[from].currentTime;
  LAB.audio[from].pause();
  LAB.audio[to].currentTime = t;
  LAB.playing = to;
  LAB.audio[to].play().catch(() => {});
  $('#labTime').textContent = `now playing: ${to === 'raw' ? 'mic' : 'processed'}`;
}
async function labTranscribe() {
  const rid = $('#labRec').value;
  if (!rid) return;
  $('#labSttMsg').textContent = 'Sending both to speech-to-text…';
  const r = await api('POST', '/api/lab/transcribe', { rid, params: LAB.params });
  $('#labSttMsg').textContent = 'Sends the mic and the processed version to speech-to-text.';
  $('#labStt').innerHTML = r.ok ? `<div class="stt"><small>mic · ${esc(r.raw.ms)} ms</small>${esc(r.raw.text)}</div><div class="stt"><small>processed · ${esc(r.out.ms)} ms</small>${esc(r.out.text)}</div>`
    : `<div class="note err">${esc(r.error)}</div>`;
}

// ---------------- Robots ----------------

SEC.robots = {
  title: 'Robots',
  every: 5000,
  html: () => `<h1>Robots</h1><p class="lead">New robots appear here as <b>waiting</b> the first time they connect. Mark one sold to the buyer's email;
      the buyer signs in with that email in the Notch app and types the code on the robot's screen.</p>
    <div class="group-title">Robots</div><div class="group" id="robList">${loadingRow()}</div>`,
  bind(el) {
    $('#robList', el).addEventListener('click', (e) => { const b = e.target.closest('[data-ract]'); if (b) run(() => robotAction(b)); });
    $('#robList', el).addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.email) { const b = $(`[data-ract="sell"][data-serial="${CSS.escape(e.target.dataset.email)}"]`); if (b) run(() => robotAction(b)); } });
  },
  async load() {
    const [robots, accounts] = await Promise.all([api('GET', '/api/robots'), api('GET', '/api/accounts')]);
    const byId = Object.fromEntries(accounts.map((a) => [a.id, a.email]));
    // keep what you're typing in an email box: the list refreshes every 5 seconds
    const typed = {};
    $$('#robList [data-email]').forEach((i) => { if (i.value !== i.dataset.orig) typed[i.dataset.email] = i.value; });
    const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.email : null;
    $('#robList').innerHTML = robots.length ? robots.map((r) => {
      const s = esc(r.serial);
      const status = r.status === 'pending' ? '<span class="warn-t">waiting</span>' : esc(r.status);
      const owner = r.account ? `owner ${esc(byId[r.account] || r.account)}` : (r.status === 'sold' ? '<span class="warn-t">not claimed yet</span>' : '');
      const lat = r.latency_ms != null ? `${esc(r.latency_ms)} ms (avg ${esc(r.latency_avg_ms)} ms)` : '';
      return row(`<code>${s}</code> ${r.online ? pill('online', 'ok') : pill(`seen ${ago(r.last_seen)}`)} ${r.fw ? pill(r.fw) : ''}`,
        [status, r.sold_to ? `sold to ${esc(r.sold_to)}` : '', owner, lat, r.first_seen ? `first seen ${esc(day(r.first_seen))}` : ''].filter(Boolean).join(' · '),
        `<div class="ctl">${r.status !== 'blocked' ? `<input type="email" class="mid" placeholder="buyer@email.com" data-email="${s}" data-orig="${esc(r.sold_to || '')}" value="${esc(r.sold_to || '')}" spellcheck="false">
          <button class="btn small primary" data-ract="sell" data-serial="${s}">${r.status === 'sold' ? 'Change buyer' : 'Mark sold'}</button>` : ''}
          ${r.account ? `<button class="btn small" data-ract="release" data-serial="${s}">Release</button>` : ''}
          ${r.status !== 'blocked' ? `<button class="btn small danger" data-ract="block" data-serial="${s}">Block</button>` : `<button class="btn small" data-ract="release" data-serial="${s}">Unblock</button>`}
          <button class="btn small danger" data-ract="forget" data-serial="${s}">Forget</button></div>`, 'wrap');
    }).join('') : emptyRow('No robots yet. Turn one on with the new firmware.');
    for (const [serial, v] of Object.entries(typed)) { const i = $(`#robList [data-email="${CSS.escape(serial)}"]`); if (i) i.value = v; }
    if (focused) { const i = $(`#robList [data-email="${CSS.escape(focused)}"]`); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  },
};
async function robotAction(b) {
  const s = b.dataset.serial;
  const act = b.dataset.ract;
  try {
    if (act === 'sell') {
      const inp = $(`#robList [data-email="${CSS.escape(s)}"]`);
      await api('POST', `/api/robots/${encodeURIComponent(s)}/sell`, { email: inp ? inp.value : '' });
      toast(`${s} marked sold`);
    } else if (act === 'block') {
      if (!await confirmBox(`Block ${s}?`, 'It disconnects and can\'t come back until unblocked.', 'Block', true)) return;
      await api('POST', `/api/robots/${encodeURIComponent(s)}/block`);
      toast(`${s} blocked`);
    } else if (act === 'release') {
      await api('POST', `/api/robots/${encodeURIComponent(s)}/release`);
      toast(`${s} released`);
    } else if (act === 'forget') {
      if (!await confirmBox(`Forget ${s}?`, 'If it connects again it shows up as waiting.', 'Forget', true)) return;
      await api('DELETE', `/api/robots/${encodeURIComponent(s)}`);
      toast(`${s} forgotten`);
    }
  } catch (e) {
    if (e === LOCKED) return;
    alertBox('That did not work', e.message);
  }
  await SEC.robots.load();
}

// ---------------- Accounts & devices ----------------

SEC.accounts = {
  title: 'Accounts & devices',
  every: 10000,
  html: () => `<h1>Accounts &amp; devices</h1><p class="lead">Customer accounts, and the phones and computers paired with this Notch.</p>
    ${group('Add a device', [row('Make a pairing code', 'For the Notch app on a phone or another computer. Works once, for 10 minutes. The robot can also give one: “Hey Notch, pair a new device”.', '<button class="btn primary" id="pairGo">Make a pairing code</button>')])}
    <div class="group-title">Accounts</div><div class="group" id="accList">${loadingRow()}</div>
    <div class="group-title">Paired devices</div><div class="group" id="devList">${loadingRow()}</div>`,
  bind(el) {
    $('#pairGo', el).addEventListener('click', () => run(async () => {
      const c = await api('POST', '/api/devices/code');
      showModal(`<h2>Pairing code</h2><div class="code">${esc(c.code)}</div>
        <p>In the Notch app choose “Enter code”, then type this code and one of these addresses: ${esc((c.urls || []).join(', ') || location.origin)}. Valid for 10 minutes.</p>
        <div class="actions"><button class="btn primary" data-x="ok">Done</button></div>`);
    }));
    $('#devList', el).addEventListener('click', (e) => {
      const b = e.target.closest('[data-revoke]');
      if (!b) return;
      run(async () => {
        if (!await confirmBox(`Unpair ${b.dataset.name}?`, 'It has to pair again (or sign in again) before it can use Notch.', 'Unpair', true)) return;
        await api('DELETE', `/api/devices/${encodeURIComponent(b.dataset.revoke)}`);
        toast('Device unpaired');
        await SEC.accounts.load();
      });
    });
  },
  async load() {
    const [accounts, devs] = await Promise.all([api('GET', '/api/accounts'), api('GET', '/api/devices')]);
    const byId = Object.fromEntries(accounts.map((a) => [a.id, a.email]));
    $('#accList').innerHTML = accounts.map((a) => row(`${esc(a.email)}${a.owner ? ` ${pill('owner')}` : ''}`,
      [`robots: ${a.robots.length ? a.robots.map((s) => `<code>${esc(s)}</code>`).join(' ') : '–'}`, `${esc(a.devices)} device${a.devices === 1 ? '' : 's'}`, `made ${esc(ago(a.created))}`].join(' · '))).join('')
      || emptyRow('No accounts yet. Make one in the Notch app.');
    $('#devList').innerHTML = devs.map((d) => `<div class="row"><span class="dot ${d.online ? 'ok' : ''}" title="${d.online ? 'online' : 'offline'}"></span>
      <div class="grow"><div>${esc(d.name)}</div><div class="sub">${[esc(d.kind), `paired ${esc(day(d.created))}`, d.online ? '<span class="ok-t">online</span>' : `last seen ${esc(d.last_seen ? ago(d.last_seen) : '—')}`, d.account ? esc(byId[d.account] || d.account) : ''].filter(Boolean).join(' · ')}</div></div>
      <button class="btn danger small" data-revoke="${esc(d.id)}" data-name="${esc(d.name)}">Unpair</button></div>`).join('')
      || emptyRow('No paired devices yet.');
  },
};

// ---------------- start ----------------

let headerT = null;
function start() {
  started = true;
  const h = location.hash.slice(1);
  show(SEC[h] ? h : 'overview');
  clearInterval(headerT);
  headerT = setInterval(() => {                     // the robot online dot, when Overview / Activity aren't keeping it fresh
    if (document.hidden || $('#welcome') || current === 'overview' || current === 'activity') return;
    api('GET', '/api/panel/overview').then(setHeader).catch(() => {});
  }, 15000);
}
async function boot() {
  applyTheme();
  if (store.get('notchAdminSideOff') === '1') setSide(true);
  let locked = false;
  try { locked = sessionStorage.getItem('notchAdminLocked') === '1'; } catch { /* */ }
  if (locked) { lockScreen(''); return; }
  try {
    setHeader(await api('GET', '/api/panel/overview'));
  } catch (e) {
    if (e === LOCKED) return;                     // the PIN screen is up
  }
  start();
}
boot();

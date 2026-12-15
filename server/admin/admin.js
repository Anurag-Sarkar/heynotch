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

const OV = { volTest: null, voice: null };
SEC.overview = {
  title: 'Overview',
  every: 5000,
  html: () => `<h1>Overview</h1><p class="lead">How Notch is doing right now. Updates every few seconds while you're here.</p>
    <div class="group-title">Status</div><div class="group" id="ovStatus">${loadingRow()}</div>
    ${group('Robot volume', [row('Volume', 'Notch says a few words at the new level. Also in the apps, and by voice: “louder”.', '<div id="volCtl" class="volctl"><span class="sub">Loading…</span></div>')])}
    ${group('Make Notch say something', [`<div class="row"><input type="text" id="sayText" class="flex" placeholder="e.g. Testing one two three" maxlength="300"><button class="btn primary" id="sayGo">Say it</button></div>`])}
    <div class="group-title">Recent errors</div><div class="group" id="ovErrs">${loadingRow()}</div>`,
  bind(el) {
    $('#sayGo', el).addEventListener('click', say);
    $('#sayText', el).addEventListener('keydown', (e) => { if (e.key === 'Enter') say(); });
    $('#volCtl', el).addEventListener('click', (e) => {
      const st = e.target.closest('[data-vstep]');
      const lv = e.target.closest('[data-vlevel]');
      if (st) vol({ step: Number(st.dataset.vstep) });
      if (lv) vol({ level: Number(lv.dataset.vlevel) });
    });
  },
  async load() {
    OV.voice = await api('GET', '/api/admin/fish/current').catch(() => null);
    await SEC.overview.tick();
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
      row('Voice', 'Fish Audio. Change it on the Voice page.', val((OV.voice && OV.voice.title) || '—')),
    ].join('');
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

const SET = { fields: {}, dirty: false, advanced: store.get('adminAdvanced', '0') === '1' };
// Notch speaks with Fish Audio (fixed): the Inworld knobs and the voice service choice are gone; the voice itself and
// how it sounds are on the Voice page. Rarely touched tuning knobs only show with "Show advanced settings".
const SET_GONE = new Set(['tts_provider', 'voice', 'voice_model', 'temperature', 'fish_voice', 'fish_model_custom',
  'fish_model', 'fish_latency', 'fish_prebuffer_ms', 'speed', 'expressive', 'volume_db', 'robot_muted']);
const SET_ADVANCED = new Set(['welcome_after_bye_min', 'welcome_back_hours', 'effort', 'keep_warm', 'stt_provider', 'noise_suppress',
  'noise_keep', 'dereverb', 'clarity_db', 'level_target_db', 'hpf_hz', 'lpf_hz', 'gate', 'early_stt', 'turn_max_s', 'live_first_s',
  'join_within_s', 'follow_level_db', 'follow_max_s', 'wake_hits', 'wake_sure', 'echo_tail_ms', 'wake_verify', 'wake_preroll',
  'wake_min_db', 'voice_id_auto_best', 'voice_id_auto_medium', 'voice_id_stream', 'farm_poll_s', 'live_end_ms']);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-');
SEC.settings = {
  title: 'Settings',
  html: () => `<h1>Settings</h1><p class="lead">Changes apply straight away, no restart. The voice is on the Voice page.</p>
    <div class="jumps" id="setJumps"></div><div id="setForm"><div class="group">${loadingRow()}</div></div>
    ${group('', [row('Show advanced settings', 'Fine-tuning for the microphone, wake word and timing. Rarely needed.', sw('setAdv', SET.advanced))])}
    <div class="savebar"><button class="btn primary" id="setSave">Save</button><button class="btn" id="setUndo">Undo changes</button><span class="msg-t" id="setMsg"></span></div>`,
  bind(el) {
    $('#setForm', el).addEventListener('input', () => { SET.dirty = true; $('#setMsg').textContent = 'Not saved yet'; });
    $('#setForm', el).addEventListener('change', () => { SET.dirty = true; $('#setMsg').textContent = 'Not saved yet'; });
    $('#setJumps', el).addEventListener('click', (e) => { const b = e.target.closest('[data-jump]'); if (b) { const g = document.getElementById(b.dataset.jump); if (g) g.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    $('#setSave', el).addEventListener('click', () => run(saveSettings));
    $('#setUndo', el).addEventListener('click', () => { SET.dirty = false; run(SEC.settings.load); });
    $('#setAdv', el).addEventListener('change', (e) => { SET.advanced = e.target.checked; store.set('adminAdvanced', SET.advanced ? '1' : '0'); SET.dirty = false; run(SEC.settings.load); });
  },
  async load() {
    if (SET.dirty) return;
    const s = await api('GET', '/api/panel/settings');
    SET.fields = Object.fromEntries(Object.entries(s.settings).filter(([k]) => !SET_GONE.has(k) && (SET.advanced || !SET_ADVANCED.has(k))));
    const groups = {};
    for (const [k, f] of Object.entries(SET.fields)) (groups[f.group || 'Alerts'] = groups[f.group || 'Alerts'] || []).push([k, f]);
    $('#setJumps').innerHTML = Object.keys(groups).map((g) => `<button class="chip" data-jump="g-${slug(g)}">${esc(g)}</button>`).join('');
    $('#setForm').innerHTML = Object.entries(groups).map(([g, list]) => `<div class="group-title" id="g-${slug(g)}">${esc(g)}</div><div class="group">${list.map(([k, f]) => settingRow(k, f)).join('')}</div>`).join('');
    $('#setMsg').textContent = '';
  },
};
function settingRow(k, f) {
  const opts = (list, value) => {
    const all = list.includes(value) || value == null || value === '' ? list : [value, ...list];
    return all.map((c) => `<option value="${esc(c)}"${String(c) === String(value) ? ' selected' : ''}>${esc(c)}</option>`).join('');
  };
  const name = SET.advanced ? `<span class="mono">${esc(k)}</span>` : '';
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

// ---------------- Voice (Fish Audio) ----------------

const LANGS = [['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['ja', 'Japanese'],
  ['zh', 'Chinese'], ['ar', 'Arabic'], ['pt', 'Portuguese'], ['ru', 'Russian']];
const FV = { query: '', gender: '', lang: 'en', page: 1, items: [], mine: [], more: false, current: null, covers: {}, playing: '', seq: 0, settings: {} };
const fmtN = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));
SEC.voice = {
  title: 'Voice',
  wide: true,
  html: () => `<h1>Voice</h1><p class="lead">Notch speaks with Fish Audio. Browse the voice library, play a sample, and Use the one you like. It switches straight away.</p>
    <div class="group-title">In use</div><div class="group" id="fvNow">${loadingRow()}</div>
    ${group('How it sounds', [
    row('Fish model', 'Better models sound more natural; the free one is slower and has limits.', '<select id="fvModel"></select>'),
    row('Speaking speed', 'Saved when you let go.', '<div class="ctl"><input type="range" id="fvSpeed" min="0.7" max="1.5" step="0.05"><span class="val" id="fvSpeedV"></span></div>'),
    row('Emotion in the voice', 'Lets Notch sound excited, sad, laughing… (Fish reads the cues).', sw('fvExpr', false)),
    row('Try a sentence', 'Type something, then press Try on any voice to hear it say it. Each try costs a little Fish credit.', '<input type="text" id="fvText" class="mid" maxlength="200" placeholder="e.g. Boss, KL-P05 finished its print!">'),
  ])}
    <div class="fvbar"><input type="search" id="fvQuery" placeholder="Search voices: narrator, calm, British, deep…" autocomplete="off">
      <div class="seg" id="fvGender"><button data-v="" class="on">All</button><button data-v="female">Female</button><button data-v="male">Male</button></div>
      <select id="fvLang">${LANGS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
    <div id="fvMine"></div>
    <div class="group-title" id="fvCount">Fish Audio library</div>
    <div class="fvgrid" id="fvGrid"></div>
    <div class="fvmore"><button class="btn" id="fvMore" hidden>Show more voices</button></div>`,
  bind(el) {
    let t = null;
    $('#fvQuery', el).addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { FV.query = e.target.value.trim(); run(() => fvLoad(1)); }, 400); });
    $('#fvGender', el).addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      FV.gender = b.dataset.v;
      $$('#fvGender button').forEach((x) => x.classList.toggle('on', x === b));
      run(() => fvLoad(1));
    });
    $('#fvLang', el).addEventListener('change', (e) => { FV.lang = e.target.value; run(() => fvLoad(1)); });
    $('#fvMore', el).addEventListener('click', () => run(() => fvLoad(FV.page + 1)));
    $('#fvModel', el).addEventListener('change', (e) => fvSave({ fish_model: e.target.value }));
    $('#fvSpeed', el).addEventListener('input', (e) => { $('#fvSpeedV').textContent = `${(+e.target.value).toFixed(2)}×`; });
    $('#fvSpeed', el).addEventListener('change', (e) => fvSave({ speed: e.target.value }));
    $('#fvExpr', el).addEventListener('change', (e) => fvSave({ expressive: e.target.checked }));
    el.addEventListener('click', (e) => {
      const p = e.target.closest('[data-fvplay]');
      const tr = e.target.closest('[data-fvtry]');
      const u = e.target.closest('[data-fvuse]');
      if (p) fvPlay(p.dataset.fvplay, p, `/api/admin/fish/sample/${encodeURIComponent(p.dataset.fvplay)}`);
      if (tr) {
        const text = $('#fvText').value.trim();
        if (!text) { toast('Type a sentence first (under “How it sounds”).'); $('#fvText').focus(); return; }
        fvPlay(`try:${tr.dataset.fvtry}`, tr, `/api/panel/voices/preview?voice=${encodeURIComponent(tr.dataset.fvtry)}&text=${encodeURIComponent(text)}`);
      }
      if (u) run(() => fvUse(u.dataset.fvuse, u));
    });
  },
  leave() { fvStop(); },
  async load() {
    const st = await api('GET', '/api/panel/settings');
    FV.settings = st.settings;
    const m = st.settings.fish_model;
    if (m) $('#fvModel').innerHTML = (m.choices || []).map((c) => `<option${c === m.value ? ' selected' : ''}>${esc(c)}</option>`).join('');
    if (st.settings.speed) { $('#fvSpeed').value = st.settings.speed.value; $('#fvSpeedV').textContent = `${(+st.settings.speed.value).toFixed(2)}×`; }
    if (st.settings.expressive) $('#fvExpr').checked = !!st.settings.expressive.value;
    await fvLoad(1);
  },
};
async function fvSave(changes) {
  await run(async () => {
    const r = await api('POST', '/api/panel/settings', changes);
    if (!r.ok) alertBox('Not saved', r.error || ''); else toast('Saved');
  });
}
function fvCard(v, big = false) {
  const cur = FV.current && v.id === FV.current.id;
  const tags = v.tags.filter((x) => x !== v.gender).slice(0, 3);
  const lead = [v.gender, ...tags].filter(Boolean);
  return `<div class="fvcard${cur ? ' cur' : ''}${big ? ' big' : ''}">
    <div class="fvcover" data-cover="${esc(v.id)}"><span>${esc((v.title || '?').trim().charAt(0).toUpperCase())}</span></div>
    <div class="fvbody"><div class="fvtitle" title="${esc(v.title)}">${esc(v.title)}</div>
      <div class="fvtags">${lead.map((x) => `<span class="fvtag">${esc(x)}</span>`).join('')}</div>
      ${v.description ? `<div class="fvdesc">${esc(v.description)}</div>` : ''}
      ${v.mine ? '<div class="fvmeta">Your voice</div>' : v.likes || v.uses ? `<div class="fvmeta">♥ ${fmtN(v.likes)} · ${fmtN(v.uses)} uses</div>` : ''}
      <div class="fvbtns"><button class="btn small" data-fvplay="${esc(v.id)}" ${v.has_sample || big ? '' : 'disabled'}>▶ Sample</button>
        <button class="btn small" data-fvtry="${esc(v.id)}">Try</button>
        ${cur ? pill('In use', 'ok') : `<button class="btn small primary" data-fvuse="${esc(v.id)}">Use</button>`}</div></div></div>`;
}
async function fvLoad(page) {
  const seq = ++FV.seq;
  if (page === 1) { $('#fvGrid').innerHTML = `<div class="group">${loadingRow()}</div>`; $('#fvMore').hidden = true; }
  const q = new URLSearchParams({ query: FV.query, gender: FV.gender, lang: FV.lang, page });
  const d = await api('GET', `/api/admin/fish/voices?${q}`);
  if (seq !== FV.seq) return;                                  // a newer search won
  if (d.error) { $('#fvGrid').innerHTML = `<div class="group">${emptyRow(esc(d.error))}</div>`; return; }
  FV.current = d.current || FV.current;
  FV.page = page;
  FV.more = !!d.has_more;
  FV.items = page === 1 ? d.items : [...FV.items, ...d.items.filter((x) => !FV.items.some((y) => y.id === x.id))];
  if (page === 1) FV.mine = d.mine || [];
  fvDraw();
}
async function fvDrawNow() {
  const c = FV.current;
  if (!c || !c.id) { $('#fvNow').innerHTML = emptyRow('No Fish voice set yet: pick one below.'); return; }
  let v = [...FV.mine, ...FV.items].find((x) => x.id === c.id);
  if (!v) v = { id: c.id, title: c.title || c.id, tags: [], gender: '', description: '', likes: 0, uses: 0, has_sample: true, mine: false };
  $('#fvNow').innerHTML = `<div class="fvnow">${fvCard(v, true)}</div>`;
}
function fvDraw() {
  fvDrawNow();
  $('#fvMine').innerHTML = FV.mine.length ? `<div class="group-title">Your voices</div><div class="fvgrid">${FV.mine.map((v) => fvCard(v)).join('')}</div>` : '';
  $('#fvCount').textContent = `Fish Audio library${FV.query ? ` · “${FV.query}”` : ''}`;
  $('#fvGrid').innerHTML = FV.items.map((v) => fvCard(v)).join('') || `<div class="group">${emptyRow('No voices found. Try other words or another language.')}</div>`;
  $('#fvMore').hidden = !FV.more;
  fvCovers();
}
async function fvCovers() {
  const want = $$('#sec-voice [data-cover]').filter((el) => !el.classList.contains('has'));
  const load = async (el) => {
    const id = el.dataset.cover;
    if (FV.covers[id] === undefined) {
      FV.covers[id] = null;
      try { FV.covers[id] = await blobUrl(`/api/admin/fish/cover/${encodeURIComponent(id)}`); } catch { FV.covers[id] = ''; }
    }
    if (FV.covers[id]) $$(`#sec-voice [data-cover="${id}"]`).forEach((x) => { x.classList.add('has'); x.style.backgroundImage = `url("${FV.covers[id]}")`; });
  };
  for (let i = 0; i < want.length; i += 6) await Promise.all(want.slice(i, i + 6).map(load));
}
function fvStop() {
  if (AUDIO) AUDIO.pause();
  FV.playing = '';
  $$('#sec-voice [data-fvplay], #sec-voice [data-fvtry]').forEach((b) => { b.textContent = b.dataset.fvplay ? '▶ Sample' : 'Try'; b.disabled = b.dataset.fvplay ? b.disabled : false; });
}
async function fvPlay(key, btn, path) {
  if (FV.playing === key) { fvStop(); return; }
  fvStop();
  FV.playing = key;
  const label = btn.textContent;
  btn.textContent = '…';
  try {
    const url = await blobUrl(path);
    if (FV.playing !== key) return;
    playUrl(url);
    btn.textContent = '■ Stop';
    AUDIO.onended = () => { if (FV.playing === key) fvStop(); };
  } catch (e) {
    FV.playing = '';
    btn.textContent = label;
    if (e !== LOCKED) alertBox('Can\'t play that', e.message);
  }
}
async function fvUse(id, btn) {
  btn.disabled = true;
  btn.textContent = '…';
  const r = await api('POST', '/api/admin/fish/use', { id });
  FV.current = r.current;
  toast(`Notch's voice is now ${r.current.title}`);
  fvDraw();
  if (OV) OV.voice = r.current;
}

// ---------------- Apps (MCP servers) ----------------

const APPS = { servers: [] };
// ---------------- Notifications ----------------

const NTF = { sources: [], url: '', token: '' };
const POPUP_OPTS = [['all', 'All devices'], ['active', 'Where I am'], ['off', 'Off']];
SEC.notify = {
  title: 'Notifications',
  html: () => `<h1>Notifications</h1><p class="lead">How each tool tells you something: Notch says it out loud, and a pop-up on your computer or phone.
      “Where I am” = the computer you're using, or the phone / browser with Notch open (every device if you're away from all of them).
      Everything also lands in Alerts in the apps. Quiet hours keep all but urgent ones silent.</p>
    <div class="group-title">Sources</div><div class="group" id="ntfList">${loadingRow()}</div>
    <div class="group-title">Let any tool send one</div><div class="group">
      <div class="note hint">Connected apps (MCP) can send one themselves: an MCP log message at level <b>notice</b> or higher becomes a notification.
        Anything else (a script, Zapier, n8n, another service) can post to this address with the key.</div>
      ${row('Address', '', '<code id="ntfUrl" class="sel">…</code>')}
      ${row('Key', 'Keep it private: anyone with it can send you notifications.', '<div class="ctl"><code id="ntfKey" class="sel">••••••••</code><button class="btn small" id="ntfShow">Show</button><button class="btn small danger" id="ntfNew">New key</button></div>')}
      ${row('Example', '', '<code class="sel ntfex" id="ntfEx"></code>')}
    </div>`,
  bind(el) {
    el.addEventListener('change', (e) => {
      const t = e.target.closest('[data-speak]');
      if (t) run(() => ntfSet(t.dataset.speak, { speak: t.checked }));
    });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-popup] button');
      if (b) run(() => ntfSet(b.parentElement.dataset.popup, { popup: b.dataset.v }));
      const t = e.target.closest('[data-ntest]');
      if (t) run(async () => { const r = await api('POST', '/api/admin/notify/test', { key: t.dataset.ntest }); toast(r.ok ? 'Test sent' : 'Not sent: that source is off in Alerts'); });
    });
    $('#ntfShow', el).addEventListener('click', () => { const k = $('#ntfKey'); const shown = k.dataset.shown === '1'; k.dataset.shown = shown ? '0' : '1'; k.textContent = shown ? '••••••••' : NTF.token; $('#ntfShow').textContent = shown ? 'Show' : 'Hide'; });
    $('#ntfNew', el).addEventListener('click', () => run(async () => {
      if (!await confirmBox('Make a new key?', 'Anything using the current key stops being able to send notifications until you give it the new one.', 'New key', true)) return;
      ntfDraw(await api('POST', '/api/admin/notify/token'));
      toast('New key made');
    }));
  },
  async load() { ntfDraw(await api('GET', '/api/admin/notify')); },
};
function ntfDraw(d) {
  Object.assign(NTF, d);
  $('#ntfList').innerHTML = NTF.sources.map((s) => `<div class="row ntfrow"><div class="grow"><div>${esc(s.label)}</div><div class="sub">${esc(s.sub || '')}</div></div>
    <div class="ctl ntfctl"><label class="ntfsay" title="Notch says it out loud"><span class="sub">Say it</span><label class="switch"><input type="checkbox" data-speak="${esc(s.key)}" ${s.speak ? 'checked' : ''} aria-label="${esc(s.label)}: Notch says it"><span></span></label></label>
      <div class="seg" data-popup="${esc(s.key)}" aria-label="${esc(s.label)}: pop-up">${POPUP_OPTS.map(([v, l]) => `<button data-v="${v}" class="${s.popup === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="btn small" data-ntest="${esc(s.key)}" title="Send a test notification">Test</button></div></div>`).join('') || emptyRow('Nothing yet.');
  $('#ntfUrl').textContent = NTF.url;
  const k = $('#ntfKey');
  if (k.dataset.shown === '1') k.textContent = NTF.token;
  $('#ntfEx').textContent = `curl -X POST ${NTF.url} -H "Authorization: Bearer <key>" -H "Content-Type: application/json" -d '{"app": "kokoon_task", "title": "Task due today", "text": "Ship the robot firmware"}'`;
}
async function ntfSet(key, patch) {
  ntfDraw(await api('POST', '/api/admin/notify/rule', { key, ...patch }));
  toast('Saved');
}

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

// ---------------- Speech lab: a saved recording through Soniox ----------------

const SL = { src: [], how: 'live' };
SEC.sttlab = {
  title: 'Speech lab',
  html: () => `<h1>Speech lab</h1><p class="lead">Run one of your saved recordings through Soniox and see what it heard, who said what (speaker labels) and how long it took. <b>Live</b> plays it in real time exactly as a hands-free chat hears you: your sentences, where each one ended, and words dropped as someone else's. <b>File</b> sends it whole, like a meeting.</p>
    <div class="group">
      <div class="row"><select id="slSrc" class="flex"><option>Loading…</option></select><button class="btn small" id="slPlay" title="Play" aria-label="Play">▶</button></div>
      ${row('How', 'Live takes as long as the recording; File is quicker for long ones.', `<div class="seg" id="slHow"><button data-v="live" class="on">Live</button><button data-v="file">File</button></div>`)}
      <div class="row"><span class="sub grow" id="slMsg">Costs about $0.12 an hour of audio (a 10-second clip is a fraction of a cent).</span><button class="btn primary" id="slGo">Run through Soniox</button></div></div>
    <div id="slOut"></div>`,
  bind(el) {
    $$('#slHow button', el).forEach((b) => b.addEventListener('click', () => {
      SL.how = b.dataset.v; $$('#slHow button', el).forEach((x) => x.classList.toggle('on', x === b));
    }));
    $('#slGo', el).addEventListener('click', () => run(sttLabGo));
    $('#slPlay', el).addEventListener('click', () => {
      const s = SL.src[+$('#slSrc').value]; if (!s) return;
      playPath(s.kind === 'rec' ? `/api/panel/recordings/${encodeURIComponent(s.id)}/raw.wav` : `/api/lab/stt/meeting/${encodeURIComponent(s.id)}`, 'Recording not found.');
    });
  },
  async load() {
    const r = await api('GET', '/api/lab/stt/sources');
    SL.src = r.sources || [];
    $('#slSrc').innerHTML = SL.src.length ? SL.src.map((s, i) => `<option value="${i}">${esc(s.label)}</option>`).join('')
      : '<option>No recordings yet: talk to Notch first</option>';
  },
};

async function sttLabGo() {
  const s = SL.src[+$('#slSrc').value];
  if (!s) return;
  const go = $('#slGo');
  go.disabled = true;
  $('#slMsg').textContent = SL.how === 'live' ? `Playing it to Soniox in real time (${s.seconds || '?'} s)…` : 'Sending the file to Soniox…';
  try {
    const r = await api('POST', '/api/lab/stt/try', { kind: s.kind, id: s.id, how: SL.how });
    if (!r.ok) { $('#slMsg').textContent = r.error || 'It didn\'t work.'; return; }
    $('#slMsg').textContent = `Done: ${r.seconds} s of audio in ${(r.ms / 1000).toFixed(1)} s · about $${r.cost}${r.connect_ms != null ? ` · connected in ${r.connect_ms} ms` : ''}`;
    const t = (x) => `${(+x).toFixed(1)} s`;
    const sents = (r.sentences || []).map((x) => row(esc(x.text || '(nothing)'),
      `${t(x.start)} – ${t(x.end)} · ${x.why === 'end' ? 'Soniox heard you finish' : 'only someone else talking after'} · text ready <b>${x.ready_ms} ms</b> after your last word${x.labels && x.labels.length ? ` · speakers ${esc(x.labels.join(', '))}` : ''}${x.ambiguous ? ' · <b>not the first speaker: voice ID decides</b>' : ''}${x.dropped ? `<br>dropped as someone else's: “${esc(x.dropped)}”` : ''}`)).join('');
    const turns = (r.turns || []).map((x) => row(esc(x.text), `speaker ${x.speaker + 1} · ${t(x.start)} – ${t(x.end)}`)).join('');
    $('#slOut').innerHTML = (r.sentences ? `<div class="group-title">Your sentences (as a chat would answer them)</div><div class="group">${sents || emptyRow('No sentence of yours heard.')}</div>` : '')
      + `<div class="group-title">Everything, by speaker</div><div class="group">${turns || emptyRow('Nothing heard.')}</div>`;
  } finally { go.disabled = false; }
}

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
    <div class="group-title hrow"><span>Your voice samples <span id="vidManCount"></span></span><button class="link" id="vidManToggle"></button></div>
    <div class="group" id="vidManBox"><div id="vidMan">${loadingRow()}</div>
      ${row('', 'Recordings you added with “This is me”. Remove any that aren\'t only you.', '<button class="btn danger small" id="vidManRemove">Remove ticked</button>')}</div>
    <div class="group-title">Learned automatically <span id="vidAutoCount"></span></div><div class="group">
      <div class="note hint"><span class="ok-t">best</span> = very sure it's you, already in use. <span class="warn-t">medium</span> = fairly sure, NOT used until you keep it.
        Listen (▶) and remove anything that isn't only you. Checked once a day is plenty.</div>
      ${row('Review', '', '<div class="ctl"><button class="btn primary" id="vidKeepAll">Keep all unchecked</button><button class="btn" id="vidKeep">Keep ticked</button><button class="btn danger" id="vidRemove">Remove ticked</button></div>')}
      <div id="vidAuto">${emptyRow('—')}</div></div>
    <div class="group-title">Recordings <span class="sub" id="vidRecNote"></span></div><div class="group" id="vidList">${loadingRow()}</div>`,
  bind(el) {
    $('#vidEnroll', el).addEventListener('click', () => run(vidEnroll));
    $('#vidRefresh', el).addEventListener('click', () => run(SEC.voiceid.load));
    $('#vidClear', el).addEventListener('click', () => run(vidClear));
    $('#vidManToggle', el).addEventListener('click', () => { VID.hideMan = !VID.hideMan; store.set('vidHideSamples', VID.hideMan ? '1' : '0'); vidManShow(); });
    $('#vidManRemove', el).addEventListener('click', () => run(vidManRemove));
    $('#vidKeepAll', el).addEventListener('click', () => run(() => vidReview('keep', 'all')));
    $('#vidKeep', el).addEventListener('click', () => run(() => vidReview('keep')));
    $('#vidRemove', el).addEventListener('click', () => run(() => vidReview('remove')));
    $('#vidToSettings', el).addEventListener('click', () => { show('settings'); setTimeout(() => { const g = document.getElementById('g-voice-id'); if (g) g.scrollIntoView({ block: 'start' }); }, 400); });
    el.addEventListener('click', (e) => {
      const r = e.target.closest('[data-vrid]');
      const s = e.target.closest('[data-sid]');
      const m = e.target.closest('[data-mid]');
      if (m) playPath(`/api/voiceid/manual/${encodeURIComponent(m.dataset.mid)}.wav`, 'No audio kept for this sample.');
      if (r) playPath(`/api/panel/recordings/${encodeURIComponent(r.dataset.vrid)}/raw.wav`, 'Recording not found (only the last 30 are kept).');
      if (s) playPath(`/api/voiceid/sample/${encodeURIComponent(s.dataset.sid)}.wav`, 'Sample audio not found.');
    });
  },
  async load() {
    $('#vidList').innerHTML = emptyRow('Scoring…');
    const d = await api('GET', '/api/voiceid/state');
    vidAutoRender(d);
    vidManRender(d);
    $('#vidStatus').innerHTML = `${d.enrolled ? `<span class="ok-t">Your voice: ${esc(d.enrolled)} samples saved.</span>` : '<span class="bad-t">No voice saved yet: tick your recordings and press “This is me”.</span>'}
      Mode: <b>${esc(d.mode)}</b>, threshold <b>${esc(d.threshold)}</b>. Model: ${esc(d.status)}`;
    const moved = d.items.filter((r) => r.sample).length;
    const items = d.items.filter((r) => !r.sample);
    $('#vidRecNote').textContent = moved ? `· ${moved} already in your samples (moved up)` : '';
    if (!items.length) { $('#vidList').innerHTML = emptyRow(d.items.length ? 'Every recording here is already one of your samples.' : 'No recordings yet. Talk to Notch first.'); return; }
    $('#vidList').innerHTML = `<div class="tscroll"><table class="tbl"><tr><th></th><th>Time</th><th>What it heard</th><th>Sounds like you</th><th></th></tr>${items.map((r) => {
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
const VID = { hideMan: store.get('vidHideSamples', '0') === '1', fresh: [] };
function vidManShow() {
  $('#vidManBox').hidden = VID.hideMan;
  $('#vidManToggle').textContent = VID.hideMan ? 'Show' : 'Hide';
}
function vidManRender(d) {
  const all = d.manual || [];
  const known = all.filter((m) => m.id);
  const old = all.length - known.length;
  $('#vidManCount').textContent = all.length ? `(${all.length})` : '';
  const rows = known.map((m) => `<tr class="${VID.fresh.includes(m.id) ? 'fresh' : ''}"><td><input type="checkbox" class="tick vidManPick" value="${esc(m.key)}" aria-label="Pick"></td>
    <td class="nw">${esc(`${String(m.date || '').slice(5)} ${m.time || ''}`)}</td><td>${esc(m.text || '(nothing heard)')} <span class="sub">${esc(m.secs ?? '')}${m.secs ? 's' : ''}</span></td>
    <td class="r">${m.audio ? `<button class="btn small" data-mid="${esc(m.id)}" title="Play" aria-label="Play">▶</button>` : '<span class="sub">no audio</span>'}</td></tr>`).join('');
  const oldRow = old ? `<tr><td><input type="checkbox" class="tick vidManPick" value="__old" aria-label="Pick"></td><td class="nw sub">earlier</td>
    <td><span class="sub">${old} earlier sample${old === 1 ? '' : 's'}: added before Notch kept their recordings, so they can't be played.</span></td><td></td></tr>` : '';
  $('#vidMan').innerHTML = all.length ? `<div class="tscroll"><table class="tbl"><tr><th></th><th>When</th><th>What you said</th><th></th></tr>${rows}${oldRow}</table></div>`
    : emptyRow('No samples yet: tick recordings below where only you are talking and press “This is me”.');
  VID.oldKeys = all.filter((m) => !m.id).map((m) => m.key);
  VID.fresh = [];
  vidManShow();
}
async function vidManRemove() {
  let keys = $$('.vidManPick:checked').map((c) => c.value);
  if (!keys.length) { alertBox('Tick some samples first', 'Use the boxes on the left of your voice samples.'); return; }
  keys = keys.flatMap((k) => (k === '__old' ? VID.oldKeys || [] : [k]));
  if (!await confirmBox(`Remove ${keys.length} sample${keys.length === 1 ? '' : 's'}?`, 'They stop being used to recognise your voice. Their audio is kept in voiceid_samples/manual/removed.', 'Remove', true)) return;
  const r = await api('POST', '/api/voiceid/manual/remove', { keys });
  toast(`Removed ${r.removed} sample${r.removed === 1 ? '' : 's'}`);
  await SEC.voiceid.load();
}
function vidMsg(html) { const m = $('#vidMsg'); m.classList.remove('hidden'); m.innerHTML = html; }
async function vidEnroll() {
  const rids = $$('.vidPick:checked').map((c) => c.value);
  if (!rids.length) { vidMsg('Tick some recordings first.'); return; }
  vidMsg('Learning your voice (the first time it downloads a 26 MB model)…');
  const r = await api('POST', '/api/voiceid/enroll', { rids });
  VID.fresh = rids;
  if (VID.hideMan) { VID.hideMan = false; store.set('vidHideSamples', '0'); }
  vidMsg(r.ok ? `<span class="ok-t">Added ${esc(r.added)} samples${r.skipped ? ` (${esc(r.skipped)} skipped: already samples or too short)` : ''}.</span>` : `<span class="bad-t">Nothing added: ${r.skipped ? 'those are already your samples, or too short (under 1 s).' : esc(r.status)}</span>`);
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

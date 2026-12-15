/* global notch */
// Notch Desktop window: Home (what's going on, what needs you, what Notch keeps track of), Chats (conversations
// grouped by the server: 30 minutes of quiet = a new one, with titles), Files (what Notch made), Automations
// (routines and watched folders) and Settings. Quick questions happen in the notch pill, not here.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
let S = null;                      // full state from the app
let historyLoaded = false;
const steps = new Map();           // activity id -> step element

const ICON = {
  ok: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  error: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  running: '<svg viewBox="0 0 24 24"><path d="M12 4a8 8 0 1 0 8 8"/></svg>',
  waiting: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/></svg>',
  declined: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M7 17L17 7"/></svg>',
  brain: '<svg viewBox="0 0 24 24"><path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 19l-5-3-5 3 1.4-6.2L4 9l5.8-.7z"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M5 19h4L19.5 8.5a2.1 2.1 0 0 0-3-3L6 16z"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 3.5 3.5h-11L10 10zM12 13.5V20"/></svg>',
};
const QI = {                       // the quick actions on Home
  snip: '<svg viewBox="0 0 24 24"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M9.5 12h5M12 9.5v5"/></svg>',
  meet: '<svg viewBox="0 0 24 24"><rect x="3.5" y="6.5" width="12" height="11" rx="2.5"/><path d="M15.5 10.5l5-3v9l-5-3"/></svg>',
  moon: '<svg viewBox="0 0 24 24"><path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  micOff: '<svg viewBox="0 0 24 24"><path d="M15 10V6a3 3 0 0 0-5.8-1.1M9 9v2a3 3 0 0 0 4.9 2.3M18.5 11a6.5 6.5 0 0 1-1 3.4M5.5 11a6.5 6.5 0 0 0 10.4 5.2M12 17.5V21M4 4l16 16"/></svg>',
};
const SUGGESTIONS = ["What's on my plate today?", 'Open Fusion', 'Tidy up my Downloads', "What's on my screen?"];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const human = (name) => String(name).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
function toast(text, ms = 1800) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('on'), ms);
}
const connected = () => S && S.status.state === 'connected';

// ---------------- theme & status ----------------

function applyTheme() {
  const t = S.settings.theme || 'system';
  if (t === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
}

// not signed in: not connected and no token here, or the server turned this computer away (signed out elsewhere)
const neverPaired = () => !connected() && (!S.settings.token || S.status.state === 'refused');

function renderStatus() {
  const st = S.status;
  const paused = S.settings.paused;
  let dot = 'bad';
  let text = neverPaired() ? 'Not signed in' : (st.error || 'Offline');
  if (paused) { dot = 'warn'; text = 'Paused'; } else if (st.state === 'connected') { dot = 'ok'; text = st.deviceOnline ? '' : 'Robot offline'; } else if (st.state === 'connecting') { dot = 'warn'; text = 'Connecting…'; } else if (st.state === 'refused') { text = 'Not signed in'; }
  $('#dot').className = `dot ${dot}`;
  $('#dot').title = st.error || '';
  $('#stateText').textContent = text;
  document.body.classList.toggle('off', st.state !== 'connected');
  renderWelcome();
  $('#foot').textContent = st.state === 'connected' ? '' : neverPaired() ? 'Not signed in' : (st.error || 'Not connected to Notch');
  updateSend();
  if (st.state === 'connected' && !historyLoaded) { historyLoaded = true; loadConversations(); loadPins(); renderHome(); }
  const isOn = st.state === 'connected';
  if (renderStatus.was !== undefined && renderStatus.was !== isOn) {
    if (isOn) { loadConversations(); loadPins(); }
    if (view === 'home') renderHome();
    renderChatList();
  }
  renderStatus.was = isOn;
}

// ---------------- the conversation ----------------

function greeting() {
  const h = new Date().getHours();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return `${part}${S.status.user ? `, ${S.status.user}` : ''}`;
}

function showEmpty() {
  const th = $('#thread');
  if ($('.msg, .step', th) || $('.empty', th)) return;
  th.innerHTML = `<div class="empty"><span class="mark lg"><i></i><i></i></span>
    <h1 class="greet">${esc(greeting())}</h1>
    <p>Ask anything, or tell me what to do on your computer.</p>
    <div class="chips">${SUGGESTIONS.map((s) => `<button class="chip">${esc(s)}</button>`).join('')}</div></div>`;
  $$('.chip', th).forEach((b) => { b.onclick = () => send(b.textContent); });
}

function place(el) {
  const sc = $('#scroll');
  const near = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120;
  const empty = $('.empty', $('#thread'));
  if (empty) empty.remove();
  const thinking = $('.thinking', $('#thread'));
  if (thinking && el !== thinking) $('#thread').insertBefore(el, thinking); else $('#thread').appendChild(el);
  if (near) sc.scrollTop = sc.scrollHeight;
}

function addYou(text, via, src) {
  const el = document.createElement('div');
  el.className = 'msg you';
  el.innerHTML = (via ? `<span class="via">${src ? SRC_ICON[src] || '' : ''}${esc(via)}</span>` : '') + esc(text);
  place(el);
}

function addNotch(text, { err = false, tag = '', t = 0 } = {}) {
  const el = document.createElement('div');
  el.className = `msg notch${err ? ' err' : ''}`;
  el.innerHTML = (tag ? `<span class="tag">${esc(tag)}</span><br>` : '') + esc(text);
  if (t && chats.conv) {                          // a reply worth keeping: pin it (it shows at the top of Chats)
    el.dataset.t = t;
    const b = document.createElement('button');
    b.className = 'icon small mpin';
    b.title = 'Pin this reply';
    b.innerHTML = ICON.pin;
    b.onclick = () => togglePin(chats.conv.id, t, text);
    el.appendChild(b);
  }
  place(el);
}

function setThinking(on) {
  const th = $('#thread');
  const cur = $('.thinking', th);
  if (on && !cur) {
    const el = document.createElement('div');
    el.className = 'thinking';
    el.innerHTML = '<i></i><i></i><i></i>';
    th.appendChild(el);
    $('#scroll').scrollTop = $('#scroll').scrollHeight;
  } else if (!on && cur) cur.remove();
}

function upsertStep(id, status, title, detail) {
  let el = steps.get(id);
  if (!el) {
    el = document.createElement('div');
    el.onclick = () => { if (el.classList.contains('has-d')) el.classList.toggle('open'); };
    steps.set(id, el);
    place(el);
  }
  const open = el.classList.contains('open');
  el.className = `step ${status}${detail ? ' has-d' : ''}${open ? ' open' : ''}`;
  el.innerHTML = `<span class="g">${ICON[status] || ICON.running}</span><div class="t">${esc(title)}${detail ? `<div class="d">${esc(detail)}</div>` : ''}</div>`;
}

const cleanSaid = (t) => String(t).replace(/^\(on its own\)\s*/, '').replace(/^\[\w+\]\s*/, '').replace(/\[[a-z][a-z ]{0,40}\]\s*/g, '').replace(/\s{2,}\((thinking|tools)[^)]*\)\s*$/, '').trim();
const cleanHeard = (t) => String(t).replace(/\s{2,}\(\d[^)]*\)\s*$/, '').trim();
function readableTool(text) {
  const name = String(text).trim().split(/\s+/)[0] || '';
  const [app, ...rest] = name.split('__');
  return rest.length ? `${human(app)} · ${rest.join(' ').replace(/_/g, ' ')}` : human(name);
}

// Everything that happens, from main: steps on this computer, what Notch hears / says / does elsewhere
function onActivity(e) {
  if (!liveChat()) return;                       // looking at an older conversation: it doesn't change
  if (e.source === 'tool') {
    const title = e.status === 'waiting' ? `${e.summary} — waiting for you` : e.summary || human(e.tool);
    upsertStep(`t${e.id}`, e.status, title, e.status === 'running' || e.status === 'waiting' ? '' : e.result);
    return;
  }
  if (e.source !== 'notch') return;
  if (e.kind === 'heard') {
    const m = /^\(typed on ([^)]+)\)\s*([\s\S]*)$/.exec(e.summary);
    if (m) addYou(m[2], m[1]); else addYou(cleanHeard(e.summary), 'Said to Notch');
  } else if (e.kind === 'notch') {
    const own = /^\(on its own\)/.test(e.summary);
    addNotch(cleanSaid(e.summary), { tag: own ? 'Notch, on its own' : '' });
  } else if (e.kind === 'tool') {
    upsertStep(`n${e.id}`, 'ok', readableTool(e.summary), '');
  } else if (e.kind === 'claude') {
    upsertStep(`n${e.id}`, /FAILED/.test(e.summary) ? 'error' : 'ok', e.summary.replace(/^job #/, 'Second brain · job #'), '');
  } else if (e.kind === 'error') {
    upsertStep(`n${e.id}`, 'error', e.summary.slice(0, 160), e.summary.length > 160 ? e.summary : '');
  }
}

// ---------------- composer ----------------

const input = $('#input');
function updateSend() { $('#send').disabled = !input.value.trim() || !connected(); }
function autosize() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; }
input.addEventListener('input', () => { autosize(); updateSend(); });
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !connected()) return;
  input.value = '';
  autosize();
  updateSend();
  send(text);
});

async function send(text) {
  if (!connected()) { toast('Not connected to Notch'); return; }
  addYou(text);
  setThinking(true);
  const ans = await notch.ask(text);
  setThinking(false);
  addNotch(ans.error || ans.text || '(no answer)', { err: !!ans.error });
}

// ---------------- talking (microphone) ----------------

let rec = null;
$('#mic').addEventListener('click', () => (rec ? stopRec() : startRec()));

async function startRec() {
  if (!connected()) { toast('Not connected to Notch'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const ctx = new AudioContext({ sampleRate: 16000 });
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    const live = ctx.sampleRate === 16000 && notch.voiceStart ? `m${Date.now()}` : null;   // streamed while you talk
    if (live) notch.voiceStart(live);
    proc.onaudioprocess = (ev) => {
      const d = new Float32Array(ev.inputBuffer.getChannelData(0));
      chunks.push(d);
      if (live) notch.voiceChunk(live, pcm16b64(d));
    };
    src.connect(proc);
    proc.connect(ctx.destination);
    rec = { stream, ctx, proc, chunks, live, at: Date.now(), timer: setTimeout(() => stopRec(), 30000) };
    $('#mic').classList.add('rec');
    $('#foot').textContent = 'Listening… click the mic again to send';
  } catch (e) {
    toast('Microphone not available');
    rec = null;
  }
}

// 256 ms of the mic as 16-bit PCM, base64: streamed to the server while you talk (voice_chunk) so the words are
// ready the moment you click the mic again
function pcm16b64(f32) {
  const b = new Uint8Array(f32.length * 2);
  const v = new DataView(b.buffer);
  for (let i = 0; i < f32.length; i++) v.setInt16(i * 2, Math.max(-1, Math.min(1, f32[i])) * 0x7fff, true);
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(bin);
}

function wav(float32, rate) {
  const buf = new ArrayBuffer(44 + float32.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + float32.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data');
  v.setUint32(40, float32.length * 2, true);
  for (let i = 0; i < float32.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, float32[i])) * 0x7fff, true);
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function stopRec() {
  const r = rec;
  if (!r) return;
  rec = null;
  clearTimeout(r.timer);
  r.proc.disconnect();
  r.stream.getTracks().forEach((t) => t.stop());
  const rate = r.ctx.sampleRate;
  await r.ctx.close();
  $('#mic').classList.remove('rec');
  $('#foot').textContent = '';
  const total = r.chunks.reduce((n, c) => n + c.length, 0);
  if (total < rate * 0.5) { if (r.live) notch.voiceCancel(r.live); toast('Too short'); return; }
  const all = new Float32Array(total);
  let o = 0;
  for (const c of r.chunks) { all.set(c, o); o += c.length; }
  setThinking(true);
  const ans = r.live ? await notch.voiceEnd(r.live, wav(all, rate)) : await notch.askAudio(wav(all, rate));
  setThinking(false);
  addNotch(ans.error || ans.text || '(no answer)', { err: !!ans.error });
}

// ---------------- approvals ----------------

function renderApprovals(list) {
  $('#approvals').innerHTML = list.map((a) => `
    <div class="approval" data-id="${a.id}">
      <div class="what"><small>Notch wants to</small><b>${esc(a.summary)}</b></div>
      <button class="btn quiet" data-no>Not now</button>
      <button class="btn primary" data-yes>Allow</button>
      <div class="bar-t" data-expires="${a.expires}"></div>
    </div>`).join('');
  $$('.approval').forEach((el) => {
    $('[data-yes]', el).onclick = () => notch.answer(el.dataset.id, true);
    $('[data-no]', el).onclick = () => notch.answer(el.dataset.id, false);
  });
  tickBars();
}
function tickBars() {
  $$('.approval .bar-t').forEach((b) => { b.style.width = `${Math.max(0, (Number(b.dataset.expires) - Date.now()) / 600)}%`; });
}
setInterval(tickBars, 1000);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
});

// ---------------- the robot's volume ----------------

function drawVolume() {
  const box = $('#volCtl');
  if (!box) return;
  const v = S.volume;
  if (!v || !connected()) { box.innerHTML = '<span class="sub">Not connected</span>'; return; }
  box.innerHTML = `<button class="icon small" data-vstep="-1" title="Quieter" aria-label="Quieter"><svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
    <div class="vbar">${Array.from({ length: v.levels }, (_, i) => `<i class="${i < v.level ? 'on' : ''}" data-vlevel="${i + 1}" title="${i + 1} of ${v.levels}"></i>`).join('')}</div>
    <button class="icon small" data-vstep="1" title="Louder" aria-label="Louder"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg></button>
    <b class="vnum">${v.level}</b>`;
  box.querySelectorAll('[data-vstep]').forEach((b) => { b.onclick = () => notch.setVolume({ step: Number(b.dataset.vstep) }); });
  box.querySelectorAll('[data-vlevel]').forEach((b) => { b.onclick = () => notch.setVolume({ level: Number(b.dataset.vlevel) }); });
}

// ---------------- the connection (Settings > Phone & pairing) ----------------
// Once this computer is connected, pairing is done: it just says where it's connected. The address / code form is
// only for the first time, or moving to another server ("Connect to a different server…").
let showConnect = false;
let showAddr = false;          // the server address box in the connect form (hidden: the code is all you need)
const LOCAL_SERVER = 'http://localhost:8765';
const hostOf = (u) => String(u || '').replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
function connectGroup() {
  const st = S.status || {};
  const connected = st.state === 'connected';
  const url = S.settings.serverUrl || LOCAL_SERVER;
  // where a code is redeemed: the server it's on now, or (a fresh computer) Notch's own address
  const pairAt = !connected && url.replace(/\/+$/, '') === LOCAL_SERVER ? (S.defaultServer || url) : url;
  const status = connected ? 'Connected' : (st.error || st.state || 'Not connected');
  const nameRows = [
    row('This computer\'s name', 'How Notch and your other devices see it.', txt('label')),
  ];
  const form = [
    `<div class="row stack"><div>Pairing code<div class="sub">Say <b>"Hey Notch, pair a new device"</b> and your robot reads you a 6-digit code. Or in the Notch app on your phone: Settings › <b>Add a computer</b>.</div></div>
      <div style="display:flex;gap:8px"><input type="text" id="rCode" placeholder="6-digit code" inputmode="numeric" autocomplete="one-time-code" maxlength="9" style="width:170px;letter-spacing:.12em"><button class="btn primary" id="rGo">Connect</button></div>
      <div class="sub" id="rAddrLine"${showAddr ? ' hidden' : ''}>Server: ${esc(hostOf(pairAt))} · <button class="link" id="rAddrShow">Change</button></div>
      <div id="rAddrBox"${showAddr ? '' : ' hidden'}><input type="text" id="rAddr" class="wide" placeholder="${esc(S.defaultServer || 'https://notch.example.com')}" value="${esc(pairAt)}">
        <div class="sub" style="margin-top:6px">Only for a server of your own: http://&lt;its home IP&gt;:8765 at home, or its website.</div></div></div>`,
  ];
  const advanced = [
    row('Tool prefix', `Notch sees tools as <code>${esc(S.settings.device || 'desktop')}__open_app</code>.`, txt('device', 'desktop')),
    row('Shared token', 'Only if the server uses DESKTOP_TOKEN. Pairing fills this in by itself.', txt('token', '', 'password')),
  ];
  if (connected && !showConnect) {
    return group('Connected to Notch', [
      row('Server', `<code>${esc(url)}</code><br>Paired: nothing more to do. Add a phone or another computer with the button above.`,
        '<button class="btn" id="sReconnect">Reconnect</button>'),
      ...nameRows,
      row('Moving to another server?', 'Only if your Notch server moved (a new address or your website).', '<button class="btn" id="sChange">Connect to a different server…</button>'),
    ]);
  }
  return group(connected ? 'Connect to a different server' : 'Connect this computer to Notch', [
    ...(neverPaired() ? [] : [row('Connection', esc(status), `${connected ? '<button class="btn" id="sChangeDone">Cancel</button> ' : ''}<button class="btn" id="sReconnect">Try again</button>`)]),
    ...form,
    ...nameRows,
  ]) + `<details class="adv"><summary>Advanced</summary>${group('', advanced)}</details>`;
}

// ---------------- pairing ----------------

let pairPoll = null;
async function openPairing() {
  showModal('<p class="hint">Making a code…</p>');
  const r = await notch.pairCode();
  if (r.error) { showModal(`<h2>Couldn't make a code</h2><p>${esc(r.error)}</p><div class="actions"><button class="btn" data-x>Close</button></div>`); return; }
  const before = new Set(((await notch.devices()).devices || []).map((d) => d.id));
  const shown = /^\d{6}$/.test(r.code) ? `${r.code.slice(0, 3)} ${r.code.slice(3)}` : r.code;
  showModal(`<h2>Add a phone or computer</h2>
    <p><b>Phone:</b> open the Notch app and tap <b>Scan code</b>.<br><b>Computer:</b> open Notch Desktop and type the code.</p>
    ${r.qr ? `<img class="qr" src="${r.qr}" alt="Pairing code">` : ''}
    <div class="code">${esc(shown)}</div>
    <div class="hint">Works once, for 10 minutes.</div>
    <div class="actions"><button class="btn" data-x>Done</button></div>`);
  clearInterval(pairPoll);
  pairPoll = setInterval(async () => {
    if ($('#modal').hidden) { clearInterval(pairPoll); return; }
    const now = (await notch.devices()).devices || [];
    const added = now.find((d) => !before.has(d.id));
    if (added) {
      clearInterval(pairPoll);
      showModal(`<span class="mark lg"><i></i><i></i></span><h2 style="margin-top:16px">Paired</h2><p>${esc(added.name)} can talk to Notch now.</p><div class="actions"><button class="btn primary" data-x>Done</button></div>`);
      if (view === 'settings') renderSettings();
    }
  }, 2500);
}
function showModal(html) {
  $('#modalCard').innerHTML = html;
  $('#modal').hidden = false;
  $$('[data-x]', $('#modalCard')).forEach((b) => { b.onclick = closeModal; });
  bindEyes($('#modalCard'));
}

// a password box with a show / hide button: pwField(id, attrs) ... then bindEyes(container)
const EYE_SVG = '<svg viewBox="0 0 24 24"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.1 3.9M6.6 6.6C3.9 8.4 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const pwField = (id, attrs) => `<div class="pwrap"><input id="${id}" type="password" ${attrs}><button type="button" class="peye" data-peye="${id}" title="Show password" aria-label="Show password">${EYE_SVG}</button></div>`;
function bindEyes(root) {
  $$('[data-peye]', root).forEach((b) => {
    b.onclick = () => {
      const inp = document.getElementById(b.dataset.peye);
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      b.innerHTML = show ? EYE_OFF_SVG : EYE_SVG;
      b.title = show ? 'Hide password' : 'Show password';
      b.setAttribute('aria-label', b.title);
      inp.focus();
    };
  });
}
function closeModal() { $('#modal').hidden = true; clearInterval(pairPoll); $('#modalCard').classList.remove('wide'); stopSample(); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ---------------- settings ----------------

const SECTIONS = [
  ['general', 'General'], ['alerts', 'Alerts & quiet hours'], ['whatsapp', 'WhatsApp'], ['pairing', 'Account & devices'], ['abilities', 'What Notch can do'], ['brain', 'Second brain'],
  ['snippets', 'Snippets & clipboard'], ['localapps', 'Local apps'],
  ['files', 'Files & images'], ['permissions', 'Permissions'], ['about', 'About'],
];
let section = 'general';
let waState = null;                // WhatsApp on this computer (tools/whatsapp.js), for its Settings page

const row = (title, sub, control = '', cls = '') => `<div class="row ${cls}"><div class="grow"><div>${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${control}</div>`;
const sw = (key) => `<label class="switch"><input type="checkbox" data-key="${key}"><span></span></label>`;
const txt = (key, ph = '', type = 'text', cls = '') => `<input type="${type}" data-key="${key}" placeholder="${esc(ph)}" class="${cls}">`;
const sel = (key, opts) => `<select data-key="${key}">${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`;
const seg = (key, opts) => `<div class="seg" data-seg="${key}">${opts.map(([v, l]) => `<button data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`;
const group = (title, rows) => `${title ? `<div class="group-title">${title}</div>` : ''}<div class="group">${rows.join('')}</div>`;
const found = (p, missing) => (p ? `<span class="sub ok">Found</span>` : `<span class="sub">${esc(missing)}</span>`);

// ---------------- Notch's voice (Fish Audio), server: fish_voices.py ----------------
let voiceNow = { id: '', title: '', loaded: false };
const VP = { query: '', gender: '', page: 1, items: [], mine: [], more: false, busy: false, audio: null, playing: '' };

async function loadVoiceNow() {
  voiceNow.loaded = true;
  const r = await notch.server({ type: 'voices' });
  if (r && r.current) { voiceNow = { ...r.current, loaded: true }; if ($('#voiceNow')) $('#voiceNow').textContent = voiceNow.title ? `${voiceNow.title} · Fish Audio` : 'Fish Audio voices'; }
}

function stopSample() {
  if (VP.audio) { VP.audio.pause(); URL.revokeObjectURL(VP.audio.src); }
  VP.audio = null; VP.playing = '';
  $$('[data-vplay]').forEach((b) => { b.textContent = '▶'; b.title = 'Play a sample'; });
}

async function playSample(id, btn) {
  if (VP.playing === id) { stopSample(); return; }
  stopSample();
  VP.playing = id;
  btn.textContent = '…';
  const r = await notch.server({ type: 'voice_sample', id });
  if (VP.playing !== id) return;                     // another one was pressed meanwhile
  if (!r || r.error || !r.data) { stopSample(); toast((r && r.error) || 'Couldn\'t play that sample.'); return; }
  const bytes = Uint8Array.from(atob(r.data), (ch) => ch.charCodeAt(0));
  VP.audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: r.mime || 'audio/mpeg' })));
  VP.audio.onended = stopSample;
  btn.textContent = '■'; btn.title = 'Stop';
  VP.audio.play().catch(() => stopSample());
}

function voiceItem(v) {
  const cur = v.id === voiceNow.id;
  const bits = [v.gender, ...v.tags.filter((t) => t !== v.gender).slice(0, 3)].filter(Boolean).map(esc).join(' · ');
  return `<div class="vpitem ${cur ? 'cur' : ''}"><button class="btn small vpplay" data-vplay="${esc(v.id)}" title="Play a sample" ${v.has_sample ? '' : 'disabled'}>▶</button>
    <div class="grow"><div class="vptitle">${esc(v.title)}</div><div class="sub">${bits || (v.mine ? 'your voice' : '&nbsp;')}</div></div>
    ${cur ? '<span class="pill ok">In use</span>' : `<button class="btn small primary" data-vuse="${esc(v.id)}">Use</button>`}</div>`;
}

function drawVoices() {
  const box = $('#vpList');
  if (!box) return;
  const mine = VP.mine.length ? `<div class="vphead">Your voices</div>${VP.mine.map(voiceItem).join('')}<div class="vphead">Fish Audio library</div>` : '';
  box.innerHTML = (mine + VP.items.map(voiceItem).join('')) || `<p class="hint">${VP.busy ? 'Loading voices…' : 'No voices found.'}</p>`;
  if (VP.more) box.insertAdjacentHTML('beforeend', '<div class="vpmore"><button class="btn" id="vpMore">Show more</button></div>');
  $$('[data-vplay]', box).forEach((b) => { b.onclick = () => playSample(b.dataset.vplay, b); });
  $$('[data-vuse]', box).forEach((b) => { b.onclick = () => useVoice(b.dataset.vuse, b); });
  if ($('#vpMore')) $('#vpMore').onclick = () => loadVoices(VP.page + 1);
}

async function loadVoices(page = 1) {
  VP.busy = true;
  if (page === 1) { VP.items = []; VP.mine = []; drawVoices(); }
  const want = { query: VP.query, gender: VP.gender };
  const r = await notch.server({ type: 'voices', query: VP.query, gender: VP.gender, page });
  if (want.query !== VP.query || want.gender !== VP.gender) return;      // typed on meanwhile: that search wins
  VP.busy = false;
  if (!r || r.error) { $('#vpList').innerHTML = `<p class="hint">${esc((r && r.error) || 'Couldn\'t load voices.')}</p>`; return; }
  if (r.current) voiceNow = { ...r.current, loaded: true };
  VP.page = page; VP.more = !!r.has_more;
  VP.items = page === 1 ? r.items : [...VP.items, ...r.items.filter((x) => !VP.items.some((y) => y.id === x.id))];
  if (page === 1) VP.mine = r.mine || [];
  drawVoices();
}

async function useVoice(id, btn) {
  btn.disabled = true; btn.textContent = '…';
  const r = await notch.server({ type: 'voice_set', id });
  if (!r || r.error) { toast((r && r.error) || 'Couldn\'t change the voice.'); btn.disabled = false; btn.textContent = 'Use'; return; }
  voiceNow = { ...r.current, loaded: true };
  toast(`Notch's voice is now ${voiceNow.title}`);
  if ($('#voiceNow')) $('#voiceNow').textContent = `${voiceNow.title} · Fish Audio`;
  drawVoices();
}

function openVoicePicker() {
  showModal(`<h2>Notch's voice</h2><p>Voices from Fish Audio, most popular first. ▶ plays a sample, Use makes it Notch's voice.</p>
    <div class="vpbar"><input type="search" id="vpQuery" placeholder="Search voices, e.g. narrator, calm, British" autocomplete="off" value="${esc(VP.query)}">
    <div class="seg" id="vpGender">${[['', 'All'], ['female', 'Female'], ['male', 'Male']].map(([v, l]) => `<button data-v="${v}" class="${VP.gender === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="vplist" id="vpList"></div>
    <div class="actions"><button class="btn" data-x>Done</button></div>`);
  $('#modalCard').classList.add('wide');
  let t = null;
  $('#vpQuery').oninput = () => { clearTimeout(t); t = setTimeout(() => { VP.query = $('#vpQuery').value.trim(); loadVoices(1); }, 400); };
  $$('#vpGender button').forEach((b) => { b.onclick = () => { VP.gender = b.dataset.v; $$('#vpGender button').forEach((x) => x.classList.toggle('on', x === b)); loadVoices(1); }; });
  loadVoices(1);
}

function robotRows() {
  const st = S.status;
  const r = st.robot || {};
  const online = connected() && st.deviceOnline;
  const up = r.uptime ? (r.uptime > 86400 ? `${Math.floor(r.uptime / 86400)} d` : r.uptime > 3600 ? `${Math.floor(r.uptime / 3600)} h` : `${Math.max(1, Math.floor(r.uptime / 60))} min`) : '';
  return [
    row('Voice', `<span id="voiceNow">${esc(voiceNow.title ? `${voiceNow.title} · Fish Audio` : 'Fish Audio voices')}</span>`,
      `<button class="btn" id="sVoice" ${connected() ? '' : 'disabled'}>Change</button>`),
    row('Volume', 'The robot\'s voice, chime and alarm. Also on the website, the phone, and by voice ("louder").', '<div id="volCtl" class="volctl"></div>'),
    row('Microphone', r.muted ? 'Off: the robot isn\'t listening at all, not even for “Hey Notch”. Its button turns it back on.' : 'On: listening for “Hey Notch”.',
      `<label class="switch"><input type="checkbox" id="sMic" ${r.muted ? '' : 'checked'} ${connected() ? '' : 'disabled'}><span></span></label>`),
    row('Status', online ? [r.rssi != null ? `Wi-Fi ${wifiWord(r.rssi)} (${r.rssi} dBm)` : '', r.fw ? `firmware ${esc(r.fw)}` : 'firmware too old to say', up ? `on for ${up}` : '', r.ip ? esc(r.ip) : ''].filter(Boolean).join(' · ') : 'Offline',
      `<button class="btn" id="sRestart" ${online ? '' : 'disabled'}>Restart</button>`),
  ];
}

const RENDER = {
  general: () => (S.web ? `<h1>General</h1><p class="lead">How Notch looks here.</p>${group('', [
    row('Appearance', '', seg('theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']])),
    row('Notch says typed answers out loud', 'On the robot, when it\'s online.', sw('speakTyped')),
  ])}${group('Robot', robotRows())}` : `<h1>General</h1><p class="lead">How Notch looks and starts.</p>${group('', [
    row('Appearance', '', seg('theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']])),
    row('Start when I log in', 'Opens quietly in the menu bar.', sw('openAtLogin')),
    row('Notch says typed answers out loud', 'On the robot, when it\'s online.', sw('speakTyped')),
    row('Pause', 'Notch can\'t use this computer while paused.', sw('paused')),
  ])}${group('Robot', robotRows())}${group('Notch on screen', [
    row('Show Notch on screen', 'Captions for computer jobs, drop zones, approvals and results, in the notch.', sw('pill.enabled')),
    row('Position', 'Top centre (over the MacBook notch), or the right edge so it doesn\'t cover browser tabs.', sel('pill.position', [['top', 'Top'], ['right', 'Right side']])),
    row('Eyes beside the notch', 'When nothing is going on. Click them to type or talk.', sw('pill.idleEyes')),
    row('Captions', 'When to show what you said and what Notch replied.', sel('pill.captions', [['computer', 'Computer tasks only'], ['always', 'Always'], ['never', 'Never']])),
    row('Quiet during Zoom calls', 'No captions while Zoom is in a meeting or sharing your screen.', sw('pill.quietInMeetings')),
    row('Shortcut', `Opens Notch to type or talk${S.pillShortcut ? ` (now ${esc(S.pillShortcut)})` : ' (not set: that key is taken)'}. Empty = ${S.platform === 'darwin' ? 'Alt+Z (Option+Z)' : 'Control+Alt+Space'}.`,
      txt('pill.shortcut', S.platform === 'darwin' ? 'Alt+Z' : 'Control+Alt+Space')),
    row('Snip and ask', `Drag a box around anything on screen, then ask about it${S.snipShortcut ? ` (now ${esc(S.snipShortcut)})` : ' (not set: that key is taken)'}. Empty = ${S.platform === 'darwin' ? 'Alt+Shift+Z (Option+Shift+Z)' : 'Control+Alt+Shift+Space'}.`,
      txt('pill.snipShortcut', S.platform === 'darwin' ? 'Alt+Shift+Z' : 'Control+Alt+Shift+Space')),
  ])}`),
  whatsapp: () => {
    const w = waState || {};
    const state = !w.available ? 'Not available in this copy of Notch Desktop.'
      : !w.enabled ? 'Off on this computer.'
        : w.connected ? `Linked${w.name ? ` as ${esc(w.name)}` : ''}${w.jid ? ` (+${esc(String(w.jid).split('@')[0])})` : ''}. Notch can read and send messages; sends always ask you first.`
          : w.qr ? 'Waiting for you to scan the code below.' : w.qrExpired ? 'The code expired.' : w.linked ? (w.error ? esc(w.error) : 'Linked, connecting…')
            : w.running ? 'Not linked.' : (w.error ? esc(w.error) : 'Starting…');
    return `<h1>WhatsApp</h1><p class="lead">Your WhatsApp runs here, on this computer, as a linked device (like WhatsApp Web). Messages show up as alerts on your phone and computers, Notch can find people and read chats, and anything it sends asks you first. Keep Notch Desktop running (it lives in the menu bar). Use one computer for WhatsApp.</p>
    ${group('', [
      row('Use WhatsApp on this computer', state, `<label class="switch"><input type="checkbox" id="waOn" ${w.enabled ? 'checked' : ''} ${w.available === false ? 'disabled' : ''}><span></span></label>`),
      ...(w.enabled && w.qr ? [`<div class="row stack wa-qr"><div>Link your phone<div class="sub">On your phone: WhatsApp › Settings › Linked devices › Link a device, then scan this.</div></div>${w.qrImage ? `<img class="qr" src="${w.qrImage}" alt="WhatsApp link code">` : ''}</div>`] : []),
      ...(w.enabled && w.running && !w.linked && !w.qr ? [row('Link your phone', 'Shows a code to scan in WhatsApp › Linked devices.', '<button class="btn primary" id="waLink">Show a code</button>')] : []),
      ...(w.enabled && w.linked ? [row('Unlink', 'Removes this computer from your WhatsApp linked devices.', '<button class="btn danger" id="waOut">Unlink</button>')] : []),
      ...(w.enabled && !w.linked ? [row('Already linked on the old Notch server?', 'Bring that link over instead of scanning again: choose the old bridge folder (…/whatsapp-bridge/store). Stop the old one first.', '<button class="btn" id="waImport">Choose folder…</button>')] : []),
    ])}`;
  },
  alerts: () => {
    const q = S.status.quiet || { until: 0, prefs: {} };
    const p = q.prefs || {};
    const on = quietOn();
    const pref = (k, title, sub) => row(title, sub, `<label class="switch"><input type="checkbox" data-pref="${k}" ${p[k] !== 'off' ? 'checked' : ''}><span></span></label>`);
    return `<h1>Alerts &amp; quiet hours</h1><p class="lead">What shows up on Home and your phone, and when the robot keeps quiet.</p>
    ${group('Quiet hours', [row(on ? `Quiet until ${esc(when(q.until * 1000))}` : 'Off', 'The robot says nothing on its own. Timers, reminders and printer problems still get through; everything else waits in Alerts.',
      on ? '<button class="btn" data-quiet="0">Turn off</button>' : '<button class="btn" data-quiet="1h">For an hour</button><button class="btn" data-quiet="am">Until morning</button>')])}
    ${notifyRulesGroup()}
    ${group('Show alerts for', [
      pref('approval', 'Approvals', 'When Notch needs your OK on a computer.'),
      pref('job', 'Finished jobs', 'Claude Code / Codex jobs, meeting notes.'),
      pref('reminder', 'Reminders', 'When a reminder or timer goes off.'),
      pref('whatsapp', 'WhatsApp', 'Direct messages and the chats Notch watches.'),
      pref('failed', 'Things that failed', 'A tool that didn\'t work, so you can try again.'),
      row('Print farm', '', `<div class="seg" data-pseg>${[['all', 'Everything'], ['errors', 'Problems only'], ['off', 'Nothing']].map(([v, l]) => `<button data-v="${v}" class="${(p.printer || 'all') === v ? 'on' : ''}">${l}</button>`).join('')}</div>`),
    ])}`;
  },
  pairing: () => (connected() ? `<h1>Account &amp; devices</h1><p class="lead">Your Notch account, and the phones, computers and robot in it.</p>
    ${group('Account', [row(S.settings.account ? `Signed in as <b>${esc(S.settings.account.email)}</b>` : 'Connected without an account',
      S.settings.account ? `This ${S.web ? 'browser' : 'computer'} is one of your account's devices.` : (S.settings.token ? 'Paired with a code.' : 'The server\'s own computer, before accounts.'),
      '<button class="btn" id="sSignOut">Sign out</button>')])}
    ${group('', [row('Add a device', 'Shows a code for a new phone or computer. Your robot can also give you one: "Hey Notch, pair a new device".', '<button class="btn primary" id="sPair">Add a device</button>'),
      row('Set up a new Notch', 'Finds a robot nearby over Bluetooth, gives it your Wi-Fi and adds it to your account. No code.', '<button class="btn" id="sBle">Set up</button>')])}
    <div class="group-title">Your Notch</div><div class="group" id="sRobots"><div class="row"><div class="grow sub">Loading…</div></div></div>
    <div class="group-title">Paired devices</div><div class="group" id="sDevices"><div class="row"><div class="grow sub">Loading…</div></div></div>
    ${S.web ? '' : connectGroup()}` : `<h1>Account &amp; devices</h1><p class="lead">Sign in to your Notch account. This computer joins it, and Notch can use it.</p>
    <div id="sSignBox">${signInForm('s')}</div>
    <details class="adv"><summary>Use a pairing code instead</summary>${connectGroup()}</details>`),
  abilities: () => {
    const groups = {};
    S.catalog.forEach((t) => { (groups[t.category] = groups[t.category] || []).push(t); });
    return `<h1>What Notch can do</h1><p class="lead">For each action: Notch just does it, asks you first, or can't do it.</p>${Object.entries(groups).map(([cat, list]) => group(esc(cat), list.map((t) => row(esc(human(t.name)), esc(String(t.description).split(/(?<=\.)\s/)[0]),
      `<div class="seg" data-tool="${t.name}">${[['allow', 'Allow'], ['ask', 'Ask first'], ['off', 'Off']].map(([v, l]) => `<button data-v="${v}" class="${t.policy === v ? 'on' : ''}">${l}</button>`).join('')}</div>`)))).join('')}`;
  },
  brain: () => {
    const det = S.detected.brains || {};
    const how = { claude: 'Install Claude Code and sign in with your Claude plan.', codex: 'Install the Codex CLI and sign in with ChatGPT.', gemini: 'Optional: Gemini CLI with your Google account.' };
    return `<h1>Second brain</h1><p class="lead">For big jobs (research, long writing, code, changes in Fusion or KiCad) Notch hands the work to an AI that runs on this computer with your own plan: Claude Code on your Claude plan, or Codex on your ChatGPT plan. Notch tells you when it's done.</p>
    ${group('On this computer', (det.brains || []).map((b) => row(`${esc(b.label)}${b.plan ? ` <span class="sub" style="display:inline">· ${esc(String(b.plan).replace(/^his\s+/i, 'your '))}</span>` : ''}`, b.path ? esc(b.path) : esc(how[b.id] || ''), `<span class="pill ${b.path ? 'ok' : ''}">${b.id === det.chosen && b.path ? 'In use' : b.path ? 'Ready' : 'Not found'}</span>`)))}
    ${group('Settings', [
      row('Use', '', sel('secondBrain.default', [['auto', 'Best available'], ['claude', 'Claude Code'], ['codex', 'Codex (ChatGPT)'], ['gemini', 'Gemini CLI']])),
      row('Work in folder', '', txt('secondBrain.folder', '~/Documents')),
      row('Stop after (minutes)', '', txt('secondBrain.timeoutMin', '20', 'number')),
      row('Let Claude use Autodesk Fusion', 'Fusion\'s own MCP server (Preferences › General › API).', sw('secondBrain.claude.fusion')),
      row('Claude options', '', txt('secondBrain.claude.args', '--permission-mode acceptEdits')),
      row('Tools Claude may use without asking', 'e.g. <code>mcp__kicad</code>', txt('secondBrain.claude.allowedTools', '')),
      row('Job reports', '', '<button class="btn" id="sLogs">Open folder</button>'),
    ])}`;
  },
  routines: () => `<h1>Routines</h1><p class="lead">Your own workflows. Say “Hey Notch, start work” and each step runs in order.</p>
    <div id="routineList"></div><button class="btn" id="addRoutine">New routine</button>
    <p class="hint" style="margin-top:16px">One step per line: <code>app: Autodesk Fusion</code> <code>url: mail.google.com</code> <code>folder: ~/Downloads</code> <code>open: ~/Documents/plan.pdf</code> <code>shortcut: Focus</code> <code>quit: Spotify</code> <code>volume: 30</code> <code>wait: 2</code></p>`,
  snippets: () => `<h1>Snippets &amp; clipboard</h1><p class="lead">Text Notch can paste for you (“paste my address”), and what you copied recently (“what did I copy earlier?”).</p>
    ${group('', [row('Clipboard history', 'Keeps your last 50 copied texts in memory only. Passwords and keys are never kept.', sw('clipboardHistory'))])}
    <div class="group-title">Snippets</div><div id="snippetList"></div><button class="btn" id="addSnippet">New snippet</button>`,
  watch: () => `<h1>Watched folders</h1><p class="lead">Rules that run by themselves when a new file appears. Notch tells you what it did. You can also just say “whenever a new STL lands in Downloads, move it to 3D Models”.</p>
    <div class="group" id="ruleList"></div>
    <div class="group-title">New rule</div><div class="group">
      <div class="row stack"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">When a new
        <select id="wKind">${[['', 'file'], ['image', 'image'], ['pdf', 'PDF'], ['document', 'document'], ['model3d', '3D model'], ['video', 'video'], ['audio', 'audio'], ['archive', 'archive'], ['installer', 'installer']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
        appears in <button class="btn small" id="wFolderBtn">Choose folder</button><span class="sub" id="wFolder"></span></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">then
        <select id="wAction"><option value="move">move it to</option><option value="copy">copy it to</option><option value="convert">convert it to</option><option value="open">open it</option></select>
        <button class="btn small" id="wToBtn">Choose folder</button><span class="sub" id="wTo"></span><input type="text" id="wFormat" placeholder="jpg" style="width:80px;display:none"></div>
        <div style="display:flex;justify-content:space-between;align-items:center"><label class="hint"><input type="checkbox" id="wAnnounce" checked> Notch tells me</label><button class="btn primary" id="wAdd">Add rule</button></div></div></div>`,
  localapps: () => `<h1>Local apps</h1><p class="lead">Apps on this computer with their own Notch connection (MCP), like Autodesk Fusion or KiCad. Notch reaches them through this computer, so it works even when Notch runs on your website.</p>
    <div class="group" id="appList"></div>
    <div class="group-title">Add an app</div><div class="group"><div class="row stack">
      <div style="display:flex;gap:8px"><input type="text" id="aName" placeholder="Name" style="width:140px"><input type="text" id="aWhere" class="wide" placeholder="http://127.0.0.1:1234/mcp  or  node /path/to/server.js"><button class="btn" id="aAdd">Add</button></div></div></div>`,
  files: () => `<h1>Files &amp; images</h1><p class="lead">Where Notch may work, and the helpers it uses.</p>
    <div class="group-title">Folders Notch may use</div><div class="group"><div class="row stack"><div id="folderChips"></div><div><button class="btn small" id="addFolder">Add folder…</button></div><div class="hint">Finding, reading, moving and converting only happens inside these. Hidden files and app data are always left alone.</div></div></div>
    ${group('AI image upscaling', [
      row('Use', `Right now: ${esc({ realesrgan: 'Real-ESRGAN', stability: 'Stability AI', basic: 'plain resizing', missing: 'not set up' }[S.detected.upscaler] || '')}`, sel('upscaler.provider', [['auto', 'Best available'], ['realesrgan', 'Real-ESRGAN (free, offline)'], ['stability', 'Stability AI (online)'], ['basic', 'Plain resizing']])),
      row('Real-ESRGAN program', S.detected.realesrgan ? esc(S.detected.realesrgan) : 'realesrgan-ncnn-vulkan from the Real-ESRGAN releases on GitHub', '<button class="btn small" data-pick="upscaler.realesrganPath">Choose…</button>'),
      row('Stability AI key', 'Also used for background removal on Windows.', txt('upscaler.stabilityKey', 'sk-…', 'password')),
    ])}
    ${group('Converters', [
      row('ffmpeg', S.detected.ffmpeg ? esc(S.detected.ffmpeg) : (S.platform === 'win32' ? 'winget install Gyan.FFmpeg' : 'brew install ffmpeg'), `<span class="pill ${S.detected.ffmpeg ? 'ok' : ''}">${S.detected.ffmpeg ? 'Found' : 'Not found'}</span>`),
      row('pandoc', S.detected.pandoc ? esc(S.detected.pandoc) : (S.platform === 'win32' ? 'winget install JohnMacFarlane.Pandoc' : 'brew install pandoc'), `<span class="pill ${S.detected.pandoc ? 'ok' : ''}">${S.detected.pandoc ? 'Found' : 'Not found'}</span>`),
      row('Gmail account for drafts', '', txt('gmailAccount', 'you@gmail.com')),
    ])}`,
  permissions: () => {
    const p = S.permissions;
    const state = (v) => (v === true || v === 'granted' ? '<span class="pill ok">Allowed</span>' : '<span class="pill bad">Not allowed</span>');
    const ok = (v) => v === true || v === 'granted';
    return `<h1>Permissions</h1><p class="lead">macOS asks before Notch can do these. Allow them once.</p>${group('', [
      row('Typing for you', 'Paste into Gmail and other apps, read your selection, arrange windows.', `${state(p.accessibility)}${ok(p.accessibility) ? '' : ' <button class="btn small" data-perm="accessibility">Open</button>'}`),
      row('Seeing your screen', '“What\'s on my screen?”', `${state(p.screen)}${ok(p.screen) ? '' : ' <button class="btn small" data-perm="screen">Open</button>'}`),
      row('Microphone', 'Talk to Notch from this computer.', `${state(p.microphone)}${ok(p.microphone) ? '' : ' <button class="btn small" data-perm="microphone">Allow</button>'}`),
    ])}`;
  },
  about: () => `<h1>About</h1><p class="lead">Notch Desktop ${esc(S.version)}</p>${group('', [
    row('Undo the last file change', S.undo ? esc(S.undo) : 'Nothing to undo.', `<button class="btn" id="sUndo" ${S.undo ? '' : 'disabled'}>Undo</button>`),
    row('Second brain job reports', '', '<button class="btn" id="sLogs">Open folder</button>'),
  ])}`,
};

function openSettings(which) {
  if (which) section = which;
  show('settings');
}

// Settings and Automations share the row/group helpers and the bind* functions; re-render whichever is showing
// ---------------- notifications: how each source tells him (server: notify_rules.py) ----------------

const NR = { sources: null, tried: false, loading: false };
const POPUPS = [['all', 'All devices'], ['active', 'Where I am'], ['off', 'Off']];
async function loadNotifyRules() {
  if (NR.loading || !connected()) return;
  NR.loading = true;
  const r = await notch.server({ type: 'notify_rules' });
  NR.loading = false;
  NR.tried = true;
  NR.sources = r && Array.isArray(r.sources) ? r.sources : null;     // an older server doesn't answer: no section
  if (view === 'settings' && section === 'alerts') renderSettings();
}
function notifyRulesGroup() {
  if (!NR.tried) { setTimeout(loadNotifyRules, 0); return ''; }
  if (!NR.sources) return '';
  const rows = NR.sources.map((s) => row(esc(s.label), esc(s.sub || ''), `<div class="ntfctl">
      <label class="ntfsay" title="Notch says it out loud"><span class="sub">Say it</span><label class="switch"><input type="checkbox" data-nsay="${esc(s.key)}" ${s.speak ? 'checked' : ''} aria-label="${esc(s.label)}: Notch says it"><span></span></label></label>
      <div class="seg" data-npop="${esc(s.key)}">${POPUPS.map(([v, l]) => `<button data-v="${v}" class="${s.popup === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>`));
  if (S.web && 'Notification' in window) {
    const p = Notification.permission;
    rows.push(row('Pop-ups in this browser', p === 'granted' ? 'On: they show when this tab isn\'t in front.' : p === 'denied' ? 'Blocked in the browser\'s site settings.' : 'Allow them so notifications show when this tab isn\'t in front.',
      p === 'default' ? '<button class="btn" id="nAllow">Allow</button>' : ''));
  }
  return group('How Notch tells you', rows) + '<p class="sub gfoot">Say it: the robot says it out loud. Pop-up: on all your devices, or only where you are (the computer you\'re using, or the phone or browser with Notch open). Everything also lands in Alerts.</p>';
}
function bindNotifyRules(root) {
  $$('[data-nsay]', root).forEach((c) => { c.onchange = () => setNotifyRule(c.dataset.nsay, { speak: c.checked }); });
  $$('[data-npop] button', root).forEach((b) => { b.onclick = () => setNotifyRule(b.parentElement.dataset.npop, { popup: b.dataset.v }); });
  const allow = $('#nAllow', root);
  if (allow) allow.onclick = async () => { await Notification.requestPermission(); renderSettings(); };
}
async function setNotifyRule(key, patch) {
  const r = await notch.server({ type: 'notify_rule_set', key, ...patch });
  if (r && r.error) { toast(r.error); return; }
  if (r && Array.isArray(r.sources)) NR.sources = r.sources;
  toast('Saved');
  renderSettings();
}
function showPopup(p) {
  if (!p) return;
  const line = `${p.app || 'Notch'}: ${p.title || ''}${p.text ? ` — ${p.text}` : ''}`;
  if (S.web && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(p.app || 'Notch', { body: [p.title, p.text].filter(Boolean).join(' — ').slice(0, 300) });
    n.onclick = () => { window.focus(); show('home'); n.close(); };
    return;
  }
  toast(line.slice(0, 160), 6000);
}

function renderSettings() {
  if (view === 'auto') { renderAutomations(); return; }
  if ($('#settings').hidden) return;
  const WEB_SECTIONS = ['general', 'alerts', 'pairing', 'about'];      // Notch on the web: nothing that needs a computer
  const list = SECTIONS.filter(([k]) => (S.web ? WEB_SECTIONS.includes(k) : (k !== 'permissions' || S.platform === 'darwin')));
  $('#snav').innerHTML = list.map(([k, l]) => `<button class="s ${k === section ? 'on' : ''}" data-s="${k}">${l}</button>`).join('');
  $$('#snav [data-s]').forEach((b) => { b.onclick = () => { section = b.dataset.s; renderSettings(); $('.scontent').scrollTop = 0; }; });
  const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
  $('#scontent').innerHTML = RENDER[section]();
  bindSettings();
  drawVolume();
  if ($('#sVoice')) { $('#sVoice').onclick = openVoicePicker; if (!voiceNow.loaded && connected()) loadVoiceNow(); }
  if (keep) { const el = $(`#scontent [data-key="${keep}"]`); if (el) el.focus(); }
}

async function save(patch, msg = 'Saved') {
  S = await notch.setSettings(patch);
  applyTheme();
  renderStatus();
  toast(msg);
}

function bindSettings() {
  const root = $('#scontent');
  $$('[data-key]', root).forEach((el) => {
    const v = get(S.settings, el.dataset.key);
    if (el.type === 'checkbox') el.checked = el.dataset.key === 'secondBrain.claude.fusion' ? v !== false : !!v;
    else el.value = v ?? '';
    el.addEventListener('change', () => {
      let val = el.type === 'checkbox' ? el.checked : el.value.trim();
      if (el.type === 'number') val = Number(val) || 0;
      save({ [el.dataset.key]: val });
    });
  });
  $$('[data-seg]', root).forEach((box) => {
    const cur = get(S.settings, box.dataset.seg) || 'system';
    $$('button', box).forEach((b) => {
      b.classList.toggle('on', b.dataset.v === cur);
      b.onclick = async () => { await save({ [box.dataset.seg]: b.dataset.v }); renderSettings(); };
    });
  });
  $$('[data-tool]', root).forEach((box) => {
    $$('button', box).forEach((b) => {
      b.onclick = async () => {
        await save({ tools: { ...(S.settings.tools || {}), [box.dataset.tool]: b.dataset.v } }, `${human(box.dataset.tool)}: ${b.textContent}`);
        renderSettings();
      };
    });
  });
  $$('[data-pick]', root).forEach((b) => {
    b.onclick = async () => { const f = await notch.pickFile(); if (f) { await save({ [b.dataset.pick]: f }); renderSettings(); } };
  });
  $$('[data-perm]', root).forEach((b) => { b.onclick = async () => { S = await notch.openPermission(b.dataset.perm); }; });
  const on = (id, fn) => { const el = $(`#${id}`, root); if (el) el.onclick = fn; };
  on('sPair', openPairing);
  on('sBle', () => bleLook(true));
  on('sSignOut', confirmSignOut);
  const sbox = $('#sSignBox', root);
  if (sbox) bindSignIn(sbox, 's', () => { sbox.innerHTML = signInForm('s'); bindSignIn(sbox, 's', () => renderSettings()); });
  on('sReconnect', async () => { S = await notch.reconnect(); renderStatus(); });
  on('sChange', () => { showConnect = true; renderSettings(); });
  on('sChangeDone', () => { showConnect = false; renderSettings(); });
  on('sLogs', () => notch.openLogs());
  on('sUndo', async () => { toast(await notch.undo()); });
  on('rAddrShow', () => { showAddr = true; $('#rAddrLine', root).hidden = true; $('#rAddrBox', root).hidden = false; $('#rAddr', root).focus(); });
  const code = $('#rCode', root);
  if (code) code.onkeydown = (e) => { if (e.key === 'Enter') $('#rGo', root).click(); };
  on('rGo', async () => {
    const r = await notch.redeem($('#rAddr', root).value, $('#rCode', root).value);
    toast(r.error || 'Connected');
    if (!r.error) { showConnect = false; showAddr = false; S = await notch.state(); renderSettings(); }
  });
  on('sRestart', () => {
    showModal(`<h2>Restart the robot?</h2><p>It'll be back in about 20 seconds.</p><div class="actions"><button class="btn" data-x>Cancel</button><button class="btn primary" id="mRestart">Restart</button></div>`);
    $('#mRestart').onclick = async () => { closeModal(); await control({ type: 'robot', restart: true }, 'Restarting the robot'); };
  });
  bindNotifyRules(root);
  const mic = $('#sMic', root);
  if (mic) mic.onchange = () => control({ type: 'robot', mute: !mic.checked }, mic.checked ? 'Microphone on' : 'Robot muted');
  $$('[data-pref]', root).forEach((c) => { c.onchange = () => control({ type: 'alert_prefs', prefs: { [c.dataset.pref]: c.checked ? 'on' : 'off' } }, 'Saved'); });
  $$('[data-pseg] button', root).forEach((b) => {
    b.onclick = async () => { const r = await control({ type: 'alert_prefs', prefs: { printer: b.dataset.v } }, 'Saved'); if (r) { S.status.quiet = { until: r.until || 0, prefs: r.prefs || {} }; renderSettings(); } };
  });
  $$('[data-quiet]', root).forEach((b) => {
    b.onclick = async () => {
      const v = b.dataset.quiet;
      const t = new Date(); if (t.getHours() >= 5) t.setDate(t.getDate() + 1); t.setHours(8, 0, 0, 0);
      const until = v === '0' ? 0 : v === '1h' ? Date.now() / 1000 + 3600 : t.getTime() / 1000;
      const r = await control({ type: 'quiet', until }, until ? 'Quiet hours on' : 'Quiet hours off');
      if (r) { S.status.quiet = { until: r.until || 0, prefs: r.prefs || {} }; renderSettings(); }
    };
  });
  const waOn = $('#waOn', root);
  if (waOn) waOn.onchange = async () => { waState = await notch.whatsappEnable(waOn.checked); renderSettings(); };
  on('waOut', () => {
    showModal('<h2>Unlink WhatsApp?</h2><p>This computer leaves your linked devices. You can link again any time.</p><div class="actions"><button class="btn" data-x>Cancel</button><button class="btn primary" id="mWaOut">Unlink</button></div>');
    $('#mWaOut').onclick = async () => { closeModal(); waState = await notch.whatsappLogout(); renderSettings(); };
  });
  on('waLink', async () => { waState = await notch.whatsappLink(); renderSettings(); });
  on('waImport', async () => { const r = await notch.whatsappImport(); if (r && r.error) toast(r.error); else if (r && r.ok) toast('Brought over: connecting…'); });
  if (section === 'pairing' && $('#sDevices')) loadDevicesInto($('#sDevices'));
  if (section === 'pairing' && $('#sRobots')) loadRobotsInto($('#sRobots'));
  if (section === 'routines') bindRoutines();
  if (section === 'snippets') bindSnippets();
  if (section === 'watch') bindWatch();
  if (section === 'localapps') bindApps();
  if (section === 'files') bindFolders();
}

// the robots in this account, each with Unpair (takes it out of the account; it then shows a new claim code)
function drawRobots(box, list) {
  box.innerHTML = list.map((r) => row(`${esc(r.name || 'Notch')} <span class="sub" style="display:inline">· ${esc(r.serial)}</span>`,
    r.online ? 'Online' : `Offline${r.last_seen ? ` · last seen ${new Date(r.last_seen * 1000).toLocaleDateString()}` : ''}`,
    `<button class="btn danger small" data-unpair="${esc(r.serial)}">Unpair</button>`)).join('')
    || row('<span class="sub">No robot in your account yet. Use "Set up a new Notch" above, or its code below.</span>', '');
  box.insertAdjacentHTML('beforeend', row('Add with the code on its screen', 'When your Notch shows "Add me in the app" and 6 digits (a new robot, or yours after a reflash).',
    '<div class="ctl"><input type="text" id="rbCode" placeholder="6-digit code" inputmode="numeric" autocomplete="one-time-code" maxlength="9" style="width:140px;letter-spacing:.12em"><button class="btn primary" id="rbCodeGo">Add</button></div>'));
  $$('[data-unpair]', box).forEach((b) => { b.onclick = () => confirmUnpair(box, b.dataset.unpair); });
  const inp = $('#rbCode', box);
  const go = $('#rbCodeGo', box);
  const add = async () => {
    const code = inp.value.replace(/\D/g, '');
    if (code.length !== 6) { toast('Type the 6 digits on your Notch\'s screen'); inp.focus(); return; }
    go.disabled = true;
    const r = await notch.server({ type: 'robot_claim', code });
    go.disabled = false;
    if (r && r.error) { toast(r.error); return; }
    toast('Added: your Notch is connecting');
    if (r && Array.isArray(r.robots)) { home.robots = r.robots; drawRobots(box, r.robots); } else loadRobotsInto(box);
  };
  go.onclick = add;
  inp.onkeydown = (e) => { if (e.key === 'Enter') add(); };
}

async function loadRobotsInto(box) {
  const r = connected() ? await notch.server({ type: 'robots' }) : null;
  if (!r || !Array.isArray(r.robots)) { box.innerHTML = row(`<span class="sub">${esc((r && r.error) || 'Couldn\'t load your robots.')}</span>`, ''); return; }
  home.robots = r.robots;
  drawRobots(box, r.robots);
}

function confirmUnpair(box, serial) {
  showModal(`<h2>Unpair ${esc(serial)}?</h2>
    <p>This takes the robot out of your account. It stops talking to Notch and shows a new code, so it can be added to an account again (yours or someone else's).</p>
    <div class="actions"><button class="btn" data-x>Cancel</button><button class="btn danger" id="unpairGo">Unpair</button></div>`);
  $('#unpairGo').onclick = async () => {
    $('#unpairGo').disabled = true;
    const r = await notch.server({ type: 'robot_release', serial });
    closeModal();
    toast(r && r.error ? r.error : `${serial} unpaired`);
    if (r && Array.isArray(r.robots)) { home.robots = r.robots; drawRobots(box, r.robots); } else loadRobotsInto(box);
  };
}

async function loadDevicesInto(box) {
  const r = connected() ? await notch.devices() : { devices: [] };
  box.innerHTML = (r.devices || []).map((d) => row(esc(d.name), `${esc(d.kind)} · ${d.online ? 'online' : `last seen ${d.last_seen ? new Date(d.last_seen * 1000).toLocaleDateString() : '—'}`}`, `<button class="btn danger small" data-revoke="${d.id}">Unpair</button>`)).join('')
    || row('<span class="sub">No paired devices yet.</span>', '');
  $$('[data-revoke]', box).forEach((b) => { b.onclick = async () => { await notch.revoke(b.dataset.revoke); loadDevicesInto(box); }; });
}

function bindRoutines() {
  const list = S.settings.routines || [];
  $('#routineList').innerHTML = list.map((r, i) => `<div class="group" data-i="${i}"><div class="row"><input type="text" class="wide rname" value="${esc(r.name)}" style="font-weight:600;border:0;background:none;padding-left:0"><button class="btn small" data-run>Run</button><button class="btn danger small" data-del>Delete</button></div>
    <div class="row stack"><textarea spellcheck="false">${esc(r.steps)}</textarea></div></div>`).join('');
  $$('#routineList [data-i]').forEach((el) => {
    const i = Number(el.dataset.i);
    const store = () => { const routines = [...(S.settings.routines || [])]; routines[i] = { name: $('.rname', el).value.trim() || `Routine ${i + 1}`, steps: $('textarea', el).value }; save({ routines }); };
    $('.rname', el).onchange = store;
    $('textarea', el).onchange = store;
    $('[data-run]', el).onclick = async () => { toast('Running…'); await notch.runRoutine(S.settings.routines[i].name); toast('Done'); };
    $('[data-del]', el).onclick = async () => { await save({ routines: (S.settings.routines || []).filter((_, j) => j !== i) }, 'Deleted'); renderSettings(); };
  });
  $('#addRoutine').onclick = async () => { await save({ routines: [...(S.settings.routines || []), { name: 'New routine', steps: 'app: \nurl: ' }] }, 'Added'); renderSettings(); };
}

function bindSnippets() {
  const list = S.settings.snippets || [];
  $('#snippetList').innerHTML = list.map((s, i) => `<div class="group" data-i="${i}"><div class="row"><input type="text" class="wide sname" value="${esc(s.name)}" placeholder="Name, e.g. my address" style="font-weight:600;border:0;background:none;padding-left:0"><button class="btn danger small" data-del>Delete</button></div>
    <div class="row stack"><textarea spellcheck="false" placeholder="The text to paste">${esc(s.text)}</textarea></div></div>`).join('');
  $$('#snippetList [data-i]').forEach((el) => {
    const i = Number(el.dataset.i);
    const store = () => { const snippets = [...(S.settings.snippets || [])]; snippets[i] = { name: $('.sname', el).value.trim(), text: $('textarea', el).value }; save({ snippets }); };
    $('.sname', el).onchange = store;
    $('textarea', el).onchange = store;
    $('[data-del]', el).onclick = async () => { await save({ snippets: (S.settings.snippets || []).filter((_, j) => j !== i) }, 'Deleted'); renderSettings(); };
  });
  $('#addSnippet').onclick = async () => { await save({ snippets: [...(S.settings.snippets || []), { name: '', text: '' }] }, 'Added'); renderSettings(); };
}

function ruleText(r) {
  const what = (r.match && (r.match.kinds || [])[0]) ? `${({ model3d: '3D model', pdf: 'PDF' })[r.match.kinds[0]] || r.match.kinds[0]}` : (r.match && r.match.ext && r.match.ext.length ? `.${r.match.ext.join('/.')} file` : 'file');
  const then = r.action === 'convert' ? `convert to ${String(r.format || '').toUpperCase()}` : r.action === 'open' ? 'open it' : `${r.action} to ${r.to || '?'}`;
  return `New ${what} in ${r.folder} → ${then}`;
}
function bindWatch() {
  const rules = S.settings.watchRules || [];
  $('#ruleList').innerHTML = rules.map((r, i) => row(esc(ruleText(r)), r.announce === false ? 'quietly' : 'Notch tells you', `<label class="switch"><input type="checkbox" data-en="${i}" ${r.enabled === false ? '' : 'checked'}><span></span></label><button class="btn danger small" data-del="${i}">Delete</button>`)).join('')
    || row('<span class="sub">No rules yet.</span>', '');
  $$('[data-en]').forEach((c) => { c.onchange = () => { const watchRules = [...rules]; watchRules[Number(c.dataset.en)] = { ...watchRules[Number(c.dataset.en)], enabled: c.checked }; save({ watchRules }); }; });
  $$('#ruleList [data-del]').forEach((b) => { b.onclick = async () => { await save({ watchRules: rules.filter((_, j) => j !== Number(b.dataset.del)) }, 'Deleted'); renderSettings(); }; });
  let folder = '';
  let to = '';
  $('#wFolderBtn').onclick = async () => { folder = await notch.pickFolder() || folder; $('#wFolder').textContent = folder; };
  $('#wToBtn').onclick = async () => { to = await notch.pickFolder() || to; $('#wTo').textContent = to; };
  $('#wAction').onchange = () => {
    const a = $('#wAction').value;
    $('#wToBtn').style.display = a === 'move' || a === 'copy' ? '' : 'none';
    $('#wTo').style.display = $('#wToBtn').style.display;
    $('#wFormat').style.display = a === 'convert' ? '' : 'none';
  };
  $('#wAdd').onclick = async () => {
    const action = $('#wAction').value;
    if (!folder) { toast('Choose the folder to watch'); return; }
    if ((action === 'move' || action === 'copy') && !to) { toast('Choose where it goes'); return; }
    const kind = $('#wKind').value;
    const rule = { id: `w${Date.now().toString(36)}`, folder, match: kind ? { kinds: [kind] } : {}, action, announce: $('#wAnnounce').checked, enabled: true };
    if (action === 'move' || action === 'copy') rule.to = to;
    if (action === 'convert') rule.format = ($('#wFormat').value || 'jpg').toLowerCase();
    await save({ watchRules: [...rules, rule] }, 'Rule added');
    renderSettings();
  };
}

function bindApps() {
  const apps = S.settings.localApps || [];
  const status = Object.fromEntries((S.localApps || []).map((s) => [s.name, s]));
  $('#appList').innerHTML = apps.map((a, i) => {
    const s = status[a.name] || {};
    const sub = a.enabled ? (s.connected ? `Connected · ${s.toolCount}${s.totalTools > s.toolCount ? ` of ${s.totalTools}` : ''} tools${s.note ? ` · ${s.note}` : ''}` : (s.error || 'Connecting…')) : (a.url || [a.command, ...(a.args || [])].join(' '));
    return row(esc(a.name.replace(/^\w/, (c) => c.toUpperCase())), esc(sub), `<label class="switch"><input type="checkbox" data-en="${i}" ${a.enabled ? 'checked' : ''}><span></span></label><button class="btn danger small" data-del="${i}">Remove</button>`);
  }).join('') || row('<span class="sub">No local apps.</span>', '');
  $$('#appList [data-en]').forEach((c) => { c.onchange = async () => { const localApps = [...apps]; localApps[Number(c.dataset.en)] = { ...localApps[Number(c.dataset.en)], enabled: c.checked }; await save({ localApps }); renderSettings(); }; });
  $$('#appList [data-del]').forEach((b) => { b.onclick = async () => { await save({ localApps: apps.filter((_, j) => j !== Number(b.dataset.del)) }, 'Removed'); renderSettings(); }; });
  $('#aAdd').onclick = async () => {
    const name = $('#aName').value.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    const where = $('#aWhere').value.trim();
    if (!name || !where) { toast('Give it a name and an address or command'); return; }
    const app = /^https?:\/\//.test(where) ? { name, url: where, enabled: true } : { name, command: where.split(/\s+/)[0], args: where.split(/\s+/).slice(1), enabled: true };
    await save({ localApps: [...apps, app] }, 'Added');
    renderSettings();
  };
}

function bindFolders() {
  const folders = S.settings.folders || [];
  $('#folderChips').innerHTML = folders.map((f, i) => `<span class="folder">${esc(f)}<button data-i="${i}" title="Remove">${ICON.x}</button></span>`).join('') || '<span class="hint">No folders: file tools will refuse everything.</span>';
  $$('#folderChips button').forEach((b) => { b.onclick = async () => { await save({ folders: folders.filter((_, i) => i !== Number(b.dataset.i)) }, 'Removed'); renderSettings(); }; });
  $('#addFolder').onclick = async () => { S = await notch.addFolder(); renderSettings(); };
}

// ---------------- wiring ----------------

function renderAll() {
  applyTheme();
  renderStatus();
}

// ---------------- sections ----------------

let view = 'home';
const VIEWS = { home: '#v-home', chats: '#v-chats', files: '#v-files', auto: '#v-auto', settings: '#settings' };
function show(v) {
  view = v;
  for (const [k, sel] of Object.entries(VIEWS)) $(sel).hidden = k !== v;
  $$('#side [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'home') { renderHome(); clearUnread(); } else if (v === 'chats') { loadConversations(); if (!chats.selected) selectDefaultChat(); } else if (v === 'files') renderFiles(); else if (v === 'auto') renderAutomations(); else if (v === 'settings') renderSettings();
  renderChatList();
}
$$('#side [data-view]').forEach((b) => { b.onclick = () => show(b.dataset.view); });

const SRC_ICON = {
  voice: '<svg class="src" viewBox="0 0 24 24" aria-label="Said out loud"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  computer: '<svg class="src" viewBox="0 0 24 24" aria-label="Typed on a computer"><rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2.5 19h19"/></svg>',
  phone: '<svg class="src" viewBox="0 0 24 24" aria-label="Typed on the phone"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
};
SRC_ICON.web = SRC_ICON.phone;
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private */ } } };
function setSide(off, keep = true) {
  document.body.classList.toggle('side-off', off);
  const k = S && S.platform === 'darwin' ? '⌘\\' : 'Ctrl+\\';
  $('#sideToggle').title = `${off ? 'Show' : 'Hide'} the sidebar (${k})`;
  $('#sideToggle').setAttribute('aria-label', off ? 'Show the sidebar' : 'Hide the sidebar');
  if (keep) store.set('notchSideOff', off ? '1' : '0');
}
$('#sideToggle').onclick = () => setSide(!document.body.classList.contains('side-off'));
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); setSide(!document.body.classList.contains('side-off')); }
});
function ago(ms) {
  const d = Date.now() - ms;
  if (d < 60e3) return 'now';
  if (d < 3600e3) return `${Math.round(d / 60e3)} min ago`;
  if (new Date(ms).toDateString() === new Date().toDateString()) return clock(ms);
  if (d < 6 * 86400e3) return new Date(ms).toLocaleDateString([], { weekday: 'short' }) + ' ' + clock(ms);
  return new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
}
function when(ms) {                              // a reminder's time: "in 4 min", "today 7:00", "Mon 9:30"
  const d = ms - Date.now();
  if (d < 0) return 'now';
  if (d < 3600e3) return `in ${Math.max(1, Math.round(d / 60e3))} min`;
  const t = new Date(ms);
  const today = t.toDateString() === new Date().toDateString();
  const tomorrow = t.toDateString() === new Date(Date.now() + 86400e3).toDateString();
  return `${today ? 'today' : tomorrow ? 'tomorrow' : t.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${clock(ms)}`;
}

// ---------------- Home ----------------

const home = { alerts: [], tracking: null, files: [], allAlerts: false, seen: Number(store.get('notchAlertsSeen', '0')) || 0 };
const ALERT = {
  approval: ['Needs your OK', '<path d="M12 4l8.5 15h-17z"/><path d="M12 10v4M12 16.8v.2"/>'],
  job: ['Job', '<path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 19l-5-3-5 3 1.4-6.2L4 9l5.8-.7z"/>'],
  printer: ['Print farm', '<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2"/><path d="M7 14h10v6H7z"/>'],
  reminder: ['Reminder', '<circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 2M5 4.5L3 6.5M19 4.5l2 2"/>'],
  whatsapp: ['WhatsApp', '<path d="M5 19l1.2-3.6A7.5 7.5 0 1 1 9 18.6z"/>'],
  failed: ['Failed', '<circle cx="12" cy="12" r="8"/><path d="M9 9l6 6M15 9l-6 6"/>'],
};
const aIcon = (k) => `<svg viewBox="0 0 24 24">${(ALERT[k] || ALERT.job)[1]}</svg>`;
function markUnread() {
  const n = home.alerts.filter((a) => a.t * 1000 > home.seen).length;
  $('#homeBadge').hidden = !n;
}
function clearUnread() {
  setTimeout(() => {                             // leave the "new" dots up while he looks, mark seen after
    if (view !== 'home') return;
    home.seen = Date.now();
    store.set('notchAlertsSeen', String(home.seen));
    $('#homeBadge').hidden = true;
  }, 4000);
}

const mmss = (sec) => `${Math.floor((sec || 0) / 60)}:${String(Math.floor((sec || 0) % 60)).padStart(2, '0')}`;
const wifiWord = (rssi) => (rssi >= -55 ? 'great' : rssi >= -67 ? 'good' : rssi >= -75 ? 'okay' : 'weak');
function wifiBars(rssi) {
  const n = rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -75 ? 2 : 1;
  return `<span class="wifi" aria-hidden="true">${[1, 2, 3, 4].map((i) => `<i class="${i <= n ? 'on' : ''}" style="height:${3 + i * 2}px"></i>`).join('')}</span>`;
}
const quietOn = () => !!(S.status.quiet && S.status.quiet.until > Date.now() / 1000);
const keyLabel = (k) => String(k || '').replace(/CommandOrControl|Command/, '⌘').replace('Alt', S.platform === 'darwin' ? '⌥' : 'Alt+')
  .replace('Shift', S.platform === 'darwin' ? '⇧' : 'Shift+').replace('Control', S.platform === 'darwin' ? '⌃' : 'Ctrl+').replace(/\+/g, '');
function meetingWord(m) {
  return { uploading: 'Sending the meeting…', transcribing: 'Writing down the meeting…', summarizing: 'Summing up the meeting…' }[m.stage] || 'Working on the meeting…';
}

function renderHomeStatus() {
  const box = $('#hstatus');
  if (!box || !S) return;
  const st = S.status;
  const ok = st.state === 'connected';
  const r = st.robot || {};
  const job = (home.tracking && home.tracking.jobs && home.tracking.jobs[0]) || null;
  const online = ok && st.deviceOnline;
  const robotTip = [r.fw ? `Firmware ${r.fw}` : '', r.ip || '', r.rssi != null ? `Wi-Fi ${r.rssi} dBm` : ''].filter(Boolean).join(' · ');
  box.innerHTML = [
    `<span class="hs" title="${esc(robotTip)}"><i class="dot ${online ? 'ok' : ''}"></i>Robot ${ok ? (online ? 'online' : 'offline') : 'unknown'}${online && r.rssi != null ? ` ${wifiBars(r.rssi)}<span>Wi-Fi ${wifiWord(r.rssi)}</span>` : ''}</span>`,
    online && r.muted ? '<span class="hs warn">Microphone off</span>' : '',
    S.volume && ok ? `<span class="hs">Volume ${S.volume.level}</span>` : '',
    `<span class="hs"><i class="dot ${ok ? (S.settings.paused ? 'warn' : 'ok') : 'bad'}"></i>${esc(S.settings.label)} ${S.settings.paused ? 'paused' : ok ? 'connected' : 'offline'}</span>`,
    ok && quietOn() ? `<span class="hs">Quiet until ${esc(clock(st.quiet.until * 1000))}</span>` : '',
    job ? `<span class="hs"><span class="spin"></span>${esc(job.brain || 'Claude')} working</span>` : '',
  ].join('');
}

// Snip and ask, a meeting, quiet hours, the robot's microphone: one tap each
function drawQuick() {
  const box = $('#qas');
  if (!box || !S) return;
  const st = S.status;
  const ok = connected();
  const m = S.meeting;
  const rec = m && (m.stage === 'recording' || m.stage === 'starting');
  const busy = m && !rec && !['done', 'error'].includes(m.stage);
  const muted = !!(st.robot && st.robot.muted);
  const chips = S.web ? [] : [`<button class="qa" data-qa="snip" title="Drag a box around anything on screen, then ask Notch about it">${QI.snip}Snip and ask${S.snipShortcut ? `<kbd>${esc(keyLabel(S.snipShortcut))}</kbd>` : ''}</button>`];
  if (S.meetingsAvailable) {
    chips.push(rec ? `<button class="qa on" data-qa="meetStop" title="Stop and write it up"><i class="recdot"></i>Stop recording · ${mmss(m.seconds)}</button>`
      : busy ? `<button class="qa" disabled><span class="spin"></span>${esc(meetingWord(m))}</button>`
        : `<button class="qa" data-qa="meet" ${ok ? '' : 'disabled'} title="Records the call (other people and you), then Notch writes notes into Files">${QI.meet}Record a meeting</button>`);
  }
  chips.push(quietOn() ? `<button class="qa on" data-qa="quietOff" title="Turn quiet hours off">${QI.moon}Quiet until ${esc(clock(st.quiet.until * 1000))}</button>`
    : `<button class="qa" data-qa="quiet" ${ok ? '' : 'disabled'} title="The robot stays quiet for an hour (timers and reminders still ring)">${QI.moon}Quiet for an hour</button>`);
  if ((ok && st.deviceOnline) || muted) {
    chips.push(`<button class="qa${muted ? ' on' : ''}" data-qa="mute" title="${muted ? 'Turn the robot\'s microphone back on' : 'The robot stops listening, even for “Hey Notch”'}">${muted ? QI.micOff : QI.mic}${muted ? 'Robot microphone off' : 'Mute the robot'}</button>`);
  }
  box.innerHTML = chips.join('');
  $$('[data-qa]', box).forEach((b) => {
    b.onclick = async () => {
      const q = b.dataset.qa;
      if (q === 'snip') notch.snip();
      else if (q === 'meet') { const r = await notch.meetingStart(); if (r && r.error) toast(r.error); }
      else if (q === 'meetStop') notch.meetingStop();
      else if (q === 'quiet') control({ type: 'quiet', until: Date.now() / 1000 + 3600 }, 'Quiet for an hour');
      else if (q === 'quietOff') control({ type: 'quiet', until: 0 }, 'Quiet hours off');
      else if (q === 'mute') control({ type: 'robot', mute: !muted }, muted ? 'Microphone on' : 'Robot muted');
    };
  });
  if (m && m.stage === 'error' && m.error && home.meetingErr !== m.id) { home.meetingErr = m.id; toast(m.error.slice(0, 140)); }
}

// one control message to the server; says what went wrong, if anything
async function control(msg, okText) {
  const r = await notch.server(msg);
  if (!r || r.error || r.ok === false) { toast(String((r && (r.error || r.text)) || 'That didn\'t work').slice(0, 160)); return null; }
  if (okText) toast(okText);
  return r;
}

// ---------------- the morning brief ----------------

function briefHtml() {
  const b = home.brief;
  if (!b || !b.show || store.get('notchBriefHidden', '') === b.date) return '';
  const lines = [];
  if (b.reminders && b.reminders.length) lines.push(['Today', b.reminders.slice(0, 4).map((r) => `${clock(r.at * 1000)} ${r.text}`).join(' · ')]);
  const p = b.printing;
  if (p) {
    const n = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);          // names (printing, done, errors) or counts
    const who = (v) => (Array.isArray(v) && v.length && v.length <= 3 ? ` (${v.join(', ')})` : '');
    const bits = [n(p.printing) && `${n(p.printing)} printing`, n(p.done) && `${n(p.done)} finished${who(p.done)}`, n(p.ready) && `${n(p.ready)} ready`,
      n(p.errors) && `${n(p.errors)} with a problem${who(p.errors)}`, n(p.offline) && `${n(p.offline)} offline`].filter(Boolean);
    if (bits.length) lines.push(['Print farm', bits.join(', ')]);
  }
  if (b.whatsapp && b.whatsapp.unread) lines.push(['WhatsApp', `${b.whatsapp.unread} unread${(b.whatsapp.from || []).length ? ` from ${b.whatsapp.from.slice(0, 3).join(', ')}` : ''}`]);
  const o = b.overnight || {};
  const ob = [];
  if (o.jobs && o.jobs.length) ob.push(`${o.jobs.length} job${o.jobs.length > 1 ? 's' : ''} finished${o.jobs.some((j) => !j.ok) ? ', not all well' : ''}`);
  if (o.alerts) ob.push(`${o.alerts} alert${o.alerts > 1 ? 's' : ''}`);
  if (ob.length) lines.push(['Overnight', ob.join(' · ')]);
  if (!lines.length) lines.push(['', 'A clear morning. Nothing is waiting for you.']);
  return `<div class="brief"><div class="bhead"><span>Your morning</span><button class="icon small" id="briefX" title="Hide until tomorrow" aria-label="Hide until tomorrow">${ICON.x}</button></div>
    ${lines.map(([k, v]) => `<div class="bline">${k ? `<b>${esc(k)}</b>` : ''}<span>${esc(v)}</span></div>`).join('')}</div>`;
}
function drawBrief() {
  const box = $('#hbrief');
  if (!box) return;
  box.innerHTML = briefHtml();
  const x = $('#briefX', box);
  if (x) x.onclick = () => { store.set('notchBriefHidden', home.brief.date); drawBrief(); };
}

function alertActions(a) {
  if (a.state === 'done' || a.state === 'expired') return a.result ? `<div class="ares ${a.state}">${esc(a.result)}</div>` : '';
  const acts = a.actions || [];
  const b = [];
  const mine = a.kind === 'approval' && a.computer === S.settings.label && (S.approvals || []).some((x) => x.id === a.approval_id);
  if (!mine && acts.includes('allow')) b.push('<button class="btn small primary" data-aact="allow">Allow</button><button class="btn small" data-aact="deny">Not now</button>');
  if (acts.includes('reply')) b.push('<button class="btn small" data-aact="replyOpen">Reply</button>');
  if (acts.includes('retry')) b.push('<button class="btn small" data-aact="retry">Try again</button>');
  if (acts.includes('snooze')) b.push('<button class="btn small" data-aact="snooze" data-min="10">Again in 10 min</button><button class="btn small" data-aact="snooze" data-min="60">In an hour</button>');
  return b.length ? `<div class="aacts">${b.join('')}</div>` : '';
}

function alertsHtml() {
  const all = home.alerts.filter((a) => !a.dismissed && a.result !== 'Dismissed');
  const list = all.slice(0, home.allAlerts ? 60 : 5);
  if (!list.length) return '';
  return `<div class="hsec"><div class="hhead"><span>Alerts</span>${all.length > 5 ? `<button class="link" id="allAlerts">${home.allAlerts ? 'Show less' : 'See all'}</button>` : ''}</div>
    <div class="group alist">${list.map((a) => `<div class="arow${a.t * 1000 > home.seen ? ' new' : ''}${a.state === 'done' || a.state === 'expired' ? ' settled' : ''}" data-aid="${esc(a.id)}">
      <span class="aic k-${esc(a.kind)}" title="${esc((ALERT[a.kind] || ['Alert'])[0])}">${aIcon(a.kind)}</span>
      <div class="grow"><b>${esc(a.title)}</b>${a.text ? `<small>${esc(a.text)}</small>` : ''}${alertActions(a)}
        <form class="areply" hidden><input placeholder="Reply to ${esc(a.chat || 'them')} on WhatsApp…" autocomplete="off"><button class="btn small primary">Send</button></form></div>
      <time>${esc(ago(a.t * 1000))}</time>
      <button class="icon small ax" data-aact="dismiss" title="Dismiss" aria-label="Dismiss">${ICON.x}</button></div>`).join('')}</div></div>`;
}

function drawAlerts() {
  const box = $('#halerts');
  if (!box) return;
  if (box.querySelector('.areply:not([hidden]) input') === document.activeElement) return;   // typing a reply: later
  box.innerHTML = alertsHtml();
  const all = $('#allAlerts', box);
  if (all) all.onclick = () => { home.allAlerts = !home.allAlerts; drawAlerts(); };
  $$('[data-aid]', box).forEach((row) => {
    const id = row.dataset.aid;
    $$('[data-aact]', row).forEach((b) => {
      b.onclick = async () => {
        const act = b.dataset.aact;
        if (act === 'replyOpen') { const f = $('.areply', row); f.hidden = false; $('input', f).focus(); return; }
        b.disabled = true;
        const r = await control({ type: 'alert_action', id, action: act, ...(act === 'snooze' ? { minutes: Number(b.dataset.min) } : {}) });
        b.disabled = false;
        if (r && r.text) toast(r.text.slice(0, 140));
      };
    });
    const f = $('.areply', row);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const text = $('input', f).value.trim();
      if (!text) return;
      $('button', f).disabled = true;
      const r = await control({ type: 'alert_action', id, action: 'reply', text });
      $('button', f).disabled = false;
      if (r) { toast(r.text || 'Sent'); f.hidden = true; }
    };
  });
}

const tacts = (edit = true) => `<span class="tacts">${edit ? `<button class="icon small" data-t="edit" title="Change" aria-label="Change">${ICON.edit}</button>` : ''}<button class="icon small" data-t="cancel" title="Stop this" aria-label="Stop this">${ICON.x}</button></span>`;
const tswitch = (on) => `<label class="switch sm"><input type="checkbox" data-t="switch" ${on ? 'checked' : ''}><span></span></label>`;
function localInput(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

// offline: what Notch told us last time, with when
const staleNote = () => (connected() || !home.cachedAt ? '' : `<span class="saved">Offline · updated ${esc(ago(home.cachedAt))}</span>`);

function trackingHtml() {
  const t = home.tracking;
  if (!t) return connected() ? '' : '<div class="hsec"><div class="hhead"><span>Keeping track of</span></div><p class="hint">Connect to Notch to see your reminders and what it watches.</p></div>';
  const parts = [];
  if (t.reminders.length) {
    parts.push(`<div class="tsub">Reminders &amp; timers</div>${t.reminders.map((r) => `<div class="titem" data-kind="rem" data-id="${esc(r.id)}"><span class="tk">${r.kind === 'timer' ? 'Timer' : 'Reminder'}</span><span class="grow">${esc(r.text)}</span><time data-at="${r.at * 1000}">${esc(when(r.at * 1000))}</time>${tacts(r.kind !== 'timer' || true)}</div>`).join('')}`);
  }
  if (t.jobs.length) {
    parts.push(`<div class="tsub">Working on</div>${t.jobs.map((j) => `<div class="titem" data-kind="job" data-id="${esc(j.id)}" data-computer="${esc(j.computer || '')}"><span class="spin"></span><span class="grow">${esc(j.task)}<small>${esc(j.line || '')}</small></span><span class="sub">${esc(j.brain || '')}</span><button class="btn small quiet" data-t="stop">Stop</button></div>`).join('')}`);
  }
  if (t.watching.length) {
    parts.push(`<div class="tsub">Watching</div>${t.watching.map((w) => {
      const kind = w.source ? 'src' : w.kind === 'folder' ? 'rule' : 'watch';
      const ctl = !w.removable ? '' : kind === 'watch' ? tacts() : tswitch(w.enabled !== false);
      return `<div class="titem${w.enabled === false ? ' off' : ''}" data-kind="${kind}" data-id="${esc(w.id)}" data-source="${esc(w.source || '')}" data-rule="${esc(w.rule_id || '')}" data-computer="${esc(w.computer || '')}"><span class="grow">${esc(w.title)}${w.detail ? `<small>${esc(w.detail)}</small>` : ''}</span>${ctl}</div>`;
    }).join('')}`);
  }
  const autos = (t.automations || []).filter((a) => a.enabled);
  if (autos.length) {
    parts.push(`<div class="tsub">Automations</div>${autos.map((a) => `<div class="titem link-row" data-goto="auto"><span class="tk">${a.kind === 'trigger' ? 'When' : 'Schedule'}</span><span class="grow">${esc(a.title)}</span></div>`).join('')}`);
  }
  return `<div class="hsec"><div class="hhead"><span>Keeping track of</span>${staleNote() || (t.saved ? '<span class="saved">Saved on Notch</span>' : '')}</div>
    <div class="group track">${parts.join('') || '<div class="titem"><span class="grow sub">Nothing right now. Ask Notch to remind you, set a timer, or watch a WhatsApp chat.</span></div>'}</div></div>`;
}

// What he asked Notch to remember ("remember that my PCB supplier is JLCPCB"), newest first
function notesHtml() {
  const t = home.tracking;
  if (!t) return '';
  const idx = t.notes.map((n, i) => i).reverse();
  const shown = home.allNotes ? idx : idx.slice(0, 8);
  const rows = shown.map((i) => `<div class="titem" data-kind="note" data-id="${i}"><span class="grow">${esc(t.notes[i])}</span>${tacts()}</div>`).join('')
    + (t.notes.length > 8 ? `<div class="titem"><button class="link" id="allNotes">${home.allNotes ? 'Show fewer' : `Show all ${t.notes.length}`}</button></div>` : '');
  return `<div class="hsec"><div class="hhead"><span>Remembering</span>${staleNote()}</div>
    <div class="group track">${rows || '<div class="titem"><span class="grow sub">Nothing yet. Say “Hey Notch, remember that…” and it shows up here.</span></div>'}</div></div>`;
}

function drawTracking() {
  if (!$('#htrack') || home.editing) return;               // don't wipe an edit he's in the middle of
  $('#htrack').innerHTML = trackingHtml();
  $('#hnotes').innerHTML = notesHtml();
  const more = $('#allNotes');
  if (more) more.onclick = () => { home.allNotes = !home.allNotes; drawTracking(); };
  for (const box of [$('#htrack'), $('#hnotes')]) bindTrack(box);
}

function bindTrack(box) {
  $$('[data-goto]', box).forEach((r) => { r.onclick = () => show(r.dataset.goto); });
  box.onchange = async (e) => {
    const c = e.target.closest('[data-t="switch"]');
    if (!c) return;
    const row = c.closest('[data-kind]');
    const d = row.dataset;
    if (d.kind === 'src') await control({ type: 'track', action: 'source', source: d.source, enabled: c.checked }, c.checked ? 'On' : 'Off');
    else if (d.kind === 'rule') await control({ type: 'track', action: 'toggle_rule', computer: d.computer, id: d.rule, enabled: c.checked }, c.checked ? 'Rule on' : 'Rule off');
  };
  box.onclick = async (e) => {
    const b = e.target.closest('[data-t]');
    if (!b || b.dataset.t === 'switch') return;
    const row = b.closest('[data-kind]');
    const d = row.dataset;
    const t = home.tracking;
    if (b.dataset.t === 'stop') { b.disabled = true; await control({ type: 'track', action: 'stop_job', computer: d.computer, id: Number(d.id) || d.id }, 'Stopping it'); return; }
    if (b.dataset.t === 'cancel') {
      row.classList.add('going');
      let r = null;
      if (d.kind === 'rem') r = await control({ type: 'track', action: 'cancel_reminder', id: d.id }, 'Cancelled');
      else if (d.kind === 'watch') r = await control({ type: 'track', action: 'stop_watch', id: d.id }, 'Stopped watching');
      else if (d.kind === 'note') r = await control({ type: 'track', action: 'forget_note', index: Number(d.id), text: t.notes[Number(d.id)] }, 'Forgotten');
      if (!r) row.classList.remove('going');
      return;
    }
    if (b.dataset.t === 'edit') editTrack(row);
  };
}

// The edit form, in place of the row
function editTrack(row) {
  const d = row.dataset;
  const t = home.tracking;
  let form = '';
  if (d.kind === 'rem') {
    const r = t.reminders.find((x) => String(x.id) === d.id);
    if (!r) return;
    form = `<input name="text" value="${esc(r.text)}" class="wide"><input name="at" type="datetime-local" value="${localInput(r.at * 1000)}">`;
  } else if (d.kind === 'watch') {
    const w = t.watching.find((x) => x.id === d.id);
    if (!w) return;
    form = `<input name="chat" value="${esc(w.chat || '')}" placeholder="Chat or person"><input name="words" class="wide" value="${esc((w.words || []).join(', '))}" placeholder="Only when it mentions… (empty = every message)">
      <label class="hint inl"><input type="checkbox" name="aloud" ${w.say_aloud !== false ? 'checked' : ''}> say it out loud</label>`;
  } else if (d.kind === 'note') {
    form = `<input name="text" class="wide" value="${esc(t.notes[Number(d.id)])}">`;
  }
  home.editing = true;
  row.classList.add('editing');
  row.innerHTML = `<form class="tedit">${form}<span class="tbtns"><button class="btn small primary">Save</button><button type="button" class="btn small quiet" data-close>Cancel</button></span></form>`;
  const f = $('form', row);
  const close = () => { home.editing = false; drawTracking(); };
  $('[data-close]', f).onclick = close;
  f.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  $('input', f).focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = (n) => (f.elements[n] ? f.elements[n].value.trim() : '');
    let msg;
    if (d.kind === 'rem') {
      const at = new Date(v('at')).getTime();
      if (!at || at < Date.now()) { toast('Pick a time that hasn\'t passed'); return; }
      msg = { type: 'track', action: 'update_reminder', id: d.id, at: at / 1000, text: v('text') };
    } else if (d.kind === 'watch') {
      msg = { type: 'track', action: 'update_watch', id: d.id, chat: v('chat'), words: v('words').split(',').map((x) => x.trim()).filter(Boolean), say_aloud: f.elements.aloud.checked };
    } else {
      if (!v('text')) { toast('Empty: use ✕ to forget it'); return; }
      msg = { type: 'track', action: 'update_note', index: Number(d.id), text: t.notes[Number(d.id)], new_text: v('text') };
    }
    $('button', f).disabled = true;
    const r = await control(msg, 'Saved');
    if (r) close(); else $('button', f).disabled = false;
  };
}

function todayHtml() {
  const today = new Date().toDateString();
  const convs = chats.list.filter((c) => new Date(c.end * 1000).toDateString() === today).slice(0, 5);
  const files = home.files.filter((f) => new Date(f.at).toDateString() === today).slice(0, 8);
  if (!convs.length && !files.length) return '';
  return `<div class="hsec"><div class="hhead"><span>Today</span></div>
    ${convs.length ? `<div class="group">${convs.map((c) => `<button class="crow flat" data-open="${esc(c.id)}"><div class="ct">${esc(c.title || c.preview || 'Conversation')}</div><div class="cm">${(c.sources || []).map((x) => SRC_ICON[x] || '').join('')}<span>${esc(clock(c.end * 1000))}</span>${c.open ? '<span class="now">now</span>' : ''}</div></button>`).join('')}</div>` : ''}
    ${files.length ? `<div class="hfiles">${files.map((f) => fileThumb(f)).join('')}</div>` : ''}</div>`;
}

function routinesHtml() {
  const list = S.settings.routines || [];
  if (!list.length) return '';
  return `<div class="hsec"><div class="hhead"><span>Routines</span></div><div class="chips left">${list.map((r) => `<button class="chip" data-routine="${esc(r.name)}">${esc(r.name)}</button>`).join('')}</div></div>`;
}

let homeBusy = false;
// ---------------- Bluetooth set-up of a new Notch (firmware ble_setup.h, PROTOCOL.md section 5) ----------------
// When the app opens (and when it comes to the front, while no robot is online) it looks for a Notch that needs setting
// up. Found: a card on Home. Setting it up: the robot's Wi-Fi list, your password, and a one-time ticket for your
// account; the robot joins, restarts, signs in with the ticket and lands in your account. Nothing to type but the
// Wi-Fi password. A Notch already on Wi-Fi but not in an account ("claim" mode) just gets the ticket.
const BLE = {
  svc: 'e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630001', info: 'e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630002',
  control: 'e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630003', status: 'e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630004',
  nets: 'e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630005',
};
const ble = { device: null, found: null, scanning: false, lastScan: 0, hidden: false, ch: null, onStatus: null, serial: '' };
const bleEnc = (o) => new TextEncoder().encode(JSON.stringify(o));
const bleDec = (v) => { try { return JSON.parse(new TextDecoder().decode(v)); } catch { return {}; } };

// main.js runs this with a user gesture and answers the device chooser itself
window.notchBleRequest = async () => {
  if (!navigator.bluetooth) return { error: 'This computer has no Bluetooth.' };
  try {
    const d = await navigator.bluetooth.requestDevice({ filters: [{ services: [BLE.svc] }] });
    ble.device = d;
    return { id: d.id, name: d.name || 'Notch' };
  } catch (e) {
    return { error: e && e.name === 'NotFoundError' && /cancel/i.test(e.message || '') ? '' : String((e && e.message) || e) };
  }
};

async function bleLook(manual = false) {
  if (ble.scanning) { if (manual) toast('Already looking for a Notch…'); return; }
  if (manual) showModal('<h2>Looking for a Notch…</h2><p class="hint">Keep it close to this computer. Its screen says <b>Set me up in Notch app</b>.</p>');
  ble.scanning = true;
  const r = await notch.bleScan(manual ? 15000 : 8000);
  ble.scanning = false;
  ble.lastScan = Date.now();
  if (r && r.id) {
    ble.found = r;
    ble.hidden = false;
    drawBleCard();
    if (welcomeStep === 'connect') renderWelcome();
    if (manual) bleSetup(); else notch.bleFound(r);
  } else if (manual) {
    const why = r && r.error ? `<br><span class="hint">${esc(r.error)}</span>` : '';
    const mine = connected() ? await notch.server({ type: 'robots' }) : null;
    const have = mine && Array.isArray(mine.robots) ? mine.robots : [];
    if (mine && Array.isArray(mine.robots)) { home.robots = have; drawBleCard(); }
    if (have.length) {
      const on = have.find((x) => x.online) || have[0];
      showModal(`<h2>Your Notch is already set up</h2><p><b>${esc(on.serial)}</b> is in your account${on.online ? ' and online' : ''}. A Notch that's set up doesn't show up here, only a new one (its screen says <b>Set me up in Notch app</b>).${why}</p>
        <div class="actions"><button class="btn" data-x>OK</button><button class="btn" id="bleAgain">Look for another</button></div>`);
      $('#bleAgain').onclick = () => bleLook(true);
      return;
    }
    showModal(`<h2>No Notch nearby</h2><p>Make sure it's on and close to this computer, and its screen says <b>Set me up in Notch app</b>. A Notch that's already set up doesn't show up here.${why}</p>
      <div class="actions"><button class="btn" data-x>Close</button><button class="btn primary" id="bleAgain">Look again</button></div>`);
    $('#bleAgain').onclick = () => bleLook(true);
  }
}

// on its own: at start and when the window comes to the front, at most every 2 minutes, only while no robot is online
function bleAuto() {
  if (S.selftest || S.web || !navigator.bluetooth || ble.found || ble.scanning || Date.now() - ble.lastScan < 120000) return;
  if (connected() && S.status && S.status.deviceOnline) return;
  bleLook(false);
}

function drawBleCard() {
  const el = $('#hble');
  if (!el) return;
  const robotHere = S.status && (S.status.deviceOnline || (S.status.robot && S.status.robot.online));
  if ((!ble.found || ble.hidden) && connected() && Array.isArray(home.robots) && !home.robots.length && !robotHere && !ble.laterConnect) {
    el.innerHTML = `<div class="brief pcard"><div class="bhead">Connect your Notch</div>
      <p class="sub">There's no Notch in your account yet. Turn it on and keep it close to this computer: its screen says <b>Set me up in Notch app</b>.</p>
      <div class="prow"><button class="btn primary" id="robFind">Find my Notch</button><button class="btn" id="robLater">Later</button></div></div>`;
    $('#robFind').onclick = () => bleLook(true);
    $('#robLater').onclick = () => { ble.laterConnect = true; drawBleCard(); };
    return;
  }
  if (!ble.found || ble.hidden) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="brief pcard"><div class="bhead">A new Notch is nearby</div>
    <p class="sub"><b>${esc(ble.found.name)}</b> needs setting up. Notch Desktop gives it your Wi-Fi and adds it to your account over Bluetooth: the Wi-Fi password is all you type.</p>
    <div class="prow"><button class="btn primary" id="bleGo">Set it up</button><button class="btn" id="bleLater">Not now</button></div></div>`;
  $('#bleGo').onclick = () => bleSetup();
  $('#bleLater').onclick = () => { ble.hidden = true; drawBleCard(); };
}

function bleError(msg) {
  showModal(`<h2>Set-up stopped</h2><p>${esc(msg)}</p><div class="actions"><button class="btn" data-x>Close</button><button class="btn primary" id="bleRetry">Try again</button></div>`);
  $('#bleRetry').onclick = () => bleSetup();
}

async function bleConnect() {
  const gatt = await ble.device.gatt.connect();
  const svc = await gatt.getPrimaryService(BLE.svc);
  const [info, control, status, nets] = await Promise.all([BLE.info, BLE.control, BLE.status, BLE.nets].map((u) => svc.getCharacteristic(u)));
  ble.ch = { info, control, status, nets };
  try {
    await status.startNotifications();
    status.addEventListener('characteristicvaluechanged', (e) => { if (ble.onStatus) ble.onStatus(bleDec(e.target.value)); });
  } catch { /* bleWaitFor also reads it every 1.5 s */ }
  return bleDec(await info.readValue());
}

// the robot's status, once it's one of `states` (from notifications, or by reading it)
function bleWaitFor(states, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (s) => { if (done) return; done = true; clearInterval(poll); clearTimeout(timer); ble.onStatus = null; resolve(s); };
    ble.onStatus = (s) => { if (states.includes(s.state)) finish(s); };
    const poll = setInterval(async () => {
      try { const s = bleDec(await ble.ch.status.readValue()); if (states.includes(s.state)) finish(s); } catch { /* restarting */ }
    }, 1500);
    const timer = setTimeout(() => finish({ state: 'timeout' }), ms);
  });
}

async function bleSetup() {
  if (!ble.device) { bleLook(true); return; }
  showModal('<h2>Connecting to your Notch…</h2><p class="hint">Over Bluetooth. Keep it close to this computer.</p>');
  let info;
  try { info = await bleConnect(); } catch (e) { bleError(`Couldn't reach it over Bluetooth (${(e && e.message) || e}). Is it still showing "Set me up in Notch app"?`); return; }
  ble.serial = info.serial || '';
  if (info.mode === 'claim') { bleClaim(info); return; }
  showModal('<h2>Looking for Wi-Fi…</h2><p class="hint">Your Notch is checking which networks it can see.</p>');
  await ble.ch.control.writeValueWithResponse(bleEnc({ cmd: 'scan' })).catch(() => {});
  await bleWaitFor(['scanned', 'failed'], 15000);
  let nets = [];
  try { nets = bleDec(await ble.ch.nets.readValue()); } catch { /* none */ }
  bleWifiForm(Array.isArray(nets) ? nets : [], '');
}

const LOCK_SVG = '<svg viewBox="0 0 24 24" class="wlock"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
function bleWifiForm(nets, error, picked = '') {
  const bars = (r) => (r > -60 ? 3 : r > -72 ? 2 : 1);
  let sel = picked && nets.some((n) => n.s === picked) ? picked : (picked ? 'other' : '');
  const rows = nets.map((n, i) => `<button class="wrow${n.s === sel ? ' on' : ''}" data-i="${i}"><span class="grow">${esc(n.s)}</span>${n.l ? LOCK_SVG : ''}<span class="wbars b${bars(n.r)}"><i></i><i></i><i></i></span></button>`).join('');
  showModal(`<h2>Choose your Wi-Fi</h2><p class="hint">Notch joins 2.4 GHz Wi-Fi.</p>
    ${error ? `<p class="werr">${esc(error)}</p>` : ''}
    <div class="wlist">${rows}<button class="wrow${sel === 'other' ? ' on' : ''}" data-i="other"><span class="grow">Other network…</span></button></div>
    <input id="wName" class="winput" placeholder="Wi-Fi name" autocomplete="off" spellcheck="false" value="${sel === 'other' ? esc(picked) : ''}"${sel === 'other' ? '' : ' hidden'}>
    ${pwField('wPass', 'class="winput" placeholder="Wi-Fi password" autocomplete="off" spellcheck="false"')}
    <div class="actions"><button class="btn" data-x>Cancel</button><button class="btn primary" id="wGo">Connect</button></div>`);
  $$('.wrow', $('#modalCard')).forEach((b) => {
    b.onclick = () => {
      sel = b.dataset.i === 'other' ? 'other' : nets[Number(b.dataset.i)].s;
      $$('.wrow', $('#modalCard')).forEach((x) => x.classList.toggle('on', x === b));
      $('#wName').hidden = sel !== 'other';
      (sel === 'other' ? $('#wName') : $('#wPass')).focus();
    };
  });
  const go = () => {
    const ssid = sel === 'other' ? $('#wName').value.trim() : sel;
    if (!ssid) { toast('Choose a Wi-Fi first'); return; }
    bleJoin(nets, ssid, $('#wPass').value);
  };
  $('#wGo').onclick = go;
  $('#wPass').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

async function bleTicket() {
  if (!connected()) return { ticket: '', why: 'This computer isn\'t connected to your Notch account, so it can\'t add the robot to it.' };
  const r = await notch.server({ type: 'robot_ticket' });
  return r && r.ticket ? r : { ticket: '', why: (r && r.error) || 'Couldn\'t get a ticket from your account.' };
}

async function bleJoin(nets, ssid, pass) {
  showModal(`<h2>Connecting Notch to ${esc(ssid)}…</h2><p class="hint">This takes up to half a minute.</p>`);
  const tk = await bleTicket();
  try {
    await ble.ch.control.writeValueWithResponse(bleEnc({ cmd: 'join', s: ssid, p: pass, t: tk.ticket || '' }));
  } catch (e) { bleError(`Couldn't send it over Bluetooth (${(e && e.message) || e}).`); return; }
  const s = await bleWaitFor(['joined', 'failed'], 45000);
  if (s.state === 'failed') { bleWifiForm(nets, s.why || 'It couldn\'t join that Wi-Fi.', ssid); return; }
  if (s.state !== 'joined') { bleError('Notch didn\'t answer. Check its screen, then try again.'); return; }
  bleDone(tk);
}

async function bleClaim(info) {
  showModal(`<h2>Adding ${esc(info.serial || 'your Notch')}…</h2><p class="hint">It's already on Wi-Fi${info.wifi ? ` (${esc(info.wifi)})` : ''}: just adding it to your account.</p>`);
  const tk = await bleTicket();
  if (!tk.ticket) { bleError(tk.why); return; }
  await ble.ch.control.writeValueWithResponse(bleEnc({ cmd: 'claim', t: tk.ticket })).catch(() => {});
  const s = await bleWaitFor(['claimed', 'failed'], 30000);
  if (s.state === 'failed') { bleError(s.why || 'It couldn\'t be added.'); return; }
  bleDone(tk);
}

async function bleDone(tk) {
  try { ble.device.gatt.disconnect(); } catch { /* it's restarting anyway */ }
  ble.found = null;
  drawBleCard();
  if (!tk.ticket) {
    showModal(`<h2>Notch is on your Wi-Fi</h2><p>${esc(tk.why || '')} It's restarting now. To add it to your account, type the code on its screen in the Notch app.</p><div class="actions"><button class="btn primary" data-x>Done</button></div>`);
    return;
  }
  showModal('<h2>Signing in…</h2><p class="hint">Notch is joining your Wi-Fi and adding itself to your account.</p>');
  const end = Date.now() + 120000;
  let ok = false;
  while (!ok && Date.now() < end && !$('#modal').hidden) {
    const r = await notch.server({ type: 'robots' });
    if (r && Array.isArray(r.robots)) home.robots = r.robots;    // Home's cards follow (no "Connect your Notch" now)
    ok = !!(r && Array.isArray(r.robots) && r.robots.some((x) => x.serial === ble.serial && x.online));
    if (!ok) await new Promise((res) => setTimeout(res, 3000));
  }
  drawBleCard();
  if ($('#modal').hidden) return;
  if (ok) { welcomeStep = ''; renderWelcome(); }               // step 2 done: into the app
  showModal(ok
    ? `<span class="mark lg"><i></i><i></i></span><h2 style="margin-top:16px">Notch is ready</h2><p>${esc(ble.serial)} is in your account and online. Say "Hey Notch".</p><div class="actions"><button class="btn primary" data-x>Done</button></div>`
    : '<h2>Almost there</h2><p>Notch joined your Wi-Fi but hasn\'t signed in yet. Give it a minute. If its screen shows a code, type it in the Notch app.</p><div class="actions"><button class="btn primary" data-x>OK</button></div>');
}

// ---------------- signing in (Home when not signed in, Settings > Account) ----------------
let signCreate = false;          // the form makes an account instead of signing in
let signServer = '';             // an address he typed (Change); else the server it's on, or Notch's own
const signAt = () => signServer || (S.settings.serverUrl && !/localhost|127\.0\.0\.1/.test(S.settings.serverUrl) ? S.settings.serverUrl : S.defaultServer);

function signInForm(id) {
  return `<div class="brief pcard sicard" id="${id}Sign"><div class="bhead">${signCreate ? 'Make your Notch account' : 'Sign in to Notch'}</div>
    <p class="sub">${signCreate ? 'Your account holds your Notch and the computers and phones you use with it.' : 'Use your Notch account. This computer joins it, and Notch can use it.'}</p>
    <div class="scol"><input id="${id}Email" type="email" placeholder="Email" autocomplete="username" spellcheck="false">
      <input id="${id}Pass" type="password" placeholder="${signCreate ? 'Password (8 characters or more)' : 'Password'}" autocomplete="${signCreate ? 'new-password' : 'current-password'}">
      <div class="serr" id="${id}Err" hidden></div>
      <button class="btn primary" id="${id}Go">${signCreate ? 'Create account' : 'Sign in'}</button></div>
    <div class="sub">${signCreate ? 'Have an account? <button class="link" data-signmode="in">Sign in</button>' : 'New to Notch? <button class="link" data-signmode="up">Create an account</button>'}
      · Server: <span id="${id}Host">${esc(hostOf(signAt()))}</span> <button class="link" data-signserver>Change</button></div></div>`;
}

function bindSignIn(box, id, redraw) {
  const go = async () => {
    const err = $(`#${id}Err`, box);
    err.hidden = true;
    $(`#${id}Go`, box).disabled = true;
    const r = await notch.signIn(signAt(), $(`#${id}Email`, box).value, $(`#${id}Pass`, box).value, signCreate);
    if (r.error) { err.textContent = r.error; err.hidden = false; $(`#${id}Go`, box).disabled = false; return; }
    toast(`Signed in as ${r.email}`);
    signCreate = false;                               // next time (after signing out) it's "Sign in"
    if ($('#welcome')) welcomeStep = 'wait';          // the welcome screen says "Connecting…" until it knows more
    S = await notch.state();
    renderStatus();
    afterSignIn();
  };
  $(`#${id}Go`, box).onclick = go;
  $(`#${id}Pass`, box).onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $$('[data-signmode]', box).forEach((b) => {
    b.onclick = () => { signDraft = ($(`#${id}Email`, box) || {}).value || signDraft; signCreate = b.dataset.signmode === 'up'; redraw(); };
  });
  $$('[data-signserver]', box).forEach((b) => {
    b.onclick = () => {
      const host = $(`#${id}Host`, box);
      host.outerHTML = `<input id="${id}Server" class="sserver" value="${esc(signAt())}" spellcheck="false">`;
      b.remove();
      const inp = $(`#${id}Server`, box);
      inp.focus();
      inp.onchange = () => { signServer = inp.value.trim(); };
    };
  });
}

// right after signing in: once connected, no Notch in the account yet = help him connect one
async function afterSignIn() {
  for (let i = 0; i < 40 && !connected(); i++) await new Promise((r) => setTimeout(r, 250));
  if (view === 'settings') renderSettings();
  if (!connected()) { welcomeStep = ''; renderWelcome(); return; }
  const r = await notch.server({ type: 'robots' });
  home.robots = r && Array.isArray(r.robots) ? r.robots : null;
  if (view === 'home') renderHome();
  welcomeStep = home.robots && !home.robots.length ? 'connect' : '';
  renderWelcome();
  if (welcomeStep === 'connect' && !S.selftest && !S.web) bleLook(false);     // look for it straight away (a browser needs a click)
}

// ---------------- welcome: a computer that isn't signed in sees only this ----------------
// 1. Sign in (or make the account)  2. Connect your Notch (when the account has none; Bluetooth set-up)  3. the app.
let welcomeStep = '';            // '' = from the state (not signed in = sign in); 'wait' = connecting; 'connect' = step 2
let signDraft = '';              // the email he typed, kept when switching between Sign in / Create account
function renderWelcome() {
  if (!S) return;
  let el = document.getElementById('welcome');
  const step = welcomeStep === 'wait' ? 'wait'
    : welcomeStep === 'connect' ? (ble.found ? 'found' : 'connect')
      : neverPaired() ? (signCreate ? 'up' : 'in') : '';
  if (!step) { if (el) el.remove(); document.body.classList.remove('welcoming'); return; }
  if (!el) { el = document.createElement('div'); el.id = 'welcome'; el.className = 'welcome'; document.body.appendChild(el); }
  document.body.classList.add('welcoming');
  const why = (step === 'in' || step === 'up') && S.settings.token && S.status.state === 'refused' ? (S.status.error || '') : '';
  if (el.dataset.step === step && el.dataset.why === why) return;   // keep what he's typing
  el.dataset.step = step;
  el.dataset.why = why;
  const top = '<div class="wdrag"></div><div class="wbox"><span class="mark xl" aria-hidden="true"><i></i><i></i></span>';
  const email = S.settings.account && S.settings.account.email;
  if (step === 'wait') {
    el.innerHTML = `${top}<h1 class="wtitle">Connecting…</h1><p class="wlead">Signing this computer in to your Notch.</p></div>`;
    return;
  }
  if (step === 'connect' || step === 'found') {
    const found = step === 'found';
    el.innerHTML = `${top}<div class="wstep">Step 2 of 2</div>
      <h1 class="wtitle">${found ? 'Found your Notch' : 'Connect your Notch'}</h1>
      <p class="wlead">${found ? `<b>${esc(ble.found.name)}</b> is nearby. Notch Desktop gives it your Wi-Fi and adds it to your account: the Wi-Fi password is all you type.`
        : `Turn your Notch on and keep it close to this computer. Its screen says <b>Set me up in Notch app</b>.${S.web && !navigator.bluetooth ? ' Setting it up needs Bluetooth: use Chrome, or Notch Desktop on your computer.' : ''}`}</p>
      <button class="btn primary wide" id="obFind">${found ? 'Set it up' : 'Find my Notch'}</button>
      <button class="link wskip" id="obSkip">Skip for now</button>
      ${email ? `<div class="wfoot">Signed in as ${esc(email)}</div>` : ''}</div>`;
    $('#obFind').onclick = () => (found ? bleSetup() : bleLook(true));
    $('#obSkip').onclick = () => { welcomeStep = ''; renderWelcome(); if (view === 'home') renderHome(); };
    return;
  }
  const up = step === 'up';
  el.innerHTML = `${top}<div class="wstep">${up ? 'Step 1 of 2' : '&nbsp;'}</div>
    <h1 class="wtitle">${up ? 'Make your Notch account' : 'Welcome to Notch'}</h1>
    <p class="wlead">${up ? 'One account for your Notch, and every computer and phone you use with it.'
      : S.web ? 'Sign in to your Notch: your chats, Home, reminders and the robot, from any browser.' : 'Sign in to connect this computer to your Notch. Then it can open apps, find files and do things here when you ask.'}</p>
    <div class="wseg"><button data-signmode="in" class="${up ? '' : 'on'}">Sign in</button><button data-signmode="up" class="${up ? 'on' : ''}">Create account</button></div>
    <input id="obEmail" type="email" placeholder="Email" autocomplete="username" spellcheck="false" value="${esc(signDraft)}">
    ${pwField('obPass', `placeholder="${up ? 'Password (8 characters or more)' : 'Password'}" autocomplete="${up ? 'new-password' : 'current-password'}"`)}
    <div class="serr" id="obErr"${why ? '' : ' hidden'}>${esc(why)}</div>
    <button class="btn primary wide" id="obGo">${up ? 'Create account' : 'Sign in'}</button>
    <div class="wfoot">${S.web ? '' : `Server: <span id="obHost">${esc(hostOf(signAt()))}</span> <button class="link" data-signserver>Change</button> · `}<button class="link" id="obCode">Have a pairing code?</button></div>
    <div class="wcode" id="obCodeBox" hidden><input id="obCodeIn" placeholder="6-digit code" inputmode="numeric" autocomplete="one-time-code" maxlength="9"><button class="btn" id="obCodeGo">Connect</button></div></div>`;
  bindSignIn(el, 'ob', () => { el.dataset.step = ''; renderWelcome(); });
  bindEyes(el);
  $('#obCode').onclick = () => { $('#obCodeBox').hidden = false; $('#obCodeIn').focus(); };
  const code = async () => {
    const r = await notch.redeem(signAt(), $('#obCodeIn').value);
    if (r.error) { $('#obErr').textContent = r.error; $('#obErr').hidden = false; return; }
    welcomeStep = 'wait';
    S = await notch.state();
    renderStatus();
    afterSignIn();
  };
  $('#obCodeGo').onclick = code;
  $('#obCodeIn').onkeydown = (e) => { if (e.key === 'Enter') code(); };
  setTimeout(() => { const f = $(signDraft ? '#obPass' : '#obEmail'); if (f) f.focus(); }, 50);
}

async function confirmSignOut() {
  const who = S.settings.account && S.settings.account.email;
  showModal(`<h2>Sign out?</h2><p>${who ? `This computer leaves ${esc(who)}. ` : ''}Notch can't use it until you sign in again. Your files here stay.</p>
    <div class="actions"><button class="btn" data-x>Cancel</button><button class="btn danger" id="mSignOut">Sign out</button></div>`);
  $('#mSignOut').onclick = async () => {
    closeModal();
    await notch.signOut();
    home.robots = null;
    S = await notch.state();
    renderStatus();
    if (view === 'settings') renderSettings();
    toast('Signed out');
  };
}

// Home when not signed in: nothing (the welcome screen covers the window)
function drawPairCard() {
  const el = $('#hpair');
  if (el) el.innerHTML = '';
}

async function renderHome() {
  if (!S || homeBusy) return;
  homeBusy = true;
  try {
    if (connected()) {
      const needBrief = Date.now() - (home.briefAt || 0) > 10 * 60000;
      const [al, tr, br, rb] = await Promise.all([notch.alerts(), notch.tracking(), needBrief ? notch.server({ type: 'brief' }) : null,
        notch.server({ type: 'robots' })]);
      home.robots = rb && Array.isArray(rb.robots) ? rb.robots : null;     // null: an older server (no such message)
      if (al && Array.isArray(al.items)) home.alerts = al.items;
      if (tr && Array.isArray(tr.reminders)) home.tracking = tr;
      if (br && !br.error) { home.brief = br; home.briefAt = Date.now(); }
      if (home.tracking) {
        home.cachedAt = Date.now();
        store.set('notchHomeCache', JSON.stringify({ at: home.cachedAt, alerts: home.alerts.slice(0, 60), tracking: home.tracking, brief: home.brief }));
      }
    } else if (!home.tracking) {                   // not connected (yet): what Notch told us last time
      try {
        const c = JSON.parse(store.get('notchHomeCache', 'null'));
        if (c && c.tracking) Object.assign(home, { alerts: c.alerts || [], tracking: c.tracking, brief: c.brief || null, cachedAt: c.at });
      } catch { /* nothing kept */ }
    }
    home.files = await notch.files();
  } finally { homeBusy = false; }
  const box = $('#home');
  const typed = $('#haskIn') ? $('#haskIn').value : '';
  if (!$('#hask', box)) {
    box.innerHTML = `<h1 class="greet" id="hgreet"></h1>
      <div class="hstatus" id="hstatus"></div>
      <form class="hask" id="hask"><input id="haskIn" placeholder="Ask Notch anything…" autocomplete="off">
        <button type="submit" class="send" aria-label="Send"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></form>
      <div class="qas" id="qas"></div>
      <div id="hble"></div><div id="hpair"></div><div id="hbrief"></div><div id="approvals"></div><div id="halerts"></div><div id="htrack"></div><div id="hnotes"></div><div id="htoday"></div><div id="hroutines"></div>`;
    $('#haskIn').value = typed;
    $('#hask').onsubmit = async (e) => {         // asking from Home continues the conversation going on now
      e.preventDefault();
      const text = $('#haskIn').value.trim();
      if (!text) return;
      $('#haskIn').value = '';
      await openCurrentChat();
      send(text);
    };
  }
  $('#hgreet').textContent = greeting();
  box.classList.toggle('offline', !connected());   // the controls need Notch: greyed out until it's back
  drawBleCard();
  drawPairCard();
  renderHomeStatus();
  drawQuick();
  drawBrief();
  renderApprovals(S.approvals || []);
  drawAlerts();
  drawTracking();
  $('#htoday').innerHTML = todayHtml();
  $('#hroutines').innerHTML = routinesHtml();
  markUnread();
  $$('[data-open]', box).forEach((b) => { b.onclick = () => { show('chats'); openChat(b.dataset.open); }; });
  $$('[data-routine]', box).forEach((b) => { b.onclick = async () => toast(String(await notch.runRoutine(b.dataset.routine)).slice(0, 120)); });
  bindThumbs($('#htoday'));
}
setInterval(() => { $$('#home time[data-at]').forEach((t) => { t.textContent = when(Number(t.dataset.at)); }); }, 30000);

// ---------------- Chats (the list is in the sidebar, under Home / Files / Automations) ----------------

const chats = { list: [], selected: null, conv: null, q: '', newAt: 0, pins: [], found: null };
const liveChat = () => chats.selected === 'new' || !!(chats.conv && chats.conv.open);

async function loadConversations() {
  if (!connected()) {
    if (!chats.list.length) { try { chats.list = JSON.parse(store.get('notchChatsCache', '[]')) || []; } catch { /* none */ } }
    renderChatList();
    return;
  }
  const r = await notch.conversations();
  if (!r || !Array.isArray(r.items)) return;
  chats.list = r.items;
  store.set('notchChatsCache', JSON.stringify(r.items.slice(0, 80)));
  if (chats.selected === 'new') {               // what he typed in "New chat" is now a conversation on the server
    const cur = chats.list.find((c) => c.open && c.end * 1000 >= chats.newAt - 3000);
    if (cur) { chats.selected = cur.id; chats.conv = { ...cur }; renderChatHead(); }
  } else if (chats.conv) {
    const now = chats.list.find((c) => c.id === chats.conv.id);
    if (now) { chats.conv = { ...chats.conv, ...now }; renderChatHead(); }
  }
  renderChatList();
}

async function loadPins() {
  const r = connected() ? await notch.server({ type: 'pins' }) : null;
  if (r && Array.isArray(r.items)) chats.pins = r.items;
  renderChatList();
  markPinned();
}
function markPinned() {
  if (!chats.conv) return;
  $$('#thread .msg.notch[data-t]').forEach((el) => {
    const on = chats.pins.some((p) => p.conversation === chats.conv.id && Math.abs(p.t - Number(el.dataset.t)) < 0.5);
    el.classList.toggle('pinned', on);
    const b = $('.mpin', el);
    if (b) b.title = on ? 'Unpin' : 'Pin this reply';
  });
}
async function togglePin(conversation, t, text) {
  const had = chats.pins.find((p) => p.conversation === conversation && Math.abs(p.t - t) < 0.5);
  const r = await control(had ? { type: 'unpin', id: had.id } : { type: 'pin', conversation, t, text: String(text).slice(0, 600) }, had ? 'Unpinned' : 'Pinned');
  if (r && Array.isArray(r.items)) { chats.pins = r.items; renderChatList(); markPinned(); }
}

function dayGroup(ms) {
  const d = new Date(ms);
  const start = new Date(); start.setHours(0, 0, 0, 0);
  if (ms >= start.getTime()) return 'Today';
  if (ms >= start.getTime() - 86400e3) return 'Yesterday';
  if (ms >= start.getTime() - 6 * 86400e3) return 'This week';
  return d.getFullYear() === new Date().getFullYear() ? 'Earlier' : String(d.getFullYear());
}

function mark(text, q) {                          // the search words, highlighted
  const t = esc(text);
  if (!q) return t;
  const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').split(/\s+/).filter(Boolean).join('|')})`, 'gi');
  return t.replace(re, '<mark>$1</mark>');
}

function renderChatList() {
  const q = chats.q.trim().toLowerCase();
  const items = chats.list.filter((c) => !q || [c.title, c.preview, c.last].some((x) => String(x || '').toLowerCase().includes(q)));
  const here = view === 'chats';
  let html = '';
  if (!q && chats.pins.length) {
    html += `<div class="cday">Pinned</div>${chats.pins.map((p) => `<div class="prow" data-pconv="${esc(p.conversation)}">
      <button class="popen" title="${esc(p.title || '')}">${ICON.pin}<span>${esc(p.text)}</span></button>
      <button class="icon small" data-unpin="${esc(p.id)}" title="Unpin" aria-label="Unpin">${ICON.x}</button></div>`).join('')}`;
  }
  let last = '';
  for (const c of items) {
    const g = dayGroup(c.end * 1000);
    if (g !== last) { html += `<div class="cday">${g}</div>`; last = g; }
    html += `<button class="crow${here && chats.selected === c.id ? ' on' : ''}" data-id="${esc(c.id)}">
      <div class="ct">${q ? mark(c.title || c.preview || 'Conversation', q) : esc(c.title || c.preview || 'Conversation')}</div>
      <div class="cm">${(c.sources || []).map((x) => SRC_ICON[x] || '').join('')}<span>${esc(g === 'Today' || g === 'Yesterday' ? clock(c.end * 1000) : new Date(c.end * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' }))}</span>${c.open ? '<span class="now">now</span>' : ''}</div></button>`;
  }
  // what was said inside conversations (from the server)
  if (q && chats.found && chats.found.q === chats.q.trim()) {
    const titled = new Set(items.map((c) => c.id));
    const hits = chats.found.items.filter((h) => !titled.has(h.id));
    if (hits.length) {
      html += `<div class="cday">In messages</div>${hits.slice(0, 30).map((h) => `<button class="crow hit${here && chats.selected === h.id ? ' on' : ''}" data-id="${esc(h.id)}">
        <div class="ct">${esc(h.title || 'Conversation')}</div><div class="csnip">${mark(h.snippet, q)}</div></button>`).join('')}`;
    }
  }
  const searching = q.length >= 2 && !(chats.found && chats.found.q === chats.q.trim());
  if (html && !connected()) html = `<p class="hint pad offnote">Offline: the chats from last time</p>${html}`;
  $('#citems').innerHTML = html || `<p class="hint pad">${searching ? 'Searching…' : q ? 'No chats match.' : connected() ? 'No conversations yet.' : 'Not connected to Notch.'}</p>`;
  $$('#citems [data-id]').forEach((b) => { b.onclick = () => { enterChats(); openChat(b.dataset.id); }; });
  $$('#citems [data-pconv] .popen').forEach((b) => { b.onclick = () => { enterChats(); openChat(b.closest('[data-pconv]').dataset.pconv); }; });
  $$('#citems [data-unpin]').forEach((b) => {
    b.onclick = async () => { const r = await control({ type: 'unpin', id: b.dataset.unpin }); if (r && Array.isArray(r.items)) { chats.pins = r.items; renderChatList(); markPinned(); } };
  });
}
let searchTimer = null;
$('#csearch').addEventListener('input', (e) => {
  chats.q = e.target.value;
  renderChatList();
  clearTimeout(searchTimer);
  const q = chats.q.trim();
  if (q.length < 2 || !connected()) return;
  searchTimer = setTimeout(async () => {
    const r = await notch.server({ type: 'conversations_search', q });
    if (r && Array.isArray(r.items) && chats.q.trim() === q) { chats.found = { q, items: r.items }; renderChatList(); }
  }, 260);
});
$('#csearch').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; chats.q = ''; renderChatList(); } });
$('#cnew').onclick = () => { enterChats(); newChat(); };

function renderChatHead() {
  const c = chats.conv;
  const acts = c && chats.selected !== 'new' ? `<div class="cacts">
      <button class="btn small quiet" id="cHand" title="Claude Code (or Codex) on this computer picks this conversation up and keeps going, as a background job">${ICON.brain}Continue in Claude Code</button>
      <button class="icon small" id="cDel" title="Delete this chat" aria-label="Delete this chat"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button></div>` : '';
  $('#chead').innerHTML = chats.selected === 'new' && !c ? '<div class="ctitle"><b>New chat</b></div>'
    : c ? `<div class="ctitle"><b>${esc(c.title || c.preview || 'Conversation')}</b><span class="sub">${esc(new Date(c.start * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}${c.open ? ' · going on now' : ''}</span></div>${acts}` : '';
  const hand = $('#cHand');
  if (hand) {
    hand.onclick = async () => {
      hand.disabled = true;
      toast('Handing it to Claude Code…');
      const r = await control({ type: 'conversation_handoff', id: c.id });
      hand.disabled = false;
      if (r) toast(String(r.text || 'Started').slice(0, 140));
    };
  }
  const del = $('#cDel');
  if (del) {
    del.onclick = () => {
      showModal(`<h2>Delete this chat?</h2><p>“${esc(c.title || 'This conversation')}” is removed from Notch's history, on every device. This can't be undone.</p>
        <div class="actions"><button class="btn" data-x>Cancel</button><button class="btn primary danger-fill" id="mDel">Delete</button></div>`);
      $('#mDel').onclick = async () => {
        closeModal();
        const r = await control({ type: 'conversation_delete', id: c.id }, 'Deleted');
        if (r) { chats.list = chats.list.filter((x) => x.id !== c.id); newChat(); loadConversations(); loadPins(); }
      };
    };
  }
}

async function openChat(id) {
  chats.selected = id;
  renderChatList();
  const r = await notch.conversation(id);
  const c = r && r.conversation;
  if (chats.selected !== id) return;
  chats.conv = c || null;
  $('#thread').innerHTML = '';
  steps.clear();
  renderChatHead();
  if (!c) {
    $('#thread').innerHTML = `<div class="empty"><p>${connected() ? 'Couldn\'t open this chat.' : 'Not connected to Notch, so this chat can\'t be opened right now.'}</p></div>`;
    $('#dock').hidden = true;
    return;
  }
  for (const m of (c && c.messages) || []) {
    if (m.role === 'user') addYou(m.text, m.source === 'voice' ? 'Said out loud' : m.device || (m.source === 'computer' ? 'Typed on a computer' : 'Typed on the phone'), m.source);
    else if (m.role === 'assistant') addNotch(m.text, { t: m.t });
    else {
      const el = document.createElement('div');
      el.className = 'step ok';
      el.innerHTML = `<span class="g">${ICON.ok}</span><div class="t">${esc(m.text)}</div>`;
      place(el);
    }
  }
  markPinned();
  $('#scroll').scrollTop = $('#scroll').scrollHeight;
  $('#dock').hidden = !(c && c.open);
  if (c && c.open) input.focus();
}

function newChat() {
  chats.selected = 'new';
  chats.conv = null;
  chats.newAt = Date.now();
  $('#thread').innerHTML = '';
  steps.clear();
  renderChatHead();
  $('#dock').hidden = false;
  showEmpty();
  renderChatList();
  input.focus();
}

function selectDefaultChat() {
  const cur = chats.list.find((c) => c.open);
  if (cur) openChat(cur.id); else newChat();
}

// switch the main area to the chat pane (without picking a chat)
function enterChats() {
  if (view === 'chats') return;
  view = 'chats';
  for (const [k, sel] of Object.entries(VIEWS)) $(sel).hidden = k !== 'chats';
  $$('#side [data-view]').forEach((b) => b.classList.remove('on'));
}

// the notch's expand button, or asking from Home: the conversation going on now (or a new one)
async function openCurrentChat() {
  enterChats();
  await loadConversations();
  const cur = chats.list.find((c) => c.open);
  if (cur) await openChat(cur.id); else newChat();
}

// ---------------- Files ----------------

const IMG = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const fileUrl = (p) => `file://${encodeURI(String(p).replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
const extOf = (n) => (String(n).match(/\.([a-z0-9]{1,5})$/i) || [, 'file'])[1];
function fileThumb(f) {
  return `<button class="fthumb" draggable="true" data-path="${esc(f.path)}" title="${esc(f.name)}: click to open, drag anywhere">
    ${IMG.test(f.name) ? `<img src="${esc(fileUrl(f.path))}" alt="">` : `<span class="ext">${esc(extOf(f.name))}</span>`}</button>`;
}
function bindThumbs(root) {
  $$('[data-path]', root).forEach((el) => {
    el.onclick = (e) => { if (!e.target.closest('[data-reveal]')) notch.openFile(el.dataset.path); };
    el.ondragstart = (e) => { e.preventDefault(); notch.dragFiles([el.dataset.path]); };
  });
  $$('[data-reveal]', root).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); notch.revealFile(b.dataset.reveal); }; });
  $$('img', root).forEach((img) => img.addEventListener('error', () => { const s = document.createElement('span'); s.className = 'ext'; s.textContent = 'img'; img.replaceWith(s); }));
}

function dropActions(names) {
  const all = (re) => names.every((n) => re.test(n));
  if (all(/\.(png|jpe?g|webp|gif|bmp|heic|heif|avif|tiff?)$/i)) {
    return [['resize:50', 'Half size'], ['resize:1080', '1080 px'], ['resize:2048', '2048 px'], ['to:jpg', 'JPG'], ['to:png', 'PNG'],
      ['to:pdf', names.length > 1 ? 'One PDF' : 'PDF'], ['cutout', 'Remove background'], ['upscale', 'Upscale 2×']];
  }
  if (all(/\.pdf$/i)) return [['summary', 'Summarize'], ['to:jpg', 'Pages to JPG'], ['to:png', 'Pages to PNG']];
  if (all(/\.(docx?|md|txt|log|html?|rtf|odt|epub)$/i)) return [['summary', 'Summarize'], ['to:pdf', 'To PDF'], ['to:docx', 'To Word']];
  if (all(/\.(mp4|mov|m4v|webm|avi|mkv)$/i)) return [['to:mp4', 'MP4'], ['to:mp3', 'Audio only (MP3)'], ['to:gif', 'GIF']];
  if (all(/\.(mp3|m4a|wav|aac|flac|ogg|aiff?)$/i)) return [['to:mp3', 'MP3'], ['to:m4a', 'M4A'], ['to:wav', 'WAV']];
  return [];
}

let dropped = null;
async function renderFiles() {
  const list = await notch.files();
  const box = $('#files');
  box.innerHTML = `<h1 class="ptitle">Files</h1><p class="lead">What Notch made for you. Click to open, drag anywhere.</p>
    <div class="fdrop" id="fdrop"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 19h14"/></svg>
      <div><b>Drop files here</b><span>to resize, convert, remove backgrounds or summarize them</span></div></div>
    <div id="factions"></div>
    ${list.length ? `<div class="flist">${list.map((f) => `<div class="frow" draggable="true" data-path="${esc(f.path)}">
      ${fileThumb(f)}<div class="grow"><b>${esc(f.name)}</b><small>${esc(f.summary || '')} · ${esc(f.dir)}</small></div>
      <time>${esc(ago(f.at))}</time><button class="btn small quiet" data-reveal="${esc(f.path)}">${S.platform === 'darwin' ? 'Show in Finder' : 'Show in folder'}</button></div>`).join('')}</div>`
    : '<p class="hint">Nothing yet. Ask Notch to convert or resize something, or drop files above.</p>'}`;
  bindThumbs(box);
  renderDropActions();
  const zone = $('#fdrop');
  zone.ondragover = (e) => { e.preventDefault(); zone.classList.add('over'); };
  zone.ondragleave = () => zone.classList.remove('over');
  zone.ondrop = (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    const paths = [...(e.dataTransfer.files || [])].map((f) => notch.pathFor(f)).filter(Boolean);
    if (paths.length) { dropped = paths; renderDropActions(); }
  };
}
function renderDropActions() {
  const box = $('#factions');
  if (!box) return;
  if (!dropped) { box.innerHTML = ''; return; }
  const names = dropped.map((p) => p.split(/[\\/]/).pop());
  const acts = dropActions(names);
  box.innerHTML = `<div class="group factions"><div class="row"><div class="grow"><b>${esc(names.length === 1 ? names[0] : `${names.length} files`)}</b></div><button class="btn small quiet" id="fclear">Clear</button></div>
    <div class="row stack"><div class="chips left">${acts.map(([a, l]) => `<button class="chip" data-act="${a}">${esc(l)}</button>`).join('')}</div>
    <form id="fask" class="hask small"><input id="faskIn" placeholder="Or tell Notch what to do with ${names.length === 1 ? 'it' : 'them'}…" autocomplete="off"></form></div></div>`;
  $('#fclear').onclick = () => { dropped = null; renderDropActions(); };
  $$('#factions [data-act]').forEach((b) => {
    b.onclick = async () => {
      const paths = dropped;
      dropped = null;
      renderDropActions();
      toast('Working on it…');
      const r = await notch.dropAction(b.dataset.act, paths);
      if (r && r.ok === false) toast(String(r.output || 'That didn\'t work').slice(0, 140));
      renderFiles();
    };
  });
  $('#fask').onsubmit = async (e) => {
    e.preventDefault();
    const text = $('#faskIn').value.trim();
    if (!text) return;
    const paths = dropped;
    dropped = null;
    renderDropActions();
    toast('Asked Notch');
    await notch.dropAction('ask', paths, text);
  };
}

// ---------------- Automations ----------------

const autos = { items: [], loaded: false };
const DAYS = [['daily', 'Every day', [1, 2, 3, 4, 5, 6, 7]], ['weekdays', 'Weekdays', [1, 2, 3, 4, 5]], ['weekends', 'Weekends', [6, 7]],
  ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d, i) => [String(i + 1), `${d}s`, [i + 1]])];

async function loadAutomations() {
  const r = connected() ? await notch.server({ type: 'automations' }) : null;
  if (r && Array.isArray(r.items)) autos.items = r.items;
  autos.loaded = true;
  drawSchedules();
}

function drawSchedules() {
  const box = $('#schedBox');
  if (!box) return;
  if (box.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;   // filling in the form
  const routines = S.settings.routines || [];
  const list = autos.items.map((a) => row(esc(a.title), a.last_run ? `Last ran ${esc(ago(a.last_run * 1000))}` : a.kind === 'trigger' ? 'Runs when it happens' : 'Hasn\'t run yet',
    `<label class="switch"><input type="checkbox" data-aen="${esc(a.id)}" ${a.enabled ? 'checked' : ''}><span></span></label>
     <button class="btn small" data-arun="${esc(a.id)}">Run now</button><button class="btn danger small" data-adel="${esc(a.id)}">Delete</button>`)).join('')
    || row(`<span class="sub">${!connected() ? 'Connect to Notch to see them.' : autos.loaded ? 'None yet. Add one below, or just tell Notch: “every weekday at 9:30, start work”.' : 'Loading…'}</span>`, '');
  box.innerHTML = `<div class="group-title">Schedules &amp; triggers</div><p class="hint">They run on Notch, so they work even when this window is closed.</p>
    <div class="group">${list}</div>
    <div class="group"><div class="row stack">
      <div class="fline"><select id="aKind"><option value="schedule">At a time</option><option value="trigger">When something happens</option></select>
        <span class="fline" id="aWhen"><select id="aDays">${DAYS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>at<input type="time" id="aTime" value="09:00"></span>
        <span class="fline" id="aOn" hidden>when<select id="aEvent"><option value="print_finished">a print finishes</option><option value="print_error">a printer has a problem</option><option value="whatsapp">a WhatsApp message comes</option></select><input id="aMatch" placeholder="from… (optional)" style="width:140px"></span></div>
      <div class="fline">then<select id="aDo">${routines.length ? '<option value="routine">run a routine</option>' : ''}<option value="open">open</option><option value="say">have Notch say</option><option value="ask">ask Notch</option></select>
        <select id="aRoutine">${routines.map((r) => `<option>${esc(r.name)}</option>`).join('')}</select><input id="aText" class="wide" placeholder="Bambu Studio, a website, a file…" hidden></div>
      <div class="fline end"><button class="btn primary" id="aAdd">Add</button></div></div></div>`;
  const sync = () => {
    const trig = $('#aKind').value === 'trigger';
    $('#aWhen').hidden = trig;
    $('#aOn').hidden = !trig;
    $('#aMatch').hidden = $('#aEvent').value === 'print_error' && false;
    const d = $('#aDo').value;
    $('#aRoutine').hidden = d !== 'routine';
    $('#aText').hidden = d === 'routine';
    $('#aText').placeholder = { open: 'Bambu Studio, a website, a file…', say: 'Time to stretch!', ask: 'What\'s on my calendar today?' }[d] || '';
  };
  ['aKind', 'aDo', 'aEvent'].forEach((id) => { $(`#${id}`).onchange = sync; });
  sync();
  $('#aAdd').onclick = async () => {
    const kind = $('#aKind').value;
    const d = $('#aDo').value;
    const text = $('#aText').value.trim();
    if (d !== 'routine' && !text) { toast(d === 'open' ? 'What should it open?' : 'What should it say?'); return; }
    const action = d === 'routine' ? { type: 'routine', name: $('#aRoutine').value, computer: S.settings.label }
      : d === 'open' ? { type: 'open', target: text, computer: S.settings.label } : { type: d, text };
    const item = kind === 'schedule'
      ? { kind, when: { days: (DAYS.find((x) => x[0] === $('#aDays').value) || DAYS[0])[2], time: $('#aTime').value || '09:00' }, action }
      : { kind, on: $('#aEvent').value, ...($('#aMatch').value.trim() ? { match: $('#aMatch').value.trim() } : {}), action };
    const r = await control({ type: 'automation_save', item }, 'Added');
    if (r && Array.isArray(r.items)) { autos.items = r.items; $('#aAdd').blur(); drawSchedules(); }
  };
  $$('[data-aen]', box).forEach((c) => {
    c.onchange = async () => {
      const a = autos.items.find((x) => x.id === c.dataset.aen);
      const r = await control({ type: 'automation_save', item: { ...a, enabled: c.checked } }, c.checked ? 'On' : 'Off');
      if (r && Array.isArray(r.items)) autos.items = r.items;
    };
  });
  $$('[data-arun]', box).forEach((b) => {
    b.onclick = async () => { b.disabled = true; const r = await control({ type: 'automation_run', id: b.dataset.arun }); b.disabled = false; if (r) toast(String(r.text || 'Done').slice(0, 140)); };
  });
  $$('[data-adel]', box).forEach((b) => {
    b.onclick = async () => { const r = await control({ type: 'automation_delete', id: b.dataset.adel }, 'Deleted'); if (r && Array.isArray(r.items)) { autos.items = r.items; drawSchedules(); } };
  });
}

function renderAutomations() {
  $('#auto').innerHTML = `<h1>Automations</h1><p class="lead">Things Notch does on a schedule or when something happens, routines you start by voice, and rules for new files.</p><div id="schedBox"></div>`
    + RENDER.routines().replace('<h1>Routines</h1>', '<div class="group-title gap">Routines</div>').replace('<p class="lead">', '<p class="hint">')
    + RENDER.watch().replace('<h1>Watched folders</h1>', '<div class="group-title gap">Watched folders</div>').replace('<p class="lead">', '<p class="hint">');
  drawSchedules();
  loadAutomations();
  bindRoutines();
  bindWatch();
}

(async function start() {
  S = await notch.state();
  document.body.classList.add(`platform-${S.platform}`);
  if (S.web) { document.body.classList.add('web'); document.title = 'Notch'; }
  setSide(store.get('notchSideOff', '0') === '1', false);
  renderAll();
  show('home');
  notch.onStatus((st) => { S.status = st; renderStatus(); if (view === 'home') { renderHomeStatus(); drawBleCard(); } });
  notch.onVolume((v) => { S.volume = v; drawVolume(); });
  notch.onActivity(onActivity);
  notch.onApprovals((list) => { S.approvals = list; renderApprovals(list); });
  notch.onState((st) => {
    S = st;
    applyTheme();
    renderStatus();
    if (!$('#settings').hidden && !$('#scontent').contains(document.activeElement)) renderSettings();
    if (view === 'auto' && !$('#auto').contains(document.activeElement)) renderAutomations();
  });
  notch.onTranscript((text) => { setThinking(false); addYou(text, 'Voice'); setThinking(true); });
  if (notch.onPopup) notch.onPopup(showPopup);
  if (notch.onNotifyRules) notch.onNotifyRules((list) => { NR.sources = list; NR.tried = true; if (view === 'settings' && section === 'alerts') renderSettings(); });
  notch.onAlert((a) => { home.alerts = [a, ...home.alerts.filter((x) => x.id !== a.id)].slice(0, 100); if (view === 'home') renderHome(); else markUnread(); });
  notch.onConversationsChanged(() => { loadConversations(); if (view === 'home') renderHome(); });
  notch.onAlertUpdate((a) => { if (!a) return; home.alerts = home.alerts.map((x) => (x.id === a.id ? a : x)); if (view === 'home') drawAlerts(); });
  notch.onPinsChanged(() => loadPins());
  waState = await notch.whatsapp();
  notch.onWhatsapp((w) => { waState = w; if (view === 'settings' && section === 'whatsapp' && !$('#scontent').contains(document.activeElement)) renderSettings(); });
  notch.onAutomationsChanged(() => { if (view === 'auto') loadAutomations(); if (view === 'home') renderHome(); });
  const robotOrQuiet = () => {
    if (view === 'home') { renderHomeStatus(); drawQuick(); }
    if (view === 'settings' && ['general', 'alerts'].includes(section) && !$('#scontent').contains(document.activeElement)) renderSettings();
  };
  notch.onQuiet((q) => { S.status.quiet = q; robotOrQuiet(); });
  notch.onRobot((r) => { S.status.robot = r; robotOrQuiet(); });
  notch.onMeeting((m) => { S.meeting = m; if (view === 'home') drawQuick(); if (m && m.stage === 'done' && view === 'files') renderFiles(); });
  notch.onTrackingChanged(() => { if (view === 'home') renderHome(); });
  notch.onFilesChanged(() => { if (view === 'files') renderFiles(); if (view === 'home') renderHome(); });
  notch.onNav((n) => { if (n && n.view === 'chats') openCurrentChat(); else if (n && n.view) show(n.view); });
  setTimeout(bleAuto, 4000);                       // a new Notch nearby that needs setting up?
  window.addEventListener('focus', () => setTimeout(bleAuto, 500));
})();

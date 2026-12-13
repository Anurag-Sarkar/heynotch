// WhatsApp lives on this computer, not on the Notch server: it's his personal login (PROTOCOL.md section 4).
// Notch Desktop runs the WhatsApp bridge (assets/bin/whatsapp-bridge, a linked device like WhatsApp Web), shows its
// QR code to link, sends each message to the server as it arrives (alerts, watched chats, the morning brief), and
// gives Notch tools to find contacts, read chats and send. Sends always need his OK (the server holds them and puts
// a Send card on his devices). Data: <userData>/whatsapp/ (messages.db, whatsapp.db = the link).
// Settings: whatsapp.enabled. Only one computer should hold WhatsApp.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const readline = require('readline');
const fs = require('fs');
const net = require('net');
const path = require('path');
const sys = require('../sys');
const P = require('./paths');

const defaults = { whatsapp: { enabled: false } };
const events = new EventEmitter();        // 'change' (status) for the window
let app = null;
let child = null;
let port = 0;
let restartTimer = null;
let backoff = 2000;
let stopping = false;
const st = { enabled: false, running: false, linked: false, connected: false, qr: null, qrExpired: false, name: '', jid: '', error: '', available: true };

const dataDir = () => path.join(app.userData, 'whatsapp');
const bin = () => process.env.NOTCH_WA_BRIDGE        // tests: a stand-in bridge
  || path.join(__dirname, '..', '..', 'assets', 'bin', sys.IS_WIN ? 'whatsapp-bridge.exe' : 'whatsapp-bridge')
    .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const enabled = () => !!((app && app.settings().whatsapp) || {}).enabled;

function publicStatus() { return { ...st }; }

let lastSent = '';
function changed() {
  events.emit('change', publicStatus());
  // the server only needs these four; send when they change
  const s = { linked: st.linked, connected: st.connected, name: st.name, jid: st.jid };
  const sig = JSON.stringify(s);
  if (sig !== lastSent && app) {
    lastSent = sig;
    app.event({ event: 'whatsapp_status', ...s });
  }
  if (app && typeof app.toolsChanged === 'function') app.toolsChanged();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

async function api(method, pathname, body) {
  if (!port || !st.running) throw new Error('WhatsApp isn\'t running on this computer.');
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(method === 'POST' ? 60000 : 15000),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { message: text }; }
  if (!res.ok && !(json && typeof json === 'object' && 'success' in json)) throw new Error(json.message || json.error || `WhatsApp said ${res.status}`);
  return json;
}

async function start() {
  if (child || stopping) return;
  if (!fs.existsSync(bin())) {
    st.available = false;
    st.error = 'WhatsApp isn\'t built into this copy of Notch Desktop.';
    changed();
    return;
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  try { port = await freePort(); } catch (e) { st.error = e.message; changed(); return; }
  const c = spawn(bin(), ['--data', dataDir(), '--port', String(port)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child = c;
  st.running = false;
  st.error = '';
  c.stdin.on('error', () => {});
  c.on('error', (e) => { st.error = e.message; changed(); });
  let errTail = '';
  c.stderr.on('data', (b) => { errTail = (errTail + b.toString()).slice(-1500); });
  readline.createInterface({ input: c.stdout }).on('line', (line) => onLine(line));
  c.on('exit', (code) => {
    if (child === c) child = null;
    st.running = false;
    st.connected = false;
    st.qr = null;
    if (stopping || !enabled()) { changed(); return; }
    st.error = `WhatsApp stopped (code ${code}). ${errTail.trim().split('\n').pop() || ''}`.trim();
    changed();
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => { if (enabled()) start(); }, backoff);       // crashed: start again
    backoff = Math.min(backoff * 2, 60000);
  });
}

function onLine(line) {
  if (!line.startsWith('{')) return;
  let m;
  try { m = JSON.parse(line); } catch { return; }
  switch (m.event) {
    case 'ready': st.running = true; backoff = 2000; refreshStatus(); break;
    case 'qr': st.qr = String(m.code || ''); st.qrExpired = false; st.linked = false; st.connected = false; changed(); break;
    case 'qr_timeout': st.qr = null; st.qrExpired = true; changed(); break;          // codes ran out: "Show a new code"
    case 'connected':
      Object.assign(st, { linked: true, connected: true, qr: null, qrExpired: false, error: '', jid: m.jid || st.jid, name: m.name || st.name });
      changed();
      sendChatNames();
      break;
    case 'disconnected':
      st.connected = false;
      if (m.reason === 'replaced') st.error = 'WhatsApp with this same link is open somewhere else (the old Notch server?). Close that one.';
      changed();
      break;
    case 'logged_out':            // unlinked (here or from the phone): the bridge gets a fresh device ready; link() shows a code
      Object.assign(st, { linked: false, connected: false, qr: null, qrExpired: false, name: '', jid: '' });
      changed();
      break;
    case 'message':
      if (app) app.event({ event: 'whatsapp_message', ...pick(m, ['id', 'chat_jid', 'chat_name', 'is_group', 'sender_jid', 'sender_name', 'text', 'media_type', 'time', 'from_me', 'offline']) });
      break;
    case 'error': st.error = String(m.message || 'WhatsApp had a problem.'); changed(); break;
    default:
  }
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

async function refreshStatus() {
  try {
    const s = await api('GET', '/api/status');
    Object.assign(st, { connected: !!s.connected, linked: !!s.logged_in || !!s.connected, jid: s.jid || st.jid, name: s.name || st.name,
      qr: s.qr || null });
  } catch (e) { st.error = e.message; }
  changed();
  if (st.connected) sendChatNames();
}

async function sendChatNames() {
  try {
    const chats = await api('GET', '/api/chats?limit=200');
    const names = (Array.isArray(chats) ? chats : []).map((c) => c.name).filter(Boolean);
    if (names.length && app) app.event({ event: 'whatsapp_chats', names });
  } catch { /* not ready yet */ }
}

function stop() {
  stopping = true;
  clearTimeout(restartTimer);
  const c = child;
  child = null;
  if (c) {
    try { c.stdin.end(); } catch { /* closed */ }
    setTimeout(() => { if (c.exitCode === null) c.kill(); }, 3000).unref();
  }
  st.running = false;
  st.connected = false;
  stopping = false;
}

function sync() {
  st.enabled = enabled();
  if (st.enabled && !child) start();
  else if (!st.enabled && child) { stop(); changed(); }
}

// ---------- what the Settings page does ----------

// A code to scan (after it expired, or after unlinking)
async function link() {
  try { await api('POST', '/api/link'); } catch (e) { st.error = e.message; changed(); }
  return publicStatus();
}

async function logout() {
  try { await api('POST', '/api/logout'); } catch { /* not running */ }
  Object.assign(st, { linked: false, connected: false, name: '', jid: '' });
  changed();
  return publicStatus();
}

// Bring over an existing link (e.g. the bridge folder from the old server: .../whatsapp-bridge/store), so he
// doesn't have to scan again. Copies whatsapp.db (the link) and messages.db (history) into this computer's folder.
async function importFrom(folder) {
  const from = String(folder || '');
  if (!fs.existsSync(path.join(from, 'whatsapp.db'))) return { error: 'That folder has no whatsapp.db in it.' };
  const was = !!child;
  if (was) { stop(); await sys.sleep(1500); }
  fs.mkdirSync(dataDir(), { recursive: true });
  for (const f of ['whatsapp.db', 'messages.db']) {
    const src = path.join(from, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dataDir(), f));
  }
  if (enabled()) start();
  return { ok: true };
}

// ---------- tools for Notch ----------

const fmtTime = (t) => (t ? new Date(t * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const line = (m) => `[${fmtTime(m.time)}] ${m.from_me ? 'Me' : (m.sender_name || 'them')}${m.chat_name && m.is_group ? ` in ${m.chat_name}` : ''}: ${m.text || (m.media_type ? `[${m.media_type}]` : '')}`;

const TOOLS = [
  {
    name: 'whatsapp_search_contacts',
    category: 'WhatsApp',
    description: 'Find people on his WhatsApp by name or number (fuzzy: "mom", part of a name, digits). Returns names, numbers and chat IDs to use with the other WhatsApp tools.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    summary: (a) => `Look up ${a.query} on WhatsApp`,
    async run(a) {
      const r = await api('GET', `/api/contacts?query=${encodeURIComponent(a.query || '')}`);
      const list = Array.isArray(r) ? r : [];
      return list.length ? list.slice(0, 10).map((c) => `${c.name || '?'}  ${c.phone ? `+${c.phone}` : ''}  (${c.jid})`).join('\n') : `No one on WhatsApp matches "${a.query}".`;
    },
  },
  {
    name: 'whatsapp_list_chats',
    category: 'WhatsApp',
    description: 'His WhatsApp chats, newest first, with the last message in each. query filters by chat name (fuzzy).',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } },
    summary: (a) => (a.query ? `WhatsApp chats matching ${a.query}` : 'Recent WhatsApp chats'),
    async run(a) {
      const q = new URLSearchParams({ limit: String(Math.min(Number(a.limit) || 15, 50)), ...(a.query ? { query: a.query } : {}) });
      const r = await api('GET', `/api/chats?${q}`);
      const list = Array.isArray(r) ? r : [];
      return list.length ? list.map((c) => `${c.name || c.jid}${c.is_group ? ' (group)' : ''} · ${fmtTime(c.last_time)}: ${c.last_is_from_me ? 'Me: ' : ''}${String(c.last_message || '').slice(0, 120)}  [${c.jid}]`).join('\n') : 'No chats found.';
    },
  },
  {
    name: 'whatsapp_list_messages',
    category: 'WhatsApp',
    description: 'Read WhatsApp messages: in one chat (chat = its name or ID), and/or containing some text (query). Newest first.',
    input_schema: { type: 'object', properties: { chat: { type: 'string' }, query: { type: 'string' }, limit: { type: 'number' } } },
    summary: (a) => `Read WhatsApp${a.chat ? ` with ${a.chat}` : ''}${a.query ? ` about ${a.query}` : ''}`,
    async run(a) {
      const q = new URLSearchParams({ limit: String(Math.min(Number(a.limit) || 20, 60)), ...(a.chat ? { chat: a.chat } : {}), ...(a.query ? { query: a.query } : {}) });
      const r = await api('GET', `/api/messages?${q}`);
      const list = Array.isArray(r) ? r : [];
      return list.length ? list.map(line).join('\n') : 'No messages found.';
    },
  },
  {
    name: 'whatsapp_send_message',
    category: 'WhatsApp',
    description: 'Send a WhatsApp message from his account. recipient: a name, a phone number with country code (no +), or a chat ID. '
      + 'The first call never sends: it holds the message until he says yes or taps Send.',
    input_schema: { type: 'object', properties: { recipient: { type: 'string' }, message: { type: 'string' } }, required: ['recipient', 'message'] },
    summary: (a) => `Send WhatsApp to ${a.recipient}`,
    async run(a) {
      const r = await api('POST', '/api/send', { recipient: String(a.recipient || ''), message: String(a.message || '') });
      if (r.success === false) throw new Error(r.message || 'Couldn\'t send it.');
      return JSON.stringify({ success: true, message: r.message || 'Sent' });
    },
  },
  {
    name: 'whatsapp_send_file',
    category: 'WhatsApp',
    description: 'Send a file from this computer (a PDF, photo, video…) on WhatsApp. recipient as for whatsapp_send_message; path: the file.',
    input_schema: { type: 'object', properties: { recipient: { type: 'string' }, path: { type: 'string' } }, required: ['recipient', 'path'] },
    summary: (a) => `Send ${path.basename(String(a.path || 'a file'))} to ${a.recipient} on WhatsApp`,
    async run(a, ctx) {
      const file = P.allowed(String(a.path || ''), ctx.settings);
      if (!P.exists(file)) throw new Error(`${P.pretty(file)} doesn't exist.`);
      const r = await api('POST', '/api/send', { recipient: String(a.recipient || ''), message: '', media_path: file });
      if (r.success === false) throw new Error(r.message || 'Couldn\'t send it.');
      return JSON.stringify({ success: true, message: r.message || 'Sent' });
    },
  },
];

// Notch only sees these while WhatsApp is linked and online here
function tools() { return st.connected ? TOOLS : []; }

function init(a) {
  app = a;
  sync();
}

function settingsChanged() { sync(); }

module.exports = [];
module.exports.defaults = defaults;
module.exports.init = init;
module.exports.tools = tools;
module.exports.settingsChanged = settingsChanged;
module.exports.status = publicStatus;
module.exports.events = events;
module.exports.logout = logout;
module.exports.link = link;
module.exports.importFrom = importFrom;
module.exports.stop = stop;
module.exports.announce = () => { lastSent = ''; changed(); };   // after (re)connecting to the server
module.exports._test = { onLine, st, port: () => port };

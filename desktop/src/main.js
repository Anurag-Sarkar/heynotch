// Notch Desktop: gives Notch (the desk robot) hands on this computer.
// Lives in the menu bar / system tray and in the notch pill at the top of the screen (pill.js), keeps a line open
// to the Notch server, runs the tools Notch asks for, asks first for anything risky, and pairs phones.
// The window is the control centre (history, what Notch can do, settings): it doesn't open by itself.
const path = require('path');
const fs = require('fs');
const os = require('os');
const {
  app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, dialog, shell, Notification, nativeTheme, systemPreferences,
  powerMonitor,
} = require('electron');

const sys = require('./sys');
sys.fixPath();
app.setName('Notch Desktop');
if (sys.IS_WIN) app.setAppUserModelId('ai.kokoon.notch.desktop');   // Windows shows notifications only with this
if (process.env.NOTCH_SELFTEST) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'notch-desktop-test-')));

const { Settings, DEFAULT_SERVER } = require('./settings');
const { Connection } = require('./connection');
const { Pill } = require('./pill');
const { Meetings } = require('./meetings');
const tools = require('./tools');
const files = require('./tools/files');
const routines = require('./tools/routines');
const { upscaler } = require('./tools/convert');
const P = require('./tools/paths');
const jobs = tools.loaded.brain || tools.loaded.claude;              // the second brain (Claude Code / Codex)

if (!process.env.NOTCH_SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const VERSION = require('../package.json').version;
const ASSETS = path.join(__dirname, '..', 'assets');
let settings;
let conn;
let win = null;
let tray = null;
let pill = null;
let quitting = false;
let volume = null;              // the robot's volume {level, levels, db}, from the server
let meetings = null;            // meeting notes (meetings.js)

// ---------------- activity (what happened on this computer) ----------------

const activity = [];
let nextEntry = 1;
const tilde = (s) => (typeof s === 'string' ? s.split(os.homedir()).join('~') : s);

function pushActivity(entry) {
  activity.push(entry);
  if (activity.length > 300) activity.splice(0, activity.length - 300);
  send('activity', entry);
}

const log = {
  start({ tool, summary }) {
    const entry = { id: nextEntry++, at: Date.now(), source: 'tool', tool, summary: tilde(summary), status: 'running', result: '' };
    pushActivity(entry);
    return {
      update(patch) {
        Object.assign(entry, patch);
        if (patch.result) entry.result = tilde(String(patch.result).slice(0, 2000));
        send('activity', entry);
        if (patch.status && patch.status !== 'running') updateTray();
      },
    };
  },
};

// ---------------- asking before risky actions ----------------

const approvals = new Map();
let nextApproval = 1;

function approve({ tool, summary, seconds }) {
  return new Promise((resolve) => {
    const id = `ap${nextApproval++}`;
    const expires = Date.now() + seconds * 1000;
    const timer = setTimeout(() => answerApproval(id, false, 'expired'), seconds * 1000);
    approvals.set(id, { resolve, timer, info: { id, tool, summary: tilde(summary), expires } });
    const list = [...approvals.values()].map((a) => a.info);
    send('approvals', list);
    pillApprovals();
    event({ event: 'alert', kind: 'approval', title: `Waiting for your OK on ${settings.get().label}`, text: tilde(summary),
      approval_id: id, expires: expires / 1000 });       // so the phone and the other apps can answer it
    const pillShows = pill && (settings.get().pill || {}).enabled !== false;
    if (!pillShows) showWindow({ inactive: true });
    if (!pillShows && Notification.isSupported()) {
      const n = new Notification({ title: 'Notch wants to…', body: `${tilde(summary)}\nOpen Notch to allow or deny.` });
      n.on('click', () => showWindow());
      n.show();
    }
  });
}

// Approvals that aren't this computer's: Notch about to send a WhatsApp message in his name, or another computer
// waiting. They're on Home in every app; the notch shows them too while he's using this computer.
const remote = new Map();                 // alert id -> {id: 'srv:<alert id>', summary, expires}
function pillApprovals() {
  if (pill) pill.setApprovals([...[...approvals.values()].map((a) => a.info), ...remote.values()]);
}
function remoteApproval(a) {
  if (!a || a.kind !== 'approval' || (a.computer && a.computer === settings.get().label)) return;   // ours: shown already
  if ((a.state && a.state !== 'open') || (a.expires && a.expires * 1000 < Date.now())) {
    if (remote.delete(a.id)) pillApprovals();
    return;
  }
  if (!pill || (settings.get().pill || {}).enabled === false || !pill.userActive()) return;   // not at this computer
  if (conn && conn.elsewhere()) return;                     // he's using another computer: it shows there
  const expires = a.expires ? a.expires * 1000 : Date.now() + 10 * 60000;
  remote.set(a.id, { id: `srv:${a.id}`, tool: a.computer ? 'computer' : 'send',
    summary: a.text ? `${a.title.replace(/\?$/, '')}: “${a.text}”` : a.title, expires });
  setTimeout(() => { if (remote.delete(a.id)) pillApprovals(); }, Math.max(1000, expires - Date.now()));
  pillApprovals();
}
// Tell the server when he's using this computer (keyboard / mouse), so captions show on the computer he's at and
// A notification from a tool (print farm, Kokoon Task, a reminder…): a system pop-up (macOS: top right), or a toast in
// the window if he's looking at it. The server decides which devices get it (notify_rules.py).
function showPopup(p) {
  if (!p) return;
  if (p.kind === 'job' && p.computer && p.computer === settings.get().label) return;   // its own job: already told
  const body = [p.title, p.text].filter(Boolean).join(' — ').slice(0, 300);
  if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) { send('popup', p); return; }
  if (!Notification.isSupported()) { send('popup', p); return; }
  const n = new Notification({ title: String(p.app || 'Notch'), body, silent: false });
  n.on('click', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); send('nav', { view: 'home' }); } });
  n.show();
}

// "this file" means this one. Sent when he comes back to it, when another computer was the current one, and every
// 15 s while he keeps working here. Only the idle time is sent, never what he types.
function startPresence() {
  let sent = 0;
  let away = true;
  const tick = () => {
    if (!conn || conn.status().state !== 'connected') { away = true; return; }
    let idle;
    try { idle = powerMonitor.getSystemIdleTime(); } catch { return; }
    if (idle < 3 && (away || conn.elsewhere() || Date.now() - sent > 15000)) {
      conn.send({ type: 'presence', idle });
      sent = Date.now();
    }
    away = idle >= 30;
  };
  setInterval(tick, 1500).unref();
}

async function answerRemote(alertId, yes) {
  remote.delete(alertId);
  pillApprovals();
  const r = await conn.request({ type: 'alert_action', id: alertId, action: yes ? 'allow' : 'deny' }, 'alert_result', 60000);
  if (pill && (r.error || r.ok === false)) pill.showResult({ title: 'Couldn\'t do that', text: r.error || 'It didn\'t work.', ok: false });
  else if (pill && yes && r.text) pill.showResult({ title: r.text, ok: true });
  return r;
}

function answerApproval(id, yes, why = '') {
  const a = approvals.get(id);
  if (!a) return;
  approvals.delete(id);
  clearTimeout(a.timer);
  a.resolve(!!yes);
  if (why !== 'phone') event({ event: 'alert_resolve', approval_id: id, result: why === 'expired' ? 'expired' : yes ? 'allowed' : 'denied' });
  const list = [...approvals.values()].map((x) => x.info);
  send('approvals', list);
  pillApprovals();
}

// ---------------- what tools get to work with ----------------

// If our own window is in front, hand focus back to the app he was using (before pasting / copying)
async function stepAside() {
  if (pill && pill.isFocused()) {
    pill.blurToApp();
    await sys.sleep(200);
  }
  if (win && win.isFocused()) {
    if (sys.IS_MAC) app.hide(); else win.minimize();
    await sys.sleep(350);
  }
}

const pendingEvents = [];
let asking = 0;                 // questions typed here, in flight (their answer shows as a reply, not a log line)

function event(payload) {
  if (pill && payload && payload.event === 'job_progress') {
    const j = jobs && jobs.jobs && jobs.jobs.get(payload.job_id);
    pill.jobProgress(payload.job_id, payload.text, j ? { task: j.task, brain: brainLabel(j.brain) } : {});
    reportTracking();                               // Home shows what's running
  }
  if (!conn.event(payload)) pendingEvents.push(payload);
}

const brainLabel = (id) => ({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }[id] || 'Claude');

function jobFinished(payload) {
  const ok = payload.ok;
  const who = payload.brain || 'Claude';
  pushActivity({ id: nextEntry++, at: Date.now(), source: 'tool', tool: 'hand_off', status: ok ? 'ok' : 'error',
    summary: `${who} job #${payload.job_id} ${ok ? 'finished' : 'failed'} after ${payload.seconds}s`, result: String(payload.output || '').slice(0, 2000) });
  if (Notification.isSupported()) {
    new Notification({ title: `${who} job #${payload.job_id} ${ok ? 'done' : 'failed'}`, body: String(payload.output || '').slice(0, 200) }).show();
  }
  reportTracking();
  if (pill) pill.jobDone(payload.job_id, { ok, output: String(payload.output || '').slice(0, 600), brain: who, task: payload.task });
  event({ event: 'job_done', ...payload });
}

function context() {
  return {
    settings: settings.get(), log, approve, stepAside, jobFinished, event, ui: pill ? pill.api : null,
    selfName: app.getName(), userName: conn ? conn.user : '', userData: app.getPath('userData'),
    meetings: meetings && meetings.available() ? { start: meetingStart, stop: meetingStop, info: () => meetings.info() } : null,
  };
}

async function runTool(name, args) {
  const r = await tools.call(name, args, context());
  if (r.ok && Array.isArray(r.files) && r.files.length) recordFiles(r.files, r.summary || name);
  return r;
}

// ---------------- files Notch made (the window's Files section) ----------------

let made = null;
const madePath = () => path.join(app.getPath('userData'), 'made.json');
function madeList() {
  if (!made) { try { made = JSON.parse(fs.readFileSync(madePath(), 'utf8')); } catch { made = []; } }
  return made;
}
function recordFiles(list, summary) {
  const all = madeList();
  const at = Date.now();
  for (const f of list) all.push({ path: f, name: path.basename(f), at, summary: String(summary || '').slice(0, 120) });
  if (all.length > 500) all.splice(0, all.length - 500);
  try { fs.writeFileSync(madePath(), JSON.stringify(all)); } catch { /* read-only */ }
  send('files_changed');
}
function filesForWindow() {
  return madeList().filter((f) => { try { return fs.existsSync(f.path); } catch { return false; } })
    .slice(-200).reverse().map((f) => ({ ...f, dir: P.pretty(path.dirname(f.path)) }));
}

// ---------------- what this computer reports for Home ("Keeping track of") ----------------

let trackingTimer = null;
function reportTracking() {
  clearTimeout(trackingTimer);
  trackingTimer = setTimeout(() => {
    if (!conn || conn.status().state !== 'connected') return;
    const kinds = { image: 'image', pdf: 'PDF', document: 'document', model3d: '3D model', video: 'video', audio: 'audio', archive: 'archive', installer: 'installer' };
    const folders = (settings.get().watchRules || []).map((r) => {
      const what = r.match && r.match.kinds && r.match.kinds[0] ? kinds[r.match.kinds[0]] || r.match.kinds[0]
        : r.match && r.match.ext && r.match.ext.length ? `.${r.match.ext.join('/.')} file` : 'file';
      const then = r.action === 'convert' ? `convert to ${String(r.format || '').toUpperCase()}` : r.action === 'open' ? 'open it' : `${r.action} to ${r.to || '?'}`;
      return { id: r.id, title: `New ${what} in ${r.folder}`, detail: r.enabled === false ? `${then} (off)` : then, enabled: r.enabled !== false };
    });
    const running = jobs && jobs.jobs ? [...jobs.jobs.values()].filter((j) => j.status === 'running' || j.status === 'starting') : [];
    conn.event({ event: 'tracking', folders, jobs: running.map((j) => ({ id: j.id, task: String(j.task || '').slice(0, 160), brain: brainLabel(j.brain), status: j.status, line: j.last || '' })) });
  }, 800);
}

// A call from Notch: the pill shows it as a step (and its result, if it made files)
let nextCall = 1;
async function serverCall(name, args) {
  const id = `call${nextCall++}`;
  if (pill) pill.toolStart(id, tools.describe(name, args));
  const r = await runTool(name, args);
  if (pill) pill.toolEnd(id, name, r);
  return r;
}

// ---------------- the robot's volume ----------------

// {level: n} or {step: +1/-1}. Once he stops changing it, Notch says a few words at the new level.
let volumeTest = null;
function setVolume(body) {
  if (!conn || conn.status().state !== 'connected') return false;
  const b = body && body.level != null ? { level: Number(body.level) } : { step: Number(body && body.step) > 0 ? 1 : -1 };
  conn.send({ type: 'volume', ...b });
  clearTimeout(volumeTest);
  volumeTest = setTimeout(() => conn.send({ type: 'volume', test: true }), 700);
  return true;
}

// ---------------- the notch pill's requests ----------------

async function pillAsk(text, shown, snipPath) {
  asking++;
  try {
    const ex = pill.heard(shown || text, 'here');
    let images = null;
    if (snipPath) {
      try {
        const v = await require('./tools/read').forVision(snipPath);
        images = [{ media_type: v.media_type, data: v.data }];
      } catch (e) { pill.settle(ex, `Couldn't read the snip: ${e.message}`, { error: true }); return { error: e.message }; }
    }
    const ans = await conn.ask(text, settings.get().speakTyped, images);
    pill.settle(ex, ans.error || ans.text || '(no answer)', { error: !!ans.error });
    return ans;
  } finally {
    setTimeout(() => { asking--; }, 1500);
  }
}

// liveId: the recording was streamed while he talked (voice_start/voice_chunk): the server only needs "that's it".
// If it lost the stream (e.g. it reconnected meanwhile), the whole recording goes as before.
async function askAudio(b64, onHeard, liveId) {
  if (!(conn.features || []).includes('voice_stream')) liveId = null;
  asking++;
  try {
    const id = liveId || `v${Date.now()}`;
    const answer = new Promise((resolve) => {
      const w = { type: 'answer', resolve };
      w.timer = setTimeout(() => resolve({ error: 'Notch took too long to answer.' }), 180000);
      conn.waiters.push(w);
    });
    const speak = settings.get().speakTyped;
    let t = liveId ? await conn.request({ type: 'voice_end', id, speak }, 'transcript', 30000) : null;
    if (!t || (t.error && /got lost/.test(t.error))) {
      t = await conn.request({ type: 'ask_audio', id, audio: b64, format: 'wav', speak }, 'transcript', 30000);
    }
    if (t.error) return { error: t.error };
    onHeard(t.text);
    return await answer;
  } finally {
    setTimeout(() => { asking--; }, 1500);
  }
}

function voiceStream(type, d) {
  const kind = { voiceStart: 'voice_start', voiceChunk: 'voice_chunk', voiceCancel: 'voice_cancel' }[type];
  if (kind && d && d.id && (conn.features || []).includes('voice_stream')) conn.send({ type: kind, id: String(d.id), ...(kind === 'voice_chunk' ? { pcm: String(d.pcm || '') } : {}) });
}

async function pillAskAudio(b64, liveId) {
  let ex = null;
  const ans = await askAudio(b64, (heard) => { ex = pill.heard(heard || '…', 'here'); }, liveId);
  if (!ex) ex = pill.heard('(voice)', 'here');
  pill.settle(ex, ans.error || ans.text || '(no answer)', { error: !!ans.error });
}

// Files dropped on the pill, and a button picked
async function dropAction(action, paths, text) {
  const n = paths.length;
  const what = n === 1 ? path.basename(paths[0]) : `${n} files`;
  if (action === 'ask') return pillAsk(`${text}\n\nThe files (he dropped them on Notch):\n${paths.join('\n')}`, text);
  if (action === 'summary') {
    return pillAsk(`Read ${n === 1 ? 'this file' : 'these files'} and tell me briefly what ${n === 1 ? 'it says' : 'they say'}:\n${paths.join('\n')}`, `Summarize ${what}`);
  }
  const [kind, arg] = String(action).split(':');
  let tool; let args; let title;
  if (kind === 'resize') {
    tool = 'resize_image';
    args = arg === '50' ? { paths, percent: 50 } : { paths, max_side: Number(arg) };
    title = arg === '50' ? `Resize ${what} to half size` : `Resize ${what} to ${arg} px`;
  } else if (kind === 'to') {
    tool = 'convert_file'; args = { paths, to: arg }; title = `Convert ${what} to ${arg.toUpperCase()}`;
  } else if (kind === 'cutout') {
    tool = 'remove_background'; args = { paths }; title = `Remove the background from ${what}`;
  } else if (kind === 'upscale') {
    tool = 'upscale_image'; args = { paths, scale: 2 }; title = `Upscale ${what} 2×`;
  } else return null;
  const ex = pill.heard(title, 'here');
  const id = `local${nextCall++}`;
  pill.toolStart(id, title);
  const r = await runTool(tool, args);
  pill.toolEnd(id, tool, { ...r, summary: title.replace(/^(\w+)/, (w) => ({ Resize: 'Resized', Convert: 'Converted', Remove: 'Removed', Upscale: 'Upscaled' }[w] || w)) });
  pill.settle(ex, r.ok ? '' : r.output, { error: !r.ok });
  return r;
}

// What tool modules get at start (background work: watched folders, clipboard history, local apps)
const appApi = {
  settings: () => settings.get(),
  setSettings: (patch) => applySettings(patch),
  event,
  log,
  get userData() { return app.getPath('userData'); },
  toolsChanged: () => { if (conn) conn.updateTools(); send('state', state()); },
  runTool,
};

// ---------------- snip and ask ----------------

// Drag a box around anything on screen (macOS's own screenshot picker), then ask Notch about it in the notch.
// On Windows the whole screen is taken.
let snipping = false;
async function snipAndAsk() {
  if (snipping || !pill) return;
  snipping = true;
  try {
    pill.closeTransient();
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) win.hide();   // out of the way of what he snips
    const file = path.join(os.tmpdir(), `notch-snip-${Date.now()}.png`);
    if (sys.IS_MAC) {
      await sys.sleep(150);
      await sys.run('screencapture', ['-i', '-x', '-t', 'png', file], { timeout: 180000 });
      if (!fs.existsSync(file)) return;                          // he pressed Esc
      await sys.sleep(200);                                      // the picker closes and gives the keyboard back first
    } else {
      const { desktopCapturer, screen } = require('electron');
      const d = screen.getPrimaryDisplay();
      const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
      const [src] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
      if (!src) return;
      fs.writeFileSync(file, src.thumbnail.toPNG());
    }
    pill.showSnip(file);
  } catch (e) {
    console.error('snip:', e);
  } finally {
    snipping = false;
  }
}

// ---------------- meeting notes ----------------

async function meetingStart(title) {
  // the microphone prompt comes from Notch Desktop itself (the recorder inherits it); system audio asks on first use
  if (sys.IS_MAC) { try { await systemPreferences.askForMediaAccess('microphone'); } catch { /* not asked */ } }
  const r = meetings.start({ title });
  if (!r.ok && Notification.isSupported()) new Notification({ title: 'Couldn\'t record the meeting', body: r.error }).show();
  return r;
}
function meetingStop() { return meetings.stop(); }

// ---------------- window, tray ----------------

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function overlay() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { color: dark ? '#141413' : '#FAF9F7', symbolColor: dark ? '#ECEAE4' : '#1A1A19', height: 44 };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 720, minWidth: 720, minHeight: 520, show: false, title: 'Notch',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141413' : '#FAF9F7',
    titleBarStyle: sys.IS_MAC ? 'hiddenInset' : 'hidden',
    ...(sys.IS_MAC ? { trafficLightPosition: { x: 18, y: 16 } } : { titleBarOverlay: overlay() }),
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      if (sys.IS_MAC && app.dock) app.dock.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  // Bluetooth: no chooser window, Notch Desktop picks the Notch itself (see bleScan)
  win.webContents.on('select-bluetooth-device', (event, devices, callback) => {
    event.preventDefault();
    if (!bleWait || bleWait.done) { callback(''); return; }
    bleWait.callback = callback;
    const d = devices.find((x) => /^Notch-/i.test(x.deviceName || '')) || devices[0];   // already filtered by service
    if (d) { bleWait.done = true; clearTimeout(bleWait.timer); callback(d.deviceId); }
  });
}

// ---------------- Bluetooth: a new Notch nearby that needs setting up (firmware ble_setup.h) ----------------
// The page asks Web Bluetooth for a device with Notch's set-up service; this runs that with a "user gesture" (Web
// Bluetooth needs one) and answers the chooser by itself: the first Notch found, or nothing after `ms`.
let bleWait = null;
async function bleScan(ms = 8000) {
  if (!win || win.isDestroyed()) return { error: 'No window.' };
  if (bleWait && !bleWait.done) return { error: 'Already looking.' };
  const w = bleWait = { done: false, callback: null };
  w.timer = setTimeout(() => { if (!w.done) { w.done = true; if (w.callback) w.callback(''); } }, ms);
  try {
    return await win.webContents.executeJavaScript('window.notchBleRequest()', true);
  } catch (e) {
    return { error: String((e && e.message) || e) };
  } finally {
    w.done = true;
    clearTimeout(w.timer);
  }
}
function bleFound(r) {
  if (!r || !Notification.isSupported() || (win && win.isVisible() && win.isFocused())) return;
  const n = new Notification({ title: 'A new Notch is nearby', body: `${r.name || 'Notch'} needs setting up. Click to set it up.` });
  n.on('click', () => showWindow({ view: 'home' }));
  n.show();
}

function showWindow({ inactive = false, view = '' } = {}) {
  if (!win || win.isDestroyed()) createWindow();
  if (sys.IS_MAC && app.dock) app.dock.show();
  const reveal = () => {
    if (inactive) win.showInactive(); else { win.show(); win.focus(); }
    if (view) send('nav', { view });
  };
  if (win.webContents.isLoading()) win.once('ready-to-show', () => setTimeout(reveal, 50)); else reveal();
}

function statusLine() {
  const s = conn.status();
  if (settings.get().paused) return 'Paused: Notch can\'t use this computer';
  return {
    connected: `Connected to Notch${s.deviceOnline ? '' : ' (robot offline)'}`,
    connecting: 'Connecting to Notch…',
    refused: 'Notch refused the connection',
    offline: 'Can\'t reach Notch',
    idle: 'Not connected',
  }[s.state];
}

function updateTray() {
  if (!tray) return;
  const paused = settings.get().paused;
  const undo = files.undoLabel();
  tray.setToolTip(`Notch: ${statusLine()}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: statusLine(), enabled: false },
    { type: 'separator' },
    { label: 'Open Notch', click: () => showWindow({ view: 'home' }) },
    { label: volume ? `Robot volume: ${volume.level} of ${volume.levels}` : 'Robot volume', enabled: !!volume && conn.status().state === 'connected',
      submenu: [{ label: 'Louder', click: () => setVolume({ step: 1 }) }, { label: 'Quieter', click: () => setVolume({ step: -1 }) }] },
    ...(pill ? [{ label: 'Show the notch', accelerator: pill.shortcutLabel || undefined, click: () => pill.openGlance(true) },
      { label: 'Quiet (no captions)', type: 'checkbox', checked: !!(settings.get().pill || {}).quiet,
        click: (it) => applySettings({ pill: { ...(settings.get().pill || {}), quiet: it.checked } }) }] : []),
    ...(pill ? [{ label: 'Snip and ask', accelerator: pill.snipLabel || undefined, click: () => snipAndAsk() }] : []),
    ...(meetings && meetings.available() ? [meetings.recording()
      ? { label: `Stop recording the meeting (${Math.max(1, Math.round((meetings.info().seconds || 0) / 60))} min)`, click: () => meetingStop() }
      : { label: 'Record a meeting', enabled: !(meetings.cur && !['done', 'error'].includes(meetings.cur.stage)), click: () => meetingStart() }] : []),
    { type: 'separator' },
    { label: 'Robot microphone off', type: 'checkbox', checked: !!(conn.robot && conn.robot.muted),
      enabled: conn.status().state === 'connected', click: (it) => conn.send({ type: 'robot', mute: it.checked }) },
    { label: quietLabel(), enabled: conn.status().state === 'connected', submenu: [
      { label: 'For 1 hour', click: () => setQuiet(Date.now() / 1000 + 3600) },
      { label: 'Until tomorrow morning', click: () => setQuiet(tomorrowMorning()) },
      { label: 'Off', enabled: quietOn(), click: () => setQuiet(0) }] },
    { label: paused ? 'Resume' : 'Pause', click: () => applySettings({ paused: !paused }) },
    { label: undo ? `Undo: ${undo}` : 'Nothing to undo', enabled: !!undo, click: () => files.undoLast().then(updateTray) },
    { type: 'separator' },
    { label: 'Quit Notch Desktop', click: () => { quitting = true; app.quit(); } },
  ]));
}

const quietOn = () => !!(conn.quiet && conn.quiet.until > Date.now() / 1000);
function quietLabel() {
  if (!quietOn()) return 'Quiet hours';
  const t = new Date(conn.quiet.until * 1000);
  return `Quiet until ${t.toDateString() === new Date().toDateString() ? '' : 'tomorrow '}${t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}
function tomorrowMorning() {
  const t = new Date();
  if (t.getHours() >= 5) t.setDate(t.getDate() + 1);
  t.setHours(8, 0, 0, 0);
  return t.getTime() / 1000;
}
function setQuiet(until) { conn.send({ type: 'quiet', until }); }

function createTray() {
  const icon = nativeImage.createFromPath(path.join(ASSETS, sys.IS_MAC ? 'trayTemplate.png' : 'tray.png'));
  if (sys.IS_MAC) icon.setTemplateImage(true);
  tray = new Tray(icon);
  if (!sys.IS_MAC) tray.on('click', () => showWindow());
  updateTray();
}

// ---------------- settings changes ----------------

const RECONNECT_KEYS = ['serverUrl', 'token', 'device', 'label'];
const TOOL_KEYS = ['tools', 'paused', 'routines', 'localApps', 'snippets'];

function applySettings(patch) {
  const before = settings.get();
  const after = settings.set(patch);
  if (RECONNECT_KEYS.some((k) => before[k] !== after[k])) conn.restart();
  else if (TOOL_KEYS.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))) conn.updateTools();
  if (JSON.stringify(before.watchRules) !== JSON.stringify(after.watchRules)) reportTracking();
  if (before.openAtLogin !== after.openAtLogin && !process.env.NOTCH_SELFTEST) {
    app.setLoginItemSettings({ openAtLogin: !!after.openAtLogin, openAsHidden: true, args: sys.IS_WIN ? ['--hidden'] : [] });
  }
  if (before.theme !== after.theme) nativeTheme.themeSource = after.theme || 'system';
  for (const m of Object.values(tools.loaded)) {
    if (typeof m.settingsChanged === 'function') try { m.settingsChanged(after, before); } catch (e) { console.error(e); }
  }
  if (pill) pill.settingsChanged(after, before);
  updateTray();
  send('state', state());
  return state();
}

function detected() {
  const s = settings.get();
  return {
    pandoc: sys.which('pandoc', s.pandocPath),
    ffmpeg: sys.which('ffmpeg', s.ffmpegPath),
    realesrgan: sys.which('realesrgan-ncnn-vulkan', (s.upscaler || {}).realesrganPath),
    upscaler: upscaler(s).kind,
    brains: jobs && typeof jobs.detect === 'function' ? jobs.detect(s)
      : { brains: [{ id: 'claude', label: 'Claude Code', plan: 'Claude', path: sys.which('claude', (s.claude || {}).path) }], chosen: 'claude' },
  };
}

function permissions() {
  if (!sys.IS_MAC) return {};
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screen: systemPreferences.getMediaAccessStatus('screen'),
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
  };
}

function localStatus() {
  const m = tools.loaded.localapps;
  try { return m && typeof m.status === 'function' ? m.status() : []; } catch { return []; }
}

function state() {
  return {
    version: VERSION,
    platform: process.platform,
    settings: settings.get(),
    status: conn.status(),
    catalog: tools.catalog(settings.get()),
    activity: activity.slice(-150),
    approvals: [...approvals.values()].map((a) => a.info),
    detected: detected(),
    permissions: permissions(),
    undo: files.undoLabel(),
    localApps: localStatus(),
    jobs: jobs && jobs.jobs ? [...jobs.jobs.values()].slice(-8).map((j) => ({ id: j.id, task: j.task, status: j.status, brain: j.brain })) : [],
    pillShortcut: pill ? pill.shortcutLabel : '',
    snipShortcut: pill ? pill.snipLabel : '',
    volume,
    meeting: meetings ? meetings.info() : null,
    meetingsAvailable: !!(meetings && meetings.available()),
    defaultServer: DEFAULT_SERVER,
    selftest: !!process.env.NOTCH_SELFTEST,
  };
}

// ---------------- pairing ----------------

async function pairCode() {
  const r = await conn.request({ type: 'pair_code' }, 'pair_code');
  if (r.error) return r;
  const dark = nativeTheme.shouldUseDarkColors;
  const qr = await require('qrcode').toDataURL(r.link, {
    margin: 1, width: 360, errorCorrectionLevel: 'M',
    color: { dark: dark ? '#ECEAE4' : '#1A1A19', light: dark ? '#1C1C1B' : '#FFFFFF' },
  });
  return { ...r, qr };
}

// Connect this computer to a Notch server somewhere else (a website) with a code from it
async function redeem(address, code) {
  let base = String(address || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  if (!String(code || '').trim()) return { error: 'Enter the code.' };
  if (!/^https?:\/\//i.test(base)) base = (/^(localhost|127\.|192\.168\.|10\.)/.test(base) ? 'http://' : 'https://') + base;
  try {
    const res = await fetch(`${base}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ code: String(code || '').trim(), name: settings.get().label, kind: 'desktop' }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { error: body.detail || `The server said ${res.status}.` };
    applySettings({ serverUrl: base, token: body.token, deviceId: body.device_id || '' });
    return { ok: true };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'No answer from that address.' : e.message };
  }
}

// Sign in to (or make) a Notch account: this computer becomes one of the account's devices
async function signIn(address, email, password, create) {
  let base = String(address || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  if (!/^https?:\/\//i.test(base)) base = (/^(localhost|127\.|192\.168\.|10\.)/.test(base) ? 'http://' : 'https://') + base;
  if (!String(email || '').trim() || !password) return { error: 'Enter your email and password.' };
  try {
    const res = await fetch(`${base}/api/account/${create ? 'signup' : 'login'}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ email: String(email).trim(), password, name: settings.get().label, kind: 'desktop' }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.token) return { error: body.detail || `The server said ${res.status}.` };
    const account = { email: (body.account && body.account.email) || String(email).trim().toLowerCase(), owner: !!(body.account && body.account.owner) };
    applySettings({ serverUrl: base, token: body.token, session: body.session || '', account, deviceId: body.device_id || '' });
    return { ok: true, email: account.email };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'No answer from Notch. Check your internet connection.' : e.message };
  }
}

// Sign out: this computer leaves the account (the server forgets its token) and the sign-in ends
async function signOut() {
  const s = settings.get();
  if (conn.status().state === 'connected' && s.deviceId) conn.send({ type: 'revoke', id: s.deviceId, revoke: s.deviceId });
  if (s.session) {
    try {
      await fetch(`${String(s.serverUrl).replace(/\/+$/, '')}/api/account/logout`, {
        method: 'POST', headers: { authorization: `Bearer ${s.session}` }, signal: AbortSignal.timeout(8000),
      });
    } catch { /* offline: the token is forgotten here anyway */ }
  }
  await new Promise((r) => setTimeout(r, 300));
  applySettings({ token: '', session: '', account: null, deviceId: '' });
  return { ok: true };
}

// ---------------- IPC from the window ----------------

function setupIpc() {
  ipcMain.handle('state:get', () => state());
  ipcMain.handle('settings:set', (_e, patch) => applySettings(patch));
  ipcMain.handle('approval', (_e, id, yes) => answerApproval(id, yes));
  ipcMain.handle('ask', async (_e, text) => {
    asking++;
    const ex = pill ? pill.heard(text, 'window') : null;
    try {
      const ans = await conn.ask(text, settings.get().speakTyped);
      if (pill) pill.settle(ex, ans.error || ans.text || '', { error: !!ans.error });
      return ans;
    } finally {
      setTimeout(() => { asking--; }, 1500);
    }
  });
  ipcMain.handle('voice:start', (_e, id) => voiceStream('voiceStart', { id }));
  ipcMain.handle('voice:chunk', (_e, id, pcm) => voiceStream('voiceChunk', { id, pcm }));
  ipcMain.handle('voice:cancel', (_e, id) => voiceStream('voiceCancel', { id }));
  ipcMain.handle('voice:end', async (_e, id, b64) => {
    let ex = null;
    const ans = await askAudio(b64, (heard) => { send('transcript', heard); if (pill) ex = pill.heard(heard, 'window'); }, id);
    if (pill && ex) pill.settle(ex, ans.error || ans.text || '', { error: !!ans.error });
    return ans;
  });
  ipcMain.handle('ask:audio', async (_e, b64) => {
    let ex = null;
    const ans = await askAudio(b64, (heard) => { send('transcript', heard); if (pill) ex = pill.heard(heard, 'window'); });
    if (pill && ex) pill.settle(ex, ans.error || ans.text || '', { error: !!ans.error });
    return ans;
  });
  ipcMain.handle('history', async () => conn.request({ type: 'history', limit: 80 }, 'history'));
  ipcMain.handle('pair:code', () => pairCode());
  ipcMain.handle('pair:redeem', (_e, address, code) => redeem(address, code));
  ipcMain.handle('account:signin', (_e, address, email, password, create) => signIn(address, email, password, !!create));
  ipcMain.handle('account:signout', () => signOut());
  ipcMain.handle('devices', () => conn.request({ type: 'devices' }, 'devices'));
  ipcMain.handle('devices:revoke', (_e, id) => conn.request({ type: 'revoke', id }, 'devices'));
  ipcMain.handle('reconnect', () => { conn.restart(); return state(); });
  ipcMain.handle('undo', async () => { const r = await files.undoLast(); updateTray(); send('state', state()); return r; });
  ipcMain.handle('routine:run', async (_e, name) => {
    const r = (settings.get().routines || []).find((x) => x.name === name);
    if (!r) return 'No such routine.';
    const entry = log.start({ tool: 'run_routine', summary: `Run routine "${name}"` });
    try {
      const out = await routines.runRoutine(r, context());
      entry.update({ status: 'ok', result: out });
      return out;
    } catch (e) {
      entry.update({ status: 'error', result: e.message });
      return e.message;
    }
  });
  ipcMain.handle('folders:add', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory', 'multiSelections'] });
    if (r.canceled) return state();
    const folders = [...new Set([...(settings.get().folders || []), ...r.filePaths.map(P.pretty)])];
    return applySettings({ folders });
  });
  ipcMain.handle('pick:folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? '' : P.pretty(r.filePaths[0]);
  });
  ipcMain.handle('pick:file', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    return r.canceled ? '' : r.filePaths[0];
  });
  ipcMain.handle('permissions:open', (_e, which) => {
    if (sys.IS_MAC) {
      const pane = { accessibility: 'Privacy_Accessibility', screen: 'Privacy_ScreenCapture', microphone: 'Privacy_Microphone' }[which];
      if (which === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
      if (which === 'microphone') systemPreferences.askForMediaAccess('microphone');
      if (pane) shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    }
    return state();
  });
  ipcMain.handle('open:logs', () => shell.openPath(path.join(app.getPath('userData'), 'claude_jobs')));
  ipcMain.handle('pill:peek', () => { if (pill) pill.openGlance(true); });
  ipcMain.handle('volume:set', (_e, body) => setVolume(body));
  // Home and Chats: straight from the server
  const ask = (msg, type) => (conn.status().state === 'connected' ? conn.request(msg, type, 15000) : Promise.resolve({ error: 'Not connected' }));
  ipcMain.handle('conversations', () => ask({ type: 'conversations', limit: 150 }, 'conversations'));
  ipcMain.handle('conversation', (_e, id) => ask({ type: 'conversation', id }, 'conversation'));
  ipcMain.handle('alerts', () => ask({ type: 'alerts', limit: 100 }, 'alerts'));
  ipcMain.handle('tracking', () => ask({ type: 'tracking' }, 'tracking'));
  // The controls (PROTOCOL.md section 3): one door, only these messages, each with the reply it waits for
  const REPLY = { track: 'track_result', alert_action: 'alert_result', quiet: 'quiet_state', alert_prefs: 'quiet_state',
    automations: 'automations', automation_save: 'automations', automation_delete: 'automations', automation_run: 'automation_result',
    robot: 'robot', conversations_search: 'conversations_search', pins: 'pins', pin: 'pins', unpin: 'pins',
    conversation_delete: 'conversation_deleted', conversation_handoff: 'handoff_result', brief: 'brief',
    robot_ticket: 'robot_ticket', robots: 'robots', robot_release: 'robots', robot_claim: 'robots',
    voices: 'voices', voice_sample: 'voice_sample', voice_set: 'voice_set',
    notify_rules: 'notify_rules', notify_rule_set: 'notify_rules' };
  const SLOW = { automation_run: 90000, conversation_handoff: 90000, alert_action: 60000 };
  ipcMain.handle('server', (_e, msg) => {
    const type = msg && REPLY[msg.type];
    if (!type) return { error: 'Not something the window can ask.' };
    const m = { ...msg };
    if (m.type === 'conversation_handoff' && !m.computer) m.computer = settings.get().label;
    return conn.status().state === 'connected' ? conn.request(m, type, SLOW[m.type] || 15000) : { error: 'Not connected to Notch.' };
  });
  ipcMain.handle('snip', () => snipAndAsk());
  ipcMain.handle('ble:scan', (_e, ms) => bleScan(Math.min(Math.max(Number(ms) || 8000, 2000), 30000)));
  ipcMain.handle('ble:found', (_e, r) => bleFound(r));
  // WhatsApp on this computer (tools/whatsapp.js)
  const wa = () => tools.loaded.whatsapp;
  const waStatus = async () => {
    const s = wa() ? wa().status() : { available: false };
    return { ...s, qrImage: s.qr ? await require('qrcode').toDataURL(s.qr, { margin: 1, width: 320, errorCorrectionLevel: 'M' }) : null };
  };
  ipcMain.handle('whatsapp:status', () => waStatus());
  ipcMain.handle('whatsapp:enable', (_e, on) => { applySettings({ whatsapp: { ...(settings.get().whatsapp || {}), enabled: !!on } }); return waStatus(); });
  ipcMain.handle('whatsapp:logout', async () => { if (wa()) await wa().logout(); return waStatus(); });
  ipcMain.handle('whatsapp:link', async () => { if (wa()) await wa().link(); return waStatus(); });
  ipcMain.handle('whatsapp:import', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the old WhatsApp bridge folder (the one with whatsapp.db)', properties: ['openDirectory'] });
    if (r.canceled || !wa()) return { canceled: true };
    return wa().importFrom(r.filePaths[0]);
  });
  if (wa() && wa().events) wa().events.on('change', async () => send('whatsapp', await waStatus()));
  ipcMain.handle('meeting:start', (_e, title) => meetingStart(title));
  ipcMain.handle('meeting:stop', () => meetingStop());
  // Files
  ipcMain.handle('files:list', () => filesForWindow());
  ipcMain.handle('files:open', (_e, p) => { if (madeList().some((f) => f.path === p)) shell.openPath(p); });
  ipcMain.handle('files:reveal', (_e, p) => { if (madeList().some((f) => f.path === p)) shell.showItemInFolder(p); });
  ipcMain.on('files:drag', (e, list) => {
    const paths = (list || []).filter((p) => madeList().some((f) => f.path === p));
    if (!paths.length) return;
    let icon = nativeImage.createEmpty();
    try { icon = nativeImage.createFromPath(paths[0]).resize({ width: 64 }); } catch { /* not an image */ }
    if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(ASSETS, 'icon.png')).resize({ width: 48 });
    e.sender.startDrag({ file: paths[0], files: paths, icon });
  });
  ipcMain.handle('drop:action', (_e, action, paths, text) => {
    const list = (paths || []).filter((p) => typeof p === 'string' && p);
    if (!list.length) return { ok: false, output: 'No files.' };
    P.grant(list);
    return dropAction(action, list, text);
  });
}

// ---------------- start ----------------

app.whenReady().then(async () => {
  settings = new Settings();
  if (process.env.NOTCH_SERVER) settings.data.serverUrl = process.env.NOTCH_SERVER;
  else if (process.env.NOTCH_SELFTEST) settings.data.serverUrl = 'http://127.0.0.1:9';   // never the real Notch
  nativeTheme.themeSource = settings.get().theme || 'system';
  files.initUndo(path.join(app.getPath('userData'), 'undo.json'));
  if (jobs && typeof jobs.init === 'function') jobs.init(path.join(app.getPath('userData'), 'claude_jobs'), appApi);

  pill = new Pill({
    preload: path.join(__dirname, 'pill-preload.js'),
    settings: () => settings.get(),
    hooks: {
      ask: (text, snipPath) => pillAsk(text, snipPath ? `${text}  · about a snip` : undefined, snipPath),
      snip: () => snipAndAsk(),
      meetingStop: () => meetingStop(),
      askAudio: (b64, liveId) => pillAskAudio(b64, liveId),
      voice: (type, d) => voiceStream(type, d),
      approval: (id, yes) => (String(id).startsWith('srv:') ? answerRemote(String(id).slice(4), yes) : answerApproval(id, yes)),
      undo: async () => { const r = await files.undoLast(); updateTray(); send('state', state()); return r; },
      open: () => showWindow({ view: 'chats' }),          // the notch's expand button: the chat going on now
      dropAction,
      volume: (body) => setVolume(body),
      setPill: (patch) => applySettings({ pill: { ...(settings.get().pill || {}), ...patch } }),
      elsewhere: () => !!(conn && conn.elsewhere()),      // he's at another computer right now
      log: (text) => pushActivity({ id: nextEntry++, at: Date.now(), source: 'notch', kind: 'session', summary: text }),
    },
  });
  conn = new Connection({
    settings, version: VERSION, tools: () => tools.definitions(settings.get()), onCall: serverCall,
  });
  startPresence();
  conn.on('status', (s) => {
    if (s.state === 'connected') {
      while (pendingEvents.length) conn.event(pendingEvents.shift());
      reportTracking();
      if (tools.loaded.whatsapp) tools.loaded.whatsapp.announce();
      conn.request({ type: 'history', limit: 24 }, 'history').then((r) => pill.seedRecent(r && r.messages)).catch(() => {});
    }
    pill.s.connected = s.state === 'connected';
    pill.s.user = conn.user || '';
    pill.s.robot = !!s.deviceOnline;
    pill.push();
    updateTray();
    send('status', s);
  });
  conn.on('alert', (a) => { send('alert', a); remoteApproval(a); });
  conn.on('alert_update', (m) => { send('alert_update', m.alert); remoteApproval(m.alert); });
  conn.on('popup', (p) => showPopup(p));
  conn.on('notify_rules', (m) => send('notify_rules', m.sources || []));
  conn.on('automations_changed', () => send('automations_changed'));
  conn.on('pins_changed', () => send('pins_changed'));
  conn.on('quiet', (q) => { send('quiet', q); updateTray(); });
  conn.on('robot', (r) => { send('robot', r); updateTray(); });
  // the phone (or Home) answered an approval / stopped a job / switched a folder rule on this computer
  conn.on('approval_answer', (m) => answerApproval(String(m.id || ''), !!m.yes, 'phone'));
  conn.on('job_stop', (m) => { runTool('stop_job', { job_id: Number(m.id) }).then(() => reportTracking()).catch(() => {}); });
  conn.on('rule_toggle', (m) => {
    const rules = settings.get().watchRules || [];
    if (rules.some((r) => r.id === m.id)) applySettings({ watchRules: rules.map((r) => (r.id === m.id ? { ...r, enabled: !!m.enabled } : r)) });
  });
  conn.on('meeting_status', (m) => meetings.status(m));
  meetings = new Meetings({
    conn, userData: app.getPath('userData'),
    onFile: (file, summary) => recordFiles([file], summary),
    notify: (title, body) => { if (Notification.isSupported()) { const n = new Notification({ title, body }); n.on('click', () => shell.openPath(meetings.info().file)); n.show(); } },
  });
  let lastStage = '';
  meetings.on('change', (m) => {
    send('meeting', m);
    pill.meeting(m);
    if (m && m.stage !== lastStage) { lastStage = m.stage; updateTray(); }
  });
  meetings.on('tick', (m) => { send('meeting', m); pill.meeting(m); });
  conn.on('conversations_changed', () => send('conversations_changed'));
  conn.on('tracking_changed', () => send('tracking_changed'));
  conn.on('volume', (v) => {
    if (!v || !v.levels) return;
    volume = { level: v.level, levels: v.levels, db: v.db };
    send('volume', volume);
    if (pill) { pill.s.volume = volume; pill.push(); }
    updateTray();
  });
  conn.on('activity', (m) => {
    // what Notch hears / says / does elsewhere; skip what this window already shows its own way
    const text = String(m.text || '');
    const own = `${settings.get().device || 'desktop'}__`;
    if (m.kind === 'result' || m.kind === 'session' || text.startsWith(own)) return;
    if (m.kind === 'heard' && text.startsWith(`(typed on ${settings.get().label})`)) return;
    if (m.kind === 'notch' && asking > 0) return;
    // the notch pill decides whether this is a conversation about the computer (captions) or not (nothing)
    if (m.kind === 'heard') pill.heard(text, text.startsWith('(typed on ') ? 'phone' : 'voice');
    else if (m.kind === 'notch' && !text.startsWith('(on its own)') && !text.startsWith('(timer set')) pill.reply(text);
    else if (m.kind === 'ignored') pill.ignored();
    pushActivity({ id: nextEntry++, at: Date.now(), source: 'notch', kind: m.kind, summary: text.slice(0, 1500), time: m.time });
  });
  nativeTheme.on('updated', () => {
    if (sys.IS_WIN && win && !win.isDestroyed()) win.setTitleBarOverlay(overlay());
    send('theme', nativeTheme.shouldUseDarkColors);
  });

  setupIpc();
  tools.initAll(appApi);
  await pill.start();
  if (process.env.NOTCH_SELFTEST) {
    createWindow();
    conn.start();
    require('./selftest').run({ app, win, settings, conn, runTool, state, pill, dropAction, approve });
    return;
  }
  createTray();
  conn.start();
  // Notch lives in the notch and the menu bar; the window opens the first time, or when he asks for it
  if (settings.firstRun || !settings.get().token || process.argv.includes('--window')) showWindow();   // not signed in: show it
  else if (sys.IS_MAC && app.dock) app.dock.hide();
});

app.on('activate', () => showWindow());
app.on('second-instance', () => showWindow());
// On quit: stop second-brain jobs (nobody would hear their result) and local apps' servers
let cleanedUp = false;
app.on('before-quit', (e) => {
  quitting = true;
  if (cleanedUp) return;
  cleanedUp = true;
  e.preventDefault();
  if (pill) pill.stop();
  if (meetings) meetings.shutdown();
  const L = tools.loaded;
  const stops = [L.brain && L.brain.stopAll && L.brain.stopAll(), L.localapps && L.localapps.stop && L.localapps.stop(),
    L.watch && L.watch.stop && L.watch.stop(), L.whatsapp && L.whatsapp.stop && L.whatsapp.stop()];
  Promise.race([Promise.allSettled(stops.map((p) => Promise.resolve(p))), sys.sleep(2500)]).finally(() => app.quit());
});
app.on('window-all-closed', () => { /* keep running in the menu bar */ });

// The notch pill: Notch's face on the screen. It hugs the MacBook notch (a pill at the top centre elsewhere and
// on Windows), stays quiet during normal conversation, and opens only when there's something to see or do:
// captions for computer jobs, "drop the files here", a quick choice, an approval, a result to drag out, a card
// to read. Click it (or press the shortcut) to peek at the last few exchanges and type or talk a follow-up.
//
// This file is the main-process side: the window, where it sits, and the state. renderer/pill.* draws it.
const path = require('path');
const readline = require('readline');
const { execFile, spawn } = require('child_process');
const {
  app, BrowserWindow, screen, ipcMain, globalShortcut, nativeImage, shell, powerMonitor, clipboard, dialog,
} = require('electron');
const sys = require('./sys');
const P = require('./tools/paths');

// Only computer talk shows here: a tool running on this computer, or a question that mentions it. The one follow-up
// that shows too is his ANSWER when Notch asked him something about it ("Which photos?"), within a minute.
// Normal talk after a job stays on the robot (it never chains: that kept every chat on screen after one job).
const FOLLOW_MS = 60 * 1000;
const SESSION_MS = 3 * 60 * 1000;     // a chat typed in the notch stays open this long after the last message
// The window is always this wide (the widest the pill gets, 384, plus its curved shoulders) and only its height
// changes. Moving or resizing a window sideways makes macOS show the old picture at the new spot for a frame, and
// the pill jumps. Clicks go straight through the empty sides (see updateIgnore), so the menu bar still works.
const FIXED_W = 384 + 22;
// Option+Z: one hand, like Cmd+Space. (Option+Space is ChatGPT's launcher.) If it's taken, the next one is tried.
const SHORTCUTS = sys.IS_MAC ? ['Alt+Z', 'Alt+Shift+Space', 'Control+Alt+Space'] : ['Control+Alt+Space', 'Control+Alt+N'];
// snip and ask: the same key with Shift (drag a box around something on screen, then ask about it)
const SNIP_SHORTCUTS = sys.IS_MAC ? ['Alt+Shift+Z', 'Control+Alt+S'] : ['Control+Alt+Shift+Space', 'Control+Alt+S'];
const ACTIVE_S = 180;                 // "he's at this computer": any input in the last 3 minutes
const COMPUTER_WORDS = /\b(laptop|desktop|computer|mac|macbook|screen|pc|finder|explorer|downloads|folder|my files?)\b/i;
const READABLE = /(https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.[a-z]{2,}|\+?\d[\d ()-]{8,}\d|```/i;
const LIST_LINE = /^\s*([-*•]|\d+[.)])\s+/gm;
const UNDOABLE = new Set(['move_files', 'organize_folder', 'trash_files', 'rename_file', 'make_folder']);

const tidyHeard = (t) => String(t || '')
  .replace(/\s{2,}\(\d+(\.\d+)?s of audio.*\)\s*$/s, '')
  .replace(/^\(typed on [^)]*\)\s*/, '')
  .replace(/^\s*(hey|hi|okay|ok)[ ,]+notch[,.!?]*\s*/i, '')
  .trim();
const tidyReply = (t) => String(t || '')
  .replace(/\s{2,}\(thinking .*$/s, '')
  .replace(/^\[[a-z]+\]\s*/i, '')
  .replace(/\[[a-z][a-z ]{0,40}\]\s*/g, '')
  .trim();
const readable = (t) => READABLE.test(t) || (String(t).match(LIST_LINE) || []).length >= 3;

// Where the notch is (macOS 12+ tells us), so the pill lines up with it exactly
async function notchScreens() {
  if (!sys.IS_MAC) return [];
  const js = `ObjC.import('AppKit');
const out = []; const ss = $.NSScreen.screens;
for (let i = 0; i < ss.count; i++) {
  const s = ss.objectAtIndex(i); const f = s.frame; let top = 0, l = 0, r = 0;
  try { top = s.safeAreaInsets.top; } catch (e) {}
  try { l = s.auxiliaryTopLeftArea.size.width; r = s.auxiliaryTopRightArea.size.width; } catch (e) {}
  out.push({ x: f.origin.x, w: f.size.width, h: f.size.height, top, l, r });
}
JSON.stringify(out);`;
  try {
    const r = await sys.run('osascript', ['-l', 'JavaScript', '-'], { input: js, timeout: 8000 });
    return JSON.parse(r.stdout || '[]');
  } catch {
    return [];
  }
}

class Pill {
  constructor({ preload, settings, hooks }) {
    this.preload = preload;
    this.settings = settings;            // () => current settings
    this.hooks = hooks;                  // {ask, askAudio, approval, undo, open, dropAction}
    this.win = null;
    this.geo = { notch: false, notchW: 0, barH: 0, platform: process.platform };
    this.display = null;
    this.n = 1;
    this.s = {
      requests: [],                      // approvals / file drops / choices waiting for him
      ex: null,                          // the current exchange: {heard, reply, computer, visible, steps}
      result: null,                      // a finished job's card
      card: null,                        // something to read (show_on_screen)
      drop: null,                        // files he dropped on Notch, waiting for "what to do"
      peek: false,                       // the chat: last few exchanges + the box to type or talk
      glance: false,                     // the small face you get by clicking the notch (with a box to write in)
      session: null,                     // the chat typed here: {started, last}; only its messages are shown
      user: '',
      dot: false,                        // an answer worth reading, waiting behind the eyes
      jobs: [],                          // second-brain jobs running here
      recent: [],                        // the last few exchanges, for the peek
      busy: false,                       // a question typed here, in flight
      volume: null,                      // the robot's volume {level, levels, db}
      snip: null,                        // a part of the screen he snipped, waiting for his question: {path}
      meeting: null,                     // a meeting being recorded / written up (meetings.js info())
      focus: 0,                          // bumped to put the cursor in the text box
      connected: false,
    };
    this.lastComputer = 0;               // when the last computer talk ended...
    this.lastAsked = false;              // ...and whether Notch's reply asked him something (then his answer shows)
    this.open = [];                      // questions still waiting for their reply
    this.inMeeting = false;
    this.held = false;
    this.timers = {};
    this.waiting = new Map();            // request id -> resolve
    this.finishTimers = new Map();       // exchange id -> timer: finishes an exchange whose answer never came
    this.finishMs = 60000;
  }

  // ---------------- window ----------------

  async start() {
    const notches = await notchScreens();
    this.place(notches);
    screen.on('display-metrics-changed', async () => this.place(await notchScreens()));
    screen.on('display-added', async () => this.place(await notchScreens()));
    screen.on('display-removed', async () => this.place(await notchScreens()));
    this.setupIpc();
    this.registerShortcut();
    this.meetingTimer = setInterval(() => this.checkMeeting(), 20000);
    this.checkMeeting();
    this.watchClicks();
    this.introduce();
  }

  // ---------------- a click anywhere else closes it ----------------
  // The pill floats over other apps without taking the keyboard, so macOS doesn't tell it about clicks elsewhere
  // (it only gets "blur" after it was clicked). A tiny helper (src/native/clicks.swift) reports every click.
  watchClicks() {
    if (!sys.IS_MAC || process.env.NOTCH_SELFTEST) return;
    const bin = path.join(__dirname, '..', 'assets', 'bin', 'notch-clicks').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    let child;
    try { child = spawn(bin, [], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return; }
    this.clickWatcher = child;
    child.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const parts = line.split(' ');
      if (parts[0] === 'd') { this.dragAt(Number(parts[1]), Number(parts[2])); return; }
      if (parts[0] === 'u') { setTimeout(() => { this.dragNear = false; this.updateIgnore(); }, 400); return; }
      const [x, y] = parts.map(Number);
      if (Number.isFinite(x) && Number.isFinite(y)) this.outsideClick(x, y);
    });
    child.on('exit', () => {
      this.clickWatcher = null;
      if (!this.stopping) setTimeout(() => this.watchClicks(), 5000);   // crashed: try again
    });
  }

  // the mouse is held down and moving (maybe dragging a file): near the pill, let the pill take the drop
  dragAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !this.win || this.win.isDestroyed()) return;
    const r = this.shapeRect(80);
    const near = x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    if (near !== !!this.dragNear) { this.dragNear = near; this.updateIgnore(); }
  }

  outsideClick(x, y) {
    if (!this.isOpen() || !this.win || this.win.isDestroyed()) return;
    if (Date.now() - (this.openedAt || 0) < 300) return;          // the click that opened it, reported late
    const b = this.shapeRect(4);
    if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) return;     // on the pill itself
    this.send('pill:blur');               // the page closes what should close (not approvals / the drop zone)
  }

  // The first time: a card saying where Notch lives now
  introduce() {
    const p = this.settings().pill || {};
    if (p.introduced || process.env.NOTCH_SELFTEST || p.enabled === false) return;
    const key = sys.IS_MAC ? '⌥Z (Option+Z)' : 'Ctrl+Alt+Space';
    setTimeout(() => {
      this.showCard({
        title: 'Notch lives up here now',
        text: 'Talk to Notch as usual. When you ask for something on this computer, it shows up here: what it heard, what '
          + `it's doing, and the result.\n\nClick the eyes or press ${key} to type or talk.\nDrop files on the eyes to resize, `
          + 'convert or summarize them.\nThe full window is in the menu bar: Open Notch.',
      });
      this.hooks.setPill({ introduced: true });
    }, 1500);
  }

  place(notches) {
    const displays = screen.getAllDisplays();
    let d = screen.getPrimaryDisplay();
    let n = null;
    for (const disp of displays) {
      const m = notches.find((x) => x.top > 0 && Math.abs(x.w - disp.bounds.width) < 2 && Math.abs(x.h - disp.bounds.height) < 2);
      if (m) { d = disp; n = m; break; }
    }
    this.display = d;
    const barH = sys.IS_MAC ? Math.max(22, d.workArea.y - d.bounds.y) : 0;
    this.geo = n
      ? { notch: true, notchW: Math.round(d.bounds.width - n.l - n.r), notchH: Math.round(n.top), centre: d.bounds.x + n.l + (d.bounds.width - n.l - n.r) / 2, platform: process.platform }
      : { notch: false, notchW: 0, notchH: sys.IS_MAC ? barH : 0, centre: d.bounds.x + d.bounds.width / 2, platform: process.platform };
    this.geo.side = this.side();
    if (!this.win || this.win.isDestroyed()) this.create();
    this.push();
  }

  create() {
    const win = new BrowserWindow({
      ...this.winBounds(40), show: false,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: true,
      roundedCorners: false, title: 'Notch',
      acceptFirstMouse: true,            // a click on the pill works straight away, even when another app is in front
      ...(sys.IS_MAC ? { type: 'panel' } : { thickFrame: false }),
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    // 'status': above the menu bar, but BELOW the layer macOS draws dragged files on (so a file you drag onto the
    // pill stays visible) and below menus that drop down from the menu bar
    win.setAlwaysOnTop(true, 'status');
    if (sys.IS_MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.loadFile(path.join(__dirname, 'renderer', 'pill.html'));
    win.setIgnoreMouseEvents(true, { forward: true });      // until the pointer is over the pill (see updateIgnore)
    this.taking = false;
    win.webContents.on('did-finish-load', () => this.push());
    win.webContents.on('will-navigate', (e) => e.preventDefault());      // a dropped file must never replace the pill
    // Losing focus = he clicked somewhere else, so it closes. But macOS also blurs the pill for a moment while it's
    // opening (making it the key window), and we blur it ourselves when it closes: those mustn't close a pill
    // that has just opened. So: only a blur that lasts, and not in the first moments after opening.
    win.on('blur', () => {
      clearTimeout(this.blurTimer);
      if (this.selfBlur) { this.selfBlur = false; return; }
      this.blurTimer = setTimeout(() => {
        if (!this.win || this.win.isDestroyed() || this.win.isFocused()) return;
        if (Date.now() - this.openedAt < 600 || Date.now() < (this.graceUntil || 0)) return;
        this.send('pill:blur');
      }, 120);
    });
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
    this.win = win;
  }

  // Where the notch sits: 'top' (centre of the top edge, over the MacBook notch) or 'right' (against the right edge
  // of the screen, a third of the way down, so it doesn't cover browser tabs). Settings > Notch > Position.
  side() { return ((this.settings().pill || {}).position === 'right') ? 'right' : 'top'; }

  // The window for a pill of height h. It's always FIXED_W wide; the pill is drawn centred in it (top) or against
  // its right edge (right), and the empty part lets clicks through.
  winBounds(h) {
    const height = Math.max(1, Math.ceil(h));
    if (this.geo.side === 'right') {
      const wa = this.display.workArea;
      return { x: wa.x + wa.width - FIXED_W, y: wa.y + Math.round(wa.height / 3), width: FIXED_W, height };
    }
    return { x: Math.round(this.geo.centre - FIXED_W / 2), y: this.display.bounds.y, width: FIXED_W, height };
  }

  // The drawing side says how big the pill is now; the window follows (top centre, over the notch)
  // w: how wide the pill itself is now (for hit-testing); h: how tall the window must be
  resize(w, h) {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    if (!w || !h) { this.shape = { w: 0, h: 0 }; if (win.isVisible()) win.hide(); return; }
    this.shape = { w: Math.ceil(w), h: Math.ceil(h) };
    const bounds = this.winBounds(h);
    const now = win.getBounds();
    if (now.x !== bounds.x || now.y !== bounds.y || now.width !== bounds.width || now.height !== bounds.height) win.setBounds(bounds);
    if (!win.isVisible()) win.showInactive();
  }

  // The pill's own rectangle on screen (not the window's empty sides)
  shapeRect(margin = 0) {
    const w = (this.shape && this.shape.w) || 0;
    const h = (this.shape && this.shape.h) || 0;
    const b = this.winBounds(h);
    if (this.geo.side === 'right') return { x: b.x + b.width - w - margin, y: b.y - margin, w: w + margin, h: h + margin * 2 };
    return { x: this.geo.centre - w / 2 - margin, y: b.y, w: w + margin * 2, h: h + margin };
  }

  // Mouse events: taken while the pill is open, while the pointer is over it, or while a file is being dragged
  // near it (so it can be dropped on the eyes); otherwise they pass straight through to whatever is underneath.
  updateIgnore() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const take = this.isOpen() || !!this.mouseInside || !!this.dragNear;
    if (take === this.taking) return;
    this.taking = take;
    win.setIgnoreMouseEvents(!take, { forward: true });
  }

  send(channel, data) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, data);
  }

  view() {
    const st = this.settings();
    const p = st.pill || {};
    if (this.geo.side !== this.side()) {             // the position setting changed: move there now
      this.geo = { ...this.geo, side: this.side() };
      setImmediate(() => { if (this.shape && this.shape.w) this.resize(this.shape.w, this.shape.h); });
    }
    return {
      ...this.s,
      geo: this.geo,
      idleEyes: p.enabled !== false && !!p.idleEyes,
      enabled: p.enabled !== false,
      quiet: this.quiet(),
      shortcut: this.shortcutLabel || '',
    };
  }

  isOpen() {
    const s = this.s;
    return !!(s.requests.length || s.drop || s.snip || s.card || s.peek || s.glance || s.result || (s.ex && s.ex.visible));
  }

  push() {
    const open = this.isOpen();
    if (open && !this.wasOpen) this.openedAt = Date.now();     // just opened: ignore stray blurs / the opening click
    this.wasOpen = open;
    this.send('pill:state', this.view());
    this.updateIgnore();
    // closed again: hand the keyboard back to his app (a click on the pill had made it the key window)
    if (!open && this.isFocused()) { this.selfBlur = true; this.win.blur(); }
  }

  // He just used the pill (dropped files on it): make it the key window, so a click anywhere else closes it
  focusPill() {
    if (!this.win || this.win.isDestroyed()) return;
    if (!this.win.isVisible()) this.win.showInactive();
    this.win.focus();
  }

  blurToApp() {                        // before typing into his app: our pill mustn't hold the keyboard
    if (this.win && !this.win.isDestroyed() && this.win.isFocused()) this.win.blur();
  }

  isFocused() { return !!(this.win && !this.win.isDestroyed() && this.win.isFocused()); }

  // ---------------- what decides whether captions show ----------------

  userActive() {
    try { return powerMonitor.getSystemIdleTime() < ACTIVE_S; } catch { return true; }
  }

  quiet() {
    const p = this.settings().pill || {};
    return !!p.quiet || (p.quietInMeetings !== false && this.inMeeting);
  }

  checkMeeting() {
    // Zoom's meeting / screen-share helpers. (Teams and Meet don't have a tell-tale process; "Quiet" covers those.)
    const done = (yes) => { if (yes !== this.inMeeting) { this.inMeeting = yes; this.push(); } };
    if (sys.IS_MAC) execFile('pgrep', ['-x', 'CptHost|aomhost'], (err) => done(!err));
    else if (sys.IS_WIN) {
      execFile('tasklist', ['/FI', 'IMAGENAME eq CptHost.exe', '/NH'], { windowsHide: true },
        (err, out) => done(!err && /CptHost/i.test(String(out))));
    }
  }

  captions() { return ((this.settings().pill || {}).captions) || 'computer'; }

  showFor(ex, hint) {
    if (ex.source === 'here') return true;
    if (ex.source === 'window') return false;      // asked in the window: the window shows it (steps still show here)
    const mode = this.captions();
    if (mode === 'never' || this.quiet() || ex.source === 'phone') return false;
    if (!this.userActive()) return false;
    if (this.hooks.elsewhere && this.hooks.elsewhere()) return false;   // he's at another computer: it shows there
    return mode === 'always' || hint;
  }

  // ---------------- the conversation ----------------

  // Exchanges can overlap: he may keep talking while a job runs here. Every question stays "open" until its
  // reply arrives; a job in progress keeps the screen, and talk meanwhile goes to the history, not over it.
  heard(text, source = 'voice') {
    const heard = tidyHeard(text);
    if (!heard) return null;
    const cur = this.s.ex;
    const busy = cur && cur.computer && !cur.done;
    const follow = this.lastAsked && Date.now() - this.lastComputer < FOLLOW_MS;
    const words = COMPUTER_WORDS.test(heard);
    const ex = { id: this.n++, heard, reply: '', source, at: Date.now(), computer: source === 'here', steps: [],
      thinking: true, done: false, visible: false, words };
    ex.visible = this.showFor(ex, words || follow);
    if (follow && source !== 'here') this.lastAsked = false;      // that was his answer: the window is used up
    this.open.push(ex);
    if (this.open.length > 8) this.open.shift();
    if (busy && source !== 'here') { this.push(); return ex; }   // the job on screen stays on screen
    this.s.ex = ex;
    if (this.s.peek) ex.visible = true;            // the chat is open: everything shows there
    else if (ex.visible) this.s.glance = false;
    clearTimeout(this.timers.collapse);
    this.timers.stale = setTimeout(() => {
      this.open = this.open.filter((x) => x !== ex);
      if (this.s.ex === ex && !ex.done) { this.s.ex = null; this.push(); }
    }, 10 * 60000);
    this.push();
    return ex;
  }

  ignored() {                              // the last thing heard wasn't meant for Notch
    const ex = [...this.open].reverse().find((x) => !x.computer);
    if (!ex) return;
    this.open = this.open.filter((x) => x !== ex);
    if (this.s.ex === ex) { this.s.ex = null; this.push(); }
  }

  // Which question a reply answers: the server says how long it thought, so match the question asked that long ago
  owner(text) {
    const m = /\(thinking (\d+) ms/.exec(String(text));
    if (!this.open.length) return null;
    if (!m) return this.open[this.open.length - 1];
    const asked = Date.now() - Number(m[1]);
    return this.open.reduce((best, x) => (Math.abs(x.at - asked) < Math.abs(best.at - asked) ? x : best));
  }

  reply(text, opts = {}) {
    return this.settle(this.owner(text), text, opts);
  }

  // The answer to one exchange (when we know which: asked here, in the window, or dropped files)
  settle(ex, text, { error = false } = {}) {
    const reply = tidyReply(text);
    if (!ex || ex.done) return;              // nothing asked (Notch speaking on its own): stays off the screen
    clearTimeout(this.finishTimers.get(ex.id));
    this.finishTimers.delete(ex.id);
    this.open = this.open.filter((x) => x !== ex);
    Object.assign(ex, { reply, error, thinking: false, done: true, doneAt: Date.now() });
    if (ex !== this.s.ex) {                  // an answer to something said while a job was on screen
      this.remember(ex);
      if (readable(reply) && this.captions() !== 'never' && this.userActive()) this.s.dot = true;
      this.push();
      return;
    }
    if (ex.computer || ex.words) {           // computer talk: if Notch asked him something, his answer shows too
      this.lastComputer = Date.now();
      this.lastAsked = /\?\s*(\(.*\))?\s*$/.test(reply);
    }
    this.remember(ex);
    if (!ex.visible) {
      if (readable(reply) && this.captions() !== 'never' && this.userActive()) this.s.dot = true;
    } else {
      this.collapseLater(Math.min(reply.length * 35, 6000) + 4500 + Math.min(reply.length * 25, 7000));
    }
    this.push();
  }

  remember(ex) {
    if (!ex.reply) return;
    this.s.recent.push({ id: ex.id, heard: ex.heard, reply: ex.reply, at: ex.at, computer: ex.computer, error: !!ex.error });
    if (this.s.recent.length > 40) this.s.recent.splice(0, this.s.recent.length - 40);
    if (this.sessionLive() && ex.at >= this.s.session.started) this.s.session.last = Date.now();
  }

  // ---------------- the chat typed here ----------------
  // Writing in the notch starts a chat. It shows only its own messages, and it's still there when you open the
  // notch again within 3 minutes of the last message; after that the notch is back to the face.
  sessionLive() {
    const s = this.s.session;
    return !!s && Date.now() - s.last < SESSION_MS;
  }

  startSession() {
    if (!this.sessionLive()) this.s.session = { started: Date.now() - 1, last: Date.now() };
    else this.s.session.last = Date.now();
  }

  seedRecent(history) {                 // the server's last few lines, so the peek isn't empty after a restart
    if (this.s.recent.length || !Array.isArray(history)) return;
    const out = [];
    for (const m of history.slice(-16)) {
      if (m.role === 'user') out.push({ id: this.n++, heard: tidyHeard(m.text), reply: '', at: 0 });
      else if (out.length && !out[out.length - 1].reply) out[out.length - 1].reply = tidyReply(m.text);
    }
    this.s.recent = out.filter((x) => x.heard && x.reply).slice(-8);
    this.push();
  }

  collapseLater(ms) {
    clearTimeout(this.timers.collapse);
    this.timers.collapse = setTimeout(() => {
      if (this.held) { this.collapseLater(2500); return; }
      if (this.s.ex && this.s.ex.done) this.s.ex.visible = false;
      this.push();
    }, ms);
  }

  // A tool ran here because Notch asked: that makes it a computer conversation
  toolStart(callId, summary) {
    let ex = this.s.ex;
    const newer = [...this.open].reverse().find((x) => !x.done);       // the question waiting for an answer now
    if (!ex || (ex.done && Date.now() - (ex.doneAt || 0) > 3000) || (newer && newer !== ex && newer.at > ex.at)) {
      ex = newer || { id: this.n++, heard: '', reply: '', source: 'unknown', at: Date.now(), steps: [], thinking: true, done: false };
      if (!this.open.includes(ex)) this.open.push(ex);
      this.s.ex = ex;
    }
    clearTimeout(this.finishTimers.get(ex.id));
    ex.computer = true;
    if (!ex.visible && this.captions() !== 'never' && !this.quiet()) ex.visible = true;
    if (ex.visible) this.s.peek = false;
    ex.steps.push({ id: callId, title: summary, status: 'running' });
    clearTimeout(this.timers.collapse);
    this.push();
  }

  toolEnd(callId, name, res) {
    const ex = this.s.ex;
    const step = ex && ex.steps.find((s) => s.id === callId);
    if (step) step.status = res.ok ? 'ok' : 'error';
    if (ex && !ex.done && !ex.steps.some((s) => s.status === 'running')) {
      clearTimeout(this.finishTimers.get(ex.id));
      this.finishTimers.set(ex.id, setTimeout(() => {
        this.finishTimers.delete(ex.id);
        if (ex.done || ex.steps.some((s) => s.status === 'running')) return;
        Object.assign(ex, { thinking: false, done: true, doneAt: Date.now() });
        this.open = this.open.filter((x) => x !== ex);
        if (this.s.ex === ex) this.collapseLater(3000);
        this.push();
      }, this.finishMs));
    }
    const files = (res.files || []).filter(Boolean);
    if (res.ok && (files.length || UNDOABLE.has(name))) {
      this.showResult({ title: res.summary || name.replace(/_/g, ' '), files, undo: UNDOABLE.has(name), ok: true });
    }
    this.push();
  }

  showResult({ title, files = [], text = '', undo = false, ok = true }) {
    this.s.result = {
      id: this.n++, title, ok, undo, text: String(text || '').slice(0, 600),
      files: files.slice(0, 50).map((f) => ({ path: f, name: path.basename(f), image: /\.(png|jpe?g|webp|gif|bmp|heic|avif|tiff?)$/i.test(f) })),
    };
    clearTimeout(this.timers.result);
    const linger = () => {
      this.timers.result = setTimeout(() => {
        if (this.held) { linger(); return; }
        this.s.result = null;
        this.push();
      }, 15000);
    };
    linger();
    this.push();
  }

  // ---------------- jobs (second brain) ----------------

  jobProgress(id, line, info = {}) {
    let j = this.s.jobs.find((x) => x.id === id);
    if (!j) { j = { id, task: info.task || '', brain: info.brain || 'Claude', line: '' }; this.s.jobs.push(j); }
    if (info.task) j.task = info.task;
    if (line) j.line = String(line).slice(0, 140);
    this.push();
  }

  jobDone(id, { ok, output, brain, task }) {
    this.s.jobs = this.s.jobs.filter((x) => x.id !== id);
    this.showResult({ title: `${brain || 'Claude'} ${ok ? 'finished' : 'couldn\'t finish'}${task ? `: ${String(task).slice(0, 60)}` : ''}`,
      text: output, ok });
  }

  // ---------------- asking him through the screen ----------------

  request(req, seconds) {
    return new Promise((resolve) => {
      const id = req.id || `rq${this.n++}`;
      const r = { ...req, id, expires: Date.now() + seconds * 1000 };
      this.s.requests.push(r);
      this.s.peek = false;
      this.s.glance = false;
      const timer = setTimeout(() => this.finish(id, { timeout: true }), seconds * 1000);
      this.waiting.set(id, (v) => { clearTimeout(timer); resolve(v); });
      this.push();
    });
  }

  finish(id, value) {
    const done = this.waiting.get(id);
    this.s.requests = this.s.requests.filter((r) => r.id !== id);
    this.waiting.delete(id);
    if (done) done(value);
    this.push();
  }

  askFiles({ purpose, kinds, multiple, seconds }) {
    return this.request({ type: 'files', purpose, kinds, multiple }, seconds);
  }

  askChoice({ question, options, seconds }) {
    return this.request({ type: 'choice', question, options }, seconds);
  }

  showCard({ title, text }) {
    this.s.card = { id: this.n++, title, text };
    clearTimeout(this.timers.card);
    this.timers.card = setTimeout(() => { this.s.card = null; this.push(); }, 5 * 60000);
    this.push();
  }

  // approvals live in main.js (the window shows them too); the pill mirrors the list
  setApprovals(list) {
    const others = this.s.requests.filter((r) => r.type !== 'approve');
    this.s.requests = [...list.map((a) => ({ type: 'approve', ...a })), ...others];
    this.push();
  }

  // the tool modules' handle on all this (ctx.ui)
  get api() {
    return {
      fromVoice: () => !!(this.s.ex && !this.s.ex.done && this.s.ex.source === 'voice'),
      askFiles: (o) => this.askFiles(o),
      askChoice: (o) => this.askChoice(o),
      showCard: (o) => this.showCard(o),
    };
  }

  // ---------------- snip and ask, meetings ----------------

  closeTransient() {
    this.s.glance = false;
    this.s.peek = false;
    this.s.card = null;
    this.push();
  }

  showSnip(file) {
    this.s.snip = { path: file, at: Date.now() };
    this.s.glance = false;
    this.s.peek = false;
    this.s.drop = null;
    this.s.focus++;
    clearTimeout(this.timers.snip);
    this.timers.snip = setTimeout(() => { this.s.snip = null; this.push(); }, 5 * 60000);
    this.graceUntil = Date.now() + 1500;
    this.push();
    this.focusPill();
    // the screenshot picker hands the keyboard back to the app you were in a moment after it closes, which would
    // take it from the notch (then Esc and typing go to that app): take it back while the snip is up
    for (const ms of [150, 400, 800, 1300]) {
      setTimeout(() => { if (this.s.snip && !this.isFocused()) this.focusPill(); }, ms);
    }
  }

  meeting(m) {
    const before = this.s.meeting;
    this.s.meeting = m && !['done', 'error'].includes(m.stage) ? m : null;
    if (m && m.stage === 'done' && before && before.stage !== 'done' && m.file) {
      this.showResult({ title: `Meeting notes: ${m.title || 'ready'}`, files: [m.file], ok: true });
    } else if (m && m.stage === 'error' && before) {
      this.showResult({ title: 'Meeting notes', text: m.error, ok: false });
    }
    this.push();
  }

  // ---------------- peek and shortcut ----------------

  // Clicking the notch (or the menu bar item / shortcut): just the face and a line. Click it or type to chat.
  openGlance(focus = true) {
    if (this.sessionLive()) { this.s.glance = false; this.openPeek(focus); return; }
    this.s.session = null;
    this.s.glance = true;
    this.s.peek = false;
    this.s.focus++;
    this.s.dot = false;
    this.push();
    if (focus) this.focusPill();
  }

  openChat() {
    this.s.glance = false;
    this.openPeek(true);
  }

  openPeek(focus = true) {
    this.s.peek = true;
    this.s.dot = false;
    if (focus) this.s.focus++;
    this.push();
    if (focus && this.win && !this.win.isDestroyed()) {
      if (!this.win.isVisible()) this.win.showInactive();
      this.win.focus();
    }
  }

  registerShortcut() {
    globalShortcut.unregisterAll();
    this.shortcutLabel = '';
    const p = this.settings().pill || {};
    if (p.enabled === false) return;
    const press = () => {                 // closed -> open with the cursor in the box (face, or the chat); open -> closed
      if (this.s.peek || this.s.glance) { this.s.peek = false; this.s.glance = false; this.push(); return; }
      const visibleThing = this.s.requests.length || this.s.card || this.s.result || (this.s.ex && this.s.ex.visible);
      if (visibleThing) { this.s.focus++; this.push(); this.focusPill(); return; }
      this.openGlance(true);
    };
    for (const want of p.shortcut ? [p.shortcut] : SHORTCUTS) {
      try {
        if (globalShortcut.register(want, press)) { this.shortcutLabel = want; break; }
      } catch { /* bad accelerator */ }
    }
    this.snipLabel = '';
    if (!this.hooks.snip) return;
    for (const want of p.snipShortcut ? [p.snipShortcut] : SNIP_SHORTCUTS) {
      if (want === this.shortcutLabel) continue;
      try {
        if (globalShortcut.register(want, () => this.hooks.snip())) { this.snipLabel = want; break; }
      } catch { /* bad accelerator */ }
    }
  }

  settingsChanged(after, before) {
    if (JSON.stringify((after.pill || {})) !== JSON.stringify((before.pill || {}))) {
      this.registerShortcut();
      this.push();
    }
  }

  // ---------------- what the pill sends back ----------------

  setupIpc() {
    ipcMain.handle('pill:size', (_e, w, h) => { this.resize(w, h); return true; });
    ipcMain.on('pill:hold', (_e, on) => { this.held = !!on; });
    ipcMain.on('pill:mouse', (_e, inside) => { this.mouseInside = !!inside; this.updateIgnore(); });
    ipcMain.on('pill:drag', (e, paths) => {
      const list = (paths || []).filter((p) => typeof p === 'string');
      if (!list.length) return;
      let icon = nativeImage.createEmpty();
      try { icon = nativeImage.createFromPath(list[0]).resize({ width: 64 }); } catch { /* not an image */ }
      if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png')).resize({ width: 48 });
      e.sender.startDrag({ file: list[0], files: list, icon });
    });
    ipcMain.handle('pill:act', async (_e, type, data = {}) => this.act(type, data));
  }

  async act(type, d) {
    const s = this.s;
    switch (type) {
      case 'answer': {                                   // a request answered from the pill
        const r = s.requests.find((x) => x.id === d.id);
        if (!r) return;
        if (r.type === 'approve') { this.hooks.approval(d.id, !!d.yes); return; }
        if (r.type === 'choice') { this.finish(d.id, d.cancel ? { cancelled: true } : { choice: String(d.choice || '') }); return; }
        if (r.type === 'files') {
          if (d.cancel) { this.finish(d.id, { cancelled: true }); return; }
          const paths = (d.paths || []).filter((p) => typeof p === 'string' && p);
          P.grant(paths);
          if (paths.length) this.finish(d.id, { paths: r.multiple === false ? paths.slice(0, 1) : paths });
        }
        return;
      }
      case 'pickFiles': {
        const r = s.requests.find((x) => x.id === d.id);
        // Notch runs in the background (no Dock icon): come to the front first, or the file picker opens behind his apps
        if (sys.IS_MAC) app.focus({ steal: true }); else if (this.win) this.win.focus();
        const res = await dialog.showOpenDialog({
          title: r && r.purpose ? `Choose files ${r.purpose}` : 'Choose files for Notch',
          buttonLabel: 'Give to Notch',
          properties: ['openFile', ...(r && r.multiple === false ? [] : ['multiSelections'])],
        });
        if (!res.canceled && res.filePaths.length) await this.act('answer', { id: d.id, paths: res.filePaths });
        return;
      }
      case 'dropped': {                                  // files dropped on Notch with nothing asked
        const paths = (d.paths || []).filter((p) => typeof p === 'string' && p);
        if (this.hooks.log) this.hooks.log(`files dropped on the pill: ${paths.length ? paths.map((p) => path.basename(p)).join(', ') : `none readable (${d.count || 0} items)`}`);
        const files = s.requests.find((x) => x.type === 'files');
        if (files) { await this.act('answer', { id: files.id, paths }); return; }
        if (!paths.length) return;
        P.grant(paths);
        s.drop = { paths, names: paths.map((p) => path.basename(p)) };
        s.peek = false;
        clearTimeout(this.timers.drop);
        this.timers.drop = setTimeout(() => { s.drop = null; this.push(); }, 120000);
        this.push();
        this.focusPill();
        return;
      }
      case 'dropAction': {
        const drop = s.drop;
        s.drop = null;
        this.push();
        if (drop) await this.hooks.dropAction(d.action, drop.paths, d.text);
        return;
      }
      case 'ask': {
        const text = String(d.text || '').trim();
        if (!text) return;
        const snip = s.snip;                          // asked about a snip: the picture goes with the question
        s.snip = null;
        clearTimeout(this.timers.snip);
        this.startSession();
        s.glance = false;
        s.peek = true;
        s.busy = true;
        this.push();
        try { await this.hooks.ask(text, snip ? snip.path : null); } finally { s.busy = false; this.push(); }
        return;
      }
      case 'snip': if (this.hooks.snip) this.hooks.snip(); return;
      case 'meetingStop': if (this.hooks.meetingStop) this.hooks.meetingStop(); return;
      case 'askAudio': {
        this.startSession();
        s.glance = false;
        s.peek = true;
        s.busy = true;
        this.push();
        try { await this.hooks.askAudio(d.audio, d.live); } finally { s.busy = false; this.push(); }
        return;
      }
      case 'voiceStart': case 'voiceChunk': case 'voiceCancel':   // the mic, streamed while he talks
        if (this.hooks.voice) this.hooks.voice(type, d);
        return;
      case 'peek': if (d.on) this.openPeek(!!d.focus); else { s.peek = false; this.push(); } return;
      case 'glance': this.openGlance(true); return;
      case 'chat': this.openChat(); return;
      case 'dismiss': {
        const what = d.what;
        if (what === 'card') s.card = null;
        else if (what === 'result') s.result = null;
        else if (what === 'drop') s.drop = null;
        else if (what === 'snip') s.snip = null;
        else if (what === 'caption' && s.ex) s.ex.visible = false;
        else if (what === 'peek') s.peek = false;
        else if (what === 'glance') s.glance = false;
        this.push();
        return;
      }
      case 'reveal': if (d.path) shell.showItemInFolder(d.path); return;
      case 'url': if (/^https?:\/\//i.test(String(d.url || ''))) shell.openExternal(d.url); return;
      case 'open': if (d.path) shell.openPath(d.path); return;
      case 'copy': clipboard.writeText(String(d.text || '')); return;
      case 'undo': {
        const out = await this.hooks.undo();
        s.result = null;
        this.push();
        return out;
      }
      case 'openApp':                                   // expanded into the window: the notch closes
        s.peek = false;
        s.glance = false;
        this.push();
        this.hooks.open();
        return;
      case 'volume': this.hooks.volume(d.level != null ? { level: d.level } : { step: d.step }); return;
      case 'quiet': this.hooks.setPill({ quiet: !!d.on }); return;
      default:
    }
  }

  stop() {
    this.stopping = true;
    clearInterval(this.meetingTimer);
    globalShortcut.unregisterAll();
    if (this.clickWatcher) this.clickWatcher.kill();
  }
}

module.exports = { Pill, tidyHeard, tidyReply, readable, COMPUTER_WORDS };

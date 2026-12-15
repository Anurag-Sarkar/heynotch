#!/usr/bin/env node
// A pretend Notch server for testing the app without the real one (which drives the real robot, WhatsApp and computer).
// Implements PROTOCOL.md well enough: POST /api/pair (code TEST42), ws /client (hello/welcome, history, ask, ask_audio,
// devices/revoke, pair_code, ping every 20 s, conversations/conversation, alerts, tracking and their live pushes,
// and the controls from section 3: track (cancel/edit), alert_action (allow/deny/reply/retry/snooze/dismiss), quiet,
// alert_prefs, automations, robot (status/mute/restart), conversations_search, pins, conversation_delete,
// conversation_handoff, brief), and serves the web build at /app like the real server will.
//
//   npm run mock                 # http://localhost:8799, web app at http://localhost:8799/app/ (after npm run export:web)
//   PORT=9000 PING_MS=5000 npm run mock
//   HISTORY=0 npm run mock       # start with no conversations, alerts or tracking (empty states)
//   ALERT_MS=45000 TRACK_MS=20000 npm run mock   # how often a new alert / a tracking change is pushed (0 = never)
//   LEGACY=1 npm run mock        # act like a server from before Home and Chats (ignores conversations/alerts/tracking
//                                # and every control)
//   COMPUTERS=1 npm run mock     # one computer instead of two (no "which computer?" when continuing in Claude Code)
//   BRIEF=0 / BRIEF=morning      # no morning brief / only 05:00-12:00 like the real server (default: always shown)
//   QUIET=1 npm run mock         # start in quiet hours (until tomorrow 9:00)
//
// In the app: Enter code -> server http://localhost:8799 (or this Mac's Wi-Fi address from a phone), code TEST42.
// Typed messages containing "fail" get an error answer, "slow" takes 6 s, "offline" flips the robot to offline.
// A WhatsApp reply containing "fail" fails; approvals expire on their own; snoozing adds a reminder.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8799);
const PING_MS = Number(process.env.PING_MS || 20000);
const ALERT_MS = Number(process.env.ALERT_MS ?? 45000);
const TRACK_MS = Number(process.env.TRACK_MS ?? 20000);
const EMPTY = process.env.HISTORY === '0';
const LEGACY = process.env.LEGACY === '1';
const CODE = 'TEST42';
const USER = 'Anurag';
const DIST = path.join(__dirname, '..', 'dist');

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const now = () => new Date().toTimeString().slice(0, 8);
const id = (p) => `${p}_${crypto.randomBytes(4).toString('hex')}`;

// ---------------- state ----------------

let deviceOnline = true;
const computers = [{ name: 'desktop', label: "Anurag's MacBook Pro", platform: 'darwin' }];
if (process.env.COMPUTERS !== '1') computers.push({ name: 'workshop', label: 'Workshop PC', platform: 'win32' });
const devices = [
  { id: 'd_mac01', name: "Anurag's MacBook Pro", kind: 'desktop', created: Date.now() / 1000 - 86400 * 9, last_seen: Date.now() / 1000, online: true, token: null },
  { id: 'd_ipad7', name: 'Old iPad', kind: 'phone', created: Date.now() / 1000 - 86400 * 40, last_seen: Date.now() / 1000 - 86400 * 3, online: false, token: null },
];
const revoked = new Set();
let volume = 7;                       // the robot's volume, 1-10
const history = process.env.HISTORY === '0' ? [] : [
  { role: 'user', text: 'Remind me to send the harness drawings to Priya tomorrow at 10', emotion: null },
  { role: 'assistant', text: "Done. I'll remind you tomorrow at 10 to send Priya the harness drawings.", emotion: 'happy' },
  { role: 'user', text: 'What did I download today?', emotion: null },
  { role: 'assistant', text: 'Three things: two PDFs from Gmail (the battery datasheet and an invoice) and a STEP file, bracket_v4.step.', emotion: 'neutral' },
];
const clients = new Set();

// ---------------- conversations, alerts, tracking (Home and Chats) ----------------

const MIN = 60;
const HOUR = 3600;
const DAY = 86400;
const nowS = () => Math.round(Date.now() / 1000);
const MAC = "Anurag's MacBook Pro";
/** unix seconds for a clock time `days` from today */
function on(days, h, m) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return Math.round(d.getTime() / 1000);
}

// a conversation as [secondsAgo, role, text, source?]; steps are things Notch did
function conv(cid, title, rows, open = false) {
  const t0 = nowS();
  const messages = rows.map(([ago, role, text, source]) => ({
    t: t0 - ago,
    role,
    text,
    ...(source ? { source, device: source === 'computer' ? MAC : source === 'voice' ? 'Notch' : source === 'web' ? 'Chrome on Mac' : "Anurag's iPhone" } : {}),
  }));
  return { id: cid, title, open, messages };
}

const conversations = EMPTY ? [] : [
  conv('c_open', null, [
    [14 * MIN, 'user', 'Hey Notch, how long until the bracket print is done?', 'voice'],
    [14 * MIN - 4, 'step', 'Check print farm'],
    [14 * MIN - 9, 'assistant', 'The bracket on P1S-2 is at 62 percent, about 48 minutes left.'],
    [6 * MIN, 'user', "Tell me when it's done", 'phone'],
    [6 * MIN - 3, 'step', 'Watch printer'],
    [6 * MIN - 6, 'assistant', "Okay, I'll let you know the moment P1S-2 finishes."],
  ], true),
  conv('c_harness', 'Harness drawings for Priya', [
    [3 * HOUR + 10 * MIN, 'user', 'Find the latest harness drawings', 'voice'],
    [3 * HOUR + 10 * MIN - 5, 'step', 'Find files'],
    [3 * HOUR + 10 * MIN - 9, 'assistant', 'Found harness_rev_C.pdf in Documents/Kokoon. It changed yesterday evening.'],
    [3 * HOUR + 2 * MIN, 'user', 'Email it to Priya with a short note saying this is rev C', 'computer'],
    [3 * HOUR + 2 * MIN - 6, 'step', 'Compose email'],
    [3 * HOUR + 2 * MIN - 8, 'step', 'Attach file'],
    [3 * HOUR + 2 * MIN - 12, 'assistant', "I drafted the email to Priya with harness_rev_C.pdf attached. It's open in Gmail for you to send."],
  ]),
  conv('c_tidy', 'Downloads tidy-up', [
    [DAY + 5 * HOUR, 'user', 'Tidy my Downloads', 'phone'],
    [DAY + 5 * HOUR - 4, 'step', 'List files'],
    [DAY + 5 * HOUR - 8, 'step', 'Organize folder'],
    [DAY + 5 * HOUR - 12, 'assistant', 'Sorted 25 files into Images (12), PDFs (8) and 3D Models (5). Say "undo" if you want them back.'],
  ]),
  conv('c_brief', 'Morning brief', [
    [DAY + 9 * HOUR, 'user', 'Good morning Notch', 'voice'],
    [DAY + 9 * HOUR - 6, 'assistant', 'Morning, Anurag. Two meetings today, the harness review at 3 and Priya at 5. Four new emails, one from Priya about the drawings. Rain after 6.'],
    [DAY + 9 * HOUR - 60, 'user', 'Move the Priya call to 6', 'voice'],
    [DAY + 9 * HOUR - 64, 'step', 'Update calendar event'],
    [DAY + 9 * HOUR - 68, 'assistant', 'Done, your call with Priya is now at 6.'],
  ]),
  conv('c_battery', 'Battery datasheet summary', [
    [3 * DAY + 2 * HOUR, 'user', 'Ask Claude Code to summarise the battery datasheet into one page', 'computer'],
    [3 * DAY + 2 * HOUR - 5, 'step', 'Ask Claude Code'],
    [3 * DAY + 2 * HOUR - 300, 'assistant', 'Claude Code wrote battery_summary.md: 4S2P, 7.4 Ah, 30 A continuous, charge at 0.5 C below 45 °C.'],
  ]),
  conv('c_step', 'Fusion export to STEP', [
    [5 * DAY + 4 * HOUR, 'user', 'Export the bracket from Fusion as a STEP file', 'voice'],
    [5 * DAY + 4 * HOUR - 5, 'step', 'Open Autodesk Fusion'],
    [5 * DAY + 4 * HOUR - 20, 'step', 'Export design'],
    [5 * DAY + 4 * HOUR - 25, 'assistant', 'Saved bracket_v4.step to Downloads.'],
    [5 * DAY + 4 * HOUR - 120, 'user', 'Thanks. Can you also make a PNG preview?', 'web'],
    [5 * DAY + 4 * HOUR - 125, 'step', 'Screenshot window'],
    [5 * DAY + 4 * HOUR - 130, 'assistant', 'Done, bracket_v4.png is next to it.'],
  ]),
  conv('c_wifi', 'Workshop printer setup', [
    [12 * DAY, 'user', 'Which printer in the workshop is the A3 one?', 'web'],
    [12 * DAY - 6, 'assistant', 'The one on the left, the Brother HL-L8360. It is called "Workshop A3" on your Mac.'],
  ]),
  conv('c_gift', 'Birthday gift ideas for Maa', [
    [20 * DAY, 'user', 'Give me a few birthday gift ideas for Maa', 'voice'],
    [20 * DAY - 7, 'assistant', 'A Kindle with large text, a silk saree from Nalli, or a weekend in Puri. She mentioned the sea last month.'],
  ]),
];

function summary(c) {
  const said = c.messages.filter((m) => m.role !== 'step');
  return {
    id: c.id,
    start: c.messages[0]?.t ?? nowS(),
    end: c.messages[c.messages.length - 1]?.t ?? nowS(),
    title: c.title,
    preview: (said.find((m) => m.role === 'user') || said[0] || { text: '' }).text,
    last: (said[said.length - 1] || { text: '' }).text,
    count: c.messages.length,
    sources: [...new Set(c.messages.map((m) => m.source).filter(Boolean))],
    open: c.open,
  };
}

/** the conversation a new message joins: the open one if it's had a word in the last 30 min, else a new one */
function currentConversation() {
  let c = conversations.find((x) => x.open);
  const last = c?.messages[c.messages.length - 1];
  if (c && last && nowS() - last.t > 30 * MIN) {
    c.open = false;
    c.title = c.title || 'Earlier chat';
    c = null;
  }
  if (!c) {
    c = { id: id('c'), title: null, open: true, messages: [] };
    conversations.unshift(c);
  }
  return c;
}

// extra.expiresIn: seconds from now (approvals); actions as in PROTOCOL.md 3 ("dismiss" is always allowed)
const ALERT_SAMPLES = [
  [4 * MIN, 'approval', 'Move 14 files to Archive?', 'Files in Downloads older than 30 days.', { computer: 'desktop', approval_id: 'ap_1', actions: ['allow', 'deny'], expiresIn: 6 * MIN }],
  [25 * MIN, 'printer', 'P1S-1 finished', 'gear_housing printed in 2 h 14 min. The plate is ready to clear.', { printer: 'P1S-1' }],
  [52 * MIN, 'whatsapp', 'Priya replied', '"Got the drawings, thanks! I\'ll review rev C by Monday."', { watched: true, chat: 'Priya Sharma', actions: ['reply'] }],
  [2 * HOUR, 'job', 'Datasheet summary is ready', 'Claude Code wrote battery_summary.md in Documents/Kokoon.', { brain: 'Claude Code', ok: true }],
  [3 * HOUR, 'reminder', 'Stand-up in 10 minutes', 'You asked me to remind you at 10:50.', { actions: ['snooze'] }],
  [5 * HOUR, 'failed', "Couldn't convert drawing.dwg", "The converter can't read DWG files. Export a PDF from Fusion instead.", { computer: 'desktop', actions: ['retry'] }],
  [DAY + 2 * HOUR, 'whatsapp', 'Rahul', 'Are we still on for Saturday?', { chat: 'Rahul', actions: ['reply'] }],
  [DAY + 6 * HOUR, 'printer', 'P1S-3 paused', 'Filament ran out at 81%. Load more PLA and resume from the printer.', { printer: 'P1S-3' }],
  [DAY + 8 * HOUR, 'approval', 'Delete 3 old builds?', 'In Projects/notch-desktop/dist.', { computer: 'desktop', approval_id: 'ap_0', actions: ['allow', 'deny'], state: 'expired', expiresIn: -(DAY + 7 * HOUR) }],
  [2 * DAY, 'job', "Codex couldn't finish", 'The repo needs a login. Open Codex on the Mac to sign in.', { brain: 'Codex', ok: false }],
  [2 * DAY + HOUR, 'approval', 'Install the Fusion update?', 'Autodesk Fusion 2.0.21 is ready.', { computer: 'desktop', approval_id: 'ap_00', actions: ['allow', 'deny'], state: 'done', result: 'Allowed. Fusion 2.0.21 is installed.' }],
  [2 * DAY + 3 * HOUR, 'reminder', 'Pay the electricity bill', 'Due today.', { actions: ['snooze'] }],
];
function withExpiry({ expiresIn, ...extra }) {
  return expiresIn != null ? { ...extra, expires: nowS() + expiresIn } : extra;
}
const alerts = EMPTY ? [] : ALERT_SAMPLES.map(([ago, kind, title, text, extra], i) => ({ id: `a_${i + 1}`, t: nowS() - ago, kind, title, text, state: 'open', ...withExpiry(extra) }));

// pushed now and then so the app's live updates can be seen
const LIVE_ALERTS = [
  ['whatsapp', 'Priya Sharma', '"Can you send the STEP file as well?"', { watched: true, chat: 'Priya Sharma', actions: ['reply'] }],
  ['approval', 'Send the email to Priya?', 'harness_rev_C.pdf attached, drafted in Gmail.', { computer: 'desktop', actions: ['allow', 'deny'], expiresIn: 2 * MIN }],
  ['printer', 'P1S-2 is at 90%', 'bracket_v4 has about 8 minutes left.', { printer: 'P1S-2' }],
  ['failed', "Couldn't open Fusion", 'It took too long to start. Try again in a minute.', { computer: 'desktop', actions: ['retry'] }],
  ['job', 'Codex finished the refactor', 'Three files changed, tests pass.', { brain: 'Codex', ok: true }],
  ['reminder', 'Drink some water', "It's been two hours.", { actions: ['snooze'] }],
];
let liveAlert = 0;

const tracking = EMPTY
  ? { reminders: [], watching: [], notes: [], jobs: [] }
  : {
      reminders: [
        { id: 'r_tea', kind: 'timer', text: 'Tea', at: nowS() + 4 * MIN + 30 },
        { id: 'r_priya', kind: 'reminder', text: 'Send Priya the harness drawings', at: on(1, 10, 0) },
        { id: 'r_maa', kind: 'reminder', text: 'Call Maa', at: on(0, 20, 30) > nowS() + 30 * MIN ? on(0, 20, 30) : nowS() + 2 * HOUR },
      ],
      watching: [
        { id: 'wa-direct', kind: 'whatsapp', title: 'WhatsApp direct messages', removable: true, enabled: true },
        { id: 'w3', kind: 'whatsapp', title: 'Priya Sharma', chat: 'Priya Sharma', words: ['harness', 'drawings'], say_aloud: true, removable: true },
        { id: 'w4', kind: 'whatsapp', title: 'Kokoon team', chat: 'Kokoon team', words: [], say_aloud: false, removable: true },
        { id: 'farm', kind: 'printer', title: 'Print farm', removable: true, enabled: true },
        { id: 'w_dl', kind: 'folder', title: 'Downloads → PDFs', computer: 'desktop', rule_id: 'rule_pdfs', removable: true, enabled: true },
      ],
      notes: [
        'Priya prefers drawings as PDF, not DWG',
        'The A3 printer in the workshop is the one on the left',
        'Bike service is due in January',
        "Maa's birthday is on 2 February",
      ],
      jobs: [
        { id: 'j_sum', task: 'Summarise the battery datasheet into a one-pager', brain: 'Claude Code', status: 'running', line: 'Reading page 6 of 14', computer: 'desktop', loop: true },
      ],
    };
let farm = 62;
let page = 6;

const farmDetail = () => (farm >= 100 ? '3 printers · all idle' : `3 printers · P1S-2 printing bracket_v4, ${farm}%`);
function watchDetail(w) {
  if (w.id === 'wa-direct') return w.enabled ? 'Telling you about new direct messages' : 'Off';
  if (w.id === 'farm') return w.enabled ? farmDetail() : 'Off';
  if (w.kind === 'folder') return w.enabled ? 'New PDFs in Downloads go to Documents/PDFs' : 'Off';
  const words = w.words && w.words.length ? `Only when it mentions ${w.words.join(', ')}` : 'Every message';
  return w.say_aloud ? `${words} · says it aloud` : words;
}
for (const w of tracking.watching) w.detail = watchDetail(w);

// ---------------- controls: quiet hours, alert types, the robot, automations, pins ----------------

const tomorrow9 = () => on(1, 9, 0);
let quietUntil = process.env.QUIET === '1' ? tomorrow9() : 0;
const prefs = { approval: 'on', job: 'on', reminder: 'on', whatsapp: 'on', failed: 'on', printer: 'all' };
const quietInfo = () => ({ until: quietUntil > nowS() ? quietUntil : 0, prefs: { ...prefs } });

const robot = { online: true, fw: '1.4.2', rssi: -61, boot: nowS() - (3 * DAY + 4 * HOUR + 12 * MIN), muted: false, ip: '192.168.1.42' };
function robotInfo() {
  const up = deviceOnline && robot.online;
  return {
    online: up,
    fw: robot.fw,
    rssi: up ? robot.rssi + Math.round(Math.random() * 4 - 2) : null,
    uptime: up ? nowS() - robot.boot : null,
    muted: robot.muted,
    ip: up ? robot.ip : null,
  };
}

const automations = EMPTY ? [] : [
  { id: 'au_1', kind: 'schedule', title: 'Start work', enabled: true, when: { days: [1, 2, 3, 4, 5], time: '09:30' }, action: { type: 'routine', name: 'Start work', computer: 'desktop' }, last_run: on(-1, 9, 30) },
  { id: 'au_2', kind: 'schedule', title: 'Wrap up', enabled: false, when: { days: [1, 2, 3, 4, 5], time: '18:30' }, action: { type: 'say', text: 'Time to wrap up. Anything to leave for tomorrow?' } },
  { id: 'au_3', kind: 'schedule', title: 'Plan the week', enabled: true, when: { days: [7], time: '20:00' }, action: { type: 'ask', text: "What's on my calendar next week?" }, last_run: on(-6, 20, 0) },
  { id: 'au_4', kind: 'trigger', title: 'Clear the plate', enabled: true, on: 'print_finished', action: { type: 'say', text: 'A print is done. The plate is ready to clear.' }, last_run: nowS() - 25 * MIN },
  { id: 'au_5', kind: 'trigger', title: 'Printer problem', enabled: true, on: 'print_error', action: { type: 'open', target: 'Bambu Studio', computer: 'desktop' }, last_run: nowS() - DAY - 6 * HOUR },
  { id: 'au_6', kind: 'trigger', title: 'Priya on WhatsApp', enabled: true, on: 'whatsapp', match: 'Priya Sharma', action: { type: 'ask', text: "Summarise Priya's latest message" } },
];
const shortAutomation = (a) => ({ id: a.id, kind: a.kind, title: a.title, enabled: a.enabled });

const pins = [];
function pinFrom(cid) {
  const c = conversations.find((x) => x.id === cid);
  const m = c && c.messages.filter((x) => x.role === 'assistant').pop();
  if (m) pins.push({ id: id('pin'), conversation: cid, t: m.t, text: m.text, title: c.title || summary(c).preview });
}
if (!EMPTY) {
  pinFrom('c_battery');
  pinFrom('c_wifi');
}

const clockS = (t) => new Date(t * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}`);
  }
  return out;
}

function publicDevices() {
  return devices.map(({ token, ...d }) => ({ ...d, online: d.kind === 'desktop' ? true : [...clients].some((c) => c.device?.id === d.id) }));
}

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function activity(kind, text) {
  const msg = { type: 'activity', kind, time: now(), text };
  for (const c of clients) send(c.ws, msg);
}

function broadcast(msg) {
  for (const c of clients) send(c.ws, msg);
}

/** what Settings > Alert types lets through */
function wantsAlert(kind, title) {
  if (kind === 'printer') return prefs.printer === 'all' || (prefs.printer === 'errors' && /paused|error|failed|problem/i.test(title));
  return prefs[kind] !== 'off';
}

function pushAlert(kind, title, text, extra = {}) {
  if (!wantsAlert(kind, title)) return log(`alert skipped (alert types): ${kind} · ${title}`);
  // during quiet hours non-urgent alerts are kept quietly (timers/reminders and print-farm problems still speak)
  const quiet = quietUntil > nowS() && kind !== 'reminder' && !(kind === 'printer' && /paused|error|failed|problem/i.test(title));
  const a = { id: id('a'), t: nowS(), kind, title, text, state: 'open', ...withExpiry(extra), ...(quiet ? { quiet: true } : {}) };
  alerts.unshift(a);
  alerts.splice(300);
  log(`alert: ${kind} · ${title}`);
  broadcast({ type: 'alert', ...a });
}

function trackingChanged() {
  broadcast({ type: 'tracking_changed' });
}

// timers going off, the print farm and the job moving along
setInterval(() => {
  const due = tracking.reminders.filter((r) => r.at <= nowS());
  if (!due.length) return;
  tracking.reminders = tracking.reminders.filter((r) => r.at > nowS());
  for (const r of due) pushAlert('reminder', r.kind === 'timer' ? `Timer done: ${r.text}` : r.text, r.kind === 'timer' ? 'Your timer went off.' : 'You asked me to remind you.', { actions: ['snooze'] });
  trackingChanged();
  // a fresh timer a little later, so there's always one counting down
  setTimeout(() => {
    const names = ['Pasta', 'Stretch', 'Tea', 'Check the print'];
    tracking.reminders.push({ id: id('r'), kind: 'timer', text: names[Math.floor(Math.random() * names.length)], at: nowS() + 3 * MIN });
    trackingChanged();
  }, 30000);
}, 1000);

// approvals that nobody answered in time
setInterval(() => {
  for (const a of alerts) {
    if (a.kind === 'approval' && a.state === 'open' && a.expires && a.expires <= nowS()) {
      a.state = 'expired';
      a.result = 'Nothing was changed.';
      log(`alert expired: ${a.title}`);
      broadcast({ type: 'alert_update', alert: { ...a } });
    }
  }
}, 1000);

if (TRACK_MS > 0 && !EMPTY && !LEGACY) {
  setInterval(() => {
    farm = farm >= 100 ? 5 : Math.min(100, farm + 4);
    const w = tracking.watching.find((x) => x.id === 'farm');
    if (w) w.detail = watchDetail(w);
    if (farm >= 100) pushAlert('printer', 'P1S-2 finished', 'bracket_v4 is done. The plate is ready to clear.', { printer: 'P1S-2' });
    const job = tracking.jobs.find((j) => j.loop); // the job this timer moves along (not hand-offs)
    if (job && job.status === 'running') {
      page += 2;
      if (page >= 14) {
        job.status = 'done';
        job.line = 'Wrote battery_summary.md';
        pushAlert('job', 'Datasheet summary is ready', 'Claude Code wrote battery_summary.md in Documents/Kokoon.', { brain: 'Claude Code', ok: true });
        setTimeout(() => {
          tracking.jobs = [{ id: id('j'), task: 'Check the harness BOM against the drawings', brain: 'Claude Code', status: 'running', line: 'Starting', computer: 'desktop', loop: true }, ...tracking.jobs.filter((j) => !j.loop)];
          page = 0;
          trackingChanged();
        }, TRACK_MS * 2);
      } else {
        job.line = job.task.startsWith('Check') ? `Checked ${page} of 14 parts` : `Reading page ${page} of 14`;
      }
    }
    trackingChanged();
  }, TRACK_MS);
}

if (ALERT_MS > 0 && !EMPTY && !LEGACY) {
  setInterval(() => {
    if (!clients.size) return;
    const [kind, title, text, extra] = LIVE_ALERTS[liveAlert++ % LIVE_ALERTS.length];
    pushAlert(kind, title, text, extra);
  }, ALERT_MS);
}

// ---------------- HTTP ----------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
}

function json(res, status, body) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function serveApp(req, res, pathname) {
  // like FastAPI StaticFiles(directory="mobile/dist", html=True) mounted at /app
  let rel = decodeURIComponent(pathname.replace(/^\/app/, '')) || '/';
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(DIST, rel));
  if (!file.startsWith(DIST)) return json(res, 403, { detail: 'no' });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      if (!fs.existsSync(path.join(DIST, 'index.html'))) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('No web build yet. Run: npx expo export --platform web');
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204);
    return res.end();
  }
  if (req.method === 'POST' && pathname === '/api/pair') {
    let body = '';
    req.on('data', (d) => {
      body += d;
      if (body.length > 1e5) req.destroy();
    });
    req.on('end', () => {
      let data = {};
      try {
        data = JSON.parse(body || '{}');
      } catch {
        return json(res, 400, { detail: 'Bad request.' });
      }
      const code = String(data.code || '').toUpperCase().trim();
      log(`pair: code=${code} name=${JSON.stringify(data.name)} kind=${data.kind}`);
      if (code !== CODE) return json(res, 404, { detail: 'That code is wrong or has expired.' });
      const dev = {
        id: id('d'),
        name: String(data.name || 'Phone').slice(0, 80),
        kind: data.kind === 'desktop' ? 'desktop' : 'phone',
        created: Date.now() / 1000,
        last_seen: Date.now() / 1000,
        online: false,
        token: `tok_${crypto.randomBytes(16).toString('hex')}`,
      };
      devices.push(dev);
      const host = req.headers.host || `localhost:${PORT}`;
      return json(res, 200, { token: dev.token, device_id: dev.id, server: 'Notch', user: USER, url: `http://${host}` });
    });
    return;
  }
  if (req.method === 'GET' && (pathname === '/app' || pathname.startsWith('/app/'))) {
    if (pathname === '/app') {
      res.writeHead(302, { Location: '/app/' });
      return res.end();
    }
    return serveApp(req, res, pathname);
  }
  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(302, { Location: '/app/' });
    return res.end();
  }
  json(res, 404, { detail: 'Not found' });
});

// ---------------- WebSocket ----------------

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname !== '/client' && pathname !== '/desktop') return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

function deviceForToken(token) {
  if (!token || revoked.has(token)) return null;
  let dev = devices.find((d) => d.token === token);
  if (!dev && /^tok_/.test(token)) {
    // the mock forgets pairings on restart; accept any old mock token so the app stays paired
    dev = { id: id('d'), name: 'Phone (from an earlier run)', kind: 'phone', created: Date.now() / 1000, last_seen: Date.now() / 1000, online: false, token };
    devices.push(dev);
  }
  return dev;
}

const REPLIES = [
  [/plate|today/i, 'Two things today: the harness review at 3 and a call with Priya at 5. The drawings she asked for are in Downloads.'],
  [/fusion/i, 'Fusion is open on your Mac. The last file was bracket_v4.'],
  [/tidy|downloads/i, "I'd sort Downloads into Images (12), PDFs (8) and 3D Models (5). Want me to go ahead?"],
  [/brief/i, 'Morning brief: 4 new emails (one from Priya about the harness), two meetings, and it will rain after 6.'],
  [/start work/i, 'Opened Fusion, Gmail and your Downloads folder. Have a good session.'],
  [/download/i, 'Three things: two PDFs from Gmail and bracket_v4.step.'],
];

function replyFor(text) {
  for (const [re, r] of REPLIES) if (re.test(text)) return r;
  return `You said "${text}". This is the mock server, so nothing really happened, but those steps are what a real answer looks like.`;
}

function sourceOf(client) {
  return client.name === 'web' ? 'web' : client.kind === 'desktop' ? 'computer' : 'phone';
}

function answer(client, msgId, text) {
  // the message joins the current conversation at once (the app's list and open thread follow)
  const conversation = currentConversation();
  conversation.messages.push({ t: nowS(), role: 'user', text, source: sourceOf(client), device: client.label });
  broadcast({ type: 'conversations_changed' });
  const slow = /slow/i.test(text);
  const fail = /fail/i.test(text);
  if (/offline/i.test(text)) deviceOnline = !deviceOnline;
  const t = slow ? 3000 : 1;
  setTimeout(() => activity('tool', 'desktop__open_app  {"name": "Autodesk Fusion"}'), 300 * t);
  setTimeout(() => activity('result', 'desktop__open_app -> Opened Autodesk Fusion'), 750 * t);
  setTimeout(() => activity('tool', 'desktop__find_files  {"folder": "/Users/anurag/Downloads", "kind": "pdf", "since": "today"}'), 950 * t);
  if (/start work/i.test(text)) {
    // a routine: more steps, so the app folds them into "N steps" once the answer is in
    setTimeout(() => activity('tool', 'desktop__open_url  {"url": "https://mail.google.com"}'), 1100 * t);
    setTimeout(() => activity('result', 'desktop__open_url -> Opened Gmail in Safari'), 1250 * t);
    setTimeout(() => activity('tool', 'set_focus_mode {"mode": "work"} -> Work focus on'), 1350 * t);
  }
  setTimeout(() => {
    activity('result', 'desktop__find_files -> 3 files: battery_datasheet.pdf, invoice_1123.pdf, bracket_v4.step');
    if (fail) {
      activity('error', 'typed question failed: MockError()');
      return send(client.ws, { type: 'answer', id: msgId, error: "The brain didn't answer (mock failure)." });
    }
    const reply = replyFor(text);
    history.push({ role: 'user', text, emotion: null }, { role: 'assistant', text: reply, emotion: 'happy' });
    activity('notch', `[happy] ${reply}`);
    send(client.ws, { type: 'answer', id: msgId, emotion: 'happy', text: reply, tools: ['desktop__open_app', 'desktop__find_files'] });
    const t = nowS();
    conversation.messages.push(
      { t, role: 'step', text: 'Open Autodesk Fusion' },
      { t, role: 'step', text: 'Find files' },
      { t, role: 'assistant', text: reply },
    );
    if (/remind/i.test(text)) {
      const what = text.replace(/^remind me (to )?/i, '').trim() || text;
      tracking.reminders.push({ id: id('r'), kind: 'reminder', text: what.charAt(0).toUpperCase() + what.slice(1), at: nowS() + 2 * HOUR });
      trackingChanged();
    }
    // the server tells every app once the answer is in
    setTimeout(() => broadcast({ type: 'conversations_changed' }), 150);
  }, 1500 * t);
}

// ---------------- controls (PROTOCOL.md section 3) ----------------

const CONTROLS = [
  'track', 'alert_action', 'quiet', 'alert_prefs', 'automations', 'automation_save', 'automation_delete', 'automation_run',
  'robot', 'conversations_search', 'pins', 'pin', 'unpin', 'conversation_delete', 'conversation_handoff', 'brief',
];

function convTitle(c) {
  return c.title || summary(c).preview || 'this conversation';
}

function snippet(text, needle) {
  const i = text.toLowerCase().indexOf(needle);
  let start = Math.max(0, i - 40);
  let end = Math.min(text.length, i + needle.length + 70);
  if (start > 0) start = text.indexOf(' ', start) + 1 || start; // whole words only
  if (end < text.length) end = text.lastIndexOf(' ', end) > i + needle.length ? text.lastIndexOf(' ', end) : end;
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function brief() {
  const d = new Date();
  const h = d.getHours();
  const show = process.env.BRIEF === '0' ? false : process.env.BRIEF === 'morning' ? h >= 5 && h < 12 : true;
  const endOfDay = on(1, 0, 0);
  const today = tracking.reminders.filter((r) => r.at < endOfDay).map((r) => ({ text: r.text, at: r.at, kind: r.kind }));
  const part = h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : h >= 17 && h < 23 ? 'Good evening' : 'Hello';
  return {
    type: 'brief',
    date: localDate(d),
    show,
    greeting: `${part}, ${USER}. ${today.length ? `${today.length} reminder${today.length === 1 ? '' : 's'} today, ` : ''}one print to clear and one printer that needs you.`,
    reminders: EMPTY ? [] : [...today, { text: 'Harness review with the team', at: on(0, 15, 0), kind: 'reminder' }].sort((a, b) => a.at - b.at),
    printing: EMPTY ? null : {
      printing: farm < 100 ? [`P1S-2 · bracket_v4, ${farm}%`] : [],
      done: ['P1S-1 · gear_housing'],
      errors: ['P1S-3 · out of filament at 81%'],
      ready: 1,
      offline: 0,
    },
    whatsapp: EMPTY ? null : { unread: 3, from: ['Priya Sharma', 'Rahul'] },
    overnight: EMPTY ? { jobs: [], alerts: 0 } : {
      jobs: [{ title: 'Battery datasheet summary', ok: true }, { title: 'Codex: notch-desktop refactor', ok: false }],
      alerts: 4,
    },
  };
}

function control(client, msg) {
  const ws = client.ws;
  switch (msg.type) {
    // ---- keeping track of ----
    case 'track': {
      const action = String(msg.action || '');
      log(`track ${action} ${JSON.stringify({ ...msg, type: undefined, action: undefined })}`);
      const ok = () => {
        send(ws, { type: 'track_result', action, ok: true });
        trackingChanged();
      };
      const fail = (error) => send(ws, { type: 'track_result', action, ok: false, error });
      const reminder = () => tracking.reminders.find((r) => r.id === msg.id);
      switch (action) {
        case 'cancel_reminder': {
          const r = reminder();
          if (!r) return fail("That reminder isn't there any more");
          tracking.reminders.splice(tracking.reminders.indexOf(r), 1);
          return ok();
        }
        case 'update_reminder': {
          const r = reminder();
          if (!r) return fail("That reminder isn't there any more");
          if (msg.at != null) {
            const at = Math.round(Number(msg.at));
            if (!(at > nowS())) return fail('That time has already passed');
            r.at = at;
          }
          if (typeof msg.text === 'string' && msg.text.trim()) r.text = msg.text.trim();
          return ok();
        }
        case 'stop_watch': {
          const w = tracking.watching.find((x) => x.id === msg.id && x.kind === 'whatsapp' && x.id !== 'wa-direct');
          if (!w) return fail("Notch isn't watching that chat");
          tracking.watching.splice(tracking.watching.indexOf(w), 1);
          return ok();
        }
        case 'update_watch': {
          const w = tracking.watching.find((x) => x.id === msg.id && x.kind === 'whatsapp' && x.id !== 'wa-direct');
          if (!w) return fail("Notch isn't watching that chat");
          if (Array.isArray(msg.words)) w.words = msg.words.map(String).map((x) => x.trim()).filter(Boolean);
          if (typeof msg.say_aloud === 'boolean') w.say_aloud = msg.say_aloud;
          if (typeof msg.chat === 'string' && msg.chat.trim()) w.chat = w.title = msg.chat.trim();
          w.detail = watchDetail(w);
          return ok();
        }
        case 'forget_note':
        case 'update_note': {
          const i = Number(msg.index);
          if (tracking.notes[i] !== msg.text) return fail('That note has changed. Pull down to refresh');
          if (action === 'forget_note') tracking.notes.splice(i, 1);
          else if (String(msg.new_text || '').trim()) tracking.notes[i] = String(msg.new_text).trim();
          else return fail('A note needs some words');
          return ok();
        }
        case 'stop_job': {
          const j = tracking.jobs.find((x) => x.id === msg.id && x.computer === msg.computer);
          if (!j) return fail("That job isn't running any more");
          j.status = 'stopped';
          j.line = 'Stopped';
          ok();
          setTimeout(() => {
            tracking.jobs = tracking.jobs.filter((x) => x !== j);
            trackingChanged();
          }, 6000);
          return;
        }
        case 'toggle_rule': {
          const w = tracking.watching.find((x) => x.kind === 'folder' && (x.rule_id === msg.id || x.id === msg.id) && x.computer === msg.computer);
          if (!w) return fail(`${MAC} doesn't have that rule`);
          w.enabled = !!msg.enabled;
          w.detail = watchDetail(w);
          return ok();
        }
        case 'source': {
          const w = tracking.watching.find((x) => x.id === (msg.source === 'whatsapp_direct' ? 'wa-direct' : msg.source === 'print_farm' ? 'farm' : ''));
          if (!w) return fail('Unknown source');
          w.enabled = !!msg.enabled;
          w.detail = watchDetail(w);
          return ok();
        }
        default:
          return fail(`Unknown action ${action}`);
      }
    }

    // ---- alerts you can act on ----
    case 'alert_action': {
      const action = String(msg.action || '');
      const a = alerts.find((x) => x.id === msg.id);
      const result = (ok, extra = {}) => send(ws, { type: 'alert_result', id: msg.id, ok, ...extra });
      const update = (patch) => {
        Object.assign(a, patch);
        broadcast({ type: 'alert_update', alert: { ...a } });
      };
      log(`alert_action ${action} ${msg.id}${msg.text ? ` "${msg.text}"` : ''}${msg.minutes ? ` ${msg.minutes} min` : ''}`);
      if (!a) return result(false, { error: "That alert isn't here any more" });
      if (action === 'dismiss') {
        alerts.splice(alerts.indexOf(a), 1);
        broadcast({ type: 'alert_update', alert: { ...a, dismissed: true } });
        return result(true);
      }
      if (a.state === 'open' && a.expires && a.expires <= nowS()) update({ state: 'expired', result: 'Nothing was changed.' });
      if (a.state === 'expired') return result(false, { error: 'That request has expired' });
      if (a.state === 'done') return result(false, { error: 'That was already taken care of' });
      if (!(a.actions || []).includes(action)) return result(false, { error: `Can't ${action} that` });
      switch (action) {
        case 'allow':
          return setTimeout(() => {
            update({ state: 'done', result: /^Move 14/.test(a.title) ? 'Allowed. Moved 14 files to Archive.' : 'Allowed.' });
            result(true);
          }, 700);
        case 'deny':
          return setTimeout(() => {
            update({ state: 'done', result: 'Denied. Nothing was changed.' });
            result(true);
          }, 400);
        case 'reply': {
          const text = String(msg.text || '').trim();
          if (!text) return result(false, { error: 'Type something to send' });
          if (/fail/i.test(text)) return setTimeout(() => result(false, { error: "WhatsApp didn't send it. Try again" }), 700);
          return setTimeout(() => {
            update({ state: 'done', result: `You replied: “${text}”` });
            result(true, { text: `Sent to ${a.chat || 'them'}.` });
          }, 800);
        }
        case 'retry':
          return setTimeout(() => {
            update({ actions: [], result: 'Trying again…' });
            result(true, { text: `Trying again on ${MAC}.` });
            setTimeout(() => update({ state: 'done', result: 'Worked this time.' }), 2500);
          }, 400);
        case 'snooze': {
          const minutes = Math.max(1, Math.round(Number(msg.minutes) || 10));
          const at = nowS() + minutes * MIN;
          tracking.reminders.push({ id: id('r'), kind: 'reminder', text: a.title, at });
          trackingChanged();
          update({ state: 'done', result: `Snoozed until ${minutes >= 12 * 60 ? 'tomorrow ' : ''}${clockS(at)}` });
          return result(true);
        }
        default:
          return result(false, { error: `Can't ${action} that` });
      }
    }

    // ---- quiet hours and alert types ----
    case 'quiet':
      quietUntil = Math.max(0, Math.round(Number(msg.until) || 0));
      log(quietUntil ? `quiet until ${new Date(quietUntil * 1000).toLocaleString()}` : 'quiet off');
      return broadcast({ type: 'quiet_state', ...quietInfo() });
    case 'alert_prefs': {
      const p = msg.prefs || {};
      for (const k of ['approval', 'job', 'reminder', 'whatsapp', 'failed']) if (p[k] === 'on' || p[k] === 'off') prefs[k] = p[k];
      if (['all', 'errors', 'off'].includes(p.printer)) prefs.printer = p.printer;
      log(`alert prefs ${JSON.stringify(prefs)}`);
      return broadcast({ type: 'quiet_state', ...quietInfo() });
    }

    // ---- automations ----
    case 'automations':
      return send(ws, { type: 'automations', items: automations });
    case 'automation_save': {
      const item = msg.item && typeof msg.item === 'object' ? msg.item : {};
      log(`automation_save ${JSON.stringify(item)}`);
      if (item.id) {
        const i = automations.findIndex((a) => a.id === item.id);
        if (i < 0) return send(ws, { type: 'automation_result', id: item.id, ok: false, text: "That automation isn't there any more." });
        automations[i] = { ...automations[i], ...item };
      } else {
        automations.push({ ...item, id: id('au'), enabled: item.enabled !== false });
      }
      send(ws, { type: 'automations', items: automations });
      broadcast({ type: 'automations_changed' });
      return trackingChanged();
    }
    case 'automation_delete': {
      const i = automations.findIndex((a) => a.id === msg.id);
      if (i >= 0) automations.splice(i, 1);
      log(`automation_delete ${msg.id}`);
      send(ws, { type: 'automations', items: automations });
      broadcast({ type: 'automations_changed' });
      return trackingChanged();
    }
    case 'automation_run': {
      const a = automations.find((x) => x.id === msg.id);
      if (!a) return send(ws, { type: 'automation_result', id: msg.id, ok: false, text: "That automation isn't there any more." });
      log(`automation_run ${a.title}`);
      return setTimeout(() => {
        const where = computers.find((c) => c.name === a.action.computer)?.label || MAC;
        if (a.action.type === 'routine' && !computers.length) {
          return send(ws, { type: 'automation_result', id: a.id, ok: false, text: `No computer is connected, so “${a.action.name}” couldn't run.` });
        }
        a.last_run = nowS();
        const text =
          a.action.type === 'routine' ? `Ran “${a.action.name}” on ${where}.`
          : a.action.type === 'open' ? `Opened ${a.action.target} on ${where}.`
          : a.action.type === 'ask' ? 'Asked Notch. The answer is in Chats.'
          : `Notch said: “${a.action.text}”`;
        if (a.action.type === 'say') activity('notch', a.action.text);
        send(ws, { type: 'automation_result', id: a.id, ok: true, text });
        broadcast({ type: 'automations_changed' });
      }, 1200);
    }

    // ---- the robot ----
    case 'robot':
      if (typeof msg.mute === 'boolean') {
        robot.muted = msg.mute;
        log(`robot microphone ${msg.mute ? 'muted' : 'on'}`);
      }
      if (msg.restart) {
        log('robot restart');
        robot.online = false;
        setTimeout(() => {
          robot.online = true;
          robot.boot = nowS();
          broadcast({ type: 'robot', robot: robotInfo() });
        }, 8000);
      }
      return broadcast({ type: 'robot', robot: robotInfo() });

    // ---- chats extras ----
    case 'conversations_search': {
      const q = String(msg.q || '').trim();
      const needle = q.toLowerCase();
      const items = [];
      if (needle.length >= 2) {
        const sorted = conversations.filter((c) => c.messages.length).sort((a, b) => summary(b).end - summary(a).end);
        for (const c of sorted) {
          for (const m of c.messages) {
            if (m.role !== 'step' && m.text.toLowerCase().includes(needle)) {
              items.push({ id: c.id, title: convTitle(c), t: m.t, role: m.role, snippet: snippet(m.text, needle) });
            }
          }
        }
      }
      return setTimeout(() => send(ws, { type: 'conversations_search', q, items: items.slice(0, 30) }), 180);
    }
    case 'pins':
      return send(ws, { type: 'pins', items: pins.slice().sort((a, b) => b.t - a.t) });
    case 'pin': {
      const c = conversations.find((x) => x.id === msg.conversation);
      if (!c) return;
      const t = Number(msg.t);
      if (!pins.some((p) => p.conversation === c.id && Math.abs(p.t - t) < 1)) {
        pins.push({ id: id('pin'), conversation: c.id, t, text: String(msg.text || '').slice(0, 1000), title: convTitle(c) });
        log(`pin ${c.id} @${t}`);
      }
      return broadcast({ type: 'pins_changed' });
    }
    case 'unpin': {
      const i = pins.findIndex((p) => p.id === msg.id);
      if (i >= 0) pins.splice(i, 1);
      log(`unpin ${msg.id}`);
      return broadcast({ type: 'pins_changed' });
    }
    case 'conversation_delete': {
      const i = conversations.findIndex((c) => c.id === msg.id);
      log(`conversation_delete ${msg.id}${i < 0 ? ' (unknown)' : ''}`);
      if (i >= 0) conversations.splice(i, 1);
      const before = pins.length;
      for (let k = pins.length - 1; k >= 0; k--) if (pins[k].conversation === msg.id) pins.splice(k, 1);
      send(ws, { type: 'conversation_deleted', id: msg.id });
      broadcast({ type: 'conversations_changed' });
      if (pins.length !== before) broadcast({ type: 'pins_changed' });
      return;
    }
    case 'conversation_handoff': {
      const c = conversations.find((x) => x.id === msg.id);
      if (!c) return send(ws, { type: 'handoff_result', ok: false, text: "That conversation isn't on Notch any more." });
      const comp = computers.find((x) => x.name === msg.computer) || computers[0];
      if (!comp) return send(ws, { type: 'handoff_result', ok: false, text: "No computer is connected, so there's nowhere to continue it." });
      const title = convTitle(c);
      log(`handoff ${c.id} -> ${comp.label}`);
      send(ws, { type: 'handoff_result', ok: true, text: `Claude Code on ${comp.label} is carrying on with “${title}”. You'll get an alert when it's done.` });
      const job = { id: id('j'), task: `Continue “${title}”`, brain: 'Claude Code', status: 'running', line: 'Reading the conversation', computer: comp.name };
      tracking.jobs.push(job);
      trackingChanged();
      return setTimeout(() => {
        job.status = 'done';
        job.line = 'Wrote handoff_notes.md';
        pushAlert('job', `Claude Code finished “${title}”`, `It wrote up what it did in handoff_notes.md on ${comp.label}.`, { brain: 'Claude Code', ok: true });
        trackingChanged();
        setTimeout(() => {
          tracking.jobs = tracking.jobs.filter((x) => x !== job);
          trackingChanged();
        }, 20000);
      }, 12000);
    }

    // ---- morning brief ----
    case 'brief':
      return send(ws, brief());
    default:
      return log('unhandled control', msg.type);
  }
}

function wavInfo(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  const channels = buf.readUInt16LE(22);
  const rate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  // find the data chunk (iOS writes extra chunks like FLLR before it)
  let off = 12;
  let dataLen = 0;
  while (off + 8 <= buf.length) {
    const tag = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (tag === 'data') {
      dataLen = Math.min(len, buf.length - off - 8);
      break;
    }
    off += 8 + len + (len % 2);
  }
  return { channels, rate, bits, seconds: dataLen / (rate * channels * (bits / 8) || 1) };
}

wss.on('connection', (ws, req) => {
  const client = { ws, device: null, label: '', hello: false };
  const helloTimer = setTimeout(() => {
    if (!client.hello) ws.close(4400);
  }, 15000);
  let pinger = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!client.hello) {
      if (msg.type !== 'hello') return ws.close(4400);
      clearTimeout(helloTimer);
      const dev = deviceForToken(msg.token);
      if (!dev) {
        log(`hello refused (token ${String(msg.token).slice(0, 10)}…)`);
        send(ws, { type: 'error', error: 'This device is not paired with Notch.' });
        return ws.close(4401);
      }
      client.hello = true;
      client.device = dev;
      client.label = String(msg.label || dev.name);
      dev.last_seen = Date.now() / 1000;
      // same device name connected twice: keep the newer one (the real server does this too)
      for (const other of clients) {
        if (other.name === String(msg.device) && other.device?.id === dev.id) other.ws.close(4409);
      }
      client.name = String(msg.device);
      client.kind = msg.kind === 'desktop' ? 'desktop' : 'phone';
      clients.add(client);
      log(`hello from ${client.label} (${msg.kind}, ${msg.platform}, v${msg.version}, device=${msg.device})`);
      send(ws, {
        type: 'welcome', name: client.name, user: USER, device_online: deviceOnline && robot.online, computers,
        volume: { level: volume, levels: 10, db: -15 + 3 * volume },
        ...(LEGACY ? {} : { robot: robotInfo(), quiet_state: quietInfo() }),
      });
      activity('session', `phone connected: ${client.label}`);
      pinger = setInterval(() => send(ws, { type: 'ping', device_online: deviceOnline && robot.online, computers, ...(LEGACY ? {} : { robot: robotInfo() }) }), PING_MS);
      return;
    }

    if (LEGACY && ['conversations', 'conversation', 'alerts', 'tracking', ...CONTROLS].includes(msg.type)) {
      log('unhandled (LEGACY)', msg.type);
      return;
    }
    switch (msg.type) {
      case 'pong':
        break;
      case 'history': {
        const limit = Number(msg.limit) || 50;
        send(ws, { type: 'history', messages: history.slice(-limit) });
        break;
      }
      case 'ask': {
        const text = String(msg.text || '').trim();
        log(`ask ${msg.id}: ${text}`);
        activity('heard', `(typed on ${client.label}) ${text}`);
        answer(client, msg.id, text);
        break;
      }
      case 'ask_audio': {
        const buf = Buffer.from(String(msg.audio || ''), 'base64');
        const info = wavInfo(buf);
        const out = path.join(os.tmpdir(), 'notch-mock-last.wav');
        try {
          fs.writeFileSync(out, buf);
        } catch {
          /* ignore */
        }
        log(`ask_audio ${msg.id}: ${buf.length} bytes, ${info ? `${info.rate} Hz, ${info.channels} ch, ${info.bits} bit, ${info.seconds.toFixed(1)} s` : 'NOT a WAV'} (saved ${out})`);
        if (!info) return send(ws, { type: 'answer', id: msg.id, error: "That recording isn't a WAV file." });
        const heard = "What's on my plate today?";
        setTimeout(() => {
          send(ws, { type: 'transcript', id: msg.id, text: heard });
          activity('heard', `(spoken on ${client.label}) ${heard}`);
          answer(client, msg.id, heard);
        }, 700);
        break;
      }
      case 'voice_start':                    // the mic button, streamed while he talks (16 kHz mono 16-bit PCM)
        client.voice = { id: msg.id, bytes: 0 };
        break;
      case 'voice_chunk':
        if (client.voice && client.voice.id === msg.id) client.voice.bytes += Buffer.from(String(msg.pcm || ''), 'base64').length;
        break;
      case 'voice_cancel':
        client.voice = null;
        break;
      case 'voice_end': {
        const v = client.voice && client.voice.id === msg.id ? client.voice : null;
        client.voice = null;
        if (!v) return send(ws, { type: 'transcript', id: msg.id, error: 'That recording got lost. Try again?' });
        log(`voice ${msg.id}: ${(v.bytes / 32000).toFixed(1)} s streamed`);
        const heard = "What's on my plate today?";
        setTimeout(() => {
          send(ws, { type: 'transcript', id: msg.id, text: heard });
          activity('heard', `(spoken on ${client.label}) ${heard}`);
          answer(client, msg.id, heard);
        }, 300);
        break;
      }
      case 'volume': {                       // {level} or {step}; everyone hears the new value
        if (msg.level != null) volume = Math.max(1, Math.min(10, Math.round(Number(msg.level)) || volume));
        else if (msg.step) volume = Math.max(1, Math.min(10, volume + (msg.step > 0 ? 1 : -1)));
        for (const c of wss.clients) send(c, { type: 'volume', level: volume, levels: 10, db: -15 + 3 * volume });
        break;
      }
      case 'conversations': {
        const limit = Number(msg.limit) || 100;
        const items = conversations
          .filter((c) => c.messages.length)
          .map(summary)
          .sort((a, b) => b.end - a.end)
          .slice(0, limit);
        send(ws, { type: 'conversations', items });
        break;
      }
      case 'conversation': {
        const c = conversations.find((x) => x.id === msg.id);
        send(ws, { type: 'conversation', id: msg.id, conversation: c ? { ...summary(c), messages: c.messages } : null });
        break;
      }
      case 'alerts': {
        const limit = Number(msg.limit) || 100;
        send(ws, { type: 'alerts', items: alerts.slice().sort((a, b) => b.t - a.t).slice(0, limit) });
        break;
      }
      case 'tracking':
        send(ws, { type: 'tracking', ...tracking, saved: true, quiet_until: quietInfo().until, alert_prefs: { ...prefs }, automations: automations.map(shortAutomation) });
        break;
      case 'devices':
        send(ws, { type: 'devices', devices: publicDevices() });
        break;
      case 'revoke': {
        const target = devices.find((d) => d.id === (msg.id || msg.revoke));
        log(`revoke ${msg.revoke} (${target ? target.name : 'unknown'})`);
        if (target) {
          if (target.token) revoked.add(target.token);
          devices.splice(devices.indexOf(target), 1);
          for (const c of clients) {
            if (c.device?.id === target.id) {
              send(c.ws, { type: 'error', error: 'This device was unpaired.' });
              c.ws.close(4401);
            }
          }
          activity('session', `unpaired ${target.name}`);
        }
        send(ws, { type: 'devices', devices: publicDevices() });
        break;
      }
      case 'pair_code': {
        const urls = [`http://localhost:${PORT}`, ...lanUrls()];
        send(ws, {
          type: 'pair_code',
          code: CODE,
          expires_in: 600,
          urls,
          link: `notch://pair?c=${CODE}&u=${urls.map(encodeURIComponent).join('|')}`,
        });
        break;
      }
      default:
        if (CONTROLS.includes(msg.type)) control(client, msg);
        else log('unhandled', msg.type);
        break;
    }
  });

  ws.on('close', (code) => {
    clearTimeout(helloTimer);
    clearInterval(pinger);
    if (clients.delete(client)) {
      log(`${client.label} disconnected (${code})`);
      if (client.device) client.device.last_seen = Date.now() / 1000;
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const urls = [`http://localhost:${PORT}`, ...lanUrls()];
  log(`Notch mock server on ${urls.join('  ')}`);
  log(`web app: http://localhost:${PORT}/app/${fs.existsSync(path.join(DIST, 'index.html')) ? '' : '  (build it first: npx expo export --platform web)'}`);
  log(`pairing code: ${CODE}`);
  log(`pair link: notch://pair?c=${CODE}&u=${urls.slice(1).concat(urls[0]).map(encodeURIComponent).join('|')}`);
});

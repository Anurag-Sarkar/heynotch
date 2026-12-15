// The line to the Notch server. The app dials out (so it works with a server on this laptop or on a website),
// says hello with its tools, then runs the calls Notch sends. Reconnects by itself.
// Protocol: see server/desktop_bridge.py.
const { EventEmitter } = require('events');
const WebSocket = require('ws');

function wsUrl(base) {
  let u = String(base || '').trim().replace(/\/+$/, '');
  if (!u) throw new Error('No server address set.');
  if (!/^[a-z]+:\/\//i.test(u)) u = (/^(localhost|127\.|192\.168\.|10\.)/.test(u) ? 'http://' : 'https://') + u;
  u = u.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return /\/(desktop|client)$/.test(u) ? u : `${u}/client`;
}

class Connection extends EventEmitter {
  constructor({ settings, version, tools, onCall }) {
    super();
    this.settings = settings;
    this.version = version;
    this.tools = tools;               // () => tool definitions to announce
    this.onCall = onCall;             // async (tool, args) => {ok, output}
    this.ws = null;
    this.state = 'idle';              // idle | connecting | connected | refused | offline
    this.error = '';
    this.deviceOnline = false;
    this.user = '';
    this.retry = 1000;
    this.timer = null;
    this.watchdog = null;
    this.asks = new Map();
    this.nextAsk = 1;
    this.waiters = [];               // request(): [{type, resolve, timer}]
    this.computers = [];
    this.robot = null;               // {online, fw, rssi, uptime, muted, ip}
    this.quiet = { until: 0, prefs: {} };
    this.myName = '';                // what the server calls this computer
    this.atComputer = null;          // the computer he's at (server's view), or null = not known
    this.stopped = false;
  }

  // He's using another computer right now (the server knows from keyboard / mouse): don't show captions here
  elsewhere() { return !!(this.state === 'connected' && this.atComputer && this.myName && this.atComputer !== this.myName); }

  status() {
    return { state: this.state, error: this.error, deviceOnline: this.deviceOnline, url: this.url || '', user: this.user,
      computers: this.computers, robot: this.robot, quiet: this.quiet };
  }

  setState(state, error = '') {
    this.state = state;
    this.error = error;
    this.emit('status', this.status());
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    if (this.ws) { try { this.ws.terminate(); } catch { /* ignore */ } }
    this.ws = null;
    this.setState('idle');
  }

  restart() {
    this.stop();
    this.retry = 1000;
    this.start();
  }

  connect() {
    clearTimeout(this.timer);
    const s = this.settings.get();
    try { this.url = wsUrl(s.serverUrl); } catch (e) { this.setState('offline', e.message); return; }
    this.setState('connecting');
    const ws = new WebSocket(this.url, { handshakeTimeout: 10000, maxPayload: 50 * 1024 * 1024 });
    this.ws = ws;
    let refused = false;

    ws.on('open', () => {
      ws.send(JSON.stringify({
        type: 'hello', token: s.token || '', device: s.device || 'desktop', label: s.label || '', kind: 'desktop',
        platform: process.platform, version: this.version, tools: this.tools(),
      }));
      this.kick();
    });

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      this.kick();
      const waiter = this.waiters.find((w) => w.type === msg.type);
      if (waiter) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      }
      switch (msg.type) {
        case 'welcome':
          this.retry = 1000;
          this.features = Array.isArray(msg.features) ? msg.features : [];   // e.g. voice_stream (older servers: none)
          this.deviceOnline = !!msg.device_online;
          this.computers = msg.computers || [];
          this.user = msg.user || '';
          if (msg.robot) this.robot = msg.robot;
          if (msg.quiet) this.quiet = msg.quiet;
          this.myName = msg.name || '';
          this.atComputer = msg.at_computer || null;
          this.setState('connected');
          if (msg.volume) this.emit('volume', msg.volume);
          break;
        case 'volume':                  // the robot's volume (1-10), set here, on the website, the phone or by voice
          this.emit('volume', msg);
          break;
        case 'error':
          refused = true;
          this.setState('refused', msg.error || 'The server refused the connection.');
          break;
        case 'ping':
          this.deviceOnline = !!msg.device_online;
          this.computers = msg.computers || this.computers;
          if (msg.robot) this.robot = msg.robot;
          if ('at_computer' in msg) this.atComputer = msg.at_computer || null;
          this.send({ type: 'pong' });
          this.emit('status', this.status());
          break;
        case 'call': {
          const res = await this.onCall(msg.tool, msg.args || {});
          this.send({ type: 'result', id: msg.id, ok: res.ok, output: res.output, images: res.images || [] });
          break;
        }
        case 'answer': {
          const p = this.asks.get(msg.id);
          if (p) { this.asks.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); }
          break;
        }
        case 'activity':
          this.emit('activity', msg);
          break;
        case 'alert':                   // something that should reach him (approval, job, printer, WhatsApp…)
        case 'alert_update':            // an alert was answered / snoozed / expired somewhere
        case 'conversations_changed':   // fetch the chat list again
        case 'tracking_changed':        // reminders / watches / notes changed
        case 'automations_changed':     // schedules and triggers
        case 'pins_changed':
        case 'meeting_status':          // a meeting this computer recorded: transcribing, summarizing, done
        case 'approval_answer':         // an approval here, answered on the phone
        case 'job_stop':                // stop a second-brain job (from the phone / Home)
        case 'rule_toggle':             // switch a watched-folder rule
        case 'popup':                   // a notification for this computer (notify_rules.py on the server)
        case 'notify_rules':            // how each source tells him (changed somewhere)
          this.emit(msg.type, msg);
          break;
        case 'at_computer':             // he moved to another computer (or walked away: name null)
          this.atComputer = msg.name || null;
          this.emit('at_computer', this.atComputer);
          break;
        case 'quiet_state':             // Do Not Disturb / alert types changed
          this.quiet = { until: msg.until || 0, prefs: msg.prefs || {} };
          this.emit('quiet', this.quiet);
          break;
        case 'robot':                   // the robot's health changed (or it was muted)
          if (msg.robot) { this.robot = msg.robot; this.emit('robot', msg.robot); }
          break;
        default:
      }
    });

    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      clearTimeout(this.watchdog);
      this.ws = null;
      for (const [, p] of this.asks) { clearTimeout(p.timer); p.resolve({ error: 'Lost the connection to Notch.' }); }
      this.asks.clear();
      if (this.stopped) return;
      if (refused || code === 4401) {
        this.timer = setTimeout(() => this.connect(), 30000);   // wrong token: don't hammer the server
        return;
      }
      if (code === 4409) return;                               // replaced by a newer connection from this app
      if (this.state !== 'refused') this.setState('offline', this.error || 'Can\'t reach the Notch server.');
      this.timer = setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 30000);
    });

    ws.on('error', (e) => {
      const msg = e.code === 'ECONNREFUSED' ? 'Nothing is answering at that address. Is the Notch server running?'
        : e.code === 'ENOTFOUND' ? 'That server name doesn\'t exist.'
          : /\b(403|404)\b/.test(e.message) ? 'That Notch server doesn\'t support the desktop app yet (it needs desktop_bridge.py).'
            : e.message;
      this.error = msg;
    });
  }

  // No message for 70 s (the server pings every 20) = the line is dead: reconnect
  kick() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => { if (this.ws) this.ws.terminate(); }, 70000);
  }

  send(msg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  updateTools() {
    this.send({ type: 'tools', tools: this.tools() });
  }

  event(payload) {
    return this.send({ type: 'event', ...payload });
  }

  // Send a message and wait for the server's reply of a given type (pair_code, devices, history)
  request(msg, type, timeout = 10000) {
    return new Promise((resolve) => {
      if (this.state !== 'connected' || !this.send(msg)) { resolve({ error: 'Not connected to Notch.' }); return; }
      const w = { type, resolve };
      w.timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        resolve({ error: 'Notch didn\'t answer.' });
      }, timeout);
      this.waiters.push(w);
    });
  }

  ask(text, speak = false, images = null) {
    return new Promise((resolve) => {
      if (this.state !== 'connected') { resolve({ error: 'Not connected to Notch.' }); return; }
      const id = `a${this.nextAsk++}`;
      const timer = setTimeout(() => { this.asks.delete(id); resolve({ error: 'Notch took too long to answer.' }); }, 180000);
      this.asks.set(id, { resolve, timer });
      this.send({ type: 'ask', id, text, speak, ...(images && images.length ? { images } : {}) });
    });
  }
}

module.exports = { Connection, wsUrl };

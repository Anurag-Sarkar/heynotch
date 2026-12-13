// Meeting notes: records a call (the computer's own sound, so the other people, plus the microphone, so you) with the
// notch-record helper (src/native/record.swift), sends the recording to Notch in pieces, and when Notch has written the
// transcript and summary, saves them as a Markdown file in ~/Documents/Notch Meetings (with the audio next to it).
// macOS only for now (the helper uses ScreenCaptureKit). Protocol: PROTOCOL.md section 3, "Snip and ask, meetings".
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shell } = require('electron');
const sys = require('./sys');

const CHUNK = 768 * 1024;                  // bytes of audio per message (about 1 MB once base64)
const FOLDER = path.join(os.homedir(), 'Documents', 'Notch Meetings');

const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

class Meetings extends EventEmitter {
  constructor({ conn, userData, onFile, notify }) {
    super();
    this.conn = conn;                       // the Connection (send, status)
    this.dir = path.join(userData, 'meetings');
    this.onFile = onFile;                   // (path, summary) the window's Files section
    this.notify = notify;                   // (title, body)
    this.cur = null;                        // the meeting being recorded / sent / summarized
    this.child = null;
  }

  // the recorder uses ScreenCaptureKit's audio capture: macOS 13 (Darwin 22) or later
  available() { return sys.IS_MAC && Number(os.release().split('.')[0]) >= 22; }

  bin() {
    return path.join(__dirname, '..', 'assets', 'bin', 'notch-record').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  }

  // What the window, the tray and the pill show: {id, stage, started, seconds, warn, error, title, file}
  info() {
    const c = this.cur;
    if (!c) return null;
    return { id: c.id, stage: c.stage, started: c.started, seconds: Math.round(c.seconds || 0), warn: c.warn || '', error: c.error || '',
      title: c.title || '', file: c.file || '', system: c.system, mic: c.mic };
  }

  recording() { return !!(this.cur && (this.cur.stage === 'starting' || this.cur.stage === 'recording')); }

  set(patch) {
    Object.assign(this.cur, patch);
    this.emit('change', this.info());
  }

  start({ title = '' } = {}) {
    if (!this.available()) return { ok: false, error: 'Meeting notes work on a Mac for now.' };
    if (this.recording()) return { ok: true, already: true };
    if (this.cur && !['done', 'error'].includes(this.cur.stage)) return { ok: false, error: 'The last meeting is still being written up. Give it a minute.' };
    if (!fs.existsSync(this.bin())) return { ok: false, error: 'The recorder isn\'t built into this copy of Notch Desktop.' };
    fs.mkdirSync(this.dir, { recursive: true });
    const id = `m${Date.now().toString(36)}`;
    const wav = path.join(this.dir, `${id}.wav`);
    this.cur = { id, wav, stage: 'starting', started: Date.now(), seconds: 0, title: safeName(title) };
    let child;
    try {
      child = spawn(this.bin(), ['--out', wav], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      this.set({ stage: 'error', error: e.message });
      return { ok: false, error: e.message };
    }
    this.child = child;
    child.stdin.on('error', () => {});
    child.on('error', (e) => { if (this.cur && this.cur.id === id) this.set({ stage: 'error', error: e.message }); });
    let stderr = '';
    child.stderr.on('data', (b) => { stderr = (stderr + b.toString()).slice(-2000); });
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (!this.cur || this.cur.id !== id) return;
      if (m.event === 'started') this.set({ stage: 'recording', system: !!m.system, mic: !!m.mic });
      else if (m.event === 'level') { this.cur.seconds = Number(m.seconds) || this.cur.seconds; this.emit('tick', this.info()); }
      else if (m.event === 'warning') this.set({ warn: String(m.message || '') });
      else if (m.event === 'error') this.set({ error: String(m.message || 'The recorder stopped.') });
      else if (m.event === 'stopped') this.cur.seconds = Number(m.seconds) || this.cur.seconds;
    });
    child.on('exit', (code) => {
      this.child = null;
      if (!this.cur || this.cur.id !== id) return;
      const size = (() => { try { return fs.statSync(wav).size; } catch { return 0; } })();
      if (code !== 0 && size < 32000) {
        this.set({ stage: 'error', error: this.cur.error || stderr.trim().split('\n').pop() || `The recorder stopped (code ${code}).` });
        return;
      }
      if ((this.cur.seconds || 0) < 3 || size < 64000) { this.set({ stage: 'error', error: 'That recording was too short to write up.' }); return; }
      this.send().catch((e) => this.set({ stage: 'error', error: e.message }));
    });
    return { ok: true };
  }

  stop() {
    if (!this.child) return false;
    try { this.child.stdin.write('stop\n'); } catch { /* closed */ }
    const child = this.child;
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGTERM'); }, 4000).unref();
    this.set({ stage: 'uploading' });
    return true;
  }

  // Smaller to send: AAC in an .m4a (about 15 MB an hour instead of 115) when afconvert is there (every Mac)
  async compress(wav) {
    const m4a = wav.replace(/\.wav$/, '.m4a');
    const r = await sys.run('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '48000', wav, m4a], { timeout: 600000 }).catch(() => null);
    if (r && r.code === 0 && fs.existsSync(m4a) && fs.statSync(m4a).size > 1000) return { file: m4a, format: 'm4a' };
    return { file: wav, format: 'wav' };
  }

  async send() {
    const c = this.cur;
    this.set({ stage: 'uploading' });
    const { file, format } = await this.compress(c.wav);
    c.audio = file;
    if (file !== c.wav) shell.trashItem(c.wav).catch(() => {});     // the .m4a has it all now
    if (this.conn.status().state !== 'connected') {
      this.set({ stage: 'error', error: `Not connected to Notch, so it couldn't be written up. The recording is kept: ${file.replace(os.homedir(), '~')}` });
      return;
    }
    const buf = fs.readFileSync(file);
    const pieces = Math.max(1, Math.ceil(buf.length / CHUNK));
    for (let seq = 0; seq < pieces; seq++) {
      const ok = this.conn.send({
        type: 'meeting_upload', id: c.id, seq, data: buf.subarray(seq * CHUNK, (seq + 1) * CHUNK).toString('base64'),
        last: seq === pieces - 1, format, title: c.title || undefined, started: c.started / 1000,
      });
      if (!ok) { this.set({ stage: 'error', error: `Lost the connection while sending. The recording is kept: ${file.replace(os.homedir(), '~')}` }); return; }
      if (seq % 4 === 3) await sys.sleep(30);            // let pings through
    }
  }

  // meeting_status from the server
  status(msg) {
    const c = this.cur;
    if (!c || msg.id !== c.id) return;
    if (msg.stage === 'error') { this.set({ stage: 'error', error: String(msg.error || 'Notch couldn\'t write it up.') }); return; }
    if (msg.stage !== 'done') { this.set({ stage: msg.stage === 'received' ? 'transcribing' : msg.stage }); return; }
    const title = safeName(msg.title) || c.title || 'Meeting';
    const when = new Date(c.started);
    const mins = Math.max(1, Math.round((c.seconds || 0) / 60));
    let md = `# ${title}\n\n${when.toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })} · ${mins} min\n\n`;
    md += `${String(msg.summary || '').trim()}\n\n## Transcript\n\n${String(msg.transcript || '').trim()}\n`;
    let file = '';
    try {
      fs.mkdirSync(FOLDER, { recursive: true });
      const base = path.join(FOLDER, `${stamp(when)} ${title}`);
      file = `${base}.md`;
      fs.writeFileSync(file, md);
      if (c.audio && fs.existsSync(c.audio)) {
        const audio = `${base}${path.extname(c.audio)}`;
        try { fs.renameSync(c.audio, audio); } catch { fs.copyFileSync(c.audio, audio); }
      }
    } catch (e) {
      this.set({ stage: 'error', error: `Couldn't save the notes: ${e.message}` });
      return;
    }
    this.set({ stage: 'done', title, file, summary: String(msg.summary || '') });
    if (this.onFile) this.onFile(file, `Meeting notes: ${title}`);
    if (this.notify) this.notify(`Meeting notes ready: ${title}`, String(msg.summary || '').replace(/^#+\s*/gm, '').split('\n').filter(Boolean).slice(1, 3).join(' '));
  }

  shutdown() { if (this.child) this.stop(); }
}

module.exports = { Meetings, FOLDER };

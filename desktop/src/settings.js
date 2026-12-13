// Settings, saved as JSON in the app's data folder. Secrets (server token, API keys) are encrypted with the
// system keychain when it's available (Electron safeStorage).
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');
const sys = require('./sys');
const { defaultFolders, systemFolder, pretty } = require('./tools/paths');

const SECRETS = [['token'], ['session'], ['upscaler', 'stabilityKey']];
// Where Notch lives on the internet: a new computer pairs here with just a code (Change… for a server at home)
const DEFAULT_SERVER = process.env.NOTCH_DEFAULT_SERVER || 'https://notch.heynotch.in';

function computerName() {
  if (sys.IS_MAC) {
    try { return require('child_process').execFileSync('scutil', ['--get', 'ComputerName']).toString().trim(); } catch { /* fall through */ }
  }
  return require('os').hostname().replace(/\.local$/, '');
}

function defaults() {
  return {
    ...require('./tools').defaults(),            // what the tool modules need (snippets, watch rules, local apps…)
    theme: 'system',                             // system | light | dark
    pill: {                                      // the notch pill (pill.js)
      enabled: true,
      idleEyes: sys.IS_MAC,                      // Notch's eyes beside the notch when nothing's going on
      captions: 'computer',                      // computer | always | never
      position: 'top',                           // top (centre, over the notch) | right (against the right edge)
      quietInMeetings: true,                     // no captions while Zoom is in a meeting / sharing
      quiet: false,                              // no captions at all for now (menu bar > Quiet)
      shortcut: '',                              // '' = Option+Z (Mac) / Ctrl+Alt+Space (Windows)
    },
    serverUrl: process.env.NOTCH_SERVER || 'http://localhost:8765',
    token: '',
    session: '',                                 // the account sign-in (signing out ends it on the server)
    account: null,                               // { email, owner } once signed in
    deviceId: '',                                // this computer in the account's devices
    device: process.platform === 'win32' ? 'pc' : 'desktop',      // tool prefix: two computers must not share one
    label: computerName(),
    paused: false,
    openAtLogin: false,
    speakTyped: false,
    folders: defaultFolders(),
    allowHidden: false,
    tools: {},
    appAliases: { fusion: 'Autodesk Fusion', chrome: 'Google Chrome', 'vs code': 'Visual Studio Code', vscode: 'Visual Studio Code' },
    gmailAccount: '',
    claude: { path: '', folder: pretty(systemFolder('documents')), args: '--permission-mode acceptEdits', allowedTools: '', timeoutMin: 20, fusion: true },
    upscaler: { provider: 'auto', realesrganPath: '', stabilityKey: '' },
    ffmpegPath: '',
    pandocPath: '',
    routines: [
      { name: 'Start work', steps: 'app: Autodesk Fusion\nurl: mail.google.com\nfolder: ~/Downloads' },
    ],
  };
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  return out;
}

function getIn(o, keys) { return keys.reduce((x, k) => (x == null ? x : x[k]), o); }
function setIn(o, keys, v) {
  let cur = o;
  keys.slice(0, -1).forEach((k) => { cur[k] = isObj(cur[k]) ? { ...cur[k] } : {}; cur = cur[k]; });
  cur[keys[keys.length - 1]] = v;
}

const canEncrypt = () => { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } };

class Settings {
  constructor() {
    this.file = path.join(app.getPath('userData'), 'settings.json');
    this.listeners = [];
    this.data = defaults();
    this.firstRun = !fs.existsSync(this.file);
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const keys of SECRETS) {
        const v = getIn(saved, keys);
        if (typeof v === 'string' && v.startsWith('enc:')) {
          try { setIn(saved, keys, safeStorage.decryptString(Buffer.from(v.slice(4), 'base64'))); } catch { setIn(saved, keys, ''); }
        }
      }
      this.data = merge(this.data, saved);
    } catch { /* first run */ }
  }

  get() { return this.data; }

  // patch: nested object, or {"claude.folder": "~/x"} style dotted keys
  set(patch) {
    let next = this.data;
    for (const [k, v] of Object.entries(patch || {})) {
      if (k.includes('.')) { next = { ...next }; setIn(next, k.split('.'), v); } else {
        next = merge(next, { [k]: v });
      }
    }
    const before = this.data;
    this.data = next;
    this.save();
    this.listeners.forEach((fn) => fn(this.data, before));
    return this.data;
  }

  save() {
    const copy = JSON.parse(JSON.stringify(this.data));
    if (canEncrypt()) {
      for (const keys of SECRETS) {
        const v = getIn(copy, keys);
        if (v) setIn(copy, keys, 'enc:' + safeStorage.encryptString(v).toString('base64'));
      }
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(copy, null, 2));
  }

  onChange(fn) { this.listeners.push(fn); }
}

module.exports = { Settings, defaults, DEFAULT_SERVER };

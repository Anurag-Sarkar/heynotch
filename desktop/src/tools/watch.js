// Watched folders: when a new file lands in a folder he picked (Downloads, Desktop, ...), do something with it on
// its own: move or copy it somewhere, convert it, open it, or rename it ("move new STL files from Downloads to
// 3D Models"). Actions go through the normal tools (app.runTool), so Allow/Ask/Off, undo and the activity log
// work the same as when Notch does it by voice.
//
// A file counts as new when it appears after the rule started watching (files already there are left alone). It
// is handled once it is complete: browser partial downloads (.crdownload, .part, .download, .tmp) and hidden
// files are skipped, and the size must stay the same for ~2 s.
//
// Several rules on one folder: they are tried in order; a move or rename ends it for that file, copy / convert /
// open let the next matching rule run too.
const fs = require('fs');
const path = require('path');
const P = require('./paths');

let KINDS;
function kinds() {
  if (!KINDS) {
    try { KINDS = require('./files').KINDS; } catch { KINDS = {}; }
  }
  return KINDS;
}

const ACTIONS = ['move', 'copy', 'convert', 'open', 'rename'];
const PARTIAL = /\.(crdownload|part|partial|download|tmp|temp|opdownload|filepart|crswap|!ut)$/i;
const PARTIAL_SIBLING = ['.crdownload', '.part', '.download', '.partial', '.opdownload'];
const IGNORE = new Set(['desktop.ini', 'thumbs.db', 'icon\r']);
const tuning = { stableMs: 2000, checkMs: 1000, settingsMs: 4000, rescanMs: 60000, giveUpMs: 30 * 60000, debounceMs: 300 };

const defaults = { watchRules: [] };

let app = null;
let sig = '';
let timers = [];
let lastRescan = 0;
const folders = new Map();      // real folder -> { dir, watcher, known: Set(names), error, debounce }
const candidates = new Map();   // file -> { dir, size, mtime, stableSince, since }
const own = new Map();          // files our own actions made -> expiry time
const stats = new Map();        // rule id -> { fired, lastFile, lastAt, lastResult, error }
let queue = Promise.resolve();

const ext = (p) => path.extname(p).slice(1).toLowerCase();
const normFormat = (f) => String(f || '').toLowerCase().replace(/^\./, '').replace('jpeg', 'jpg').replace(/^tiff$/, 'tif');

function skipName(name) {
  return !name || name.startsWith('.') || name.startsWith('~$') || name.endsWith('~') || PARTIAL.test(name)
    || IGNORE.has(name.toLowerCase());
}

function listNames(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

function stat(id) {
  if (!stats.has(id)) stats.set(id, { fired: 0, lastFile: '', lastAt: 0, lastResult: '', error: '' });
  return stats.get(id);
}

function activeRules(s) {
  return (s.watchRules || []).filter((r) => r && r.id && r.enabled !== false && r.folder && ACTIONS.includes(r.action));
}

function ruleDir(r, s) {
  return P.allowed(r.folder, s);
}

// ---------- watching ----------

function openFolder(dir) {
  const f = { dir, watcher: null, known: new Set(listNames(dir)), error: '', debounce: null };
  try {
    f.watcher = fs.watch(dir, { persistent: false }, () => schedule(f));
    f.watcher.on('error', (e) => {
      f.error = e.message;
      try { f.watcher.close(); } catch { /* gone */ }
      f.watcher = null;
    });
  } catch (e) {
    f.error = e.message;
  }
  folders.set(dir, f);
  return f;
}

function closeFolder(f) {
  if (f.debounce) clearTimeout(f.debounce);
  if (f.watcher) try { f.watcher.close(); } catch { /* gone */ }
  for (const [file, c] of candidates) if (c.dir === f.dir) candidates.delete(file);
}

function schedule(f) {
  if (f.debounce) return;
  f.debounce = setTimeout(() => { f.debounce = null; scan(f); }, tuning.debounceMs);
}

function scan(f) {
  const names = listNames(f.dir);
  const now = new Set(names);
  for (const n of [...f.known]) {
    if (!now.has(n)) { f.known.delete(n); candidates.delete(path.join(f.dir, n)); }
  }
  for (const n of names) {
    if (f.known.has(n)) continue;
    f.known.add(n);
    if (skipName(n)) continue;
    const file = path.join(f.dir, n);
    if (isOwn(file)) continue;
    candidates.set(file, { dir: f.dir, size: -1, mtime: -1, stableSince: Date.now(), since: Date.now() });
  }
  // a partial download (x.pdf.crdownload) that turns into x.pdf shows up here as a new name, which is what we want
}

function isOwn(file) {
  const t = own.get(file);
  if (!t) return false;
  if (t < Date.now()) { own.delete(file); return false; }
  return true;
}

function check() {
  if (!candidates.size) return;
  const now = Date.now();
  for (const [file, c] of candidates) {
    let st;
    try { st = fs.statSync(file); } catch { candidates.delete(file); continue; }
    if (!st.isFile() || isOwn(file) || now - c.since > tuning.giveUpMs) { candidates.delete(file); continue; }
    const busy = PARTIAL_SIBLING.some((x) => fs.existsSync(file + x));
    if (busy || st.size === 0 || st.size !== c.size || st.mtimeMs !== c.mtime) {
      c.size = st.size;
      c.mtime = st.mtimeMs;
      c.stableSince = now;
      continue;
    }
    if (now - c.stableSince < tuning.stableMs) continue;
    candidates.delete(file);
    queue = queue.then(() => handle(file, c.dir)).catch((e) => console.warn('[watch]', e && e.message));
  }
}

// Bring the watchers in line with the settings (call after settings change; also runs every few seconds)
function sync(force) {
  if (!app) return;
  const s = app.settings() || {};
  const next = JSON.stringify([s.watchRules || [], s.folders || [], !!s.allowHidden]);
  if (next === sig && !force) return;
  sig = next;
  const want = new Set();
  for (const r of activeRules(s)) {
    const st = stat(r.id);
    try {
      const dir = ruleDir(r, s);
      if (!isDir(dir)) throw new Error(`${P.pretty(dir)} doesn't exist.`);
      want.add(dir);
      st.error = '';
    } catch (e) {
      st.error = e.message;
    }
  }
  for (const [dir, f] of folders) if (!want.has(dir)) { closeFolder(f); folders.delete(dir); }
  for (const dir of want) if (!folders.has(dir)) openFolder(dir);
}

function tick() {
  sync(false);
  for (const [file, t] of own) if (t < Date.now()) own.delete(file);
  if (Date.now() - lastRescan > tuning.rescanMs) {        // in case the system dropped an event; also revive watchers
    lastRescan = Date.now();
    for (const f of folders.values()) {
      if (!f.watcher && isDir(f.dir)) {
        const known = f.known;
        closeFolder(f);
        openFolder(f.dir).known = known;
      }
      scan(f);
    }
  }
}

// ---------- doing the action ----------

function matches(r, file) {
  const m = r.match || {};
  const name = path.basename(file);
  const x = ext(name);
  const K = kinds();
  const exts = new Set([
    ...(m.ext || []).map((e) => String(e).toLowerCase().replace(/^\./, '')),
    ...(m.kinds || []).flatMap((k) => K[k] || []),
  ]);
  if (exts.size && !exts.has(x)) return false;
  if (m.name && !name.toLowerCase().includes(String(m.name).toLowerCase())) return false;
  if (r.action === 'convert' && (x === normFormat(r.format) || (x === 'jpeg' && normFormat(r.format) === 'jpg'))) return false;
  return true;
}

function pad(n) { return String(n).padStart(2, '0'); }

function patternName(pattern, file) {
  const d = new Date();
  const name = path.basename(file, path.extname(file));
  const vals = {
    name, ext: ext(file), date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}-${pad(d.getMinutes())}`, year: String(d.getFullYear()), month: pad(d.getMonth() + 1),
    day: pad(d.getDate()),
  };
  const out = String(pattern || '{name}').replace(/\{(\w+)\}/g, (all, k) => (k.toLowerCase() in vals ? vals[k.toLowerCase()] : all));
  return out.replace(/[\\/:]/g, '-').trim() || name;
}

function outcome(res) {
  if (res && typeof res === 'object') {
    if ('ok' in res) return { ok: !!res.ok, text: String(res.output ?? res.text ?? '') };
    if ('text' in res) return { ok: true, text: String(res.text) };
  }
  return { ok: true, text: String(res ?? '') };
}

function spoken(file) {
  const x = ext(file);
  const stem = path.basename(file, path.extname(file)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const what = x ? x.toUpperCase() : 'file';
  return stem && stem.length <= 32 ? `the new ${what}, ${stem},` : `the new ${what}`;
}

function folderName(p) { try { return path.basename(P.expand(p)); } catch { return String(p); } }

function announceText(r, file, ok, text) {
  const w = spoken(file);
  if (!ok) {
    const verb = { move: 'move', copy: 'copy', convert: 'convert', open: 'open', rename: 'rename' }[r.action];
    return `Couldn't ${verb} ${w.replace(/,$/, '')}: ${String(text).split('\n')[0].slice(0, 160)}`;
  }
  switch (r.action) {
    case 'move': return `Moved ${w} to ${folderName(r.to)}.`;
    case 'copy': return `Copied ${w} to ${folderName(r.to)}.`;
    case 'convert': return `Converted ${w} to ${normFormat(r.format).toUpperCase()}${r.to ? ` in ${folderName(r.to)}` : ''}.`;
    case 'open': return `Opened ${w.replace(/,$/, '')}.`;
    case 'rename': {
      const m = /Renamed to (.+?)\.?$/.exec(text);
      return `Renamed ${w.replace(/,$/, '')} to ${m ? path.basename(m[1], path.extname(m[1])) : patternName(r.pattern, file)}.`;
    }
    default: return '';
  }
}

async function apply(r, file, dir) {
  const before = new Set(listNames(dir));
  let res;
  try {
    if (r.action === 'move') res = await app.runTool('move_files', { paths: [file], destination: r.to });
    else if (r.action === 'copy') res = await app.runTool('move_files', { paths: [file], destination: r.to, copy: true });
    else if (r.action === 'convert') res = await app.runTool('convert_file', { paths: [file], to: normFormat(r.format), ...(r.to ? { output_folder: r.to } : {}) });
    else if (r.action === 'open') res = await app.runTool('open', { target: file });
    else if (r.action === 'rename') res = await app.runTool('rename_file', { path: file, new_name: patternName(r.pattern, file) });
  } catch (e) {
    res = { ok: false, output: (e && e.message) || String(e) };
  }
  // whatever our action made in the watched folder (a renamed file, a converted copy) is ours: don't treat it as new
  const f = folders.get(dir);
  for (const n of listNames(dir)) {
    if (before.has(n)) continue;
    own.set(path.join(dir, n), Date.now() + 10 * 60000);
    if (f) f.known.add(n);
  }
  return outcome(res);
}

async function handle(file, dir) {
  if (!app) return;
  const s = app.settings() || {};
  if (s.paused || isOwn(file) || !fs.existsSync(file)) return;
  const list = activeRules(s).filter((r) => { try { return ruleDir(r, s) === dir; } catch { return false; } });
  for (const r of list) {
    if (!fs.existsSync(file)) break;
    if (!matches(r, file)) continue;
    const { ok, text } = await apply(r, file, dir);
    const st = stat(r.id);
    Object.assign(st, { fired: st.fired + 1, lastFile: path.basename(file), lastAt: Date.now(), lastResult: text.slice(0, 300), error: ok ? '' : text.slice(0, 300) });
    if (r.announce !== false) {
      try { app.event({ event: 'notify', text: announceText(r, file, ok, text) }); } catch { /* offline */ }
    }
    if (ok && (r.action === 'move' || r.action === 'rename')) break;
  }
}

// ---------- public ----------

function init(a) {
  app = a;
  stop();
  sync(true);
  lastRescan = Date.now();
  timers = [setInterval(check, tuning.checkMs), setInterval(tick, tuning.settingsMs)];
  for (const t of timers) if (t.unref) t.unref();
}

function settingsChanged() { sync(false); }

function stop() {
  for (const t of timers) clearInterval(t);
  timers = [];
  for (const f of folders.values()) closeFolder(f);
  folders.clear();
  candidates.clear();
  sig = '';
}

function describeMatch(m) {
  m = m || {};
  const parts = [];
  if (m.ext && m.ext.length) parts.push(m.ext.map((e) => String(e).replace(/^\./, '').toUpperCase()).join('/'));
  if (m.kinds && m.kinds.length) parts.push(m.kinds.map((k) => ({ model3d: '3D model', image: 'image' }[k] || k)).join('/'));
  let s = parts.length ? `${parts.join(' or ')} files` : 'files';
  if (m.name) s += ` with "${m.name}" in the name`;
  return s;
}

function describeRule(r) {
  const what = describeMatch(r.match);
  const act = {
    move: `move them to ${r.to}`, copy: `copy them to ${r.to}`,
    convert: `convert them to ${normFormat(r.format).toUpperCase()}${r.to ? ` (into ${r.to})` : ''}`,
    open: 'open them', rename: `rename them to "${r.pattern}"`,
  }[r.action] || r.action;
  return `new ${what} in ${r.folder}: ${act}${r.announce === false ? ', quietly' : ''}${r.enabled === false ? ' [switched off]' : ''}`;
}

// For the Settings page: [{id, folder, description, enabled, watching, error, fired, lastFile, lastAt}]
function status() {
  const s = app ? (app.settings() || {}) : {};
  return (s.watchRules || []).map((r) => {
    const st = stats.get(r.id) || {};
    let dir = null;
    try { dir = ruleDir(r, s); } catch { /* error is in st */ }
    const f = dir ? folders.get(dir) : null;
    return {
      id: r.id, folder: r.folder, description: describeRule(r), enabled: r.enabled !== false,
      watching: !!(f && f.watcher) && r.enabled !== false, error: st.error || (f && f.error) || '',
      fired: st.fired || 0, lastFile: st.lastFile || '', lastAt: st.lastAt || 0,
    };
  });
}

function needApp() {
  if (!app || typeof app.setSettings !== 'function') throw new Error('Watched folders are not ready yet; try again in a moment.');
}

function newId() { return 'w' + Math.random().toString(36).slice(2, 8); }

const kindNames = () => Object.keys(kinds());

module.exports = [
  {
    name: 'add_watch_rule',
    category: 'Watched folders',
    risk: 'ask',
    description: 'Set up an automatic rule: whenever a new file lands in a folder, do something with it. Examples: "move new STL '
      + 'and 3MF files from Downloads to ~/Documents/3D Models" (action move, ext ["stl","3mf"]), "convert new HEIC photos on the '
      + 'Desktop to JPG" (action convert, format jpg, ext ["heic"]), "put today\'s date in front of new PDFs in Downloads" '
      + '(action rename, pattern "{date}-{name}"). Only files that arrive after the rule is made are touched. Read the rule '
      + 'back in one sentence and get a yes before calling this.',
    input_schema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Folder to watch, e.g. "downloads", "~/Desktop"' },
        action: { type: 'string', enum: ACTIONS },
        to: { type: 'string', description: 'move/copy: destination folder (required). convert: optional output folder' },
        format: { type: 'string', description: 'convert: target format, e.g. jpg, png, pdf, mp3' },
        pattern: { type: 'string', description: 'rename: new name with {name} {date} {time} {year} {month} {day}; the extension is kept' },
        kinds: { type: 'array', items: { type: 'string' }, description: 'Only these kinds: image, video, audio, pdf, document, spreadsheet, presentation, archive, installer, model3d, code, font' },
        ext: { type: 'array', items: { type: 'string' }, description: 'Only these extensions, e.g. ["stl","3mf"]' },
        name: { type: 'string', description: 'Only files whose name contains this' },
        announce: { type: 'boolean', description: 'Say it out loud when the rule acts (default true)' },
      },
      required: ['folder', 'action'],
    },
    summary: (a) => `Watch rule: ${describeRule({ folder: a.folder, action: a.action, to: a.to, format: a.format, pattern: a.pattern, announce: a.announce, match: { kinds: a.kinds, ext: a.ext, name: a.name } })}`,
    async run(a, ctx) {
      needApp();
      const s = ctx.settings || app.settings();
      const action = String(a.action || '').toLowerCase();
      if (!ACTIONS.includes(action)) throw new Error(`action must be one of ${ACTIONS.join(', ')}.`);
      const dir = P.allowed(a.folder, s);
      if (!isDir(dir)) throw new Error(`${P.pretty(dir)} isn't a folder that exists.`);
      const rule = { id: newId(), folder: P.pretty(dir), match: {}, action, announce: a.announce !== false, enabled: true };
      const K = kinds();
      if (a.kinds && a.kinds.length) {
        const bad = a.kinds.filter((k) => !K[k]);
        if (bad.length) throw new Error(`Unknown kind ${bad.join(', ')}. Use: ${kindNames().join(', ')}.`);
        rule.match.kinds = a.kinds.map(String);
      }
      if (a.ext && a.ext.length) rule.match.ext = a.ext.map((e) => String(e).toLowerCase().replace(/^\./, '')).filter(Boolean);
      if (a.name) rule.match.name = String(a.name);
      if (action === 'move' || action === 'copy') {
        if (!a.to) throw new Error(`A ${action} rule needs a destination folder (to).`);
        const to = P.allowed(a.to, s);
        if (to === dir) throw new Error('The destination is the folder being watched.');
        rule.to = P.pretty(to);
      }
      if (action === 'convert') {
        if (!a.format) throw new Error('A convert rule needs a format, e.g. jpg or pdf.');
        rule.format = normFormat(a.format);
        if (a.to) rule.to = P.pretty(P.allowed(a.to, s));
      }
      if (action === 'rename') {
        if (!a.pattern || !String(a.pattern).trim()) throw new Error('A rename rule needs a pattern, e.g. "{date}-{name}".');
        rule.pattern = String(a.pattern).trim();
      }
      const current = (app.settings() || {}).watchRules || [];
      const same = current.find((r) => r.folder === rule.folder && r.action === rule.action && (r.to || '') === (rule.to || '')
        && (r.format || '') === (rule.format || '') && (r.pattern || '') === (rule.pattern || '')
        && JSON.stringify(r.match || {}) === JSON.stringify(rule.match));
      if (same) {
        if (same.enabled === false) {
          app.setSettings({ watchRules: current.map((r) => (r.id === same.id ? { ...r, enabled: true } : r)) });
          sync(true);
          return `That rule already existed (${same.id}); switched it back on: ${describeRule({ ...same, enabled: true })}.`;
        }
        return `That rule is already set up (${same.id}): ${describeRule(same)}.`;
      }
      app.setSettings({ watchRules: [...current, rule] });
      sync(true);
      const st = stats.get(rule.id);
      return `Rule ${rule.id} is on: ${describeRule(rule)}.${st && st.error ? ` But: ${st.error}` : ''}`;
    },
  },
  {
    name: 'list_watch_rules',
    category: 'Watched folders',
    risk: 'read',
    description: 'List the watched-folder rules (what happens to new files in which folder), with their ids and when they last acted.',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'List watched-folder rules',
    async run(_a, ctx) {
      const rules = ((app ? app.settings() : ctx.settings) || {}).watchRules || [];
      if (!rules.length) return 'No watched-folder rules yet.';
      const st = status();
      return rules.map((r) => {
        const x = st.find((y) => y.id === r.id) || {};
        const extra = [x.fired ? `acted ${x.fired}x, last on ${x.lastFile}` : '', x.error ? `problem: ${x.error}` : ''].filter(Boolean).join('; ');
        return `${r.id}: ${describeRule(r)}${extra ? ` (${extra})` : ''}`;
      }).join('\n');
    },
  },
  {
    name: 'remove_watch_rule',
    category: 'Watched folders',
    description: 'Delete a watched-folder rule by its id (from list_watch_rules). Files it already handled stay where they are.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    summary: (a) => `Remove watch rule ${a.id}`,
    async run(a) {
      needApp();
      const current = (app.settings() || {}).watchRules || [];
      const id = String(a.id || '').trim();
      const r = current.find((x) => x.id === id);
      if (!r) throw new Error(`No rule ${id}. Rules: ${current.map((x) => x.id).join(', ') || 'none'}.`);
      app.setSettings({ watchRules: current.filter((x) => x.id !== id) });
      stats.delete(id);
      sync(true);
      return `Removed rule ${id} (${describeRule(r)}).`;
    },
  },
];

module.exports.defaults = defaults;
module.exports.init = init;
module.exports.settingsChanged = settingsChanged;
module.exports.status = status;
module.exports.stop = stop;
module.exports.describeRule = describeRule;
module.exports._test = { tuning, matches, patternName, announceText, folders, candidates };

// Turning spoken paths ("downloads", "~/Desktop/photo.png") into real ones, and keeping Notch inside the
// folders you allowed (Settings > Folders).
const fs = require('fs');
const path = require('path');
const { HOME } = require('../sys');

// Spoken folder names -> Electron's names for the real system folders. Electron knows where they really are,
// e.g. Desktop and Documents inside OneDrive on many Windows PCs, Movies vs Videos.
const SPECIAL = {
  home: 'home', desktop: 'desktop', downloads: 'downloads', download: 'downloads', documents: 'documents',
  document: 'documents', docs: 'documents', pictures: 'pictures', photos: 'pictures', images: 'pictures',
  movies: 'videos', videos: 'videos', video: 'videos', music: 'music',
};

function systemFolder(name) {
  try { return require('electron').app.getPath(name); } catch { return path.join(HOME, name[0].toUpperCase() + name.slice(1)); }
}

// Never touched, even inside an allowed folder: app data, keychains, settings
const PRIVATE = [path.join(HOME, 'Library'), path.join(HOME, 'AppData')];

function defaultFolders() {
  return ['desktop', 'documents', 'downloads', 'pictures', 'videos', 'music'].map((n) => pretty(systemFolder(n)));
}

function expand(p) {
  let s = String(p || '').trim().replace(/^["']|["']$/g, '');
  if (!s) throw new Error('No path given.');
  if (s.startsWith('file://')) s = decodeURIComponent(s.slice(7));
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return path.join(HOME, s.slice(1));
  const first = s.split(/[\\/]/)[0];
  const key = first.toLowerCase();
  if (!path.isAbsolute(s) && key in SPECIAL) return path.join(systemFolder(SPECIAL[key]), s.slice(first.length));
  if (path.isAbsolute(s)) return path.normalize(s);
  return path.join(HOME, s);               // "Projects/x" means ~/Projects/x
}

function pretty(p) {
  return p.startsWith(HOME) ? '~' + p.slice(HOME.length).replace(/\\/g, '/') : p;
}

function roots(settings) {
  const list = (settings.folders && settings.folders.length ? settings.folders : defaultFolders());
  return list.map((f) => {
    const full = path.resolve(expand(f));
    try { return fs.realpathSync(full); } catch { return full; }
  });
}

// The real location (symlinks followed), even for a file that doesn't exist yet.
function real(p) {
  let cur = p;
  const rest = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Resolve a path and make sure Notch may touch it. Throws a readable error otherwise.
// Files he handed over himself (dropped on Notch, or picked when Notch asked): usable wherever they are
const granted = new Set();
function grant(paths) {
  for (const p of paths || []) { try { granted.add(real(path.resolve(expand(p)))); } catch { /* gone */ } }
  while (granted.size > 500) granted.delete(granted.values().next().value);
}

// Finder names can hold characters that don't survive being read out and typed back: macOS screenshots have a
// narrow no-break space before "AM"/"PM", curly apostrophes… If the exact path isn't there, find the file whose
// name matches once those are made plain.
const plain = (s) => s.normalize('NFC').replace(/[\u00a0\u2007\u2009\u202f]/g, ' ').replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201c\u201d]/g, '"').toLowerCase();
function loose(p) {
  if (exists(p)) return p;
  const dir = path.dirname(p);
  if (dir === p) return p;
  const parent = loose(dir);
  try {
    const want = plain(path.basename(p));
    const hit = fs.readdirSync(parent).find((n) => plain(n) === want);
    return path.join(parent, hit || path.basename(p));
  } catch {
    return p;
  }
}

function allowed(p, settings) {
  const full = real(loose(path.resolve(expand(p))));
  const rs = roots(settings);
  const given = [...granted].find((g) => full === g || inside(full, g));
  const root = rs.find((r) => inside(full, r)) || given;
  if (!root) {
    throw new Error(`${pretty(full)} is outside the folders Notch may use (${rs.map(pretty).join(', ')}). ` +
      'He can add folders in Notch Desktop > Settings > Folders.');
  }
  if (PRIVATE.some((x) => inside(full, x) && !inside(root, x) && !given)) {
    throw new Error(`${pretty(full)} holds app data and settings; Notch leaves it alone.`);
  }
  const rel = path.relative(root, full);
  if (!settings.allowHidden && rel.split(path.sep).some((seg) => seg.startsWith('.'))) {
    throw new Error(`${pretty(full)} is a hidden file or folder; Notch leaves those alone.`);
  }
  return full;
}

function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

// "photo.png" -> "photo (2).png" if taken
function unique(p) {
  if (!exists(p)) return p;
  const dir = path.dirname(p);
  const ext = path.extname(p);
  const base = path.basename(p, ext);
  for (let i = 2; i < 10000; i++) {
    const c = path.join(dir, `${base} (${i})${ext}`);
    if (!exists(c)) return c;
  }
  throw new Error(`Too many files named like ${path.basename(p)}`);
}

function list(args, key = 'paths') {
  const v = args[key] ?? args.path ?? args.paths;
  const arr = Array.isArray(v) ? v : (v ? [v] : []);
  if (!arr.length) throw new Error('No file given.');
  return arr.map(String);
}

function size(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

module.exports = { grant, granted, loose, expand, pretty, roots, allowed, exists, unique, list, size, defaultFolders, systemFolder, inside };

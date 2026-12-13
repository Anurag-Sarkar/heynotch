// Files and folders: list, find, move, rename, new folder, trash, organize, undo.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { shell } = require('electron');
const sys = require('../sys');
const P = require('./paths');

const KINDS = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'heic', 'heif', 'webp', 'tif', 'tiff', 'bmp', 'svg', 'avif', 'raw', 'cr2', 'nef', 'dng', 'psd'],
  video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', 'flv'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'aiff', 'aif', 'opus', 'wma'],
  pdf: ['pdf'],
  document: ['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'pages', 'odt', 'epub', 'tex'],
  spreadsheet: ['xls', 'xlsx', 'csv', 'numbers', 'ods', 'tsv'],
  presentation: ['ppt', 'pptx', 'key', 'odp'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'],
  installer: ['dmg', 'pkg', 'exe', 'msi', 'appimage', 'deb'],
  model3d: ['stl', '3mf', 'obj', 'step', 'stp', 'f3d', 'f3z', 'iges', 'igs', 'gcode', 'fbx', 'blend', 'dxf', 'dwg'],
  code: ['js', 'ts', 'tsx', 'jsx', 'py', 'ino', 'c', 'cpp', 'h', 'hpp', 'java', 'go', 'rs', 'rb', 'php', 'html', 'css', 'json', 'yaml', 'yml', 'sh', 'swift', 'kt'],
  font: ['ttf', 'otf', 'woff', 'woff2'],
};

const FOLDER_FOR = [
  ['Images', KINDS.image], ['Videos', KINDS.video], ['Audio', KINDS.audio], ['PDFs', KINDS.pdf],
  ['Documents', KINDS.document], ['Spreadsheets', KINDS.spreadsheet], ['Presentations', KINDS.presentation],
  ['Archives', KINDS.archive], ['Installers', KINDS.installer], ['3D Models', KINDS.model3d], ['Code', KINDS.code],
  ['Fonts', KINDS.font],
];

const ext = (p) => path.extname(p).slice(1).toLowerCase();
const fmtDate = (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- undo (moves, renames, new folders, copies) ----------

let undoStack = [];
let undoFile = null;

function initUndo(file) {
  undoFile = file;
  try { undoStack = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { undoStack = []; }
}

function pushUndo(label, steps) {
  if (!steps.length) return;
  undoStack.push({ label, at: Date.now(), steps });
  undoStack = undoStack.slice(-20);
  if (undoFile) try { fs.writeFileSync(undoFile, JSON.stringify(undoStack)); } catch { /* ignore */ }
}

async function moveOne(from, to) {
  try {
    await fsp.rename(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.cp(from, to, { recursive: true, errorOnExist: true, preserveTimestamps: true });
    await fsp.rm(from, { recursive: true, force: true });
  }
}

async function undoLast() {
  const batch = undoStack.pop();
  if (undoFile) try { fs.writeFileSync(undoFile, JSON.stringify(undoStack)); } catch { /* ignore */ }
  if (!batch) return 'Nothing to undo.';
  let ok = 0;
  const problems = [];
  for (const s of [...batch.steps].reverse()) {
    try {
      if (s.op === 'move') {
        if (P.exists(s.from)) throw new Error(`${path.basename(s.from)} is back already`);
        await fsp.mkdir(path.dirname(s.from), { recursive: true });
        await moveOne(s.to, s.from);
      } else if (s.op === 'mkdir') {
        await fsp.rmdir(s.path);               // only if still empty
      } else if (s.op === 'copy') {
        await shell.trashItem(s.to);
      }
      ok++;
    } catch (e) {
      problems.push(`${path.basename(s.to || s.path)}: ${e.code === 'ENOTEMPTY' ? 'folder not empty, left it' : e.message}`);
    }
  }
  return `Undid "${batch.label}" (${ok} step${ok === 1 ? '' : 's'}).` + (problems.length ? ` Problems: ${problems.slice(0, 5).join('; ')}` : '');
}

// ---------- finding ----------

function kindQuery(kind) {
  return { image: 'public.image', video: 'public.movie', audio: 'public.audio', pdf: 'com.adobe.pdf' }[kind];
}

async function spotlight(args, roots) {
  const parts = [];
  const words = String(args.name || '').trim().split(/\s+/).filter(Boolean);
  for (const w of words) parts.push(`kMDItemFSName == "*${w.replace(/["\\*]/g, '')}*"cd`);
  if (args.kind && kindQuery(args.kind)) parts.push(`kMDItemContentTypeTree == "${kindQuery(args.kind)}"`);
  if (args.modified_within_days) parts.push(`kMDItemFSContentChangeDate >= $time.today(-${Math.round(args.modified_within_days)})`);
  if (!parts.length) return null;
  const q = parts.join(' && ');
  const found = new Set();
  for (const r of roots) {
    const res = await sys.run('mdfind', ['-onlyin', r, q], { timeout: 20000 });
    res.stdout.split('\n').filter(Boolean).slice(0, 2000).forEach((f) => found.add(f));
  }
  return [...found];
}

// Windows Search index (what the Start menu search uses): fast, like Spotlight. null if it isn't available.
async function windowsSearch(args, roots) {
  const q = (s) => String(s).replace(/'/g, "''");
  const where = [`(${roots.map((r) => `SCOPE='file:${q(r.replace(/\\/g, '/'))}'`).join(' OR ')})`];
  for (const w of String(args.name || '').trim().split(/\s+/).filter(Boolean)) where.push(`System.FileName LIKE '%${q(w.replace(/[%_[\]]/g, ''))}%'`);
  const kind = { image: 'picture', video: 'video', audio: 'music' }[args.kind];
  if (kind) where.push(`System.Kind = '${kind}'`);
  if (args.kind === 'pdf') where.push("System.FileExtension = '.pdf'");
  if (args.modified_within_days) {
    const since = new Date(Date.now() - args.modified_within_days * 86400000).toISOString().slice(0, 10);
    where.push(`System.DateModified >= '${since}'`);
  }
  const sql = `SELECT TOP 2000 System.ItemPathDisplay FROM SYSTEMINDEX WHERE ${where.join(' AND ')}`;
  const r = await sys.powershell(`$c = New-Object -ComObject ADODB.Connection; $r = New-Object -ComObject ADODB.Recordset
$c.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
$r.Open(${sys.psq(sql)}, $c)
while (-not $r.EOF) { $r.Fields.Item('System.ItemPathDisplay').Value; $r.MoveNext() }
$r.Close(); $c.Close()`, 30000).catch(() => null);
  if (!r || r.code !== 0) return null;
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

async function walk(roots, test, maxEntries = 60000) {
  const out = [];
  let seen = 0;
  const queue = roots.map((r) => [r, 0]);
  while (queue.length && seen < maxEntries) {
    const [dir, depth] = queue.shift();
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      seen++;
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__') continue;
      const full = path.join(dir, e.name);
      if (test(e.name, full)) out.push(full);
      if (e.isDirectory() && depth < 8 && !e.name.endsWith('.app')) queue.push([full, depth + 1]);
    }
  }
  return out;
}

async function statAll(files) {
  const out = [];
  for (const f of files) {
    try {
      const st = await fsp.stat(f);
      out.push({ path: f, name: path.basename(f), dir: st.isDirectory(), size: st.size, mtime: st.mtime });
    } catch { /* gone */ }
  }
  return out;
}

function line(e) {
  return `${P.pretty(e.path)}${e.dir ? '/' : ''}  (${e.dir ? 'folder' : P.size(e.size)}, ${fmtDate(e.mtime)})`;
}

// ---------- organize ----------

function categoryOf(name) {
  const x = ext(name);
  for (const [folder, list] of FOLDER_FOR) if (list.includes(x)) return folder;
  return 'Other';
}

async function planOrganize(dir, by) {
  const ents = await fsp.readdir(dir, { withFileTypes: true });
  const known = new Set([...FOLDER_FOR.map(([f]) => f), 'Other']);
  const plan = [];
  for (const e of ents) {
    if (e.name.startsWith('.') || !e.isFile()) continue;
    if (e.name.endsWith('.crdownload') || e.name.endsWith('.part') || e.name.endsWith('.download')) continue;
    const from = path.join(dir, e.name);
    let folder;
    if (by === 'date') {
      const st = await fsp.stat(from);
      folder = `${st.mtime.getFullYear()}-${String(st.mtime.getMonth() + 1).padStart(2, '0')}`;
    } else if (by === 'extension') {
      folder = (ext(e.name) || 'no extension').toUpperCase();
    } else {
      folder = categoryOf(e.name);
    }
    if (known.has(e.name)) continue;
    plan.push({ from, folder });
  }
  return plan;
}

function describePlan(plan) {
  const counts = {};
  plan.forEach((p) => { counts[p.folder] = (counts[p.folder] || 0) + 1; });
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} (${n})`).join(', ');
}

// ---------- tools ----------

// With nothing selected, steer Notch to the drop zone rather than telling him "nothing is selected"
const NONE_SELECTED = 'Nothing is selected. If he wants something done with "this file" / "these", call ask_for_files now '
  + 'so he can drop them on the screen; don\'t tell him nothing is selected.';
const noneSelected = (out) => (!out || /^\(nothing selected|^No File Explorer|^Nothing is selected/.test(out) ? `${out ? `${out}\n` : ''}${NONE_SELECTED}` : out);

module.exports = [
  {
    name: 'list_folder',
    category: 'Files',
    risk: 'read',
    description: 'List what is in a folder ("downloads", "~/Desktop", ...). sort: newest (default), name, largest. limit default 40.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        sort: { type: 'string', enum: ['newest', 'name', 'largest'] },
        limit: { type: 'number' },
      },
      required: ['path'],
    },
    summary: (a) => `List ${a.path}`,
    async run(a, ctx) {
      const dir = P.allowed(a.path, ctx.settings);
      const names = (await fsp.readdir(dir)).filter((n) => !n.startsWith('.'));
      const items = await statAll(names.map((n) => path.join(dir, n)));
      const sort = a.sort || 'newest';
      items.sort(sort === 'name' ? (x, y) => x.name.localeCompare(y.name)
        : sort === 'largest' ? (x, y) => y.size - x.size : (x, y) => y.mtime - x.mtime);
      const limit = Math.min(Number(a.limit) || 40, 200);
      const folders = items.filter((i) => i.dir).length;
      return `${P.pretty(dir)}: ${items.length - folders} files, ${folders} folders.\n`
        + items.slice(0, limit).map((e) => `${e.name}${e.dir ? '/' : ''}  (${e.dir ? 'folder' : P.size(e.size)}, ${fmtDate(e.mtime)})`).join('\n')
        + (items.length > limit ? `\n…and ${items.length - limit} more` : '');
    },
  },
  {
    name: 'find_files',
    category: 'Files',
    risk: 'read',
    description: 'Search his folders for files. Give any of: name (words in the file name), kind (image, video, audio, pdf, document, spreadsheet, presentation, archive, installer, model3d, code), modified_within_days, folder (search only there). Newest first.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        kind: { type: 'string', enum: Object.keys(KINDS) },
        modified_within_days: { type: 'number' },
        folder: { type: 'string' },
        limit: { type: 'number' },
      },
    },
    summary: (a) => `Find ${[a.name, a.kind].filter(Boolean).join(' ') || 'files'}${a.folder ? ' in ' + a.folder : ''}`,
    async run(a, ctx) {
      const roots = a.folder ? [P.allowed(a.folder, ctx.settings)] : P.roots(ctx.settings);
      if (!a.name && !a.kind && !a.modified_within_days) throw new Error('Give a name, a kind or how recent.');
      let files = sys.IS_MAC ? await spotlight(a, roots) : sys.IS_WIN ? await windowsSearch(a, roots) : null;
      if (!files || !files.length) {                 // no search index, or it hasn't indexed these folders
        const words = String(a.name || '').toLowerCase().split(/\s+/).filter(Boolean);
        files = await walk(roots, (n) => {
          const low = n.toLowerCase();
          return words.every((w) => low.includes(w)) && (!a.kind || KINDS[a.kind].includes(ext(n)));
        });
      }
      files = files.filter((f) => {
        try { P.allowed(f, ctx.settings); } catch { return false; }
        return !a.kind || kindQuery(a.kind) || KINDS[a.kind].includes(ext(f));
      });
      let items = await statAll(files);
      if (a.modified_within_days) {
        const since = Date.now() - a.modified_within_days * 86400000;
        items = items.filter((i) => i.mtime.getTime() >= since);
      }
      items.sort((x, y) => y.mtime - x.mtime);
      const limit = Math.min(Number(a.limit) || 20, 100);
      if (!items.length) return 'No matching files.';
      return `${items.length} found${items.length > limit ? `, newest ${limit}` : ''}:\n` + items.slice(0, limit).map(line).join('\n');
    },
  },
  {
    name: 'selected_files',
    category: 'Files',
    risk: 'read',
    platforms: ['darwin', 'win32'],
    description: 'The files he has selected in Finder / File Explorer right now ("this file", "these photos"). '
      + 'If nothing is selected, go straight to ask_for_files (a drop zone on his screen).',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'Read the selected files',
    async run() {
      if (sys.IS_WIN) {
        const r = await sys.powershell(`Add-Type @"
using System; using System.Runtime.InteropServices;
public class FGW { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }
"@
$fg = [FGW]::GetForegroundWindow().ToInt64()
$wins = @((New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.FullName -like '*explorer.exe' })
$w = $wins | Where-Object { [int64]$_.HWND -eq $fg } | Select-Object -First 1
if (-not $w) { $w = $wins | Select-Object -First 1 }
if (-not $w) { 'No File Explorer window is open.'; exit }
$sel = @($w.Document.SelectedItems() | ForEach-Object { $_.Path })
if ($sel.Count) { $sel -join [Environment]::NewLine } else { '(nothing selected; open folder: ' + $w.Document.Folder.Self.Path + ')' }`);
        if (r.code !== 0) throw new Error(r.stderr.slice(0, 300) || 'Could not read the File Explorer selection.');
        return noneSelected(r.stdout);
      }
      const r = await sys.osascript(`tell application "Finder"
  set out to ""
  repeat with f in (get selection)
    set out to out & POSIX path of (f as alias) & linefeed
  end repeat
  if out is "" then
    try
      set out to "(nothing selected; front Finder window: " & POSIX path of (target of front window as alias) & ")"
    end try
  end if
  return out
end tell`);
      if (r.code !== 0) throw new Error(r.stderr.includes('-1743') ? 'Allow Notch Desktop to control Finder (System Settings > Privacy & Security > Automation).' : r.stderr);
      return noneSelected(r.stdout);
    },
  },
  {
    name: 'move_files',
    category: 'Files',
    description: 'Move (or copy: true) files/folders into a destination folder (created if missing). With one file and a destination ending in a file name, it moves and renames. Never overwrites: clashes get " (2)". Can be undone.',
    input_schema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        destination: { type: 'string' },
        copy: { type: 'boolean' },
      },
      required: ['paths', 'destination'],
    },
    summary: (a) => `${a.copy ? 'Copy' : 'Move'} ${(a.paths || []).length} item(s) to ${a.destination}`,
    async run(a, ctx) {
      const sources = P.list(a).map((s) => P.allowed(s, ctx.settings));
      let dest = P.allowed(a.destination, ctx.settings);
      const steps = [];
      let renameTo = null;
      const destIsFile = sources.length === 1 && !P.exists(dest) && path.extname(dest) !== '';
      if (destIsFile) { renameTo = path.basename(dest); dest = path.dirname(dest); }
      if (!P.exists(dest)) { await fsp.mkdir(dest, { recursive: true }); steps.push({ op: 'mkdir', path: dest }); }
      const done = [];
      for (const src of sources) {
        if (!P.exists(src)) throw new Error(`${P.pretty(src)} doesn't exist.`);
        if (P.inside(dest, src)) throw new Error(`Can't put ${path.basename(src)} inside itself.`);
        const target = P.unique(path.join(dest, renameTo || path.basename(src)));
        if (a.copy) {
          await fsp.cp(src, target, { recursive: true, errorOnExist: true, preserveTimestamps: true });
          steps.push({ op: 'copy', to: target });
        } else {
          await moveOne(src, target);
          steps.push({ op: 'move', from: src, to: target });
        }
        done.push(path.basename(target));
      }
      pushUndo(`${a.copy ? 'copy' : 'move'} ${done.length} to ${path.basename(dest)}`, steps);
      return `${a.copy ? 'Copied' : 'Moved'} ${done.length} item${done.length === 1 ? '' : 's'} to ${P.pretty(dest)}: ${done.slice(0, 10).join(', ')}${done.length > 10 ? '…' : ''}`;
    },
  },
  {
    name: 'rename_file',
    category: 'Files',
    description: 'Rename a file or folder in place. If new_name has no extension, the old extension is kept. Can be undone.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, new_name: { type: 'string' } },
      required: ['path', 'new_name'],
    },
    summary: (a) => `Rename ${path.basename(String(a.path))} to ${a.new_name}`,
    async run(a, ctx) {
      const src = P.allowed(a.path, ctx.settings);
      if (!P.exists(src)) throw new Error(`${P.pretty(src)} doesn't exist.`);
      let name = String(a.new_name).trim().replace(/[\\/:]/g, '-');
      if (!name) throw new Error('Empty name.');
      const isDir = fs.statSync(src).isDirectory();
      if (!isDir && !path.extname(name) && path.extname(src)) name += path.extname(src);
      const target = P.unique(path.join(path.dirname(src), name));
      await moveOne(src, target);
      pushUndo(`rename to ${path.basename(target)}`, [{ op: 'move', from: src, to: target }]);
      return `Renamed to ${path.basename(target)}.`;
    },
  },
  {
    name: 'make_folder',
    category: 'Files',
    description: 'Create a new folder (and any missing parents).',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    summary: (a) => `Create folder ${a.path}`,
    async run(a, ctx) {
      const dir = P.allowed(a.path, ctx.settings);
      if (P.exists(dir)) return `${P.pretty(dir)} already exists.`;
      await fsp.mkdir(dir, { recursive: true });
      pushUndo(`new folder ${path.basename(dir)}`, [{ op: 'mkdir', path: dir }]);
      return `Created ${P.pretty(dir)}.`;
    },
  },
  {
    name: 'trash_files',
    category: 'Files',
    risk: 'ask',
    description: 'Move files or folders to the Trash / Recycle Bin (never deletes permanently; he can put them back).',
    input_schema: {
      type: 'object',
      properties: { paths: { type: 'array', items: { type: 'string' } } },
      required: ['paths'],
    },
    summary: (a) => `Move to Trash: ${(a.paths || []).map((p) => path.basename(String(p))).slice(0, 6).join(', ')}${(a.paths || []).length > 6 ? '…' : ''}`,
    async run(a, ctx) {
      const items = P.list(a).map((s) => P.allowed(s, ctx.settings));
      const roots = P.roots(ctx.settings);
      for (const p of items) {
        if (roots.includes(p)) throw new Error(`${P.pretty(p)} is one of his main folders; not trashing it.`);
        if (!P.exists(p)) throw new Error(`${P.pretty(p)} doesn't exist.`);
      }
      for (const p of items) await shell.trashItem(p);
      return `Moved ${items.length} item${items.length === 1 ? '' : 's'} to the Trash: ${items.map((p) => path.basename(p)).slice(0, 10).join(', ')}.`;
    },
  },
  {
    name: 'organize_folder',
    category: 'Files',
    risk: 'ask',
    askWhen: (a) => !!a.apply,
    description: 'Tidy a folder by sorting its loose files into subfolders: by "type" (Images, PDFs, Documents, 3D Models, Installers...), "date" (2026-12) or "extension". First call with apply false to get the plan and tell him; call again with apply true only after he agrees. Can be undone.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        by: { type: 'string', enum: ['type', 'date', 'extension'] },
        apply: { type: 'boolean' },
      },
      required: ['path'],
    },
    summary: (a) => `${a.apply ? 'Organize' : 'Plan organizing'} ${a.path} by ${a.by || 'type'}`,
    async run(a, ctx) {
      const dir = P.allowed(a.path, ctx.settings);
      const plan = await planOrganize(dir, a.by || 'type');
      if (!plan.length) return `${P.pretty(dir)} has no loose files to sort.`;
      if (!a.apply) {
        return `Plan for ${P.pretty(dir)}: ${plan.length} files into ${describePlan(plan)}. Nothing moved yet; call again with apply true once he agrees.`;
      }
      const steps = [];
      const made = new Set();
      for (const { from, folder } of plan) {
        const target = path.join(dir, folder);
        if (!P.exists(target)) { await fsp.mkdir(target); made.add(target); steps.push({ op: 'mkdir', path: target }); }
        const to = P.unique(path.join(target, path.basename(from)));
        await moveOne(from, to);
        steps.push({ op: 'move', from, to });
      }
      pushUndo(`organize ${path.basename(dir)}`, steps);
      return `Sorted ${plan.length} files in ${P.pretty(dir)}: ${describePlan(plan)}. He can say "undo" to put them back.`;
    },
  },
  {
    name: 'undo_last_change',
    category: 'Files',
    description: 'Undo the last file change Notch made on this computer (a move, rename, new folder, copy or organize).',
    input_schema: { type: 'object', properties: {} },
    summary: () => `Undo: ${undoStack.length ? undoStack[undoStack.length - 1].label : 'nothing'}`,
    async run() { return undoLast(); },
  },
];

module.exports.initUndo = initUndo;
module.exports.undoLast = undoLast;
module.exports.undoLabel = () => (undoStack.length ? undoStack[undoStack.length - 1].label : '');
module.exports.KINDS = KINDS;

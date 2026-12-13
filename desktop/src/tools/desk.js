// The desk: arranging app windows side by side, clipboard history (in memory only), and text snippets.
const path = require('path');
const { clipboard, systemPreferences } = require('electron');
const sys = require('../sys');
const { findApp, launch } = require('./apps');

// ---------- window layouts ----------

// [x, y, width, height] as fractions of the screen's usable area (menu bar, Dock and taskbar left out)
const POSITIONS = {
  left: [0, 0, 1 / 2, 1], right: [1 / 2, 0, 1 / 2, 1], full: [0, 0, 1, 1],
  top: [0, 0, 1, 1 / 2], bottom: [0, 1 / 2, 1, 1 / 2],
  'left-third': [0, 0, 1 / 3, 1], 'center-third': [1 / 3, 0, 1 / 3, 1], 'right-third': [2 / 3, 0, 1 / 3, 1],
  'left-two-thirds': [0, 0, 2 / 3, 1], 'right-two-thirds': [1 / 3, 0, 2 / 3, 1],
  'top-left': [0, 0, 1 / 2, 1 / 2], 'top-right': [1 / 2, 0, 1 / 2, 1 / 2],
  'bottom-left': [0, 1 / 2, 1 / 2, 1 / 2], 'bottom-right': [1 / 2, 1 / 2, 1 / 2, 1 / 2],
  center: [0.15, 0.1, 0.7, 0.8],
};
const SAY = {
  'left-half': 'left', 'right-half': 'right', 'top-half': 'top', 'bottom-half': 'bottom', maximize: 'full',
  maximized: 'full', fullscreen: 'full', 'full-screen': 'full', whole: 'full', 'middle-third': 'center-third',
  middle: 'center', centre: 'center', centered: 'center', 'centre-third': 'center-third',
  'left-2-3': 'left-two-thirds', 'right-2-3': 'right-two-thirds', 'left-1-3': 'left-third', 'right-1-3': 'right-third',
};

function position(p) {
  const k = String(p || '').toLowerCase().trim().replace(/[\s_/]+/g, '-');
  const key = POSITIONS[k] ? k : SAY[k];
  if (!key) throw new Error(`Unknown position "${p}". Use one of: ${Object.keys(POSITIONS).join(', ')}.`);
  return key;
}

// Pixel frame for a position inside an area {x, y, width, height} (top-left origin). Neighbours share edges exactly.
function frameFor(pos, area) {
  const [fx, fy, fw, fh] = POSITIONS[position(pos)];
  const x0 = Math.round(area.x + fx * area.width);
  const x1 = Math.round(area.x + (fx + fw) * area.width);
  const y0 = Math.round(area.y + fy * area.height);
  const y1 = Math.round(area.y + (fy + fh) * area.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// The screen he's working on (where the pointer is): its usable area in Electron's top-left coordinates, which on a
// Mac are the same points System Events uses for window positions
function workArea() {
  const { screen } = require('electron');
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  return d.workArea;
}

function needAccessibility() {
  if (!sys.IS_MAC || systemPreferences.isTrustedAccessibilityClient(false)) return null;
  systemPreferences.isTrustedAccessibilityClient(true);                // shows the system prompt
  return 'Notch Desktop needs permission to move windows: System Settings > Privacy & Security > Accessibility, '
    + 'switch on Notch Desktop, then ask again.';
}

async function bundleId(appPath) {
  const r = await sys.run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-',
    path.join(appPath, 'Contents', 'Info.plist')]).catch(() => null);
  return r && r.code === 0 ? r.stdout.trim() : '';
}

function macMoveScript(bundle, name, f, nth = 1) {
  const who = bundle ? `first application process whose bundle identifier is ${sys.asq(bundle)}`
    : `first application process whose name is ${sys.asq(name)}`;
  return `tell application "System Events"
  try
    set p to ${who}
  on error
    return "noprocess"
  end try
  try
    set ws to (windows of p whose subrole is "AXStandardWindow")
  on error
    set ws to {}
  end try
  if ws is {} then set ws to windows of p
  if (count of ws) < ${nth} then return "nowindow"
  set win to item ${nth} of ws
  try
    if value of attribute "AXFullScreen" of win is true then
      set value of attribute "AXFullScreen" of win to false
      delay 1
    end if
  end try
  try
    if value of attribute "AXMinimized" of win is true then set value of attribute "AXMinimized" of win to false
  end try
  set position of win to {${f.x}, ${f.y}}
  set size of win to {${f.width}, ${f.height}}
  set position of win to {${f.x}, ${f.y}}
  set {ww, hh} to size of win
  return "ok " & ww & " " & hh
end tell`;
}

async function arrangeMac(plan) {
  const seen = {};
  for (const it of plan) {
    it.nth = (seen[it.app.path] = (seen[it.app.path] || 0) + 1);   // the same app twice: its 1st and 2nd window
    it.bundle = await bundleId(it.app.path);
    if (it.nth === 1) await sys.check('open', ['-a', it.app.path]);  // starts it, or brings it forward
  }
  await sys.sleep(300);
  for (const it of plan) {
    const until = Date.now() + 10000;                              // a just-started app needs a moment for its window
    let r;
    while (true) {
      r = await sys.osascript(macMoveScript(it.bundle, it.app.name, it.frame, it.nth), 15000);
      if (r.code !== 0) {
        if (/-1719|-25211|assistive|not allowed/i.test(r.stderr)) throw new Error(needAccessibility() || r.stderr);
        it.result = `couldn't move it (${r.stderr.slice(0, 120)})`;
        break;
      }
      if (r.stdout.startsWith('ok') || Date.now() > until) break;
      await sys.sleep(500);
    }
    if (it.result) continue;
    if (r.stdout === 'noprocess') it.result = 'didn\'t start in time';
    else if (r.stdout === 'nowindow') it.result = it.nth > 1 ? `has no window number ${it.nth} open` : 'has no window open';
    else {
      const [, w, h] = r.stdout.split(' ').map(Number);
      it.ok = true;
      it.result = w > it.frame.width + 20 || h > it.frame.height + 20 ? `(it won't go smaller than ${w}x${h})` : '';
    }
  }
}

const WIN_ARRANGE = `Add-Type @"
using System; using System.Runtime.InteropServices;
public class NotchWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
}
"@
try { [void][NotchWin]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { [void][NotchWin]::SetProcessDPIAware() }
$procs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Id -ne $PID })
$out = @()
foreach ($it in $items) {
  $p = $procs | Where-Object { $d = "$($_.Description) $($_.ProcessName) $($_.MainWindowTitle)"
    $hit = $false; foreach ($ws in $it.words) { if (@($ws).Count -gt 0 -and @($ws | Where-Object { $d -notlike "*$_*" }).Count -eq 0) { $hit = $true } }; $hit } | Select-Object -First 1
  if (-not $p) { $out += "$($it.id)|notfound"; continue }
  $h = $p.MainWindowHandle
  if ($it.max) { [void][NotchWin]::ShowWindow($h, 3) } else {
    [void][NotchWin]::ShowWindow($h, 9)
    Start-Sleep -Milliseconds 150
    $r = New-Object NotchWin+RECT; $f = New-Object NotchWin+RECT
    [void][NotchWin]::GetWindowRect($h, [ref]$r)
    $dl = 0; $dt = 0; $dr = 0; $db = 0
    if ([NotchWin]::DwmGetWindowAttribute($h, 9, [ref]$f, 16) -eq 0) { $dl = $f.L - $r.L; $dt = $f.T - $r.T; $dr = $r.R - $f.R; $db = $r.B - $f.B }
    [void][NotchWin]::SetWindowPos($h, [IntPtr]::Zero, $it.x - $dl, $it.y - $dt, $it.w + $dl + $dr, $it.h + $dt + $db, 0x0044)
  }
  [void][NotchWin]::SetForegroundWindow($h)
  $out += "$($it.id)|ok"
}
$out -join "\`n"`;

async function arrangeWindows(plan) {
  const { screen } = require('electron');
  const words = (s) => String(s).split(/\s+/).filter((w) => w.length > 1);
  const run = async (items) => {
    const json = JSON.stringify(items.map((it) => {
      const px = screen.dipToScreenRect(null, it.frame);           // DIPs -> physical pixels (scaled displays)
      return { id: it.id, words: [words(it.app ? it.app.name : it.name), words(it.name)], x: px.x, y: px.y, w: px.width, h: px.height, max: it.pos === 'full' };
    }));
    const r = await sys.powershell(`$items = ConvertFrom-Json ${sys.psq(json)}\n${WIN_ARRANGE}`, 45000);
    if (r.code !== 0 && !r.stdout) throw new Error(r.stderr.slice(0, 300) || 'Moving windows failed.');
    const status = {};
    for (const line of r.stdout.split(/\r?\n/)) { const [id, s] = line.split('|'); status[id] = s; }
    return status;
  };
  let todo = plan;
  for (let round = 0; round < 4 && todo.length; round++) {
    const status = await run(todo);
    todo.forEach((it) => { if (status[it.id] === 'ok') { it.ok = true; it.result = ''; } });
    todo = todo.filter((it) => !it.ok);
    if (!todo.length) break;
    if (round === 0) {
      for (const it of todo) {
        if (it.app) await launch(it.app).catch((e) => { it.result = `couldn't start it (${e.message})`; });
      }
    }
    await sys.sleep(2500);
  }
  todo.forEach((it) => { if (!it.result) it.result = it.app ? 'has no window open' : 'isn\'t open'; });
}

// ---------- clipboard history (memory only) ----------

const HISTORY = 50;
const MAX_CLIP = 20000;
// Password managers and other apps mark clips that clipboard managers must not keep (nspasteboard.org; Windows' own
// clipboard history flags)
const MAC_PRIVATE = ['org.nspasteboard.ConcealedType', 'org.nspasteboard.TransientType', 'org.nspasteboard.AutoGeneratedType',
  'com.agilebits.onepassword', 'de.petermaurer.TransientPasteboardType', 'com.typeit4me.clipping', 'Pasteboard generator type',
  'net.antelle.keeweb'];
const WIN_PRIVATE = ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore'];

const clip = { items: [], last: undefined, timer: null, app: null };

function privateClip(cb) {
  try {
    const formats = cb.availableFormats();
    const list = sys.IS_WIN ? WIN_PRIVATE : MAC_PRIVATE;
    if (list.some((f) => formats.includes(f))) return true;
    if (sys.IS_MAC) return MAC_PRIVATE.some((f) => cb.has(f));
    if (sys.IS_WIN) {
      if (WIN_PRIVATE.some((f) => cb.has(f))) return true;
      if (cb.has('CanIncludeInClipboardHistory')) {
        const b = cb.readBuffer('CanIncludeInClipboardHistory');
        if (b.length >= 4 && b.readUInt32LE(0) === 0) return true;
      }
    }
  } catch { /* can't tell: keep it */ }
  return false;
}

function entropy(s) {
  const counts = {};
  for (const c of s) counts[c] = (counts[c] || 0) + 1;
  return Object.values(counts).reduce((e, n) => e - (n / s.length) * Math.log2(n / s.length), 0);
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/,
  /(^|[^A-Za-z0-9_])sk-[A-Za-z0-9_-]{16,}/,                         // OpenAI, Anthropic, …
  /(^|[^A-Za-z0-9_])[sr]k_(live|test)_[A-Za-z0-9]{10,}/,              // Stripe
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/, /\bxapp-\d-[A-Za-z0-9-]{10,}/,  // Slack
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{35}\b/, /\bnpm_[A-Za-z0-9]{36}\b/, /\bhf_[A-Za-z0-9]{30,}\b/,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/, /\bshp(at|ss|ca|pa)_[a-fA-F0-9]{32}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,   // JWT
];

// Keys, tokens, private keys and things that look like a password are never kept
function looksSecret(text) {
  const t = String(text).trim();
  if (SECRET_PATTERNS.some((re) => re.test(t))) return true;
  // KEY=value lines (.env files, config) whose value has letters and digits
  for (const m of t.matchAll(/(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|token)["']?\s*[:=]\s*["']?([^\s"']{8,})/gi)) {
    if (/[A-Za-z]/.test(m[2]) && /\d/.test(m[2])) return true;
  }
  if (/\s/.test(t)) return false;
  if (/^[0-9a-f]{32,}$/i.test(t)) return true;                                     // hex token
  if (t.length >= 24 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(t) && /\d/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t)
    && entropy(t) > 3.5) return true;                                               // base64-ish token
  const plain = /:\/\/|^[\w.+-]+@[\w-]+\.[\w.]+$|^[~/]|^[A-Za-z]:\\|\(.*\)/.test(t);
  if (!plain && t.length >= 8 && t.length <= 64 && /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t)
    && /[^A-Za-z0-9]/.test(t)) return true;                                         // password-like
  return false;
}

function poll(cb = clipboard, now = Date.now()) {
  const s = clip.app ? clip.app.settings() || {} : {};
  if (s.clipboardHistory === false) { clip.items = []; clip.last = undefined; return; }
  if (s.paused) return;
  let text;
  try { text = cb.readText(); } catch { return; }
  if (text === clip.last) return;
  clip.last = text;
  if (!text || !text.trim()) return;
  if (/^notch-\d+$/.test(text) || privateClip(cb) || looksSecret(text)) return;     // notch-…: selected_text's marker
  const kept = text.length > MAX_CLIP ? text.slice(0, MAX_CLIP) : text;
  clip.items = clip.items.filter((c) => c.text !== kept);
  clip.items.unshift({ text: kept, at: now, chars: text.length });
  if (clip.items.length > HISTORY) clip.items.length = HISTORY;
}

function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// ---------- snippets ----------

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

function distance(a, b) {
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return m[a.length][b.length];
}

function nameScore(query, name) {
  const strip = (s) => norm(s).replace(/^(my|the|our|a) /, '');
  const q = strip(query);
  const n = strip(name);
  if (!q || !n) return 0;
  if (q === n) return 100;
  if (n.includes(q) || q.includes(n)) return 80 - Math.abs(n.length - q.length) * 0.5;
  const qw = q.split(' ');
  const nw = n.split(' ');
  const hits = qw.filter((w) => nw.some((x) => x.startsWith(w) || w.startsWith(x))).length;
  if (hits) return 40 + 30 * (hits / Math.max(qw.length, nw.length));
  return 60 * (1 - distance(q, n) / Math.max(q.length, n.length));
}

function findSnippet(name, list) {
  const ranked = (list || []).filter((s) => s && s.name)
    .map((s) => ({ s, score: nameScore(name, s.name) })).sort((a, b) => b.score - a.score);
  return { best: ranked[0] && ranked[0].score >= 50 ? ranked[0].s : null, ranked };
}

// ---------- tools ----------

const PASTE_DESC = 'Paste one of his saved text snippets (his address, bank details for invoices, a standard reply, a signature) '
  + 'at his cursor in the front app. name is matched loosely ("address" finds "home address").';

module.exports = [
  {
    name: 'arrange_windows',
    category: 'Apps & web',
    timeout: 60,
    description: 'Arrange app windows on his screen, e.g. Chrome on the left half and VS Code on the right, or three apps in thirds. '
      + 'Opens apps that aren\'t running. Positions: left, right, top, bottom (halves), full, left-third, center-third, right-third, '
      + 'left-two-thirds, right-two-thirds, top-left, top-right, bottom-left, bottom-right (quarters), center. '
      + 'On a Mac the same app can be listed twice to place two of its windows.',
    input_schema: {
      type: 'object',
      properties: {
        layout: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              app: { type: 'string', description: 'App name as he said it' },
              position: { type: 'string', enum: Object.keys(POSITIONS) },
            },
            required: ['app', 'position'],
          },
        },
      },
      required: ['layout'],
    },
    summary: (a) => `Arrange ${(a.layout || []).map((l) => `${l.app} ${l.position}`).join(', ')}`,
    async run(a, ctx) {
      const layout = Array.isArray(a.layout) ? a.layout : [];
      if (!layout.length) throw new Error('No windows to arrange.');
      if (layout.length > 8) throw new Error('Arrange 8 windows or fewer at a time.');
      if (!sys.IS_MAC && !sys.IS_WIN) throw new Error('Arranging windows works on Mac and Windows.');
      const blocked = needAccessibility();
      if (blocked) throw new Error(blocked);
      const area = workArea();
      const plan = [];
      const missing = [];
      for (const [i, l] of layout.entries()) {
        const pos = position(l.position);
        const { best } = await findApp(l.app, ctx.settings.appAliases);
        if (!best && sys.IS_MAC) { missing.push(l.app); continue; }
        plan.push({ id: String(i), name: String(l.app), app: best, pos, frame: frameFor(pos, area) });
      }
      if (plan.length) await (sys.IS_MAC ? arrangeMac(plan) : arrangeWindows(plan));
      const done = plan.filter((it) => it.ok).map((it) => `${it.app ? it.app.name : it.name} ${it.pos}${it.result ? ' ' + it.result : ''}`);
      const failed = plan.filter((it) => !it.ok).map((it) => `${it.app ? it.app.name : it.name} ${it.result}`);
      const parts = [];
      if (done.length) parts.push(`Arranged: ${done.join(', ')}.`);
      if (failed.length) parts.push(`Not moved: ${failed.join('; ')}.`);
      if (missing.length) parts.push(`No app found for: ${missing.join(', ')}.`);
      if (!done.length) throw new Error(parts.join(' '));
      return parts.join(' ');
    },
  },
  {
    name: 'clipboard_history',
    category: 'Writing',
    risk: 'read',
    description: 'What he copied recently: the last 50 text clips, newest first, with how long ago (kept only in memory while Notch Desktop '
      + 'runs; passwords and keys are never kept). Use for "what did I copy earlier", "paste the address I copied this morning" '
      + '(then paste it with type_text). search narrows it down by words.',
    input_schema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional words the clip contains' },
        limit: { type: 'number', description: 'How many clips (default 10, max 50)' },
      },
    },
    summary: (a) => (a.search ? `Search clipboard history for "${a.search}"` : 'Read clipboard history'),
    async run(a, ctx) {
      if (ctx.settings.clipboardHistory === false) {
        return 'Clipboard history is switched off in Notch Desktop > Settings; he can turn it on there.';
      }
      if (!clip.timer && !clip.items.length) return 'Clipboard history isn\'t running yet (Notch Desktop starts it at launch).';
      const limit = Math.max(1, Math.min(HISTORY, Math.round(Number(a.limit) || 10)));
      const words = norm(a.search).split(' ').filter(Boolean);
      const hits = clip.items.filter((c) => { const t = c.text.toLowerCase(); return words.every((w) => t.includes(w)); }).slice(0, limit);
      if (!hits.length) {
        return clip.items.length ? `Nothing in the last ${clip.items.length} clips matches "${a.search}".` : 'Nothing has been copied since Notch Desktop started.';
      }
      const each = Math.max(500, Math.floor(30000 / hits.length));
      const now = Date.now();
      return hits.map((c, i) => {
        const cutAt = Math.min(each, c.text.length);
        const more = c.chars > cutAt ? ` …(cut; ${c.chars.toLocaleString('en')} characters in all)` : '';
        return `${i + 1}. (${ago(now - c.at)}) ${c.text.slice(0, cutAt)}${more}`;
      }).join('\n\n');
    },
  },
  {
    name: 'paste_snippet',
    category: 'Writing',
    description: PASTE_DESC,
    describe(settings) {
      const names = (settings.snippets || []).filter((s) => s && s.name).map((s) => s.name);
      return `${PASTE_DESC} ${names.length ? `His snippets: ${names.slice(0, 40).map((n) => `"${n}"`).join(', ')}.` : 'He has no snippets saved yet (save_snippet adds one).'}`;
    },
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Which snippet, as he said it' } },
      required: ['name'],
    },
    summary: (a) => `Paste the snippet "${a.name}"`,
    async run(a, ctx) {
      const list = ctx.settings.snippets || [];
      if (!list.length) return 'He has no saved snippets. He can add them in Notch Desktop > Settings > Snippets, or ask you to save one (save_snippet).';
      const { best, ranked } = findSnippet(a.name, list);
      if (!best) return `No snippet called "${a.name}". He has: ${ranked.map((r) => `"${r.s.name}"`).join(', ')}.`;
      const text = String(best.text || '');
      if (!text) return `The snippet "${best.name}" is empty; he can fill it in under Settings > Snippets.`;
      if (clip.app && clip.app.runTool) {
        const r = await clip.app.runTool('type_text', { text });
        if (r && typeof r === 'object' && r.ok === false) throw new Error(r.output || 'Pasting failed.');
        const out = r && typeof r === 'object' ? (r.output ?? r.text ?? '') : String(r ?? '');
        return `Snippet "${best.name}": ${out}`;
      }
      const typeText = require('./text').find((t) => t.name === 'type_text');
      return `Snippet "${best.name}": ${await typeText.run({ text }, ctx)}`;
    },
  },
  {
    name: 'save_snippet',
    category: 'Writing',
    description: 'Save (or update) a named text snippet he can have pasted later with paste_snippet, e.g. name "home address". '
      + 'Saving with empty text deletes it. Passwords and keys are refused.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' }, text: { type: 'string', description: 'The exact text; empty deletes the snippet' } },
      required: ['name', 'text'],
    },
    summary: (a) => (a.text ? `Save the snippet "${a.name}"` : `Delete the snippet "${a.name}"`),
    async run(a, ctx) {
      if (!clip.app || !clip.app.setSettings) throw new Error('Snippets can\'t be saved right now (Notch Desktop is still starting).');
      const name = String(a.name || '').trim().slice(0, 80);
      const text = String(a.text ?? '');
      if (!name) throw new Error('The snippet needs a name.');
      if (text.length > MAX_CLIP) throw new Error(`That's ${text.length} characters; snippets hold up to ${MAX_CLIP}.`);
      if (text && looksSecret(text)) throw new Error('That looks like a password or key; Notch doesn\'t store those. A password manager is the place for it.');
      const list = (ctx.settings.snippets || []).filter((s) => s && s.name);
      const same = list.findIndex((s) => norm(s.name) === norm(name));
      let next;
      let msg;
      if (!text) {
        if (same < 0) return `There's no snippet called "${name}".`;
        next = list.filter((_, i) => i !== same);
        msg = `Deleted the snippet "${list[same].name}".`;
      } else if (same >= 0) {
        next = list.map((s, i) => (i === same ? { name, text } : s));
        msg = `Updated the snippet "${name}".`;
      } else {
        next = [...list, { name, text }];
        msg = `Saved the snippet "${name}". He can say "paste my ${name.replace(/^my /i, '')}".`;
      }
      await clip.app.setSettings({ snippets: next });
      if (clip.app.toolsChanged) clip.app.toolsChanged();              // paste_snippet's description lists the names
      return msg;
    },
  },
];

module.exports.defaults = {
  clipboardHistory: true,       // keep the last 50 text clips in memory (never on disk)
  snippets: [],                 // [{name: 'home address', text: '…'}], pasted by paste_snippet
};

module.exports.init = function init(app) {
  clip.app = app;
  if (clip.timer) return;
  clip.timer = setInterval(() => { try { poll(); } catch { /* next tick */ } }, 1000);
  try { poll(); } catch { /* ignore */ }
};

module.exports._test = {
  clip, poll, looksSecret, privateClip, frameFor, position, POSITIONS, macMoveScript, bundleId, findSnippet, workArea,
  WIN_ARRANGE, stop() { clearInterval(clip.timer); clip.timer = null; },
};

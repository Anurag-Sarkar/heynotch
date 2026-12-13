// Apps, websites, the front window, Shortcuts, volume, screenshots.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shell } = require('electron');
const sys = require('../sys');
const P = require('./paths');

// ---------- finding installed apps by a spoken name ----------

let appCache = { at: 0, list: [] };

// Start menu entries that are web links, folders or documents (an installer's readme, a "Logs" folder), not apps:
// otherwise "whatsapp" can open WinRAR's "What is new" text file when WhatsApp isn't installed.
function notAnApp(appId) {
  const id = String(appId);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(id)) return true;                                  // http://..., file://...
  if (/\.(txt|rtf|md|log|ini|htm|html|pdf|chm|url|xml|json)$/i.test(id)) return true;   // documents
  return /^[a-z]:\\/i.test(id) && !/\.[a-z0-9]{2,4}$/i.test(id);                        // a plain folder path
}

async function scanApps() {
  if (Date.now() - appCache.at < 5 * 60 * 1000 && appCache.list.length) return appCache.list;
  const out = [];
  if (sys.IS_WIN) {
    // every app in the Start menu, Microsoft Store apps included; opened through shell:AppsFolder
    const r = await sys.powershell('Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress').catch(() => null);
    try {
      const list = JSON.parse(r.stdout);
      for (const a of Array.isArray(list) ? list : [list]) {
        if (a && a.Name && a.AppID && !notAnApp(a.AppID)) out.push({ name: a.Name, appId: a.AppID });
      }
    } catch { /* fall back to the Start menu folders below */ }
  }
  if (sys.IS_MAC) {
    const dirs = ['/Applications', '/Applications/Utilities', '/System/Applications',
      '/System/Applications/Utilities', path.join(sys.HOME, 'Applications'), '/System/Library/CoreServices/Applications'];
    const walk = (dir, depth) => {
      let names = [];
      try { names = fs.readdirSync(dir); } catch { return; }
      for (const n of names) {
        const full = path.join(dir, n);
        if (n.endsWith('.app')) out.push({ name: n.slice(0, -4), path: full });
        else if (depth > 0 && !n.startsWith('.')) {
          try { if (fs.statSync(full).isDirectory()) walk(full, depth - 1); } catch { /* skip */ }
        }
      }
    };
    dirs.forEach((d) => walk(d, 1));
  } else if (sys.IS_WIN && !out.length) {
    const dirs = [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
      path.join(process.env.APPDATA || '', 'Microsoft\\Windows\\Start Menu\\Programs')];
    const walk = (dir, depth) => {
      let names = [];
      try { names = fs.readdirSync(dir); } catch { return; }
      for (const n of names) {
        const full = path.join(dir, n);
        if (n.toLowerCase().endsWith('.lnk')) out.push({ name: n.slice(0, -4), path: full });
        else if (depth > 0) {
          try { if (fs.statSync(full).isDirectory()) walk(full, depth - 1); } catch { /* skip */ }
        }
      }
    };
    dirs.forEach((d) => walk(d, 3));
  }
  appCache = { at: Date.now(), list: out };
  return out;
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const UNWANTED = /\b(uninstall|remove|service|utility|helper|updater|update|crash|reporter|agent|license|documentation|readme)\b/;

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

function score(query, name) {
  const q = norm(query);
  const n = norm(name);
  if (!q || !n) return 0;
  let s;
  if (n === q) s = 100;
  else if (n.startsWith(q + ' ') || n.endsWith(' ' + q) || n.includes(' ' + q + ' ')) s = 85;
  else if (n.startsWith(q)) s = 80;
  else if (n.includes(q)) s = 70;
  else {
    const qw = q.split(' ');
    const nw = n.split(' ');
    const hits = qw.filter((w) => nw.some((x) => x.startsWith(w) || w.startsWith(x))).length;
    s = hits ? 40 + 30 * (hits / qw.length) : Math.max(0, 60 * (1 - distance(q, n) / Math.max(q.length, n.length)));
  }
  if (UNWANTED.test(n) && !UNWANTED.test(q)) s -= 30;
  return s - n.length * 0.15;                       // prefer the shorter, plainer name
}

async function findApp(name, aliases = {}) {
  const alias = Object.entries(aliases).find(([k]) => norm(k) === norm(name));
  const query = alias ? alias[1] : name;
  const ranked = (await scanApps()).map((a) => ({ ...a, s: score(query, a.name) })).sort((a, b) => b.s - a.s);
  return { best: ranked[0] && ranked[0].s >= 45 ? ranked[0] : null, ranked };
}

// ---------- the front app ----------

async function launch(app) {
  if (sys.IS_MAC) await sys.check('open', ['-a', app.path]);
  else if (app.appId) await sys.run('explorer.exe', [`shell:AppsFolder\\${app.appId}`]);   // exits 1 even when it worked
  else {
    const err = await shell.openPath(app.path);
    if (err) throw new Error(err);
  }
}

const WIN_FRONT = `Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class FG { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }
"@
$h=[FG]::GetForegroundWindow(); $sb=New-Object Text.StringBuilder 512; [void][FG]::GetWindowText($h,$sb,512)
$p=0; [void][FG]::GetWindowThreadProcessId($h,[ref]$p); $pr=Get-Process -Id $p
$name = if ($pr.Description) { $pr.Description } else { $pr.ProcessName }
$name + "|" + $sb.ToString()`;

async function frontApp(selfName) {
  if (sys.IS_MAC) {
    const clean = (n) => n.replace(/[\u200e\u200f]/g, '').trim();
    const skip = new Set([selfName, 'Electron', 'Notch Desktop', 'UserNotificationCenter', 'loginwindow', 'Dock',
      'SystemUIServer', 'Control Center', 'Notification Center', 'Spotlight'].filter(Boolean));
    const r = await sys.run('osascript', ['-l', 'JavaScript', '-e',
      'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.localizedName.js']);
    const front = clean(r.stdout);
    if (front && !skip.has(front)) return front;
    const v = await sys.run('lsappinfo', ['visibleProcessList']);          // next app in front-to-back order
    const names = [...v.stdout.matchAll(/"([^"]+)"/g)].map((m) => clean(m[1]).replace(/_/g, ' '));
    return names.find((n) => !skip.has(n)) || front || '';
  }
  if (sys.IS_WIN) {
    const r = await sys.powershell(WIN_FRONT);
    return r.stdout.split('|')[0] || '';
  }
  return '';
}

const BROWSERS = {
  'Google Chrome': 'chrome', 'Brave Browser': 'chrome', 'Microsoft Edge': 'chrome', Arc: 'chrome',
  Chromium: 'chrome', Vivaldi: 'chrome', Safari: 'safari',
};

async function frontDetails(selfName) {
  if (sys.IS_WIN) {
    const r = await sys.powershell(WIN_FRONT);
    const [app, ...title] = r.stdout.split('|');
    return { app, window: title.join('|') };                   // a browser's title includes the page name
  }
  const app = await frontApp(selfName);
  const out = { app };
  if (sys.IS_MAC && app) {
    const w = await sys.osascript(`tell application "System Events" to tell (first application process whose name is ${sys.asq(app)})
  try
    return name of front window
  end try
end tell
return ""`, 5000).catch(() => ({ stdout: '' }));
    if (w.stdout) out.window = w.stdout;
    const kind = BROWSERS[app];
    if (kind) {
      const script = kind === 'safari'
        ? `tell application "Safari" to return (URL of current tab of front window) & "\n" & (name of current tab of front window)`
        : `tell application ${sys.asq(app)} to return (URL of active tab of front window) & "\n" & (title of active tab of front window)`;
      const r = await sys.osascript(script, 5000).catch(() => ({ stdout: '' }));
      if (r.stdout) [out.url, out.tab] = r.stdout.split('\n');
    }
  }
  return out;
}

// ---------- Windows volume (Core Audio) and display sleep ----------

const WIN_AUDIO = `Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid ctx); int j(); int GetMasterVolumeLevelScalar(out float fLevel);
  int k(); int l(); int m(); int n(); int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx); int GetMute(out bool mute); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int p, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class NotchAudio {
  static IAudioEndpointVolume Vol() {
    var e = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator; IMMDevice d = null;
    Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
    IAudioEndpointVolume v = null; var id = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, 0, out v)); return v; }
  public static void SetVolume(float level) { var v = Vol(); v.SetMute(false, Guid.Empty); v.SetMasterVolumeLevelScalar(level, Guid.Empty); }
  public static void SetMute(bool mute) { Vol().SetMute(mute, Guid.Empty); }
}
"@
`;

async function windowsControl(a) {
  if (a.action === 'sleep_display') {
    await sys.powershell(`Add-Type '[DllImport("user32.dll")] public static extern bool PostMessage(int h, int m, int w, int l);' -Name P -Namespace N
[void][N.P]::PostMessage(0xffff, 0x0112, 0xF170, 2)`);
    return 'Display is going to sleep.';
  }
  let line;
  if (a.action === 'set_volume') line = `[NotchAudio]::SetVolume(${Math.max(0, Math.min(100, Math.round(Number(a.level) || 0))) / 100})`;
  else if (a.action === 'mute' || a.action === 'unmute') line = `[NotchAudio]::SetMute($${a.action === 'mute'})`;
  else throw new Error(`Unknown action ${a.action}`);
  const r = await sys.powershell(WIN_AUDIO + line);
  if (r.code !== 0) throw new Error(r.stderr.slice(0, 300) || 'Volume change failed');
  return a.action === 'set_volume' ? `Volume set to ${Math.round(Number(a.level) || 0)}%.` : (a.action === 'mute' ? 'Muted.' : 'Unmuted.');
}

// ---------- tools ----------

const BLOCKED_EXT = new Set(['.command', '.sh', '.tool', '.pkg', '.mpkg', '.exe', '.bat', '.cmd', '.ps1', '.msi',
  '.vbs', '.jar', '.scpt', '.applescript', '.workflow', '.app', '.terminal', '.zsh', '.bash']);

function looksLikeUrl(s) {
  return /^(https?|mailto|tel|facetime|zoommtg|slack|spotify|vscode|obsidian|notion):/i.test(s)
    || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|in|io|ai|org|net|dev|app|co|me|gg|tv|edu|gov)(\/\S*)?$/i.test(s);
}

module.exports = [
  {
    name: 'open_app',
    category: 'Apps & web',
    description: 'Open (or bring to the front) an app on his computer by name. Fuzzy: "fusion" finds "Autodesk Fusion", "chrome" finds "Google Chrome".',
    input_schema: { type: 'object', properties: { name: { type: 'string', description: 'App name as he said it' } }, required: ['name'] },
    summary: (a) => `Open ${a.name}`,
    async run(a, ctx) {
      const { best, ranked } = await findApp(a.name, ctx.settings.appAliases);
      if (!best) {
        return `No app matching "${a.name}". Closest: ${ranked.slice(0, 4).map((x) => x.name).join(', ') || 'none'}.`;
      }
      await launch(best);
      return `Opened ${best.name}.`;
    },
  },
  {
    name: 'quit_app',
    category: 'Apps & web',
    risk: 'ask',
    description: 'Quit an app politely (it may ask him to save first).',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    summary: (a) => `Quit ${a.name}`,
    async run(a, ctx) {
      const { best } = await findApp(a.name, ctx.settings.appAliases);
      const name = best ? best.name : a.name;
      if (sys.IS_MAC) {
        const r = await sys.osascript(`tell application ${sys.asq(name)} to quit`, 20000);
        if (r.code !== 0) throw new Error(r.stderr || `Couldn't quit ${name}`);
      } else if (sys.IS_WIN) {
        // close the windows of processes whose name / description / title has every word of the app name
        const words = name.split(/\s+/).filter((w) => w.length > 1).map(sys.psq).join(',');
        const r = await sys.powershell(`$w=@(${words}); $hit=@(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | Where-Object {
  $d = "$($_.Description) $($_.ProcessName) $($_.MainWindowTitle)"; @($w | Where-Object { $d -notlike "*$_*" }).Count -eq 0 })
$hit | ForEach-Object { [void]$_.CloseMainWindow() }; ($hit | ForEach-Object { $_.ProcessName } | Select-Object -Unique) -join ','`);
        if (!r.stdout) return `${name} doesn't seem to be open.`;
      }
      return `Asked ${name} to quit.`;
    },
  },
  {
    name: 'open',
    category: 'Apps & web',
    description: 'Open a website, a file or a folder. target: a URL ("youtube.com", "https://..."), or a path ("~/Downloads", "~/Desktop/report.pdf"). Optional with_app opens a file in a specific app. reveal: true shows the file in Finder/Explorer instead of opening it.',
    input_schema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        with_app: { type: 'string', description: 'Optional app name to open the file with' },
        reveal: { type: 'boolean' },
      },
      required: ['target'],
    },
    summary: (a) => `Open ${a.target}${a.with_app ? ' in ' + a.with_app : ''}`,
    async run(a, ctx) {
      const t = String(a.target).trim();
      if (looksLikeUrl(t) && !t.startsWith('/') && !t.startsWith('~')) {
        const url = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
        if (a.with_app && sys.IS_MAC) {
          const { best } = await findApp(a.with_app, ctx.settings.appAliases);
          await sys.check('open', ['-a', best ? best.path : a.with_app, url]);
        } else {
          await shell.openExternal(url);
        }
        return `Opened ${url}.`;
      }
      const p = P.allowed(t, ctx.settings);
      if (!P.exists(p)) throw new Error(`${P.pretty(p)} doesn't exist.`);
      if (a.reveal) {
        shell.showItemInFolder(p);
        return `Showing ${P.pretty(p)} in ${sys.IS_MAC ? 'Finder' : 'Explorer'}.`;
      }
      if (BLOCKED_EXT.has(path.extname(p).toLowerCase())) {
        throw new Error(`${path.basename(p)} is a program or script; Notch doesn't run those. He can open it himself.`);
      }
      if (a.with_app && sys.IS_MAC) {
        const { best } = await findApp(a.with_app, ctx.settings.appAliases);
        await sys.check('open', ['-a', best ? best.path : a.with_app, p]);
        return `Opened ${path.basename(p)} in ${best ? best.name : a.with_app}.`;
      }
      const err = await shell.openPath(p);
      if (err) throw new Error(err);
      return `Opened ${P.pretty(p)}${a.with_app && !sys.IS_MAC ? ` in its usual app (choosing ${a.with_app} isn't supported on Windows yet)` : ''}.`;
    },
  },
  {
    name: 'front_window',
    category: 'Apps & web',
    risk: 'read',
    description: 'Which app he is looking at right now, its window title and (for browsers) the open page URL. Use before writing into "this" window.',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'Check the front window',
    async run(_a, ctx) {
      const d = await frontDetails(ctx.selfName);
      return JSON.stringify(d);
    },
  },
  {
    name: 'run_shortcut',
    category: 'Apps & web',
    platforms: ['darwin'],
    description: 'Run one of his Apple Shortcuts by name (his own automations). Optional input text. Returns its output.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' }, input: { type: 'string' } },
      required: ['name'],
    },
    timeout: 180,
    summary: (a) => `Run the Shortcut "${a.name}"`,
    async run(a) {
      const list = (await sys.check('shortcuts', ['list'])).split('\n').map((s) => s.trim()).filter(Boolean);
      const name = list.find((s) => s.toLowerCase() === String(a.name).toLowerCase())
        || list.find((s) => s.toLowerCase().includes(String(a.name).toLowerCase()));
      if (!name) return `No Shortcut called "${a.name}". He has: ${list.slice(0, 30).join(', ') || 'none'}.`;
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notch-sc-'));
      const args = ['run', name, '--output-path', path.join(tmp, 'out.txt')];
      if (a.input) {
        fs.writeFileSync(path.join(tmp, 'in.txt'), String(a.input));
        args.push('--input-path', path.join(tmp, 'in.txt'));
      }
      const r = await sys.run('shortcuts', args, { timeout: 170000 });
      let out = '';
      try { out = fs.readFileSync(path.join(tmp, 'out.txt'), 'utf8').trim(); } catch { /* no output */ }
      fs.rmSync(tmp, { recursive: true, force: true });
      if (r.code !== 0) throw new Error(r.stderr || `Shortcut "${name}" failed`);
      return `Ran "${name}".${out ? ' Output: ' + out.slice(0, 3000) : ''}`;
    },
  },
  {
    name: 'list_shortcuts',
    category: 'Apps & web',
    risk: 'read',
    platforms: ['darwin'],
    description: 'List the names of his Apple Shortcuts.',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'List Shortcuts',
    async run() {
      const list = (await sys.check('shortcuts', ['list'])).split('\n').filter(Boolean);
      return list.length ? list.join('\n') : 'He has no Shortcuts.';
    },
  },
  {
    name: 'system_control',
    category: 'Apps & web',
    description: 'Computer controls: set_volume (level 0-100), mute, unmute, sleep_display.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['set_volume', 'mute', 'unmute', 'sleep_display'] },
        level: { type: 'number' },
      },
      required: ['action'],
    },
    summary: (a) => (a.action === 'set_volume' ? `Set volume to ${a.level}` : a.action.replace('_', ' ')),
    async run(a) {
      if (sys.IS_WIN) return windowsControl(a);
      if (a.action === 'set_volume') {
        const v = Math.max(0, Math.min(100, Math.round(Number(a.level) || 0)));
        await sys.osascript(`set volume output volume ${v} without output muted`);
        return `Volume set to ${v}%.`;
      }
      if (a.action === 'mute') { await sys.osascript('set volume with output muted'); return 'Muted.'; }
      if (a.action === 'unmute') { await sys.osascript('set volume without output muted'); return 'Unmuted.'; }
      if (a.action === 'sleep_display') { await sys.check('pmset', ['displaysleepnow']); return 'Display is going to sleep.'; }
      throw new Error(`Unknown action ${a.action}`);
    },
  },
  {
    name: 'screenshot',
    category: 'Apps & web',
    description: 'Take a screenshot of the whole screen and save it as a PNG (in "Notch Screenshots" on the Desktop unless a folder is given). Returns the file path.',
    input_schema: { type: 'object', properties: { folder: { type: 'string' } } },
    summary: () => 'Take a screenshot',
    async run(a, ctx) {
      const dir = P.allowed(a.folder || '~/Desktop/Notch Screenshots', ctx.settings);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const file = P.unique(path.join(dir, `Screenshot ${stamp}.png`));
      if (sys.IS_MAC) await sys.check('screencapture', ['-x', file]);
      else if (sys.IS_WIN) {
        await sys.powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height
$g=[Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size); $bmp.Save(${sys.psq(file)})`);
      }
      if (!P.exists(file)) throw new Error('The screenshot was not saved (screen recording permission may be off).');
      return `Saved ${P.pretty(file)}.`;
    },
  },
];

module.exports.findApp = findApp;
module.exports.launch = launch;
module.exports.frontApp = frontApp;
module.exports.looksLikeUrl = looksLikeUrl;

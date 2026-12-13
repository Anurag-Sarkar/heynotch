// Small helpers for running programs on Mac and Windows.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const HOME = os.homedir();

// An app opened from Finder gets a bare PATH (no Homebrew), so tools like pandoc, ffmpeg and claude
// wouldn't be found. Add the usual places once at startup.
function fixPath() {
  const extra = IS_MAC
    ? ['/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.local/bin'), path.join(HOME, '.claude/local'),
       path.join(HOME, '.npm-global/bin'), path.join(HOME, '.bun/bin')]
    : IS_WIN
      ? [path.join(process.env.APPDATA || '', 'npm'), path.join(HOME, '.local', 'bin'),
         path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'),       // winget installs (ffmpeg, pandoc)
         path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Pandoc'),
         path.join(process.env.LOCALAPPDATA || '', 'Pandoc')]
      : ['/usr/local/bin', path.join(HOME, '.local/bin')];
  const parts = (process.env.PATH || '').split(path.delimiter);
  for (const p of extra) if (p && !parts.includes(p)) parts.push(p);
  process.env.PATH = parts.filter(Boolean).join(path.delimiter);
}

// cmd.exe quoting, for Windows .cmd / .bat programs (Node only starts those through a shell)
function cmdQuote(a) {
  const s = String(a);
  return /^[\w\-.:\\/=@]+$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`;
}

// Run a program without a shell. Resolves {code, stdout, stderr}; rejects only if it can't start.
// Long or multi-line text (prompts) should go in through `input`, not as an argument.
function run(cmd, args = [], { timeout = 60000, input, cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      if (IS_WIN && /\.(cmd|bat)$/i.test(cmd)) {
        child = spawn([cmd, ...args].map(cmdQuote).join(' '), [], { cwd, env: env || process.env, windowsHide: true, shell: true });
      } else {
        child = spawn(cmd, args, { cwd, env: env || process.env, windowsHide: true });
      }
    } catch (e) {
      reject(e);
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const timer = timeout ? setTimeout(() => {
      if (!done) { child.kill('SIGTERM'); stderr += `\n(stopped after ${Math.round(timeout / 1000)} s)`; }
    }, timeout) : null;
    child.stdout.on('data', (d) => { if (stdout.length < 20e6) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 2e6) stderr += d; });
    child.on('error', (e) => { done = true; if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      done = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

// Run and throw a readable error when the program fails.
async function check(cmd, args, opts) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${path.basename(cmd)} failed (${r.code})`).slice(0, 600));
  return r.stdout;
}

function osascript(script, timeout = 15000) {
  return run('osascript', ['-'], { input: script, timeout });
}

function powershell(script, timeout = 30000) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout });
}

// AppleScript string literal
function asq(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

// PowerShell single-quoted literal
function psq(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

// Find a program on PATH (or return the configured path if it exists).
function which(name, configured) {
  if (configured) {
    const p = configured.replace(/^~(?=$|[\\/])/, HOME);
    if (fs.existsSync(p)) return p;
  }
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch { /* not here */ }
    }
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// How to install a helper program on this system
function installHint(name) {
  const win = { ffmpeg: 'winget install Gyan.FFmpeg', pandoc: 'winget install JohnMacFarlane.Pandoc' };
  const mac = { ffmpeg: 'brew install ffmpeg', pandoc: 'brew install pandoc' };
  const cmd = (IS_WIN ? win : mac)[name];
  return cmd ? `${cmd}, or set its path in Notch Desktop > Settings` : `install ${name}`;
}

module.exports = { IS_MAC, IS_WIN, HOME, fixPath, run, check, osascript, powershell, asq, psq, which, sleep, installHint };

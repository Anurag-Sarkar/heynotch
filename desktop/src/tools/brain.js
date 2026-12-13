// The second brain: Notch hands big or multi-step work to a stronger AI that already runs on this computer on his
// own subscription: Claude Code (`claude`, his Claude plan), Codex CLI (`codex`, his ChatGPT plan) or Gemini CLI
// (`gemini`). hand_off returns at once; while the job runs, short progress lines ("Reading main.py") go to the Notch
// server, and when it ends ctx.jobFinished() tells the server, and Notch says the summary out loud.
//
// Jobs keep their session, so follow_up continues the same conversation (Claude: -p --resume <session_id>).
// Logs: <userData>/claude_jobs/job_N.log (same folder as the old claude.js), plus jobs.json so follow-ups still
// work after the app restarts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sys = require('../sys');
const P = require('./paths');

const FUSION_MCP = 'http://127.0.0.1:27182/mcp';
const ORDER = ['claude', 'codex', 'gemini'];
const MAX_RUNNING = 3;
const KEEP_JOBS = 40;
const tuning = { progressMs: 3000, timeoutMs: null };   // tests shorten these

const BRAINS = {
  claude: {
    label: 'Claude Code', plan: 'his Claude plan', bin: 'claude',
    install: 'install Claude Code and log in once (run "claude" in a terminal)',
    // the plan login, never an API key that happens to be set; CLAUDECODE would make it think it runs inside another session
    strip: ['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'],
  },
  codex: {
    label: 'Codex', plan: 'his ChatGPT plan', bin: 'codex',
    install: 'install Codex CLI (npm install -g @openai/codex) and run "codex login" once',
    strip: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  },
  gemini: {
    label: 'Gemini CLI', plan: 'his Google account', bin: 'gemini',
    install: 'install Gemini CLI (npm install -g @google/gemini-cli) and log in once',
    strip: [],
  },
};

function documentsFolder() {
  try { return P.pretty(P.systemFolder('documents')); } catch { return '~/Documents'; }
}

const defaults = {
  secondBrain: {
    default: 'auto',                                     // auto = first installed of claude, codex, gemini
    claude: { path: '', args: '--permission-mode acceptEdits', allowedTools: '', fusion: true },
    codex: { path: '', args: '--full-auto --skip-git-repo-check' },
    gemini: { path: '', args: '--approval-mode auto_edit' },
    folder: documentsFolder(),
    timeoutMin: 20,
  },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

// Effective settings. Values from the old `claude` settings block still count while the new ones are untouched.
function conf(settings) {
  const s = settings || {};
  const d = defaults.secondBrain;
  const c = merge(d, s.secondBrain);
  const old = s.claude || {};
  if (!c.claude.path && old.path) c.claude.path = old.path;
  if (!c.claude.allowedTools && old.allowedTools) c.claude.allowedTools = old.allowedTools;
  if (c.folder === d.folder && old.folder) c.folder = old.folder;
  if (c.timeoutMin === d.timeoutMin && Number(old.timeoutMin) > 0) c.timeoutMin = old.timeoutMin;
  return c;
}

function fusionUrl(settings) {
  const e = ((settings && settings.localApps) || []).find((x) => x && x.url && /fusion/i.test(x.name || ''));
  return (e && e.url) || FUSION_MCP;
}

// Which second brains are installed: {brains: [{id, label, plan, path}], chosen}. For the Settings page.
function detect(settings) {
  const c = conf(settings);
  const brains = ORDER.map((id) => ({
    id, label: BRAINS[id].label, plan: BRAINS[id].plan, path: sys.which(BRAINS[id].bin, c[id].path) || null,
  }));
  let chosen = null;
  try { chosen = pick(c, null, brains).id; } catch { /* none installed */ }
  return { brains, chosen };
}

function pick(c, wanted, found) {
  const have = found || ORDER.map((id) => ({ id, path: sys.which(BRAINS[id].bin, c[id].path) }));
  const installed = have.filter((b) => b.path);
  const list = installed.map((b) => BRAINS[b.id].label).join(', ');
  if (wanted) {
    const id = String(wanted).toLowerCase().replace(/^claude.*$/, 'claude').replace(/^(chatgpt|openai|gpt).*$/, 'codex');
    if (!BRAINS[id]) throw new Error(`Unknown second brain "${wanted}". Use claude, codex or gemini.`);
    const b = have.find((x) => x.id === id);
    if (!b || !b.path) {
      throw new Error(`${BRAINS[id].label} isn't installed on this computer (to add it: ${BRAINS[id].install}).`
        + (list ? ` Installed: ${list}.` : ''));
    }
    return { id, path: b.path, note: '' };
  }
  const pref = c.default && c.default !== 'auto' ? have.find((x) => x.id === c.default) : null;
  if (pref && pref.path) return { id: pref.id, path: pref.path, note: '' };
  if (!installed.length) {
    throw new Error('No second brain is installed on this computer. He can install Claude Code (uses his Claude plan) or '
      + 'Codex CLI (uses his ChatGPT plan), log in once in a terminal, and Notch will find it.');
  }
  const note = pref ? ` (${BRAINS[pref.id].label} is his default but isn't installed, so I used ${BRAINS[installed[0].id].label})` : '';
  return { id: installed[0].id, path: installed[0].path, note };
}

// ---------- jobs ----------

const jobs = new Map();
let nextId = 1;
let jobDir = null;
let appRef = null;

// init(dir) like the old claude.js, or init(app) with the module contract (logs go to <userData>/claude_jobs)
function init(arg) {
  if (arg && typeof arg === 'object') {
    appRef = arg;
    jobDir = path.join(arg.userData || defaultUserData(), 'claude_jobs');
  } else {
    jobDir = arg || path.join(defaultUserData(), 'claude_jobs');
  }
  fs.mkdirSync(jobDir, { recursive: true });
  jobs.clear();
  try {
    for (const j of JSON.parse(fs.readFileSync(path.join(jobDir, 'jobs.json'), 'utf8'))) {
      if (!j || !j.id) continue;
      if (j.status === 'running') j.status = 'interrupted';       // the app quit while it ran
      jobs.set(j.id, { ...j, queue: [], steps: [] });
    }
  } catch { /* first run */ }
  const nums = fs.readdirSync(jobDir).map((f) => /^job_(\d+)\.log$/.exec(f)).filter(Boolean).map((m) => Number(m[1]));
  nextId = Math.max(0, ...nums, ...jobs.keys()) + 1;
}

function defaultUserData() {
  try { return require('electron').app.getPath('userData'); } catch { return path.join(os.tmpdir(), 'notch-desktop'); }
}

function ensureInit() { if (!jobDir) init(null); }

function save() {
  if (!jobDir) return;
  const list = [...jobs.values()].slice(-KEEP_JOBS).map((j) => ({
    id: j.id, brain: j.brain, task: j.task, folder: j.folder, status: j.status, started: j.started, ended: j.ended,
    sessionId: j.sessionId, output: String(j.output || '').slice(0, 3000), last: j.last, turns: j.turns,
  }));
  try { fs.writeFileSync(path.join(jobDir, 'jobs.json'), JSON.stringify(list, null, 1)); } catch { /* ignore */ }
}

function logFile(job) { return path.join(jobDir, `job_${job.id}.log`); }
function log(job, text) { try { fs.appendFileSync(logFile(job), text.endsWith('\n') ? text : text + '\n'); } catch { /* ignore */ } }

// ---------- running a program ----------

// split "--a b 'c d'" into words
function words(s) {
  const out = [];
  String(s || '').replace(/"([^"]*)"|'([^']*)'|(\S+)/g, (_, a, b, c) => { out.push(a ?? b ?? c); return ''; });
  return out;
}

function cmdQuote(a) {
  const s = String(a);
  return /^[\w\-.:\\/=@]+$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`;
}

// npm-installed CLIs (codex, gemini) are `#!/usr/bin/env node` scripts. With no node on PATH (nvm, or the app opened
// from Finder), Electron can run them itself.
function viaNode(exe, args, env) {
  if (sys.IS_WIN || sys.which('node')) return [exe, args];
  try {
    const fd = fs.openSync(exe, 'r');
    const head = Buffer.alloc(120);
    fs.readSync(fd, head, 0, 120, 0);
    fs.closeSync(fd);
    if (/^#!.*\bnode\b/.test(head.toString('utf8').split('\n')[0])) {
      env.ELECTRON_RUN_AS_NODE = '1';
      return [process.execPath, [exe, ...args]];
    }
  } catch { /* not readable: run as is */ }
  return [exe, args];
}

function startProcess(exe0, args0, { cwd, env, input }) {
  const [exe, args] = viaNode(exe0, args0, env);
  const opts = { cwd, env, windowsHide: true, detached: !sys.IS_WIN };   // own process group: stop kills its helpers too
  const child = sys.IS_WIN && /\.(cmd|bat)$/i.test(exe)
    ? spawn([exe, ...args].map(cmdQuote).join(' '), [], { ...opts, shell: true })
    : spawn(exe, args, opts);
  child.stdin.on('error', () => { /* it may exit before reading */ });
  child.stdin.end(input);
  return child;
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (sys.IS_WIN) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
    return;
  }
  const sig = (s) => { try { process.kill(-child.pid, s); } catch { try { child.kill(s); } catch { /* gone */ } } };
  sig('SIGTERM');
  setTimeout(() => { if (child.exitCode === null && !child.signalCode) sig('SIGKILL'); }, 5000).unref();
}

// ---------- prompts ----------

const FUSION_NOTE = 'Autodesk Fusion is reachable through the "fusion" MCP server. He keeps many documents open and switches '
  + 'tabs while you work, so never rely on the active document: find the one meant by name in app.documents, activate it and '
  + 'check it is active before every change, and put his tab back afterwards. Never close, save or overwrite documents unless '
  + 'asked. If the Fusion server does not answer, say so: he needs to switch Preferences > General > API > Fusion MCP Server '
  + 'off and on.\n\n';

function firstPrompt(task, ctx, brain, fusion) {
  const who = ctx.userName || 'the user';
  return `You are the second brain of Notch, ${who}'s voice desk assistant, running as ${BRAINS[brain].label} on ${who}'s own `
    + `computer. ${who} asked for this by voice (it may be transcribed Hinglish), and Notch handed it to you because it is big `
    + 'or needs many steps. Nobody is watching this session, so do not stop to ask questions: do the whole task with your tools, '
    + 'and where something is ambiguous make the most sensible choice and say what you chose. Keep new files in the working '
    + 'folder unless the task says where they go. Never delete, overwrite or send anything he did not ask for.\n\n'
    + 'When you are done, end with a 1-3 sentence plain-English summary of what you did (or exactly what failed and why). '
    + 'Notch reads it out loud, so no markdown, code or long paths in it. Write your whole report in English.\n\n'
    + (fusion ? FUSION_NOTE : '')
    + `Task: ${task}`;
}

function followPrompt(message, ctx) {
  const who = ctx.userName || 'The user';
  return `${who} adds this (by voice, through Notch): ${message}\n\nCarry it out, then end again with a 1-3 sentence `
    + 'plain-English summary for Notch to read out loud.';
}

// ---------- each brain: command line and output stream ----------

function short(s, n = 70) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
const base = (p) => (p ? path.basename(String(p)) : 'a file');
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'a web page'; } }

function mcpStep(server, tool, i) {
  i = i || {};
  if (/fusion/i.test(server || '') || /^fusion_mcp/.test(tool || '')) {
    if (tool === 'fusion_mcp_execute') {
      const o = i.object || {};
      if (i.featureType === 'script') return o.readOnly ? 'Inspecting the design in Fusion' : 'Running a script in Fusion';
      if (i.featureType === 'document') return `${cap(o.operation || 'Handling')} a Fusion document`;
      return `Fusion: ${i.featureType || 'working'}`;
    }
    if (tool === 'fusion_mcp_read') {
      return {
        screenshot: 'Looking at the design in Fusion', document: 'Checking the Fusion documents',
        apiDocumentation: 'Reading the Fusion API docs', activeCommand: 'Checking the open Fusion command',
      }[i.queryType] || `Reading ${i.queryType || 'data'} from Fusion`;
    }
    if (tool === 'fusion_mcp_update') return 'Undo or redo in Fusion';
    if (tool === 'fusion_mcp_electronics_read') return 'Reading the Fusion electronics design';
  }
  return `${cap(server || 'tool')}: ${String(tool || '').replace(/_/g, ' ')}`;
}

function claudeStep(name, i) {
  i = i || {};
  switch (name) {
    case 'Read': return `Reading ${base(i.file_path)}`;
    case 'Write': return `Writing ${base(i.file_path)}`;
    case 'Edit': case 'MultiEdit': return `Editing ${base(i.file_path)}`;
    case 'NotebookEdit': return `Editing ${base(i.notebook_path)}`;
    case 'Bash': case 'PowerShell': return i.description ? cap(short(i.description, 70)) : `Running ${short(i.command, 50)}`;
    case 'Grep': return `Searching the files for "${short(i.pattern, 40)}"`;
    case 'Glob': return `Looking for ${short(i.pattern, 40)}`;
    case 'LS': return `Looking in ${base(i.path)}`;
    case 'WebSearch': return `Searching the web for "${short(i.query, 50)}"`;
    case 'WebFetch': return `Reading ${host(i.url)}`;
    case 'TodoWrite': {
      const t = (i.todos || []).find((x) => x && x.status === 'in_progress');
      return t ? cap(short(t.activeForm || t.content, 70)) : 'Planning the steps';
    }
    case 'Task': case 'Agent': return `Starting a helper: ${short(i.description || i.prompt, 50)}`;
    default:
      if (String(name).startsWith('mcp__')) {
        const [, server, ...rest] = String(name).split('__');
        return mcpStep(server, rest.join('__'), i);
      }
      return `Using ${name}`;
  }
}

function parseClaude(e, st, progress) {
  if (e.session_id) st.sessionId = e.session_id;
  if (e.type === 'system' && e.subtype === 'init') {
    const bad = (e.mcp_servers || []).filter((m) => m && m.status && !['connected', 'pending'].includes(m.status));
    for (const m of bad) progress(`${cap(m.name)} isn't answering (${m.status})`);
  } else if (e.type === 'assistant' && e.message && Array.isArray(e.message.content)) {
    for (const b of e.message.content) {
      if (b.type === 'tool_use') progress(claudeStep(b.name, b.input));
      else if (b.type === 'text' && b.text && !e.parent_tool_use_id) st.lastText = b.text;
    }
  } else if (e.type === 'result') {
    st.gotResult = true;
    if (typeof e.result === 'string') st.result = e.result;
    if (e.is_error || (e.subtype && e.subtype !== 'success')) {
      st.failed = true;
      if (!st.result) st.error = (Array.isArray(e.errors) && e.errors.join('; ')) || `Claude Code stopped (${e.subtype || 'error'}).`;
    }
  }
}

function stripShell(cmd) {
  let s = Array.isArray(cmd) ? cmd.join(' ') : String(cmd || '');
  const m = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"]?)([\s\S]*)\1$/.exec(s);
  if (m) s = m[2];
  return s;
}

function codexStep(it) {
  const t = it.type || it.item_type;
  if (t === 'command_execution') return `Running ${short(stripShell(it.command), 50)}`;
  if (t === 'file_change') {
    const ch = it.changes || [];
    return ch.length ? `Editing ${base(ch[0].path)}${ch.length > 1 ? ` and ${ch.length - 1} more` : ''}` : 'Editing files';
  }
  if (t === 'mcp_tool_call') return mcpStep(it.server, it.tool, it.arguments);
  if (t === 'web_search') return `Searching the web for "${short(it.query, 50)}"`;
  if (t === 'todo_list') {
    const next = (it.items || []).find((x) => x && !x.completed);
    return next ? cap(short(next.text, 70)) : '';
  }
  return '';
}

// Codex CLI `exec --json` (JSONL). Newer versions: thread.started / item.* / turn.*; older ones: {id, msg: {type}}.
function parseCodex(e, st, progress) {
  if (e.type === 'thread.started' && e.thread_id) st.sessionId = e.thread_id;
  else if (e.type === 'item.started' || e.type === 'item.updated' || e.type === 'item.completed') {
    const it = e.item || {};
    const t = it.type || it.item_type;
    st.seen = st.seen || new Set();
    if (it.id && !st.seen.has(it.id) && (e.type === 'item.started' || t === 'file_change' || t === 'web_search')) {
      st.seen.add(it.id);
      progress(codexStep(it));
    }
    if (e.type === 'item.completed') {
      if (t === 'agent_message' || t === 'assistant_message') st.lastText = it.text || st.lastText;
      else if (t === 'error' && it.message) st.error = it.message;
    }
  } else if (e.type === 'turn.failed') {
    st.failed = true;
    st.error = (e.error && e.error.message) || 'Codex stopped with an error.';
  } else if (e.type === 'turn.completed') {
    st.gotResult = true;
  } else if (e.type === 'error' && e.message) {
    st.error = e.message;
  } else if (e.msg && typeof e.msg === 'object') {
    const m = e.msg;
    if (m.type === 'session_configured' && m.session_id) st.sessionId = m.session_id;
    else if (m.type === 'exec_command_begin') progress(`Running ${short(stripShell(m.command), 50)}`);
    else if (m.type === 'patch_apply_begin') {
      const files = Object.keys(m.changes || {});
      progress(files.length ? `Editing ${base(files[0])}${files.length > 1 ? ` and ${files.length - 1} more` : ''}` : 'Editing files');
    } else if (m.type === 'mcp_tool_call_begin') {
      const inv = m.invocation || {};
      progress(mcpStep(inv.server, inv.tool, inv.arguments));
    } else if (m.type === 'web_search_begin' && m.query) progress(`Searching the web for "${short(m.query, 50)}"`);
    else if (m.type === 'agent_message' && m.message) st.lastText = m.message;
    else if (m.type === 'task_complete') { st.gotResult = true; if (m.last_agent_message) st.lastText = m.last_agent_message; }
    else if (m.type === 'error') { st.failed = true; st.error = m.message || 'Codex stopped with an error.'; }
  }
}

function geminiStep(name, i) {
  i = i || {};
  switch (name) {
    case 'read_file': return `Reading ${base(i.absolute_path || i.file_path || i.path)}`;
    case 'read_many_files': return 'Reading several files';
    case 'write_file': return `Writing ${base(i.file_path || i.absolute_path)}`;
    case 'replace': case 'edit': return `Editing ${base(i.file_path || i.absolute_path)}`;
    case 'run_shell_command': return i.description ? cap(short(i.description, 70)) : `Running ${short(i.command, 50)}`;
    case 'glob': return `Looking for ${short(i.pattern, 40)}`;
    case 'search_file_content': case 'grep': return `Searching the files for "${short(i.pattern, 40)}"`;
    case 'list_directory': return `Looking in ${base(i.path || i.dir_path)}`;
    case 'google_web_search': return `Searching the web for "${short(i.query, 50)}"`;
    case 'web_fetch': return 'Reading a web page';
    case 'write_todos': return 'Planning the steps';
    default:
      if (String(name).includes('__')) { const [server, ...rest] = String(name).split('__'); return mcpStep(server, rest.join('__'), i); }
      return `Using ${name}`;
  }
}

// Gemini CLI --output-format stream-json: init / message / tool_use / tool_result / error / result
function parseGemini(e, st, progress) {
  if (e.type === 'init' && e.session_id) st.sessionId = e.session_id;
  else if (e.type === 'tool_use') { progress(geminiStep(e.tool_name, e.parameters)); st.afterTool = ''; }
  else if (e.type === 'message' && e.role === 'assistant' && typeof e.content === 'string') {
    st.allText = (st.allText || '') + e.content;
    st.afterTool = (st.afterTool || '') + e.content;
    st.lastText = (st.afterTool || '').trim() || st.allText.trim();
  } else if (e.type === 'result') {
    st.gotResult = true;
    if (e.status && e.status !== 'success') { st.failed = true; st.error = (e.error && e.error.message) || 'Gemini stopped with an error.'; }
  } else if (e.type === 'error') {
    st.error = e.message || st.error;
    if (e.severity === 'error') st.failed = true;
  }
  if (e.session_id && !st.sessionId) st.sessionId = e.session_id;
}

function commandLine(brain, c, job, resumeId, settings) {
  if (brain === 'claude') {
    const cc = c.claude;
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (resumeId) args.push('--resume', resumeId);
    args.push(...words(cc.args));
    const allowed = words(String(cc.allowedTools || '').replace(/,/g, ' '));
    if (cc.fusion !== false) {
      const cfg = path.join(jobDir, 'notch_mcp.json');
      fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { fusion: { type: 'http', url: fusionUrl(settings) } } }, null, 1));
      args.push('--mcp-config', cfg);
      allowed.push('mcp__fusion');
    }
    if (allowed.length) args.push('--allowedTools', ...new Set(allowed));
    return args;
  }
  if (brain === 'codex') {
    // UNVERIFIED (codex isn't installed here): built from the documented CLI. The prompt comes in on stdin ("-").
    const opts = ['exec', '--json', ...words(c.codex.args)];
    return resumeId ? [...opts, 'resume', resumeId, '-'] : [...opts, '-'];
  }
  // gemini: UNVERIFIED. Piped stdin = headless mode.
  return ['--output-format', 'stream-json', ...(resumeId ? ['--resume', resumeId] : []), ...words(c.gemini.args)];
}

const PARSERS = { claude: parseClaude, codex: parseCodex, gemini: parseGemini };

// ---------- one turn of a job (the first task, or a follow-up) ----------

function emit(ctx, payload) {
  try {
    if (ctx && typeof ctx.event === 'function') ctx.event(payload);
    else if (appRef && typeof appRef.event === 'function') appRef.event(payload);
  } catch { /* offline etc. */ }
}

function progress(job, ctx, text) {
  if (!text) return;
  const line = short(text, 120);
  if (line === job.last) return;
  job.last = line;
  job.steps.push(line);
  if (job.steps.length > 200) job.steps.splice(0, job.steps.length - 200);
  log(job, `  · ${line}`);
  job.pendingLine = line;
  if (job.progressTimer) return;
  const send = () => {
    job.progressTimer = null;
    const t = job.pendingLine;
    job.pendingLine = null;
    if (!t || job.status !== 'running') return;
    job.lastSent = Date.now();
    emit(ctx, { event: 'job_progress', job_id: job.id, text: t });
  };
  const wait = Math.max(0, (job.lastSent || 0) + tuning.progressMs - Date.now());
  if (wait === 0) send(); else job.progressTimer = setTimeout(send, wait);
}

function hint(output) {
  if (/please run \/login|not logged in|invalid api key|authentication|unauthori[sz]ed|login required/i.test(output)) {
    return ' He needs to open a terminal, start it once and log in (Claude Code: claude, Codex: codex login).';
  }
  return '';
}

function runTurn(job, message, ctx, resume) {
  const settings = ctx.settings || (appRef && appRef.settings && appRef.settings()) || {};
  const c = conf(settings);
  const b = BRAINS[job.brain];
  const exe = sys.which(b.bin, c[job.brain].path);
  if (!exe) throw new Error(`${b.label} isn't installed on this computer any more (${b.install}).`);
  if (!P.exists(job.folder)) throw new Error(`${P.pretty(job.folder)} doesn't exist any more.`);
  const fusion = job.brain === 'claude' && c.claude.fusion !== false;
  const args = commandLine(job.brain, c, job, resume ? job.sessionId : null, settings);
  const input = resume ? followPrompt(message, ctx) : firstPrompt(message, ctx, job.brain, fusion);
  const env = { ...process.env };
  for (const k of b.strip) delete env[k];

  const child = startProcess(exe, args, { cwd: job.folder, env, input });
  const st = { sessionId: job.sessionId || null, result: '', lastText: '', error: '', failed: false, gotResult: false };
  const turnStart = Date.now();
  Object.assign(job, { status: 'running', child, turnStart, last: '', ended: null });
  job.turns = (job.turns || 0) + 1;
  log(job, `\n=== ${resume ? `FOLLOW-UP: ${message}` : 'START'}  (${new Date().toISOString()})\n`
    + `${exe} ${args.join(' ')}\n`);
  save();

  let buf = '';
  let stderr = '';
  const rawTail = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let ev = null;
      if (line.startsWith('{')) { try { ev = JSON.parse(line); } catch { ev = null; } }
      if (!ev) { rawTail.push(line); if (rawTail.length > 20) rawTail.shift(); continue; }
      try {
        PARSERS[job.brain](ev, st, (t) => progress(job, ctx, t));
        if (st.sessionId && st.sessionId !== job.sessionId) { job.sessionId = st.sessionId; save(); }
      } catch { /* odd event, ignore */ }
    }
  });
  child.stderr.on('data', (d) => { if (stderr.length < 200000) stderr += d; });

  const limit = tuning.timeoutMs || Math.max(1, Number(c.timeoutMin) || 20) * 60000;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child); }, limit);

  let finished = false;
  const finish = (code, startError) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (job.progressTimer) { clearTimeout(job.progressTimer); job.progressTimer = null; }
    const stopped = !!job.stopRequested;
    let ok = !startError && !stopped && !timedOut && code === 0 && !st.failed;
    let output = startError ? `Couldn't start ${b.label}: ${startError.message}`
      : (st.result || st.lastText || '').trim();
    if (!startError && st.failed && st.error && !output.includes(st.error)) output = [st.error, output].filter(Boolean).join('\n');
    if (!output) output = (st.error || stderr.trim().split('\n').slice(-6).join('\n') || rawTail.slice(-6).join('\n') || '').trim();
    if (!output) output = ok ? '(no report)' : `${b.label} exited with code ${code} and no report.`;
    if (timedOut) {
      ok = false;
      output = `Stopped after ${Math.round(limit / 60000) || 1} minutes (the time limit in Notch Desktop > Settings).`
        + (job.last ? ` Last step: ${job.last}.` : '') + (st.result ? `\n${output}` : '');
    }
    if (!ok && !stopped) output += hint(output);
    const seconds = Math.round((Date.now() - turnStart) / 1000);
    Object.assign(job, { status: stopped ? 'stopped' : ok ? 'done' : 'failed', output, ended: Date.now(), child: null });
    job.stopRequested = false;
    log(job, `\n--- ${stopped ? 'STOPPED' : ok ? 'DONE' : 'FAILED'} after ${seconds} s (exit ${code})\n${output}\n`
      + (stderr.trim() && !ok ? `\nstderr:\n${stderr.trim().slice(-4000)}\n` : ''));
    save();
    if (!stopped && ctx && typeof ctx.jobFinished === 'function') {
      try {
        ctx.jobFinished({
          job_id: job.id, task: resume ? `${short(job.task, 120)} (follow-up: ${message})` : job.task,
          ok, output: output.slice(0, 6000), seconds, brain: b.label,
        });
      } catch { /* ignore */ }
    }
    // follow-ups that came in while it was busy
    const next = job.queue.shift();
    if (next && !stopped && job.sessionId) {
      try { runTurn(job, next.message, next.ctx, true); } catch (e) { log(job, `Follow-up couldn't start: ${e.message}`); }
    } else if (stopped) {
      job.queue = [];
    }
  };
  child.on('error', (e) => finish(null, e));
  child.on('close', (code) => finish(code, null));
}

function running() { return [...jobs.values()].filter((j) => j.status === 'running'); }

function findJob(id) {
  const n = Number(String(id ?? '').replace(/^#/, ''));
  const job = jobs.get(n);
  if (!job) {
    const ids = [...jobs.keys()].slice(-6).map((k) => `#${k}`).join(', ');
    throw new Error(`There is no job #${id}.${ids ? ` Recent jobs: ${ids}.` : ''}`);
  }
  return job;
}

function ago(ms) {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

function describeJob(j, full) {
  const label = (BRAINS[j.brain] || {}).label || j.brain;
  const now = Date.now();
  let head;
  if (j.status === 'running') head = `#${j.id} running for ${ago(now - (j.turnStart || j.started))}`;
  else head = `#${j.id} ${j.status}${j.ended ? ` ${ago(now - j.ended)} ago` : ''}`;
  let out = `${head} (${label}, ${P.pretty(j.folder || '')}): ${full ? j.task : short(j.task, 120)}`;
  if (j.status === 'running' && j.last) out += `\n  now: ${j.last}`;
  if (j.queue && j.queue.length) out += `\n  waiting follow-ups: ${j.queue.length}`;
  if (j.status !== 'running' && j.output) out += `\n  report: ${full ? String(j.output).slice(0, 4000) : short(j.output, 500)}`;
  return out;
}

// For the UI: recent jobs, newest first
function list() {
  return [...jobs.values()].reverse().map((j) => ({
    id: j.id, brain: j.brain, label: (BRAINS[j.brain] || {}).label, task: j.task, folder: j.folder, status: j.status,
    started: j.started, ended: j.ended, last: j.last, output: j.output, sessionId: j.sessionId, log: jobDir ? logFile(j) : null,
  }));
}

// Call when the app quits: running jobs would otherwise carry on without anyone to report to
function stopAll() {
  for (const j of running()) { j.stopRequested = true; j.queue = []; killTree(j.child); }
}

// ---------- tools ----------

const HAND_OFF = 'Hand big or multi-step work to the stronger AI that runs on his computer on his own subscription '
  + '(Claude Code on his Claude plan, or Codex on his ChatGPT plan). Use it for research and long writing, coding, multi-step '
  + 'work on the computer, design changes in Autodesk Fusion or KiCad, and anything your own tools can\'t do. Write the task as '
  + 'a complete, self-contained instruction with every detail he gave (files, names, numbers, where to save the result). Jobs '
  + 'take minutes and use his plan, so FIRST read the task back in one short sentence and ask whether to hand it off; call this '
  + 'only after he says yes. It returns immediately with a job number: tell him it has started and don\'t wait for it. He is '
  + 'told automatically when it finishes. To add to or correct a job, use follow_up instead of starting a new one.';

module.exports = [
  {
    name: 'hand_off',
    category: 'Second brain',
    risk: 'ask',
    description: HAND_OFF,
    describe(settings) {
      let have = [];
      let chosen = null;
      try { const d = detect(settings); have = d.brains.filter((b) => b.path); chosen = d.chosen; } catch { /* ignore */ }
      if (!have.length) return `${HAND_OFF} (Nothing is installed on this computer yet: if he asks, tell him to install Claude Code or Codex CLI and log in once.)`;
      return `${HAND_OFF} Installed here: ${have.map((b) => b.label + (b.id === chosen ? ' (default)' : '')).join(', ')}.`;
    },
    input_schema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete instruction, with every detail he gave' },
        brain: { type: 'string', enum: ['claude', 'codex', 'gemini'], description: 'Only if he names one (Claude, Codex/ChatGPT, Gemini); otherwise leave out' },
        folder: { type: 'string', description: 'Optional folder to work in (default: the folder in Settings)' },
      },
      required: ['task'],
    },
    summary: (a) => `Hand off${a.brain ? ` to ${a.brain}` : ''}: ${String(a.task || '').slice(0, 140)}`,
    async run(a, ctx) {
      ensureInit();
      const task = String(a.task || '').trim();
      if (!task) throw new Error('No task given.');
      if (running().length >= MAX_RUNNING) {
        throw new Error(`${MAX_RUNNING} jobs are already running (${running().map((j) => `#${j.id}`).join(', ')}). Wait for one to finish, or stop one.`);
      }
      const c = conf(ctx.settings);
      const chosen = pick(c, a.brain || null);
      const folder = a.folder ? P.allowed(a.folder, ctx.settings) : path.resolve(P.expand(c.folder || '~/Documents'));
      if (!P.exists(folder)) throw new Error(`${P.pretty(folder)} doesn't exist.`);
      const id = nextId++;
      const job = { id, brain: chosen.id, task, folder, status: 'starting', started: Date.now(), queue: [], steps: [], turns: 0 };
      jobs.set(id, job);
      try { fs.writeFileSync(logFile(job), `TASK: ${task}\nBRAIN: ${BRAINS[chosen.id].label}\nFOLDER: ${folder}\n`); } catch { /* ignore */ }
      try {
        runTurn(job, task, ctx, false);
      } catch (e) {
        Object.assign(job, { status: 'failed', output: e.message, ended: Date.now() });
        save();
        throw e;
      }
      const b = BRAINS[chosen.id];
      return `Started job #${id}: ${b.label} is working on it in ${P.pretty(folder)} (on ${b.plan})${chosen.note}. It runs in the `
        + `background and he'll be told when it's done. To add to it later, use follow_up with job_id ${id}.`;
    },
  },
  {
    name: 'follow_up',
    category: 'Second brain',
    risk: 'ask',
    description: 'Continue an earlier hand_off job in the same session, so the second brain still remembers everything it did: '
      + 'add a request, correct it, or ask about its result ("also export it as STEP", "make the title bigger"). If the job is '
      + 'still working, the message is passed on as soon as the current step finishes. Returns immediately; he is told when it is done.',
    input_schema: {
      type: 'object',
      properties: {
        job_id: { type: 'number', description: 'The job number from hand_off or jobs' },
        message: { type: 'string', description: 'What to tell it, complete and self-contained' },
      },
      required: ['job_id', 'message'],
    },
    summary: (a) => `Follow up on job #${a.job_id}: ${String(a.message || '').slice(0, 140)}`,
    async run(a, ctx) {
      ensureInit();
      const job = findJob(a.job_id);
      const message = String(a.message || '').trim();
      if (!message) throw new Error('No message given.');
      const label = BRAINS[job.brain].label;
      if (job.status === 'running' || job.status === 'starting') {
        job.queue.push({ message, ctx });
        return `Job #${job.id} is still working${job.last ? ` (now: ${job.last})` : ''}. I'll pass this on to ${label} as soon as the current step is done.`;
      }
      if (!job.sessionId) {
        throw new Error(`Job #${job.id} never got a session going, so it can't be continued. Hand it off as a new job instead.`);
      }
      if (running().length >= MAX_RUNNING) throw new Error(`${MAX_RUNNING} jobs are already running. Wait for one to finish, or stop one.`);
      runTurn(job, message, ctx, true);
      return `Passed it on to ${label} (job #${job.id}, same session). He'll be told when it's done.`;
    },
  },
  {
    name: 'jobs',
    category: 'Second brain',
    risk: 'read',
    description: 'Status of the recent second-brain jobs (running, done, failed, stopped) with what each is doing now or its report. '
      + 'Give job_id for one job\'s full report.',
    input_schema: { type: 'object', properties: { job_id: { type: 'number' } } },
    summary: (a) => (a && a.job_id ? `Check job #${a.job_id}` : 'Check second-brain jobs'),
    async run(a) {
      ensureInit();
      if (a && a.job_id) return describeJob(findJob(a.job_id), true);
      if (!jobs.size) return 'No second-brain jobs yet.';
      return [...jobs.values()].slice(-6).reverse().map((j) => describeJob(j, false)).join('\n');
    },
  },
  {
    name: 'stop_job',
    category: 'Second brain',
    description: 'Stop a running second-brain job (what it already changed stays changed).',
    input_schema: { type: 'object', properties: { job_id: { type: 'number' } }, required: ['job_id'] },
    summary: (a) => `Stop job #${a.job_id}`,
    async run(a) {
      ensureInit();
      const job = findJob(a.job_id);
      if (job.status !== 'running' || !job.child) return `Job #${job.id} isn't running (it's ${job.status}).`;
      job.stopRequested = true;
      job.queue = [];
      killTree(job.child);
      return `Stopped job #${job.id}${job.last ? ` (it was at: ${job.last})` : ''}. Anything it already changed stays changed.`;
    },
  },
];

module.exports.defaults = defaults;
module.exports.init = init;
module.exports.detect = detect;
module.exports.jobs = jobs;
module.exports.list = list;
module.exports.stopAll = stopAll;
module.exports.conf = conf;
module.exports._test = { tuning, claudeStep, codexStep, geminiStep, commandLine: (...a) => commandLine(...a) };

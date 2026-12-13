// Local apps: MCP servers that run on this computer, like Autodesk Fusion's built-in one
// (http://127.0.0.1:27182/mcp) or a KiCad server started with `node .../dist/index.js`. Once the Notch server lives
// on a website it can't reach them, so Notch Desktop connects to them here and offers their tools as its own:
// fusion__fusion_mcp_execute, kicad__run_drc, ... (Settings: localApps).
//
// Big servers: KiCad has ~300 tools, and every tool Notch sees makes each answer slower and costlier (and Haiku
// picks worse). So for a server with more than MAX_DIRECT tools and no allow-list, only a short core set is shown
// directly (a hand-picked list for KiCad, nothing for unknown servers), plus two helpers: <app>__find_tools
// (search all its tools; returns their exact input schemas) and <app>__run_tool (call any of them by name).
// Pick tools in Settings (the `tools` allow-list) to show exactly those, and nothing else, instead.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { ToolListChangedNotificationSchema } = require('@modelcontextprotocol/sdk/types.js');
const crypto = require('crypto');
const sys = require('../sys');
const P = require('./paths');

const MAX_NAME = 52;   // the server adds "<device>__"; Haiku's limit is 64
const MAX_DIRECT = 40;
const VERSION = (() => { try { return require('../../package.json').version; } catch { return '0'; } })();
const tuning = { connectMs: 30000, pingMs: 45000, backoffMs: 2000, maxBackoffMs: 60000, slowBackoffMs: 300000 };

// Hand-picked for voice: look, check, export, save. Design edits are better done by the second brain (hand_off).
const CORE = {
  kicad: ['open_project', 'get_project_info', 'get_board_info', 'list_schematic_components', 'find_component',
    'get_component_list', 'run_drc', 'get_drc_violations', 'run_erc', 'export_gerbers', 'export_drill', 'export_bom',
    'export_pdf', 'export_schematic_pdf', 'export_3d', 'export_position_file', 'get_board_2d_view',
    'get_schematic_view', 'save_project', 'check_kicad_ui', 'launch_kicad_ui'],
};

const defaults = {
  localApps: [
    { name: 'Fusion', url: 'http://127.0.0.1:27182/mcp', enabled: false, tools: [] },
    { name: 'KiCad', command: 'node', args: ['~/mcp-servers/KiCAD-MCP-Server/dist/index.js'], enabled: false, tools: [] },
  ],
};

let app = null;
let timer = null;
let sig = '';
let lastAnnounced = '';
const conns = new Map();       // entry name -> Conn
const closing = new Set();     // close() promises still running
const pids = new Set();        // stdio servers we started

// Last resort: never leave a stdio server running after the app is gone (even if stop() wasn't awaited)
process.on('exit', () => {
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
});

const log = (...a) => console.log('[localapps]', ...a);

function keyOf(name) {
  return String(name || 'app').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'app';
}

function safeName(s) {
  const clean = String(s).replace(/[^a-zA-Z0-9_-]/g, '_');
  if (clean.length <= MAX_NAME) return clean;
  const h = crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 6);
  return `${clean.slice(0, MAX_NAME - 7)}_${h}`;
}

function expandArg(a) {
  const s = String(a);
  return /^~([\\/]|$)/.test(s) ? P.expand(s) : s;
}

function coreFor(entry) {
  const hay = `${entry.name} ${entry.command || ''} ${(entry.args || []).join(' ')}`;
  for (const [k, list] of Object.entries(CORE)) if (new RegExp(k, 'i').test(hay)) return list;
  return [];
}

function friendly(entry, err) {
  const code = err && (err.code || (err.cause && err.cause.code));
  const msg = (err && err.message) || String(err);
  const fusion = /fusion/i.test(entry.name) || /:27182/.test(entry.url || '');
  if (entry.url) {
    if (code === 'ECONNREFUSED') {
      return fusion ? 'Fusion isn\'t running, or its MCP server is off (in Fusion: Preferences > General > API > Fusion MCP Server).'
        : `Nothing is answering at ${entry.url}.`;
    }
    if (/ECONNRESET|socket hang up|other side closed|UND_ERR_SOCKET|fetch failed/i.test(`${code} ${msg} ${err && err.cause && err.cause.message}`)) {
      return fusion ? 'Fusion\'s MCP server dropped the connection. In Fusion, switch Preferences > General > API > Fusion MCP Server off and on.'
        : `${entry.url} dropped the connection (${code || msg}).`;
    }
  } else if (code === 'ENOENT') {
    return `Couldn't start "${entry.command}": program not found.`;
  }
  return msg.slice(0, 300);
}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what)), ms); })])
    .finally(() => clearTimeout(t));
}

// Shrink big screenshots (Fusion can send 4K PNGs) before they go to the server
async function image(data, mime) {
  try {
    const sharp = require('sharp');
    const buf = Buffer.from(data, 'base64');
    const meta = await sharp(buf).metadata();
    if (buf.length < 400000 && (meta.width || 0) <= 1568 && (meta.height || 0) <= 1568 && /png|jpe?g|gif|webp/.test(mime || '')) {
      return { media_type: mime, data };
    }
    const out = await sharp(buf).resize({ width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
    return { media_type: 'image/jpeg', data: out.toString('base64') };
  } catch {
    return { media_type: mime || 'image/png', data };
  }
}

async function formatResult(r, appName) {
  const texts = [];
  const images = [];
  for (const c of (r && r.content) || []) {
    if (c.type === 'text') {
      const t = String(c.text || '');
      // Fusion's screenshot answer is text: {"type":"image","mimeType":"image/png","base64Data":"..."}
      if (t.length > 200 && t.startsWith('{') && t.includes('base64Data')) {
        try {
          const o = JSON.parse(t);
          if (o.base64Data) { images.push(await image(o.base64Data, o.mimeType || 'image/png')); continue; }
        } catch { /* plain text */ }
      }
      texts.push(t);
    } else if (c.type === 'image' && c.data) {
      images.push(await image(c.data, c.mimeType));
    } else if (c.type === 'resource' && c.resource) {
      if (c.resource.text) texts.push(c.resource.text);
      else if (c.resource.blob && /^image\//.test(c.resource.mimeType || '')) images.push(await image(c.resource.blob, c.resource.mimeType));
      else texts.push(`[file: ${c.resource.uri}]`);
    } else if (c.type === 'resource_link') {
      texts.push(`[${c.name || 'link'}: ${c.uri}]`);
    } else if (c.type === 'audio') {
      texts.push('[audio clip]');
    }
  }
  if (!texts.length && r && r.structuredContent) texts.push(JSON.stringify(r.structuredContent));
  let text = texts.join('\n').trim();
  if (text.length > 60000) text = `${text.slice(0, 60000)}\n…(cut, ${text.length} characters in all)`;
  if (r && r.isError) throw new Error(text || `${appName} reported an error.`);
  if (images.length) return { text: text || `(${images.length} image${images.length === 1 ? '' : 's'})`, images };
  return text || 'Done (no output).';
}

function brief(args) {
  try {
    const o = {};
    for (const [k, v] of Object.entries(args || {})) {
      if (typeof v === 'string') o[k] = v.length > 40 ? `${v.slice(0, 37)}…` : v;
      else if (v && typeof v === 'object') o[k] = Array.isArray(v) ? `[${v.length}]` : (v.featureType || v.operation || '{…}');
      else o[k] = v;
    }
    const s = JSON.stringify(o);
    return s === '{}' ? '' : ` ${s.slice(0, 140)}`;
  } catch { return ''; }
}

function schemaOf(t) {
  const s = t && t.inputSchema && typeof t.inputSchema === 'object' ? { ...t.inputSchema } : {};
  delete s.$schema;
  if (s.type !== 'object') s.type = 'object';
  if (!s.properties) s.properties = {};
  return s;
}

class Conn {
  constructor(entry) {
    this.entry = entry;
    this.key = keyOf(entry.name);
    this.sig = connSig(entry);
    this.client = null;
    this.transport = null;
    this.all = [];
    this.state = 'connecting';
    this.error = '';
    this.attempt = 0;
    this.retry = null;
    this.ping = null;
    this.closed = false;
    this.stderr = '';
  }

  async connect() {
    if (this.closed) return;
    const e = this.entry;
    this.state = 'connecting';
    const client = new Client({ name: 'notch-desktop', version: VERSION }, { capabilities: {} });
    let transport;
    try {
      if (e.url) {
        transport = new StreamableHTTPClientTransport(new URL(e.url));
      } else {
        let command = e.command;
        const env = { ...process.env, ...(e.env || {}) };
        // no `node` on PATH (nvm, or an app opened from Finder): Electron can run Node scripts itself
        if (command === 'node' && !sys.which('node')) { command = process.execPath; env.ELECTRON_RUN_AS_NODE = '1'; }
        transport = new StdioClientTransport({
          command: expandArg(command), args: (e.args || []).map(expandArg), env,
          cwd: e.cwd ? P.expand(e.cwd) : undefined, stderr: 'pipe',
        });
        if (transport.stderr) transport.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-3000); });
      }
      client.onerror = (err) => { this.lastError = (err && err.message) || String(err); };
      client.onclose = () => {
        if (this.client !== client || this.closed) return;
        this.client = null;
        this.drop(this.error || (this.stderr ? `Stopped: ${this.stderr.trim().split('\n').slice(-2).join(' ')}` : 'Disconnected.'));
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => { this.refresh().catch(() => {}); });
      await withTimeout(client.connect(transport), tuning.connectMs, `${e.name} didn't answer within ${Math.round(tuning.connectMs / 1000)} s.`);
      if (this.closed) { await client.close().catch(() => {}); return; }
      this.client = client;
      this.transport = transport;
      if (transport.pid) { this.pid = transport.pid; pids.add(transport.pid); }
      await this.refresh(true);
      this.state = 'connected';
      this.error = '';
      this.attempt = 0;
      log(`${e.name}: connected, ${this.all.length} tools`);
      if (e.url) this.startPing();
      changed();
    } catch (err) {
      if (this.client === client) this.client = null;      // before close(), so onclose doesn't schedule a second retry
      try { await client.close(); } catch { /* ignore */ }
      if (this.closed) return;
      const why = friendly(e, err) + (this.stderr && !e.url ? ` (${this.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 200)})` : '');
      this.drop(why);
    }
  }

  async refresh(quiet) {
    if (!this.client) return;
    const out = [];
    let cursor;
    do {
      const r = await this.client.listTools(cursor ? { cursor } : {});
      out.push(...(r.tools || []));
      cursor = r.nextCursor;
    } while (cursor && out.length < 3000);
    this.all = out;
    if (!quiet) changed();
  }

  startPing() {
    clearInterval(this.ping);
    this.ping = setInterval(async () => {
      if (!this.client || this.closed) return;
      try {
        await this.client.ping({ timeout: 10000 });
      } catch (err) {
        if (err && (err.code === -32601 || /method not found/i.test(err.message || ''))) return;   // no ping support, but it answered
        log(`${this.entry.name}: ping failed (${err && err.message})`);
        const c = this.client;
        this.client = null;
        c.close().catch(() => {});
        this.drop(friendly(this.entry, err));
      }
    }, tuning.pingMs);
    if (this.ping.unref) this.ping.unref();
  }

  drop(why) {
    clearInterval(this.ping);
    this.ping = null;
    if (this.pid) {                     // it exited (or we gave up on it): forget the pid so exit never signals a reused one
      try { process.kill(this.pid, 'SIGTERM'); } catch { /* gone */ }
      pids.delete(this.pid);
      this.pid = null;
    }
    const had = this.all.length && this.state === 'connected';
    this.state = 'error';
    this.error = why;
    this.all = [];
    if (had) changed();
    if (this.closed) return;
    const delay = this.attempt >= 8 ? tuning.slowBackoffMs : Math.min(tuning.maxBackoffMs, tuning.backoffMs * 2 ** this.attempt);
    this.attempt++;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), delay);
    if (this.retry.unref) this.retry.unref();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.ping);
    const c = this.client;
    const pid = this.pid;
    this.client = null;
    this.all = [];
    this.state = 'off';
    const done = (async () => {
      if (c) await Promise.race([c.close().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
      if (pid) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
        pids.delete(pid);
      }
    })();
    closing.add(done);
    done.finally(() => closing.delete(done));
    return done;
  }

  reconnectNow() {
    if (this.closed || this.state === 'connected' || this.state === 'connecting') return;
    clearTimeout(this.retry);
    this.attempt = 0;
    this.connect();
  }

  async call(name, args) {
    const e = this.entry;
    if (!this.client || this.state !== 'connected') {
      this.reconnectNow();
      throw new Error(`${e.name} isn't connected right now${this.error ? `: ${this.error}` : '.'}`);
    }
    const ms = (Number(e.timeout) || 120) * 1000;
    let r;
    try {
      r = await this.client.callTool({ name, arguments: args || {} }, undefined, { timeout: ms });
    } catch (err) {
      const code = err && (err.code || (err.cause && err.cause.code));
      if (/ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|socket|closed/i.test(`${code} ${err && err.message}`)) {
        const c = this.client;
        this.client = null;
        if (c) c.close().catch(() => {});
        this.drop(friendly(e, err));
      }
      throw new Error(`${e.name}: ${friendly(e, err)}`);
    }
    return formatResult(r, e.name);
  }

  // The tool objects Notch sees for this app, and a note for the Settings page
  exposed() {
    const e = this.entry;
    const allow = (e.tools || []).map(String).filter(Boolean);
    let list;
    let meta = false;
    let note = '';
    if (allow.length) {
      list = this.all.filter((t) => allow.includes(t.name));
      const missing = allow.filter((n) => !this.all.some((t) => t.name === n));
      if (missing.length && this.all.length) note = `Not offered by ${e.name}: ${missing.slice(0, 8).join(', ')}.`;
    } else if (this.all.length <= MAX_DIRECT) {
      list = this.all;
    } else {
      const core = coreFor(e);
      list = this.all.filter((t) => core.includes(t.name));
      meta = true;
      note = `${e.name} has ${this.all.length} tools; Notch sees ${list.length} common ones plus a search for the rest. `
        + 'Pick the ones you use in Settings to show them directly.';
    }
    const used = new Set();
    const objs = list.map((t) => this.toolObject(t, used));
    if (meta) objs.push(...this.metaTools(used));
    return { objs, note, total: this.all.length };
  }

  toolObject(t, used) {
    const e = this.entry;
    let name = safeName(`${this.key}__${t.name}`);
    for (let i = 2; used.has(name); i++) name = safeName(`${this.key}__${t.name}_${i}`);
    used.add(name);
    const ann = t.annotations || {};
    const desc = String(t.description || t.title || t.name).trim();
    return {
      name,
      category: e.name,
      description: `${e.name} (app on this computer): ${desc.length > 4000 ? `${desc.slice(0, 4000)}…` : desc}`,
      input_schema: schemaOf(t),
      ...(ann.readOnlyHint ? { risk: 'read' } : {}),
      timeout: Number(e.timeout) || 120,
      summary: (a) => `${e.name}: ${t.title || t.name}${brief(a)}`,
      run: (a) => this.call(t.name, a),
      app: e.name,
      mcpTool: t.name,
    };
  }

  metaTools(used) {
    const e = this.entry;
    const pickName = (n) => { let x = safeName(`${this.key}__${n}`); if (used.has(x)) x = safeName(`${this.key}__notch_${n}`); used.add(x); return x; };
    const findName = pickName('find_tools');
    const runName = pickName('run_tool');
    return [
      {
        name: findName,
        category: e.name,
        risk: 'read',
        description: `${e.name} (app on this computer) has ${this.all.length} tools; only a few are listed directly. Search all of `
          + `them by words (e.g. "gerber", "move footprint", "net class"). Returns matching tool names with their exact input `
          + `schemas; then call one with ${runName}.`,
        input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
        summary: (a) => `${e.name}: find tools "${a.query || ''}"`,
        run: async (a) => {
          const words = String(a.query || '').toLowerCase().split(/[\s,_-]+/).filter(Boolean);
          const scored = this.all.map((t) => {
            const name = t.name.toLowerCase();
            const hay = `${name.replace(/_/g, ' ')} ${String(t.description || '').toLowerCase()}`;
            const s = words.reduce((n, w) => n + (name.includes(w) ? 3 : 0) + (hay.includes(w) ? 1 : 0), 0);
            return { t, s };
          }).filter((x) => x.s > 0).sort((x, y) => y.s - x.s);
          const limit = Math.min(Number(a.limit) || 8, 20);
          if (!scored.length) return `No ${e.name} tool matches "${a.query}". Some of its tools: ${this.all.slice(0, 40).map((t) => t.name).join(', ')}`;
          return scored.slice(0, limit).map(({ t }) => `${t.name}: ${String(t.description || '').replace(/\s+/g, ' ').slice(0, 400)}\n  input: ${JSON.stringify(schemaOf(t))}`).join('\n\n');
        },
      },
      {
        name: runName,
        category: e.name,
        description: `Run any ${e.name} tool by its exact name with arguments that follow its input schema (get both from ${findName}).`,
        input_schema: {
          type: 'object',
          properties: { tool: { type: 'string' }, arguments: { type: 'object' } },
          required: ['tool'],
        },
        timeout: Number(e.timeout) || 120,
        summary: (a) => `${e.name}: ${a.tool}${brief(a.arguments)}`,
        run: async (a) => {
          const t = this.all.find((x) => x.name === a.tool);
          if (!t) throw new Error(`${e.name} has no tool "${a.tool}". Use ${findName} to look it up.`);
          return this.call(t.name, a.arguments || {});
        },
      },
    ];
  }
}

// what needs a new connection when it changes (the allow-list, timeout and description don't)
function connSig(e) {
  return JSON.stringify([e.url || '', e.command || '', e.args || [], e.env || {}, e.cwd || '']);
}

function entries(s) {
  return ((s && s.localApps) || []).filter((e) => e && e.name && (e.url || e.command));
}

function changed() {
  const names = tools().map((t) => `${t.name}:${t.description.length}`).join(',');
  if (names === lastAnnounced) return;
  lastAnnounced = names;
  if (app && typeof app.toolsChanged === 'function') {
    try { app.toolsChanged(); } catch { /* ignore */ }
  }
}

// Connect / disconnect to match the settings (also runs every few seconds)
function sync() {
  if (!app) return;
  const list = entries(app.settings() || {}).filter((e) => e.enabled);
  const next = JSON.stringify(list);
  if (next === sig) return;
  sig = next;
  const want = new Map(list.map((e) => [e.name, e]));
  for (const [name, c] of conns) {
    const e = want.get(name);
    if (!e || connSig(e) !== c.sig) { c.close(); conns.delete(name); } else c.entry = e;   // allow-list edits: no reconnect
  }
  for (const [name, e] of want) {
    if (conns.has(name)) continue;
    const c = new Conn(e);
    conns.set(name, c);
    c.connect();
  }
  changed();
}

// ---------- public ----------

function init(a) {
  app = a;
  sync();
  clearInterval(timer);
  timer = setInterval(sync, 4000);
  if (timer.unref) timer.unref();
}

function settingsChanged() { sync(); }

// The current extra tools (only connected apps)
function tools() {
  const out = [];
  const taken = new Set();
  for (const c of conns.values()) {
    if (c.state !== 'connected') continue;
    for (const t of c.exposed().objs) {
      if (taken.has(t.name)) continue;      // two apps with the same key: the first one wins
      taken.add(t.name);
      out.push(t);
    }
  }
  return out;
}

// For the Settings page: [{name, enabled, connected, state, error, toolCount, totalTools, note}]
function status() {
  const s = app ? (app.settings() || {}) : {};
  return entries(s).map((e) => {
    const c = conns.get(e.name);
    if (!c || !e.enabled) return { name: e.name, enabled: !!e.enabled, connected: false, state: 'off', error: '', toolCount: 0, totalTools: 0, note: '' };
    const x = c.state === 'connected' ? c.exposed() : { objs: [], note: '', total: 0 };
    return {
      name: e.name, enabled: true, connected: c.state === 'connected', state: c.state, error: c.error,
      toolCount: x.objs.length, totalTools: x.total, note: x.note,
    };
  });
}

// Every tool an app offers (connected apps only), for picking the allow-list: [{name, description}]
function allTools(name) {
  const c = conns.get(name);
  return c ? c.all.map((t) => ({ name: t.name, description: String(t.description || '').slice(0, 300) })) : [];
}

function reconnect(name) {
  for (const c of conns.values()) if (!name || c.entry.name === name) c.reconnectNow();
}

// Call (and await, ~2 s at most) when the app quits: stdio servers are child processes
async function stop() {
  clearInterval(timer);
  timer = null;
  const all = [...conns.values()];
  conns.clear();
  sig = '';
  all.forEach((c) => c.close());
  await Promise.all([...closing]);
}

module.exports = [];
module.exports.defaults = defaults;
module.exports.init = init;
module.exports.tools = tools;
module.exports.status = status;
module.exports.allTools = allTools;
module.exports.reconnect = reconnect;
module.exports.settingsChanged = settingsChanged;
module.exports.stop = stop;
module.exports._test = { tuning, conns, safeName, keyOf, formatResult };

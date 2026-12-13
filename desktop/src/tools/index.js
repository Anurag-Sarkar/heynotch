// Every tool Notch can use on this computer, and the rules around calling them:
//   Allow   - runs straight away
//   Ask     - Notch Desktop asks first (a card in the app + a notification); no answer in a minute = no
//   Off     - Notch doesn't even see the tool
//
// A tool module exports an array of tools, and optionally:
//   defaults   settings defaults it needs          init(app)   background work, called once at start
//   tools()    tools that change while running (local apps); it calls app.toolsChanged() when they do
// run(args, ctx) returns text, or {text, images: [{media_type, data}], files: [paths it made]}: images are for
// Notch to look at, files show up in the notch pill's "done" card (drag them out, show in Finder).
const MODULES = ['screen', 'apps', 'files', 'convert', 'read', 'text', 'desk', 'imageai', 'brain', 'watch',
  'localapps', 'fusion', 'routines', 'meeting', 'whatsapp'];

const loaded = {};
for (const name of MODULES) {
  if (name === 'claude' && loaded.brain) continue;          // brain.js (second brain) replaces claude.js
  try {
    loaded[name] = require(`./${name}`);
  } catch (e) {
    if (!(e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(`/${name}`))) console.error(`tools/${name}:`, e);
  }
}

const APPROVAL_SECONDS = 60;
const onThisSystem = (t) => !t.platforms || t.platforms.includes(process.platform);
const STATIC = Object.values(loaded).flatMap((m) => (Array.isArray(m) ? m : [])).filter(onThisSystem);

function all() {
  const dynamic = Object.values(loaded).flatMap((m) => {
    if (typeof m.tools !== 'function') return [];
    try { return m.tools() || []; } catch { return []; }
  });
  return [...STATIC, ...dynamic.filter(onThisSystem)];
}

function defaults() {
  return Object.assign({}, ...Object.values(loaded).map((m) => m.defaults || {}));
}

function initAll(app) {
  for (const [name, m] of Object.entries(loaded)) {
    if (typeof m.init !== 'function' || name === 'claude' || name === 'brain') continue;   // brain/claude: initJobs
    try { m.init(app); } catch (e) { console.error(`tools/${name} init:`, e); }
  }
}

function policy(tool, settings) {
  const set = (settings.tools || {})[tool.name];
  if (set === 'allow' || set === 'ask' || set === 'off') return set;
  return tool.risk === 'ask' ? 'ask' : 'allow';
}

// What the Notch server (and so Haiku) gets to see
function definitions(settings) {
  if (settings.paused) return [];
  return all().filter((t) => policy(t, settings) !== 'off').map((t) => ({
    name: t.name,
    description: t.describe ? t.describe(settings) : t.description,
    input_schema: t.input_schema,
    timeout: (t.timeout || 60) + (policy(t, settings) === 'ask' ? APPROVAL_SECONDS : 0),
  }));
}

// For the "What Notch can do" page
function catalog(settings) {
  return all().map((t) => ({
    name: t.name, category: t.category || 'Other', description: t.describe ? t.describe(settings) : t.description,
    policy: policy(t, settings), defaultPolicy: t.risk === 'ask' ? 'ask' : 'allow',
  }));
}

function describe(name, args) {
  const t = all().find((x) => x.name === name);
  return t ? summarize(t, args || {}) : name.replace(/_/g, ' ');
}

function summarize(t, args) {
  try { return t.summary ? t.summary(args) : t.name.replace(/_/g, ' '); } catch { return t.name; }
}

async function call(name, args, ctx) {
  const t = all().find((x) => x.name === name);
  if (!t) return { ok: false, output: `There is no ${name} tool on this computer.` };
  if (ctx.settings.paused) return { ok: false, output: 'Notch Desktop is paused on the computer; he can resume it from the menu bar.' };
  const pol = policy(t, ctx.settings);
  if (pol === 'off') return { ok: false, output: `${name} is switched off in Notch Desktop.` };
  args = args && typeof args === 'object' ? args : {};
  const entry = ctx.log.start({ tool: name, summary: summarize(t, args), args });
  if (pol === 'ask' && (!t.askWhen || t.askWhen(args))) {
    entry.update({ status: 'waiting' });
    const yes = await ctx.approve({ tool: name, summary: summarize(t, args), seconds: APPROVAL_SECONDS });
    if (!yes) {
      entry.update({ status: 'declined', result: 'Not allowed' });
      return { ok: false, output: 'He did not allow this on the computer (declined or no answer within a minute). Nothing was done.' };
    }
    entry.update({ status: 'running' });
  }
  try {
    const out = await t.run(args, ctx);
    const rich = out && typeof out === 'object' && !Array.isArray(out);
    const text = String(rich ? out.text ?? '' : out ?? '');
    const images = rich && Array.isArray(out.images) ? out.images.filter((i) => i && i.data) : [];
    const files = rich && Array.isArray(out.files) ? out.files.filter((f) => typeof f === 'string') : [];
    entry.update({ status: 'ok', result: text + (images.length ? ` (+${images.length} image${images.length > 1 ? 's' : ''})` : '') });
    return { ok: true, output: text, images, files, summary: summarize(t, args) };
  } catch (e) {
    const msg = (e && e.message) || String(e);
    entry.update({ status: 'error', result: msg });
    return { ok: false, output: msg, summary: summarize(t, args) };
  }
}

module.exports = { all, definitions, catalog, call, policy, defaults, initAll, describe, loaded, APPROVAL_SECONDS };

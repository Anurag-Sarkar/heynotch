// Routines: his own named workflows ("Start work" = open Fusion, Gmail and Downloads), set up in the app.
// Each step is one line "kind: value":
//   app: Autodesk Fusion        url: mail.google.com        open: ~/Documents/Notes.md
//   folder: ~/Downloads         shortcut: Focus Work        quit: Spotify
//   volume: 30                  wait: 2
const apps = require('./apps');
const sys = require('../sys');

const byName = (n) => apps.find((t) => t.name === n);
const KINDS = ['app', 'url', 'open', 'folder', 'file', 'shortcut', 'quit', 'volume', 'wait'];

function parse(text) {
  return String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const m = /^([a-z]+)\s*:\s*(.+)$/i.exec(l);
    if (!m || !KINDS.includes(m[1].toLowerCase())) return { kind: 'bad', value: l };
    return { kind: m[1].toLowerCase(), value: m[2].trim() };
  });
}

function find(name, routines) {
  const q = String(name || '').toLowerCase().trim();
  return routines.find((r) => r.name.toLowerCase() === q)
    || routines.find((r) => r.name.toLowerCase().includes(q) || q.includes(r.name.toLowerCase()));
}

async function runRoutine(routine, ctx) {
  const lines = [];
  for (const step of parse(routine.steps)) {
    try {
      let out;
      if (step.kind === 'app') out = await byName('open_app').run({ name: step.value }, ctx);
      else if (['url', 'open', 'folder', 'file'].includes(step.kind)) out = await byName('open').run({ target: step.value }, ctx);
      else if (step.kind === 'shortcut') out = await byName('run_shortcut').run({ name: step.value }, ctx);
      else if (step.kind === 'quit') out = await byName('quit_app').run({ name: step.value }, ctx);
      else if (step.kind === 'volume') out = await byName('system_control').run({ action: 'set_volume', level: Number(step.value) }, ctx);
      else if (step.kind === 'wait') { await sys.sleep(Math.min(30, Number(step.value) || 1) * 1000); continue; }
      else out = `skipped "${step.value}" (not a known step)`;
      lines.push(out);
    } catch (e) {
      lines.push(`${step.kind} ${step.value}: ${e.message}`);
    }
  }
  return `Ran "${routine.name}": ${lines.join(' ')}`;
}

module.exports = [
  {
    name: 'run_routine',
    category: 'Routines',
    description: 'Run one of his routines (his own saved workflows on this computer).',
    describe(settings) {
      const names = (settings.routines || []).map((r) => r.name).filter(Boolean);
      return `Run one of his routines (saved workflows on this computer). His routines: ${names.length ? names.join(', ') : 'none yet'}.`;
    },
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    timeout: 180,
    summary: (a) => `Run routine "${a.name}"`,
    async run(a, ctx) {
      const r = find(a.name, ctx.settings.routines || []);
      if (!r) return `No routine called "${a.name}". He has: ${(ctx.settings.routines || []).map((x) => x.name).join(', ') || 'none'}.`;
      return runRoutine(r, ctx);
    },
  },
];

module.exports.runRoutine = runRoutine;
module.exports.parse = parse;

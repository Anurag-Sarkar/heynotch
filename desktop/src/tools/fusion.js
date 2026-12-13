// Fusion -> printer: export the open Autodesk Fusion design (or one component / body of it) as STL, 3MF or STEP
// through Fusion's own MCP server (a Python script run inside Fusion), and open a model in Bambu Studio (or another
// slicer) so he can slice and print it.
//
// He keeps many Fusion documents open and switches tabs, so the script never trusts app.activeDocument blindly:
// a named document is looked up in app.documents, and the reply always says which document was exported.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const sys = require('../sys');
const P = require('./paths');

const FUSION_MCP = 'http://127.0.0.1:27182/mcp';
const FORMATS = { stl: 'stl', '3mf': '3mf', step: 'step', stp: 'step' };
const MODEL_EXT = ['stl', '3mf', 'obj', 'step', 'stp', 'amf', 'ply', 'gcode', 'oltp'];
const VERSION = (() => { try { return require('../../package.json').version; } catch { return '0'; } })();
const tuning = { launch: null };          // tests replace the slicer launcher

const defaults = { fusionExport: { folder: '~/Desktop/Notch Exports', slicer: '' } };   // slicer '' = find one

function conf(settings) {
  return { ...defaults.fusionExport, ...((settings && settings.fusionExport) || {}) };
}

function fusionUrl(settings) {
  const e = ((settings && settings.localApps) || []).find((x) => x && x.url && /fusion/i.test(x.name || ''));
  return (e && e.url) || FUSION_MCP;
}

// ---------- the script that runs inside Fusion ----------

const SCRIPT = String.raw`import adsk.core, adsk.fusion, json, os, re

ARGS = json.loads(__ARGS__)


def _items(coll):
    return [coll.item(i) for i in range(coll.count)]


def _norm(s):
    return re.sub(r'\s+', ' ', str(s or '')).strip().lower()


def _nover(s):
    return re.sub(r'\s+v\d+$', '', s)


def _pick(cands, want):
    # cands: [(name, payload)], tried in order: exact, without " v12" / ":1", then "contains"
    w = _norm(want)
    stages = (lambda n: n == w,
              lambda n: _nover(re.sub(r':\d+$', '', n)) == _nover(w),
              lambda n: w in n)
    for test in stages:
        hits = [p for n, p in cands if test(_norm(n))]
        if hits:
            return hits[0], len(hits)
    return None, 0


def _design(doc):
    try:
        prod = doc.products.itemByProductType('DesignProductType')
    except Exception:
        prod = None
    return adsk.fusion.Design.cast(prod) if prod else None


def _find_doc(app):
    designs = [(d.name, d) for d in _items(app.documents) if _design(d)]
    if ARGS.get('document'):
        doc, n = _pick(designs, ARGS['document'])
        if not doc:
            raise Exception('No open Fusion document matches "%s". Open designs: %s'
                            % (ARGS['document'], ', '.join(n for n, _ in designs) or 'none'))
        return doc, 'named'
    active = app.activeDocument
    if active and _design(active):
        return active, 'active'
    if len(designs) == 1:
        return designs[0][1], 'only'
    raise Exception('No design is in front in Fusion. Say which document to export. Open designs: %s'
                    % (', '.join(n for n, _ in designs) or 'none'))


def _find_target(design, want):
    root = design.rootComponent
    cands = []
    for c in _items(design.allComponents):
        cands.append((c.name, ('component', c)))
    for c in _items(design.allComponents):
        for b in _items(c.bRepBodies):
            cands.append((b.name, ('body', b)))
        try:
            for m in _items(c.meshBodies):
                cands.append((m.name, ('mesh', m)))
        except Exception:
            pass
    for o in _items(root.allOccurrences):
        cands.append((o.name, ('occurrence', o)))
    hit, n = _pick(cands, want)
    if not hit:
        names = []
        for name, (kind, _) in cands:
            if kind != 'occurrence' and name not in names:
                names.append(name)
        raise Exception('Nothing called "%s" in this design. Components and bodies: %s'
                        % (want, ', '.join(names[:30]) + (' ...' if len(names) > 30 else '')))
    kind, obj = hit
    if kind == 'occurrence':
        return 'component', obj, obj.component, obj.component.name, n
    if kind == 'component':
        if obj == root:
            return 'design', root, root, obj.name, n
        occs = root.allOccurrencesByComponent(obj)
        if occs.count == 0:
            raise Exception('Component "%s" is not placed anywhere in the design.' % obj.name)
        return 'component', occs.item(0), obj, obj.name, n
    return kind, obj, obj.parentComponent, obj.name, n


def _unique(folder, stem, ext):
    stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', '-', stem).strip(' .')[:80] or 'Fusion export'
    p = os.path.join(folder, stem + '.' + ext)
    i = 2
    while os.path.exists(p):
        p = os.path.join(folder, '%s (%d).%s' % (stem, i, ext))
        i += 1
    return p


def _mesh_options(o):
    try:
        o.meshRefinement = adsk.fusion.MeshRefinementSettings.MeshRefinementHigh
    except Exception:
        pass
    try:
        o.sendToPrintUtility = False
    except Exception:
        pass


def _export(design, geom, comp, fmt, path):
    em = design.exportManager
    if fmt == 'stl':
        o = em.createSTLExportOptions(geom, path)
        o.isBinaryFormat = True
        _mesh_options(o)
    elif fmt == '3mf':
        o = em.createC3MFExportOptions(geom, path)
        _mesh_options(o)
    else:
        o = em.createSTEPExportOptions(path, comp)
    if em.execute(o) is False:
        raise Exception('Fusion said the %s export failed.' % fmt.upper())


def run(_context):
    app = adsk.core.Application.get()
    fmt = ARGS['format']
    doc, how = _find_doc(app)
    design = _design(doc)
    note = ''
    if ARGS.get('target'):
        kind, geom, comp, tname, n = _find_target(design, ARGS['target'])
        if n > 1:
            note = '%d things matched "%s"; exported the first one.' % (n, ARGS['target'])
    else:
        kind, geom, comp, tname = 'design', design.rootComponent, design.rootComponent, ''
    if fmt == 'step' and kind in ('body', 'mesh'):
        if kind == 'mesh':
            raise Exception('"%s" is a mesh body; STEP needs solid bodies. Export it as STL or 3MF instead.' % tname)
        note = (note + ' ' if note else '') + 'STEP exports whole components, so this is the component "%s" that holds the body.' % comp.name
    stem = tname if tname else re.sub(r'\s+v\d+$', '', doc.name)
    path = _unique(ARGS['folder'], stem, 'step' if fmt == 'step' else fmt)
    prev = app.activeDocument
    switched = False
    try:
        _export(design, geom, comp, fmt, path)
    except Exception:
        if prev is not None and prev == doc:
            raise
        # some exports need the document in front: bring it forward, export, then put his tab back
        doc.activate()
        adsk.doEvents()
        if app.activeDocument != doc:
            raise Exception('Could not bring "%s" to the front to export it.' % doc.name)
        switched = True
        try:
            _export(design, geom, comp, fmt, path)
        finally:
            if prev is not None:
                prev.activate()
                adsk.doEvents()
    size = os.path.getsize(path) if os.path.exists(path) else 0
    print('NOTCH_RESULT ' + json.dumps({'path': path, 'document': doc.name, 'how': how, 'target': tname,
                                        'kind': kind, 'format': fmt, 'size': size, 'switched': switched, 'note': note}))
`;

function buildExportScript({ document, target, format, folder }) {
  const args = { document: document || null, target: target || null, format, folder };
  return SCRIPT.replace('__ARGS__', JSON.stringify(JSON.stringify(args)));
}

// ---------- talking to Fusion's MCP server ----------

function friendly(err, url) {
  const code = err && (err.code || (err.cause && err.cause.code));
  const msg = (err && err.message) || String(err);
  if (code === 'ECONNREFUSED') {
    return 'Fusion isn\'t running, or its MCP server is off (in Fusion: Preferences > General > API > Fusion MCP Server).';
  }
  if (/ECONNRESET|socket hang up|other side closed|UND_ERR_SOCKET|fetch failed/i.test(`${code} ${msg} ${err && err.cause && err.cause.message}`)) {
    return 'Fusion\'s MCP server dropped the connection. In Fusion, switch Preferences > General > API > Fusion MCP Server off and on, then try again.';
  }
  return `Fusion (${url}): ${msg.slice(0, 400)}`;
}

async function callFusion(url, toolArgs, timeoutMs) {
  const client = new Client({ name: 'notch-desktop', version: VERSION }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(url));
  let t;
  try {
    await Promise.race([client.connect(transport),
      new Promise((_, rej) => { t = setTimeout(() => rej(new Error('Fusion\'s MCP server didn\'t answer within 15 s.')), 15000); })]);
    clearTimeout(t);
    return await client.callTool({ name: 'fusion_mcp_execute', arguments: toolArgs }, undefined, { timeout: timeoutMs });
  } catch (e) {
    throw new Error(friendly(e, url));
  } finally {
    clearTimeout(t);
    client.close().catch(() => {});
  }
}

// All strings in a tool result (Fusion wraps printed output in text, sometimes as JSON)
function strings(r) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') {
      out.push(v);
      const s = v.trim();
      if ((s.startsWith('{') || s.startsWith('[')) && s.length < 2e6) { try { walk(JSON.parse(s)); } catch { /* text */ } }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const c of (r && r.content) || []) if (c.type === 'text') walk(c.text);
  if (r && r.error) walk(r.error);
  if (r && r.structuredContent) walk(r.structuredContent);
  return out;
}

function resultOf(r) {
  for (const s of strings(r)) {
    const m = /NOTCH_RESULT (\{.*\})/.exec(s);
    if (m) { try { return JSON.parse(m[1]); } catch { /* keep looking */ } }
  }
  return null;
}

function errorOf(r) {
  const all = strings(r).filter((s) => !s.trim().startsWith('{'));
  return (all.join('\n').trim() || 'Fusion reported an error.').slice(0, 800);
}

async function runScript(url, script, timeoutMs) {
  let r = await callFusion(url, { featureType: 'script', object: { script, readOnly: true } }, timeoutMs);
  // read-only lets it run while he is in the middle of a command; if the export (or switching tabs) isn't allowed
  // from a read-only script, run it again as a normal script
  if (r.isError && /read-only|readonly|cannot modify/i.test(errorOf(r))) {
    r = await callFusion(url, { featureType: 'script', object: { script } }, timeoutMs);
  }
  if (r.isError) {
    const msg = errorOf(r);
    if (/command dialog|command is (active|running)/i.test(msg)) {
      throw new Error('Fusion is in the middle of a command (a dialog is open). He needs to finish or cancel it first.');
    }
    throw new Error(msg.replace(/^Error:\s*/, ''));
  }
  return r;
}

// ---------- slicers ----------

const SLICERS = [
  { name: 'Bambu Studio', mac: ['BambuStudio', 'Bambu Studio'], win: [['Bambu Studio', 'bambu-studio.exe']] },
  { name: 'OrcaSlicer', mac: ['OrcaSlicer'], win: [['OrcaSlicer', 'orca-slicer.exe']] },
  { name: 'PrusaSlicer', mac: ['PrusaSlicer', 'Original Prusa Drivers/PrusaSlicer'], win: [['Prusa3D\\PrusaSlicer', 'prusa-slicer.exe']] },
  { name: 'UltiMaker Cura', mac: ['UltiMaker Cura', 'Ultimaker Cura'], win: [['UltiMaker Cura*', 'UltiMaker-Cura.exe'], ['Ultimaker Cura*', 'Cura.exe']] },
];

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function winRoots() {
  return [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean);
}

function winExe(dirPattern, exe) {
  for (const root of winRoots()) {
    if (dirPattern.endsWith('*')) {
      let names = [];
      try { names = fs.readdirSync(root); } catch { continue; }
      const prefix = dirPattern.slice(0, -1).toLowerCase();
      for (const n of names.filter((x) => x.toLowerCase().startsWith(prefix)).sort().reverse()) {
        const p = path.join(root, n, exe);
        if (fs.existsSync(p)) return p;
      }
    } else {
      const p = path.join(root, dirPattern, exe);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

async function winStartMenu(name) {
  const dirs = [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(process.env.APPDATA || '', 'Microsoft\\Windows\\Start Menu\\Programs')];
  const want = norm(name);
  const found = [];
  const walk = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth > 0) walk(full, depth - 1);
      else if (e.name.toLowerCase().endsWith('.lnk') && norm(e.name.slice(0, -4)).includes(want)) found.push(full);
    }
  };
  dirs.forEach((d) => walk(d, 3));
  for (const lnk of found) {
    const r = await sys.powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut(${sys.psq(lnk)}).TargetPath`).catch(() => null);
    const target = r && r.stdout && r.stdout.trim();
    if (target && /\.exe$/i.test(target) && fs.existsSync(target)) return target;
  }
  return null;
}

// -> {name, app (Mac .app path) | exe (Windows)} or null
async function findSlicer(wanted) {
  const w = String(wanted || '').trim();
  if (w && /\.(app|exe)$/i.test(w)) {
    const p = P.expand(w);
    if (fs.existsSync(p)) return sys.IS_MAC ? { name: path.basename(p).replace(/\.app$/i, ''), app: p } : { name: path.basename(p, '.exe'), exe: p };
  }
  const list = w ? SLICERS.filter((s) => norm(s.name).includes(norm(w)) || norm(w).includes(norm(s.name).slice(0, 5))) : SLICERS;
  const extra = w && !list.length ? [{ name: w, mac: [w], win: [] }] : [];
  for (const s of [...list, ...extra]) {
    if (sys.IS_MAC) {
      for (const dir of ['/Applications', path.join(sys.HOME, 'Applications')]) {
        for (const n of s.mac) {
          const p = path.join(dir, `${n}.app`);
          if (fs.existsSync(p)) return { name: s.name, app: p };
        }
      }
    } else if (sys.IS_WIN) {
      for (const [d, exe] of s.win) {
        const p = winExe(d, exe);
        if (p) return { name: s.name, exe: p };
      }
      const p = await winStartMenu(s.name);
      if (p) return { name: s.name, exe: p };
    }
  }
  return null;
}

async function launch(slicer, file) {
  if (tuning.launch) return tuning.launch(slicer, file);
  if (slicer.app) {
    await sys.check('open', ['-a', slicer.app, file]);
    return;
  }
  await new Promise((resolve, reject) => {
    const child = spawn(slicer.exe, [file], { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function openInSlicer(file, settings, wanted) {
  const slicer = await findSlicer(wanted || conf(settings).slicer);
  if (!slicer) {
    throw new Error(`Couldn't find ${wanted || conf(settings).slicer || 'Bambu Studio (or OrcaSlicer, PrusaSlicer, Cura)'} on this computer. `
      + 'He can set the slicer in Notch Desktop > Settings.');
  }
  await launch(slicer, file);
  return slicer.name;
}

// ---------- tools ----------

module.exports = [
  {
    name: 'export_from_fusion',
    category: 'Fusion & 3D printing',
    platforms: ['darwin', 'win32'],
    timeout: 300,
    description: 'Export the design open in Autodesk Fusion as STL or 3MF (for 3D printing) or STEP, either the whole design or one '
      + 'component or body by name. Give document when he names one (he often has many open); without it the design in front '
      + 'is used, and the reply says which document that was, so tell him. Saved in ~/Desktop/Notch Exports unless folder is '
      + 'given. open_in_slicer: true also opens the file in Bambu Studio so he can slice and print. For changing the design, '
      + 'use hand_off instead.',
    input_schema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['stl', '3mf', 'step'] },
        document: { type: 'string', description: 'Fusion document name, if he said one' },
        component_or_body: { type: 'string', description: 'Only this component or body (name as he said it)' },
        folder: { type: 'string', description: 'Where to save (default ~/Desktop/Notch Exports)' },
        open_in_slicer: { type: 'boolean', description: 'Open the exported file in the slicer (Bambu Studio)' },
      },
      required: ['format'],
    },
    summary: (a) => `Export ${a.component_or_body ? `"${a.component_or_body}"` : 'the design'}${a.document ? ` from ${a.document}` : ''} as ${String(a.format || '').toUpperCase()}${a.open_in_slicer ? ' and open in the slicer' : ''}`,
    async run(a, ctx) {
      const fmt = FORMATS[String(a.format || '').toLowerCase().replace(/^\./, '')];
      if (!fmt) throw new Error('format must be stl, 3mf or step.');
      const folder = P.allowed(a.folder || conf(ctx.settings).folder || '~/Desktop/Notch Exports', ctx.settings);
      fs.mkdirSync(folder, { recursive: true });
      const script = buildExportScript({ document: a.document, target: a.component_or_body, format: fmt, folder });
      const r = await runScript(fusionUrl(ctx.settings), script, 280000);
      const res = resultOf(r);
      if (!res || !res.path) throw new Error(`Fusion ran the export but didn't say where the file went. Fusion said: ${errorOf(r).slice(0, 300)}`);
      const file = path.resolve(res.path);
      if (path.dirname(file) !== path.resolve(folder)) throw new Error(`Fusion saved to an unexpected place (${res.path}).`);
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* missing */ }
      if (!size) throw new Error(`Fusion said it exported, but ${P.pretty(file)} is missing or empty.`);
      const what = res.target ? `"${res.target}" from "${res.document}"` : `"${res.document}"`;
      let out = `Exported ${what} as ${fmt.toUpperCase()}: ${P.pretty(file)} (${P.size(size)}).`;
      if (res.how === 'active') out += ` (No document was named, so this is the one in front in Fusion: "${res.document}".)`;
      if (res.switched) out += ' Fusion needed that tab in front for a moment; his tab was put back.';
      if (res.note) out += ` ${res.note}`;
      if (a.open_in_slicer) {
        try { out += ` Opened it in ${await openInSlicer(file, ctx.settings)}.`; } catch (e) { out += ` But: ${e.message}`; }
      }
      return out;
    },
  },
  {
    name: 'open_in_slicer',
    category: 'Fusion & 3D printing',
    platforms: ['darwin', 'win32'],
    description: 'Open a 3D model (STL, 3MF, OBJ, STEP) in his slicer, Bambu Studio by default, so he can slice and print it. '
      + 'Optional slicer: "orca", "prusa", "cura".',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, slicer: { type: 'string', description: 'Only if he names a different slicer' } },
      required: ['path'],
    },
    summary: (a) => `Open ${path.basename(String(a.path || ''))} in ${a.slicer || 'the slicer'}`,
    async run(a, ctx) {
      const file = P.allowed(a.path, ctx.settings);
      if (!P.exists(file)) throw new Error(`${P.pretty(file)} doesn't exist.`);
      const x = path.extname(file).slice(1).toLowerCase();
      if (!MODEL_EXT.includes(x)) throw new Error(`${path.basename(file)} isn't a 3D model (${MODEL_EXT.join(', ')}).`);
      const name = await openInSlicer(file, ctx.settings, a.slicer);
      return `Opened ${path.basename(file)} in ${name}.`;
    },
  },
];

module.exports.defaults = defaults;
module.exports.buildExportScript = buildExportScript;
module.exports.findSlicer = findSlicer;
module.exports._test = { tuning, resultOf, errorOf, runScript, callFusion };

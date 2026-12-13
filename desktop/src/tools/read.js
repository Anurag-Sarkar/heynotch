// Reading and seeing: what's in a file (text, PDF, Word, PowerPoint, Excel), photos, the screen, and the page open
// in his browser. Images go back to the AI's vision as {text, images}.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { BrowserWindow, systemPreferences } = require('electron');
const sharp = require('sharp');
const sys = require('../sys');
const P = require('./paths');
const { KINDS } = require('./files');
const { frontApp } = require('./apps');

const MAX_CHARS = 30000;
const VISION_SIDE = 1568;            // long side, px
const VISION_AREA = 1.15e6;          // px; bigger images get shrunk by the AI's API anyway
const ext = (p) => path.extname(p).slice(1).toLowerCase();
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notch-read-'));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- images for the AI's vision ----------

// A file sharp can read. HEIC (iPhone photos), BMP, RAW and PSD go through macOS's sips; HEIC through a
// built-in decoder elsewhere. (sharp can read a HEIC's header but not decode its pictures.)
const CONVERT_FIRST = ['heic', 'heif', 'bmp', 'psd', 'raw', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'orf', 'rw2', 'raf'];

async function sharpable(file, tmp) {
  let why = '';
  if (!CONVERT_FIRST.includes(ext(file))) {
    try {
      await sharp(file).metadata();
      return file;
    } catch (e) {
      why = (e.message || '').slice(0, 120);
    }
  }
  const out = path.join(tmp, `${path.basename(file, path.extname(file))}-${Date.now()}.png`);
  if (sys.IS_MAC) {
    const r = await sys.run('sips', ['-s', 'format', 'png', file, '--out', out], { timeout: 60000 });
    if (r.code === 0 && P.exists(out)) return out;
    why = why || r.stderr.slice(0, 120);
  } else if (['heic', 'heif'].includes(ext(file))) {
    const decode = require('heic-convert');
    return Buffer.from(await decode({ buffer: await fsp.readFile(file), format: 'PNG' }));
  } else {
    why = why || `.${ext(file)} images need a Mac here; convert it first`;
  }
  throw new Error(`${path.basename(file)} can't be read as an image${why ? ` (${why})` : ''}.`);
}

// JPEG sized for vision: long side <= 1568 px and about 1.15 megapixels at most, quality 80
async function forVision(input) {
  const meta = await sharp(input).metadata();
  const w = meta.width || 1;
  const h = meta.height || 1;
  const s = Math.min(1, VISION_SIDE / Math.max(w, h), Math.sqrt(VISION_AREA / (w * h)));
  const side = Math.max(1, Math.floor(Math.max(w, h) * s));
  const { data, info } = await sharp(input).rotate()
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 80, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  return { media_type: 'image/jpeg', data: data.toString('base64'), width: info.width, height: info.height, original: [w, h] };
}

// When a photo was taken: the EXIF date (earliest one found), or what sips reads on a Mac (HEIC)
async function takenDate(file, input) {
  try {
    const { exif } = await sharp(input).metadata();
    if (exif) {
      const dates = [...exif.toString('latin1').matchAll(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/g)]
        .map((m) => `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`).filter((d) => !d.startsWith('0000')).sort();
      if (dates.length) return dates[0];
    }
  } catch { /* no metadata */ }
  if (sys.IS_MAC) {
    const r = await sys.run('sips', ['-g', 'creation', file], { timeout: 10000 }).catch(() => null);
    const m = r && r.stdout.match(/creation: (\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/);
    if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  }
  return '';
}

// ---------- text helpers ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·', euro: '€', pound: '£' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function tidy(s) {
  return s.replace(/\r\n?/g, '\n').replace(/[ \t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|head|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|blockquote|pre|table|ul|ol)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ');
  const text = tidy(decodeEntities(body).split('\n').map((l) => l.trim()).join('\n'));
  return title && !text.startsWith(title.trim()) ? `${decodeEntities(title.trim())}\n\n${text}` : text;
}

// Basic RTF to text (Windows; on a Mac textutil does this properly)
function rtfToText(rtf) {
  let s = rtf.replace(/\{\\\*[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '')           // {\*\destination ...}
    .replace(/\{\\(fonttbl|colortbl|stylesheet|info|pict)[\s\S]*?\}\s*(?=[\\{}])/g, '');
  s = s.replace(/\\par[d]?\b ?/g, '\n').replace(/\\line\b ?/g, '\n').replace(/\\tab\b ?/g, '\t')
    .replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCharCode(n < 0 ? 65536 + Number(n) : Number(n)))
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => Buffer.from([parseInt(h, 16)]).toString('latin1'))
    .replace(/\\([{}\\])/g, '$1')
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '');
  return tidy(s);
}

// Text out of the XML inside Office files (pptx, xlsx, odt): one line per paragraph
function xmlText(xml, paraEnd, textTag) {
  const re = new RegExp(`<${textTag}(?:\\s[^>]*)?>([\\s\\S]*?)</${textTag}>|${paraEnd}`, 'g');
  let out = '';
  for (const m of xml.matchAll(re)) out += m[1] !== undefined ? decodeEntities(m[1].replace(/<[^>]+>/g, '')) : '\n';
  return tidy(out);
}

function zipLib() {
  try { return require('jszip'); } catch { return null; }      // comes with mammoth
}

async function pptxText(file) {
  const zip = await zipLib().loadAsync(await fsp.readFile(file));
  const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  const parts = [];
  for (const [i, n] of slides.entries()) {
    const text = xmlText(await zip.file(n).async('string'), '</a:p>', 'a:t');
    parts.push(`--- Slide ${i + 1} ---\n${text}`);
  }
  return { text: parts.join('\n\n'), what: `PowerPoint, ${plural(slides.length, 'slide')}` };
}

async function xlsxText(file) {
  const zip = await zipLib().loadAsync(await fsp.readFile(file));
  const read = async (n) => (zip.file(n) ? zip.file(n).async('string') : '');
  const shared = [...(await read('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => decodeEntities([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const rels = {};
  for (const m of (await read('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = (m[0].match(/Id="([^"]+)"/) || [])[1];
    const target = (m[0].match(/Target="([^"]+)"/) || [])[1];
    if (id && target) rels[id] = target.replace(/^\/?(xl\/)?/, 'xl/');
  }
  const sheets = [...(await read('xl/workbook.xml')).matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: decodeEntities((m[0].match(/name="([^"]*)"/) || [])[1] || 'Sheet'),
    file: rels[(m[0].match(/r:id="([^"]+)"/) || [])[1]],
  })).filter((s) => s.file);
  const col = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const parts = [];
  let total = 0;
  for (const s of sheets) {
    const rows = [];
    for (const r of (await read(s.file)).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = (c[1].match(/r="([A-Z]+)\d+"/) || [])[1];
        const type = (c[1].match(/t="(\w+)"/) || [])[1];
        const inner = c[2] || '';
        let v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        if (type === 's') v = shared[Number(v)];
        else if (type === 'inlineStr') v = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('');
        else if (type === 'b') v = v === '1' ? 'TRUE' : 'FALSE';
        if (v === undefined || v === '') continue;
        cells[ref ? col(ref) : cells.length] = decodeEntities(String(v)).replace(/[\t\n]+/g, ' ');
      }
      if (cells.length) rows.push(Array.from(cells, (x) => x ?? '').join('\t'));
      total += rows.length ? rows[rows.length - 1].length : 0;
      if (total > MAX_CHARS * 1.2) break;
    }
    parts.push(`--- Sheet "${s.name}" (${plural(rows.length, 'row')}, tab-separated) ---\n${rows.join('\n')}`);
    if (total > MAX_CHARS * 1.2) break;
  }
  return { text: parts.join('\n\n'), what: `Excel, ${plural(sheets.length, 'sheet')}` };
}

async function odtText(file) {
  const zip = await zipLib().loadAsync(await fsp.readFile(file));
  const xml = await zip.file('content.xml').async('string');
  return tidy(decodeEntities(xml.replace(/<text:(tab)\/>/g, '\t').replace(/<text:line-break\/>/g, '\n')
    .replace(/<\/text:(p|h)>/g, '\n').replace(/<[^>]+>/g, '')));
}

// Windows-1252 (old Windows text files): latin1 plus these for bytes 0x80-0x9F
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

// Plain text with a guess at the encoding; null if the file looks binary
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  const head = buf.subarray(0, 8000);
  if (head.includes(0)) return null;
  let ctrl = 0;
  for (const b of head) if (b < 9 || (b > 13 && b < 32)) ctrl++;
  if (head.length && ctrl / head.length > 0.02) return null;
  const text = new TextDecoder('utf-8').decode(buf);
  const bad = (text.match(/\uFFFD/g) || []).length;
  if (bad <= text.length * 0.01 + 2) return text.replace(/^\uFEFF/, '');
  return buf.toString('latin1').replace(/[\u0080-\u009f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
}

// "3", "1-5", "2, 4-6", "10-", "last", [1, 2] -> sorted page numbers within 1..count
function parsePages(spec, count) {
  if (spec === undefined || spec === null || spec === '') return null;
  const str = (Array.isArray(spec) ? spec.join(',') : String(spec)).toLowerCase()
    .replace(/\bpages?\b/g, ' ').replace(/\s*(?:-|–|—|\.\.|\bto\b)\s*/g, '-').replace(/\bend\b/g, 'last');
  const set = new Set();
  for (const raw of str.split(/[,;\s]+/).filter(Boolean)) {
    const m = raw.match(/^(\d+|last)$/) || raw.match(/^(\d+)?-(\d+|last)?$/);
    if (!m) throw new Error(`Couldn't understand pages "${spec}". Use e.g. "3", "1-5" or "2, 7-9".`);
    const num = (v, dflt) => (v === undefined ? dflt : v === 'last' ? count : Number(v));
    const a = num(m[1], 1);
    const b = raw.includes('-') ? num(m[2], count) : a;
    for (let i = Math.max(1, a); i <= Math.min(count, b); i++) set.add(i);
  }
  const list = [...set].sort((x, y) => x - y);
  if (!list.length) throw new Error(`There is no page ${spec}; it has ${plural(count, 'page')}.`);
  return list;
}

function cut(text, label = '') {
  if (text.length <= MAX_CHARS) return { text, cutNote: '' };
  return { text: text.slice(0, MAX_CHARS), cutNote: `\n…(cut: showing the first ${MAX_CHARS.toLocaleString('en')} of ${text.length.toLocaleString('en')} characters${label})` };
}

// ---------- PDFs, with pdf.js in a hidden window ----------

async function withPdf(file, fn) {
  if (fs.statSync(file).size > 60e6) throw new Error('That PDF is over 60 MB; too big to read here.');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'pdftext.html'));
    for (let i = 0; i < 100 && !(await win.webContents.executeJavaScript('!!window.pdfReady')); i++) await sys.sleep(100);
    const js = (code) => win.webContents.executeJavaScript(code);
    const info = await js(`pdfOpen(${JSON.stringify((await fsp.readFile(file)).toString('base64'))})`);
    if (info.error === 'password') throw new Error(`${path.basename(file)} is password-protected; Notch can't read it.`);
    if (info.error) throw new Error(`Couldn't open ${path.basename(file)} as a PDF: ${info.error.slice(0, 200)}`);
    return await fn(info, js);
  } finally {
    win.destroy();
  }
}

async function readPdf(file, a) {
  return withPdf(file, async (info, js) => {
    const head = `${P.pretty(file)} (PDF, ${plural(info.pages, 'page')}${info.title ? `, "${info.title}"` : ''})`;
    const asked = parsePages(a.pages, info.pages);
    const render = async (nums, why) => {
      const pages = await js(`pdfRender(${JSON.stringify(nums.slice(0, 5))}, ${VISION_SIDE}, ${VISION_AREA})`);
      const shown = pages.map((p) => p.n);
      const more = info.pages > shown[shown.length - 1] && !asked ? ` Ask with pages (e.g. "${shown[shown.length - 1] + 1}-${Math.min(info.pages, shown[shown.length - 1] + 5)}") to see more.` : '';
      return {
        text: `${head}\n${why} Showing page${shown.length === 1 ? '' : 's'} ${shown.join(', ')} as images.${more}`,
        images: pages.map((p) => ({ media_type: 'image/jpeg', data: p.data })),
      };
    };
    if (a.as_images) return render(asked || [1, 2, 3, 4, 5].filter((n) => n <= info.pages), '');
    const want = asked || Array.from({ length: info.pages }, (_, i) => i + 1);
    const got = await js(`pdfText(${JSON.stringify(want)}, ${MAX_CHARS})`);
    const letters = got.reduce((n, p) => n + p.text.replace(/\s+/g, '').length, 0);
    if (letters < 20 * got.length) {
      return render(want, 'This PDF has little or no text layer (probably scanned or a drawing), so here are the pages as images.');
    }
    let body = got.map((p) => `--- Page ${p.n} ---\n${tidy(p.text)}`).join('\n\n');
    const last = got[got.length - 1].n;
    const range = (from) => `"${from}-${Math.min(info.pages, from + 10)}"`;
    let note = '';
    if (body.length > MAX_CHARS) {
      body = body.slice(0, MAX_CHARS);
      note = `\n…(cut at ${MAX_CHARS.toLocaleString('en')} characters, partway through page ${last}. For more, ask with pages: ${range(last)}.)`;
    } else if (got.length < want.length) {
      note = `\n…(stopped after page ${last} at ${MAX_CHARS.toLocaleString('en')} characters. For more, ask with pages: ${range(want[got.length])}.)`;
    }
    return `${head}\n\n${body}${note}`;
  });
}

// ---------- reading a file ----------

const BINARY_KINDS = ['video', 'audio', 'archive', 'installer', 'font'];

async function readFileTool(a, ctx) {
  const file = P.allowed(a.path, ctx.settings);
  if (!P.exists(file)) throw new Error(`${P.pretty(file)} doesn't exist.`);
  const st = fs.statSync(file);
  const x = ext(file);
  if (st.isDirectory() && !['rtfd', 'pages', 'numbers', 'key'].includes(x)) return `${P.pretty(file)} is a folder; use list_folder to see what's in it.`;
  if (KINDS.image.includes(x) && x !== 'svg') return `${P.pretty(file)} is an image; use view_images to look at it.`;
  const kind = BINARY_KINDS.find((k) => KINDS[k].includes(x));
  if (kind) return `${P.pretty(file)} is ${kind === 'audio' ? 'an' : 'a'} ${kind} file; read_file only reads text, documents, PDFs, slides and spreadsheets.`;
  if (x === 'pdf') return readPdf(file, a);

  let text = null;
  let what = x ? x.toUpperCase() : 'text';
  if (x === 'docx' || x === 'docm') {
    const r = await require('mammoth').extractRawText({ path: file });
    text = tidy(r.value);
    what = 'Word document';
  } else if (['pptx', 'ppsx', 'xlsx', 'xlsm'].includes(x) || (x === 'odt' && !sys.IS_MAC)) {
    if (!zipLib()) throw new Error(`Reading .${x} files needs the jszip package.`);
    if (x === 'odt') { text = await odtText(file); what = 'OpenDocument text'; } else {
      const r = x.startsWith('x') ? await xlsxText(file) : await pptxText(file);
      ({ text, what } = r);
    }
  } else if (sys.IS_MAC && ['doc', 'rtf', 'rtfd', 'odt', 'webarchive', 'wordml'].includes(x)) {
    text = tidy(await sys.check('textutil', ['-convert', 'txt', '-encoding', 'UTF-8', '-stdout', file], { timeout: 60000 }));
    what = { doc: 'Word document', rtf: 'rich text', rtfd: 'rich text', odt: 'OpenDocument text' }[x] || what;
  } else if (['pages', 'numbers', 'key', 'doc', 'xls', 'ppt'].includes(x)) {
    return `${P.pretty(file)} is a .${x} file, which read_file can't open${['pages', 'numbers', 'key'].includes(x) ? '' : ' on this computer'}. `
      + `He can export it as PDF (or Word / Excel), or use convert_file if that format is supported; or open it and use look_at_screen.`;
  }

  if (text === null) {
    // plain text, code, CSV, JSON, HTML, RTF (Windows), logs, anything else that decodes as text
    const PART = st.size > 10e6 ? MAX_CHARS : null;                  // huge files: read in 30,000-byte parts
    const part = Math.max(1, parseInt(a.pages, 10) || 1);
    let buf;
    if (PART) {
      const fd = await fsp.open(file, 'r');
      try {
        buf = Buffer.alloc(PART);
        const { bytesRead } = await fd.read(buf, 0, PART, (part - 1) * PART);
        buf = buf.subarray(0, bytesRead);
      } finally { await fd.close(); }
    } else {
      buf = await fsp.readFile(file);
    }
    let raw = decodeText(buf);
    if (raw === null) return `${P.pretty(file)} is a binary file (${x ? '.' + x : 'no extension'}, ${P.size(st.size)}); read_file reads text, code, PDFs, Word, PowerPoint, Excel, RTF and HTML.`;
    if (x === 'html' || x === 'htm' || x === 'xhtml' || (!x && /^\s*<(!doctype html|html)/i.test(raw))) { raw = htmlToText(raw); what = 'web page'; }
    else if (x === 'rtf') { raw = rtfToText(raw); what = 'rich text'; }
    if (PART) {
      const parts = Math.ceil(st.size / PART);
      if ((part - 1) * PART >= st.size) return `${P.pretty(file)} has only ${parts} parts.`;
      return `${P.pretty(file)} (${what}, ${P.size(st.size)}; part ${part} of ${parts}, 30,000 bytes each: ask with pages: ${part < parts ? part + 1 : 1} for ${part < parts ? 'the next' : 'the first'})\n\n${raw}`;
    }
    text = raw;
  }

  if (!text.trim()) return `${P.pretty(file)} (${what}) has no text in it.`;
  const parts = Math.ceil(text.length / MAX_CHARS);
  const part = Math.min(parts, Math.max(1, parseInt(a.pages, 10) || 1));
  const piece = text.slice((part - 1) * MAX_CHARS, part * MAX_CHARS);
  const note = parts > 1
    ? `\n…(cut: this is part ${part} of ${parts}, ${MAX_CHARS.toLocaleString('en')} characters each, of ${text.length.toLocaleString('en')} characters. Ask with pages: ${part < parts ? part + 1 : 1} for ${part < parts ? 'the next part' : 'the start'}.)`
    : '';
  return `${P.pretty(file)} (${what}, ${P.size(st.size)})\n\n${piece}${note}`;
}

// ---------- the screen ----------

const SCREEN_PERMISSION = 'Notch Desktop needs Screen Recording permission: System Settings > Privacy & Security > '
  + 'Screen & System Audio Recording > switch on Notch Desktop, then quit and reopen Notch Desktop.';

function screenAllowed() {
  if (!sys.IS_MAC) return true;
  try { return systemPreferences.getMediaAccessStatus('screen') === 'granted'; } catch { return true; }
}

async function captureScreen(tmp) {
  if (sys.IS_MAC) {
    const file = path.join(tmp, 'screen.jpg');
    const r = await sys.run('screencapture', ['-x', '-m', '-t', 'jpg', file], { timeout: 20000 });
    if (r.code !== 0 || !P.exists(file)) {
      throw new Error(`Couldn't capture the screen${r.stderr ? ` (${r.stderr.slice(0, 200)})` : ''}. ${SCREEN_PERMISSION}`);
    }
    return file;
  }
  if (sys.IS_WIN) {
    const file = path.join(tmp, 'screen.png');
    const r = await sys.powershell(`Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NotchDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][NotchDpi]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size)
$bmp.Save(${sys.psq(file)}, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()`);
    if (r.code !== 0 || !P.exists(file)) throw new Error(`Couldn't capture the screen: ${(r.stderr || 'no image').slice(0, 300)}`);
    return file;
  }
  throw new Error('Looking at the screen works on Mac and Windows.');
}

// ---------- the page in his browser (Mac) ----------

const CHROMIUM = ['Google Chrome', 'Google Chrome Beta', 'Google Chrome Dev', 'Google Chrome Canary', 'Brave Browser',
  'Microsoft Edge', 'Arc', 'Chromium', 'Vivaldi'];
const SAFARI = ['Safari', 'Safari Technology Preview'];
const NO_SCRIPT = ['Firefox', 'Firefox Developer Edition', 'Firefox Nightly', 'Zen', 'Zen Browser', 'Opera', 'Orion', 'DuckDuckGo'];
const isBrowser = (n) => CHROMIUM.includes(n) || SAFARI.includes(n) || NO_SCRIPT.includes(n);

// The main content if the page marks it (Gmail's open thread is role=main), else the whole page
const PAGE_JS = '(function(){var m=document.querySelector(\'[role="main"]\')||document.querySelector("main");'
  + 'var t=(m&&m.innerText&&m.innerText.trim().length>200)?m.innerText:(document.body?document.body.innerText:"");return String(t);})()';

function pageScript(app) {
  const SEP = 'linefeed & "<<NOTCH>>" & linefeed';
  if (SAFARI.includes(app)) {
    return `tell application ${sys.asq(app)}
  if (count of windows) is 0 then return "NOTCH:NOWINDOW"
  set t to current tab of front window
  set u to URL of t
  set n to name of t
  set b to do JavaScript ${sys.asq(PAGE_JS)} in t
  return u & ${SEP} & n & ${SEP} & b
end tell`;
  }
  if (app === 'Mail') {
    return `tell application "Mail"
  set sel to selection
  if sel is {} then return "NOTCH:NOSELECTION"
  set m to item 1 of sel
  return "Mail" & ${SEP} & ("Subject: " & (subject of m) & linefeed & "From: " & (sender of m) & linefeed & "Date: " & ((date received of m) as string)) & ${SEP} & (content of m)
end tell`;
  }
  return `tell application ${sys.asq(app)}
  if (count of windows) is 0 then return "NOTCH:NOWINDOW"
  set t to active tab of front window
  set u to URL of t
  set n to title of t
  set b to (execute t javascript ${sys.asq(PAGE_JS)}) as text
  return u & ${SEP} & n & ${SEP} & b
end tell`;
}

const FALLBACK = ' Meanwhile use look_at_screen to read what is visible on the screen.';

function pageError(stderr, app) {
  const s = String(stderr || '');
  if (/JavaScript[\s\S]*(turned off|Apple ?Events)|Allow JavaScript from Apple Events/i.test(s)) {
    return (SAFARI.includes(app)
      ? `Safari only lets other apps read pages after he turns on "Allow JavaScript from Apple Events": Safari > Settings > Advanced > tick "Show features for web developers", then the Develop menu > Allow JavaScript from Apple Events.`
      : `${app} only lets other apps read pages after he turns on "Allow JavaScript from Apple Events": in ${app}'s menu bar, View > Developer > Allow JavaScript from Apple Events.`) + FALLBACK;
  }
  if (/-1743|not authori[sz]ed|not allowed to send Apple ?events/i.test(s)) {
    return `macOS hasn't allowed Notch Desktop to control ${app}: System Settings > Privacy & Security > Automation > Notch Desktop > switch on ${app}.` + FALLBACK;
  }
  if (/-600|isn.t running|not running/i.test(s)) return `${app} isn't running.` + FALLBACK;
  return `Couldn't read the page in ${app}: ${s.slice(0, 200) || 'no answer'}.` + FALLBACK;
}

async function pickReadable(selfName) {
  const front = await frontApp(selfName).catch(() => '');
  if (isBrowser(front) || front === 'Mail') return { app: front, front };
  const v = await sys.run('lsappinfo', ['visibleProcessList']).catch(() => ({ stdout: '' }));
  const names = [...v.stdout.matchAll(/"([^"]+)"/g)].map((m) => m[1].replace(/_/g, ' ').replace(/[‎‏]/g, '').trim());
  return { app: names.find(isBrowser) || '', front };
}

// ---------- tools ----------

module.exports = [
  {
    name: 'read_file',
    category: 'Reading & seeing',
    risk: 'read',
    timeout: 90,
    description: 'Read what is in a file: text, Markdown, CSV, JSON, code, logs, PDF (text per page; scanned PDFs and drawings come back as page images), '
      + 'Word (.docx), PowerPoint (.pptx), Excel (.xlsx, as tab-separated rows), RTF, HTML. Up to 30,000 characters; it says when the rest was cut. '
      + 'Use to summarize, answer questions about, compare or quote a file. For photos and images use view_images instead.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The file, e.g. "~/Downloads/quote.pdf"' },
        pages: { type: 'string', description: 'Optional. PDFs: which pages, e.g. "3", "1-5", "2, 7-9". Long text files: which 30,000-character part ("2" = the second part).' },
        as_images: { type: 'boolean', description: 'PDFs only: return the pages (up to 5) as images to look at drawings, charts, forms or layout' },
      },
      required: ['path'],
    },
    summary: (a) => `Read ${path.basename(String(a.path || ''))}${a.pages ? ` (pages ${a.pages})` : ''}`,
    run: readFileTool,
  },
  {
    name: 'view_images',
    category: 'Reading & seeing',
    risk: 'read',
    timeout: 90,
    description: 'Look at up to 6 images or photos (jpg, png, heic, webp, gif, tiff, …) to see what is in them. Use for "what\'s in this photo", '
      + 'reading a screenshot or a scanned receipt, comparing pictures, or renaming photos by what they show (then call rename_file for each). '
      + 'Returns each file\'s path, size and the date it was taken, plus the images.',
    input_schema: {
      type: 'object',
      properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Up to 6 image files' } },
      required: ['paths'],
    },
    summary: (a) => `Look at ${plural(P.list(a).length, 'image')}`,
    async run(a, ctx) {
      const files = P.list(a).map((p) => P.allowed(p, ctx.settings));
      if (files.length > 6) throw new Error(`That's ${files.length} images; look at 6 or fewer at a time.`);
      const tmp = tmpDir();
      const lines = [];
      const images = [];
      try {
        for (const f of files) {
          if (!P.exists(f)) { lines.push(`${P.pretty(f)}: doesn't exist`); continue; }
          if (fs.statSync(f).isDirectory()) { lines.push(`${P.pretty(f)}: is a folder`); continue; }
          try {
            const input = await sharpable(f, tmp);
            const img = await forVision(input);
            const taken = await takenDate(f, input);
            images.push({ media_type: img.media_type, data: img.data });
            lines.push(`Image ${images.length}: ${P.pretty(f)} (${img.original[0]}x${img.original[1]}, ${P.size(fs.statSync(f).size)}`
              + `${taken ? `, taken ${taken}` : `, modified ${fs.statSync(f).mtime.toISOString().slice(0, 10)}`})`);
          } catch (e) {
            lines.push(`${P.pretty(f)}: ${e.message}`);
          }
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      if (!images.length) throw new Error(`No image could be shown. ${lines.join('; ')}`);
      return { text: lines.join('\n'), images };
    },
  },
  {
    name: 'look_at_screen',
    category: 'Reading & seeing',
    risk: 'read',
    timeout: 30,
    description: 'See his screen right now (the main display) as an image. Use for "what\'s on my screen", "explain this error", '
      + '"summarize this page", "what does this say", or to check what an app is showing before helping. For the full text of a web page '
      + 'in his browser, read_page is better (when it is available).',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'Look at the screen',
    async run(_a, ctx) {
      if (ctx && ctx.stepAside) await ctx.stepAside();          // not Notch Desktop's own window
      const tmp = tmpDir();
      try {
        const allowed = screenAllowed();
        const img = await forVision(await captureScreen(tmp));
        const warn = allowed ? '' : ' Note: macOS reports Screen Recording is not allowed for Notch Desktop, so this may show only the '
          + `desktop picture without any windows. If so, tell him: ${SCREEN_PERMISSION}`;
        return {
          text: `His main screen right now (${img.original[0]}x${img.original[1]} px, shown at ${img.width}x${img.height}).${warn}`,
          images: [{ media_type: img.media_type, data: img.data }],
        };
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'read_page',
    category: 'Reading & seeing',
    risk: 'read',
    platforms: ['darwin'],
    timeout: 20,
    description: 'Read the text of the web page open in his browser (the front tab of Chrome, Safari, Edge, Brave, Arc) or the email selected '
      + 'in Apple Mail. Use for "reply to this email" (so the reply answers what the thread actually says), "summarize this article", '
      + '"what does this page say about …". Up to 30,000 characters. If it fails, use look_at_screen instead.',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'Read the open web page',
    async run(_a, ctx) {
      const { app, front } = await pickReadable(ctx.selfName);
      if (!app) throw new Error(`No browser window is open${front ? ` (he's in ${front})` : ''}.${FALLBACK}`);
      if (NO_SCRIPT.includes(app)) throw new Error(`${app} doesn't let other apps read its pages.${FALLBACK}`);
      const r = await sys.osascript(pageScript(app), 15000);
      if (r.code !== 0) throw new Error(pageError(r.stderr, app));
      if (r.stdout === 'NOTCH:NOWINDOW') throw new Error(`${app} has no window open.${FALLBACK}`);
      if (r.stdout === 'NOTCH:NOSELECTION') throw new Error(`No email is selected in Mail.${FALLBACK}`);
      const [url, title, ...rest] = r.stdout.split('\n<<NOTCH>>\n');
      const body = tidy(rest.join('\n'));
      const { text, cutNote } = cut(body);
      const where = app === 'Mail' ? 'Email selected in Mail' : `Page open in ${app}: ${title}\nURL: ${url}`;
      const aside = front && front !== app ? `\n(Note: he is looking at ${front}, not ${app}; if he meant that window, use look_at_screen.)` : '';
      return `${app === 'Mail' ? `${where}\n${title}` : where}${aside}\n\n${text || '(the page has no text)'}${cutNote}`;
    },
  },
];

// shared with imageai.js
module.exports.sharpable = sharpable;
module.exports.forVision = forVision;
module.exports._test = { parsePages, decodeText, htmlToText, rtfToText, pageError, pageScript, isBrowser, screenAllowed };

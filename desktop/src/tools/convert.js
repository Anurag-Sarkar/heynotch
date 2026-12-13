// Converting files (images, documents, audio, video), resizing and AI-upscaling images.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { BrowserWindow } = require('electron');
const sharp = require('sharp');
const sys = require('../sys');
const P = require('./paths');
const { KINDS } = require('./files');

const ext = (p) => path.extname(p).slice(1).toLowerCase();
// Mac-only helpers (sips, textutil, afconvert, avconvert). NOTCH_PORTABLE=1 skips them, to test the Windows paths on a Mac.
const MAC_TOOLS = sys.IS_MAC && !process.env.NOTCH_PORTABLE;
const SHARP_OUT = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'tif', 'tiff', 'gif'];
const SIPS_ONLY = ['heic', 'heif', 'jp2'];
const DOC_IN = ['md', 'markdown', 'txt', 'log', 'html', 'htm', 'docx', 'doc', 'odt', 'rtf', 'epub', 'tex', 'rst', 'org', 'ipynb', 'pages'];
const DOC_OUT = ['docx', 'odt', 'html', 'md', 'txt', 'rtf', 'epub', 'pptx', 'tex'];
const AUDIO_OUT = ['mp3', 'm4a', 'aac', 'wav', 'aiff', 'flac', 'ogg', 'opus', 'caf'];
const VIDEO_OUT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'gif'];

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'notch-')); }

function outPath(src, to, folder, suffix = '') {
  const dir = folder || path.dirname(src);
  const base = path.basename(src, path.extname(src));
  return P.unique(path.join(dir, `${base}${suffix}.${to}`));
}

// sharp can't read HEIC photos (iPhone): turn them into PNG first (macOS's sips, or a built-in decoder elsewhere)
async function readable(src, tmp) {
  if (ext(src) === 'bmp') {
    const png = path.join(tmp, path.basename(src, path.extname(src)) + '.png');
    await fsp.writeFile(png, await readBmp(src));
    return png;
  }
  if (['heic', 'heif'].includes(ext(src))) {
    const png = path.join(tmp, path.basename(src, path.extname(src)) + '.png');
    if (MAC_TOOLS) {
      await sys.check('sips', ['-s', 'format', 'png', src, '--out', png]);
    } else {
      const decode = require('heic-convert');
      await fsp.writeFile(png, Buffer.from(await decode({ buffer: await fsp.readFile(src), format: 'PNG' })));
    }
    return png;
  }
  return src;
}

// BMP: sharp can't read it either; decode plain (uncompressed 24/32-bit) BMPs here, as Paint saves them
async function readBmp(file) {
  const b = await fsp.readFile(file);
  if (b.toString('ascii', 0, 2) !== 'BM') throw new Error(`${path.basename(file)} is not a BMP image.`);
  const off = b.readUInt32LE(10);
  const w = b.readInt32LE(18);
  const hRaw = b.readInt32LE(22);
  const bpp = b.readUInt16LE(28);
  const comp = b.readUInt32LE(30);
  if (![24, 32].includes(bpp) || ![0, 3].includes(comp)) throw new Error('Only plain 24/32-bit BMP images can be read.');
  const h = Math.abs(hRaw);
  const bytes = bpp / 8;
  const row = Math.ceil((w * bytes) / 4) * 4;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const s = off + (hRaw > 0 ? h - 1 - y : y) * row;
    for (let x = 0; x < w; x++) {
      raw[(y * w + x) * 3] = b[s + x * bytes + 2];
      raw[(y * w + x) * 3 + 1] = b[s + x * bytes + 1];
      raw[(y * w + x) * 3 + 2] = b[s + x * bytes];
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

// BMP: sharp can't write it, and the format is simple enough to write directly (24-bit, bottom-up rows)
async function writeBmp(input, out) {
  const { data, info } = await sharp(input).rotate().flatten({ background: '#ffffff' }).removeAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const row = Math.ceil((w * 3) / 4) * 4;
  const buf = Buffer.alloc(54 + row * h);
  buf.write('BM', 0);
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(row * h, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < h; y++) {
    const s = (h - 1 - y) * w * 3;
    const d = 54 + y * row;
    for (let x = 0; x < w; x++) {
      buf[d + x * 3] = data[s + x * 3 + 2];
      buf[d + x * 3 + 1] = data[s + x * 3 + 1];
      buf[d + x * 3 + 2] = data[s + x * 3];
    }
  }
  await fsp.writeFile(out, buf);
}

// PDF pages -> PNG/JPG with pdf.js in a hidden window (every page, up to 30)
async function pdfToImages(src, to, folder) {
  if (fs.statSync(src).size > 60e6) throw new Error('That PDF is over 60 MB; too big to turn into images here.');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'pdf.html'));
    for (let i = 0; i < 100 && !(await win.webContents.executeJavaScript('!!window.pdfReady')); i++) await sys.sleep(100);
    const b64 = (await fsp.readFile(src)).toString('base64');
    const { pages, images } = await win.webContents.executeJavaScript(`renderPdf(${JSON.stringify(b64)}, 30, 2)`);
    const made = [];
    for (let i = 0; i < images.length; i++) {
      const out = outPath(src, to, folder, images.length > 1 ? ` page ${i + 1}` : '');
      const png = Buffer.from(images[i], 'base64');
      if (to === 'png') await fsp.writeFile(out, png);
      else if (to === 'bmp') await writeBmp(png, out);
      else await convertImage(png, to, out, null, null);
      made.push(out);
    }
    return { made, note: pages > images.length ? ` (first ${images.length} of ${pages} pages)` : '' };
  } finally {
    win.destroy();
  }
}

async function convertImage(src, to, out, quality, tmp) {
  if (to === 'bmp') { await writeBmp(Buffer.isBuffer(src) ? src : await readable(src, tmp), out); return; }
  if (SIPS_ONLY.includes(to)) {
    if (!MAC_TOOLS) throw new Error(`Saving as ${to.toUpperCase()} needs a Mac.`);
    await sys.check('sips', ['-s', 'format', to === 'heif' ? 'heic' : to, src, '--out', out]);
    return;
  }
  const input = Buffer.isBuffer(src) ? src : await readable(src, tmp);
  const animated = !Buffer.isBuffer(input) && ['gif', 'webp'].includes(ext(input)) && ['gif', 'webp'].includes(to);
  let img = sharp(input, { animated }).rotate();
  const q = quality ? Math.max(1, Math.min(100, Math.round(quality))) : undefined;
  if (to === 'jpg' || to === 'jpeg') img = img.flatten({ background: '#ffffff' }).jpeg({ quality: q || 90, mozjpeg: true });
  else if (to === 'png') img = img.png({ compressionLevel: 9 });
  else if (to === 'webp') img = img.webp({ quality: q || 85 });
  else if (to === 'avif') img = img.avif({ quality: q || 60 });
  else if (to === 'tif' || to === 'tiff') img = img.tiff();
  else if (to === 'gif') img = img.gif();
  await img.toFile(out);
}

// Render an HTML file to PDF with the app's own Chromium (no extra software needed)
async function htmlToPdf(htmlFile, out) {
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, javascript: false } });
  try {
    await win.loadFile(htmlFile);
    const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
    await fsp.writeFile(out, pdf);
  } finally {
    win.destroy();
  }
}

async function imagesToPdf(images, out, tmp) {
  const pages = [];
  for (const img of images) {
    let src = await readable(img, tmp);
    if (!['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext(src))) {
      const png = path.join(tmp, `${pages.length}.png`);
      await sharp(src).rotate().png().toFile(png);
      src = png;
    }
    pages.push(`<div class="p"><img src="${pathToFileURL(src).href}"></div>`);
  }
  const html = path.join(tmp, 'images.html');
  await fsp.writeFile(html, `<!doctype html><meta charset="utf-8"><style>
@page { size: A4; margin: 10mm }
html, body { margin: 0 }
.p { height: 277mm; display: flex; align-items: center; justify-content: center; page-break-after: always; }
.p:last-child { page-break-after: auto; }
img { max-width: 100%; max-height: 100%; object-fit: contain; }
</style>${pages.join('\n')}`);
  await htmlToPdf(html, out);
}

// Plain text -> a printable page: small monospace type, long lines wrap, in chunks so a huge file lays out fast.
// (pandoc reads .txt as Markdown, which mangles logs and takes minutes on a big file.)
async function textToHtml(src, html) {
  const size = fs.statSync(src).size;
  if (size > 40e6) throw new Error(`${path.basename(src)} is ${P.size(size)}; that's too much text for one PDF.`);
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const lines = (await fsp.readFile(src, 'utf8')).split(/\r?\n/);
  const chunks = [];
  for (let i = 0; i < lines.length; i += 400) chunks.push(`<pre>${esc(lines.slice(i, i + 400).join('\n'))}</pre>`);
  await fsp.writeFile(html, `<!doctype html><meta charset="utf-8"><title>${esc(path.basename(src))}</title><style>
@page { size: A4; margin: 12mm }
body { margin: 0 }
pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: ${size > 1e6 ? 8 : 10}pt/1.35 Menlo, Consolas, "DejaVu Sans Mono", monospace; }
</style>${chunks.join('\n')}`);
  return html;
}

// pandoc, with a readable message when it's too slow
async function runPandoc(pandoc, src, args) {
  try {
    await sys.check(pandoc, [src, ...args], { timeout: 120000, cwd: path.dirname(src) });
  } catch (e) {
    if (/stopped after/.test(e.message)) {
      throw new Error(`pandoc was still working on ${path.basename(src)} (${P.size(fs.statSync(src).size)}) after 2 minutes, so Notch stopped it.`);
    }
    throw e;
  }
}

async function docToHtml(src, tmp, settings) {
  const x = ext(src);
  if (x === 'html' || x === 'htm') return src;
  const html = path.join(tmp, 'doc.html');
  if (x === 'txt' || x === 'log') return textToHtml(src, html);
  const pandoc = sys.which('pandoc', settings.pandocPath);
  if (pandoc && x !== 'pages' && x !== 'doc') {
    await runPandoc(pandoc, src, ['-s', '--embed-resources', '--metadata', `title=${path.basename(src, path.extname(src))}`, '-o', html]);
    return html;
  }
  if (MAC_TOOLS && ['txt', 'rtf', 'doc', 'docx', 'odt', 'html', 'webarchive'].includes(x)) {
    await sys.check('textutil', ['-convert', 'html', src, '-output', html]);
    return html;
  }
  if (x === 'txt') {                                  // plain text needs nothing extra
    const esc = (await fsp.readFile(src, 'utf8')).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    await fsp.writeFile(html, `<!doctype html><meta charset="utf-8"><pre style="white-space:pre-wrap;font:12pt/1.5 Consolas,Menlo,monospace">${esc}</pre>`);
    return html;
  }
  throw new Error(`Turning .${x} into PDF needs pandoc (${sys.installHint('pandoc')}).`);
}

async function convertDoc(src, to, out, settings) {
  const x = ext(src);
  const TU = ['txt', 'html', 'rtf', 'doc', 'docx', 'odt'];
  if (MAC_TOOLS && x === 'txt' && TU.includes(to)) {          // plain text: macOS's textutil is instant; pandoc isn't
    await sys.check('textutil', ['-convert', to, src, '-output', out], { timeout: 300000 });
    return;
  }
  const pandoc = sys.which('pandoc', settings.pandocPath);
  if (pandoc && !['pages', 'doc'].includes(x)) {
    const fmt = { txt: 'plain', md: 'gfm', tex: 'latex' }[to] || to;
    await runPandoc(pandoc, src, ['-s', ...(x === 'txt' ? ['-f', 'markdown'] : []), '-t', fmt, '-o', out]);
    return;
  }
  if (MAC_TOOLS && TU.includes(x) && TU.includes(to)) {
    await sys.check('textutil', ['-convert', to, src, '-output', out]);
    return;
  }
  throw new Error(`Converting .${x} to .${to} needs pandoc (${sys.installHint('pandoc')}).`);
}

async function convertMedia(src, to, out, settings) {
  const ff = sys.which('ffmpeg', settings.ffmpegPath);
  const isVideoIn = KINDS.video.includes(ext(src));
  if (ff) {
    const extra = {
      mp3: ['-vn', '-c:a', 'libmp3lame', '-q:a', '2'], m4a: ['-vn', '-c:a', 'aac', '-b:a', '192k'],
      aac: ['-vn', '-c:a', 'aac', '-b:a', '192k'], wav: ['-vn'], flac: ['-vn'], ogg: ['-vn', '-c:a', 'libvorbis'],
      opus: ['-vn', '-c:a', 'libopus'], aiff: ['-vn'], caf: ['-vn'],
      gif: ['-vf', 'fps=12,scale=720:-1:flags=lanczos', '-loop', '0'],
      mp4: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-c:a', 'aac', '-movflags', '+faststart'],
    }[to] || [];
    await sys.check(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, ...extra, out], { timeout: 590000 });
    return;
  }
  if (MAC_TOOLS && ['m4a', 'aac', 'wav', 'aiff', 'caf'].includes(to)) {
    const f = { m4a: ['m4af', 'aac'], aac: ['adts', 'aac'], wav: ['WAVE', 'LEI16'], aiff: ['AIFF', 'BEI16'], caf: ['caff', 'aac'] }[to];
    await sys.check('afconvert', ['-f', f[0], '-d', f[1], src, out], { timeout: 590000 });
    return;
  }
  if (MAC_TOOLS && isVideoIn && ['mp4', 'mov', 'm4v'].includes(to)) {
    await sys.check('avconvert', ['--preset', 'PresetHighestQuality', '--source', src, '--output', out, '--replace'],
      { timeout: 590000 });
    return;
  }
  throw new Error(`Converting to .${to} needs ffmpeg (${sys.installHint('ffmpeg')}).`);
}

// ---------- AI upscaling ----------

function upscaler(settings) {
  const u = settings.upscaler || {};
  const bin = sys.which('realesrgan-ncnn-vulkan', u.realesrganPath);
  const want = u.provider || 'auto';
  if (want === 'realesrgan' || (want === 'auto' && bin)) return bin ? { kind: 'realesrgan', bin } : { kind: 'missing', why: 'Real-ESRGAN is selected but not found; set its path in Settings > AI upscaling.' };
  if (want === 'stability' || (want === 'auto' && u.stabilityKey)) return u.stabilityKey ? { kind: 'stability', key: u.stabilityKey } : { kind: 'missing', why: 'Stability AI is selected but no API key is set.' };
  return { kind: 'basic' };
}

async function upscaleOne(src, scale, settings, tmp) {
  const input = await readable(src, tmp);
  const meta = await sharp(input).metadata();
  const out = outPath(src, 'png', null, `-upscaled-${scale}x`);
  const how = upscaler(settings);
  if (how.kind === 'missing') throw new Error(how.why);
  let x4 = null;
  if (how.kind === 'realesrgan') {
    const png = path.join(tmp, 'in.png');
    await sharp(input).rotate().png().toFile(png);
    x4 = path.join(tmp, 'x4.png');
    const models = path.join(path.dirname(how.bin), 'models');
    await sys.check(how.bin, ['-i', png, '-o', x4, '-n', 'realesrgan-x4plus', '-s', '4',
      ...(P.exists(models) ? ['-m', models] : [])], { timeout: 290000 });
  } else if (how.kind === 'stability') {
    const body = new FormData();
    const png = await sharp(input).rotate().png().toBuffer();
    body.append('image', new Blob([png], { type: 'image/png' }), 'image.png');
    body.append('output_format', 'png');
    const res = await fetch('https://api.stability.ai/v2beta/stable-image/upscale/fast', {
      method: 'POST', headers: { Authorization: `Bearer ${how.key}`, Accept: 'image/*' }, body,
    });
    if (!res.ok) {
      let msg = await res.text();
      try { const j = JSON.parse(msg); msg = (j.errors || [j.message || j.name]).join('; '); } catch { /* text */ }
      throw new Error(`Stability AI said ${res.status}: ${msg.slice(0, 300)}`);
    }
    x4 = path.join(tmp, 'x4.png');
    await fsp.writeFile(x4, Buffer.from(await res.arrayBuffer()));
  }
  if (x4) {
    if (scale === 4) await fsp.copyFile(x4, out);
    else await sharp(x4).resize({ width: meta.width * scale, kernel: 'lanczos3' }).png().toFile(out);
  } else {
    await sharp(input).rotate().resize({ width: meta.width * scale, kernel: 'lanczos3' }).sharpen({ sigma: 0.6 }).png().toFile(out);
  }
  const w = meta.width * scale;
  const h = meta.height * scale;
  const label = { realesrgan: 'AI (Real-ESRGAN)', stability: 'AI (Stability AI)', basic: 'plain resizing (no AI upscaler set up in Settings)' }[how.kind];
  return { line: `${path.basename(out)} (${meta.width}x${meta.height} -> ${w}x${h}, ${label})`, out };
}

// ---------- tools ----------

module.exports = [
  {
    name: 'convert_file',
    category: 'Convert & images',
    timeout: 600,
    description: 'Convert files to another format; the new file is saved next to the original (or in output_folder). '
      + 'Images: png, jpg, webp, avif, tiff, gif, heic, bmp (HEIC photos work). Several images to pdf: combined into one PDF. '
      + 'PDF to png/jpg: one image per page. Documents (md, txt, docx, html, odt, rtf, epub) to pdf, docx, html, md, txt, rtf, odt. '
      + 'Audio/video: mp3, m4a, wav, mp4, mov, gif (video to gif), extract audio from video.',
    input_schema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        to: { type: 'string', description: 'Target format, e.g. png, jpg, pdf, docx, mp3' },
        output_folder: { type: 'string' },
        quality: { type: 'number', description: 'Optional 1-100 for jpg/webp/avif' },
      },
      required: ['paths', 'to'],
    },
    summary: (a) => `Convert ${(a.paths || []).length} file(s) to ${String(a.to).toUpperCase()}`,
    async run(a, ctx) {
      const to = String(a.to).toLowerCase().replace(/^\./, '').replace('jpeg', 'jpg');
      const srcs = P.list(a).map((s) => P.allowed(s, ctx.settings));
      const folder = a.output_folder ? P.allowed(a.output_folder, ctx.settings) : null;
      if (folder) await fsp.mkdir(folder, { recursive: true });
      for (const s of srcs) if (!P.exists(s)) throw new Error(`${P.pretty(s)} doesn't exist.`);
      const tmp = tmpDir();
      const made = [];
      try {
        const allImages = srcs.every((s) => KINDS.image.includes(ext(s)));
        if (to === 'pdf' && allImages) {
          const out = outPath(srcs[0], 'pdf', folder, srcs.length > 1 ? ` and ${srcs.length - 1} more` : '');
          await imagesToPdf(srcs, out, tmp);
          return { text: `Made ${P.pretty(out)} from ${srcs.length} image${srcs.length === 1 ? '' : 's'}.`, files: [out] };
        }
        for (const src of srcs) {
          const x = ext(src);
          const out = outPath(src, to, folder);
          if (KINDS.image.includes(x) && (SHARP_OUT.includes(to) || SIPS_ONLY.includes(to) || to === 'bmp')) {
            await convertImage(src, to, out, a.quality, tmp);
          } else if (x === 'pdf' && ['png', 'jpg', 'webp', 'tiff', 'bmp'].includes(to)) {
            const { made: pages, note } = await pdfToImages(src, to, folder);
            made.push(...pages);
            if (note) made.push(note);
            continue;
          } else if (DOC_IN.includes(x) && to === 'pdf') {
            await htmlToPdf(await docToHtml(src, tmp, ctx.settings), out);
          } else if (DOC_IN.includes(x) && DOC_OUT.includes(to)) {
            await convertDoc(src, to, out, ctx.settings);
          } else if ((KINDS.audio.includes(x) || KINDS.video.includes(x)) && (AUDIO_OUT.includes(to) || VIDEO_OUT.includes(to))) {
            await convertMedia(src, to, out, ctx.settings);
          } else {
            throw new Error(`Can't convert .${x} to .${to}.`);
          }
          made.push(out);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      const files = made.filter((m) => !m.startsWith(' '));
      return { text: `Converted to ${files.length} file${files.length === 1 ? '' : 's'}: ${made.map((m) => (m.startsWith(' ') ? m : P.pretty(m))).join(', ')}`, files };
    },
  },
  {
    name: 'resize_image',
    category: 'Convert & images',
    description: 'Resize or compress images (aspect ratio kept). Give percent, or max_side (longest edge in px), or width and/or height. quality (1-100) makes JPG/WebP smaller. Saves a new file next to the original unless replace is true.',
    input_schema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        percent: { type: 'number' },
        max_side: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        quality: { type: 'number' },
        format: { type: 'string', description: 'Optional output format: jpg, png, webp' },
        replace: { type: 'boolean', description: 'Overwrite the original (default false)' },
      },
      required: ['paths'],
    },
    summary: (a) => `Resize ${(a.paths || []).length} image(s)`,
    async run(a, ctx) {
      const srcs = P.list(a).map((s) => P.allowed(s, ctx.settings));
      const tmp = tmpDir();
      const lines = [];
      const outs = [];
      try {
        for (const src of srcs) {
          const input = await readable(src, tmp);
          const meta = await sharp(input).metadata();
          const fmt = (a.format || ext(input)).toLowerCase().replace('jpeg', 'jpg');
          let w = null; let h = null;
          if (a.percent) { w = Math.round(meta.width * a.percent / 100); }
          else if (a.max_side) { if (meta.width >= meta.height) w = Math.round(a.max_side); else h = Math.round(a.max_side); }
          else { w = a.width ? Math.round(a.width) : null; h = a.height ? Math.round(a.height) : null; }
          let img = sharp(input).rotate();
          if (w || h) img = img.resize({ width: w || undefined, height: h || undefined, fit: 'inside', kernel: 'lanczos3' });
          const q = a.quality ? Math.round(a.quality) : undefined;
          if (fmt === 'jpg') img = img.flatten({ background: '#ffffff' }).jpeg({ quality: q || 85, mozjpeg: true });
          else if (fmt === 'webp') img = img.webp({ quality: q || 82 });
          else if (fmt === 'png') img = img.png({ compressionLevel: 9 });
          else if (fmt === 'avif') img = img.avif({ quality: q || 55 });
          const buf = await img.toBuffer({ resolveWithObject: true });
          const dims = `${buf.info.width}x${buf.info.height}`;
          const out = a.replace && fmt === ext(src) ? src : outPath(src, fmt, null, `-${dims}`);
          await fsp.writeFile(out, buf.data);
          outs.push(out);
          const before = fs.statSync(src).size;
          lines.push(`${path.basename(out)}: ${meta.width}x${meta.height} -> ${dims}, ${P.size(before)} -> ${P.size(buf.data.length)}`);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      return { text: lines.join('\n'), files: outs };
    },
  },
  {
    name: 'upscale_image',
    category: 'Convert & images',
    timeout: 330,
    description: 'Make an image bigger and sharper with AI upscaling (2x or 4x). Saves "<name>-upscaled-2x.png" next to the original.',
    input_schema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        scale: { type: 'number', enum: [2, 4] },
      },
      required: ['paths'],
    },
    summary: (a) => `Upscale ${(a.paths || []).length} image(s) ${a.scale || 2}x`,
    async run(a, ctx) {
      const scale = Number(a.scale) === 4 ? 4 : 2;
      const srcs = P.list(a).map((s) => P.allowed(s, ctx.settings));
      const out = [];
      for (const src of srcs) {
        const tmp = tmpDir();
        try { out.push(await upscaleOne(src, scale, ctx.settings, tmp)); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      }
      return { text: `Upscaled: ${out.map((o) => o.line).join('; ')}`, files: out.map((o) => o.out) };
    },
  },
];

module.exports.upscaler = upscaler;

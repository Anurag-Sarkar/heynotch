// AI image edits: cutting the subject out of a photo (transparent background).
// Mac (macOS 14+): Apple's Vision on this computer, through the small notch-cutout helper (src/native/cutout.swift,
// built into assets/bin by scripts/build-native.sh). Elsewhere, or if that fails: Stability AI, when a key is set in
// Settings > AI image upscaling (settings.upscaler.stabilityKey).
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const sys = require('../sys');
const P = require('./paths');
const { KINDS } = require('./files');
const { sharpable } = require('./read');

const STABILITY_URL = 'https://api.stability.ai/v2beta/stable-image/edit/remove-background';
const STABILITY_MAX_PIXELS = 4000000;           // the API takes up to 4,194,304 pixels

// In the packaged app the helper is unpacked next to app.asar (package.json build.asarUnpack: "assets/bin/**")
function cutoutBin() {
  const p = process.env.NOTCH_CUTOUT_BIN || path.join(__dirname, '..', '..', 'assets', 'bin', 'notch-cutout');
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

const visionAvailable = () => sys.IS_MAC && Number(os.release().split('.')[0]) >= 23;   // Darwin 23 = macOS 14

async function cutoutVision(src, out, crop) {
  const bin = cutoutBin();
  if (!P.exists(bin)) {
    throw new Error(`the background remover helper is missing from this copy of Notch Desktop (${bin}); `
      + 'build it with scripts/build-native.sh');
  }
  const r = await sys.run(bin, [src, out, ...(crop ? ['--crop'] : [])], { timeout: 120000 });
  if (r.code === 0 && P.exists(out)) return JSON.parse(r.stdout || '{}');
  const e = new Error((r.stderr || `notch-cutout stopped (${r.code})`).replace(/\.$/, ''));
  e.noSubject = r.code === 2;
  throw e;
}

async function cutoutStability(src, out, key, crop, tmp) {
  const input = await sharpable(src, tmp);
  const meta = await sharp(input).metadata();
  const turned = (meta.orientation || 1) >= 5;
  const W = turned ? meta.height : meta.width;
  const H = turned ? meta.width : meta.height;
  const s = Math.min(1, Math.sqrt(STABILITY_MAX_PIXELS / (W * H)));
  let up = sharp(input).rotate();
  if (s < 1) up = up.resize({ width: Math.floor(W * s), height: Math.floor(H * s), fit: 'fill' });
  const upload = meta.hasAlpha ? await up.png().toBuffer() : await up.jpeg({ quality: 92 }).toBuffer();
  const body = new FormData();
  body.append('image', new Blob([upload], { type: meta.hasAlpha ? 'image/png' : 'image/jpeg' }), meta.hasAlpha ? 'image.png' : 'image.jpg');
  body.append('output_format', 'png');
  const res = await fetch(STABILITY_URL, { method: 'POST', headers: { Authorization: `Bearer ${key}`, Accept: 'image/*' }, body });
  if (!res.ok) {
    let msg = await res.text();
    try { const j = JSON.parse(msg); msg = (j.errors || [j.message || j.name]).join('; '); } catch { /* plain text */ }
    throw new Error(`Stability AI said ${res.status}: ${String(msg).slice(0, 300)}`);
  }
  let png = Buffer.from(await res.arrayBuffer());
  if (s < 1) {
    // the cut-out came back smaller: put its mask on the full-size photo
    const alpha = await sharp(png).ensureAlpha().extractChannel(3).resize(W, H, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
    const rgb = await sharp(input).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    png = await sharp(rgb.data, { raw: { width: rgb.info.width, height: rgb.info.height, channels: 3 } })
      .joinChannel(alpha, { raw: { width: W, height: H, channels: 1 } }).png().toBuffer();
  }
  if (crop) {
    try { png = await sharp(png).trim().png().toBuffer(); } catch { /* nothing to trim */ }
  }
  await fsp.writeFile(out, png);
  const m = await sharp(out).metadata();
  return { width: m.width, height: m.height };
}

function howLabel(settings) {
  const key = ((settings && settings.upscaler) || {}).stabilityKey;
  if (visionAvailable()) return null;
  if (key) return null;
  return sys.IS_MAC
    ? 'Not set up here: this Mac is older than macOS 14, so it needs a Stability AI key in Notch Desktop > Settings > AI image upscaling.'
    : 'Not set up here: it needs a Stability AI key in Notch Desktop > Settings > AI image upscaling.';
}

const DESC = 'Remove the background from photos: cuts out the subject (person, product, animal, object) and saves it with a transparent '
  + 'background as "<name>-cutout.png" next to each original (the original is kept). crop: true trims the result to the subject. '
  + 'Good for product shots, profile pictures, stickers and slides.';

module.exports = [
  {
    name: 'remove_background',
    category: 'Convert & images',
    timeout: 300,
    description: DESC,
    describe(settings) {
      const missing = howLabel(settings);
      return missing ? `${DESC} ${missing}` : DESC;
    },
    input_schema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        crop: { type: 'boolean', description: 'Trim the transparent edges so the image is just the subject (default false)' },
      },
      required: ['paths'],
    },
    summary: (a) => `Remove the background from ${P.list(a).length} image(s)`,
    async run(a, ctx) {
      const srcs = P.list(a).map((s) => P.allowed(s, ctx.settings));
      const key = ((ctx.settings && ctx.settings.upscaler) || {}).stabilityKey || '';
      const lines = [];
      const outs = [];
      let made = 0;
      for (const src of srcs) {
        const x = path.extname(src).slice(1).toLowerCase();
        if (!P.exists(src)) { lines.push(`${P.pretty(src)} doesn't exist.`); continue; }
        if (!KINDS.image.includes(x)) { lines.push(`${path.basename(src)} isn't an image.`); continue; }
        const out = P.unique(path.join(path.dirname(src), `${path.basename(src, path.extname(src))}-cutout.png`));
        let why = '';
        let done = null;
        if (visionAvailable()) {
          try {
            done = await cutoutVision(src, out, !!a.crop);
            done.how = 'on this Mac';
          } catch (e) {
            why = e.message;
            if (P.exists(out)) fs.rmSync(out, { force: true });
          }
        }
        if (!done && key) {
          const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notch-cutout-'));
          try {
            done = await cutoutStability(src, out, key, !!a.crop, tmp);
            done.how = 'with Stability AI';
          } catch (e) {
            why = why ? `${why}; ${e.message}` : e.message;
          } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
          }
        }
        if (done) {
          made++;
          outs.push(out);
          lines.push(`${P.pretty(out)} (${done.width}x${done.height}, ${done.how})`);
        } else {
          lines.push(`${path.basename(src)}: ${why || howLabel(ctx.settings) || 'no background remover available'}`
            + `${why && !key ? '. A Stability AI key in Settings > AI image upscaling would let Notch try online.' : ''}`);
        }
      }
      if (!made) throw new Error(`No background removed. ${lines.join(' ')}`);
      return { text: `Saved ${made} cut-out${made === 1 ? '' : 's'} with a transparent background: ${lines.join('; ')}`, files: outs };
    },
  },
];

module.exports._test = { cutoutBin, visionAvailable, cutoutStability, STABILITY_URL };

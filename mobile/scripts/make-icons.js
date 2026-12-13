// Draws the app icon, splash marks and favicon (Notch's face: a dark screen with two eyes). Run: node scripts/make-icons.js
// Needs `sharp`. It isn't a dependency of the app, so this borrows the copy installed for Notch Desktop if there is one.
const path = require('path');

let sharp;
try {
  sharp = require('sharp');
} catch {
  sharp = require(path.join(__dirname, '..', '..', 'desktop', 'node_modules', 'sharp'));
}

const out = (f) => path.join(__dirname, '..', 'assets', f);
const pub = (f) => path.join(__dirname, '..', 'public', f);

const BODY = '#17171a';
const EYES = '#f6f3ea';

// The face, drawn in a 580 x 424 box (same proportions as the desktop icon).
const face = (x, y, s, ring) => `
  <g transform="translate(${x} ${y}) scale(${s})">
    <rect x="0" y="0" width="580" height="424" rx="110" fill="${BODY}"${ring ? ` stroke="${ring}" stroke-width="${10 / s}"` : ''}/>
    <rect x="150" y="112" width="88" height="200" rx="44" fill="${EYES}"/>
    <rect x="342" y="112" width="88" height="200" rx="44" fill="${EYES}"/>
  </g>`;

// iOS app icon: full bleed (iOS rounds the corners itself) and no transparency.
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f27a45"/><stop offset="1" stop-color="#d9531f"/></linearGradient></defs>
  <rect width="1024" height="1024" fill="url(#g)"/>
  ${face((1024 - 580 * 1.24) / 2, (1024 - 424 * 1.24) / 2, 1.24)}
</svg>`;

// Favicon / web: the rounded orange square like the desktop icon.
const rounded = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f27a45"/><stop offset="1" stop-color="#d9531f"/></linearGradient></defs>
  <rect x="40" y="40" width="944" height="944" rx="220" fill="url(#g)"/>
  ${face((1024 - 580 * 1.3) / 2, (1024 - 424 * 1.3) / 2, 1.3)}
</svg>`;

// Splash: just the mark, centred on a transparent square. Dark variant gets a hairline so the body
// doesn't disappear into the #141413 background.
const splash = (ring) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  ${face(10, (600 - 424 * (580 / 580)) / 2, 1, ring)}
</svg>`;

(async () => {
  await sharp(Buffer.from(icon)).flatten({ background: '#e5662f' }).removeAlpha().png().toFile(out('icon.png'));
  await sharp(Buffer.from(splash(null))).png().toFile(out('splash-icon.png'));
  await sharp(Buffer.from(splash('#34322f'))).png().toFile(out('splash-icon-dark.png'));
  await sharp(Buffer.from(rounded)).resize(48, 48).png().toFile(out('favicon.png'));
  // home-screen icon for the web app (served at /app by the Notch server)
  await sharp(Buffer.from(icon)).resize(180, 180).flatten({ background: '#e5662f' }).removeAlpha().png().toFile(pub('apple-touch-icon.png'));
  console.log('icons written to assets/ and public/');
})();

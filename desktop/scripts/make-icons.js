// Draws the app and menu-bar icons (Notch's face: a dark screen with two eyes). Run: npm run icons
const path = require('path');
const sharp = require('sharp');

const out = (f) => path.join(__dirname, '..', 'assets', f);

// Menu bar (macOS "template" image: black + transparency, the system tints it)
const tray = (s) => `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 18 18">
  <defs><mask id="m"><rect width="18" height="18" fill="#fff"/>
    <rect x="5.4" y="6" width="2.4" height="5" rx="1.2" fill="#000"/><rect x="10.2" y="6" width="2.4" height="5" rx="1.2" fill="#000"/></mask></defs>
  <rect x="1.5" y="3.5" width="15" height="11" rx="3.4" fill="#000" mask="url(#m)"/></svg>`;

// Windows tray (coloured, small)
const trayWin = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 18 18">
  <rect x="1.5" y="3.5" width="15" height="11" rx="3.4" fill="#1d1d1f"/>
  <rect x="5.4" y="6" width="2.4" height="5" rx="1.2" fill="#f3f1ea"/><rect x="10.2" y="6" width="2.4" height="5" rx="1.2" fill="#f3f1ea"/></svg>`;

// App icon
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f27a45"/><stop offset="1" stop-color="#d9531f"/></linearGradient></defs>
  <rect x="100" y="100" width="824" height="824" rx="190" fill="url(#g)"/>
  <rect x="222" y="300" width="580" height="424" rx="110" fill="#17171a"/>
  <rect x="372" y="412" width="88" height="200" rx="44" fill="#f6f3ea"/>
  <rect x="564" y="412" width="88" height="200" rx="44" fill="#f6f3ea"/></svg>`;

(async () => {
  await sharp(Buffer.from(tray(18))).png().toFile(out('trayTemplate.png'));
  await sharp(Buffer.from(tray(36)), { density: 144 }).resize(36, 36).png().toFile(out('trayTemplate@2x.png'));
  await sharp(Buffer.from(trayWin)).resize(32, 32).png().toFile(out('tray.png'));
  await sharp(Buffer.from(icon)).png().toFile(out('icon.png'));
  console.log('icons written to assets/');
})();

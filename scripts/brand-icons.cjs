// Usage (from the repo root): node scripts/brand-icons.cjs — needs Playwright with Chromium.
// Renders public/brand/obj-owl.svg onto every icon the web app and the Android app need.
const { chromium } = require('playwright');
const fs = require('fs');
const FOREST = '#0D3226', OFF = '#F6F3EB', AMBER = '#E69526';
const owlSvg = fs.readFileSync('public/brand/obj-owl.svg', 'utf8');
const [, vw, vh] = owlSvg.match(/viewBox="0 0 (\d+) (\d+)"/).map(Number);
const inner = owlSvg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
// owl placed in a box of height `h` centred at (cx, cy)
const owlAt = (cx, cy, h) => { const s = h / vh; return `<g transform="translate(${cx - (vw * s) / 2} ${cy - h / 2}) scale(${s})">${inner}</g>`; };

// the web icon (favicon / PWA "any"): rounded forest square
const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="${FOREST}"/>${owlAt(256, 256, 400)}</svg>`;
fs.writeFileSync('public/icons/icon.svg', iconSvg);
const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${FOREST}"/>${owlAt(256, 256, 300)}</svg>`;

const R = 'android/app/src/main/res/';
const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const jobs = [
  { out: 'public/icons/icon-192.png', svg: iconSvg, w: 192, h: 192 },
  { out: 'public/icons/icon-512.png', svg: iconSvg, w: 512, h: 512 },
  { out: 'public/icons/icon-maskable-512.png', svg: maskSvg, w: 512, h: 512 },
];
for (const [d, k] of Object.entries(dens)) {
  jobs.push({ out: `${R}mipmap-${d}/ic_launcher.png`, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="${FOREST}"/>${owlAt(24, 24, 38)}</svg>`, w: 48 * k, h: 48 * k });
  jobs.push({ out: `${R}mipmap-${d}/ic_launcher_round.png`, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="24" fill="${FOREST}"/>${owlAt(24, 24, 34)}</svg>`, w: 48 * k, h: 48 * k });
  // adaptive foreground: 108dp canvas, the owl inside the 66dp safe circle
  jobs.push({ out: `${R}mipmap-${d}/ic_launcher_foreground.png`, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">${owlAt(54, 54, 62)}</svg>`, w: 108 * k, h: 108 * k });
}
const struct = (p) => { const b = fs.readFileSync(p); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
for (const f of fs.readdirSync(R).filter((x) => x.startsWith('drawable'))) {
  const p = `${R}${f}/splash.png`;
  if (!fs.existsSync(p)) continue;
  const [w, h] = struct(p);
  const m = Math.min(w, h);
  const oh = m * 0.42, cy = h / 2 - m * 0.08;
  jobs.push({ out: p, w, h, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${FOREST}"/>${owlAt(w / 2, cy, oh)}
    <text x="${w / 2}" y="${cy + oh / 2 + m * 0.13}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${m * 0.11}" fill="${OFF}" letter-spacing="${m * 0.004}">OBJ</text>
    <text x="${w / 2}" y="${cy + oh / 2 + m * 0.18}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${m * 0.04}" fill="${OFF}" fill-opacity=".82" letter-spacing="${m * 0.002}">Ohad Avraham Birding Journal</text>
    <text x="${w / 2}" y="${cy + oh / 2 + m * 0.245}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${m * 0.045}" fill="${AMBER}" direction="rtl">יומן צפרות אוהד</text></svg>` });
}
(async () => {
  const b = await chromium.launch(); const page = await b.newPage();
  for (const j of jobs) {
    await page.setViewportSize({ width: Math.round(j.w), height: Math.round(j.h) });
    await page.setContent(`<html><body style="margin:0;background:transparent">${j.svg.replace('<svg ', `<svg width="${j.w}" height="${j.h}" `)}</body></html>`);
    await page.screenshot({ path: j.out, omitBackground: true, clip: { x: 0, y: 0, width: Math.round(j.w), height: Math.round(j.h) } });
  }
  console.log('rendered', jobs.length);
  await b.close();
})();

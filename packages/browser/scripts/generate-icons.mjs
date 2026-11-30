/**
 * Renders the extension's icons from the master mark (packages/web/public/brand/awaitful-mark.svg):
 * the same slash and caret, the same ground and signal colours.
 *
 * One deliberate difference from the brand set, whose files carry no rounded corners because the
 * platform masks its own shape: a browser toolbar does not, and a hard-cornered dark square reads as
 * a hole in it. So the tile is rounded here, at the usage site, as the brand README asks.
 *
 * The 128px icon keeps a 16px transparent margin, as the Chrome Web Store asks for its listing icon,
 * so the artwork is 96px; the toolbar sizes fill their square, and so does the 300px logo Microsoft
 * Edge Add-ons asks for beside the package (store/logo-300.png), which is not in the extension.
 *
 *     pnpm --filter @awaitful/browser icons
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const OUT = path.join(import.meta.dirname, '..', 'public', 'icon');
const STORE = path.join(import.meta.dirname, '..', 'store');
const GROUND = '#163300';
const SIGNAL = '#9FE870';

function svg(margin) {
  const tile = 512 - margin * 2;
  // Rounded like an app icon, relative to the tile so every size keeps the same proportions.
  const radius = Math.round(tile * 0.22);
  // The master fills the square at 1.4; a little smaller here, so the strokes keep their distance
  // from the rounded corners.
  const scale = (1.25 * tile) / 512;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect x="${margin}" y="${margin}" width="${tile}" height="${tile}" rx="${radius}" fill="${GROUND}"/>
  <g transform="translate(256 256) scale(${scale}) translate(-257.5 -220)" fill="none" stroke="${SIGNAL}" stroke-width="60" stroke-linecap="round" stroke-linejoin="round">
    <line x1="140" y1="335" x2="250" y2="105"/>
    <polyline points="255,335 315,210 375,335"/>
  </g>
</svg>`;
}

mkdirSync(OUT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const margin = size === 128 ? 64 : 0; // 16px of 128, in the 512 viewBox
  await sharp(Buffer.from(svg(margin)), { density: 384 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, `${size}.png`));
  console.log(`icon/${size}.png`);
}

await sharp(Buffer.from(svg(0)), { density: 384 })
  .resize(300, 300)
  .png({ compressionLevel: 9 })
  .toFile(path.join(STORE, 'logo-300.png'));
console.log('store/logo-300.png');

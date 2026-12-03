// Renders frames.html into the store screenshots: five sRGB PNGs, exactly 1280 x 800, no
// transparency (what the Chrome Web Store, Edge Add-ons and Firefox Add-ons all take).
//
//   node packages/browser/store/screenshots/frames/render.mjs [outDir]
//
// Needs Google Chrome installed. Each frame is drawn at twice the size and halved in one resample
// by `sips` (macOS), the way listing.md asks captures to be made. outDir defaults to
// packages/browser/store/screenshots.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, extname, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../../..');
const outDir = resolve(process.argv[2] ?? join(here, '..'));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FRAMES = [[1, 'answer'], [2, 'sites'], [3, 'link'], [4, 'popup'], [5, 'privacy']];

for (const f of ['chatgpt', 'claude', 'gemini', 'grok', 'welcome', 'chrome-popup', 'chrome-popup-privacy']) {
  if (!existsSync(join(here, 'src', `${f}.png`))) {
    console.error(`Missing src/${f}.png. Make the sources first (listing.md, Images).`);
    process.exit(1);
  }
}

const types = { '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const file = join(repo, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(repo) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(0);
await new Promise((r) => server.once('listening', r));
const port = server.address().port;

const profile = mkdtempSync(join(tmpdir(), 'frames-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--force-color-profile=srgb', '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((r, j) => {
  let buf = '';
  chrome.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\S+)/); if (m) r(m[1]); });
  setTimeout(() => j(new Error('Chrome did not start')), 15000);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = new WebSocket(wsUrl);
await new Promise((r) => (browser.onopen = r));
let id = 0;
const pending = new Map();
const errors = [];
browser.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id) pending.get(d.id)?.(d.error ? Promise.reject(new Error(d.error.message)) : d.result);
  else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.text);
  else if (d.method === 'Network.loadingFailed') errors.push(`failed to load: ${d.params.errorText}`);
};
const send = (method, params = {}, sessionId) => new Promise((r) => {
  const i = ++id; pending.set(i, r); browser.send(JSON.stringify({ id: i, method, params, sessionId }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
await page('Page.enable'); await page('Runtime.enable'); await page('Network.enable');
await page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });

for (const [n, name] of FRAMES) {
  await page('Page.navigate', { url: `http://127.0.0.1:${port}/packages/browser/store/screenshots/frames/frames.html?n=${n}` });
  await sleep(300);
  await page('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(async () => { await document.fonts.ready; await Promise.all([...document.images].map(i => i.decode())); })()`,
  });
  await sleep(150);
  const shot = await page('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1280, height: 800, scale: 1 } });
  const big = join(profile, `${n}.png`);
  const out = join(outDir, `${n}-${name}.png`);
  writeFileSync(big, Buffer.from(shot.data, 'base64'));
  // Halve in one resample, then go through JPEG-free PNG re-encode without an alpha channel.
  execFileSync('sips', ['-z', '800', '1280', '-s', 'format', 'png', '-s', 'formatOptions', 'best',
    '--matchTo', '/System/Library/ColorSync/Profiles/sRGB Profile.icc', big, '--out', out], { stdio: 'ignore' });
  console.log(out);
}

if (errors.length) { console.error('Page errors:\n  ' + errors.join('\n  ')); process.exitCode = 1; }
browser.close(); server.close();
chrome.kill();
await new Promise((r) => chrome.once('exit', r));
rmSync(profile, { recursive: true, force: true, maxRetries: 5 });

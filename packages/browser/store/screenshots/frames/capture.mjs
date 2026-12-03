// Captures the store screenshots' sources from a real Chrome into ./src, which git ignores: a raw
// capture can show an address or a name. render.mjs then frames them.
//
//   1. Start Chrome with a profile of its own, open to DevTools on port 9222:
//        open -na "Google Chrome" --args --user-data-dir="$HOME/Library/Application Support/Awaitful Shots" \
//          --remote-debugging-port=9222 --no-first-run
//      In it: Awaitful from the Chrome Web Store, linked, every AI chat site turned on, and each site
//      signed in, in a tab of its own.
//   2. node packages/browser/store/screenshots/frames/capture.mjs chatgpt|claude|gemini|grok [holdMs] [question]
//      node packages/browser/store/screenshots/frames/capture.mjs popup [extensionId]
//
// A chat capture brings the site's tab to the front, asks it one neutral question at 1280 x 800, twice
// the size, in the light theme, and captures the page once the line has been up for holdMs while the AI
// is still answering. The line's dots are held at three and the chat box is left unfocused, so every
// site shows the same moment and no caret. The question goes from the signed-in account and stays in its
// history. Only the page's structure is read: where the line and the chat box are, saved beside the
// capture as <site>.json for frames.html's crops.
//
// A popup capture opens the popup page in a tab, 360 px wide at twice the size, and captures the main
// view and What leaves your browser: chrome-popup.png and chrome-popup-privacy.png.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'src');
const STORE_ID = 'lmeahlaebcchgiphmjfapeiliicdidbj';
const QUESTION = 'Write a warm, detailed note inviting my neighbours to a garden party this Saturday.';

// The chat box and the site's own sign that it is still answering, as src/sites/builtIn.ts has them:
// change them together.
const SITES = {
  chatgpt: {
    url: 'https://chatgpt.com/',
    box: '[data-app-shell-active-page="true"] form[data-chatgpt-composer]',
    answering: 'button[data-testid="stop-button"], [data-app-shell-active-page="true"] form button[aria-label="Stop"]',
  },
  claude: {
    url: 'https://claude.ai/new',
    box: '[data-cds="ChatComposer"] > div',
    answering: '[data-is-streaming="true"], [data-perf-row-streaming="true"]',
  },
  gemini: {
    url: 'https://gemini.google.com/app',
    box: 'input-area-v2',
    answering: 'model-response .markdown[aria-busy="true"], .send-button.stop',
  },
  grok: {
    url: 'https://grok.com/',
    box: 'form[data-composer]',
    answering: 'button[data-testid="composer-stop"]',
  },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** One DevTools connection, to the browser (sessions flattened) or to one page. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) pending.get(d.id)?.(d.error ? { error: d.error } : d.result);
    else listeners.forEach(f => f(d));
  };
  const send = (method, params = {}, sessionId) =>
    new Promise(r => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params, sessionId }));
    });
  const evaluate = async (expression, sessionId) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result?.value;
  return { send, evaluate, on: f => listeners.push(f), close: () => ws.close() };
}

async function chat(name, hold, question) {
  const site = SITES[name];
  const host = new URL(site.url).hostname;
  const tabs = await (await fetch('http://127.0.0.1:9222/json')).json();
  const tab = tabs.find(t => t.type === 'page' && new URL(t.url).hostname === host);
  if (!tab) throw new Error(`No ${host} tab in the Chrome on port 9222.`);
  const page = await connect(tab.webSocketDebuggerUrl);

  const dots = new Map();
  page.on(d => {
    const a = d.method === 'Animation.animationStarted' && d.params.animation;
    if (a?.name?.startsWith('awaitful-dot-')) dots.set(a.name, a.id);
  });
  // A tab behind another is hidden, and the line shows only on a page on screen.
  await page.send('Page.bringToFront');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.send('Page.navigate', { url: site.url });
  await sleep(6000);
  await page.send('Animation.enable');

  const box = `[...document.querySelectorAll(${JSON.stringify(site.box)})].find(e => e.getBoundingClientRect().width > 0)`;
  const typed = await page.evaluate(`(() => {
    const input = [...(${box})?.querySelectorAll('[contenteditable="true"], textarea') ?? []].find(e => e.getBoundingClientRect().width > 0);
    if (!input) return false;
    input.focus();
    return true;
  })()`);
  if (!typed) throw new Error(`No chat box on ${host}: signed out, or the page changed (src/sites/README.md).`);
  await page.send('Input.insertText', { text: question });
  await sleep(600);
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  const STATE = `(() => {
    const line = document.querySelector('awaitful-line');
    const at = k => Number(line?.style.getPropertyValue('--awaitful-' + k));
    const r = (${box})?.getBoundingClientRect();
    return JSON.stringify({
      answering: !!document.querySelector(${JSON.stringify(site.answering)}),
      shown: !!line?.hasAttribute('data-awaitful-shown'),
      line: line ? { left: at('left'), top: at('top'), width: at('width'), height: 36 } : null,
      box: r ? { left: r.x, top: r.y, width: r.width, height: r.height } : null,
    });
  })()`;
  const start = Date.now();
  let shownAt = 0;
  try {
    while (Date.now() - start < 60_000) {
      const now = JSON.parse(await page.evaluate(STATE));
      shownAt = now.shown ? shownAt || Date.now() : 0;
      if (shownAt && Date.now() - shownAt >= hold) {
        // Three dots of four: 65% to 80% into their cycle (lineStyles.ts, DOTS_MS 2000).
        const ids = [1, 2, 3, 4].map(n => dots.get(`awaitful-dot-${n}`)).filter(Boolean);
        if (ids.length === 4) {
          await page.send('Animation.setPaused', { animations: ids, paused: true });
          await page.send('Animation.seekAnimations', { animations: ids, currentTime: 1450 });
        }
        await page.evaluate('document.activeElement?.blur?.()');
        await sleep(160);
        const at = JSON.parse(await page.evaluate(STATE));
        const shot = await page.send('Page.captureScreenshot', { format: 'png' });
        if (ids.length === 4) await page.send('Animation.setPaused', { animations: ids, paused: false });
        if (!at.shown || !at.answering) {
          throw new Error(`The answer ended before the capture: ask for a longer one, or a shorter holdMs than ${hold}.`);
        }
        writeFileSync(join(OUT, `${name}.png`), Buffer.from(shot.data, 'base64'));
        writeFileSync(join(OUT, `${name}.json`), JSON.stringify({ line: at.line, box: at.box }, null, 1) + '\n');
        console.log(`src/${name}.png`, JSON.stringify({ line: at.line, box: at.box }));
        return;
      }
      await sleep(150);
    }
    throw new Error('The line did not come up within a minute: is the site turned on, and the extension linked?');
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
    await page.send('Emulation.setEmulatedMedia', { features: [] });
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    page.close();
  }
}

async function popup(extensionId) {
  const { webSocketDebuggerUrl } = await (await fetch('http://127.0.0.1:9222/json/version')).json();
  const browser = await connect(webSocketDebuggerUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', background: true });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  const size = height => send('Emulation.setDeviceMetricsOverride', { width: 360, height, deviceScaleFactor: 2, mobile: false });
  try {
    await size(640);
    await send('Page.navigate', { url: `chrome-extension://${extensionId}/popup.html` });
    await sleep(2500);
    const shoot = async name => {
      await size(Math.max(640, await browser.evaluate('document.documentElement.scrollHeight', sessionId)));
      await sleep(400);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT, `${name}.png`), Buffer.from(shot.data, 'base64'));
      console.log(`src/${name}.png`);
    };
    await shoot('chrome-popup');
    const opened = await browser.evaluate(
      `(() => { const b = [...document.querySelectorAll('button, a')].find(e => e.textContent.trim().startsWith('What leaves your browser')); b?.click(); return !!b; })()`,
      sessionId,
    );
    if (!opened) throw new Error('No "What leaves your browser" in the popup: wrong extension id, or not loaded.');
    await sleep(800);
    await shoot('chrome-popup-privacy');
  } finally {
    await browser.send('Target.closeTarget', { targetId });
    browser.close();
  }
}

const [what, a, b] = process.argv.slice(2);
try {
  if (what === 'popup') await popup(a ?? STORE_ID);
  else if (SITES[what]) await chat(what, Number(a ?? 1500), b ?? QUESTION);
  else throw new Error(`Capture what? ${Object.keys(SITES).join(', ')} or popup.`);
  process.exit(0);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

import { expect, test, type Page } from '@playwright/test';
import {
  ADVERTISER,
  answer,
  answeringOnLoad,
  emptySlate,
  launchExtension,
  link,
  lineOn,
  lineStatus,
  lineText,
  openChat,
  restartBackground,
  siteOf,
  SITES,
  slate,
  startServer,
  type Extension,
  type Server,
} from './support';
import { LINE_ROOM } from '../src/line/size';
import { BUILT_IN } from '../src/sites/builtIn';

/**
 * The sponsored line as a person meets it, end to end: the built extension in Chromium, on synthetic
 * pages at the four sites' hostnames under each site's content security policy (Gemini's Trusted Types
 * included), talking to a stand-in server. What each test proves is in its name.
 */

test.describe.configure({ mode: 'serial' });

/** The chat box the line sits above on a site: its first built-in layout's, which each synthetic page follows. */
function chatBoxOf(site: (typeof SITES)[number]['site']): string {
  const selector = BUILT_IN[site].layouts[0]?.chatBox[0];
  if (!selector) throw new Error(`No chat box for ${site}`);
  return selector;
}

let server: Server;
let extension: Extension;
/** Each test links again under a token of its own, which also forgets what the last test queued. */
let tokens = 0;

test.beforeAll(async () => {
  server = await startServer();
  extension = await launchExtension();
});

test.afterAll(async () => {
  await extension?.context.close();
  await server?.close();
});

test.beforeEach(async () => {
  server.state.slate = slate(String(++tokens).padStart(16, '0'));
  server.state.refuseToken = false;
  server.state.killed = false;
  // No site settings saved at Awaitful: every site on, with its built-in selectors.
  server.state.siteRecipes = undefined;
  server.state.siteRecipesRequests = [];
  // Lines as a fresh install has them, whatever a test before did with the popup's pause.
  await extension.worker.evaluate(() => Promise.all([chrome.storage.local.remove('linesPaused'), chrome.storage.local.remove('siteRecipes')]));
  await link(extension.worker, `token-${tokens}`);
});

for (const { site, agent } of SITES) {
  test(`${site}: the line goes up while the AI answers, earns one view after five seconds in view, and comes down after`, async () => {
    const page = await openChat(extension.context, site);
    await answer(page, site, true);
    await expect.poll(() => lineOn(page)).toBe('shown');
    expect(await lineText(page)).toContain('Ads via Awaitful');
    // One bar, exactly the chat box's width, from its left edge.
    const across = await page.evaluate(
      selectors => selectors.map(selector => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box ? [Math.round(box.left), Math.round(box.width)] : undefined;
      }),
      ['awaitful-line', chatBoxOf(site)],
    );
    expect(across[0]).toBeDefined();
    expect(across[0]).toEqual(across[1]);
    // And the bar itself reaches both ends: its element takes no clicks, so only the bar makes the line
    // what the page's own hit testing finds there.
    const ends = await page.evaluate(selector => {
      const line = document.querySelector('awaitful-line');
      const chat = document.querySelector(selector)?.getBoundingClientRect();
      const bar = line?.getBoundingClientRect();
      if (!line || !chat || !bar) return undefined;
      const y = bar.top + bar.height / 2;
      return [chat.left + 4, chat.right - 4].map(x => document.elementsFromPoint(x, y)[0] === line);
    }, chatBoxOf(site));
    expect(ends).toEqual([true, true]);

    // Events go out every few seconds; the view counts once the line has been in view for five.
    await expect.poll(() => server.events(site).filter(event => event.type === 'view_threshold_met').length, { timeout: 20_000 }).toBe(1);
    const events = server.events(site);
    expect(events.filter(event => event.type === 'impression_rendered')).toHaveLength(1);
    for (const event of events) {
      expect(event).toMatchObject({ platform: 'browser', placement: 'browser-chat-line', agent, site });
    }
    expect(server.state.slateRequests.at(-1)).toEqual({
      query: { placement: 'browser-chat-line', platform: 'browser' },
      authorization: `Bearer token-${tokens}`,
    });

    await answer(page, site, false);
    await expect.poll(() => lineOn(page)).toBe('none');
    await page.close();
  });
}

test('a page that changes its address without loading, as a new chat does when its first answer starts, keeps the same line', async () => {
  const page = await openChat(extension.context, 'chatgpt.com', '/');
  await answer(page, 'chatgpt.com', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  await page.evaluate(() => history.pushState({}, '', '/c/new-chat'));
  await page.waitForTimeout(2_500);
  expect(await lineOn(page)).toBe('shown');
  await expect.poll(() => server.events('chatgpt.com').filter(event => event.type === 'impression_rendered').length, { timeout: 15_000 }).toBe(1);
  expect(server.state.slateRequests.filter(request => request.authorization === `Bearer token-${tokens}`)).toHaveLength(1);
  await page.close();
});

test('a reload mid-answer takes the line with the page, and the same line comes back while the answer goes on', async () => {
  const page = await openChat(extension.context, 'claude.ai');
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  answeringOnLoad('claude.ai', true);
  try {
    await page.reload();
    await expect.poll(() => lineOn(page), { timeout: 15_000 }).toBe('shown');
  } finally {
    answeringOnLoad('claude.ai', false);
  }
  // One impression throughout: drawn again, never shown or counted as a second one.
  await expect.poll(() => server.events('claude.ai').filter(event => event.type === 'view_threshold_met').length, { timeout: 20_000 }).toBe(1);
  expect(server.events('claude.ai').filter(event => event.type === 'impression_rendered')).toHaveLength(1);
  expect(new Set(server.events('claude.ai').map(event => event.adId)).size).toBe(1);
  await answer(page, 'claude.ai', false);
  await expect.poll(() => lineOn(page)).toBe('none');
  await page.close();
});

test('the line takes the site dark theme, and a house message says it earns nothing', async () => {
  server.state.slate = slate('aaaaaaaaaaaaaaaa', { adId: 'house-creative', unpaid: true });
  const page = await openChat(extension.context, 'claude.ai');
  await page.evaluate(siteOf('claude.ai').dark, true);
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  await expect.poll(() => page.evaluate(() => document.querySelector('awaitful-line')?.getAttribute('data-awaitful-theme'))).toBe('dark');
  expect(await lineText(page)).toMatch(/House message .* earns nothing/);
  await page.close();
});

/** Grok's conversation made long enough to scroll: it leaves its own empty space above the chat box only at its end. */
async function longGrokConversation(page: Page) {
  await page.evaluate(() => {
    const transcript = document.querySelector('.transcript');
    for (let i = 0; i < 30; i++) {
      const message = document.createElement('div');
      message.className = 'm';
      message.textContent = `An earlier message, long enough to wrap across a line or two of the transcript (${i}).`;
      transcript?.prepend(message);
    }
  });
  const toNewest = () =>
    page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="chat-transcript-scroller"]');
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
  await toNewest();
  return { toNewest };
}

test('nothing of the page is ever under the line: a dialog over it, or the conversation scrolled under it, holds it down and stops the clock', async () => {
  const page = await openChat(extension.context, 'grok.com');
  const { toNewest } = await longGrokConversation(page);
  await answer(page, 'grok.com', true);
  // At its end the conversation's own padding leaves empty space above the chat box, and the line goes up there.
  await expect.poll(async () => (await toNewest(), lineOn(page))).toBe('shown');

  await page.evaluate(() => {
    const dialog = document.createElement('div');
    dialog.id = 'dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:50';
    document.body.append(dialog);
  });
  await expect.poll(() => lineOn(page)).toBe('held');
  await page.evaluate(() => document.querySelector('#dialog')?.remove());
  await expect.poll(() => lineOn(page)).toBe('shown');

  await page.evaluate(() => {
    const scroller = document.querySelector('[data-testid="chat-transcript-scroller"]');
    if (scroller) scroller.scrollTop -= 400;
  });
  await expect.poll(() => lineOn(page)).toBe('held');
  // Nothing counts while it is down: no more time reported once what was in flight has gone out.
  const ticks = () => server.events('grok.com').filter(event => event.type === 'view_tick').length;
  await page.waitForTimeout(6_000);
  const held = ticks();
  await page.waitForTimeout(6_000);
  expect(ticks()).toBe(held);
  await page.close();
});

test('a conversation resting just short of where the line goes holds it down steadily, never blinking', async () => {
  const page = await openChat(extension.context, 'grok.com');
  const { toNewest } = await longGrokConversation(page);
  await answer(page, 'grok.com', true);
  await expect.poll(async () => (await toNewest(), lineOn(page))).toBe('shown');

  // Scrolled up just enough that the newest message reaches seven pixels into where the line stays.
  await page.evaluate(() => {
    const scroller = document.querySelector('[data-testid="chat-transcript-scroller"]');
    const bar = document.querySelector('form[data-composer]')?.getBoundingClientRect();
    const messages = document.querySelectorAll('.transcript .m');
    const last = messages[messages.length - 1]?.getBoundingClientRect();
    if (scroller && bar && last) scroller.scrollTop -= bar.top - 44 - last.bottom + 7;
  });
  await expect.poll(() => lineOn(page)).toBe('held');
  const seen: string[] = [];
  for (let sample = 0; sample < 20; sample++) {
    seen.push(await lineOn(page));
    await page.waitForTimeout(100);
  }
  expect(seen.filter(state => state !== 'held')).toEqual([]);
  await page.close();
});

test("on ChatGPT, the line sits in the conversation's empty space and goes down once the answer or a button reaches it", async () => {
  const page = await openChat(extension.context, 'chatgpt.com');
  await answer(page, 'chatgpt.com', true);
  // Over the empty transcript, and the empty row that holds ChatGPT's scroll-to-newest button.
  await expect.poll(() => lineOn(page)).toBe('shown');
  // The button itself is never free space.
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.style.cssText = 'width:640px;height:32px;border-radius:16px';
    document.querySelector('.scroll-row')?.append(button);
  });
  await expect.poll(() => lineOn(page)).toBe('held');
  await page.evaluate(() => document.querySelector('.scroll-row button')?.remove());
  await expect.poll(() => lineOn(page)).toBe('shown');
  // The answer grows down to the chat box: inside its turn, it is the conversation's, not free space.
  await page.evaluate(() => {
    const turn = document.querySelector('#answer');
    for (let i = 0; i < 40; i++) {
      const paragraph = document.createElement('p');
      paragraph.textContent = `More of the answer, a paragraph at a time (${i}).`;
      turn?.append(paragraph);
    }
  });
  await expect.poll(() => lineOn(page)).toBe('held');
  await page.close();
});

test('a room the line cannot go up in closes, and the page is left as it was', async () => {
  const page = await openChat(extension.context, 'claude.ai');
  // Something of the page six pixels into where the line goes, from the start: the room never fits.
  await page.evaluate(() => {
    const chatBox = document.querySelector('[data-cds="ChatComposer"] > div')?.getBoundingClientRect();
    const strip = document.createElement('div');
    strip.style.cssText = `position:fixed;left:0;right:0;top:${(chatBox?.top ?? 0) - 44}px;height:6px;background:#ddd;z-index:1`;
    document.body.append(strip);
  });
  const room = () => page.evaluate(() => document.querySelector('awaitful-line')?.hasAttribute('data-awaitful-room') ?? false);
  await answer(page, 'claude.ai', true);
  await expect.poll(room).toBe(true);
  await expect.poll(async () => (await lineStatus(extension)).tabs.find(tab => tab.site === 'claude.ai')?.reason, { timeout: 6_000 }).toBe('no-room');
  expect(await room()).toBe(false);
  expect(await lineOn(page)).toBe('held');
  await page.close();
});

test('the room grows open above the chat box, made shut first, rather than appearing at its full height', async () => {
  const page = await openChat(extension.context, 'claude.ai');
  // From the moment the line holds its room open, how tall the strip at the start of the composer is,
  // as the page draws each frame.
  await page.evaluate(() => {
    const heights: number[] = [];
    (globalThis as { roomHeights?: number[] }).roomHeights = heights;
    const composer = document.querySelector('[data-cds="ChatComposer"]');
    new MutationObserver((_records, observer) => {
      if (!composer || !document.querySelector('awaitful-line[data-awaitful-room]')) return;
      observer.disconnect();
      const since = performance.now();
      const measure = () => {
        heights.push(parseFloat(getComputedStyle(composer, '::before').height) || 0);
        if (performance.now() - since < 600) requestAnimationFrame(measure);
      };
      measure();
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-awaitful-room'] });
  });
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  await expect.poll(() => page.evaluate(() => (globalThis as { roomHeights?: number[] }).roomHeights?.length ?? 0)).toBeGreaterThan(10);
  const heights = await page.evaluate(() => (globalThis as { roomHeights?: number[] }).roomHeights ?? []);
  // Shut as it opens, then part of the way, then the line's height and its gap.
  expect(heights[0]).toBeLessThan(LINE_ROOM);
  expect(heights.some(height => height > 0 && height < LINE_ROOM), heights.join(', ')).toBe(true);
  expect(heights.at(-1)).toBe(LINE_ROOM);
  await page.close();
});

test('nothing of the page is drawn over the line either, not even the container of the chat box', async () => {
  const page = await openChat(extension.context, 'claude.ai');
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');

  // The chat box's container reaching up over the line and drawn above everything, as a fade above a
  // site's chat box can be: what is under the line is still the chat box's own, but the line is not on top.
  const container = (zIndex: string) =>
    page.evaluate(z => {
      const wrap = document.querySelector<HTMLElement>('.composer-wrap');
      wrap?.style.setProperty('position', 'relative');
      wrap?.style.setProperty('margin-top', '-60px');
      wrap?.style.setProperty('padding-top', '60px');
      wrap?.style.setProperty('z-index', z);
    }, zIndex);
  await container('100');
  await expect.poll(() => lineOn(page)).toBe('held');
  await container('auto');
  await expect.poll(() => lineOn(page)).toBe('shown');
  await page.close();
});

test('a click opens the advertiser in a new tab, from the extension, and counts once', async () => {
  const page = await openChat(extension.context, 'chatgpt.com');
  await answer(page, 'chatgpt.com', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  const box = await page.evaluate(() => {
    const rect = document.querySelector('awaitful-line')!.getBoundingClientRect();
    return { x: rect.x, y: rect.y, height: rect.height };
  });
  const opened = extension.context.waitForEvent('page');
  await page.mouse.click(box.x + 40, box.y + box.height / 2);
  const advertiser = await opened;
  await advertiser.waitForLoadState();
  expect(advertiser.url()).toBe(ADVERTISER);
  await expect.poll(() => server.events('chatgpt.com').filter(event => event.type === 'click').length, { timeout: 15_000 }).toBe(1);
  await page.close();
});

test('one line at a time: a second tab answering waits, says why, and gets the line when the first is done', async () => {
  const first = await openChat(extension.context, 'claude.ai', '/c/first');
  const second = await openChat(extension.context, 'grok.com', '/c/second');
  await answer(first, 'claude.ai', true);
  await expect.poll(() => lineOn(first)).toBe('shown');
  await answer(second, 'grok.com', true);
  await expect.poll(async () => (await lineStatus(extension)).tabs.find(tab => tab.site === 'grok.com')?.reason).toBe('another-tab');
  expect(await lineOn(second)).toBe('none');

  await answer(first, 'claude.ai', false);
  await expect.poll(() => lineOn(second)).toBe('shown');
  await expect.poll(() => lineOn(first)).toBe('none');
  await first.close();
  await second.close();
});

test('no line on a coding page: none there from the start, and none after a move to one within the site', async () => {
  const code = await openChat(extension.context, 'claude.ai', '/code/session');
  await answer(code, 'claude.ai', true);
  await code.waitForTimeout(2_000);
  expect(await lineOn(code)).toBe('none');

  const chat = await openChat(extension.context, 'claude.ai', '/c/chat');
  await chat.evaluate(() => history.pushState({}, '', '/code/moved'));
  await answer(chat, 'claude.ai', true);
  await expect.poll(async () => (await lineStatus(extension)).tabs.some(tab => tab.reason === 'coding-page')).toBe(true);
  expect(await lineOn(chat)).toBe('none');
  await code.close();
  await chat.close();
});

test('no line while the account is not open to it yet, and Diagnostics says so', async () => {
  server.state.slate = emptySlate('gated');
  const page = await openChat(extension.context, 'gemini.google.com');
  await answer(page, 'gemini.google.com', true);
  await expect.poll(async () => (await lineStatus(extension)).tabs.find(tab => tab.site === 'gemini.google.com')?.reason).toBe('gated');
  expect(await lineOn(page)).toBe('none');
  await page.close();
});

test('no line while Awaitful has paused lines, and Diagnostics says so', async () => {
  server.state.killed = true;
  const page = await openChat(extension.context, 'chatgpt.com');
  await answer(page, 'chatgpt.com', true);
  await expect.poll(async () => (await lineStatus(extension)).killed).toBe(true);
  expect(await lineOn(page)).toBe('none');
  await page.close();
});

test('no line while you paused lines in this browser, one taken down the moment you pause, and one back when you resume', async () => {
  const pause = (on: boolean) => extension.worker.evaluate(value => chrome.storage.local.set({ linesPaused: value }), on);
  const page = await openChat(extension.context, 'grok.com');
  await answer(page, 'grok.com', true);
  await expect.poll(() => lineOn(page)).toBe('shown');

  // Paused mid-answer: the line comes down, and Diagnostics says why.
  await pause(true);
  await expect.poll(() => lineOn(page)).toBe('none');
  await expect
    .poll(async () => (await lineStatus(extension)).tabs.find(tab => tab.site === 'grok.com')?.reason)
    .toBe('paused');

  // Resumed while the answer goes on: the line is back for it.
  await pause(false);
  await expect.poll(() => lineOn(page)).toBe('shown');
  await answer(page, 'grok.com', false);
  await page.close();
});

test('a token the server refuses is forgotten, no line goes up, and the popup says the browser was removed', async () => {
  server.state.refuseToken = true;
  const page = await openChat(extension.context, 'grok.com');
  await answer(page, 'grok.com', true);
  await expect
    .poll(() => extension.worker.evaluate(() => chrome.storage.local.get('deviceToken').then(stored => stored['deviceToken'] ?? null)))
    .toBeNull();
  expect(await lineOn(page)).toBe('none');
  const popup = await extension.context.newPage();
  await popup.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await expect(popup.getByText('This browser was removed from your account', { exact: false })).toBeVisible();
  await popup.close();
  await page.close();
});

test('Diagnostics still says why the last answer had no line after the browser stopped the background', async () => {
  server.state.slate = emptySlate('gated');
  const page = await openChat(extension.context, 'gemini.google.com');
  const gemini = async () => (await lineStatus(extension)).tabs.find(tab => tab.site === 'gemini.google.com');
  await answer(page, 'gemini.google.com', true);
  await expect.poll(async () => (await gemini())?.reason).toBe('gated');
  await answer(page, 'gemini.google.com', false);
  await expect.poll(async () => (await gemini())?.state).toBe('idle');

  await restartBackground(extension);
  expect(await gemini()).toMatchObject({ state: 'idle', reason: 'gated' });
  await page.close();
});

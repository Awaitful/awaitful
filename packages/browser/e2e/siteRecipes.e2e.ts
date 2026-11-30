import { expect, test, type Page } from '@playwright/test';
import { roomCss } from '../src/background/lineStyles';
import {
  API_BASE_URL,
  answer,
  launchExtension,
  link,
  lineOn,
  lineStatus,
  openChat,
  slate,
  startServer,
  storedSiteRecipes,
  useSiteRecipes,
  type Extension,
  type Server,
} from './support';

/**
 * Awaitful's site settings end to end (BUILD_PLAN 25G): the built extension asking the stand-in server
 * for them with nothing on the request, a site Awaitful paused, markers only Awaitful names, a room
 * Awaitful moved while a tab was open, and what the rule leaves out of a stylesheet. A change reaches a
 * browser at its next chance once its copy is five minutes old, so each test says how old the copy is
 * and starts the background again, as the browser does after half a minute of quiet.
 */

test.describe.configure({ mode: 'serial' });

let server: Server;
let extension: Extension;
let tokens = 0;

/** Claude paused for everyone. */
const CLAUDE_OFF = { schemaVersion: 1, version: 2, sites: { 'claude.ai': { enabled: false } } };
/** Claude's answers marked by a marker the page never had before, and nothing else. */
const CLAUDE_MARKER = '[data-e2e-writing="true"]';
const CLAUDE_MARKED = { schemaVersion: 1, version: 3, sites: { 'claude.ai': { answering: [CLAUDE_MARKER] } } };

const claudeTab = async () => (await lineStatus(extension)).tabs.find(tab => tab.site === 'claude.ai');
/** The popup, opened at one of its views from its home, as a person would reach it. */
async function popupAt(view: 'AI chat sites' | 'Diagnostics'): Promise<Page> {
  const popup = await extension.context.newPage();
  await popup.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await popup.getByRole('button', { name: view }).click();
  return popup;
}
const kept = async () => (await storedSiteRecipes(extension))?.result;
/** Set or clear the marker only Awaitful names, on Claude's reply. */
const writing = (page: Page, on: boolean) =>
  page.evaluate(value => {
    const reply = document.querySelector('#answer');
    if (value) reply?.setAttribute('data-e2e-writing', 'true');
    else reply?.removeAttribute('data-e2e-writing');
  }, on);

test.beforeAll(async () => {
  server = await startServer();
  extension = await launchExtension();
});

test.afterAll(async () => {
  await extension?.context.close();
  await server?.close();
});

test.beforeEach(async () => {
  server.state.slate = slate(`recipes-${String(++tokens).padStart(8, '0')}`);
  server.state.refuseToken = false;
  server.state.killed = false;
  server.state.siteRecipes = undefined;
  server.state.siteRecipesRequests = [];
  await extension.worker.evaluate(() => Promise.all([chrome.storage.local.remove('linesPaused'), chrome.storage.local.remove('siteRecipes')]));
  await link(extension.worker, `token-recipes-${tokens}`);
});

// Every test here changes what the background goes by: the next starts from built in, with a fresh background.
test.afterEach(async () => {
  await useSiteRecipes(server, extension, undefined);
  server.state.siteRecipesRequests = [];
});

test('asks Awaitful nothing for its site settings before this browser is linked', async () => {
  await link(extension.worker, null);
  await useSiteRecipes(server, extension, CLAUDE_OFF);
  const page = await openChat(extension.context, 'claude.ai');
  await answer(page, 'claude.ai', true);
  await expect.poll(async () => (await claudeTab())?.reason).toBe('not-linked');
  await page.waitForTimeout(1_000);
  expect(server.state.siteRecipesRequests).toEqual([]);
  expect(await storedSiteRecipes(extension)).toBeNull();
  await page.close();
});

test('asks with nothing on the request once linked: no token, no cookie, no query', async () => {
  // A cookie for the server's address, which a request that carried cookies would carry.
  await extension.context.addCookies([{ name: 'session', value: 'not-for-the-extension', url: API_BASE_URL }]);
  try {
    await useSiteRecipes(server, extension, undefined);
    const page = await openChat(extension.context, 'claude.ai');
    // The watcher asking after its site, as the tab starts, is what asks.
    await expect.poll(() => server.state.siteRecipesRequests.length).toBe(1);
    expect(server.state.siteRecipesRequests).toEqual([{ authorization: null, cookie: null, query: {} }]);
    await expect.poll(kept).toBe('none');
    await page.close();
  } finally {
    await extension.context.clearCookies();
  }
});

test('a site Awaitful paused shows no line and asks for none, and the popup says so', async () => {
  await useSiteRecipes(server, extension, CLAUDE_OFF);
  const page = await openChat(extension.context, 'claude.ai');
  await expect.poll(kept).toBe('fetched');
  await answer(page, 'claude.ai', true);
  await expect.poll(async () => (await claudeTab())?.reason).toBe('site-paused');
  await page.waitForTimeout(1_000);
  expect(await lineOn(page)).toBe('none');
  expect(server.state.slateRequests.filter(request => request.authorization === `Bearer token-recipes-${tokens}`)).toEqual([]);

  // Its switch in the popup is still the person's, and says what Awaitful did.
  const sites = await popupAt('AI chat sites');
  const claude = sites.getByRole('listitem').filter({ hasText: 'Claude' });
  await expect(claude).toContainText('On · paused by Awaitful');
  await expect(claude.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await sites.close();
  const diagnostics = await popupAt('Diagnostics');
  await expect(diagnostics.getByText('None in Claude: paused on this site by Awaitful')).toBeVisible();
  await expect(diagnostics.getByText('Claude · paused by Awaitful')).toBeVisible();
  await expect(diagnostics.getByText(/^Version 2 from Awaitful · checked at /)).toBeVisible();
  await diagnostics.close();
  await page.close();
});

test('a site paused while its line is up takes the line down at the next half-minute check', async () => {
  test.setTimeout(120_000);
  // The copy is nearly five minutes old: the line goes up without asking, and a check after it asks.
  await useSiteRecipes(server, extension, undefined, { askedSecondsAgo: 280 });
  const page = await openChat(extension.context, 'claude.ai');
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  expect(server.state.siteRecipesRequests).toEqual([]);

  server.state.siteRecipes = CLAUDE_OFF;
  await expect.poll(() => lineOn(page), { timeout: 60_000 }).toBe('none');
  expect(server.state.siteRecipesRequests).toHaveLength(1);
  expect((await claudeTab())?.reason).toBe('site-paused');
  await page.close();
});

test('a marker only Awaitful names makes the line show, and the built-in one it replaced no longer does', async () => {
  await useSiteRecipes(server, extension, CLAUDE_MARKED);
  const page = await openChat(extension.context, 'claude.ai');
  await expect.poll(kept).toBe('fetched');
  await writing(page, true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  await writing(page, false);
  await expect.poll(() => lineOn(page)).toBe('none');
  // The correction replaced the markers whole: Claude's own sign of an answer no longer counts.
  await answer(page, 'claude.ai', true);
  await page.waitForTimeout(1_500);
  expect(await lineOn(page)).toBe('none');
  await page.close();
});

test('a tab already open learns corrected markers once another tab of its site asks', async () => {
  test.setTimeout(90_000);
  // Asked a few seconds short of five minutes ago: the first tab starts without asking.
  await useSiteRecipes(server, extension, undefined, { askedSecondsAgo: 293 });
  const since = Date.now();
  const first = await openChat(extension.context, 'claude.ai', '/c/first');
  await expect.poll(async () => (await claudeTab())?.state).toBe('idle');
  // Whether its tab changes visibility, which would make its watcher ask again by itself.
  await first.evaluate(() => {
    const seen = globalThis as { visibilityChanges?: number };
    seen.visibilityChanges = 0;
    document.addEventListener('visibilitychange', () => (seen.visibilityChanges = (seen.visibilityChanges ?? 0) + 1));
  });
  expect(server.state.siteRecipesRequests).toEqual([]);

  server.state.siteRecipes = CLAUDE_MARKED;
  await first.waitForTimeout(Math.max(0, 9_000 - (Date.now() - since)));
  const second = await openChat(extension.context, 'claude.ai', '/c/second');
  await expect.poll(() => server.state.siteRecipesRequests.length).toBe(1);
  await expect.poll(kept).toBe('fetched');

  await writing(first, true);
  await expect.poll(() => lineOn(first)).toBe('shown');
  // Nothing on the first tab asked by itself: the background told it to.
  expect(await first.evaluate(() => (globalThis as { visibilityChanges?: number }).visibilityChanges)).toBe(0);
  await writing(first, false);
  await first.close();
  await second.close();
});

test('a correction this version cannot use leaves its site on the built-in markers, and Diagnostics says so', async () => {
  await useSiteRecipes(server, extension, {
    schemaVersion: 1,
    version: 5,
    sites: {
      // Part of an attribute's value, and a line break inside one: neither is a plain selector, and
      // neither ever matches these pages, so a line shows only if the built-in markers are the ones used.
      'claude.ai': { answering: ['[data-is-streaming^="x"]'] },
      'grok.com': { answering: ['[aria-label="Stop\nmodel response"]'] },
    },
  });
  const page = await openChat(extension.context, 'claude.ai');
  await expect.poll(kept).toBe('fetched');
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  await answer(page, 'claude.ai', false);
  await page.close();

  const grok = await openChat(extension.context, 'grok.com');
  await answer(grok, 'grok.com', true);
  await expect.poll(() => lineOn(grok)).toBe('shown');
  await answer(grok, 'grok.com', false);
  await grok.close();

  const diagnostics = await popupAt('Diagnostics');
  await expect(diagnostics.getByText("Built in for Claude and Grok: this version cannot use Awaitful's")).toBeVisible();
  await diagnostics.close();
});

test('a room moved while a tab is open opens in its new place, and its old place stays shut', async () => {
  const page = await openChat(extension.context, 'claude.ai');
  /** The strip a room makes at the start of an element: whether it is drawn, and how tall. */
  const strip = (selector: string) =>
    page.evaluate(target => {
      const element = document.querySelector(target);
      if (!element) return undefined;
      const before = getComputedStyle(element, '::before');
      return { content: before.content, height: before.height };
    }, selector);
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  expect(await strip('[data-cds="ChatComposer"]')).toEqual({ content: '""', height: '44px' });
  await answer(page, 'claude.ai', false);
  await expect.poll(() => lineOn(page)).toBe('none');

  // Awaitful moves Claude's room out to the composer's wrapper, while the tab stays open with the old styles.
  await useSiteRecipes(server, extension, {
    schemaVersion: 1,
    version: 6,
    sites: { 'claude.ai': { layouts: [{ chatBox: ['[data-cds="ChatComposer"] > div'], room: { target: '.composer-wrap', at: 'start' } }] } },
  });
  // A line goes up without waiting for the settings, so the browser hears of the move first, at its next
  // chance: here another Claude tab starting, which asks.
  const other = await openChat(extension.context, 'claude.ai', '/c/other');
  await expect.poll(kept).toBe('fetched');
  await other.close();
  await answer(page, 'claude.ai', true);
  await expect.poll(() => lineOn(page)).toBe('shown');
  expect(await strip('.composer-wrap')).toEqual({ content: '""', height: '44px' });
  // The old room's rules are still on the page, keyed to a set no line carries now: they draw nothing.
  expect((await strip('[data-cds="ChatComposer"]'))?.content).toBe('none');
  await page.close();
});

test("a room's target the rule allows makes exactly its own rules in a real stylesheet, and one it refuses makes none", async () => {
  // Plain, however they look: a value of spaces, words that read like CSS, and the joins the rule allows.
  const targets = ['[data-close="  "]', 'main [aria-label="display none important"]', '[data-a="-"] > [data-b="_"]'];
  const css = roomCss('0123abcd', [
    ...targets.map(target => ({ chatBox: ['main .box'], room: { target, at: 'start' as const } })),
    // A line break ends the string it is in: the rest would be rules of its own, one of them blanking the page.
    { chatBox: ['main .box'], room: { target: '[x="\n] } body { display: none !important } a {"]', at: 'start' as const } },
  ]);
  const page = await openChat(extension.context, 'grok.com');
  const parsed = await page.evaluate(text => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return { rules: sheet.cssRules.length, body: getComputedStyle(document.body).display };
  }, css);
  // Each room: its shut strip, its open strip, and its reduced-motion block.
  expect(parsed).toEqual({ rules: 3 * targets.length, body: 'block' });
  await page.close();
});

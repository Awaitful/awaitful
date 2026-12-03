import { chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AdEvent, AdSlateResponse, SiteId } from '@awaitful/shared';

/**
 * What the end-to-end tests run on: the production build of the extension (global-setup.ts), linked to
 * a stand-in Awaitful server on this machine, in Chromium, on synthetic pages served at the four sites'
 * real hostnames with each site's content security policy. No request reaches a real site or server.
 */

export const API_PORT = 45917;
export const API_BASE_URL = `http://127.0.0.1:${API_PORT}`;
const PACKAGE = join(import.meta.dirname, '..');
/** The advertiser's page a line links to, on the stand-in server, so the tab a click opens has somewhere to go. */
export const ADVERTISER = `${API_BASE_URL}/advertiser`;
/** Where global-setup.ts builds the extension for these tests, apart from the build you load by hand. */
export const BUILD_OUT_DIR = join(PACKAGE, 'dist-e2e');

/** A served slate with one creative. */
export function slate(id: string, creative: Partial<AdSlateResponse['rotation'][number]> = {}): AdSlateResponse {
  return {
    slateId: `slate-browser-chat-line-${id}`,
    rotation: [{ adId: `ad-${id}`, campaignId: 'campaign', line: 'Ship previews on every pull request', url: ADVERTISER, ...creative }],
    rotateEverySeconds: 30,
    etag: id,
    killswitch: false,
  };
}

/** An empty slate, whose id says why it is empty. */
export const emptySlate = (slateId: 'gated' | 'unlinked' | 'killed'): AdSlateResponse => ({
  slateId,
  rotation: [],
  rotateEverySeconds: 30,
  etag: slateId,
  killswitch: slateId === 'killed',
});

/** The routes the extension calls, answering what a test sets, and keeping every batch of events it is sent. */
export async function startServer() {
  const state = {
    slate: emptySlate('gated') as AdSlateResponse,
    refuseToken: false,
    killed: false,
    batches: [] as Array<{ deviceId: string; events: AdEvent[]; authorization: string | null }>,
    slateRequests: [] as Array<{ query: Record<string, string>; authorization: string | null }>,
    /** Awaitful's site settings document, as the server would serve it: none saved (204) unless a test sets one. */
    siteRecipes: undefined as unknown,
    /** Each ask for them, with what it carried that it should not. */
    siteRecipesRequests: [] as Array<{ authorization: string | null; cookie: string | null; query: Record<string, string> }>,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', API_BASE_URL);
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === '/v1/ad') {
      state.slateRequests.push({ query: Object.fromEntries(url.searchParams), authorization: req.headers.authorization ?? null });
      if (state.refuseToken) return send(401, { error: { code: 'DEVICE_TOKEN_REVOKED' } });
      return send(200, state.killed ? emptySlate('killed') : state.slate);
    }
    if (req.method === 'GET' && url.pathname === '/v1/killswitch') {
      return send(200, state.killed ? { killed: true, reason: 'Paused for a moment.' } : { killed: false });
    }
    if (req.method === 'GET' && url.pathname === '/v1/site-recipes') {
      state.siteRecipesRequests.push({
        authorization: req.headers.authorization ?? null,
        cookie: req.headers.cookie ?? null,
        query: Object.fromEntries(url.searchParams),
      });
      if (state.siteRecipes === undefined) {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(state.siteRecipes));
    }
    if (req.method === 'POST' && url.pathname === '/v1/events') {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const batch = JSON.parse(body) as { deviceId: string; events: AdEvent[] };
      state.batches.push({ ...batch, authorization: req.headers.authorization ?? null });
      return send(202, { received: batch.events.length, accepted: batch.events.length, duplicates: 0 });
    }
    if (req.method === 'GET' && url.pathname === '/advertiser') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><title>Advertiser</title><h1>Advertiser</h1>');
    }
    if (req.method === 'GET' && url.pathname === '/v1/me') return send(200, { email: 'tester@example.org' });
    if (req.method === 'GET' && url.pathname === '/v1/earnings/summary') return send(200, { todayUsd: '0.00', lifetimeUsd: '0.00' });
    send(404);
  });
  await new Promise<void>(resolve => server.listen(API_PORT, '127.0.0.1', resolve));
  return {
    state,
    /**
     * The events sent for one site about the ads being served now. Each test is served ads of its own,
     * so what an earlier test left on its way never counts here.
     */
    events: (site: SiteId) => {
      const ads = new Set(state.slate.rotation.map(creative => creative.adId));
      return state.batches.flatMap(batch => batch.events).filter(event => event.site === site && ads.has(event.adId));
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

export type Server = Awaited<ReturnType<typeof startServer>>;

/** Each site: its synthetic page, its content security policy (as the live site sends it), and how a test makes it answer. */
export const SITES: ReadonlyArray<{
  site: SiteId;
  agent: string;
  file: string;
  csp: string;
  /** Run in the page: start or stop an answer the way the site marks one. */
  answer: (on: boolean) => void;
  /** Run in the page: the site's dark theme on or off. */
  dark: (on: boolean) => void;
}> = [
  {
    site: 'chatgpt.com',
    agent: 'chatgpt-chat',
    file: 'chatgpt.html',
    csp: "base-uri 'none'; object-src 'none'",
    answer: on => {
      const marker = document.querySelector('[data-talvt-turn-state="in_progress"]');
      if (on && !marker) {
        const turn = document.createElement('div');
        turn.setAttribute('data-talvt-turn-state', 'in_progress');
        document.querySelector('[data-app-shell-active-page="true"] .thread')?.append(turn);
      }
      if (!on) marker?.remove();
    },
    dark: on => {
      document.documentElement.className = on ? 'dark' : 'light';
    },
  },
  {
    site: 'claude.ai',
    agent: 'claude-chat',
    file: 'claude.html',
    csp: "script-src 'none'; object-src 'none'; base-uri 'none'; img-src 'self' data: blob: *; font-src 'self'",
    answer: on => document.querySelector('#answer')?.setAttribute('data-is-streaming', on ? 'true' : 'false'),
    dark: on => document.documentElement.setAttribute('data-mode', on ? 'dark' : 'light'),
  },
  {
    site: 'gemini.google.com',
    agent: 'gemini-chat',
    file: 'gemini.html',
    // The strictest of the four: nothing by default, and Trusted Types for every script sink.
    csp: "require-trusted-types-for 'script'; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:",
    answer: on => document.querySelector('#answer .markdown')?.setAttribute('aria-busy', on ? 'true' : 'false'),
    dark: on => {
      const host = document.querySelector('.theme-host');
      host?.classList.toggle('dark-theme', on);
      host?.classList.toggle('light-theme', !on);
    },
  },
  {
    site: 'grok.com',
    agent: 'grok-chat',
    file: 'grok.html',
    csp: "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; font-src 'self'",
    // Send becomes Stop in the chat box while Grok answers, as on the live page.
    answer: on => {
      const form = document.querySelector('form[data-composer]');
      const send = form?.querySelector('[data-testid="chat-submit"]');
      const stop = form?.querySelector('[data-testid="composer-stop"]');
      if (on && !stop) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', 'Stop');
        button.setAttribute('data-testid', 'composer-stop');
        if (send) send.replaceWith(button);
        else form?.append(button);
      }
      if (!on && stop) {
        const button = document.createElement('button');
        button.type = 'submit';
        button.setAttribute('aria-label', 'Send');
        button.setAttribute('data-composer-action', 'send');
        button.setAttribute('data-testid', 'chat-submit');
        stop.replaceWith(button);
      }
    },
    dark: on => {
      document.documentElement.className = on ? 'dark' : 'light';
    },
  },
];

export const siteOf = (site: SiteId) => SITES.find(entry => entry.site === site)!;

/** Sites whose page loads with an answer already being written, as a chat reloaded mid-answer does. */
const loadAnswering = new Set<SiteId>();

/** Serve a site's page from now on with an answer being written as it loads, or not. */
export function answeringOnLoad(site: SiteId, on: boolean): void {
  if (on) loadAnswering.add(site);
  else loadAnswering.delete(site);
}

/** A site's synthetic page, as it loads: Claude's, mid-answer, marks its reply while writing it. */
function pageFor(entry: (typeof SITES)[number]): string {
  const html = readFileSync(join(import.meta.dirname, 'fixtures', entry.file), 'utf8');
  if (!loadAnswering.has(entry.site)) return html;
  if (entry.site !== 'claude.ai') throw new Error(`No mid-answer page for ${entry.site}`);
  return html.replace('<div class="msg" id="answer">', '<div class="msg" id="answer" data-is-streaming="true">');
}

/**
 * The built extension, loaded into Chromium with the four sites granted at install: headless Chromium
 * cannot answer a permission prompt, so a copy moves them from the optional permissions to the granted
 * ones. Everything else is the build as it ships.
 */
export async function launchExtension() {
  const built = join(BUILD_OUT_DIR, 'chrome-mv3');
  const copy = mkdtempSync(join(tmpdir(), 'awaitful-e2e-'));
  cpSync(built, copy, { recursive: true });
  const manifestPath = join(copy, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { host_permissions?: string[]; optional_host_permissions?: string[] };
  manifest.host_permissions = [...(manifest.host_permissions ?? []), ...(manifest.optional_host_permissions ?? [])];
  delete manifest.optional_host_permissions;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
  });
  for (const entry of SITES) {
    await context.route(`https://${entry.site}/**`, route =>
      route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': entry.csp }, body: pageFor(entry) }),
    );
  }
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  // The welcome page a fresh install opens is not part of these tests.
  const welcome = await context.waitForEvent('page', { predicate: page => page.url().includes('welcome.html'), timeout: 5_000 }).catch(() => null);
  await welcome?.close();
  return { context, worker, extensionId };
}

export type Extension = Awaited<ReturnType<typeof launchExtension>>;

/** Awaitful's site settings as the extension last kept them, or null when it keeps none. */
export async function storedSiteRecipes(extension: Extension): Promise<{ received: unknown; checkedAt: number; result: string } | null> {
  return extension.worker.evaluate(() =>
    chrome.storage.local.get('siteRecipes').then(stored => (stored['siteRecipes'] as { received: unknown; checkedAt: number; result: string }) ?? null),
  );
}

/**
 * Awaitful's site settings from now on: the server answers with this document (or, given none, that
 * none is saved), the extension's copy was asked for this long ago (or never), and its background starts
 * again, as after the browser stopped it, so it reads that copy and asks at its next chance once it is
 * five minutes old.
 */
export async function useSiteRecipes(
  server: Server,
  extension: Extension,
  document: unknown,
  { askedSecondsAgo }: { askedSecondsAgo?: number } = {},
): Promise<void> {
  server.state.siteRecipes = document;
  await extension.worker.evaluate(
    ago =>
      ago === null
        ? chrome.storage.local.remove('siteRecipes')
        : chrome.storage.local.set({ siteRecipes: { received: null, checkedAt: Date.now() - ago * 1000, result: 'none' } }),
    askedSecondsAgo ?? null,
  );
  await restartBackground(extension);
}

/** Link the extension, or change its link, as the welcome page does: by storing a device token. */
export async function link(worker: Worker, token: string | null): Promise<void> {
  await worker.evaluate(value => (value ? chrome.storage.local.set({ deviceToken: value }) : chrome.storage.local.remove('deviceToken')), token);
}

/** A chat page on a site, opened in its own tab. */
export async function openChat(context: BrowserContext, site: SiteId, path = '/c/test'): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`https://${site}${path}`);
  return page;
}

/** Start or stop an answer on a page, the way its site marks one. */
export async function answer(page: Page, site: SiteId, on: boolean): Promise<void> {
  await page.evaluate(siteOf(site).answer, on);
}

/** The line on a page: none, up, or held down (on the page, but not shown). */
export async function lineOn(page: Page): Promise<'none' | 'shown' | 'held'> {
  return page.evaluate(() => {
    const line = document.querySelector('awaitful-line');
    if (!line) return 'none';
    return line.hasAttribute('data-awaitful-shown') ? 'shown' : 'held';
  });
}

/** What the background tells Diagnostics, asked from the extension's own popup page. */
export async function lineStatus(extension: Extension): Promise<{
  tabs: Array<{ site: string; state: string; reason?: string }>;
  killed: boolean;
  pendingEvents: number;
}> {
  const popup = await extension.context.newPage();
  await popup.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  const status = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'awaitful:line-status' }));
  await popup.close();
  return status as Awaited<ReturnType<typeof lineStatus>>;
}

/**
 * Stop the extension's background, as the browser does after half a minute of quiet, and start it again
 * the way the browser does, with a message: what it held in memory is gone, its storage is not. The
 * extension's worker is the new one after.
 */
export async function restartBackground(extension: Extension): Promise<void> {
  const page = await extension.context.newPage();
  await page.goto(`chrome-extension://${extension.extensionId}/popup.html`);
  await extension.worker.evaluate(() => void ((globalThis as { stopped?: boolean }).stopped = true));
  const cdp = await extension.context.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await cdp.detach();
  for (let tries = 0; ; tries++) {
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'awaitful:line-status' }));
    const worker = extension.context.serviceWorkers().find(candidate => candidate.url().includes(extension.extensionId));
    const fresh = await worker?.evaluate(() => (globalThis as { stopped?: boolean }).stopped !== true).catch(() => false);
    if (worker && fresh) {
      extension.worker = worker;
      break;
    }
    if (tries === 50) throw new Error('The background did not start again');
    await page.waitForTimeout(100);
  }
  await page.close();
}

/** The text inside the line's closed shadow root, read through the browser's own inspector. */
export async function lineText(page: Page): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: InspectedNode };
  await cdp.detach();
  const line = find(root, node => node.nodeName === 'AWAITFUL-LINE');
  return line ? texts(line).join(' ').replace(/\s+/g, ' ').trim() : '';
}

interface InspectedNode {
  nodeName: string;
  nodeType: number;
  nodeValue: string;
  children?: InspectedNode[];
  shadowRoots?: InspectedNode[];
}

function find(node: InspectedNode, match: (node: InspectedNode) => boolean): InspectedNode | undefined {
  if (match(node)) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const found = find(child, match);
    if (found) return found;
  }
  return undefined;
}

function texts(node: InspectedNode): string[] {
  if (node.nodeType === 3) return [node.nodeValue];
  return [...(node.shadowRoots ?? []), ...(node.children ?? [])].flatMap(texts);
}

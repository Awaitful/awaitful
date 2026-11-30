import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { SiteId } from '@awaitful/shared';
import { syncWatchers, WATCH_SCRIPT, watcherId } from '../background/registration';
import { MAY_WATCH, STOP_WATCHING } from '../content/messages';
import background from '../entrypoints/background';
import { SITES } from '../sites';
import { BUILT_IN } from '../sites/builtIn';

/**
 * The background as the browser starts it: each listener is caught as it is added, then fired the way
 * the browser fires it, so the wiring from event to effect is what is tested.
 */

type Listener = (...args: never[]) => unknown;

/** A browser with these sites granted and these tabs open, recording what the background does to it. */
function startBackground({ granted = [] as SiteId[], tabs = [] as Array<{ id: number; url: string }> } = {}) {
  const listeners: Record<string, Listener[]> = {};
  const event = (name: string) => ({ addListener: (listener: Listener) => void (listeners[name] ??= []).push(listener) });
  const on = new Set<SiteId>(granted);
  const scripts = new Set<string>();
  const effects = { opened: [] as string[], injected: [] as number[], told: [] as Array<{ tabId: number; message: unknown }> };

  const api = fakeBrowser as unknown as Record<string, Record<string, unknown>>;
  Object.assign(api.runtime!, { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') });
  Object.assign(api.permissions!, {
    onAdded: event('added'),
    onRemoved: event('removed'),
    contains: async ({ origins }: { origins: string[] }) =>
      SITES.some(adapter => on.has(adapter.site) && adapter.matches.every(pattern => origins.includes(pattern))),
  });
  Object.assign(api.scripting!, {
    getRegisteredContentScripts: async () => [...scripts].map(id => ({ id })),
    registerContentScripts: async (list: Array<{ id: string }>) => list.forEach(script => scripts.add(script.id)),
    unregisterContentScripts: async ({ ids }: { ids: string[] }) => ids.forEach(id => scripts.delete(id)),
    executeScript: async ({ target, files }: { target: { tabId: number }; files: string[] }) => {
      expect(files).toEqual([WATCH_SCRIPT]);
      effects.injected.push(target.tabId);
      return [];
    },
  });
  Object.assign(api.tabs!, {
    create: async ({ url }: { url: string }) => void effects.opened.push(url),
    query: async ({ url }: { url?: string[] }) =>
      tabs.filter(tab => !url || url.some(pattern => tab.url.startsWith(pattern.slice(0, -1)))),
    sendMessage: async (tabId: number, message: unknown) => void effects.told.push({ tabId, message }),
  });

  background.main();
  const fire = (name: string, ...args: unknown[]) => listeners[name]?.map(listener => (listener as (...a: unknown[]) => unknown)(...args));
  /** Waits for every change the background has queued. */
  const settled = () => syncWatchers();
  return { on, scripts, effects, fire, settled };
}

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the background', () => {
  it('opens the welcome page on a fresh install, and registers the watcher for what is granted', async () => {
    const { fire, effects, scripts, settled } = startBackground({ granted: ['claude.ai'] });
    fire('installed', { reason: 'install' });
    await settled();
    expect(effects.opened).toHaveLength(1);
    expect(effects.opened[0]).toMatch(/\/welcome\.html$/);
    expect([...scripts]).toEqual([watcherId('claude.ai')]);
  });

  it('opens nothing on an update, and registers again what the browser dropped', async () => {
    const { fire, effects, scripts, settled } = startBackground({ granted: ['grok.com'] });
    fire('installed', { reason: 'update' });
    await settled();
    expect(effects.opened).toEqual([]);
    expect([...scripts]).toEqual([watcherId('grok.com')]);
  });

  it('puts the watcher back into open tabs of the sites that are on when it starts', async () => {
    const { effects, settled } = startBackground({
      granted: ['chatgpt.com'],
      tabs: [
        { id: 1, url: 'https://chatgpt.com/c/1' },
        { id: 2, url: 'https://claude.ai/new' },
      ],
    });
    await settled();
    expect(effects.injected).toEqual([1]);
  });

  it('starts a site turned on in its open tabs, from the popup or the browser settings alike', async () => {
    const { fire, on, effects, scripts, settled } = startBackground({ tabs: [{ id: 4, url: 'https://gemini.google.com/app' }] });
    await settled();
    on.add('gemini.google.com');
    fire('added', { origins: ['https://gemini.google.com/*'] });
    await settled();
    expect([...scripts]).toEqual([watcherId('gemini.google.com')]);
    expect(effects.injected).toEqual([4]);
  });

  it("stops a site turned off in every open tab, however it was turned off", async () => {
    const { fire, on, effects, scripts, settled } = startBackground({
      granted: ['claude.ai'],
      tabs: [
        { id: 1, url: 'https://claude.ai/chat/1' },
        { id: 2, url: 'https://example.org/' },
      ],
    });
    fire('installed', { reason: 'update' });
    await settled();
    effects.told.length = 0;
    on.delete('claude.ai');
    fire('removed', { origins: ['https://claude.ai/*'] });
    await settled();
    expect([...scripts]).toEqual([]);
    expect(effects.told).toEqual([
      { tabId: 1, message: { type: STOP_WATCHING, sites: ['claude.ai'] } },
      { tabId: 2, message: { type: STOP_WATCHING, sites: ['claude.ai'] } },
    ]);
  });

  it("answers a watcher's question from its page's site, with that site's markers, and leaves other messages alone", async () => {
    const { fire } = startBackground({ granted: ['claude.ai'] });
    const answers: unknown[] = [];
    const [handled] = fire('message', { type: MAY_WATCH }, { tab: { id: 1 }, url: 'https://claude.ai/chat/1' }, (on: unknown) =>
      answers.push(on),
    ) as unknown[];
    const [ignored] = fire('message', { type: 'awaitful:answer-state', answering: true, visible: true }, { tab: { id: 1 } }, () =>
      answers.push('never'),
    ) as unknown[];
    await vi.waitFor(() => expect(answers).toEqual([{ markers: BUILT_IN['claude.ai'].answering }]));
    expect(handled).toBe(true);
    expect(ignored).toBe(false);

    // A site that is off gets no markers at all.
    fire('message', { type: MAY_WATCH }, { tab: { id: 2 }, url: 'https://grok.com/' }, (on: unknown) => answers.push(on));
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(answers[1]).toBe(false);
  });

  it('asks Awaitful for its site settings as a watcher asks after its site, only once linked and not paused, with nothing on the request', async () => {
    const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', request);
    const watcherAsks = (fire: ReturnType<typeof startBackground>['fire']) =>
      new Promise(resolve => fire('message', { type: MAY_WATCH }, { tab: { id: 1 }, url: 'https://claude.ai/chat/1' }, resolve));
    try {
      // Not linked: the watcher is answered, and nothing is asked of the server.
      const unlinked = startBackground({ granted: ['claude.ai'] });
      await watcherAsks(unlinked.fire);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(request).not.toHaveBeenCalled();

      // Linked, with lines paused: nothing either.
      fakeBrowser.reset();
      await fakeBrowser.storage.local.set({ deviceToken: 'token-1', linesPaused: true });
      const paused = startBackground({ granted: ['claude.ai'] });
      await watcherAsks(paused.fire);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(request).not.toHaveBeenCalled();

      // Linked: one ask, of its own server, with no token, no query and no cookie, and what came is kept.
      fakeBrowser.reset();
      await fakeBrowser.storage.local.set({ deviceToken: 'token-1' });
      const linked = startBackground({ granted: ['claude.ai'] });
      await watcherAsks(linked.fire);
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(request.mock.calls[0]).toEqual(['https://awaitful.test/v1/site-recipes', { headers: { Accept: 'application/json' }, credentials: 'omit' }]);
      await vi.waitFor(async () =>
        expect(await fakeBrowser.storage.local.get('siteRecipes')).toMatchObject({ siteRecipes: { received: null, result: 'none' } }),
      );
      // Asked again straight away, it waits its five minutes.
      await watcherAsks(linked.fire);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

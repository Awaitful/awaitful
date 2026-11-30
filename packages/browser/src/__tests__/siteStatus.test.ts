import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ANSWER_STATE } from '../content/messages';
import {
  ANSWER_WITHIN_MS,
  readSites,
  removeSite,
  requestSite,
  siteStatusText,
  siteTabsText,
  tabStates,
  withPushes,
  type SiteStatus,
} from '../lib/siteStatus';
import { SITES } from '../sites';

/** What the popup shows for each AI chat site, and how a site is turned on and off. */

const api = fakeBrowser as unknown as {
  permissions: { contains: unknown; request: unknown; remove: unknown };
  tabs: { query: unknown; sendMessage: unknown };
};
const chatgpt = SITES.find(adapter => adapter.site === 'chatgpt.com')!;

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('turning a site on', () => {
  it('asks the browser for that one site, and nothing else', async () => {
    const request = vi.fn(async () => true);
    api.permissions.request = request;
    await requestSite(chatgpt);
    expect(request).toHaveBeenCalledWith({ origins: ['https://chatgpt.com/*'] });
  });

  it('each site asks for exactly one host, its own', () => {
    for (const adapter of SITES) {
      expect(adapter.matches).toEqual([`https://${adapter.site}/*`]);
    }
  });
});

describe('turning a site off', () => {
  it('gives the permission back, and leaves stopping its tabs to the background', async () => {
    // The background stops the watchers whichever way a site is turned off, the browser's own
    // settings included (background/registration.ts), so the popup only gives the permission back.
    const remove = vi.fn(async () => true);
    const sendMessage = vi.fn();
    api.permissions.remove = remove;
    api.tabs.sendMessage = sendMessage;

    await removeSite(chatgpt);

    expect(remove).toHaveBeenCalledWith({ origins: ['https://chatgpt.com/*'] });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('readSites', () => {
  /** Open tabs, which the browser hands back by the site asked for. */
  const tabsOpen = (tabs: Array<{ id: number; url: string; discarded?: boolean; frozen?: boolean; status?: string }>) =>
    vi.fn(async ({ url }: { url: string[] }) => tabs.filter(tab => url.some(pattern => tab.url.startsWith(pattern.slice(0, -1)))));

  it("reads each site's switch from the browser, and each of its open tabs' state from its watcher", async () => {
    api.permissions.contains = vi.fn(async ({ origins }: { origins: string[] }) => origins[0] === 'https://chatgpt.com/*');
    api.tabs.query = tabsOpen([
      { id: 1, url: 'https://chatgpt.com/c/1' },
      { id: 2, url: 'https://chatgpt.com/c/2' },
      { id: 5, url: 'https://chatgpt.com/' },
      { id: 7, url: 'https://claude.ai/new' },
    ]);
    api.tabs.sendMessage = vi.fn(async (tabId: number, message: { type: string }, options: unknown) => {
      // The watcher in the tab's top frame, where the chat is.
      expect([message, options]).toEqual([{ type: ANSWER_STATE }, { frameId: 0 }]);
      if (tabId === 1) return { answering: true, visible: true };
      if (tabId === 2) return { answering: false, visible: false };
      throw new Error('Could not establish connection');
    });

    const sites = await readSites();

    const on = sites.find(status => status.adapter.site === 'chatgpt.com')!;
    expect(on.on).toBe(true);
    expect(on.tabs).toEqual([
      { tabId: 1, state: { answering: true, visible: true } },
      { tabId: 2, state: { answering: false, visible: false } },
      { tabId: 5, state: null },
    ]);
    for (const status of sites.filter(status => status.adapter.site !== 'chatgpt.com')) {
      expect(status).toMatchObject({ on: false, tabs: [] });
    }
    // Tabs are looked up only for a site that is on, and only that site's: its chat, less its coding agent's pages.
    expect(api.tabs.query).toHaveBeenCalledTimes(2);
    expect(api.tabs.query).toHaveBeenCalledWith({ url: ['https://chatgpt.com/*'] });
    expect(api.tabs.query).toHaveBeenCalledWith({ url: ['https://chatgpt.com/codex*'] });
  });

  it("leaves out a site's coding-agent pages, which are not its chat", async () => {
    api.permissions.contains = vi.fn(async ({ origins }: { origins: string[] }) => origins[0] === 'https://claude.ai/*');
    api.tabs.query = tabsOpen([
      { id: 1, url: 'https://claude.ai/new' },
      { id: 2, url: 'https://claude.ai/code/session' },
    ]);
    api.tabs.sendMessage = vi.fn(async () => ({ answering: false, visible: true }));
    const claude = (await readSites()).find(status => status.adapter.site === 'claude.ai')!;
    expect(claude.tabs.map(tab => tab.tabId)).toEqual([1]);
  });

  it('counts a sleeping tab as open without asking it, and waits only a moment for a busy one', async () => {
    vi.useFakeTimers();
    api.permissions.contains = vi.fn(async ({ origins }: { origins: string[] }) => origins[0] === 'https://claude.ai/*');
    api.tabs.query = tabsOpen([
      { id: 1, url: 'https://claude.ai/new' },
      { id: 2, url: 'https://claude.ai/chat/a', discarded: true },
      { id: 3, url: 'https://claude.ai/chat/b', frozen: true },
      { id: 4, url: 'https://claude.ai/chat/c' },
    ]);
    // Tab 4 never answers, as a frozen tab without the browser's word for it would not.
    const sendMessage = vi.fn((tabId: number) =>
      tabId === 4 ? new Promise(() => {}) : Promise.resolve({ answering: false, visible: true }),
    );
    api.tabs.sendMessage = sendMessage;

    const reading = readSites();
    await vi.advanceTimersByTimeAsync(ANSWER_WITHIN_MS);
    const claude = (await reading).find(status => status.adapter.site === 'claude.ai')!;
    vi.useRealTimers();

    expect(claude.tabs).toEqual([
      { tabId: 1, state: { answering: false, visible: true } },
      { tabId: 2, state: 'asleep' },
      { tabId: 3, state: 'asleep' },
      { tabId: 4, state: 'asleep' },
    ]);
    expect(sendMessage.mock.calls.map(([tabId]) => tabId)).toEqual([1, 4]);
    // A sleeping tab is still open, and needs no reload: its watcher carries on when it wakes.
    expect(siteTabsText(claude)).toBe('4 tabs open');
  });

  it('asks a page still loading, and counts it as loading only while no watcher answers there', async () => {
    api.permissions.contains = vi.fn(async ({ origins }: { origins: string[] }) => origins[0] === 'https://grok.com/*');
    api.tabs.query = tabsOpen([
      { id: 1, url: 'https://grok.com/', status: 'loading' },
      { id: 2, url: 'https://grok.com/c/1', status: 'unloaded' },
      { id: 3, url: 'https://grok.com/c/2', status: 'complete' },
      // A frame still loading marks a loaded page as loading again, its watcher long since running.
      { id: 4, url: 'https://grok.com/c/3', status: 'loading' },
    ]);
    const sendMessage = vi.fn(async (tabId: number) => {
      if (tabId === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
      return tabId === 4 ? { answering: true, visible: true } : { answering: false, visible: true };
    });
    api.tabs.sendMessage = sendMessage;

    const grok = (await readSites()).find(status => status.adapter.site === 'grok.com')!;

    expect(grok.tabs.map(tab => tab.state)).toEqual([
      'loading',
      'asleep',
      { answering: false, visible: true },
      { answering: true, visible: true },
    ]);
    // The page not yet loaded since the browser started is not asked; every other is.
    expect(sendMessage.mock.calls.map(([tabId]) => tabId)).toEqual([1, 3, 4]);
    // Nothing to reload: the loading page starts its watcher by itself.
    expect(siteTabsText(grok)).toBe('answering now');
    expect(siteTabsText({ ...grok, tabs: grok.tabs.filter(tab => tab.tabId !== 4) })).toBe('3 tabs open');
  });
});

describe('withPushes', () => {
  it("lays what a watcher said since a read began over the read's answer, and nothing said before it", () => {
    const read: SiteStatus[] = [
      {
        adapter: chatgpt,
        on: true,
        tabs: [
          { tabId: 1, state: { answering: false, visible: true } },
          { tabId: 2, state: null },
        ],
      },
    ];
    const pushes = new Map([
      [1, { state: { answering: true, visible: true }, at: 200 }],
      [2, { state: { answering: true, visible: true }, at: 50 }],
    ]);
    expect(withPushes(read, pushes, 100)[0]!.tabs).toEqual([
      { tabId: 1, state: { answering: true, visible: true } },
      { tabId: 2, state: null },
    ]);
  });
});

describe('siteStatusText', () => {
  const status = (on: boolean, states: SiteStatus['tabs'][number]['state'][]): SiteStatus => ({
    adapter: chatgpt,
    on,
    tabs: states.map((state, tabId) => ({ tabId, state })),
  });

  it('says off, on, and what its tabs are doing, the most useful first', () => {
    expect(siteStatusText(status(false, []))).toBe('Off');
    expect(siteStatusText(status(true, []))).toBe('On · no tab open');
    expect(siteStatusText(status(true, [{ answering: false, visible: true }]))).toBe('On · 1 tab open');
    expect(siteStatusText(status(true, [{ answering: false, visible: false }, { answering: false, visible: true }]))).toBe(
      'On · 2 tabs open',
    );
    expect(siteStatusText(status(true, [null, { answering: true, visible: true }]))).toBe('On · answering now');
    expect(siteStatusText(status(true, [null, { answering: false, visible: true }]))).toBe('On · reload 1 tab');
    expect(siteStatusText(status(true, [null, null, { answering: false, visible: true }]))).toBe('On · reload 2 tabs');
    // A page still loading starts its watcher by itself: it is open, not one to reload.
    expect(siteStatusText(status(true, ['loading', { answering: false, visible: true }]))).toBe('On · 2 tabs open');
  });

  it('says when Awaitful has paused a site that is on, instead of what its tabs are doing, and nothing of it for a site that is off', () => {
    const claude = SITES.find(adapter => adapter.site === 'claude.ai')!;
    const paused = new Set(['claude.ai'] as const);
    expect(siteStatusText({ adapter: claude, on: true, tabs: [{ tabId: 1, state: { answering: true, visible: true } }] }, paused)).toBe(
      'On · paused by Awaitful',
    );
    expect(siteStatusText({ adapter: claude, on: false, tabs: [] }, paused)).toBe('Off');
    expect(siteStatusText({ adapter: chatgpt, on: true, tabs: [] }, paused)).toBe('On · no tab open');
  });

  it('lists each tab by site and state for Diagnostics, never by address', () => {
    expect(tabStates([status(true, [{ answering: true, visible: true }, null, 'asleep'])])).toEqual([
      { site: 'chatgpt.com', name: 'ChatGPT', state: 'answering' },
      { site: 'chatgpt.com', name: 'ChatGPT', state: 'not-watching' },
      { site: 'chatgpt.com', name: 'ChatGPT', state: 'asleep' },
    ]);
  });
});

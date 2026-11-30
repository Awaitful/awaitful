import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { SiteId } from '@awaitful/shared';
import type { TabLine } from '../background/lines';
import { ANSWER_STATE, isMessageOfType, MAY_WATCH } from '../content/messages';
import background from '../entrypoints/background';
import { LINE_HIDE, LINE_REPORT } from '../line/messages';
import { LINE_STATUS, readLineStatus } from '../lib/lineStatus';
import { BUILT_IN } from '../sites/builtIn';

/**
 * The background's wiring for the sponsored line (src/entrypoints/background.ts): which messages reach
 * the line, what the popup is told about it, and how a tab that closes or loads another page leaves it.
 * As in background.test.ts, each listener is caught as it is added and fired the way the browser fires
 * it. No device token is stored, so no line goes up, and nothing may ask the server for one.
 */

type Listener = (...args: never[]) => unknown;

/** What a watcher or a line looks like to the browser: this extension's script, in a chat tab's top frame. */
const fromChat = (tabId: number, url = 'https://claude.ai/chat/1') => ({ id: fakeBrowser.runtime.id, tab: { id: tabId }, frameId: 0, url });

const ANSWERING = { type: ANSWER_STATE, answering: true, visible: true };

/** A tab answering in view, with no line because this browser is not linked. */
const unlinked = (tabId: number, site: SiteId = 'claude.ai'): TabLine => ({ tabId, site, state: 'answering', reason: 'not-linked' });

/** A background as the browser starts it, with every chat site's permission granted, or (as by default) none. */
function startBackground({ granted = false } = {}) {
  const listeners: Record<string, Listener[]> = {};
  const event = (name: string) => ({ addListener: (listener: Listener) => void (listeners[name] ??= []).push(listener) });
  const fire = (name: string, ...args: unknown[]) =>
    (listeners[name] ?? []).map(listener => (listener as (...a: unknown[]) => unknown)(...args));
  const told: Array<{ tabId: number; message: unknown; options: unknown }> = [];
  /** Tabs whose page, and its watcher with it, has gone: nothing there answers. */
  const gone = new Set<number>();
  const executeScript = vi.fn(async () => []);
  const request = vi.fn(async () => new Response(null, { status: 500 }));
  vi.stubGlobal('fetch', request);

  const api = fakeBrowser as unknown as Record<string, Record<string, unknown>>;
  Object.assign(api.runtime!, {
    onInstalled: event('installed'),
    onStartup: event('startup'),
    onMessage: event('message'),
    // The popup's question as the browser delivers it, from an extension page in no tab: every listener
    // hears it, the first answer wins, and a listener that keeps the channel open is waited for.
    sendMessage: (message: unknown) =>
      new Promise(resolve => {
        const kept = fire('message', message, { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL('/popup.html') }, resolve);
        if (!kept.includes(true)) resolve(undefined);
      }),
  });
  Object.assign(api.permissions!, { onAdded: event('added'), onRemoved: event('removed'), contains: async () => granted });
  Object.assign(api.scripting!, {
    getRegisteredContentScripts: async () => [],
    registerContentScripts: async () => {},
    unregisterContentScripts: async () => {},
    executeScript,
  });
  Object.assign(api.tabs!, {
    query: async () => [],
    sendMessage: async (tabId: number, message: unknown, options: unknown) => {
      told.push({ tabId, message, options });
      if (gone.has(tabId)) throw new Error('Could not establish connection. Receiving end does not exist.');
      // The tab's watcher, asked what it sees, sees an answer being written in view.
      return isMessageOfType(message, ANSWER_STATE) ? { answering: true, visible: true } : undefined;
    },
    onRemoved: event('tab-removed'),
    onUpdated: event('tab-updated'),
  });
  Object.assign(api.alarms!, { onAlarm: event('alarm') });

  background.main();
  /** What the popup is told, read the way the popup reads it. */
  const tabs = async () => (await readLineStatus())?.tabs;
  return { fire, told, gone, executeScript, request, tabs };
}

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the background's line", () => {
  it("hears an answer in a chat tab's top frame, and unlinked puts nothing in the page and asks the server nothing", async () => {
    const { fire, tabs, executeScript, request } = startBackground({ granted: true });
    // Its site is on, so its watcher asking after it is answered with its markers, which is where the
    // site settings would be asked for once linked: unlinked, they are not.
    const answer = new Promise(resolve => fire('message', { type: MAY_WATCH }, fromChat(5), resolve));
    expect(await answer).toEqual({ markers: [...BUILT_IN['claude.ai'].answering] });
    fire('message', ANSWERING, fromChat(5), () => {});
    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(5)]));
    expect(executeScript).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("hears only this extension's scripts, in the top frame of a tab on a chat site", async () => {
    const { fire, tabs } = startBackground();
    const ignored = [
      { ...fromChat(1), frameId: 3 },
      { ...fromChat(2), url: 'https://example.org/' },
      { ...fromChat(3), url: 'https://claude.ai.example.net/chat/1' },
      { ...fromChat(4), url: fakeBrowser.runtime.getURL('/welcome.html') },
      { id: fakeBrowser.runtime.id, frameId: 0, url: 'https://claude.ai/chat/1' },
      { ...fromChat(6), id: 'another-extension-id' },
    ];
    const kept = ignored.flatMap(sender => fire('message', ANSWERING, sender, () => {}));
    // None of them is answered, so none of them is left waiting on a reply.
    expect(kept).not.toContain(true);
    expect(await tabs()).toEqual([]);

    // The same message from a chat tab's top frame is heard, and the line takes each change in turn,
    // so by the time this one has been through it, any of those it had heard would show too.
    fire('message', ANSWERING, fromChat(9), () => {});
    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(9)]));
  });

  it("tells the popup each chat tab's line, whether Awaitful has stopped lines, the events waiting to be sent, and the site settings", async () => {
    const { fire } = startBackground();
    const replies: unknown[] = [];
    const kept = fire('message', { type: LINE_STATUS }, { id: fakeBrowser.runtime.id }, (reply: unknown) => replies.push(reply));
    // The answer follows once the background has read its storage, so it keeps the channel open for it.
    expect(kept).toContain(true);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    // Where the site settings came from too: built in, never asked, since this browser is not linked.
    const status = { tabs: [], killed: false, pendingEvents: 0, siteSettings: { paused: [], corrected: [], builtInFor: [], newer: false } };
    expect(replies[0]).toEqual(status);
    expect(await readLineStatus()).toEqual(status);
  });

  it("takes down a line it did not put up when that line reports, and asks the tab's watcher what it sees", async () => {
    const { fire, told, tabs } = startBackground();
    // A line an earlier run of the background put up, before the browser stopped it.
    fire('message', { type: LINE_REPORT, impression: 'imp-earlier', kind: 'shown' }, fromChat(5), () => {});
    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(5)]));
    expect(told).toEqual([
      { tabId: 5, message: { type: LINE_HIDE, impression: 'imp-earlier' }, options: { frameId: 0 } },
      { tabId: 5, message: { type: ANSWER_STATE }, options: { frameId: 0 } },
    ]);
  });

  it('tells the popup, after the browser stopped and started it again, what it showed before', async () => {
    const first = startBackground();
    first.fire('message', ANSWERING, fromChat(5), () => {});
    await vi.waitFor(async () => expect(await first.tabs()).toEqual([unlinked(5)]));

    // A new run of the background, with nothing heard from any tab yet: its very first answer says so.
    const next = startBackground();
    expect(await next.tabs()).toEqual([{ tabId: 5, site: 'claude.ai', state: 'idle', reason: 'not-linked' }]);
  });

  it('forgets a tab once it closes, and only that tab', async () => {
    const { fire, tabs } = startBackground();
    fire('message', ANSWERING, fromChat(5), () => {});
    fire('message', ANSWERING, fromChat(6, 'https://grok.com/c/1'), () => {});
    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(5), unlinked(6, 'grok.com')]));

    fire('tab-removed', 5, { windowId: 1, isWindowClosing: false });

    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(6, 'grok.com')]));
  });

  it('asks a tab that says it is loading what it sees, a moment later: one whose page went is forgotten, one whose page only changed its address is kept', async () => {
    const { fire, tabs, gone } = startBackground();
    fire('message', ANSWERING, fromChat(5), () => {});
    fire('message', ANSWERING, fromChat(6), () => {});
    fire('message', ANSWERING, fromChat(7), () => {});
    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(5), unlinked(6), unlinked(7)]));

    // Chrome says "loading" both when a page only changes its address and when it loads another one.
    gone.add(6);
    fire('tab-updated', 5, { status: 'loading', url: 'https://claude.ai/chat/2' }, { id: 5 });
    fire('tab-updated', 6, { status: 'loading' }, { id: 6 });
    fire('tab-updated', 7, { status: 'complete' }, { id: 7 });

    await vi.waitFor(async () => expect(await tabs()).toEqual([unlinked(5), unlinked(7)]), { timeout: 4_000 });
  });
});

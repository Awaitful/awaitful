import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { SiteId } from '@awaitful/shared';
import {
  mayWatchListener,
  registrationPlan,
  restartAfterLoad,
  siteOfSender,
  sitesTurnedOff,
  sitesTurnedOn,
  syncWatchers,
  WATCH_SCRIPT,
  watchAgain,
  watcherId,
  watcherScript,
  watchOpenTabs,
  type Registered,
} from '../background/registration';
import { MAY_WATCH, STOP_WATCHING, WATCH_AGAIN, type MayWatchReply } from '../content/messages';
import { SITES, type SiteAdapter } from '../sites';

/**
 * The watcher is registered for exactly the sites the browser has granted: the permission is the switch.
 * The fake browser leaves permissions and scripting to the test, so each test says what is granted.
 */

const byId = (site: SiteId) => SITES.find(adapter => adapter.site === site)!;

/** Whether a page address is one a match pattern covers, as the browser matches them. */
function covers(pattern: string, url: string): boolean {
  const pieces = pattern.split('*').map(piece => piece.replace(/[.?+^$()[\]{}|\\/]/g, '\\$&'));
  return new RegExp(`^${pieces.join('.*')}$`).test(url);
}

/**
 * A browser where `granted` sites are allowed and `registered` watchers already exist, each as this
 * version registers it unless given in full (an earlier version's, say).
 */
function browserWith({ granted = [] as SiteId[], registered = [] as Array<string | Registered> } = {}) {
  const scripts = new Map<string, Registered>(
    registered.map(entry => {
      if (typeof entry !== 'string') return [entry.id, entry];
      const adapter = SITES.find(site => watcherId(site.site) === entry);
      return [entry, adapter ? watcherScript(adapter) : { id: entry }];
    }),
  );
  const api = fakeBrowser as unknown as {
    permissions: { contains: unknown };
    scripting: { getRegisteredContentScripts: unknown; registerContentScripts: unknown; unregisterContentScripts: unknown; executeScript: unknown };
    tabs: { query: unknown };
  };
  api.permissions.contains = vi.fn(async ({ origins }: { origins: string[] }) =>
    granted.some(site => byId(site).matches.every(pattern => origins.includes(pattern))),
  );
  const register = vi.fn(async (list: Registered[]) => {
    for (const script of list) {
      if (scripts.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`);
      scripts.set(script.id, script);
    }
  });
  const unregister = vi.fn(async ({ ids }: { ids: string[] }) => ids.forEach(id => scripts.delete(id)));
  // Reported as Chrome reports them: each file without its leading slash.
  api.scripting.getRegisteredContentScripts = vi.fn(async () =>
    [...scripts.values()].map(script => (script.js ? { ...script, js: script.js.map(file => file.replace(/^\//, '')) } : script)),
  );
  api.scripting.registerContentScripts = register;
  api.scripting.unregisterContentScripts = unregister;
  return { api, scripts, register, unregister };
}

/** Open tabs, found by the patterns a query asks for (or every tab), and what the watcher was given in each. */
function tabsOpen(tabs: Array<{ id?: number; url: string; discarded?: boolean }>) {
  const api = fakeBrowser as unknown as { tabs: { query: unknown; sendMessage: unknown }; scripting: { executeScript: unknown } };
  api.tabs.query = vi.fn(async ({ url }: { url?: string[] }) => tabs.filter(tab => !url || url.some(pattern => covers(pattern, tab.url))));
  const injected: number[] = [];
  const told: Array<{ tabId: number; message: unknown }> = [];
  api.scripting.executeScript = vi.fn(async ({ target }: { target: { tabId: number } }) => {
    injected.push(target.tabId);
    return [];
  });
  api.tabs.sendMessage = vi.fn(async (tabId: number, message: unknown) => {
    told.push({ tabId, message });
    if (tabId % 2 === 0) throw new Error('Could not establish connection. Receiving end does not exist.');
  });
  return { injected, told };
}

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('registrationPlan', () => {
  const current = (site: SiteId) => watcherScript(byId(site));

  it('registers what is on and missing, and removes what is off', () => {
    const plan = registrationPlan(new Set<SiteId>(['chatgpt.com', 'grok.com']), [current('grok.com'), current('claude.ai')]);
    expect(plan.register.map(adapter => adapter.site)).toEqual(['chatgpt.com']);
    expect(plan.unregister).toEqual([watcherId('claude.ai')]);
  });

  it('replaces a registration that differs from this version, as an earlier version left it through an update', () => {
    // 0.1.x registered the watcher everywhere on the site, its coding-agent pages included.
    const earlier = { id: watcherId('claude.ai'), matches: ['https://claude.ai/*'], js: [WATCH_SCRIPT] };
    const plan = registrationPlan(new Set<SiteId>(['claude.ai']), [earlier]);
    expect(plan.unregister).toEqual([watcherId('claude.ai')]);
    expect(plan.register.map(adapter => adapter.site)).toEqual(['claude.ai']);
  });

  it('keeps a registration that matches, however the browser orders or leaves out its lists, or names its file', () => {
    const grok = { id: watcherId('grok.com'), matches: ['https://grok.com/*'], excludeMatches: [], js: ['answer-watch.js'] };
    expect(registrationPlan(new Set<SiteId>(['grok.com', 'claude.ai']), [grok, current('claude.ai')])).toEqual({ register: [], unregister: [] });
  });

  it('leaves scripts that are not watchers alone', () => {
    expect(registrationPlan(new Set(), [{ id: 'something-else' }]).unregister).toEqual([]);
  });
});

describe('syncWatchers', () => {
  it('registers one watcher per granted site, for that site alone and never its coding-agent pages', async () => {
    const { register, scripts } = browserWith({ granted: ['chatgpt.com', 'gemini.google.com'] });
    await syncWatchers();
    expect([...scripts.keys()].sort()).toEqual([watcherId('chatgpt.com'), watcherId('gemini.google.com')]);
    expect(register.mock.calls[0]![0]).toEqual([
      {
        id: watcherId('chatgpt.com'),
        matches: ['https://chatgpt.com/*'],
        excludeMatches: ['https://chatgpt.com/codex*'],
        js: [WATCH_SCRIPT],
        runAt: 'document_idle',
        persistAcrossSessions: true,
      },
      // A site with no coding-agent pages is registered with no exclusions at all.
      { id: watcherId('gemini.google.com'), matches: ['https://gemini.google.com/*'], js: [WATCH_SCRIPT], runAt: 'document_idle', persistAcrossSessions: true },
    ]);
  });

  it('changes nothing when the watchers registered already match the sites on', async () => {
    const { register, unregister } = browserWith({ granted: ['chatgpt.com', 'claude.ai'], registered: [watcherId('chatgpt.com'), watcherId('claude.ai')] });
    await syncWatchers();
    await syncWatchers();
    expect(register).not.toHaveBeenCalled();
    expect(unregister).not.toHaveBeenCalled();
  });

  it('removes the watcher of a site turned off', async () => {
    const { scripts } = browserWith({ granted: ['claude.ai'], registered: [watcherId('claude.ai'), watcherId('grok.com')] });
    await syncWatchers();
    expect([...scripts.keys()]).toEqual([watcherId('claude.ai')]);
  });

  it("replaces an earlier version's registration, so an update reaches installs that kept it", async () => {
    const earlier = { id: watcherId('claude.ai'), matches: ['https://claude.ai/*'], js: [WATCH_SCRIPT] };
    const { scripts } = browserWith({ granted: ['claude.ai'], registered: [earlier] });
    await syncWatchers();
    expect(scripts.get(watcherId('claude.ai'))).toEqual(watcherScript(byId('claude.ai')));
  });

  it('runs one sync at a time, so overlapping calls never register a watcher twice', async () => {
    const { register } = browserWith({ granted: ['chatgpt.com'] });
    await Promise.all([syncWatchers(), syncWatchers(), syncWatchers()]);
    expect(register).toHaveBeenCalledTimes(1);
  });
});

describe('watchOpenTabs', () => {
  it('starts the watcher in the tabs already open on a site just turned on, and survives one that cannot take it', async () => {
    tabsOpen([
      { id: 7, url: 'https://chatgpt.com/c/1' },
      { id: 9, url: 'https://chatgpt.com/' },
      { url: 'https://chatgpt.com/c/2' },
    ]);
    const api = fakeBrowser as unknown as { scripting: { executeScript: unknown } };
    const executeScript = vi.fn(async ({ target }: { target: { tabId: number } }) => {
      if (target.tabId === 7) throw new Error('Cannot access a discarded tab');
      return [];
    });
    api.scripting.executeScript = executeScript;

    await watchOpenTabs([byId('chatgpt.com')]);

    expect(executeScript.mock.calls.map(([call]) => call)).toEqual([
      { target: { tabId: 7 }, files: [WATCH_SCRIPT] },
      { target: { tabId: 9 }, files: [WATCH_SCRIPT] },
    ]);
  });

  it("leaves out the site's coding-agent pages, which the browser tells apart by their address", async () => {
    const { injected } = tabsOpen([
      { id: 1, url: 'https://chatgpt.com/c/1' },
      { id: 3, url: 'https://chatgpt.com/codex/tasks' },
      { id: 5, url: 'https://claude.ai/code/session' },
      { id: 7, url: 'https://claude.ai/new' },
    ]);
    await watchOpenTabs([byId('chatgpt.com'), byId('claude.ai')]);
    expect(injected).toEqual([1, 7]);
  });
});

describe('a site turned on', () => {
  it('registers its watcher for the next page load, and starts it in the tabs already open there', async () => {
    const { scripts } = browserWith({ granted: ['claude.ai'] });
    const { injected } = tabsOpen([
      { id: 1, url: 'https://claude.ai/new' },
      { id: 3, url: 'https://claude.ai/chat/x', discarded: true },
      { id: 5, url: 'https://chatgpt.com/' },
    ]);

    await sitesTurnedOn([byId('claude.ai')]);

    expect([...scripts.keys()]).toEqual([watcherId('claude.ai')]);
    // Not the sleeping tab (its registered watcher runs when it wakes), and not another site's.
    expect(injected).toEqual([1]);
  });
});

describe('a site turned off', () => {
  it('unregisters its watcher and tells every open tab, naming the site, that its watcher should stop', async () => {
    const { scripts } = browserWith({ granted: ['grok.com'], registered: [watcherId('grok.com'), watcherId('claude.ai')] });
    // Without the permission the browser no longer says which tabs are on the site, so every tab is told.
    const { told } = tabsOpen([
      { id: 1, url: 'https://claude.ai/new' },
      { id: 2, url: 'https://example.org/' },
      { url: 'chrome://newtab/' },
    ]);

    await sitesTurnedOff([byId('claude.ai')]);

    expect([...scripts.keys()]).toEqual([watcherId('grok.com')]);
    // Tab 2 has no watcher and says so; that is not a failure.
    expect(told).toEqual([
      { tabId: 1, message: { type: STOP_WATCHING, sites: ['claude.ai'] } },
      { tabId: 2, message: { type: STOP_WATCHING, sites: ['claude.ai'] } },
    ]);
  });

  it('tells no tab anything when no site was turned off', async () => {
    browserWith();
    const { told } = tabsOpen([{ id: 1, url: 'https://claude.ai/new' }]);
    await sitesTurnedOff([]);
    expect(told).toEqual([]);
  });
});

describe('after the extension is updated, reloaded or turned back on', () => {
  it('starts the watcher again in the open tabs of the sites that are on, once per load', async () => {
    const { scripts } = browserWith({ granted: ['chatgpt.com'] });
    const { injected } = tabsOpen([
      { id: 1, url: 'https://chatgpt.com/c/1' },
      { id: 3, url: 'https://claude.ai/new' },
    ]);

    await restartAfterLoad();
    // The worker starts again many times in one load; only the first start puts watchers back.
    await restartAfterLoad();

    expect([...scripts.keys()]).toEqual([watcherId('chatgpt.com')]);
    expect(injected).toEqual([1]);
  });

  it('starts them again on the next load, which clears what this one remembered', async () => {
    browserWith({ granted: ['chatgpt.com'] });
    const { injected } = tabsOpen([{ id: 1, url: 'https://chatgpt.com/c/1' }]);
    await restartAfterLoad();
    fakeBrowser.reset(); // The browser clears session storage when the extension loads again.
    browserWith({ granted: ['chatgpt.com'] });
    const again = tabsOpen([{ id: 1, url: 'https://chatgpt.com/c/1' }]);

    await restartAfterLoad();

    expect(injected).toEqual([1]);
    expect(again.injected).toEqual([1]);
  });
});

describe('one change at a time', () => {
  it('carries on after a step that failed', async () => {
    const { api, register } = browserWith({ granted: ['gemini.google.com'] });
    const working = api.scripting.getRegisteredContentScripts;
    api.scripting.getRegisteredContentScripts = vi.fn(async () => {
      api.scripting.getRegisteredContentScripts = working;
      throw new Error('The extension context is busy');
    });

    // The failed step settles rather than throwing, and the next one runs as if it never happened.
    await expect(syncWatchers()).resolves.toBeUndefined();
    await syncWatchers();

    expect(register).toHaveBeenCalledTimes(1);
  });

  it('holds up nothing for a tab that never answers, as a frozen one does not until it wakes', async () => {
    const { api, scripts } = browserWith({ granted: ['grok.com', 'claude.ai'] });
    const { told } = tabsOpen([
      { id: 1, url: 'https://grok.com/' },
      { id: 3, url: 'https://claude.ai/new' },
    ]);
    const never = (..._args: unknown[]) => new Promise<never>(() => {});
    api.scripting.executeScript = vi.fn(never);
    const sendMessage = vi.fn(never);
    (api as unknown as { tabs: { sendMessage: unknown } }).tabs.sendMessage = sendMessage;

    await sitesTurnedOn([byId('grok.com'), byId('claude.ai')]);
    api.permissions.contains = vi.fn(async ({ origins }: { origins: string[] }) => origins.includes('https://claude.ai/*'));
    await sitesTurnedOff([byId('grok.com')]);

    // Both changes finished: the watcher was sent to every tab, the stop to every tab, and the queue moved on.
    expect(api.scripting.executeScript).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls.map(([tabId]) => tabId)).toEqual([1, 3]);
    expect([...scripts.keys()]).toEqual([watcherId('claude.ai')]);
    expect(told).toEqual([]);
  });
});

describe('mayWatchListener', () => {
  /** Each site's markers, as the background would give them: its own name, so a reply says whose they are. */
  const markersFor = vi.fn(async (adapter: SiteAdapter): Promise<readonly string[]> => [`[data-site="${adapter.name}"]`]);
  beforeEach(() => {
    markersFor.mockClear();
  });
  const ask = (
    sender: { tab?: { id: number }; url?: string },
    message: unknown = { type: MAY_WATCH },
    listener = mayWatchListener(markersFor),
  ) =>
    new Promise<{ handled: boolean; answer?: MayWatchReply }>(resolve => {
      const handled = listener(message, sender as never, answer => resolve({ handled, answer }));
      if (!handled) resolve({ handled });
    });

  it("answers from the page that asked and its site's permission, never from the message: yes with that site's markers, or no", async () => {
    browserWith({ granted: ['claude.ai'] });
    expect(await ask({ tab: { id: 1 }, url: 'https://claude.ai/chat/1' })).toEqual({
      handled: true,
      answer: { markers: ['[data-site="Claude"]'] },
    });
    expect(await ask({ tab: { id: 2 }, url: 'https://grok.com/' })).toEqual({ handled: true, answer: false });
    // A message naming a site it does not come from changes nothing.
    expect(await ask({ tab: { id: 2 }, url: 'https://grok.com/' }, { type: MAY_WATCH, site: 'claude.ai' })).toEqual({
      handled: true,
      answer: false,
    });
    // Markers are asked for only where the answer is yes.
    expect(markersFor.mock.calls.map(([adapter]) => adapter.site)).toEqual(['claude.ai']);
  });

  it('says no to a page that is not one of the sites, and to a sender that is not a tab', async () => {
    browserWith({ granted: ['claude.ai'] });
    expect(await ask({ tab: { id: 1 }, url: 'https://claude.ai.example.net/' })).toEqual({ handled: true, answer: false });
    expect(await ask({ url: 'https://claude.ai/' })).toEqual({ handled: true, answer: false });
    expect(await ask({ tab: { id: 1 } })).toEqual({ handled: true, answer: false });
  });

  it('leaves every other message to its own listener', async () => {
    browserWith({ granted: ['claude.ai'] });
    expect(await ask({ tab: { id: 1 }, url: 'https://claude.ai/' }, { type: 'awaitful:answer-state' })).toEqual({ handled: false });
  });

  it('answers once what the background loads first is in, and copies the markers it gives', async () => {
    browserWith({ granted: ['claude.ai'] });
    let loaded: () => void = () => {};
    const ready = new Promise<void>(resolve => (loaded = resolve));
    const markers = ['[data-is-streaming="true"]'];
    let answered = false;
    const reply = ask({ tab: { id: 1 }, url: 'https://claude.ai/' }, { type: MAY_WATCH }, mayWatchListener(async () => (await ready, markers)));
    void reply.then(() => (answered = true));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(answered).toBe(false);
    loaded();
    const { answer } = await reply;
    expect(answer).toEqual({ markers });
    expect(answer !== false && answer?.markers).not.toBe(markers);
  });

  it('says no when the markers cannot be had, rather than leave the watcher waiting', async () => {
    browserWith({ granted: ['claude.ai'] });
    const failing = mayWatchListener(async () => {
      throw new Error('storage unavailable');
    });
    expect(await ask({ tab: { id: 1 }, url: 'https://claude.ai/' }, { type: MAY_WATCH }, failing)).toEqual({ handled: true, answer: false });
  });
});

describe('watchAgain', () => {
  it("tells each watcher in a site's open chat tabs, in its top frame, to ask again, with nothing else on the message", async () => {
    tabsOpen([
      { id: 1, url: 'https://claude.ai/chat/1' },
      { id: 3, url: 'https://claude.ai/code/session' },
      { id: 5, url: 'https://grok.com/' },
      { id: 7, url: 'https://claude.ai/new' },
    ]);
    const sendMessage = (fakeBrowser as unknown as { tabs: { sendMessage: ReturnType<typeof vi.fn> } }).tabs.sendMessage;
    await watchAgain([byId('claude.ai')]);
    // Not its coding pages, and not another site's tabs.
    expect(sendMessage.mock.calls).toEqual([
      [1, { type: WATCH_AGAIN }, { frameId: 0 }],
      [7, { type: WATCH_AGAIN }, { frameId: 0 }],
    ]);
  });

  it('tells no tab anything for no site, and waits on no tab that never answers', async () => {
    tabsOpen([{ id: 1, url: 'https://claude.ai/chat/1' }]);
    const api = fakeBrowser as unknown as { tabs: { sendMessage: unknown } };
    const never = vi.fn((..._args: unknown[]) => new Promise<never>(() => {}));
    api.tabs.sendMessage = never;
    await watchAgain([]);
    expect(never).not.toHaveBeenCalled();
    await expect(watchAgain([byId('claude.ai')])).resolves.toBeUndefined();
    expect(never).toHaveBeenCalledTimes(1);
  });
});

describe('siteOfSender', () => {
  it("takes the site from the hostname of the page the browser says sent a message, and nothing more of it", () => {
    expect(siteOfSender({ tab: { id: 1 } as never, url: 'https://claude.ai/chat/1?q=x#y' })?.site).toBe('claude.ai');
    expect(siteOfSender({ tab: { id: 1 } as never, url: 'https://claude.ai.example.net/' })).toBeUndefined();
  });

  it('knows no site for a sender that is not a page in a tab', () => {
    expect(siteOfSender({ url: 'https://claude.ai/' })).toBeUndefined();
    expect(siteOfSender({ tab: { id: 1 } as never })).toBeUndefined();
    expect(siteOfSender({ tab: { id: 1 } as never, url: 'not an address' })).toBeUndefined();
  });
});

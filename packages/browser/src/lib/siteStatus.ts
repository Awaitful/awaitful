import { browser } from 'wxt/browser';
import type { SiteId } from '@awaitful/shared';
import { ANSWER_STATE, isAnswerState } from '../content/messages';
import type { AnswerState } from '../content/watch';
import { SITES, type SiteAdapter } from '../sites';
import { chatTabs } from './chatTabs';
import { tabStateOf, type TabState } from './diagnostics';

/**
 * What one open tab's watcher said: its state; `asleep` for a tab the browser put to sleep, or one too
 * busy to answer in time; `loading` for a page still loading, whose watcher starts when it is done;
 * null when no watcher is there.
 */
export type TabAnswer = AnswerState | 'asleep' | 'loading' | null;

/** One open tab on a site that is on, and what its watcher last said. */
export interface SiteTab {
  tabId: number;
  state: TabAnswer;
}

/** How long an open tab gets to answer: a frozen tab says nothing until it wakes, and the popup won't wait for it. */
export const ANSWER_WITHIN_MS = 1000;

export interface SiteStatus {
  adapter: SiteAdapter;
  /** The browser has granted this site: the site is on. */
  on: boolean;
  tabs: SiteTab[];
}

/**
 * Every site, whether it is on, and the state of each of its open tabs. Read from the browser and the
 * tabs themselves each time, so there is nothing stored to fall out of step.
 */
export async function readSites(): Promise<SiteStatus[]> {
  return Promise.all(
    SITES.map(async adapter => {
      const on = await browser.permissions.contains({ origins: [...adapter.matches] });
      if (!on) return { adapter, on, tabs: [] };
      const open = await chatTabs(adapter);
      const tabs = await Promise.all(open.map(async tab => ({ tabId: tab.id, state: await askTab(tab) })));
      return { adapter, on, tabs };
    }),
  );
}

/**
 * What one tab's watcher says. A tab the browser put to sleep (discarded, frozen by Chrome, or not yet
 * loaded since the browser started) is not asked: it could not answer, and its watcher carries on when
 * it wakes. Any other tab gets a moment. A page still loading is asked too, since its watcher often runs
 * before the browser calls the page loaded, and a frame loading later marks a loaded page as loading
 * again; only when no watcher answers there yet is it `loading`, as its watcher is still to start.
 */
async function askTab(tab: {
  id: number;
  discarded?: boolean;
  frozen?: boolean;
  status?: string | undefined;
}): Promise<TabAnswer> {
  if (tab.discarded || tab.frozen || tab.status === 'unloaded') return 'asleep';
  const said = await askWatcher(tab.id);
  if (said === 'late') return 'asleep';
  return said === null && tab.status === 'loading' ? 'loading' : said;
}

/**
 * What the watcher in a tab's top frame says it sees: null when there is none, `late` when it did not
 * answer in time (a frozen tab says nothing until it wakes).
 */
export async function askWatcher(tabId: number): Promise<AnswerState | null | 'late'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>(resolve => {
    timer = setTimeout(() => resolve('late'), ANSWER_WITHIN_MS);
  });
  const answer = browser.tabs
    .sendMessage(tabId, { type: ANSWER_STATE }, { frameId: 0 })
    .then(response => (isAnswerState(response) ? response : null))
    .catch(() => null);
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turn a site on. The browser asks the person first, and only from inside the click that asked, so
 * this must be called straight from the click handler, before anything is awaited.
 */
export function requestSite(adapter: SiteAdapter): Promise<boolean> {
  return browser.permissions.request({ origins: [...adapter.matches] });
}

/**
 * Turn a site off by giving its permission back. The background then stops the watchers already
 * running in that site's tabs, as it does however a site is turned off (background/registration.ts).
 */
export async function removeSite(adapter: SiteAdapter): Promise<void> {
  await browser.permissions.remove({ origins: [...adapter.matches] });
}

/** What a site's open tabs are doing, most useful first: "answering now", "reload 1 tab", "2 tabs open". */
export function siteTabsText(status: SiteStatus): string {
  const states = status.tabs.map(tab => tabStateOf(tab.state));
  if (states.includes('answering')) return 'answering now';
  const unwatched = states.filter(state => state === 'not-watching').length;
  if (unwatched > 0) return unwatched === 1 ? 'reload 1 tab' : `reload ${unwatched} tabs`;
  if (states.length === 0) return 'no tab open';
  return states.length === 1 ? '1 tab open' : `${states.length} tabs open`;
}

/**
 * The one line under a site's name in the popup. A site that is on, but where Awaitful has paused
 * sponsored lines for everyone (as the background last heard), says so instead of what its tabs do.
 */
export function siteStatusText(status: SiteStatus, pausedByAwaitful?: ReadonlySet<SiteId>): string {
  if (!status.on) return 'Off';
  return `On · ${pausedByAwaitful?.has(status.adapter.site) ? 'paused by Awaitful' : siteTabsText(status)}`;
}

/** Each open tab's site and state, for Diagnostics and its report. */
export function tabStates(sites: readonly SiteStatus[]): Array<{ site: SiteAdapter['site']; name: string; state: TabState }> {
  return sites.flatMap(status =>
    status.tabs.map(tab => ({ site: status.adapter.site, name: status.adapter.name, state: tabStateOf(tab.state) })),
  );
}

/** What a watcher said, and when the popup heard it. */
export interface Push {
  state: AnswerState;
  at: number;
}

/**
 * A read's sites with what the watchers said since it began laid over its answers: a watcher reports
 * every change, so its latest word is newer than an answer the read collected.
 */
export function withPushes(sites: SiteStatus[], pushes: ReadonlyMap<number, Push>, since: number): SiteStatus[] {
  return sites.map(status => ({
    ...status,
    tabs: status.tabs.map(tab => {
      const push = pushes.get(tab.tabId);
      return push && push.at >= since ? { ...tab, state: push.state } : tab;
    }),
  }));
}

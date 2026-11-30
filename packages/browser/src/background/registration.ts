import { browser, type Browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import type { SiteId } from '@awaitful/shared';
import { isMessageOfType, MAY_WATCH, STOP_WATCHING, WATCH_AGAIN, type MayWatchReply, type StopWatchingMessage } from '../content/messages';
import { chatTabs } from '../lib/chatTabs';
import { siteForHost, SITES, type SiteAdapter } from '../sites';

/**
 * Which AI chat sites the watcher runs on. The permission IS the switch: a site is on when the browser
 * has granted the extension that site, and the watcher is registered for exactly those sites. There is
 * no second list to drift from the first.
 */

/** The watcher's file in the built extension (src/entrypoints/answer-watch.ts). */
export const WATCH_SCRIPT = '/answer-watch.js';

const ID_PREFIX = 'watch:';
export const watcherId = (site: SiteId) => `${ID_PREFIX}${site}`;

/** The watcher's registration for a site: everywhere on it but its coding-agent pages. */
export function watcherScript(adapter: SiteAdapter) {
  return {
    id: watcherId(adapter.site),
    matches: [...adapter.matches],
    ...(adapter.excludes.length > 0 ? { excludeMatches: [...adapter.excludes] } : {}),
    js: [WATCH_SCRIPT],
    runAt: 'document_idle' as const,
    persistAcrossSessions: true,
  };
}

/** A registration as the browser reports it. */
export type Registered = Pick<Browser.scripting.RegisteredContentScript, 'id' | 'matches' | 'excludeMatches' | 'js'>;

/**
 * What to change so the registered watchers match the sites turned on. A registration made by an
 * earlier version, which a browser may keep through an update, is replaced when it differs from the
 * one this version makes. Pure, so the rule is tested on its own.
 */
export function registrationPlan(
  on: ReadonlySet<SiteId>,
  registered: readonly Registered[],
): { register: SiteAdapter[]; unregister: string[] } {
  const current = new Map(registered.filter(script => script.id.startsWith(ID_PREFIX)).map(script => [script.id, script]));
  const register: SiteAdapter[] = [];
  const keep = new Set<string>();
  for (const adapter of SITES) {
    if (!on.has(adapter.site)) continue;
    const id = watcherId(adapter.site);
    const script = current.get(id);
    if (script && sameRegistration(script, watcherScript(adapter))) keep.add(id);
    else register.push(adapter);
  }
  return { register, unregister: [...current.keys()].filter(id => !keep.has(id)) };
}

function sameRegistration(script: Registered, wanted: ReturnType<typeof watcherScript>): boolean {
  const same = (a: readonly string[] | undefined, b: readonly string[]) =>
    JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...b].sort());
  return (
    same(script.matches, wanted.matches) &&
    same(script.excludeMatches, wanted.excludeMatches ?? []) &&
    same(script.js?.map(extensionFile), wanted.js.map(extensionFile))
  );
}

/** A file of the extension, named as Chrome reports it: without the leading slash it was registered with. */
const extensionFile = (path: string) => path.replace(/^\/+/, '');

/** The sites this browser has granted. */
export async function sitesOn(): Promise<Set<SiteId>> {
  const on = new Set<SiteId>();
  for (const adapter of SITES) {
    if (await browser.permissions.contains({ origins: [...adapter.matches] })) on.add(adapter.site);
  }
  return on;
}

let queue: Promise<void> = Promise.resolve();

/**
 * Every change to the registered watchers runs here, one after another: two overlapping syncs would
 * register the same watcher twice. A step that fails does not stop the ones after it. What a step does
 * in open tabs is sent without waiting: a frozen tab hears nothing until it wakes, and must hold up
 * neither the other tabs nor the next change.
 */
function enqueue(step: () => Promise<void>): Promise<void> {
  queue = queue.then(step).catch(() => {});
  return queue;
}

/** Bring the registered watchers in line with the sites turned on. */
export function syncWatchers(): Promise<void> {
  return enqueue(sync);
}

/** Sites just turned on: register them, and start the watcher in their tabs already open. */
export function sitesTurnedOn(sites: readonly SiteAdapter[]): Promise<void> {
  return enqueue(async () => {
    await sync();
    await watchOpenTabs(sites);
  });
}

/**
 * Sites just turned off, from the popup or the browser's own settings: unregister them, and tell the
 * watchers already running in open tabs to stop, since the browser leaves a running script in place.
 * Without the permission the browser no longer says which tabs are on those sites, so every tab is
 * told, naming the sites; a watcher stops only if its own site is named. A tab asleep now hears it on
 * waking, and its watcher asks then anyway (mayWatchListener).
 */
export function sitesTurnedOff(sites: readonly SiteAdapter[]): Promise<void> {
  return enqueue(async () => {
    await sync();
    if (sites.length === 0) return;
    const message: StopWatchingMessage = { type: STOP_WATCHING, sites: sites.map(adapter => adapter.site) };
    for (const tab of await browser.tabs.query({})) {
      if (tab.id !== undefined) void browser.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  });
}

/**
 * The listener for a watcher asking whether its site is still on, as it starts and each time its tab
 * comes into view. Answered from the browser's word on which page asked (the hostname of `sender.url`,
 * nothing more of it), never from the message, and from the permission itself: no, or yes with the
 * markers to look for there (`markersFor`, which waits for what the background loads first). Anything
 * else is not for this listener. Added as the background starts, so no watcher's question is missed.
 */
export function mayWatchListener(markersFor: (adapter: SiteAdapter) => Promise<readonly string[]>) {
  return (message: unknown, sender: Browser.runtime.MessageSender, sendResponse: (reply: MayWatchReply) => void): boolean => {
    if (!isMessageOfType(message, MAY_WATCH)) return false;
    void mayWatch(sender, markersFor).then(sendResponse, () => sendResponse(false));
    return true; // The answer follows the permission check.
  };
}

async function mayWatch(
  sender: Browser.runtime.MessageSender,
  markersFor: (adapter: SiteAdapter) => Promise<readonly string[]>,
): Promise<MayWatchReply> {
  const adapter = siteOfSender(sender);
  if (!adapter || !(await browser.permissions.contains({ origins: [...adapter.matches] }))) return false;
  return { markers: [...(await markersFor(adapter))] };
}

/**
 * The AI chat site a message came from: the hostname of the page the browser says sent it, and
 * nothing more of its address. Only a script of this extension, in a tab, can be such a sender.
 */
export function siteOfSender(sender: Browser.runtime.MessageSender): SiteAdapter | undefined {
  if (sender.tab === undefined || sender.url === undefined) return undefined;
  try {
    return siteForHost(new URL(sender.url).hostname);
  } catch {
    return undefined;
  }
}

/**
 * Awaitful changed the markers for these sites: each watcher in their open chat tabs is told to ask
 * again, and takes the new ones from the answer. The site is still on, so the browser says which tabs
 * are its own, and only those are told. Nothing rides on the message, and nothing waits on a tab: one
 * asleep asks again when it next comes into view anyway.
 */
export async function watchAgain(sites: readonly SiteAdapter[]): Promise<void> {
  for (const adapter of sites) {
    for (const tab of await chatTabs(adapter)) {
      void browser.tabs.sendMessage(tab.id, { type: WATCH_AGAIN }, { frameId: 0 }).catch(() => {});
    }
  }
}

/** Set while this load of the extension has started the watcher in open tabs; the browser clears it on every reload. */
const startedThisLoad = storage.defineItem<boolean>('session:watchersStarted');

/**
 * After an update, a reload or being turned back on, the watchers in open tabs belong to the old
 * extension and have stopped. Start them again, once per load, in every tab on a site that is on.
 */
export function restartAfterLoad(): Promise<void> {
  return enqueue(async () => {
    if (await startedThisLoad.getValue()) return;
    await startedThisLoad.setValue(true);
    await sync();
    const on = await sitesOn();
    await watchOpenTabs(SITES.filter(adapter => on.has(adapter.site)));
  });
}

async function sync(): Promise<void> {
  const plan = registrationPlan(await sitesOn(), await browser.scripting.getRegisteredContentScripts());
  if (plan.unregister.length > 0) await browser.scripting.unregisterContentScripts({ ids: plan.unregister });
  if (plan.register.length > 0) await browser.scripting.registerContentScripts(plan.register.map(watcherScript));
}

/**
 * Start the watcher in the open chat tabs of these sites (never their coding-agent pages). A tab that
 * already has one keeps it. Not waited on: a frozen tab takes the script when it wakes, and a watcher
 * that lands after its site was turned off asks the background and stops (content/run.ts).
 */
export async function watchOpenTabs(sites: readonly SiteAdapter[]): Promise<void> {
  for (const adapter of sites) {
    for (const tab of await chatTabs(adapter)) {
      // A discarded tab cannot be given a script; the registered one runs when it reloads.
      if (tab.discarded) continue;
      void browser.scripting.executeScript({ target: { tabId: tab.id }, files: [WATCH_SCRIPT] }).catch(() => {});
    }
  }
}

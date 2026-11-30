import { useCallback, useEffect, useRef, useState } from 'react';
import { browser, type Browser } from 'wxt/browser';
import { isAnswerStateMessage } from '../content/messages';
import { readSites, removeSite, requestSite, withPushes, type Push, type SiteStatus } from '../lib/siteStatus';
import type { SiteAdapter } from '../sites';

/**
 * The AI chat sites, kept current while the popup is open: a permission granted or given back, and
 * each tab's watcher saying it started or stopped answering. Reading them sends nothing: it asks the
 * browser and the extension's own watchers.
 */
export function useSites() {
  const [sites, setSites] = useState<SiteStatus[] | null>(null);
  // A read can wait on a tab that is slow to answer, so an older one may finish after a newer one:
  // only the latest lands. What the watchers said meanwhile is newer than either, and is laid over it.
  const reads = useRef(0);
  const pushes = useRef(new Map<number, Push>());

  const refresh = useCallback(async () => {
    const read = ++reads.current;
    const since = Date.now();
    const next = await readSites();
    if (read === reads.current) setSites(withPushes(next, pushes.current, since));
  }, []);

  useEffect(() => {
    void refresh();
    const onPermissions = () => void refresh();
    // A watcher's own report, from the tab it runs in. The tab is the browser's word, never the message's.
    const onMessage = (message: unknown, sender: Browser.runtime.MessageSender) => {
      const tabId = sender.tab?.id;
      if (!isAnswerStateMessage(message) || tabId === undefined) return;
      const push = { state: { answering: message.answering, visible: message.visible }, at: Date.now() };
      pushes.current.set(tabId, push);
      setSites(current => current && withPushes(current, new Map([[tabId, push]]), push.at));
    };
    browser.permissions.onAdded.addListener(onPermissions);
    browser.permissions.onRemoved.addListener(onPermissions);
    browser.runtime.onMessage.addListener(onMessage);
    return () => {
      browser.permissions.onAdded.removeListener(onPermissions);
      browser.permissions.onRemoved.removeListener(onPermissions);
      browser.runtime.onMessage.removeListener(onMessage);
    };
  }, [refresh]);

  /** Straight from the click: the browser only asks inside the click that asked. */
  const turnOn = useCallback(
    (adapter: SiteAdapter) => {
      void requestSite(adapter)
        .catch(() => false)
        .then(() => refresh());
    },
    [refresh],
  );

  const turnOff = useCallback(
    async (adapter: SiteAdapter) => {
      await removeSite(adapter).catch(() => {});
      await refresh();
    },
    [refresh],
  );

  return { sites, turnOn, turnOff };
}

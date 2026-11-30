import { browser, type Browser } from 'wxt/browser';
import type { SiteAdapter } from '../sites';

/**
 * A site's open chat tabs. The browser matches each tab's address against the site's patterns, so the
 * extension never reads an address itself, and leaves out the site's coding-agent pages (`excludes` in
 * sites/index.ts), which are not its chat.
 */
export async function chatTabs(adapter: SiteAdapter): Promise<Array<Browser.tabs.Tab & { id: number }>> {
  const [open, coding] = await Promise.all([browser.tabs.query({ url: [...adapter.matches] }), codingTabIds(adapter)]);
  return open.filter((tab): tab is Browser.tabs.Tab & { id: number } => tab.id !== undefined && !coding.has(tab.id));
}

/** Whether a tab is on one of the site's coding-agent pages. */
export async function onCodingPage(tabId: number, adapter: SiteAdapter): Promise<boolean> {
  return (await codingTabIds(adapter)).has(tabId);
}

async function codingTabIds(adapter: SiteAdapter): Promise<Set<number>> {
  if (adapter.excludes.length === 0) return new Set();
  const tabs = await browser.tabs.query({ url: [...adapter.excludes] });
  return new Set(tabs.flatMap(tab => (tab.id === undefined ? [] : [tab.id])));
}

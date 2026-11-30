import { browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import type { LineHideMessage, LineShowMessage } from '../line/messages';
import { ELEMENT_CSS, roomCss } from './lineStyles';
import type { EffectiveSite } from './siteRecipes';

/**
 * The background's reach into a chat tab, for the line: putting the line's script and styles there,
 * and telling it what to show. Always the tab's top frame, where the chat is; never another frame on
 * the page. What the tab's watcher sees is asked the way the popup asks it (lib/siteStatus.ts).
 */

/** The line's file in the built extension (src/entrypoints/answer-line.ts). */
export const LINE_SCRIPT = '/answer-line.js';

/**
 * Which room styles each chat tab's page has, by their layouts' key: one record per tab, so no write for
 * one tab ever reads another's. Kept for the extension in the browser's memory, through stops of the
 * background, and cleared when the browser closes or the extension reloads, which starts every line
 * script afresh anyway.
 */
const sheetsOf = (tabId: number) => `session:lineSheets:${tabId}` as const;

/**
 * Make sure the line can go up in a tab with this set of layouts: its script there, and the page's part
 * of its styles (lineStyles.ts). The script says whether it just started (src/line/run.ts), which is
 * once per page: then the element's styles go in, and the page has no room styles yet. Room styles go
 * in once per page for each set of layouts the tab is given, keyed to it, so a set that changed while
 * the page was open opens its own room and the earlier one's matches nothing. Nothing inserted is ever
 * taken out: the line would blink while its element's styles were gone. Every call for a tab runs one
 * after another (lines.ts), so its record is never written twice at once.
 */
export async function prepareTab(tabId: number, slot: Pick<EffectiveSite, 'layoutKey' | 'layouts'>): Promise<void> {
  const target = { tabId, frameIds: [0] };
  const [injection] = await browser.scripting.executeScript({ target, files: [LINE_SCRIPT] });
  const fresh = injection?.result === true;
  if (fresh) await browser.scripting.insertCSS({ target, css: ELEMENT_CSS, origin: 'USER' });
  const inserted = fresh ? [] : ((await storage.getItem<string[]>(sheetsOf(tabId))) ?? []);
  if (inserted.includes(slot.layoutKey)) return;
  const css = roomCss(slot.layoutKey, slot.layouts);
  if (css !== '') await browser.scripting.insertCSS({ target, css, origin: 'USER' });
  await storage.setItem(sheetsOf(tabId), [...inserted, slot.layoutKey]);
}

/** A tab closed: what its page had goes with it. */
export async function forgetTab(tabId: number): Promise<void> {
  await storage.removeItem(sheetsOf(tabId));
}

/** Tell a tab's line what to show, or to come down. */
export async function tellTab(tabId: number, message: LineShowMessage | LineHideMessage): Promise<void> {
  await browser.tabs.sendMessage(tabId, message, { frameId: 0 });
}

/** Open what a clicked line links to, in a new tab next to the chat. Web addresses only. */
export async function openLink(url: string, openerTabId: number): Promise<void> {
  if (!isWebAddress(url)) return;
  await browser.tabs.create({ url, active: true, openerTabId });
}

export function isWebAddress(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

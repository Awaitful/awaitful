import { browser } from 'wxt/browser';
import { API_BASE_URL } from './config';

/** Whether an address is the website's approval page for a link (`/link?state=...`, from startLink). */
export function isApprovalPage(url: string | undefined, base: string = API_BASE_URL): boolean {
  if (!url || !base) return false;
  try {
    const page = new URL(url);
    return page.origin === new URL(base).origin && page.pathname === '/link';
  } catch {
    return false;
  }
}

/**
 * The approval page's address as match patterns, for asking the browser which tab shows it. Patterns
 * cannot carry a port, so a development server's is left out; isApprovalPage checks the whole origin.
 */
export function approvalPagePatterns(base: string = API_BASE_URL): string[] {
  if (!base) return [];
  try {
    const { protocol, hostname } = new URL(base);
    return [`${protocol}//${hostname}/link`, `${protocol}//${hostname}/link?*`];
  } catch {
    return [];
  }
}

/**
 * Back to the welcome page once its link is approved, so setting up carries on there, with the AI chat
 * sites, rather than wherever the approval page leads. Only while the person is still on the approval
 * page, in front in the welcome page's window: a tab long in the background may notice the approval a
 * minute late, and by then whatever is in front is theirs. The window is never raised, so another app
 * keeps the focus.
 *
 * The browser is asked for the approval page by its address, so it answers with that page or with
 * nothing: no other tab's address reaches the extension, not even on an AI chat site already turned on.
 * Whether it went back.
 */
export async function returnFromApproval(): Promise<boolean> {
  const patterns = approvalPagePatterns();
  if (patterns.length === 0) return false;
  try {
    const here = await browser.tabs.getCurrent();
    if (here?.id === undefined || here.active) return false;
    const [front] = await browser.tabs.query({ active: true, windowId: here.windowId, url: patterns });
    if (!isApprovalPage(front?.url)) return false;
    await browser.tabs.update(here.id, { active: true });
    return true;
  } catch {
    // The page shows the sites either way, and the approval page says to come back to it.
    return false;
  }
}

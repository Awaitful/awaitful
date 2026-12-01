import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { approvalPagePatterns, isApprovalPage, returnFromApproval } from '../lib/approvalTab';

/**
 * Once a link is approved, the welcome page brings the person back to itself, where setting up goes
 * on with the AI chat sites: but only while they are still on the approval page. A tab long in the
 * background notices the approval up to a minute late, and by then what is in front is theirs. And it
 * asks the browser for the approval page by address, so no other tab's address ever comes back.
 */

/** The server the tests are built with (vitest.config.ts), as returnFromApproval reads it. */
const BASE = 'https://awaitful.test';
const PATTERNS = [`${BASE}/link`, `${BASE}/link?*`];
const tabs = fakeBrowser.tabs as unknown as Record<string, unknown>;

/** How a browser matches an address against a pattern, for the shapes used here. */
const matches = (url: string, pattern: string) => (pattern.endsWith('*') ? url.startsWith(pattern.slice(0, -1)) : url === pattern);

/**
 * The welcome tab (id 1, window 7) and the tab in front of that window. Like a browser, the query
 * answers with the front tab only if it is active in that window and, when asked by address, matches.
 * `ignoresAddress` is a browser that drops the address filter, answering with the front tab regardless.
 */
function browserWhere(
  welcome: { active: boolean } | undefined,
  front: { id: number; url?: string } | undefined,
  ignoresAddress = false,
) {
  const update = vi.fn(async () => ({}));
  const query = vi.fn(async ({ active, windowId, url }: { active: boolean; windowId: number; url?: string[] }) => {
    if (!active || windowId !== 7 || !front) return [];
    if (!ignoresAddress && url && !url.some(pattern => front.url !== undefined && matches(front.url, pattern))) return [];
    return [{ windowId: 7, active: true, ...front }];
  });
  Object.assign(tabs, {
    getCurrent: async () => (welcome ? { id: 1, windowId: 7, ...welcome } : undefined),
    query,
    update,
  });
  return { update, query };
}

afterEach(() => fakeBrowser.reset());

describe('isApprovalPage', () => {
  it("is the website's own /link page, whatever the code or client after it", () => {
    expect(isApprovalPage(`${BASE}/link?state=abc&client=browser`, BASE)).toBe(true);
    expect(isApprovalPage(`${BASE}/link`, BASE)).toBe(true);
  });

  it('is no other page, no other site, and nothing unreadable', () => {
    expect(isApprovalPage(`${BASE}/earnings`, BASE)).toBe(false);
    expect(isApprovalPage(`${BASE}/sign-in?redirect=%2Flink%3Fstate%3Dabc`, BASE)).toBe(false);
    expect(isApprovalPage('https://chatgpt.com/link', BASE)).toBe(false);
    expect(isApprovalPage(`${BASE}.evil.example/link`, BASE)).toBe(false);
    expect(isApprovalPage('http://localhost:4000/link', 'http://localhost:3000')).toBe(false);
    expect(isApprovalPage(undefined, BASE)).toBe(false);
    expect(isApprovalPage('not a url', BASE)).toBe(false);
    expect(isApprovalPage(`${BASE}/link`, '')).toBe(false);
  });
});

describe('approvalPagePatterns', () => {
  it("asks for the approval page alone, on the build's server, any port", () => {
    expect(approvalPagePatterns(BASE)).toEqual(PATTERNS);
    expect(approvalPagePatterns('http://localhost:3000')).toEqual(['http://localhost/link', 'http://localhost/link?*']);
    expect(approvalPagePatterns('')).toEqual([]);
    expect(approvalPagePatterns('not a url')).toEqual([]);
  });
});

describe('returnFromApproval', () => {
  it('brings the welcome tab to the front while the approval page is in front, asking for it by address', async () => {
    const { update, query } = browserWhere({ active: false }, { id: 2, url: `${BASE}/link?state=abc&client=browser` });
    expect(await returnFromApproval()).toBe(true);
    expect(update).toHaveBeenCalledWith(1, { active: true });
    expect(query).toHaveBeenCalledWith({ active: true, windowId: 7, url: PATTERNS });
  });

  it('stays put when the person has moved on: another site in front, another page of ours, or none', async () => {
    for (const front of [{ id: 2, url: 'https://chatgpt.com/c/abc' }, { id: 2, url: `${BASE}/earnings` }, undefined]) {
      const { update } = browserWhere({ active: false }, front);
      expect(await returnFromApproval()).toBe(false);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('still stays put if a browser answered without matching the address', async () => {
    for (const front of [{ id: 2, url: `${BASE}/earnings` }, { id: 2 }]) {
      const { update } = browserWhere({ active: false }, front, true);
      expect(await returnFromApproval()).toBe(false);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('does nothing when the welcome tab is already in front, or cannot say which tab it is', async () => {
    const front = { id: 1, url: `${BASE}/link?state=abc` };
    for (const welcome of [{ active: true }, undefined]) {
      const { update } = browserWhere(welcome, front);
      expect(await returnFromApproval()).toBe(false);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('never throws: a browser that refuses leaves the page where it is', async () => {
    Object.assign(tabs, { getCurrent: async () => Promise.reject(new Error('no')) });
    expect(await returnFromApproval()).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { SiteId } from '@awaitful/shared';
import { chatTabs, onCodingPage } from '../lib/chatTabs';
import { SITES } from '../sites';

/**
 * A site's open chat tabs (src/lib/chatTabs.ts), found by the browser from the site's page patterns, so
 * the extension never reads a tab's address, less the site's coding-agent pages, which are not its chat.
 */

const site = (id: SiteId) => SITES.find(adapter => adapter.site === id)!;

/** Whether a match pattern covers an address, as the browser matches them: a `*` stands for anything. */
function covers(pattern: string, url: string): boolean {
  const pieces = pattern.split('*').map(piece => piece.replace(/[.?+^$()[\]{}|\\/]/g, '\\$&'));
  return new RegExp(`^${pieces.join('.*')}$`).test(url);
}

/** These tabs open, each query answered with the ones its patterns cover. */
function tabsOpen(tabs: Array<{ id?: number; url: string }>) {
  const query = vi.fn(async ({ url }: { url: string[] }) => tabs.filter(tab => url.some(pattern => covers(pattern, tab.url))));
  (fakeBrowser as unknown as { tabs: { query: unknown } }).tabs.query = query;
  return query;
}

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chatTabs', () => {
  it("lists the site's open tabs less its coding-agent pages and any tab the browser gave no id", async () => {
    const query = tabsOpen([
      { id: 1, url: 'https://chatgpt.com/c/abc' },
      { id: 2, url: 'https://chatgpt.com/codex' },
      { id: 3, url: 'https://chatgpt.com/codex/tasks/9' },
      { url: 'https://chatgpt.com/c/def' },
      { id: 4, url: 'https://claude.ai/new' },
      { id: 5, url: 'https://claude.ai/code/session-1' },
      { id: 6, url: 'https://chatgpt.com/' },
    ]);

    expect((await chatTabs(site('chatgpt.com'))).map(tab => tab.id)).toEqual([1, 6]);
    expect((await chatTabs(site('claude.ai'))).map(tab => tab.id)).toEqual([4]);
    // The browser is asked by pattern, the chat's and the coding agent's.
    expect(query).toHaveBeenCalledWith({ url: ['https://chatgpt.com/*'] });
    expect(query).toHaveBeenCalledWith({ url: ['https://chatgpt.com/codex*'] });
  });

  it('asks the browser once for a site with no coding-agent pages', async () => {
    const query = tabsOpen([
      { id: 1, url: 'https://gemini.google.com/app/1' },
      { id: 2, url: 'https://grok.com/' },
    ]);
    expect((await chatTabs(site('gemini.google.com'))).map(tab => tab.id)).toEqual([1]);
    expect(query.mock.calls).toEqual([[{ url: ['https://gemini.google.com/*'] }]]);
  });
});

describe('onCodingPage', () => {
  it("tells a tab on the site's coding agent from one on its chat", async () => {
    tabsOpen([
      { id: 2, url: 'https://claude.ai/code/session-1' },
      { id: 4, url: 'https://claude.ai/chat/1' },
    ]);
    expect(await onCodingPage(2, site('claude.ai'))).toBe(true);
    expect(await onCodingPage(4, site('claude.ai'))).toBe(false);
    expect(await onCodingPage(99, site('claude.ai'))).toBe(false);
  });

  it('says no on a site with no coding-agent pages, without asking the browser', async () => {
    const query = tabsOpen([{ id: 1, url: 'https://grok.com/' }]);
    expect(await onCodingPage(1, site('grok.com'))).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});

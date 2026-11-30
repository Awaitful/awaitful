// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { SiteId } from '@awaitful/shared';
import { ANSWER_STATE } from '../content/messages';
import { useSites } from '../ui/useSites';
import { ANSWER_WITHIN_MS, siteStatusText, type SiteStatus } from '../lib/siteStatus';
import { SITES } from '../sites';

/**
 * The popup's list of sites while things change under it: a read can wait on a tab slow to answer, so
 * reads may finish out of order, and watchers speak while a read is out. The list must end up true.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Listener = (...args: unknown[]) => unknown;

/** The browser the popup reads: granted sites, open tabs, and tabs that never answer. */
function browserWith({ granted, tabs, silent = [] }: { granted: SiteId[]; tabs: Array<{ id: number; url: string }>; silent?: number[] }) {
  const on = new Set(granted);
  const listeners: Record<string, Listener[]> = {};
  const event = (name: string) => ({
    addListener: (listener: Listener) => void (listeners[name] ??= []).push(listener),
    removeListener: (listener: Listener) => void (listeners[name] = (listeners[name] ?? []).filter(other => other !== listener)),
  });
  const api = fakeBrowser as unknown as Record<string, Record<string, unknown>>;
  Object.assign(api.permissions!, {
    onAdded: event('added'),
    onRemoved: event('removed'),
    contains: async ({ origins }: { origins: string[] }) =>
      SITES.some(adapter => on.has(adapter.site) && adapter.matches.every(pattern => origins.includes(pattern))),
  });
  Object.assign(api.runtime!, { onMessage: event('message') });
  Object.assign(api.tabs!, {
    query: async ({ url }: { url: string[] }) => tabs.filter(tab => url.some(pattern => tab.url.startsWith(pattern.slice(0, -1)))),
    sendMessage: (tabId: number) =>
      silent.includes(tabId) ? new Promise(() => {}) : Promise.resolve({ answering: false, visible: true }),
  });
  const fire = (name: string, ...args: unknown[]) => (listeners[name] ?? []).forEach(listener => listener(...args));
  return { on, fire };
}

/** Renders the hook and keeps what it last showed. */
function mount() {
  let shown: SiteStatus[] | null = null;
  function Probe() {
    shown = useSites().sites;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
  return {
    line: (site: SiteId) => {
      const status = (shown as SiteStatus[] | null)?.find(candidate => candidate.adapter.site === site);
      return status ? siteStatusText(status) : 'not read yet';
    },
    unmount: () => act(() => root.unmount()),
  };
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  fakeBrowser.reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSites', () => {
  it('never lets an older read, slowed by a tab that would not answer, put back a site turned off', async () => {
    const browser = browserWith({
      granted: ['chatgpt.com', 'claude.ai'],
      tabs: [
        { id: 1, url: 'https://chatgpt.com/c/1' },
        { id: 7, url: 'https://claude.ai/chat/7' },
      ],
      silent: [7],
    });
    const popup = mount();
    // ChatGPT off, then Claude off a moment later, while the first reads still wait on tab 7.
    browser.on.delete('chatgpt.com');
    browser.fire('removed', { origins: ['https://chatgpt.com/*'] });
    await wait(300);
    browser.on.delete('claude.ai');
    browser.fire('removed', { origins: ['https://claude.ai/*'] });
    await wait(ANSWER_WITHIN_MS * 2);

    expect(popup.line('chatgpt.com')).toBe('Off');
    expect(popup.line('claude.ai')).toBe('Off');
    popup.unmount();
  });

  it('keeps what a watcher said while a read was out, even before the first read lands', async () => {
    const browser = browserWith({
      granted: ['chatgpt.com'],
      tabs: [
        { id: 1, url: 'https://chatgpt.com/c/1' },
        { id: 2, url: 'https://chatgpt.com/c/2' },
      ],
      silent: [2],
    });
    const popup = mount();
    await wait(100);
    // Tab 1 starts answering while the read still waits on tab 2.
    browser.fire('message', { type: ANSWER_STATE, answering: true, visible: true }, { tab: { id: 1 } });
    await wait(ANSWER_WITHIN_MS);

    expect(popup.line('chatgpt.com')).toBe('On · answering now');
    popup.unmount();
  });
});

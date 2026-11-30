// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { deviceToken } from '../lib/device';
import { linesPaused } from '../lib/pause';
import { SITES } from '../sites';
import { ASKS_FOR_A_SITE } from '../ui/SiteSwitches';

/**
 * The welcome page a fresh install opens, once the browser is linked: it does not stop at "linked". It
 * asks for the AI chat sites, since a linked browser with none on earns nothing, and says what to do to
 * see the line (the owner's decision, 2026-10-25).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;

/** A browser that has granted these sites, and an Awaitful server that knows the account. */
function browserWith(granted: string[]) {
  const event = () => ({ addListener: () => {}, removeListener: () => {} });
  const api = fakeBrowser as unknown as Record<string, Record<string, unknown>>;
  Object.assign(api.permissions!, {
    onAdded: event(),
    onRemoved: event(),
    contains: async ({ origins }: { origins: string[] }) =>
      SITES.some(adapter => granted.includes(adapter.site) && adapter.matches.every(pattern => origins.includes(pattern))),
  });
  Object.assign(api.runtime!, { onMessage: event() });
  Object.assign(api.tabs!, { query: async () => [] });
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ email: 'dev@example.com' }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
}

async function renderWelcome(): Promise<HTMLElement> {
  const { Welcome } = await import('../entrypoints/welcome/Welcome');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Welcome />));
  await act(async () => void (await new Promise(resolve => setTimeout(resolve, 50))));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  fakeBrowser.reset();
  vi.unstubAllGlobals();
});

describe('the welcome page, once linked', () => {
  it('shows every AI chat site with its switch, and says the browser asks', async () => {
    browserWith([]);
    await deviceToken.setValue('token');
    const page = await renderWelcome();
    expect(page.textContent).toContain('This browser is linked');
    expect(page.textContent).toContain('Now turn on the AI chat sites you use.');
    expect([...page.querySelectorAll('[role="switch"]')].map(button => button.getAttribute('aria-label'))).toEqual(
      SITES.map(adapter => adapter.name),
    );
    expect(page.textContent).toContain(ASKS_FOR_A_SITE);
    expect(page.textContent).not.toContain('nothing else to set up');
  });

  it('says what to do to see the line once a site is on', async () => {
    browserWith(['chatgpt.com', 'claude.ai', 'grok.com']);
    await deviceToken.setValue('token');
    const page = await renderWelcome();
    expect(page.textContent).toContain("You're set. Ask ChatGPT, Claude or Grok something");
  });

  it('says sponsored lines are paused, rather than that one will show, while they are', async () => {
    browserWith(['chatgpt.com']);
    await deviceToken.setValue('token');
    await linesPaused.setValue(true);
    const page = await renderWelcome();
    expect(page.textContent).toContain('Sponsored lines are paused in this browser');
    expect(page.textContent).not.toContain("You're set");
  });
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { deviceToken } from '../lib/device';
import { linesPaused } from '../lib/pause';
import { SITES } from '../sites';
import { ASKS_FOR_A_SITE, FINISH_SETTING_UP } from '../ui/SiteSwitches';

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
  history.replaceState(null, '', '/');
});

const dashboardButton = (page: HTMLElement) =>
  [...page.querySelectorAll('button')].find(button => button.textContent === 'Open your dashboard');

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

  /** Leaving for the dashboard before a site is on is how this step got skipped (owner, 2026-11-30). */
  it('keeps the way to the dashboard shut until a site is on, and says one finishes setting up', async () => {
    browserWith([]);
    await deviceToken.setValue('token');
    const page = await renderWelcome();
    expect(dashboardButton(page)?.disabled).toBe(true);
    expect(page.textContent).toContain(`${FINISH_SETTING_UP} ${ASKS_FOR_A_SITE}`);
  });

  it('opens the way to the dashboard once a site is on', async () => {
    browserWith(['gemini.google.com']);
    await deviceToken.setValue('token');
    const page = await renderWelcome();
    expect(dashboardButton(page)?.disabled).toBe(false);
    expect(page.textContent).not.toContain(FINISH_SETTING_UP);
  });
});

describe('the welcome page, while its link waits', () => {
  /** Approved on the website: the page that shows the sites next brings the person back to it, then
   *  and only then, and a screen reader lands on the news rather than on nothing. */
  it('comes back to the front once, when its link is approved, and puts focus on what changed', async () => {
    browserWith([]);
    const update = vi.fn(async () => ({}));
    Object.assign(fakeBrowser.tabs as unknown as Record<string, unknown>, {
      create: async () => ({ id: 2 }),
      getCurrent: async () => ({ id: 1, windowId: 7, active: false }),
      query: async () => [{ id: 2, windowId: 7, active: true, url: 'https://awaitful.test/link?state=abc&client=browser' }],
      update,
    });
    let approved = false;
    vi.stubGlobal('fetch', async (url: string) => {
      const body = url.includes('/v1/auth/link/poll')
        ? approved ? { token: 'approved' } : { pending: true }
        : url.includes('/v1/auth/link/start') ? {} : { email: 'dev@example.com' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    history.replaceState(null, '', '/welcome.html#link');
    const page = await renderWelcome();
    const askNow = async () =>
      act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await new Promise(resolve => setTimeout(resolve, 50));
      });

    // Not approved yet: it waits, and leaves the approval page in front.
    await askNow();
    expect(page.textContent).toContain('Waiting for your approval');
    expect(update).not.toHaveBeenCalled();

    approved = true;
    await askNow();
    expect(await deviceToken.getValue()).toBe('approved');
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(1, { active: true });
    expect(page.textContent).toContain('This browser is linked');
    expect(document.activeElement?.textContent).toBe('This browser is linked');
  });
});

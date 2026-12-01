// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { siteStatusText, type SiteStatus } from '../lib/siteStatus';
import { SITES } from '../sites';
import { ASKS_FOR_A_SITE, FINISH_SETTING_UP, setUpHint, SiteSwitches } from '../ui/SiteSwitches';

/**
 * The AI chat sites' switches, which the popup and the welcome page share (src/ui/SiteSwitches.tsx),
 * what the welcome page says under them while setting up, and the popup's prompt when a linked browser
 * has no site on: without one, nothing shows and nothing earns.
 */

// The popup reads its version from the manifest as it loads, which the stand-in browser leaves to the test.
(fakeBrowser.runtime as unknown as { getManifest: () => { version: string } }).getManifest = () => ({ version: '0.0.0' });
const { Linked } = await import('../entrypoints/popup/Popup');

let root: Root | undefined;
let host: HTMLElement | undefined;

function render(node: React.ReactNode): HTMLElement {
  // One rendered at a time: drawing another takes the last one off the page first.
  act(() => root?.unmount());
  host?.remove();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

const statusOf = (on: readonly string[]): SiteStatus[] => SITES.map(adapter => ({ adapter, on: on.includes(adapter.site), tabs: [] }));
const switches = (page: HTMLElement) => [...page.querySelectorAll<HTMLButtonElement>('[role="switch"]')];

describe('SiteSwitches', () => {
  it('lists every AI chat site with its switch, held while the browser has not answered', () => {
    const page = render(<SiteSwitches sites={null} canTurnOn turnOn={() => {}} turnOff={async () => {}} />);
    expect(switches(page).map(button => button.getAttribute('aria-label'))).toEqual(SITES.map(adapter => adapter.name));
    for (const button of switches(page)) expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(page.textContent).toContain('Checking');
  });

  it("says each site's state, and turns one on or off with its own adapter", () => {
    const turnOn = vi.fn();
    const turnOff = vi.fn(async () => {});
    const sites = statusOf(['claude.ai']);
    const page = render(<SiteSwitches sites={sites} canTurnOn turnOn={turnOn} turnOff={turnOff} />);
    for (const status of sites) expect(page.textContent).toContain(siteStatusText(status));
    const [chatgpt, claude] = switches(page);
    expect([chatgpt?.getAttribute('aria-checked'), claude?.getAttribute('aria-checked')]).toEqual(['false', 'true']);
    act(() => chatgpt!.click());
    expect(turnOn).toHaveBeenCalledWith(SITES[0]);
    act(() => claude!.click());
    expect(turnOff).toHaveBeenCalledWith(SITES[1]);
  });

  it('says which sites that are on Awaitful has paused, as the popup tells it, and the welcome page leaves it out', () => {
    const sites = statusOf(['claude.ai', 'grok.com']);
    const popup = render(<SiteSwitches sites={sites} canTurnOn turnOn={() => {}} turnOff={async () => {}} pausedByAwaitful={new Set(['claude.ai'] as const)} />);
    const statuses = () => [...popup.querySelectorAll('li')].map(row => row.textContent);
    expect(statuses()).toEqual(['ChatGPTOff', 'ClaudeOn · paused by Awaitful', 'GeminiOff', 'GrokOn · no tab open']);
    // Its switch is still the person's: on, and theirs to turn off.
    expect(switches(popup)[1]?.getAttribute('aria-checked')).toBe('true');
    const welcome = render(<SiteSwitches sites={sites} canTurnOn turnOn={() => {}} turnOff={async () => {}} />);
    expect(welcome.textContent).not.toContain('paused by Awaitful');
  });

  it('turns no site on for a browser that is not linked, but lets one that is on be turned off', () => {
    const turnOn = vi.fn();
    const turnOff = vi.fn(async () => {});
    const page = render(<SiteSwitches sites={statusOf(['claude.ai'])} canTurnOn={false} turnOn={turnOn} turnOff={turnOff} />);
    const [chatgpt, claude] = switches(page);
    expect(chatgpt?.getAttribute('aria-disabled')).toBe('true');
    expect(claude?.hasAttribute('aria-disabled')).toBe(false);
    act(() => chatgpt!.click());
    act(() => claude!.click());
    expect(turnOn).not.toHaveBeenCalled();
    expect(turnOff).toHaveBeenCalledWith(SITES[1]);
  });
});

describe('setUpHint', () => {
  it('says one site finishes setting up, and that the browser asks, until one is on; then what to do to see the line, on the sites that are on', () => {
    expect(setUpHint([])).toBe(`${FINISH_SETTING_UP} ${ASKS_FOR_A_SITE}`);
    expect(setUpHint(['ChatGPT'])).toMatch(/^You're set\. Ask ChatGPT something, and the line shows above the chat box while it answers\./);
    expect(setUpHint(['ChatGPT', 'Claude'])).toContain('Ask ChatGPT or Claude something');
    // A longer list as the store description writes one.
    expect(setUpHint(['ChatGPT', 'Claude', 'Gemini'])).toContain('Ask ChatGPT, Claude or Gemini something');
    expect(setUpHint(['ChatGPT', 'Claude', 'Gemini', 'Grok'])).toContain('Ask ChatGPT, Claude, Gemini or Grok something');
    expect(setUpHint(['ChatGPT'])).not.toMatch(/—/);
  });

  it('says lines are paused rather than that one will show, while the person has paused them', () => {
    expect(setUpHint(['ChatGPT'], true)).toMatch(/^Sponsored lines are paused in this browser/);
    expect(setUpHint([], true)).toBe(`${FINISH_SETTING_UP} ${ASKS_FOR_A_SITE}`);
  });
});

describe("the popup's linked view", () => {
  const account = { email: 'dev@example.com', todayUsd: '0.12', lifetimeUsd: '3.40' };

  it('says when no site is on, so no line can show, and takes the person to the sites', () => {
    const chooseSites = vi.fn();
    const page = render(<Linked account={account} unlink={async () => {}} noSiteOn chooseSites={chooseSites} paused={false} setPaused={() => {}} />);
    expect(page.textContent).toContain('No AI chat site is on yet, so no sponsored line can show.');
    const button = [...page.querySelectorAll('button')].find(element => element.textContent === 'Turn on sites');
    act(() => button!.click());
    expect(chooseSites).toHaveBeenCalledTimes(1);
  });

  it('leaves out the pause while no site is on, where it could change nothing', () => {
    const page = render(<Linked account={account} unlink={async () => {}} noSiteOn chooseSites={() => {}} paused={false} setPaused={() => {}} />);
    expect(page.querySelector('[role="switch"][aria-label="Sponsored lines"]')).toBeNull();
  });

  it('says nothing of the kind once a site is on', () => {
    const page = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused={false} setPaused={() => {}} />);
    expect(page.textContent).not.toContain('No AI chat site is on yet');
    expect(page.textContent).not.toContain('later version');
  });

  it('pauses sponsored lines in this browser from their switch, and says so while they are paused', () => {
    const setPaused = vi.fn();
    const lines = (page: HTMLElement) => page.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Sponsored lines"]')!;
    const on = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused={false} setPaused={setPaused} />);
    expect(lines(on).getAttribute('aria-checked')).toBe('true');
    expect(on.textContent).toContain('On while the AI answers');
    act(() => lines(on).click());
    expect(setPaused).toHaveBeenLastCalledWith(true);

    const off = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused setPaused={setPaused} />);
    expect(lines(off).getAttribute('aria-checked')).toBe('false');
    expect(off.textContent).toContain('Paused in this browser');
    act(() => lines(off).click());
    expect(setPaused).toHaveBeenLastCalledWith(false);

    // Awaitful holding lines back is said where the person looks, not only in Diagnostics.
    const gated = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused={false} setPaused={setPaused} held="gated" />);
    expect(gated.textContent).toContain('Not open to your account yet');
    const killed = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused={false} setPaused={setPaused} held="killed" />);
    expect(killed.textContent).toContain('Paused by Awaitful for now');
    // Paused by Awaitful on every site that is on here: lines are not off, but none can show.
    const sitesPaused = render(
      <Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused={false} setPaused={setPaused} held="sites-paused" />,
    );
    expect(sitesPaused.textContent).toContain('Paused by Awaitful on your sites for now');
    expect(lines(sitesPaused).getAttribute('aria-checked')).toBe('true');
    const both = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused setPaused={setPaused} held="killed" />);
    expect(both.textContent).toContain('Paused in this browser');

    // Until the browser has said, the switch is held rather than guessing.
    const unknown = render(<Linked account={account} unlink={async () => {}} noSiteOn={false} chooseSites={() => {}} paused={null} setPaused={setPaused} />);
    expect(lines(unknown).getAttribute('aria-disabled')).toBe('true');
  });
});

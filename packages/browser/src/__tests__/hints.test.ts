import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { EventHintsSchema } from '@awaitful/shared';
import { allowHints, browserFamilyOf, HINTS_CONSENT, hintsAllowed, languageOf, osFamilyOf, readHints, shareHints } from '../lib/hints';

/**
 * "Help match ads" (src/lib/hints.ts): golden rule 1's coarse, opt-in hints. What they say is nothing
 * finer than a family and a language without its region, and they are allowed only by the person: from
 * the switch in Chrome and Edge, by Firefox's own consent there.
 */

type Api = Record<string, Record<string, unknown>>;
const api = fakeBrowser as unknown as Api;

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('what the hints say', () => {
  const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
  const EDGE = `${CHROME} Edg/141.0.0.0`;
  const OPERA = `${CHROME} OPR/120.0.0.0`;

  it('names the kind of browser, as coarse as the store it came from', () => {
    expect(browserFamilyOf(true, CHROME)).toBe('firefox');
    expect(browserFamilyOf(false, CHROME)).toBe('chrome');
    expect(browserFamilyOf(false, EDGE)).toBe('edge');
    // Every other Chromium browser installs from the Chrome Web Store, and is called what it came from.
    expect(browserFamilyOf(false, OPERA)).toBe('chrome');
  });

  it("names the kind of system from the browser's own platform name, and nothing else for one it does not know", () => {
    expect(['mac', 'win', 'linux', 'cros', 'android', 'openbsd', 'fuchsia'].map(osFamilyOf)).toEqual([
      'macos',
      'windows',
      'linux',
      'chromeos',
      'other',
      'other',
      'other',
    ]);
  });

  it("says a language as its primary subtag alone, never its region or script, and nothing for what is not one", () => {
    expect(['en-US', 'pt_BR', 'zh-Hant-TW', 'EN', 'yue', 'fil'].map(languageOf)).toEqual(['en', 'pt', 'zh', 'en', 'yue', 'fil']);
    for (const tag of ['', 'english', 'e', '12', 'en US']) expect(languageOf(tag), tag).toBeUndefined();
  });

  it('reads them from the browser in exactly the shape the server takes', async () => {
    api.runtime!.getPlatformInfo = vi.fn(async () => ({ os: 'win', arch: 'x86-64' }));
    api.i18n!.getUILanguage = vi.fn(() => 'de-AT');
    const hints = await readHints(false);
    expect(hints).toEqual({ browser: 'chrome', os: 'windows', language: 'de' });
    expect(EventHintsSchema.parse(hints)).toEqual(hints);
  });
});

describe('whether they are allowed', () => {
  it('in Chrome and Edge, by the switch: off until the person turns it on', async () => {
    expect(await hintsAllowed(false)).toBe(false);
    expect(await allowHints(true, false)).toBe(true);
    expect(await shareHints.getValue()).toBe(true);
    expect(await hintsAllowed(false)).toBe(true);
    expect(await allowHints(false, false)).toBe(false);
    expect(await hintsAllowed(false)).toBe(false);
  });

  it("in Firefox, by the switch and Firefox's own consent for technical data together, which the switch asks for and gives back", async () => {
    let granted: string[] = [];
    const permissions = api.permissions!;
    permissions.getAll = vi.fn(async () => ({ origins: [], permissions: [], data_collection: granted }));
    permissions.request = vi.fn(async ({ data_collection }: { data_collection: string[] }) => {
      granted = [...data_collection];
      return true;
    });
    permissions.remove = vi.fn(async () => {
      granted = [];
      return true;
    });

    expect(await hintsAllowed(true)).toBe(false);
    expect(await allowHints(true, true)).toBe(true);
    expect(permissions.request).toHaveBeenCalledWith({ data_collection: [HINTS_CONSENT] });
    expect(await hintsAllowed(true)).toBe(true);
    expect(await allowHints(false, true)).toBe(false);
    expect(permissions.remove).toHaveBeenCalledWith({ data_collection: [HINTS_CONSENT] });
    expect(await hintsAllowed(true)).toBe(false);
    expect(await shareHints.getValue()).toBe(false);
    // Firefox's consent alone, as its install prompt gives it with its own box ticked, allows nothing.
    granted = [HINTS_CONSENT];
    expect(await hintsAllowed(true)).toBe(false);
    // Turned on, the switch asks; one Firefox refuses leaves it off.
    granted = [];
    permissions.request = vi.fn(async () => false);
    expect(await allowHints(true, true)).toBe(false);
    expect(await shareHints.getValue()).toBe(false);
    expect(await hintsAllowed(true)).toBe(false);
  });

  it('in a Firefox too old to say what data it allows, as not allowed', async () => {
    api.permissions!.getAll = vi.fn(async () => ({ origins: [], permissions: [] }));
    expect(await hintsAllowed(true)).toBe(false);
  });
});

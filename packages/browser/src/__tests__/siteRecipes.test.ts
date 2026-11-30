import { describe, expect, it, vi } from 'vitest';
import { SITE_RECIPES, type SiteRecipeSet } from '@awaitful/shared';
import { HttpError } from '@awaitful/shared/client';
import { readSiteRecipes } from '@awaitful/shared/site-recipes';
import {
  effectiveSites,
  layoutKeyOf,
  SiteRecipes,
  type RecipesChange,
  type StoredSiteRecipes,
} from '../background/siteRecipes';
import { BUILT_IN } from '../sites/builtIn';

/**
 * Awaitful's site settings as the background keeps them (src/background/siteRecipes.ts): asked for with
 * nothing on the request, only when it may and at most every five minutes, every ask counting; kept as
 * they came and read again on every load; and laid over the built-in selectors site by site.
 */

const FIVE_MINUTES = SITE_RECIPES.refreshAfterSeconds * 1000;
const NOW = Date.UTC(2026, 9, 26, 12, 0);

/** Claude paused for everyone, and Grok's markers corrected. */
const DOCUMENT: SiteRecipeSet = {
  schemaVersion: 1,
  version: 12,
  sites: {
    'claude.ai': { enabled: false },
    'grok.com': { answering: ['[data-testid="stop-model-response"]'] },
  },
};

/** The site settings with stand-ins for the background, the server and storage, as a test sets them. */
function recipes({ kept = null as unknown, linked = true, answer = (async () => DOCUMENT) as () => Promise<unknown> } = {}) {
  const clock = { now: NOW };
  const state = { linked, answer };
  const saved: StoredSiteRecipes[] = [];
  const changes: RecipesChange[] = [];
  const request = vi.fn((..._args: unknown[]) => state.answer());
  const deps = {
    mayAsk: vi.fn(() => state.linked),
    request,
    load: vi.fn(async () => kept),
    save: vi.fn(async (value: StoredSiteRecipes) => void saved.push(value)),
    now: () => clock.now,
  };
  return { recipes: new SiteRecipes(deps, change => changes.push(change)), deps, request, clock, state, saved, changes };
}

describe('asking for them', () => {
  it('asks only while it may: never before this browser is linked, while its lines are paused, or in a build with no server', async () => {
    const h = recipes({ linked: false });
    await h.recipes.refreshIfStale();
    expect(h.request).not.toHaveBeenCalled();
    expect(h.saved).toEqual([]);
    h.state.linked = true;
    await h.recipes.refreshIfStale();
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it('asks with nothing at all: no token, no site, no version', async () => {
    const h = recipes();
    await h.recipes.refreshIfStale();
    expect(h.request.mock.calls).toEqual([[]]);
  });

  it('asks again only once what it has is five minutes old, by the wall clock, or from a clock since set back', async () => {
    const h = recipes();
    await h.recipes.refreshIfStale();
    h.clock.now = NOW + FIVE_MINUTES - 1;
    await h.recipes.refreshIfStale();
    expect(h.request).toHaveBeenCalledTimes(1);
    h.clock.now = NOW + FIVE_MINUTES;
    await h.recipes.refreshIfStale();
    expect(h.request).toHaveBeenCalledTimes(2);
    // The clock set back an hour: what it has says it was asked in the future, which is no guide.
    h.clock.now = NOW;
    await h.recipes.refreshIfStale();
    expect(h.request).toHaveBeenCalledTimes(3);
  });

  it('counts an ask that failed toward the five minutes, so a failing server is asked no more often', async () => {
    const h = recipes({ answer: async () => Promise.reject(new HttpError(503, 'GET /v1/site-recipes → 503')) });
    await h.recipes.refreshIfStale();
    h.clock.now = NOW + FIVE_MINUTES - 1;
    await h.recipes.refreshIfStale();
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it('makes one ask at a time, which every caller meanwhile shares', async () => {
    let answer: (value: unknown) => void = () => {};
    const h = recipes({ answer: () => new Promise(resolve => (answer = resolve)) });
    const asks = [h.recipes.refreshIfStale(), h.recipes.refreshIfStale(), h.recipes.refreshIfStale()];
    await vi.waitFor(() => expect(h.request).toHaveBeenCalledTimes(1));
    answer(DOCUMENT);
    await Promise.all(asks);
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it('never fails, even when storage does', async () => {
    const h = recipes();
    h.deps.save.mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
    await expect(h.recipes.refreshIfStale()).resolves.toBeUndefined();
    // What came is in use all the same.
    expect(h.recipes.site('claude.ai').enabled).toBe(false);
  });
});

describe('what each answer leaves', () => {
  it('keeps a document it can read, exactly as it came, with when it asked', async () => {
    const h = recipes();
    await h.recipes.refreshIfStale();
    expect(h.saved).toEqual([{ received: DOCUMENT, checkedAt: NOW, result: 'fetched' }]);
    expect(h.recipes.status()).toEqual({
      version: 12,
      paused: ['claude.ai'],
      corrected: ['grok.com'],
      builtInFor: [],
      newer: false,
      lastCheck: { at: NOW, result: 'fetched' },
    });
  });

  it('goes back to built in, every site on, when Awaitful has saved nothing', async () => {
    const h = recipes({ kept: { received: DOCUMENT, checkedAt: NOW - FIVE_MINUTES, result: 'fetched' }, answer: async () => undefined });
    await h.recipes.ready;
    expect(h.recipes.site('claude.ai').enabled).toBe(false);
    await h.recipes.refreshIfStale();
    expect(h.saved).toEqual([{ received: null, checkedAt: NOW, result: 'none' }]);
    expect(h.recipes.site('claude.ai')).toEqual(effectiveSites()['claude.ai']);
    expect(h.recipes.status()).toMatchObject({ version: undefined, paused: [], lastCheck: { result: 'none' } });
  });

  it('keeps the last good copy for anything else: no document, an error, no answer', async () => {
    const kept = { received: DOCUMENT, checkedAt: NOW - FIVE_MINUTES, result: 'fetched' as const };
    for (const [answer, expected] of [
      [async () => ({ version: 'twelve', sites: {} }), { result: 'refused' }],
      [async () => null, { result: 'refused' }],
      [async () => Promise.reject(new SyntaxError('Unexpected token < in JSON')), { result: 'refused' }],
      [async () => Promise.reject(new HttpError(503, 'GET /v1/site-recipes → 503')), { result: 'server-error', status: 503 }],
      [async () => Promise.reject(new TypeError('Failed to fetch')), { result: 'unreachable' }],
      [async () => Promise.reject(new Error('timed out')), { result: 'unreachable' }],
    ] as const) {
      const h = recipes({ kept, answer });
      await h.recipes.refreshIfStale();
      expect(h.saved, expected.result).toEqual([{ received: DOCUMENT, checkedAt: NOW, ...expected }]);
      expect(h.recipes.site('claude.ai').enabled, expected.result).toBe(false);
      expect(h.recipes.status().version, expected.result).toBe(12);
      expect(h.changes, expected.result).toEqual([]);
    }
  });

  it('keeps nothing it cannot read, with nothing good before it: built in throughout', async () => {
    const h = recipes({ answer: async () => ({ schemaVersion: 1, sites: {} }) });
    await h.recipes.refreshIfStale();
    expect(h.saved).toEqual([{ received: null, checkedAt: NOW, result: 'refused' }]);
    expect(h.recipes.status()).toMatchObject({ version: undefined, lastCheck: { result: 'refused' } });
  });

  it("goes by the built-in selectors of a site whose corrections fail this version's rule, and by the document elsewhere", async () => {
    const h = recipes({
      answer: async () => ({
        ...DOCUMENT,
        sites: { ...DOCUMENT.sites, 'gemini.google.com': { answering: ['[aria-label^="Stop"]'] } },
      }),
    });
    await h.recipes.refreshIfStale();
    expect(h.recipes.site('gemini.google.com').answering).toEqual(BUILT_IN['gemini.google.com'].answering);
    expect(h.recipes.site('grok.com').answering).toEqual(['[data-testid="stop-model-response"]']);
    expect(h.recipes.status()).toMatchObject({ corrected: ['grok.com'], builtInFor: ['gemini.google.com'] });
  });

  it('holds the switches of a document in a shape it does not know, and none of its corrections', async () => {
    const h = recipes({ answer: async () => ({ ...DOCUMENT, schemaVersion: 2 }) });
    await h.recipes.refreshIfStale();
    expect(h.recipes.site('claude.ai').enabled).toBe(false);
    expect(h.recipes.site('grok.com').answering).toEqual(BUILT_IN['grok.com'].answering);
    expect(h.recipes.status()).toMatchObject({ newer: true, paused: ['claude.ai'], corrected: [] });
  });
});

describe('what is kept', () => {
  it('is read again as it loads, with the rule of the version reading it', async () => {
    const h = recipes({ kept: { received: DOCUMENT, checkedAt: NOW - 1000, result: 'fetched' } });
    expect(h.recipes.site('claude.ai').enabled).toBe(true);
    await h.recipes.ready;
    expect(h.recipes.site('claude.ai').enabled).toBe(false);
    expect(h.recipes.site('grok.com').answering).toEqual(['[data-testid="stop-model-response"]']);
    // Fresh: not asked again yet, and nothing said to have changed, since nothing used it before.
    await h.recipes.refreshIfStale();
    expect(h.request).not.toHaveBeenCalled();
    expect(h.changes).toEqual([]);
  });

  it('counts as never asked when it is not what this keeps, or storage cannot be read', async () => {
    for (const kept of [{ received: DOCUMENT }, { received: DOCUMENT, checkedAt: '12', result: 'fetched' }, { checkedAt: NOW, result: 'maybe' }, 'x']) {
      const h = recipes({ kept });
      await h.recipes.refreshIfStale();
      expect(h.request, JSON.stringify(kept)).toHaveBeenCalledTimes(1);
    }
    const failing = recipes();
    failing.deps.load.mockRejectedValueOnce(new Error('storage unavailable'));
    const unreadable = new SiteRecipes(failing.deps, () => {});
    await unreadable.refreshIfStale();
    expect(failing.request).toHaveBeenCalledTimes(1);
  });
});

describe('each site as the extension goes by it', () => {
  it('is built in and on with nothing from Awaitful', () => {
    for (const [site, built] of Object.entries(BUILT_IN) as Array<[keyof typeof BUILT_IN, (typeof BUILT_IN)[keyof typeof BUILT_IN]]>) {
      expect(effectiveSites()[site]).toMatchObject({ enabled: true, ...built });
    }
  });

  it('takes each corrected field whole, and keeps the rest built in', () => {
    const reading = readSiteRecipes({
      schemaVersion: 1,
      version: 4,
      sites: { 'chatgpt.com': { dark: ['html.night'], layouts: [{ chatBox: ['form .box'], room: { target: 'form.composer', at: 'end' } }] } },
    });
    expect(reading?.builtInFor).toEqual([]);
    const chatgpt = effectiveSites(reading)['chatgpt.com'];
    expect(chatgpt.dark).toEqual(['html.night']);
    expect(chatgpt.layouts).toEqual([{ chatBox: ['form .box'], room: { target: 'form.composer', at: 'end' } }]);
    expect(chatgpt.answering).toEqual(BUILT_IN['chatgpt.com'].answering);
    expect(chatgpt.followsSystem).toEqual(BUILT_IN['chatgpt.com'].followsSystem);
  });

  it("names each set by a key of its own, the same whatever order its fields came in, and changed only by its own fields", () => {
    const built = effectiveSites();
    const keys = Object.values(built).map(site => site.layoutKey);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{8}$/);
    expect(new Set(keys).size).toBe(keys.length);
    const claude = built['claude.ai'];
    const reordered = {
      followsSystem: [...claude.followsSystem],
      dark: [...claude.dark],
      layouts: claude.layouts.map(({ room, chatBox }) => ({ ...(room ? { room: { at: room.at, target: room.target } } : {}), chatBox })),
    };
    expect(layoutKeyOf(reordered)).toBe(claude.layoutKey);
    // Its markers are no part of where the line goes.
    expect(effectiveSites(readSiteRecipes({ schemaVersion: 1, version: 2, sites: { 'claude.ai': { answering: ['[data-x="y"]'] } } }))['claude.ai'].layoutKey).toBe(
      claude.layoutKey,
    );
    // Where a room's strip goes is.
    expect(layoutKeyOf({ ...claude, layouts: [{ ...claude.layouts[0]!, room: { target: '[data-cds="ChatComposer"]', at: 'end' } }] })).not.toBe(
      claude.layoutKey,
    );
  });

  it('is the FNV-1a hash of the set, as 8 hex characters', () => {
    // FNV-1a over the bytes of the set's JSON with sorted keys: {"dark":[],"followsSystem":[],"layouts":[]}.
    expect(layoutKeyOf({ layouts: [], dark: [], followsSystem: [] })).toBe(fnv1a('{"dark":[],"followsSystem":[],"layouts":[]}'));
    expect(fnv1a('')).toBe('811c9dc5');
    expect(fnv1a('a')).toBe('e40c292c');
    expect(fnv1a('foobar')).toBe('bf9cf968');
  });
});

describe('what it says changed', () => {
  it("names the sites whose switch moved and those whose markers did, and nothing for a site's layouts alone", async () => {
    const h = recipes();
    await h.recipes.refreshIfStale();
    expect(h.changes).toEqual([{ enabled: ['claude.ai'], markers: ['grok.com'] }]);

    h.clock.now += FIVE_MINUTES;
    h.state.answer = async () => ({
      schemaVersion: 1,
      version: 13,
      sites: { ...DOCUMENT.sites, 'grok.com': { ...DOCUMENT.sites['grok.com'], dark: ['html.night'] } },
    });
    await h.recipes.refreshIfStale();
    expect(h.changes).toHaveLength(1);

    h.clock.now += FIVE_MINUTES;
    h.state.answer = async () => undefined;
    await h.recipes.refreshIfStale();
    expect(h.changes.at(-1)).toEqual({ enabled: ['claude.ai'], markers: ['grok.com'] });
  });
});

/** The reference FNV-1a 32-bit hash, written out here on its own, in exact arithmetic. */
function fnv1a(text: string): string {
  let hash = 2166136261n;
  for (const byte of new TextEncoder().encode(text)) hash = ((hash ^ BigInt(byte)) * 16777619n) % 2n ** 32n;
  return hash.toString(16).padStart(8, '0');
}

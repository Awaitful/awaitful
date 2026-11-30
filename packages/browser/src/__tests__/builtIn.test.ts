// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { SITE_IDS, SITE_RECIPES, type SiteSelectors } from '@awaitful/shared';
import { SiteSelectorsSchema } from '@awaitful/shared/site-recipes';
import { KILLSWITCH_EVERY_MS } from '../background/lines';
import { REQUEST_TIMEOUT_MS } from '../background/serving';
import { BUILT_IN } from '../sites/builtIn';

/**
 * The selectors the extension has built in (src/sites/builtIn.ts): one set for each site, held to the
 * schema Awaitful's server holds its corrections to, so built-in and corrected selectors answer to one
 * rule. Where they came from is in src/sites/README.md, and each site's markers are read against its
 * pages in sites.test.ts.
 */

/** Every selector in a site's set, whatever its role. */
const selectorsOf = (set: SiteSelectors) => [
  ...set.answering,
  ...set.layouts.flatMap(layout => [
    ...layout.chatBox,
    ...(layout.room ? [layout.room.target] : []),
    ...(layout.free ? [layout.free.within, ...(layout.free.except ?? [])] : []),
    ...(layout.seeThrough ?? []),
  ]),
  ...set.dark,
  ...set.followsSystem,
];

describe('the built-in selectors', () => {
  it('give every site the contract names one set, and no site beyond them', () => {
    expect(Object.keys(BUILT_IN).sort()).toEqual([...SITE_IDS].sort());
  });

  it('pass, site by site, the schema the server holds its corrections to', () => {
    // Plain selectors, the floor in the roles that fail open, the caps, a chat box in every layout, and
    // room made for the line or space the page leaves in each, never both: with free space only that
    // space is empty (src/line/run.ts), so a room made beside it would be held down as covered.
    for (const site of SITE_IDS) {
      const parsed = SiteSelectorsSchema.safeParse(BUILT_IN[site]);
      expect(parsed.success ? [] : parsed.error.issues, site).toEqual([]);
    }
  });

  it('are selectors the page can parse', () => {
    const all = SITE_IDS.flatMap(site => selectorsOf(BUILT_IN[site]));
    expect(all.length).toBeGreaterThan(SITE_IDS.length * 4);
    for (const selector of all) expect(() => document.querySelector(selector), selector).not.toThrow();
  });
});

describe('how soon a correction reaches a line already up in view', () => {
  it('is within the time the Serving page promises: the server copy, the browser copy, the half-minute check and one request', () => {
    // A save reaches the server's copy within serverCacheSeconds; a browser asks again once its copy is
    // refreshAfterSeconds old, at the next check while a line is up, and waits at most REQUEST_TIMEOUT_MS
    // for the answer. The next check is set half a minute (KILLSWITCH_EVERY_MS) after the killswitch poll
    // of the one before settles, and that poll can itself wait REQUEST_TIMEOUT_MS, so two checks can be
    // that much further apart (src/background/lines.ts, watchKillswitch).
    const worst =
      SITE_RECIPES.serverCacheSeconds +
      SITE_RECIPES.refreshAfterSeconds +
      (KILLSWITCH_EVERY_MS + REQUEST_TIMEOUT_MS) / 1000 +
      REQUEST_TIMEOUT_MS / 1000;
    expect(worst).toBeLessThanOrEqual(SITE_RECIPES.reachesBrowsersWithinSeconds);
  });
});

import { storage } from 'wxt/utils/storage';
import { SITE_IDS, SITE_RECIPES, type SiteId, type SiteLayout } from '@awaitful/shared';
import { HttpError } from '@awaitful/shared/client';
import { canonicalJson, readSiteRecipes, type SiteRecipeReading } from '@awaitful/shared/site-recipes';
import { BUILT_IN } from '../sites/builtIn';

/**
 * What the extension goes by on each AI chat site: the selectors it has built in (src/sites/builtIn.ts),
 * each field replaced whole by Awaitful's correction where it has one, and whether Awaitful has the
 * site on (BUILD_PLAN 25G). Only the background reads it, and hands each page script what it needs in
 * its own message: the watcher its markers, the line its layouts.
 *
 * Awaitful's settings are one small document, the same for everyone, asked of the server with nothing
 * on the request: no token, no query, no cookie. It is asked for only once this browser is linked and
 * while its lines are not paused, at most once every five minutes however each ask went, and only at a
 * moment the background is busy anyway: a watcher asking whether its site is on, a line about to go up,
 * or the half-minute check while one is up (lines.ts). It never makes the extension run anywhere new.
 *
 * The document is kept as it came, and read again on every load with the rule this version holds
 * every selector to (readSiteRecipes): a site whose corrections fail it keeps its built-in selectors,
 * without touching the others, and a switch-off is read on its own, so it holds even then.
 */

/** How the last ask for Awaitful's site settings went. */
export type CheckResult =
  /** A document came, and was read. */
  | 'fetched'
  /** Awaitful has saved none: every site on, with its built-in selectors. */
  | 'none'
  /** What came was no document this version can read: the last good one is kept. */
  | 'refused'
  /** No answer came in time, or none at all: the last good one is kept. */
  | 'unreachable'
  /** Awaitful answered with an error: the last good one is kept. */
  | 'server-error';

const RESULTS: readonly CheckResult[] = ['fetched', 'none', 'refused', 'unreachable', 'server-error'];

/** What is kept: the last good document exactly as it came, and how the last ask went. */
export interface StoredSiteRecipes {
  /** The last document read, as it came, or null for none. */
  received: unknown;
  /** When it was last asked for, by the wall clock, which holds across stops of the background. */
  checkedAt: number;
  result: CheckResult;
  /** The status of a server error. */
  status?: number | undefined;
}

/**
 * Kept for the extension alone, through restarts and unlinking alike: it is the same for everyone, and
 * says nothing about this browser.
 */
export const storedSiteRecipes = storage.defineItem<StoredSiteRecipes>('local:siteRecipes');

/** One site as the extension goes by it now. */
export interface EffectiveSite {
  /** Awaitful has the site on: false once it has paused sponsored lines there for everyone. */
  enabled: boolean;
  /** The markers the watcher looks for. */
  answering: readonly string[];
  /** Names this set of layouts and theme markers: it changes only when one of them does. */
  layoutKey: string;
  layouts: readonly SiteLayout[];
  dark: readonly string[];
  followsSystem: readonly string[];
}

/** Where the site settings came from, for Diagnostics: never a selector. */
export interface SiteSettingsStatus {
  /** The version of Awaitful's document in use; none while every site goes by its built-in selectors. */
  version?: number | undefined;
  /** The sites Awaitful has paused sponsored lines on, for everyone. */
  paused: SiteId[];
  /** The sites going by Awaitful's corrections. */
  corrected: SiteId[];
  /** The sites whose corrections this version cannot use: built in there. */
  builtInFor: SiteId[];
  /** The document is in a shape this version does not know: every site built in, its switches still held. */
  newer: boolean;
  /** The last ask, and how it went. */
  lastCheck?: { at: number; result: CheckResult; status?: number | undefined } | undefined;
}

/** Which sites a newly adopted document changed: their switch, or the markers their watchers look for. */
export interface RecipesChange {
  enabled: SiteId[];
  markers: SiteId[];
}

/** What the site settings need from the background, the server and storage, so tests can give it stand-ins. */
export interface SiteRecipesDeps {
  /** Whether it may ask now: this build has a server, this browser is linked, and its lines are not paused. */
  mayAsk(): boolean;
  /** The ask itself: undefined for "nothing saved", the document otherwise. */
  request(): Promise<unknown>;
  load(): Promise<unknown>;
  save(value: StoredSiteRecipes): Promise<void>;
  /** The wall clock: the copy outlives the background. */
  now(): number;
}

export class SiteRecipes {
  /** Done once the kept copy is loaded and read: nothing it says before then is more than built in. */
  readonly ready: Promise<void>;
  private stored: StoredSiteRecipes | null = null;
  private reading: SiteRecipeReading | undefined;
  private sites = effectiveSites();
  /** The ask on its way, which every caller meanwhile shares. */
  private asking: Promise<void> | undefined;

  constructor(
    private readonly deps: SiteRecipesDeps,
    /** Told after a document changed a site's switch or markers, so lines and watchers follow. */
    private readonly changed: (change: RecipesChange) => void,
  ) {
    this.ready = deps.load().then(
      kept => {
        const stored = storedOf(kept);
        // An ask that came back while this was loading is newer than what was kept.
        if (stored && this.stored === null) this.use(stored, false);
      },
      () => {},
    );
  }

  /** A site as the extension goes by it now. */
  site(site: SiteId): EffectiveSite {
    return this.sites[site];
  }

  status(): SiteSettingsStatus {
    const { reading, stored } = this;
    return {
      version: reading?.version,
      paused: reading ? [...reading.off] : [],
      corrected: SITE_IDS.filter(site => reading?.corrections[site] !== undefined),
      builtInFor: reading ? [...reading.builtInFor] : [],
      newer: reading?.newer ?? false,
      lastCheck: stored ? { at: stored.checkedAt, result: stored.result, ...(stored.status ? { status: stored.status } : {}) } : undefined,
    };
  }

  /**
   * Ask Awaitful again if it may, and the copy held is five minutes old: never sooner, however the last
   * ask went. One ask at a time, shared by every caller; it never fails, and keeps the last good copy
   * whatever the answer.
   */
  refreshIfStale(): Promise<void> {
    this.asking ??= this.ask().finally(() => {
      this.asking = undefined;
    });
    return this.asking;
  }

  private async ask(): Promise<void> {
    try {
      await this.ready;
      if (!this.deps.mayAsk() || !this.stale()) return;
      const next = await this.answer(this.deps.now());
      this.use(next, true);
      await this.deps.save(next);
    } catch {
      // Storage refused, say: what was asked is in use until the background next stops.
    }
  }

  /** Whether the copy is too old to go by: never asked, five minutes old, or from a clock since set back. */
  private stale(): boolean {
    if (!this.stored) return true;
    const age = this.deps.now() - this.stored.checkedAt;
    return age < 0 || age >= SITE_RECIPES.refreshAfterSeconds * 1000;
  }

  /** What one ask leaves to keep: the new document, none, or the last good one with why. */
  private async answer(at: number): Promise<StoredSiteRecipes> {
    const kept = this.stored?.received ?? null;
    try {
      const answer = await this.deps.request();
      if (answer === undefined) return { received: null, checkedAt: at, result: 'none' };
      if (readSiteRecipes(answer)) return { received: answer, checkedAt: at, result: 'fetched' };
      return { received: kept, checkedAt: at, result: 'refused' };
    } catch (err) {
      if (err instanceof HttpError) return { received: kept, checkedAt: at, result: 'server-error', status: err.status };
      // An answer that is not JSON at all is no document either.
      if (err instanceof SyntaxError) return { received: kept, checkedAt: at, result: 'refused' };
      return { received: kept, checkedAt: at, result: 'unreachable' };
    }
  }

  /** Go by what is kept from now on, and say which sites' switch or markers that changed. */
  private use(stored: StoredSiteRecipes, announce: boolean): void {
    const before = this.sites;
    this.stored = stored;
    this.reading = stored.received === null ? undefined : readSiteRecipes(stored.received);
    this.sites = effectiveSites(this.reading);
    if (!announce) return;
    const enabled = SITE_IDS.filter(site => before[site].enabled !== this.sites[site].enabled);
    const markers = SITE_IDS.filter(site => canonicalJson(before[site].answering) !== canonicalJson(this.sites[site].answering));
    if (enabled.length > 0 || markers.length > 0) this.changed({ enabled, markers });
  }
}

/** What storage held, if it is what this keeps: anything else is as good as never asked. */
function storedOf(value: unknown): StoredSiteRecipes | null {
  const stored = value as Partial<StoredSiteRecipes> | null;
  if (typeof stored?.checkedAt !== 'number' || !RESULTS.includes(stored.result as CheckResult)) return null;
  return {
    received: stored.received ?? null,
    checkedAt: stored.checkedAt,
    result: stored.result as CheckResult,
    ...(typeof stored.status === 'number' ? { status: stored.status } : {}),
  };
}

/**
 * Every site as a reading of Awaitful's document leaves it (readSiteRecipes, which has checked each
 * site's corrections against the rule the built-in ones follow), or with no reading, as built in and on.
 */
export function effectiveSites(reading?: SiteRecipeReading): Readonly<Record<SiteId, EffectiveSite>> {
  const sites = {} as Record<SiteId, EffectiveSite>;
  for (const site of SITE_IDS) {
    const built = BUILT_IN[site];
    const fix = reading?.corrections[site];
    const layouts = fix?.layouts ?? built.layouts;
    const dark = fix?.dark ?? built.dark;
    const followsSystem = fix?.followsSystem ?? built.followsSystem;
    sites[site] = {
      enabled: !(reading?.off.includes(site) ?? false),
      answering: fix?.answering ?? built.answering,
      layoutKey: layoutKeyOf({ layouts, dark, followsSystem }),
      layouts,
      dark,
      followsSystem,
    };
  }
  return sites;
}

/**
 * A set's key: the FNV-1a hash of its JSON with sorted keys, as 8 hex characters. The line's element
 * carries it, and the room styles for the set are keyed to it (lineStyles.ts).
 */
export function layoutKeyOf(slot: Pick<EffectiveSite, 'layouts' | 'dark' | 'followsSystem'>): string {
  let hash = 0x811c9dc5;
  const json = canonicalJson({ layouts: slot.layouts, dark: slot.dark, followsSystem: slot.followsSystem });
  for (const byte of new TextEncoder().encode(json)) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

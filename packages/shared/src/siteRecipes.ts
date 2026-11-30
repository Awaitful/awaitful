import { z } from 'zod';
import { SITE_RECIPES } from './constants.js';
import { SITE_IDS } from './schemas.js';
import type { SiteCorrections, SiteId } from './types.js';
import { namesItsElement, selectorProblem } from './plainSelector.js';

export * from './plainSelector.js';

/**
 * Site recipes (BUILD_PLAN 25G): one small document, the same for everyone, served at
 * GET /v1/site-recipes. For each AI chat site the browser extension runs on, it says whether Awaitful
 * has switched that site off, and gives any corrections to the selectors the extension has built in
 * (packages/browser/src/sites/builtIn.ts): the answering markers, the layouts and the theme markers.
 * Each correction replaces its built-in field whole; lists are never merged.
 *
 * It never holds where the extension runs (its page patterns and the pages it leaves out), which AI
 * answers there, a new site, a timing, CSS, an address or text: it can stop the extension on a site, or
 * point it elsewhere on a page it already runs on, never make it run anywhere new.
 *
 * Strict where it is written, lenient where it is read. The server saves a site's corrections only once
 * `SiteCorrectionsSchema` accepts them. Every reader (the extension, billing and the public GET) goes
 * through `readSiteRecipes`, which reads each site's switch on its own, in every version of the
 * document, so a switch-off holds even where that site's corrections cannot be used, and keeps a
 * site's built-in selectors where its corrections fail, without touching the other sites.
 *
 * Its own subpath, `@awaitful/shared/site-recipes`, keeps the schema and the rule's patterns out of every
 * page that imports the package's main entry (see index.ts on `./wireframe`).
 */

const issue = (ctx: z.RefinementCtx, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });

/** A selector the extension may use: a plain one (plainSelector.ts). */
const Selector = z.string().superRefine((selector, ctx) => {
  const problem = selectorProblem(selector);
  if (problem) issue(ctx, problem);
});

/**
 * A selector in a role where a broad one fails open: answering markers, a room's target, free space and
 * the layers to look beneath. Besides being plain, it must name its element (namesItsElement).
 */
const Narrow = z.string().superRefine((selector, ctx) => {
  const problem = selectorProblem(selector);
  if (problem) issue(ctx, problem);
  else if (!namesItsElement(selector)) {
    issue(
      ctx,
      'names only a kind of element, which nearly every page has: name a class, a whole attribute value or a data- attribute of it, or of its parent with >',
    );
  }
});

function list<T extends z.ZodTypeAny>(item: T, min: 0 | 1) {
  return z
    .array(item)
    .min(min, 'give at least one')
    .max(SITE_RECIPES.listMax, `holds more than ${SITE_RECIPES.listMax}`);
}

/** One way a site lays out its conversation and its chat box (SiteLayout in types.ts). */
export const SiteLayoutSchema = z
  .object({
    chatBox: list(Selector, 1),
    room: z
      .object({
        target: Narrow,
        at: z.enum(['start', 'end'], { errorMap: () => ({ message: 'is start or end' }) }),
      })
      .strict()
      .optional(),
    // `except` is never empty when given: an empty list would make everything inside `within` free.
    free: z.object({ within: Narrow, except: list(Selector, 1).optional() }).strict().optional(),
    seeThrough: list(Narrow, 1).optional(),
  })
  .strict()
  .refine(layout => (layout.room === undefined) !== (layout.free === undefined), {
    message: 'makes room above the chat box or uses space the page leaves free: one of the two, never both',
  });

/** A site's whole set of selectors, as the extension builds them in (SiteSelectors in types.ts). */
export const SiteSelectorsSchema = z
  .object({
    answering: list(Narrow, 1),
    layouts: z
      .array(SiteLayoutSchema)
      .min(1, 'give at least one')
      .max(SITE_RECIPES.layoutsMax, `holds more than ${SITE_RECIPES.layoutsMax}`),
    dark: list(Selector, 0),
    followsSystem: list(Selector, 0),
  })
  .strict();

/** Awaitful's corrections to one site: each field given replaces the built-in one whole. */
export const SiteCorrectionsSchema = SiteSelectorsSchema.partial();

/** One site's entry in the document: off is only ever written as `false`, and absent means on. */
const SiteRecipeEntrySchema = SiteCorrectionsSchema.extend({ enabled: z.literal(false).optional() }).strict();

const SITES_SHAPE = {
  'chatgpt.com': SiteRecipeEntrySchema.optional(),
  'claude.ai': SiteRecipeEntrySchema.optional(),
  'gemini.google.com': SiteRecipeEntrySchema.optional(),
  'grok.com': SiteRecipeEntrySchema.optional(),
} satisfies Record<SiteId, z.ZodTypeAny>;

/**
 * What GET /v1/site-recipes answers (SiteRecipeSet in types.ts), held strictly: the server rebuilds it
 * through readSiteRecipes and then checks it with this, so nothing but these fields can leave it. The
 * sites are named one by one, never as a record of any site: zod refuses a whole record over one key it
 * does not know, and the reader below must never do that.
 */
export const SiteRecipeSetSchema = z
  .object({
    schemaVersion: z.literal(SITE_RECIPES.schemaVersion),
    version: z.number().int().positive(),
    sites: z.object(SITES_SHAPE).strict(),
  })
  .strict();

/** What a reader makes of a document. */
export interface SiteRecipeReading {
  /** The server's number for this version of the document. */
  version: number;
  /** Written in a shape this build does not know: no corrections are used, every switch-off is. */
  newer: boolean;
  /** The sites Awaitful has switched off. */
  off: SiteId[];
  /** Each site's corrections this build can use. A site with none uses its built-in selectors. */
  corrections: Partial<Record<SiteId, SiteCorrections>>;
  /** The sites whose corrections this build cannot use: they keep their built-in selectors. */
  builtInFor: SiteId[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

interface Document {
  version: number;
  schemaVersion: unknown;
  sites: Record<string, unknown>;
}

/** The parts every version of the document shares, or undefined when it is not one. */
function documentOf(value: unknown): Document | undefined {
  if (!isRecord(value)) return undefined;
  const { version, schemaVersion, sites } = value;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return undefined;
  if (!isRecord(sites)) return undefined;
  return { version, schemaVersion, sites };
}

const entryOf = (doc: Document, site: SiteId): unknown => (Object.hasOwn(doc.sites, site) ? doc.sites[site] : undefined);

/**
 * Whether a site's entry switches it off. A permanent rule, the same in every version of the document:
 * a site is on only while it has no entry, or its entry is an object whose `enabled` is absent or true.
 * Anything else, `false` or a value this build cannot read, is off: the direction that bills nobody.
 */
function isOff(entry: unknown): boolean {
  if (entry === undefined) return false;
  if (!isRecord(entry)) return true;
  return !(entry.enabled === undefined || entry.enabled === true);
}

/** The sites a document switches off, in any version of it; undefined when it is not a document. */
export function switchedOff(value: unknown): SiteId[] | undefined {
  const doc = documentOf(value);
  return doc && SITE_IDS.filter(site => isOff(entryOf(doc, site)));
}

/** A document as every reader reads it (see the top of this file); undefined when it is not one. */
export function readSiteRecipes(value: unknown): SiteRecipeReading | undefined {
  const doc = documentOf(value);
  if (!doc) return undefined;
  const off = SITE_IDS.filter(site => isOff(entryOf(doc, site)));
  const newer = doc.schemaVersion !== SITE_RECIPES.schemaVersion;
  const corrections: Partial<Record<SiteId, SiteCorrections>> = {};
  const builtInFor: SiteId[] = [];
  if (!newer) {
    for (const site of SITE_IDS) {
      const entry = entryOf(doc, site);
      if (!isRecord(entry)) continue;
      const { enabled: _enabled, ...given } = entry;
      if (Object.keys(given).length === 0) continue;
      // Strict, not stripped: a field this build does not know may be a new limit, and ignoring a limit
      // would fail open. The site keeps its built-in selectors instead.
      const parsed = SiteCorrectionsSchema.safeParse(given);
      if (parsed.success) corrections[site] = parsed.data as SiteCorrections;
      else builtInFor.push(site);
    }
  }
  return { version: doc.version, newer, off, corrections, builtInFor };
}

/** JSON with every object's keys in order: what the server compares a save with, and the extension keys a layout by. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortedKeys(value));
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, sortedKeys(value[key])]),
    );
  }
  return value;
}

/** Each field as the editor on the Serving page names it. */
const FIELD_NAMES: Readonly<Record<string, string>> = {
  answering: 'Answering markers',
  chatBox: 'chat box',
  room: 'room',
  free: 'free space',
  seeThrough: 'look beneath',
  dark: 'Dark theme markers',
  followsSystem: "Follows the system's theme",
  enabled: 'Switch',
};

/** Fields named by what holds them: a room's `target` is "room in", free space's `except` "not free inside it". */
const INNER_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  room: { target: 'room in', at: 'at its' },
  free: { within: 'free space in', except: 'not free inside it' },
};

/**
 * One problem in words, for the server's refusal, the board's list of what it cannot use and the
 * editor's live checks alike: `['layouts', 0, 'free', 'except', 1]` with "matches part of an attribute
 * value" reads "Layout 1, not free inside it, line 2: matches part of an attribute value". A path into a
 * whole document starts with its site's name.
 */
export function describeSiteIssue(path: ReadonlyArray<string | number>, message: string): string {
  if (path[0] === 'sites' && typeof path[1] === 'string') return `${path[1]}: ${describeSiteIssue(path.slice(2), message)}`;
  const names: string[] = [];
  const rest = path;
  for (let at = 0; at < rest.length; at++) {
    const part = rest[at]!;
    const next = rest[at + 1];
    if (part === 'layouts' && typeof next === 'number') {
      names.push(`Layout ${next + 1}`);
      at++;
    } else if (typeof part === 'number') {
      names.push(`line ${part + 1}`);
    } else if (typeof part === 'string' && INNER_NAMES[part] && typeof next === 'string' && INNER_NAMES[part]![next]) {
      names.push(INNER_NAMES[part]![next]!);
      at++;
    } else {
      names.push(FIELD_NAMES[String(part)] ?? String(part));
    }
  }
  const subject = names.length > 0 ? names.join(', ') : "This site's selectors";
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)}: ${message}`;
}

/** Every problem zod found, in words (describeSiteIssue), in the order it found them. */
export function describeSiteIssues(error: z.ZodError): string[] {
  return error.issues.map(found => describeSiteIssue(found.path, messageOf(found)));
}

function messageOf(found: z.ZodIssue): string {
  switch (found.code) {
    case z.ZodIssueCode.unrecognized_keys:
      return `has a field the extension does not know: ${found.keys.join(', ')}`;
    case z.ZodIssueCode.invalid_type:
      return found.received === 'undefined' ? 'is missing' : `should be ${articled(found.expected)}, not ${articled(found.received)}`;
    case z.ZodIssueCode.invalid_literal:
      return found.path[found.path.length - 1] === 'enabled' ? 'is only ever false, for off: leave it out for on' : found.message;
    default:
      return found.message;
  }
}

/** "an array", "a string"; "null" and "undefined" as they are. */
const articled = (kind: string) =>
  kind === 'null' || kind === 'undefined' ? kind : `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`;

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { SiteCorrections, SiteLayout, SiteRecipeEntry, SiteRecipeSet, SiteSelectors } from '../types.js';
import { SITE_RECIPES } from '../constants.js';
import { SITE_IDS } from '../schemas.js';
import {
  canonicalJson,
  describeSiteIssue,
  describeSiteIssues,
  readSiteRecipes,
  SiteCorrectionsSchema,
  SiteLayoutSchema,
  SiteRecipeSetSchema,
  SiteSelectorsSchema,
  switchedOff,
} from '../siteRecipes.js';

/**
 * Site recipes (siteRecipes.ts): Awaitful's switch for each AI chat site and its corrections to the
 * browser extension's built-in selectors. Strict where they are saved, lenient where they are read, and
 * a switch-off that holds whatever else in the document cannot be read.
 */

const VECTOR = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../fixtures/contract/site-recipes.json', import.meta.url)), 'utf8'),
) as { schemaVersion: number; version: number; sites: Record<string, Record<string, unknown>> };

const room = { chatBox: ['input-area-v2'], room: { target: 'input-container .input-area-container', at: 'start' } };
const free = { chatBox: ['form[data-composer="true"] .query-bar'], free: { within: '[data-testid="chat-transcript-scroller"] > div' } };
const document = (sites: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ schemaVersion: 1, version: 3, sites, ...extra });

describe('a layout', () => {
  it('makes room above the chat box or uses space the page leaves free: one of the two', () => {
    expect(SiteLayoutSchema.safeParse(room).success).toBe(true);
    expect(SiteLayoutSchema.safeParse(free).success).toBe(true);
    expect(SiteLayoutSchema.safeParse({ ...room, free: free.free }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ chatBox: room.chatBox }).success).toBe(false);
  });

  it('makes room only at the start or the end', () => {
    expect(SiteLayoutSchema.safeParse({ ...room, room: { ...room.room, at: 'middle' } }).success).toBe(false);
  });

  /** An empty `except` would make everything inside the free space free, the conversation included. */
  it('never has an empty list of what is not free', () => {
    expect(SiteLayoutSchema.safeParse({ ...free, free: { ...free.free, except: [] } }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ ...free, free: { ...free.free, except: ['button'] } }).success).toBe(true);
  });

  it('holds nothing it does not name, CSS least of all', () => {
    expect(SiteLayoutSchema.safeParse({ ...room, css: 'body { display: none }' }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ ...room, room: { ...room.room, css: 'x' } }).success).toBe(false);
  });

  /** Where a broad selector fails open, it must name its element; elsewhere a plain one is enough. */
  it('holds a room, free space and the layers to look beneath to the floor, and a chat box or an exception to plainness', () => {
    expect(SiteLayoutSchema.safeParse({ ...room, room: { ...room.room, target: 'div' } }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ ...free, free: { within: 'html.dark main' } }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ ...free, seeThrough: ['[class]'] }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ ...free, seeThrough: ['[data-markdown-copy="exclude"]'] }).success).toBe(true);
    expect(SiteLayoutSchema.safeParse({ ...room, chatBox: ['input-area-v2'] }).success).toBe(true);
  });

  it('holds no selector that is not plain, in any role', () => {
    expect(SiteLayoutSchema.safeParse({ ...room, chatBox: ['form:has(textarea)'] }).success).toBe(false);
    expect(SiteLayoutSchema.safeParse({ ...free, free: { ...free.free, except: ['[data-id^="a"]'] } }).success).toBe(false);
  });
});

describe("a site's selectors", () => {
  const whole = { answering: ['[data-is-streaming="true"]'], layouts: [room], dark: [], followsSystem: [] };

  it('need answering markers and a layout, and may have no theme markers', () => {
    expect(SiteSelectorsSchema.safeParse(whole).success).toBe(true);
    expect(SiteSelectorsSchema.safeParse({ ...whole, answering: [] }).success).toBe(false);
    expect(SiteSelectorsSchema.safeParse({ ...whole, layouts: [] }).success).toBe(false);
  });

  it(`hold at most ${SITE_RECIPES.listMax} selectors in a list, ${SITE_RECIPES.layoutsMax} layouts and ${SITE_RECIPES.selectorMax} characters a selector`, () => {
    const many = Array.from({ length: SITE_RECIPES.listMax + 1 }, (_, n) => `[data-n${n}="1"]`);
    expect(SiteSelectorsSchema.safeParse({ ...whole, answering: many.slice(0, SITE_RECIPES.listMax) }).success).toBe(true);
    expect(SiteSelectorsSchema.safeParse({ ...whole, answering: many }).success).toBe(false);
    expect(SiteSelectorsSchema.safeParse({ ...whole, layouts: Array(SITE_RECIPES.layoutsMax + 1).fill(room) }).success).toBe(false);
    expect(SiteSelectorsSchema.safeParse({ ...whole, dark: [`html[data-x="${'a'.repeat(SITE_RECIPES.selectorMax)}"]`] }).success).toBe(false);
  });

  /** An answering marker that is there while nothing is being written would bill for nothing. */
  it('refuse an answering marker that names only a kind of element', () => {
    for (const marker of ['button', 'div', '[data-app-shell-active-page="true"] button', '[aria-label]']) {
      expect(SiteSelectorsSchema.safeParse({ ...whole, answering: [marker] }).success, marker).toBe(false);
    }
  });

  it('as corrections, may give any of their fields and nothing else: never where the extension runs, or its line', () => {
    expect(SiteCorrectionsSchema.safeParse({}).success).toBe(true);
    expect(SiteCorrectionsSchema.safeParse({ answering: whole.answering }).success).toBe(true);
    for (const field of ['matches', 'excludes', 'agent', 'name', 'enabled', 'css']) {
      expect(SiteCorrectionsSchema.safeParse({ [field]: ['x'] }).success, field).toBe(false);
    }
    expect(SiteCorrectionsSchema.safeParse({ dark: ['awaitful-line'] }).success).toBe(false);
  });
});

describe("the extension's own line", () => {
  /** An answering marker the line's own presence satisfies would hold a line up, and bill, for nothing. */
  it('is named by no selector in any role: its element, its classes or any attribute it carries', () => {
    const whole = { answering: ['[data-is-streaming="true"]'], layouts: [room], dark: [], followsSystem: [] };
    const roles: Array<[string, (selector: string) => unknown]> = [
      ['answering', s => ({ ...whole, answering: [s] })],
      ['chat box', s => ({ ...whole, layouts: [{ ...room, chatBox: [s] }] })],
      ['room', s => ({ ...whole, layouts: [{ ...room, room: { target: s, at: 'start' } }] })],
      ['free space', s => ({ ...whole, layouts: [{ ...free, free: { within: s } }] })],
      ['not free', s => ({ ...whole, layouts: [{ ...free, free: { ...free.free, except: [s] } }] })],
      ['look beneath', s => ({ ...whole, layouts: [{ ...free, seeThrough: [s] }] })],
      ['dark', s => ({ ...whole, dark: [s] })],
      ['follows the system', s => ({ ...whole, followsSystem: [s] })],
    ];
    for (const selector of ['awaitful-line', '[data-awaitful-key]', 'html > [data-awaitful-shown]', '[data-awaitful-theme="dark"]']) {
      for (const [role, build] of roles) {
        expect(SiteSelectorsSchema.safeParse(build(selector)).success, `${role}: ${selector}`).toBe(false);
      }
    }
  });
});

describe('the document GET /v1/site-recipes answers', () => {
  it('is the contract vector, held strictly', () => {
    expect(SiteRecipeSetSchema.safeParse(VECTOR).success).toBe(true);
  });

  it('names each of the four sites, and no other', () => {
    expect(Object.keys(SiteRecipeSetSchema.shape.sites.shape).sort()).toEqual([...SITE_IDS].sort());
    expect(SiteRecipeSetSchema.safeParse(document({ 'example.com': {} })).success).toBe(false);
  });

  it('only ever writes a switch as off', () => {
    expect(SiteRecipeSetSchema.safeParse(document({ 'grok.com': { enabled: false } })).success).toBe(true);
    expect(SiteRecipeSetSchema.safeParse(document({ 'grok.com': { enabled: true } })).success).toBe(false);
  });

  it('is version 1 of its shape, with a version number of its own', () => {
    expect(SiteRecipeSetSchema.safeParse({ ...VECTOR, schemaVersion: 2 }).success).toBe(false);
    expect(SiteRecipeSetSchema.safeParse({ ...VECTOR, version: 0 }).success).toBe(false);
    expect(SiteRecipeSetSchema.safeParse({ ...VECTOR, served: 'x' }).success).toBe(false);
  });
});

describe('readSiteRecipes', () => {
  it('reads the contract vector: one site off with corrections, two corrected, one built in and on', () => {
    expect(readSiteRecipes(VECTOR)).toEqual({
      version: 9,
      newer: false,
      off: ['chatgpt.com'],
      corrections: {
        'chatgpt.com': { layouts: VECTOR.sites['chatgpt.com']!.layouts },
        'claude.ai': { answering: ['[data-is-streaming="true"]'] },
        'gemini.google.com': { layouts: [room] },
      },
      builtInFor: [],
    });
  });

  it('is nothing at all for what is not a document', () => {
    for (const value of [null, undefined, 'x', 3, [], {}, { version: 0, sites: {} }, { version: 1.5, sites: {} }, { version: 2, sites: [] }, { version: 2 }]) {
      expect(readSiteRecipes(value), JSON.stringify(value)).toBeUndefined();
      expect(switchedOff(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it('ignores a site this build does not know, and the document keeps working', () => {
    const reading = readSiteRecipes(document({ 'example.com': { enabled: false }, 'claude.ai': { answering: ['.stop'] } }));
    expect(reading?.off).toEqual([]);
    expect(reading?.corrections).toEqual({ 'claude.ai': { answering: ['.stop'] } });
  });

  it('keeps the built-in selectors of a site whose corrections it cannot use, and only of that site', () => {
    const reading = readSiteRecipes(
      document({ 'claude.ai': { answering: ['.stop'], css: 'x' }, 'grok.com': { answering: ['button'] }, 'gemini.google.com': { answering: ['.stop'] } }),
    );
    expect(reading?.builtInFor).toEqual(['claude.ai', 'grok.com']);
    expect(reading?.corrections).toEqual({ 'gemini.google.com': { answering: ['.stop'] } });
  });

  /** The permanent rule: the switch is read on its own, so a switch-off holds whatever else fails. */
  it('holds a switch-off whatever else in the entry or the document it cannot read', () => {
    expect(readSiteRecipes(document({ 'claude.ai': { enabled: false, answering: ['button'] } }))?.off).toEqual(['claude.ai']);
    const newer = readSiteRecipes(document({ 'grok.com': { enabled: false, answering: ['.x'] } }, { schemaVersion: 2 }));
    expect(newer).toMatchObject({ newer: true, off: ['grok.com'], corrections: {}, builtInFor: [] });
    expect(switchedOff(document({ 'grok.com': { enabled: false } }, { schemaVersion: 7, more: true }))).toEqual(['grok.com']);
  });

  it('reads a switch it cannot make sense of as off, the direction that bills nobody', () => {
    for (const entry of [{ enabled: 'no' }, { enabled: 0 }, { enabled: null }, 'off', null, 1, []]) {
      expect(switchedOff(document({ 'grok.com': entry })), JSON.stringify(entry)).toEqual(['grok.com']);
    }
    for (const entry of [{}, { enabled: true }, { answering: ['.x'] }]) {
      expect(switchedOff(document({ 'grok.com': entry })), JSON.stringify(entry)).toEqual([]);
    }
  });
});

describe('canonicalJson', () => {
  it('ignores the order of keys, never of a list', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: [2, 1] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  });
});

describe('a problem in words', () => {
  it('names the field as the editor does, and the line it is on', () => {
    expect(describeSiteIssue(['layouts', 0, 'free', 'except', 1], 'matches part of an attribute value')).toBe(
      'Layout 1, not free inside it, line 2: matches part of an attribute value',
    );
    expect(describeSiteIssue(['answering', 1], 'uses a flag')).toBe('Answering markers, line 2: uses a flag');
    expect(describeSiteIssue(['layouts', 1, 'room', 'target'], 'is empty')).toBe('Layout 2, room in: is empty');
    expect(describeSiteIssue(['layouts', 0, 'room', 'at'], 'is start or end')).toBe('Layout 1, at its: is start or end');
    expect(describeSiteIssue(['layouts', 0, 'chatBox'], 'give at least one')).toBe('Layout 1, chat box: give at least one');
    expect(describeSiteIssue(['followsSystem', 0], 'is empty')).toBe("Follows the system's theme, line 1: is empty");
    expect(describeSiteIssue([], 'has a field the extension does not know: css')).toBe(
      "This site's selectors: has a field the extension does not know: css",
    );
  });

  it('leads with the site, as it is spelled, in a whole document', () => {
    expect(describeSiteIssue(['sites', 'claude.ai', 'answering', 0], 'is empty')).toBe('claude.ai: Answering markers, line 1: is empty');
  });

  it('turns what zod found into the same words', () => {
    const found = SiteCorrectionsSchema.safeParse({ answering: 'x', css: 1, layouts: [{ free: { within: '.a' } }] });
    expect(found.success).toBe(false);
    if (found.success) return;
    expect(describeSiteIssues(found.error)).toEqual(
      expect.arrayContaining([
        'Answering markers: should be an array, not a string',
        "This site's selectors: has a field the extension does not know: css",
        'Layout 1, chat box: is missing',
      ]),
    );
  });
});

/**
 * The hand-written twins in types.ts are what these schemas take, field for field, both ways: each twin is
 * accepted as its schema's input, and each names exactly the keys its schema does (a field added to one
 * and not the other fails here). Checked when the package typechecks.
 */
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : false) : false;
type Entry = NonNullable<z.input<typeof SiteRecipeSetSchema>['sites']['claude.ai']>;
type Layout = z.input<typeof SiteSelectorsSchema>['layouts'][number];
const selectorsFit: z.input<typeof SiteSelectorsSchema> = {} as SiteSelectors;
const correctionsFit: z.input<typeof SiteCorrectionsSchema> = {} as SiteCorrections;
const documentFits: z.input<typeof SiteRecipeSetSchema> = {} as SiteRecipeSet;
const sameKeys: [
  SameKeys<SiteSelectors, z.input<typeof SiteSelectorsSchema>>,
  SameKeys<SiteCorrections, z.input<typeof SiteCorrectionsSchema>>,
  SameKeys<SiteLayout, Layout>,
  SameKeys<NonNullable<SiteLayout['room']>, NonNullable<Layout['room']>>,
  SameKeys<NonNullable<SiteLayout['free']>, NonNullable<Layout['free']>>,
  SameKeys<SiteRecipeEntry, Entry>,
  SameKeys<SiteRecipeSet, z.input<typeof SiteRecipeSetSchema>>,
] = [true, true, true, true, true, true, true];

describe('the hand-written types', () => {
  it('name exactly the fields the schemas do', () => {
    expect([selectorsFit, correctionsFit, documentFits]).toHaveLength(3);
    expect(sameKeys.every(Boolean)).toBe(true);
    expect(Object.keys(SiteSelectorsSchema.shape).sort()).toEqual(['answering', 'dark', 'followsSystem', 'layouts']);
    expect(Object.keys(SiteLayoutSchema.innerType().shape).sort()).toEqual(['chatBox', 'free', 'room', 'seeThrough']);
    expect(Object.keys(SiteRecipeSetSchema.shape).sort()).toEqual(['schemaVersion', 'sites', 'version']);
  });
});

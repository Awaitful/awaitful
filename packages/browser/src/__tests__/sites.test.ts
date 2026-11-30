// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_IDS, SiteIdSchema } from '@awaitful/shared';
import { isAnswering } from '../content/watch';
import { siteForHost, SITE_PATTERNS, SITES, sitesForPatterns } from '../sites';
import { BUILT_IN } from '../sites/builtIn';
import { isPlainSelector, SELECTOR_PROBES, selectorProbes } from '@awaitful/shared/site-recipes';

/**
 * The AI chat sites, as data, and each site's built-in markers (src/sites/builtIn.ts) read against
 * hand-written pages: an idle and an answering page per site (src/sites/__fixtures__), named
 * `<site>.<idle|answering>[-variant].html`. The idle pages hold the look-alikes a careless marker would
 * match, so a match there is a failure.
 */

/** A site's built-in markers. */
const markersOf = (site: (typeof SITES)[number]['site']) => BUILT_IN[site].answering;

const FIXTURES = join(import.meta.dirname, '..', 'sites', '__fixtures__');
const fixtures = readdirSync(FIXTURES).filter(name => name.endsWith('.html'));

function load(name: string): Document {
  return new DOMParser().parseFromString(readFileSync(join(FIXTURES, name), 'utf8'), 'text/html');
}

describe('the sites', () => {
  it('covers every site the contract names, once each', () => {
    expect(SITES.map(adapter => adapter.site).sort()).toEqual([...SiteIdSchema.options].sort());
  });

  it("names each site's AI with its chat agent id", () => {
    const expected = {
      'chatgpt.com': 'chatgpt-chat',
      'claude.ai': 'claude-chat',
      'gemini.google.com': 'gemini-chat',
      'grok.com': 'grok-chat',
    };
    for (const adapter of SITES) {
      expect(adapter.agent).toBe(expected[adapter.site]);
      expect(AGENT_IDS).toContain(adapter.agent);
    }
  });

  it('runs on its own host and nothing else: one https pattern per site', () => {
    for (const adapter of SITES) expect(adapter.matches).toEqual([`https://${adapter.site}/*`]);
    expect(SITE_PATTERNS).toHaveLength(SITES.length);
  });

  it('finds its site from the hostname alone', () => {
    expect(siteForHost('claude.ai')?.name).toBe('Claude');
    expect(siteForHost('evil-claude.ai')).toBeUndefined();
    expect(siteForHost('chatgpt.com.example.net')).toBeUndefined();
  });

  it('maps a permission change back to its sites', () => {
    expect(sitesForPatterns(['https://grok.com/*', 'https://awaitful.com/*']).map(a => a.site)).toEqual(['grok.com']);
    expect(sitesForPatterns(undefined)).toEqual([]);
  });

  it('holds who each site is and where the extension runs on it, and nothing it looks for there', () => {
    // Its markers and layouts are the background's alone (src/sites/builtIn.ts): the table both page
    // scripts carry holds no selector.
    for (const adapter of SITES) expect(Object.keys(adapter).sort(), adapter.site).toEqual(['agent', 'excludes', 'matches', 'name', 'site']);
  });

  it('has markers the page can parse', () => {
    for (const adapter of SITES) {
      expect(markersOf(adapter.site).length).toBeGreaterThan(0);
      for (const selector of markersOf(adapter.site)) expect(() => document.querySelector(selector), selector).not.toThrow();
    }
  });

  it('keeps its markers to plain selectors: tags, classes and whole attribute values', () => {
    // The rule every marker answers to, built in or sent by the server (packages/shared/src/plainSelector.ts).
    for (const selector of SITES.flatMap(adapter => markersOf(adapter.site))) expect(isPlainSelector(selector), selector).toBe(true);
  });

  it("finds none in the watcher's own words: its markers, message types, patterns and names", () => {
    for (const text of [
      ...SITES.flatMap(adapter => [...markersOf(adapter.site), ...adapter.matches, adapter.site, adapter.agent, adapter.name]),
      'awaitful:answer-state',
      'awaitful:stop-watching',
      'awaitful:may-watch',
      'awaitful:watch-again',
      'visibilitychange',
      'The unlisted script "answer-watch" crashed on startup!',
    ]) {
      expect(selectorProbes(text), text).toEqual([]);
    }
  });

  it("is the rule ESLint holds the watcher's source to, pattern for pattern and flag for flag", () => {
    const config = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'eslint.config.mjs'), 'utf8');
    const flags = new Set(SELECTOR_PROBES.map(probe => probe.pattern.flags));
    expect([...flags]).toHaveLength(1);
    expect(config).toContain(`const WATCHER_SELECTOR_FLAGS = '${[...flags][0]}';`);
    for (const probe of SELECTOR_PROBES) expect(config, probe.problem).toContain(`String.raw\`${probe.pattern.source}\``);
  });
});

describe('each site read against its pages', () => {
  it('has an idle and an answering page for every site', () => {
    for (const adapter of SITES) {
      const prefix = adapter.site.split('.')[0];
      expect(fixtures, adapter.site).toContain(`${prefix}.idle.html`);
      expect(fixtures, adapter.site).toContain(`${prefix}.answering.html`);
    }
  });

  it.each(fixtures)('%s', name => {
    const adapter = SITES.find(candidate => name.startsWith(`${candidate.site.split('.')[0]}.`));
    expect(adapter, `no site for ${name}`).toBeDefined();
    const expected = /\.answering[.-]/.test(name);
    expect(isAnswering(load(name), markersOf(adapter!.site))).toBe(expected);
  });

  it("matches no idle page with any site's markers, its own or another site's", () => {
    for (const name of fixtures.filter(file => file.includes('.idle'))) {
      const page = load(name);
      for (const adapter of SITES) expect(isAnswering(page, markersOf(adapter.site)), `${adapter.site} on ${name}`).toBe(false);
    }
  });

  it('has every marker earn its place: each one alone catches an answering page of its site', () => {
    // A site's page counts as answering if any one marker is present, so a marker broken by a typo
    // would hide behind the others. Each is checked on its own.
    for (const adapter of SITES) {
      const prefix = adapter.site.split('.')[0];
      const answering = fixtures.filter(name => name.startsWith(`${prefix}.answering`)).map(load);
      for (const selector of markersOf(adapter.site)) {
        expect(answering.some(page => isAnswering(page, [selector])), selector).toBe(true);
      }
    }
  });
});

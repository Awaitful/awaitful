import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AdEventSchema,
  AdSlateResponseSchema,
  CreativeSchema,
  EventBatchSchema,
  KillswitchResponseSchema,
} from '../schemas.js';
import { readSiteRecipes, SiteRecipeSetSchema } from '../siteRecipes.js';

/**
 * The TypeScript half of the cross-language contract suite. Its Swift twin lives at
 * packages/macos/Tests/AwaitfulKitTests/ContractVectorTests.swift and reads THE SAME FILES.
 *
 * There are two clients speaking this protocol now, in two languages, and nothing else would notice
 * them drifting apart: a field renamed here and not there shows up as a 400 in production, months
 * later, on whichever client moved. These vectors are the thing that fails first instead.
 *
 * The files in fixtures/contract are hand-written specifications — see the README there. Never
 * regenerate them from an implementation: that makes the test agree with whatever the code happens
 * to do today, which is exactly the drift it is supposed to catch.
 */

const DIR = fileURLToPath(new URL('../../../../fixtures/contract/', import.meta.url));

function vector(name: string): unknown {
  return JSON.parse(readFileSync(`${DIR}${name}`, 'utf8'));
}

describe('contract vectors — slates', () => {
  it('decodes an ordinary paid slate, side-channels and all', () => {
    const slate = AdSlateResponseSchema.parse(vector('slate-basic.json'));
    expect(slate.rotation).toHaveLength(2);
    expect(slate.rotation[0]?.brand?.name).toBe('Acme');
    expect(slate.placementWeights?.['menu-bar']).toBe(0.5);
    expect(slate.prefsVersion).toBe(7);
    expect(slate.settingsVersion).toBe(3);
  });

  /**
   * "Nothing to show" is a legal answer, not a malformed slate — it is what /v1/ad returns for a
   * placement whose platform has not been released. While this was rejected, a client built for a
   * gated format threw on every poll and could never show an ad.
   */
  it('accepts an empty rotation', () => {
    const slate = AdSlateResponseSchema.parse(vector('slate-empty-rotation.json'));
    expect(slate.rotation).toEqual([]);
  });

  /**
   * The zero-bid house ad bills nobody and pays nothing, and AUCTION.md requires every surface to
   * say so. `unpaid` went undeclared for a long time, so zod stripped it and no client ever saw it.
   */
  it('carries the house ad\'s `unpaid` flag through', () => {
    const slate = AdSlateResponseSchema.parse(vector('slate-unpaid-house.json'));
    expect(slate.rotation[0]?.unpaid).toBe(true);
  });

  it('leaves the account side-channels absent on an anonymous slate', () => {
    const slate = AdSlateResponseSchema.parse(vector('slate-anonymous.json'));
    // Absent, not zero. A client that read these as 0 would think the account had version 0 of its
    // settings and re-apply them on every poll.
    expect(slate.prefsVersion).toBeUndefined();
    expect(slate.settingsVersion).toBeUndefined();
    expect(slate.placementWeights).toBeUndefined();
    expect(slate.rotation[0]?.unpaid).toBeUndefined();
  });

  it('holds the ad line to 3–60 characters at both ends', () => {
    const { shortest, longest } = vector('creative-line-bounds.json') as Record<string, unknown>;
    expect(CreativeSchema.parse(shortest).line).toHaveLength(3);
    expect(CreativeSchema.parse(longest).line).toHaveLength(60);
  });
});

describe('contract vectors — events', () => {
  /**
   * Every published extension build predates `platform` and `agent` and will never send them.
   * Those copies upgrade on their users' schedule, not ours, so making either required is an
   * instant outage for the installed fleet rather than a migration.
   */
  it('accepts an event with neither platform nor agent', () => {
    const event = AdEventSchema.parse(vector('event-minimal.json'));
    expect(event.platform).toBeUndefined();
    expect(event.agent).toBeUndefined();
    expect(event.visibleMs).toBeUndefined();
  });

  it('accepts a desktop event naming its platform and agent', () => {
    const event = AdEventSchema.parse(vector('event-desktop.json'));
    expect(event.platform).toBe('macos');
    expect(event.agent).toBe('claude-code');
    expect(event.placement).toBe('menu-bar');
    expect(event.visibleMs).toBe(5000);
  });

  /** The second agent. If this ever fails, a Mac app earning from Codex loses the attribution of
   *  every event it reports for it: the agent is recorded as unknown. */
  it('accepts an event attributed to Codex', () => {
    const event = AdEventSchema.parse(vector('event-codex.json'));
    expect(event.agent).toBe('codex');
    expect(event.platform).toBe('macos');
  });

  /** The third agent: Grok Build, heard by the Mac app through its own hooks. */
  it('accepts an event attributed to Grok', () => {
    const event = AdEventSchema.parse(vector('event-grok.json'));
    expect(event.agent).toBe('grok');
    expect(event.platform).toBe('macos');
  });

  /** The fourth agent: GitHub Copilot, heard by the Mac app through its own hooks. */
  it('accepts an event attributed to Copilot', () => {
    const event = AdEventSchema.parse(vector('event-copilot.json'));
    expect(event.agent).toBe('copilot');
    expect(event.platform).toBe('macos');
  });

  /** The fifth agent: Cursor's own agent, heard by the Mac app through Cursor's hooks. */
  it('accepts an event attributed to Cursor', () => {
    const event = AdEventSchema.parse(vector('event-cursor.json'));
    expect(event.agent).toBe('cursor');
  });

  /** The browser extension's event: a chat assistant on a website, drawn by a browser format. The
   *  website travels as its own field, so one assistant on two sites stays one agent. */
  it('accepts a browser event naming its chat assistant and website', () => {
    const event = AdEventSchema.parse(vector('event-browser.json'));
    expect(event.platform).toBe('browser');
    expect(event.placement).toBe('browser-chat-line');
    expect(event.agent).toBe('chatgpt-chat');
    expect(event.site).toBe('chatgpt.com');
  });

  /** The opt-in hints, carried only when the person switched "help match ads" on: three coarse,
   *  closed values under one key, and nothing else rides in under it. */
  it('accepts a browser event carrying the opt-in hints, exactly as they were sent', () => {
    const event = AdEventSchema.parse(vector('event-browser-hints.json'));
    expect(event.hints).toEqual({ browser: 'firefox', os: 'linux', language: 'pt' });
    expect(AdEventSchema.parse(vector('event-browser.json')).hints).toBeUndefined();
  });

  /** Lenient value by value, like `site`: a value this server does not know is dropped, never the
   *  event, and so is anything finer than the contract allows (a region, an extra key). */
  it('drops a hint it cannot read, and anything finer than a hint, but keeps the event', () => {
    const base = vector('event-browser-hints.json') as Record<string, unknown>;
    const odd = AdEventSchema.safeParse({
      ...base,
      hints: { browser: 'netscape', os: 'linux', language: 'pt-BR', userAgent: 'Mozilla/5.0', timezone: 'America/Sao_Paulo' },
    });
    expect(odd.success).toBe(true);
    expect(odd.data?.hints).toEqual({ os: 'linux' });
    const garbled = AdEventSchema.safeParse({ ...base, hints: 'firefox,linux' });
    expect(garbled.success).toBe(true);
    expect(garbled.data?.hints).toBeUndefined();
  });

  /** A client can ship a new agent before the server knows it. Rejecting the event would lose its
   *  earning, so the event is kept and its agent is recorded as unknown. Nothing is guessed. */
  it('records an agent the contract does not know as unknown, and keeps the event', () => {
    const unknown = { ...(vector('event-codex.json') as Record<string, unknown>), agent: 'aider' };
    const parsed = AdEventSchema.safeParse(unknown);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.agent).toBeUndefined();
  });

  it('keeps a whole batch when one event names an unknown agent', () => {
    const known = vector('event-codex.json') as Record<string, unknown>;
    const unknown = { ...known, eventId: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a', agent: 'aider' };
    const parsed = EventBatchSchema.safeParse({ deviceId: 'device-1', events: [known, unknown] });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.events.map((e) => e.agent)).toEqual(['codex', undefined]);
  });

  it('still rejects an agent field that is not a string at all', () => {
    const bad = { ...(vector('event-codex.json') as Record<string, unknown>), agent: 42 };
    // Treated the same way: the field is unusable, so it is recorded as unknown.
    const parsed = AdEventSchema.safeParse(bad);
    expect(parsed.success && parsed.data.agent).toBeUndefined();
  });

  it('accepts the batch envelope, which carries a device id and events and nothing else', () => {
    const batch = EventBatchSchema.parse(vector('event-batch.json'));
    expect(Object.keys(batch).sort()).toEqual(['deviceId', 'events']);
    expect(batch.events).toHaveLength(2);
  });

  /**
   * `visibleMs` must be OMITTED when unknown, never null — the schema takes a number or nothing,
   * so a client that helpfully serialised null would have every such event rejected. Both clients
   * omit the key; this is the assertion a JSON fixture cannot make on its own.
   */
  it('rejects a null visibleMs, which is why clients omit the key entirely', () => {
    const base = vector('event-minimal.json') as Record<string, unknown>;
    expect(() => AdEventSchema.parse({ ...base, visibleMs: null })).toThrow();
    expect(() => AdEventSchema.parse({ ...base })).not.toThrow();
  });
});

describe('contract vectors — killswitch', () => {
  it('decodes both states, with reason optional', () => {
    expect(KillswitchResponseSchema.parse(vector('killswitch-off.json')).killed).toBe(false);
    const on = KillswitchResponseSchema.parse(vector('killswitch-on.json'));
    expect(on.killed).toBe(true);
    expect(on.reason).toBe('Investigating a serving incident');
  });
});

/**
 * Read by TypeScript only: the Mac app never asks for site recipes, which only the browser extension
 * uses. The cases that are refused are asserted here by changing the vector, as above.
 */
describe('contract vectors — site recipes', () => {
  it('decodes a document: one site off that also carries corrections, a marker override, a room and a free-space layout, and one site left built in and on', () => {
    const set = SiteRecipeSetSchema.parse(vector('site-recipes.json'));
    expect(set.version).toBe(9);
    expect(set.sites['chatgpt.com']?.enabled).toBe(false);
    expect(set.sites['chatgpt.com']?.layouts?.[0]?.free?.except).toEqual(['[data-turn-key]', 'button']);
    expect(set.sites['claude.ai']?.answering).toEqual(['[data-is-streaming="true"]']);
    expect(set.sites['gemini.google.com']?.layouts?.[0]?.room?.at).toBe('start');
    expect(set.sites['grok.com']).toBeUndefined();
    expect(readSiteRecipes(set)?.off).toEqual(['chatgpt.com']);
  });

  it('refuses, when saved, what no extension may use: a line break or part of a value in a selector, an unknown place for a room, room and free space together, a newer shape', () => {
    const base = vector('site-recipes.json') as { sites: Record<string, { layouts?: Array<Record<string, unknown>>; answering?: string[] }> };
    const changed = (change: (doc: typeof base) => void) => {
      const doc = structuredClone(base);
      change(doc);
      return SiteRecipeSetSchema.safeParse(doc).success;
    };
    expect(changed(() => {})).toBe(true);
    expect(changed(doc => { doc.sites['claude.ai']!.answering = ['[x="a\n] * { display: none } a {"]']; })).toBe(false);
    expect(changed(doc => { doc.sites['claude.ai']!.answering = ['[data-id^="a"]']; })).toBe(false);
    expect(changed(doc => { doc.sites['gemini.google.com']!.layouts![0]!.room = { target: '.x', at: 'middle' }; })).toBe(false);
    expect(changed(doc => { doc.sites['gemini.google.com']!.layouts![0]!.free = { within: '.x' }; })).toBe(false);
    expect(changed(doc => { (doc as Record<string, unknown>).schemaVersion = 2; })).toBe(false);
  });

  /** Unlike a save, a read never refuses a whole document over one site it does not know. */
  it('reads a document naming a site this build does not know, ignoring only that site', () => {
    const doc = { ...(vector('site-recipes.json') as Record<string, unknown>) };
    doc.sites = { ...(doc.sites as Record<string, unknown>), 'example.com': { enabled: false } };
    expect(SiteRecipeSetSchema.safeParse(doc).success).toBe(false);
    expect(readSiteRecipes(doc)?.off).toEqual(['chatgpt.com']);
  });
});

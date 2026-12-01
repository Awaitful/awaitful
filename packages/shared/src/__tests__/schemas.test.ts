import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  AGENT_IDS,
  AdEventSchema,
  BrowserFamilySchema,
  AdSlateResponseSchema,
  DEVICE_NOUN,
  EventBatchSchema,
  GetAdQuerySchema,
  KillswitchResponseSchema,
  PLACEMENT_IDS,
  PLACEMENT_PLATFORM,
  PLATFORM_IDS,
  PlacementIdSchema,
  PlatformIdSchema,
  RecipeResponseSchema,
  PatchReportRequestSchema,
  GetRecipeQuerySchema,
  LanguageHintSchema,
  OsFamilySchema,
  SiteIdSchema,
} from '../schemas.js';
import type { AgentIdSchema } from '../schemas.js';
import type { AgentId, BrowserFamily, OsFamily, PlacementId, PlatformId, SiteId } from '../types.js';
import { DEFAULTS } from '../constants.js';

/**
 * types.ts and schemas.ts state each axis twice - a hand-written union and a zod enum - and nothing
 * else ties them together. Checked when the package typechecks: a value added to one and forgotten
 * in the other fails the build here instead of drifting silently.
 */
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const placementsAgree: Same<z.infer<typeof PlacementIdSchema>, PlacementId> = true;
const platformsAgree: Same<z.infer<typeof PlatformIdSchema>, PlatformId> = true;
const agentsAgree: Same<z.infer<typeof AgentIdSchema>, AgentId> = true;
const sitesAgree: Same<z.infer<typeof SiteIdSchema>, SiteId> = true;
const browsersAgree: Same<z.infer<typeof BrowserFamilySchema>, BrowserFamily> = true;
const systemsAgree: Same<z.infer<typeof OsFamilySchema>, OsFamily> = true;

describe('PlacementIdSchema', () => {
  it('keeps the hand-written unions and the zod enums in step', () => {
    expect([placementsAgree, platformsAgree, agentsAgree, sitesAgree, browsersAgree, systemsAgree]).toEqual([
      true, true, true, true, true, true,
    ]);
  });

  it('accepts valid placement ids', () => {
    const valid = [
      'status-bar',
      'thinking-line',
      'terminal',
      'chat-banner',
      'menu-bar',
      'hud',
      'browser-chat-line',
    ] as const;
    for (const id of valid) {
      expect(PlacementIdSchema.parse(id)).toBe(id);
    }
  });

  it('rejects unknown placement id', () => {
    expect(() => PlacementIdSchema.parse('unknown')).toThrow();
  });

  /** `browser` named a client, not a spot on a page, and was never drawn by anything. Browser ad
   *  formats are `browser-*`; the bare id must not come back. */
  it('rejects the retired `browser` placement id', () => {
    expect(() => PlacementIdSchema.parse('browser')).toThrow();
  });
});

/**
 * PRIVACY.md publishes these lists as everything an event can say about the client, the AI and the
 * website, and cites this test as what holds them. Changing a value here means changing PRIVACY.md in
 * the same commit.
 */
describe('the closed lists PRIVACY.md publishes', () => {
  it('names exactly these clients, AIs and websites', () => {
    expect(PLATFORM_IDS).toEqual(['vscode', 'macos', 'browser']);
    expect(AGENT_IDS).toEqual([
      'claude-code', 'codex', 'grok', 'copilot', 'cursor',
      'chatgpt-chat', 'claude-chat', 'gemini-chat', 'grok-chat',
    ]);
    expect(SiteIdSchema.options).toEqual(['chatgpt.com', 'claude.ai', 'gemini.google.com', 'grok.com']);
  });

  it('names exactly these opt-in hints, and a language as its primary subtag alone', () => {
    expect(BrowserFamilySchema.options).toEqual(['chrome', 'edge', 'firefox', 'other']);
    expect(OsFamilySchema.options).toEqual(['macos', 'windows', 'linux', 'chromeos', 'other']);
    for (const tag of ['en', 'pt', 'yue']) expect(LanguageHintSchema.safeParse(tag).success, tag).toBe(true);
    for (const tag of ['pt-BR', 'en_US', 'EN', 'english', 'e', '']) expect(LanguageHintSchema.safeParse(tag).success, tag).toBe(false);
  });

  it('records an agent it does not know as unknown, and keeps the event', () => {
    const parsed = AdEventSchema.safeParse({
      eventId: '00000000-0000-4000-8000-000000000000', type: 'view_threshold_met', adId: 'ad-1',
      slateId: 'slate-1', placement: 'status-bar', occurredAtClientMs: 1_700_000_000_000, agent: 'aider',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.agent).toBeUndefined();
  });
});

describe('PLACEMENT_PLATFORM', () => {
  /** The Serving page's Browser row governs every browser format through this map, so a browser
   *  format filed under another client would escape the browser switches - and a non-browser format
   *  under the browser would be stopped by them. The `browser-` prefix and the map must agree. */
  it('files every browser-* format, and only those, under the browser', () => {
    for (const placement of PLACEMENT_IDS) {
      expect(PLACEMENT_PLATFORM[placement] === 'browser', placement).toBe(placement.startsWith('browser-'));
    }
  });

  it('names a known client for every format', () => {
    for (const placement of PLACEMENT_IDS) {
      expect(PlatformIdSchema.safeParse(PLACEMENT_PLATFORM[placement]).success, placement).toBe(true);
    }
  });
});

describe('DEVICE_NOUN', () => {
  /** The word the link page asks you to link is the word the device lists and the link notification
   *  use afterwards, so a browser is never "this machine". Every platform needs one. */
  it('names every client, a browser as a browser', () => {
    expect(DEVICE_NOUN).toEqual({ vscode: 'machine', macos: 'machine', browser: 'browser' });
    expect(Object.keys(DEVICE_NOUN).sort()).toEqual([...PLATFORM_IDS].sort());
  });
});

describe('AdEventSchema platform + agent', () => {
  const base = {
    eventId: '00000000-0000-4000-8000-000000000000',
    type: 'view_threshold_met',
    adId: 'ad-1',
    slateId: 'slate-1',
    placement: 'status-bar',
    occurredAtClientMs: 1_700_000_000_000,
  };

  /**
   * The installed extension fleet upgrades on its users' schedule, not ours, and every published
   * build predates these fields. If they ever become required, every one of those clients starts
   * failing validation at /v1/events — an outage, not a migration. This test is the tripwire.
   */
  it('accepts an event with neither platform nor agent (the published fleet)', () => {
    const parsed = AdEventSchema.parse(base);
    expect(parsed.platform).toBeUndefined();
    expect(parsed.agent).toBeUndefined();
  });

  it('accepts a desktop event naming its platform and agent', () => {
    const parsed = AdEventSchema.parse({
      ...base,
      placement: 'menu-bar',
      platform: 'macos',
      agent: 'claude-code',
    });
    expect(parsed.platform).toBe('macos');
    expect(parsed.agent).toBe('claude-code');
  });

  it('rejects an unknown platform rather than storing a free-text string', () => {
    expect(() => AdEventSchema.parse({ ...base, platform: 'whatever' })).toThrow();
  });

  it('accepts a browser event naming its chat assistant and the site it ran on', () => {
    const parsed = AdEventSchema.parse({
      ...base,
      placement: 'browser-chat-line',
      platform: 'browser',
      agent: 'grok-chat',
      site: 'grok.com',
    });
    expect(parsed.agent).toBe('grok-chat');
    expect(parsed.site).toBe('grok.com');
  });

  /** `site` is a closed list of hostnames. Anything else - a URL, a path, a site this server does not
   *  know yet - is recorded as unknown and the event is kept, exactly like an unknown agent. */
  it('records a site it does not know as unknown, and never stores free text', () => {
    for (const site of ['x.com', 'https://chatgpt.com/c/123', 42]) {
      const parsed = AdEventSchema.safeParse({ ...base, platform: 'browser', site });
      expect(parsed.success, String(site)).toBe(true);
      expect(parsed.success && parsed.data.site, String(site)).toBeUndefined();
    }
  });
});

describe('AdSlateResponseSchema', () => {
  const validSlate = {
    slateId: 'slate-1',
    rotation: [
      {
        adId: 'ad-1',
        campaignId: 'camp-1',
        line: 'Try our amazing product',
      },
    ],
    rotateEverySeconds: 30,
    etag: 'abc123',
    killswitch: false,
  };

  it('accepts a valid slate', () => {
    expect(() => AdSlateResponseSchema.parse(validSlate)).not.toThrow();
  });

  it('rejects a creative with line shorter than 3 chars', () => {
    const bad = { ...validSlate, rotation: [{ adId: 'a', campaignId: 'b', line: 'Hi' }] };
    expect(() => AdSlateResponseSchema.parse(bad)).toThrow();
  });

  it('rejects a creative with line longer than 60 chars', () => {
    const bad = {
      ...validSlate,
      rotation: [{ adId: 'a', campaignId: 'b', line: 'A'.repeat(61) }],
    };
    expect(() => AdSlateResponseSchema.parse(bad)).toThrow();
  });

  /**
   * An empty rotation is "nothing to show", not a malformed slate. It is exactly what /v1/ad
   * returns for a placement whose platform is still gated, so a client built on this schema has to
   * accept it — when this was `.min(1)`, such a client threw on every poll and never showed an ad.
   */
  it('accepts an empty rotation — the gated-placement response', () => {
    const parsed = AdSlateResponseSchema.parse({ ...validSlate, rotation: [] });
    expect(parsed.rotation).toEqual([]);
  });

  /**
   * The zero-bid house fallback bills nobody and pays nothing, and AUCTION.md requires every
   * surface to say so. `unpaid` was absent from CreativeSchema, so zod silently dropped it and no
   * client ever saw it — the disclosure could not render even though the server sent the flag.
   */
  it('carries `unpaid` through instead of stripping it', () => {
    const parsed = AdSlateResponseSchema.parse({
      ...validSlate,
      rotation: [{ adId: 'a', campaignId: 'house', line: 'Powered by Awaitful', unpaid: true }],
    });
    expect(parsed.rotation[0]?.unpaid).toBe(true);
  });

  it('leaves `unpaid` undefined on an ordinary paid creative', () => {
    const parsed = AdSlateResponseSchema.parse(validSlate);
    expect(parsed.rotation[0]?.unpaid).toBeUndefined();
  });
});

describe('AdEventSchema', () => {
  const validEvent = {
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    type: 'view_threshold_met',
    adId: 'ad-1',
    slateId: 'slate-1',
    placement: 'status-bar',
    occurredAtClientMs: Date.now(),
    visibleMs: 5000,
  };

  it('accepts a valid billable event', () => {
    expect(() => AdEventSchema.parse(validEvent)).not.toThrow();
  });

  it('requires eventId to be a uuid', () => {
    expect(() => AdEventSchema.parse({ ...validEvent, eventId: 'not-a-uuid' })).toThrow();
  });

  it('accepts all defined event types', () => {
    const types = [
      'impression_rendered',
      'impression_viewable',
      'view_tick',
      'view_threshold_met',
      'click',
      'error_impression',
    ] as const;
    for (const type of types) {
      expect(() => AdEventSchema.parse({ ...validEvent, type })).not.toThrow();
    }
  });

  it('rejects unknown event type', () => {
    expect(() => AdEventSchema.parse({ ...validEvent, type: 'phantom_billing' })).toThrow();
  });

  it('accepts event without optional visibleMs', () => {
    const { visibleMs: _, ...noVisible } = validEvent;
    expect(() => AdEventSchema.parse(noVisible)).not.toThrow();
  });
});

describe('EventBatchSchema', () => {
  const validEvent = {
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    type: 'view_threshold_met' as const,
    adId: 'ad-1',
    slateId: 'slate-1',
    placement: 'status-bar' as const,
    occurredAtClientMs: Date.now(),
  };

  it('accepts a valid batch', () => {
    const batch = { deviceId: 'device-abc', events: [validEvent] };
    expect(() => EventBatchSchema.parse(batch)).not.toThrow();
  });

  it('rejects empty events array', () => {
    expect(() => EventBatchSchema.parse({ deviceId: 'dev', events: [] })).toThrow();
  });

  it('rejects batches over 100 events', () => {
    const manyEvents = Array.from({ length: 101 }, (_, i) => ({
      ...validEvent,
      eventId: `550e8400-e29b-41d4-a716-${String(i).padStart(12, '0')}`,
    }));
    expect(() => EventBatchSchema.parse({ deviceId: 'dev', events: manyEvents })).toThrow();
  });
});

describe('KillswitchResponseSchema', () => {
  it('accepts killed with reason', () => {
    expect(() =>
      KillswitchResponseSchema.parse({ killed: true, reason: 'maintenance' }),
    ).not.toThrow();
  });

  it('accepts not-killed without reason', () => {
    expect(() => KillswitchResponseSchema.parse({ killed: false })).not.toThrow();
  });
});

describe('GetAdQuerySchema', () => {
  it('requires placement', () => {
    expect(() => GetAdQuerySchema.parse({ placement: 'status-bar' })).not.toThrow();
    expect(() => GetAdQuerySchema.parse({})).toThrow();
  });

  it('accepts optional hints', () => {
    expect(() =>
      GetAdQuerySchema.parse({ placement: 'status-bar', hints: 'hour=14' }),
    ).not.toThrow();
  });
});

describe('DEFAULTS', () => {
  it('has the correct viewThresholdSeconds', () => {
    expect(DEFAULTS.viewThresholdSeconds).toBe(5);
  });

  it('has the correct clickMultiplier', () => {
    expect(DEFAULTS.clickMultiplier).toBe(1);
  });

  it('enforces minPollSeconds to prevent bot rejection', () => {
    expect(DEFAULTS.minPollSeconds).toBeGreaterThan(0);
  });
});

describe('Recipe delivery schemas', () => {
  const hash = 'a'.repeat(64);
  const recipe = {
    agent: 'claude-code', buildId: 'anthropic.claude-code-2.1.200-darwin-x64', version: '2.1.200',
    confidence: 0.6, status: 'verified',
    targets: [
      { file: 'webview/index.js', strategy: 'append-shim', pristineSha256: hash },
      { file: 'extension.js', strategy: 'csp-insert', pristineSha256: 'b'.repeat(64) },
    ],
  };

  it('accepts a well-formed RecipeResponse', () => {
    expect(RecipeResponseSchema.parse(recipe).confidence).toBe(0.6);
  });

  it('rejects a bad hash length and out-of-range confidence', () => {
    expect(() => RecipeResponseSchema.parse({ ...recipe, targets: [{ ...recipe.targets[0], pristineSha256: 'abc' }, recipe.targets[1]] })).toThrow();
    expect(() => RecipeResponseSchema.parse({ ...recipe, confidence: 2 })).toThrow();
  });

  it('validates the recipe query and the report payload', () => {
    expect(GetRecipeQuerySchema.parse({ agent: 'claude-code', build: 'x' }).build).toBe('x');
    const report = { agent: 'claude-code', buildId: 'x', version: '1', webSha256: hash, extSha256: 'b'.repeat(64), clean: true, outcome: 'self-activated' };
    expect(PatchReportRequestSchema.parse(report).clean).toBe(true);
    expect(() => PatchReportRequestSchema.parse({ ...report, outcome: 'bogus' })).toThrow();
    expect(() => PatchReportRequestSchema.parse({ ...report, webSha256: 'short' })).toThrow();
  });
});

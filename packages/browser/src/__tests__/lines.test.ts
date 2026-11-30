import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AdEvent, Creative, EventHints, SiteId } from '@awaitful/shared';
import { AWAITFUL_MARK } from '../background/awaitfulMark';
import { GRACE_MS, KILLSWITCH_EVERY_MS, Lines, RECHECK_MS, type LinesDeps, type TabLine } from '../background/lines';
import { LINE_CSS } from '../background/lineStyles';
import type { Serving, ServingReason } from '../background/serving';
import { effectiveSites, type EffectiveSite } from '../background/siteRecipes';
import type { SiteRecipeReading } from '@awaitful/shared/site-recipes';
import type { AnswerState } from '../content/watch';
import {
  LINE_HIDE,
  LINE_REPORT,
  LINE_SHOW,
  type LineHeld,
  type LineHideMessage,
  type LineReport,
  type LineShowMessage,
} from '../line/messages';
import { SITES, type SiteAdapter } from '../sites';

/**
 * The sponsored line as the background runs it (src/background/lines.ts): which chat tab has it, when
 * it comes down, and what it earns. The browser, the server and storage are stand-ins the test
 * controls; the billing is the shared SurfaceSession's own, so every event here is one that would be
 * sent.
 */

const adapterFor = (site: SiteId) => SITES.find(adapter => adapter.site === site)!;
const claude = adapterFor('claude.ai');
const grok = adapterFor('grok.com');

/** Each site's built-in set, and the key the line and its styles know it by. */
const BUILT = effectiveSites();
const CLAUDE_KEY = BUILT['claude.ai'].layoutKey;
/** Claude with its room made somewhere else, as a correction from Awaitful would have it. */
const CORRECTED: SiteRecipeReading = {
  version: 2,
  newer: false,
  off: [],
  corrections: {
    'claude.ai': { layouts: [{ chatBox: ['[data-cds="Composer"] > div'], room: { target: '[data-cds="Composer"]', at: 'end' } }] },
  },
  builtInFor: [],
};
/** Awaitful's document with these sites paused for everyone. */
const pausedOn = (...off: SiteId[]): SiteRecipeReading => ({ version: 3, newer: false, off, corrections: {}, builtInFor: [] });

/** What a watcher says: an answer being written in view, an answer done in view, and its tab out of view, where it never looks. */
const answering: AnswerState = { answering: true, visible: true };
const doneInView: AnswerState = { answering: false, visible: true };
const outOfView: AnswerState = { answering: false, visible: false };

const ICON = 'data:image/png;base64,iVBORw0KGgo=';
/** An advertiser's line, with its own address, name and icon. */
const ACME: Creative = {
  adId: 'ad-acme',
  campaignId: 'campaign-acme',
  line: 'Acme runs your tests while you wait',
  url: 'https://acme.example/start',
  brand: { name: 'Acme', iconUrl: ICON },
};
/** The house message, which serves when nothing is bidding: no address, no brand, and it earns nothing. */
const HOUSE: Creative = { adId: 'ad-house', campaignId: 'house', line: 'Your line here, while the AI answers', unpaid: true };
const AD: Serving = { kind: 'ad', creative: ACME, slateId: 'slate-1' };

const shown = (impression: string): LineReport => ({ type: LINE_REPORT, impression, kind: 'shown' });
const seen = (impression: string, visibleMs: number): LineReport => ({ type: LINE_REPORT, impression, kind: 'seen', visibleMs });
const held = (impression: string, reason: LineHeld): LineReport => ({ type: LINE_REPORT, impression, kind: 'held', reason });
const clicked = (impression: string): LineReport => ({ type: LINE_REPORT, impression, kind: 'clicked' });

/** What reached a tab, in order: its page made ready for a line with the set of this key, or a message. */
type ToTab = { tabId: number; prepared: string } | { tabId: number; message: LineShowMessage | LineHideMessage };

interface Setup {
  /** The device token held: none when this browser is not linked. */
  token?: string | undefined;
  ready?: Promise<void>;
  /** What Diagnostics showed when an earlier run of the background stopped. */
  recalled?: TabLine[];
}

/** A background whose every dependency is a stand-in: linked, every site on, and the server with a line each time it is asked. */
function background(setup: Setup = {}) {
  const link = { token: 'token' in setup ? setup.token : 'token-1' };
  /** Whether the person paused lines in this browser: not unless a test says so. */
  const pause = { on: false };
  const serving: {
    isKilled: boolean;
    next: Mock<(token: string) => Promise<Serving>>;
    pollKillswitch: Mock<() => Promise<boolean>>;
    killswitchStaleIn: Mock<() => number>;
  } = {
    isKilled: false,
    next: vi.fn(async (_token: string) => AD),
    // As the real one does, a poll answers with what the server says now.
    pollKillswitch: vi.fn(async () => serving.isKilled),
    // What it last heard is fresh for another half minute, unless a test says otherwise.
    killswitchStaleIn: vi.fn(() => KILLSWITCH_EVERY_MS),
  };
  const toTabs: ToTab[] = [];
  const recorded: AdEvent[] = [];
  /** What the extension goes by on each site: built in, unless a test says otherwise. Asking again changes nothing here. */
  const recipes = {
    sites: BUILT,
    site: vi.fn((site: SiteId): EffectiveSite => recipes.sites[site]),
    refreshIfStale: vi.fn(async () => {}),
  };
  let ids = 0;
  const deps = {
    token: vi.fn(() => link.token),
    forgetToken: vi.fn(async (_token: string) => {}),
    serving,
    record: vi.fn((event: AdEvent) => void recorded.push(event)),
    siteOn: vi.fn(async (_adapter: SiteAdapter) => true),
    onCodingPage: vi.fn(async (_tabId: number, _adapter: SiteAdapter) => false),
    recipes,
    prepareTab: vi.fn(async (tabId: number, slot: EffectiveSite) => void toTabs.push({ tabId, prepared: slot.layoutKey })),
    tellTab: vi.fn(async (tabId: number, message: LineShowMessage | LineHideMessage) => void toTabs.push({ tabId, message })),
    askWatcher: vi.fn(async (_tabId: number): Promise<AnswerState | null | 'late'> => null),
    openLink: vi.fn(async (_url: string, _openerTabId: number) => {}),
    debug: vi.fn(() => false),
    paused: vi.fn(() => pause.on),
    hints: vi.fn((): EventHints | undefined => undefined),
    log: vi.fn((..._parts: unknown[]) => {}),
    newId: vi.fn(() => `impression-${++ids}`),
    recall: vi.fn(() => setup.recalled ?? []),
    remember: vi.fn((_tabs: TabLine[]) => {}),
  } satisfies LinesDeps;
  const told = (type: typeof LINE_SHOW | typeof LINE_HIDE) =>
    toTabs.flatMap(entry =>
      'message' in entry && entry.message.type === type ? [{ tabId: entry.tabId, impression: entry.message.impression }] : [],
    );
  return {
    lines: new Lines(deps, setup.ready),
    deps,
    recipes,
    serving,
    link,
    pause,
    toTabs,
    recorded,
    /** Each line a tab was told to show: the tab, and the impression. */
    shows: () => told(LINE_SHOW),
    /** Each time a tab was told to take a line down: the tab, and the impression it named, if any. */
    hides: () => told(LINE_HIDE),
    /** What was recorded: each event's type, and its time in view where it has one. */
    billed: () => recorded.map(({ type, visibleMs }) => ({ type, visibleMs })),
  };
}

type Background = ReturnType<typeof background>;

/** A line put up in a tab answering in view, and its page saying it is placed: the impression it is. */
async function lineUp(h: Background, tabId: number, adapter: SiteAdapter): Promise<string> {
  await h.lines.answerState(tabId, adapter, answering);
  const impression = h.shows().at(-1)?.impression;
  if (impression === undefined) throw new Error(`No line went up in tab ${tabId}`);
  await h.lines.report(tabId, adapter, shown(impression));
  return impression;
}

/** Lets every step already queued run to its end. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a tab that starts answering in view', () => {
  it('gets a line: its page is made ready, then told what to show and in what style', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);

    expect(h.serving.next).toHaveBeenCalledWith('token-1');
    expect(h.toTabs).toEqual([
      { tabId: 1, prepared: CLAUDE_KEY },
      {
        tabId: 1,
        message: {
          type: LINE_SHOW,
          impression: 'impression-1',
          line: ACME.line,
          kind: 'sponsored',
          icon: ICON,
          brand: 'Acme',
          link: true,
          debug: false,
          css: LINE_CSS,
          // Claude's built-in set (src/sites/builtIn.ts), with where its room's strip goes left to the styles.
          layoutKey: CLAUDE_KEY,
          layouts: [{ chatBox: ['[data-cds="ChatComposer"] > div'], room: { target: '[data-cds="ChatComposer"]' } }],
          dark: ['html[data-mode="dark"]', 'html.dark'],
          followsSystem: ['html[data-mode="system"]'],
        },
      },
    ]);
    // Up as far as the background knows, but nothing counts until the line itself says it is placed.
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering' }]);
    expect(h.recorded).toEqual([]);
  });

  it("shows the house message as house, with Awaitful's own mark and name and no link, and says when the debug log is on", async () => {
    const h = background();
    h.serving.next.mockResolvedValue({ kind: 'ad', creative: HOUSE, slateId: 'slate-house' });
    h.deps.debug.mockReturnValue(true);
    await h.lines.answerState(1, claude, answering);
    expect(h.toTabs.at(-1)).toEqual({
      tabId: 1,
      message: {
        type: LINE_SHOW,
        impression: 'impression-1',
        line: HOUSE.line,
        kind: 'house',
        icon: AWAITFUL_MARK,
        brand: 'Awaitful',
        link: false,
        debug: true,
        css: LINE_CSS,
        layoutKey: CLAUDE_KEY,
        layouts: [{ chatBox: ['[data-cds="ChatComposer"] > div'], room: { target: '[data-cds="ChatComposer"]' } }],
        dark: ['html[data-mode="dark"]', 'html.dark'],
        followsSystem: ['html[data-mode="system"]'],
      },
    });
  });

  it('keeps the set it went up with for the whole impression, and the next line takes the set in force then', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    // Awaitful corrects Claude's layouts while the line is up.
    h.recipes.sites = effectiveSites(CORRECTED);
    const correctedKey = h.recipes.sites['claude.ai'].layoutKey;
    expect(correctedKey).not.toBe(CLAUDE_KEY);
    // A reload takes the line with the page: it is drawn again with the set it went up with.
    h.deps.askWatcher.mockResolvedValue(answering);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    expect(h.toTabs.slice(-2)).toEqual([
      { tabId: 1, prepared: CLAUDE_KEY },
      { tabId: 1, message: expect.objectContaining({ type: LINE_SHOW, impression, layoutKey: CLAUDE_KEY }) },
    ]);

    // Once that answer is over, the next line goes by the corrected set.
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    await h.lines.answerState(1, claude, answering);
    expect(h.toTabs.slice(-2)).toEqual([
      { tabId: 1, prepared: correctedKey },
      {
        tabId: 1,
        message: expect.objectContaining({
          type: LINE_SHOW,
          impression: 'impression-2',
          layoutKey: correctedKey,
          layouts: [{ chatBox: ['[data-cds="Composer"] > div'], room: { target: '[data-cds="Composer"]' } }],
        }),
      },
    ]);
  });
});

describe('a tab answering in view with no line says why', () => {
  it('when the person paused lines in this browser, without asking the server or touching the page', async () => {
    const h = background();
    h.pause.on = true;
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'paused' }]);
    expect(h.serving.next).not.toHaveBeenCalled();
    expect(h.toTabs).toEqual([]);
  });

  it('taking down a line that is up the moment lines are paused, and offering one again once they are resumed', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.pause.on = true;
    await h.lines.pausedChanged();
    await settle();
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'paused' }]);
    expect(h.serving.next).toHaveBeenCalledTimes(1);

    // Resumed while the answer goes on: a line for it, without waiting for the next answer.
    h.pause.on = false;
    await h.lines.pausedChanged();
    await settle();
    expect(h.shows().map(show => show.tabId)).toEqual([1, 1]);
    expect(h.serving.next).toHaveBeenCalledTimes(2);
  });

  it('when this browser is not linked, without asking the server or touching the page', async () => {
    const h = background({ token: undefined });
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'not-linked' }]);
    expect(h.serving.next).not.toHaveBeenCalled();
    expect(h.toTabs).toEqual([]);
  });

  it("when its site is off, or the page is a coding agent's rather than the chat, before the server is asked", async () => {
    const off = background();
    off.deps.siteOn.mockResolvedValue(false);
    await off.lines.answerState(1, claude, answering);
    expect(off.deps.siteOn).toHaveBeenCalledWith(claude);
    expect(off.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'site-off' }]);

    const coding = background();
    coding.deps.onCodingPage.mockResolvedValue(true);
    await coding.lines.answerState(1, claude, answering);
    expect(coding.deps.onCodingPage).toHaveBeenCalledWith(1, claude);
    expect(coding.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'coding-page' }]);

    for (const h of [off, coding]) {
      expect(h.serving.next).not.toHaveBeenCalled();
      expect(h.toTabs).toEqual([]);
    }
  });

  it('when the server has none to give, for each reason it can say', async () => {
    const reasons: ServingReason[] = ['killed', 'gated', 'unlinked', 'revoked', 'no-ad', 'unreachable'];
    for (const reason of reasons) {
      const h = background();
      h.serving.next.mockResolvedValue({ kind: 'none', reason });
      await h.lines.answerState(1, claude, answering);
      expect(h.lines.status(), reason).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason }]);
      expect(h.toTabs, reason).toEqual([]);
      expect(h.deps.forgetToken.mock.calls, reason).toEqual(reason === 'revoked' ? [['token-1']] : []);
    }
  });

  it('forgets the very token the server refused, so a link made while it was asked survives', async () => {
    const h = background();
    h.serving.next.mockImplementation(async () => {
      h.link.token = 'token-2';
      return { kind: 'none', reason: 'revoked' };
    });
    await h.lines.answerState(1, claude, answering);
    expect(h.deps.forgetToken).toHaveBeenCalledExactlyOnceWith('token-1');
  });

  it('when the page will not take the line, and no impression is made for it', async () => {
    const h = background();
    h.deps.prepareTab.mockRejectedValueOnce(new Error('Frame with ID 0 is showing error page'));
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'page-refused' }]);
    expect(h.shows()).toEqual([]);
    expect(h.deps.newId).not.toHaveBeenCalled();
    // Nothing went up there, so another tab answering in view is not kept waiting for it.
    await h.lines.answerState(2, grok, answering);
    expect(h.shows()).toEqual([{ tabId: 2, impression: 'impression-1' }]);
  });

  it('when the page cannot be told what to show: the impression ends, and nothing of it counts', async () => {
    const h = background();
    h.deps.tellTab.mockRejectedValueOnce(new Error('Could not establish connection. Receiving end does not exist.'));
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'page-refused' }]);
    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);

    await h.lines.report(1, claude, shown('impression-1'));
    await h.lines.report(1, claude, clicked('impression-1'));
    expect(h.recorded).toEqual([]);
    expect(h.deps.openLink).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS);
    expect(h.serving.pollKillswitch).not.toHaveBeenCalled();
  });
});

describe('one line at a time', () => {
  it('a second tab answering in view waits while the first is in view, and gets the line once that answer ends', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(2, grok, answering);
    expect(h.lines.status()).toEqual([
      { tabId: 1, site: 'claude.ai', state: 'answering' },
      { tabId: 2, site: 'grok.com', state: 'answering', reason: 'another-tab' },
    ]);
    expect(h.serving.next).toHaveBeenCalledTimes(1);

    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.shows()).toEqual([
      { tabId: 1, impression: 'impression-1' },
      { tabId: 2, impression: 'impression-2' },
    ]);
    expect(h.lines.status()).toEqual([
      { tabId: 1, site: 'claude.ai', state: 'idle' },
      { tabId: 2, site: 'grok.com', state: 'answering' },
    ]);
  });

  it('a tab out of view gives its line up to one that starts answering in view, which then keeps it', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(1, claude, outOfView);
    await h.lines.answerState(2, grok, answering);
    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.shows()).toEqual([
      { tabId: 1, impression: 'impression-1' },
      { tabId: 2, impression: 'impression-2' },
    ]);

    // Back in view and still answering, the first tab waits its turn: the line does not jump back.
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([
      { tabId: 1, site: 'claude.ai', state: 'answering', reason: 'another-tab' },
      { tabId: 2, site: 'grok.com', state: 'answering' },
    ]);
    expect(h.shows()).toHaveLength(2);
  });

  it('a tab already waiting its turn gets the line when the tab with it goes out of view', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(2, grok, answering);
    await h.lines.answerState(1, claude, outOfView);
    await settle();
    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.shows()).toEqual([
      { tabId: 1, impression: 'impression-1' },
      { tabId: 2, impression: 'impression-2' },
    ]);
    expect(h.lines.status()).toEqual([
      { tabId: 1, site: 'claude.ai', state: 'idle' },
      { tabId: 2, site: 'grok.com', state: 'answering' },
    ]);
  });
});

describe('when an answer ends', () => {
  it('in view, its line comes down after a grace, and the killswitch is not asked after', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
    expect(h.hides()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'idle' }]);
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS * 3);
    expect(h.serving.pollKillswitch).not.toHaveBeenCalled();
  });

  it('and starts again within the grace, the same line stays up as the same impression, with a whole grace when it next ends', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(100);
    await h.lines.answerState(1, claude, answering);
    await h.lines.report(1, claude, seen(impression, 1000));
    expect(h.billed()).toEqual([{ type: 'impression_rendered' }, { type: 'view_tick', visibleMs: 1000 }]);

    // Ended again before the first grace would have run out: the line gets a grace of its own from now.
    await vi.advanceTimersByTimeAsync(GRACE_MS - 200);
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
    expect(h.hides()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.shows()).toEqual([{ tabId: 1, impression }]);
    expect(h.serving.next).toHaveBeenCalledTimes(1);
  });

  it('out of view, its line stays, as the answer may still be going', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    await h.lines.answerState(1, claude, outOfView);
    await h.lines.report(1, claude, held(impression, 'out-of-view'));
    await vi.advanceTimersByTimeAsync(GRACE_MS * 10);
    expect(h.hides()).toEqual([]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'held', reason: 'out-of-view' }]);

    // Back in view with the answer done, the grace starts from then.
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
  });
});

describe('what a line earns', () => {
  it("carries the opt-in hints on each event while the person allows them, and none from the moment they stop", async () => {
    const h = background();
    const hints: EventHints = { browser: 'edge', os: 'windows', language: 'en' };
    h.deps.hints.mockReturnValue(hints);
    const impression = await lineUp(h, 4, grok);
    expect(h.recorded.at(-1)).toMatchObject({ type: 'impression_rendered', hints });
    // Switched off while the line is up: the next event carries none.
    h.deps.hints.mockReturnValue(undefined);
    await h.lines.report(4, grok, seen(impression, 1000));
    expect(h.recorded.at(-1)?.type).toBe('view_tick');
    expect(h.recorded.at(-1)).not.toHaveProperty('hints');
  });

  it('one impression once its page says it is up while the answer is in view, built from what the background knows', async () => {
    const h = background();
    await h.lines.answerState(4, grok, answering);
    await h.lines.report(4, grok, shown('impression-1'));
    expect(h.lines.status()).toEqual([{ tabId: 4, site: 'grok.com', state: 'showing' }]);
    // Covered for a moment, then back: still the one impression.
    await h.lines.report(4, grok, held('impression-1', 'covered'));
    expect(h.lines.status()).toEqual([{ tabId: 4, site: 'grok.com', state: 'held', reason: 'covered' }]);
    await h.lines.report(4, grok, shown('impression-1'));

    expect(h.recorded).toStrictEqual([
      {
        eventId: expect.any(String),
        type: 'impression_rendered',
        adId: 'ad-acme',
        slateId: 'slate-1',
        placement: 'browser-chat-line',
        platform: 'browser',
        occurredAtClientMs: expect.any(Number),
        agent: 'grok-chat',
        site: 'grok.com',
      },
    ]);
  });

  it('time in view only once the line is up and only while its answer is in view, the view reached once at five seconds', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.report(1, claude, seen('impression-1', 1000));
    expect(h.recorded).toEqual([]);

    await h.lines.report(1, claude, shown('impression-1'));
    // However much a report claims, it counts two seconds at most.
    await h.lines.report(1, claude, seen('impression-1', 60_000));
    for (let report = 0; report < 4; report++) await h.lines.report(1, claude, seen('impression-1', 1000));
    expect(h.billed()).toEqual([
      { type: 'impression_rendered' },
      { type: 'view_tick', visibleMs: 2000 },
      { type: 'view_tick', visibleMs: 3000 },
      { type: 'view_tick', visibleMs: 4000 },
      { type: 'view_tick', visibleMs: 5000 },
      { type: 'view_threshold_met', visibleMs: 5000 },
      { type: 'view_tick', visibleMs: 6000 },
    ]);
    // The server de-duplicates on each event's id, so no two may share one.
    expect(new Set(h.recorded.map(event => event.eventId)).size).toBe(h.recorded.length);

    const counted = h.recorded.length;
    await h.lines.answerState(1, claude, outOfView);
    await h.lines.report(1, claude, seen('impression-1', 1000));
    await h.lines.answerState(1, claude, doneInView);
    await h.lines.report(1, claude, seen('impression-1', 1000));
    expect(h.recorded).toHaveLength(counted);
  });

  it('nothing for a line put back up after its answer ended, during the grace', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(1, claude, doneInView);
    await h.lines.report(1, claude, shown('impression-1'));
    await h.lines.report(1, claude, seen('impression-1', 1000));
    await h.lines.report(1, claude, clicked('impression-1'));
    expect(h.recorded).toEqual([]);
    expect(h.deps.openLink).not.toHaveBeenCalled();
  });

  it("a click on a line that was up opens the creative's own address beside the chat, and counts once", async () => {
    const h = background();
    await h.lines.answerState(3, claude, answering);
    await h.lines.report(3, claude, clicked('impression-1'));
    expect(h.deps.openLink).not.toHaveBeenCalled();

    await h.lines.report(3, claude, shown('impression-1'));
    await h.lines.report(3, claude, clicked('impression-1'));
    expect(h.deps.openLink).toHaveBeenCalledExactlyOnceWith('https://acme.example/start', 3);
    expect(h.billed()).toEqual([{ type: 'impression_rendered' }, { type: 'click' }]);
  });

  it('a click on a line with no address opens nothing and counts nothing', async () => {
    const h = background();
    h.serving.next.mockResolvedValue({ kind: 'ad', creative: HOUSE, slateId: 'slate-house' });
    await h.lines.answerState(1, claude, answering);
    await h.lines.report(1, claude, shown('impression-1'));
    await h.lines.report(1, claude, clicked('impression-1'));
    expect(h.deps.openLink).not.toHaveBeenCalled();
    expect(h.billed()).toEqual([{ type: 'impression_rendered' }]);
  });
});

describe('a report about a line this background did not put up', () => {
  it('takes that line down and counts nothing, whether it names another impression or comes from another tab', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(2, grok, outOfView);

    await h.lines.report(1, claude, shown('impression-from-before'));
    await h.lines.report(2, grok, shown('impression-1'));
    await h.lines.report(2, grok, seen('impression-1', 1000));
    await h.lines.report(2, grok, clicked('impression-1'));

    expect(h.hides()).toEqual([
      { tabId: 1, impression: 'impression-from-before' },
      { tabId: 2, impression: 'impression-1' },
      { tabId: 2, impression: 'impression-1' },
      { tabId: 2, impression: 'impression-1' },
    ]);
    expect(h.recorded).toEqual([]);
    expect(h.deps.openLink).not.toHaveBeenCalled();
    expect(h.deps.askWatcher).not.toHaveBeenCalled();
    // Tab 2's word did not claim the impression: the page in tab 1 still counts for it.
    await h.lines.report(1, claude, shown('impression-1'));
    expect(h.billed()).toEqual([{ type: 'impression_rendered' }]);
  });

  it('asks a tab it never heard from what it sees, as after the background restarted, and gives it a line if it is answering in view', async () => {
    const h = background();
    h.deps.askWatcher.mockResolvedValue(answering);
    await h.lines.report(5, claude, seen('impression-from-before', 1000));
    expect(h.deps.askWatcher).toHaveBeenCalledExactlyOnceWith(5);
    expect(h.toTabs[0]).toEqual({ tabId: 5, message: { type: LINE_HIDE, impression: 'impression-from-before' } });
    expect(h.shows()).toEqual([{ tabId: 5, impression: 'impression-1' }]);
    expect(h.recorded).toEqual([]);
  });

  it('leaves a tab it never heard from alone when its watcher does not answer, or answers too late', async () => {
    for (const reply of [null, 'late'] as const) {
      const h = background();
      h.deps.askWatcher.mockResolvedValue(reply);
      await h.lines.report(5, claude, shown('impression-from-before'));
      expect(h.hides(), String(reply)).toEqual([{ tabId: 5, impression: 'impression-from-before' }]);
      expect(h.lines.status(), String(reply)).toEqual([]);
      expect(h.serving.next, String(reply)).not.toHaveBeenCalled();
    }
  });
});

describe('the killswitch', () => {
  it('records nothing while Awaitful has stopped lines, even from a line still up', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    h.serving.isKilled = true;
    await h.lines.report(1, claude, shown('impression-1'));
    await h.lines.report(1, claude, seen('impression-1', 1000));
    await h.lines.report(1, claude, clicked('impression-1'));
    expect(h.recorded).toEqual([]);
  });

  it('is asked every half minute while a line is up, takes the line down when it says stop, and is not asked with no line up', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS - 1);
    expect(h.serving.pollKillswitch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.serving.pollKillswitch).toHaveBeenCalledTimes(1);
    // An ask that fails changes nothing.
    h.serving.pollKillswitch.mockRejectedValueOnce(new Error('timed out'));
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS);
    expect(h.hides()).toEqual([]);

    h.serving.isKilled = true;
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS);
    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'killed' }]);

    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS * 4);
    expect(h.serving.pollKillswitch).toHaveBeenCalledTimes(3);
  });
});

describe('a change that takes the line down', () => {
  it('a change of link: the line comes down, and nothing its page says after counts, under either link', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);

    h.link.token = 'token-2';
    await h.lines.linkChanged();
    await settle();
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    // Still answering in view, the tab is offered a line again under the new link: a new impression.
    expect(h.serving.next).toHaveBeenLastCalledWith('token-2');
    expect(h.shows()).toEqual([
      { tabId: 1, impression },
      { tabId: 1, impression: 'impression-2' },
    ]);

    await h.lines.report(1, claude, seen(impression, 1000));
    await h.lines.report(1, claude, clicked(impression));
    expect(h.billed()).toEqual([{ type: 'impression_rendered' }]);
    expect(h.deps.openLink).not.toHaveBeenCalled();
  });

  it('a link made in the middle of an answer puts a line up at once, rather than at the next answer', async () => {
    const h = background({ token: undefined });
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'not-linked' }]);

    h.link.token = 'token-1';
    await h.lines.linkChanged();
    await settle();
    expect(h.serving.next).toHaveBeenCalledExactlyOnceWith('token-1');
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering' }]);
  });

  it('a site turned off: its line comes down and its tabs are forgotten, while a line on another site stays', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    await h.lines.answerState(2, grok, outOfView);

    await h.lines.sitesOff(['grok.com']);
    expect(h.hides()).toEqual([]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'showing' }]);

    await h.lines.sitesOff(['chatgpt.com', 'claude.ai']);
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.lines.status()).toEqual([]);
  });

  it('a site turned off hands the line to a tab waiting on a site still on, past a waiting tab of its own', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(2, claude, answering);
    await h.lines.answerState(3, grok, answering);
    await h.lines.sitesOff(['claude.ai']);
    await settle();
    expect(h.shows()).toEqual([
      { tabId: 1, impression: 'impression-1' },
      { tabId: 3, impression: 'impression-2' },
    ]);
    expect(h.lines.status()).toEqual([{ tabId: 3, site: 'grok.com', state: 'answering' }]);
  });

  it('a tab closed, or gone to another page: its line goes with it, and a tab waiting its turn gets the next', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(2, grok, answering);
    await h.lines.tabGone(1);
    await settle();
    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.shows()).toEqual([
      { tabId: 1, impression: 'impression-1' },
      { tabId: 2, impression: 'impression-2' },
    ]);
    expect(h.lines.status()).toEqual([{ tabId: 2, site: 'grok.com', state: 'answering' }]);
  });
});

describe('a tab whose answer is done in view', () => {
  it("with no line of this background's, is told to take down any line, naming none, as an earlier run may have left one", async () => {
    const h = background();
    await h.lines.answerState(1, claude, doneInView);
    expect(h.toTabs).toEqual([{ tabId: 1, message: { type: LINE_HIDE } }]);
    await h.lines.answerState(2, claude, outOfView);
    expect(h.toTabs).toHaveLength(1);
    expect(h.serving.next).not.toHaveBeenCalled();
  });
});

describe('one step at a time', () => {
  it('runs nothing until the token and the device id are loaded', async () => {
    let loaded = () => {};
    const h = background({ ready: new Promise<void>(resolve => (loaded = () => resolve())) });
    void h.lines.answerState(1, claude, answering);
    void h.lines.report(2, grok, shown('impression-from-before'));
    await settle();
    expect(h.deps.token).not.toHaveBeenCalled();
    expect(h.deps.askWatcher).not.toHaveBeenCalled();
    expect(h.toTabs).toEqual([]);

    loaded();
    await settle();
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.deps.askWatcher).toHaveBeenCalledWith(2);
  });

  it('still runs every step when loading failed, rather than none ever', async () => {
    const h = background({ ready: Promise.reject(new Error('Storage is not available')) });
    await h.lines.answerState(1, claude, answering);
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
  });

  it('holds every later step while the server is asked, so two tabs never both get a line', async () => {
    const h = background();
    let answer: (serving: Serving) => void = () => {};
    h.serving.next.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));
    void h.lines.answerState(1, claude, answering);
    void h.lines.answerState(2, grok, answering);
    await settle();
    expect(h.serving.next).toHaveBeenCalledTimes(1);
    expect(h.deps.siteOn).toHaveBeenCalledExactlyOnceWith(claude);

    answer(AD);
    await settle();
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.lines.status()).toEqual([
      { tabId: 1, site: 'claude.ai', state: 'answering' },
      { tabId: 2, site: 'grok.com', state: 'answering', reason: 'another-tab' },
    ]);
    expect(h.serving.next).toHaveBeenCalledTimes(1);
  });

  it('puts no line up for an answer that ended while the server was asked', async () => {
    const h = background();
    let answer: (serving: Serving) => void = () => {};
    h.serving.next.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));
    void h.lines.answerState(1, claude, answering);
    await settle();
    void h.lines.answerState(1, claude, doneInView);
    answer(AD);
    await settle();
    expect(h.deps.prepareTab).not.toHaveBeenCalled();
    expect(h.deps.newId).not.toHaveBeenCalled();
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'idle' }]);
  });

  it('puts no line up, and touches no page, when lines were paused while the server was asked', async () => {
    const h = background();
    let answer: (serving: Serving) => void = () => {};
    h.serving.next.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));
    void h.lines.answerState(1, claude, answering);
    await settle();
    h.pause.on = true;
    void h.lines.pausedChanged();
    answer(AD);
    await settle();
    expect(h.deps.prepareTab).not.toHaveBeenCalled();
    expect(h.toTabs).toEqual([]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'paused' }]);
  });

  it('asks the server for nothing when lines were paused while the browser said whether the site is on', async () => {
    const h = background();
    let siteAnswer: (on: boolean) => void = () => {};
    h.deps.siteOn.mockImplementationOnce(() => new Promise(resolve => (siteAnswer = resolve)));
    void h.lines.answerState(1, claude, answering);
    await settle();
    h.pause.on = true;
    siteAnswer(true);
    await settle();
    expect(h.serving.next).not.toHaveBeenCalled();
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'paused' }]);
  });

  it('puts no line up for a page its tab left for another chat site while the server was asked', async () => {
    const h = background();
    let answer: (serving: Serving) => void = () => {};
    h.serving.next.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));
    void h.lines.answerState(1, claude, answering);
    await settle();
    void h.lines.answerState(1, grok, answering);
    answer(AD);
    await settle();
    // Only the page the tab is on now gets a line, and what it earns names that site and its AI.
    expect(h.deps.prepareTab.mock.calls).toEqual([[1, BUILT['grok.com']]]);
    await h.lines.report(1, grok, shown('impression-1'));
    expect(h.recorded).toEqual([expect.objectContaining({ type: 'impression_rendered', agent: 'grok-chat', site: 'grok.com' })]);
  });

  it("acts on a tab's latest word: an answer that starts again while the end of its grace waits its turn keeps its line", async () => {
    const h = background();
    await lineUp(h, 1, claude);
    await h.lines.answerState(1, claude, doneInView);
    // A step that takes its time: a tab never heard from, whose watcher is slow to answer.
    let reply: (state: AnswerState | null | 'late') => void = () => {};
    h.deps.askWatcher.mockImplementationOnce(() => new Promise(resolve => (reply = resolve)));
    void h.lines.report(9, grok, shown('impression-from-before'));
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    void h.lines.answerState(1, claude, answering);
    reply(null);
    await settle();
    expect(h.hides()).toEqual([{ tabId: 9, impression: 'impression-from-before' }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'showing' }]);
  });

  it('carries on after a step that failed', async () => {
    const h = background();
    h.deps.siteOn.mockRejectedValueOnce(new Error('No tab with id: 1'));
    await expect(h.lines.answerState(1, claude, answering)).resolves.toBeUndefined();
    expect(h.deps.log).toHaveBeenCalledWith('a step failed', expect.any(Error));
    await h.lines.answerState(2, grok, answering);
    expect(h.shows()).toEqual([{ tabId: 2, impression: 'impression-1' }]);
  });
});

describe('a tab that says it is loading', () => {
  // Chrome says so when a page only changes its address, as a new chat does as its first answer
  // starts, as well as when it loads another page; a moment later its watcher is asked what it sees.
  it('keeps its line where the page only changed its address: the same line, told again', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.deps.askWatcher.mockResolvedValue(answering);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);

    expect(h.shows()).toEqual([
      { tabId: 1, impression },
      { tabId: 1, impression },
    ]);
    expect(h.hides()).toEqual([]);
    expect(h.serving.next).toHaveBeenCalledTimes(1);
    // Still one impression: what the page says next counts for it.
    await h.lines.report(1, claude, seen(impression, 1000));
    expect(h.billed()).toEqual([
      { type: 'impression_rendered', visibleMs: undefined },
      { type: 'view_tick', visibleMs: 1000 },
    ]);
  });

  it('draws the same line again where a reload took it while the answer goes on', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.deps.askWatcher.mockResolvedValue(answering);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);

    // Made ready again (a reloaded page takes the script and its styles anew), then told the same line.
    expect(h.toTabs.slice(-2)).toEqual([
      { tabId: 1, prepared: CLAUDE_KEY },
      { tabId: 1, message: expect.objectContaining({ type: LINE_SHOW, impression }) },
    ]);
  });

  it('keeps the line of a tab with no watcher yet, out of view, for when its watcher speaks, and gives it up to a tab answering in view', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.deps.askWatcher.mockResolvedValue(null);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);

    expect(h.hides()).toEqual([]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'held', reason: 'out-of-view' }]);
    // Its new page's watcher answering draws the same line again there.
    await h.lines.answerState(1, claude, answering);
    expect(h.shows()).toEqual([
      { tabId: 1, impression },
      { tabId: 1, impression },
    ]);
    // A page with no watcher at all keeps nothing from a tab answering in view.
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    await h.lines.answerState(2, grok, answering);
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.shows().at(-1)).toEqual({ tabId: 2, impression: 'impression-2' });
  });

  it('draws the line again when the reloaded page says it is answering only after the first look', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    // The reloaded page draws its frame first: its watcher sees no answer yet, then sees it.
    h.deps.askWatcher.mockResolvedValue(doneInView);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    await h.lines.answerState(1, claude, answering);
    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(h.hides()).toEqual([]);
    expect(h.toTabs.slice(-2)).toEqual([
      { tabId: 1, prepared: CLAUDE_KEY },
      { tabId: 1, message: expect.objectContaining({ type: LINE_SHOW, impression }) },
    ]);
  });

  it('takes the line down when the page moved to one of the site\'s coding pages', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.deps.askWatcher.mockResolvedValue(answering);
    h.deps.onCodingPage.mockResolvedValue(true);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);

    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'coding-page' }]);
  });

  it('ends the line once the answer is done, as a page reloaded after it would say', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.deps.askWatcher.mockResolvedValue(doneInView);
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    expect(h.hides()).toEqual([]);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
  });

  it('changes nothing while its watcher is too busy to answer, and asks nothing of a tab it never heard from', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.deps.askWatcher.mockResolvedValue('late');
    h.lines.tabNavigated(1);
    h.lines.tabNavigated(9);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);

    expect(h.deps.askWatcher.mock.calls).toEqual([[1]]);
    expect(h.shows()).toEqual([{ tabId: 1, impression }]);
    expect(h.hides()).toEqual([]);
  });
});

describe('a tab that moved to another chat site', () => {
  it('gives up the line it had, which belongs to the site it went up on, and gets one of its own', async () => {
    const h = background();
    const first = await lineUp(h, 1, claude);
    await h.lines.answerState(1, grok, answering);

    expect(h.hides()).toEqual([{ tabId: 1, impression: first }]);
    const second = h.shows().at(-1)?.impression;
    expect(second).not.toBe(first);
    await h.lines.report(1, grok, shown(second!));
    expect(h.recorded.at(-1)).toMatchObject({ type: 'impression_rendered', agent: 'grok-chat', site: 'grok.com' });
    expect(h.recorded.filter(event => event.site === 'claude.ai').map(event => event.type)).toEqual(['impression_rendered']);
  });
});

describe('a line that said it was up while its tab was between two steps of an answer', () => {
  it('counts once the answer goes on, and its time and click with it', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(1, claude, doneInView);
    await h.lines.report(1, claude, shown('impression-1'));
    expect(h.recorded).toEqual([]);

    await h.lines.answerState(1, claude, answering);
    await h.lines.report(1, claude, seen('impression-1', 1000));
    await h.lines.report(1, claude, clicked('impression-1'));
    expect(h.billed()).toEqual([
      { type: 'impression_rendered', visibleMs: undefined },
      { type: 'view_tick', visibleMs: 1000 },
      { type: 'click', visibleMs: undefined },
    ]);
  });
});

describe('a line and the link it went up under', () => {
  it('sends nothing more once the link changes, whatever its page says after', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.link.token = 'token-2';
    await h.lines.report(1, claude, seen(impression, 1000));
    expect(h.billed()).toEqual([{ type: 'impression_rendered', visibleMs: undefined }]);
  });

  it('never goes up when the link changed while the server was asked for it', async () => {
    const h = background();
    h.serving.next.mockImplementationOnce(async () => {
      h.link.token = 'token-2';
      return AD;
    });
    await h.lines.answerState(1, claude, answering);
    expect(h.shows()).toEqual([]);
  });
});

describe('a click', () => {
  it('counts once per line: a later click opens the link again and counts nothing', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    await h.lines.report(1, claude, clicked(impression));
    await h.lines.report(1, claude, clicked(impression));

    expect(h.billed().filter(event => event.type === 'click')).toHaveLength(1);
    expect(h.deps.openLink.mock.calls).toEqual([
      ['https://acme.example/start', 1],
      ['https://acme.example/start', 1],
    ]);
  });
});

describe('the killswitch while a line is up', () => {
  it('is asked as soon as what was last heard is old, not half a minute after the line went up', async () => {
    const h = background();
    h.serving.killswitchStaleIn.mockReturnValue(1_000);
    await lineUp(h, 1, claude);
    h.serving.killswitchStaleIn.mockReturnValue(KILLSWITCH_EVERY_MS);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.serving.pollKillswitch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS);
    expect(h.serving.pollKillswitch).toHaveBeenCalledTimes(2);
  });

  it('is not asked while the line\'s tab is out of view, and is asked at once when it is back if what was heard is old', async () => {
    const h = background();
    await lineUp(h, 1, claude);
    await h.lines.answerState(1, claude, outOfView);
    await vi.advanceTimersByTimeAsync(5 * KILLSWITCH_EVERY_MS);
    expect(h.serving.pollKillswitch).not.toHaveBeenCalled();

    h.serving.killswitchStaleIn.mockReturnValue(0);
    await h.lines.answerState(1, claude, answering);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.serving.pollKillswitch).toHaveBeenCalledTimes(1);
  });
});

describe('Diagnostics after an answer', () => {
  it('still says why the tab had no line, until its next answer', async () => {
    const h = background();
    h.serving.next.mockResolvedValue({ kind: 'none', reason: 'gated' });
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(1, claude, doneInView);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'idle', reason: 'gated' }]);

    h.serving.next.mockResolvedValue(AD);
    await h.lines.answerState(1, claude, answering);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering' }]);
  });

  it('says why its line stayed down when it never went up, and nothing for one that did', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    const first = 'impression-1';
    expect(h.shows()).toEqual([{ tabId: 1, impression: first }]);
    await h.lines.report(1, claude, held(first, 'no-room'));
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(h.hides()).toEqual([{ tabId: 1, impression: first }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'idle', reason: 'no-room' }]);

    // Up, then covered for a moment as the answer ended: it was seen, so nothing is kept.
    const second = await lineUp(h, 1, claude);
    await h.lines.report(1, claude, held(second, 'covered'));
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(h.hides()).toEqual([
      { tabId: 1, impression: first },
      { tabId: 1, impression: second },
    ]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'idle' }]);
  });

  it('forgets a tab that went to another page holding a line its watcher never answered for, once that line ends', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.report(1, claude, held('impression-1', 'covered'));
    // Tab 1 goes to a page that is not a chat: no watcher answers there, and the line waits for one.
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'held', reason: 'out-of-view' }]);

    // A Grok tab answers in view and takes the line: tab 1 is gone from what Diagnostics shows.
    await lineUp(h, 2, grok);
    expect(h.lines.status()).toEqual([{ tabId: 2, site: 'grok.com', state: 'showing' }]);
  });

  it('keeps a tab whose watcher was only slow to start after a reload, and why its line stayed down', async () => {
    const h = background();
    await h.lines.answerState(1, claude, answering);
    await h.lines.report(1, claude, held('impression-1', 'covered'));
    h.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    // The reloaded page's watcher speaks after all: the answer is over.
    await h.lines.answerState(1, claude, doneInView);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'idle', reason: 'out-of-view' }]);
  });
});

describe('Diagnostics through a stop of the background', () => {
  const gated: TabLine = { tabId: 1, site: 'claude.ai', state: 'idle', reason: 'gated' };

  it('is kept after every step, as Diagnostics would show it', async () => {
    const h = background();
    h.serving.next.mockResolvedValue({ kind: 'none', reason: 'gated' });
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(1, claude, doneInView);
    expect(h.deps.remember).toHaveBeenLastCalledWith([gated]);
  });

  it("is shown by the next run as each tab's last answer, never acted on, until that tab is heard from again", async () => {
    const h = background({
      recalled: [
        gated,
        { tabId: 2, site: 'grok.com', state: 'held', reason: 'covered' },
        { tabId: 3, site: 'grok.com', state: 'showing' },
        { tabId: 4, site: 'claude.ai', state: 'answering', reason: 'another-tab' },
        { tabId: 5, site: 'example.org' as SiteId, state: 'idle', reason: 'gated' },
      ],
    });
    await settle();
    expect(h.lines.status()).toEqual([
      gated,
      { tabId: 2, site: 'grok.com', state: 'idle', reason: 'covered' },
      { tabId: 3, site: 'grok.com', state: 'idle', reason: undefined },
      { tabId: 4, site: 'claude.ai', state: 'idle', reason: 'another-tab' },
    ]);
    // Nothing recalled is a tab answering: nothing is asked of the server, nothing put in a page.
    expect(h.serving.next).not.toHaveBeenCalled();
    expect(h.toTabs).toEqual([]);

    await lineUp(h, 1, claude);
    expect(h.lines.status().filter(tab => tab.tabId === 1)).toEqual([{ tabId: 1, site: 'claude.ai', state: 'showing' }]);
  });

  it('asks a tab an earlier run left paused what it sees once lines are resumed, and gives it a line if it still answers in view', async () => {
    // Paused, nothing keeps the background awake: the browser stops it mid-answer, and the resume wakes a new run.
    const h = background({ recalled: [{ tabId: 1, site: 'claude.ai', state: 'idle', reason: 'paused' }] });
    await settle();
    h.deps.askWatcher.mockResolvedValue(answering);
    await h.lines.pausedChanged();
    await settle();
    expect(h.deps.askWatcher).toHaveBeenCalledWith(1);
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);

    // Still paused, a tab an earlier run left is not asked at all.
    const still = background({ recalled: [{ tabId: 2, site: 'grok.com', state: 'idle', reason: 'paused' }] });
    still.pause.on = true;
    await settle();
    await still.lines.pausedChanged();
    await settle();
    expect(still.deps.askWatcher).not.toHaveBeenCalled();
    expect(still.shows()).toEqual([]);
  });

  it('has recalled everything by the time it says it has started, and carries on whatever it was left', async () => {
    const h = background({ recalled: [gated] });
    await h.lines.started;
    expect(h.lines.status()).toEqual([gated]);

    for (const left of [undefined, 'not a list', [null, { tabId: '7', site: 'claude.ai' }]]) {
      const broken = background({ recalled: left as unknown as TabLine[] });
      await broken.lines.started;
      expect(broken.lines.status()).toEqual([]);
      // And it still works.
      await lineUp(broken, 1, claude);
      expect(broken.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'showing' }]);
    }
  });

  it('is kept as the line would be left were the background stopped now: up once, no reason; never up, why', async () => {
    // Up and counted, then down as its tab went out of view mid-answer: the answer had its line.
    const up = background();
    await lineUp(up, 1, claude);
    await up.lines.answerState(1, claude, outOfView);
    await up.lines.report(1, claude, held('impression-1', 'out-of-view'));
    expect(up.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'held', reason: 'out-of-view' }]);
    expect(up.deps.remember).toHaveBeenLastCalledWith([{ tabId: 1, site: 'claude.ai', state: 'idle' }]);

    // Never up: why it stayed down.
    const down = background();
    await down.lines.answerState(1, claude, answering);
    await down.lines.report(1, claude, held('impression-1', 'covered'));
    expect(down.deps.remember).toHaveBeenLastCalledWith([{ tabId: 1, site: 'claude.ai', state: 'held', reason: 'covered' }]);

    // Kept only for its line after its page went elsewhere: nothing.
    down.lines.tabNavigated(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    expect(down.deps.remember).toHaveBeenLastCalledWith([]);
  });

  it("carries a recalled tab's reason into what it is heard saying next, until its next answer, whichever comes first", async () => {
    // Heard after the recall: switched back to, with the answer long over.
    const after = background({ recalled: [gated] });
    await settle();
    await after.lines.answerState(1, claude, doneInView);
    expect(after.lines.status()).toEqual([gated]);

    // Heard before it: that word is what woke the background.
    let loaded = () => {};
    const before = background({ recalled: [gated], ready: new Promise<void>(resolve => (loaded = resolve)) });
    const heard = before.lines.answerState(1, claude, doneInView);
    loaded();
    await heard;
    expect(before.lines.status()).toEqual([gated]);

    // Its next answer says what happened to that one instead.
    await before.lines.answerState(1, claude, answering);
    expect(before.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering' }]);
  });

  it('forgets a recalled tab that went to another page, even when that is what woke the background', async () => {
    let loaded = () => {};
    const h = background({ recalled: [gated], ready: new Promise<void>(resolve => (loaded = resolve)) });
    h.lines.tabNavigated(1);
    loaded();
    await settle();
    expect(h.lines.status()).toEqual([]);
  });

  it('forgets a recalled tab once it closes, goes to another page, its site is turned off, or the link changes', async () => {
    const recalled: TabLine[] = [1, 2, 3, 4].map(tabId => ({ ...gated, tabId, site: tabId === 3 ? 'grok.com' : 'claude.ai' }));
    const h = background({ recalled });
    await h.lines.tabGone(1);
    h.lines.tabNavigated(2);
    await settle();
    await h.lines.sitesOff(['grok.com']);
    expect(h.lines.status().map(tab => tab.tabId)).toEqual([4]);
    await h.lines.linkChanged();
    expect(h.lines.status()).toEqual([]);
    expect(h.deps.remember).toHaveBeenLastCalledWith([]);
  });
});

describe('a report from another site', () => {
  it('takes down the line, which belongs to the site it went up on, and counts nothing', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    const counted = h.recorded.length;
    await h.lines.report(1, grok, seen(impression, 1000));
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.recorded).toHaveLength(counted);
  });
});

describe("a site Awaitful has paused, for everyone", () => {
  it('gets no line where it answers, and no slate is asked for: its settings are asked again instead, for the next answer', async () => {
    const h = background();
    h.recipes.sites = effectiveSites(pausedOn('claude.ai'));
    await h.lines.answerState(1, claude, answering);
    expect(h.serving.next).not.toHaveBeenCalled();
    expect(h.deps.prepareTab).not.toHaveBeenCalled();
    expect(h.recipes.refreshIfStale).toHaveBeenCalledTimes(1);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'site-paused' }]);
    // Another site is unaffected.
    await h.lines.answerState(2, grok, answering);
    expect(h.shows()).toEqual([{ tabId: 2, impression: 'impression-1' }]);
  });

  it('is asked after alongside the slate, and a site paused by an answer that comes before the slate gets no line', async () => {
    const h = background();
    let answer: (serving: Serving) => void = () => {};
    let settled: () => void = () => {};
    h.serving.next.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));
    h.recipes.refreshIfStale.mockImplementationOnce(() => new Promise(resolve => (settled = () => resolve())));
    void h.lines.answerState(1, claude, answering);
    await settle();
    // Both asked at once.
    expect(h.serving.next).toHaveBeenCalledTimes(1);
    expect(h.recipes.refreshIfStale).toHaveBeenCalledTimes(1);
    // The settings came back saying Claude is paused; the slate came too.
    h.recipes.sites = effectiveSites(pausedOn('claude.ai'));
    settled();
    answer(AD);
    await settle();
    expect(h.deps.prepareTab).not.toHaveBeenCalled();
    expect(h.shows()).toEqual([]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'site-paused' }]);
  });

  it('waits for the slate alone: one already held puts the line up at once, however long the settings take, and they can still take it down', async () => {
    const h = background();
    let settled: () => void = () => {};
    // The slate is held already, so it answers at once; the ask for the settings hangs.
    h.recipes.refreshIfStale.mockImplementationOnce(() => new Promise(resolve => (settled = () => resolve())));
    void h.lines.answerState(1, claude, answering);
    await settle();
    expect(h.recipes.refreshIfStale).toHaveBeenCalledTimes(1);
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    // The settings answer at last, with Claude paused: the change takes the line down.
    h.recipes.sites = effectiveSites(pausedOn('claude.ai'));
    settled();
    await h.lines.recipesChanged();
    expect(h.hides()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'site-paused' }]);
  });

  it('takes a line up there down once the change is heard, and nothing it says meanwhile counts', async () => {
    const h = background();
    const impression = await lineUp(h, 1, claude);
    h.recipes.sites = effectiveSites(pausedOn('claude.ai'));
    // Before the change has been acted on, the line says it was seen: nothing of it goes out.
    await h.lines.report(1, claude, seen(impression, 1000));
    await h.lines.report(1, claude, clicked(impression));
    expect(h.billed()).toEqual([{ type: 'impression_rendered', visibleMs: undefined }]);
    await h.lines.recipesChanged();
    expect(h.hides()).toEqual([{ tabId: 1, impression }]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'claude.ai', state: 'answering', reason: 'site-paused' }]);
  });

  it('leaves a line on a site still on where it is', async () => {
    const h = background();
    await lineUp(h, 1, grok);
    h.recipes.sites = effectiveSites(pausedOn('claude.ai'));
    await h.lines.recipesChanged();
    expect(h.hides()).toEqual([]);
    expect(h.lines.status()).toEqual([{ tabId: 1, site: 'grok.com', state: 'showing' }]);
  });

  it('offers a line again, back on, to a tab answering in view there, as it does when lines are resumed', async () => {
    const h = background();
    h.recipes.sites = effectiveSites(pausedOn('claude.ai', 'grok.com'));
    await h.lines.answerState(1, claude, answering);
    await h.lines.answerState(2, grok, answering);
    await h.lines.answerState(2, grok, doneInView);
    expect(h.lines.status()[1]).toEqual({ tabId: 2, site: 'grok.com', state: 'idle', reason: 'site-paused' });
    h.recipes.sites = BUILT;
    await h.lines.recipesChanged();
    await settle();
    expect(h.shows()).toEqual([{ tabId: 1, impression: 'impression-1' }]);
    // The tab whose answer is done has no line, and no reason left over from the pause.
    expect(h.lines.status()).toEqual([
      { tabId: 1, site: 'claude.ai', state: 'answering' },
      { tabId: 2, site: 'grok.com', state: 'idle' },
    ]);
  });

  it('asks a tab an earlier run left held back there what it sees, once the site is back on', async () => {
    const h = background({ recalled: [{ tabId: 4, site: 'claude.ai', state: 'idle', reason: 'site-paused' }] });
    await h.lines.started;
    h.deps.askWatcher.mockResolvedValue(answering);
    await h.lines.recipesChanged();
    await settle();
    expect(h.deps.askWatcher).toHaveBeenCalledWith(4);
    expect(h.shows()).toEqual([{ tabId: 4, impression: 'impression-1' }]);
  });

  it("asks after the settings at each half-minute check while a line is up in view, and never while its tab is out of view", async () => {
    const h = background();
    await lineUp(h, 1, claude);
    const asked = h.recipes.refreshIfStale.mock.calls.length;
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS);
    expect(h.recipes.refreshIfStale).toHaveBeenCalledTimes(asked + 1);
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS);
    expect(h.recipes.refreshIfStale).toHaveBeenCalledTimes(asked + 2);
    await h.lines.answerState(1, claude, { answering: true, visible: false });
    await vi.advanceTimersByTimeAsync(KILLSWITCH_EVERY_MS * 3);
    expect(h.recipes.refreshIfStale).toHaveBeenCalledTimes(asked + 2);
  });
});

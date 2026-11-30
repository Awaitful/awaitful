import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdSlateResponse, Creative } from '@awaitful/shared';
import { AdSource, KILLSWITCH_FRESH_MS, REQUEST_TIMEOUT_MS, SLATE_FRESH_MS, type Serving } from '../background/serving';

/**
 * Where the line's ad comes from: the slate for the browser's one ad format, and whether Awaitful has
 * stopped lines. Each is asked for only as a line is about to go up, and only once the last answer is
 * too old, so the server is scripted per test and the clock is one the test sets.
 */

/** The server a test build talks to (vitest.config.ts). */
const API = 'https://awaitful.test';
const SLATE_URL = `${API}/v1/ad?placement=browser-chat-line&platform=browser`;
const KILLSWITCH_URL = `${API}/v1/killswitch?platform=browser`;
const SLATE_ID = 'slate-browser-chat-line-3f2a9c1d';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A creative as the server sends one. A line outside 3 to 60 characters breaks the contract. */
const creative = (adId: string, fields: Partial<Creative> = {}): Creative => ({
  adId,
  campaignId: `campaign-${adId}`,
  line: `Ship faster with ${adId}`,
  ...fields,
});

/** A slate as /v1/ad serves one. */
const slate = (fields: Partial<AdSlateResponse> = {}): AdSlateResponse => ({
  slateId: SLATE_ID,
  rotation: [creative('ad-1')],
  rotateEverySeconds: 30,
  etag: '3f2a9c1d',
  killswitch: false,
  ...fields,
});

/** Nothing to show, and why: an empty rotation whose id is the reason (the server's routes/v1/ad.ts). */
const emptySlate = (reason: 'killed' | 'gated' | 'unlinked') =>
  slate({ slateId: reason, rotation: [], etag: reason, killswitch: reason === 'killed' });

type Answer = () => Response | Promise<Response>;

/** No answer at all, as for a browser that is offline. */
const offline: Answer = () => Promise.reject(new TypeError('Failed to fetch'));
/** A request that is never answered. */
const silent: Answer = () => new Promise<never>(() => {});

const authorization = (init: RequestInit | undefined) =>
  (init?.headers as Record<string, string> | undefined)?.['Authorization'];

/** The server: a slate to show and lines running unless the test says otherwise. It keeps every request made of it. */
function server() {
  const answers: { slate: Answer; killswitch: Answer } = {
    slate: () => json(slate()),
    killswitch: () => json({ killed: false }),
  };
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === SLATE_URL) return answers.slate();
    if (url === KILLSWITCH_URL) return answers.killswitch();
    return json({ error: 'not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const to = (url: string) => fetchMock.mock.calls.filter(([asked]) => asked === url);
  return {
    answers,
    fetchMock,
    asked: () => ({ slate: to(SLATE_URL).length, killswitch: to(KILLSWITCH_URL).length }),
    /** The token each request for the slate carried. */
    slateTokens: () => to(SLATE_URL).map(([, init]) => authorization(init)),
  };
}

/** An AdSource on a clock the test sets. */
function sourceOnClock() {
  const start = 1_761_220_800_000;
  let now = start;
  return {
    source: new AdSource(() => now),
    /** Sets the clock to this long after the start. */
    at: (ms: number) => void (now = start + ms),
    /** Moves the clock on by this long. */
    later: (ms: number) => void (now += ms),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AdSource.next', () => {
  it("asks for the browser's slate with its token, and whether lines are stopped without one", async () => {
    const { fetchMock } = server();
    await sourceOnClock().source.next('tok-abc');

    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([KILLSWITCH_URL, SLATE_URL].sort());
    for (const [url, init] of fetchMock.mock.calls) {
      // A stop has to reach a browser whatever its link, so that question carries no token.
      expect(authorization(init), url).toBe(url === SLATE_URL ? 'Bearer tok-abc' : undefined);
      // Reads only: no method but GET, and no body to carry anything.
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.body).toBeUndefined();
    }
  });

  it('hands out a served slate one creative at a time, each with the slate it came from', async () => {
    const { answers } = server();
    answers.slate = () => json(slate({ rotation: [creative('ad-1'), creative('ad-2')] }));
    const { source } = sourceOnClock();

    expect(await source.next('tok')).toEqual({ kind: 'ad', creative: creative('ad-1'), slateId: SLATE_ID });
    expect(await source.next('tok')).toEqual({ kind: 'ad', creative: creative('ad-2'), slateId: SLATE_ID });
  });

  it('says why a slate is empty: lines not out yet for this account, or this browser not linked', async () => {
    for (const reason of ['gated', 'unlinked'] as const) {
      server().answers.slate = () => json(emptySlate(reason));
      expect(await sourceOnClock().source.next('tok'), reason).toEqual({ kind: 'none', reason });
    }
  });

  it("has nothing to show for an empty rotation, or for the server's last resort, which is not an ad", async () => {
    const { answers } = server();
    answers.slate = () => json(slate({ rotation: [] }));
    expect(await sourceOnClock().source.next('tok')).toEqual({ kind: 'none', reason: 'no-ad' });

    // What the server sends when even its house message is missing (auction/slate-builder.ts).
    answers.slate = () => json(slate({ rotation: [creative('fallback', { campaignId: 'house', line: 'Powered by Awaitful' })] }));
    expect(await sourceOnClock().source.next('tok')).toEqual({ kind: 'none', reason: 'no-ad' });

    // The house message itself is a line like any other: the line says that it pays nothing.
    const house = creative('house-1', { campaignId: 'house', unpaid: true });
    answers.slate = () => json(slate({ rotation: [house] }));
    expect(await sourceOnClock().source.next('tok')).toEqual({ kind: 'ad', creative: house, slateId: SLATE_ID });
  });

  it('shows nothing once Awaitful has stopped lines, whether the slate or the killswitch says so', async () => {
    const { answers } = server();
    answers.slate = () => json(emptySlate('killed'));
    const bySlate = sourceOnClock().source;
    expect(await bySlate.next('tok')).toEqual({ kind: 'none', reason: 'killed' });
    expect(bySlate.isKilled).toBe(true);

    answers.slate = () => json(slate());
    answers.killswitch = () => json({ killed: true, reason: 'Paused while we look into something.' });
    const bySwitch = sourceOnClock().source;
    expect(await bySwitch.next('tok')).toEqual({ kind: 'none', reason: 'killed' });
    expect(bySwitch.isKilled).toBe(true);

    // A killswitch that does not answer leaves it to the slate, which the server empties while lines are stopped.
    answers.killswitch = offline;
    answers.slate = () => json(emptySlate('killed'));
    expect(await sourceOnClock().source.next('tok')).toEqual({ kind: 'none', reason: 'killed' });
    answers.slate = () => json(slate());
    expect(await sourceOnClock().source.next('tok')).toMatchObject({ kind: 'ad' });
  });

  it('reports a refused token as revoked, and drops the slate fetched with it', async () => {
    const { answers, asked } = server();
    const { source, later } = sourceOnClock();
    expect(await source.next('tok-old')).toMatchObject({ kind: 'ad' });

    later(SLATE_FRESH_MS);
    answers.slate = () => json({ error: 'unauthorized' }, 401);
    expect(await source.next('tok-old')).toEqual({ kind: 'none', reason: 'revoked' });

    // Nothing fetched under the refused token is shown again, even with the server out of reach.
    answers.slate = offline;
    expect(await source.next('tok-new')).toEqual({ kind: 'none', reason: 'unreachable' });
    expect(asked().slate).toBe(3);
  });

  it('has nothing to show before the server has answered, and keeps the slate it has when a refresh fails', async () => {
    const { answers, asked } = server();
    const { source, later } = sourceOnClock();
    answers.slate = offline;
    answers.killswitch = offline;
    expect(await source.next('tok')).toEqual({ kind: 'none', reason: 'unreachable' });

    answers.slate = () => json(slate());
    answers.killswitch = () => json({ killed: false });
    expect(await source.next('tok')).toEqual({ kind: 'ad', creative: creative('ad-1'), slateId: SLATE_ID });

    const failures: Array<[string, Answer]> = [
      ['no answer', offline],
      ['an error', () => json({ error: 'unavailable' }, 503)],
      // One line too long to draw, and the whole slate is refused.
      ['a slate the contract refuses', () => json(slate({ rotation: [creative('ad-2', { line: 'x'.repeat(61) })] }))],
    ];
    for (const [failure, answer] of failures) {
      later(SLATE_FRESH_MS);
      answers.slate = answer;
      expect(await source.next('tok'), failure).toEqual({ kind: 'ad', creative: creative('ad-1'), slateId: SLATE_ID });
    }
    // The slate it kept is still too old, so each line asked again.
    expect(asked().slate).toBe(2 + failures.length);
  });

  it('asks for the slate again only once it is a minute old, and the killswitch once its answer is half a minute old', async () => {
    const { asked } = server();
    const { source, at } = sourceOnClock();
    await source.next('tok');

    at(KILLSWITCH_FRESH_MS - 1);
    await source.next('tok');
    expect(asked()).toEqual({ slate: 1, killswitch: 1 });
    at(KILLSWITCH_FRESH_MS);
    await source.next('tok');
    expect(asked()).toEqual({ slate: 1, killswitch: 2 });

    at(SLATE_FRESH_MS - 1);
    await source.next('tok');
    expect(asked().slate).toBe(1);
    at(SLATE_FRESH_MS);
    await source.next('tok');
    expect(asked().slate).toBe(2);
  });

  it('forgets the slate when the link changes: the next line asks again with the new token, and never shows the old slate', async () => {
    const { answers, asked, slateTokens } = server();
    const { source } = sourceOnClock();
    await source.next('tok-old');

    source.forgetSlate();
    answers.slate = offline;
    expect(await source.next('tok-new')).toEqual({ kind: 'none', reason: 'unreachable' });

    answers.slate = () => json(slate({ slateId: 'slate-new', rotation: [creative('ad-new')] }));
    expect(await source.next('tok-new')).toEqual({ kind: 'ad', creative: creative('ad-new'), slateId: 'slate-new' });
    expect(slateTokens()).toEqual(['Bearer tok-old', 'Bearer tok-new', 'Bearer tok-new']);
    // Whether lines are stopped is the same for every account, so that answer still stands.
    expect(asked().killswitch).toBe(1);
  });

  it('does not count a slate that arrives after the link changed as fresh for the new link', async () => {
    const { answers, slateTokens } = server();
    const { source } = sourceOnClock();
    let arrive = () => {};
    answers.slate = () => new Promise<Response>(resolve => (arrive = () => resolve(json(slate()))));
    const asking = source.next('tok-old');

    // The background forgets the slate the moment the link changes, whatever is on its way.
    source.forgetSlate();
    arrive();
    expect((await asking).kind).toBe('none');

    answers.slate = () => json(slate({ slateId: 'slate-new', rotation: [creative('ad-new')] }));
    expect(await source.next('tok-new')).toEqual({ kind: 'ad', creative: creative('ad-new'), slateId: 'slate-new' });
    expect(slateTokens()).toEqual(['Bearer tok-old', 'Bearer tok-new']);
  });
});

describe('a slate and the token it was fetched with', () => {
  it("is never shown under another token, even one that was not said to have changed, nor counted as that token's", async () => {
    const { answers, asked, slateTokens } = server();
    const { source } = sourceOnClock();
    expect((await source.next('tok-a')).kind).toBe('ad');

    // Another token within the minute: its own slate is asked for, and without one nothing shows.
    answers.slate = offline;
    expect(await source.next('tok-b')).toEqual({ kind: 'none', reason: 'unreachable' });
    answers.slate = () => json(slate({ slateId: 'slate-b', rotation: [creative('ad-b')] }));
    expect(await source.next('tok-b')).toEqual({ kind: 'ad', creative: creative('ad-b'), slateId: 'slate-b' });
    // Back to the first: that slate is the second token's now, so it is asked for again.
    await source.next('tok-a');
    expect(slateTokens()).toEqual(['Bearer tok-a', 'Bearer tok-b', 'Bearer tok-b', 'Bearer tok-a']);
    expect(asked().slate).toBe(4);
  });
});

describe('AdSource.recall', () => {
  it('holds to what an earlier run of the background last heard about stopped lines, until it hears for itself', async () => {
    const { answers } = server();
    const { source } = sourceOnClock();
    source.recall(true, 'Paused while we fix something');
    expect([source.isKilled, source.killReason]).toEqual([true, 'Paused while we fix something']);

    // Nothing heard: still stopped, and a line about to go up has nothing to show.
    answers.slate = offline;
    answers.killswitch = offline;
    expect(await source.next('tok')).toEqual({ kind: 'none', reason: 'killed' });

    // The killswitch heard, even with no slate: lines are not stopped.
    answers.killswitch = () => json({ killed: false });
    expect(await source.next('tok')).toEqual({ kind: 'none', reason: 'unreachable' });
    expect([source.isKilled, source.killReason]).toEqual([false, undefined]);
    answers.slate = () => json(slate());
    expect((await source.next('tok')).kind).toBe('ad');
  });

  it('takes a slate that arrives as hearing for itself too', async () => {
    const { answers } = server();
    const { source } = sourceOnClock();
    source.recall(true, 'Paused');
    answers.killswitch = offline;
    expect((await source.next('tok')).kind).toBe('ad');
    expect(source.isKilled).toBe(false);
  });
});

describe('AdSource.killswitchStaleIn', () => {
  it('says how long what was last heard still holds: none before any answer, and none past half a minute', async () => {
    const { answers } = server();
    const { source, at } = sourceOnClock();
    expect(source.killswitchStaleIn()).toBe(0);

    await source.next('tok');
    expect(source.killswitchStaleIn()).toBe(KILLSWITCH_FRESH_MS);
    at(KILLSWITCH_FRESH_MS - 1_000);
    expect(source.killswitchStaleIn()).toBe(1_000);
    at(KILLSWITCH_FRESH_MS + 1_000);
    expect(source.killswitchStaleIn()).toBe(0);

    // A check with no answer leaves it stale; one with an answer makes it whole again.
    answers.killswitch = offline;
    await source.pollKillswitch();
    expect(source.killswitchStaleIn()).toBe(0);
    answers.killswitch = () => json({ killed: false });
    await source.pollKillswitch();
    expect(source.killswitchStaleIn()).toBe(KILLSWITCH_FRESH_MS);
  });
});

describe('AdSource.pollKillswitch', () => {
  it('asks each time and says whether lines are stopped, keeping the last answer when there is none', async () => {
    const { answers, asked } = server();
    const { source } = sourceOnClock();
    await source.next('tok');

    answers.killswitch = () => json({ killed: true });
    expect(await source.pollKillswitch()).toBe(true);
    // That answer is new, so a line about to go up takes it without asking again.
    expect(await source.next('tok')).toEqual({ kind: 'none', reason: 'killed' });
    expect(asked().killswitch).toBe(2);

    answers.killswitch = offline;
    expect(await source.pollKillswitch()).toBe(true);
    answers.killswitch = () => json({ killed: false });
    expect(await source.pollKillswitch()).toBe(false);
    expect(await source.next('tok')).toMatchObject({ kind: 'ad' });
  });
});

describe('a request that never answers', () => {
  it('is given up after ten seconds, leaving no slate, or the one already here', async () => {
    vi.useFakeTimers();
    const { answers } = server();
    const { source, later } = sourceOnClock();
    const results: Serving[] = [];
    answers.slate = silent;
    answers.killswitch = silent;

    void source.next('tok').then(serving => results.push(serving));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(results).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(results).toEqual([{ kind: 'none', reason: 'unreachable' }]);

    answers.slate = () => json(slate());
    answers.killswitch = () => json({ killed: false });
    await source.next('tok');
    // An answer in time leaves no wait behind.
    expect(vi.getTimerCount()).toBe(0);

    // With a slate in hand, the line goes up with it once the wait for a newer one is given up.
    later(SLATE_FRESH_MS);
    answers.slate = silent;
    answers.killswitch = silent;
    void source.next('tok').then(serving => results.push(serving));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(results.at(-1)).toEqual({ kind: 'ad', creative: creative('ad-1'), slateId: SLATE_ID });
  });
});

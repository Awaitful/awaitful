import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '@awaitful/shared';
import { API_BASE_URL } from '../lib/config';
import {
  LINK_TIMEOUT_MS,
  LinkFlow,
  openingStep,
  POLL_MS,
  type LinkStatus,
  type PendingLink,
} from '../lib/link';

/**
 * Linking, from the first request to a saved token, against a scripted server. Fake timers drive the
 * asking, so every wait in the flow is a step the test takes on purpose.
 */

type Answer = { status: number; body?: unknown };
type Reply = Answer | 'network-error' | Promise<Answer>;

const PENDING: Answer = { status: 200, body: { pending: true } };

/** A server that takes every start and answers each poll with the next scripted reply, then "pending". */
function server({ polls = [] as Reply[], start = { status: 204 } as Reply } = {}) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const reply = await (url.includes('/v1/auth/link/start') ? start : (polls.shift() ?? PENDING));
    if (reply === 'network-error') throw new TypeError('Failed to fetch');
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status });
  });
  vi.stubGlobal('fetch', fetchMock);
  const urls = () => fetchMock.mock.calls.map(([url]) => url);
  return {
    fetchMock,
    starts: () => urls().filter(u => u.includes('/link/start')).length,
    polls: () => urls().filter(u => u.includes('/link/poll')),
  };
}

function flow(saveToken: (token: string) => Promise<void> = async () => {}) {
  const statuses: LinkStatus[] = [];
  const opened: string[] = [];
  const saved: string[] = [];
  /** Every waiting link handed to `remember`, in order. */
  const remembered: PendingLink[] = [];
  /** Every code handed to `forget`, in order. */
  const forgotten: string[] = [];
  const link = new LinkFlow({
    onChange: status => statuses.push(status),
    saveToken: async token => {
      await saveToken(token);
      saved.push(token);
    },
    openPage: url => opened.push(url),
    remember: async pending => {
      remembered.push(pending);
    },
    forget: async code => {
      forgotten.push(code);
    },
  });
  return { link, statuses, opened, saved, remembered, forgotten, last: () => statuses.at(-1) };
}

const codeOf = (url: string) => new URL(url).searchParams.get('state');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('starting a link', () => {
  it('sends a fresh random code and nothing else, then opens the approval page for a browser', async () => {
    const { fetchMock } = server();
    const { link, statuses, opened } = flow();

    await link.start();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${API_BASE_URL}/v1/auth/link/start`);
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['state']);
    expect(body['state']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // No account exists yet, so there is no token to send.
    expect((init?.headers as Record<string, string>)['Authorization']).toBeUndefined();

    const linkUrl = `${API_BASE_URL}/link?state=${String(body['state'])}&client=browser`;
    expect(statuses).toEqual([{ step: 'starting' }, { step: 'waiting', linkUrl }]);
    expect(opened).toEqual([linkUrl]);
  });

  it('uses a new code every time', async () => {
    server();
    const { link, opened } = flow();
    await link.start();
    await link.start();
    expect(codeOf(opened[0]!)).not.toBe(codeOf(opened[1]!));
  });

  it('remembers the waiting link, so a reload, a restart or another page can carry on with it', async () => {
    server();
    const { link, remembered, opened } = flow();
    await link.start();
    expect(remembered).toEqual([
      { code: codeOf(opened[0]!), deadline: Date.now() + LINK_TIMEOUT_MS, linkUrl: opened[0] },
    ]);
  });

  it('tells "no answer" from "the server answered with an error", and opens nothing either way', async () => {
    for (const [start, reason] of [
      ['network-error', 'unreachable'],
      [{ status: 500 }, 'server'],
      [{ status: 503 }, 'server'],
    ] as const) {
      const { fetchMock } = server({ start });
      const { link, last, opened } = flow();

      await link.start();
      await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS);

      expect(last()).toEqual({ step: 'failed', reason });
      expect(opened).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});

describe('waiting for approval', () => {
  it('asks every two seconds with the same code, then saves the token and forgets the wait', async () => {
    const { polls } = server({ polls: [PENDING, { status: 200, body: { token: 'tok-1' } }] });
    const { link, last, saved, opened, forgotten } = flow();
    await link.start();

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(polls()).toHaveLength(1);
    expect(last()?.step).toBe('waiting');

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(saved).toEqual(['tok-1']);
    expect(last()).toEqual({ step: 'linked' });
    expect(forgotten).toEqual([codeOf(opened[0]!)]);
    for (const url of polls()) {
      expect(url).toBe(`${API_BASE_URL}/v1/auth/link/poll?state=${codeOf(opened[0]!)}`);
    }

    // Linked: nothing more to ask.
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(polls()).toHaveLength(2);
  });

  it('keeps asking through a network hiccup or a server error', async () => {
    server({ polls: ['network-error', { status: 503 }, { status: 200, body: { token: 'tok-2' } }] });
    const { link, last } = flow();
    await link.start();
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(last()).toEqual({ step: 'linked' });
  });

  it('waits as long as the server keeps the code, so a late approval still links', () => {
    expect(LINK_TIMEOUT_MS).toBe(DEFAULTS.deviceLinkTtlSeconds * 1_000);
  });

  it('collects an approval made at minute nine', async () => {
    const approvedAt = 9 * 60_000;
    const polls: Reply[] = Array.from({ length: approvedAt / POLL_MS }, () => PENDING);
    polls.push({ status: 200, body: { token: 'tok-late' } });
    server({ polls });
    const { link, last, saved } = flow();
    await link.start();
    await vi.advanceTimersByTimeAsync(approvedAt + POLL_MS);
    expect(saved).toEqual(['tok-late']);
    expect(last()).toEqual({ step: 'linked' });
  });

  it('checks once more after the deadline before saying it expired, then stops asking and forgets the wait', async () => {
    const { polls } = server();
    const { link, last, forgotten, opened } = flow();
    await link.start();

    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS - POLL_MS);
    expect(last()?.step).toBe('waiting');
    const before = polls().length;
    await vi.advanceTimersByTimeAsync(2 * POLL_MS);
    expect(last()).toEqual({ step: 'expired' });
    // The tick at the deadline still asked: an approval just before it would have been collected.
    expect(polls().length).toBeGreaterThan(before);
    expect(forgotten).toEqual([codeOf(opened[0]!)]);

    const asked = polls().length;
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(polls()).toHaveLength(asked);
  });

  it('collects an approval answered by that last check', async () => {
    const polls: Reply[] = Array.from({ length: LINK_TIMEOUT_MS / POLL_MS - 1 }, () => PENDING);
    polls.push({ status: 200, body: { token: 'tok-at-the-wire' } });
    server({ polls });
    const { link, last, saved } = flow();
    await link.start();
    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS + 2 * POLL_MS);
    expect(saved).toEqual(['tok-at-the-wire']);
    expect(last()).toEqual({ step: 'linked' });
  });

  it('says so when the approved link cannot be stored, rather than claiming it worked', async () => {
    server({ polls: [{ status: 200, body: { token: 'tok-3' } }] });
    const { link, last } = flow(async () => {
      throw new Error('QUOTA_BYTES quota exceeded');
    });
    await link.start();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(last()).toEqual({ step: 'failed', reason: 'not-saved' });
  });

  it('asks at once when asked to, and never twice at the same time', async () => {
    const { polls } = server();
    const { link } = flow();
    await link.start();

    link.askNow();
    link.askNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls()).toHaveLength(1);

    // And the regular asking carries on from there, one question per tick.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(polls()).toHaveLength(2);
  });

  it('asking now before anything started does nothing', async () => {
    const { fetchMock } = server();
    flow().link.askNow();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stop ends the asking and forgets the waiting link, and says whether one was waiting', async () => {
    const { polls } = server();
    const { link, forgotten, opened } = flow();
    expect(link.stop()).toBe(false);
    await link.start();
    expect(link.stop()).toBe(true);
    expect(link.stop()).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(polls()).toHaveLength(0);
    expect(forgotten).toEqual([codeOf(opened[0]!)]);
  });
});

describe('carrying on with a link that was already waiting', () => {
  const CODE = '11111111-2222-4333-8444-555555555555';
  const waiting = (deadlineFromNow: number): PendingLink => ({
    code: CODE,
    deadline: Date.now() + deadlineFromNow,
    linkUrl: `${API_BASE_URL}/link?state=${CODE}&client=browser`,
  });

  it('inside its deadline: asks about the same code at once, and starts nothing', async () => {
    const pending = waiting(5 * 60_000);
    const { polls, starts } = server({ polls: [{ status: 200, body: { token: 'tok-resumed' } }] });
    const { link, statuses, opened, saved } = flow();

    await link.resume(pending, { reopen: false, whenGone: 'idle' });
    await vi.advanceTimersByTimeAsync(0);

    expect(statuses[0]).toEqual({ step: 'waiting', linkUrl: pending.linkUrl });
    expect(codeOf(polls()[0]!)).toBe(CODE);
    expect(starts()).toBe(0);
    expect(opened).toEqual([]);
    expect(saved).toEqual(['tok-resumed']);
  });

  it('opens the same approval page again when the person asked to link, since their tab may be gone', async () => {
    const pending = waiting(5 * 60_000);
    const { starts, polls } = server();
    const { link, opened } = flow();
    await link.resume(pending, { reopen: true, whenGone: 'start' });
    expect(opened).toEqual([pending.linkUrl]);
    expect(starts()).toBe(0);
    // And goes on asking.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(polls()).toHaveLength(2);
  });

  /** The server hands a code out once: its page, opened again, would only say it was already used. */
  it('collects an approval that already landed without opening the approval page again', async () => {
    const pending = waiting(5 * 60_000);
    server({ polls: [{ status: 200, body: { token: 'tok-already' } }] });
    const { link, opened, saved, last } = flow();
    await link.resume(pending, { reopen: true, whenGone: 'start' });
    expect(opened).toEqual([]);
    expect(saved).toEqual(['tok-already']);
    expect(last()).toEqual({ step: 'linked' });
  });

  it('keeps to the original deadline', async () => {
    const pending = waiting(5 * 60_000);
    server();
    const { link, last } = flow();
    await link.resume(pending, { reopen: false, whenGone: 'idle' });
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 2 * POLL_MS);
    expect(last()).toEqual({ step: 'expired' });
  });

  it('past its deadline: still collects an approval made just before the code ran out', async () => {
    server({ polls: [{ status: 200, body: { token: 'tok-just-in-time' } }] });
    const { link, last, saved } = flow();
    await link.resume(waiting(-3 * 60_000), { reopen: true, whenGone: 'start' });
    expect(saved).toEqual(['tok-just-in-time']);
    expect(last()).toEqual({ step: 'linked' });
  });

  it('past its deadline, with nothing to collect: starts afresh when asked to link, and never says "expired"', async () => {
    const { starts } = server();
    const { link, statuses, opened, forgotten } = flow();
    await link.resume(waiting(-30 * 60_000), { reopen: true, whenGone: 'start' });

    expect(forgotten[0]).toBe(CODE);
    expect(starts()).toBe(1);
    expect(opened).toHaveLength(1);
    expect(codeOf(opened[0]!)).not.toBe(CODE);
    expect(statuses.at(-1)?.step).toBe('waiting');
    expect(statuses.some(s => s.step === 'expired')).toBe(false);
  });

  it('past its deadline, with nothing to collect, on a plain reload: waits for a click', async () => {
    const { starts } = server();
    const { link, statuses, opened } = flow();
    await link.resume(waiting(-30 * 60_000), { reopen: false, whenGone: 'idle' });
    expect(statuses.at(-1)).toEqual({ step: 'idle' });
    expect(starts()).toBe(0);
    expect(opened).toEqual([]);
  });
});

describe('starting over', () => {
  it('drops a question that was still out, so only one round of asking carries on', async () => {
    let answerFirst!: (reply: Answer) => void;
    const first = new Promise<Answer>(resolve => (answerFirst = resolve));
    const { polls } = server({ polls: [first] });
    const { link, opened, last } = flow();

    await link.start();
    await vi.advanceTimersByTimeAsync(POLL_MS); // the first question goes out and hangs
    await link.start(); // "Start over" while it is still out
    answerFirst(PENDING);
    await vi.advanceTimersByTimeAsync(0);

    // Exactly one question per tick from here on, all for the new code.
    const before = polls().length;
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    const fresh = polls().slice(before);
    expect(fresh).toHaveLength(3);
    expect(fresh.every(url => codeOf(url) === codeOf(opened[1]!))).toBe(true);
    expect(last()?.step).toBe('waiting');
  });

  it('ignores a token for the old code that arrives after starting over', async () => {
    let answerFirst!: (reply: Answer) => void;
    const first = new Promise<Answer>(resolve => (answerFirst = resolve));
    server({ polls: [first] });
    const { link, saved, last } = flow();

    await link.start();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await link.start();
    answerFirst({ status: 200, body: { token: 'tok-old' } });
    await vi.advanceTimersByTimeAsync(0);

    expect(saved).toEqual([]);
    expect(last()?.step).toBe('waiting');
  });

  it('a start that fails after a newer one began leaves the newer one alone', async () => {
    let failFirst!: () => void;
    const firstStart = new Promise<Answer>(resolve => (failFirst = () => resolve({ status: 500 })));
    const { fetchMock } = server({ start: firstStart });
    const { link, statuses } = flow();

    const older = link.start();
    // The newer start gets a server that answers.
    fetchMock.mockImplementation(async (url: string) =>
      new Response(url.includes('/link/start') ? null : JSON.stringify(PENDING.body), {
        status: url.includes('/link/start') ? 204 : 200,
      }),
    );
    await link.start();
    failFirst();
    await older;

    expect(statuses.at(-1)?.step).toBe('waiting');
    expect(statuses.some(s => s.step === 'failed')).toBe(false);
  });
});

describe('openingStep', () => {
  const pending: PendingLink = { code: 'c', deadline: Date.now() + 60_000, linkUrl: 'u' };
  const base = { linked: false, pending: null, wantsLink: false, configured: true };

  it('a linked browser just says so', () => {
    expect(openingStep({ ...base, linked: true, pending, wantsLink: true })).toEqual({ kind: 'linked' });
  });

  it('asked to link, carries on with a waiting link (reopening its page), and starts afresh if it is over', () => {
    expect(openingStep({ ...base, pending, wantsLink: true })).toEqual({
      kind: 'resume',
      pending,
      options: { reopen: true, whenGone: 'start' },
    });
  });

  it('on a plain reload, carries on with a waiting link quietly, and waits for a click if it is over', () => {
    expect(openingStep({ ...base, pending })).toEqual({
      kind: 'resume',
      pending,
      options: { reopen: false, whenGone: 'idle' },
    });
  });

  it('starts only when opened to link, and only with a server to link to', () => {
    expect(openingStep({ ...base, wantsLink: true })).toEqual({ kind: 'start' });
    expect(openingStep({ ...base, wantsLink: true, configured: false })).toEqual({ kind: 'idle' });
    expect(openingStep(base)).toEqual({ kind: 'idle' });
  });
});

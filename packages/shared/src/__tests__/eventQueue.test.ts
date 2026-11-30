import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventQueue, type EventStore } from '../client/eventQueue.js';
import { HttpError } from '../client/http.js';
import { DEFAULTS } from '../constants.js';
import type { AdEvent, EventBatch } from '../types.js';

const makeEvent = (eventId: string, type: AdEvent['type'] = 'view_tick'): AdEvent => ({
  eventId,
  type,
  adId: 'ad-1',
  slateId: 'slate-1',
  placement: 'status-bar',
  occurredAtClientMs: Date.now(),
});

const makeQueue = () => new EventQueue('https://api.test', () => 'device-1', () => 'tok-1');

/**
 * A stand-in for POST /v1/events that records the event ids of every batch it is sent, and answers
 * each with the status `statusFor` picks for it.
 */
function mockServer(statusFor: (eventIds: string[]) => number = () => 200) {
  const posts: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const ids = (JSON.parse(String(init?.body)) as EventBatch).events.map(e => e.eventId);
    posts.push(ids);
    const status = statusFor(ids);
    return { ok: status < 400, status, json: async () => ({}) };
  }));
  return posts;
}

afterEach(() => vi.unstubAllGlobals());

describe('EventQueue', () => {
  it('enqueues events and tracks pending count', () => {
    const q = makeQueue();
    q.enqueue(makeEvent('evt-1'));
    q.enqueue(makeEvent('evt-2'));
    expect(q.pendingCount).toBe(2);
    q.dispose();
  });

  it('silently ignores duplicate eventIds', () => {
    const q = makeQueue();
    q.enqueue(makeEvent('evt-1'));
    q.enqueue(makeEvent('evt-1')); // duplicate
    expect(q.pendingCount).toBe(1);
    q.dispose();
  });

  it('treats events with different ids as distinct', () => {
    const q = makeQueue();
    q.enqueue(makeEvent('evt-1', 'impression_rendered'));
    q.enqueue(makeEvent('evt-2', 'view_threshold_met'));
    expect(q.pendingCount).toBe(2);
    q.dispose();
  });

  it('says nothing went out when there was nothing to send', async () => {
    const posts = mockServer();
    await expect(makeQueue().flush()).resolves.toBe(false);
    expect(posts).toHaveLength(0);
  });
});

/**
 * The server refuses a batch over its limit. A queue that sends its whole backlog in one POST stops
 * draining for good once the backlog passes it: every retry is the same oversized batch, refused.
 */
describe('EventQueue sends a long backlog in batches the server accepts', () => {
  it('sends at most a full batch per flush, oldest first, and the rest on the next', async () => {
    const posts = mockServer();
    const q = makeQueue();
    const total = DEFAULTS.maxEventsPerBatch * 2 + 50;
    for (let i = 0; i < total; i++) q.enqueue(makeEvent(`e${i}`));

    await q.flush();
    expect(posts[0]).toHaveLength(DEFAULTS.maxEventsPerBatch);
    expect(posts[0]![0]).toBe('e0');
    expect(q.pendingCount).toBe(total - DEFAULTS.maxEventsPerBatch);

    await q.flush();
    await q.flush();
    expect(posts.map(p => p.length)).toEqual([DEFAULTS.maxEventsPerBatch, DEFAULTS.maxEventsPerBatch, 50]);
    expect(q.pendingCount).toBe(0);
  });

  it('keeps events queued while a POST was in flight', async () => {
    let answer!: () => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => {
      answer = () => resolve({ ok: true, status: 200, json: async () => ({}) });
    })));
    const q = makeQueue();
    q.enqueue(makeEvent('sent'));

    const flushing = q.flush();
    q.enqueue(makeEvent('queued-during-the-post'));
    answer();
    await flushing;

    expect(q.pendingCount).toBe(1);
  });
});

/**
 * The server checks each event on its own and drops the ones it cannot accept, so a refused request is
 * never about one event. The queue keeps everything and tries again: an event leaves it only when the
 * server has taken the batch it was in.
 */
describe('EventQueue never drops an event on its own', () => {
  it.each([
    ['a malformed request', 400],
    ['a revoked token', 401],
    ['a body too large', 413],
    ['an unprocessable request', 422],
    ['a rate limit', 429],
    ['a server error', 503],
  ])('keeps the whole batch on %s, in one request', async (_, status) => {
    const posts = mockServer(() => status);
    const q = makeQueue();
    for (const id of ['a', 'b', 'c']) q.enqueue(makeEvent(id));

    await expect(q.flush()).rejects.toSatisfy((err: unknown) => err instanceof HttpError && err.status === status);
    expect(posts).toEqual([['a', 'b', 'c']]);
    expect(q.pendingCount).toBe(3);
  });

  /**
   * A lone event is the one most worth keeping - the last view of a session, or a click - and the one a
   * "the server has taken things before, so this one must be bad" rule would drop. However long the
   * server refuses it, it stays until the server takes it.
   */
  it.each([400, 413, 422])('keeps a lone event refused with %s after earlier deliveries, flush after flush', async (status) => {
    let refusing = false;
    const posts = mockServer(() => (refusing ? status : 202));
    const q = makeQueue();
    q.enqueue(makeEvent('earlier'));
    await expect(q.flush()).resolves.toBe(true); // the server has taken events from this client

    refusing = true;
    q.enqueue(makeEvent('last-view', 'view_threshold_met'));
    for (let flush = 0; flush < 20; flush++) {
      await expect(q.flush()).rejects.toThrow(HttpError);
      expect(q.pendingCount).toBe(1);
    }

    refusing = false;
    await expect(q.flush()).resolves.toBe(true);
    expect(posts.at(-1)).toEqual(['last-view']);
    expect(q.pendingCount).toBe(0);
  });

  it('keeps the whole batch when the network fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const q = makeQueue();
    q.enqueue(makeEvent('a'));

    await expect(q.flush()).rejects.toThrow('fetch failed');
    expect(q.pendingCount).toBe(1);
  });

  /**
   * A deploy that broke the events route refuses everything, from clients that have delivered events
   * all day. Nothing they send meanwhile is the events' fault, so nothing may be lost - and the queue
   * asks once a flush, as it always has, rather than piling more requests onto a failing server.
   */
  it('loses nothing while the server refuses everything, and delivers it all once it recovers', async () => {
    let refusing = false;
    const posts = mockServer(() => (refusing ? 400 : 202));
    const q = makeQueue();
    q.enqueue(makeEvent('earlier'));
    await expect(q.flush()).resolves.toBe(true); // this client has delivered before

    refusing = true;
    const total = DEFAULTS.maxEventsPerBatch + 50;
    for (let i = 0; i < total; i++) q.enqueue(makeEvent(`e${i}`));
    for (let flush = 0; flush < 3; flush++) await expect(q.flush()).rejects.toThrow(HttpError);
    expect(posts).toHaveLength(1 + 3);
    expect(q.pendingCount).toBe(total);

    refusing = false;
    const recovered = posts.length;
    await q.flush();
    await q.flush();
    expect(q.pendingCount).toBe(0);
    expect(new Set(posts.slice(recovered).flat()).size).toBe(total);
  });
});

/** A store that keeps what it is given, as a browser's storage would across a restart. */
function memoryStore(failSaves = 0) {
  let kept: AdEvent[] = [];
  let failures = failSaves;
  const store: EventStore = {
    load: async () => kept,
    save: async events => {
      if (failures > 0) {
        failures--;
        throw new Error('QUOTA_BYTES quota exceeded');
      }
      kept = events;
    },
  };
  return { store, kept: () => kept.map(e => e.eventId) };
}

const queueWith = (store: EventStore) => new EventQueue('https://api.test', () => 'device-1', () => 'tok-1', store);

describe('EventQueue with a store, for a client the browser stops and starts', () => {
  it('keeps what it holds in its store, and takes it back after a restart, oldest first', async () => {
    const { store } = memoryStore();
    const before = queueWith(store);
    before.enqueue(makeEvent('evt-1'));
    before.enqueue(makeEvent('evt-2'));
    await before.saved();

    // The background stops; a new one starts, queues something, then takes back what was left.
    const after = queueWith(store);
    after.enqueue(makeEvent('evt-3'));
    await after.restore();
    await after.restore(); // Twice changes nothing.

    const posts = mockServer();
    await after.flush();
    expect(posts).toEqual([['evt-1', 'evt-2', 'evt-3']]);
  });

  it('saves the queue after a send takes events out, and keeps them when a send fails', async () => {
    const { store, kept } = memoryStore();
    const q = queueWith(store);
    q.enqueue(makeEvent('evt-1'));
    mockServer(() => 503);
    await expect(q.flush()).rejects.toThrow();
    await q.saved();
    expect(kept()).toEqual(['evt-1']);

    mockServer();
    await q.flush();
    await q.saved();
    expect(kept()).toEqual([]);
  });

  it('changes every event still waiting, an earlier run\'s included, in the store too, and sends them as changed', async () => {
    const { store } = memoryStore();
    const hinted = (eventId: string): AdEvent => ({ ...makeEvent(eventId), hints: { browser: 'chrome', os: 'linux' } });
    const before = queueWith(store);
    before.enqueue(hinted('evt-1'));
    await before.saved();

    const after = queueWith(store);
    after.enqueue(hinted('evt-2'));
    await after.rewrite(({ hints: _hints, ...event }) => event);
    await after.saved();
    expect((await store.load()).map(event => 'hints' in event)).toEqual([false, false]);

    let sent: AdEvent[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      sent = (JSON.parse(String(init?.body)) as EventBatch).events;
      return { ok: true, status: 200, json: async () => ({}) };
    }));
    await after.flush();
    expect(sent.map(event => [event.eventId, 'hints' in event])).toEqual([['evt-1', false], ['evt-2', false]]);
  });

  it('forgets everything when cleared, in the store too', async () => {
    const { store, kept } = memoryStore();
    const q = queueWith(store);
    q.enqueue(makeEvent('evt-1'));
    q.clear();
    await q.saved();
    expect(q.pendingCount).toBe(0);
    expect(kept()).toEqual([]);
  });

  it('forgets an earlier run\'s events too when cleared while they are still loading', async () => {
    const { store, kept } = memoryStore();
    const before = queueWith(store);
    before.enqueue(makeEvent('evt-1'));
    await before.saved();

    const after = queueWith(store);
    after.clear(); // The link changed before the earlier events were back.
    await after.restore();
    await after.saved();
    expect(after.pendingCount).toBe(0);
    expect(kept()).toEqual([]);
  });

  it('loses nothing still queued when a save fails: the next save holds it all', async () => {
    const { store, kept } = memoryStore(1);
    const q = queueWith(store);
    q.enqueue(makeEvent('evt-1'));
    await q.saved();
    expect(kept()).toEqual([]);
    q.enqueue(makeEvent('evt-2'));
    await q.saved();
    expect(kept()).toEqual(['evt-1', 'evt-2']);
  });

  it('needs no store: without one it keeps events in memory, as before', async () => {
    const q = makeQueue();
    q.enqueue(makeEvent('evt-1'));
    await q.restore();
    await q.saved();
    expect(q.pendingCount).toBe(1);
  });
});

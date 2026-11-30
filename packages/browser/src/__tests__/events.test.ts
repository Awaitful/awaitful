import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { AdEvent, EventBatch } from '@awaitful/shared';
import type { EventStore } from '@awaitful/shared/client';
import { Events, FLUSH_ALARM, FLUSH_EVERY_MS } from '../background/events';

/**
 * The events a line earns, on their way to the server: kept in the extension's storage until the server
 * has them, sent a hundred at a time and one send at a time, on a timer while the background is awake
 * and an alarm for when it is not. The storage is an in-memory stand-in, and fake timers drive the sending.
 */

const EVENTS_URL = 'https://awaitful.test/v1/events';

/** An event as the background builds one (lines.ts); `n` tells it from the others. */
function event(n: number): AdEvent {
  return {
    eventId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    type: 'view_tick',
    adId: 'ad-1',
    slateId: 'slate-browser-chat-line-3f2a9c1d',
    placement: 'browser-chat-line',
    platform: 'browser',
    occurredAtClientMs: 1_761_220_800_000 + n,
    visibleMs: 1_000,
    agent: 'claude-chat',
    site: 'claude.ai',
  };
}

/** Events `from` to `to`, oldest first. */
const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => event(from + i));

/** The server's word that it has a batch (CONTRACT.md). */
const taken = (batch: EventBatch) =>
  new Response(JSON.stringify({ received: batch.events.length, accepted: batch.events.length, duplicates: 0 }), { status: 202 });

type Answer = (batch: EventBatch) => Response | Promise<Response>;

/** /v1/events, taking every batch unless the test says otherwise. It keeps each request, and the most that were open at once. */
function server() {
  const requests: Array<{ url: string; method: string | undefined; authorization: string | undefined; batch: EventBatch }> = [];
  const open = { now: 0, most: 0 };
  let answer: Answer = taken;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const batch = JSON.parse(String(init?.body)) as EventBatch;
      const headers = init?.headers as Record<string, string> | undefined;
      requests.push({ url, method: init?.method, authorization: headers?.['Authorization'], batch });
      open.most = Math.max(open.most, ++open.now);
      try {
        return await answer(batch);
      } finally {
        open.now--;
      }
    }),
  );
  return {
    requests,
    open,
    answerWith: (next: Answer) => {
      answer = next;
    },
  };
}

/** The events queue as the background holds it: its storage, with what an earlier run left, and this browser's id and token. */
function queueWith(earlier: AdEvent[] = []) {
  const stored = { events: earlier };
  const store: EventStore = {
    load: async () => stored.events,
    save: async events => {
      stored.events = events;
    },
  };
  const held: { deviceId: string | undefined; token: string | undefined } = { deviceId: 'device-1', token: 'tok-1' };
  const events = new Events(
    () => held.deviceId,
    () => held.token,
    store,
  );
  return { events, held, stored };
}

/** The alarms the browser holds. */
const alarms = async () => (await fakeBrowser.alarms.getAll()).map(({ name, periodInMinutes }) => ({ name, periodInMinutes }));
const FLUSH_ALARM_SET = [{ name: FLUSH_ALARM, periodInMinutes: 1 }];

/** Lets whatever is under way finish: a request answered, the storage written. */
const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  fakeBrowser.reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Events', () => {
  it('sends a queued event within five seconds, with an alarm set meanwhile to wake a stopped background', async () => {
    const { requests } = server();
    const { events } = queueWith();

    events.add(event(1));
    expect(events.pending).toBe(1);
    expect(await alarms()).toEqual(FLUSH_ALARM_SET);
    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS - 1);
    expect(requests).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toEqual([
      { url: EVENTS_URL, method: 'POST', authorization: 'Bearer tok-1', batch: { deviceId: 'device-1', events: [event(1)] } },
    ]);
    expect(events.pending).toBe(0);
    expect(events.lastSend).toEqual({ at: Date.now(), result: 'sent' });
    // Nothing waits, so nothing is left to wake the background or send again.
    expect(await alarms()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends a backlog a hundred at a time, oldest first, until none is left', async () => {
    const { requests } = server();
    const { events, stored } = queueWith();
    for (const queued of numbered(1, 150)) events.add(queued);

    await events.send();
    await settled();

    expect(requests.map(({ batch }) => batch)).toEqual([
      { deviceId: 'device-1', events: numbered(1, 100) },
      { deviceId: 'device-1', events: numbered(101, 150) },
    ]);
    expect(events.lastSend).toEqual({ at: Date.now(), result: 'sent' });
    expect(events.pending).toBe(0);
    expect(stored.events).toEqual([]);
    expect(await alarms()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps what the server has not taken when a send fails, says how it failed, and tries again', async () => {
    const { requests, answerWith } = server();
    const { events, stored } = queueWith();
    for (const queued of numbered(1, 150)) events.add(queued);

    // The first batch is taken, then the connection drops.
    answerWith(batch => (requests.length === 1 ? taken(batch) : Promise.reject(new TypeError('Failed to fetch'))));
    await events.send();
    await settled();
    expect(events.pending).toBe(50);
    expect(stored.events).toEqual(numbered(101, 150));
    expect(events.lastSend).toEqual({ at: Date.now(), result: 'unreachable' });
    expect(await alarms()).toEqual(FLUSH_ALARM_SET);
    expect(vi.getTimerCount()).toBe(1);

    // A refusal is the request's or the server's, never a reason to drop what it carried.
    answerWith(() => new Response(JSON.stringify({ error: 'bad request' }), { status: 400 }));
    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS);
    expect(events.pending).toBe(50);
    expect(events.lastSend).toEqual({ at: Date.now(), result: 'server-error', status: 400 });
    expect(await alarms()).toEqual(FLUSH_ALARM_SET);

    answerWith(taken);
    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS);
    expect(requests.at(-1)?.batch.events).toEqual(numbered(101, 150));
    expect(events.pending).toBe(0);
    expect(events.lastSend).toEqual({ at: Date.now(), result: 'sent' });
    expect(await alarms()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps how the last send went through a stop of the background, for Diagnostics', async () => {
    const { answerWith } = server();
    answerWith(taken);
    const first = queueWith();
    first.events.add(numbered(1, 1)[0]!);
    await first.events.send();
    await settled();
    const last = first.events.lastSend;
    expect(last?.result).toBe('sent');

    // The browser stops the background; the next run says how that send went.
    const next = queueWith();
    await settled();
    expect(next.events.lastSend).toEqual(last);
  });

  it('sends one batch at a time, however often it is asked', async () => {
    const { requests, open, answerWith } = server();
    const { events } = queueWith();
    for (const queued of numbered(1, 150)) events.add(queued);
    const answers: Array<() => void> = [];
    answerWith(batch => new Promise<Response>(resolve => answers.push(() => resolve(taken(batch)))));

    const sends = [events.send(), events.send()];
    // The timer asks as well while the first batch is out.
    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS * 2);
    expect(requests).toHaveLength(1);

    answers.shift()?.();
    await settled();
    expect(requests).toHaveLength(2);
    answers.shift()?.();
    await Promise.all(sends);

    expect(open.most).toBe(1);
    expect(requests.map(({ batch }) => batch.events)).toEqual([numbered(1, 100), numbered(101, 150)]);
    expect(events.pending).toBe(0);
  });

  it('sends what an earlier run of the background left, ahead of anything queued since', async () => {
    const { requests } = server();
    const { events, stored } = queueWith([event(1), event(2)]);
    // Queued while the earlier run's events are still being read back, and saved without writing over them.
    events.add(event(3));
    await settled();
    expect(stored.events).toEqual([event(1), event(2), event(3)]);

    await events.send();
    await settled();
    expect(requests.map(({ batch }) => batch.events)).toEqual([[event(1), event(2), event(3)]]);
    expect(stored.events).toEqual([]);
  });

  it("waits in the extension's local storage, so the next run of the background sends what this one could not", async () => {
    const { requests } = server();
    const stopped = new Events(
      () => undefined,
      () => 'tok-1',
    );
    stopped.add(event(1));
    await settled();
    // Local rather than session storage: it outlasts a restart of the browser itself.
    expect(await fakeBrowser.storage.local.get('pendingEvents')).toEqual({ pendingEvents: [event(1)] });

    const next = new Events(
      () => 'device-1',
      () => 'tok-1',
    );
    await next.send();
    expect(requests.map(({ batch }) => batch.events)).toEqual([[event(1)]]);
  });

  it('forgets everything queued when the link changes, in storage too, and sends none of it', async () => {
    const { requests } = server();
    const { events, stored } = queueWith([event(1)]);
    events.add(event(2));
    await settled();

    events.clear();
    await settled();
    expect(events.pending).toBe(0);
    expect(stored.events).toEqual([]);

    await events.send();
    expect(requests).toEqual([]);
    expect(await alarms()).toEqual([]);
  });

  it("sends each batch with this browser's id and the token held as it goes, not when its events were queued", async () => {
    const { requests } = server();
    const { events, held } = queueWith();
    events.add(event(1));
    held.token = 'tok-2';

    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS);
    expect(requests.map(({ authorization, batch }) => [authorization, batch.deviceId])).toEqual([['Bearer tok-2', 'device-1']]);
  });

  it('sends nothing until this browser has its id, keeping the events and the alarm meanwhile', async () => {
    const { requests } = server();
    const { events, held } = queueWith();
    held.deviceId = undefined;
    events.add(event(1));

    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS * 3);
    expect(requests).toEqual([]);
    expect(events.pending).toBe(1);
    expect(events.lastSend).toBeUndefined();
    expect(await alarms()).toEqual(FLUSH_ALARM_SET);

    held.deviceId = 'device-1';
    await vi.advanceTimersByTimeAsync(FLUSH_EVERY_MS);
    expect(requests.map(({ batch }) => batch)).toEqual([{ deviceId: 'device-1', events: [event(1)] }]);
  });

  it('clears the alarm an earlier run of the background left, once nothing waits', async () => {
    const { requests } = server();
    await fakeBrowser.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
    const { events } = queueWith();

    await events.send();
    expect(requests).toEqual([]);
    expect(await alarms()).toEqual([]);
  });
});

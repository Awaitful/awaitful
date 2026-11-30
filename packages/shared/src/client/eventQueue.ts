import type { AdEvent, EventBatch } from '../types.js';
import { DEFAULTS } from '../constants.js';
import { postJson, HttpError } from './http.js';

/**
 * Where queued events wait between sends. Without one they wait in memory, which is enough for a
 * client that runs for as long as it is open. A browser extension's background is stopped and started
 * again by the browser at will, so it keeps them in its own storage instead.
 */
export interface EventStore {
  load(): Promise<AdEvent[]>;
  save(events: AdEvent[]): Promise<void>;
}

/**
 * Buffers billing events and posts them in batches.
 *
 * Delivery is at-least-once: an event leaves the queue only once the server has acknowledged the
 * batch it was in, and the server de-duplicates on `eventId`. Losing an impression a developer earned
 * is worse than sending it twice.
 *
 * Whatever goes wrong, the queue keeps the events and tries again on the next flush; it never decides
 * on its own that an event is bad. The server checks each event separately and drops (and logs) the
 * ones it cannot accept, so a refused request is about the request or the server - a token, a proxy,
 * a bad deploy - and never a reason to give up on what it carried.
 */
export class EventQueue {
  /** Keyed by eventId, the idempotency key. A Map keeps insertion order, so events go in the order they happened. */
  private readonly pending = new Map<string, AdEvent>();
  private flushTimer: ReturnType<typeof setInterval> | undefined;
  /** Done once what an earlier run left unsent is back in the queue (at once, without a store). */
  private readonly restored: Promise<void>;
  /** Saves run one after another, and none before the earlier run's events are back: a first save would overwrite them. */
  private saving: Promise<void>;
  /** Set by clear(): what an earlier run left, still loading, belongs to a link that is gone. */
  private forgetEarlier = false;

  constructor(
    private readonly apiUrl: string,
    private readonly getDeviceId: () => string | undefined,
    private readonly getToken: () => string | undefined,
    private readonly store?: EventStore,
  ) {
    this.restored = store ? this.takeBack(store) : Promise.resolve();
    this.saving = this.restored;
  }

  /** Resolves once what an earlier run left unsent is back in the queue, ahead of anything queued since. */
  restore(): Promise<void> {
    return this.restored;
  }

  private async takeBack(store: EventStore): Promise<void> {
    let earlier: AdEvent[] = [];
    try {
      earlier = await store.load();
    } catch {
      // A store that cannot be read starts the queue empty; it is saved over on the next change.
    }
    if (this.forgetEarlier) earlier = [];
    const since = [...this.pending.values()];
    this.pending.clear();
    for (const event of [...earlier, ...since]) if (!this.pending.has(event.eventId)) this.pending.set(event.eventId, event);
  }

  enqueue(event: AdEvent): void {
    // eventId is the idempotency key — silently ignore duplicates.
    if (!this.pending.has(event.eventId)) {
      this.pending.set(event.eventId, event);
      this.persist();
    }
  }

  /**
   * Forgets everything queued, in the store too. For a link that changed: events queued under one
   * account must never be sent with another account's token, which is read only at send time.
   */
  clear(): void {
    this.pending.clear();
    this.forgetEarlier = true;
    this.persist();
  }

  /**
   * Changes every event still waiting, in the store too, once what an earlier run left is back: for
   * something the person took back after the events were made, such as the browser's opt-in hints. A
   * batch already on its way goes as it was.
   */
  async rewrite(change: (event: AdEvent) => AdEvent): Promise<void> {
    await this.restored;
    for (const [eventId, event] of this.pending) this.pending.set(eventId, change(event));
    this.persist();
  }

  /** Waits for every save asked for so far, so a caller can be sure the store holds the queue. */
  saved(): Promise<void> {
    return this.saving;
  }

  startFlushing(
    intervalMs = 5_000,
    onUnauthorized?: () => void,
    onSuccess?: () => void,
  ): void {
    this.stopFlushing();
    this.flushTimer = setInterval(() => {
      this.flush().then((sent) => {
        // Only reset the auth streak when we actually got a successful response,
        // not on empty-queue no-ops.
        if (sent) onSuccess?.();
      }).catch((err) => {
        if (err instanceof HttpError && err.status === 401) {
          onUnauthorized?.();
        }
        // network / 5xx: keep events pending, leave auth streak untouched
      });
    }, intervalMs);
  }

  stopFlushing(): void {
    if (this.flushTimer !== undefined) {
      clearInterval(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  /**
   * Send what is queued. Returns true when events actually went out, never for an empty-queue no-op.
   *
   * At most `DEFAULTS.maxEventsPerBatch` at a time. The server refuses a bigger batch, and this queue
   * used to send its whole backlog in one POST: after a hundred seconds or so of thinking with flushes
   * failing, every retry was the same oversized batch, refused, and the queue never drained again. The
   * rest now goes on the following flushes.
   */
  async flush(): Promise<boolean> {
    if (this.store) await this.restored; // Oldest first, the earlier run's events included.
    if (this.pending.size === 0) return false;
    const deviceId = this.getDeviceId();
    if (!deviceId) return false;

    const events = [...this.pending.values()].slice(0, DEFAULTS.maxEventsPerBatch);
    const batch: EventBatch = { deviceId, events };

    // Only clear after a successful POST (at-least-once delivery; server dedupes). Remove BY ID, never
    // by clearing: events queued while the POST was in flight are still unsent.
    await postJson(`${this.apiUrl}/v1/events`, batch, this.getToken());
    for (const e of events) this.pending.delete(e.eventId);
    this.persist();
    return true;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  private persist(): void {
    const store = this.store;
    if (!store) return;
    // Each save writes the queue as it is when the save runs, so the store is never behind. A failed
    // save loses nothing still queued: the next change saves the whole queue again.
    this.saving = this.saving.then(() => store.save([...this.pending.values()])).catch(() => {});
  }

  dispose(): void {
    this.stopFlushing();
  }
}

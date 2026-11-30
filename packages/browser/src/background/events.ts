import { browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import type { AdEvent } from '@awaitful/shared';
import { EventQueue, HttpError, type EventStore } from '@awaitful/shared/client';
import { API_BASE_URL } from '../lib/config';

/** How soon events go out once queued, while the background is awake. */
export const FLUSH_EVERY_MS = 5_000;
/** Wakes the background to send what is still queued, should it stop before it could. */
export const FLUSH_ALARM = 'awaitful:flush';

/**
 * Events waiting to be sent. The background is stopped and started by the browser at will, so they
 * wait in the extension's own storage, which no page can read, until the server has them.
 */
const pendingEvents = storage.defineItem<AdEvent[]>('local:pendingEvents', { fallback: [] });

export const EVENT_STORE: EventStore = {
  load: () => pendingEvents.getValue(),
  save: events => pendingEvents.setValue(events),
};

/** How the last send went, for Diagnostics. */
export interface LastSend {
  at: number;
  result: 'sent' | 'server-error' | 'unreachable';
  status?: number | undefined;
}

/** The last send, kept through the background's stops for Diagnostics, until the browser closes. */
const lastSendItem = storage.defineItem<LastSend>('session:lastSend');

/**
 * The events a line's views and clicks make, on their way to the server. They go out every few seconds
 * while the background is awake, and an alarm wakes it each minute while any are left, so none wait
 * for the next answer. They go out with the token the browser holds when they are sent, so a change of
 * link forgets what is queued instead (`clear`): those events belong to the account that earned them.
 */
export class Events {
  private readonly queue: EventQueue;
  private timer: ReturnType<typeof setInterval> | undefined;
  private sending: Promise<void> | undefined;
  private last: LastSend | undefined;

  constructor(getDeviceId: () => string | undefined, getToken: () => string | undefined, store: EventStore = EVENT_STORE) {
    this.queue = new EventQueue(API_BASE_URL, getDeviceId, getToken, store);
    // What an earlier run of the background last sent, unless this one has sent since.
    void lastSendItem.getValue().then(
      last => {
        this.last ??= last ?? undefined;
      },
      () => {},
    );
  }

  add(event: AdEvent): void {
    this.queue.enqueue(event);
    this.keepSending(true);
  }

  /** Send what is queued, now: also what an earlier run of the background left. One send at a time. */
  send(): Promise<void> {
    this.sending ??= this.sendAll().finally(() => {
      this.sending = undefined;
    });
    return this.sending;
  }

  /** Forget everything queued, in storage too: the link changed. */
  /**
   * The person took back the opt-in hints: none of the events still waiting carries them, in the store
   * too, so nothing made before they did goes out with them later (while the server cannot be reached,
   * say). A batch already on its way goes as it was.
   */
  forgetHints(): Promise<void> {
    return this.queue.rewrite(({ hints: _hints, ...event }) => event);
  }

  clear(): void {
    this.queue.clear();
  }

  get pending(): number {
    return this.queue.pendingCount;
  }

  get lastSend(): LastSend | undefined {
    return this.last;
  }

  private async sendAll(): Promise<void> {
    await this.queue.restore();
    try {
      // A batch at a time, until the queue is empty or a send fails.
      while (await this.queue.flush()) this.sent({ at: Date.now(), result: 'sent' });
    } catch (err) {
      this.sent(
        err instanceof HttpError
          ? { at: Date.now(), result: 'server-error', status: err.status }
          : { at: Date.now(), result: 'unreachable' },
      );
    }
    this.keepSending(this.queue.pendingCount > 0);
  }

  private sent(last: LastSend): void {
    this.last = last;
    void lastSendItem.setValue(last).catch(() => {});
  }

  /** A timer while the background is awake and an alarm for when it is not, both only while events wait. */
  private keepSending(waiting: boolean): void {
    if (waiting) {
      if (this.timer !== undefined) return;
      this.timer = setInterval(() => void this.send(), FLUSH_EVERY_MS);
      void browser.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
      return;
    }
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    // Also an alarm an earlier run of the background left set.
    void browser.alarms.clear(FLUSH_ALARM);
  }
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANSWER_STATE,
  markersOf,
  STOP_WATCHING,
  WATCH_AGAIN,
  wireState,
  type AnswerStateMessage,
  type MayWatchReply,
} from '../content/messages';
import { runWatcher, type MessageListener, type WatchHost } from '../content/run';
import { LOOK_EVERY_MS, type AnswerState, type WatchedDocument } from '../content/watch';

/**
 * The watcher as a page runs it (src/entrypoints/answer-watch.ts): once per page, on the AI chat sites
 * only, answering the extension's questions, and gone for good when its site is turned off.
 */

/** Claude's marker for a reply being written (src/sites/builtIn.ts). */
const CLAUDE_ANSWERING = '[data-is-streaming="true"]';
/** A marker Awaitful could correct it to. */
const CORRECTED = '[data-is-writing="true"]';

/** The background's yes, with the markers to look for. */
const YES: MayWatchReply = { markers: [CLAUDE_ANSWERING] };

/** A page whose markers and visibility the test controls. */
function page() {
  const present = new Set<string>();
  const events = new EventTarget();
  let visibility: DocumentVisibilityState = 'visible';
  const doc = {
    get visibilityState() {
      return visibility;
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    querySelector: (selector: string) => (present.has(selector) ? ({} as Element) : null),
  } as unknown as WatchedDocument;
  return {
    doc,
    setAnswering: (on: boolean) => (on ? present.add(CLAUDE_ANSWERING) : present.delete(CLAUDE_ANSWERING)),
    /** The page marks an answer with the corrected marker instead. */
    setWriting: (on: boolean) => (on ? present.add(CORRECTED) : present.delete(CORRECTED)),
    setVisible: (visible: boolean) => {
      visibility = visible ? 'visible' : 'hidden';
      events.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

/** The extension's messages, as the browser delivers them: every listener hears one, and the first answer wins. */
function runtime() {
  const listeners = new Set<MessageListener>();
  return {
    onMessage: {
      addListener: (listener: MessageListener) => listeners.add(listener),
      removeListener: (listener: MessageListener) => listeners.delete(listener),
    },
    listeners: () => listeners.size,
    ask(message: unknown): unknown {
      let answer: unknown;
      let answered = false;
      for (const listener of [...listeners]) {
        listener(message, {}, response => {
          if (answered) return;
          answered = true;
          answer = response;
        });
      }
      return answer;
    },
  };
}

function host(overrides: Partial<WatchHost> = {}) {
  const { doc, setAnswering, setWriting, setVisible } = page();
  const bus = runtime();
  const said: AnswerStateMessage[] = [];
  /** The background's answer to "is my site still on, and what do I look for?", and how often it was asked. */
  const background = { reply: YES as unknown, asked: 0 };
  const value: WatchHost = {
    pageHostname: 'claude.ai',
    doc,
    marker: {},
    alive: () => true,
    send: message => said.push(message),
    mayWatch: async () => {
      background.asked++;
      return background.reply;
    },
    onMessage: bus.onMessage,
    ...overrides,
  };
  return { host: value, bus, said, setAnswering, setWriting, setVisible, background };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets the background's answer arrive. */
const answered = () => vi.advanceTimersByTimeAsync(0);

describe('runWatcher', () => {
  it('does nothing on a page that is not one of the AI chat sites', async () => {
    const { host: other, bus, said, background } = host({ pageHostname: 'claude.ai.example.net' });
    expect(runWatcher(other)).toBe(false);
    await answered();
    expect(bus.listeners()).toBe(0);
    expect(background.asked).toBe(0);
    expect(other.marker.awaitfulWatching).toBeUndefined();
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    expect(said).toEqual([]);
  });

  it('runs once per page, however often the page is given it', () => {
    const { host: claude, bus } = host();
    expect(runWatcher(claude)).toBe(true);
    // Turning a site on registers the watcher and also starts it in the tabs already open.
    expect(runWatcher(claude)).toBe(false);
    expect(bus.listeners()).toBe(1);
  });

  it('looks at the page only once the background has said yes, for the markers the yes names', async () => {
    let answer: (reply: MayWatchReply) => void = () => {};
    const { host: claude, said, setAnswering } = host({ mayWatch: () => new Promise(resolve => (answer = resolve)) });
    setAnswering(true);
    runWatcher(claude);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    expect(said).toEqual([]);
    answer(YES);
    await answered();
    expect(said).toEqual([{ type: ANSWER_STATE, answering: true, visible: true }]);
  });

  it('looks for the markers each yes names, so a correction reaches it the next time it asks', async () => {
    const { host: claude, said, setWriting, setVisible, background } = host();
    runWatcher(claude);
    await answered();
    // The site changed how it marks an answer: the built-in marker misses it.
    setWriting(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    expect(said).toEqual([{ type: ANSWER_STATE, answering: false, visible: true }]);
    // Awaitful corrected it; the tab asks again as it comes back into view, and sees the answer at once.
    background.reply = { markers: [CORRECTED] };
    setVisible(false);
    setVisible(true);
    await answered();
    expect(said.at(-1)).toEqual({ type: ANSWER_STATE, answering: true, visible: true });
  });

  it('says when an answer starts and ends, and answers when asked', async () => {
    const { host: claude, bus, said, setAnswering } = host();
    runWatcher(claude);
    await answered();
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(bus.ask({ type: ANSWER_STATE })).toEqual({ answering: true, visible: true });
    setAnswering(false);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    // Each message is its type and two booleans, exactly.
    expect(said).toEqual([
      { type: ANSWER_STATE, answering: false, visible: true },
      { type: ANSWER_STATE, answering: true, visible: true },
      { type: ANSWER_STATE, answering: false, visible: true },
    ]);
  });

  it('keeps running when other sites are turned off, or a stop names no site', async () => {
    const { host: claude, bus } = host();
    runWatcher(claude);
    await answered();
    expect(bus.ask({ type: STOP_WATCHING, sites: ['chatgpt.com', 'grok.com'] })).toBeUndefined();
    expect(bus.ask({ type: STOP_WATCHING })).toBeUndefined();
    expect(bus.ask({ type: STOP_WATCHING, sites: 'claude.ai' })).toBeUndefined();
    expect(bus.listeners()).toBe(1);
    expect(bus.ask({ type: ANSWER_STATE })).toEqual({ answering: false, visible: true });
  });

  it('stops for good when its own site is turned off: it neither looks nor asks again', async () => {
    const { host: claude, bus, said, setAnswering, setVisible, background } = host();
    runWatcher(claude);
    await answered();
    expect(bus.ask({ type: STOP_WATCHING, sites: ['claude.ai'] })).toBe(true);
    expect(bus.listeners()).toBe(0);
    expect(claude.marker.awaitfulWatching).toBe(false);
    const [sent, asked] = [said.length, background.asked];
    setAnswering(true);
    setVisible(false);
    setVisible(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    await answered();
    expect(said).toHaveLength(sent);
    expect(background.asked).toBe(asked);
  });

  it('turned off then on again, only the new watcher answers', async () => {
    const { host: claude, bus, setAnswering } = host();
    runWatcher(claude);
    await answered();
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    // Stopped mid-answer, so a stopped watcher left listening would still say "answering".
    bus.ask({ type: STOP_WATCHING, sites: ['claude.ai'] });
    setAnswering(false);

    expect(runWatcher(claude)).toBe(true);
    await answered();

    expect(bus.listeners()).toBe(1);
    expect(bus.ask({ type: ANSWER_STATE })).toEqual({ answering: false, visible: true });
  });

  it('asks again when told to, as the background does when Awaitful changed the markers, and looks for the new ones at once', async () => {
    const { host: claude, bus, said, setWriting, background } = host();
    runWatcher(claude);
    await answered();
    setWriting(true);
    background.reply = { markers: [CORRECTED] };
    // Told without being asked anything: the message carries nothing, and is answered with nothing.
    expect(bus.ask({ type: WATCH_AGAIN, markers: ['[data-from-the-message]'] })).toBeUndefined();
    expect(background.asked).toBe(2);
    await answered();
    expect(said.at(-1)).toEqual({ type: ANSWER_STATE, answering: true, visible: true });
    // A no to that question stops it, as any no does.
    background.reply = false;
    bus.ask({ type: WATCH_AGAIN });
    await answered();
    expect(claude.marker.awaitfulWatching).toBe(false);
    expect(bus.listeners()).toBe(0);
  });

  it('asks the background whether its site is still on as it starts, and each time its tab comes into view', async () => {
    const { host: claude, background, setVisible } = host();
    runWatcher(claude);
    expect(background.asked).toBe(1);
    setVisible(false);
    expect(background.asked).toBe(1);
    setVisible(true);
    expect(background.asked).toBe(2);
    await answered();
    expect(claude.marker.awaitfulWatching).toBe(true);
  });

  it('asks even when it starts in a tab out of view, and never looks on a site that is off', async () => {
    const { host: claude, said, setAnswering, setVisible, background } = host();
    // A frozen tab woke in the background with a watcher sent before its site was turned off.
    setVisible(false);
    background.reply = false;
    setAnswering(true);
    runWatcher(claude);
    expect(background.asked).toBe(1);
    await answered();
    expect(claude.marker.awaitfulWatching).toBe(false);
    setVisible(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    await answered();
    expect(said).toEqual([]);
    expect(background.asked).toBe(1);
  });

  it('stops for good when the background says its site is off, whatever stop it missed', async () => {
    const { host: claude, bus, said, setAnswering, setVisible, background } = host();
    runWatcher(claude);
    await answered();
    // Turned off while the stop could not reach the page: it finds out when its tab is next in view.
    background.reply = false;
    setVisible(false);
    setVisible(true);
    await answered();
    expect(bus.listeners()).toBe(0);
    expect(claude.marker.awaitfulWatching).toBe(false);
    const before = said.length;
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    expect(said).toHaveLength(before);
  });

  it('counts anything but a yes with a list of markers, an error included, as no', async () => {
    for (const answer of [
      undefined,
      'yes',
      1,
      // A yes from before the background gave markers: nothing to look for is no yes.
      true,
      {},
      { markers: CLAUDE_ANSWERING },
      { markers: [CLAUDE_ANSWERING, 7] },
      { markers: { 0: CLAUDE_ANSWERING, length: 1 } },
    ]) {
      const { host: claude, background } = host();
      background.reply = answer;
      runWatcher(claude);
      await answered();
      expect(claude.marker.awaitfulWatching, JSON.stringify(answer)).toBe(false);
    }
    const { host: failing } = host({ mayWatch: () => Promise.reject(new Error('The message port closed.')) });
    runWatcher(failing);
    await answered();
    expect(failing.marker.awaitfulWatching).toBe(false);
  });

  it('stops cleanly once the extension that started it was updated, when asking throws rather than fails', async () => {
    let alive = true;
    const { host: claude, bus, said, setAnswering, setVisible, background } = host({
      alive: () => alive,
      // Chrome's word for an old script calling an updated extension: thrown, not a failed promise.
      mayWatch: () => {
        if (!alive) throw new Error('Extension context invalidated.');
        background.asked++;
        return Promise.resolve(YES);
      },
    });
    runWatcher(claude);
    await answered();
    const before = said.length;
    alive = false;
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    // Shown again: no throw escapes, and every listener goes.
    expect(() => {
      setVisible(false);
      setVisible(true);
    }).not.toThrow();
    expect(said).toHaveLength(before);
    expect(bus.listeners()).toBe(0);
    expect(claude.marker.awaitfulWatching).toBe(false);
  });

  it('stops at once if asking throws as it starts', () => {
    const { host: claude, bus } = host({
      mayWatch: () => {
        throw new Error('Extension context invalidated.');
      },
    });
    expect(() => runWatcher(claude)).not.toThrow();
    expect(bus.listeners()).toBe(0);
    expect(claude.marker.awaitfulWatching).toBe(false);
  });

  it("lets a late no for a stopped watcher leave a newer one on the same page alone", async () => {
    let answerFirst: (reply: MayWatchReply) => void = () => {};
    const { host: claude, bus } = host({ mayWatch: () => new Promise(resolve => (answerFirst = resolve)) });
    runWatcher(claude);
    bus.ask({ type: STOP_WATCHING, sites: ['claude.ai'] });
    // Turned on again: a new watcher on the same page, whose own question is answered yes.
    expect(runWatcher({ ...claude, mayWatch: async () => YES })).toBe(true);
    answerFirst(false);
    await answered();
    expect(claude.marker.awaitfulWatching).toBe(true);
    expect(bus.listeners()).toBe(1);
  });

  it('does not start a watcher stopped while its question was out', async () => {
    let answer: (reply: MayWatchReply) => void = () => {};
    const { host: claude, bus, said, setAnswering } = host({ mayWatch: () => new Promise(resolve => (answer = resolve)) });
    runWatcher(claude);
    bus.ask({ type: STOP_WATCHING, sites: ['claude.ai'] });
    answer(YES);
    await answered();
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS * 3);
    expect(said).toEqual([]);
  });
});

describe('markersOf', () => {
  it('copies the markers of a yes, so nothing else can ride along on the list', () => {
    const markers = [CLAUDE_ANSWERING, CORRECTED];
    const copied = markersOf({ markers, note: 'extra' });
    expect(copied).toEqual(markers);
    expect(copied).not.toBe(markers);
    expect(markersOf({ markers: [] })).toEqual([]);
  });

  it('refuses anything but a list of text, holes included', () => {
    const holey: string[] = [];
    holey[0] = CLAUDE_ANSWERING;
    holey[2] = CORRECTED;
    for (const reply of [false, null, undefined, true, {}, { markers: 'x' }, { markers: [1] }, { markers: holey }]) {
      expect(markersOf(reply), JSON.stringify(reply)).toBeUndefined();
    }
  });
});

describe('wireState', () => {
  it('carries two booleans and nothing else, however the state object grows', () => {
    const grown = { answering: true, visible: true, title: 'Ask anything' } as AnswerState;
    expect(wireState(grown)).toEqual({ answering: true, visible: true });
    expect(wireState({ answering: 'yes', visible: 1 } as unknown as AnswerState)).toEqual({ answering: false, visible: false });
  });
});

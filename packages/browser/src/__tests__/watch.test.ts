// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnswerWatcher, isAnswering, LOOK_EVERY_MS, type AnswerState, type WatchedDocument } from '../content/watch';

/**
 * The watcher on an AI chat page: presence of a marker, looked for only while the tab is in view. Its
 * markers are the background's, given with each yes (src/content/run.ts).
 */

const STOP = 'button[data-testid="stop"]';
const STREAMING = '[data-streaming="true"]';

/** A page whose visibility and markers the test controls: what it has on it is answered present. */
function page(visible = true) {
  const target = new EventTarget();
  let state: DocumentVisibilityState = visible ? 'visible' : 'hidden';
  const present = new Set<string>();
  const doc = {
    get visibilityState() {
      return state;
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    querySelector: vi.fn((selector: string) => (present.has(selector) ? ({} as Element) : null)),
  } as unknown as WatchedDocument & { querySelector: ReturnType<typeof vi.fn> };
  return {
    doc,
    /** The page shows Stop while an answer is written. */
    setAnswering: (value: boolean) => (value ? present.add(STOP) : present.delete(STOP)),
    /** The page marks its reply, as a site that changed its page would. */
    setStreaming: (value: boolean) => (value ? present.add(STREAMING) : present.delete(STREAMING)),
    setVisible: (value: boolean) => {
      state = value ? 'visible' : 'hidden';
      target.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

/** A watcher looking for these markers, as the background's first yes leaves it. */
function watching(markers: readonly string[], onChange: (state: AnswerState) => void, doc: WatchedDocument, options = {}) {
  const watcher = new AnswerWatcher(onChange, doc, options);
  watcher.watchFor(markers);
  return watcher;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('isAnswering', () => {
  it('is true when any marker is present, false when none is', () => {
    document.body.innerHTML = '<form><button data-testid="send">Send</button></form>';
    expect(isAnswering(document, [STOP, '[data-streaming="true"]'])).toBe(false);
    document.body.innerHTML = '<form><button data-testid="stop">Stop</button></form>';
    expect(isAnswering(document, ['[data-streaming="true"]', STOP])).toBe(true);
  });

  it('treats a selector the page cannot parse as absent, so the others still work', () => {
    document.body.innerHTML = '<button data-testid="stop"></button>';
    expect(isAnswering(document, ['button[[broken', STOP])).toBe(true);
    expect(isAnswering(document, ['button[[broken'])).toBe(false);
  });
});

describe('AnswerWatcher', () => {
  it('says what it sees when it starts, then only when it changes', () => {
    const { doc, setAnswering } = page();
    const seen: AnswerState[] = [];
    const watcher = watching([STOP], state => seen.push(state), doc);

    watcher.start();
    expect(seen).toEqual([{ answering: false, visible: true }]);

    vi.advanceTimersByTime(5 * LOOK_EVERY_MS);
    expect(seen).toHaveLength(1);

    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(seen.at(-1)).toEqual({ answering: true, visible: true });

    setAnswering(false);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(seen.at(-1)).toEqual({ answering: false, visible: true });
    expect(seen).toHaveLength(3);
  });

  it('does not look at a tab in the background, and looks again when it comes back', () => {
    const { doc, setVisible, setAnswering } = page();
    const seen: AnswerState[] = [];
    const watcher = watching([STOP], state => seen.push(state), doc);
    watcher.start();

    setVisible(false);
    expect(seen.at(-1)).toEqual({ answering: false, visible: false });
    const looks = doc.querySelector.mock.calls.length;
    setAnswering(true);
    vi.advanceTimersByTime(20 * LOOK_EVERY_MS);
    expect(doc.querySelector.mock.calls.length).toBe(looks);

    setVisible(true);
    expect(seen.at(-1)).toEqual({ answering: true, visible: true });
  });

  it('starts hidden without looking, when the tab opened in the background', () => {
    const { doc } = page(false);
    const seen: AnswerState[] = [];
    watching([STOP], state => seen.push(state), doc).start();
    expect(seen).toEqual([{ answering: false, visible: false }]);
    expect(doc.querySelector).not.toHaveBeenCalled();
  });

  it('stops looking when told to, and when the extension that started it is gone', () => {
    const first = page();
    const stopped = watching([STOP], () => {}, first.doc);
    stopped.start();
    stopped.stop();
    const looks = first.doc.querySelector.mock.calls.length;
    vi.advanceTimersByTime(10 * LOOK_EVERY_MS);
    expect(first.doc.querySelector.mock.calls.length).toBe(looks);

    const second = page();
    let alive = true;
    watching([STOP], () => {}, second.doc, { alive: () => alive }).start();
    alive = false;
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    const after = second.doc.querySelector.mock.calls.length;
    vi.advanceTimersByTime(10 * LOOK_EVERY_MS);
    expect(second.doc.querySelector.mock.calls.length).toBe(after);
  });

  it('answers "what is your state?" with what it last saw', () => {
    const { doc, setAnswering } = page();
    const watcher = watching([STOP], () => {}, doc);
    expect(watcher.current()).toEqual({ answering: false, visible: true });
    watcher.start();
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(watcher.current()).toEqual({ answering: true, visible: true });
  });

  it('finds nothing until it is given markers: it holds none of its own', () => {
    const { doc, setAnswering } = page();
    const seen: AnswerState[] = [];
    const watcher = new AnswerWatcher(state => seen.push(state), doc);
    setAnswering(true);
    watcher.start();
    vi.advanceTimersByTime(3 * LOOK_EVERY_MS);
    expect(seen).toEqual([{ answering: false, visible: true }]);
  });

  it('looks for the markers it is given from then on, and at once while it runs in view', () => {
    const { doc, setAnswering, setStreaming } = page();
    const seen: AnswerState[] = [];
    const watcher = watching([STOP], state => seen.push(state), doc);
    watcher.start();
    // The site marks its reply now, which the old marker does not see.
    setStreaming(true);
    vi.advanceTimersByTime(3 * LOOK_EVERY_MS);
    expect(seen).toEqual([{ answering: false, visible: true }]);
    // Corrected: found at once, before the next look is due.
    watcher.watchFor([STREAMING]);
    expect(seen.at(-1)).toEqual({ answering: true, visible: true });
    // And the old marker no longer counts.
    setStreaming(false);
    setAnswering(true);
    vi.advanceTimersByTime(LOOK_EVERY_MS);
    expect(seen.at(-1)).toEqual({ answering: false, visible: true });
  });

  it('takes markers without looking while it is out of view or stopped, and uses them when it next looks', () => {
    const { doc, setStreaming, setVisible } = page();
    const seen: AnswerState[] = [];
    const watcher = watching([STOP], state => seen.push(state), doc);
    watcher.start();
    setVisible(false);
    setStreaming(true);
    const looks = doc.querySelector.mock.calls.length;
    watcher.watchFor([STREAMING]);
    expect(doc.querySelector.mock.calls.length).toBe(looks);
    setVisible(true);
    expect(seen.at(-1)).toEqual({ answering: true, visible: true });

    watcher.stop();
    const stoppedAt = doc.querySelector.mock.calls.length;
    watcher.watchFor([STOP]);
    expect(doc.querySelector.mock.calls.length).toBe(stoppedAt);
  });
});

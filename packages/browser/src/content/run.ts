import {
  ANSWER_STATE,
  answerStateMessage,
  isMessageOfType,
  markersOf,
  stopsSite,
  WATCH_AGAIN,
  wireState,
  type AnswerStateMessage,
} from './messages';
import { AnswerWatcher, type WatchedDocument } from './watch';
import { siteForHost } from '../sites';

/** A message listener as the extension runtime calls it. */
export type MessageListener = (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean;

/** What the watcher needs from the page and the extension, so a test can give it stand-ins. */
export interface WatchHost {
  /** The page's hostname: the only part of its address the watcher reads. */
  pageHostname: string;
  doc: WatchedDocument;
  /** One per page (per extension world): set while a watcher runs here. */
  marker: { awaitfulWatching?: boolean };
  /** False once the extension that started this watcher was updated or removed. */
  alive: () => boolean;
  send: (message: AnswerStateMessage) => void;
  /**
   * Asks the background whether this page's site is still on, and what to look for there. Anything but
   * a yes with its markers, an error included, is a no.
   */
  mayWatch: () => Promise<unknown>;
  onMessage: { addListener: (listener: MessageListener) => void; removeListener: (listener: MessageListener) => void };
}

/**
 * Start the watcher on this page if it is one of the AI chat sites and none runs here yet. It answers
 * "what is your state?", reports changes, and when its site is turned off it stops and takes its
 * listeners with it, so a watcher started here again later is the only one that answers.
 */
export function runWatcher(host: WatchHost): boolean {
  // Turning a site on both registers the watcher for the next page load and runs it in the tabs
  // already open, so a page can be given it twice. One watcher per page.
  if (host.marker.awaitfulWatching) return false;
  const adapter = siteForHost(host.pageHostname);
  if (!adapter) return false;
  host.marker.awaitfulWatching = true;
  const site = adapter.site;

  // No markers until the background gives them, with its first yes.
  const watcher = new AnswerWatcher(
    state => {
      if (host.alive()) host.send(answerStateMessage(state));
    },
    host.doc,
    { alive: host.alive },
  );

  function onMessage(message: unknown, _sender: unknown, sendResponse: (response: unknown) => void): boolean {
    if (isMessageOfType(message, ANSWER_STATE)) {
      sendResponse(wireState(watcher.current()));
    } else if (stopsSite(message, site)) {
      stop();
      sendResponse(true);
    } else if (isMessageOfType(message, WATCH_AGAIN)) {
      // Awaitful changed what marks an answer here: the answer to asking again brings it.
      ask();
    }
    return false;
  }

  // The background has the last word on whether this site is on, and on what marks an answer there.
  // The watcher asks before it first looks, in view or not, and again each time its tab comes into
  // view, so a stop that never reached this page still lands (a frozen tab can hear a stop before the
  // watcher that was sent to it earlier), and markers Awaitful corrected meanwhile arrive. Anything but
  // a yes with its markers, an error included, stops it for good.
  function ask(onYes?: () => void): void {
    // An extension that was updated or removed cannot be asked: its calls throw rather than fail.
    if (!host.alive()) return stop();
    let answer: Promise<unknown>;
    try {
      answer = host.mayWatch();
    } catch {
      return stop();
    }
    void answer.then(
      reply => {
        const markers = markersOf(reply);
        if (!markers) return stop();
        watcher.watchFor(markers);
        onYes?.();
      },
      () => stop(),
    );
  }

  function onVisibility(): void {
    if (host.doc.visibilityState === 'visible') ask();
  }

  // Once only: a late "no" for this watcher must not clear the mark of a newer one on the same page.
  let stopped = false;
  function stop(): void {
    if (stopped) return;
    stopped = true;
    watcher.stop();
    host.onMessage.removeListener(onMessage);
    host.doc.removeEventListener('visibilitychange', onVisibility);
    host.marker.awaitfulWatching = false;
  }

  host.onMessage.addListener(onMessage);
  host.doc.addEventListener('visibilitychange', onVisibility);
  // It looks at the page only once the background has said yes.
  ask(() => {
    if (!stopped) watcher.start();
  });
  return true;
}

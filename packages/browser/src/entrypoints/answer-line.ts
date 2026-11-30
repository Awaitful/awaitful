import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { runLine, type LineHost } from '../line/run';

/**
 * The sponsored line on an AI chat site you turned on. Like the watcher it is never listed in the
 * manifest: the background puts it into a tab only when a line is about to go up there, and the
 * script's result tells the background whether it was already there (background/lineTabs.ts).
 */
export default defineUnlistedScript(() =>
  runLine({
    pageHostname: location.hostname,
    doc: document,
    view: globalThis as unknown as LineHost['view'],
    marker: globalThis as { awaitfulLine?: boolean },
    // After an update or a removal the extension's old scripts lose their link to it; the line comes down.
    alive: () => Boolean(browser.runtime?.id),
    // Not waited on: the background may be starting up, and a report it misses only counts less. An
    // extension gone since the last check throws rather than fails; nothing is lost by it.
    send: report => {
      try {
        void browser.runtime.sendMessage(report).catch(() => {});
      } catch {
        // The line comes down at its next check.
      }
    },
    onMessage: browser.runtime.onMessage as unknown as LineHost['onMessage'],
    now: () => performance.now(),
    log: (...parts) => console.info('[awaitful]', ...parts),
  }),
);

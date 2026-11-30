import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { MAY_WATCH } from '../content/messages';
import { runWatcher, type MessageListener } from '../content/run';

/**
 * The watcher that runs on an AI chat site you turned on. It is never listed in the manifest: the
 * background registers it for exactly the sites you turned on (background/registration.ts), so it runs
 * nowhere else. It is a plain script rather than a WXT content script, whose runtime reads the page's
 * address to follow in-page navigation; this one needs the hostname and nothing more.
 */
export default defineUnlistedScript(() => {
  runWatcher({
    pageHostname: location.hostname,
    doc: document,
    marker: globalThis as { awaitfulWatching?: boolean },
    // After an update or a removal the extension's old scripts lose their link to it; the watcher stops.
    alive: () => Boolean(browser.runtime?.id),
    // Heard by the background, which decides the line from it, and by the popup while it is open. While
    // the background is starting up nobody may be listening yet; the browser rejects it, which is fine.
    send: message => void browser.runtime.sendMessage(message).catch(() => {}),
    mayWatch: () => browser.runtime.sendMessage({ type: MAY_WATCH }),
    onMessage: browser.runtime.onMessage as unknown as {
      addListener: (listener: MessageListener) => void;
      removeListener: (listener: MessageListener) => void;
    },
  });
});

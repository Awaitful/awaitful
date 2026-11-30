import { browser } from 'wxt/browser';
import { useCallback, useEffect, useState } from 'react';
import { debugLog } from '../../lib/debug';
import { allowHints, hintsAllowed, shareHints } from '../../lib/hints';
import { readLineStatus, type LineStatus } from '../../lib/lineStatus';

/** How often Diagnostics asks the background again while it is open. */
export const STATUS_EVERY_MS = 1_000;

/**
 * What the background says the line is doing, asked again every second while the popup is open, so a
 * line going up or down shows in Diagnostics as it happens, and the home says when Awaitful holds lines
 * back. Undefined until the first answer; null when the
 * background gave none. Asking sends nothing: it is a message between the extension's own parts.
 */
export function useLineStatus(): LineStatus | null | undefined {
  const [status, setStatus] = useState<LineStatus | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const ask = () => void readLineStatus().then(next => live && setStatus(next));
    ask();
    const timer = setInterval(ask, STATUS_EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return status;
}

/** The debug log switch, kept current wherever it is changed. Null until read. */
export function useDebugLog(): [boolean | null, (on: boolean) => void] {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void debugLog.getValue().then(setOn);
    return debugLog.watch(next => setOn(next ?? false));
  }, []);
  const set = useCallback((next: boolean) => {
    setOn(next);
    void debugLog.setValue(next);
  }, []);
  return [on, set];
}

/**
 * Whether the person allows the opt-in hints ("help match ads"), kept current; null until read. In
 * Firefox that is its own consent, which can also change in its add-ons page.
 */
export function useHints(): [boolean | null, (on: boolean) => void] {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const read = useCallback(() => {
    void hintsAllowed().then(setAllowed, () => setAllowed(false));
  }, []);
  useEffect(() => {
    read();
    const unwatch = shareHints.watch(read);
    browser.permissions.onAdded.addListener(read);
    browser.permissions.onRemoved.addListener(read);
    return () => {
      unwatch();
      browser.permissions.onAdded.removeListener(read);
      browser.permissions.onRemoved.removeListener(read);
    };
  }, [read]);
  // Straight from the click: Firefox asks for its consent only inside the click that asked.
  const set = useCallback(
    (on: boolean) => {
      void allowHints(on).then(setAllowed, read);
    },
    [read],
  );
  return [allowed, set];
}

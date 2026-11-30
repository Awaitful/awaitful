import { useCallback, useEffect, useState } from 'react';
import { loadAccount, type Account } from '../../lib/account';
import { API_BASE_URL } from '../../lib/config';
import { deviceToken, forgetRefusedToken, linkRemoved, unlinkHere } from '../../lib/device';
import type { LastCheck } from '../../lib/diagnostics';

export type PopupData =
  | { phase: 'loading' }
  | { phase: 'not-configured' }
  /** `note` says why a browser that was linked is not any more. */
  | { phase: 'not-linked'; note?: 'revoked' | 'unlinked' }
  | { phase: 'linked'; account: Account }
  /** Linked, but no answer came back. The link itself is untouched. */
  | { phase: 'unreachable' }
  /** Linked, and Awaitful answered with an error. The link itself is untouched. */
  | { phase: 'server-error'; status: number };

/**
 * One look at what the popup shows, and how the server answered if it was asked. Before a link exists
 * it reads storage and nothing else: an unlinked browser makes no requests at all.
 */
export async function readPopupData(): Promise<{ data: PopupData; check?: LastCheck }> {
  if (!API_BASE_URL) return { data: { phase: 'not-configured' } };
  const token = await deviceToken.getValue();
  // Removed from the account since it linked, found out by any part of the extension: say so.
  if (!token) return { data: (await linkRemoved.getValue()) ? { phase: 'not-linked', note: 'revoked' } : { phase: 'not-linked' } };

  const result = await loadAccount(token);
  const at = Date.now();
  switch (result.kind) {
    case 'linked':
      return { data: { phase: 'linked', account: result.account }, check: { at, result: 'reachable' } };
    case 'revoked':
      // Removed from the dashboard: the token is worthless now, so forget it rather than keep asking.
      await forgetRefusedToken(token);
      return { data: { phase: 'not-linked', note: 'revoked' }, check: { at, result: 'revoked' } };
    case 'server-error':
      return {
        data: { phase: 'server-error', status: result.status },
        check: { at, result: 'server-error', status: result.status },
      };
    case 'unreachable':
      return { data: { phase: 'unreachable' }, check: { at, result: 'unreachable' } };
  }
}

/** What the popup shows, read fresh each time it opens. */
export function usePopupData() {
  const [data, setData] = useState<PopupData>({ phase: 'loading' });
  const [lastCheck, setLastCheck] = useState<LastCheck | undefined>();
  /** Whether this browser holds a token, straight from storage; null for the moment before it is read. */
  const [hasToken, setHasToken] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    const next = await readPopupData();
    if (next.check) setLastCheck(next.check);
    setData(next.data);
  }, []);

  useEffect(() => {
    void deviceToken.getValue().then(token => setHasToken(Boolean(token)));
    void load();
    // A link finished in the welcome tab while this popup was open: show it. A token the server refused,
    // found out by the background or the welcome page, goes with a note saying why; unlinking here says
    // so itself.
    return deviceToken.watch(token => {
      setHasToken(Boolean(token));
      if (token) void load();
      else void linkRemoved.getValue().then(removed => removed && setData({ phase: 'not-linked', note: 'revoked' }));
    });
  }, [load]);

  const unlink = useCallback(async () => {
    await unlinkHere();
    setData({ phase: 'not-linked', note: 'unlinked' });
  }, []);

  return { data, lastCheck, hasToken, retry: load, unlink };
}

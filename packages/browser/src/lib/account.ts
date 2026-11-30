import type { EarningsSummary, UserMe } from '@awaitful/shared';
import { getJson, HttpError } from '@awaitful/shared/client';
import { API_BASE_URL } from './config';

/** What the popup shows for a linked browser. */
export interface Account {
  email: string;
  todayUsd: string;
  lifetimeUsd: string;
}

/** Why a read of the account did not come back. */
export type AccountFailure =
  /** The server no longer accepts this browser's token: it was removed from the account. */
  | { kind: 'revoked' }
  /** Awaitful answered, with an error: a problem on its side. The link itself is untouched. */
  | { kind: 'server-error'; status: number }
  /** No answer at all: offline, or blocked on the way. The link itself is untouched. */
  | { kind: 'unreachable' };

export type AccountResult = { kind: 'linked'; account: Account } | AccountFailure;

/**
 * Who this browser earns for, and what it has earned: two reads that a device token is allowed and
 * that change nothing. The popup makes them each time it opens.
 */
export async function loadAccount(token: string): Promise<AccountResult> {
  try {
    const [me, earnings] = await Promise.all([
      getJson<UserMe>(`${API_BASE_URL}/v1/me`, token),
      getJson<EarningsSummary>(`${API_BASE_URL}/v1/earnings/summary`, token),
    ]);
    return {
      kind: 'linked',
      account: { email: me.email, todayUsd: earnings.todayUsd, lifetimeUsd: earnings.lifetimeUsd },
    };
  } catch (err) {
    return failureOf(err);
  }
}

/** Whose account this browser is linked to, and nothing more: all the welcome page shows. */
export async function loadEmail(token: string): Promise<{ kind: 'linked'; email: string } | AccountFailure> {
  try {
    const me = await getJson<UserMe>(`${API_BASE_URL}/v1/me`, token);
    return { kind: 'linked', email: me.email };
  } catch (err) {
    return failureOf(err);
  }
}

function failureOf(err: unknown): AccountFailure {
  if (!(err instanceof HttpError)) return { kind: 'unreachable' };
  return err.status === 401 ? { kind: 'revoked' } : { kind: 'server-error', status: err.status };
}

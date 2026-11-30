import type { Creative, PlacementId } from '@awaitful/shared';
import { HttpError, KillswitchMonitor, SlateCache } from '@awaitful/shared/client';
import { API_BASE_URL, CLIENT_PLATFORM } from '../lib/config';

/** The one ad format the browser draws: the line above the chat box. */
export const PLACEMENT: PlacementId = 'browser-chat-line';

/** A slate is fetched again once it is this old: as long as the server keeps one. */
export const SLATE_FRESH_MS = 60_000;
/** Whether Awaitful has stopped lines is asked again once the last answer is this old. */
export const KILLSWITCH_FRESH_MS = 30_000;
/** How long a request may take before the line stops waiting for it. */
export const REQUEST_TIMEOUT_MS = 10_000;

/** Why no line can go up, from what the server said or did not say. */
export type ServingReason =
  /** Awaitful has stopped lines in browsers for now. */
  | 'killed'
  /** Lines in browsers are not out yet, and this account is not one that sees them early. */
  | 'gated'
  /** The server does not know this browser as linked to an account. */
  | 'unlinked'
  /** The server refused this browser's token: it was removed from the account. */
  | 'revoked'
  /** Nothing to show right now. */
  | 'no-ad'
  /** No answer from the server, or an error from it. */
  | 'unreachable';

export type Serving =
  | { kind: 'ad'; creative: Creative; slateId: string }
  | { kind: 'none'; reason: ServingReason };

/**
 * What the browser may show: the slate for its ad format, and whether Awaitful has stopped lines. It
 * asks only when a line is about to go up and what it has is too old, never on a timer of its own:
 * between answers it asks nothing. What it has lives as long as the background does, so after the
 * browser stops an idle background the next line asks again. While a line is up in view the background
 * asks after the killswitch once what it last heard is half a minute old, and every half minute after
 * (lines.ts), so a stop reaches a line in view within half a minute.
 */
export class AdSource {
  private slate = new SlateCache(API_BASE_URL, CLIENT_PLATFORM, PLACEMENT);
  private slateAt: number | undefined;
  /** The token the slate was fetched with: slates differ by account, so another token's is never used. */
  private slateToken: string | undefined;
  private readonly killswitch = new KillswitchMonitor(API_BASE_URL, CLIENT_PLATFORM);
  private killswitchAt: number | undefined;
  /** What an earlier run of the background last heard about stopped lines, until this one hears for itself. */
  private recalled: { killed: boolean; reason: string | undefined } | undefined;

  /** `now` is a steady clock, which never goes back as the wall clock can, so nothing old ever looks fresh. */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Whether Awaitful has stopped lines, as last heard. */
  get isKilled(): boolean {
    return this.recalled ? this.recalled.killed : this.killswitch.isKilled || this.slate.isKilled;
  }

  /** What Awaitful said when it paused lines: the sentence a client shows instead of its ads. */
  get killReason(): string | undefined {
    return this.recalled ? this.recalled.reason : this.killswitch.reason;
  }

  /**
   * What an earlier run of the background last heard, kept for Diagnostics, held to until this one
   * hears for itself. Before any line goes up the killswitch is asked again anyway: nothing heard by
   * this run is fresh.
   */
  recall(killed: boolean, reason: string | undefined): void {
    this.recalled = { killed, reason };
  }

  /** How long until what was last heard about the killswitch is too old to go by: 0 when it already is. */
  killswitchStaleIn(): number {
    return this.killswitchAt === undefined ? 0 : Math.max(0, this.killswitchAt + KILLSWITCH_FRESH_MS - this.now());
  }

  /** What a line about to go up would show, asking the server first for whatever is too old. */
  async next(token: string): Promise<Serving> {
    const now = this.now();
    const slateFresh = this.slateAt !== undefined && this.slateToken === token && now - this.slateAt < SLATE_FRESH_MS;
    const [slateOk] = await Promise.all([
      slateFresh ? true : this.refreshSlate(token, now),
      this.killswitchAt !== undefined && now - this.killswitchAt < KILLSWITCH_FRESH_MS ? true : this.checkKillswitch(now),
    ]);
    if (slateOk === 'revoked') return { kind: 'none', reason: 'revoked' };
    if (this.isKilled) return { kind: 'none', reason: 'killed' };
    // No slate yet, or only one fetched for another link, which is not this one's to show.
    if (this.slateAt === undefined || this.slateToken !== token) return { kind: 'none', reason: 'unreachable' };
    // An empty slate's id says why it is empty (CONTRACT.md).
    const slateId = this.slate.slateId;
    if (slateId === 'gated' || slateId === 'unlinked') return { kind: 'none', reason: slateId };
    const creative = this.slate.nextCreative();
    // The server's last resort, when even its house message is missing, is not an ad: events about it are dropped.
    if (!creative || !slateId || creative.adId === 'fallback') return { kind: 'none', reason: 'no-ad' };
    return { kind: 'ad', creative, slateId };
  }

  /** Ask after the killswitch now: what the background does every half minute while a line is up. */
  async pollKillswitch(): Promise<boolean> {
    await this.checkKillswitch(this.now());
    return this.isKilled;
  }

  /** Forget the slate: it was fetched for a link that has changed, and slates differ by account. */
  forgetSlate(): void {
    this.slate.dispose();
    this.slate = new SlateCache(API_BASE_URL, CLIENT_PLATFORM, PLACEMENT);
    this.slateAt = undefined;
    this.slateToken = undefined;
  }

  /**
   * True once fetched; `revoked` for a refused token; false when there was no answer, keeping any slate
   * already here. An answer for a slate forgotten while it was on its way (the link changed) counts for
   * nothing: it was asked for with the old link's token.
   */
  private async refreshSlate(token: string, now: number): Promise<true | false | 'revoked'> {
    const slate = this.slate;
    try {
      await within(slate.refresh(token));
      if (slate !== this.slate) return false;
      this.slateAt = now;
      this.slateToken = token;
      this.recalled = undefined;
      return true;
    } catch (err) {
      if (slate !== this.slate) return false;
      if (err instanceof HttpError && err.status === 401) {
        this.forgetSlate();
        return 'revoked';
      }
      return false;
    }
  }

  private async checkKillswitch(now: number): Promise<boolean> {
    try {
      await within(this.killswitch.check());
      this.killswitchAt = now;
      this.recalled = undefined;
      return true;
    } catch {
      // Keep what was heard last. The slate says so too when Awaitful has stopped lines.
      return false;
    }
  }
}

/** A request that has not answered in time is given up on; it may still finish, unheard. */
export function within<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), REQUEST_TIMEOUT_MS);
  });
  return Promise.race([request, late]).finally(() => clearTimeout(timer));
}

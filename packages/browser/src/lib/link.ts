import { DEFAULTS } from '@awaitful/shared';
import { getJson, HttpError, postJson } from '@awaitful/shared/client';
import { API_BASE_URL, CLIENT_PLATFORM } from './config';

/** How often to ask whether the link was approved. */
export const POLL_MS = 2_000;

/**
 * How long to keep asking: as long as the server keeps a link code, then one last check. A link
 * approved at minute nine, after signing up and verifying an email, is still collected, rather than
 * approved on the website and left on the account with nothing holding it.
 */
export const LINK_TIMEOUT_MS = DEFAULTS.deviceLinkTtlSeconds * 1_000;

/** Tell the server to expect a link with this code, and return the page where it is approved. */
export async function startLink(code: string): Promise<string> {
  await postJson(`${API_BASE_URL}/v1/auth/link/start`, { state: code });
  return `${API_BASE_URL}/link?state=${encodeURIComponent(code)}&client=${CLIENT_PLATFORM}`;
}

/** The device token once the link is approved, or null while it is not. The server hands it out once. */
export async function pollLink(code: string): Promise<string | null> {
  const res = await getJson<{ token?: string } | undefined>(
    `${API_BASE_URL}/v1/auth/link/poll?state=${encodeURIComponent(code)}`,
  );
  return res?.token ?? null;
}

/** A link waiting for approval: enough for any welcome page to carry on with it, after a reload or a restart. */
export interface PendingLink {
  code: string;
  /** When asking stops, in milliseconds since the epoch. */
  deadline: number;
  /** The approval page, to open it again. */
  linkUrl: string;
}

export type LinkStatus =
  | { step: 'idle' }
  | { step: 'starting' }
  /** The approval page is open; `linkUrl` opens it again. */
  | { step: 'waiting'; linkUrl: string }
  | { step: 'linked' }
  /** This page waited as long as the server kept the code, and nobody approved it. */
  | { step: 'expired' }
  /**
   * `unreachable`: no answer at all, so offline or blocked on the way. `server`: Awaitful answered with
   * an error. `not-saved`: approved, but this browser could not store the link.
   */
  | { step: 'failed'; reason: 'unreachable' | 'server' | 'not-saved' };

/** How a page takes up a link that was already waiting when it opened. */
export interface ResumeOptions {
  /** Open its approval page again: the person asked to link, and the tab they had may be gone. */
  reopen: boolean;
  /** If the link turns out to be over: start a new one (the person asked to link), or wait for a click. */
  whenGone: 'start' | 'idle';
}

/** What the welcome page does as it opens. */
export type Opening =
  | { kind: 'linked' }
  /** Carry on with the link already waiting: never a second approval page for one browser. */
  | { kind: 'resume'; pending: PendingLink; options: ResumeOptions }
  /** Opened to link at once (the popup's "Link this browser"). */
  | { kind: 'start' }
  /** Wait for a click. */
  | { kind: 'idle' };

export function openingStep(input: {
  linked: boolean;
  pending: PendingLink | null;
  wantsLink: boolean;
  configured: boolean;
}): Opening {
  const asked = input.wantsLink && input.configured;
  if (input.linked) return { kind: 'linked' };
  if (input.pending) {
    return { kind: 'resume', pending: input.pending, options: { reopen: asked, whenGone: asked ? 'start' : 'idle' } };
  }
  if (asked) return { kind: 'start' };
  return { kind: 'idle' };
}

export interface LinkFlowHooks {
  onChange: (status: LinkStatus) => void;
  saveToken: (token: string) => Promise<void>;
  openPage: (url: string) => void;
  /** Keep the waiting link where a reload, a restart or another welcome page can find it. */
  remember: (pending: PendingLink) => Promise<void>;
  /** Forget the waiting link with this code, and only that one: another page may have started its own since. */
  forget: (code: string) => Promise<void>;
}

/**
 * Linking this browser, from start to a saved token.
 *
 * It runs in the welcome page, not the background: a background service worker can be stopped after
 * half a minute of quiet, and a link waits on a person. The page stays alive while it is open, and it
 * is the "Awaitful tab" the approval page tells people to return to.
 *
 * Each start is its own attempt. Work still out for an earlier one (a question in flight when you
 * start over) checks whether its attempt is current and drops itself if not.
 */
export class LinkFlow {
  private current: PendingLink | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly hooks: LinkFlowHooks) {}

  async start(): Promise<void> {
    this.halt();
    // A fresh random code each time: it is all the server learns about this browser until you approve.
    const attempt: PendingLink = { code: crypto.randomUUID(), deadline: 0, linkUrl: '' };
    this.current = attempt;
    this.hooks.onChange({ step: 'starting' });
    try {
      attempt.linkUrl = await startLink(attempt.code);
    } catch (err) {
      if (this.current === attempt) this.end(attempt, { step: 'failed', reason: failureReason(err) });
      return;
    }
    if (this.current !== attempt) return;
    attempt.deadline = Date.now() + LINK_TIMEOUT_MS;
    void this.hooks.remember({ ...attempt }).catch(() => {});
    this.hooks.onChange({ step: 'waiting', linkUrl: attempt.linkUrl });
    this.hooks.openPage(attempt.linkUrl);
    this.schedule(attempt);
  }

  /**
   * Carry on with a link that was already waiting when this page opened. Inside its deadline, wait on
   * it again, asking at once in case it was approved meanwhile, before opening its page again. Past it, ask once more, quietly: an
   * approval that landed just before the code ran out is still collected. Otherwise the link is over,
   * so forget it and go on as though it had never been there. This page never says "expired" about a
   * wait it did not see.
   */
  async resume(pending: PendingLink, options: ResumeOptions): Promise<void> {
    this.halt();
    const attempt: PendingLink = { ...pending };
    this.current = attempt;
    if (Date.now() < attempt.deadline) {
      this.hooks.onChange({ step: 'waiting', linkUrl: attempt.linkUrl });
      // Asked before the approval page opens again: an approval that already landed is collected
      // without opening a page whose code the server has spent.
      const token = await this.poll(attempt);
      if (this.current !== attempt) return;
      if (token) return this.collect(attempt, token);
      if (options.reopen) this.hooks.openPage(attempt.linkUrl);
      this.schedule(attempt);
      return;
    }
    if (options.whenGone === 'start') this.hooks.onChange({ step: 'starting' });
    const token = await this.poll(attempt);
    if (this.current !== attempt) return;
    if (token) return this.collect(attempt, token);
    this.halt();
    void this.hooks.forget(attempt.code).catch(() => {});
    if (options.whenGone === 'start') await this.start();
    else this.hooks.onChange({ step: 'idle' });
  }

  /** Ask now rather than at the next tick - when this page comes back into view, say. */
  askNow(): void {
    // No timer means nothing is waiting, or a question is already on its way.
    if (this.timer === undefined || !this.current) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    void this.ask(this.current);
  }

  /** Stop asking and forget the waiting link: this browser was linked some other way. Whether one was waiting. */
  stop(): boolean {
    const attempt = this.current;
    this.halt();
    if (attempt) void this.hooks.forget(attempt.code).catch(() => {});
    return attempt !== null;
  }

  private halt(): void {
    this.current = null;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The attempt is over, one way or another: say how, and forget it. */
  private end(attempt: PendingLink, status: LinkStatus): void {
    this.halt();
    void this.hooks.forget(attempt.code).catch(() => {});
    this.hooks.onChange(status);
  }

  private schedule(attempt: PendingLink): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.ask(attempt);
    }, POLL_MS);
  }

  private async ask(attempt: PendingLink): Promise<void> {
    // Past the deadline the server has let the code go. Ask once more anyway, for an approval that
    // landed just before it did.
    const last = Date.now() >= attempt.deadline;
    const token = await this.poll(attempt);
    // Started over, or stopped, while the question was out.
    if (this.current !== attempt) return;
    if (token) return this.collect(attempt, token);
    if (last) this.end(attempt, { step: 'expired' });
    else this.schedule(attempt);
  }

  /** The token, or null while it is not approved - and through a network hiccup or a server error, which the next question retries. */
  private async poll(attempt: PendingLink): Promise<string | null> {
    try {
      return await pollLink(attempt.code);
    } catch {
      return null;
    }
  }

  private async collect(attempt: PendingLink, token: string): Promise<void> {
    try {
      await this.hooks.saveToken(token);
    } catch {
      if (this.current === attempt) this.end(attempt, { step: 'failed', reason: 'not-saved' });
      return;
    }
    if (this.current === attempt) this.end(attempt, { step: 'linked' });
  }
}

/** Awaitful answering with an error is its problem; no answer at all is the connection's. */
function failureReason(err: unknown): 'unreachable' | 'server' {
  return err instanceof HttpError ? 'server' : 'unreachable';
}

import type { SiteId } from '@awaitful/shared';
import type { LastSend } from '../background/events';
import type { NoLine, TabLine } from '../background/lines';
import type { SiteSettingsStatus } from '../background/siteRecipes';
import type { AnswerState } from '../content/watch';
import type { LineHeld } from '../line/messages';
import type { LineStatus } from './lineStatus';

/**
 * Why nothing is showing, said plainly. Every state the extension can be in carries a reason, so a
 * developer - or support, from a pasted report - can tell "not linked" from "the server is down"
 * without guessing.
 */

/** Why the extension is off. */
export type OffReason =
  /** This build was made without an Awaitful server to talk to. */
  | 'not-configured'
  /** No account yet: nothing is shown or earned until this browser is linked. */
  | 'not-linked'
  /** Removed from its account on the website since it linked: it needs linking again. */
  | 'removed'
  /** The person paused sponsored lines in this browser, from the popup. */
  | 'paused'
  /** Linked, but no AI chat site is turned on. */
  | 'no-sites'
  /** Awaitful has paused sponsored lines in browsers for now. */
  | 'killed';

export type ExtensionState = { state: 'off'; reason: OffReason } | { state: 'on' };

export const OFF_REASON_TEXT: Record<OffReason, string> = {
  'not-configured': 'No server in this build',
  'not-linked': 'Not linked yet',
  removed: 'Removed from your account',
  paused: 'Paused by you',
  'no-sites': 'No site turned on',
  killed: 'Paused by Awaitful',
};

/** Why a tab answering has no line, or why its line is down, in words. */
export const LINE_REASON_TEXT: Record<NoLine | LineHeld, string> = {
  killed: 'paused by Awaitful',
  gated: 'not open to this account yet',
  unlinked: 'Awaitful does not see this browser as linked',
  revoked: 'this browser was removed from your account',
  'no-ad': 'nothing to show right now',
  unreachable: 'Awaitful did not answer',
  'not-linked': 'not linked yet',
  paused: 'you paused sponsored lines',
  'site-off': 'site turned off',
  'coding-page': 'a coding page, not the chat',
  'another-tab': 'another tab has the line',
  'page-refused': 'the page would not take it',
  'site-paused': 'paused on this site by Awaitful',
  'no-chat-box': 'no chat box on screen',
  covered: 'something on the page is in the way',
  'too-narrow': 'the chat box is too narrow',
  'out-of-view': 'not in view',
  'no-room': 'the space above the chat box did not fit this page',
};

/** The last time this browser asked the server anything, and how it went. */
export interface LastCheck {
  at: number;
  /** `server-error`: Awaitful answered with an error. `unreachable`: no answer came back at all. */
  result: 'reachable' | 'unreachable' | 'server-error' | 'revoked';
  /** The HTTP status, for a server error. */
  status?: number | undefined;
}

/** What the watcher in one open AI chat tab last said. */
export type TabState =
  | 'answering'
  | 'idle'
  /** Not in view, so not being looked at. */
  | 'background'
  /** The browser put the tab to sleep, or it was too busy to answer: its watcher carries on when it wakes. */
  | 'asleep'
  /** Its page is still loading: the watcher starts when it is done. */
  | 'loading'
  /** No watcher there: the tab was open before its site was turned on. */
  | 'not-watching';

export function tabStateOf(state: AnswerState | 'asleep' | 'loading' | null): TabState {
  if (state === 'asleep' || state === 'loading') return state;
  if (!state) return 'not-watching';
  if (!state.visible) return 'background';
  return state.answering ? 'answering' : 'idle';
}

export interface DiagnosticsInput {
  version: string;
  userAgent: string;
  serverUrl: string;
  /** Whether this browser holds a device token: what "linked" means here, whatever the server said last. */
  linked: boolean;
  /** Without one: whether it went because Awaitful refused it, the browser having been removed from the account. */
  removed?: boolean | undefined;
  /** The AI chat sites turned on. */
  sitesOn: readonly SiteId[];
  /** Each open tab on a site that is on: its site and state, never its address or title. */
  tabs: ReadonlyArray<{ site: SiteId; state: TabState }>;
  lastCheck?: LastCheck | undefined;
  /** What the background says about the line, when it has answered. */
  line?: LineStatus | null | undefined;
  /** Whether the debug log is on. */
  debug: boolean;
  /** Whether the person paused sponsored lines in this browser. */
  paused: boolean;
}

export function extensionState(
  input: Pick<DiagnosticsInput, 'serverUrl' | 'linked' | 'removed' | 'paused' | 'sitesOn' | 'line'>,
): ExtensionState {
  if (!input.serverUrl) return { state: 'off', reason: 'not-configured' };
  if (!input.linked) return { state: 'off', reason: input.removed ? 'removed' : 'not-linked' };
  if (input.paused) return { state: 'off', reason: 'paused' };
  if (input.sitesOn.length === 0) return { state: 'off', reason: 'no-sites' };
  if (input.line?.killed) return { state: 'off', reason: 'killed' };
  return { state: 'on' };
}

/**
 * What the line is doing, across the chat tabs the background has heard from, most telling first: up
 * somewhere, down somewhere and why, wanted somewhere and why not, why a last answer had none, or
 * waiting for an answer.
 */
export function lineText(tabs: readonly TabLine[], nameOf: (site: SiteId) => string): string {
  const showing = tabs.find(tab => tab.state === 'showing');
  if (showing) return `Up in ${nameOf(showing.site)}`;
  const held = tabs.find(tab => tab.state === 'held');
  if (held) return `Down in ${nameOf(held.site)}: ${held.reason ? LINE_REASON_TEXT[held.reason] : 'starting'}`;
  const wanted = tabs.find(tab => tab.state === 'answering');
  if (wanted) return wanted.reason ? `None in ${nameOf(wanted.site)}: ${LINE_REASON_TEXT[wanted.reason]}` : `Starting in ${nameOf(wanted.site)}`;
  const last = tabs.find(tab => tab.state === 'idle' && tab.reason !== undefined);
  if (last?.reason) return `None in ${nameOf(last.site)}'s last answer: ${LINE_REASON_TEXT[last.reason]}`;
  return 'Shows while an AI answers';
}

/**
 * How the last send of events went, at `time` (already formatted for the reader), as the phrase that
 * follows how many are waiting: "3 waiting · sent at 10:20 PM".
 */
export function describeSend(send: LastSend, time: string): string {
  switch (send.result) {
    case 'sent':
      return `sent at ${time}`;
    case 'server-error':
      return `error at ${time}${send.status ? ` (${send.status})` : ''}`;
    case 'unreachable':
      return `no answer at ${time}`;
  }
}

/**
 * A moment, as the phrase that follows what happened then: "at 10:20 PM" on the day of `now`, and with
 * its day before that, "Oct 26 at 10:20 PM", for a moment kept from another day. `time` and `day`
 * format a moment for the reader.
 */
export function momentText(at: number, now: number, time: (at: number) => string, day: (at: number) => string): string {
  return new Date(at).toDateString() === new Date(now).toDateString() ? `at ${time(at)}` : `${day(at)} at ${time(at)}`;
}

/**
 * Where the AI chat sites' settings came from, as a line, and a second where it applies: built in, or a
 * version from Awaitful, and how the last ask for them went, `when` it was (momentText: the copy is kept
 * through restarts, so the last ask can be days old); then the sites this version cannot use Awaitful's
 * for. A browser not linked, or with its lines paused, asks nothing, so it says when it next will.
 * Never a selector.
 */
export function describeSiteSettings(
  settings: SiteSettingsStatus | undefined,
  browser: { linked: boolean; paused: boolean },
  when: (at: number) => string,
  nameOf: (site: SiteId) => string,
): string[] {
  const lines = [settingsSource(settings, browser, when)];
  const builtInFor = settings?.newer ? [] : (settings?.builtInFor ?? []);
  if (builtInFor.length > 0) lines.push(`Built in for ${names(builtInFor.map(nameOf))}: this version cannot use Awaitful's`);
  return lines;
}

/** Where the settings in use came from, how the last ask for them went, and when the next will be if not at its next chance. */
function settingsSource(
  settings: SiteSettingsStatus | undefined,
  browser: { linked: boolean; paused: boolean },
  when: (at: number) => string,
): string {
  if (settings?.newer) return "Built in: Awaitful's need a newer version of the extension";
  const version = settings?.version;
  const source = version === undefined ? 'Built in' : `Version ${version} from Awaitful`;
  const until = !browser.linked ? 'once this browser is linked' : browser.paused ? 'once sponsored lines are back on' : undefined;
  const check = settings?.lastCheck;
  if (!check) return until ? `${source} · checked ${until}` : source;
  const last = `${source} · ${lastAsk(check, version !== undefined, when(check.at))}`;
  return until ? `${last} · checked again ${until}` : last;
}

/** How the last ask for the site settings went, after where the settings in use came from. */
function lastAsk(check: NonNullable<SiteSettingsStatus['lastCheck']>, fromAwaitful: boolean, when: string): string {
  switch (check.result) {
    case 'fetched':
    case 'none':
      return `checked ${when}`;
    case 'refused':
      return fromAwaitful ? `what came ${when} could not be used` : `what Awaitful sent ${when} could not be used`;
    case 'server-error':
      return `error ${when}${check.status ? ` (${check.status})` : ''}`;
    case 'unreachable':
      return `no answer ${when}`;
  }
}

/** "Gemini", "Gemini and Grok", "ChatGPT, Gemini and Grok". */
function names(list: readonly string[]): string {
  return list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** How the last check went, in words, at `time` (already formatted for the reader, as "10:20 PM"). */
export function describeCheck(check: LastCheck, time: string): string {
  switch (check.result) {
    case 'reachable':
      return `Reached at ${time}`;
    case 'revoked':
      return `Said at ${time} that this browser was removed`;
    case 'server-error':
      return `Error at ${time}${check.status ? ` (${check.status})` : ''}`;
    case 'unreachable':
      return `No answer at ${time}`;
  }
}

/**
 * The browser and system this is, read from the user agent, for the report alone: it is never sent
 * anywhere unless a developer pastes the report into a message.
 */
export function describeBrowser(userAgent: string): string {
  const version = (re: RegExp) => userAgent.match(re)?.[1];
  const browser =
    (version(/Edg\/(\d+)/) && `Edge ${version(/Edg\/(\d+)/)}`) ||
    (version(/OPR\/(\d+)/) && `Opera ${version(/OPR\/(\d+)/)}`) ||
    (version(/Firefox\/(\d+)/) && `Firefox ${version(/Firefox\/(\d+)/)}`) ||
    (version(/Chrome\/(\d+)/) && `Chrome ${version(/Chrome\/(\d+)/)}`) ||
    'Unknown browser';
  const system =
    /Mac OS X/.test(userAgent) ? 'macOS'
    : /Windows/.test(userAgent) ? 'Windows'
    : /CrOS/.test(userAgent) ? 'ChromeOS'
    : /Android/.test(userAgent) ? 'Android'
    : /Linux/.test(userAgent) ? 'Linux'
    : 'an unknown system';
  return `${browser} on ${system}`;
}

/** The server's host, which is all the report needs to say where this build points. */
export function serverHost(serverUrl: string): string {
  if (!serverUrl) return 'none';
  try {
    return new URL(serverUrl).host;
  } catch {
    return 'invalid';
  }
}

/** The report a developer copies for support: states, reasons, counts and versions only, never content. */
export function diagnosticsReport(input: DiagnosticsInput): string {
  const state = extensionState(input);
  const check = input.lastCheck;
  const line = input.line;
  return JSON.stringify(
    {
      extension: input.version,
      browser: describeBrowser(input.userAgent),
      server: serverHost(input.serverUrl),
      linked: input.linked,
      state: state.state,
      ...(state.state === 'off' ? { reason: state.reason } : {}),
      sites: [...input.sitesOn],
      tabs: input.tabs.map(tab => ({ site: tab.site, state: tab.state })),
      ...(line
        ? {
            line: {
              tabs: line.tabs.map(tab => ({ site: tab.site, state: tab.state, ...(tab.reason ? { reason: tab.reason } : {}) })),
              killed: line.killed,
              pendingEvents: line.pendingEvents,
              ...(line.lastSend
                ? {
                    lastSend: {
                      at: new Date(line.lastSend.at).toISOString(),
                      result: line.lastSend.result,
                      ...(line.lastSend.status ? { status: line.lastSend.status } : {}),
                    },
                  }
                : {}),
            },
          }
        : {}),
      ...(line?.siteSettings ? { siteSettings: siteSettingsReport(line.siteSettings) } : {}),
      debug: input.debug,
      paused: input.paused,
      ...(check
        ? {
            lastCheck: {
              at: new Date(check.at).toISOString(),
              result: check.result,
              ...(check.status ? { status: check.status } : {}),
            },
          }
        : {}),
    },
    null,
    2,
  );
}

/** The site settings for the report: their version, the sites paused or built in, and the last ask. Never a selector. */
function siteSettingsReport(settings: SiteSettingsStatus) {
  const check = settings.lastCheck;
  return {
    ...(settings.version !== undefined ? { version: settings.version } : {}),
    paused: [...settings.paused],
    builtInFor: [...settings.builtInFor],
    newer: settings.newer,
    ...(check
      ? { lastCheck: { at: new Date(check.at).toISOString(), result: check.result, ...(check.status ? { status: check.status } : {}) } }
      : {}),
  };
}

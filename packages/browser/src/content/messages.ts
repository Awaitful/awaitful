import type { SiteId } from '@awaitful/shared';
import type { AnswerState } from './watch';

/**
 * What the watcher on a chat page and the extension's own pages say to each other. Nothing leaves
 * the browser: these travel between the extension's own scripts, and no web page can send or read them.
 */

/** Asked of a tab ("what is your state?") and pushed by a tab when its state changes. */
export const ANSWER_STATE = 'awaitful:answer-state';
/** Sent to every tab when sites are turned off: a watcher stops only if its own site is named. */
export const STOP_WATCHING = 'awaitful:stop-watching';
/**
 * Asked of the background by a watcher, as it starts and each time its tab comes into view: is my site
 * still on, and what do I look for there?
 */
export const MAY_WATCH = 'awaitful:may-watch';

/**
 * The background's answer to MAY_WATCH: no, or yes with the markers to look for. The page script holds
 * none of its own: they come from the background each time it asks (src/sites/builtIn.ts, or
 * Awaitful's correction of them).
 */
export type MayWatchReply = false | { markers: string[] };

/**
 * Sent to a site's open chat tabs when Awaitful changed the markers for it: each watcher asks again
 * (MAY_WATCH) and takes the new ones from the answer. It carries nothing itself.
 */
export const WATCH_AGAIN = 'awaitful:watch-again';

export type AnswerStateMessage = { type: typeof ANSWER_STATE } & AnswerState;
export interface StopWatchingMessage {
  type: typeof STOP_WATCHING;
  sites: SiteId[];
}

/**
 * What a watcher says, rebuilt from its two booleans as it leaves the page (src/content/run.ts builds
 * every message and reply with these), so nothing else can ride along however the state object grows.
 */
export function wireState(state: AnswerState): AnswerState {
  return { answering: state.answering === true, visible: state.visible === true };
}

export function answerStateMessage(state: AnswerState): AnswerStateMessage {
  return { type: ANSWER_STATE, ...wireState(state) };
}

export function isAnswerState(value: unknown): value is AnswerState {
  const state = value as Partial<AnswerState> | null;
  return typeof state?.answering === 'boolean' && typeof state.visible === 'boolean';
}

export function isAnswerStateMessage(value: unknown): value is AnswerStateMessage {
  return (value as { type?: unknown } | null)?.type === ANSWER_STATE && isAnswerState(value);
}

/**
 * The markers in a MAY_WATCH reply, copied, or undefined when it is not a yes with a list of text. Only
 * the background can answer, and it checks every marker before it does; this checks the shape alone.
 */
export function markersOf(reply: unknown): string[] | undefined {
  const markers = (reply as { markers?: unknown } | null)?.markers;
  if (!Array.isArray(markers)) return undefined;
  const copy: unknown[] = [...markers];
  return copy.some(marker => typeof marker !== 'string') ? undefined : (copy as string[]);
}

export function isMessageOfType(value: unknown, type: string): boolean {
  return (value as { type?: unknown } | null)?.type === type;
}

/** Whether a stop message names this site. A stop that names no sites stops nothing. */
export function stopsSite(value: unknown, site: SiteId): boolean {
  const message = value as Partial<StopWatchingMessage> | null;
  return message?.type === STOP_WATCHING && Array.isArray(message.sites) && message.sites.includes(site);
}

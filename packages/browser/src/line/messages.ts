/**
 * What the background and a chat page's sponsored line say to each other. Like the watcher's messages
 * (src/content/messages.ts), these travel between the extension's own scripts: no web page can send or
 * read them. The background rebuilds every report it hears from closed values and a bounded number, so
 * nothing else can reach it from a page.
 */

/** Background to a tab: show this line above the chat box. */
export const LINE_SHOW = 'awaitful:line-show';
/** Background to a tab: take the line down. */
export const LINE_HIDE = 'awaitful:line-hide';
/** A tab to the background: what happened to the line it was given. */
export const LINE_REPORT = 'awaitful:line-report';

/** A paid line, or the house message that serves when nothing is bidding, which earns nothing. */
export type LineKind = 'sponsored' | 'house';

/** Why a line is down while its answer is still being written. */
export type LineHeld =
  /** No chat box on screen to sit above. */
  | 'no-chat-box'
  /** Something of the page is where the line would be: the conversation, a menu, a dialog. */
  | 'covered'
  /** The chat box is narrower than a line can be read at. */
  | 'too-narrow'
  /** The tab, or the top of the chat box, is not in view. */
  | 'out-of-view'
  /** The room made above the chat box did not fit this page, so the line stays down for this answer. */
  | 'no-room';

export const LINE_HELD: readonly LineHeld[] = ['no-chat-box', 'covered', 'too-narrow', 'out-of-view', 'no-room'];

/**
 * One way the site lays out its chat box, as the line uses it (SiteLayout in @awaitful/shared, which the
 * background reads from src/sites/builtIn.ts or Awaitful's correction of it). Where a room's strip goes,
 * before or after its target, is the inserted styles' business alone, so it never reaches the page.
 */
export interface LineLayout {
  chatBox: readonly string[];
  room?: { target: string } | undefined;
  free?: { within: string; except?: readonly string[] | undefined } | undefined;
  seeThrough?: readonly string[] | undefined;
}

export interface LineShowMessage {
  type: typeof LINE_SHOW;
  /** The impression this line belongs to. Every report about it names it. */
  impression: string;
  /** The advertiser's line, as served. */
  line: string;
  kind: LineKind;
  /**
   * The advertiser's icon, as a `data:` image the server made, or on the house message Awaitful's own
   * mark (src/background/awaitfulMark.ts): never an address to load.
   */
  icon?: string | undefined;
  /** Whose the icon is: the advertiser's name, or on the house message Awaitful's. */
  brand?: string | undefined;
  /** Whether clicking the line opens something. */
  link: boolean;
  /** Say what the line does in the page's console, prefixed [awaitful]. Off unless switched on. */
  debug: boolean;
  /** The styles inside the line's shadow root (src/background/lineStyles.ts), which the line itself does not hold. */
  css: string;
  /**
   * Where the line goes on this site, and how it tells the site's theme: the same for the whole
   * impression. Flat fields rather than one object, so the line's bundle never names a property a
   * page's element would answer with its own attribute. `layoutKey` names this set: the room's styles
   * the background inserted for it apply only to a line that carries the same key.
   */
  layoutKey: string;
  layouts: readonly LineLayout[];
  dark: readonly string[];
  followsSystem: readonly string[];
}

export interface LineHideMessage {
  type: typeof LINE_HIDE;
  /** The impression to take down; absent, whichever line is up. */
  impression?: string | undefined;
}

/** The most a single report of time in view may claim; the background clamps again. */
export const MAX_SEEN_MS = 2000;

export type LineReport =
  /** The line is up: placed, and nothing of the page is where it is. Said each time it comes back up. */
  | { type: typeof LINE_REPORT; impression: string; kind: 'shown' }
  /** More time in view, in whole milliseconds, while shown and while its tab is in view. */
  | { type: typeof LINE_REPORT; impression: string; kind: 'seen'; visibleMs: number }
  /** The line is down for now, and why. */
  | { type: typeof LINE_REPORT; impression: string; kind: 'held'; reason: LineHeld }
  /** A person clicked it: a trusted click, never one a script made. */
  | { type: typeof LINE_REPORT; impression: string; kind: 'clicked' };

/** A report rebuilt from what was received, or undefined when it is not one. */
export function lineReportOf(value: unknown): LineReport | undefined {
  const report = value as Partial<{ type: unknown; impression: unknown; kind: unknown; visibleMs: unknown; reason: unknown }> | null;
  if (report?.type !== LINE_REPORT || typeof report.impression !== 'string' || report.impression.length === 0) return undefined;
  const impression = report.impression;
  switch (report.kind) {
    case 'shown':
      return { type: LINE_REPORT, impression, kind: 'shown' };
    case 'clicked':
      return { type: LINE_REPORT, impression, kind: 'clicked' };
    case 'seen': {
      const ms = report.visibleMs;
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return undefined;
      return { type: LINE_REPORT, impression, kind: 'seen', visibleMs: Math.max(0, Math.min(Math.round(ms), MAX_SEEN_MS)) };
    }
    case 'held': {
      const reason = report.reason as LineHeld;
      return LINE_HELD.includes(reason) ? { type: LINE_REPORT, impression, kind: 'held', reason } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * A show message as the line received it, or undefined when it is not one. Only the background can send
 * one, and it checks every selector before it does; this checks shapes alone, and copies what it keeps.
 */
export function lineShowOf(value: unknown): LineShowMessage | undefined {
  const show = value as Partial<Record<keyof LineShowMessage, unknown>> | null;
  if (show?.type !== LINE_SHOW || typeof show.impression !== 'string' || typeof show.line !== 'string') return undefined;
  if (typeof show.css !== 'string' || typeof show.layoutKey !== 'string') return undefined;
  if (show.kind !== 'sponsored' && show.kind !== 'house') return undefined;
  const layouts = layoutsOf(show.layouts);
  const dark = stringsOf(show.dark);
  const followsSystem = stringsOf(show.followsSystem);
  if (!layouts || !dark || !followsSystem) return undefined;
  return {
    type: LINE_SHOW,
    impression: show.impression,
    line: show.line,
    kind: show.kind,
    icon: typeof show.icon === 'string' && show.icon.startsWith('data:image/') ? show.icon : undefined,
    brand: typeof show.brand === 'string' ? show.brand : undefined,
    link: show.link === true,
    debug: show.debug === true,
    css: show.css,
    layoutKey: show.layoutKey,
    layouts,
    dark,
    followsSystem,
  };
}

/** A list of text, copied, or undefined when it is anything else. */
function stringsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const copy: unknown[] = [...value];
  return copy.some(item => typeof item !== 'string') ? undefined : (copy as string[]);
}

function layoutsOf(value: unknown): LineLayout[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const layouts = [...value].map(layoutOf);
  return layouts.some(layout => layout === undefined) ? undefined : (layouts as LineLayout[]);
}

/** One layout rebuilt from its closed shape, or undefined when any part of it is not that shape. */
function layoutOf(value: unknown): LineLayout | undefined {
  const layout = value as Partial<Record<keyof LineLayout, unknown>> | null;
  const chatBox = stringsOf(layout?.chatBox);
  if (!layout || !chatBox) return undefined;
  const room = layout.room as { target?: unknown } | null | undefined;
  const free = layout.free as { within?: unknown; except?: unknown } | null | undefined;
  if (room !== undefined && typeof room?.target !== 'string') return undefined;
  if (free !== undefined && typeof free?.within !== 'string') return undefined;
  const except = free?.except === undefined ? undefined : stringsOf(free.except);
  const seeThrough = layout.seeThrough === undefined ? undefined : stringsOf(layout.seeThrough);
  if ((free?.except !== undefined && !except) || (layout.seeThrough !== undefined && !seeThrough)) return undefined;
  return {
    chatBox,
    ...(room ? { room: { target: room.target as string } } : {}),
    ...(free ? { free: { within: free.within as string, ...(except ? { except } : {}) } } : {}),
    ...(seeThrough ? { seeThrough } : {}),
  };
}

/** A hide message as the line received it, or undefined when it is not one. */
export function lineHideOf(value: unknown): LineHideMessage | undefined {
  const hide = value as Partial<LineHideMessage> | null;
  if (hide?.type !== LINE_HIDE) return undefined;
  return { type: LINE_HIDE, impression: typeof hide.impression === 'string' ? hide.impression : undefined };
}

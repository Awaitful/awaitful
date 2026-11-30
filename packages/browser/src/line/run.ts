import { siteForHost } from '../sites';
import { drawLine, type Box, type LineDocument, type LineView } from './draw';
import {
  LINE_REPORT,
  lineHideOf,
  lineShowOf,
  type LineHeld,
  type LineLayout,
  type LineReport,
  type LineShowMessage,
} from './messages';
import { LINE_ROOM } from './size';

/** A message listener as the extension runtime calls it. */
export type LineListener = (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean;

/** What the line needs from the page and the extension, so a test can give it stand-ins. */
export interface LineHost {
  /** The page's hostname: the only part of its address the line reads. */
  pageHostname: string;
  doc: LineDocument &
    Pick<
      Document,
      'elementsFromPoint' | 'querySelector' | 'querySelectorAll' | 'visibilityState' | 'addEventListener' | 'removeEventListener'
    >;
  /** The page's window: its height, the system's light or dark setting, its frames and when it resizes. */
  view: Pick<
    Window,
    'innerHeight' | 'matchMedia' | 'addEventListener' | 'removeEventListener' | 'requestAnimationFrame' | 'cancelAnimationFrame'
  >;
  /** One per page (per extension world): set while a line can be shown here. */
  marker: { awaitfulLine?: boolean };
  /** False once the extension that started this line was updated or removed. */
  alive: () => boolean;
  send: (report: LineReport) => void;
  onMessage: { addListener: (listener: LineListener) => void; removeListener: (listener: LineListener) => void };
  /** Milliseconds from a steady clock, which never goes back. */
  now: () => number;
  /** Says what the line does, prefixed [awaitful], when the debug log is on. */
  log: (...parts: unknown[]) => void;
}

/** How often the line checks that nothing of the page is where it is, while it is up. */
export const CHECK_EVERY_MS = 250;
/** Two checks further apart than this were not watched in between (the tab was busy or not drawn): that time never counts. */
export const MAX_GAP_MS = 2 * CHECK_EVERY_MS;
/** The narrowest chat box a line is shown above: narrower, and the line could not be read. */
export const MIN_WIDTH = 320;
/** Time in view is reported once it adds up to this much. */
export const REPORT_EVERY_MS = 1000;
/** How long a line takes to fade out before it is removed. */
export const FADE_MS = 200;
/**
 * How long the room above the chat box may be open, with something of the page under the line's spot,
 * before the line has once gone up in it. Past this the room is in the wrong place on this page (a
 * site that changed its layout, say): it closes, and the line stays down for the rest of the answer
 * rather than leave the page moved for nothing. Only time watched counts, never while the tab is out
 * of view.
 */
export const ROOM_TRIAL_MS = 2000;
/** The same, for time with something of the page drawn over the line's spot, which may be a menu the person opened. */
export const COVERED_TRIAL_MS = 10_000;
/** A second click this soon after the first is the same click: a double-click opens one tab, not two. */
export const CLICK_GAP_MS = 1000;
/** How far inside the line's edges the page is checked, down; across, the line's rounded ends are left out. */
const INSET = 4;
/** The most two of the points checked across the line are apart, so nothing wider, under the line or over it, sits between them unseen. */
const CHECK_STEP = 24;

/** Where the line goes: above this chat box, in this layout, at these coordinates. */
interface Placed {
  layout: LineLayout;
  chatBox: Element;
  left: number;
  top: number;
  width: number;
}

/** Where the line would go, or why it cannot go there now. */
type Spot = { held: LineHeld } | Placed;

/** What the page has where the line is put up: nothing of its own, something drawn over the line, or something under it. */
type Found = 'clear' | 'over' | 'under';

interface Showing {
  show: LineShowMessage;
  view: LineView;
  /** The animation frame waiting to run. */
  frame: number | undefined;
  /** When the page was last checked, and whether something asked for a check before the next one is due. */
  checkedAt: number;
  due: boolean;
  /** The chat box the line was last placed above, which it follows between checks, the layout it was placed in, and where. */
  chatBox: Element | undefined;
  layout: LineLayout | undefined;
  placed: { left: number; top: number; width: number };
  /** Whether the last check found where the line goes (in view, a chat box on screen): the time since then was watched. */
  watched: boolean;
  /** Whether the line was shown at the last check. */
  shown: boolean;
  /** Time in view not reported yet. */
  unreported: number;
  /** Why the line is down, as last reported. */
  held: LineHeld | undefined;
  roomOpen: boolean;
  /** Time watched since the room opened with something under the line's spot, and with something over it (ROOM_TRIAL_MS). */
  trial: { under: number; over: number };
  /** The room did not fit this page: closed for the rest of this line. */
  roomFailed: boolean;
  /** When the line was last clicked. */
  clickedAt: number | undefined;
}

/** The layouts and theme markers the line goes by, as the background last gave them for a new line. */
interface Drawn {
  layoutKey: string;
  layouts: readonly LineLayout[];
  dark: readonly string[];
  followsSystem: readonly string[];
}

/**
 * Starts the line on this page if it is one of the AI chat sites and none is here yet: true when it
 * started. It waits for the background to say what to show, shows it above the chat box while nothing
 * of the page is where it is, reports what happens to it, and takes it down when told.
 *
 * What it learns from the page is where things are and which element is at a point, never what
 * anything says: the chat box's position, whether the target of the room made for it names one element
 * alone, which holds the chat box, and at points across the line, which elements the page's
 * own hit testing finds there, and whether the first that is not an empty layer to look beneath
 * (`seeThrough`) is empty space: a container of the chat box or of the room made for the line, or
 * space the page leaves free and, where the site says so, not part of a turn, a button or the chat
 * box's own layer (plain selectors the background sends with each line, through `matches` and
 * `closest`). It holds none of its own: they are the site's built-in ones (src/sites/builtIn.ts), or
 * Awaitful's correction of them.
 */
export function runLine(host: LineHost): boolean {
  if (host.marker.awaitfulLine) return false;
  // Its own check of where it is: the background puts it only into a chat tab, but the extension can
  // reach the Awaitful website's tabs too (its server is a host permission), and no line goes there.
  if (!siteForHost(host.pageHostname)) return false;
  host.marker.awaitfulLine = true;

  let current: Showing | undefined;
  /** Where the line goes, from the last new line's show: each line keeps the set it started with. */
  let drawn: Drawn = { layoutKey: '', layouts: [], dark: [], followsSystem: [] };
  /**
   * The layouts whose room the line has gone up in on this page: known to fit, they are not tried
   * again. Kept by the layouts' own objects, which are kept while their key holds, and forgotten with
   * them when a new set arrives.
   */
  let fits = new Set<LineLayout>();

  // A line an earlier run of the extension left on the page: Firefox removes an updated or reloaded
  // extension's scripts and styles but not what they drew, and this run's styles would draw it again.
  for (let left = 0, old = found('awaitful-line'); old && left < 10; left++, old = found('awaitful-line')) old.remove();

  function onMessage(message: unknown, _sender: unknown, sendResponse: (response: unknown) => void): boolean {
    if (!host.alive()) {
      stopAll();
      return false;
    }
    const show = lineShowOf(message);
    if (show) {
      start(show);
      sendResponse(true);
      return false;
    }
    const hide = lineHideOf(message);
    if (hide && current && (hide.impression === undefined || hide.impression === current.show.impression)) {
      stop();
      sendResponse(true);
    }
    return false;
  }

  function start(show: LineShowMessage): void {
    if (current && current.show.impression !== show.impression) stop();
    if (current) {
      // The same line filled in again: it keeps the set it started with, and that set's key.
      current.show = show;
      current.view.fill({ ...show, layoutKey: drawn.layoutKey });
      return;
    }
    // A new line takes the set it was sent with, unless it is the set the page already has. The same
    // impression filled in again (above) keeps the set it started with.
    if (show.layoutKey !== drawn.layoutKey) {
      drawn = { layoutKey: show.layoutKey, layouts: show.layouts, dark: show.dark, followsSystem: show.followsSystem };
      fits = new Set();
    }
    // A click counts for the line clicked, and only while it is the current one: never for another
    // that replaced it while it faded out.
    const view: LineView = drawLine(host.doc, () => {
      if (current?.view === view) clicked();
    });
    view.fill(show);
    const now = host.now();
    current = {
      show,
      view,
      frame: undefined,
      checkedAt: now,
      due: false,
      chatBox: undefined,
      layout: undefined,
      placed: { left: 0, top: 0, width: 0 },
      watched: false,
      shown: false,
      unreported: 0,
      held: undefined,
      roomOpen: false,
      trial: { under: 0, over: 0 },
      roomFailed: false,
      clickedAt: undefined,
    };
    host.doc.addEventListener('visibilitychange', onVisibility);
    host.doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    host.view.addEventListener('resize', onResize);
    if (show.debug) host.log('show', show.impression, show.kind);
    // The first check opens the room above the chat box; the line goes up once it has opened.
    look(now);
    if (current) current.frame = host.view.requestAnimationFrame(frame);
  }

  /**
   * Every frame while the line is on the page and its tab is drawn: a full check when one is due, and
   * otherwise keeping up with the chat box. Timed by the one clock everything here uses.
   */
  function frame(): void {
    const showing = current;
    if (!showing) return;
    showing.frame = host.view.requestAnimationFrame(frame);
    const now = host.now();
    if (showing.due || now - showing.checkedAt >= CHECK_EVERY_MS) look(now);
    else if (showing.shown) follow(showing);
  }

  function onVisibility(): void {
    look(host.now());
  }

  function onScroll(): void {
    // In room made in the chat box's own container, a scroll moves nothing under a line that is up, and
    // follow() catches the chat box itself moving: only a line over free space, or one that is down,
    // needs a check at once.
    if (current && !(current.shown && current.layout?.room !== undefined)) current.due = true;
  }

  function onResize(): void {
    if (current) current.due = true;
  }

  /** Checks where the chat box is and what is where the line goes; shows or holds the line, and counts its time in view. */
  function look(now: number): void {
    const showing = current;
    if (!showing) return;
    if (!host.alive()) {
      stopAll();
      return;
    }
    const since = now - showing.checkedAt;
    showing.checkedAt = now;
    showing.due = false;
    const wasShown = showing.shown;

    const spot = find();
    if ('held' in spot) {
      showing.watched = false;
      hold(showing, spot.held);
      return;
    }
    // Time since the last check was watched only if that check, too, found where the line goes.
    const watched = showing.watched && since <= MAX_GAP_MS;
    showing.watched = true;
    if (showing.roomFailed) {
      hold(showing, 'no-room');
      return;
    }
    showing.chatBox = spot.chatBox;
    if (spot.layout.room && !showing.roomOpen) {
      // Room goes in the chat box's own container (sites/README.md), and nowhere else: a target that
      // names any other element as well, or one that does not hold the chat box, would move the page
      // for nothing. Its room is not made, or no longer, and stays shut for the rest of this line.
      if (!only(spot.layout.room.target)?.contains(spot.chatBox)) {
        showing.roomFailed = true;
        showing.view.makeRoom(undefined);
        hold(showing, 'no-room');
        return;
      }
      // Open the room first, made in this layout's target alone; the line is placed there once it has
      // opened, at the next check.
      showing.roomOpen = true;
      showing.trial = { under: 0, over: 0 };
      showing.view.makeRoom(drawn.layouts.indexOf(spot.layout));
      showing.view.setRoom(true);
      return;
    }
    if (!spot.layout.room && showing.roomOpen) {
      // A layout that leaves space of its own needs none made: a room another layout opened closes.
      showing.roomOpen = false;
      showing.view.setRoom(false);
    }
    // Put the line up where it goes and check it there, all before the page is next drawn: if anything
    // is above it or under it, it comes down again in this same moment, so it is never seen covered.
    showing.view.place(spot.left, spot.top, spot.width);
    showing.layout = spot.layout;
    showing.placed = { left: Math.round(spot.left), top: Math.round(spot.top), width: Math.round(spot.width) };
    showing.view.setTheme(theme());
    showing.view.setShown(true);
    const there = what(spot, showing.view);
    if (there !== 'clear') {
      hold(showing, failsTrial(showing, spot, there, watched ? since : 0) ? 'no-room' : 'covered');
      return;
    }

    showing.shown = true;
    fits.add(spot.layout);
    showing.held = undefined;
    if (!wasShown) {
      report({ type: LINE_REPORT, impression: showing.show.impression, kind: 'shown' });
      return;
    }
    // Only time between two checks that both found the line shown counts, and only a gap that was watched.
    if (since > MAX_GAP_MS) return;
    showing.unreported += since;
    if (showing.unreported >= REPORT_EVERY_MS) {
      report({ type: LINE_REPORT, impression: showing.show.impression, kind: 'seen', visibleMs: Math.round(showing.unreported) });
      showing.unreported = 0;
    }
  }

  /**
   * Between checks, keep up with the chat box. One that moved by itself (it grew as the person typed,
   * say) gets a full check now, which places the line at its new spot and checks it there before it is
   * drawn; one that has gone gets a full check at the next frame. Over space the page leaves free, the
   * page can also grow into the line with nothing moving at all (an answer written downward, which the
   * page does not scroll): there the line's top edge, where that arrives, is checked at every frame,
   * and anything found there brings a full check at once.
   */
  function follow(showing: Showing): void {
    const chatBox = showing.chatBox;
    const box = chatBox?.getBoundingClientRect();
    if (!chatBox?.isConnected || !box || box.width === 0) {
      showing.due = true;
      return;
    }
    const { placed, layout } = showing;
    const moved =
      Math.round(box.left) !== placed.left || Math.round(box.top - LINE_ROOM) !== placed.top || Math.round(box.width) !== placed.width;
    if (moved) {
      look(host.now());
      return;
    }
    if (layout?.free === undefined) return;
    const spot: Placed = { layout, chatBox, left: placed.left, top: placed.top, width: placed.width };
    if (what(spot, showing.view, true) !== 'clear') look(host.now());
  }

  function hold(showing: Showing, reason: LineHeld): void {
    showing.view.setShown(false);
    showing.shown = false;
    // With no chat box to sit above, one too narrow, or a room that does not fit, the room closes too;
    // for the rest it stays, so a scroll or a switch of tabs does not move the page.
    if ((reason === 'no-chat-box' || reason === 'too-narrow' || reason === 'no-room') && showing.roomOpen) {
      showing.roomOpen = false;
      showing.view.setRoom(false);
    }
    if (showing.held === reason) return;
    showing.held = reason;
    report({ type: LINE_REPORT, impression: showing.show.impression, kind: 'held', reason });
  }

  /** Where the line goes above the chat box, or why it cannot go there now. */
  function find(): Spot {
    if (host.doc.visibilityState !== 'visible') return { held: 'out-of-view' };
    for (const layout of drawn.layouts) {
      const chatBox = firstOnScreen(layout.chatBox);
      if (!chatBox) continue;
      const box = chatBox.getBoundingClientRect();
      if (box.width < MIN_WIDTH) return { held: 'too-narrow' };
      const top = box.top - LINE_ROOM;
      if (top < 0) return { held: 'out-of-view' };
      return { layout, chatBox, left: box.left, top, width: box.width };
    }
    return { held: 'no-chat-box' };
  }

  /**
   * What the page has where the line is put up. At points across it, the page's own hit testing must
   * find the line itself first, so nothing of the page is drawn over it, and just under it, empty
   * space: where room is made, an element that holds the chat box or the element the room was made
   * in; where the page leaves space of its own, only that space (the free element's own area, what
   * holds it, or what is inside it but in none of its exceptions), never the chat box's own layer,
   * which floats over the conversation there. Anything else - a message, a menu, a dialog, a banner -
   * holds it down. The points are inside the line's own shape, its rounded ends left out, where it is
   * as drawn right now: three rows, across it at most CHECK_STEP apart, the middle among them (with
   * `topOnly`, only the top row, at its two ends and its middle). A line the page is not drawing at all
   * (its styles have not arrived) is as good as covered.
   */
  function what(spot: Placed, view: LineView, topOnly = false): Found {
    const { room, free, seeThrough } = spot.layout;
    const roomElement = room === undefined ? undefined : found(room.target);
    const freeElement = free === undefined ? undefined : found(free.within);
    const line = view.box();
    if (line.width === 0 || line.height === 0) return 'over';
    const end = line.height / 2;
    const span = Math.max(0, line.width - 2 * end);
    // An odd number of columns, so that one is at the middle of the line. The top edge alone, checked at
    // every frame between full checks, is where an answer written downward arrives, a block as wide as
    // the conversation: its two ends and its middle find it, and the next full check anything narrower.
    const columns = topOnly ? 3 : 2 * Math.ceil(span / (2 * CHECK_STEP)) + 1;
    const rows = topOnly ? [line.top + INSET] : [line.top + INSET, (line.top + line.bottom) / 2, line.bottom - INSET];
    for (let column = 0; column < columns; column++) {
      const x = columns === 1 ? line.left + end : line.left + end + (span * column) / (columns - 1);
      for (const y of rows) {
        const [top, ...beneath] = host.doc.elementsFromPoint(x, y);
        if (top !== view.element) return 'over';
        const under = firstShown(beneath, seeThrough);
        const empty =
          under !== undefined &&
          (free === undefined
            ? under.contains(spot.chatBox) || (roomElement !== undefined && under.contains(roomElement))
            : freeElement !== undefined && isFree(under, freeElement, free.except));
        if (!empty) return 'under';
      }
    }
    return 'clear';
  }

  /** The first of these elements that is not a layer the line looks beneath (`seeThrough`). */
  function firstShown(elements: readonly Element[], seeThrough: readonly string[] | undefined): Element | undefined {
    for (const element of elements) {
      if (seeThrough === undefined || !seeThrough.some(selector => isOne(element, selector))) return element;
    }
    return undefined;
  }

  /** Whether an element is one a selector finds. One the page's engine cannot read is taken as not. */
  function isOne(element: Element, selector: string): boolean {
    try {
      return element.matches(selector);
    } catch {
      return false;
    }
  }

  /**
   * Whether what the page has at a point is space it leaves free: the free element's own area or what
   * holds it, or, with exceptions, what is inside it but outside every one of them.
   */
  function isFree(under: Element, space: Element, except: readonly string[] | undefined): boolean {
    if (under.contains(space)) return true;
    if (except === undefined || !space.contains(under)) return false;
    return !except.some(selector => insideOf(under, selector));
  }

  /** Whether an element is, or is inside, one a selector finds. One the page's engine cannot read counts as inside. */
  function insideOf(element: Element, selector: string): boolean {
    try {
      return element.closest(selector) !== null;
    } catch {
      return true;
    }
  }

  /**
   * Whether the room has now failed its trial, and closes for the rest of this line: a room in a layout
   * the line has not yet gone up in on this page, open and in view long enough with something under the
   * line's spot (ROOM_TRIAL_MS), or over it (COVERED_TRIAL_MS). `watched` is the time since the last
   * check if it counts, else 0.
   */
  function failsTrial(showing: Showing, spot: Placed, there: Exclude<Found, 'clear'>, watched: number): boolean {
    // Where no room was made there is none to close: the line is simply down while the space is taken.
    if (!spot.layout.room || fits.has(spot.layout)) return false;
    if (there === 'under') showing.trial.under += watched;
    else showing.trial.over += watched;
    if (showing.trial.under < ROOM_TRIAL_MS && showing.trial.over < COVERED_TRIAL_MS) return false;
    showing.roomFailed = true;
    return true;
  }

  function firstOnScreen(selectors: readonly string[]): Element | undefined {
    for (const selector of selectors) {
      const element = found(selector);
      if (!element) continue;
      const box: Box = element.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < host.view.innerHeight) return element;
    }
    return undefined;
  }

  /** The first element a selector finds; one the page's engine cannot read finds nothing. */
  function found(selector: string): Element | undefined {
    try {
      return host.doc.querySelector(selector) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The element a selector finds when it finds that one alone: none when it finds none, more than one,
   * or the page's engine cannot read it. It takes the first two it finds, and never counts them.
   */
  function only(selector: string): Element | undefined {
    try {
      const [first, second] = host.doc.querySelectorAll(selector);
      return second === undefined ? first : undefined;
    } catch {
      return undefined;
    }
  }

  function theme(): 'light' | 'dark' {
    if (anyFound(drawn.dark)) return 'dark';
    if (anyFound(drawn.followsSystem) && host.view.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    return 'light';
  }

  function anyFound(selectors: readonly string[]): boolean {
    return selectors.some(selector => found(selector) !== undefined);
  }

  function clicked(): void {
    const showing = current;
    if (!showing?.shown) return;
    const now = host.now();
    if (showing.clickedAt !== undefined && now - showing.clickedAt < CLICK_GAP_MS) return;
    showing.clickedAt = now;
    report({ type: LINE_REPORT, impression: showing.show.impression, kind: 'clicked' });
  }

  function report(message: LineReport): void {
    // An extension that was updated or removed cannot be told anything: its calls throw. Everything comes down.
    if (!host.alive()) {
      stopAll();
      return;
    }
    if (current?.show.debug) host.log(message.kind, message.kind === 'held' ? message.reason : '');
    host.send(message);
  }

  function stop(): void {
    const showing = current;
    if (!showing) return;
    current = undefined;
    if (showing.frame !== undefined) host.view.cancelAnimationFrame(showing.frame);
    host.doc.removeEventListener('visibilitychange', onVisibility);
    host.doc.removeEventListener('scroll', onScroll, { capture: true });
    host.view.removeEventListener('resize', onResize);
    // Out of sight and the room closing at once; gone once both have finished.
    showing.view.setShown(false);
    showing.view.setRoom(false);
    setTimeout(() => showing.view.remove(), FADE_MS);
    if (showing.show.debug) host.log('hide', showing.show.impression);
  }

  /** The extension is gone: take everything down, listeners included. */
  function stopAll(): void {
    stop();
    host.onMessage.removeListener(onMessage);
    host.marker.awaitfulLine = false;
  }

  host.onMessage.addListener(onMessage);
  return true;
}

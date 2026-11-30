import type { SiteLayout } from '@awaitful/shared';
import { isPlainSelector } from '@awaitful/shared/site-recipes';
import { LINE_HEIGHT, LINE_ROOM } from '../line/size';

/**
 * The sponsored line's styles, in two parts, both kept here in the background's code, so the line's own
 * bundle (src/line), which the build checks string by string, holds no CSS at all:
 *
 * - The page's part: where the line's element sits, its colours and fades (`ELEMENT_CSS`), and the
 *   room above the chat box (`roomCss`). The background inserts them into a chat tab before the line
 *   first goes up there (lineTabs.ts), as the browser's own (`origin: 'USER'`) with every rule
 *   important, so neither the page's styles nor its content security policy can reach them.
 * - The line's own part (`LINE_CSS`): what is inside its closed shadow root. It travels with each show
 *   message, and the line adopts it as a stylesheet it constructs (src/line/draw.ts): a page cannot
 *   reach into a closed shadow root, and a browser does not apply the page part's rules there.
 *
 * Every page rule hangs off the line's element: with none on the page, the stylesheet does nothing at
 * all. The room is made where that element says (`data-awaitful-room-in`), open while it says so
 * (`data-awaitful-room`), and gone with it, so the page is never left with room for a line that is gone.
 * Every attribute the element carries for these rules is named `data-awaitful-`, which no selector
 * Awaitful's server sends may name (src/line/draw.ts).
 */

type Role = 'surface' | 'border' | 'hover' | 'press' | 'ink' | 'muted' | 'signal' | 'focus';

/** A colour from the website's design tokens (packages/shared/styles/primitives.css), copied, since a page cannot load them. */
export interface TokenColour {
  token: string;
  value: string;
  /**
   * How opaque. The border is laid over the line's own surface, and so are the hover and press
   * colours (`over`), so the line looks the same on every site's background.
   */
  alpha?: number;
}

/**
 * The line's colours in each theme. A test holds every value to the token it names. The accent marks
 * one signal per view, and the ad slot is one: the line is a bar tinted the website's green, a pale wash
 * in a light theme and a deep green in a dark one, which no chat site uses, so it never passes for the
 * site's own. Its text keeps the strong contrast of the website's ink and paper on it.
 */
export const PALETTE: Readonly<Record<'light' | 'dark', Readonly<Record<Role, TokenColour>>>> = {
  light: {
    surface: { token: '--accent-50', value: 'oklch(97% 0.030 145)' },
    border: { token: '--accent-200', value: 'oklch(88% 0.100 145)', alpha: 0.7 },
    hover: { token: '--accent-100', value: 'oklch(94% 0.055 145)' },
    press: { token: '--accent-200', value: 'oklch(88% 0.100 145)', alpha: 0.7 },
    ink: { token: '--ink-900', value: 'oklch(16% 0.006 145)' },
    muted: { token: '--ink-700', value: 'oklch(42% 0.006 145)' },
    signal: { token: '--accent-700', value: 'oklch(52% 0.170 145)' },
    focus: { token: '--accent-700', value: 'oklch(52% 0.170 145)' },
  },
  dark: {
    surface: { token: '--accent-950', value: 'oklch(24% 0.075 145)' },
    border: { token: '--accent-900', value: 'oklch(35% 0.115 145)', alpha: 0.9 },
    hover: { token: '--accent-900', value: 'oklch(35% 0.115 145)', alpha: 0.55 },
    press: { token: '--accent-900', value: 'oklch(35% 0.115 145)', alpha: 0.8 },
    ink: { token: '--paper-0', value: 'oklch(97% 0.005 145)' },
    muted: { token: '--paper-300', value: 'oklch(80% 0.008 145)' },
    signal: { token: '--accent-400', value: 'oklch(80% 0.190 140)' },
    focus: { token: '--accent-400', value: 'oklch(80% 0.190 140)' },
  },
};

/** How long the room takes to open or close; the line is removed only once it has closed (src/line/run.ts FADE_MS). */
export const ROOM_MS = 180;

/** The motion tokens (packages/shared/styles/motion.css). */
const EASE_OUT = 'cubic-bezier(0.19, 1, 0.22, 1)';
const EASE_IN_OUT = 'cubic-bezier(0.45, 0, 0.15, 1)';

/** How tall a line of the line's text is, and how wide the bar's border: together they centre its text. */
const TEXT_LINE = 20;
const BORDER = 1;
/** Where the text's line sits in the bar: its top, so the line is in the middle of the bar's height. */
const TEXT_TOP = (LINE_HEIGHT - 2 * BORDER - TEXT_LINE) / 2;

/** The system's own interface font: the line loads nothing, and a page may refuse fonts from elsewhere. */
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function colour({ value, alpha }: TokenColour): string {
  return alpha === undefined ? value : value.replace(/\)$/, ` / ${alpha})`);
}

/**
 * A colour laid over the line's surface, made opaque: what the surface shows through it, mixed as the
 * browser blends one colour over another, so a colour can change smoothly to it.
 */
function over(top: TokenColour, surface: TokenColour): string {
  return top.alpha === undefined ? top.value : `color-mix(in srgb, ${top.value} ${Math.round(top.alpha * 100)}%, ${colour(surface)})`;
}

function palette(theme: 'light' | 'dark'): string {
  const p = PALETTE[theme];
  return [
    `--awaitful-surface: ${colour(p.surface)} !important;`,
    `--awaitful-border: ${colour(p.border)} !important;`,
    `--awaitful-hover: ${over(p.hover, p.surface)} !important;`,
    `--awaitful-press: ${over(p.press, p.surface)} !important;`,
    `--awaitful-ink: ${colour(p.ink)} !important;`,
    `--awaitful-muted: ${colour(p.muted)} !important;`,
    `--awaitful-signal: ${colour(p.signal)} !important;`,
    `--awaitful-focus: ${colour(p.focus)} !important;`,
  ].join('\n  ');
}

/**
 * The line's element on the page: where it sits, exactly the chat box's width, its colours, and how it
 * fades in and out. It fades in where it stays, with no movement, so the line is checked where it will be
 * seen (src/line/run.ts); it sinks a little only as it fades out. The same on every site, and inserted
 * once per page.
 */
export const ELEMENT_CSS = `
awaitful-line {
  all: initial !important;
  ${palette('light')}
  position: fixed !important;
  z-index: 40 !important;
  left: calc(var(--awaitful-left, 0) * 1px) !important;
  top: calc(var(--awaitful-top, 0) * 1px) !important;
  width: calc(var(--awaitful-width, 0) * 1px) !important;
  height: ${LINE_HEIGHT}px !important;
  box-sizing: border-box !important;
  display: flex !important;
  align-items: center !important;
  padding: 0 !important;
  pointer-events: none !important;
  visibility: hidden !important;
  opacity: 0 !important;
  transform: translateY(4px) !important;
  transition: opacity 150ms ${EASE_OUT}, transform 150ms ${EASE_OUT}, visibility 0s linear 150ms !important;
  contain: layout style !important;
  /* The labels are in English, left to right, whatever the page's direction. */
  direction: ltr !important;
  unicode-bidi: isolate !important;
  color: var(--awaitful-ink) !important;
  font-family: ${FONT} !important;
  font-size: 13px !important;
  line-height: ${TEXT_LINE}px !important;
  -webkit-font-smoothing: antialiased !important;
  -moz-osx-font-smoothing: grayscale !important;
}
awaitful-line[data-awaitful-theme="dark"] {
  ${palette('dark')}
}
awaitful-line[data-awaitful-shown] {
  visibility: visible !important;
  opacity: 1 !important;
  transform: none !important;
  transition: opacity 200ms ${EASE_OUT}, visibility 0s !important;
}
@media (prefers-reduced-motion: reduce) {
  awaitful-line,
  awaitful-line[data-awaitful-shown] {
    transform: none !important;
    transition: none !important;
  }
}
`;

/**
 * The room above the chat box, for one set of a site's layouts (src/background/siteRecipes.ts): an empty
 * strip at the start or end of a layout's room target, which exists only while a line carrying that
 * set's key (`data-awaitful-key`) is on the page and has made its room in that layout
 * (`data-awaitful-room-in`, the layout's place in the set), and is the line's height and gap tall only
 * while the line keeps it open. The line makes it only once it has checked that the target names one
 * element of the page, which holds the chat box (src/line/run.ts): until then, and for a target that
 * fails, these rules style nothing at all. A sheet a page kept from another set, or from an earlier run
 * of the extension, matches no line and does nothing, so none is ever taken out. Each target is
 * checked again here, where it becomes part of a stylesheet: one that is not a plain selector is left
 * out, and its room never opens. A key that is not one this extension makes gives no rules at all.
 */
export function roomCss(layoutKey: string, layouts: readonly SiteLayout[]): string {
  if (!/^[0-9a-f]{8}$/.test(layoutKey)) return '';
  const line = `awaitful-line[data-awaitful-key="${layoutKey}"]`;
  return layouts
    .flatMap(({ room }, layout) =>
      room && isPlainSelector(room.target) && (room.at === 'start' || room.at === 'end') ? [{ ...room, layout }] : [],
    )
    .map(({ target, at, layout }) => {
      const made = `${line}[data-awaitful-room-in="${layout}"]`;
      const strip = `${target}::${at === 'start' ? 'before' : 'after'}`;
      return `
html:has(> ${made}) ${strip} {
  content: "" !important;
  display: block !important;
  flex: none !important;
  height: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  pointer-events: none !important;
  transition: height ${ROOM_MS}ms ${EASE_IN_OUT} !important;
}
html:has(> ${made}[data-awaitful-room]) ${strip} {
  height: ${LINE_ROOM}px !important;
}
@media (prefers-reduced-motion: reduce) {
  html:has(> ${made}) ${strip} {
    transition: none !important;
  }
}`;
    })
    .join('\n');
}

/** How long the dots take to come, one by one, and start again: one more every fifth of it. */
export const DOTS_MS = 2000;

/**
 * The line's own part: inside its shadow root, where nothing of the page's applies. The colours come
 * from its element (the page part), and so do its font and its fades.
 *
 * One bar the chat box's width, all of it a button: the advertiser's icon in its own shape, their line,
 * four dots that come one by one, and at the far end who shows it. The line is up only while the AI
 * answers, and the dots say so. Pointed at, a line that opens something deepens, underlines its text,
 * and trades its dots for an arrow. A line too long for the bar loses its dots first, then ends in an
 * ellipsis; the end label is never cut. Nothing inside the text's run fades by opacity or moves by a
 * transform of its own: either gives it a layer of its own, which Chrome draws over the ellipsis. The
 * dots change colour instead, and the arrow's path moves inside its box.
 */
export const LINE_CSS = `
.line {
  all: initial;
  visibility: inherit;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 100%;
  padding: 0 14px 0 8px;
  border: ${BORDER}px solid var(--awaitful-border);
  border-radius: 12px;
  background: var(--awaitful-surface);
  color: inherit;
  font: inherit;
  white-space: nowrap;
  cursor: default;
  pointer-events: auto;
  -webkit-user-select: none;
  user-select: none;
  outline: none;
  transition: background-color 100ms ease;
}
:host(:not([data-awaitful-shown])) .line {
  pointer-events: none;
}
:host(:not([data-awaitful-icon])) .line {
  padding-left: 14px;
}
:host([data-awaitful-link]) .line {
  cursor: pointer;
}
:host([data-awaitful-link]) .line:hover {
  background: var(--awaitful-hover);
}
:host([data-awaitful-link]) .line:active {
  background: var(--awaitful-press);
}
.line:focus-visible {
  outline: 2px solid var(--awaitful-focus);
  outline-offset: 2px;
}
.icon {
  display: none;
  flex: none;
  width: auto;
  min-width: 20px;
  max-width: 56px;
  height: 20px;
  border-radius: 5px;
  object-fit: contain;
}
:host([data-awaitful-icon]) .icon {
  display: block;
}
.copy {
  display: block;
  flex: 0 1 auto;
  align-self: baseline;
  min-width: 0;
  margin-top: ${TEXT_TOP}px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}
.text {
  color: var(--awaitful-ink);
  font-weight: 500;
  text-decoration: underline transparent;
  text-underline-offset: 3px;
  transition: text-decoration-color 100ms ease;
}
:host([data-awaitful-link]) .line:hover .text {
  text-decoration-color: var(--awaitful-muted);
}
.tail {
  display: inline-grid;
  width: 21px;
  height: 14px;
  margin-inline-start: 3px;
  vertical-align: -1px;
}
.dots {
  grid-area: 1 / 1;
  display: flex;
  align-items: flex-end;
  gap: 3px;
  padding-bottom: 2px;
}
.dot {
  display: block;
  flex: none;
  width: 3px;
  height: 3px;
  border-radius: 9999px;
  background: transparent;
}
.dot:nth-child(1) {
  animation: awaitful-dot-1 ${DOTS_MS}ms linear infinite;
}
.dot:nth-child(2) {
  animation: awaitful-dot-2 ${DOTS_MS}ms linear infinite;
}
.dot:nth-child(3) {
  animation: awaitful-dot-3 ${DOTS_MS}ms linear infinite;
}
.dot:nth-child(4) {
  animation: awaitful-dot-4 ${DOTS_MS}ms linear infinite;
}
:host(:not([data-awaitful-shown])) .dot {
  animation: none;
}
@keyframes awaitful-dot-1 {
  0%, 20% {
    background-color: transparent;
  }
  25%, 100% {
    background-color: var(--awaitful-signal);
  }
}
@keyframes awaitful-dot-2 {
  0%, 40% {
    background-color: transparent;
  }
  45%, 100% {
    background-color: var(--awaitful-signal);
  }
}
@keyframes awaitful-dot-3 {
  0%, 60% {
    background-color: transparent;
  }
  65%, 100% {
    background-color: var(--awaitful-signal);
  }
}
@keyframes awaitful-dot-4 {
  0%, 80% {
    background-color: transparent;
  }
  85%, 100% {
    background-color: var(--awaitful-signal);
  }
}
.go {
  grid-area: 1 / 1;
  display: none;
  width: 14px;
  height: 14px;
  color: transparent;
  transition: color 100ms ease;
}
.go path {
  transition: transform 150ms ${EASE_OUT};
}
:host([data-awaitful-link]) .go {
  display: block;
}
:host([data-awaitful-link]) .line:hover .dots,
:host([data-awaitful-link]) .line:focus-visible .dots {
  visibility: hidden;
}
:host([data-awaitful-link]) .line:hover .go,
:host([data-awaitful-link]) .line:focus-visible .go {
  color: var(--awaitful-ink);
}
:host([data-awaitful-link]) .line:hover .go path,
:host([data-awaitful-link]) .line:focus-visible .go path {
  transform: translate(1.7px, -1.7px);
}
.by {
  display: block;
  flex: none;
  align-self: baseline;
  margin-top: ${TEXT_TOP}px;
  margin-left: auto;
  padding-left: 16px;
  color: var(--awaitful-muted);
  font-size: 12px;
  font-weight: 500;
}
.lead {
  font-weight: 650;
}
@media (prefers-reduced-motion: reduce) {
  .line,
  .text,
  .go,
  .go path {
    transition: none;
  }
  .dots {
    display: none;
  }
  :host([data-awaitful-link]) .line:hover .go path,
  :host([data-awaitful-link]) .line:focus-visible .go path {
    transform: none;
  }
}
`;

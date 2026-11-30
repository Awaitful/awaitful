// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteCorrections, SiteId } from '@awaitful/shared';
import { readSiteRecipes } from '@awaitful/shared/site-recipes';
import { effectiveSites } from '../background/siteRecipes';
import { drawLine } from '../line/draw';
import {
  LINE_HELD,
  LINE_HIDE,
  LINE_REPORT,
  LINE_SHOW,
  MAX_SEEN_MS,
  lineHideOf,
  lineReportOf,
  lineShowOf,
  type LineHeld,
  type LineReport,
  type LineShowMessage,
} from '../line/messages';
import {
  CHECK_EVERY_MS,
  CLICK_GAP_MS,
  COVERED_TRIAL_MS,
  FADE_MS,
  MAX_GAP_MS,
  MIN_WIDTH,
  REPORT_EVERY_MS,
  ROOM_TRIAL_MS,
  runLine,
  type LineHost,
  type LineListener,
} from '../line/run';
import { LINE_HEIGHT, LINE_ROOM } from '../line/size';
import { SITES, siteForHost } from '../sites';
import { BUILT_IN } from '../sites/builtIn';

/**
 * The sponsored line on an AI chat page. Its messages, rebuilt from closed values; the one element it
 * adds to the page, with everything else in a closed shadow root; and the line as a page runs it
 * (src/entrypoints/answer-line.ts): up above the chat box, once the room made for it has opened or at
 * once in space the page leaves, only while nothing of the page is where it is, counting only time it
 * was seen, and gone when told, or when the extension that started it is.
 */

const ICON = 'data:image/png;base64,iVBORw0KGgo=';

type Slot = Pick<LineShowMessage, 'layoutKey' | 'layouts' | 'dark' | 'followsSystem'>;

/**
 * A site's built-in layouts and theme markers as the background sends them with each line
 * (src/background/lines.ts): where a room's strip goes stays with the styles, and never reaches the page.
 */
function slotOf(site: SiteId): Slot {
  const { layoutKey, layouts, dark, followsSystem } = effectiveSites()[site];
  return {
    layoutKey,
    layouts: layouts.map(({ chatBox, room, free, seeThrough }) => ({
      chatBox,
      ...(room ? { room: { target: room.target } } : {}),
      ...(free ? { free } : {}),
      ...(seeThrough ? { seeThrough } : {}),
    })),
    dark,
    followsSystem,
  };
}

/** A show message as the background sends one (src/background/lines.ts), for a line on claude.ai. */
const SHOW: LineShowMessage = {
  type: LINE_SHOW,
  impression: 'imp-1',
  line: 'Ship faster with Acme CI',
  kind: 'sponsored',
  icon: ICON,
  brand: 'Acme',
  link: true,
  debug: false,
  css: '.line { color: red; }',
  ...slotOf('claude.ai'),
};

const shown = (impression = 'imp-1'): LineReport => ({ type: LINE_REPORT, impression, kind: 'shown' });
const seen = (visibleMs: number, impression = 'imp-1'): LineReport => ({ type: LINE_REPORT, impression, kind: 'seen', visibleMs });
const held = (reason: LineHeld, impression = 'imp-1'): LineReport => ({ type: LINE_REPORT, impression, kind: 'held', reason });
const clicked = (impression = 'imp-1'): LineReport => ({ type: LINE_REPORT, impression, kind: 'clicked' });

/**
 * A click as the browser marks a person's: trusted. A page's script can never set that mark, and
 * happy-dom sets none at all, so the test sets it itself.
 */
function personClick(target: Element): void {
  const click = new MouseEvent('click', { bubbles: true, composed: true });
  Object.defineProperty(click, 'isTrusted', { value: true });
  target.dispatchEvent(click);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  for (const line of document.querySelectorAll('awaitful-line')) line.remove();
});

describe('lineReportOf', () => {
  it('rebuilds a report from its closed values alone, leaving behind anything else it carries', () => {
    const extra = { url: 'https://example.org/', visibleMs: 900, reason: 'covered', text: 'what the page said' };
    expect(lineReportOf({ ...extra, type: LINE_REPORT, impression: 'imp-1', kind: 'shown' })).toStrictEqual(shown());
    expect(lineReportOf({ ...extra, type: LINE_REPORT, impression: 'imp-1', kind: 'clicked' })).toStrictEqual(clicked());
    for (const reason of LINE_HELD) {
      expect(lineReportOf({ ...extra, type: LINE_REPORT, impression: 'imp-1', kind: 'held', reason })).toStrictEqual(held(reason));
    }
  });

  it('refuses a report of a kind or a reason it does not know, or for no impression', () => {
    const report = { type: LINE_REPORT, impression: 'imp-1', kind: 'shown' };
    for (const value of [
      { ...report, kind: 'viewed' },
      { ...report, kind: 'SHOWN' },
      { ...report, kind: undefined },
      { ...report, kind: 'held', reason: 'scrolled' },
      { ...report, kind: 'held' },
      { ...report, impression: '' },
      { ...report, impression: 7 },
      { ...report, type: LINE_SHOW },
      [report],
      LINE_REPORT,
      null,
      undefined,
    ]) {
      expect(lineReportOf(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it('rounds time in view to whole milliseconds between 0 and MAX_SEEN_MS, and refuses any that is not a finite number', () => {
    const report = (visibleMs: unknown) => lineReportOf({ type: LINE_REPORT, impression: 'imp-1', kind: 'seen', visibleMs, at: 5 });
    const visibleMs = (value: number) => {
      const rebuilt = report(value);
      return rebuilt?.kind === 'seen' ? rebuilt.visibleMs : undefined;
    };
    expect(report(1000)).toStrictEqual(seen(1000));
    expect([999.5, 1000.4, -250, MAX_SEEN_MS + 1, Number.MAX_VALUE].map(visibleMs)).toEqual([1000, 1000, 0, MAX_SEEN_MS, MAX_SEEN_MS]);
    for (const value of [NaN, Infinity, -Infinity, '1000', null, undefined, { valueOf: () => 1000 }]) {
      expect(report(value), String(value)).toBeUndefined();
    }
  });
});

describe('lineShowOf', () => {
  it('takes a show message as the background sends it, and nothing more', () => {
    expect(lineShowOf({ ...SHOW, html: '<b>bold</b>', url: 'https://example.org/' })).toStrictEqual(SHOW);
    const house = { ...SHOW, kind: 'house', icon: undefined, brand: undefined, link: false } as const;
    expect(lineShowOf(house)).toStrictEqual(house);
  });

  it('keeps an icon only when it is a data: image, which loads nothing, and keeps the line without one otherwise', () => {
    for (const icon of [
      'https://cdn.example.org/acme.png',
      '//cdn.example.org/acme.png',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      'blob:https://claude.ai/1',
      42,
    ]) {
      const show = lineShowOf({ ...SHOW, icon });
      expect(show?.line, String(icon)).toBe(SHOW.line);
      expect(show?.icon, String(icon)).toBeUndefined();
    }
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
    expect(lineShowOf({ ...SHOW, icon: svg })?.icon).toBe(svg);
  });

  it('refuses a show without its impression, its line and its styles as text, or of a kind it does not know', () => {
    for (const [field, value] of [
      ['type', LINE_HIDE],
      ['impression', undefined],
      ['impression', 7],
      ['line', null],
      ['line', ['Ship faster']],
      ['css', undefined],
      ['kind', 'paid'],
      ['kind', undefined],
    ] as const) {
      expect(lineShowOf({ ...SHOW, [field]: value }), `${field}: ${String(value)}`).toBeUndefined();
    }
    expect(lineShowOf(null)).toBeUndefined();
    expect(lineShowOf(LINE_SHOW)).toBeUndefined();
  });

  it('refuses a show whose layouts, theme markers or their key are not in their shapes', () => {
    const layout = { chatBox: ['form .box'], room: { target: 'form' } };
    for (const [what, slot] of [
      ['no key', { layoutKey: undefined }],
      ['a key that is not text', { layoutKey: 7 }],
      ['no layouts', { layouts: undefined }],
      ['layouts that are not a list', { layouts: layout }],
      ['a layout that is not one', { layouts: [layout, 'form .box'] }],
      ['a layout with no chat box', { layouts: [{ room: layout.room }] }],
      ['a chat box that is not text', { layouts: [{ ...layout, chatBox: ['form .box', 3] }] }],
      ['a room with no target', { layouts: [{ ...layout, room: {} }] }],
      ['a room that is not one', { layouts: [{ ...layout, room: null }] }],
      ['free space with no area', { layouts: [{ chatBox: layout.chatBox, free: { except: ['button'] } }] }],
      ['exceptions that are not a list', { layouts: [{ chatBox: layout.chatBox, free: { within: 'main', except: 'button' } }] }],
      ['layers to look beneath that are not text', { layouts: [{ ...layout, seeThrough: [{}] }] }],
      ['no dark markers', { dark: undefined }],
      ['dark markers that are not text', { dark: [true] }],
      ['system markers that are not a list', { followsSystem: 'html.system' }],
    ] as const) {
      expect(lineShowOf({ ...SHOW, ...slot }), what).toBeUndefined();
    }
  });

  it('copies the layouts, leaving behind anything else they carry, where a room goes included', () => {
    const sent = {
      ...SHOW,
      layouts: [
        { chatBox: ['form .box'], room: { target: 'form', at: 'start', css: '* { display: none }' }, extra: true },
        { chatBox: ['main .box'], free: { within: 'main', except: ['article'], more: 1 }, seeThrough: ['main .veil'] },
      ],
    };
    const show = lineShowOf(sent);
    expect(show?.layouts).toStrictEqual([
      { chatBox: ['form .box'], room: { target: 'form' } },
      { chatBox: ['main .box'], free: { within: 'main', except: ['article'] }, seeThrough: ['main .veil'] },
    ]);
    // Copies, so nothing that came with the message is kept by reference.
    expect(show?.layouts[0]?.chatBox).not.toBe(sent.layouts[0]?.chatBox);
    expect(show?.dark).not.toBe(SHOW.dark);
  });

  it('takes only true as yes for a link and for the debug log, and only text as a brand', () => {
    for (const value of ['true', 1, {}, undefined]) {
      expect(lineShowOf({ ...SHOW, link: value, debug: value }), String(value)).toMatchObject({ link: false, debug: false });
    }
    expect(lineShowOf({ ...SHOW, debug: true })).toMatchObject({ link: true, debug: true });
    expect(lineShowOf({ ...SHOW, brand: { name: 'Acme' } })?.brand).toBeUndefined();
  });
});

describe('lineHideOf', () => {
  it('takes down the impression a hide names, or whichever line is up when it names none', () => {
    expect(lineHideOf({ type: LINE_HIDE, impression: 'imp-1', extra: true })).toStrictEqual({ type: LINE_HIDE, impression: 'imp-1' });
    expect(lineHideOf({ type: LINE_HIDE })).toStrictEqual({ type: LINE_HIDE, impression: undefined });
    expect(lineHideOf({ type: LINE_SHOW, impression: 'imp-1' })).toBeUndefined();
    expect(lineHideOf(null)).toBeUndefined();
  });
});

describe('drawLine', () => {
  /** Draws a line on this page, keeping hold of its closed shadow root as it is made: the page itself never can. */
  function drawn(onClick: () => void = () => {}) {
    const attach = vi.spyOn(Element.prototype, 'attachShadow');
    const view = drawLine(document, onClick);
    const root = attach.mock.results[0]?.value as ShadowRoot;
    const part = (selector: string): HTMLElement => {
      const element = root.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`The line has no ${selector}`);
      return element;
    };
    return { view, root, part, attach };
  }

  it('adds one element to the root of the page, and keeps everything else in a closed shadow root', () => {
    const { view, root, attach } = drawn();
    expect(attach).toHaveBeenCalledWith({ mode: 'closed' });
    expect(view.element.localName).toBe('awaitful-line');
    expect(view.element.parentNode).toBe(document.documentElement);
    expect(document.querySelectorAll('awaitful-line')).toHaveLength(1);
    // Nothing of it is the page's to reach: no shadow root to read, and none of its parts among the page's nodes.
    expect(view.element.shadowRoot).toBeNull();
    expect(view.element.childNodes).toHaveLength(0);
    expect(document.querySelector('button, img, svg, [id^="awaitful-"]')).toBeNull();
    expect(root.querySelector('button.line')).not.toBeNull();
    view.remove();
    expect(view.element.isConnected).toBe(false);
  });

  it('is not displayed until the inserted styles override it', () => {
    const { view } = drawn();
    expect(view.element.style.getPropertyValue('display')).toBe('none');
    // Not important, so the inserted styles' own important rule wins once they are there.
    expect(view.element.style.getPropertyPriority('display')).toBe('');
  });

  it('says "Ads via Awaitful" at the end of a paid line, and on a house message that it earns nothing', () => {
    const { view, part } = drawn();
    const says = () => ['.text', '.by', '.lead'].map(selector => part(selector).textContent);
    view.fill(SHOW);
    expect(says()).toEqual([SHOW.line, 'Ads via Awaitful', 'Ads']);
    expect(part('button').getAttribute('title')).toBe("Opens the advertiser's site in a new tab");
    // A line that opens nothing does not say it does, takes no turn of the Tab key, and is read as a
    // button that cannot be pressed; one that opens something again is an ordinary button.
    const unlinkedness = () => ['tabindex', 'aria-disabled'].map(name => part('button').getAttribute(name));
    expect(unlinkedness()).toEqual([null, null]);
    view.fill({ ...SHOW, link: false });
    expect(part('button').hasAttribute('title')).toBe(false);
    expect(unlinkedness()).toEqual(['-1', 'true']);
    view.fill(SHOW);
    expect(unlinkedness()).toEqual([null, null]);
    view.fill({ ...SHOW, kind: 'house', line: 'Nothing is bidding right now' });
    expect(says()).toEqual(['Nothing is bidding right now', 'House message · earns nothing', 'House message']);
    expect(part('button').getAttribute('title')).toBe('A house message: nobody is paying for it, and it earns nothing.');
    // And back: nothing of the house message is left on the next paid line.
    view.fill(SHOW);
    expect(says()).toEqual([SHOW.line, 'Ads via Awaitful', 'Ads']);
  });

  it('draws the icon, then the line with its dots, then who shows it, the dots and the arrow left out of what is read', () => {
    const { view, part } = drawn();
    view.fill(SHOW);
    expect([...part('button').children].map(child => child.getAttribute('class'))).toEqual(['icon', 'copy', 'by']);
    // The dots run on from the line's text, in the same piece, so a long line loses them first.
    const tail = part('.tail');
    expect([...part('.copy').children]).toEqual([part('.text'), tail]);
    expect(tail.getAttribute('aria-hidden')).toBe('true');
    expect(tail.querySelectorAll(':scope > .dots > .dot')).toHaveLength(4);
    expect(tail.querySelector(':scope > svg.go')).not.toBeNull();
  });

  it("puts the advertiser's line in as text, never as markup", () => {
    const { view, part } = drawn();
    const line = 'Free <b>credits</b><img src=x onerror="alert(1)">';
    view.fill({ ...SHOW, line });
    expect(part('.text').textContent).toBe(line);
    expect(part('.text').children).toHaveLength(0);
  });

  it('shows an icon only when it has one, and reads the advertiser out only when it has both icon and name', () => {
    const { view, root, part } = drawn();
    const readAs = () => part('button').getAttribute('aria-labelledby') ?? '';
    view.fill(SHOW);
    expect(part('img').getAttribute('src')).toBe(ICON);
    expect(part('img').getAttribute('alt')).toBe('Acme');
    expect(view.element.hasAttribute('data-awaitful-icon')).toBe(true);
    // What it is comes first, though it is drawn last: "Ads via Awaitful", then the advertiser and their line.
    expect(readAs()).toBe('awaitful-by awaitful-icon awaitful-text');
    // The names resolve inside its own root, where every part it is read by is.
    for (const id of readAs().split(' ')) expect(root.querySelector(`[id="${id}"]`), id).not.toBeNull();

    // An icon with no name has nothing to say, so it is not read.
    view.fill({ ...SHOW, brand: undefined });
    expect(part('img').getAttribute('alt')).toBe('');
    expect(readAs()).toBe('awaitful-by awaitful-text');

    // A line without an icon keeps none of the last one's.
    view.fill({ ...SHOW, icon: undefined });
    expect(part('img').hasAttribute('src')).toBe(false);
    expect(view.element.hasAttribute('data-awaitful-icon')).toBe(false);
    expect(readAs()).toBe('awaitful-by awaitful-text');
  });

  it('adopts its styles as a stylesheet of its own, made again only when they change', () => {
    const replaceSync = vi.spyOn(CSSStyleSheet.prototype, 'replaceSync');
    const { view, root } = drawn();
    view.fill(SHOW);
    view.fill({ ...SHOW, line: 'Ship even faster' });
    expect(replaceSync).toHaveBeenCalledTimes(1);
    expect(root.adoptedStyleSheets).toHaveLength(1);
    expect(root.adoptedStyleSheets[0]?.cssRules[0]?.cssText).toContain('color: red');
    view.fill({ ...SHOW, css: '.line { color: blue; }' });
    expect(replaceSync).toHaveBeenCalledTimes(2);
    expect(root.adoptedStyleSheets[0]?.cssRules[0]?.cssText).toContain('color: blue');
    expect(document.querySelector('style')).toBeNull();
  });

  it("carries its layouts' key on its element, which the room's inserted styles are keyed to", () => {
    const { view } = drawn();
    view.fill(SHOW);
    expect(view.element.getAttribute('data-awaitful-key')).toBe(SHOW.layoutKey);
    view.fill({ ...SHOW, layoutKey: '0123abcd' });
    expect(view.element.getAttribute('data-awaitful-key')).toBe('0123abcd');
  });

  it('tells the inserted styles what to draw through attributes on its element', () => {
    const { view } = drawn();
    const marked = () => ['data-awaitful-link', 'data-awaitful-shown', 'data-awaitful-room'].filter(name => view.element.hasAttribute(name));
    view.fill({ ...SHOW, link: false });
    expect(marked()).toEqual([]);
    view.fill(SHOW);
    view.setShown(true);
    view.setRoom(true);
    view.setTheme('dark');
    expect(marked()).toEqual(['data-awaitful-link', 'data-awaitful-shown', 'data-awaitful-room']);
    expect(view.element.getAttribute('data-awaitful-theme')).toBe('dark');
    view.setShown(false);
    view.setRoom(false);
    view.setTheme('light');
    expect(marked()).toEqual(['data-awaitful-link']);
    expect(view.element.getAttribute('data-awaitful-theme')).toBe('light');
  });

  it("makes its room in one layout's target at a time, or in none, and has the page take it in as it is made", () => {
    const { view } = drawn();
    const roomIn = () => view.element.getAttribute('data-awaitful-room-in');
    const read = vi.spyOn(view.element, 'getBoundingClientRect');
    expect(roomIn()).toBeNull();
    view.makeRoom(0);
    expect(roomIn()).toBe('0');
    // Read once, where it was made, before anything opens it: the page has the strip shut, so it grows.
    expect(read).toHaveBeenCalledTimes(1);
    view.setRoom(true);
    view.makeRoom(0);
    expect(read).toHaveBeenCalledTimes(1);
    view.setRoom(false);
    view.makeRoom(2);
    expect(roomIn()).toBe('2');
    view.makeRoom(undefined);
    expect(roomIn()).toBeNull();
  });

  it("names every attribute it sets on its element awaitful, which no selector from Awaitful's server may name, and no built-in selector does", () => {
    const { view } = drawn();
    const names = new Set<string>();
    const keep = () => view.element.getAttributeNames().forEach(name => names.add(name));
    // Everything it says on its element: down as it starts, then a line with an icon and a link, up,
    // dark, its room made and open, and down again.
    keep();
    view.fill(SHOW);
    view.setShown(true);
    view.setTheme('dark');
    view.makeRoom(0);
    view.setRoom(true);
    keep();
    view.setShown(false);
    keep();
    // Its place on the page is its `style`, whose value always holds a colon, which no selector's value may.
    names.delete('style');
    expect([...names].sort()).toEqual([
      'data-awaitful-icon',
      'data-awaitful-key',
      'data-awaitful-link',
      'data-awaitful-room',
      'data-awaitful-room-in',
      'data-awaitful-shown',
      'data-awaitful-theme',
    ]);

    // A correction naming any of them, or the line's tag, in any role, is refused, and Claude keeps its
    // built-in selectors; the same correction naming the site's own attribute is taken.
    const inEveryRole = (selector: string): SiteCorrections[] => [
      { answering: [selector] },
      { layouts: [{ chatBox: [selector], room: { target: '[data-cds="ChatComposer"]', at: 'start' } }] },
      { layouts: [{ chatBox: ['[data-cds="ChatComposer"] > div'], room: { target: selector, at: 'start' } }] },
      { layouts: [{ chatBox: ['main .box'], free: { within: selector } }] },
      { layouts: [{ chatBox: ['main .box'], free: { within: '[data-x="dock"]', except: [selector] } }] },
      { layouts: [{ chatBox: ['main .box'], free: { within: '[data-x="dock"]' }, seeThrough: [selector] }] },
      { dark: [selector] },
      { followsSystem: [selector] },
    ];
    const builtInFor = (corrections: SiteCorrections) =>
      readSiteRecipes({ schemaVersion: 1, version: 2, sites: { 'claude.ai': corrections } })?.builtInFor;
    const naming = [...names].flatMap(name => [`[${name}]`, `html > [${name}]`, `[${name}="dark"]`, `awaitful-line[${name}]`]);
    for (const selector of ['awaitful-line', 'html > awaitful-line', ...naming]) {
      for (const corrections of inEveryRole(selector)) expect(builtInFor(corrections), JSON.stringify(corrections)).toEqual(['claude.ai']);
    }
    for (const corrections of inEveryRole('[data-x="dark"]')) expect(builtInFor(corrections), JSON.stringify(corrections)).toEqual([]);

    // And the built-in selectors name neither the line nor anything it sets on its element or its bar.
    const builtIn = JSON.stringify(BUILT_IN);
    expect(builtIn).not.toMatch(/awaitful/i);
    for (const name of ['style', 'inert']) expect(builtIn).not.toContain(`[${name}`);
  });

  it('places itself in whole pixels, as custom properties the inserted styles read', () => {
    const { view } = drawn();
    view.place(200.4, 655.5, 639.6);
    const places = ['--awaitful-left', '--awaitful-top', '--awaitful-width'].map(name => view.element.style.getPropertyValue(name));
    expect(places).toEqual(['200', '656', '640']);
  });

  it('is out of reach while it is down: no focus, nothing read out and no clicks, from the moment it comes down', () => {
    const { view, part } = drawn();
    // Its bar, all there is of it, is inert inside its closed root, where no selector of the page reaches.
    expect(part('button').hasAttribute('inert')).toBe(true);
    view.setShown(true);
    expect(part('button').hasAttribute('inert')).toBe(false);
    view.setShown(false);
    expect(part('button').hasAttribute('inert')).toBe(true);
    expect(view.element.hasAttribute('inert')).toBe(false);
  });

  it('leaves the keyboard where it was when pressed, so what is typed still goes to the chat box', () => {
    const { part } = drawn();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    part('button').dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it("reads an advertiser's line in its own direction, its dots following it, and cuts it at its own end", () => {
    const { part } = drawn();
    // The direction is the piece's that holds the text and its dots, and cuts both: theirs, not the label's.
    expect(part('.copy').getAttribute('dir')).toBe('auto');
    expect(part('.by').hasAttribute('dir')).toBe(false);
    // Its own words are English, whatever the page's language, marked inside its root.
    expect(part('button').getAttribute('lang')).toBe('en');
  });

  it("counts a person's click, and never one a script made", () => {
    const onClick = vi.fn();
    const { part } = drawn(onClick);
    const button = part('button');
    button.click();
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClick).not.toHaveBeenCalled();
    personClick(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

/** claude.ai's place for the line (src/sites/builtIn.ts), where room is made for it. */
const CLAUDE = BUILT_IN['claude.ai'];
const CHAT_BOX = CLAUDE.layouts[0]!.chatBox[0]!;

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const rect = ({ left, top, width, height }: Rect): DOMRect => new DOMRect(left, top, width, height);
const within = (box: DOMRect, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

type Listener = EventListenerOrEventListenerObject;

/** Event listeners kept as a browser keeps them: one per type, function and capture flag. */
function eventsOn() {
  const held: Array<{ type: string; listener: Listener; capture: boolean }> = [];
  const captures = (options?: boolean | EventListenerOptions) => (typeof options === 'boolean' ? options : options?.capture === true);
  const indexOf = (type: string, listener: Listener, capture: boolean) =>
    held.findIndex(entry => entry.type === type && entry.listener === listener && entry.capture === capture);
  return {
    addEventListener(type: string, listener: Listener, options?: boolean | AddEventListenerOptions): void {
      if (indexOf(type, listener, captures(options)) < 0) held.push({ type, listener, capture: captures(options) });
    },
    removeEventListener(type: string, listener: Listener, options?: boolean | EventListenerOptions): void {
      const index = indexOf(type, listener, captures(options));
      if (index >= 0) held.splice(index, 1);
    },
    dispatch(type: string): void {
      for (const { listener } of held.filter(entry => entry.type === type)) {
        if (typeof listener === 'function') listener(new Event(type));
        else listener.handleEvent(new Event(type));
      }
    },
    /** What is listened for, each marked when it is heard on its way down the page (capture). */
    listening: () => held.map(entry => (entry.capture ? `${entry.type} (capture)` : entry.type)).sort(),
  };
}

/**
 * A chat page for the line to run on, claude.ai's unless another hostname is given, with everything
 * the line reads from it under the test's control: what each selector finds, where the chat box is,
 * what the page has at each point, whether the tab is in view, the system's light or dark setting,
 * whether the extension is still there, its frames and its clock. Nodes are real; the line's own
 * button is drawn the size the inserted styles would draw it. `show` is a line for its site, with the
 * site's built-in layouts.
 */
function chatPage(pageHostname = 'claude.ai') {
  const site = siteForHost(pageHostname)?.site ?? 'claude.ai';
  const layout = BUILT_IN[site].layouts[0]!;
  // Where the line goes: the room made for it, or the space the page leaves (each site's own selector
  // finds it, below), with a message in it, and the chat box's own container. Room is made in the chat
  // box's own container, so there that container is inside it; space the page leaves is beside it.
  const app = document.createElement('main');
  const room = document.createElement('div');
  const message = document.createElement('article');
  const footer = document.createElement('footer');
  const chatBox = document.createElement('div');
  room.append(message);
  footer.append(chatBox);
  if (layout.room) {
    room.append(footer);
    app.append(room);
  } else {
    app.append(room, footer);
  }
  document.body.append(app);

  const state = {
    chat: { left: 200, top: 700, width: 640, height: 120 } as Rect,
    visibility: 'visible' as DocumentVisibilityState,
    /** What the page has at a point, under the line: the room made for it, unless a test says otherwise. */
    under: (_x: number, _y: number): Element | undefined => room,
    /** What the page draws at a point over everything, the line included: nothing, unless a test says otherwise. */
    over: (_x: number, _y: number): Element | undefined => undefined,
    /** A layer of the page between the line and what is under it, which hit testing finds first: none, unless a test says otherwise. */
    layer: (_x: number, _y: number): Element | undefined => undefined,
    /** Whether the line is drawn at all: its element's whole width, or 0 until the inserted styles arrive. */
    drawnWidth: 640,
    systemDark: false,
    alive: true,
    clock: 1_000,
  };
  chatBox.getBoundingClientRect = () => rect(state.chat);

  // The site's own selectors find these: its chat box, and the room made in it or the space it leaves.
  const found = new Map<string, Element>([[layout.chatBox[0]!, chatBox]]);
  if (layout.room) found.set(layout.room.target, room);
  if (layout.free) found.set(layout.free.within, room);
  /** Every element a selector finds, in the page's order, where a test says it finds more than one; the first is what `querySelector` finds. */
  const all = new Map<string, Element[]>();
  /** Selectors the page's engine throws on. */
  const unreadable = new Set<string>();
  const lines: HTMLElement[] = [];
  const roots: ShadowRoot[] = [];
  /** Each time a line's own element was read for where it is: where its room was made then, and whether it was open. */
  const reads: Array<{ roomIn: string | null; open: boolean }> = [];
  /** Every point the line asked the page about. */
  const points: Array<{ x: number; y: number }> = [];
  const docEvents = eventsOn();
  const viewEvents = eventsOn();
  const frames = new Map<number, FrameRequestCallback>();
  let lastFrame = 0;

  /** A line's bar, the button that is all there is of it, inside its closed root. */
  const barOf = (line: HTMLElement) => roots[lines.indexOf(line)]?.querySelector('button');

  /** Where a line's button is drawn: its element's whole box, the chat box's width (src/background/lineStyles.ts). */
  function lineBox(line: HTMLElement): DOMRect {
    const px = (name: string) => Number(line.style.getPropertyValue(name));
    const width = state.drawnWidth === 0 ? 0 : px('--awaitful-width');
    return rect({ left: px('--awaitful-left'), top: px('--awaitful-top'), width, height: LINE_HEIGHT });
  }

  const doc = {
    createElement(tag: string): HTMLElement {
      const element = document.createElement(tag);
      if (tag === 'awaitful-line') {
        lines.push(element);
        const attach = element.attachShadow.bind(element);
        element.attachShadow = init => {
          const root = attach(init);
          roots.push(root);
          return root;
        };
        element.getBoundingClientRect = () => {
          reads.push({ roomIn: element.getAttribute('data-awaitful-room-in'), open: element.hasAttribute('data-awaitful-room') });
          return lineBox(element);
        };
      } else if (tag === 'button') {
        const line = lines.at(-1)!;
        element.getBoundingClientRect = () => lineBox(line);
      }
      return element;
    },
    createElementNS: (namespace: string, name: string) => document.createElementNS(namespace, name),
    createTextNode: (text: string) => document.createTextNode(text),
    documentElement: document.documentElement,
    querySelector(selector: string): Element | null {
      if (unreadable.has(selector)) throw new DOMException(`'${selector}' is not a valid selector.`, 'SyntaxError');
      // Lines are real nodes on the page, found where they are; the site's own elements are the test's to say.
      if (selector === 'awaitful-line') return document.querySelector(selector);
      return all.get(selector)?.[0] ?? found.get(selector) ?? null;
    },
    querySelectorAll(selector: string): Element[] {
      if (unreadable.has(selector)) throw new DOMException(`'${selector}' is not a valid selector.`, 'SyntaxError');
      if (selector === 'awaitful-line') return [...document.querySelectorAll(selector)];
      const one = found.get(selector);
      return all.get(selector) ?? (one ? [one] : []);
    },
    elementsFromPoint(x: number, y: number): Element[] {
      points.push({ x, y });
      // Up, a line is above all of the page but what the page draws over everything; down (its bar
      // inert), it takes no hits.
      const over = state.over(x, y);
      const hits: Element[] = over ? [over] : [];
      hits.push(...lines.filter(line => line.isConnected && !barOf(line)?.hasAttribute('inert') && within(lineBox(line), x, y)));
      const layer = state.layer(x, y);
      if (layer) hits.push(layer);
      for (let element = state.under(x, y) ?? null; element; element = element.parentElement) hits.push(element);
      return hits;
    },
    get visibilityState() {
      return state.visibility;
    },
    addEventListener: docEvents.addEventListener,
    removeEventListener: docEvents.removeEventListener,
  };

  const view = {
    innerHeight: 900,
    matchMedia: (query: string) => ({ matches: state.systemDark && query === '(prefers-color-scheme: dark)' }),
    addEventListener: viewEvents.addEventListener,
    removeEventListener: viewEvents.removeEventListener,
    requestAnimationFrame(callback: FrameRequestCallback): number {
      frames.set(++lastFrame, callback);
      return lastFrame;
    },
    cancelAnimationFrame(id: number): void {
      frames.delete(id);
    },
  };

  const listening = new Set<LineListener>();
  const reports: LineReport[] = [];
  const log = vi.fn<(...parts: unknown[]) => void>();
  const host: LineHost = {
    pageHostname,
    doc: doc as unknown as LineHost['doc'],
    view: view as unknown as LineHost['view'],
    marker: {},
    alive: () => state.alive,
    send: report => void reports.push(report),
    onMessage: {
      addListener: listener => void listening.add(listener),
      removeListener: listener => void listening.delete(listener),
    },
    now: () => state.clock,
    log,
  };

  /** The clock moves on, and the page draws its next frame. */
  function frame(ms = 16): void {
    state.clock += ms;
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(state.clock);
  }

  return {
    host,
    /** A line for this page's site, as the background sends it. */
    show: { ...SHOW, ...slotOf(site) } as LineShowMessage,
    state,
    found,
    all,
    unreadable,
    reports,
    log,
    points,
    reads,
    lines,
    docEvents,
    viewEvents,
    app,
    room,
    message,
    footer,
    chatBox,
    frame,
    /** As long as there is between checks: the next frame is one. */
    check: () => frame(CHECK_EVERY_MS),
    /** Time passes with no frame drawn, as in a tab out of view. */
    wait: (ms: number) => void (state.clock += ms),
    setVisible(visible: boolean): void {
      state.visibility = visible ? 'visible' : 'hidden';
      docEvents.dispatch('visibilitychange');
    },
    /** A message from the background, as the browser delivers it, and what the line answered, if anything. */
    tell(message: unknown): unknown {
      let answer: unknown;
      for (const listener of [...listening]) {
        listener(message, {}, response => {
          answer = response;
        });
      }
      return answer;
    },
    listeners: () => listening.size,
    framesWaiting: () => frames.size,
    /** The line drawn last. */
    get line(): HTMLElement {
      const line = lines.at(-1);
      if (!line) throw new Error('No line was drawn');
      return line;
    },
    /** Where the line drawn last has its button. */
    lineBox: () => lineBox(lines.at(-1)!),
    /** A part of the line drawn last, from inside its closed shadow root. */
    part(selector: string): HTMLElement {
      const element = roots.at(-1)?.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`The line has no ${selector}`);
      return element;
    },
  };
}

type ChatPage = ReturnType<typeof chatPage>;

/** Starts the line and puts it up: told what to show, it opens its room, and the next check shows it. */
function putUp(page: ChatPage, show: LineShowMessage = page.show): void {
  runLine(page.host);
  page.tell(show);
  page.check();
}

/** What the line's element tells the inserted styles: whether it is up, and whether its room is open. */
const marks = (line: Element) => ({ shown: line.hasAttribute('data-awaitful-shown'), room: line.hasAttribute('data-awaitful-room') });

const placed = (line: HTMLElement) => ({
  left: Number(line.style.getPropertyValue('--awaitful-left')),
  top: Number(line.style.getPropertyValue('--awaitful-top')),
  width: Number(line.style.getPropertyValue('--awaitful-width')),
});

describe('runLine', () => {
  it('starts once per page, on each of the AI chat sites and nowhere else, and says whether it started', () => {
    for (const { site } of SITES) {
      const page = chatPage(site);
      expect(runLine(page.host), site).toBe(true);
      expect(page.host.marker.awaitfulLine, site).toBe(true);
      // Given again, as the background gives it before every line: the one already there carries on.
      expect(runLine(page.host), site).toBe(false);
      expect(page.listeners(), site).toBe(1);
    }
    for (const hostname of ['claude.ai.example.net', 'www.claude.ai', 'example.org']) {
      const page = chatPage(hostname);
      expect(runLine(page.host), hostname).toBe(false);
      expect(page.listeners(), hostname).toBe(0);
      expect(page.host.marker.awaitfulLine, hostname).toBeUndefined();
    }
  });

  it('first removes any line an earlier run of the extension left on the page, as Firefox leaves one after an update', () => {
    const left = [document.createElement('awaitful-line'), document.createElement('awaitful-line')];
    document.documentElement.append(...left);
    const page = chatPage();
    expect(runLine(page.host)).toBe(true);
    expect(left.map(line => line.isConnected)).toEqual([false, false]);
    expect(document.querySelectorAll('awaitful-line')).toHaveLength(0);
    // Its own line is drawn as usual.
    page.tell(page.show);
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
  });

  it('opens the room as it is told what to show, and shows the line at the next check, once the room has opened', () => {
    const page = chatPage();
    runLine(page.host);
    expect(document.querySelector('awaitful-line')).toBeNull();
    expect(page.tell(page.show)).toBe(true);
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.frame(CHECK_EVERY_MS - 1);
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    expect(page.reports).toEqual([]);

    page.frame(1);
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    // In the room: a line's height and its gap above the chat box, as wide as it.
    expect(placed(page.line)).toEqual({ left: 200, top: 700 - LINE_ROOM, width: 640 });
    expect(page.reports).toEqual([shown()]);
    page.check();
    page.check();
    expect(page.reports).toEqual([shown()]);
  });

  it('keeps to the chat box between checks, and checks at once after a scroll anywhere, a resize, or a new chat box', () => {
    const page = chatPage();
    putUp(page);
    // A longer message grows the chat box upward, and the line moves with it at the next frame.
    page.state.chat = { ...page.state.chat, top: 640, height: 180 };
    page.frame();
    expect(placed(page.line)).toEqual({ left: 200, top: 640 - LINE_ROOM, width: 640 });

    // A scroll does not bubble: it is heard on its way down, from whichever part of the page scrolled.
    expect(page.docEvents.listening()).toContain('scroll (capture)');
    page.state.under = () => page.message;
    page.viewEvents.dispatch('resize');
    page.frame();
    expect(page.line.hasAttribute('data-awaitful-shown'), 'resize').toBe(false);
    page.state.under = () => page.room;
    page.viewEvents.dispatch('resize');
    page.frame();
    expect(page.line.hasAttribute('data-awaitful-shown'), 'resize').toBe(true);
    // In room made in the chat box's own container, a scroll moves nothing under a line that is up:
    // nothing is asked of the page for it until the next check.
    page.points.length = 0;
    page.docEvents.dispatch('scroll');
    page.frame();
    expect(page.points).toEqual([]);
    // Over space the page leaves free, the conversation scrolls under the line: it is checked at once.
    const grok = chatPage('grok.com');
    runLine(grok.host);
    grok.tell(grok.show);
    expect(grok.line.hasAttribute('data-awaitful-shown')).toBe(true);
    grok.state.under = (_x, y) => (y > grok.lineBox().bottom - LINE_HEIGHT / 3 ? grok.message : grok.room);
    grok.docEvents.dispatch('scroll');
    grok.frame();
    expect(grok.line.hasAttribute('data-awaitful-shown'), 'scrolled under from below').toBe(false);

    // The site draws its chat box anew: the next frame finds it, rather than the next check.
    const redrawn = document.createElement('div');
    redrawn.getBoundingClientRect = () => rect({ left: 240, top: 600, width: 560, height: 120 });
    page.footer.replaceChildren(redrawn);
    page.found.set(CHAT_BOX, redrawn);
    page.frame();
    page.frame();
    expect(placed(page.line)).toEqual({ left: 240, top: 600 - LINE_ROOM, width: 560 });
  });

  it('checks the spot a chat box that moved by itself takes the line to, before the line is drawn there', () => {
    const page = chatPage();
    putUp(page);
    // The chat box grows upward as the person types, and the conversation under its new spot is a message.
    page.state.chat = { ...page.state.chat, top: 676, height: 144 };
    page.state.under = (_x, y) => (y < 700 - LINE_ROOM ? page.message : page.room);
    page.frame();
    // Held in the same frame it would have moved: never drawn over the message.
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    expect(page.reports).toEqual([shown(), held('covered')]);

    // A move to a spot that is clear: placed there, and up.
    page.state.under = () => page.room;
    page.check();
    page.state.chat = { ...page.state.chat, top: 690 };
    page.frame();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(placed(page.line).top).toBe(690 - LINE_ROOM);
  });

  it("draws the line dark on a dark page, and by the system's setting only on a page that follows it", () => {
    const page = chatPage();
    putUp(page);
    const theme = () => page.line.getAttribute('data-awaitful-theme');
    expect(theme()).toBe('light');
    for (const marker of CLAUDE.dark) {
      page.found.set(marker, document.documentElement);
      page.check();
      expect(theme(), marker).toBe('dark');
      page.found.delete(marker);
    }
    page.state.systemDark = true;
    page.check();
    expect(theme()).toBe('light');
    page.found.set(CLAUDE.followsSystem[0]!, document.documentElement);
    page.check();
    expect(theme()).toBe('dark');
    page.state.systemDark = false;
    page.check();
    expect(theme()).toBe('light');
  });

  it("takes a selector the page's engine cannot read as finding nothing, and carries on", () => {
    const page = chatPage();
    const [unreadable, readable] = CLAUDE.dark;
    page.found.set(unreadable!, document.documentElement);
    page.unreadable.add(unreadable!);
    putUp(page);
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(page.line.getAttribute('data-awaitful-theme')).toBe('light');
    page.found.set(readable!, document.documentElement);
    page.check();
    expect(page.line.getAttribute('data-awaitful-theme')).toBe('dark');
  });

  it('reports a click from a person, and only while the line is up', () => {
    const page = chatPage();
    runLine(page.host);
    page.tell(page.show);
    const button = page.part('button');
    personClick(button); // The room is open; the line is not up yet.
    page.check();
    button.click(); // A script's click.
    personClick(button);
    page.state.under = () => page.message;
    page.check();
    personClick(button); // Held down.
    expect(page.reports.filter(report => report.kind === 'clicked')).toEqual([clicked()]);
  });

  it('reports a second click within CLICK_GAP_MS of the first as the same click, as a double-click is one', () => {
    const page = chatPage();
    putUp(page);
    const button = page.part('button');
    personClick(button);
    page.wait(CLICK_GAP_MS - 1);
    personClick(button);
    page.wait(1);
    personClick(button);
    expect(page.reports.filter(report => report.kind === 'clicked')).toEqual([clicked(), clicked()]);
  });

  it('never puts an icon that is an address on the page, so nothing is loaded from anywhere', () => {
    const page = chatPage();
    runLine(page.host);
    expect(page.tell({ ...SHOW, icon: 'https://tracker.example.org/pixel.png' })).toBe(true);
    expect(page.part('img').hasAttribute('src')).toBe(false);
    expect(page.line.hasAttribute('data-awaitful-icon')).toBe(false);
  });

  it('goes by the chat box and theme markers the line was sent with, and holds none of its own', () => {
    // A site that changed its page, which Awaitful corrected: only the corrected selectors find anything.
    const page = chatPage();
    page.found.clear();
    page.found.set('[data-corrected="composer"]', page.chatBox);
    page.found.set('[data-corrected="dock"]', page.room);
    const corrected: LineShowMessage = {
      ...SHOW,
      layoutKey: '0123abcd',
      layouts: [{ chatBox: ['[data-corrected="composer"]'], room: { target: '[data-corrected="dock"]' } }],
      dark: ['html[data-corrected="dark"]'],
      followsSystem: [],
    };
    putUp(page, corrected);
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(page.line.getAttribute('data-awaitful-theme')).toBe('light');
    page.found.set('html[data-corrected="dark"]', document.documentElement);
    page.check();
    expect(page.line.getAttribute('data-awaitful-theme')).toBe('dark');

    // Sent no layouts at all, a line has no chat box to sit above, whatever the page has.
    const bare = chatPage();
    putUp(bare, { ...SHOW, layoutKey: '00000000', layouts: [] });
    expect(marks(bare.line)).toEqual({ shown: false, room: false });
    expect(bare.reports).toEqual([held('no-chat-box')]);
  });

  it("keeps the set its line started with when the same line is sent again, and takes a new line's set", () => {
    const page = chatPage();
    putUp(page);
    // The same impression filled in again, with another set: the line it is keeps its own.
    page.tell({ ...SHOW, line: 'Ship even faster', layoutKey: '0123abcd', layouts: [] });
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(page.line.getAttribute('data-awaitful-key')).toBe(SHOW.layoutKey);
    // A new line with a set of its own goes by it.
    page.tell({ ...SHOW, impression: 'imp-2', layoutKey: '0123abcd', layouts: [] });
    page.check();
    expect(page.reports.at(-1)).toEqual(held('no-chat-box', 'imp-2'));
  });

  it('says what it does in the page console only while the debug log is on', () => {
    const quiet = chatPage();
    putUp(quiet);
    quiet.tell({ type: LINE_HIDE });
    expect(quiet.log).not.toHaveBeenCalled();

    const loud = chatPage();
    putUp(loud, { ...SHOW, debug: true });
    loud.tell({ type: LINE_HIDE });
    expect(loud.log.mock.calls.map(([what]) => what)).toEqual(['show', 'shown', 'hide']);
  });
});

describe('the line held down', () => {
  it('while its tab is out of view, or the top of the chat box is, keeping its room open so nothing on the page moves', () => {
    const page = chatPage();
    putUp(page);
    page.setVisible(false);
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.check(); // Drawn anyway: the same reason is not said again.
    page.setVisible(true);
    expect(marks(page.line)).toEqual({ shown: true, room: true });

    page.state.chat = { ...page.state.chat, top: LINE_ROOM - 1 };
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    expect(page.reports).toEqual([shown(), held('out-of-view'), shown(), held('out-of-view')]);
  });

  it('closing its room when there is no chat box to sit above, or only one too narrow to read, and opening it before it comes back', () => {
    const page = chatPage();
    putUp(page);

    page.found.delete(CHAT_BOX);
    page.check();
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    page.found.set(CHAT_BOX, page.chatBox);
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });

    page.state.chat = { ...page.state.chat, width: MIN_WIDTH - 1 };
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    page.state.chat = { ...page.state.chat, width: MIN_WIDTH };
    page.check();
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });

    expect(page.reports).toEqual([shown(), held('no-chat-box'), shown(), held('too-narrow'), shown()]);
  });

  it('while anything of the page is where it would be, keeping its room open, and saying each change of reason once', () => {
    const page = chatPage();
    putUp(page);
    page.state.under = () => page.message;
    page.check();
    page.check();
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.setVisible(false);
    page.setVisible(true);
    page.state.under = () => page.room;
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(page.reports).toEqual([shown(), held('covered'), held('out-of-view'), held('covered'), shown()]);
  });

  it('unless what the page has there is empty room: what holds the chat box, or the room made for the line', () => {
    const page = chatPage();
    const dialog = document.createElement('div');
    document.body.append(dialog);
    runLine(page.host);
    page.tell(page.show);
    const cases: Array<[string, Element | undefined, boolean]> = [
      ['the room made for the line', page.room, true],
      ['the app around the room', page.app, true],
      ['the footer around the chat box', page.footer, true],
      ['the page itself', document.body, true],
      ["the conversation's latest message", page.message, false],
      ['a dialog over the page', dialog, false],
      ['nothing at all', undefined, false],
    ];
    for (const [what, under, clear] of cases) {
      page.state.under = () => under;
      page.check();
      expect(page.line.hasAttribute('data-awaitful-shown'), what).toBe(clear);
    }
  });

  it("by anything across the line itself, the chat box's width, from where it goes down to its bottom, but never by the line", () => {
    const page = chatPage();
    putUp(page);
    const box = page.lineBox();
    // Up, the line is what the page finds first where it is drawn; it does not hold itself down.
    expect(page.host.doc.elementsFromPoint(box.left + 1, box.top + 1)[0]).toBe(page.line);
    page.points.length = 0;
    page.check();
    expect(page.line.hasAttribute('data-awaitful-shown')).toBe(true);
    // Every point asked about is on the line, from one end of it to the other.
    expect(page.points.filter(({ x, y }) => !within(box, x, y))).toEqual([]);
    // From one rounded end to the other, the middle among them, never more than 24 px apart (run.ts CHECK_STEP).
    const across = [...new Set(page.points.map(({ x }) => x))].sort((a, b) => a - b);
    expect(across[0]).toBe(box.left + LINE_HEIGHT / 2);
    expect(across.at(-1)).toBe(box.right - LINE_HEIGHT / 2);
    expect(across).toContain((box.left + box.right) / 2);
    for (let i = 1; i < across.length; i++) expect(across[i]! - across[i - 1]!).toBeLessThanOrEqual(24);

    const menu = document.createElement('nav');
    document.body.append(menu);
    const cases: Array<[string, (x: number, y: number) => boolean, boolean]> = [
      ['beside the line, past the chat box', x => x > box.right, true],
      ['over the right half of the line', x => x > (box.left + box.right) / 2, false],
      ['over the right end of the line', x => x > box.right - box.width / 8, false],
      ['over the left end of the line', x => x < box.left + box.width / 8, false],
      ['just above where the line goes', (_x, y) => y < box.top, true],
      ['over the top of where the line goes', (_x, y) => y < box.top + LINE_HEIGHT / 2, false],
    ];
    for (const [where, over, clear] of cases) {
      page.state.under = (x, y) => (over(x, y) ? menu : page.room);
      page.check();
      expect(page.line.hasAttribute('data-awaitful-shown'), where).toBe(clear);
    }
  });

  it('by anything as narrow as the points are apart, anywhere across the line, under it or over it', () => {
    for (const site of ['claude.ai', 'grok.com'] as const) {
      const page = chatPage(site);
      putUp(page);
      expect(page.line.hasAttribute('data-awaitful-shown'), site).toBe(true);
      const box = page.lineBox();
      const narrow = document.createElement('div');
      document.body.append(narrow);
      // 24 px wide (run.ts CHECK_STEP), in every place it could be across the line, a few pixels on each time.
      for (let left = box.left; left + 24 <= box.right; left += 5) {
        const there = (x: number) => x >= left && x <= left + 24;
        page.state.under = x => (there(x) ? narrow : page.room);
        page.check();
        expect(page.line.hasAttribute('data-awaitful-shown'), `${site}: under it at ${left}`).toBe(false);
        page.state.under = () => page.room;
        page.state.over = x => (there(x) ? narrow : undefined);
        page.check();
        expect(page.line.hasAttribute('data-awaitful-shown'), `${site}: over it at ${left}`).toBe(false);
        page.state.over = () => undefined;
        page.check();
        expect(page.line.hasAttribute('data-awaitful-shown'), `${site}: clear again after ${left}`).toBe(true);
      }
    }
  });

  it('by anything the page draws over it, even what holds the chat box, with empty room under it all the same', () => {
    const page = chatPage();
    putUp(page);
    const toast = document.createElement('div');
    document.body.append(toast);
    const box = page.lineBox();
    const cases: Array<[string, (x: number, y: number) => Element | undefined]> = [
      ['a toast over its right end', x => (x > (box.left + box.right) / 2 ? toast : undefined)],
      // A chat box in a container drawn above everything, which fades the conversation out above it.
      ['the container of the chat box, drawn above everything', () => page.footer],
    ];
    for (const [what, over] of cases) {
      page.state.over = over;
      page.check();
      expect(marks(page.line), what).toEqual({ shown: false, room: true });
      page.state.over = () => undefined;
      page.check();
      expect(marks(page.line), what).toEqual({ shown: true, room: true });
    }
    expect(page.reports).toEqual([shown(), held('covered'), shown(), held('covered'), shown()]);
  });

  it('for the rest of the line, its room closed, when the line could not once go up in its room within ROOM_TRIAL_MS', () => {
    const page = chatPage();
    // The room opened, but the page still has a message where the line goes: this page is laid out another way.
    page.state.under = () => page.message;
    runLine(page.host);
    page.tell(page.show);
    const checks = ROOM_TRIAL_MS / CHECK_EVERY_MS;
    for (let check = 1; check < checks; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    // Never opened again for this line, even once the page has empty room there.
    page.state.under = () => page.room;
    page.check();
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.reports).toEqual([held('covered'), held('no-room')]);

    // The next line tries again.
    page.tell({ ...SHOW, impression: 'imp-2' });
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
  });

  it('counting toward that trial only time watched: none of the time its tab was out of view', () => {
    const page = chatPage();
    page.state.under = () => page.message;
    runLine(page.host);
    page.tell(page.show);
    // Away from the tab at once, for half a minute, and back to a page still settling.
    page.setVisible(false);
    page.wait(30_000);
    page.setVisible(true);
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    for (let check = 1; check < ROOM_TRIAL_MS / CHECK_EVERY_MS; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.reports).toEqual([held('out-of-view'), held('covered'), held('no-room')]);
  });

  it('allowing longer for something drawn over the line, such as a menu the person opened, than for something under it', () => {
    const page = chatPage();
    const menu = document.createElement('div');
    document.body.append(menu);
    page.state.over = () => menu;
    runLine(page.host);
    page.tell(page.show);
    for (let check = 0; check < (2 * ROOM_TRIAL_MS) / CHECK_EVERY_MS; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    // The menu closes, and the line goes up.
    page.state.over = () => undefined;
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });

    // On a page where something stays over the line's spot, the room does not stay open for the whole answer.
    const covered = chatPage();
    covered.state.over = () => menu;
    runLine(covered.host);
    covered.tell(covered.show);
    for (let check = 1; check < COVERED_TRIAL_MS / CHECK_EVERY_MS; check++) covered.check();
    expect(marks(covered.line)).toEqual({ shown: false, room: true });
    covered.check();
    expect(marks(covered.line)).toEqual({ shown: false, room: false });
    expect(covered.reports).toEqual([held('covered'), held('no-room')]);
  });

  it('opening no room, and making none anywhere, in a target that names another element as well or does not hold the chat box', () => {
    const target = CLAUDE.layouts[0]!.room!.target;
    const elsewhere = () => document.body.appendChild(document.createElement('section'));
    const cases: Array<[string, (page: ChatPage) => void]> = [
      // The room's target the page has is somewhere else: opening it would move the page for nothing.
      ['somewhere else', page => page.found.set(target, elsewhere())],
      // The chat box's own container first, and another element too, which would get a strip of its own.
      ['its container, and another element too', page => page.all.set(target, [page.room, elsewhere()])],
      // A broad target, whose first match is an outer ancestor: it holds the chat box too.
      ['an outer ancestor, then its container', page => page.all.set(target, [page.app, page.room])],
    ];
    for (const [what, finds] of cases) {
      const page = chatPage();
      finds(page);
      runLine(page.host);
      page.tell(page.show);
      expect(marks(page.line), what).toEqual({ shown: false, room: false });
      page.check();
      page.check();
      // Down for the rest of the line, with no room made in any element, so its rules style nothing at all.
      expect(marks(page.line), what).toEqual({ shown: false, room: false });
      expect(page.line.hasAttribute('data-awaitful-room-in'), what).toBe(false);
      expect(page.reads, what).toEqual([]);
      expect(page.reports, what).toEqual([held('no-room')]);
    }
  });

  it("making no room until it has checked the room's target, then making it there, taken in by the page before it opens", () => {
    const page = chatPage();
    page.state.visibility = 'hidden';
    runLine(page.host);
    page.tell(page.show);
    // On the page with its set's key, but out of view: nothing is checked yet, and no strip is made.
    expect(page.line.getAttribute('data-awaitful-key')).toBe(page.show.layoutKey);
    expect(page.line.hasAttribute('data-awaitful-room-in')).toBe(false);
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    // In view: the target names its one element, which holds the chat box. The room is made in its
    // layout's target, the page reads it there shut, and then it opens.
    page.setVisible(true);
    expect(page.line.getAttribute('data-awaitful-room-in')).toBe('0');
    expect(page.reads).toEqual([{ roomIn: '0', open: false }]);
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
  });

  it("making its room only in the layout it goes up in, never in another layout's target", () => {
    const page = chatPage();
    // A layout first in the set whose chat box this page does not have: its target is never touched.
    const elsewhere = { chatBox: ['[data-other="composer"]'], room: { target: '[data-other="dock"]' } };
    putUp(page, { ...SHOW, layoutKey: '0123abcd', layouts: [elsewhere, ...SHOW.layouts] });
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(page.line.getAttribute('data-awaitful-room-in')).toBe('1');
  });

  it('dropping the room it made once its target names another element as well, when it would open it again', () => {
    const page = chatPage();
    putUp(page);
    // No chat box for a moment: the room shuts, still made.
    page.found.delete(CHAT_BOX);
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.line.getAttribute('data-awaitful-room-in')).toBe('0');
    // The chat box is back, but the page now has a second element the target names: the room is made nowhere.
    page.all.set(CLAUDE.layouts[0]!.room!.target, [page.room, document.body.appendChild(document.createElement('section'))]);
    page.found.set(CHAT_BOX, page.chatBox);
    page.check();
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.line.hasAttribute('data-awaitful-room-in')).toBe(false);
    expect(page.reports).toEqual([shown(), held('no-chat-box'), held('no-room')]);
  });

  it('trying a room again once the line is sent another set, though the room fitted the set before', () => {
    const page = chatPage();
    putUp(page);
    page.tell({ type: LINE_HIDE });
    vi.advanceTimersByTime(FADE_MS);
    // The same layouts under another key, as after a correction elsewhere in the site's set: what fitted
    // before is not known to fit now, and the room gets its trial again.
    page.state.under = () => page.message;
    page.tell({ ...SHOW, impression: 'imp-2', layoutKey: '0123abcd' });
    for (let check = 1; check < ROOM_TRIAL_MS / CHECK_EVERY_MS; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.reports).toEqual([shown(), held('covered', 'imp-2'), held('no-room', 'imp-2')]);
  });

  it('trying a room no more on a page where the line has gone up in it', () => {
    const page = chatPage();
    putUp(page);
    page.tell({ type: LINE_HIDE });
    vi.advanceTimersByTime(FADE_MS);
    // The next answer's line, with a message under its spot for as long as it lasts.
    page.state.under = () => page.message;
    page.tell({ ...SHOW, impression: 'imp-2' });
    for (let check = 0; check < (2 * ROOM_TRIAL_MS) / CHECK_EVERY_MS; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    expect(page.reports).toEqual([shown(), held('covered', 'imp-2')]);
  });

  it('out of reach while it is down, even as it fades', () => {
    const page = chatPage();
    putUp(page);
    expect(page.part('button').hasAttribute('inert')).toBe(false);
    page.state.under = () => page.message;
    page.check();
    expect(page.part('button').hasAttribute('inert')).toBe(true);
  });

  it('keeping its room open however long it is covered, once the line has been up in it', () => {
    const page = chatPage();
    putUp(page);
    page.state.under = () => page.message;
    for (let check = 0; check < (2 * ROOM_TRIAL_MS) / CHECK_EVERY_MS; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    expect(page.reports).toEqual([shown(), held('covered')]);
  });

  it('for good while the page is not drawing it, as it does not until the inserted styles arrive', () => {
    const page = chatPage();
    page.state.drawnWidth = 0;
    putUp(page);
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: true });
    expect(page.reports).toEqual([held('covered')]);
  });
});

describe('the line where the page leaves space of its own', () => {
  it('goes up as soon as it is told, making no room, and is held down by anything inside that space', () => {
    const page = chatPage('grok.com');
    runLine(page.host);
    page.tell(page.show);
    expect(marks(page.line)).toEqual({ shown: true, room: false });
    expect(placed(page.line)).toEqual({ left: 200, top: 700 - LINE_ROOM, width: 640 });

    // A message scrolled into that space; then the space itself again, or the page around it.
    page.state.under = () => page.message;
    page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    for (const space of [page.room, page.app, document.body]) {
      page.state.under = () => space;
      page.check();
      expect(marks(page.line), space.localName).toEqual({ shown: true, room: false });
    }
    expect(page.reports).toEqual([shown(), held('covered'), shown()]);
  });

  it("is held down by the chat box's own layer there, which floats over the conversation, but not by what holds both", () => {
    const page = chatPage('grok.com');
    runLine(page.host);
    page.tell(page.show);
    expect(marks(page.line)).toEqual({ shown: true, room: false });
    const cases: Array<[string, Element, boolean]> = [
      ["the chat box's own layer", page.footer, false],
      ['the chat box itself', page.chatBox, false],
      ['what holds the conversation and the chat box', page.app, true],
      ['the space itself', page.room, true],
    ];
    for (const [what, under, clear] of cases) {
      page.state.under = () => under;
      page.check();
      expect(page.line.hasAttribute('data-awaitful-shown'), what).toBe(clear);
    }
  });

  it('checks its top edge at every frame over free space, where the page can grow into it with nothing moving', () => {
    const grok = chatPage('grok.com');
    runLine(grok.host);
    grok.tell(grok.show);
    expect(marks(grok.line)).toEqual({ shown: true, room: false });
    const box = grok.lineBox();
    // The answer is written downward into the line's top edge between two full checks: down at the next frame.
    grok.state.under = (_x, y) => (y < box.top + LINE_HEIGHT / 3 ? grok.message : grok.room);
    grok.frame();
    expect(marks(grok.line)).toEqual({ shown: false, room: false });
    expect(grok.reports).toEqual([shown(), held('covered')]);

    // In room it made, nothing of the conversation arrives unseen: the next full check is soon enough.
    document.body.replaceChildren();
    const claude = chatPage('claude.ai');
    putUp(claude);
    claude.state.under = () => claude.message;
    claude.frame();
    expect(marks(claude.line)).toEqual({ shown: true, room: true });
    claude.check();
    expect(marks(claude.line)).toEqual({ shown: false, room: true });
  });

  it('sits over the empty space around a conversation\'s turns, where the site says so, and never over a turn or a button', () => {
    // ChatGPT's conversation: what is inside a turn is the conversation's, the rest is free space.
    const page = chatPage('chatgpt.com');
    page.message.setAttribute('data-turn-key', 'turn-1');
    const answer = document.createElement('p');
    page.message.append(answer);
    const spacer = document.createElement('div');
    const button = document.createElement('button');
    const icon = document.createElement('span');
    button.append(icon);
    // The chat box's own layer, inside the scrolling transcript as measured, with a part above the chat box.
    const layer = document.createElement('div');
    layer.setAttribute('data-thread-scroll-footer', 'true');
    const layerPart = document.createElement('div');
    layer.append(layerPart);
    page.room.append(spacer, button, layer);
    runLine(page.host);
    page.tell(page.show);
    const cases: Array<[string, Element, boolean]> = [
      ['the conversation itself', page.room, true],
      ['empty space between its parts, outside every turn', spacer, true],
      ['what holds the conversation', page.app, true],
      ['a turn', page.message, false],
      ["an answer's text inside a turn", answer, false],
      ['the button that scrolls to the newest', button, false],
      ['what is inside that button', icon, false],
      ["the chat box's own layer", layer, false],
      ['a part of that layer that does not hold the chat box', layerPart, false],
    ];
    for (const [what, under, clear] of cases) {
      page.state.under = () => under;
      page.check();
      expect(page.line.hasAttribute('data-awaitful-shown'), what).toBe(clear);
    }
  });

  it("looks beneath the site's empty layers, at what they would hide, but never beneath what is in them", () => {
    // ChatGPT's scroll-to-newest button sits in a wrapper wider than itself, found first over the transcript.
    const page = chatPage('chatgpt.com');
    page.message.setAttribute('data-turn-key', 'turn-1');
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-markdown-copy', 'exclude');
    const button = document.createElement('button');
    wrapper.append(button);
    // Inside the scrolling transcript, as measured: the free space itself.
    page.room.append(wrapper);
    runLine(page.host);
    page.tell(page.show);
    page.state.layer = () => wrapper;
    const cases: Array<[string, Element, boolean]> = [
      ['the empty transcript beneath the wrapper', page.room, true],
      ["an answer's turn beneath the wrapper", page.message, false],
    ];
    for (const [what, under, clear] of cases) {
      page.state.under = () => under;
      page.check();
      expect(page.line.hasAttribute('data-awaitful-shown'), what).toBe(clear);
    }
    // The button in the wrapper is the button, wherever the wrapper is.
    page.state.layer = () => undefined;
    page.state.under = () => button;
    page.check();
    expect(page.line.hasAttribute('data-awaitful-shown'), 'the button').toBe(false);
  });

  it('never closes a room it did not make: held as covered for as long as the space is taken', () => {
    const page = chatPage('grok.com');
    page.state.under = () => page.message;
    runLine(page.host);
    page.tell(page.show);
    for (let check = 0; check < (2 * COVERED_TRIAL_MS) / CHECK_EVERY_MS; check++) page.check();
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.reports).toEqual([held('covered')]);
    page.state.under = () => page.room;
    page.check();
    expect(marks(page.line)).toEqual({ shown: true, room: false });
  });
});

describe('time in view', () => {
  it('counts only time between two checks that both found the line up, reported once it adds up to REPORT_EVERY_MS', () => {
    const page = chatPage();
    putUp(page); // The check that put it up counts nothing: until then it was not up.
    const checksToReport = REPORT_EVERY_MS / CHECK_EVERY_MS;
    for (let check = 1; check < checksToReport; check++) page.check();
    expect(page.reports).toEqual([shown()]);
    page.check();
    expect(page.reports).toEqual([shown(), seen(REPORT_EVERY_MS)]);

    // The steady clock gives fractions of a millisecond; reports are whole ones.
    for (let check = 0; check < checksToReport; check++) page.frame(CHECK_EVERY_MS + 0.3);
    expect(page.reports).toEqual([shown(), seen(REPORT_EVERY_MS), seen(Math.round(checksToReport * (CHECK_EVERY_MS + 0.3)))]);
  });

  it('never counts a gap between checks longer than MAX_GAP_MS, when the tab was too busy to draw', () => {
    const page = chatPage();
    putUp(page);
    page.check();
    page.check();
    page.frame(MAX_GAP_MS + 1);
    page.check();
    // Counted, the stalled gap would have made a report by now.
    expect(page.reports).toEqual([shown()]);
    page.check();
    expect(page.reports).toEqual([shown(), seen(1000)]);

    // A check that came late but within the gap was still watched, and counts in full.
    page.frame(MAX_GAP_MS);
    page.check();
    page.check();
    expect(page.reports).toEqual([shown(), seen(1000), seen(1000)]);
  });

  it('counts none of the time the line was held down, nor the gap before it came back up', () => {
    const page = chatPage();
    putUp(page);
    page.check();
    page.check(); // Half a second counted.
    page.setVisible(false);
    page.wait(60_000);
    page.setVisible(true); // Back up: the minute out of view counts nothing.
    page.state.under = () => page.message;
    page.check();
    page.check();
    page.check(); // Covered for three checks.
    page.state.under = () => page.room;
    page.check(); // Back up again, counting nothing.
    page.check();
    expect(page.reports.filter(report => report.kind === 'seen')).toEqual([]);
    page.check(); // Another half second: a whole one in all.
    expect(page.reports.filter(report => report.kind === 'seen')).toEqual([seen(1000)]);
  });
});

describe('the line taken down', () => {
  it('when told, for its own impression: down and its room closed at once, gone once it has faded, nothing left running', () => {
    const page = chatPage();
    putUp(page);
    const line = page.line;
    expect(page.tell({ type: LINE_HIDE, impression: 'imp-2' })).toBeUndefined();
    expect(marks(line)).toEqual({ shown: true, room: true });

    expect(page.tell({ type: LINE_HIDE, impression: 'imp-1' })).toBe(true);
    expect(marks(line)).toEqual({ shown: false, room: false });
    vi.advanceTimersByTime(FADE_MS - 1);
    expect(line.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(line.isConnected).toBe(false);

    // No frames and no listeners on the page; only the extension's next message is waited for.
    expect(page.framesWaiting()).toBe(0);
    expect([...page.docEvents.listening(), ...page.viewEvents.listening()]).toEqual([]);
    expect(page.listeners()).toBe(1);
    page.check();
    page.setVisible(false);
    expect(page.reports).toEqual([shown()]);
  });

  it('when told with no impression named, whichever line is up; with none up, a hide goes unanswered', () => {
    const page = chatPage();
    runLine(page.host);
    expect(page.tell({ type: LINE_HIDE })).toBeUndefined();
    page.tell(page.show);
    page.check();
    expect(page.tell({ type: LINE_HIDE })).toBe(true);
    expect(marks(page.line)).toEqual({ shown: false, room: false });
  });

  it('for a new impression, which replaces it; the same impression again is filled in where it is', () => {
    const page = chatPage();
    putUp(page);
    const first = page.line;
    expect(page.tell({ ...SHOW, line: 'Ship even faster' })).toBe(true);
    expect(page.lines).toHaveLength(1);
    expect(page.part('.text').textContent).toBe('Ship even faster');
    expect(marks(first)).toEqual({ shown: true, room: true });

    expect(page.tell({ ...SHOW, impression: 'imp-2', line: 'Another advertiser' })).toBe(true);
    const second = page.line;
    expect(second).not.toBe(first);
    expect(marks(first)).toEqual({ shown: false, room: false });
    expect(marks(second)).toEqual({ shown: false, room: true });
    vi.advanceTimersByTime(FADE_MS);
    expect(first.isConnected).toBe(false);
    page.check();
    expect(marks(second)).toEqual({ shown: true, room: true });

    // A late hide for the first leaves the second alone.
    expect(page.tell({ type: LINE_HIDE, impression: 'imp-1' })).toBeUndefined();
    expect(marks(second)).toEqual({ shown: true, room: true });
    expect(page.reports).toEqual([shown(), shown('imp-2')]);
    expect(page.framesWaiting()).toBe(1);
  });

  it('counts a click on the line it replaced, still fading out, for nothing: not even for the line that replaced it', () => {
    const page = chatPage();
    putUp(page);
    const replaced = page.part('button');
    page.tell({ ...SHOW, impression: 'imp-2' });
    // An answer being written scrolls the page, so the new line goes up at the next frame, before the old one is gone.
    page.docEvents.dispatch('scroll');
    page.frame();
    expect(marks(page.line)).toEqual({ shown: true, room: true });
    expect(page.lines[0]!.isConnected).toBe(true);
    // A key pressed on the old line, which still had focus: the browser marks that click a person's too.
    personClick(replaced);
    expect(page.reports.filter(report => report.kind === 'clicked')).toEqual([]);
  });

  it('at its next check once the extension that started it is gone, saying nothing more and listening for nothing', () => {
    const page = chatPage();
    putUp(page);
    const line = page.line;
    page.state.alive = false;
    page.state.under = () => page.message; // Would be said, were the extension there to hear it.
    page.check();
    expect(marks(line)).toEqual({ shown: false, room: false });
    vi.advanceTimersByTime(FADE_MS);
    expect(line.isConnected).toBe(false);
    expect(page.listeners()).toBe(0);
    expect(page.host.marker.awaitfulLine).toBe(false);
    expect(page.framesWaiting()).toBe(0);
    expect([...page.docEvents.listening(), ...page.viewEvents.listening()]).toEqual([]);
    expect(page.reports).toEqual([shown()]);

    // A tab out of view draws no frames: coming back into view is its check.
    const away = chatPage();
    putUp(away);
    away.setVisible(false);
    away.state.alive = false;
    away.setVisible(true);
    expect(away.listeners()).toBe(0);
    expect(marks(away.line)).toEqual({ shown: false, room: false });
    expect(away.reports).toEqual([shown(), held('out-of-view')]);
  });

  it('at its next message once the extension is gone, without acting on it; a new line can then start on the page', () => {
    const page = chatPage();
    putUp(page);
    page.state.alive = false;
    expect(page.tell({ ...SHOW, impression: 'imp-2' })).toBeUndefined();
    expect(page.lines).toHaveLength(1);
    expect(marks(page.line)).toEqual({ shown: false, room: false });
    expect(page.listeners()).toBe(0);
    expect(page.host.marker.awaitfulLine).toBe(false);
    vi.advanceTimersByTime(FADE_MS);
    expect(page.line.isConnected).toBe(false);

    page.state.alive = true;
    expect(runLine(page.host)).toBe(true);
    expect(page.listeners()).toBe(1);
  });
});

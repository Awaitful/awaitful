import type { LineShowMessage } from './messages';

/** What drawing the line needs from the page's document: making nodes, and nowhere to put them but its own root. */
export type LineDocument = Pick<Document, 'createElement' | 'createElementNS' | 'createTextNode' | 'documentElement'>;

/** Where something is on screen, in CSS pixels. */
export type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

/** The line as drawn. */
export interface LineView {
  /** The one element the line adds to the page; everything else is inside its closed shadow root. */
  readonly element: HTMLElement;
  /** Fill in what the line says, and the styles it is drawn with. */
  fill(show: LineShowMessage): void;
  /** Put it above the chat box: the chat box's left edge and width, and the line's top, in CSS pixels. */
  place(left: number, top: number, width: number): void;
  /** Where the line itself is drawn, the chat box's width across: what must be clear. */
  box(): Box;
  setTheme(theme: 'light' | 'dark'): void;
  /**
   * Shown, or out of sight and out of reach: no clicks, no focus, nothing read out, and nothing for the
   * page's own hit tests to find, from that moment, even while it fades.
   */
  setShown(shown: boolean): void;
  /**
   * Make the room above the chat box in the room target of the layout at this place in the line's set
   * (the show's `layouts`), shut; or in none (undefined). Each layout's room rules apply only while the
   * line has made its room there (background/lineStyles.ts), so no other element of the page is touched.
   * The page takes the strip in at once, at no height, so it grows as it opens.
   */
  makeRoom(layout: number | undefined): void;
  /** Whether the room made above the chat box is open (background/lineStyles.ts opens it while the line is on the page). */
  setRoom(open: boolean): void;
  remove(): void;
}

/**
 * Draws the line in a closed shadow root on the page's root element, outside anything the site's own
 * code renders, so the site never sees it among its nodes. It is built node by node: no markup is
 * parsed (Gemini enforces Trusted Types), and nothing is loaded from anywhere (the advertiser's icon
 * arrives as a `data:` image). It holds no styles of its own: the background inserts the page's part
 * into the tab, and sends the shadow root's part with each line, which is adopted here as a
 * constructed stylesheet (src/background/lineStyles.ts). Until the page's part is there, the line is not displayed.
 *
 * Every attribute it sets on its element, besides its `style`, is named `data-awaitful-`, and its tag
 * `awaitful-line`: no selector Awaitful's server sends may name `awaitful` (packages/shared/src/plainSelector.ts),
 * so none can find the line itself, such as an answering marker that the line's own presence would
 * keep true.
 */
export function drawLine(doc: LineDocument, onClick: () => void): LineView {
  const host = doc.createElement('awaitful-line');
  // Overridden by the inserted styles; without them the line is never drawn unstyled.
  host.style.setProperty('display', 'none');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  root.adoptedStyleSheets = [sheet];
  let css = '';
  /** Where the room is made: the place of its layout in the line's set, or nowhere. */
  let roomIn: number | undefined;

  // One bar as wide as the chat box: the advertiser's icon, their line, and at the far end who shows it.
  const button = doc.createElement('button');
  button.setAttribute('type', 'button');
  button.setAttribute('class', 'line');
  // Down until it is shown: out of reach of the keyboard, of screen readers and of clicks. On the bar,
  // which is all there is of the line, inside its closed root, where no selector of the page reaches.
  button.toggleAttribute('inert', true);
  // Its own words are English, whatever the page's language: read out in an English voice. Set inside
  // the shadow root, since Firefox does not carry a language across it.
  button.setAttribute('lang', 'en');

  const icon = piece(doc, 'img', 'icon');
  icon.setAttribute('id', 'awaitful-icon');
  icon.setAttribute('draggable', 'false');

  // The advertiser's line, then four dots that come one by one while the AI answers, which is the only
  // time the line is up; pointed at, the dots give way to the arrow of a line that opens something.
  // Both run as one piece of text, read in the line's own direction and cut at its own end when it runs
  // long: the dots go first, then the line ends in an ellipsis.
  const copy = piece(doc, 'span', 'copy');
  copy.setAttribute('dir', 'auto');
  const text = piece(doc, 'span', 'text');
  text.setAttribute('id', 'awaitful-text');
  const tail = piece(doc, 'span', 'tail');
  tail.setAttribute('aria-hidden', 'true');
  const dots = piece(doc, 'span', 'dots');
  dots.append(piece(doc, 'span', 'dot'), piece(doc, 'span', 'dot'), piece(doc, 'span', 'dot'), piece(doc, 'span', 'dot'));
  tail.append(dots, arrow(doc));
  copy.append(text, tail);

  // "Ads via Awaitful", or on the house message, that it earns nothing: said on the line itself.
  const by = piece(doc, 'span', 'by');
  by.setAttribute('id', 'awaitful-by');
  const lead = piece(doc, 'span', 'lead');

  button.append(icon, copy, by);
  // A click on the line leaves the keyboard where it was, in the chat box: keys meant for the chat
  // never land on the line. A line that opens something can still be reached with Tab (fill).
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', event => {
    // A click a script made is not a person's: only trusted clicks count, and open anything.
    if (event.isTrusted) onClick();
  });
  root.append(button);
  doc.documentElement.append(host);

  return {
    element: host,
    fill(show) {
      if (show.css !== css) {
        css = show.css;
        sheet.replaceSync(css);
      }
      // The room the background made styles for, for this set of layouts: its rules apply only to a
      // line that carries the same key, so a sheet left from another set does nothing.
      host.setAttribute('data-awaitful-key', show.layoutKey);
      const house = show.kind === 'house';
      text.replaceChildren(doc.createTextNode(show.line));
      // A house message serves when nothing is bidding: it says, on the line itself, that it earns nothing.
      lead.replaceChildren(doc.createTextNode(house ? 'House message' : 'Ads'));
      by.replaceChildren(lead, doc.createTextNode(house ? ' · earns nothing' : ' via Awaitful'));
      if (show.icon) icon.setAttribute('src', show.icon);
      else icon.removeAttribute('src');
      icon.setAttribute('alt', show.brand ?? '');
      host.toggleAttribute('data-awaitful-icon', show.icon !== undefined);
      host.toggleAttribute('data-awaitful-link', show.link);
      // A line that opens nothing is no stop for the Tab key, and is read as a button that cannot be
      // pressed. Not `disabled`: a disabled button takes no mousedown, so a click on it would take the
      // keyboard out of the chat box.
      if (show.link) {
        button.removeAttribute('tabindex');
        button.removeAttribute('aria-disabled');
      } else {
        button.setAttribute('tabindex', '-1');
        button.setAttribute('aria-disabled', 'true');
      }
      // Read out with what it is first, wherever it is drawn: who shows it, then the advertiser and the line.
      button.setAttribute(
        'aria-labelledby',
        show.icon && show.brand ? 'awaitful-by awaitful-icon awaitful-text' : 'awaitful-by awaitful-text',
      );
      if (house) button.setAttribute('title', 'A house message: nobody is paying for it, and it earns nothing.');
      else if (show.link) button.setAttribute('title', "Opens the advertiser's site in a new tab");
      else button.removeAttribute('title');
    },
    place(left, top, width) {
      // Whole pixels, as custom properties: the inserted styles reset everything else on the element.
      host.style.setProperty('--awaitful-left', Math.round(left).toFixed(0));
      host.style.setProperty('--awaitful-top', Math.round(top).toFixed(0));
      host.style.setProperty('--awaitful-width', Math.round(width).toFixed(0));
    },
    box() {
      return button.getBoundingClientRect();
    },
    setTheme(theme) {
      host.setAttribute('data-awaitful-theme', theme);
    },
    setShown(shown) {
      host.toggleAttribute('data-awaitful-shown', shown);
      button.toggleAttribute('inert', !shown);
    },
    makeRoom(layout) {
      if (layout === roomIn) return;
      roomIn = layout;
      if (layout === undefined) {
        host.removeAttribute('data-awaitful-room-in');
        return;
      }
      host.setAttribute('data-awaitful-room-in', layout.toFixed(0));
      // Read where the line is, for nothing but this: the page takes the strip in now, at no height, so
      // opening it straight after grows it rather than drawing it at its full height at once.
      host.getBoundingClientRect();
    },
    setRoom(open) {
      host.toggleAttribute('data-awaitful-room', open);
    },
    remove() {
      host.remove();
    },
  };
}

/** A piece of the line, named by the class its styles know it by. */
function piece<K extends 'span' | 'img'>(doc: LineDocument, tag: K, name: string): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.setAttribute('class', name);
  return element;
}

/** HugeIcons' arrow-up-right-01, the website's "opens elsewhere" arrow, drawn as SVG nodes. */
function arrow(doc: LineDocument): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'go');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', 'M17 7L6 18M11 6h7v7');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

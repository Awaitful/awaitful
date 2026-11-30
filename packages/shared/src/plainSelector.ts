import { SITE_RECIPES } from './constants.js';

/**
 * What a selector may be, wherever it comes from, and what no string in a page script may hold.
 *
 * A selector asks a page one question: is this there? So it is a plain selector and nothing more: tags,
 * classes and whole attribute values, joined by ASCII spaces or `>`. That is an allowlist, the one rule
 * for every selector the browser extension uses: the built-in ones (packages/browser/src/sites, held to
 * it by its tests) and the corrections Awaitful's server sends (siteRecipes.ts, checked by the server
 * before it saves one and by the extension before it uses one). Anything it does not name is refused,
 * whatever CSS would make of it: pseudo-classes and their functions, flags, escapes, comments, lists.
 *
 * An attribute's value holds only letters and marks of any script, digits, spaces, `_` and `-`. No
 * quote, backslash, punctuation or control character: a room's target becomes part of a stylesheet
 * (packages/browser/src/background/lineStyles.ts), and a line break inside a value ends the CSS string
 * it is read in, turning the rest of the selector into rules of its own. Without punctuation a value
 * can also never hold an address, a path or an email.
 *
 * Every other string in the two page scripts, the watcher and the sponsored line, is text of any kind,
 * a message's type or a site's name, so the build (packages/browser/page-bundle.ts) looks in each for
 * the pieces of a selector that would learn more than presence, after undoing what CSS allows to hide
 * them: comments, escapes and letter case. ESLint repeats those patterns for their source
 * (eslint.config.mjs), and packages/browser/src/__tests__/sites.test.ts keeps the two the same.
 */

const NAME = '-?[A-Za-z_][A-Za-z0-9_-]*';
/** A whole value in straight double quotes: letters and marks of any script, digits, spaces, `_` and `-`. */
const VALUE = '"[\\p{L}\\p{M}\\p{N} _-]*"';
/** `.class`, or `[attribute]` with or without a whole value. */
const PART = `(?:\\.${NAME}|\\[${NAME}(?:=${VALUE})?\\])`;
/** A tag with its parts, or parts alone. */
const COMPOUND = `(?:${NAME}${PART}*|${PART}+)`;
/** Compounds joined by ASCII spaces or `>`: never a tab, a line break, a no-break space or U+2028. */
const PLAIN = new RegExp(`^${COMPOUND}(?:(?: +| *> *)${COMPOUND})*$`, 'u');

/** Whether a selector is a plain one. */
export function isPlainSelector(selector: string): boolean {
  return PLAIN.test(selector);
}

/**
 * Whether the element a plain selector names carries a class, a whole attribute value or a `data-`
 * attribute, or is a direct child (`>`) of one that does. Never a bare tag reached through any
 * descendant (`[data-x="1"] button` is any button inside it), and never a bare `[class]`, `[id]`,
 * `[role]` or `[aria-label]`, which nearly every page has. The floor for the roles where a broad
 * selector fails open: an answering marker that is always there bills for nothing, and a room's target,
 * free space or a layer to look beneath that names too much lets the line over the page.
 */
export function namesItsElement(selector: string): boolean {
  const parts = selector.replace(/"[^"]*"/g, '""').trim().split(/( *> *| +)/);
  const named = (compound: string | undefined) =>
    /\.|\[-?[A-Za-z_][A-Za-z0-9_-]*=|\[data-[A-Za-z0-9_-]+\]/.test(compound ?? '');
  if (named(parts[parts.length - 1])) return true;
  return (parts[parts.length - 2] ?? '').includes('>') && named(parts[parts.length - 3]);
}

/**
 * Why a selector cannot be used, in words for whoever typed it, or undefined when it can. The words
 * follow a field's name and a line number ("Answering markers, line 2: matches part of an attribute
 * value"), so each starts in lower case and has no full stop.
 */
export function selectorProblem(selector: string): string | undefined {
  if (selector.trim() === '') return 'is empty';
  if (selector.length > SITE_RECIPES.selectorMax) return `is longer than ${SITE_RECIPES.selectorMax} characters`;
  if (/[\u0000-\u001f\u007f]/.test(selector)) return 'holds a line break or another control character';
  const [probe] = selectorProbes(selector);
  if (probe) return probe;
  // The line's element and every attribute it carries but its `style` are named awaitful (awaitful-line,
  // data-awaitful-*): a selector that could find the line could keep itself true, an answering marker
  // the line's own presence satisfies, which would hold a line up and bill for nothing. (A value never
  // matches its style, which always holds a colon, and a bare [style] fails the floor where it matters.)
  if (/awaitful/i.test(selector)) return "names the extension's own line";
  if (PLAIN.test(selector)) return undefined;
  if (/[‘’“”']/.test(selector)) return 'uses a quote other than a straight double quote (")';
  if (selector.includes('#')) return 'uses an id: write it as [id="..."]';
  if (selector.includes(',')) return 'lists more than one selector: put each on its own line';
  if (/[+~]/.test(selector)) return 'uses + or ~, which reach a neighbouring element';
  if (selector.includes('*')) return 'uses *, which matches any element';
  if (selector.includes(':')) return 'uses a pseudo-class';
  if (/\[[^\]]*=[^"]/.test(selector)) return 'has an attribute value outside straight double quotes';
  if (/"[^"]*[^\p{L}\p{M}\p{N} _\-"][^"]*"/u.test(selector)) {
    return 'has an attribute value with punctuation: only letters, digits, spaces, _ and - may be in one';
  }
  return 'is not a plain selector: tags, classes and whole attribute values, joined by spaces or >';
}

/**
 * Selector pieces that learn more than whether something is there. They share one set of flags, which
 * the ESLint copy repeats.
 */
export const SELECTOR_PROBES: ReadonlyArray<{ pattern: RegExp; problem: string }> = [
  {
    // `[href^="…"]` would read an attribute's value a letter at a time.
    pattern: /[\^*$~|]=/i,
    problem: 'matches part of an attribute value',
  },
  {
    // Also behind a browser's prefix, as `:-webkit-autofill`.
    pattern:
      /:(?:-[a-z]+-)?(?:focus|hover|active|placeholder-shown|empty|blank|checked|indeterminate|autofill|valid|invalid|user-valid|user-invalid|in-range|out-of-range|required|optional|read-only|read-write|enabled|disabled|default|target|visited|local-link|open|closed|modal|popover-open|playing|paused|fullscreen|picture-in-picture|current|past|future)\b/i,
    problem: 'tests what a person is doing',
  },
  {
    pattern: /::?-(?:webkit|moz|ms|o)-|:[a-z-]+\(/i,
    problem: "uses a selector function or a browser's own pseudo-class",
  },
  {
    // `[aria-label="Stop" i]`, spaced or not: browsers and the tests' happy-dom read flags differently.
    pattern: /["'\s][is]\s*\]/i,
    problem: 'uses a flag',
  },
];

/** The pieces in a string that would learn more than presence: none, for every string in a page script. */
export function selectorProbes(text: string): string[] {
  const readings = [text, ...asCssReadsIt(text)];
  return SELECTOR_PROBES.filter(probe => readings.some(reading => probe.pattern.test(reading))).map(
    probe => probe.problem,
  );
}

const COMMENT = /\/\*[\s\S]*?\*\//g;

/**
 * The text as CSS reads it, with what CSS allows to hide a selector's pieces undone: line breaks made
 * one (as CSS does before anything else), comments, escapes (`\70` is `p`) and letter case. A comment
 * vanishes between a colon and a name (`:/**\/focus` is `:focus`) but parts two words (`Stop/**\/i` is a
 * value and a flag), so both readings are given.
 */
function asCssReadsIt(text: string): string[] {
  const lines = text.replace(/\r\n?|\f/g, '\n');
  return [lines.replace(COMMENT, ''), lines.replace(COMMENT, ' ')].map(withoutEscapes);
}

function withoutEscapes(text: string): string {
  return text
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_escape, hex: string) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    })
    .replace(/\\(.)/g, '$1')
    .toLowerCase();
}

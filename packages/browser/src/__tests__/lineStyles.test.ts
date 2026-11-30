import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SiteId, SiteLayout } from '@awaitful/shared';
import { DOTS_MS, ELEMENT_CSS, LINE_CSS, PALETTE, ROOM_MS, roomCss, type TokenColour } from '../background/lineStyles';
import { effectiveSites } from '../background/siteRecipes';
import { FADE_MS } from '../line/run';
import { LINE_HEIGHT, LINE_ROOM } from '../line/size';
import { SITES } from '../sites';
import { BUILT_IN } from '../sites/builtIn';

/**
 * The sponsored line's styles (src/background/lineStyles.ts): its colours held to the website's tokens,
 * the page's part inserted with every declaration important and every rule hung off the line's element,
 * the room it opens above each site's chat box, keyed to the set of layouts it was made for, and the
 * line's own part inside its shadow root.
 */

/** The key each site's built-in set goes by (src/background/siteRecipes.ts). */
const keyOf = (site: SiteId) => effectiveSites()[site].layoutKey;

/** The page's part of the styles as a chat tab of a site gets them with its built-in set: the element's, then its room's. */
const pageCss = (site: SiteId) => `${ELEMENT_CSS}${roomCss(keyOf(site), BUILT_IN[site].layouts)}`;

/** The line's element as the room styles for a site's built-in set name it, once it has made its room in the layout at this place in the set. */
const madeIn = (site: SiteId, layout: number) => `awaitful-line[data-awaitful-key="${keyOf(site)}"][data-awaitful-room-in="${layout}"]`;

/** A value as CSS reads it: a run of spaces is one space. */
const oneSpaced = (value: string) => value.trim().replace(/\s+/g, ' ');

/** The website's primitive tokens (packages/shared/styles/primitives.css), each name with its value. */
const tokens = new Map<string, string>(
  [
    ...readFileSync(join(import.meta.dirname, '..', '..', '..', 'shared', 'styles', 'primitives.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g),
  ].map(([, name, value]) => [name!, oneSpaced(value!)]),
);

interface Rule {
  selectors: string[];
  /** Each declaration as written, its semicolon left off. */
  declarations: string[];
  /** Whether it sits in a `prefers-reduced-motion: reduce` block. */
  reducedMotion: boolean;
  /** Where it starts in the stylesheet: of two rules that weigh the same, the later one wins. */
  at: number;
}

const RULE = /([^{}]+)\{([^{}]*)\}/g;
const REDUCED_MOTION = /@media \(prefers-reduced-motion: reduce\) \{(?:[^{}]*\{[^{}]*\})*\s*\}/g;
/** A block of keyframes: its name, and its steps, each a rule whose selectors are percentages. */
const KEYFRAMES = /@keyframes ([\w-]+) \{((?:[^{}]*\{[^{}]*\})*\s*)\}/g;

/** Each block of keyframes in a stylesheet, by name, as rules of its own. */
function keyframesOf(css: string): Map<string, Rule[]> {
  return new Map([...css.matchAll(KEYFRAMES)].map(({ 1: name, 2: steps }) => [name!, rulesOf(steps!)]));
}

/**
 * Every rule in a stylesheet, keyframes left out (`keyframesOf` reads them). The stylesheet must hold
 * rules, media blocks of rules and keyframes and nothing else, so a declaration this could not read
 * cannot slip past the tests that read them.
 */
function rulesOf(stylesheet: string): Rule[] {
  const css = stylesheet.replace(KEYFRAMES, '');
  const unread = css.replace(RULE, '').replace(/@media[^{}]*\{\s*\}/g, '').trim();
  if (unread !== '') throw new Error(`Not read as rules: ${unread}`);
  const reduced = [...css.matchAll(REDUCED_MOTION)].map(({ index, 0: block }) => [index, index + block.length] as const);
  return [...css.matchAll(RULE)].map(({ index, 1: selectors, 2: body }) => ({
    // The selectors here are the site's plain ones (sites/builtIn.ts) and the line's own: none holds a comma.
    selectors: selectors!.split(',').map(selector => selector.trim()),
    declarations: body!
      .split(';')
      .map(declaration => declaration.trim())
      .filter(Boolean),
    reducedMotion: reduced.some(([start, end]) => index > start && index < end),
    at: index,
  }));
}

/** What a rule sets a property to, without `!important`; of two, the last, as in CSS. */
function valueOf(rule: Rule, property: string): string | undefined {
  let value: string | undefined;
  for (const declaration of rule.declarations) {
    const colon = declaration.indexOf(':');
    if (declaration.slice(0, colon).trim() === property) value = declaration.slice(colon + 1).replace(/\s*!important$/, '').trim();
  }
  return value;
}

/** The rule outside any media block that lists this selector. */
function ruleFor(rules: Rule[], selector: string): Rule {
  const rule = rules.find(candidate => !candidate.reducedMotion && candidate.selectors.includes(selector));
  if (!rule) throw new Error(`No rule for ${selector}`);
  return rule;
}

/**
 * Each selector whose transition someone who asks for reduced motion still gets: one with no rule after
 * it in a reduced-motion block that sets its transition to none.
 */
function stillMoving(rules: Rule[]): string[] {
  return rules
    .filter(rule => !rule.reducedMotion && (valueOf(rule, 'transition') ?? 'none') !== 'none')
    .flatMap(rule =>
      rule.selectors.filter(
        selector =>
          !rules.some(
            still =>
              still.reducedMotion && still.at > rule.at && still.selectors.includes(selector) && valueOf(still, 'transition') === 'none',
          ),
      ),
    );
}

/** How long a `transition` takes to finish, in milliseconds: its slowest part's duration and delay together. */
function finishesAfterMs(transition: string): number {
  return Math.max(
    ...transition
      // A timing function holds commas of its own, and no times.
      .replace(/[\w-]+\([^()]*\)/g, '')
      .split(',')
      .map(part =>
        [...part.matchAll(/(\d*\.?\d+)(ms|s)\b/g)].reduce((total, [, amount, unit]) => total + Number(amount) * (unit === 's' ? 1000 : 1), 0),
      ),
  );
}

/** A selector on the line's element itself. */
const ON_THE_LINE = /^awaitful-line(\[[\w-]+(="[^"]*")?\])*$/;
/**
 * A selector that matches only while a line carrying a set's key is on the page and has made its room
 * in one of the set's layouts, with what it then matches: a strip of room. Its groups: the key, the
 * layout's place in the set, whether the line holds the room open, and the strip.
 */
const WHILE_THE_LINE_IS_UP =
  /^html:has\(> awaitful-line\[data-awaitful-key="([0-9a-f]{8})"\]\[data-awaitful-room-in="(\d+)"\](\[data-awaitful-room\])?\) (.+)$/;

const PSEUDO = { start: '::before', end: '::after' } as const;

/**
 * The strips a set of layouts asks for, each with the layout it is made for: an empty first or last part
 * of each layout's room target, where it has one.
 */
const stripsOf = (layouts: readonly SiteLayout[]) =>
  layouts.flatMap(({ room }, layout) => (room ? [{ layout, strip: `${room.target}${PSEUDO[room.at]}` }] : []));
const stripsFor = (site: SiteId) => stripsOf(BUILT_IN[site].layouts);
/** Each room rule's selectors in a stylesheet, read as the layout it is for and the strip it matches. */
const stripsIn = (css: string) =>
  rulesOf(css)
    .flatMap(rule => rule.selectors)
    .flatMap(selector => {
      const match = selector.match(WHILE_THE_LINE_IS_UP);
      return match ? [{ layout: Number(match[2]), strip: match[4]! }] : [];
    });

type Rgb = readonly [number, number, number];

/** A token's `oklch(L% C h)` as sRGB channels from 0 to 1, as a screen shows it (clipped to what sRGB holds). */
function srgbOf(value: string): Rgb {
  const match = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)$/.exec(oneSpaced(value));
  if (!match) throw new Error(`Not a colour this reads: ${value}`);
  const [lightness, chroma, hue] = [Number(match[1]) / 100, Number(match[2]), (Number(match[3]) * Math.PI) / 180];
  const [a, b] = [chroma * Math.cos(hue), chroma * Math.sin(hue)];
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(channel => Math.min(1, Math.max(0, channel)));
  return linear.map(channel => (channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055)) as unknown as Rgb;
}

/** WCAG's contrast ratio between two colours. */
function contrast(x: Rgb, y: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, b] = rgb.map(channel => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [high, low] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (high! + 0.05) / (low! + 0.05);
}

/** A colour laid over another at its opacity, as a browser blends them, and as `color-mix(in srgb)` mixes them. */
function laidOver(top: TokenColour, under: Rgb): Rgb {
  const alpha = top.alpha ?? 1;
  return srgbOf(top.value).map((channel, i) => alpha * channel + (1 - alpha) * under[i]!) as unknown as Rgb;
}

describe('PALETTE', () => {
  it('holds every colour to the website token it names, in both themes', () => {
    expect(tokens.size).toBeGreaterThan(20);
    for (const [theme, roles] of Object.entries(PALETTE)) {
      for (const [role, { token, value }] of Object.entries(roles)) {
        expect(oneSpaced(value), `${theme} ${role} (${token})`).toBe(tokens.get(token));
      }
    }
  });

  it('keeps the line readable on its bar at rest, pointed at and pressed, in both themes', () => {
    for (const [theme, p] of Object.entries(PALETTE)) {
      const surface = srgbOf(p.surface.value);
      for (const [state, under] of [
        ['at rest', surface],
        ['pointed at', laidOver(p.hover, surface)],
        ['pressed', laidOver(p.press, surface)],
      ] as const) {
        // Text at the line's size reads at 4.5:1 or more (WCAG AA): the advertiser's line, and who shows it.
        expect(contrast(srgbOf(p.ink.value), under), `${theme} line ${state}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(srgbOf(p.muted.value), under), `${theme} label ${state}`).toBeGreaterThanOrEqual(4.5);
      }
      // The dots, shown only at rest, are a graphic: 3:1.
      expect(contrast(srgbOf(p.signal.value), surface), `${theme} dots`).toBeGreaterThanOrEqual(3);
    }
  });

  it("lays its hover and press colours over the line's own surface, made opaque, as the theme's styles say", () => {
    for (const [theme, selector] of [
      ['light', 'awaitful-line'],
      ['dark', 'awaitful-line[data-awaitful-theme="dark"]'],
    ] as const) {
      const rule = ruleFor(rulesOf(pageCss('grok.com')), selector);
      const p = PALETTE[theme];
      for (const role of ['hover', 'press'] as const) {
        const { value, alpha } = p[role];
        const expected = alpha === undefined ? value : `color-mix(in srgb, ${value} ${Math.round(alpha * 100)}%, ${p.surface.value})`;
        expect(valueOf(rule, `--awaitful-${role}`), `${theme} ${role}`).toBe(expected);
      }
      expect(p.surface.alpha, `${theme} surface`).toBeUndefined();
    }
  });
});

describe('pageCss', () => {
  it('makes every declaration important, so nothing on the page outweighs it', () => {
    for (const { site } of SITES) {
      const declarations = rulesOf(pageCss(site)).flatMap(rule => rule.declarations);
      expect(declarations.length, site).toBeGreaterThan(40);
      for (const declaration of declarations) expect(declaration, site).toMatch(/\s!important$/);
    }
  });

  it("hangs every rule off the line's element, so with no line on the page it does nothing", () => {
    for (const { site } of SITES) {
      for (const selector of rulesOf(pageCss(site)).flatMap(rule => rule.selectors)) {
        expect(ON_THE_LINE.test(selector) || WHILE_THE_LINE_IS_UP.test(selector), `${site}: ${selector}`).toBe(true);
      }
    }
  });

  it("makes room where the site's layouts ask for it, before or after its target as the slot says, and nowhere else", () => {
    for (const { site } of SITES) {
      const strips = new Set(stripsIn(pageCss(site)).map(({ layout, strip }) => `${layout} ${strip}`));
      expect([...strips].sort(), site).toEqual(stripsFor(site).map(({ layout, strip }) => `${layout} ${strip}`).sort());
    }
    // Where the page leaves space of its own, nothing of the page is touched at all.
    expect(stripsFor('grok.com')).toEqual([]);
    expect(SITES.filter(({ site }) => stripsFor(site).length > 0).length).toBeGreaterThan(0);
  });

  it('takes no clicks in the room it makes: they reach the page as before', () => {
    for (const { site } of SITES) {
      const rules = rulesOf(pageCss(site));
      for (const { layout, strip } of stripsFor(site)) {
        expect(valueOf(ruleFor(rules, `html:has(> ${madeIn(site, layout)}) ${strip}`), 'pointer-events'), strip).toBe('none');
      }
    }
  });

  it("styles nothing of the page until the line has made its room, once it has checked the target, and opens it only while the line holds it open", () => {
    for (const { site } of SITES) {
      const rules = rulesOf(pageCss(site)).filter(rule => rule.selectors.every(selector => WHILE_THE_LINE_IS_UP.test(selector)));
      // No rule of the page's elements applies to a line that is only on the page: every one needs the
      // room made (src/line/run.ts makes it only in a target that names one element, holding the chat box).
      const page = rulesOf(pageCss(site)).filter(rule => !rule.selectors.every(selector => ON_THE_LINE.test(selector)));
      expect(page, site).toEqual(rules);
      const opened = rules.filter(rule => (valueOf(rule, 'height') ?? '0') !== '0');
      for (const rule of opened) {
        expect(valueOf(rule, 'height'), site).toBe(`${LINE_ROOM}px`);
        for (const selector of rule.selectors) expect(selector.match(WHILE_THE_LINE_IS_UP)?.[3], site).toBe('[data-awaitful-room]');
      }
      for (const { layout, strip } of stripsFor(site)) {
        // Drawn, and shut, from the moment the line makes it, so opening it has somewhere to start.
        const shut = ruleFor(rules, `html:has(> ${madeIn(site, layout)}) ${strip}`);
        expect([valueOf(shut, 'content'), valueOf(shut, 'height')], strip).toEqual(['""', '0']);
        expect(opened.some(rule => rule.selectors.includes(`html:has(> ${madeIn(site, layout)}[data-awaitful-room]) ${strip}`)), strip).toBe(true);
      }
    }
  });

  it('turns every transition off for someone who asks for reduced motion', () => {
    for (const { site } of SITES) {
      const rules = rulesOf(pageCss(site));
      // The line's own fade in and out, and its room opening, where it makes one.
      expect(rules.filter(rule => !rule.reducedMotion && valueOf(rule, 'transition') !== undefined).length, site).toBe(2 + stripsFor(site).length);
      expect(stillMoving(rules), site).toEqual([]);
    }
  });

  it('puts the line where it stays the moment it goes up, so it is checked there, and moves it only as it fades out', () => {
    for (const { site } of SITES) {
      const rules = rulesOf(pageCss(site)).filter(rule => !rule.reducedMotion);
      expect(valueOf(ruleFor(rules, 'awaitful-line[data-awaitful-shown]'), 'transition'), site).not.toMatch(/transform|all/);
      expect(valueOf(ruleFor(rules, 'awaitful-line'), 'transition'), site).toMatch(/transform/);
    }
  });

  it('has shut the room and faded the line out by the time the line takes itself off the page', () => {
    // Once the line's element goes, its room goes with it at once: a room still closing would jump shut.
    expect(ROOM_MS).toBeLessThan(FADE_MS);
    for (const { site } of SITES) {
      const rules = rulesOf(pageCss(site)).filter(rule => !rule.reducedMotion);
      const room = rules.filter(
        rule => rule.selectors.every(selector => WHILE_THE_LINE_IS_UP.test(selector)) && valueOf(rule, 'transition') !== undefined,
      );
      expect(room.length, site).toBe(stripsFor(site).length);
      for (const rule of room) expect(finishesAfterMs(valueOf(rule, 'transition') ?? ''), site).toBe(ROOM_MS);
      // The line fades out with the transition its element has while it is not shown.
      const fadeOut = valueOf(ruleFor(rules, 'awaitful-line'), 'transition') ?? '';
      expect(finishesAfterMs(fadeOut), site).toBeGreaterThan(0);
      expect(finishesAfterMs(fadeOut), site).toBeLessThanOrEqual(FADE_MS);
    }
  });
});

describe('roomCss', () => {
  const claude = BUILT_IN['claude.ai'].layouts;

  it("keys every room rule to the line carrying its set's key, so a sheet left from another set matches no line", () => {
    const rules = rulesOf(roomCss('0123abcd', claude));
    expect(rules.length).toBeGreaterThan(0);
    for (const selector of rules.flatMap(rule => rule.selectors)) {
      expect(selector.match(WHILE_THE_LINE_IS_UP)?.[1], selector).toBe('0123abcd');
    }
    // The element's own styles are the same for every set, and named by no key and no room.
    expect(ELEMENT_CSS).not.toMatch(/data-awaitful-key|data-awaitful-room/);
  });

  it("keys each layout's rules to the line having made its room in that layout, so another layout's target is never touched", () => {
    const room = (target: string): SiteLayout => ({ chatBox: [`${target} > .box`], room: { target, at: 'start' } });
    // A set with room in two layouts, and space the page leaves in a third, between them. Each room's
    // three rules (shut, open, and with reduced motion) name its own layout's place in the set.
    const set = [room('main .dock'), { chatBox: ['main .box'], free: { within: 'main .space' } }, room('main .other')];
    expect(stripsIn(roomCss('0123abcd', set))).toEqual([
      ...Array(3).fill({ layout: 0, strip: 'main .dock::before' }),
      ...Array(3).fill({ layout: 2, strip: 'main .other::before' }),
    ]);
  });

  it('makes no rules for a set that makes no room, nor for a key this extension would not make', () => {
    expect(roomCss(keyOf('grok.com'), BUILT_IN['grok.com'].layouts)).toBe('');
    for (const key of ['', '0123ABCD', '0123abc', '0123abcde', '"] *', 'g123abcd']) expect(roomCss(key, claude), key).toBe('');
  });

  it('checks each target again where it becomes part of the stylesheet, and leaves out one that is not a plain selector', () => {
    const room = (target: string, at: 'start' | 'end' = 'start'): SiteLayout => ({ chatBox: ['main .box'], room: { target, at } });
    const hostile = [
      // A line break ends the CSS string a value is read in: the rest would be rules of its own.
      room('[x="\n] } * { display: none !important } a {"]'),
      room('main { display: none } x'),
      room('main, body'),
      room('main:has(textarea)'),
      room('[href^="https://chatgpt.com/c/"]'),
      // Where a strip goes is before or after its target, and nothing else.
      { chatBox: ['main .box'], room: { target: 'main .dock', at: 'middle' } } as unknown as SiteLayout,
    ];
    expect(roomCss('0123abcd', hostile)).toBe('');
    const css = roomCss('0123abcd', [...hostile, room('main .dock', 'end')]);
    expect([...new Set(stripsIn(css).map(({ layout, strip }) => `${layout} ${strip}`))]).toEqual([`${hostile.length} main .dock::after`]);
    expect(css).not.toMatch(/display: none|body|textarea|href/);
  });
});

describe('LINE_CSS', () => {
  const rules = rulesOf(LINE_CSS);
  const keyframes = keyframesOf(LINE_CSS);

  it('styles every part the line draws', () => {
    for (const part of ['.line', '.icon', '.copy', '.text', '.tail', '.dots', '.dot', '.go', '.by', '.lead']) {
      expect(ruleFor(rules, part).declarations.length, part).toBeGreaterThan(0);
    }
  });

  it("is one bar exactly the chat box's width, the whole of it the button", () => {
    // The element is placed at the chat box's left and width (src/line/run.ts), with nothing inside it but the bar.
    for (const { site } of SITES) {
      expect(valueOf(ruleFor(rulesOf(pageCss(site)), 'awaitful-line'), 'padding'), site).toBe('0');
    }
    expect(valueOf(ruleFor(rules, '.line'), 'width')).toBe('100%');
    expect(valueOf(ruleFor(rules, '.line'), 'height')).toBe('100%');
  });

  it('never cuts who shows the line: a long line loses its dots and then its own end instead', () => {
    expect(valueOf(ruleFor(rules, '.by'), 'flex')).toBe('none');
    expect(valueOf(ruleFor(rules, '.by'), 'margin-left')).toBe('auto');
    const copy = ruleFor(rules, '.copy');
    expect([valueOf(copy, 'min-width'), valueOf(copy, 'overflow'), valueOf(copy, 'text-overflow')]).toEqual(['0', 'hidden', 'ellipsis']);
    // The dots are one box inside the text's run: an ellipsis takes such a box at the end of the run before any letter.
    expect(valueOf(ruleFor(rules, '.tail'), 'display')).toBe('inline-grid');
    // One line of text: without it a long line wraps out of the bar instead of ending in an ellipsis.
    expect(valueOf(ruleFor(rules, '.line'), 'white-space')).toBe('nowrap');
  });

  it("sets the line's text and who shows it on one baseline, in the middle of the bar, and ends a cut line in the text's weight", () => {
    const copy = ruleFor(rules, '.copy');
    const by = ruleFor(rules, '.by');
    expect([valueOf(copy, 'align-self'), valueOf(by, 'align-self')]).toEqual(['baseline', 'baseline']);
    // The text's line, as tall as the element says, in the middle of the bar inside its border.
    const textLine = parseFloat(valueOf(ruleFor(rulesOf(pageCss('grok.com')), 'awaitful-line'), 'line-height') ?? '');
    const border = parseFloat(valueOf(ruleFor(rules, '.line'), 'border') ?? '');
    const top = `${(LINE_HEIGHT - 2 * border - textLine) / 2}px`;
    expect([valueOf(copy, 'margin-top'), valueOf(by, 'margin-top')]).toEqual([top, top]);
    // The ellipsis is drawn in the style of what holds the text.
    expect(valueOf(copy, 'font-weight')).toBe(valueOf(ruleFor(rules, '.text'), 'font-weight'));
  });

  it('deepens, underlines and presses only a line that opens something', () => {
    for (const property of ['background', 'background-color', 'text-decoration-color', 'transform']) {
      const states = rules.filter(
        rule => !rule.reducedMotion && valueOf(rule, property) !== undefined && rule.selectors.some(selector => /:hover|:active/.test(selector)),
      );
      for (const rule of states) for (const selector of rule.selectors) expect(selector, property).toMatch(/^:host\(\[data-awaitful-link\]\) /);
    }
    expect(valueOf(ruleFor(rules, ':host([data-awaitful-link]) .line:hover'), 'background')).toBe('var(--awaitful-hover)');
    expect(valueOf(ruleFor(rules, ':host([data-awaitful-link]) .line:active'), 'background')).toBe('var(--awaitful-press)');
    expect(valueOf(ruleFor(rules, ':host([data-awaitful-link]) .line:hover .text'), 'text-decoration-color')).toBe('var(--awaitful-muted)');
  });

  it("keeps an icon in its own shape, never cropped, and no wider than a short word", () => {
    const icon = ruleFor(rules, '.icon');
    expect([valueOf(icon, 'object-fit'), valueOf(icon, 'height'), valueOf(icon, 'max-width')]).toEqual(['contain', '20px', '56px']);
  });

  it('brings the four dots in one by one, all within one cycle, each from none to shown, and starts again', () => {
    for (const n of [1, 2, 3, 4]) {
      const animation = valueOf(ruleFor(rules, `.dot:nth-child(${n})`), 'animation') ?? '';
      expect(animation, `dot ${n}`).toBe(`awaitful-dot-${n} ${DOTS_MS}ms linear infinite`);
      const steps = keyframes.get(`awaitful-dot-${n}`);
      expect(steps, `dot ${n}`).toBeDefined();
      // Hidden until its fifth of the cycle, then shown to the end of it; at the start of the next, hidden again.
      const hidden = steps!.find(step => valueOf(step, 'background-color') === 'transparent');
      const shown = steps!.find(step => valueOf(step, 'background-color') === 'var(--awaitful-signal)');
      expect(hidden?.selectors, `dot ${n}`).toEqual(['0%', `${n * 20}%`]);
      expect(shown?.selectors, `dot ${n}`).toEqual([`${n * 20 + 5}%`, '100%']);
    }
    // At rest, a dot is not drawn: before it comes, and on a line that is down, where the dots stop.
    expect(valueOf(ruleFor(rules, '.dot'), 'background')).toBe('transparent');
    expect(valueOf(ruleFor(rules, ':host(:not([data-awaitful-shown])) .dot'), 'animation')).toBe('none');
  });

  it('draws no dots at all for someone who asks for reduced motion', () => {
    const animated = rules.filter(rule => !rule.reducedMotion && (valueOf(rule, 'animation') ?? 'none') !== 'none');
    expect(animated.length).toBe(4);
    // Every animation is a dot's, inside the dots, which are not drawn.
    for (const rule of animated) for (const selector of rule.selectors) expect(selector).toMatch(/^\.dot:nth-child\(\d\)$/);
    const still = rules.filter(rule => rule.reducedMotion && rule.selectors.includes('.dots'));
    expect(still.some(rule => valueOf(rule, 'display') === 'none')).toBe(true);
  });

  it('trades the dots for the arrow when pointed at or reached with the keyboard, only on a line that opens something', () => {
    for (const state of [':hover', ':focus-visible']) {
      expect(valueOf(ruleFor(rules, `:host([data-awaitful-link]) .line${state} .dots`), 'visibility'), state).toBe('hidden');
      expect(valueOf(ruleFor(rules, `:host([data-awaitful-link]) .line${state} .go`), 'color'), state).toBe('var(--awaitful-ink)');
    }
    expect(valueOf(ruleFor(rules, '.go'), 'color')).toBe('transparent');
  });

  it("gives nothing in the text's run a layer of its own, which Chrome would draw over the ellipsis", () => {
    // Opacity below 1, a transform, a filter or a will-change on a box in the run, or an animation of
    // either, makes a layer of its own. The arrow's path may move: inside an SVG, that makes none.
    const layered = ['opacity', 'transform', 'filter', 'will-change'];
    const inRun = (selector: string) => /\.(copy|text|tail|dots|dot|go)$/.test(selector);
    for (const rule of rules.filter(rule => !rule.reducedMotion)) {
      for (const selector of rule.selectors.filter(inRun)) {
        for (const property of layered) expect(valueOf(rule, property), `${selector} ${property}`).toBeUndefined();
      }
    }
    for (const [name, steps] of keyframes) {
      for (const step of steps) for (const property of layered) expect(valueOf(step, property), `${name} ${property}`).toBeUndefined();
    }
  });

  it('takes no clicks while the line is not shown, fading out included', () => {
    expect(valueOf(ruleFor(rules, '.line'), 'pointer-events')).toBe('auto');
    expect(valueOf(ruleFor(rules, ':host(:not([data-awaitful-shown])) .line'), 'pointer-events')).toBe('none');
  });

  it('shows the icon only on a line that has one, and the arrow only on a line that opens something', () => {
    expect(valueOf(ruleFor(rules, '.icon'), 'display')).toBe('none');
    expect(valueOf(ruleFor(rules, ':host([data-awaitful-icon]) .icon'), 'display')).toBe('block');
    expect(valueOf(ruleFor(rules, '.go'), 'display')).toBe('none');
    expect(valueOf(ruleFor(rules, ':host([data-awaitful-link]) .go'), 'display')).toBe('block');
  });

  it('turns every transition off for someone who asks for reduced motion', () => {
    expect(stillMoving(rules)).toEqual([]);
  });
});

describe("the line's styles", () => {
  it('load nothing from anywhere: neither part names an address', () => {
    for (const css of [...SITES.map(({ site }) => pageCss(site)), LINE_CSS]) {
      expect(css).not.toMatch(/https?:|\/\/|url\(|@import/i);
    }
  });
});

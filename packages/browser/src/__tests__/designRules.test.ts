import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The website's design rules (DESIGN.md), held for the browser extension too. It draws from the same
 * token layer in @awaitful/shared, so the same mistakes would land the same way: a raw colour that
 * ignores dark mode, a token name that does not exist and silently renders nothing, a duration that
 * reduced motion cannot reach.
 */

const SRC = join(import.meta.dirname, '..');
const TOKENS = join(SRC, '..', '..', 'shared', 'styles');

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

const read = (root: string, label: string) =>
  cssFiles(root).map(path => ({
    path: `${label}${path.slice(root.length + 1)}`,
    css: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }));

const sheets = read(SRC, '');
const tokenSheets = read(TOKENS, 'shared/styles/');

/** Words an `animation` value can hold besides a keyframes name. */
const ANIMATION_WORDS = new Set([
  'none', 'linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end', 'infinite',
  'normal', 'reverse', 'alternate', 'alternate-reverse', 'forwards', 'backwards', 'both', 'running',
  'paused', 'initial', 'inherit', 'unset',
]);

/** The keyframes names a sheet animates, from `animation` and `animation-name`. */
function animationNames(css: string): string[] {
  const names: string[] = [];
  for (const m of css.matchAll(/(?:^|[\s;{])animation(?:-name)?\s*:\s*([^;}]+)/g)) {
    let value = m[1]!.replace(/!important/g, '');
    // Functions first, innermost out (var(), cubic-bezier(), steps()), so their commas do not split.
    for (let prev = ''; prev !== value; ) [prev, value] = [value, value.replace(/[\w-]+\([^()]*\)/g, ' ')];
    for (const token of value.split(/[\s,]+/)) {
      if (token && !ANIMATION_WORDS.has(token) && !/^-?[\d.]+(m?s)?$/.test(token)) names.push(token);
    }
  }
  return names;
}

describe('DESIGN.md §1 - the browser consumes the semantic layer only', () => {
  it('found its sheets and the shared token layer', () => {
    expect(sheets.length).toBeGreaterThan(3);
    expect(tokenSheets.map(s => s.path)).toContain('shared/styles/tokens.css');
  });

  it('never writes a raw colour', () => {
    const offenders = sheets.filter(s => /oklch\(|#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(s.css));
    expect(offenders.map(s => s.path)).toEqual([]);
  });

  it('never reaches past the semantic layer into a primitive ramp', () => {
    const offenders = sheets.filter(s => /var\(--(neutral|accent|paper)-\d/.test(s.css));
    expect(offenders.map(s => s.path)).toEqual([]);
  });

  it('reads only custom properties that are defined somewhere', () => {
    // An undefined custom property does not error: the declaration is dropped at computed-value time
    // and the element quietly renders the inherited value instead.
    const defined = new Set(
      [...tokenSheets, ...sheets].flatMap(s => [...s.css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(m => m[1])),
    );
    const undefinedUses = sheets.flatMap(s =>
      [...s.css.matchAll(/var\(\s*(--[a-z0-9-]+)/g)]
        .map(m => m[1]!)
        .filter(name => !defined.has(name))
        .map(name => `${s.path}: ${name}`),
    );
    expect([...new Set(undefinedUses)]).toEqual([]);
  });
});

describe('DESIGN.md §2 - colour does the job its token is named for', () => {
  /**
   * --color-interactive-text is the label on a solid green button. Anywhere else it is white on a
   * light page and near-black on a dark one: the popup's "devices" link once used it, at 1.06:1 and
   * 1:1, and vanished. So it may only appear in a rule that also paints the button's background.
   */
  it('uses the button-label colour only on the button it labels', () => {
    const rules = sheets.flatMap(s =>
      [...s.css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ path: s.path, selector: m[1]!.trim(), body: m[2]! })),
    );
    const misused = rules
      .filter(r => /color:\s*var\(--color-interactive-text\)/.test(r.body))
      .filter(r => !/background(?:-color)?:\s*var\(--color-interactive\)/.test(r.body))
      .map(r => `${r.path}: ${r.selector}`);
    expect(misused).toEqual([]);
  });
});

describe('DESIGN.md §motion - transitions take their timing from the motion tokens', () => {
  const transitions = sheets.flatMap(s =>
    [...s.css.matchAll(/transition(?:-duration)?\s*:([^;]+);/g)].map(m => ({ path: s.path, value: m[1]!.trim() })),
  );

  it('found the transitions to check', () => {
    expect(transitions.length).toBeGreaterThan(3);
  });

  it('never hardcodes a duration, so reduced motion collapses every one of them', () => {
    const offenders = transitions.filter(t => /\b\d+(\.\d+)?m?s\b/.test(t.value));
    expect(offenders).toEqual([]);
  });

  it('never transitions `all`', () => {
    expect(transitions.filter(t => /\ball\b/.test(t.value))).toEqual([]);
  });
});

describe('motion - every CSS module defines the keyframes it animates', () => {
  /**
   * A CSS module renames every animation it names to its own scoped copy, so a keyframe declared in
   * a global sheet is never found from one. The website's spinners named a global `spin` this way and
   * never turned, on every page, with nothing failing.
   */
  it('names no keyframes it does not define itself', () => {
    const missing = sheets
      .filter(s => s.path.endsWith('.module.css'))
      .flatMap(s => {
        const css = s.css.replace(/\/\*[\s\S]*?\*\//g, '');
        const defined = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1]));
        return animationNames(css).filter(name => !defined.has(name)).map(name => `${s.path}: ${name}`);
      });
    expect([...new Set(missing)]).toEqual([]);
  });

  it('reads an animation value the way CSS does', () => {
    expect(animationNames('.a { animation: spin 0.65s linear infinite; }')).toEqual(['spin']);
    expect(animationNames('.a { animation: rise 300ms cubic-bezier(0.3, 0, 0.2, 1) both, fade var(--duration-base) var(--ease-out); }')).toEqual(['rise', 'fade']);
    expect(animationNames('.a { animation: none !important; animation-duration: 0.01ms; }')).toEqual([]);
  });
});

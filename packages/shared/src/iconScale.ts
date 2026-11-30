/**
 * Icon sizing, as tokens. The single source of truth - never pass a bare number. Shared, because the
 * browser extension's pages draw the same HugeIcons as the website and must hold the same ink weight.
 *
 * HugeIcons are drawn on a 24px grid with a 1.5px stroke, so the stroke you actually SEE is
 * `strokeWidth × (size / 24)`. That is the whole problem: render at 15px and a 2px stroke lands at
 * 1.25px, which falls between device pixels, and the anti-aliaser breaks a thin diagonal into a
 * dotted line. Icons across the app were doing exactly that (sizes of 15, 14, 13, 11), which is why
 * their strokes looked dotted rather than drawn.
 *
 * So this scale does two things at once:
 *
 *   1. It never goes below 18px, which is also what DESIGN.md already asked for ("typically 18-22").
 *   2. It DERIVES the stroke from the size, so the on-screen ink weight stays at the native 1.5px
 *      whatever the icon's size. A 24px icon gets a 1.5 stroke; an 18px icon gets 2.0. Both put the
 *      same amount of ink on screen, which is the only way a set of icons at different sizes reads
 *      as one family.
 *
 * Colour is deliberately NOT baked in: the egress list needs error/success tints, not currentColor.
 */

/** The grid HugeIcons are authored on, and the stroke weight they are authored with. */
const GRID_PX = 24;
const NATIVE_STROKE_PX = 1.5;

export const ICON_SIZE = {
  /**
   * The floor. Chrome affordances inside compact controls: chevrons, arrows, copy buttons, badge
   * marks, row-action buttons. Not a crispness floor - the derived stroke keeps ANY size crisp -
   * but a LEGIBILITY one: below 16 the compensated stroke grows so thick against the 24px art that
   * neighbouring strokes merge into a blob.
   */
  xs: 16,
  /** Content marks that sit inline with body text: list bullets, status marks, notices. */
  sm: 18,
  /** The default: nav links, buttons, most UI furniture. */
  md: 20,
  /** Section and card marks. */
  lg: 22,
  /** The native grid, and so the crispest possible render. Feature marks. */
  xl: 24,
} as const;

export type IconSizeToken = keyof typeof ICON_SIZE;

/**
 * The stroke that keeps a rendered icon's ink weight at the native 1.5px for a given size.
 * Exported for the test that pins the rule, and for the rare component that sizes itself.
 */
export function iconStroke(sizePx: number): number {
  return (NATIVE_STROKE_PX * GRID_PX) / sizePx;
}

/**
 * Spread onto a HugeIcons element: `<HugeiconsIcon icon={X} {...iconProps('sm')} />`.
 * Size and stroke always travel together - a size without its matching stroke is the bug.
 */
export function iconProps(token: IconSizeToken): { size: number; strokeWidth: number } {
  const size = ICON_SIZE[token];
  return { size, strokeWidth: iconStroke(size) };
}

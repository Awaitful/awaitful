/**
 * The line's size, in CSS pixels: shared by the line, which places itself, and the stylesheet the
 * background inserts (src/background/lineStyles.ts), which draws it and makes room for it.
 */

/** How tall the line is. */
export const LINE_HEIGHT = 36;
/** The gap between the line and the chat box below it. */
const LINE_GAP = 8;
/** The room made above the chat box: the line and the gap below it. */
export const LINE_ROOM = LINE_HEIGHT + LINE_GAP;

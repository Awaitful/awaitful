import { storage } from 'wxt/utils/storage';

/**
 * The debug log: off unless switched on in Diagnostics. While it is on, the background and the line on
 * each chat page say what they do in their consoles, prefixed [awaitful]: states and reasons, never
 * anything a page says.
 */
export const debugLog = storage.defineItem<boolean>('local:debugLog', { fallback: false });

import { storage } from 'wxt/utils/storage';

/**
 * Sponsored lines paused in this browser, by the person, from the popup: off unless they switch it on.
 * While it is on, no line shows on any site, no slate is asked for and nothing is sent; turned off, a
 * tab answering in view is offered a line again. It stays as they left it, through restarts.
 */
export const linesPaused = storage.defineItem<boolean>('local:linesPaused', { fallback: false });

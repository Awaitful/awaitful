import type { PlatformId } from '@awaitful/shared';

/**
 * The Awaitful server this build talks to, and the website it also serves from the same origin.
 * Baked in at build time from API_BASE_URL; empty in a build made without one.
 */
export const API_BASE_URL: string = __API_BASE_URL__;

/** Which client this is, wherever a request names one. */
export const CLIENT_PLATFORM: PlatformId = 'browser';

/** A page on the Awaitful website. */
export function siteUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

import { browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import type { LastSend } from '../background/events';
import type { TabLine } from '../background/lines';
import type { SiteSettingsStatus } from '../background/siteRecipes';

/** Asked of the background by the popup: what is the line doing? */
export const LINE_STATUS = 'awaitful:line-status';

/** What the background says about the line, for Diagnostics: states and counts, never anything a page said. */
export interface LineStatus {
  /** Each chat tab heard from, by this run of the background or, as it left them, by one before it. */
  tabs: TabLine[];
  /** Whether Awaitful has paused lines, as last heard, and what it said when it did. */
  killed: boolean;
  killReason?: string | undefined;
  /** Events waiting to be sent. */
  pendingEvents: number;
  lastSend?: LastSend | undefined;
  /** Where the AI chat sites' settings came from: built in, or a version from Awaitful, and how the last ask went. */
  siteSettings?: SiteSettingsStatus | undefined;
}

/** What Diagnostics showed of the line when the background last stopped. */
export type RememberedStatus = Pick<LineStatus, 'tabs' | 'killed' | 'killReason'>;

/**
 * The browser stops an idle background after half a minute, and what it knew would go with it; this
 * keeps what Diagnostics shows, so it can still say why the last answer had no line, or that Awaitful
 * paused lines. Kept in the browser's memory for the extension, cleared when the browser closes.
 */
export const rememberedStatus = storage.defineItem<RememberedStatus>('session:lineStatus');

/** The background's answer, or null when it gives none. */
export async function readLineStatus(): Promise<LineStatus | null> {
  try {
    const reply: unknown = await browser.runtime.sendMessage({ type: LINE_STATUS });
    return isLineStatus(reply) ? reply : null;
  } catch {
    return null;
  }
}

function isLineStatus(value: unknown): value is LineStatus {
  const status = value as Partial<LineStatus> | null;
  return Array.isArray(status?.tabs) && typeof status.killed === 'boolean' && typeof status.pendingEvents === 'number';
}

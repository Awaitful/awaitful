import { browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import type { BrowserFamily, EventHints, OsFamily } from '@awaitful/shared';

/**
 * "Help match ads": golden rule 1's coarse, opt-in hints, off by default. While it is on, each view and
 * click the extension sends says which kind of browser this is, which kind of system it runs on, and
 * the browser's language without its region (EventHints in @awaitful/shared). Nothing finer, and
 * nothing at all while it is off.
 *
 * The switch is a setting kept in the browser (`shareHints`), off until the person turns it on. Firefox
 * also has its own consent for this kind of data, technical and interaction data, which turning the
 * switch on asks for there. Firefox ticks its own box for that data at install, so its consent alone is
 * never the person turning the switch on: both must be given.
 */
export const HINTS_CONSENT = 'technicalAndInteraction';

export const shareHints = storage.defineItem<boolean>('local:shareHints', { fallback: false });

/** Firefox's consent, in the shape its permissions API takes and gives: newer than the browser's types. */
const CONSENT = { data_collection: [HINTS_CONSENT] } as unknown as Parameters<typeof browser.permissions.request>[0];

/** Whether the person allowed the hints: their switch, and in Firefox its consent as well. */
export async function hintsAllowed(firefox: boolean = import.meta.env.FIREFOX): Promise<boolean> {
  if (!(await shareHints.getValue())) return false;
  if (!firefox) return true;
  const all = (await browser.permissions.getAll()) as { data_collection?: readonly string[] };
  return all.data_collection?.includes(HINTS_CONSENT) ?? false;
}

/**
 * Allow the hints, or stop them; what is allowed afterwards. In Firefox this asks for its consent,
 * which it does only inside the click that asked, so call it straight from one.
 */
export async function allowHints(on: boolean, firefox: boolean = import.meta.env.FIREFOX): Promise<boolean> {
  if (!firefox) {
    await shareHints.setValue(on);
    return on;
  }
  if (on) {
    // Asked before anything is awaited, inside the click. The switch is set before the answer, since
    // Firefox may close the popup while it asks: without the consent it still allows nothing.
    const asked = browser.permissions.request(CONSENT);
    await shareHints.setValue(true);
    if (await asked) return true;
    await shareHints.setValue(false);
    return false;
  }
  await shareHints.setValue(false);
  await browser.permissions.remove(CONSENT);
  return false;
}

/** The hints themselves, as this browser says them. */
export async function readHints(firefox: boolean = import.meta.env.FIREFOX): Promise<EventHints> {
  const { os } = await browser.runtime.getPlatformInfo();
  const language = languageOf(browser.i18n.getUILanguage());
  return {
    browser: browserFamilyOf(firefox, navigator.userAgent),
    os: osFamilyOf(os),
    ...(language ? { language } : {}),
  };
}

/** Which kind of browser: Firefox's own build, or a Chromium one, Edge told apart by its name in the user agent. */
export function browserFamilyOf(firefox: boolean, userAgent: string): BrowserFamily {
  if (firefox) return 'firefox';
  return /\bEdg\//.test(userAgent) ? 'edge' : 'chrome';
}

/** Which kind of system, from the browser's own platform name (runtime.getPlatformInfo). */
export function osFamilyOf(os: string): OsFamily {
  switch (os) {
    case 'mac':
      return 'macos';
    case 'win':
      return 'windows';
    case 'linux':
      return 'linux';
    case 'cros':
      return 'chromeos';
    default:
      return 'other';
  }
}

/** A language tag's primary subtag alone, lower case ('pt-BR' gives 'pt'), or nothing if it is not one. */
export function languageOf(tag: string): string | undefined {
  const primary = tag.split(/[-_]/)[0]?.toLowerCase();
  return primary && /^[a-z]{2,3}$/.test(primary) ? primary : undefined;
}

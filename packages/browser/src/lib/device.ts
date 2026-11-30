import { storage } from 'wxt/utils/storage';
import type { PendingLink } from './link';

/**
 * The device token this browser was linked with. It lives in the extension's own storage, which no
 * web page can read, and it is the only thing that ties this browser to an account.
 */
export const deviceToken = storage.defineItem<string>('local:deviceToken');

/**
 * A random id for this browser, made when the extension first starts and kept for good, through
 * unlinking too. It names the browser in each batch of events it sends, as the editor
 * extension's and the Mac app's ids do theirs, so the server can hold one browser to its earning
 * limits. It is made up here, never read from the device, and says nothing about it.
 */
export const deviceId = storage.defineItem<string>('local:deviceId');

/** This browser's id, made now if it has none yet. */
export async function ensureDeviceId(): Promise<string> {
  const existing = await deviceId.getValue();
  if (existing) return existing;
  const made = crypto.randomUUID();
  await deviceId.setValue(made);
  return made;
}

/**
 * A link waiting for approval, so a reloaded or second welcome page, or one restored after the browser
 * restarts, carries on with it instead of opening another approval page. The approval tab survives a
 * restart too, so this must: its deadline already says how long it matters.
 */
export const pendingLink = storage.defineItem<PendingLink>('local:pendingLink');

/**
 * Set when Awaitful refused this browser's token because it was removed from the account, and cleared
 * by the next link or by unlinking here. Whichever part of the extension found out (the background, the
 * popup or the welcome page), the others can then say why the link is gone. It matters only while no
 * token is held.
 */
export const linkRemoved = storage.defineItem<boolean>('local:linkRemoved', { fallback: false });

/**
 * Forget a token the server refused (the browser was removed from the account), but only that token:
 * a link finished in another tab meanwhile has saved a new one, and that one stays. Why it went is
 * written first, so whatever hears the token go can already say.
 */
export async function forgetRefusedToken(token: string): Promise<void> {
  if ((await deviceToken.getValue()) !== token) return;
  await linkRemoved.setValue(true);
  if ((await deviceToken.getValue()) === token) await deviceToken.removeValue();
}

/** A new link: what was said about the last one no longer applies. */
export async function saveToken(token: string): Promise<void> {
  await linkRemoved.removeValue();
  await deviceToken.setValue(token);
}

/** Unlinked here, on purpose: not removed by anyone. */
export async function unlinkHere(): Promise<void> {
  await linkRemoved.removeValue();
  await deviceToken.removeValue();
}

/** Forget the waiting link with this code, and only that one: another page may have started its own. */
export async function forgetPendingLink(code: string): Promise<void> {
  if ((await pendingLink.getValue())?.code === code) await pendingLink.removeValue();
}

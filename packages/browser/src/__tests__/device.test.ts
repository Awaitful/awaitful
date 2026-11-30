import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { deviceId, deviceToken, ensureDeviceId, forgetRefusedToken, linkRemoved, saveToken, unlinkHere } from '../lib/device';

/**
 * This browser's id (src/lib/device.ts): made at random the first time it is needed, then the same for
 * good, unlinking included, so the server can hold one browser to its earning limits.
 */

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ensureDeviceId', () => {
  it('makes a random id the first time, and gives back the same one every time after', async () => {
    const made = vi.spyOn(crypto, 'randomUUID');
    const id = await ensureDeviceId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await ensureDeviceId()).toBe(id);
    expect(await ensureDeviceId()).toBe(id);
    expect(made).toHaveBeenCalledTimes(1);
    // Kept in the extension's own storage, where the background finds it each time it starts.
    expect(await deviceId.getValue()).toBe(id);
  });

  it('gives another browser an id of its own', async () => {
    const first = await ensureDeviceId();
    fakeBrowser.reset();
    expect(await ensureDeviceId()).not.toBe(first);
  });

  it('keeps the id when the device token goes, whether unlinked here or refused by the server', async () => {
    await deviceToken.setValue('tok-abc');
    const id = await ensureDeviceId();

    // Unlinked from the popup.
    await deviceToken.removeValue();
    expect(await ensureDeviceId()).toBe(id);

    // Linked again, and then removed from the account.
    await deviceToken.setValue('tok-def');
    await forgetRefusedToken('tok-def');
    expect(await deviceToken.getValue()).toBeNull();
    expect(await ensureDeviceId()).toBe(id);
    expect(await deviceId.getValue()).toBe(id);
  });
});

describe('a link the server refused', () => {
  it('is forgotten with a note saying why, written before the token goes, so whatever hears it go can say', async () => {
    await saveToken('tok-gone');
    const heard: Array<{ token: string | null; removed: boolean }> = [];
    const unwatch = deviceToken.watch(async token => void heard.push({ token, removed: await linkRemoved.getValue() }));
    await forgetRefusedToken('tok-gone');
    await vi.waitFor(() => expect(heard).toEqual([{ token: null, removed: true }]));
    unwatch();
  });

  it('keeps no note once the browser links again, or is unlinked here', async () => {
    await saveToken('tok-gone');
    await forgetRefusedToken('tok-gone');
    await saveToken('tok-new');
    expect(await linkRemoved.getValue()).toBe(false);

    await forgetRefusedToken('tok-new');
    expect(await linkRemoved.getValue()).toBe(true);
    await saveToken('tok-newer');
    await unlinkHere();
    expect([await deviceToken.getValue(), await linkRemoved.getValue()]).toEqual([null, false]);
  });

  it('leaves a newer link alone: only the refused token goes', async () => {
    await saveToken('tok-new');
    await forgetRefusedToken('tok-gone');
    expect([await deviceToken.getValue(), await linkRemoved.getValue()]).toEqual(['tok-new', false]);
  });
});

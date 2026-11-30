import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { deviceToken, forgetPendingLink, forgetRefusedToken, pendingLink, saveToken } from '../lib/device';
import { readPopupData } from '../entrypoints/popup/usePopupData';

/**
 * What the popup shows, read against a fake browser and a scripted server. The promise under test is
 * the privacy one: until this browser is linked, opening the popup sends nothing at all.
 */

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function server(answer: (url: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => answer(url));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const healthy = (url: string) =>
  url.endsWith('/v1/me') ? json({ email: 'dev@example.com' }) : json({ todayUsd: '0.10', lifetimeUsd: '2.00' });

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('readPopupData', () => {
  it('an unlinked browser reads its own storage and sends nothing', async () => {
    const fetchMock = server(healthy);
    expect(await readPopupData()).toEqual({ data: { phase: 'not-linked' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a linked browser shows its account, and records that the server answered', async () => {
    server(healthy);
    await deviceToken.setValue('tok-abc');

    const { data, check } = await readPopupData();

    expect(data).toEqual({
      phase: 'linked',
      account: { email: 'dev@example.com', todayUsd: '0.10', lifetimeUsd: '2.00' },
    });
    expect(check?.result).toBe('reachable');
  });

  it('forgets a token the server refuses, and says the browser was removed', async () => {
    server(() => json({ error: 'unauthorized' }, 401));
    await deviceToken.setValue('tok-gone');

    const { data, check } = await readPopupData();

    expect(data).toEqual({ phase: 'not-linked', note: 'revoked' });
    expect(check?.result).toBe('revoked');
    expect(await deviceToken.getValue()).toBeNull();
  });

  it('says the browser was removed when the background found out first, and not once it links again', async () => {
    const fetchMock = server(healthy);
    await saveToken('tok-gone');
    // The background's request for a line was refused, so it forgot the token itself.
    await forgetRefusedToken('tok-gone');
    expect(await readPopupData()).toEqual({ data: { phase: 'not-linked', note: 'revoked' } });
    expect(fetchMock).not.toHaveBeenCalled();

    await saveToken('tok-new');
    expect((await readPopupData()).data.phase).toBe('linked');
  });

  it('keeps a newer token saved while the refused one was being checked', async () => {
    server(async () => {
      // The welcome tab finishes a new link while the old token is still out.
      await deviceToken.setValue('tok-new');
      return json({ error: 'unauthorized' }, 401);
    });
    await deviceToken.setValue('tok-gone');

    await readPopupData();

    expect(await deviceToken.getValue()).toBe('tok-new');
  });

  it('a server error is shown as the server\'s, with its status, and keeps the link', async () => {
    server(() => json({ error: 'boom' }, 503));
    await deviceToken.setValue('tok-abc');

    const { data, check } = await readPopupData();

    expect(data).toEqual({ phase: 'server-error', status: 503 });
    expect(check).toMatchObject({ result: 'server-error', status: 503 });
    expect(await deviceToken.getValue()).toBe('tok-abc');
  });

  it('no answer at all keeps the link', async () => {
    server(() => Promise.reject(new TypeError('Failed to fetch')));
    await deviceToken.setValue('tok-abc');

    const { data, check } = await readPopupData();

    expect(data).toEqual({ phase: 'unreachable' });
    expect(check?.result).toBe('unreachable');
    expect(await deviceToken.getValue()).toBe('tok-abc');
  });
});

describe('device storage', () => {
  it('forgets a refused token only while it is still the one stored', async () => {
    await deviceToken.setValue('tok-new');
    await forgetRefusedToken('tok-gone');
    expect(await deviceToken.getValue()).toBe('tok-new');
    await forgetRefusedToken('tok-new');
    expect(await deviceToken.getValue()).toBeNull();
  });

  it('keeps a waiting link where it survives a browser restart, as the approval tab does', async () => {
    const pending = { code: 'c', deadline: 1, linkUrl: 'u' };
    await pendingLink.setValue(pending);
    expect(await fakeBrowser.storage.local.get('pendingLink')).toEqual({ pendingLink: pending });
  });

  it('forgets a waiting link only while it is still the one stored', async () => {
    await pendingLink.setValue({ code: 'mine', deadline: 1, linkUrl: 'u' });
    await forgetPendingLink('someone-elses');
    expect((await pendingLink.getValue())?.code).toBe('mine');
    await forgetPendingLink('mine');
    expect(await pendingLink.getValue()).toBeNull();
  });
});

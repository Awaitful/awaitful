import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadAccount, loadEmail } from '../lib/account';
import { API_BASE_URL } from '../lib/config';

/** The reads a linked browser makes, and what each kind of answer means for the link. */

function server(answer: (url: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => answer(url));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const healthy = (url: string) =>
  url.endsWith('/v1/me')
    ? json({ email: 'dev@example.com', role: ['developer'] })
    : json({ todayUsd: '0.1284', lifetimeUsd: '12.4031' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadAccount', () => {
  it('reads whose account this browser earns for, and what it has earned, with its own token', async () => {
    const fetchMock = server(healthy);

    const result = await loadAccount('tok-abc');

    expect(result).toEqual({
      kind: 'linked',
      account: { email: 'dev@example.com', todayUsd: '0.1284', lifetimeUsd: '12.4031' },
    });
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      `${API_BASE_URL}/v1/earnings/summary`,
      `${API_BASE_URL}/v1/me`,
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer tok-abc');
      // Reads only: no method other than GET, and no body to carry anything.
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.body).toBeUndefined();
    }
  });

  it('a refused token means this browser was removed from the account', async () => {
    server(url => (url.endsWith('/v1/me') ? json({ error: 'unauthorized' }, 401) : healthy(url)));
    expect(await loadAccount('tok-gone')).toEqual({ kind: 'revoked' });

    server(url => (url.endsWith('/v1/me') ? healthy(url) : json({ error: 'unauthorized' }, 401)));
    expect(await loadAccount('tok-gone')).toEqual({ kind: 'revoked' });
  });

  it('an error from the server is the server\'s, with its status, and leaves the link alone', async () => {
    for (const status of [500, 502, 503, 403, 429]) {
      server(() => json({ error: 'boom' }, status));
      expect(await loadAccount('tok-abc')).toEqual({ kind: 'server-error', status });
    }
  });

  it('no answer at all is the connection\'s, and leaves the link alone', async () => {
    server(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await loadAccount('tok-abc')).toEqual({ kind: 'unreachable' });
  });
});

describe('loadEmail', () => {
  it('reads the email alone: the one thing the welcome page shows', async () => {
    const fetchMock = server(healthy);
    expect(await loadEmail('tok-abc')).toEqual({ kind: 'linked', email: 'dev@example.com' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${API_BASE_URL}/v1/me`]);
  });

  it('reads failures the same way as the popup', async () => {
    server(() => json({ error: 'unauthorized' }, 401));
    expect(await loadEmail('tok-gone')).toEqual({ kind: 'revoked' });
    server(() => json({ error: 'boom' }, 502));
    expect(await loadEmail('tok-abc')).toEqual({ kind: 'server-error', status: 502 });
    server(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await loadEmail('tok-abc')).toEqual({ kind: 'unreachable' });
  });
});

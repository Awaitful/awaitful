/**
 * The URLs the client core builds.
 *
 * `clientEgress.test.ts` proves the wrappers add nothing to the wire, and the egress whitelist proves
 * what each query MAY contain. Neither notices if a caller stops sending something it should - and the
 * thing at stake here is the platform scope, whose whole job is to let one client be stopped without
 * stopping the others. Drop it and the failure is silent in the worst way: a kill scoped to one client
 * would leave that client serving.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SlateCache } from '../client/slateCache.js';
import { KillswitchMonitor } from '../client/killswitchMonitor.js';

function mockFetch(body: unknown) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => body,
  }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('GET /v1/killswitch', () => {
  it.each(['vscode', 'browser'] as const)('names the client it was made for (%s), so a scoped kill reaches it', async (platform) => {
    const fetchMock = mockFetch({ killed: false });
    await new KillswitchMonitor('https://api.test', platform).check();

    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.pathname).toBe('/v1/killswitch');
    expect(url.searchParams.get('platform')).toBe(platform);
  });

  /// This poll is unauthenticated on purpose - a kill must reach a signed-out client too - so unlike
  /// the slate there is no token for the server to read the platform from. The parameter is the only
  /// signal, which is why its absence would be invisible rather than an error.
  it('sends no token, so the parameter is the only thing identifying the client', async () => {
    const fetchMock = mockFetch({ killed: false });
    await new KillswitchMonitor('https://api.test', 'vscode').check();

    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string> | undefined;
    expect(headers?.['Authorization']).toBeUndefined();
  });
});

describe('GET /v1/ad', () => {
  const slate = {
    slateId: 's1', rotation: [], rotateEverySeconds: 30, etag: 'e', killswitch: false,
  };

  it.each(['vscode', 'browser'] as const)('sends the placement and the client it was made for (%s) together', async (platform) => {
    const fetchMock = mockFetch(slate);
    await new SlateCache('https://api.test', platform, 'status-bar').refresh();

    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.pathname).toBe('/v1/ad');
    expect(url.searchParams.get('placement')).toBe('status-bar');
    expect(url.searchParams.get('platform')).toBe(platform);
  });

  /// One URL shape whether or not the device is linked. The server checks the named platform's
  /// killswitch on every request, from Redis alone and before it looks the token up, so the
  /// parameter matters to a linked client too.
  it('sends it whether or not there is a token', async () => {
    const fetchMock = mockFetch(slate);
    await new SlateCache('https://api.test', 'vscode', 'status-bar').refresh('tok-123');

    expect(new URL(fetchMock.mock.calls[0]![0]).searchParams.get('platform')).toBe('vscode');
  });

  it('carries nothing else', async () => {
    const fetchMock = mockFetch(slate);
    await new SlateCache('https://api.test', 'vscode', 'terminal').refresh();

    const keys = [...new URL(fetchMock.mock.calls[0]![0]).searchParams.keys()].sort();
    expect(keys).toEqual(['placement', 'platform']);
  });
});

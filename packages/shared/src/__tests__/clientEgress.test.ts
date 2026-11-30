import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getJson, postJson } from '../client/http.js';

/**
 * THE EGRESS CHOKEPOINT — the other half of the trust guard.
 *
 * PRIVACY.md's central claim is that a client talks to the server through exactly one place -
 * getJson / postJson in client/http.ts - and that neither wrapper can smuggle anything onto the wire.
 * The schema whitelist (egress.test.ts, beside this file) pins WHAT each body or query may contain;
 * this test pins what the WRAPPERS themselves send.
 *
 * That matters most for the calls with no schema to pin: GET /v1/me and /v1/earnings/summary carry
 * no body and no query at all - just the Bearer token - and this test proves it structurally:
 * getJson issues a GET with no request body, so they cannot carry content even in principle.
 * (/v1/killswitch carries one query parameter, `platform`, pinned by KillswitchQuerySchema in the
 * whitelist and by clientRequests.test.ts; the browser's GET /v1/site-recipes carries none.) Neither
 * wrapper sends a cookie (`credentials: 'omit'`), so a request without a token carries nothing at
 * all. postJson is proven to send byte-for-byte the caller's body and nothing more, so a POST can only
 * ever contain a whitelisted (schema-pinned) shape plus the token.
 */
describe('the egress chokepoint — what the wrappers put on the wire', () => {
  // A minimal Response stand-in with typed params, so calls[] is typed and no global fetch is needed.
  function mockFetch() {
    const fn = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    }));
    vi.stubGlobal('fetch', fn);
    return fn;
  }
  afterEach(() => vi.unstubAllGlobals());

  it('getJson sends NO request body — so every GET (killswitch, /me, /earnings, ad, recipe, poll) carries only its URL', async () => {
    const fetchMock = mockFetch();
    await getJson('https://api.test/v1/killswitch');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.test/v1/killswitch');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init && 'body' in init).toBe(false); // a GET has no request body, so no content can ride along
    expect(init?.headers).toEqual({ Accept: 'application/json' }); // no token given -> Accept only
    expect(init?.credentials).toBe('omit'); // and no cookie: a request with no token carries nothing at all
  });

  it('getJson attaches only a Bearer token when given, and still no body', async () => {
    const fetchMock = mockFetch();
    await getJson('https://api.test/v1/me', 'tok-123');
    const init = fetchMock.mock.calls[0]![1]!;
    expect('body' in init).toBe(false);
    expect(init.headers).toEqual({ Accept: 'application/json', Authorization: 'Bearer tok-123' });
  });

  it('postJson sends exactly the caller body, byte for byte — the wrapper adds no fields', async () => {
    const fetchMock = mockFetch();
    await postJson('https://api.test/v1/auth/link/start', { state: 'a-nonce' });
    const init = fetchMock.mock.calls[0]![1]!;
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ state: 'a-nonce' }));
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json' });
  });

  it('postJson adds a Bearer token but still sends only the given body', async () => {
    const fetchMock = mockFetch();
    await postJson('https://api.test/v1/events', { deviceId: 'd', events: [] }, 'tok-123');
    const init = fetchMock.mock.calls[0]![1]!;
    expect(init.body).toBe(JSON.stringify({ deviceId: 'd', events: [] }));
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: 'Bearer tok-123',
    });
  });

  it('neither wrapper ever sends a cookie, whatever the browser holds for the server', async () => {
    const fetchMock = mockFetch();
    await getJson('https://api.test/v1/site-recipes');
    await getJson('https://api.test/v1/me', 'tok-123');
    await postJson('https://api.test/v1/events', { deviceId: 'd', events: [] }, 'tok-123');
    expect(fetchMock.mock.calls.map(([, init]) => init?.credentials)).toEqual(['omit', 'omit', 'omit']);
  });
});

/**
 * THE SINGLE OUTBOUND PATH — enforced, not just asserted.
 *
 * This package is imported by every client, so a network call added anywhere in it would ship in all
 * of them. The scan fails if a raw network call appears in any file but the chokepoint. Each client
 * runs the same scan over its own source (packages/extension/src/__tests__/egress.test.ts).
 */
describe('the single outbound path — source guard', () => {
  const SRC = fileURLToPath(new URL('..', import.meta.url));
  const ALLOWED = new Set(['client/http.ts']);
  const OUTBOUND = /\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|new\s+EventSource|sendBeacon\s*\(|\bhttps?\.(request|get)\s*\(/;

  function tsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return name === '__tests__' ? [] : tsFiles(p);
      return name.endsWith('.ts') ? [p] : [];
    });
  }

  const networkFiles = () =>
    tsFiles(SRC)
      .filter((p) => OUTBOUND.test(readFileSync(p, 'utf8')))
      .map((p) => relative(SRC, p).split('\\').join('/'));

  it('a raw network call appears only in the chokepoint', () => {
    const offenders = networkFiles().filter((rel) => !ALLOWED.has(rel));
    expect(offenders).toEqual([]);
  });

  it('the matcher actually detects the chokepoint (so an empty result is real, not a broken regex)', () => {
    expect(networkFiles()).toContain('client/http.ts');
  });
});

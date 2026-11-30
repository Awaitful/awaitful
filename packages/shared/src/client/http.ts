/**
 * THE egress chokepoint of every TypeScript client. The VS Code extension, and the browser extension
 * after it, reach the Awaitful server through these two functions and nothing else: a source guard
 * (`__tests__/clientEgress.test.ts`) fails the build if a raw network call appears anywhere else in
 * this package, and each client's own guard does the same for its source. PRIVACY.md points here.
 *
 * Neither sends a cookie (`credentials: 'omit'`): a client says who it is with its device token or not at
 * all, so a request with no token, such as the killswitch's or the site recipes', provably carries
 * nothing about the person, whatever the browser holds for the server's address.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export async function getJson<T>(url: string, token?: string): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { headers, credentials: 'omit' });
  // 204 = "nothing here" (e.g. the recipe poll's "no recipe yet"). Return undefined rather than
  // throwing on an empty body, so every GET can flow through this one chokepoint - matching postJson.
  if (res.status === 204) return undefined as T;
  if (!res.ok) throw new HttpError(res.status, `GET ${url} → ${res.status}`);
  return res.json() as Promise<T>;
}

export async function postJson<T>(url: string, body: unknown, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), credentials: 'omit' });
  if (!res.ok) throw new HttpError(res.status, `POST ${url} → ${res.status}`);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

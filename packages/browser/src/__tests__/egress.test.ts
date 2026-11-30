import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { EXCLUDED_PATTERNS, SITE_PATTERNS } from '../sites';

/**
 * EVERY REQUEST THIS EXTENSION MAKES, pinned.
 *
 * PRIVACY.md lists what the browser extension sends, and this test makes that list structural:
 *
 * 1. No raw network call appears anywhere in its source, and no file the extension's pages load
 *    (scripts, styles, markup) names a remote address. Pages open the website through LINKS and
 *    siteUrl(), never a written-out URL.
 * 2. Every request goes through @awaitful/shared/client, whose own tests pin what it puts on the wire:
 *    getJson/postJson, called here on a route listed below, or one of the three classes that call their
 *    own route (the slate, the killswitch, the event queue), each built here for this build's server.
 *    Nothing else is taken from that package but parts that make no request at all.
 * 3. PRIVACY.md's browser section lists each of those routes.
 *
 * The browser enforces the same thing at run time: the extension's pages carry a content security
 * policy that lets them connect to that one server (manifest.ts). A new request means changing this
 * list and PRIVACY.md together.
 */

const PACKAGE = join(import.meta.dirname, '..', '..');
const SRC = join(PACKAGE, 'src');
const REPO = join(PACKAGE, '..', '..');

/** The server routes the browser extension calls itself, through getJson/postJson. */
const ROUTES = ['/v1/auth/link/start', '/v1/auth/link/poll', '/v1/me', '/v1/earnings/summary', '/v1/site-recipes'];

/**
 * The shared classes that make requests of their own, and the one route each calls: the background
 * builds them, and only for the server this build talks to (packages/shared/src/client pins the rest).
 */
const CLASS_ROUTES: Readonly<Record<string, string>> = {
  SlateCache: '/v1/ad',
  KillswitchMonitor: '/v1/killswitch',
  EventQueue: '/v1/events',
};

const OUTBOUND =
  /\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|new\s+EventSource|sendBeacon\s*\(|\bhttps?\.(request|get)\s*\(|\bimportScripts\s*\(/;

/** Files under `dir` whose names match, skipping tests. */
function files(dir: string, match: RegExp): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path, match);
    return match.test(name) ? [path] : [];
  });
}

const read = (paths: string[]) =>
  paths.map(path => ({ path: relative(PACKAGE, path).split('\\').join('/'), code: readFileSync(path, 'utf8') }));

const sources = read(files(SRC, /\.(ts|tsx)$/));
/** Everything a page of the extension can load: its code, styles and markup, and the public files of those kinds. */
const loadable = read([
  ...files(SRC, /\.(ts|tsx|css|html)$/),
  ...files(join(PACKAGE, 'public'), /\.(html|css|js|mjs|svg|json)$/),
]);

/**
 * The first argument of every getJson/postJson call, read with a small scanner rather than one regex,
 * so a generic like `getJson<{ token?: string } | undefined>(` is read correctly.
 */
function requestUrls(code: string): string[] {
  const urls: string[] = [];
  for (const match of code.matchAll(/\b(?:getJson|postJson)\b/g)) {
    let i = match.index + match[0].length;
    const skipSpace = () => {
      while (/\s/.test(code[i] ?? '')) i++;
    };
    skipSpace();
    if (code[i] === '<') {
      for (let depth = 0; i < code.length; i++) {
        if (code[i] === '<') depth++;
        else if (code[i] === '>' && --depth === 0) {
          i++;
          break;
        }
      }
      skipSpace();
    }
    if (code[i] !== '(') continue; // an import or a mention, not a call
    i++;
    skipSpace();
    let end = i;
    let depth = 0;
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === '(' || c === '{' || c === '[') depth++;
      else if (c === ')' || c === '}' || c === ']') {
        if (depth === 0) break;
        depth--;
      } else if (c === ',' && depth === 0) break;
    }
    urls.push(code.slice(i, end).trim());
  }
  return urls;
}

/**
 * What the extension may take from @awaitful/shared/client: the two request functions and their error,
 * the three classes above, and the parts that make no request (the impression's bookkeeping, and how an
 * event is built and where it waits).
 */
const SHARED_CLIENT_ALLOWED = new Set([
  'getJson',
  'postJson',
  'HttpError',
  ...Object.keys(CLASS_ROUTES),
  'SurfaceSession',
  'makeAdEvent',
  'EventStore',
]);

/** Every name a file takes from @awaitful/shared/client, or a marker for a whole-module import. */
function sharedClientImports(code: string): string[] {
  const module = String.raw`['"]@awaitful/shared/client['"]`;
  const names: string[] = [];
  for (const m of code.matchAll(new RegExp(String.raw`\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*${module}`, 'g'))) {
    for (const part of m[1]!.split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!;
      if (name) names.push(name);
    }
  }
  if (new RegExp(String.raw`\b(?:import\s+\*\s+as\s+\w+|export\s+\*(?:\s+as\s+\w+)?)\s+from\s*${module}`).test(code)) {
    names.push('* (whole module)');
  }
  if (new RegExp(String.raw`\bimport\s*\(\s*${module}\s*\)`).test(code)) names.push('import() (whole module)');
  return names;
}

describe('the browser extension reaches the network one way', () => {
  it('has no raw network call anywhere in its source', () => {
    expect(sources.filter(s => OUTBOUND.test(s.code)).map(s => s.path)).toEqual([]);
  });

  it('the matcher finds the one place that does make requests (so an empty result above is real)', () => {
    const chokepoint = readFileSync(join(REPO, 'packages', 'shared', 'src', 'client', 'http.ts'), 'utf8');
    expect(OUTBOUND.test(chokepoint)).toBe(true);
  });

  it('names no remote address in anything its pages load', () => {
    // Two exceptions, neither an address anything loads or sends to. The AI chat sites' page patterns,
    // in the file that lists them: what the extension may run on once a site is turned on, and the
    // coding-agent pages it stays off. And SVG's namespace, which names a kind of element: in the line's
    // arrow, and in the Awaitful mark the house message shows.
    const allowed = (path: string, url: string) =>
      (path === 'src/sites/index.ts' && [...SITE_PATTERNS, ...EXCLUDED_PATTERNS].includes(url)) ||
      (['src/line/draw.ts', 'src/background/awaitfulMark.ts'].includes(path) && url === 'http://www.w3.org/2000/svg');
    const remote = loadable.flatMap(f =>
      [...f.code.matchAll(/\bhttps?:\/\/[^\s'"`)<>]+/g)]
        .filter(m => !allowed(f.path, m[0]))
        .map(m => `${f.path}: ${m[0]}`),
    );
    expect(remote).toEqual([]);
  });

  it('never renames the request functions on import, which would hide calls from the checks below', () => {
    const aliased = sources.filter(s => /\b(?:getJson|postJson)\s+as\s+\w+/.test(s.code)).map(s => s.path);
    expect(aliased).toEqual([]);
  });

  it('sends every request to its own server, on a route PRIVACY.md lists', () => {
    const calls = sources.flatMap(s => requestUrls(s.code).map(url => ({ path: s.path, url })));
    expect(calls.length, 'found no requests at all: the scanner is broken').toBeGreaterThan(3);

    const routeOf = (url: string) => url.match(/^`\$\{API_BASE_URL\}(\/v1\/[a-z0-9/_-]+)(?:\?[^`]*)?`$/)?.[1];
    expect(calls.filter(c => !ROUTES.includes(routeOf(c.url) ?? ''))).toEqual([]);
    // Every listed route is still called: a route nobody calls has no business in the list.
    expect([...new Set(calls.map(c => routeOf(c.url)))].sort()).toEqual([...ROUTES].sort());

    const privacy = readFileSync(join(REPO, 'PRIVACY.md'), 'utf8');
    const section = privacy.split(/^## /m).find(s => s.startsWith('The browser extension'));
    expect(section, 'PRIVACY.md has no "## The browser extension" section').toBeDefined();
    for (const route of [...ROUTES, ...Object.values(CLASS_ROUTES)]) {
      expect(section, `PRIVACY.md's browser section must list ${route}`).toContain(route);
    }
  });

  it('builds each class that makes its own requests for its own server alone, and builds every one it lists', () => {
    // Their routes are inside packages/shared, where the scan above cannot see them: what this package
    // decides is which server they reach, and that one each is still used.
    const built = sources.flatMap(s =>
      [...s.code.matchAll(/\bnew\s+(SlateCache|KillswitchMonitor|EventQueue)\s*\(\s*([^,)]*)/g)].map(m => ({
        path: s.path,
        name: m[1]!,
        server: m[2]!.trim(),
      })),
    );
    expect(built.filter(b => b.server !== 'API_BASE_URL')).toEqual([]);
    expect([...new Set(built.map(b => b.name))].sort()).toEqual(Object.keys(CLASS_ROUTES).sort());
  });

  it('takes nothing else from the shared client core, whose other parts may make requests of their own', () => {
    expect(sources.flatMap(s => sharedClientImports(s.code).filter(n => !SHARED_CLIENT_ALLOWED.has(n)).map(n => `${s.path}: ${n}`))).toEqual([]);
  });

  it('reads every way of reaching the shared client core', () => {
    const from = "'@awaitful/shared/client'";
    expect(sharedClientImports(`import { getJson, EventQueue as Q, type HttpError } from ${from};`)).toEqual([
      'getJson',
      'EventQueue',
      'HttpError',
    ]);
    expect(sharedClientImports(`import * as core from ${from};`)).toEqual(['* (whole module)']);
    expect(sharedClientImports(`export * from ${from};`)).toEqual(['* (whole module)']);
    expect(sharedClientImports(`const m = await import(${from});`)).toEqual(['import() (whole module)']);
  });

  it('the scanner reads a call the way the code is written', () => {
    expect(requestUrls('getJson<{ token?: string } | undefined>(\n  `${API_BASE_URL}/v1/x?a=${b}`,\n)')).toEqual([
      '`${API_BASE_URL}/v1/x?a=${b}`',
    ]);
    expect(requestUrls("postJson('https://elsewhere.example/collect', { a: 1 })")).toEqual([
      "'https://elsewhere.example/collect'",
    ]);
    expect(requestUrls("import { getJson } from '@awaitful/shared/client';")).toEqual([]);
  });
});

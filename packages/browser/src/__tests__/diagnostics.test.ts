import { describe, expect, it } from 'vitest';
import {
  describeBrowser,
  describeCheck,
  describeSend,
  describeSiteSettings,
  diagnosticsReport,
  extensionState,
  LINE_REASON_TEXT,
  lineText,
  momentText,
  serverHost,
  tabStateOf,
} from '../lib/diagnostics';
import type { LineStatus } from '../lib/lineStatus';

/** Why nothing shows, and the report a developer pastes to support: states and versions, never content. */

const UA = {
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.3537.57',
  operaWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 OPR/124.0.0.0',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0',
  firefoxAndroid: 'Mozilla/5.0 (Android 15; Mobile; rv:144.0) Gecko/144.0 Firefox/144.0',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  chromeOs:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
};

describe('extensionState', () => {
  const server = 'https://awaitful.test';

  it('names the first thing in the way, in order', () => {
    expect(extensionState({ paused: false, serverUrl: '', linked: true, sitesOn: ['chatgpt.com'] })).toEqual({
      state: 'off',
      reason: 'not-configured',
    });
    expect(extensionState({ paused: false, serverUrl: server, linked: false, sitesOn: ['chatgpt.com'] })).toEqual({
      state: 'off',
      reason: 'not-linked',
    });
    // Unlinked because Awaitful refused the token: removed from the account on the website.
    expect(extensionState({ paused: false, serverUrl: server, linked: false, removed: true, sitesOn: ['chatgpt.com'] })).toEqual({
      state: 'off',
      reason: 'removed',
    });
    expect(extensionState({ paused: false, serverUrl: server, linked: true, sitesOn: [] })).toEqual({ state: 'off', reason: 'no-sites' });
    expect(extensionState({ paused: false, serverUrl: server, linked: true, sitesOn: ['claude.ai'], line: { tabs: [], killed: true, pendingEvents: 0 } })).toEqual({
      state: 'off',
      reason: 'killed',
    });
    // Paused by the person in this browser: said before the sites, which the pause turns off whatever they are.
    expect(extensionState({ paused: true, serverUrl: server, linked: true, sitesOn: [] })).toEqual({ state: 'off', reason: 'paused' });
    expect(extensionState({ paused: true, serverUrl: server, linked: true, sitesOn: ['claude.ai'] })).toEqual({ state: 'off', reason: 'paused' });
    // Not linked comes first: a pause in a browser with no account is not what is in the way.
    expect(extensionState({ paused: true, serverUrl: server, linked: false, sitesOn: ['claude.ai'] })).toEqual({ state: 'off', reason: 'not-linked' });
    // Linked with a site on, and lines not paused: on, whatever the background has or has not said yet.
    expect(extensionState({ paused: false, serverUrl: server, linked: true, sitesOn: ['claude.ai'] })).toEqual({ state: 'on' });
    expect(extensionState({ paused: false, serverUrl: server, linked: true, sitesOn: ['claude.ai'], line: null })).toEqual({ state: 'on' });
  });

  it('names the first of several things in the way', () => {
    // A build without a server comes before everything else.
    expect(extensionState({ paused: false, serverUrl: '', linked: false, sitesOn: [] })).toEqual({ state: 'off', reason: 'not-configured' });
    // A fresh install: unlinked with no site on. The link comes first, since only a linked browser turns one on.
    expect(extensionState({ paused: false, serverUrl: server, linked: false, sitesOn: [] })).toEqual({ state: 'off', reason: 'not-linked' });
  });
});

describe('lineText', () => {
  const nameOf = (site: string) => ({ 'chatgpt.com': 'ChatGPT', 'claude.ai': 'Claude' })[site] ?? site;

  it('says the most telling thing across the tabs: up, then down and why, then wanted and why not', () => {
    const idle = { tabId: 1, site: 'chatgpt.com', state: 'idle' } as const;
    const wanted = { tabId: 2, site: 'chatgpt.com', state: 'answering', reason: 'another-tab' } as const;
    const held = { tabId: 3, site: 'claude.ai', state: 'held', reason: 'covered' } as const;
    const up = { tabId: 4, site: 'claude.ai', state: 'showing' } as const;
    expect(lineText([idle, wanted, held, up], nameOf)).toBe('Up in Claude');
    expect(lineText([idle, wanted, held], nameOf)).toBe('Down in Claude: something on the page is in the way');
    expect(lineText([idle, wanted], nameOf)).toBe('None in ChatGPT: another tab has the line');
    expect(lineText([{ tabId: 5, site: 'claude.ai', state: 'answering' }], nameOf)).toBe('Starting in Claude');
    // Once the answer is over, why it had no line, until the next one.
    const after = { tabId: 6, site: 'claude.ai', state: 'idle', reason: 'gated' } as const;
    expect(lineText([idle, after, wanted], nameOf)).toBe('None in ChatGPT: another tab has the line');
    expect(lineText([idle, after], nameOf)).toBe("None in Claude's last answer: not open to this account yet");
    expect(lineText([idle], nameOf)).toBe('Shows while an AI answers');
    expect(lineText([], nameOf)).toBe('Shows while an AI answers');
  });

  it('says when Awaitful has paused lines on the site a tab is on', () => {
    const paused = { tabId: 1, site: 'chatgpt.com', state: 'answering', reason: 'site-paused' } as const;
    expect(lineText([paused], nameOf)).toBe('None in ChatGPT: paused on this site by Awaitful');
  });

  it('has words for every reason, as a phrase that reads on after a colon', () => {
    for (const text of Object.values(LINE_REASON_TEXT)) {
      expect(text).toMatch(/^[a-zA-Z]/);
      expect(text).not.toMatch(/[.—]$|—/);
    }
  });
});

describe('describeSend', () => {
  it('says how the last send of events went, with the status of a server error, as a phrase after the count', () => {
    expect(describeSend({ at: 0, result: 'sent' }, '10:20 PM')).toBe('sent at 10:20 PM');
    expect(describeSend({ at: 0, result: 'server-error', status: 500 }, '10:20 PM')).toBe('error at 10:20 PM (500)');
    expect(describeSend({ at: 0, result: 'unreachable' }, '10:20 PM')).toBe('no answer at 10:20 PM');
  });
});

describe('momentText', () => {
  const time = () => '10:20 PM';
  const day = () => 'Oct 25';
  const on = (date: number, hour: number, minute = 0) => new Date(2026, 9, date, hour, minute).getTime();

  it('says only the time for a moment today, and its day as well for one before', () => {
    expect(momentText(on(26, 22, 20), on(26, 23, 59), time, day)).toBe('at 10:20 PM');
    expect(momentText(on(26, 0, 0), on(26, 23, 59), time, day)).toBe('at 10:20 PM');
    // Ten minutes before midnight, read ten minutes after it, is another day.
    expect(momentText(on(25, 23, 50), on(26, 0, 0), time, day)).toBe('Oct 25 at 10:20 PM');
    expect(momentText(on(22, 22, 20), on(26, 9, 0), time, day)).toBe('Oct 25 at 10:20 PM');
  });
});

describe('describeSiteSettings', () => {
  const at = Date.UTC(2026, 9, 26, 22, 20);
  const before = Date.UTC(2026, 9, 25, 22, 20);
  // As momentText puts them: the time alone today, with its day before.
  const when = (moment: number) => (moment === at ? 'at 10:20 PM' : moment === before ? 'Oct 25 at 10:20 PM' : 'another time');
  const nameOf = (site: string) => ({ 'gemini.google.com': 'Gemini', 'grok.com': 'Grok', 'claude.ai': 'Claude' })[site] ?? site;
  const none = { paused: [], corrected: [], builtInFor: [], newer: false };
  const say = (settings: Parameters<typeof describeSiteSettings>[0], browser = { linked: true, paused: false }) =>
    describeSiteSettings(settings, browser, when, nameOf);

  it('says where the site settings came from, and how the last ask for them went', () => {
    expect(say(none)).toEqual(['Built in']);
    expect(say({ ...none, lastCheck: { at, result: 'none' } })).toEqual(['Built in · checked at 10:20 PM']);
    const version = { ...none, version: 12, corrected: ['grok.com' as const] };
    expect(say({ ...version, lastCheck: { at, result: 'fetched' } })).toEqual(['Version 12 from Awaitful · checked at 10:20 PM']);
    expect(say({ ...version, lastCheck: { at, result: 'unreachable' } })).toEqual(['Version 12 from Awaitful · no answer at 10:20 PM']);
    expect(say({ ...version, lastCheck: { at, result: 'server-error', status: 503 } })).toEqual(['Version 12 from Awaitful · error at 10:20 PM (503)']);
    expect(say({ ...version, lastCheck: { at, result: 'refused' } })).toEqual(['Version 12 from Awaitful · what came at 10:20 PM could not be used']);
    expect(say({ ...none, lastCheck: { at, result: 'refused' } })).toEqual(['Built in · what Awaitful sent at 10:20 PM could not be used']);
  });

  it('gives the day of a last ask from another day, which the kept copy can be from', () => {
    const version = { ...none, version: 12 };
    expect(say({ ...version, lastCheck: { at: before, result: 'fetched' } })).toEqual(['Version 12 from Awaitful · checked Oct 25 at 10:20 PM']);
    expect(say({ ...version, lastCheck: { at: before, result: 'server-error', status: 502 } })).toEqual([
      'Version 12 from Awaitful · error Oct 25 at 10:20 PM (502)',
    ]);
    expect(say({ ...none, lastCheck: { at: before, result: 'refused' } })).toEqual(['Built in · what Awaitful sent Oct 25 at 10:20 PM could not be used']);
  });

  it("says when this version cannot use Awaitful's, for every site or for some", () => {
    expect(say({ ...none, version: 13, newer: true, builtInFor: ['grok.com'], lastCheck: { at, result: 'fetched' } })).toEqual([
      "Built in: Awaitful's need a newer version of the extension",
    ]);
    expect(say({ ...none, version: 12, builtInFor: ['gemini.google.com'], lastCheck: { at, result: 'fetched' } })).toEqual([
      'Version 12 from Awaitful · checked at 10:20 PM',
      "Built in for Gemini: this version cannot use Awaitful's",
    ]);
    expect(say({ ...none, version: 12, builtInFor: ['claude.ai', 'gemini.google.com', 'grok.com'], lastCheck: { at, result: 'fetched' } })[1]).toBe(
      "Built in for Claude, Gemini and Grok: this version cannot use Awaitful's",
    );
  });

  it('says when a browser that is not linked, or has its lines paused, will ask, and what one says when the background has not told it', () => {
    const unlinked = { linked: false, paused: false };
    const paused = { linked: true, paused: true };
    expect(say(none, unlinked)).toEqual(['Built in · checked once this browser is linked']);
    expect(say(undefined, unlinked)).toEqual(['Built in · checked once this browser is linked']);
    expect(say(none, paused)).toEqual(['Built in · checked once sponsored lines are back on']);
    expect(say(undefined)).toEqual(['Built in']);
    // A copy kept from before: when it was asked for, and that it is not asked for again until then.
    const kept = { ...none, version: 12, lastCheck: { at: before, result: 'fetched' as const } };
    expect(say(kept, unlinked)).toEqual(['Version 12 from Awaitful · checked Oct 25 at 10:20 PM · checked again once this browser is linked']);
    expect(say(kept, paused)).toEqual(['Version 12 from Awaitful · checked Oct 25 at 10:20 PM · checked again once sponsored lines are back on']);
    // Not linked comes first: a pause in a browser with no account is not what is in the way.
    expect(say(kept, { linked: false, paused: true })[0]).toMatch(/once this browser is linked$/);
  });

  it('reads as the rest of Diagnostics does: no em dash, and no full stop', () => {
    const texts = [
      ...say({ ...none, version: 12, builtInFor: ['grok.com'], lastCheck: { at, result: 'server-error', status: 502 } }),
      ...say({ ...none, newer: true }),
      ...say(none, { linked: false, paused: false }),
      ...say({ ...none, version: 12, lastCheck: { at: before, result: 'unreachable' } }, { linked: true, paused: true }),
    ];
    for (const text of texts) expect(text, text).not.toMatch(/—|\.$/);
  });
});

describe('tabStateOf', () => {
  it("reads a tab's watcher: answering, idle, in the background, or not there at all", () => {
    expect(tabStateOf({ answering: true, visible: true })).toBe('answering');
    expect(tabStateOf({ answering: false, visible: true })).toBe('idle');
    expect(tabStateOf({ answering: false, visible: false })).toBe('background');
    expect(tabStateOf('asleep')).toBe('asleep');
    expect(tabStateOf(null)).toBe('not-watching');
  });
});

describe('describeCheck', () => {
  it('says how the last check went and when, with the status when the server answered with an error', () => {
    expect(describeCheck({ at: 0, result: 'reachable' }, '10:20 PM')).toBe('Reached at 10:20 PM');
    expect(describeCheck({ at: 0, result: 'revoked' }, '10:20 PM')).toBe('Said at 10:20 PM that this browser was removed');
    expect(describeCheck({ at: 0, result: 'unreachable' }, '10:20 PM')).toBe('No answer at 10:20 PM');
    expect(describeCheck({ at: 0, result: 'server-error', status: 503 }, '10:20 PM')).toBe('Error at 10:20 PM (503)');
    expect(describeCheck({ at: 0, result: 'server-error' }, '10:20 PM')).toBe('Error at 10:20 PM');
  });
});

describe('describeBrowser', () => {
  it.each([
    [UA.chromeMac, 'Chrome 141 on macOS'],
    [UA.edgeWindows, 'Edge 141 on Windows'],
    [UA.operaWindows, 'Opera 124 on Windows'],
    [UA.firefoxLinux, 'Firefox 144 on Linux'],
    [UA.firefoxAndroid, 'Firefox 144 on Android'],
    [UA.chromeAndroid, 'Chrome 141 on Android'],
    [UA.chromeOs, 'Chrome 141 on ChromeOS'],
    ['', 'Unknown browser on an unknown system'],
  ])('%s', (userAgent, expected) => {
    expect(describeBrowser(userAgent)).toBe(expected);
  });
});

describe('serverHost', () => {
  it('names the host only, or says plainly there is none', () => {
    expect(serverHost('https://awaitful.com')).toBe('awaitful.com');
    expect(serverHost('http://localhost:3000')).toBe('localhost:3000');
    expect(serverHost('')).toBe('none');
    expect(serverHost('not a url')).toBe('invalid');
  });
});

describe('diagnosticsReport', () => {
  const input = {
    version: '0.1.0',
    userAgent: UA.chromeMac,
    serverUrl: 'https://awaitful.com/some/path?with=query',
    linked: true,
    sitesOn: ['chatgpt.com', 'claude.ai'] as const,
    tabs: [
      { site: 'chatgpt.com', state: 'answering' },
      { site: 'claude.ai', state: 'background' },
    ] as const,
    debug: false,
    paused: false,
  };
  const line: LineStatus = {
    tabs: [
      { tabId: 7, site: 'chatgpt.com', state: 'held', reason: 'covered' },
      { tabId: 9, site: 'claude.ai', state: 'idle' },
    ],
    killed: false,
    pendingEvents: 3,
    lastSend: { at: Date.UTC(2026, 9, 22, 9, 31), result: 'server-error', status: 502 },
  };

  it('holds states, reasons, counts and versions, and nothing else', () => {
    const report = JSON.parse(
      diagnosticsReport({ ...input, line, lastCheck: { at: Date.UTC(2026, 9, 22, 9, 30), result: 'reachable' } }),
    ) as Record<string, unknown>;

    expect(report).toEqual({
      extension: '0.1.0',
      browser: 'Chrome 141 on macOS',
      server: 'awaitful.com',
      linked: true,
      state: 'on',
      sites: ['chatgpt.com', 'claude.ai'],
      tabs: [
        { site: 'chatgpt.com', state: 'answering' },
        { site: 'claude.ai', state: 'background' },
      ],
      // Tab ids stay out: they mean nothing outside this browser.
      line: {
        tabs: [
          { site: 'chatgpt.com', state: 'held', reason: 'covered' },
          { site: 'claude.ai', state: 'idle' },
        ],
        killed: false,
        pendingEvents: 3,
        lastSend: { at: '2026-10-22T09:31:00.000Z', result: 'server-error', status: 502 },
      },
      debug: false,
      paused: false,
      lastCheck: { at: '2026-10-22T09:30:00.000Z', result: 'reachable' },
    });
  });

  it('says where the site settings came from, by version and site, and never holds a selector', () => {
    const siteSettings = {
      version: 12,
      paused: ['claude.ai' as const],
      corrected: ['grok.com' as const],
      builtInFor: ['gemini.google.com' as const],
      newer: false,
      lastCheck: { at: Date.UTC(2026, 9, 26, 22, 20), result: 'server-error' as const, status: 503 },
    };
    const report = diagnosticsReport({ ...input, line: { ...line, siteSettings } });
    expect((JSON.parse(report) as { siteSettings: unknown }).siteSettings).toEqual({
      version: 12,
      paused: ['claude.ai'],
      builtInFor: ['gemini.google.com'],
      newer: false,
      lastCheck: { at: '2026-10-26T22:20:00.000Z', result: 'server-error', status: 503 },
    });
    // No selector, nor any piece of one: attribute names, values or classes.
    expect(report).not.toMatch(/\[data-|\[aria-|="|\.send-button/);
    // Built in, never asked: just that.
    const plain = JSON.parse(diagnosticsReport({ ...input, line: { ...line, siteSettings: { paused: [], corrected: [], builtInFor: [], newer: false } } })) as {
      siteSettings: unknown;
    };
    expect(plain.siteSettings).toEqual({ paused: [], builtInFor: [], newer: false });
  });

  it('says when the person paused lines in this browser', () => {
    const report = JSON.parse(diagnosticsReport({ ...input, paused: true })) as Record<string, unknown>;
    expect(report).toMatchObject({ state: 'off', reason: 'paused', paused: true });
  });

  it('says why it is off, and leaves out what the background has not said', () => {
    const report = JSON.parse(diagnosticsReport({ ...input, linked: false })) as Record<string, unknown>;
    expect(report).toMatchObject({ state: 'off', reason: 'not-linked' });
    expect(report).not.toHaveProperty('line');
  });

  it('carries the status of a server error, so support can tell it from no answer', () => {
    const report = JSON.parse(
      diagnosticsReport({ ...input, lastCheck: { at: 0, result: 'server-error', status: 502 } }),
    ) as { lastCheck: unknown };
    expect(report.lastCheck).toEqual({ at: '1970-01-01T00:00:00.000Z', result: 'server-error', status: 502 });
  });

  it('never carries the raw user agent or the server path', () => {
    const report = diagnosticsReport(input);
    expect(report).not.toContain('Mozilla');
    expect(report).not.toContain('/some/path');
    expect(report).not.toContain('with=query');
  });

  it('leaves the last check out when there has not been one', () => {
    expect(JSON.parse(diagnosticsReport(input))).not.toHaveProperty('lastCheck');
  });
});

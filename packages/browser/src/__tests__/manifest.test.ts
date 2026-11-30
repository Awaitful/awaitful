import { describe, expect, it } from 'vitest';
import { HINTS_CONSENT } from '../lib/hints';
import config from '../../wxt.config';
import {
  buildManifest,
  DESCRIPTION,
  extensionPagesCsp,
  hostPermissions,
  manifestProblems,
  NAME,
} from '../../manifest';

/**
 * What the extension asks the browser for, held as plain functions so every branch is tested here
 * whatever the environment, plus the rule each build checks its final manifest against.
 */

const API = 'https://awaitful.test';
const store = (browser: string) => buildManifest(browser, API, 'build') as unknown as Record<string, unknown>;

describe.each(['chrome', 'firefox'])('the %s store manifest', browser => {
  it('asks for storage, scripting, alarms and the Awaitful server it was built for, and nothing else at install', () => {
    const manifest = store(browser);
    expect(manifest['permissions']).toEqual(['storage', 'scripting', 'alarms']);
    expect(manifest['host_permissions']).toEqual(['https://awaitful.test/*']);
    expect(manifestProblems(manifest, API)).toEqual([]);
  });

  it('lists each AI chat site as optional, one host each, to be asked for when it is turned on', () => {
    expect(store(browser)['optional_host_permissions']).toEqual([
      'https://chatgpt.com/*',
      'https://claude.ai/*',
      'https://gemini.google.com/*',
      'https://grok.com/*',
    ]);
  });

  it('lets its pages load their own files and connect to that server alone', () => {
    const csp = (store(browser)['content_security_policy'] as { extension_pages: string }).extension_pages;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain('connect-src https://awaitful.test;');
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe');
  });
});

describe('hostPermissions', () => {
  it('is the origin alone: no path, and the port kept', () => {
    expect(hostPermissions('https://awaitful.test/some/path?q=1')).toEqual(['https://awaitful.test/*']);
    expect(hostPermissions('http://localhost:3000')).toEqual(['http://localhost:3000/*']);
    expect(hostPermissions('')).toEqual([]);
  });
});

describe('extensionPagesCsp', () => {
  it('lets a build without a server connect nowhere', () => {
    expect(extensionPagesCsp('')).toContain("connect-src 'none'");
  });
});

describe('the development manifest', () => {
  it('leaves the policy to WXT, whose development server needs its own origins', () => {
    expect(buildManifest('chrome', API, 'serve')['content_security_policy']).toBeUndefined();
  });
});

describe('every store', () => {
  it('fits a name within 45 characters (the strictest, Edge) and a description within 132', () => {
    expect(NAME.length).toBeLessThanOrEqual(45);
    expect(DESCRIPTION.length).toBeLessThanOrEqual(132);
    expect(String(store('chrome')['short_name']).length).toBeLessThanOrEqual(12);
  });

  it('describes what this version does honestly: the sponsored line, on the sites a person turns on', () => {
    expect(DESCRIPTION).toMatch(/sponsored line/i);
    for (const name of ['ChatGPT', 'Claude', 'Gemini', 'Grok']) expect(DESCRIPTION).toContain(name);
    expect(DESCRIPTION).toMatch(/sites you turn on/);
    expect(DESCRIPTION).not.toMatch(/later version|—/);
  });
});

describe('Firefox', () => {
  it('keeps the one add-on id it can never change, and declares what it sends', () => {
    const settings = store('firefox')['browser_specific_settings'] as {
      gecko: { id: string; strict_min_version: string; data_collection_permissions: { required: string[]; optional?: string[] } };
    };
    expect(settings.gecko.id).toBe('browser@awaitful.com');
    expect(settings.gecko.strict_min_version).toBe('142.0');
    // Firefox shows this before install. Events name the AI chat site a line showed on (browsing
    // activity) and how long it was in view and whether it was clicked (website activity).
    // What a line earns by is required; the opt-in hints are technical data, which Firefox allows only as optional.
    expect(settings.gecko.data_collection_permissions).toEqual({
      required: ['browsingActivity', 'websiteActivity'],
      optional: [HINTS_CONSENT],
    });
  });

  it('is for desktop Firefox only: no gecko_android, which AMO reads as "made for Android"', () => {
    expect(store('firefox')['browser_specific_settings']).not.toHaveProperty('gecko_android');
  });

  it('stays out of the Chrome manifest', () => {
    expect(store('chrome')['browser_specific_settings']).toBeUndefined();
  });
});

describe('manifestProblems, the rule each build applies to the manifest WXT writes', () => {
  const good = () => store('chrome');

  it('finds a permission added by any route', () => {
    expect(manifestProblems({ ...good(), permissions: ['storage', 'tabs'] }, API)).toHaveLength(1);
    expect(manifestProblems({ ...good(), host_permissions: ['https://awaitful.test/*', 'https://chatgpt.com/*'] }, API)).toHaveLength(1);
    expect(manifestProblems({ ...good(), optional_host_permissions: ['https://chatgpt.com/*'] }, API)).toHaveLength(1);
    expect(
      manifestProblems({ ...good(), optional_host_permissions: [...(good()['optional_host_permissions'] as string[]), 'https://x.com/*'] }, API),
    ).toHaveLength(1);
    expect(manifestProblems({ ...good(), optional_permissions: ['tabs'] }, API)).toHaveLength(1);
    expect(manifestProblems({ ...good(), content_scripts: [{ matches: ['<all_urls>'], js: ['x.js'] }] }, API)).toHaveLength(1);
    expect(manifestProblems({ ...good(), web_accessible_resources: [] }, API)).toHaveLength(1);
  });

  it('finds a missing or loosened content security policy', () => {
    const { content_security_policy: _csp, ...withoutPolicy } = good();
    expect(manifestProblems(withoutPolicy, API)).toHaveLength(1);
    expect(
      manifestProblems({ ...good(), content_security_policy: { extension_pages: "script-src 'self'" } }, API),
    ).toHaveLength(1);
  });

  it('holds the manifest wxt.config.ts builds with this environment', async () => {
    const manifestFor = config.manifest;
    if (typeof manifestFor !== 'function') throw new Error('wxt.config.ts builds its manifest per browser');
    const apiBaseUrl = process.env['API_BASE_URL'] ?? '';
    for (const browser of ['chrome', 'firefox']) {
      const built = await manifestFor({ browser, manifestVersion: 3, mode: 'production', command: 'build' });
      expect(manifestProblems(built as unknown as Record<string, unknown>, apiBaseUrl)).toEqual([]);
    }
  });
});

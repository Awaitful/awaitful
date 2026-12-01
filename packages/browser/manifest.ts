import type { UserManifest } from 'wxt';
import { SITE_PATTERNS } from './src/sites';

/**
 * The manifest, as plain functions of the target browser and the server it is built for, so tests can
 * hold every branch, and one rule (manifestProblems) that a build checks its final manifest against.
 * A new permission is never a quiet change: each store re-reviews it, and Chrome disables an
 * installed extension on update until its user accepts a new warning.
 */

/** One name everywhere: the stores take the listing title from it. */
export const NAME = 'Awaitful - Earn while your AI thinks';

/**
 * What this version does, as the stores and every browser's extensions page show it: that the person
 * earns from it, the line, where it shows, and that it shows only on the sites a person turns on. Chrome
 * takes 132 characters at most, too few for "a share of what advertisers pay" beside the rest: the
 * store description's first paragraph says that.
 */
export const DESCRIPTION =
  'Earn from one sponsored line above the chat box while ChatGPT, Claude, Gemini™ or Grok answers, on the sites you turn on.';

/**
 * `storage` holds the device token, a link waiting for approval and events waiting to be sent.
 * `scripting` registers the watcher on the AI chat sites you turn on and puts the line there.
 * `alarms` wakes the background to send events it could not send before it was stopped. None of them
 * shows a warning when the extension is installed.
 */
export const PERMISSIONS = ['storage', 'scripting', 'alarms'];

/** The one host this build reaches: the Awaitful server it was built for. */
export function hostPermissions(apiBaseUrl: string): string[] {
  return apiBaseUrl ? [`${new URL(apiBaseUrl).origin}/*`] : [];
}

/**
 * What the extension's own pages may load, enforced by the browser whatever the code says: scripts,
 * styles, fonts and images from the package itself, and connections to the Awaitful server alone.
 */
export function extensionPagesCsp(apiBaseUrl: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src ${apiBaseUrl ? new URL(apiBaseUrl).origin : "'none'"}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function buildManifest(
  browser: string,
  apiBaseUrl: string,
  command: 'build' | 'serve',
): UserManifest {
  return {
    name: NAME,
    short_name: 'Awaitful',
    description: DESCRIPTION,
    icons: { 16: '/icon/16.png', 32: '/icon/32.png', 48: '/icon/48.png', 128: '/icon/128.png' },
    action: {
      default_title: 'Awaitful',
      default_icon: { 16: '/icon/16.png', 32: '/icon/32.png' },
    },
    permissions: PERMISSIONS,
    // The server's origin is the only host granted at install. Each AI chat site is asked for on its
    // own, when you turn it on in the popup, and turning it off gives it back.
    host_permissions: hostPermissions(apiBaseUrl),
    optional_host_permissions: [...SITE_PATTERNS],
    // Built packages only: WXT's development server needs its own script and reload origins.
    ...(command === 'build'
      ? { content_security_policy: { extension_pages: extensionPagesCsp(apiBaseUrl) } }
      : {}),
    ...(browser === 'firefox'
      ? {
          // Desktop Firefox only: AMO marks an add-on as made for Firefox for Android whenever a
          // `gecko_android` key is present, and the sponsored line is not designed for a phone's chat.
          browser_specific_settings: {
            gecko: {
              id: 'browser@awaitful.com',
              // Firefox's built-in data consent, which every new add-on must use, arrived in 140 on
              // desktop and 142 on Android. AMO's checks hold this floor for both, so it is 142; every
              // Firefox still supported is newer.
              strict_min_version: '142.0',
              // What the extension sends, in Firefox's categories, shown to people before they install.
              // Its events name the AI chat site a line showed on (a hostname, never a page: browsing
              // activity), and say how long the line was in view while the AI answered and whether it
              // was clicked (website activity). Both are what a line earns by, so both are required.
              // "Help match ads" is technical data (the kind of browser and system, and the language),
              // which Firefox allows only as optional, and ticks at install. Hints go only while the
              // popup's switch is on too, so that box alone sends nothing (src/lib/hints.ts).
              data_collection_permissions: {
                required: ['browsingActivity', 'websiteActivity'],
                optional: ['technicalAndInteraction'],
              },
            },
          },
        }
      : {}),
  };
}

/**
 * Everything wrong with a built manifest, judged against the rules above: an empty list when it is
 * right. The build runs it on the manifest WXT finally writes, which includes what WXT adds on its own
 * (content scripts, the host permissions of runtime-registered ones, web-accessible resources), so a
 * permission cannot arrive by a side door. Growing the list means changing it here, on purpose.
 */
export function manifestProblems(manifest: Record<string, unknown>, apiBaseUrl: string): string[] {
  const problems: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(manifest['permissions'], PERMISSIONS)) {
    problems.push(`permissions are ${JSON.stringify(manifest['permissions'])}, not ${JSON.stringify(PERMISSIONS)}`);
  }
  if (!same(manifest['host_permissions'] ?? [], hostPermissions(apiBaseUrl))) {
    problems.push(`host_permissions are ${JSON.stringify(manifest['host_permissions'])}, not ${JSON.stringify(hostPermissions(apiBaseUrl))}`);
  }
  if (!same(manifest['optional_host_permissions'], SITE_PATTERNS)) {
    problems.push(
      `optional_host_permissions are ${JSON.stringify(manifest['optional_host_permissions'])}, not the AI chat sites in src/sites`,
    );
  }
  // The watcher is registered at run time for the sites turned on, never listed here, where it would
  // need every site granted at install.
  for (const key of ['optional_permissions', 'content_scripts', 'web_accessible_resources']) {
    if (manifest[key] !== undefined) problems.push(`${key} is set, and nothing in this version asks for it`);
  }
  const csp = (manifest['content_security_policy'] as { extension_pages?: string } | undefined)?.extension_pages;
  if (csp !== extensionPagesCsp(apiBaseUrl)) {
    problems.push(`content_security_policy.extension_pages is ${JSON.stringify(csp)}, not the policy in manifest.ts`);
  }
  return problems;
}

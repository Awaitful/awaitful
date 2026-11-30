import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'wxt';
import { buildManifest, manifestProblems } from './manifest';
import { LINE, pageBundleProblems, WATCHER } from './page-bundle';

// Load .env so `pnpm dev:chrome` picks up API_BASE_URL without a shell prefix, as the editor
// extension's build does. A variable set in the shell still wins; CI sets it directly.
try { process.loadEnvFile(); } catch { /* no .env present - fine */ }

/**
 * The Awaitful server this build talks to, baked in at build time. A build made without one (a
 * plain CI build) still works as a package; it just has nowhere to link to, and says so.
 */
const apiBaseUrl = process.env['API_BASE_URL'] ?? '';

export default defineConfig({
  srcDir: 'src',
  // The end-to-end tests build into their own folder (e2e/global-setup.ts), so a run never replaces
  // the build you load by hand.
  outDir: process.env['BUILD_OUT_DIR'] ?? 'dist',
  // MV3 everywhere, Firefox included (WXT would build Firefox as MV2), so all three stores run one design.
  manifestVersion: 3,
  // Every import is written out, so what a file depends on is visible in the file.
  imports: false,
  modules: ['@wxt-dev/module-react'],
  manifest: ({ browser, command }) => buildManifest(browser, apiBaseUrl, command),
  vite: () => ({
    define: { __API_BASE_URL__: JSON.stringify(apiBaseUrl) },
  }),
  // WXT's own development server. Its default, 3000, is the API's: on a Mac it can take
  // localhost:3000 from a local server listening on 0.0.0.0 and answer the website's API calls itself.
  dev: { server: { port: 3100 } },
  hooks: {
    // The manifest WXT finally writes, after adding what entrypoints ask for, checked against the rules
    // in manifest.ts. A permission that arrives by any route fails the build (and CI) here.
    'build:manifestGenerated': (wxt, manifest) => {
      if (wxt.config.command !== 'build') return;
      const problems = manifestProblems(manifest as unknown as Record<string, unknown>, apiBaseUrl);
      if (problems.length > 0) {
        throw new Error(`The ${wxt.config.browser} manifest broke the rules in manifest.ts:\n- ${problems.join('\n- ')}`);
      }
    },
    // The two scripts that run on AI chat sites, read as built, dependencies included: each may use only
    // what page-bundle.ts lists for it. Builds only, like the manifest check: a dev build is never shipped.
    'build:done': wxt => {
      if (wxt.config.command !== 'build') return;
      for (const script of [WATCHER, LINE]) {
        const problems = pageBundleProblems(readFileSync(join(wxt.config.outDir, script.file), 'utf8'), script);
        if (problems.length > 0) throw new Error(`${script.purpose}:\n- ${problems.join('\n- ')}`);
      }
    },
    // A store package names the server it talks to for good. Refuse to make one without it.
    'zip:start': () => {
      if (!apiBaseUrl.startsWith('https://')) {
        throw new Error(
          'Store packages need the https server they are for. Run: API_BASE_URL=https://awaitful.com pnpm zip',
        );
      }
    },
  },
  // Firefox's reviewers rebuild every version from its source. This package builds on
  // @awaitful/shared, so the sources zip is cut from the repository root: the workspace files, shared
  // and this package, and nothing else. SOURCE_CODE_REVIEW.md, inside it, gives the steps.
  zip: {
    // awaitful-browser-<version>-chrome.zip, -firefox.zip and -sources.zip, not the scoped package name.
    name: 'awaitful-browser',
    sourcesRoot: '../..',
    includeSources: [
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.base.json',
      'packages/shared/**',
      'packages/browser/**',
    ],
    // Builds and test output, wherever they are: WXT's own exclusions are read from this package, not the root.
    excludeSources: [
      '**/node_modules/**',
      '**/dist/**',
      '**/dist-e2e/**',
      '**/test-results/**',
      '**/playwright-report/**',
      '**/coverage/**',
      '**/*.tsbuildinfo',
    ],
  },
});

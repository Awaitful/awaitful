# Awaitful for browsers

The Chrome, Edge and Firefox extension: one codebase, built with [WXT](https://wxt.dev), Manifest V3
for every store. It links a browser to an Awaitful account, shows what that account has earned, and
while an AI answers on a chat site you turned on, shows one sponsored line just above the chat box.
Until the browser is released on the admin Serving page, only admin and internal-class accounts are
served lines (`docs/BUILD_PLAN.md`, Phase 25).

## Develop

The server address is baked in at build time. Put it in `packages/browser/.env`:

```sh
API_BASE_URL=http://localhost:3000   # or https://awaitful.com
```

Then:

```sh
pnpm --filter @awaitful/browser dev:chrome     # Chrome, with the extension loaded and reloading
pnpm --filter @awaitful/browser dev:firefox    # the same in Firefox
```

The root `pnpm dev` leaves the browser out, so it does not open a browser window every time. WXT's
development server listens on port 3100, clear of the API's 3000.

## Build and package

```sh
pnpm --filter @awaitful/browser build   # dist/chrome-mv3 and dist/firefox-mv3

# The store packages, plus Firefox's sources zip, in dist/. A store package names its server for
# good, so zip refuses to run without an https one.
API_BASE_URL=https://awaitful.com pnpm --filter @awaitful/browser zip
```

Edge takes the Chrome package. Releases go out through the "Release Browser Extension" workflow, a
dry run by default (`docs/RELEASING.md`): bump `version` here, add its section to `CHANGELOG.md`, and
run it. What each store shows, and the answers each asks for, are in `store/listing.md`. To try a
build by hand:

- **Chrome or Edge:** open `chrome://extensions` (or `edge://extensions`), turn on Developer mode, choose
  "Load unpacked" and pick `dist/chrome-mv3`.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, choose "Load Temporary Add-on" and pick
  `dist/firefox-mv3/manifest.json`.

## Check

```sh
pnpm --filter @awaitful/browser test           # unit tests, plus the egress, manifest and design guards
pnpm --filter @awaitful/browser typecheck
pnpm --filter @awaitful/browser lint
pnpm --filter @awaitful/browser lint:firefox   # Mozilla's own linter on the Firefox build
pnpm --filter @awaitful/browser e2e            # the line end to end in Chromium (see below)
```

The end-to-end tests (`e2e/`) build the extension as it ships into `dist-e2e/`, apart from the build you
load by hand, pointed at a stand-in server they start on `127.0.0.1:45917`. They load it into Chromium
with the four sites granted at install (headless Chromium cannot answer a permission prompt), and serve
synthetic pages at the sites' real hostnames under each site's content security policy, Gemini's
Trusted Types included. Nothing reaches a real site or server. The first run needs Playwright's
Chromium: `pnpm --filter @awaitful/browser exec playwright install chromium`. CI runs them in their own
job whenever the extension or `@awaitful/shared` changes.

## Layout

- `src/entrypoints/`: the background, the popup, the welcome page that runs the device link, and the
  two scripts that run on the AI chat sites you turn on: `answer-watch.ts`, the watcher, and
  `answer-line.ts`, the sponsored line.
- `src/sites/`: the four AI chat sites as data: who each is and where the extension runs on it
  (`index.ts`), and the selectors it has built in for each, the markers present only while an answer is
  being written and where the line goes (`builtIn.ts`). Their hand-written test pages are in
  `src/sites/__fixtures__/`, and how to correct a site from the Serving page is in its `README.md`.
- `src/content/`: the watcher's logic, held to presence only.
- `src/line/`: the line's logic: drawing it, placing it, holding it down whenever anything of the page
  is where it would be or drawn over it, and reporting what happens to it.
- `src/background/`: registers the watcher for exactly the sites the browser has granted, and runs the
  line: which tab has it (`lines.ts`), the slate and the killswitch (`serving.ts`), the event queue
  (`events.ts`), putting the line and its styles into a tab (`lineTabs.ts`, `lineStyles.ts`), and
  Awaitful's site settings (`siteRecipes.ts`): its per-site switch and its corrections to the built-in
  selectors, asked for with nothing on the request, checked site by site with the rule the built-in
  ones follow, and handed to the page scripts in their own messages.
- `src/lib/`: config, the device token and id, the link flow, account reads, site status, diagnostics.
- `src/ui/`: the few components it draws, on the design tokens in `@awaitful/shared/styles`.
- `public/`: icons (made by `pnpm icons` from the brand mark) and the Geist fonts with their license.

Every request goes through `@awaitful/shared/client`: the line's and the site settings' from the
background, and the account and link requests from the popup and the welcome page; the scripts on the AI
chat sites make none, and hold no selector of their own. The
routes the extension may call are pinned by `src/__tests__/egress.test.ts` and listed in `PRIVACY.md`.
`manifest.ts` holds the permissions and the content security policy, and every build checks the
manifest it writes against them. The two page scripts are held to what they may touch by an ESLint
rule each and by `page-bundle.ts`, an allowlist per script that every build checks the built script
against.

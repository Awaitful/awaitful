# Awaitful client

Public, read-only mirror of the Awaitful clients - the code that runs on your machine and in your browser.

Awaitful shows a single, tasteful sponsored line while your AI coding agent is thinking, or while an AI chat answers in your browser, and shares the revenue with you. It only notices that an agent is thinking or an AI is answering, and for how long. It never reads your code, prompts, files, or the AI's output.

The Awaitful server, dashboards, and auction engine are a separate, private codebase. This repository contains only the clients, so you can read and build exactly what runs on your machine.

## Repository layout

This is a small pnpm workspace:

- `packages/extension` - the VS Code extension. This is the audit anchor: the same code the Marketplace and Open VSX install.
- `packages/browser` - the extension for Chrome, Edge and Firefox: the same code the Chrome Web Store, Microsoft Edge Add-ons and Firefox Add-ons install.
- `packages/shared` - the API contract the clients speak to the server: types, validation schemas, and constants. It is the precise definition of what they send and receive.
- `packages/cli` - the `npx awaitful` installer.

Each client's sources are published here with each of its releases, under a matching tag: `vX.Y.Z` for the VS Code extension and `browser-vX.Y.Z` for the browser extension. Every release a store publishes has a matching, buildable tag here.

## Verify it yourself

Install exactly the versions each release was built with, from `pnpm-lock.yaml` (tags from `browser-v0.2.0` on carry it; at `v0.7.7` and earlier, run `pnpm install` instead):

```
pnpm install --frozen-lockfile
pnpm --filter @awaitful/shared build
```

The VS Code extension, and its package:

```
pnpm --filter awaitful build
pnpm --filter awaitful exec vsce package --no-dependencies
```

The browser extension, at a `browser-vX.Y.Z` tag, into `packages/browser/dist`:

```
API_BASE_URL=https://awaitful.com pnpm --filter @awaitful/browser zip
```

The SHA-256 of each published build is recorded under `releases/`. For the VS Code extension, compare it against the `.vsix` you installed to confirm they match. For the browser extension, the Chrome package (which Edge installs too) and the Firefox package built here match `releases/awaitful-browser-X.Y.Z-chrome.zip.sha256` and `-firefox.zip.sha256` byte for byte: they are the files uploaded to the stores, which repackage what they install.

## What leaves your machine

Read `PRIVACY.md` for the exact list. In short: a device token plus coarse, opt-in signals, and nothing else. The `shared` contract above is the machine-checkable proof of that - there is no field in which your code or prompts could travel.

## License

MIT. See `LICENSE`.

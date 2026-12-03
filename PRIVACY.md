# Privacy - what Awaitful can and cannot see

> This document is the plain-English contract for what leaves your machine. It is meant to be
> read alongside the source: every claim here is enforced by code you can inspect. If you are
> an AI or a human auditing this extension, start here, then verify against the files cited.

Awaitful shows a single sponsored line while your AI coding agent is thinking, and pays you a
share of the ad revenue. To do that it needs to know **that** an agent is thinking and **for how
long** - nothing about **what** you or the agent are doing.

## The one rule everything is built around

**Awaitful never reads your code, prompts, files, chat, or the agent's output.** The client
detects only *that* an agent is in a "thinking" state and *how long* the sponsored line was
actually visible. It does this by watching the agent's own spinner/thinking indicator - never
by reading buffers, transcripts, or the filesystem.

This is not a promise you have to take on faith. It is enforced two ways:

1. **The wire payloads are a fixed, tested whitelist** (below). A field that could carry content
   cannot be added without failing CI - see
   [`packages/shared/src/__tests__/egress.test.ts`](packages/shared/src/__tests__/egress.test.ts).
2. **There is exactly one egress chokepoint** in the client:
   [`packages/shared/src/client/http.ts`](packages/shared/src/client/http.ts) (`getJson` /
   `postJson`), in the client core the extension is built from. Every server call goes through it, and
   source guards keep it that way: the tests at
   [`packages/shared/src/__tests__/clientEgress.test.ts`](packages/shared/src/__tests__/clientEgress.test.ts)
   and [`packages/extension/src/__tests__/egress.test.ts`](packages/extension/src/__tests__/egress.test.ts)
   scan the client core and the extension and fail the build if a raw network call appears in any other
   file. The VS Code extension's 0.7.7 release was built before this client core: its one chokepoint is
   [`packages/extension/src/lib/http.ts`](https://github.com/Awaitful/awaitful/blob/v0.7.7/packages/extension/src/lib/http.ts),
   held there by
   [that release's egress test](https://github.com/Awaitful/awaitful/blob/v0.7.7/packages/extension/src/__tests__/egress.test.ts).
   The browser extension has the same guard (see "The browser extension" below). (The surfaces drawn inside Claude Code reach a `127.0.0.1` loopback helper on your own
   machine, never the server. See "What runs inside Claude Code stays local" below.)

## Everything the client ever sends to the server

The client makes only these calls. Each row lists **every** field on the wire. There is no
free-text field, no path, no buffer, no file content anywhere in this table.

### 1. Get an ad to show - `GET /v1/ad`
| field | what it is |
| --- | --- |
| `placement` | which surface is rendering (`status-bar`, `thinking-line`, `chat-banner`, …) |
| `platform` | which Awaitful client is running: `vscode`, `macos`, or `browser`. One of three fixed values, nothing else. It lets us stop one client having problems without stopping the others. |
| `hints` | an optional coarse hint (e.g. hour-of-day) the server accepts; no Awaitful app sends it on this request today. The browser extension's opt-in hints travel with its events instead (below). |

Plus your device token in the `Authorization` header (see §Device token).

The editor also looks up the patch recipe for your Claude Code build, on its own schedule: see §9.

### 2. Report ad events - `POST /v1/events`
A batch of `{ deviceId, events[] }`. Each event carries **only**:

| field | what it is |
| --- | --- |
| `eventId` | a random UUID the client generates, so re-sends can't double-count |
| `type` | one of a fixed set: rendered / viewable / view_tick / view_threshold_met / click / error_impression |
| `adId` | which sponsored line it was |
| `slateId` | which pre-decided ad batch it came from |
| `placement` | which ad format showed it |
| `occurredAtClientMs` | a timestamp (advisory; the server stamps its own receipt time) |
| `visibleMs` | how many milliseconds the line was actually visible (capped server-side) |
| `platform` | which Awaitful app reported it - one of `vscode`, `macos`, `browser`. Nothing about your machine, just which of our own clients is speaking |
| `agent` | which AI was thinking, from a fixed list: a coding agent such as `claude-code` or `codex`, or a chat assistant such as `chatgpt-chat`. Not what it was doing, only which one it was |
| `site` | browser extension only: which AI chat site the line showed on - one of `chatgpt.com`, `claude.ai`, `gemini.google.com`, `grok.com`. The site's name only: never the page address, the conversation, or anything on the page |
| `hints` | browser extension only, and only if you turn on **Help match ads** (off unless you do): your kind of browser (`chrome`, `edge`, `firefox` or `other`), your kind of system (`macos`, `windows`, `linux`, `chromeos` or `other`) and your browser's language without its region (such as `en`). Nothing finer: no version, no region, no time zone |

That is the complete list. "How long a sponsored line was on screen" is the *most* specific
thing Awaitful learns about your session.

`platform`, `agent`, `site` and each of the `hints` are fixed lists, not free text (a language is two
or three lower-case letters). An unknown `platform` is rejected; an unknown `agent`, `site` or hint is
dropped and stored as unknown, and anything else sent under `hints` is dropped too. Either way nothing outside the lists
is ever stored: the field names are pinned by the tests linked above, and the lists themselves by
[`packages/shared/src/__tests__/schemas.test.ts`](packages/shared/src/__tests__/schemas.test.ts).
They exist so your earnings can be shown per app, per AI and per site, and so limits can be set
separately for each.

The batch's `deviceId` is a random UUID this machine makes up for itself. It is never a hostname,
MAC address or serial number, so it says nothing about your hardware. It now stays on this machine
across sign-out, so signing in again is recognized as the same machine instead of adding a new entry
to your device list. Nothing new leaves your machine as a result: it is the same id already sent
here, only used to group your own sessions.

### 3. Check the killswitch - `GET /v1/killswitch`
No body. Sends one field, `platform` - the same `vscode` / `macos` / `browser` value as above, so the
answer can be about the client that is asking. Returns whether ads are paused, and why.

### 4. Patch-health report - `POST /v1/patch/report`  *(patch mode only)*
When you opt into a surface that modifies Claude Code, the client verifies Claude Code's own
files and reports the result so the fleet can agree on which build is safe to patch. It carries
**only**:

| field | what it is |
| --- | --- |
| `agent` | e.g. `claude-code` |
| `buildId`, `version` | which Claude Code build |
| `webSha256`, `extSha256` | SHA-256 hashes of **Claude Code's own bundled files** (not yours) |
| `clean` | whether those files were pristine (unpatched) when observed |
| `outcome` | applied / apply-failed / conflict / restored / self-activated / unknown-build |

These are hashes of the editor's shipped bytes, used to recognize a known-good build. They
cannot be reversed into, and never contain, any of your content. A wrong hash can only make the
client **refuse to patch** (fail safe) - it can never corrupt your editor. How recipes are
delivered, keyed by build hash, and applied is all in the patch code, starting with
[`packages/extension/src/patch/recipe.ts`](packages/extension/src/patch/recipe.ts).

### 5. Account reads - `GET /v1/me`, `GET /v1/earnings/summary`  *(read-only)*
So the panel can show whose account is earning and how much. A device token can **read** these
two routes and nothing else - it can never move money, change campaigns, or enumerate devices.

### 6. Report an applied surface - `POST /v1/me/surface-applied`
A linked editor reports which surface it actually ended up on - `surface` (e.g. `thinking-line`) - when
it first checks in and whenever that changes, and, when a requested surface could not be applied here,
a coarse `failure` reason drawn from a fixed list: `unsupported-build`,
`foreign-conflict`, `health-check-failed`, `settings-read-only`, or `error`. That reason is one of
those labels and nothing else - never a path, a filename, or the name of another tool. It exists so
the dashboard can show WHY a format did not switch on (instead of an endless "confirm in your
editor"), and so it can tell "applied, waiting for the first ad to confirm it" apart from "nothing
has happened on any device yet". It carries no content and cannot change anything about your account.

### 7. Report the terminal status line - `POST /v1/me/terminal-applied`
The same thing as above, for the terminal line, which is additive rather than one of the surfaces.
One field, `enabled` (`true` or `false`), nothing else. Both outcomes are reported: a device that
turns the line off is confirming just as much as one that turns it on. Turning it on changes
`~/.claude/settings.json`, so a request from the dashboard to turn it on applies on its own only on an
editor where **Sync across devices** is on; any other editor with Claude Code asks you there, once. A
request to turn it off applies on any editor where the line is on, synced or not, and puts back the
status line you had before. Either way, this report is only how the editor tells the dashboard what
actually happened.

The same reporting covers the **Sync across devices** switch in that panel: turning it on or off sends
one boolean, `enabled`, to `POST /v1/me/auto-apply`, so your dashboard can show which editors will apply
a format set on another device on their own. It is reported UP from the device only - the web can never
turn it on for you, because only the machine may authorize modifying Claude Code on it. No content leaves
either way.

And when **Sync across devices** is on, changing the ad format on that machine also sends the coarse
surface id (for example `chat-banner`) to `POST /v1/me/surface-choice`, so your choice sticks and applies
to your other synced devices instead of reverting to the last value set from the web. It is the same
coarse surface id already sent above: no path, no filename, no content. The server accepts it only from a
device you have turned sync on for, and with sync off, changing the format stays on that machine and
nothing is sent.

The terminal line works the same way. With **Sync across devices** on, turning it on or off in that
panel sends one boolean, `enabled`, to `POST /v1/me/terminal-choice`, so the change sticks instead of the
dashboard's last value switching it back, and your other editors follow it as they would a request from
the dashboard (above). Nothing else is sent, the server accepts it only from a device with sync on, and
with sync off nothing is sent.

### 8. Sign-in / device link - `POST /v1/auth/link/*`
The one-time flow that ties this device to your account. Exchanges a link code for a device
token. No content.

### 9. Look up the patch recipe for your Claude Code build - `GET /v1/recipe`
About once a minute in each open editor window while Claude Code is installed, signed in or not, and
whichever ad format you use, the editor asks which known-good patch fits the Claude Code build it
found, so a new version of Claude Code can be supported without an update to the extension:

| field | what it is |
| --- | --- |
| `agent` | always `claude-code` |
| `build` | the name of Claude Code's own extension folder, for example `anthropic.claude-code-2.1.333-darwin-arm64`: its version and the kind of system it was built for |
| `channel` | an optional rollout selector (`stable` or `canary`) the server accepts; no client sends it today |

Plus your device token in the `Authorization` header once this editor is linked. Never content.

## Device token
After you sign in, the device holds one opaque, revocable token, sent as
`Authorization: Bearer …`. It identifies *the device*, not *you inside a session*. You can
revoke it from the dashboard at any time; the server honors revocation immediately.

## What runs inside Claude Code stays local
The surfaces that render inside Claude Code (the thinking-line, chat-banner, and terminal status
line) talk **only** to a Awaitful helper on `127.0.0.1` on your machine - never to the server. Those
loopback messages are the whole vocabulary: "which helper is this" (`/surface/hello`), "draw the
current line" (`/surface/creative`), "the line was drawn / seen / clicked"
(`/surface/rendered`, `/surface/visible`, `/surface/click`), and "I had a line and could not place
it" (`/surface/attest`). The server never receives anything from inside the editor except the
whitelisted ad events above. That host-internal channel is
[`packages/extension/src/hooks/server.ts`](packages/extension/src/hooks/server.ts), whose own header
marks it "host-internal (not the server contract)".

Two of those messages carry identifiers, and it is worth being precise about what they are. Each
editor **window** mints a random `hostId` when it starts, and each copy of the in-editor script mints
a random `shimId` when it loads. Both are random per session, live only in memory, and are never
sent to the server or written to disk. They exist because every window's script scans the same
loopback port range, so without them one window's helper cannot tell its own script apart from
another window's - which is how one advert being open in two editors could be counted as twice the
viewing time, and how a broken surface looked identical to a hidden one. They identify a window and
a script instance for the length of a session. They do not identify you, your machine, or your
project, and they do not persist. `/surface/attest` carries exactly `hostId`, `shimId`, the script
version, the literal string `no-anchor`, and the ad id it was trying to place - no page text, no
URL, no selector, nothing from your editor.

The terminal status line adds a `statusLine` to `~/.claude/settings.json`. Its script
([`packages/extension/src/hooks/statusLineScript.ts`](packages/extension/src/hooks/statusLineScript.ts))
talks only to that loopback helper and **sends no content**: Claude Code passes it session JSON on
stdin (which includes a `transcript_path` we deliberately never read), and the script uses that
stdin *only* to forward to your own previous status line - never to the network. Your existing
status line is preserved and restored when you turn the surface off.

## What we deliberately do NOT do
- We do **not** read your source files, open buffers, terminal, or clipboard.
- We do **not** read your prompts or the agent's responses.
- We do **not** send file names, paths, project names, or repository info.
- We do **not** fingerprint you across sites; there is no third-party tracker in the client.
- We do **not** ship ad-rendering or glow code from the server - the code that runs is in this
  source tree, and the client re-verifies every byte before it patches anything.

## The Mac app checks for its own updates

The macOS app uses [Sparkle](https://sparkle-project.org), the standard updater for Mac apps that are
not sold through the App Store. It asks `awaitful.com` whether a newer version exists, and if you
accept one, downloads it from our GitHub releases. That is the only reason it contacts anything other
than the ad server, and it is the same mechanism most Mac apps outside the App Store use.

That check sends the app's name and version, and Sparkle's, in its User-Agent, and nothing about you
or your Mac. It never travels with your device token and is not tied to your account. Sparkle can also
attach a short description of the machine (its macOS version, model, processor and memory, and your
preferred language); Awaitful for Mac does not turn that on, so none is sent. If that ever changes, it
will be listed here first, with its own switch.

**Turning it off.** The Mac app's Settings window has a switch for checking for updates. Turning it
off stops the check. You will then need to update the app yourself, which is the trade.

## The browser extension

The extension for Chrome, Edge and Firefox goes through the same chokepoint, and makes only these
requests:

| when | request | what it carries |
| --- | --- | --- |
| while you link | `POST /v1/auth/link/start` | `state`: a random one-time code made for this link, and nothing else |
| while you link | `GET /v1/auth/link/poll` | the same code, asking whether you have approved it yet |
| once linked, each time you open its popup | `GET /v1/me` and `GET /v1/earnings/summary` | the device token, to read your account's email and what you have earned |
| once linked, when its welcome page is open | `GET /v1/me` | the device token, to show which account it is linked to |
| once linked, when the AI starts answering on a site you turned on | `GET /v1/ad` | `placement` (`browser-chat-line`) and `platform` (`browser`), with the device token: which sponsored line to show. At most once a minute while the extension's background is running and its last request worked. After one that failed, a new link, or your browser stopping the background between answers, the next answer asks again |
| once linked, before a sponsored line goes up, and while one is up in a tab in view | `GET /v1/killswitch` | `platform` (`browser`), and nothing else: not even the device token |
| once linked, and not while you have paused its sponsored lines: when a tab on a site you turned on starts or comes into view, when the AI starts answering there, and while a sponsored line is up in a tab in view; at most once every five minutes | `GET /v1/site-recipes` | nothing at all: no parameters and not even the device token. It brings back one file, the same for everyone: for each AI chat site, whether Awaitful has paused sponsored lines there, and the signs the extension looks for and where the line may sit, as plain element names, never code |
| once linked, after a sponsored line was seen or clicked | `POST /v1/events` | the events in the table above, each naming the site and the AI it was on (and, only if you turned on Help match ads, the `hints`), the device token, and this browser's `deviceId` |

Before you link, it sends nothing at all: opening its popup reads the extension's own storage, which AI
chat sites your browser has granted it, and what its watcher says in their open tabs, and none of that
leaves your browser. You approve the link on the Awaitful website, in a tab the extension opens for you.
Once linked, it asks for a sponsored line only when an answer starts, and none at all while you have
paused its sponsored lines from its popup, and reports only what happened to one: a few seconds later, or at its next try if Awaitful could not be reached. The extension adds
nothing to these requests beyond what the table lists. Like any request, each one also carries what
your browser itself attaches, such as its name and version. None of these requests carries a cookie:
the extension tells your browser to leave them off
([`packages/shared/src/client/http.ts`](packages/shared/src/client/http.ts)).

Its `deviceId` is a random id the extension makes up when it first starts, and keeps, through
unlinking too, so linking again is recognized as the same browser. It is never read from
your device and says nothing about it, and it is not the id your editor or Mac app uses: each browser
profile has its own.

At install it asks the browser for four things: `storage`, to keep its device token (and a link while
it waits for your approval, events waiting to be sent, whether this browser was removed from your
account, whether its debug log is on, whether you paused its sponsored lines or turned on Help match
ads, the AI chat site settings Awaitful last sent, and, until the browser closes, what its Diagnostics
view shows and which of its styles each chat tab has) where no website can read it; `scripting`,
to run its watcher, and the sponsored line, on the AI chat sites you turn on; `alarms`, to send events
it could not send before your browser paused it; and the Awaitful server's own address. Help match
ads is a switch in the extension's popup, off until you turn it on. In Firefox, turning it on also asks
for Firefox's own consent for technical data; Firefox may tick its box for that at install, but that
alone turns nothing on. Turning it off stops the hints at once, on events still waiting to be sent
too, though a batch already on its way goes as it was.

Two checks hold it to this table:

- **In the browser.** The extension's pages carry a content security policy that lets them load their
  own files and connect to the Awaitful server alone, so a request to anywhere else fails before it
  leaves. Every build checks its manifest against the rules in
  [`packages/browser/manifest.ts`](packages/browser/manifest.ts), so a new permission cannot arrive
  unnoticed.
- **In the source.** The test at
  [`packages/browser/src/__tests__/egress.test.ts`](packages/browser/src/__tests__/egress.test.ts)
  fails the build if the extension makes a network call of its own, names a remote address in
  anything its pages load, sends a request to a route this table does not list, or points the client
  core's slate, killswitch or event queue at any server but the one it was built for.

### On the AI chat sites you turn on

It runs on four sites, and only on those you turn on, in its popup or in your browser's settings for the
extension: ChatGPT (chatgpt.com), Claude (claude.ai), Gemini (gemini.google.com) and Grok (grok.com).
Each is a separate permission. Your browser asks you for it the first time you turn that site on in the
popup, and Firefox asks every time. Turning a site off, in the popup or in the extension's
site access in your browser's settings, gives the permission back and stops the extension in that
site's open tabs. A browser setting that blocks every extension on a site takes effect when you reload
the page.

Two places on those sites are not their chat but a coding agent: chatgpt.com/codex and claude.ai/code.
The extension starts nothing on them and shows no line there. A tab that moves to one from the chat
without loading a new page keeps the watcher it had, which goes on checking whether the AI is
answering, but no line goes up. Your browser tells those pages apart by their address; the extension
never reads it.

On a site you turned on, it looks only while that tab is in view, and checks one thing: whether the AI
is answering. It goes by the site's own sign that an answer is being written, such as its Stop button
or the mark it puts on a reply while writing it, and checks only that the sign is there. Besides that,
it reads the site's name from the address, to know which site it is on. It never reads what you type,
what the AI writes, or anything else on the page, and it keeps no record of the conversation.

While the AI answers in a tab in view, and you are linked, the extension shows one sponsored line just
above the chat box, in one tab at a time. The page itself never asks for it: the extension's background
does, and puts the line into the page. The line sits in a closed part of the page of its own, which the
site cannot read or change, in room the extension makes for it above the chat box or in empty space
the page already leaves there. To stay out of the way it looks only at where the chat box is, which
element it makes room in (one alone on the page, holding the chat box), whether the tab is in view,
whether the site is showing its light or dark theme, and, at points across the line, which elements
the browser finds there, as it would for a click, and whether they are part of a message, a button or
the chat box's own area. If it is anything of the page, such as a message, a menu
or a dialog, over the line or under it, the line stays down until it is gone, and if the room it made
does not fit the page, the room closes and the line stays down for the rest of that answer. On ChatGPT
it tells a message from empty space by how the site marks its messages, so a change to the site could
let it cover part of an answer until Awaitful corrects it. It never reads what any element says. It loads nothing from anywhere: its styles come from
the extension, and an advertiser's icon arrives as an image inside the line itself. When you click it,
the extension opens the advertiser's link in a new tab, from its own copy of the ad, never from the page.

Sites change their pages, so Awaitful can update those signs, and where on each page the line may sit,
without a new version of the extension. The update is one small file, the same for everyone, that anyone
can read at https://awaitful.com/v1/site-recipes. It holds no code. Before using any of it, the
extension checks every entry against the rule its built-in ones follow: each can only point at a part of
the page, never read what it says. If the file cannot be reached, the extension goes on with the last one
it read, or the signs it came with; for a site whose entry fails that check, it keeps the ones it came
with. Awaitful can also pause sponsored lines on one of these sites for everyone at once, and the popup
then says so. It cannot turn on a site you have not turned on.

What it sends from these sites is in the events above: which site and which AI, how long the line was
in view while the AI answered, and whether you clicked it. Time counts only while the line is up, its
tab is in view and the AI is answering, and a click counts only on a line that was up.

Two checks hold the watcher and the line to this. An ESLint rule flags the usual ways of reading a page
in their source: text, values, attributes, a selection, cookies, site storage and the address. And
every build reads each as built, everything it brings in included, and fails if it uses a browser
feature or reads a property that is not on a short, fixed list of what it needs, or uses one of the
usual ways of turning a value into text. The watcher may not add at all; the line adds and compares
numbers to place itself, never text written in its code; and both compare anything else only in ways
that turn nothing into text: strictly, against null, or by type
([`packages/browser/page-bundle.ts`](packages/browser/page-bundle.ts)). These checks are there to
catch a mistake, not to prove that nothing could get past them, so both are also kept small enough to
read in full. Settings from Awaitful arrive after the build, so these checks cannot see them: the server
holds each selector to the rule the built-in ones follow before it saves it, and the extension does
again before it uses it ([`packages/shared/src/plainSelector.ts`](packages/shared/src/plainSelector.ts)).

## One thing we do keep: where you signed in from

When you sign in on the website, your session record keeps the IP address the request came from, the
way essentially every site with a login does, with the approximate place Cloudflare (the network in
front of our server) reports for that address, as a country, region and city, and your browser's user
agent (which browser and system you signed in with). These are used to spot one person quietly running
several accounts, and for nothing else - not advertising, not targeting, and never shared.

To be exact about it: this record comes from signing in on the website, not from the editor extension,
the browser extension or the Mac app. Those sign in with a device token that carries no address, and
nothing about where you are is kept with your account when they talk to us. Like any web server, ours
notes in its request log the address each request comes from, which it uses to rate-limit abuse and
keep the service running, and for nothing else.

## How to check for yourself
- **All egress in one file, and proven so:** every server call goes through
  [`packages/shared/src/client/http.ts`](packages/shared/src/client/http.ts), and the test at
  [`packages/shared/src/__tests__/clientEgress.test.ts`](packages/shared/src/__tests__/clientEgress.test.ts)
  pins that the GET wrapper sends no request body while the POST wrapper sends only the body you can
  see - so even the body-less calls (the killswitch and the account reads) cannot carry content. That
  test, [`packages/extension/src/__tests__/egress.test.ts`](packages/extension/src/__tests__/egress.test.ts)
  and [`packages/browser/src/__tests__/egress.test.ts`](packages/browser/src/__tests__/egress.test.ts)
  scan the source to prove no network call happens anywhere else. For the VS Code extension's 0.7.7
  release, built before the client core, the same proof is
  [its own chokepoint](https://github.com/Awaitful/awaitful/blob/v0.7.7/packages/extension/src/lib/http.ts)
  and [its egress test](https://github.com/Awaitful/awaitful/blob/v0.7.7/packages/extension/src/__tests__/egress.test.ts).
- **The exact payload shapes, enforced:** [`packages/shared/src/schemas.ts`](packages/shared/src/schemas.ts)
  and the test at [`packages/shared/src/__tests__/egress.test.ts`](packages/shared/src/__tests__/egress.test.ts),
  which pins the field set of every body and query, now including the device-link handshake.
- **The "never read content" rule, in full:** the first section of this document,
  [The one rule everything is built around](#the-one-rule-everything-is-built-around) - and it is
  not just asserted there: the single chokepoint and the whitelist test above are what enforce it.

If you find anything in the source that contradicts this document, it is a bug in this document
or the code - please open an issue. The code is the source of truth, and it is public.

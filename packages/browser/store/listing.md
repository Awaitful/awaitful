# Store listings

What each store shows about the extension, and every answer each store asks for, in one place. Change
it here first, then paste it into the store: no store's API sets any of it, so the release workflow
only uploads packages (`docs/RELEASING.md`, "The first version in each browser store").

The Chrome Web Store and Microsoft Edge Add-ons read the name and the short description from the
manifest (`manifest.ts`, `NAME` and `DESCRIPTION`), so those two change only with a release.

`review-notes.txt`, beside this file, is what Firefox's and Edge's reviewers read: the release workflow
sends it with every version, with the test account from the `STORE_REVIEW_ACCOUNT` secret. The Chrome
Web Store's Test instructions take 500 characters at most, so Chrome gets the short version below
("Test instructions (Chrome)"), typed in once.

Public copy states what the extension does, never how it tells that an AI is answering. No em dashes.

## The three items

| | Chrome Web Store | Firefox Add-ons | Microsoft Edge Add-ons |
| --- | --- | --- | --- |
| Item | `placmpcidbkignfhajbhcmppklbjcjfl` | `browser@awaitful.com` | product `f3f7fe41-4183-48e7-84cb-40a8aa3e94d4` |
| Owner | publisher `6df684e4-4c76-4698-8125-e5b2696c30e0` | the Awaitful developer account | Awaitful LLC (Partner Center) |
| Until launch (25K) | Unlisted, all regions, Free | Unlisted ("On your own") | Hidden |
| Category | Tools | Other (chosen with the first listed version) | Productivity |
| Language | English | | |
| Package | `awaitful-browser-<version>-chrome.zip` | `-firefox.zip`, with `-sources.zip` | the Chrome package |

Not Developer Tools in Chrome or Edge: Google keeps that category for web developers' tools (debugging,
performance, DevTools), Edge's holds the same kind, and a category that does not fit is inaccurate
metadata. Edge has no catch-all like Chrome's Tools or Firefox's Other, so it gets Productivity. The Edge
product was created under Developer tools: change it under Properties before its first publish.

## Name and short description (from the manifest)

- **Name:** Awaitful - Earn while your AI thinks
- **Short description:** One sponsored line above the chat box while ChatGPT, Claude, Gemini™ or Grok
  answers, on the sites you turn on. You earn a share. (Google asks for the ™ where a listing names one
  of its products.)

## Description

The same text in every store. Edge asks for 250 to 10,000 characters; this is about 2,100. Chrome's
keyword-spam rule gives a word repeated more than five times as its example, and "AI" and "browser" are
used five times each: say "chat site", "assistant" or "extension" in anything added. The payout
countries follow `LIMITS.payoutCountries` in `packages/web/src/lib/brand.ts`: when they change, change
them here and paste the description into each store again.

```
Earn while your AI answers.

While ChatGPT, Claude, Gemini™ or Grok writes its answer, Awaitful shows one sponsored line just above the chat box, and you earn a share of what advertisers pay for it. The line is labelled as an ad, and it goes away when the answer is done.

How it works
- Create a free Awaitful account and link this browser from the welcome page.
- Turn on the AI chat sites you use. Awaitful runs only on those sites, and your browser asks you before each one.
- Ask your AI something, signed in to that site. While it answers in a tab you can see, one line shows above the chat box. It never covers the page: where there is no room for it, no line shows.
- The popup shows what you earned today and in total. Request a payout from your dashboard on awaitful.com. Payouts currently reach bank accounts in the United States, India and Brazil; you can earn anywhere.

What it sends
- For each one it shows: which ad it was, which of the four chat sites it showed on, how long it was in view and whether you clicked it, tied to your account. That is how views are counted and you are paid.

What it never does
- It never reads what you type, what the AI writes, or anything else on the page. On each site you turn on, it checks only whether the AI is answering.
- It never sends the address of a conversation, or any other site you visit.
- It runs no code from anywhere else, and carries no analytics or trackers.

You stay in control
- Pause sponsored lines in this browser with one switch in the popup.
- Turn any site off, or unlink this browser, at any time.
- Help match ads, which adds the kind of browser and computer you use and your language to each view, is off unless you turn it on.

Every request the extension makes is listed in the open: https://github.com/Awaitful/awaitful/blob/HEAD/PRIVACY.md

Privacy policy: https://awaitful.com/privacy

ChatGPT, Claude and Grok are trademarks of their respective owners. Gemini is a trademark of Google LLC. Use of this trademark is subject to Google Permissions. Awaitful is not affiliated with any of these companies.
```

## Single purpose (Chrome and Edge)

```
Shows one sponsored line above the chat box on the AI chat sites the user turns on (ChatGPT, Claude, Gemini, Grok), only while the AI is answering in a tab in view, and credits the user's Awaitful account with a share of what advertisers pay for it.
```

## Permission justifications (Chrome and Edge)

Reviewers read these, and with "No" chosen under remote code the form may have no box for the settings
file, so the scripting and host reasons say what it holds.

- **storage**
  ```
  Keeps this browser's link to the user's Awaitful account (a random device token), the user's settings (paused lines, Help match ads, the debug log), Awaitful's settings for the AI chat sites, and the sponsored-line events still to be sent, so nothing is lost when the browser stops the extension's background.
  ```
- **scripting**
  ```
  Runs the extension's own two scripts, and inserts its own styles, only on the AI chat sites the user has turned on: one checks whether the AI is answering, the other draws the sponsored line above the chat box. Nothing runs on any other site. Both scripts and every style rule are in the package. Awaitful's settings file can correct where on a site's page they look and draw, with CSS selector strings only, each checked against a fixed rule and never evaluated.
  ```
- **alarms**
  ```
  Wakes the extension to send sponsored-line events it could not send before the browser stopped its background, so a view or click is not lost.
  ```
- **Host permissions** (`https://awaitful.com/*`, and the optional ChatGPT, Claude, Gemini and Grok sites)
  ```
  awaitful.com is Awaitful's own server: linking the browser, showing the account's earnings, asking which sponsored line to show, checking whether Awaitful has paused the lines, reporting views and clicks, and reading Awaitful's settings for the AI chat sites (one file, the same for everyone, holding which sites are paused and CSS selector strings). chatgpt.com, claude.ai, gemini.google.com and grok.com are optional: each is requested from the popup or the welcome page only when the user turns that site on, and the extension runs only on the sites granted.
  ```

## Remote code (Chrome and Edge)

**No, I am not using remote code.** Every script and every style rule is in the package. The one file the
extension reads from the server (`GET https://awaitful.com/v1/site-recipes`, the same for everyone) says
which sites Awaitful has paused and holds CSS selector strings, each checked against a fixed rule before
use and never evaluated: a correction can change which element a packaged rule applies to, never what
the rule does. If the form offers a box with "No" chosen, paste this paragraph's second and third
sentences there; the scripting and host reasons say it either way.

## Data usage

**Chrome and Edge**, "What user data do you plan to collect":

| Category | Tick | Why |
| --- | --- | --- |
| Personally identifiable information | **yes** | The extension links to an Awaitful account and shows its email address, read from Awaitful's server. It never sends it anywhere; ticked because Google counts data an extension shows or uses, not only data it sends. |
| Financial and payment information | **yes** | The popup shows what the account has earned today and in total, read from Awaitful's server. It never sends it anywhere; ticked for the same reason. |
| Location | no | The extension reads and sends no location. Awaitful's server, like any web server, notes in its request log the IP address each request comes from, only to limit abuse: `/privacy` says so. |
| Health, Personal communications | no | |
| Authentication information | **yes** | The device token that links the browser to the account. |
| Web history | **yes** | Each view names which of the four AI chat sites it was on (the site, never an address). |
| User activity | **yes** | How long the line was in view while the AI answered, and whether it was clicked. |
| Website content | no | It never reads the page's text or media. |

Tick all three certifications: no selling or transfer to third parties outside the approved uses, no use
unrelated to the single purpose, no use for creditworthiness or lending. The website's `/privacy` states
that this use follows the Chrome Web Store's Limited Use rules. Chrome asks for that statement on the
project's homepage or a page one click from it, not on the listing: the Privacy link in the homepage
footer (`SiteChrome.tsx`) is what puts `/privacy` one click from awaitful.com, so keep it. Signed in,
awaitful.com serves the dashboard, which links Privacy only from Settings.

**Firefox** reads it from the manifest (`data_collection_permissions`): browsing activity and website
activity, required; technical and interaction data, optional, for Help match ads. `SOURCE_CODE_REVIEW.md`
explains each.

## Links

- **Privacy policy:** https://awaitful.com/privacy
- **Website:** https://awaitful.com
- **Support:** support@awaitful.com for Firefox and Edge. Chrome takes a link, not an address, so its
  Support URL is https://awaitful.com/docs; the contact email it shows is the publisher's.

## Test instructions (Chrome)

The item's Test instructions tab (left menu, under Access) has three fields, and its own Save button:

- **Username:** the test account's email, named in `docs/RELEASING.md` ("The reviewers' test
  account"). Not written here, since this file goes public with the extension's source.
- **Password:** the test account's password, from the owner's records. Never in this repo.
- **Additional instructions** (500 characters at most; this is 496):

```
Lines show only to test accounts until launch, so link with this one. 1. On the welcome page choose "Link this browser", sign in on awaitful.com with the email and password above, then choose "Link this browser" there. 2. Turn on Gemini and allow it. 3. On gemini.google.com, signed in to Google or not, ask for a 300-word story. While Gemini answers, a line labelled "Ads via Awaitful" or "House message" shows above the chat box. If not, the popup's Diagnostics says why. Test accounts earn $0.
```

## Images

| Image | Size | Store | Where |
| --- | --- | --- | --- |
| Icon | 128 x 128 | Chrome: also uploaded on the Store listing tab | `public/icon/128.png` |
| Logo | 300 x 300 | Edge | `store/logo-300.png` (`pnpm --filter @awaitful/browser icons`) |
| Screenshots | exactly 1280 x 800, at least 1 for Chrome, up to 5 (6 for Edge) | Chrome, Edge; Firefox at launch | `store/screenshots/` |

Screenshots show the real thing: the line above the chat box while an AI answers, on a real site, and
the popup. No other site's logo in view where it can be cropped out. Chrome takes JPEG or PNG without
transparency, full bleed: square corners, and no window shadow or padding.

The screenshots, in upload order: `store/screenshots/1-gemini-line.png` (the line while Gemini answers,
signed out) and `2-popup.png` (the popup, with the test account's address covered). Both come from the
0.2.0 rehearsal (2026-11-29). How they were made, for the next ones:

- Capture the page only, not the browser's toolbar (Edge does not allow other browsers in view). Paint
  over the window frame and desktop at the edges with the page's own background; never touch the UI.
- Cover an address with an opaque box in the text's colour, so it reads as hidden text and not as a
  loading state. A blur can be read back by guessing names and blurring each the same way.
- Save as sRGB PNG, leaving the capture's metadata behind. A Mac capture carries the display's colour
  profile, named after the monitor, and a store that ignores it would show the colours shifted.

Before launch (25K), shoot them again: a paid line rather than the house message, if paid lines are
what most people will see by then, and a popup with real earnings from an account whose address can be
shown. Zoom the page in for the line: Chrome shows screenshots at 640 x 400, where today's line text is
about 4 px tall.

# Changelog - Awaitful for browsers

What a person reads about each version of the extension for Chrome, Edge and Firefox, so it is
written for them and for nobody else.

**Rules for an entry.** Say what changed for the person using it. Never mention a refactor, a test,
a migration, a dependency bump, an internal name, or why a thing was built the way it was: a release
note is not a commit message, and someone reading this is deciding whether to install, not reviewing
the work. Say what the extension does, never how it tells that an AI is answering. If a change has no
effect anybody outside this repo could notice, it does not get a line. The same discipline as
`packages/web/src/changelog/entries.ts`, which stays the canonical dated log for the whole product.

Every heading must be exactly `## <version>`, matching `version` in `package.json` at release time.
The release refuses to run without a section for the version it ships, and gives that section to
Firefox Add-ons as the version's release notes and to Microsoft Edge's testers with the submission.

No em dashes. Use a comma, a full stop, or " - ".

## 0.2.0

The first version in the Chrome Web Store, Firefox Add-ons and Microsoft Edge Add-ons.

- While ChatGPT, Claude, Gemini or Grok answers in a tab you can see, one sponsored line shows just
  above the chat box, and you earn a share of what advertisers pay for it. It never covers the page:
  where there is no room for it, no line shows.
- It runs only on the AI chat sites you turn on, and you can turn each one off again at any time.
- Link this browser to your Awaitful account from the welcome page. The popup then shows what you
  have earned today and in total.
- Pause sponsored lines in this browser with one switch in the popup.
- Help match ads, off unless you turn it on, adds the kind of browser and computer you use and your
  language to each view and click.
- Diagnostics in the popup says why no line is showing, and copies a report of states and versions,
  never anything on a page, for you to send us if you need help.

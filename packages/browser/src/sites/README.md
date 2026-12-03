# AI chat sites: where each marker comes from

`index.ts` says who each site is and where the extension runs on it. `builtIn.ts` lists, for each site,
the markers that are on the page only while an answer is being written, and where the line goes. The
watcher checks the markers' presence and nothing else. This file records why each one was chosen, when
it was last seen on the live site, and what it misses, so that when a site changes its page, whoever
fixes it starts from the evidence rather than a guess. Awaitful can also correct them for everyone from
the Serving page, without a release ("Correcting a site from the Serving page", below).

Research done 2026-10-22, from public open-source projects that checked the live sites (links below),
not from logging in. **Checked live by the owner on 2026-10-23** in Chrome and Firefox: on all four
sites the row in the popup's "AI chat sites" went from "On · 1 tab open" to "On · answering now" and
back. After a change to a marker, check its site the same way.

## Choosing markers

- **Precision over reach.** A marker that matches when nothing is being written would one day bill for
  nothing (golden rule 3). One that misses part of an answer only under-counts. So: no loose label
  matches (`aria-label*="Stop"` also matches "Stop reading aloud"), and markers scoped to what is on
  screen where a site keeps hidden copies of earlier pages.
- **Language-independent first.** `data-*` attributes and states survive translation; `aria-label`
  text does not. A label marker is English only, says so, and lists only labels someone has seen.
- **Plain selectors only** (`../../../shared/src/plainSelector.ts`, the one rule for markers). Tags, classes and
  whole attribute values, joined by spaces or `>`, and nothing else however CSS would spell it: no
  part of a value (`^=`, `*=`), nothing about what a person is doing (`:focus`,
  `:placeholder-shown`), no flags or selector functions (`:not()`, `:has()`), where engines and the
  tests' happy-dom differ. Neither page script holds a selector: the background gives the watcher its
  markers and the line its layouts. Every build also refuses any string in either that holds such a
  piece, in capitals, escaped or split by a comment (`../../page-bundle.ts`), and a correction from the
  Serving page is held to the same rule by the server before it saves it and by the extension before it
  uses it.
- **Each change comes with its pages.** `__fixtures__/<site>.idle.html` and `.answering.html` are
  hand-written and synthetic, never real conversations. An idle page holds the look-alikes that must
  not match, and each marker must catch an answering page on its own, so a broken one cannot hide
  behind the others. `src/__tests__/sites.test.ts` reads every page. A correction from the Serving page
  comes with no pages: its console check stands in for them, and the fix lands in `builtIn.ts` with its
  pages in the next release. The correction stays until installed browsers have had time to update to
  that release, and only then is that field set back to built in (the runbook below).

## ChatGPT (chatgpt.com)

ChatGPT moved to a redesigned page in September and October 2026, and both pages are live.

| Marker | Meaning | Evidence |
| --- | --- | --- |
| `button[data-testid="stop-button"]` | Earlier page: Stop replaces Send for the whole answer, thinking and search included. | Used by several tools updated Aug to Oct 2026; reported missing from the redesign. |
| `[data-app-shell-active-page="true"] [data-talvt-turn-state="in_progress"]` | Redesign: the turn's state while it is written. | [BrowserChatBridge HANDOFF.md](https://github.com/satabd/BrowserChatBridge-Plugin/blob/main/HANDOFF.md), checked live 2026-10-13. Only source for the `in_progress` value. |
| `[data-app-shell-active-page="true"] [data-markdown-animated]` | Redesign: on the reply while its text renders. Absent during thinking and on short replies. | [Yappable DOM notes](https://github.com/lucioamor/yappable/blob/main/docs/CHAT-SITES-DOM.md), live 2026-09-28. |
| `[data-app-shell-active-page="true"] form button[aria-label="Stop"]` | Redesign: Stop in the composer. English only ("Parar" and "停止" seen elsewhere). | BrowserChatBridge (2026-10-13); Read Aloud Speedster on Greasy Fork (2026-10-19). |

The redesign keeps earlier conversations loaded but hidden, with their stale Stop buttons and turn
states, so its markers count only under `[data-app-shell-active-page="true"]`.

Gap: signed out of ChatGPT, nothing is detected (owner's live check, 2026-10-23, Chrome). The
signed-out page shows none of these markers; accepted for now, as a missed answer only under-counts.

## Claude (claude.ai)

| Marker | Meaning | Evidence |
| --- | --- | --- |
| `[data-is-streaming="true"]` | On the reply from the moment it appears until it ends, through web search. | Yappable, live 2026-09-28 ("the authoritative end signal"); several 2026 userscripts. |
| `[data-perf-row-streaming="true"]` | On the reply's transcript row while it streams. | Claude.ai Auto-Continue on Greasy Fork (2026-10-18). One source. |

Both work in every UI language. The Stop button's label is translated, so it is not used.

## Gemini (gemini.google.com)

| Marker | Meaning | Evidence |
| --- | --- | --- |
| `model-response .markdown[aria-busy="true"]` | The reply is busy while written and typed out. | BrowserChatBridge `gemini.ts`, live 2026-10-13; Voyager response notifier (2026-10-15). |
| `.send-button.stop` | Send takes the `stop` class, but only for one to three seconds as the answer starts. | Voyager platform notes, live Chrome (2026-10-12). |

Gaps: Gemini only finishes the typing animation in a tab on screen, so a hidden tab stays busy; the
watcher looks only at tabs in view, but a tab brought back may read busy until it paints. A web-search
phase of several seconds, before any text, shows neither marker. Signed out of Google, the line shows
too (the 0.2.0 rehearsal in Chrome, 2026-11-29), so reviewers need no Google account; the placements
were measured signed in.

## Grok (grok.com)

| Marker | Meaning | Evidence |
| --- | --- | --- |
| `button[data-testid="composer-stop"]` | Send in the chat box becomes this Stop button from the moment a question goes until the answer's last word. | Grok's redesign, watched live by Awaitful on 2026-12-03 in Chrome, signed in: present from 0.2 s to the end of a 17-second answer, text streaming included, and gone once it ended. |

Language-independent, and it covers the whole answer, so Grok is no longer the weakest of the four.
Grok's other Stop buttons (reading an answer aloud is "Stop reading"; tasks and recordings have a bare
"Stop") carry no such test id, which is why no label is used.

**History.** Until Grok's redesign the marker was `button[aria-label="Stop model response"]`, checked
live on 2026-10-23 (English only, and gone before the answer's text streamed). By 2026-12-03 that label
was no longer in Grok's English text at all, the chat box's form had changed from
`data-composer="true"` to an empty `data-composer`, its `.query-bar` class was gone (Grok's classes are
now generated, `grok-…`, and change between builds), and the transcript had gained a presentation
wrapper. The line showed on no Grok page from then until the fix (found by the owner, 2026-12-03, in
Chrome and Firefox).

## Where the line goes (`builtIn.ts`)

`builtIn.ts` says, per site, which chat box the line sits above, where it goes: in room made for it (a
strip drawn as the first or last part of a container the site already has) or in space the page already
leaves, and the site's dark-theme markers. All plain selectors, held to the same rule as the markers.

- **The line checks its own place.** At points across it, no more than 24 px apart, the page's own
  hit testing must find the line on top and, under it, only empty space: where room is made, a
  container of the chat box or the element the room was made in; where the page leaves space, only
  that space. Anything else there (a message, a menu, a dialog, a button) holds it down. So a wrong
  `chatBox`, `room` or `within` costs a line that never shows, never a covered page, though a room in
  the wrong container can also move the page until the line closes it (below); a stale `except` or
  `seeThrough` can cover it (below). Hit
  testing finds only what takes clicks: a decoration that lets them through (`pointer-events: none`,
  such as a fade over the end of the conversation) is not found, so one drawn above the line would
  cover it unnoticed. The line sits below the page's own overlays on purpose (`z-index` 40), so the
  site's menus, tooltips and dialogs always win.
- **Room goes in the chat box's own container**, directly above it, where nothing of the conversation
  can be behind it: in the page's flow (Gemini, whose conversation gets a line shorter), or on a
  background of its own (Claude's composer). Never at the end of the conversation: sites do not all
  scroll to it while they answer, and one whose chat box floats over the conversation would put it
  behind the chat box. The line makes a room only in a target that names one element of the page, which
  holds the chat box: a target that names any other element as well, or misses the chat box, never
  opens, and no element of the page is styled for it. A room in the wrong container that does hold the
  chat box moves the page while it is open, and closes once the line has never once fitted in it
  (`ROOM_TRIAL_MS` in `src/line/run.ts`). The room's styles are keyed to the site's set of layouts, and
  to the one layout the line makes its room in, so a room moved from the Serving page opens in its new
  place in a tab already open, and the old one stays shut.
- **Free space is for sites whose chat box floats over the conversation** (ChatGPT, Grok): no room is
  made, and the line goes up over the conversation's own empty area, its bottom padding on Grok, the
  empty transcript around the turns on ChatGPT. There the chat box's own layer is never empty space,
  and `except` names what is not free inside the transcript: a turn, a button, the chat box's layer.
  Those name what is not free, so a marker the site renames, or anything new outside the turns, lets
  the line up over it until it is corrected on the Serving page. The page can also grow into the line without
  anything moving (ChatGPT writes its answer downward and does not scroll), so over free space the
  line's top edge is checked at every frame. A site may lay an empty layer over the conversation that
  hit testing still finds first (ChatGPT's scroll-to-newest button sits in a wide wrapper):
  `seeThrough` names it, and the line looks beneath it, never treating it as free while it still
  matches, since the answer may be right under it.
- **What a room target must not do.** Name any other element of the page as well: the line then makes
  no room at all. Space its children with `gap` (flex or grid): the strip is one of them, so the gap
  would add space beside it for as long as the line's room is made, even closed. Or draw its own
  `::before` or `::after` on the side the strip takes, which the strip would replace.
- **Measured on the signed-in pages (2026-10-24/25).** The owner ran layout probes on all four sites
  (the containers around the chat box, what the page's hit testing finds above it, and a room finder
  that tried each container in turn while an answer streamed):
  - ChatGPT: the chat box `form[data-chatgpt-composer]` sits in a layer that floats over the
    conversation (`[data-thread-scroll-footer]`, holding `[data-pip-obstacle="thread-footer"]`,
    see-through), the page does not scroll while
    it answers and keeps the question at the top, and its "scroll to the newest" button sits where
    the line would, in a wrapper wider than itself (`[data-markdown-copy="exclude"]`) that hit testing
    finds over the transcript. Turns are `[data-turn-key]` inside `[data-thread-find-target="conversation"]`.
    The earlier page (`form[data-type="unified-composer"]`) was not seen signed in and has no layout
    in `builtIn.ts`: its answers are still detected (the Stop marker above), but the line stays down
    there (`no-chat-box` in Diagnostics) until it is measured.
  - Claude: the composer `[data-cds="ChatComposer"]` wraps its card and sits in a sticky dock that
    takes the page's background whenever the conversation scrolls behind it.
  - Gemini: `input-area-v2` sits in `.input-area-container`, below the conversation, in flow; the
    conversation's own scroller spaces its children 52 px apart, so it is no place for room.
  - Grok (redesign, measured live 2026-12-03): the chat box is the composer form itself
    (`form[data-composer]`, the rounded box with the border) and floats over the conversation, whose
    content (the plain layer at `[data-testid="chat-transcript-scroller"] > [role="presentation"] > div`)
    has bottom padding that leaves space above it. A stand-in line 36 px tall, 8 px above the chat box,
    found that layer under all 99 of its points while Grok answered, and Grok's follow-up suggestions
    under some of them once it had finished.
- **Page constraints.** Gemini enforces Trusted Types and allows images only from Google, `data:` and
  `blob:`; Claude and Grok refuse fonts from `data:`. So the line is built node by node, loads nothing,
  uses the system's font, and shows an advertiser's icon only as the `data:` image the server made. Its
  styles are inserted by the background as the browser's own, beyond the page's content security policy.

## Correcting a site from the Serving page

When a site changes its page and the line misbehaves there, or stops showing, Awaitful can fix it for
every installed version at once from the admin Serving page ("AI chat sites", on the Browser row),
then ship the fix in the next release. A browser picks up a save at its next chance once its copy is
five minutes old, within 7 minutes for a line already up; billing on a site turned off stops from the
next batch of events on every server.

1. **Switch the site off first if the line misbehaves** ("Turn off"): one click, no line there for
   anyone, and nothing there bills. Leave it on if the line only stopped showing.
2. **Find the selectors and check them in the console**, signed in on the live site: "Copy a console
   check" in the editor gives one for the answering markers. Paste it while the AI answers and again
   once it is done: each marker should be found only the first time. For a layout, check by hand that
   the chat box is found, and that a room's target is found exactly once and holds it:
   `document.querySelectorAll(target).length` is `1`, and
   `document.querySelector(target).contains(document.querySelector(chatBox))` is `true`. A target found
   more than once, or one that does not hold the chat box, never opens.
3. **Fix `builtIn.ts` and its pages** in `__fixtures__/`, with this file's evidence, so the next release
   carries the fix and its tests.
4. **Save the correction** in the editor ("Edit selectors"), with a note that says what changed and
   why. Only the fields set there replace the built-in ones, whole.
5. **Switch the site back on and watch its health** on the Serving page: views from browsers should
   come back within minutes.
6. **Ship the fix, and keep the correction until browsers have it.** A field set back to built in goes
   back, in every browser, to the copy that browser's own version carries, and an older one still has
   the broken selectors: it needs the correction until it updates. Browsers update on their own
   schedule (one that was closed for a while, only some time after it starts again), and the server
   cannot see which version a browser runs, so leave a generous margin: keep the correction for a
   couple of weeks after the release that carries the fix is in the stores. Then set back only the
   field that release fixed: in "Edit selectors", choose "Built in" for that part, and save the new
   version with a note. "Use the built-in selectors" sets every corrected part of the site back at
   once, so use it only when every one of them has shipped and had that time.
7. **Drop or revise a correction before a release that changes the same field again.** A correction
   replaces its field in every version, later releases included, so a correction left in place would
   override the field that release changes.

import type { SiteId, SiteSelectors } from '@awaitful/shared';

/**
 * The selectors the extension has built in, for each AI chat site: the markers on the page only while
 * an answer is being written, where the line goes, and the site's theme. Plain selectors that ask
 * whether something is there (packages/shared/src/plainSelector.ts), held by a test to the schema
 * Awaitful's server holds its corrections to (`SiteSelectorsSchema`), so built-in and corrected
 * selectors answer to one rule. Awaitful can correct any of these fields for one site from the Serving
 * page without a release (BUILD_PLAN 25G); a correction replaces its field whole. Only the background
 * reads them (src/background/siteRecipes.ts) and hands each page script what it needs in a message, so
 * neither page script carries a selector.
 *
 * Markers are chosen for precision over reach: one that matches when nothing is being written would one
 * day bill for nothing (golden rule 3), while one that misses part of an answer only under-counts. Any
 * one present means "answering", and only their presence is ever checked.
 *
 * Where the line goes: just above the chat box, in room the extension makes for it or space the page
 * already leaves there, never over the conversation. Each layout has one or the other:
 * - `room`: an empty strip the line's height, drawn by the inserted styles as the first or last part of
 *   `target` (its `::before` or `::after`), so nothing the site set is changed. The target is the chat
 *   box's own container, directly above it, in the page's flow or on a background of its own, and the
 *   only element it names; it must not space its children with `gap`, nor draw its own `::before` or
 *   `::after` on that side.
 * - `free`: space the page leaves above the chat box, inside `within`, and, where `except` is given,
 *   inside it but outside every one of `except` (the empty space around a conversation's turns).
 * - `seeThrough`: empty layers over the conversation that the page's hit testing still finds, which the
 *   line looks beneath, never at anything inside them.
 *
 * The line checks, each time it goes up and for as long as it is up, that nothing of the page is where
 * it is, and stays down when anything is: a wrong `chatBox` or `within` costs a line that never shows,
 * never a covered page. A room is made only in a target that names one element of the page, which holds
 * the chat box, so a wrong `room` that names any other element as well, or misses the chat box, never
 * opens; one in the wrong container that does hold the chat box moves the page while it is open, until
 * the line, unable to go up there, closes it (`ROOM_TRIAL_MS` in src/line/run.ts). Only a stale `except`
 * or `seeThrough` can cover the page: one the site renames lets the line up over what `except` named,
 * or over whatever a renamed layer hides, until it is corrected.
 *
 * Where each selector came from, when it was last seen on the live site, and its known gaps are in
 * README.md beside this file.
 */
export const BUILT_IN: Readonly<Record<SiteId, SiteSelectors>> = {
  'chatgpt.com': {
    answering: [
      // The earlier page: the Stop button that takes Send's place for the whole answer.
      'button[data-testid="stop-button"]',
      // The redesigned page keeps earlier conversations loaded but hidden, Stop buttons and all, so
      // its markers count only inside the conversation on screen.
      '[data-app-shell-active-page="true"] [data-talvt-turn-state="in_progress"]',
      '[data-app-shell-active-page="true"] [data-markdown-animated]',
      // The redesign's Stop button has no test id, only a label: English pages only.
      '[data-app-shell-active-page="true"] form button[aria-label="Stop"]',
    ],
    layouts: [
      {
        // Only the conversation on screen counts. Its chat box floats over the conversation, which it
        // does not keep at its end while it answers: no room is made, and the line goes up over the
        // empty space of the scrolling transcript, and only while no turn, no button (the one that
        // scrolls to the newest, say) and nothing of the chat box's own layer is there.
        chatBox: ['[data-app-shell-active-page="true"] form[data-chatgpt-composer]'],
        free: {
          within: '[data-app-shell-active-page="true"] [data-app-action-timeline-scroll]',
          except: ['[data-turn-key]', 'button', '[data-thread-scroll-footer]'],
        },
        // The scroll-to-newest button's wrapper, wider than the button and over the transcript.
        seeThrough: ['[data-markdown-copy="exclude"]'],
      },
    ],
    dark: ['html.dark', 'html[data-theme="dark"]'],
    followsSystem: [],
  },
  'claude.ai': {
    // Both mark the reply being written, in every language, from the moment it appears to its end.
    answering: ['[data-is-streaming="true"]', '[data-perf-row-streaming="true"]'],
    layouts: [
      {
        // The composer's card. Room is made inside the composer, above the card, where the composer's
        // own background covers whatever of the conversation scrolls behind it.
        chatBox: ['[data-cds="ChatComposer"] > div'],
        room: { target: '[data-cds="ChatComposer"]', at: 'start' },
      },
    ],
    dark: ['html[data-mode="dark"]', 'html.dark'],
    followsSystem: ['html[data-mode="system"]'],
  },
  'gemini.google.com': {
    answering: [
      // The reply is busy while it is written and typed out. Gemini only finishes that in a tab on
      // screen, which is the only kind the watcher looks at.
      'model-response .markdown[aria-busy="true"]',
      // Send turns into Stop, briefly, as the answer starts.
      '.send-button.stop',
    ],
    layouts: [
      {
        // Room is made in the input area's own container, below the conversation, which gets a line shorter.
        chatBox: ['input-area-v2'],
        room: { target: 'input-container .input-area-container', at: 'start' },
      },
    ],
    dark: ['.theme-host.dark-theme'],
    followsSystem: [],
  },
  'grok.com': {
    // Grok's redesign (seen live 2026-12-03): Send becomes this Stop button from the moment a question
    // goes until the answer's last word, in every UI language.
    answering: ['button[data-testid="composer-stop"]'],
    layouts: [
      {
        // The chat box is the form itself, and floats over the conversation, whose own padding leaves
        // empty space above it, in the plain layer inside the transcript's presentation wrapper.
        chatBox: ['form[data-composer]'],
        free: { within: '[data-testid="chat-transcript-scroller"] > [role="presentation"] > div' },
      },
    ],
    dark: ['html.dark'],
    followsSystem: [],
  },
};

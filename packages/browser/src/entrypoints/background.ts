import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { Events, FLUSH_ALARM } from '../background/events';
import { Lines } from '../background/lines';
import { forgetTab, openLink, prepareTab, tellTab } from '../background/lineTabs';
import {
  mayWatchListener,
  restartAfterLoad,
  siteOfSender,
  sitesTurnedOff,
  sitesTurnedOn,
  syncWatchers,
  watchAgain,
} from '../background/registration';
import { AdSource, within } from '../background/serving';
import { SiteRecipes, storedSiteRecipes } from '../background/siteRecipes';
import { isAnswerStateMessage, isMessageOfType } from '../content/messages';
import { lineReportOf } from '../line/messages';
import { onCodingPage } from '../lib/chatTabs';
import { API_BASE_URL } from '../lib/config';
import type { EventHints } from '@awaitful/shared';
import { getJson } from '@awaitful/shared/client';
import { debugLog } from '../lib/debug';
import { linesPaused } from '../lib/pause';
import { hintsAllowed, readHints, shareHints } from '../lib/hints';
import { deviceToken, ensureDeviceId, forgetRefusedToken } from '../lib/device';
import { LINE_STATUS, rememberedStatus, type LineStatus, type RememberedStatus } from '../lib/lineStatus';
import { askWatcher } from '../lib/siteStatus';
import { SITES, sitesForPatterns } from '../sites';

/**
 * The background keeps the watcher registered for exactly the AI chat sites you turned on, opens the
 * welcome page on a fresh install, and runs the sponsored line: which tab has it, what it shows, and
 * the events it earns (background/lines.ts). It makes the line's requests; the popup and the welcome
 * page make their own account and link requests, and the scripts on the chat sites make none. Linking
 * runs in the welcome page rather than here, because a background can be stopped after half a minute
 * of quiet, and a link waits on a person.
 */
export default defineBackground(() => {
  // What every part reads at once, loaded before anything acts on it and kept current after.
  const held: {
    token?: string | undefined;
    deviceId?: string | undefined;
    debug: boolean;
    paused: boolean;
    /** The opt-in hints as this browser says them, read once: nothing of them leaves unless allowed. */
    hints?: EventHints | undefined;
    hintsAllowed: boolean;
  } = { debug: false, paused: false, hintsAllowed: false };
  // A change heard while the first read is out is newer than what that read returns.
  let tokenChanged = false;
  let pauseChanged = false;
  const serving = new AdSource();
  // What the extension goes by on each AI chat site: its built-in selectors, Awaitful's corrections of
  // them, and whether Awaitful has each site on. Asked of the server with nothing on the request, only
  // once linked and while lines are not paused; a change takes a line down on a site now paused, and
  // tells that site's watchers to ask again for their markers.
  const recipes = new SiteRecipes(
    {
      mayAsk: () => API_BASE_URL !== '' && held.token !== undefined && !held.paused,
      request: () => within(getJson<unknown>(`${API_BASE_URL}/v1/site-recipes`)),
      load: () => storedSiteRecipes.getValue(),
      save: value => storedSiteRecipes.setValue(value),
      now: () => Date.now(),
    },
    change => {
      void lines.recipesChanged();
      void watchAgain(SITES.filter(adapter => change.markers.includes(adapter.site))).catch(() => {});
    },
  );
  // What Diagnostics showed when the browser last stopped this background, and what it shows now, as kept.
  let before: RememberedStatus | null = null;
  let kept: string | undefined;
  // Settles either way: a storage read that failed leaves this worker without a link or an id, so it
  // shows and sends nothing, but it still answers the popup.
  const ready = Promise.all([
    deviceToken.getValue(),
    ensureDeviceId(),
    debugLog.getValue(),
    rememberedStatus.getValue(),
    linesPaused.getValue(),
    recipes.ready,
  ]).then(
    ([token, id, debug, remembered, paused]) => {
      if (!tokenChanged) held.token = token ?? undefined;
      held.deviceId = id;
      held.debug = debug;
      if (!pauseChanged) held.paused = paused;
      before = remembered;
      if (remembered) serving.recall(remembered.killed, remembered.killReason);
    },
    () => {},
  );
  const log = (...parts: unknown[]) => {
    if (held.debug) console.info('[awaitful]', ...parts);
  };
  // Whether the person allows the opt-in hints now (their switch, and in Firefox its consent too); and
  // the hints themselves, read once, since this browser's kind, system and language hold still. Not
  // allowed, no event still waiting to be sent keeps any.
  const refreshHints = async () => {
    try {
      const [allowed, hints] = await Promise.all([hintsAllowed(), held.hints ?? readHints()]);
      held.hints = hints;
      held.hintsAllowed = allowed;
    } catch {
      held.hintsAllowed = false;
    }
    if (!held.hintsAllowed) await events.forgetHints().catch(() => {});
  };

  const events = new Events(
    () => held.deviceId,
    () => held.token,
  );
  void refreshHints();
  const lines = new Lines(
    {
      token: () => held.token,
      forgetToken: forgetRefusedToken,
      serving,
      record: event => events.add(event),
      siteOn: adapter => browser.permissions.contains({ origins: [...adapter.matches] }),
      onCodingPage,
      recipes,
      prepareTab,
      tellTab,
      askWatcher,
      openLink,
      debug: () => held.debug,
      paused: () => held.paused,
      hints: () => (held.hintsAllowed ? held.hints : undefined),
      log,
      newId: () => crypto.randomUUID(),
      recall: () => before?.tabs ?? [],
      // Written only when it changed: after most steps nothing Diagnostics shows has.
      remember: tabs => {
        const status: RememberedStatus = { tabs, killed: serving.isKilled, killReason: serving.killReason };
        const json = JSON.stringify(status);
        if (json === kept) return;
        kept = json;
        void rememberedStatus.setValue(status).catch(() => {});
      },
    },
    ready,
  );

  deviceToken.watch(token => {
    tokenChanged = true;
    held.token = token ?? undefined;
    // Linked again, to any account, or not at all: what was queued, fetched or shown under the old link
    // was not the new one's. Events left unsent are given up rather than credited to someone else.
    events.clear();
    serving.forgetSlate();
    void lines.linkChanged();
  });
  debugLog.watch(on => {
    held.debug = on ?? false;
  });
  shareHints.watch(() => void refreshHints());
  linesPaused.watch(on => {
    pauseChanged = true;
    held.paused = on ?? false;
    void lines.pausedChanged();
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') void browser.tabs.create({ url: browser.runtime.getURL('/welcome.html') });
    void syncWatchers();
  });
  browser.runtime.onStartup.addListener(() => void syncWatchers());

  // A site is turned on or off by granting or removing its permission, from the popup or from the
  // browser's own settings. The popup may close while the browser asks (Firefox closes it), so what
  // follows a change happens here.
  browser.permissions.onAdded.addListener(({ origins }) => {
    void sitesTurnedOn(sitesForPatterns(origins));
    // Firefox's consent for the opt-in hints is a permission too.
    void refreshHints();
  });
  browser.permissions.onRemoved.addListener(({ origins }) => {
    void refreshHints();
    const sites = sitesForPatterns(origins);
    void sitesTurnedOff(sites);
    void lines.sitesOff(sites.map(adapter => adapter.site));
  });
  // Each watcher checks with this worker that its site is still on, so a stop it missed still lands,
  // and is given the markers to look for there: it holds none of its own.
  browser.runtime.onMessage.addListener(
    mayWatchListener(async adapter => {
      await ready;
      // Markers that never match never start a line, so a watcher asking is how a fix to them arrives.
      void recipes.refreshIfStale();
      return recipes.site(adapter.site).answering;
    }),
  );

  // What the chat tabs say: a watcher that started or stopped seeing an answer, and the line's own
  // reports. Only from this extension's scripts, in a tab's top frame, on a chat site; the tab and the
  // site are the browser's word, never the message's.
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (status: LineStatus) => void) => {
    if (isMessageOfType(message, LINE_STATUS)) {
      void lines.started.then(() =>
        sendResponse({
          tabs: lines.status(),
          killed: serving.isKilled,
          killReason: serving.killReason,
          pendingEvents: events.pending,
          lastSend: events.lastSend,
          siteSettings: recipes.status(),
        }),
      );
      return true;
    }
    const tabId = sender.tab?.id;
    if (sender.id !== browser.runtime.id || tabId === undefined || sender.frameId !== 0) return false;
    const adapter = siteOfSender(sender);
    if (!adapter) return false;
    if (isAnswerStateMessage(message)) {
      void lines.answerState(tabId, adapter, { answering: message.answering, visible: message.visible });
    } else {
      const report = lineReportOf(message);
      if (report) void lines.report(tabId, adapter, report);
    }
    return false;
  });
  browser.tabs.onRemoved.addListener(tabId => {
    void lines.tabGone(tabId);
    void forgetTab(tabId).catch(() => {});
  });
  // A tab began another page, or moved within its page: Chrome says "loading" for both, and Firefox
  // gives an address for a move. Only whether an address came is read, never the address itself.
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === 'loading' || 'url' in change) lines.tabNavigated(tabId);
  });

  // Events an earlier run of this worker could not send go out now, and on the alarm while any wait.
  browser.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === FLUSH_ALARM) void ready.then(() => events.send());
  });
  void ready.then(() => events.send());

  // Each time this worker starts: if the extension itself was just updated, reloaded or turned back on,
  // put the watcher back into the tabs it left. Once per load, however often the worker wakes.
  void restartAfterLoad();
});

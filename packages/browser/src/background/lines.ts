import type { AdEvent, AdEventType, Creative, EventHints, SiteId, SiteLayout } from '@awaitful/shared';
import { makeAdEvent, SurfaceSession } from '@awaitful/shared/client';
import type { AnswerState } from '../content/watch';
import { CLIENT_PLATFORM } from '../lib/config';
import {
  LINE_HIDE,
  LINE_SHOW,
  type LineHeld,
  type LineHideMessage,
  type LineLayout,
  type LineReport,
  type LineShowMessage,
} from '../line/messages';
import { SITES, type SiteAdapter } from '../sites';
import { AWAITFUL_MARK, AWAITFUL_NAME } from './awaitfulMark';
import { LINE_CSS } from './lineStyles';
import { PLACEMENT, type AdSource, type ServingReason } from './serving';
import type { EffectiveSite, SiteRecipes } from './siteRecipes';

/** After an answer ends in view, its line stays this long, in case the site was only between two steps. */
export const GRACE_MS = 1_500;
/** While a line is up in view, whether Awaitful has stopped lines is asked this often. */
export const KILLSWITCH_EVERY_MS = 30_000;
/**
 * After a tab says it began another page or moved within its page, how long to wait before asking its
 * watcher what it sees: long enough for a page that changed its address in place to settle, or for a
 * reloaded one to start its watcher.
 */
export const RECHECK_MS = 1_000;

/** Why a tab that is answering has no line. */
export type NoLine =
  | ServingReason
  /** No account linked: nothing shows or earns until this browser is linked. */
  | 'not-linked'
  /** The person paused sponsored lines in this browser, from the popup. */
  | 'paused'
  /** The site was turned off. */
  | 'site-off'
  /** A coding agent's page on the site, which is not its chat (sites/index.ts `excludes`). */
  | 'coding-page'
  /** Another tab, in view, has the line: one at a time. */
  | 'another-tab'
  /** The page would not take the line: it was closing, or showing something else. */
  | 'page-refused'
  /** Awaitful has paused sponsored lines on this site, for everyone (siteRecipes.ts). */
  | 'site-paused';

/** What a chat tab is doing, for Diagnostics. */
export interface TabLine {
  tabId: number;
  site: SiteId;
  state: 'idle' | 'answering' | 'showing' | 'held';
  /** Why there is no line, or why it is down; for a tab not answering now, why it had none last time. */
  reason?: NoLine | LineHeld | undefined;
}

/** What the background needs from the browser, the server and storage, so tests can give it stand-ins. */
export interface LinesDeps {
  /** The device token held now. */
  token(): string | undefined;
  forgetToken(token: string): Promise<void>;
  serving: Pick<AdSource, 'next' | 'pollKillswitch' | 'isKilled' | 'killswitchStaleIn'>;
  /** Queue an event to send. */
  record(event: AdEvent): void;
  siteOn(adapter: SiteAdapter): Promise<boolean>;
  onCodingPage(tabId: number, adapter: SiteAdapter): Promise<boolean>;
  /** What the extension goes by on each site now, and asking Awaitful again once that is old (siteRecipes.ts). */
  recipes: Pick<SiteRecipes, 'site' | 'refreshIfStale'>;
  /** Make a tab ready for a line with this site's layouts: its script, and its styles (lineTabs.ts). */
  prepareTab(tabId: number, slot: EffectiveSite): Promise<void>;
  tellTab(tabId: number, message: LineShowMessage | LineHideMessage): Promise<void>;
  askWatcher(tabId: number): Promise<AnswerState | null | 'late'>;
  openLink(url: string, openerTabId: number): Promise<void>;
  /** Whether the debug log is on. */
  debug(): boolean;
  /** Whether the person paused sponsored lines in this browser. */
  paused(): boolean;
  /** The opt-in hints, while the person allows them ("help match ads"); nothing otherwise. */
  hints(): EventHints | undefined;
  log(...parts: unknown[]): void;
  newId(): string;
  /** What Diagnostics showed of the chat tabs when this background last stopped, if the browser has not closed since. */
  recall(): readonly TabLine[];
  /** Keep what Diagnostics shows of the chat tabs now, for after the browser next stops this background. */
  remember(tabs: TabLine[]): void;
}

interface TabRecord {
  adapter: SiteAdapter;
  /** What its watcher said last. */
  answering: boolean;
  visible: boolean;
  /**
   * Why it has no line, or why the line it had never went up: kept until its next answer, so
   * Diagnostics can still say why afterwards.
   */
  noLine?: NoLine | LineHeld | undefined;
  /** What its line said last: up, or why it is down. */
  line?: 'shown' | LineHeld | undefined;
  /**
   * After its page changed, no watcher answered there: it is kept only while it holds the line, which
   * waits for its watcher's word, and forgotten once that line ends.
   */
  unwatched?: boolean | undefined;
}

interface Impression {
  id: string;
  tabId: number;
  adapter: SiteAdapter;
  /**
   * Where it goes on its site, as the extension went by it when the line went up: the same set for the
   * whole impression, so its styles and every show of it always agree.
   */
  slot: EffectiveSite;
  creative: Creative;
  slateId: string;
  /** The device token it was served under: its events go out under that link, or not at all. */
  token: string;
  /** Whether the line was up while its tab answered in view, which every later view and click needs. */
  rendered: boolean;
  /** Whether its one click has been counted. */
  clicked: boolean;
  /** Its tab began another page, or moved within its page: the line is drawn again once it answers there. */
  redraw: boolean;
  endTimer?: ReturnType<typeof setTimeout> | undefined;
}

/**
 * The sponsored line, from the background: which tab has it, what it shows, and what it earns.
 *
 * One line at a time, in the first tab that starts answering in view; a tab in view keeps it until
 * its answer ends, and one out of view gives it up to a tab answering in view. Each line is one
 * impression with one creative, start to finish (the editor's rule: never two advertisers in one
 * view), and belongs to the link and the site it went up under. Billing follows the shared
 * SurfaceSession, as the editor's chat line does: nothing counts until the line itself says it is up
 * while its tab answers in view, its time counts only while its tab is answering in view, and one
 * click counts, on a line that was seen. Every event is built here, from the background's own record
 * of the tab, never from what a page said beyond a closed report (src/line/messages.ts).
 *
 * Every change runs one after another, so none interleaves with another across a wait.
 */
export class Lines {
  private readonly tabs = new Map<number, TabRecord>();
  /**
   * Tabs an earlier run of this background heard from, as Diagnostics last showed them, each kept until
   * it is heard from again, closes or goes elsewhere: what is left of each is why its last answer had no
   * line. The browser stops an idle background, and what it knew would otherwise go with it.
   */
  private readonly recalled = new Map<number, TabLine>();
  private active: Impression | undefined;
  private readonly session: SurfaceSession;
  private chain: Promise<void>;
  private killTimer: ReturnType<typeof setTimeout> | undefined;
  /** Done once nothing is left to load: from then on, status() says everything it knows. */
  readonly started: Promise<void>;

  constructor(
    private readonly deps: LinesDeps,
    /** Done once the token and the device id are loaded: nothing runs before. */
    ready: Promise<void> = Promise.resolve(),
  ) {
    this.started = ready
      .catch(() => {})
      .then(() => this.recall())
      .catch(err => this.deps.log('nothing recalled', err));
    this.chain = this.started;
    this.session = new SurfaceSession((type, visibleMs) => this.emit(type, visibleMs));
  }

  /** A tab's watcher said what it sees. Recorded at once, so every step after it acts on the latest word. */
  answerState(tabId: number, adapter: SiteAdapter, state: AnswerState): Promise<void> {
    const record = this.recordOf(tabId, adapter);
    record.answering = state.answering;
    record.visible = state.visible;
    return this.serially(() => this.decide(tabId));
  }

  /** A tab's line reported what happened to it. */
  report(tabId: number, adapter: SiteAdapter, report: LineReport): Promise<void> {
    return this.serially(() => this.onReport(tabId, adapter, report));
  }

  /** A tab closed: its line and its watcher went with it. */
  tabGone(tabId: number): Promise<void> {
    return this.serially(() => {
      if (this.active?.tabId === tabId) this.end(this.active);
      this.tabs.delete(tabId);
      this.recalled.delete(tabId);
    });
  }

  /**
   * A tab began loading another page, or moved within its page: Chrome says "loading" for both, and
   * Firefox gives an address change for a move. The extension never reads the address to tell which.
   * Its line, if it has one, is drawn again once the tab answers (a reload took it with the old page),
   * and in a moment its watcher is asked what it sees (recheck).
   */
  tabNavigated(tabId: number): void {
    if (!this.tabs.has(tabId)) {
      // What an earlier run heard there was about the page it left. A step, so it comes after the
      // recall even when this is what woke the background.
      void this.serially(() => void this.recalled.delete(tabId));
      return;
    }
    if (this.active?.tabId === tabId) this.active.redraw = true;
    setTimeout(() => void this.serially(() => this.recheck(tabId)), RECHECK_MS);
  }

  /**
   * The link changed, or ended: whatever is up comes down, and every tab answering in view is offered a
   * line again, so linking in the middle of an answer need not wait for the next one.
   */
  linkChanged(): Promise<void> {
    return this.serially(() => {
      if (this.active) this.end(this.active);
      this.recalled.clear();
      for (const [tabId, record] of this.tabs) {
        record.noLine = undefined;
        if (record.answering && record.visible) void this.serially(() => this.decide(tabId));
      }
    });
  }

  /**
   * Lines were paused in this browser, or resumed: whatever is up comes down, and every tab answering
   * in view is offered a line again, which a pause turns down until it is lifted.
   */
  pausedChanged(): Promise<void> {
    return this.serially(() => {
      if (this.active) this.end(this.active);
      for (const [tabId, record] of this.tabs) {
        record.noLine = undefined;
        if (record.answering && record.visible) void this.serially(() => this.decide(tabId));
      }
      // Nothing keeps a paused background awake, and a watcher says only what changes: a tab an earlier
      // run heard from may still be answering in view. Resumed, each is asked what it sees.
      if (this.deps.paused()) return;
      for (const tabId of this.recalled.keys()) void this.serially(() => this.askAgain(tabId));
    });
  }

  /**
   * Awaitful's settings for the sites changed. A line up on a site it has now paused comes down, and
   * each tab answering in view that was held back on a site it now has on again is offered a line, as
   * is each tab an earlier run left held back there, once asked what it sees.
   */
  recipesChanged(): Promise<void> {
    return this.serially(() => {
      const active = this.active;
      if (active && !this.deps.recipes.site(active.adapter.site).enabled) {
        const record = this.tabs.get(active.tabId);
        this.end(active);
        if (record) record.noLine = 'site-paused';
      }
      const onAgain = (site: SiteId) => this.deps.recipes.site(site).enabled;
      for (const [tabId, record] of this.tabs) {
        if (record.noLine !== 'site-paused' || !onAgain(record.adapter.site)) continue;
        record.noLine = undefined;
        if (record.answering && record.visible) void this.serially(() => this.decide(tabId));
      }
      for (const [tabId, tab] of this.recalled) {
        if (tab.reason === 'site-paused' && onAgain(tab.site)) void this.serially(() => this.askAgain(tabId));
      }
    });
  }

  /** A tab an earlier run of this background heard from, asked what it sees now, and acted on as if its watcher had said so. */
  private async askAgain(tabId: number): Promise<void> {
    const site = this.recalled.get(tabId)?.site;
    const adapter = SITES.find(candidate => candidate.site === site);
    if (!adapter || this.tabs.has(tabId)) return;
    const said = await this.deps.askWatcher(tabId);
    // Gone, too busy to answer, or heard from meanwhile (and acted on then).
    if (said === null || said === 'late' || !this.recalled.has(tabId)) return;
    const record = this.recordOf(tabId, adapter);
    record.answering = said.answering;
    record.visible = said.visible;
    record.noLine = undefined;
    await this.decide(tabId);
  }

  /** Sites were turned off: their tabs are forgotten, and their line comes down for a tab on a site still on. */
  sitesOff(sites: readonly SiteId[]): Promise<void> {
    return this.serially(() => {
      for (const [tabId, record] of this.tabs) if (sites.includes(record.adapter.site)) this.tabs.delete(tabId);
      for (const [tabId, tab] of this.recalled) if (sites.includes(tab.site)) this.recalled.delete(tabId);
      if (this.active && sites.includes(this.active.adapter.site)) this.end(this.active);
    });
  }

  /** Each chat tab heard from, and what it is doing; and those an earlier run heard from, as it left them. */
  status(): TabLine[] {
    const heard = [...this.tabs].map(([tabId, record]): TabLine => {
      const site = record.adapter.site;
      if (this.active?.tabId === tabId) {
        if (record.line === 'shown') return { tabId, site, state: 'showing' };
        if (record.line) return { tabId, site, state: 'held', reason: record.line };
        return { tabId, site, state: 'answering' };
      }
      return { tabId, site, state: record.answering ? 'answering' : 'idle', reason: record.noLine };
    });
    return [...heard, ...this.recalled.values()];
  }

  /** Each change runs after the last, and what Diagnostics would show after this run is kept after each. */
  private serially(step: () => Promise<void> | void): Promise<void> {
    this.chain = this.chain
      .then(step)
      .catch(err => this.deps.log('a step failed', err))
      .then(() => this.deps.remember(this.afterward()));
    return this.chain;
  }

  /**
   * What Diagnostics should show of each tab should this run stop now: the line as end() would leave
   * it. One that went up leaves no reason, one that never did leaves why it stayed down, and a tab kept
   * only for its line, whose page went elsewhere, leaves nothing.
   */
  private afterward(): TabLine[] {
    const active = this.active;
    return this.status().flatMap((tab): TabLine[] => {
      if (active?.tabId !== tab.tabId) return [tab];
      if (this.tabs.get(tab.tabId)?.unwatched) return [];
      return [active.rendered ? { tabId: tab.tabId, site: tab.site, state: 'idle' } : tab];
    });
  }

  /**
   * What an earlier run of this background left for Diagnostics: none of it is acted on. Whatever each
   * tab was doing then has ended or will be heard again, so what is kept is why its last answer had no
   * line, if anything.
   */
  private recall(): void {
    const recalled: unknown = this.deps.recall();
    if (!Array.isArray(recalled)) return;
    for (const tab of recalled as TabLine[]) {
      if (typeof tab?.tabId !== 'number' || !SITES.some(adapter => adapter.site === tab.site)) continue;
      const reason = tab.state === 'showing' ? undefined : tab.reason;
      const heard = this.tabs.get(tab.tabId);
      // Heard from already, as the word that woke this run: it keeps why its last answer had no line.
      if (heard) {
        if (heard.adapter.site === tab.site) heard.noLine ??= reason;
        continue;
      }
      this.recalled.set(tab.tabId, { tabId: tab.tabId, site: tab.site, state: 'idle', reason });
    }
  }

  /**
   * The record of a tab heard from now, by its watcher or its line. One an earlier run heard from on
   * the same site keeps why its last answer had no line, as it would have in that run, until its next.
   */
  private recordOf(tabId: number, adapter: SiteAdapter): TabRecord {
    const recalled = this.recalled.get(tabId);
    this.recalled.delete(tabId);
    const known = this.tabs.get(tabId);
    if (known && known.adapter.site === adapter.site) {
      known.unwatched = undefined;
      return known;
    }
    const record: TabRecord = { adapter, answering: false, visible: false };
    if (recalled?.site === adapter.site) record.noLine = recalled.reason;
    this.tabs.set(tabId, record);
    return record;
  }

  /** What a tab should have now, from its latest word. */
  private async decide(tabId: number): Promise<void> {
    const record = this.tabs.get(tabId);
    if (!record) return;
    this.endIfMoved(tabId, record);
    const active = this.active;
    if (active?.tabId === tabId) {
      if (record.answering) {
        this.keep(active);
        await this.redrawIfGone(active, record);
        this.renderIfUp(active, record);
      } else if (record.visible) {
        this.endSoon(active);
      } else if (this.anyWaiting()) {
        // Out of view the answer may still be going, and the line holds itself until the tab is back,
        // unless a tab answering in view is waiting its turn: then it gives the line up to that one.
        this.end(active);
      }
      // Back in view, or still in view: Awaitful is asked again once what it last said is old.
      if (this.active === active) this.watchKillswitch();
      return;
    }
    if (!record.answering) {
      // Done, in view, with no line of this background's: a line an earlier run of it left comes down.
      if (record.visible) this.tell(tabId, { type: LINE_HIDE });
      return;
    }
    if (active) {
      if (this.tabs.get(active.tabId)?.visible) {
        record.noLine = 'another-tab';
        return;
      }
      this.end(active);
    }
    await this.start(tabId, record);
  }

  /**
   * What a tab that began another page or moved within its page is now. No watcher there: its page
   * went elsewhere, or a new one has yet to start its watcher, so for now it is neither answering nor
   * in view, and a line it has waits for its watcher's word, giving way to any tab answering in view.
   * A watcher on one of the site's coding pages: the line comes down. Otherwise its word is recorded and
   * acted on, which draws its line again where a reload took it.
   */
  private async recheck(tabId: number): Promise<void> {
    const record = this.tabs.get(tabId);
    if (!record) return;
    this.endIfMoved(tabId, record);
    const said = await this.deps.askWatcher(tabId);
    // Too busy to answer: it says what it sees when it next changes.
    if (said === 'late') return;
    const active = this.active?.tabId === tabId ? this.active : undefined;
    if (said === null) {
      if (!active) {
        this.tabs.delete(tabId);
        return;
      }
      record.answering = false;
      record.visible = false;
      record.line = 'out-of-view';
      record.unwatched = true;
      return;
    }
    record.answering = said.answering;
    record.visible = said.visible;
    record.unwatched = undefined;
    if (active && (await this.deps.onCodingPage(tabId, record.adapter))) {
      this.end(active);
      record.noLine = 'coding-page';
      return;
    }
    await this.decide(tabId);
  }

  /**
   * A line belongs to the site it went up on: its events name that site and its AI. A tab that has
   * since moved to another chat site gives it up, rather than carry it there under the old names.
   */
  private endIfMoved(tabId: number, record: TabRecord): void {
    const active = this.active;
    if (active?.tabId === tabId && active.adapter.site !== record.adapter.site) this.end(active);
  }

  /** The line again, where its tab began another page or moved within it: nothing changes where the page kept it. */
  private async redrawIfGone(impression: Impression, record: TabRecord): Promise<void> {
    if (!impression.redraw) return;
    impression.redraw = false;
    try {
      await this.deps.prepareTab(impression.tabId, impression.slot);
      await this.deps.tellTab(impression.tabId, this.showOf(impression));
    } catch {
      this.end(impression);
      record.noLine = 'page-refused';
    }
  }

  /** The line counts from when it is up and its tab answers in view, whichever of the two comes second. */
  private renderIfUp(impression: Impression, record: TabRecord): void {
    if (impression.rendered || record.line !== 'shown' || !record.answering || !record.visible) return;
    impression.rendered = true;
    this.session.rendered(beaconOf(impression));
  }

  private async start(tabId: number, record: TabRecord): Promise<void> {
    const { adapter } = record;
    const token = this.deps.token();
    if (!token) return this.noLine(record, 'not-linked');
    if (this.deps.paused()) return this.noLine(record, 'paused');
    if (!(await this.deps.siteOn(adapter))) return this.noLine(record, 'site-off');
    if (await this.deps.onCodingPage(tabId, adapter)) return this.noLine(record, 'coding-page');
    // Paused while the browser was asked: no slate is asked for.
    if (this.deps.paused()) return this.noLine(record, 'paused');
    // Paused on this site by Awaitful: no slate is asked for either. What says so may be old, so it is
    // asked again, and a site back on is offered to this tab then (recipesChanged).
    if (!this.deps.recipes.site(adapter.site).enabled) {
      void this.deps.recipes.refreshIfStale();
      return this.noLine(record, 'site-paused');
    }
    // Awaitful's site settings are asked again alongside the slate when they are old, and the line waits
    // for the slate alone: a cached slate puts it up at once, however long the settings take. A site
    // paused by an answer that lands first is caught below; one that lands later takes the line down
    // (recipesChanged), and billing on a site switched off stops at the server either way. Layouts that
    // land later go by from the next line, as each line keeps the set it went up with.
    void this.deps.recipes.refreshIfStale();
    const serving = await this.deps.serving.next(token);
    if (serving.kind === 'none') {
      if (serving.reason === 'revoked') await this.deps.forgetToken(token);
      return this.noLine(record, serving.reason);
    }
    // While the server was asked the link may have changed (this line was for the old one), the answer
    // ended, the tab gone, or another taken the line.
    if (this.deps.token() !== token || !record.answering || this.tabs.get(tabId) !== record || this.active) return;
    // Or lines were paused meanwhile, here or by Awaitful on this site: the page is left untouched.
    if (this.deps.paused()) return this.noLine(record, 'paused');
    const slot = this.deps.recipes.site(adapter.site);
    if (!slot.enabled) return this.noLine(record, 'site-paused');
    try {
      await this.deps.prepareTab(tabId, slot);
    } catch {
      return this.noLine(record, 'page-refused');
    }

    const { creative, slateId } = serving;
    const impression: Impression = {
      id: this.deps.newId(),
      tabId,
      adapter,
      slot,
      creative,
      slateId,
      token,
      rendered: false,
      clicked: false,
      redraw: false,
    };
    this.active = impression;
    record.noLine = undefined;
    record.line = undefined;
    this.session.begin({ adId: creative.adId, slateId, ...(creative.url ? { url: creative.url } : {}) });
    this.watchKillswitch();
    const show = this.showOf(impression);
    this.deps.log('show', adapter.site, show.kind, creative.adId);
    try {
      await this.deps.tellTab(tabId, show);
    } catch {
      this.end(impression);
      record.noLine = 'page-refused';
    }
  }

  /** What a tab is told to show for an impression: every time the same, so telling it again changes nothing. */
  private showOf(impression: Impression): LineShowMessage {
    const { creative, slot } = impression;
    // The house message is Awaitful's own: with no icon or name of its own, it shows Awaitful's.
    const house = creative.unpaid === true;
    return {
      type: LINE_SHOW,
      impression: impression.id,
      line: creative.line,
      kind: house ? 'house' : 'sponsored',
      icon: creative.brand?.iconUrl ?? (house ? AWAITFUL_MARK : undefined),
      brand: creative.brand?.name ?? (house ? AWAITFUL_NAME : undefined),
      link: creative.url !== undefined,
      debug: this.deps.debug(),
      css: LINE_CSS,
      layoutKey: slot.layoutKey,
      layouts: slot.layouts.map(lineLayoutOf),
      dark: [...slot.dark],
      followsSystem: [...slot.followsSystem],
    };
  }

  private noLine(record: TabRecord, reason: NoLine): void {
    record.noLine = reason;
    this.deps.log('no line', record.adapter.site, reason);
  }

  private async onReport(tabId: number, adapter: SiteAdapter, report: LineReport): Promise<void> {
    const active = this.active;
    if (active?.tabId !== tabId || active.id !== report.impression || active.adapter.site !== adapter.site) {
      // A line this background does not know: one an earlier run of it put up, one already ended, or one
      // reporting from a site other than the one it went up on. It comes down; and if its tab is unknown
      // too, this background started since, so it asks the tab's watcher what it sees, and the tab can
      // have a line of its own.
      this.tell(tabId, { type: LINE_HIDE, impression: report.impression });
      if (this.tabs.has(tabId)) return;
      const state = await this.deps.askWatcher(tabId);
      if (state === null || state === 'late') return;
      const record = this.recordOf(tabId, adapter);
      record.answering = state.answering;
      record.visible = state.visible;
      await this.decide(tabId);
      return;
    }

    const record = this.tabs.get(tabId);
    const answeringInView = record?.answering === true && record.visible;
    switch (report.kind) {
      case 'shown':
        if (!record) return;
        record.line = 'shown';
        this.renderIfUp(active, record);
        return;
      case 'held':
        if (record) record.line = report.reason;
        return;
      case 'seen':
        if (!record || !answeringInView) return;
        // A line that said it was up while its tab was between two steps of an answer counts from now.
        if (!active.rendered) {
          this.renderIfUp(active, record);
          return;
        }
        this.session.visible({ ...beaconOf(active), visibleMs: report.visibleMs });
        return;
      case 'clicked': {
        if (!active.rendered) return;
        // One click counts per line; a later one only opens the link again.
        if (active.clicked) {
          if (active.creative.url) await this.deps.openLink(active.creative.url, tabId);
          return;
        }
        const url = this.session.click(beaconOf(active));
        if (!url) return;
        active.clicked = true;
        await this.deps.openLink(url, tabId);
        return;
      }
    }
  }

  /**
   * Every event, built here and only while a line is up, Awaitful has not stopped lines, there or on its
   * site, and the link is the one the line was served under: what it earned under one account never
   * goes out under another. A site paused while its line is up says nothing more while the line comes down.
   */
  private emit(type: AdEventType, visibleMs?: number): void {
    const active = this.active;
    if (!active || this.deps.serving.isKilled || this.deps.token() !== active.token) return;
    if (!this.deps.recipes.site(active.adapter.site).enabled) return;
    this.deps.record(
      makeAdEvent({
        type,
        adId: active.creative.adId,
        slateId: active.slateId,
        placement: PLACEMENT,
        platform: CLIENT_PLATFORM,
        visibleMs,
        agent: active.adapter.agent,
        site: active.adapter.site,
        hints: this.deps.hints(),
      }),
    );
  }

  private keep(impression: Impression): void {
    if (impression.endTimer !== undefined) clearTimeout(impression.endTimer);
    impression.endTimer = undefined;
  }

  private endSoon(impression: Impression): void {
    impression.endTimer ??= setTimeout(() => {
      void this.serially(() => {
        impression.endTimer = undefined;
        if (this.tabs.get(impression.tabId)?.answering !== true) this.end(impression);
      });
    }, GRACE_MS);
  }

  /** The line comes down, and its impression ends. A tab answering in view, waiting its turn, can have it next. */
  private end(impression: Impression): void {
    if (this.active !== impression) return;
    this.keep(impression);
    this.active = undefined;
    this.session.end();
    const record = this.tabs.get(impression.tabId);
    if (record?.unwatched) {
      // Kept only for the line it held, which waited for a watcher that never answered: its page went elsewhere.
      this.tabs.delete(impression.tabId);
    } else if (record) {
      // A line that never went up keeps why it stayed down, for Diagnostics once the answer is over.
      if (!impression.rendered && record.line !== undefined && record.line !== 'shown') record.noLine = record.line;
      record.line = undefined;
    }
    this.tell(impression.tabId, { type: LINE_HIDE, impression: impression.id });
    this.deps.log('hide', impression.adapter.site);
    if (this.killTimer !== undefined) clearTimeout(this.killTimer);
    this.killTimer = undefined;
    // Each tab waiting its turn is offered it, in order: the first that can take it does, and the
    // rest wait again; one that cannot (it moved to a coding page, say) holds up none after it.
    for (const [tabId, waiting] of this.tabs) {
      if (isWaiting(waiting)) void this.serially(() => this.decide(tabId));
    }
  }

  /** Whether any tab answering in view is waiting for the line to be free. */
  private anyWaiting(): boolean {
    for (const record of this.tabs.values()) if (isWaiting(record)) return true;
    return false;
  }

  /**
   * While a line is up in view, Awaitful is asked after the killswitch as soon as what it last said is
   * half a minute old, and every half minute after; the line comes down the moment it says lines are
   * stopped. Its site settings are asked again then too, once they are five minutes old, and a site it
   * has paused takes the line down (recipesChanged). Nothing is asked while the line's tab is out of
   * view: back in view, it asks at once if what it heard is old.
   */
  private watchKillswitch(delay = this.deps.serving.killswitchStaleIn()): void {
    if (this.killTimer !== undefined) clearTimeout(this.killTimer);
    this.killTimer = undefined;
    const active = this.active;
    if (!active || !this.tabs.get(active.tabId)?.visible) return;
    this.killTimer = setTimeout(() => {
      this.killTimer = undefined;
      if (this.active !== active || !this.tabs.get(active.tabId)?.visible) return;
      void this.deps.recipes.refreshIfStale();
      void this.deps.serving
        .pollKillswitch()
        .then(killed => {
          if (!killed) {
            if (this.active === active) this.watchKillswitch(KILLSWITCH_EVERY_MS);
            return;
          }
          return this.serially(() => {
            if (!this.active) return;
            const record = this.tabs.get(this.active.tabId);
            this.end(this.active);
            if (record) record.noLine = 'killed';
          });
        })
        .catch(() => {
          if (this.active === active) this.watchKillswitch(KILLSWITCH_EVERY_MS);
        });
    }, delay);
  }

  /** Not waited on: a tab that has gone, or has no line, simply does not answer. */
  private tell(tabId: number, message: LineShowMessage | LineHideMessage): void {
    void this.deps.tellTab(tabId, message).catch(() => {});
  }
}

/** A layout as the line uses it: where a room's strip goes is the inserted styles' alone (lineTabs.ts). */
function lineLayoutOf({ chatBox, room, free, seeThrough }: SiteLayout): LineLayout {
  return {
    chatBox: [...chatBox],
    ...(room ? { room: { target: room.target } } : {}),
    ...(free ? { free: { within: free.within, ...(free.except ? { except: [...free.except] } : {}) } } : {}),
    ...(seeThrough ? { seeThrough: [...seeThrough] } : {}),
  };
}

/** What the session knows a line by: its ad, its slate, and the tab that drew it. */
function beaconOf(impression: Impression) {
  return { adId: impression.creative.adId, slateId: impression.slateId, shimId: String(impression.tabId) };
}

/** A tab answering in view, waiting for the line another tab has. */
function isWaiting(record: TabRecord): boolean {
  return record.answering && record.visible && record.noLine === 'another-tab';
}

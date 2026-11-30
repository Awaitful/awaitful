import { useEffect, useRef, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { LINKS, type SiteId } from '@awaitful/shared';
import {
  AiChat02Icon,
  Alert02Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  ComputerIcon,
  Copy01Icon,
  InformationCircleIcon,
  Key01Icon,
  Tick02Icon,
  UserCircleIcon,
  ViewOffSlashIcon,
  WifiOff01Icon,
} from '@hugeicons/core-free-icons';
import { BrandMark } from '../../ui/BrandMark';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Spinner';
import { Switch } from '../../ui/Switch';
import { API_BASE_URL, siteUrl } from '../../lib/config';
import {
  describeBrowser,
  describeCheck,
  describeSend,
  describeSiteSettings,
  diagnosticsReport,
  extensionState,
  lineText,
  momentText,
  OFF_REASON_TEXT,
  serverHost,
  type LastCheck,
} from '../../lib/diagnostics';
import type { Account } from '../../lib/account';
import type { LineStatus } from '../../lib/lineStatus';
import { formatUsd } from '../../lib/money';
import { siteTabsText, tabStates, type SiteStatus } from '../../lib/siteStatus';
import { SITES, type SiteAdapter } from '../../sites';
import { ASKS_FOR_A_SITE, SiteSwitches } from '../../ui/SiteSwitches';
import { useSites } from '../../ui/useSites';
import { usePaused } from '../../ui/usePaused';
import { useDebugLog, useHints, useLineStatus } from './useLineStatus';
import { usePopupData, type PopupData } from './usePopupData';
import styles from './popup.module.css';

/** Help match ads while it is off: off by default, and in Firefox asked of Firefox before it is on. */
const HINTS_OFF = import.meta.env.FIREFOX ? 'Off. Firefox asks you first.' : 'Off unless you turn it on';

/**
 * Awaitful holding lines back, as the background last heard from the server: everywhere, for this
 * account, or on every site that is on here.
 */
type Held = 'killed' | 'gated' | 'sites-paused' | null;

/** The "Sponsored lines" row's state, in a few words: what the person set, then what Awaitful does. */
export function linesStatus(paused: boolean | null, held: Held): string {
  if (paused) return 'Paused in this browser';
  if (held === 'killed') return 'Paused by Awaitful for now';
  if (held === 'gated') return 'Not open to your account yet';
  if (held === 'sites-paused') return 'Paused by Awaitful on your sites for now';
  return 'On while the AI answers';
}

type View = 'home' | 'sites' | 'privacy' | 'diagnostics';
/** `none` until the first move: opening the popup, dozens of times a day, never animates. */
type Direction = 'none' | 'forward' | 'back';

const VERSION = browser.runtime.getManifest().version;

export function Popup() {
  const [view, setView] = useState<View>('home');
  const [direction, setDirection] = useState<Direction>('none');
  const { data, lastCheck, hasToken, retry, unlink } = usePopupData();
  // Read whatever the link state: a site stays on through an unlink, and its switch must stay in reach.
  // Reading them is local to the browser and sends nothing.
  const { sites, turnOn, turnOff } = useSites();
  const anySiteOn = sites?.some(status => status.on) ?? false;
  const [paused, setPaused] = usePaused();
  // What the background last heard from the server, so the home never says lines are on while Awaitful
  // holds them back: paused by Awaitful, not open to this account yet, or paused on every site that is on.
  const line = useLineStatus();
  const pausedByAwaitful = new Set<SiteId>(line?.siteSettings?.paused ?? []);
  const sitesOn = sites?.filter(status => status.on) ?? [];
  const everySitePaused = sitesOn.length > 0 && sitesOn.every(status => pausedByAwaitful.has(status.adapter.site));
  const held: Held = line?.killed
    ? 'killed'
    : line?.tabs.some(tab => tab.reason === 'gated')
      ? 'gated'
      : everySitePaused
        ? 'sites-paused'
        : null;
  const viewRef = useRef<HTMLDivElement>(null);
  /** The sub-view the person last opened, so going back puts them on the row they left from. */
  const cameFrom = useRef<View | null>(null);

  const go = (next: View) => {
    if (next !== 'home') cameFrom.current = next;
    setDirection(next === 'home' ? 'back' : 'forward');
    setView(next);
  };

  // A view change replaces what had focus, so move it somewhere meaningful: the new view's heading
  // going in, the row it was opened from coming back. Screen readers then say where you are.
  useEffect(() => {
    if (direction === 'none') return;
    const target =
      view === 'home'
        ? // The row can be gone (the last site turned off while unlinked): then the view's heading.
          (viewRef.current?.querySelector<HTMLElement>(`[data-view="${cameFrom.current}"]`) ??
          viewRef.current?.querySelector<HTMLElement>('section h1'))
        : viewRef.current?.querySelector<HTMLElement>('h1');
    target?.focus();
  }, [view, direction]);

  // So does new content in place: an unlink, or a retry that worked, removes the button that had
  // focus, and focus falls to the page. Put it on the new content's heading - only when it was lost,
  // and never on the first load.
  const shownPhase = useRef(data.phase);
  useEffect(() => {
    const before = shownPhase.current;
    shownPhase.current = data.phase;
    if (before === data.phase || before === 'loading' || data.phase === 'loading') return;
    if (document.activeElement && document.activeElement !== document.body) return;
    viewRef.current?.querySelector<HTMLElement>('section h1')?.focus();
  }, [data.phase]);

  return (
    <div className={styles.popup}>
      <Header data={data} />
      <div ref={viewRef} key={view} className={styles.view} data-direction={direction}>
        {view === 'home' && (
          <Home
            data={data}
            retry={retry}
            unlink={unlink}
            go={go}
            sitesDetail={hasToken === true || anySiteOn ? sitesSummary(sites) : null}
            noSiteOn={sites !== null && !anySiteOn}
            paused={paused}
            setPaused={setPaused}
            held={held}
          />
        )}
        {view === 'sites' && (
          <Sites
            sites={sites}
            canTurnOn={hasToken === true}
            turnOn={turnOn}
            turnOff={turnOff}
            pausedByAwaitful={pausedByAwaitful}
            back={() => go('home')}
          />
        )}
        {view === 'privacy' && <Privacy back={() => go('home')} />}
        {view === 'diagnostics' && (
          <Diagnostics
            data={data}
            hasToken={hasToken}
            sites={sites}
            paused={paused}
            line={line}
            lastCheck={lastCheck}
            back={() => go('home')}
          />
        )}
      </div>
    </div>
  );
}

function Header({ data }: { data: PopupData }) {
  const status = statusOf(data);
  return (
    <header className={styles.header}>
      <span className={styles.brand}>
        <BrandMark size={20} />
        Awaitful
      </span>
      {status && (
        <span className={styles.status} data-tone={status.tone}>
          <span className={styles.dot} aria-hidden />
          {status.label}
        </span>
      )}
    </header>
  );
}

function statusOf(data: PopupData): { label: string; tone: 'live' | 'quiet' | 'warn' } | null {
  switch (data.phase) {
    case 'linked':
      return { label: 'Linked', tone: 'live' };
    case 'not-linked':
      return { label: 'Not linked', tone: 'quiet' };
    case 'unreachable':
      return { label: 'Offline', tone: 'warn' };
    case 'server-error':
      return { label: 'Server issue', tone: 'warn' };
    case 'not-configured':
      return { label: 'Not set up', tone: 'warn' };
    case 'loading':
      return null;
  }
}

/** The "AI chat sites" row's summary: how many are on. */
function sitesSummary(sites: readonly SiteStatus[] | null): string {
  if (!sites) return '';
  const on = sites.filter(status => status.on).length;
  return on === 0 ? 'None on' : `${on} on`;
}

function Home({
  data,
  retry,
  unlink,
  go,
  sitesDetail,
  noSiteOn,
  paused,
  setPaused,
  held,
}: {
  data: PopupData;
  retry: () => Promise<void>;
  unlink: () => Promise<void>;
  go: (view: View) => void;
  /** The sites row's summary, or null to leave the row out (no link yet). */
  sitesDetail: string | null;
  /** Every site is off, as the browser answered: no line can show anywhere yet. */
  noSiteOn: boolean;
  /** Whether the person paused lines in this browser; null until read. */
  paused: boolean | null;
  setPaused: (paused: boolean) => void;
  /** Awaitful holding lines back, as the background last heard: not open to this account yet, or paused. */
  held: Held;
}) {
  return (
    <>
      <section className={styles.body} aria-live="polite">
        {data.phase === 'loading' && <Loading />}
        {data.phase === 'not-configured' && <NotConfigured />}
        {data.phase === 'not-linked' && <NotLinked note={data.note} />}
        {data.phase === 'linked' && (
          <Linked
            account={data.account}
            unlink={unlink}
            noSiteOn={noSiteOn}
            chooseSites={() => go('sites')}
            paused={paused}
            setPaused={setPaused}
            held={held}
          />
        )}
        {data.phase === 'unreachable' && (
          <Problem
            icon={WifiOff01Icon}
            title="Can't reach Awaitful"
            body="Your link is safe. Check your connection, then try again."
            retry={retry}
          />
        )}
        {data.phase === 'server-error' && (
          <Problem
            icon={Alert02Icon}
            title="Awaitful had a problem"
            body="Your link is safe. This is on our side, so try again in a moment."
            retry={retry}
          />
        )}
      </section>
      <nav className={styles.menu} aria-label="More">
        {sitesDetail !== null && (
          <MenuRow view="sites" detail={sitesDetail} onClick={() => go('sites')}>
            AI chat sites
          </MenuRow>
        )}
        <MenuRow view="privacy" onClick={() => go('privacy')}>
          What leaves your browser
        </MenuRow>
        <MenuRow view="diagnostics" onClick={() => go('diagnostics')}>
          Diagnostics
        </MenuRow>
      </nav>
      <footer className={styles.footer}>
        {data.phase === 'linked' ? (
          <a className={styles.footerLink} href={siteUrl('/earnings')} target="_blank" rel="noreferrer">
            Open your dashboard
            <Icon icon={ArrowUpRight01Icon} size="xs" />
          </a>
        ) : (
          <span />
        )}
        <span className={styles.version}>Version {VERSION}</span>
      </footer>
    </>
  );
}

function Loading() {
  return (
    <div className={styles.skeleton} role="status">
      <span className="srOnly">Loading</span>
      <span className={styles.skeletonLine} style={{ width: '40%' }} />
      <span className={styles.skeletonBlock} />
      <span className={styles.skeletonLine} style={{ width: '64%' }} />
    </div>
  );
}

function NotConfigured() {
  return (
    <div className={styles.intro}>
      <h1 className={styles.title} tabIndex={-1}>
        No server in this build
      </h1>
      <p className={styles.lead}>
        This copy was built without an Awaitful server to talk to, so it cannot link or earn. Build it
        with API_BASE_URL set.
      </p>
    </div>
  );
}

function NotLinked({ note }: { note?: 'revoked' | 'unlinked' | undefined }) {
  const startLinking = async () => {
    // The welcome page carries on with a link already waiting, so this never starts a second one.
    await browser.tabs.create({ url: browser.runtime.getURL('/welcome.html#link') });
    window.close();
  };
  return (
    <div className={styles.intro}>
      {note === 'revoked' && (
        <Notice>This browser was removed from your account. Link it again to carry on.</Notice>
      )}
      {note === 'unlinked' && (
        <Notice>
          This browser forgot its link. It stays in your account&apos;s{' '}
          <a href={siteUrl('/settings#devices')} target="_blank" rel="noreferrer">
            devices
          </a>{' '}
          until you remove it there.
        </Notice>
      )}
      <h1 className={styles.title} tabIndex={-1}>
        Link this browser
      </h1>
      <p className={styles.lead}>
        Connect this browser to your Awaitful account, then turn on the AI chat sites you use. While the AI
        answers there, one sponsored line shows above the chat box, and you earn a share of it.
      </p>
      <Button size="lg" block onClick={() => void startLinking()}>
        Link this browser
      </Button>
      <p className={styles.hint}>No account yet? You can create one on the way.</p>
    </div>
  );
}

/** The one note box: the same padding and alignment wherever two of them stack. */
function Notice({
  icon = InformationCircleIcon,
  children,
}: {
  icon?: Parameters<typeof Icon>[0]['icon'];
  children: ReactNode;
}) {
  return (
    <p className={styles.notice}>
      <Icon icon={icon} size="sm" className={styles.noticeIcon} />
      <span>{children}</span>
    </p>
  );
}

export function Linked({
  account,
  unlink,
  noSiteOn,
  chooseSites,
  paused,
  setPaused,
  held = null,
}: {
  account: Account;
  unlink: () => Promise<void>;
  /** Every site is off: say so, since a linked browser with none on earns nothing. */
  noSiteOn: boolean;
  chooseSites: () => void;
  /** Whether the person paused lines in this browser; null until read. */
  paused: boolean | null;
  setPaused: (paused: boolean) => void;
  /** Awaitful holding lines back, as the background last heard; null when it is not. */
  held?: Held;
}) {
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const unlinkRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);

  // The confirm replaces the button that had focus: put focus on its safe choice, and back on Unlink
  // when it closes.
  useEffect(() => {
    if (confirming) {
      opened.current = true;
      keepRef.current?.focus();
    } else if (opened.current) {
      unlinkRef.current?.focus();
    }
  }, [confirming]);

  return (
    <div className={styles.linked}>
      <div className={styles.summary}>
        <div className={styles.column}>
          <h1 className={styles.label} tabIndex={-1}>
            Earned today
          </h1>
          <span className={`${styles.amount} tabular`}>{formatUsd(account.todayUsd)}</span>
          <span className={styles.secondary}>
            <span className="tabular">{formatUsd(account.lifetimeUsd)}</span> in total
          </span>
        </div>
        {/* With no site on there is nothing to pause: the prompt below is what to do. */}
        {!noSiteOn && (
          <div className={`${styles.column} ${styles.pause}`}>
            <span className={styles.label}>Sponsored lines</span>
            <span className={styles.pauseSwitch}>
              <Switch checked={paused === false} label="Sponsored lines" disabled={paused === null} onChange={on => setPaused(!on)} />
            </span>
            <span className={`${styles.secondary} ${styles.pauseStatus}`}>{linesStatus(paused, held)}</span>
          </div>
        )}
      </div>
      {noSiteOn && (
        <div className={styles.prompt}>
          <p className={styles.promptText}>
            <Icon icon={AiChat02Icon} size="sm" className={styles.noticeIcon} />
            <span>No AI chat site is on yet, so no sponsored line can show. Turn on the ones you use.</span>
          </p>
          <Button size="sm" onClick={chooseSites}>
            Turn on sites
          </Button>
        </div>
      )}
      <div className={styles.account}>
        {confirming ? (
          <>
            <span className={styles.accountText}>Forget this browser&apos;s link?</span>
            <span className={styles.accountActions}>
              <Button ref={keepRef} variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                Keep
              </Button>
              <Button variant="outline" size="sm" onClick={() => void unlink()}>
                Unlink
              </Button>
            </span>
          </>
        ) : (
          <>
            <span className={styles.accountText}>
              Linked as <strong>{account.email}</strong>
            </span>
            <Button ref={unlinkRef} variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              Unlink
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Problem({
  icon,
  title,
  body,
  retry,
}: {
  icon: Parameters<typeof Icon>[0]['icon'];
  title: string;
  body: string;
  retry: () => Promise<void>;
}) {
  // A retry that fails again changes nothing else on screen, so the button itself shows it working.
  // It stays focusable while it works (aria-disabled, not disabled), so a keyboard keeps its place.
  const [trying, setTrying] = useState(false);
  const tryAgain = async () => {
    if (trying) return;
    setTrying(true);
    await retry();
    setTrying(false);
  };
  return (
    <div className={styles.intro}>
      <span className={styles.problemIcon}>
        <Icon icon={icon} size="lg" />
      </span>
      <h1 className={styles.title} tabIndex={-1}>
        {title}
      </h1>
      <p className={styles.lead}>{body}</p>
      <Button variant="outline" aria-disabled={trying} onClick={() => void tryAgain()}>
        {trying ? (
          <>
            <Spinner size={14} />
            Trying again
          </>
        ) : (
          'Try again'
        )}
      </Button>
    </div>
  );
}

function MenuRow({
  view,
  onClick,
  detail,
  children,
}: {
  view: View;
  onClick: () => void;
  /** A short summary at the row's end, such as how many sites are on. */
  detail?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className={styles.menuRow} data-view={view} onClick={onClick}>
      <span>{children}</span>
      <span className={styles.menuEnd}>
        {detail ? <span className={styles.menuDetail}>{detail}</span> : null}
        <Icon icon={ArrowRight01Icon} size="xs" className={styles.chevron} />
      </span>
    </button>
  );
}

function Sites({
  sites,
  canTurnOn,
  turnOn,
  turnOff,
  pausedByAwaitful,
  back,
}: {
  sites: SiteStatus[] | null;
  /** Only a linked browser turns a site on. Turning one off never waits for anything. */
  canTurnOn: boolean;
  turnOn: (adapter: SiteAdapter) => void;
  turnOff: (adapter: SiteAdapter) => Promise<void>;
  /** The sites Awaitful has paused sponsored lines on, as the background last heard. */
  pausedByAwaitful: ReadonlySet<SiteId>;
  back: () => void;
}) {
  return (
    <section className={styles.sub}>
      <SubHeader title="AI chat sites" back={back} />
      <p className={styles.lead}>
        Awaitful runs only on the sites you turn on. While a tab is in view, it notices whether the AI is
        answering, never what anyone writes.
      </p>
      <SiteSwitches sites={sites} canTurnOn={canTurnOn} turnOn={turnOn} turnOff={turnOff} pausedByAwaitful={pausedByAwaitful} />
      <p className={styles.hint}>
        {canTurnOn ? ASKS_FOR_A_SITE : 'Link this browser to turn a site on. You can turn one off at any time.'}
      </p>
    </section>
  );
}

function SubHeader({ title, back }: { title: string; back: () => void }) {
  return (
    <div className={styles.subHeader}>
      <button type="button" className={styles.back} onClick={back} aria-label="Back">
        <Icon icon={ArrowLeft01Icon} size="xs" />
      </button>
      {/* Focusable from script only, so arriving here moves focus to the view's name. */}
      <h1 className={styles.subTitle} tabIndex={-1}>
        {title}
      </h1>
    </div>
  );
}

function Privacy({ back }: { back: () => void }) {
  const [hints, setHints] = useHints();
  return (
    <section className={styles.sub}>
      <SubHeader title="What leaves your browser" back={back} />
      <div className={styles.setting}>
        <span className={styles.settingText}>
          <span className={styles.settingName}>Help match ads</span>
          <span className={styles.settingStatus}>{hints ? 'On for each view and click' : HINTS_OFF}</span>
        </span>
        <Switch checked={hints === true} label="Help match ads" disabled={hints === null} onChange={setHints} />
      </div>
      <ul className={styles.facts}>
        <Fact icon={Key01Icon} title="While you link">
          A one-time random code, so your account can approve this browser. The extension adds nothing
          else to the request.
        </Fact>
        <Fact icon={UserCircleIcon} title="Once linked">
          This browser&apos;s link, to read your account&apos;s email and what you have earned, for this
          popup and the welcome page.
        </Fact>
        <Fact icon={AiChat02Icon} title="On the AI chat sites you turn on">
          When the AI starts answering in a tab you can see, a request for a line to show, and at most every
          five minutes a request for Awaitful&apos;s settings for these sites, which carries nothing at all.
          Once a line is up: the site and AI it is on, how long it was in view, and whether you clicked it.
        </Fact>
        <Fact icon={ComputerIcon} title="Only if you turn on Help match ads">
          With each view and click: your kind of browser (Chrome, Edge or Firefox), your kind of computer
          system (macOS, Windows, Linux or ChromeOS) and your language, without its region. Nothing finer.
        </Fact>
        <Fact icon={ViewOffSlashIcon} title="Never">
          What you type, what the AI writes, the address of a conversation, or any other site you visit.
        </Fact>
      </ul>
      <a className={styles.proof} href={LINKS.egressManifest} target="_blank" rel="noreferrer">
        Every request it makes, listed in the open
        <Icon icon={ArrowUpRight01Icon} size="xs" />
      </a>
    </section>
  );
}

function Fact({ icon, title, children }: { icon: Parameters<typeof Icon>[0]['icon']; title: string; children: ReactNode }) {
  return (
    <li className={styles.fact}>
      <span className={styles.factIcon}>
        <Icon icon={icon} size="sm" />
      </span>
      <span>
        <span className={styles.factTitle}>{title}</span>
        <span className={styles.factText}>{children}</span>
      </span>
    </li>
  );
}

function Diagnostics({
  data,
  hasToken,
  sites,
  paused,
  line,
  lastCheck,
  back,
}: {
  data: PopupData;
  hasToken: boolean | null;
  sites: SiteStatus[] | null;
  paused: boolean | null;
  /** What the background says the line is doing: undefined until it first answers. */
  line: LineStatus | null | undefined;
  lastCheck: LastCheck | undefined;
  back: () => void;
}) {
  const [debug, setDebug] = useDebugLog();
  const on = (sites ?? []).filter(status => status.on);
  const tabs = tabStates(sites ?? []);
  const input = {
    version: VERSION,
    userAgent: navigator.userAgent,
    serverUrl: API_BASE_URL,
    linked: hasToken === true,
    removed: data.phase === 'not-linked' && data.note === 'revoked',
    sitesOn: on.map(status => status.adapter.site),
    tabs,
    lastCheck,
    line,
    debug: debug === true,
    paused: paused === true,
  };
  const state = extensionState(input);
  // Until the browser and the background have said what is on, a report would say nothing is.
  const ready = hasToken !== null && sites !== null && line !== undefined && debug !== null && paused !== null;
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  const at = (time: number) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // The site settings' last check is kept through restarts, so it can be from another day, or year.
  const day = (time: number) => {
    const date = new Date(time);
    return date.toLocaleDateString(
      [],
      date.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
    );
  };
  const nameOf = (site: string) => SITES.find(adapter => adapter.site === site)?.name ?? site;
  const pausedByAwaitful = new Set<string>(line?.siteSettings?.paused ?? []);

  const copyReport = async () => {
    if (!ready) return;
    try {
      await navigator.clipboard.writeText(diagnosticsReport(input));
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
    clearTimeout(reset.current);
    reset.current = setTimeout(() => setCopy('idle'), 1600);
  };

  return (
    <section className={styles.sub}>
      <SubHeader title="Diagnostics" back={back} />
      <dl className={styles.rows}>
        <Row label="State">
          {!ready ? (
            'Checking'
          ) : state.state === 'off' ? (
            <span className={styles.lines}>
              <span>
                <span className={styles.badge}>Off</span>
                {OFF_REASON_TEXT[state.reason]}
              </span>
              {state.reason === 'killed' && line?.killReason ? <span>{line.killReason}</span> : null}
            </span>
          ) : (
            <>
              <span className={styles.badge} data-tone="on">
                On
              </span>
              {line ? lineText(line.tabs, nameOf) : 'The background did not answer'}
            </>
          )}
        </Row>
        <Row label="Sites on">
          {!sites ? (
            'Checking'
          ) : on.length === 0 ? (
            'None'
          ) : (
            // One line per site that is on, however many tabs it has: the copied report has every tab.
            <span className={styles.lines}>
              {on.map(status => (
                <span key={status.adapter.site}>
                  {status.adapter.name} · {pausedByAwaitful.has(status.adapter.site) ? 'paused by Awaitful' : siteTabsText(status)}
                </span>
              ))}
            </span>
          )}
        </Row>
        <Row label="Site settings">
          {line === undefined ? (
            'Checking'
          ) : line === null ? (
            'The background did not answer'
          ) : (
            <span className={styles.lines}>
              {describeSiteSettings(
                line.siteSettings,
                { linked: hasToken === true, paused: paused === true },
                moment => momentText(moment, Date.now(), at, day),
                nameOf,
              ).map(text => (
                <span key={text}>{text}</span>
              ))}
            </span>
          )}
        </Row>
        {hasToken ? (
          <Row label="Events">
            {line === undefined
              ? 'Checking'
              : line === null
                ? 'The background did not answer'
                : [
                    line.pendingEvents === 0 ? 'None waiting' : `${line.pendingEvents} waiting`,
                    ...(line.lastSend ? [describeSend(line.lastSend, at(line.lastSend.at))] : []),
                  ].join(' · ')}
          </Row>
        ) : null}
        <Row label="Version">
          {VERSION} · {describeBrowser(navigator.userAgent)}
        </Row>
        <Row label="Server">
          <span className={styles.lines}>
            <span>{serverHost(API_BASE_URL)}</span>
            <span>
              {data.phase === 'loading' && hasToken
                ? 'Checking now'
                : lastCheck
                  ? describeCheck(lastCheck, at(lastCheck.at))
                  : 'Not checked yet'}
            </span>
          </span>
        </Row>
        <Row label="Debug log">
          <span className={styles.rowSwitch}>
            <span>{debug ? 'On' : 'Off'}</span>
            <Switch checked={debug === true} label="Debug log" disabled={debug === null} onChange={setDebug} />
          </span>
        </Row>
      </dl>
      <Button variant="outline" block aria-disabled={!ready} onClick={() => void copyReport()}>
        <span key={copy} className={styles.swap}>
          <Icon icon={copy === 'copied' ? Tick02Icon : Copy01Icon} size="xs" />
          {copy === 'copied' ? 'Copied' : copy === 'failed' ? "Couldn't copy, try again" : 'Copy diagnostics'}
        </span>
      </Button>
      {/* The label above changes in place, which a screen reader does not announce; this does. */}
      <span className="srOnly" role="status">
        {copy === 'copied' ? 'Diagnostics copied' : copy === 'failed' ? "Couldn't copy the diagnostics" : ''}
      </span>
      <p className={styles.hint}>
        It stays here until you paste it to us, and holds states and versions, never anything on a page.
      </p>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

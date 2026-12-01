import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { browser } from 'wxt/browser';
import { LINKS } from '@awaitful/shared';
import {
  ArrowUpRight01Icon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons';
import { BrandMark } from '../../ui/BrandMark';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { setUpHint, SiteSwitches } from '../../ui/SiteSwitches';
import { Spinner } from '../../ui/Spinner';
import { usePaused } from '../../ui/usePaused';
import { useSites } from '../../ui/useSites';
import { loadEmail } from '../../lib/account';
import { returnFromApproval } from '../../lib/approvalTab';
import { API_BASE_URL, siteUrl } from '../../lib/config';
import { deviceToken, forgetPendingLink, forgetRefusedToken, linkRemoved, pendingLink, saveToken } from '../../lib/device';
import { LINK_TIMEOUT_MS, LinkFlow, openingStep, type LinkStatus } from '../../lib/link';
import styles from './welcome.module.css';

const LINK_MINUTES = Math.round(LINK_TIMEOUT_MS / 60_000);

/**
 * The page a fresh install opens, and where linking happens. It runs the link itself (see LinkFlow)
 * and is the "Awaitful tab" the approval page sends people back to.
 */
export function Welcome() {
  const [status, setStatus] = useState<LinkStatus>({ step: 'idle' });
  /** The token this page is showing as linked, so a change of account is noticed. */
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  /** The server refused this browser's token: it was removed from the account since it linked. */
  const [removed, setRemoved] = useState(false);
  const flow = useRef<LinkFlow | null>(null);
  /** Whether the page was opened to link at once (#link), read once before the hash is cleared. */
  const wantsLink = useRef<boolean | null>(null);
  const begun = useRef(false);
  /** Whether this page collected the approval itself, rather than hearing of it from another page. */
  const collected = useRef(false);
  /** The linked step's heading, where focus goes when the link lands while this page waits. */
  const linkedHeading = useRef<HTMLHeadingElement>(null);

  flow.current ??= new LinkFlow({
    onChange: setStatus,
    // Approved: this page shows the AI chat sites next, so bring the person back to it.
    saveToken: async token => {
      collected.current = true;
      await saveToken(token);
      void returnFromApproval();
    },
    openPage: url => void browser.tabs.create({ url }),
    remember: pending => pendingLink.setValue(pending),
    forget: code => forgetPendingLink(code),
  });

  useEffect(() => {
    if (wantsLink.current === null) {
      wantsLink.current = location.hash === '#link';
      // Read once, then cleared: a reload or a restored tab must never open an approval page by itself.
      if (wantsLink.current) history.replaceState(null, '', location.pathname);
    }
    void (async () => {
      // React's development double-run, and any second pass: one page, one link, one approval tab.
      if (begun.current) return;
      begun.current = true;
      const stored = await deviceToken.getValue();
      const opening = openingStep({
        linked: Boolean(stored),
        pending: await pendingLink.getValue(),
        wantsLink: wantsLink.current === true,
        configured: Boolean(API_BASE_URL),
      });
      if (!stored) setRemoved(await linkRemoved.getValue());
      if (opening.kind === 'linked') {
        setToken(stored);
        setStatus({ step: 'linked' });
      } else if (opening.kind === 'resume') {
        // A link already waiting - this page reloaded, another one started it, or the browser
        // restarted - carries on, rather than leave its approval page pointing at a code nobody collects.
        void flow.current?.resume(opening.pending, opening.options);
      } else if (opening.kind === 'start') {
        void flow.current?.start();
      }
    })();

    // Back from the approval tab: ask now rather than at the next tick.
    const onVisible = () => {
      if (document.visibilityState === 'visible') flow.current?.askNow();
    };
    document.addEventListener('visibilitychange', onVisible);
    // The token changes elsewhere too: linked in another tab, unlinked from the popup, or forgotten
    // after the server refused it. Follow it, so this page never shows a link that is not there.
    const unwatch = deviceToken.watch(value => {
      setToken(value);
      if (value) {
        // Approved while this page waited, but collected by another welcome page on the same link,
        // perhaps in another window: this one may be the tab beside the approval page, so it tries too.
        // Each only ever brings itself forward, and only from its own window's approval page.
        if (flow.current?.stop() && !collected.current) void returnFromApproval();
        setRemoved(false);
        setStatus({ step: 'linked' });
      } else {
        setEmail(null);
        setStatus(current => (current.step === 'linked' ? { step: 'idle' } : current));
        // Refused by the server, found out here or elsewhere: say why the link went.
        void linkRemoved.getValue().then(setRemoved);
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      unwatch();
    };
  }, []);

  // Say whose account the token belongs to. If the server refuses it, this browser was removed from
  // the account since it linked: forget the token, which takes the page back to "Link this browser".
  useEffect(() => {
    if (!token) return;
    void (async () => {
      const result = await loadEmail(token);
      if (result.kind === 'linked') {
        setEmail(result.email);
      } else if (result.kind === 'revoked') {
        setRemoved(true);
        await forgetRefusedToken(token);
      }
    })();
  }, [token]);

  // A link that lands while this page waits replaces the controls that had focus, and focus falls to
  // the page: someone using a screen reader, brought back to this tab, would hear nothing of what
  // changed. Put focus on the linked heading, only when it was lost and never on a first load, as the
  // popup does.
  const shownStep = useRef(status.step);
  useEffect(() => {
    const before = shownStep.current;
    shownStep.current = status.step;
    if (status.step !== 'linked' || (before !== 'waiting' && before !== 'starting')) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    linkedHeading.current?.focus();
  }, [status.step]);

  /** "Link this browser", from any resting state: carry on with a link already waiting, never a second one. */
  const linkNow = async () => {
    const pending = await pendingLink.getValue();
    if (pending) await flow.current?.resume(pending, { reopen: true, whenGone: 'start' });
    else await flow.current?.start();
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <BrandMark size={22} />
        <span>Awaitful</span>
      </header>

      <main className={styles.main}>
        <h1 className={styles.headline}>Earn while your AI thinks.</h1>
        <div className={styles.intro}>
          <p className={styles.lead}>
            One sponsored line above the chat box while your AI chat is answering. You earn a share of
            what advertisers pay for it.
          </p>
        </div>

        <section className={styles.card} aria-live="polite">
          {API_BASE_URL ? (
            <LinkStep
              status={status}
              email={email}
              removed={removed}
              linkedHeading={linkedHeading}
              linkNow={() => void linkNow()}
              startOver={() => void flow.current?.start()}
            />
          ) : (
            <NotConfigured />
          )}
        </section>

        <p className={styles.trust}>
          <Icon icon={ViewOffSlashIcon} size="sm" className={styles.trustIcon} />
          <span>
            Awaitful never sees what you type or what the AI writes.{' '}
            <a href={LINKS.egressManifest} target="_blank" rel="noreferrer" className={styles.trustLink}>
              Every request it makes, listed in the open
              <Icon icon={ArrowUpRight01Icon} size="xs" />
            </a>
          </span>
        </p>
      </main>
    </div>
  );
}

const LINK_BODY =
  'Connect this browser to your Awaitful account, then choose the AI chat sites it shows the line on. No account yet? You can create one on the way.';

function LinkStep({
  status,
  email,
  removed,
  linkedHeading,
  linkNow,
  startOver,
}: {
  status: LinkStatus;
  email: string | null;
  removed: boolean;
  linkedHeading: RefObject<HTMLHeadingElement | null>;
  linkNow: () => void;
  startOver: () => void;
}) {
  switch (status.step) {
    case 'idle':
      return (
        <Step title="Link this browser" body={LINK_BODY}>
          {removed && (
            <p className={styles.notice}>
              <Icon icon={InformationCircleIcon} size="sm" className={styles.noticeIcon} />
              <span>This browser was removed from your account. Link it again to carry on.</span>
            </p>
          )}
          <Button size="lg" onClick={linkNow}>Link this browser</Button>
        </Step>
      );
    case 'starting':
      return (
        <Step title="Link this browser" body={LINK_BODY}>
          <Button size="lg" disabled>
            <Spinner size={16} />
            Opening the approval page
          </Button>
        </Step>
      );
    case 'waiting':
      return (
        <Step title="Approve the link" body="Approve it on the Awaitful website, then come back here. This page finishes by itself.">
          <div className={styles.waiting}>
            <Spinner size={16} />
            <span>Waiting for your approval</span>
          </div>
          <div className={styles.actions}>
            <Button variant="outline" onClick={() => void browser.tabs.create({ url: status.linkUrl })}>
              Open the approval page again
            </Button>
            <Button variant="ghost" onClick={startOver}>
              Start over
            </Button>
          </div>
        </Step>
      );
    case 'linked':
      return (
        <div className={styles.done}>
          <span className={styles.doneIcon}>
            <Icon icon={CheckmarkCircle02Icon} size="xl" />
          </span>
          <h2 className={styles.stepTitle} ref={linkedHeading} tabIndex={-1}>
            This browser is linked
          </h2>
          <p className={styles.stepBody}>
            {email ? (
              <>
                It is linked to <strong>{email}</strong>.{' '}
              </>
            ) : null}
            Now turn on the AI chat sites you use. The sponsored line shows only on those, while the AI
            answers.
          </p>
          <ChooseSites />
        </div>
      );
    case 'expired':
      return (
        <Step
          title="The link expired"
          body={`It was not approved within ${LINK_MINUTES} minutes, so it no longer works. Start a new one when you are ready.`}
        >
          <Button size="lg" onClick={linkNow}>Start again</Button>
        </Step>
      );
    case 'failed':
      switch (status.reason) {
        case 'unreachable':
          return (
            <Step title="Couldn't reach Awaitful" body="Nothing was linked. Check your connection, then try again.">
              <Button size="lg" onClick={linkNow}>Try again</Button>
            </Step>
          );
        case 'server':
          return (
            <Step title="Awaitful had a problem" body="Nothing was linked. This is on our side, so try again in a moment.">
              <Button size="lg" onClick={linkNow}>Try again</Button>
            </Step>
          );
        case 'not-saved':
          return (
            <Step title="Couldn't save the link" body="You approved it, but this browser could not store it, so it is not linked yet. Try again.">
              <Button size="lg" onClick={linkNow}>Try again</Button>
            </Step>
          );
      }
  }
}

function Step({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div className={styles.step}>
      <h2 className={styles.stepTitle}>{title}</h2>
      <p className={styles.stepBody}>{body}</p>
      {children}
    </div>
  );
}

function NotConfigured() {
  return (
    <Step
      title="No server in this build"
      body="This copy was built without an Awaitful server to talk to, so it cannot link. Build it with API_BASE_URL set."
    >
      {null}
    </Step>
  );
}

/**
 * The last step of setting up: the sites the line may show on, each asked for on its own. Without one
 * on, a linked browser earns nothing, which nothing else on this page would say. So the way on to the
 * dashboard opens only once a site is on (the owner's decision, 2026-11-30): leaving for the dashboard
 * first is how this step got skipped. The hint waits for the sites, so it never says one thing and then
 * another while they load.
 */
function ChooseSites() {
  const { sites, turnOn, turnOff } = useSites();
  const [paused] = usePaused();
  const hint = useId();
  const on = (sites ?? []).filter(status => status.on).map(status => status.adapter.name);
  const ready = on.length > 0;
  return (
    <>
      <div className={styles.sites}>
        <SiteSwitches sites={sites} canTurnOn turnOn={turnOn} turnOff={turnOff} />
        {/* Its room is kept while the sites load, hidden, so the button below never jumps. */}
        <p id={hint} className={styles.sitesHint} data-pending={sites === null} aria-hidden={sites === null || undefined}>
          {setUpHint(on, paused === true)}
        </p>
      </div>
      <Button
        variant="outline"
        disabled={!ready}
        aria-describedby={ready ? undefined : hint}
        onClick={() => void browser.tabs.create({ url: siteUrl('/earnings') })}
      >
        Open your dashboard
      </Button>
    </>
  );
}

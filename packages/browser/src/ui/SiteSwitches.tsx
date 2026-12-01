import type { SiteId } from '@awaitful/shared';
import { siteStatusText, type SiteStatus } from '../lib/siteStatus';
import { SITES, type SiteAdapter } from '../sites';
import { Switch } from './Switch';
import styles from './SiteSwitches.module.css';

/**
 * When the browser asks before a site is turned on. Chrome and Edge remember a site the popup turned
 * off and give it back without asking; Firefox forgets it and asks every time.
 */
export const ASKS_FOR_A_SITE = import.meta.env.FIREFOX
  ? 'Firefox asks you each time you turn a site on.'
  : 'Your browser asks you the first time you turn a site on.';

/** "ChatGPT", "ChatGPT or Claude", "ChatGPT, Claude, Gemini or Grok": as the store description lists them. */
function either(names: readonly string[]): string {
  return names.length < 3 ? names.join(' or ') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** Setting up ends with a site on: the welcome page's way on to the dashboard waits for one. */
export const FINISH_SETTING_UP = 'Turn on at least one site to finish setting up.';

/**
 * What to say under the switches while setting up: until a site is on, that one finishes it and that
 * the browser asks; with lines paused, that they are; otherwise what to do to see the line, on the
 * sites that are on.
 */
export function setUpHint(on: readonly string[], paused = false): string {
  if (on.length === 0) return `${FINISH_SETTING_UP} ${ASKS_FOR_A_SITE}`;
  if (paused) {
    return "Sponsored lines are paused in this browser, so none show yet. Turn them back on from the Awaitful icon among your browser's extensions.";
  }
  return `You're set. Ask ${either(on)} something, and the line shows above the chat box while it answers. You can change these any time from the Awaitful icon among your browser's extensions.`;
}

/**
 * The AI chat sites, each with its switch: turning one on asks the browser for that site alone, and
 * the line shows only on the sites that are on. The popup's "AI chat sites" view and the welcome page,
 * once the browser is linked, both show these (sites from `useSites`).
 */
export function SiteSwitches({
  sites,
  canTurnOn,
  turnOn,
  turnOff,
  pausedByAwaitful,
}: {
  sites: SiteStatus[] | null;
  /** Only a linked browser turns a site on. Turning one off never waits for anything. */
  canTurnOn: boolean;
  turnOn: (adapter: SiteAdapter) => void;
  turnOff: (adapter: SiteAdapter) => Promise<void>;
  /** The sites Awaitful has paused sponsored lines on, as the background last heard; the welcome page leaves it out. */
  pausedByAwaitful?: ReadonlySet<SiteId> | undefined;
}) {
  // Until the browser has answered, every site shows as it was, switches held.
  const shown = sites ?? SITES.map(adapter => ({ adapter, on: false, tabs: [] }));
  return (
    <ul className={styles.sites}>
      {shown.map(status => (
        <li key={status.adapter.site} className={styles.site}>
          <span className={styles.siteText}>
            <span className={styles.siteName}>{status.adapter.name}</span>
            <span className={styles.siteStatus}>{sites ? siteStatusText(status, pausedByAwaitful) : 'Checking'}</span>
          </span>
          <Switch
            checked={status.on}
            label={status.adapter.name}
            disabled={!sites || (!status.on && !canTurnOn)}
            onChange={on => (on ? turnOn(status.adapter) : void turnOff(status.adapter))}
          />
        </li>
      ))}
    </ul>
  );
}

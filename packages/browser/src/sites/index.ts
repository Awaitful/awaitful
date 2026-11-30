import type { AgentId, SiteId } from '@awaitful/shared';

/**
 * The AI chat sites the extension can run on, as data rather than code. A site joins this list, the
 * shared SiteId list and PRIVACY.md together, before the extension runs on it (CLAUDE.md, rule 7).
 */
export interface SiteAdapter {
  site: SiteId;
  /** The AI that answers there. */
  agent: AgentId;
  /** What people call it. */
  name: string;
  /**
   * The pages it runs on. Also the one permission the browser is asked for when the site is turned
   * on, so turning on ChatGPT grants chatgpt.com and nothing else.
   */
  matches: readonly string[];
  /**
   * Pages on the site that are not its chat but a coding agent, which answers to another agent id
   * later (claude-code, codex). The watcher is never registered there, and no line shows there: an
   * answer on them credited to the chat would be a guess recorded as a fact (golden rules 3 and 7).
   * The browser matches these against a tab's address; the extension never reads it.
   */
  excludes: readonly string[];
}

/**
 * Who each site is and where the extension may run on it. What it looks for there, the markers and
 * where the line goes, is in builtIn.ts, which only the background reads: Awaitful's server can correct
 * those, never anything here (BUILD_PLAN 25G).
 */
export const SITES: readonly SiteAdapter[] = [
  {
    site: 'chatgpt.com',
    agent: 'chatgpt-chat',
    name: 'ChatGPT',
    matches: ['https://chatgpt.com/*'],
    excludes: ['https://chatgpt.com/codex*'],
  },
  {
    site: 'claude.ai',
    agent: 'claude-chat',
    name: 'Claude',
    matches: ['https://claude.ai/*'],
    excludes: ['https://claude.ai/code*'],
  },
  {
    site: 'gemini.google.com',
    agent: 'gemini-chat',
    name: 'Gemini',
    matches: ['https://gemini.google.com/*'],
    excludes: [],
  },
  {
    site: 'grok.com',
    agent: 'grok-chat',
    name: 'Grok',
    matches: ['https://grok.com/*'],
    excludes: [],
  },
];

/**
 * The site a page belongs to, by its hostname alone. A loop rather than `find`, which the page watcher
 * may not name: on a page's window, find() searches the page's text (page-bundle.ts).
 */
export function siteForHost(hostname: string): SiteAdapter | undefined {
  for (const adapter of SITES) if (adapter.site === hostname) return adapter;
  return undefined;
}

/**
 * Every page pattern of every site: the optional permissions the manifest declares. Marked pure so it
 * stays out of the page watcher, which never needs it.
 */
export const SITE_PATTERNS: readonly string[] = /* @__PURE__ */ SITES.flatMap(adapter => adapter.matches);

/** The coding-agent pages on the sites, as the browser matches them (`excludes` above). Marked pure, as above. */
export const EXCLUDED_PATTERNS: readonly string[] = /* @__PURE__ */ SITES.flatMap(adapter => adapter.excludes);

/** The sites a set of page patterns covers, as a permission change reports them. */
export function sitesForPatterns(patterns: readonly string[] | undefined): SiteAdapter[] {
  return SITES.filter(adapter => adapter.matches.some(pattern => patterns?.includes(pattern)));
}

/**
 * Watching one AI chat page for an answer being written.
 *
 * The rule this file is built around (golden rule 1): it asks the page one question - is any of the
 * site's answering markers present - and never reads what the page says. No text, no attribute
 * values, no input, no selection, no address beyond the hostname that chose the site. ESLint holds
 * this folder to that, and every build scans the bundled watcher for anything that could read more.
 */

/** How often to look: soon enough to notice an answer starting, rare enough to cost nothing. */
export const LOOK_EVERY_MS = 400;

/** What the watcher knows about its tab. */
export interface AnswerState {
  /** An answer is being written. Only looked for while the tab is in view; false while it is not. */
  answering: boolean;
  /** The tab is in view. */
  visible: boolean;
}

/** The parts of a document the watcher uses, so tests can hand it a stand-in. */
export type WatchedDocument = Pick<
  Document,
  'visibilityState' | 'addEventListener' | 'removeEventListener' | 'querySelector'
>;

/**
 * Whether any marker is present. A selector the page's engine cannot parse counts as absent, so one
 * bad entry can never stop the others from working.
 */
export function isAnswering(root: Pick<ParentNode, 'querySelector'>, selectors: readonly string[]): boolean {
  return selectors.some(selector => {
    try {
      return root.querySelector(selector) !== null;
    } catch {
      return false;
    }
  });
}

export interface AnswerWatcherOptions {
  /** False once the extension that started this watcher was updated or removed: the watcher stops itself. */
  alive?: () => boolean;
  lookEveryMs?: number;
}

/**
 * Looks while the tab is in view, stops looking while it is not, and says so only when something
 * changed. It has no markers of its own: the background gives them (watchFor), and until it does, none
 * is present.
 */
export class AnswerWatcher {
  private state: AnswerState | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private selectors: readonly string[] = [];

  constructor(
    private readonly onChange: (state: AnswerState) => void,
    private readonly doc: WatchedDocument,
    private readonly options: AnswerWatcherOptions = {},
  ) {}

  /** The markers to look for from now on; looked for at once while the watcher runs in view. */
  watchFor(selectors: readonly string[]): void {
    this.selectors = selectors;
    if (this.running && this.doc.visibilityState === 'visible') this.look();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.doc.addEventListener('visibilitychange', this.onVisibility);
    this.onVisibility();
  }

  stop(): void {
    this.running = false;
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The state right now, for anyone who asks. */
  current(): AnswerState {
    return this.state ?? { answering: false, visible: this.doc.visibilityState === 'visible' };
  }

  private readonly onVisibility = (): void => {
    if (!this.running) return;
    if (this.doc.visibilityState === 'visible') {
      this.timer ??= setInterval(() => this.look(), this.options.lookEveryMs ?? LOOK_EVERY_MS);
      this.look();
    } else {
      if (this.timer !== undefined) clearInterval(this.timer);
      this.timer = undefined;
      this.set({ answering: false, visible: false });
    }
  };

  private readonly look = (): void => {
    if (this.options.alive && !this.options.alive()) {
      this.stop();
      return;
    }
    this.set({ answering: isAnswering(this.doc, this.selectors), visible: true });
  };

  private set(next: AnswerState): void {
    if (this.state && this.state.answering === next.answering && this.state.visible === next.visible) return;
    this.state = next;
    this.onChange(next);
  }
}

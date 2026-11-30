import type { KillswitchResponse, PlatformId } from '../types.js';
import { KillswitchResponseSchema } from '../schemas.js';
import { getJson } from './http.js';

/** Polls the killswitch for one client, and says when it flips. */
export class KillswitchMonitor {
  private killed = false;
  private why: string | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private changeHandler: ((killed: boolean) => void) | undefined;

  constructor(
    private readonly apiUrl: string,
    /** Which client is asking. Passed in, never inferred: the client is the only one who knows. */
    private readonly platform: PlatformId,
  ) {}

  onKillswitchChange(handler: (killed: boolean) => void): void {
    this.changeHandler = handler;
  }

  async check(): Promise<boolean> {
    // Naming the platform is what lets one client be stopped without stopping the others. This poll
    // is unauthenticated - a kill must reach a signed-out client too - so unlike the slate there is
    // no token to read it from, and saying nothing means asking only about the global switch.
    const raw = await getJson<KillswitchResponse>(
      `${this.apiUrl}/v1/killswitch?platform=${encodeURIComponent(this.platform)}`,
    );
    const { killed, reason } = KillswitchResponseSchema.parse(raw);
    this.why = killed ? reason : undefined;
    if (killed !== this.killed) {
      this.killed = killed;
      this.changeHandler?.(killed);
    }
    return killed;
  }

  startPolling(intervalMs = 30_000): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      this.check().catch(() => {/* keep last known state on network failure */});
    }, intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  get isKilled(): boolean {
    return this.killed;
  }

  /** What Awaitful said when it stopped this client: the sentence a client can show instead of its ads. */
  get reason(): string | undefined {
    return this.why;
  }

  dispose(): void {
    this.stopPolling();
  }
}

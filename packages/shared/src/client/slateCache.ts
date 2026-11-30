import type { AdSlateResponse, PlacementId, PlatformId } from '../types.js';
import { AdSlateResponseSchema } from '../schemas.js';
import { getJson, HttpError } from './http.js';
import { Rotation } from './rotation.js';

/** One ad format's slate: fetched from /v1/ad, refreshed on a timer, and handed out one creative at a time. */
export class SlateCache {
  private slate: AdSlateResponse | undefined;
  private rotation: Rotation | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly apiUrl: string,
    /** Which client is asking. Passed in, never inferred: the client is the only one who knows. */
    private readonly platform: PlatformId,
    private readonly placement: PlacementId,
  ) {}

  async refresh(token?: string): Promise<void> {
    // `platform` names this client for the platform-scoped killswitch. The server checks it first,
    // from Redis alone, and then the platform stamped on a linked device's token if that differs, so
    // it is sent on every request, linked or not.
    const url =
      `${this.apiUrl}/v1/ad?placement=${encodeURIComponent(this.placement)}` +
      `&platform=${encodeURIComponent(this.platform)}`;
    const raw = await getJson<unknown>(url, token);
    // Double-cast: Zod's inferred type uses `url: string | undefined` but our TypeScript
    // interface uses `url?: string` (exactOptionalPropertyTypes). The parse guarantees
    // correctness; the cast reconciles the two representations.
    const slate = AdSlateResponseSchema.parse(raw) as unknown as AdSlateResponse;
    this.slate = slate;
    this.rotation = new Rotation(slate.rotation);
  }

  startPolling(
    intervalMs = 60_000,
    getToken: () => string | undefined,
    onUnauthorized?: () => void,
    onSuccess?: () => void,
  ): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      // Read token at call time so sign-in after startup is reflected immediately.
      this.refresh(getToken()).then(() => {
        onSuccess?.();
      }).catch((err) => {
        if (err instanceof HttpError && err.status === 401) {
          onUnauthorized?.();
        }
        // network / 5xx: keep serving stale slate, leave auth streak untouched
      });
    }, intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  nextCreative() {
    return this.rotation?.next();
  }

  get isKilled(): boolean {
    return this.slate?.killswitch ?? false;
  }

  get slateId(): string | undefined {
    return this.slate?.slateId;
  }

  /** Rate-card weights per placement, when the server provides them. */
  get placementWeights(): Record<string, number> | undefined {
    return this.slate?.placementWeights;
  }

  /** The account's synced-settings version, when the slate was fetched with a token. */
  get prefsVersion(): number | undefined {
    return this.slate?.prefsVersion;
  }

  get settingsVersion(): number | undefined {
    return this.slate?.settingsVersion;
  }

  dispose(): void {
    this.stopPolling();
  }
}

import { describe, it, expect } from 'vitest';
import { SurfaceSession, type SessionCreative } from '../client/surfaceSession.js';
import type { AdEvent } from '../types.js';

/** A client's creative: the fields the session reads, plus what its painter draws with. */
interface TestCreative extends SessionCreative {
  line: string;
  style?: string;
  iconUrl?: string | undefined;
}

const CREATIVE: TestCreative = { adId: 'ad-1', slateId: 'slate-1', line: 'Try Acme', url: 'https://acme.test' };
const beacon = (over: Partial<{ adId: string; slateId: string; visibleMs: number }> = {}) =>
  ({ adId: 'ad-1', slateId: 'slate-1', ...over });

describe('SurfaceSession', () => {
  function make(thresholdMs = 5000) {
    const events: Array<{ type: AdEvent['type']; visibleMs?: number | undefined }> = [];
    const s = new SurfaceSession<TestCreative>((type, visibleMs) => events.push({ type, visibleMs }), thresholdMs);
    return { s, events };
  }

  /**
   * Two open Claude Code webviews - two windows, or VS Code and Cursor side by side - both fetch
   * the same creative and both post `visible {visibleMs:1000}` at 1 Hz. Without shim binding they
   * accumulate into ONE counter, so view_threshold_met fires after half the visible time it claims
   * to represent: billing for time nobody watched. Invisible in any single-window test.
   */
  it('does not double-accrue visible time when a SECOND shim beacons the same creative', () => {
    const { s, events } = make(5000);
    s.begin(CREATIVE);
    s.rendered({ adId: CREATIVE.adId, slateId: CREATIVE.slateId, shimId: 'window-a' });
    for (let i = 0; i < 3; i++) {
      s.visible({ adId: CREATIVE.adId, slateId: CREATIVE.slateId, visibleMs: 1000, shimId: 'window-a' });
      s.visible({ adId: CREATIVE.adId, slateId: CREATIVE.slateId, visibleMs: 1000, shimId: 'window-b' });
    }
    // Three seconds of real viewing, six beacons. The threshold is five seconds: it must not fire.
    expect(events.filter((e) => e.type === 'view_threshold_met')).toHaveLength(0);
    const ticks = events.filter((e) => e.type === 'view_tick');
    expect(ticks[ticks.length - 1]?.visibleMs).toBe(3000);
  });

  it('ignores beacons from a shim other than the one that painted', () => {
    const { s, events } = make();
    s.begin(CREATIVE);
    s.rendered({ adId: CREATIVE.adId, slateId: CREATIVE.slateId, shimId: 'window-a' });
    s.rendered({ adId: CREATIVE.adId, slateId: CREATIVE.slateId, shimId: 'window-b' });
    expect(events.filter((e) => e.type === 'impression_rendered')).toHaveLength(1);
    expect(s.click({ adId: CREATIVE.adId, slateId: CREATIVE.slateId, shimId: 'window-b' })).toBeUndefined();
  });

  it('bills NOTHING when no beacon ever arrives (golden rule 3)', () => {
    const { s, events } = make();
    s.begin(CREATIVE);
    // ...agent thinks, but the shim never confirms a paint...
    s.end();
    expect(events).toHaveLength(0);
  });

  it('emits impression_rendered exactly once, only on a matching beacon', () => {
    const { s, events } = make();
    s.begin(CREATIVE);
    s.rendered(beacon());
    s.rendered(beacon()); // duplicate
    expect(events.filter(e => e.type === 'impression_rendered')).toHaveLength(1);
  });

  it('ignores beacons that do not match the active creative', () => {
    const { s, events } = make();
    s.begin(CREATIVE);
    s.rendered(beacon({ adId: 'someone-else' }));
    s.visible(beacon({ slateId: 'stale' }));
    expect(events).toHaveLength(0);
  });

  it('accrues visible time and fires view_threshold_met once at the threshold', () => {
    const { s, events } = make(5000);
    s.begin(CREATIVE);
    for (let i = 0; i < 6; i++) s.visible(beacon({ visibleMs: 1000 }));
    const ticks = events.filter(e => e.type === 'view_tick');
    const thresholds = events.filter(e => e.type === 'view_threshold_met');
    expect(ticks.length).toBe(6);
    expect(thresholds.length).toBe(1);
    expect(thresholds[0]!.visibleMs).toBeGreaterThanOrEqual(5000);
  });

  it('clamps a misbehaving beacon so visible time cannot be inflated', () => {
    const { s, events } = make(5000);
    s.begin(CREATIVE);
    s.visible(beacon({ visibleMs: 999999 })); // one giant beacon
    // clamped to <= 2000, so the threshold is NOT reached on a single beacon
    expect(events.filter(e => e.type === 'view_threshold_met')).toHaveLength(0);
  });

  it('returns the sponsor URL and bills a click only on a matching beacon', () => {
    const { s, events } = make();
    s.begin(CREATIVE);
    expect(s.click(beacon({ adId: 'nope' }))).toBeUndefined();
    expect(s.click(beacon())).toBe('https://acme.test');
    expect(events.filter(e => e.type === 'click')).toHaveLength(1);
  });

  it('does not bill for a stale creative after end()', () => {
    const { s, events } = make();
    s.begin(CREATIVE);
    s.end();
    s.rendered(beacon());
    s.visible(beacon({ visibleMs: 5000 }));
    expect(events).toHaveLength(0);
  });

  it('hands the painter the creative as begun, with the fields only the painter reads', () => {
    const { s } = make();
    const styled: TestCreative = { adId: 'ad-2', slateId: 'slate-2', line: 'Try Beta', style: 'aurora' };
    s.begin(styled);
    expect(s.current).toEqual(styled);
    expect(s.current?.style).toBe('aurora');
  });

  it('restyle() changes the look live without touching billing (same ad, no re-fire)', () => {
    const { s, events } = make();
    s.begin({ adId: 'ad-1', slateId: 'slate-1', line: 'x', style: 'aurora' });
    s.rendered(beacon());
    s.restyle({ style: 'comet' });
    expect(s.current?.style).toBe('comet');
    expect(s.current?.adId).toBe('ad-1');      // same ad — not a rotation
    s.rendered(beacon());                        // must NOT re-fire (rendered already counted)
    expect(events.filter((e) => e.type === 'impression_rendered')).toHaveLength(1);
  });

  /**
   * The developer owns the FRAME an ad is drawn in (spinner, logo); they never get to suppress the
   * MESSAGE. So switching brand logos off must strip the logo from the ad already on screen WITHOUT
   * ending the impression - the ad is still there, still read, still billable. If this reset billing
   * state, flipping the switch mid-ad would either lose the advertiser a paid impression or hand the
   * developer a second one.
   */
  it('restyle() strips the logo live, and the impression keeps counting', () => {
    const { s, events } = make();
    s.begin({ adId: 'ad-1', slateId: 'slate-1', line: 'x', iconUrl: 'data:image/webp;base64,AAA' });
    s.rendered(beacon());

    s.restyle({ iconUrl: undefined });           // developer turned logos off
    expect(s.current?.iconUrl).toBeUndefined();
    expect(s.current?.adId).toBe('ad-1');        // same ad — the message is untouched
    expect(s.current?.line).toBe('x');

    s.restyle({ iconUrl: 'data:image/webp;base64,AAA' });  // and back on
    expect(s.current?.iconUrl).toBe('data:image/webp;base64,AAA');

    s.rendered(beacon());
    expect(events.filter((e) => e.type === 'impression_rendered')).toHaveLength(1);
  });

  // A logo is OPTIONAL for the advertiser, so most ads simply have none. Turning the setting on must
  // never invent one: "show logos" means "show it when there is one", not "put something there".
  it('has no logo for an ad that never carried one, however the setting is set', () => {
    const { s } = make();
    s.begin({ adId: 'ad-2', slateId: 'slate-1', line: 'no logo here' });
    expect(s.current?.iconUrl).toBeUndefined();
    s.restyle({ iconUrl: undefined });           // "logos on" restores the ad's own logo: nothing
    expect(s.current?.iconUrl).toBeUndefined();
    expect('iconUrl' in (s.current ?? {})).toBe(true); // present-but-undefined; JSON drops the key
  });
});

import type { AdEvent, AdEventType, AgentId, EventHints, PlacementId, PlatformId, SiteId } from '../types.js';

/**
 * Builds an event to report, so every event a client sends goes through the same rules:
 *
 * - a fresh `eventId`, the key the server de-duplicates on;
 * - the client's own clock, which is advisory (the server stamps its own receipt time);
 * - `platform` stated by the client, never left for the server to infer;
 * - `agent` absent when the client does not know who was thinking. Absent means "we do not know",
 *   and filling in the only agent a client supports would be a guess recorded as a fact (golden
 *   rule 7). The same for `site`, which only the browser extension knows;
 * - `visibleMs` in whole milliseconds, never below zero: the server drops an event whose visible time
 *   has a fraction, and a `view_threshold_met` dropped that way is a view nobody is paid for.
 *
 * Each field is copied by name, so an event carries these and nothing else, whatever else the object
 * passed in holds.
 */
export function makeAdEvent(fields: {
  type: AdEventType;
  adId: string;
  slateId: string;
  placement: PlacementId;
  platform: PlatformId;
  visibleMs?: number | undefined;
  agent?: AgentId | undefined;
  site?: SiteId | undefined;
  /** Only when the person switched them on: absent otherwise, never an empty object. */
  hints?: EventHints | undefined;
}): AdEvent {
  return {
    eventId: crypto.randomUUID(),
    type: fields.type,
    adId: fields.adId,
    slateId: fields.slateId,
    placement: fields.placement,
    platform: fields.platform,
    occurredAtClientMs: Date.now(),
    ...(fields.visibleMs !== undefined ? { visibleMs: Math.max(0, Math.round(fields.visibleMs)) } : {}),
    ...(fields.agent !== undefined ? { agent: fields.agent } : {}),
    ...(fields.site !== undefined ? { site: fields.site } : {}),
    ...(fields.hints !== undefined && Object.keys(fields.hints).length > 0 ? { hints: fields.hints } : {}),
  };
}

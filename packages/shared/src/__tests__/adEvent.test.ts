import { describe, it, expect } from 'vitest';
import { makeAdEvent } from '../client/adEvent.js';
import { AdEventSchema } from '../schemas.js';

const base = { type: 'view_tick', adId: 'ad-1', slateId: 'slate-1', placement: 'status-bar', platform: 'vscode' } as const;

describe('makeAdEvent', () => {
  it('gives every event a fresh id, the key the server de-duplicates on', () => {
    const first = makeAdEvent(base);
    const second = makeAdEvent(base);
    expect(first.eventId).not.toBe(second.eventId);
  });

  it('states the client it was made by', () => {
    expect(makeAdEvent({ ...base, platform: 'browser', placement: 'browser-chat-line' }).platform).toBe('browser');
  });

  it('leaves out what the caller does not know, rather than sending it empty', () => {
    const event = makeAdEvent({ ...base, visibleMs: undefined, agent: undefined });
    expect(event).not.toHaveProperty('visibleMs');
    expect(event).not.toHaveProperty('agent');
  });

  it('carries the visible time and the agent when the caller has them', () => {
    expect(makeAdEvent({ ...base, visibleMs: 1200, agent: 'claude-code' })).toMatchObject({
      visibleMs: 1200,
      agent: 'claude-code',
    });
  });

  it('carries the site when the browser extension knows it, and leaves it out otherwise', () => {
    const browser = { ...base, platform: 'browser', placement: 'browser-chat-line' } as const;
    expect(makeAdEvent({ ...browser, agent: 'claude-chat', site: 'claude.ai' })).toMatchObject({ agent: 'claude-chat', site: 'claude.ai' });
    expect(makeAdEvent({ ...browser, site: undefined })).not.toHaveProperty('site');
  });

  it('carries the opt-in hints only when there are some, and never an empty object for them', () => {
    const browser = { ...base, platform: 'browser', placement: 'browser-chat-line' } as const;
    const hints = { browser: 'edge', os: 'windows', language: 'en' } as const;
    const event = makeAdEvent({ ...browser, hints });
    expect(event.hints).toEqual(hints);
    expect(AdEventSchema.parse(event)).toEqual(event);
    expect(makeAdEvent({ ...browser, hints: undefined })).not.toHaveProperty('hints');
    expect(makeAdEvent({ ...browser, hints: {} })).not.toHaveProperty('hints');
  });

  it('sends visible time in whole milliseconds, never below zero, as the server accepts it', () => {
    // A fraction would make the server drop the event, a view_threshold_met included.
    expect(makeAdEvent({ ...base, visibleMs: 1200.6 }).visibleMs).toBe(1201);
    expect(makeAdEvent({ ...base, visibleMs: -3 }).visibleMs).toBe(0);
    expect(AdEventSchema.safeParse(makeAdEvent({ ...base, type: 'view_threshold_met', visibleMs: 5000.4 })).success).toBe(true);
  });

  /// Whatever else the object passed in holds stays behind: an event carries the named fields only.
  it('copies only the fields an event may carry, and always mints its own id', () => {
    const passedIn = { ...base, eventId: 'an-old-id', pageUrl: 'https://chat.example/c/123' };
    const event = makeAdEvent(passedIn);
    expect(event).not.toHaveProperty('pageUrl');
    expect(event.eventId).not.toBe('an-old-id');
  });

  it('builds an event the server accepts exactly as sent', () => {
    const event = makeAdEvent({ ...base, visibleMs: 1200, agent: 'claude-code' });
    expect(AdEventSchema.parse(event)).toEqual(event);
    const fromBrowser = makeAdEvent({
      ...base,
      platform: 'browser',
      placement: 'browser-chat-line',
      agent: 'gemini-chat',
      site: 'gemini.google.com',
    });
    expect(AdEventSchema.parse(fromBrowser)).toEqual(fromBrowser);
  });
});

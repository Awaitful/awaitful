/**
 * The client core: what every TypeScript client that shows ads shares - the VS Code extension today,
 * the browser extension next. It is its own subpath, `@awaitful/shared/client`, rather than part of
 * the main entry, so the server and the website never pull client code in; ESLint keeps them off it.
 */
export { HttpError, getJson, postJson } from './http.js';
export { SlateCache } from './slateCache.js';
export { KillswitchMonitor } from './killswitchMonitor.js';
export { SurfaceSession, type SessionBeacon, type SessionCreative } from './surfaceSession.js';
export { EventQueue, type EventStore } from './eventQueue.js';
export { makeAdEvent } from './adEvent.js';

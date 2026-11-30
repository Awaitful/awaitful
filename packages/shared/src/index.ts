export * from './constants.js';
export * from './types.js';
export * from './schemas.js';
export * from './notifications.js';
export * from './adCustomization.js';
export * from './syncedSettings.js';
export * from './payoutCorridors.js';
export * from './iconScale.js';

/*
 * `./wireframe.js` is deliberately NOT re-exported here. Import it as
 * `@awaitful/shared/wireframe`.
 *
 * It is a 10 KB string, and a barrel is a reachability edge, not a lazy reference: Rollup tree-shakes
 * once for the whole build, so as soon as ONE route used it through this file the edge survived, and
 * every entry that imports this barrel - which is every entry - was then judged to reach it. The
 * artwork landed in the common chunk that `index.html` modulepreloads, putting ~1.9 KB gzipped on the
 * anonymous landing page to draw a picture only `/install` shows. Its own subpath severs the edge.
 *
 * `./siteRecipes.js` (with the selector rule, `./plainSelector.js`) is not re-exported either, for the
 * same reason: import it as `@awaitful/shared/site-recipes`. Only the server, the admin Serving page and
 * the browser extension's background and build use it.
 */


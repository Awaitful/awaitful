import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// WxtVitest applies wxt.config.ts and backs `browser` with an in-memory fake, so storage and tabs
// behave as they would in an extension without one running. It does not apply that file's `vite`
// block, so the build-time server address is set here: a reserved test name, so no request a test
// makes can reach a real host.
export default defineConfig({
  plugins: [WxtVitest()],
  define: { __API_BASE_URL__: JSON.stringify('https://awaitful.test') },
});

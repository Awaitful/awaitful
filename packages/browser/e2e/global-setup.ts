import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { API_BASE_URL, BUILD_OUT_DIR } from './support';

/**
 * Builds the extension once for every test, as it ships (a production build, so the build's own checks
 * run on it too), but pointed at the stand-in server on this machine and written apart from `dist`.
 */
export default function globalSetup(): void {
  execFileSync('pnpm', ['exec', 'wxt', 'build'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, API_BASE_URL, BUILD_OUT_DIR },
    stdio: 'inherit',
  });
}

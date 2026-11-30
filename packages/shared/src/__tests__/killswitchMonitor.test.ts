import { afterEach, describe, expect, it, vi } from 'vitest';
import { KillswitchMonitor } from '../client/killswitchMonitor.js';

/** The server's answer to GET /v1/killswitch, for each check in turn. */
function serverSays(...answers: Array<{ killed: boolean; reason?: string }>) {
  const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => answers.shift() }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('KillswitchMonitor', () => {
  it('keeps the reason Awaitful gave for stopping, and forgets it when released', async () => {
    serverSays({ killed: true, reason: 'Paused while we fix a billing issue.' }, { killed: false });
    const monitor = new KillswitchMonitor('https://api.test', 'browser');
    const changes: boolean[] = [];
    monitor.onKillswitchChange(killed => changes.push(killed));

    expect(await monitor.check()).toBe(true);
    expect(monitor.reason).toBe('Paused while we fix a billing issue.');
    expect(await monitor.check()).toBe(false);
    expect(monitor.reason).toBeUndefined();
    expect(changes).toEqual([true, false]);
  });
});

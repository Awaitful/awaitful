import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { LINE_STATUS, readLineStatus, type LineStatus } from '../lib/lineStatus';

/**
 * What the popup reads about the line from the background (src/lib/lineStatus.ts): the background's
 * reply when it is the line's status, and null when it is anything else or the background is not there.
 */

const api = fakeBrowser as unknown as { runtime: { sendMessage: unknown } };

/** The background, answering the popup's question as `answer` does. */
function background(answer: () => Promise<unknown>) {
  const sendMessage = vi.fn(async (_message: unknown) => answer());
  api.runtime.sendMessage = sendMessage;
  return sendMessage;
}

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readLineStatus', () => {
  it("gives back the background's reply when it is the line's status", async () => {
    const status: LineStatus = {
      tabs: [
        { tabId: 3, site: 'claude.ai', state: 'held', reason: 'covered' },
        { tabId: 5, site: 'grok.com', state: 'answering', reason: 'another-tab' },
      ],
      killed: false,
      pendingEvents: 2,
      lastSend: { at: 1_761_220_000_000, result: 'server-error', status: 503 },
    };
    const sendMessage = background(async () => status);
    expect(await readLineStatus()).toEqual(status);
    expect(sendMessage.mock.calls).toEqual([[{ type: LINE_STATUS }]]);
  });

  it("gives null for a reply that is not the line's status", async () => {
    for (const reply of [
      undefined,
      null,
      'showing',
      3,
      [],
      {},
      { tabs: [], killed: false },
      { tabs: {}, killed: false, pendingEvents: 0 },
      { tabs: [], killed: 'no', pendingEvents: 0 },
      { tabs: [], killed: false, pendingEvents: '0' },
    ]) {
      background(async () => reply);
      expect(await readLineStatus(), JSON.stringify(reply)).toBeNull();
    }
  });

  it('gives null when the background cannot be reached, however the browser says so', async () => {
    background(() => Promise.reject(new Error('Could not establish connection. Receiving end does not exist.')));
    expect(await readLineStatus()).toBeNull();
    // A popup left open while the extension was updated: Chrome throws rather than failing the promise.
    api.runtime.sendMessage = vi.fn(() => {
      throw new Error('Extension context invalidated.');
    });
    expect(await readLineStatus()).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { storage } from 'wxt/utils/storage';
import { ELEMENT_CSS, LINE_CSS, roomCss } from '../background/lineStyles';
import { forgetTab, isWebAddress, LINE_SCRIPT, openLink, prepareTab, tellTab } from '../background/lineTabs';
import { effectiveSites } from '../background/siteRecipes';
import { LINE_HIDE, LINE_SHOW, type LineShowMessage } from '../line/messages';

/**
 * The background's reach into a chat tab for the line (src/background/lineTabs.ts): the line's script
 * and the page's part of its styles go into the tab's top frame and no other, the element's styles
 * once per page and a set of layouts' room styles once per page for each set, and a clicked line opens
 * a web address and nothing else, in a new tab beside the chat.
 */

const { 'claude.ai': claude, 'grok.com': grok } = effectiveSites();
/** Claude's room made elsewhere, as a correction from Awaitful would have it: a set of its own, with its own key. */
const corrected = { layoutKey: '0123abcd', layouts: [{ chatBox: ['main .box'], room: { target: 'main .dock', at: 'end' as const } }] };

const api = fakeBrowser as unknown as {
  scripting: { executeScript: unknown; insertCSS: unknown };
  tabs: { sendMessage: unknown; create: unknown };
};

/** The room styles' record a tab's page has, as the background keeps it. */
const recordOf = (tabId: number) => storage.getItem<string[]>(`session:lineSheets:${tabId}`);

/** A tab the line's script goes into, giving back these injection results. */
function chatTab(results: unknown[]) {
  const executeScript = vi.fn(async (_injection: unknown) => results);
  const insertCSS = vi.fn(async (_injection: unknown) => {});
  api.scripting.executeScript = executeScript;
  api.scripting.insertCSS = insertCSS;
  return { executeScript, insertCSS };
}

/** The top frame's result: whether the line just started there (src/line/run.ts), which is once per page. */
const said = (result: unknown) => [{ frameId: 0, documentId: 'page-1', result }];

const show: LineShowMessage = {
  type: LINE_SHOW,
  impression: 'imp-1',
  line: 'Ship your agent faster with Acme',
  kind: 'sponsored',
  link: true,
  debug: false,
  css: LINE_CSS,
  layoutKey: claude.layoutKey,
  layouts: [],
  dark: [],
  followsSystem: [],
};

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('prepareTab', () => {
  const top = { tabId: 7, frameIds: [0] };
  /** What a page was given, by the styles' own names. */
  const named = (calls: unknown[][]) =>
    calls.map(([injection]) => {
      const { css } = injection as { css: string };
      return css === ELEMENT_CSS ? 'element' : css === roomCss(claude.layoutKey, claude.layouts) ? 'claude room' : css === roomCss(corrected.layoutKey, corrected.layouts) ? 'corrected room' : css;
    });

  it("puts the line's script into the tab's top frame, and on a new page its element's styles and its set's room", async () => {
    const { executeScript, insertCSS } = chatTab(said(true));
    await prepareTab(7, claude);
    expect(executeScript.mock.calls).toEqual([[{ target: top, files: [LINE_SCRIPT] }]]);
    // As the browser's own styles, which neither the page's styles nor its content security policy reach.
    expect(insertCSS.mock.calls).toEqual([
      [{ target: top, css: ELEMENT_CSS, origin: 'USER' }],
      [{ target: top, css: roomCss(claude.layoutKey, claude.layouts), origin: 'USER' }],
    ]);
    expect(await recordOf(7)).toEqual([claude.layoutKey]);
  });

  it("inserts each set's room once per page, and a set that changed while the page was open its own, never the element's again", async () => {
    chatTab(said(true));
    await prepareTab(7, claude);
    const again = chatTab(said(false));
    await prepareTab(7, claude);
    expect(again.insertCSS).not.toHaveBeenCalled();
    // A correction arrived meanwhile: the page gets the new set's room, keyed to it; the old one's matches no line.
    await prepareTab(7, corrected);
    await prepareTab(7, corrected);
    await prepareTab(7, claude);
    expect(named(again.insertCSS.mock.calls)).toEqual(['corrected room']);
    expect(await recordOf(7)).toEqual([claude.layoutKey, corrected.layoutKey]);
  });

  it('starts over on a new page, which has none of what the last one had', async () => {
    chatTab(said(true));
    await prepareTab(7, claude);
    await prepareTab(7, corrected);
    const reloaded = chatTab(said(true));
    await prepareTab(7, claude);
    expect(named(reloaded.insertCSS.mock.calls)).toEqual(['element', 'claude room']);
    expect(await recordOf(7)).toEqual([claude.layoutKey]);
  });

  it('inserts no room for a set that makes none, and nothing again for it', async () => {
    const { insertCSS } = chatTab(said(true));
    await prepareTab(7, grok);
    expect(named(insertCSS.mock.calls)).toEqual(['element']);
    expect(await recordOf(7)).toEqual([grok.layoutKey]);
  });

  it("inserts the element's styles no second time where the line was already running or its script gave no word", async () => {
    for (const results of [said(false), said(undefined), []]) {
      fakeBrowser.reset();
      const { executeScript, insertCSS } = chatTab(results);
      await prepareTab(7, claude);
      expect(executeScript, JSON.stringify(results)).toHaveBeenCalledTimes(1);
      expect(named(insertCSS.mock.calls), JSON.stringify(results)).toEqual(['claude room']);
    }
  });

  it('passes on a page that refuses the script, so the line stays down there, and inserts and records nothing', async () => {
    const { executeScript, insertCSS } = chatTab([]);
    executeScript.mockRejectedValue(new Error('Cannot access contents of the page.'));
    await expect(prepareTab(7, claude)).rejects.toThrow('Cannot access contents of the page.');
    expect(insertCSS).not.toHaveBeenCalled();
    expect(await recordOf(7)).toBeNull();
  });

  it("keeps each tab's record apart, and forgets a tab's once it closes", async () => {
    chatTab(said(true));
    await prepareTab(7, claude);
    await prepareTab(9, corrected);
    await forgetTab(7);
    expect(await recordOf(7)).toBeNull();
    expect(await recordOf(9)).toEqual([corrected.layoutKey]);
  });
});

describe('tellTab', () => {
  it("tells the line in the tab's top frame alone", async () => {
    const sendMessage = vi.fn(async (_tabId: number, _message: unknown, _options: unknown) => true);
    api.tabs.sendMessage = sendMessage;
    await tellTab(7, show);
    await tellTab(7, { type: LINE_HIDE, impression: 'imp-1' });
    expect(sendMessage.mock.calls).toEqual([
      [7, show, { frameId: 0 }],
      [7, { type: LINE_HIDE, impression: 'imp-1' }, { frameId: 0 }],
    ]);
  });

  it('passes on a tab with no line to hear it, which the background takes as the page refusing', async () => {
    api.tabs.sendMessage = vi.fn(async () => {
      throw new Error('Could not establish connection. Receiving end does not exist.');
    });
    await expect(tellTab(7, show)).rejects.toThrow('Receiving end does not exist.');
  });
});

describe('openLink', () => {
  it('opens a web address in a new tab in front, beside the chat the line was in', async () => {
    const create = vi.fn(async (_properties: unknown) => ({}));
    api.tabs.create = create;
    await openLink('https://acme.example/landing?ref=awaitful', 7);
    await openLink('http://acme.example/', 9);
    expect(create.mock.calls).toEqual([
      [{ url: 'https://acme.example/landing?ref=awaitful', active: true, openerTabId: 7 }],
      [{ url: 'http://acme.example/', active: true, openerTabId: 9 }],
    ]);
  });

  it('opens nothing that is not a web address: no script, no data, no garbage', async () => {
    const create = vi.fn(async (_properties: unknown) => ({}));
    api.tabs.create = create;
    for (const url of ['javascript:alert(document.cookie)', 'data:text/html,<script>alert(1)</script>', 'not a link', '']) {
      await openLink(url, 7);
    }
    expect(create).not.toHaveBeenCalled();
  });
});

describe('isWebAddress', () => {
  it('says yes to an http or https address, in any case', () => {
    for (const url of ['https://acme.example/', 'http://acme.example/path?q=1#top', 'HTTPS://ACME.EXAMPLE/']) {
      expect(isWebAddress(url), url).toBe(true);
    }
  });

  it('says no to every other scheme, however it is spelled, and to what is not an address at all', () => {
    for (const url of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      // An address is read with its surrounding spaces and any tab or line break inside it dropped.
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<p>hi</p>',
      'blob:https://acme.example/0b1c',
      'file:///etc/hosts',
      'chrome://settings',
      'about:blank',
      'ftp://acme.example/',
      'acme.example',
      '//acme.example/',
      '',
    ]) {
      expect(isWebAddress(url), JSON.stringify(url)).toBe(false);
    }
  });
});

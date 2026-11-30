import { describe, expect, it } from 'vitest';
import { isPlainSelector, namesItsElement, selectorProbes, selectorProblem } from '../plainSelector.js';

/**
 * The one rule for every selector the browser extension uses, built in or sent by the server
 * (plainSelector.ts): a plain selector that asks a page only whether something is there. The browser
 * package holds its built-in selectors to it (packages/browser/src/__tests__), and keeps the ESLint copy
 * of the probes the same.
 */

describe('isPlainSelector', () => {
  it('takes tags, classes and whole attribute values, joined by spaces or >', () => {
    for (const selector of [
      'button',
      'input-area-v2',
      '.send-button.stop',
      '[data-turn-key]',
      'button[data-testid="stop-button"]',
      '[data-app-shell-active-page="true"] form button[aria-label="Stop"]',
      '[data-cds="ChatComposer"] > div',
      '[data-testid="chat-transcript-scroller"]>div',
      'button[aria-label="Stop model response"]',
      '[data-talvt-turn-state="in_progress"]',
      '[data-x=""]',
    ]) {
      expect(isPlainSelector(selector), selector).toBe(true);
    }
  });

  it('takes a label in any language: letters and marks of any script', () => {
    for (const label of ['Arrêter', '停止', 'रोकें', 'Parar a resposta do modelo', 'Остановить']) {
      expect(isPlainSelector(`button[aria-label="${label}"]`), label).toBe(true);
    }
  });

  it('turns away any other selector, however CSS would spell it', () => {
    for (const selector of [
      'a[href^="https://chatgpt.com/c/1"]',
      '[data-id*="x"]',
      '[lang|="en"]',
      'textarea:placeholder-shown',
      'textarea:PLACEHOLDER-SHOWN',
      'textarea:\\70laceholder-shown',
      'textarea:/**/placeholder-shown',
      '[aria-label=Stop/**/i]',
      'input:\\70\r\nlaceholder-shown',
      '[contenteditable]:focus',
      '[contenteditable]:-moz-focusring',
      'input:-webkit-autofill',
      'input:checked',
      'details:open',
      '[aria-label="stop" i]',
      '[aria-label="stop"i]',
      "[aria-label='stop']",
      'form:has(button)',
      'form:HAS(button)',
      'button:not(.send)',
      'html:lang(pt)',
      ':state(checked)',
      '#composer',
      'button, a',
      'a + b',
      'a ~ b',
      '*',
      '',
      ' button',
      'button ',
    ]) {
      expect(isPlainSelector(selector), selector).toBe(false);
    }
  });

  /**
   * A room's target becomes part of a stylesheet. Inside a quoted value a line break ends the CSS string
   * and the rest becomes rules of its own: this one, once allowed, blanked a whole chat site in Chromium.
   */
  it('refuses a value that could end the CSS string it is read in, and every control character', () => {
    for (const selector of [
      '[x="\n] } x { } * { display: none !important } a {"]',
      '[x="a\rb"]',
      '[x="a\fb"]',
      '[x="a\u0000b"]',
      '[x="a\u007fb"]',
      '[x="a\tb"]',
    ]) {
      expect(isPlainSelector(selector), JSON.stringify(selector)).toBe(false);
    }
  });

  it('joins compounds by ASCII spaces only: never a tab, a line break, a no-break space or U+2028', () => {
    for (const joint of ['\t', '\n', '\r', '\f', ' ', ' ', '　']) {
      expect(isPlainSelector(`form${joint}button`), JSON.stringify(joint)).toBe(false);
    }
    expect(isPlainSelector('form  button')).toBe(true);
  });

  it('keeps punctuation, addresses and paths out of values', () => {
    for (const selector of [
      'a[href="https://chatgpt.com/c/1"]',
      '[aria-label="Stop (Esc)"]',
      '[x="{}; /* */"]',
      '[data-path="/c/123"]',
      '[data-email="a@b.co"]',
      '[aria-label="Don\'t"]',
      '[x="a.b"]',
    ]) {
      expect(isPlainSelector(selector), selector).toBe(false);
    }
  });
});

describe('namesItsElement', () => {
  it('passes a selector whose element carries a class, a whole value or a data- attribute, or is a direct child of one', () => {
    for (const selector of [
      'button[data-testid="stop-button"]',
      '[data-app-shell-active-page="true"] [data-markdown-animated]',
      '.send-button.stop',
      'model-response .markdown[aria-busy="true"]',
      '[data-testid="chat-transcript-scroller"] > div',
      'input-container .input-area-container',
      '[data-markdown-copy="exclude"]',
    ]) {
      expect(namesItsElement(selector), selector).toBe(true);
    }
  });

  it('refuses a bare kind of element, reached any way but as a named parent\'s child, and a bare common attribute', () => {
    for (const selector of [
      'button',
      'div',
      'html.dark button',
      '[data-x="1"] div',
      'x > y > div',
      '[class]',
      '[id]',
      '[role]',
      '[aria-label]',
      '[data-x="1"] [class]',
      'main > [id]',
    ]) {
      expect(namesItsElement(selector), selector).toBe(false);
    }
  });

  it('is not fooled by a class or a combinator written inside a value', () => {
    expect(namesItsElement('[data-x="a b"] div')).toBe(false);
    expect(namesItsElement('[data-x="1"] > div')).toBe(true);
  });
});

describe('selectorProblem', () => {
  it('says nothing about a plain selector', () => {
    expect(selectorProblem('[data-cds="ChatComposer"] > div')).toBeUndefined();
  });

  it("says, in words, why a selector cannot be used", () => {
    const cases: Array<[string, string]> = [
      ['', 'is empty'],
      ['x'.repeat(201), 'is longer than 200 characters'],
      ['[x="\n"]', 'holds a line break or another control character'],
      ['a[href^="https://chatgpt.com"]', 'matches part of an attribute value'],
      ['textarea:placeholder-shown', 'tests what a person is doing'],
      ['form:has(button)', "uses a selector function or a browser's own pseudo-class"],
      ['[aria-label="stop" i]', 'uses a flag'],
      ['awaitful-line', "names the extension's own line"],
      ['html > awaitful-line[data-room]', "names the extension's own line"],
      ['[data-awaitful-key]', "names the extension's own line"],
      ['html > [data-awaitful-shown]', "names the extension's own line"],
      ['[data-awaitful-theme="dark"]', "names the extension's own line"],
      ['.awaitful-x', "names the extension's own line"],
      ['[aria-label="Awaitful"]', "names the extension's own line"],
      ["[aria-label='Stop']", 'uses a quote other than a straight double quote (")'],
      ['[aria-label=“Stop”]', 'uses a quote other than a straight double quote (")'],
      ['#composer', 'uses an id: write it as [id="..."]'],
      ['button, a', 'lists more than one selector: put each on its own line'],
      ['a + b', 'uses + or ~, which reach a neighbouring element'],
      ['*', 'uses *, which matches any element'],
      ['button:first-child', 'uses a pseudo-class'],
      ['[data-x=1]', 'has an attribute value outside straight double quotes'],
      ['[aria-label="Stop (Esc)"]', 'has an attribute value with punctuation: only letters, digits, spaces, _ and - may be in one'],
    ];
    for (const [selector, problem] of cases) expect(selectorProblem(selector), JSON.stringify(selector)).toBe(problem);
  });

  it('starts every answer in lower case, without a full stop, so it reads after a field and a line', () => {
    for (const selector of ['', '#a', '*', 'a:hover', '[a="b" i]', 'a + b', "[a='b']", 'x'.repeat(201)]) {
      const problem = selectorProblem(selector) ?? '';
      expect(problem, selector).toMatch(/^[a-z]/);
      expect(problem.endsWith('.'), selector).toBe(false);
    }
  });
});

describe('selectorProbes', () => {
  it('finds in any text the selector pieces that learn more than presence, however they are spelled', () => {
    for (const text of [
      'a[href^="https://chatgpt.com/c/1"]',
      'textarea:PLACEHOLDER-SHOWN',
      'textarea:\\70laceholder-shown',
      'textarea:/**/placeholder-shown',
      '[contenteditable]:-moz-focusring',
      'input:-webkit-autofill',
      '[aria-label="stop"i]',
      'form:HAS(button)',
      'html:lang(pt)',
      // A comment parts a value from its flag; a line break after an escape counts once, CR-LF too.
      '[aria-label=Stop/**/i]',
      'input:\\70\r\nlaceholder-shown',
    ]) {
      expect(selectorProbes(text), text).not.toEqual([]);
    }
  });

  it('finds none in ordinary text', () => {
    for (const text of ['awaitful:answer-state', 'visibilitychange', 'The unlisted script "answer-watch" crashed on startup!']) {
      expect(selectorProbes(text), text).toEqual([]);
    }
  });
});

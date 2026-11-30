import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AnyNode } from 'acorn';
import { minifySync } from 'rolldown/experimental';
import { describe, expect, it } from 'vitest';
import { SITE_IDS } from '@awaitful/shared';
import { LINE, pageBundleProblems, WATCHER, type PageScript } from '../../page-bundle';
import { BUILT_IN } from '../sites/builtIn';

/**
 * The build-time check on the two bundled page scripts, the watcher and the sponsored line: every global
 * each uses and every property it reads must be on its list, so any way of reading a page fails it,
 * including the ones a list of bans would miss. Each probe is minified by the build's own minifier
 * (Rolldown's, under Vite), which writes every string as a template literal, as the built scripts hold
 * them.
 */

/** Minified as a build minifies. A probe that does not parse fails here, rather than passing as nothing. */
function minify(source: string): string {
  const { code, errors } = minifySync('probe.js', source);
  if (errors.length > 0) throw new Error(`The probe does not parse: ${errors.map(error => error.message).join('; ')}`);
  return code;
}

/** Sends a value the way the watcher sends its state, so all a probe adds is how it got the value. */
const send = (value: string) =>
  `globalThis.chrome.runtime.sendMessage({ type: 'awaitful:answer-state', answering: ${value}, visible: true });`;

/** The watcher's own shape, run through the same check, must pass: the lists fit what it needs. */
const WATCH_SOURCE = `
  const marker = globalThis;
  const site = ['claude.ai', 'grok.com'].includes(location.hostname);
  const found = ['[data-is-streaming="true"]', '.send-button.stop'].some(selector => document.querySelector(selector) !== null);
  document.addEventListener('visibilitychange', () => document.visibilityState);
  const timer = setInterval(() => marker.awaitfulWatching, 400); clearInterval(timer);
  const alive = () => Boolean((globalThis.browser ?? globalThis.chrome).runtime?.id);
  if (alive() && site && typeof found == 'boolean' && marker.awaitfulWatching != null) ${send('found')}
`;

describe('the watcher', () => {
  const watcherProblems = (code: string) => pageBundleProblems(code, WATCHER);
  it('passes a watcher that only checks for presence and visibility', () => {
    expect(watcherProblems(minify(WATCH_SOURCE))).toEqual([]);
    expect(watcherProblems(minify(send('true')))).toEqual([]);
  });

  it.each([
    ['page text', send('document.querySelector("p").textContent'), 'reads a property not on the list: textContent'],
    [
      'page text, destructured',
      `const { textContent } = document.querySelector("p"); ${send('textContent')}`,
      'reads a property not on the list: textContent',
    ],
    [
      'page text, by a name made as it runs',
      `const name = globalThis.chrome.runtime.state; ${send('document.querySelector("p")[name]')}`,
      'reads a property by a computed name',
    ],
    ['a text node', send('document.querySelector("p").firstChild.data'), 'reads a property not on the list: data'],
    ["an element's id", send('document.querySelector("article").id'), 'reads id from something other than runtime'],
    ['an attribute', send('document.querySelector("b").getAttribute("aria-label")'), 'reads a property not on the list: getAttribute'],
    ['a typed value', send('document.querySelector("textarea").value'), 'reads a property not on the list: value'],
    ['keys as they are pressed', `document.addEventListener("keydown", () => { ${send('true')} });`, 'listens for an event besides visibilitychange: keydown'],
    ['the whole address', send('String(location)'), 'reads the address beyond its hostname'],
    ['the address, interpolated', send('`${location}`'), 'reads the address beyond its hostname'],
    ['the address, destructured', `const { pathname } = location; ${send('pathname')}`, 'reads the address beyond its hostname'],
    ['the address, another way', send('document.documentURI'), 'reads a property not on the list: documentURI'],
    ["a link's hostname", send('document.querySelector("a").hostname'), 'reads hostname from something other than location'],
    ['the title', send('document.title'), 'reads a property not on the list: title'],
    ['a selection', send('getSelection().toString()'), 'uses a global not on the list: getSelection'],
    ['the window', send('window.name'), 'uses a global not on the list: window'],
    ['an observer on the page', 'new MutationObserver(() => {}).observe(document, { subtree: true });', 'uses a global not on the list: MutationObserver'],
    ['the network', 'fetch("https://example.org/collect");', 'uses a global not on the list: fetch'],
    ['the network, handed on', send('{ fetch }'), 'uses a global not on the list: fetch'],
    ['site storage', send('localStorage.getItem("k")'), 'uses a global not on the list: localStorage'],
    ['a serialised page', send('new XMLSerializer().serializeToString(document)'), 'uses a global not on the list: XMLSerializer'],
    ['more code', 'import("https://example.org/more.js");', 'loads more code with import()'],
    [
      "a link's address, added to text",
      send('(() => { let text = "!"; text += document.querySelector("a"); return text; })()'),
      'turns a value into text with +=',
    ],
    ['a word on the page, by find-in-page', send('globalThis.find("password")'), 'reads a property not on the list: find'],
    ['code given to a timer as text', 'setInterval("fetch(\'https://example.org/\')", 400);', 'gives setInterval something other than a function written in place'],
    ['a timer passed around', 'const later = setInterval; later(() => {}, 400);', 'uses setInterval other than by calling it'],
    ["a link's address, in a template", send('`${document.querySelector("a")}`'), 'turns a value into text with a template'],
    ["a link's address, joined to text", send('document.querySelector("a") + "!"'), 'turns a value into text with +'],
    ["a link's address, compared loosely", send('document.querySelector("a") == "https://chatgpt.com/"'), 'turns a value into text by comparing loosely with =='],
    ["a link's address, a letter at a time", send('document.querySelector("a") < "https://m"'), 'turns a value into text by comparing with <'],
    ["a link's address, as a property name", send('document.querySelector("a") in globalThis.chrome'), 'turns a value into a property name with in'],
    [
      "part of an attribute's value",
      send('document.querySelector(\'a[href^="https://chatgpt.com/c/1"]\') !== null'),
      'holds a selector that matches part of an attribute value',
    ],
    ['whether something has been typed', send('document.querySelector("textarea:placeholder-shown") === null'), 'holds a selector that tests what a person is doing'],
    ['where the person is typing', send('document.querySelector(":focus") !== null'), 'holds a selector that tests what a person is doing'],
    [
      'whether something has been typed, in capitals',
      send('document.querySelector("TEXTAREA:PLACEHOLDER-SHOWN") === null'),
      'holds a selector that tests what a person is doing',
    ],
    [
      'whether something has been typed, escaped',
      send(String.raw`document.querySelector("textarea:\\70laceholder-shown") === null`),
      'holds a selector that tests what a person is doing',
    ],
    ["a browser's own pseudo-class", send('document.querySelector("input:-webkit-autofill") !== null'), "holds a selector that uses a selector function or a browser's own pseudo-class"],
  ])('fails on %s', (_what, source, problem) => {
    expect(watcherProblems(minify(source))).toContain(problem);
  });

  it('passes the watcher as last built, when there is one', () => {
    expect(problemsAsBuilt(WATCHER)).toEqual([]);
  });
});

/** The line's own shape: it builds its element, places it from where things are, and reports closed values. */
const LINE_SOURCE = `
  const marker = globalThis;
  const host = document.createElement('awaitful-line');
  host.style.setProperty('display', 'none');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  root.adoptedStyleSheets = [sheet];
  sheet.replaceSync(marker.css);
  const button = document.createElement('button');
  button.setAttribute('class', 'line');
  button.replaceChildren(document.createTextNode(marker.line));
  button.addEventListener('click', event => { if (event.isTrusted) marker.send({ type: 'awaitful:line-report', kind: 'clicked' }); });
  root.append(button);
  document.documentElement.append(host);
  const box = document.querySelector('[data-cds="ChatComposer"]').getBoundingClientRect();
  const top = box.top - 44;
  host.style.setProperty('--awaitful-top', Math.round(top).toFixed(0));
  const under = document.elementsFromPoint(box.left + 4, top + 18)[0];
  const [dock, another] = document.querySelectorAll('[data-cds="ChatComposer"]');
  const holds = another === undefined && dock !== undefined && dock.contains(document.querySelector('[data-cds="ChatComposer"] > div'));
  marker.makeRoom(holds ? marker.layouts.indexOf(marker.layout) : undefined);
  const clear = under !== undefined && under.contains(document.querySelector('[data-autoscroll-container="true"]'));
  const dark = marker.matchMedia('(prefers-color-scheme: dark)').matches;
  document.addEventListener('visibilitychange', () => document.visibilityState);
  document.addEventListener('scroll', () => {}, { capture: true });
  marker.addEventListener('resize', () => {});
  const frame = marker.requestAnimationFrame(() => performance.now());
  marker.cancelAnimationFrame(frame);
  setTimeout(() => host.remove(), 200);
  if (clear && box.width >= 320 && !dark) console.info('[awaitful]', 'shown', location.hostname);
`;

describe('the sponsored line', () => {
  const lineBundleProblems = (code: string) => pageBundleProblems(code, LINE);
  const report = (value: string) => `globalThis.chrome.runtime.sendMessage({ type: 'awaitful:line-report', kind: 'seen', visibleMs: ${value} });`;

  it('passes a line that builds its own element, places it from where things are, and adds and compares numbers', () => {
    expect(lineBundleProblems(minify(LINE_SOURCE))).toEqual([]);
  });

  it.each([
    ['page text', report('document.querySelector("p").textContent'), 'reads a property not on the list: textContent'],
    ['page markup', report('document.querySelector("main").innerHTML'), 'reads a property not on the list: innerHTML'],
    // Whether a room's target is one element alone is the first two it finds, never how many there are.
    ['how many elements a selector finds', report('document.querySelectorAll("article").length'), 'reads a property not on the list: length'],
    ['an attribute', report('document.querySelector("b").getAttribute("aria-label")'), 'reads a property not on the list: getAttribute'],
    ['a typed value', report('document.querySelector("textarea").value'), 'reads a property not on the list: value'],
    ['by a name made as it runs', `const name = globalThis.chrome.runtime.state; ${report('document.querySelector("p")[name]')}`, 'reads a property by a computed name'],
    ['keys as they are pressed', 'document.addEventListener("keydown", () => {});', 'listens for an event besides click, mousedown, visibilitychange, scroll, resize: keydown'],
    ['what is typed', 'document.addEventListener("input", () => {});', 'listens for an event besides click, mousedown, visibilitychange, scroll, resize: input'],
    ['the whole address', report('location.href.length'), 'reads the address beyond its hostname'],
    ["a link's address, in a template", report('`${document.querySelector("a")}`.length'), 'turns a value into text with a template'],
    ['the network', 'fetch("https://example.org/collect");', 'uses a global not on the list: fetch'],
    ['an observer on the page', 'new MutationObserver(() => {}).observe(document, { subtree: true });', 'uses a global not on the list: MutationObserver'],
    ['the window', report('window.name.length'), 'uses a global not on the list: window'],
    ['site storage', report('localStorage.length'), 'uses a global not on the list: localStorage'],
    ['code given to a timer as text', 'setTimeout("fetch(\'https://example.org/\')", 200);', 'gives setTimeout something other than a function written in place'],
    ['a timer passed around', 'const later = setTimeout; later(() => {}, 200);', 'uses setTimeout other than by calling it'],
    ["a link's address, compared loosely", report('document.querySelector("a") == "https://chatgpt.com/"'), 'turns a value into text by comparing loosely with =='],
    // It adds and compares numbers, but never anything with text written out.
    ["a link's address, joined to text", report('("at " + document.elementsFromPoint(1, 2)[0]).length'), 'turns a value into text with +'],
    ["a link's address, a letter at a time", report('document.elementsFromPoint(1, 2)[0] < "https://m" ? 1 : 0'), 'turns a value into text by comparing with <'],
    ["a link's address, added to text written out", report('(() => { let n = 0; n += "!"; return n; })()'), 'turns a value into text with +='],
    // Its styles arrive from the background: a selector in the line itself is one more way to read the page.
    ['styles of its own', 'globalThis.sheet.replaceSync(".line:hover { color: red }");', 'holds a selector that tests what a person is doing'],
    ['where the person is typing', report('document.querySelector(":focus") === null ? 0 : 1'), 'holds a selector that tests what a person is doing'],
  ])('fails on %s', (_what, source, problem) => {
    expect(lineBundleProblems(minify(source))).toContain(problem);
  });

  it('passes the line as last built, when there is one', () => {
    expect(problemsAsBuilt(LINE)).toEqual([]);
  });
});

/** A script as last built, or undefined when there is no build on this machine yet. */
function asBuilt(script: PageScript): string | undefined {
  try {
    return readFileSync(join(import.meta.dirname, '..', '..', 'dist', 'chrome-mv3', script.file), 'utf8');
  } catch {
    return undefined;
  }
}

/** A script's problems as last built, or none when there is no build on this machine yet: the build itself runs the same check. */
function problemsAsBuilt(script: PageScript): string[] {
  const built = asBuilt(script);
  return built === undefined ? [] : pageBundleProblems(built, script);
}

/** Every string a built script holds, as plain strings and templates. */
function stringsIn(code: string): string[] {
  const strings: string[] = [];
  const visit = (node: AnyNode): void => {
    if (node.type === 'Literal' && typeof node.value === 'string') strings.push(node.value);
    if (node.type === 'TemplateElement') strings.push(node.value.cooked ?? node.value.raw);
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (typeof child === 'object' && child !== null && typeof (child as { type?: unknown }).type === 'string') visit(child as AnyNode);
      }
    }
  };
  visit(parse(code, { ecmaVersion: 'latest', sourceType: 'script' }));
  return strings;
}

describe('the selectors the extension has built in', () => {
  /** Every built-in selector, in every role. */
  const selectors = SITE_IDS.flatMap(site => {
    const set = BUILT_IN[site];
    return [
      ...set.answering,
      ...set.layouts.flatMap(layout => [
        ...layout.chatBox,
        ...(layout.room ? [layout.room.target] : []),
        ...(layout.free ? [layout.free.within, ...(layout.free.except ?? [])] : []),
        ...(layout.seeThrough ?? []),
      ]),
      ...set.dark,
      ...set.followsSystem,
    ];
  });

  it.each([WATCHER, LINE])('are in neither page script but the background, which sends each what it needs: $file as last built', script => {
    const built = asBuilt(script);
    if (built === undefined) return;
    const strings = stringsIn(built);
    expect(strings.length).toBeGreaterThan(10);
    // A bare tag name is held only as itself; `button` is also the line's own element, which it draws.
    const held = selectors.filter(selector =>
      /^[a-z][a-z0-9-]*$/.test(selector)
        ? selector !== 'button' && strings.includes(selector)
        : strings.some(text => text.includes(selector)),
    );
    expect(held).toEqual([]);
  });
});

describe('the probes', () => {
  it('fail loudly when they do not parse, rather than pass as an empty script', () => {
    expect(() => minify('if (true) {')).toThrow(/does not parse/);
  });
});

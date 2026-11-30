import {
  parse,
  type AnyNode,
  type BinaryExpression,
  type CallExpression,
  type Identifier,
  type MemberExpression,
} from 'acorn';
import { selectorProbes } from '@awaitful/shared/site-recipes';

/**
 * The last check on the two scripts that run on AI chat sites: the watcher (src/entrypoints/answer-watch.ts)
 * and the sponsored line (src/entrypoints/answer-line.ts). Every build parses each as built, everything
 * it imports included, and fails if it reaches for anything its list below does not name: each global
 * it uses, each property it reads or sets and each key it destructures, whatever object it is on. A new
 * one has to be added here, by hand, where a reviewer sees it. Only a script's own variables, which the
 * minifier renames, go unlisted. It also refuses the ways a value turns into text (`${link}` gives a
 * link's address), selectors that learn more than presence (packages/shared/src/plainSelector.ts), and timers given code
 * as text.
 *
 * An allowlist rather than a list of bans, because a page can be read in more ways than any ban list
 * names. It works on names and shapes, so it catches mistakes rather than proving that no way around it
 * exists: both scripts are also kept small enough to read in full.
 */

/** What one page script may use. */
export interface PageScript {
  /** The built file. */
  file: string;
  /** What the script does, as the build's error says it. */
  purpose: string;
  /** The globals it uses. `location` is checked on its own: its hostname alone. */
  globals: ReadonlySet<string>;
  /** The properties it reads or sets, on any object. */
  properties: ReadonlySet<string>;
  /** Properties it may read on one object only, because anywhere else they read the page. */
  onlyOn: Readonly<Record<string, string>>;
  /** The events it listens for. */
  events: ReadonlySet<string>;
  /** Timers it may start, always with a function written in place: given text, a timer runs it as code. */
  timers: ReadonlySet<string>;
  /**
   * Whether it may add and compare. Either turns a value into text first when it is not a number, and a
   * link turned into text is its address, so the watcher, which only asks whether something is there,
   * does neither. The line places itself on screen, which takes arithmetic, so it may add and compare,
   * but never with text written in its code: `'at ' + element` is refused as surely as a template. Two
   * of its own variables added together are left to review, and the background rebuilds every report
   * it sends from closed values.
   */
  arithmetic: boolean;
}

/** The page's own hostname, not a link's; the extension's own id, not an element's. */
const ONLY_ON: Readonly<Record<string, string>> = { hostname: 'location', id: 'runtime' };

/** The language's own, and WXT's wrapper for a plain script. */
const LANGUAGE = ['isArray', 'includes', 'some', 'then', 'catch', 'main', 'error'];
/** The extension's own runtime: messages to and from its own scripts, nothing else. */
const RUNTIME = ['browser', 'chrome', 'runtime', 'sendMessage', 'onMessage', 'addListener', 'removeListener'];

export const WATCHER: PageScript = {
  file: 'answer-watch.js',
  purpose: 'The page watcher (answer-watch.js) must only check for presence',
  globals: new Set(['globalThis', 'document', 'Array', 'Promise', 'setInterval', 'clearInterval']),
  properties: new Set([
    // The page: whether a marker is there, and whether the tab is in view. Never `find`: on the page's
    // window, find() searches the page's text.
    'querySelector', 'visibilityState', 'addEventListener', 'removeEventListener',
    ...RUNTIME,
    ...LANGUAGE,
    // The watcher's own: its site table, its state and its messages. `type` is its messages' field; read
    // from an element it would give a control's kind, such as "submit", never what the page says. Its
    // markers arrive in the background's reply (`markers`), and `watchFor` takes them.
    'alive', 'answering', 'awaitfulWatching', 'current', 'doc', 'look', 'lookEveryMs', 'marker', 'markers', 'matches',
    'mayWatch', 'onChange', 'onVisibility', 'options', 'pageHostname', 'running', 'selectors', 'send', 'set',
    'site', 'sites', 'start', 'state', 'stop', 'timer', 'type', 'visible', 'watchFor',
  ]),
  onlyOn: ONLY_ON,
  events: new Set(['visibilitychange']),
  timers: new Set(['setInterval']),
  arithmetic: false,
};

export const LINE: PageScript = {
  file: 'answer-line.js',
  purpose: 'The sponsored line (answer-line.js) must only read where things are and whether they are there',
  // `Array` for `Array.isArray`, to check the shape of the layouts each show brings.
  globals: new Set(['globalThis', 'document', 'Array', 'Promise', 'Math', 'performance', 'console', 'setTimeout', 'CSSStyleSheet', 'Set']),
  properties: new Set([
    // Where things are: the chat box, the line's own place, the window's height, and which element the
    // page's own hit testing finds at a point. Whether something is there, as the watcher asks it, and
    // whether a room's target is one element alone: the first two it finds (`querySelectorAll`), never
    // how many (`length` is not here).
    'getBoundingClientRect', 'left', 'top', 'bottom', 'width', 'height', 'innerHeight',
    'elementsFromPoint', 'contains', 'closest', 'isConnected', 'querySelector', 'querySelectorAll', 'visibilityState',
    'matchMedia', 'matches',
    'addEventListener', 'removeEventListener', 'requestAnimationFrame', 'cancelAnimationFrame', 'isTrusted',
    // Its own element, built node by node and styled by the stylesheet the background inserts. It sets
    // these on what it made; nothing here reads what the page made.
    'documentElement', 'createElement', 'createElementNS', 'createTextNode', 'attachShadow', 'append',
    'replaceChildren', 'remove', 'setAttribute', 'removeAttribute', 'toggleAttribute', 'style', 'setProperty',
    // The styles inside its shadow root, which arrive from the background (`css`) as text and are
    // adopted as a stylesheet it constructs: the bundle itself holds none.
    'adoptedStyleSheets', 'replaceSync', 'css', 'preventDefault',
    ...RUNTIME,
    ...LANGUAGE,
    // `indexOf` finds a layout's place in its own set, which names the one the room is made in.
    'now', 'round', 'ceil', 'max', 'toFixed', 'startsWith', 'info', 'log', 'has', 'add', 'map', 'indexOf',
    // The line's own: its messages, the layouts each show brings, and its state. Each show's set is in
    // flat fields: never `slot` or `version`, which a page's elements answer with their own attributes
    // (`Element.slot`, `HTMLHtmlElement.version`).
    'alive', 'awaitfulLine', 'box', 'brand', 'chatBox', 'checkedAt', 'clickedAt', 'dark', 'debug', 'doc', 'due',
    'element', 'except', 'fill', 'followsSystem', 'frame', 'free', 'held', 'icon', 'impression', 'kind', 'layout', 'layoutKey',
    'layouts', 'line', 'link', 'makeRoom', 'marker', 'over', 'pageHostname', 'place', 'placed', 'reason', 'room', 'roomFailed', 'roomOpen',
    'send', 'seeThrough', 'setRoom', 'setShown', 'setTheme', 'show', 'shown', 'site', 'target', 'trial', 'type', 'under',
    'unreported', 'view', 'watched', 'within',
  ]),
  onlyOn: ONLY_ON,
  // `mousedown` only to keep the keyboard in the chat box (draw.ts): its default is prevented, nothing of it read.
  events: new Set(['click', 'mousedown', 'visibilitychange', 'scroll', 'resize']),
  timers: new Set(['setTimeout']),
  arithmetic: true,
};

/** Everything a page script's bundle should not contain, judged by its own list: an empty list when it is right. */
export function pageBundleProblems(code: string, script: PageScript): string[] {
  const problems = new Set<string>();
  const all = [...nodes(parse(code, { ecmaVersion: 'latest', sourceType: 'script' }))];
  const own = declaredNames(all.map(([node]) => node));

  for (const [node, parent] of all) {
    switch (node.type) {
      case 'MemberExpression':
        readsProperty(node, script, problems);
        break;
      case 'ObjectPattern':
        // `const { textContent } = node` reads as surely as `node.textContent`.
        for (const property of node.properties) {
          if (property.type !== 'Property') continue;
          const name = staticName(property.key, property.computed);
          if (name === undefined) problems.add('destructures a property by a computed name');
          else if (!script.properties.has(name)) problems.add(`reads a property not on the list: ${name}`);
        }
        break;
      case 'CallExpression':
        listensFor(node, script, problems);
        timesWith(node, script, problems);
        break;
      case 'Identifier':
        if (isReference(node, parent) && !own.has(node.name)) usesGlobal(node, parent, script, problems);
        break;
      case 'BinaryExpression':
        turnsIntoText(node, script, problems);
        break;
      case 'AssignmentExpression':
        if (node.operator === '+=' && (!script.arithmetic || isText(node.right))) problems.add('turns a value into text with +=');
        break;
      case 'TemplateLiteral':
        if (node.expressions.length > 0) problems.add('turns a value into text with a template');
        break;
      case 'Literal':
        if (typeof node.value === 'string') probesThePage(node.value, problems);
        break;
      case 'TemplateElement':
        probesThePage(node.value.cooked ?? node.value.raw, problems);
        break;
      case 'ImportExpression':
        problems.add('loads more code with import()');
        break;
    }
  }
  return [...problems];
}

function readsProperty(member: MemberExpression, script: PageScript, problems: Set<string>): void {
  if (member.computed) {
    // `list[0]` is fine. `node[name]` could be any property at all.
    const index = member.property;
    if (!(index.type === 'Literal' && typeof index.value === 'number')) problems.add('reads a property by a computed name');
    return;
  }
  if (member.property.type !== 'Identifier') return; // A class's #private field is its own.
  const name = member.property.name;
  const only = script.onlyOn[name];
  if (only !== undefined) {
    if (objectName(member.object) !== only) problems.add(`reads ${name} from something other than ${only}`);
  } else if (!script.properties.has(name)) {
    problems.add(`reads a property not on the list: ${name}`);
  }
}

function listensFor(call: CallExpression, script: PageScript, problems: Set<string>): void {
  const callee = call.callee;
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return;
  if (callee.property.name !== 'addEventListener' && callee.property.name !== 'removeEventListener') return;
  const event = stringValue(call.arguments[0]);
  if (event === undefined || !script.events.has(event)) {
    problems.add(`listens for an event besides ${[...script.events].join(', ')}: ${event ?? 'a computed one'}`);
  }
}

function timesWith(call: CallExpression, script: PageScript, problems: Set<string>): void {
  if (call.callee.type !== 'Identifier' || !script.timers.has(call.callee.name)) return;
  const callback = call.arguments[0];
  if (callback?.type !== 'ArrowFunctionExpression' && callback?.type !== 'FunctionExpression') {
    problems.add(`gives ${call.callee.name} something other than a function written in place`);
  }
}

/**
 * Comparing or joining an element to text turns it into text first, and a link turned into text is its
 * address. Strict comparisons do not convert, and neither does `== null` or a `typeof` check.
 */
function turnsIntoText(node: BinaryExpression, script: PageScript, problems: Set<string>): void {
  // A script that may do arithmetic still never adds or compares anything with text written out.
  const withText = isText(node.left) || isText(node.right);
  switch (node.operator) {
    case '+':
      if (!script.arithmetic || withText) problems.add('turns a value into text with +');
      break;
    case '<':
    case '>':
    case '<=':
    case '>=':
      if (!script.arithmetic || withText) problems.add(`turns a value into text by comparing with ${node.operator}`);
      break;
    case '==':
    case '!=':
      if (![node.left, node.right].some(side => isNullish(side) || isTypeof(side))) {
        problems.add(`turns a value into text by comparing loosely with ${node.operator}`);
      }
      break;
    case 'in':
      if (stringValue(node.left) === undefined) problems.add('turns a value into a property name with in');
      break;
  }
}

/**
 * No string in a page script may hold a selector piece that learns more than whether something is
 * there, however it is spelled (packages/shared/src/plainSelector.ts).
 */
function probesThePage(text: string, problems: Set<string>): void {
  for (const problem of selectorProbes(text)) problems.add(`holds a selector that ${problem}`);
}

function usesGlobal(id: Identifier, parent: AnyNode | undefined, script: PageScript, problems: Set<string>): void {
  if (script.timers.has(id.name) && !(parent?.type === 'CallExpression' && parent.callee === id)) {
    // Passed around, it could be called with text; called right here, its callback is checked.
    problems.add(`uses ${id.name} other than by calling it`);
    return;
  }
  if (script.globals.has(id.name)) return;
  if (id.name === 'location') {
    // The address is read for its hostname alone.
    const forHostname =
      parent?.type === 'MemberExpression' && parent.object === id && staticName(parent.property, parent.computed) === 'hostname';
    if (!forHostname) problems.add('reads the address beyond its hostname');
    return;
  }
  problems.add(`uses a global not on the list: ${id.name}`);
}

/** Every node in the tree, each with the node it sits in. */
function* nodes(node: AnyNode, parent?: AnyNode): Generator<[AnyNode, AnyNode | undefined]> {
  yield [node, parent];
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) yield* nodes(child, node);
    }
  }
}

function isNode(value: unknown): value is AnyNode {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

/** The names the script declares for itself: its variables, functions, classes and parameters. */
function declaredNames(all: readonly AnyNode[]): Set<string> {
  const names = new Set<string>();
  const bind = (pattern: AnyNode | null | undefined): void => {
    switch (pattern?.type) {
      case 'Identifier':
        names.add(pattern.name);
        break;
      case 'ObjectPattern':
        for (const property of pattern.properties) bind(property.type === 'RestElement' ? property.argument : property.value);
        break;
      case 'ArrayPattern':
        for (const element of pattern.elements) bind(element);
        break;
      case 'AssignmentPattern':
        bind(pattern.left);
        break;
      case 'RestElement':
        bind(pattern.argument);
        break;
    }
  };
  for (const node of all) {
    switch (node.type) {
      case 'VariableDeclarator':
        bind(node.id);
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (node.type !== 'ArrowFunctionExpression') bind(node.id);
        for (const param of node.params) bind(param);
        break;
      case 'ClassDeclaration':
      case 'ClassExpression':
        bind(node.id);
        break;
      case 'CatchClause':
        bind(node.param);
        break;
    }
  }
  return names;
}

/** Whether a name is used as a variable, rather than as a property name, a key or a label. */
function isReference(id: Identifier, parent: AnyNode | undefined): boolean {
  switch (parent?.type) {
    case 'MemberExpression':
      return parent.object === id || parent.computed;
    case 'Property':
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return parent.key !== id || parent.computed;
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'MetaProperty':
      return false;
    default:
      return true;
  }
}

/** `null`, `undefined` or `void 0`: the one thing `==` may compare with, since it converts nothing. */
function isNullish(node: AnyNode): boolean {
  if (node.type === 'Literal') return node.value === null;
  if (node.type === 'Identifier') return node.name === 'undefined';
  return node.type === 'UnaryExpression' && node.operator === 'void';
}

function isTypeof(node: AnyNode): boolean {
  return node.type === 'UnaryExpression' && node.operator === 'typeof';
}

/** Text written in the code: a string, or a template (which the minifier writes every string as). */
function isText(node: AnyNode): boolean {
  return (node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral';
}

/** The name an object goes by: `location`, or the last part of `browser.runtime`. */
function objectName(node: AnyNode): string | undefined {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression') return staticName(node.property, node.computed);
  return undefined;
}

/** A property or key's name when it is written out: `a.b`, `{ b: c }`, `{ 'b': c }`. */
function staticName(key: AnyNode, computed: boolean): string | undefined {
  if (!computed && key.type === 'Identifier') return key.name;
  return stringValue(key);
}

/** A string written out in full, as a plain or a template literal. */
function stringValue(node: AnyNode | undefined): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

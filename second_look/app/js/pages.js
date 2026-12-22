// Web pages written by a model: finding them in an answer, opening them safely and trying them out.

import { nodesOf } from './code-check.js';
import { pageHook } from './page-hook.js';
import { pageTester } from './page-tester.js';
import { count, findFences, formatDuration } from './text.js';

// ---------------------------------------------------------------- finding pages

const IS_PAGE = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;

/** True for a code block that holds a whole web page, going by its language and its code. */
export function isPage(lang, code) {
  return /^(html?|xhtml|xml|)$/.test(lang) && IS_PAGE.test(code);
}

/**
 * The last complete web page in an answer, or null.
 * If the answer has the page, its styles and its scripts in separate blocks, they are put together.
 */
export function findPage(answer) {
  const fences = findFences(answer);
  const whole = (fence) => fence.closed || /<\/html>\s*$/i.test(fence.code);
  const fence = fences.findLast((item) => isPage(item.lang, item.code) && whole(item));
  if (!fence) return null;
  const html = joinFiles(fence.code, fences.filter((item) => item.closed));
  return { html, fence, joined: html !== fence.code };
}

function joinFiles(html, fences) {
  const code = (pattern) => fences.filter((fence) => pattern.test(fence.lang)).map((fence) => fence.code).join('\n');
  let styles = code(/^css$/);
  let scripts = code(/^(js|javascript|mjs)$/);
  if (styles) {
    html = html.replace(/<link\b[^>]*>/gi, (tag) => {
      if (!/\brel\s*=\s*["']?stylesheet/i.test(tag) || !isLocalFile(attribute(tag, 'href'))) return tag;
      const block = styles && `<style>\n${styles}\n</style>`;
      styles = '';
      return block;
    });
  }
  if (scripts) {
    let last = '';
    html = html.replace(/<script\b([^>]*)>\s*<\/script\s*>/gi, (tag) => {
      if (!isLocalFile(attribute(tag, 'src'))) return tag;
      if (!scripts) return '';
      const kind = /\btype\s*=\s*["']?module/i.test(tag) ? ' type="module"' : '';
      const block = `<script${kind}>\n${scripts.replace(/<\/script/gi, '<\\/script')}\n</script>`;
      scripts = '';
      if (!/\sdefer\b/i.test(tag)) return block;
      last = block; // A deferred file runs once the page is there. Code inside the page cannot be deferred.
      return '';
    });
    if (last) {
      const at = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
      html = at < 0 ? `${html}\n${last}` : `${html.slice(0, at)}${last}\n${html.slice(at)}`;
    }
  }
  return html;
}

function attribute(tag, name) {
  const found = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return found ? (found[1] ?? found[2] ?? found[3]).trim() : '';
}

function isLocalFile(url) {
  return Boolean(url) && !/^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(url);
}

/** Models sometimes write a page without marking it as code. This marks it. */
export function fenceLoosePage(answer) {
  const at = answer.search(/^[ \t]*(<!doctype\s+html|<html[\s>])/im);
  if (at < 0 || findFences(answer).some((fence) => at >= fence.start && at < fence.end)) return answer;
  const close = answer.toLowerCase().lastIndexOf('</html>');
  const end = close > at ? close + '</html>'.length : answer.length;
  const closing = close > at ? '\n```' : '';
  return `${answer.slice(0, at)}\`\`\`html\n${answer.slice(at, end)}${closing}${answer.slice(end)}`;
}

/** Swaps the code inside a fence for a new version. */
export function replaceFence(answer, fence, code) {
  const mark = '`'.repeat(Math.max(3, longestRun(code, '`') + 1));
  return `${answer.slice(0, fence.start)}${mark}html\n${code.replace(/\s+$/, '')}\n${mark}${answer.slice(fence.end)}`;
}

function longestRun(text, character) {
  let longest = 0;
  let run = 0;
  for (const c of text) {
    run = c === character ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return longest;
}

// ---------------------------------------------------------------- preparing a page

const LOOPS = new Set(['WhileStatement', 'DoWhileStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement']);
const REST_OF_TAG = `(?=[\\s>])(?:"[^"]*"|'[^']*'|[^'">])*>`;
const SCRIPT = new RegExp(`<!--[\\s\\S]*?-->|(<script${REST_OF_TAG})([\\s\\S]*?)(</script\\s*>)`, 'gi');

/**
 * Adds the reporting code and a guard in every loop. `acorn` is the JavaScript parser.
 * Without it, or when a script does not parse, that script is left as it is.
 */
export function preparePage(html, { testing = false, limit = 2500, acorn = null, base = '' } = {}) {
  const guarded = html.replace(SCRIPT, (whole, open, code, close, offset) => {
    if (!acorn || open === undefined || attribute(open, 'src')) return whole;
    const type = attribute(open, 'type').toLowerCase();
    if (type && type !== 'module' && !/^(text|application)\/(x-)?(java|ecma)script$/.test(type)) return whole;
    try {
      const firstLine = countLines(html, offset + open.length);
      return open + guardLoops(acorn, code, type === 'module' ? 'module' : 'script', firstLine) + close;
    } catch {
      return whole;
    }
  });
  const setUp = `(${pageHook})(${JSON.stringify({ limit })})`;
  const hook = `<base href="${base}"><script>${testing ? `(${pageTester})(${setUp})` : setUp}</script>`;
  const at = findStart(guarded);
  const added = hook.split('\n').length - 1;
  const start = countLines(guarded, at);
  return {
    html: guarded.slice(0, at) + hook + guarded.slice(at),
    source: html,
    /** Turns a line number reported by the browser into one of the page as it was written. */
    sourceLine: (line) => (line < start ? line : line - added >= start ? line - added : 0),
  };
}

function countLines(text, end) {
  let lines = 1;
  for (let at = text.indexOf('\n'); at >= 0 && at < end; at = text.indexOf('\n', at + 1)) lines++;
  return lines;
}

/** Adds a call to the guard in every loop and in every function that calls itself. */
export function guardLoops(acorn, code, sourceType, firstLine = 1) {
  const tree = acorn.parse(code, { ecmaVersion: 'latest', sourceType, locations: true });
  const guard = (node, use = '') => `globalThis.__loopGuard?.(${firstLine + node.loc.start.line - 1}${use && `, '${use}'`})`;
  const edits = [];
  const insert = (at, text, from = -1) => edits.push({ at, text, from });
  const wrap = ({ start, end }, before, after) => {
    insert(start, before);
    insert(end, after, start);
  };
  for (const node of nodesOf(tree)) {
    if (LOOPS.has(node.type)) {
      if (node.body.type === 'BlockStatement') insert(node.body.start + 1, `${guard(node)};`);
      else wrap(node.body, `{${guard(node)};`, '}');
    }
    const { type, body } = selfCaller(node, code) ?? {};
    if (!type) continue;
    if (body.type !== 'BlockStatement') wrap(body, `(${guard(body, 'function')},`, ')');
    // A "use strict" only works as long as it comes first.
    else insert(body.body.find((statement) => !statement.directive)?.start ?? body.end - 1, `${guard(node, 'function')};`);
  }
  // Where several things end, the inner one has to be closed first.
  edits.sort((a, b) => a.at - b.at || b.from - a.from);
  let result = '';
  let done = 0;
  for (const { at, text } of edits) {
    result += code.slice(done, at) + text;
    done = at;
  }
  return result + code.slice(done);
}

/** The function that `node` gives a name to, if the function seems to call itself by that name. */
function selfCaller(node, code) {
  const [key, made] = {
    FunctionDeclaration: [node.id, node],
    FunctionExpression: [node.id, node],
    VariableDeclarator: [node.id, node.init],
    AssignmentExpression: [node.left?.property ?? node.left, node.right],
    MethodDefinition: [node.key, node.value],
    PropertyDefinition: [node.key, node.value],
    Property: [node.key, node.value],
  }[node.type] ?? [];
  if (!key?.name || !/^(Arrow)?Function/.test(made?.type)) return null;
  const call = new RegExp(`(?<![\\w$])${key.name.replaceAll('$', '\\$')}\\s*\\(`);
  return call.test(code.slice(made.body.start, made.body.end)) ? made : null;
}

/** Where the hook goes: ahead of everything the page runs, but after its doctype, which must stay first. */
function findStart(html) {
  for (const tag of ['<head', '<html', '<!doctype']) {
    const pattern = new RegExp(`${SCRIPT.source}|(${tag}${REST_OF_TAG})`, 'gi');
    for (const found of html.matchAll(pattern)) {
      if (found[4]) return found.index + found[0].length;
    }
  }
  return 0;
}

let parser;

/** The parser is large, so it is loaded the first time a page is opened. */
export async function loadParser() {
  parser ??= import('../vendor/acorn.js').catch(() => {
    parser = undefined;
    return null;
  });
  return parser;
}

// ---------------------------------------------------------------- opening a page

/**
 * Opens a prepared page in a sandboxed frame inside `parent`.
 * `onEvent` receives everything the page reports. Returns { send, focus, close }.
 */
export function openPage(parent, prepared, { testing = false, title = 'Page', onEvent = () => {} } = {}) {
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.setAttribute('sandbox', testing ? 'allow-scripts allow-forms' : 'allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads');
  if (!testing) frame.allow = 'fullscreen *; autoplay *; focus-without-user-activation *';
  frame.src = 'preview.html';
  let received = 0;
  const receive = (event) => {
    if (event.data?.from !== 'page') return;
    if (event.source === frame.contentWindow) frame.contentWindow.postMessage({ html: prepared.html }, '*');
    else if (event.source && event.source === frame.contentWindow?.[0] && received++ < 2000) onEvent(tidy(event.data));
  };
  addEventListener('message', receive);
  parent.append(frame);
  return {
    send: (message) => frame.contentWindow?.[0]?.postMessage(message, '*'),
    // Browsers only let the frame in between pass the focus on, and only once it has the focus itself.
    focus() {
      frame.focus();
      frame.contentWindow?.postMessage({ focus: true }, '*');
    },
    close() {
      removeEventListener('message', receive);
      frame.remove();
    },
  };
}

/** The page can send whatever it likes, so nothing is taken for granted about what arrives. */
function tidy(data) {
  const texts = Object.fromEntries(['type', 'name', 'message', 'url', 'tag', 'use'].map((key) => [key, String(data[key] ?? '').slice(0, 500)]));
  return { ...data, ...texts, line: Number(data.line) || 0 };
}

/**
 * Opens a page out of sight, uses it for a few seconds and reports what went wrong.
 * It shows that a page runs without errors, not that it does what was asked for.
 */
export async function testPage(html, { signal, parent = document.body } = {}) {
  signal?.throwIfAborted();
  const prepared = preparePage(html, { testing: true, acorn: await loadParser(), base: document.baseURI });
  const events = [];
  const waiting = new Map();
  let hidden = document.hidden;
  const noteHidden = () => { hidden ||= document.hidden; };

  const box = document.createElement('div');
  box.className = 'page-test';
  box.inert = true; // Keeps the page from taking the keyboard away from someone who is typing.
  box.setAttribute('aria-hidden', 'true');
  parent.append(box);
  const page = openPage(box, prepared, {
    testing: true,
    title: 'Page test',
    onEvent(event) {
      events.push(event);
      waiting.get(event.type)?.(event);
    },
  });
  document.addEventListener('visibilitychange', noteHidden);

  let stop;
  const stopped = new Promise((resolve, reject) => {
    stop = () => reject(signal.reason);
    signal?.addEventListener('abort', stop, { once: true });
  });
  stopped.catch(() => {});
  const within = (ms, promise = new Promise(() => {})) => {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, null); });
    return Promise.race([promise, late, stopped]).finally(() => clearTimeout(timer));
  };
  const reply = (type, ms) => within(ms, new Promise((resolve) => waiting.set(type, resolve)));
  /** Games often load themselves again when they are over. Then the next round is played as well. */
  const use = async () => {
    const start = performance.now();
    const left = (time) => time - (performance.now() - start);
    const from = events.length;
    let next = null;
    do {
      const answer = Promise.race([reply('tried', 15000), reply('loaded', 15000)]);
      page.send({ do: 'try', again: Boolean(next), time: Math.min(3000, left(4500)), most: left(9000) });
      if ((await answer)?.type !== 'tried') break;
      next = await reply('loaded', 300);
    } while (next && left(4500) > 0);
    const rounds = events.slice(from).filter(({ type }) => type === 'tried');
    return Object.fromEntries(['buttons', 'fields', 'keys', 'seconds'].map((key) => [key, rounds.reduce((sum, round) => sum + (Number(round[key]) || 0), 0)]));
  };

  try {
    const loaded = await reply('loaded', 8000);
    await within(700);
    page.send({ do: 'look' });
    const before = await reply('looked', 4000);
    const starts = events.filter(({ type }) => type === 'loaded').length;
    const tried = starts > 2 ? null : await use();
    await within(400);
    page.send({ do: 'look' });
    const after = await reply('looked', 4000);
    return describe(events, prepared, { loaded: Boolean(loaded), starts, before, after, tried, hidden });
  } finally {
    signal?.removeEventListener('abort', stop);
    document.removeEventListener('visibilitychange', noteHidden);
    page.close();
    box.remove();
  }
}

// ---------------------------------------------------------------- explaining what happened

/** Refusals that come from the sandbox or from having no real click, not from a mistake in the page. */
const NOT_THE_PAGE = /pointer ?lock|AudioContext|fullscreen|full screen|ResizeObserver loop|play\(\)|user (gesture|activation|interact)|not allowed by the user agent|sandbox|insecure|permission|denied|Script error|(getUserMedia|enumerateDevices|serviceWorker|register|digest|subtle|requestAdapter|share)\b/i;
const OWN_NAME = /^ReferenceError: (Can't find variable: )?(?!webkit|moz)[a-z_$][\w$]*( is not defined|$)|before initialization/;
const NO_NETWORK = /failed to fetch|networkerror|load failed|network request|Failed to (load|construct)|importing a module|dynamically imported module|error loading dynamically/i;

/**
 * Turns raw events into problems to fix and notes about what could not be tested.
 * Each problem has `text` for people and `hint`, an extra line for the model that repairs it.
 */
export function describe(events, prepared, { loaded = true, starts = 1, before, after, tried, hidden = false } = {}) {
  const problems = [];
  const outside = new Set();
  const add = (problem) => {
    if (!problems.some((known) => known.text === problem.text)) problems.push(problem);
  };
  const lines = prepared.source.split('\n');
  const at = (line) => {
    const code = (lines[line - 1] ?? '').trim();
    return code ? { line, code: code.length > 160 ? `${code.slice(0, 160)}…` : code } : {};
  };

  let lostScript = false;
  for (const { type, url, tag, use } of events) {
    if (type !== 'missing' && type !== 'blocked') continue;
    const file = localName(url);
    if (file) {
      const kind = /^(script|link)$/.test(tag) || /script|style/.test(use ?? '') ? 'Put its code inside the page.' : 'There are no other files. Draw it with code or CSS, make the sound with code, or leave it out.';
      add({ kind: 'missing', text: `It needs a file that does not exist: ${file}`, hint: kind });
    } else if (/^https?:/i.test(url) && siteOf(url)) {
      outside.add(siteOf(url));
      if (tag === 'script' || /script/.test(use ?? '')) lostScript = true;
    }
  }

  for (const { type, line, use } of events) {
    if (type !== 'stuck') continue;
    add(use === 'function'
      ? { kind: 'stuck', text: 'A function that calls itself takes too long, which would freeze the page', ...at(line), hint: 'Use a loop instead, or keep the results that were worked out before.' }
      : { kind: 'stuck', text: 'A loop never ends, which would freeze the page', ...at(line), hint: 'Make sure this loop always finishes, or move its work into requestAnimationFrame.' });
  }

  for (const { type, message, use } of events) {
    if (type !== 'storm') continue;
    add(use === 'prompt'
      ? { kind: 'storm', text: `The question “${message}” opens again and again`, hint: 'Stop asking when prompt() returns null, which means that the person has cancelled.' }
      : { kind: 'storm', text: `The message “${message}” opens again and again`, hint: 'Nothing else can be used while it does. Check what the code does before the first click or key press, and stop the timer before a message is shown.' });
  }
  if (starts > 2) {
    add({ kind: 'storm', text: 'The page keeps loading itself again', hint: 'Check what the code does before the first click or key press.' });
  }

  for (const { type, name, message, line } of events) {
    if (type !== 'error') continue;
    if (/^(NotAllowedError|SecurityError|AbortError|NotSupportedError)$/.test(name)) continue;
    if (NOT_THE_PAGE.test(message) && !OWN_NAME.test(message)) continue;
    if (outside.size && NO_NETWORK.test(message)) continue;
    // With a library missing, errors about it say nothing about the page itself.
    if (lostScript && /is not defined|undefined|null|Can't find variable/i.test(message)) continue;
    const unreadable = /^SyntaxError/.test(message) && !/JSON/.test(message);
    const hint = unreadable ? 'The browser ignores the whole script because of this.' : '';
    add({ kind: 'error', text: message, ...at(prepared.sourceLine(line)), hint });
  }

  // Only worth saying when nothing above explains it. A hidden tab does not draw at all.
  if (!problems.length && !outside.size && !hidden && loaded) {
    if (before?.blank && after?.blank) {
      add({ kind: 'blank', text: 'The page is blank: nothing can be seen on it', hint: 'Make the page show its content as soon as it opens.' });
    } else if (before?.emptyCanvas && after?.emptyCanvas) {
      add({ kind: 'blank', text: 'Nothing is ever drawn on the canvas', hint: 'Check that the drawing code runs, has a size to draw in, and uses colours that can be seen.' });
    }
  }

  return {
    problems: problems.slice(0, 6),
    outside: [...outside],
    unsure: lostScript,
    tried: { buttons: tried?.buttons ?? 0, fields: tried?.fields ?? 0, keys: tried?.keys ?? 0, seconds: tried?.seconds ?? 0 },
  };
}

/** The name of a file the page expected next to itself, or '' for an address elsewhere. */
function localName(url) {
  const base = new URL('.', globalThis.document?.baseURI ?? 'http://localhost/').href;
  if (url.startsWith(base)) return decode(url.slice(base.length));
  const { origin } = new URL(base);
  if (url.startsWith(`${origin}/`)) return url.slice(origin.length);
  return isLocalFile(url) && !/^(inline|eval|data|blob|wasm-eval|trusted-types)/.test(url) ? url : '';
}

/** "example.com", or '' when the address makes no sense. */
export function siteOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // A percent sign that means itself, as in "50%-off.png".
  }
}

/** "3 buttons, 1 box, 10 keys and 2 min of random play in fast motion" */
export function describeTried({ buttons, fields, keys, seconds = 0 }) {
  const parts = [
    buttons && count(buttons, 'button'), fields && count(fields, 'box', 'boxes'), keys && count(keys, 'key'),
    seconds >= 5 && `${formatDuration(seconds)} of random play in fast motion`,
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '';
}

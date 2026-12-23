// Web pages written by a model: finding them in an answer, opening them safely and trying them out.

import { nodesOf } from './code-check.js';
import { pageControls } from './page-controls.js';
import { pageHook } from './page-hook.js';
import { describe, isLocalFile } from './page-report.js';
import { pageTester } from './page-tester.js';
import { findFences } from './text.js';

// ---------------------------------------------------------------- finding pages

const WHOLE = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;
const SCRIPT_OF_ITS_OWN = /<script(?![^>]*\ssrc\s*=)[^>]*>\s*[^\s<]/i;
const SOMETHING_TO_SEE = /<(button|canvas|div|form|h1|h2|input|main|ol|p|section|select|svg|table|textarea|ul)[\s>]/i;

/** True for a code block that holds a web page, going by its language and its code. */
export function isPage(lang, code) {
  if (WHOLE.test(code)) return /^(html?|xhtml|xml|)$/.test(lang);
  // Models leave out <html> and <body> at times. Short pieces like that are examples, not pages.
  return /^(html?|xhtml)$/.test(lang) && SCRIPT_OF_ITS_OWN.test(code) && SOMETHING_TO_SEE.test(code) && code.split('\n').length >= 20;
}

/**
 * The last complete web page in an answer, or null.
 * If the answer has the page, its styles and its scripts in separate blocks, they are put together.
 */
export function findPage(answer) {
  const fences = findFences(answer);
  const pages = fences.filter((item) => isPage(item.lang, item.code) && (item.closed || /<\/html>\s*$/i.test(item.code)));
  const fence = pages.findLast((item) => WHOLE.test(item.code)) ?? pages.at(-1);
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

/** The scripts of a page that have code of their own, as { code, start, sourceType }. `start` is where the code begins. */
export function scriptsIn(html) {
  const scripts = [];
  for (const { index, 1: open, 2: code } of html.matchAll(SCRIPT)) {
    if (open === undefined || attribute(open, 'src')) continue;
    const type = attribute(open, 'type').toLowerCase();
    if (type && type !== 'module' && !/^(text|application)\/(x-)?(java|ecma)script$/.test(type)) continue;
    scripts.push({ code, start: index + open.length, sourceType: type === 'module' ? 'module' : 'script' });
  }
  return scripts;
}

/**
 * Adds the reporting code and a guard in every loop. `acorn` is the JavaScript parser.
 * Without it, or when a script does not parse, that script is left as it is.
 * `files` has the addresses that count as parts of the page when an error comes from them, which the app itself has no use for.
 */
export function preparePage(html, { testing = false, limit = 2500, acorn = null, base = '', files = [] } = {}) {
  let unreadable = acorn ? false : undefined;
  const declared = new Map();
  const branches = [];
  let guarded = '';
  let done = 0;
  for (const { code, start: from, sourceType } of acorn ? scriptsIn(html) : []) {
    let safe = code;
    try {
      safe = guardLoops(acorn, code, sourceType, countLines(html, from), { declared, branches });
    } catch {
      unreadable = true;
    }
    guarded += html.slice(done, from) + safe;
    done = from + code.length;
  }
  guarded += html.slice(done);
  const setUp = `(${pageHook})(${JSON.stringify({ limit, files })})`;
  const hook = `<base href="${base}"><script>${testing ? `(${pageTester})((${pageControls})(${setUp}))` : setUp}</script>`;
  const at = findStart(guarded);
  const added = hook.split('\n').length - 1;
  const start = countLines(guarded, at);
  return {
    html: guarded.slice(0, at) + hook + guarded.slice(at),
    source: html,
    /** Whether one of its scripts cannot be read, as far as this is known. */
    unreadable,
    /** The names its scripts declare, each with { line, inside }: 'part' of a script, that is a function or block, 'module' or ''. */
    declared,
    /** Turns a line number reported by the browser into one of the page as it was written. */
    sourceLine: (line) => (line < start ? line : line - added >= start ? line - added : 0),
    /** What has to be true for a line to be run, as { line, test }: the innermost `if` around it in its function. Null when there is none, or no telling. */
    conditionAt(line) {
      const around = branches.filter(({ from, to }) => from <= line && line <= to).sort((a, b) => a.end - a.start - (b.end - b.start));
      const [inner] = around;
      return inner?.test && around.every(({ start, end }) => start <= inner.start && inner.end <= end) ? inner : null;
    },
  };
}

function countLines(text, end) {
  let lines = 1;
  for (let at = text.indexOf('\n'); at >= 0 && at < end; at = text.indexOf('\n', at + 1)) lines++;
  return lines;
}

/**
 * Adds a call to the guard in every loop and in every function that calls itself. Notes in `declared` which names there are,
 * and in `branches` the code of every `if` and every function, the former with its condition as `test`.
 */
export function guardLoops(acorn, code, sourceType, firstLine = 1, { declared = new Map(), branches = [] } = {}) {
  const tree = acorn.parse(code, { ecmaVersion: 'latest', sourceType, locations: true });
  const lineOf = (node) => firstLine + node.loc.start.line - 1;
  const guard = (node, use = '') => `globalThis.__loopGuard?.(${lineOf(node)}${use && `, '${use}'`})`;
  const outermost = new Set(tree.body.flatMap((node) => (node.declaration ?? node)).flatMap((node) => node?.declarations ?? node));
  const edits = [];
  const insert = (at, text, from = -1) => edits.push({ at, text, from });
  const wrap = ({ start, end }, before, after) => {
    insert(start, before);
    insert(end, after, start);
  };
  for (const node of nodesOf(tree)) {
    if (/^(VariableDeclarator|(Function|Class)Declaration)$/.test(node.type) && node.id?.name && declared.get(node.id.name)?.inside !== '') {
      const inside = !outermost.has(node) ? 'part' : sourceType === 'module' ? 'module' : '';
      declared.set(node.id.name, { line: lineOf(node), inside });
    }
    const branch = node.type === 'IfStatement' ? node.consequent : /Function/.test(node.type) && node.body;
    if (branch) {
      const { start, end, loc } = branch;
      const test = node.test ? code.slice(node.test.start, node.test.end).replace(/\s+/g, ' ') : '';
      branches.push({ start, end, from: firstLine + loc.start.line - 1, to: firstLine + loc.end.line - 1, line: lineOf(node), test });
    }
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
 * `onEvent` receives everything the page reports. Returns { send, isSent, focus, close }.
 * `isElsewhere` is only for scripts/check-page.mjs, which opens the page at an address that is not the app's. There it can
 * have what pages on a server have, such as workers. In the app itself, this would let the page reach the chats.
 */
export function openPage(parent, prepared, { testing = false, title = 'Page', isElsewhere = false, onEvent = () => {} } = {}) {
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.setAttribute('sandbox', testing ? 'allow-scripts allow-forms' : 'allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads');
  if (isElsewhere) frame.sandbox.add('allow-same-origin');
  if (!testing) frame.allow = 'fullscreen *; autoplay *; focus-without-user-activation *';
  frame.src = 'preview.html';
  /** The window of the page itself, if it is there. Asking for one that is not there would be an error. */
  const inside = () => (frame.contentWindow?.length ? frame.contentWindow[0] : null);
  let sent = false;
  let received = 0;
  const receive = (event) => {
    if (event.data?.from !== 'page') return;
    if (event.source === frame.contentWindow) {
      frame.contentWindow.postMessage({ html: prepared.html }, '*');
      sent = true;
    } else if (testing && event.data.type === 'link') return; // Nobody has clicked.
    else if (event.source && event.source === inside() && received++ < 2000) onEvent(tidy(event.data));
  };
  addEventListener('message', receive);
  parent.append(frame);
  return {
    send: (message) => inside()?.postMessage(message, '*'),
    isSent: () => sent,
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
  const texts = Object.fromEntries(['type', 'name', 'message', 'url', 'tag', 'use', 'label', 'code', 'word', 'text'].map((key) => [key, String(data[key] ?? '').slice(0, 500)]));
  const lines = Array.isArray(data.lines) ? data.lines.slice(0, 20).map((line) => Number(line) || 0) : [];
  return { ...data, ...texts, line: Number(data.line) || 0, lines };
}

/** Chrome does not open a data: address of more than 2 MB, and base64 makes the page a third longer. */
const LONGEST_PAGE = 1.5e6;

/**
 * Opens a page out of sight, uses it for a few seconds and reports what went wrong.
 * It shows that a page runs without errors, not that it does what was asked for.
 * For `files` and `isElsewhere`, see preparePage and openPage.
 */
export async function testPage(html, { signal, parent = document.body, files, isElsewhere } = {}) {
  signal?.throwIfAborted();
  const prepared = preparePage(html, { testing: true, acorn: await loadParser(), base: document.baseURI, files });
  const events = [];
  const waiting = new Map();
  let away = false; // It is leaving for another address, or loading itself again.
  let quiet = 0;
  let hidden = document.hidden;
  const noteHidden = () => { hidden ||= document.hidden; };

  const box = document.createElement('div');
  box.className = 'page-test';
  box.inert = true; // Keeps the page from taking the keyboard away from someone who is typing.
  box.setAttribute('aria-hidden', 'true');
  parent.append(box);
  const letGo = keepKeyboard(box);
  const page = openPage(box, prepared, {
    testing: true,
    title: 'Page test',
    isElsewhere,
    onEvent(event) {
      quiet = 0;
      if (event.type === 'alive') return;
      if (event.type === 'opens') away = false;
      if (event.type === 'leaves') away = true;
      events.push(event);
      waiting.get(event.type)?.(event);
    },
  });
  document.addEventListener('visibilitychange', noteHidden);

  // The page is heard of every second, unless it is busy with something that takes far too long or never ends. Eight seconds
  // are enough for a slow computer. They are counted in rounds, because one that was asleep says nothing about the page.
  let frozen = false;
  let giveUp;
  const gaveUp = new Promise((resolve) => { giveUp = () => resolve(null); });
  const watch = setInterval(() => {
    if (away || ++quiet < 16) return;
    frozen = events.length > 0 || (page.isSent() && new Blob([prepared.html]).size < LONGEST_PAGE);
    giveUp();
  }, 500);

  let stop;
  const stopped = new Promise((resolve, reject) => {
    stop = () => reject(signal.reason);
    signal?.addEventListener('abort', stop, { once: true });
  });
  stopped.catch(() => {});
  const within = (ms, promise = new Promise(() => {})) => {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, null); });
    return Promise.race([promise, late, stopped, gaveUp]).finally(() => clearTimeout(timer));
  };
  const reply = (type, ms) => within(ms, new Promise((resolve) => waiting.set(type, resolve)));
  /** Uses the page. Games often load themselves again when they are over. Then the next round is played as well. Null if the page never answers. */
  const use = async () => {
    const start = performance.now();
    const left = (time) => time - (performance.now() - start);
    const from = events.length;
    let next = null;
    do {
      const answer = Promise.race([reply('tried', 15000), reply('loaded', 15000)]);
      page.send({ do: 'try', source: html, again: Boolean(next), time: Math.min(3000, left(4500)), most: left(9000) });
      if ((await answer)?.type !== 'tried') break;
      next = await reply('loaded', 300);
    } while (next && left(4500) > 0);
    const rounds = events.slice(from).filter(({ type }) => type === 'tried');
    return rounds.length ? Object.fromEntries(['buttons', 'fields', 'keys', 'seconds'].map((key) => [key, rounds.reduce((sum, round) => sum + (Number(round[key]) || 0), 0)])) : null;
  };

  try {
    const loaded = await reply('loaded', 8000);
    await within(700);
    page.send({ do: 'look' });
    const before = await reply('looked', 4000);
    const starts = events.filter(({ type }) => type === 'loaded').length;
    const tried = starts > 2 || !before ? null : await use();
    await within(400);
    page.send({ do: 'look' });
    const after = await reply('looked', 4000);
    return describe(events, prepared, { opened: events.length > 0 || frozen, loaded: Boolean(loaded), starts, before, after, tried, hidden, frozen });
  } finally {
    clearInterval(watch);
    signal?.removeEventListener('abort', stop);
    document.removeEventListener('visibilitychange', noteHidden);
    letGo();
    page.close();
    box.remove();
  }
}

/** In Firefox, a dialog in a page takes the keyboard away even from here. This gives it back to whoever had it. */
function keepKeyboard(box) {
  let owner = null; // Who had it until just now.
  const lost = ({ target }) => {
    owner = target;
    setTimeout(() => { owner = null; });
  };
  const takeBack = () => {
    const last = owner;
    setTimeout(() => {
      const { activeElement, body } = document; // Still the last one when someone switches to another window.
      if (last?.isConnected && (activeElement === body || box.contains(activeElement))) last.focus({ preventScroll: true });
    });
  };
  document.addEventListener('focusout', lost);
  addEventListener('blur', takeBack);
  return () => {
    document.removeEventListener('focusout', lost);
    removeEventListener('blur', takeBack);
  };
}

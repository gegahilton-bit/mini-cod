// Putting changed code into a page: in the place of its old lines, or by what each statement is about.

import { nodesOf } from './code-check.js';
import { scriptsIn } from './pages.js';

/** A comment such as "// ... the rest stays the same", which stands for code that was left out. */
export const SHORTCUT = /(\/\/|\/\*|<!--|#)\s*(\.\.\.|…|\(?\s*(the )?(rest|remaining|remainder|other|existing|previous)\b[^\n]*\b(code|same|unchanged|here|functions?|styles?|of the)\b)/i;

const squash = (text) => text.trim().replace(/\s+/g, ' ');
const indentOf = (line) => /^\s*/.exec(line)[0];

/** Moves code from the indentation `was` to `is`. Text between backticks stays as it is, since every space counts there. */
function shift(code, was, is) {
  let isText = false;
  return code.split('\n').map((line) => {
    const keep = isText || was === is;
    if (line.match(/(?<!\\)`/g)?.length % 2) isText = !isText;
    if (keep) return line;
    return line.trim() ? is + (line.startsWith(was) ? line.slice(was.length) : line.trimStart()) : '';
  }).join('\n');
}

// ---------------------------------------------------------------- by lines

/** Puts `now` in the place of `old`. Returns null when that is not in the page, or more than once. */
export function swapLines(html, old, now) {
  const lines = html.split('\n');
  const wanted = old.split('\n').filter((line) => line.trim());
  if (!wanted.length) return null;
  const places = placesOf(lines.map(squash), wanted.map(squash));
  if (places.length > 1) return null;
  if (places.length) { // Models often change the spaces at the start of the lines.
    const [[from, to]] = places;
    const fresh = now.trim() ? [shift(now, indentOf(wanted[0]), indentOf(lines[from]))] : [];
    return [...lines.slice(0, from), ...fresh, ...lines.slice(to)].join('\n');
  }
  const part = old.trim(); // It may be only a part of a line.
  const at = html.indexOf(part);
  if (at < 0 || html.includes(part, at + 1)) return null;
  return html.slice(0, at) + now.trim() + html.slice(at + part.length);
}

/** Everywhere `wanted` is found in `lines`, as [first line, line after the last one]. Empty lines do not matter. */
function placesOf(lines, wanted) {
  const places = [];
  for (let from = 0; from < lines.length; from++) {
    let to = from;
    let found = 0;
    while (to < lines.length && found < wanted.length && (lines[to] === wanted[found] || (found && !lines[to]))) {
      if (lines[to]) found++;
      to++;
    }
    if (found === wanted.length) places.push([from, to]);
  }
  return places;
}

// ---------------------------------------------------------------- by names

/**
 * Puts code into the scripts of a page without being told where. A function takes the place of the one with the same name.
 * Other statements go where most of their neighbours are, and new ones next to those.
 * Returns null when nothing changes, or when there is no telling where something belongs.
 */
export function swapStatements(html, code, acorn) {
  const source = code.replace(/^\s*<script\b[^>]*>|<\/script\s*>\s*$/gi, '');
  const written = (readStatements(source, acorn, { isPart: true }) ?? readStatements(source, acorn, { isPart: true, wrap: 'class _ {' }) ?? []).filter(({ list }) => list === OUTER);
  const fresh = written.filter((item, index) => !item.isOwn || !written.slice(index + 1).some(({ key }) => key === item.key)); // The last version counts.
  const page = scriptsIn(html).flatMap(({ code: script, start }) => readStatements(script, acorn, { from: start }) ?? []);
  if (!fresh.length || !page.length || fresh.some(({ text }) => SHORTCUT.test(text))) return null;

  const keys = fresh.map(({ key }) => key);
  const home = homeOf(fresh, page);
  const edits = [];
  const put = (item, start, end, near) => {
    const is = indentAt(html, near.start);
    const text = shift(item.indent + item.text, item.indent, is).slice(is.length);
    edits.push({ start, end, text: start < end ? text : start === near.start ? `${text}\n${is}` : `\n${is}${text}` });
  };

  let neighbour = null; // The last statement that is in the page as well.
  let waiting = []; // New ones that came before any of those.
  let isUnclear = false;
  for (const item of fresh) {
    const isSame = ({ key }) => key === item.key;
    const near = home.filter(isSame);
    const places = near.length || !item.isOwn ? near : page.filter(isSame);
    const wanted = fresh.filter(isSame);
    if (places.length === wanted.length) {
      const place = places[wanted.indexOf(item)];
      if (place.isFunction !== item.isFunction) return null; // Something else has this name.
      for (const early of waiting) put(early, place.start, place.start, place);
      waiting = [];
      if (squash(place.text) !== squash(item.text)) put(item, place.start, place.end, place);
      neighbour = place;
    } else if (places.length) {
      if (places.length < wanted.length || !places.some(({ text }) => squash(text) === squash(item.text))) return null;
      neighbour = null; // It is there, but no telling which one of them is meant.
      isUnclear = true;
    } else {
      // A changed version of another statement would then be there twice.
      const around = neighbour ? page.filter(({ list }) => list === neighbour.list) : home;
      if (!item.isOwn && around.some(({ like, key }) => like && like === item.like && !keys.includes(key))) return null;
      if (neighbour) put(item, neighbour.end, neighbour.end, neighbour);
      else waiting.push(item);
    }
  }

  if (waiting.length && (isUnclear || !waiting.some(({ hasName }) => hasName) || waiting.some(({ isMember }) => isMember))) return null;
  if (waiting.some(({ key }) => page.some((other) => other.key === key))) return null; // It may be meant for that place.
  const outer = page.filter(({ list }) => list === OUTER);
  const last = outer.filter(({ from }) => from === outer.at(-1).from); // The statements of the last script.
  for (const item of waiting) { // Values have to be there before they are used, but after what they use themselves.
    const near = item.isValue ? last.findLast(({ names }) => names.some((name) => item.uses.has(name))) : last.at(-1);
    if (near) put(item, near.end, near.end, near);
    else put(item, last[0].start, last[0].start, last[0]);
  }
  return edits.length ? applyEdits(html, edits) : null;
}

/** The statements of the block in the page that has the most of `fresh` already. When none has any, those that are not in a block. */
function homeOf(fresh, page) {
  const counts = new Map();
  for (const item of fresh) {
    const places = page.filter(({ key, text }) => key === item.key && (item.isOwn || squash(text) === squash(item.text)));
    for (const list of new Set(places.map(({ list }) => list))) counts.set(list, (counts.get(list) ?? 0) + 1);
  }
  const most = Math.max(0, ...counts.values());
  const best = [...counts.keys()].filter((list) => counts.get(list) === most);
  return best.length > 1 ? [] : page.filter(({ list }) => list === (best[0] ?? OUTER));
}

/** Returns null when one edit is inside another. */
function applyEdits(text, edits) {
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let result = '';
  let done = 0;
  for (const { start, end, text: fresh } of edits) {
    if (start < done) return null;
    result += text.slice(done, start) + fresh;
    done = end;
  }
  return result + text.slice(done);
}

const indentAt = (text, at) => indentOf(text.slice(text.lastIndexOf('\n', at - 1) + 1, at));

const OUTER = 'outer'; // The list of statements that are not part of another one.

/**
 * All statements of a script in order, or null when it cannot be read. `from` is where the script starts in the page.
 * With `isPart`, it may be from the inside of a function. `wrap` can be the start of a class, for code that has only some of its methods.
 */
function readStatements(code, acorn, { from = 0, isPart = false, wrap = '' } = {}) {
  const whole = wrap ? `${wrap}${code}\n}` : code;
  const tree = parse(whole, acorn, { allowReturnOutsideFunction: isPart, allowAwaitOutsideFunction: isPart });
  if (!tree) return null;
  const root = wrap ? tree.body[0].body : tree;
  const items = [];
  for (const node of nodesOf(root)) {
    for (const list of [node.body, node.consequent].filter(Array.isArray)) {
      for (const statement of list) {
        if (statement.type === 'EmptyStatement') continue;
        // Without a semicolon, the next line might become a part of it.
        const text = whole.slice(statement.start, statement.end).replace(/\s*;?$/, /^(Expression|Variable)/.test(statement.type) ? ';' : '$&');
        const end = text.slice(text.lastIndexOf('\n') + 1); // The first line is often written without its indentation.
        items.push({
          ...about(statement, whole),
          text,
          indent: /^\s+[)\]}]/.test(end) ? indentOf(end) : indentAt(whole, statement.start),
          list: node === root ? OUTER : list,
          start: from + statement.start - wrap.length,
          end: from + statement.end - wrap.length,
          from,
        });
      }
    }
  }
  return items.sort((a, b) => a.start - b.start);
}

function parse(code, acorn, options) {
  for (const sourceType of ['script', 'module']) {
    try {
      return acorn.parse(code, { ...options, ecmaVersion: 'latest', sourceType });
    } catch { /* It may be of the other kind, or have a mistake. */ }
  }
  return null;
}

/**
 * What a statement is about. Two with the same `key` stand for the same thing, and with `isOwn` this is so in the whole page.
 * Two that are `like` each other may be versions of the same thing.
 */
function about(statement, code) {
  const node = statement.declaration ?? statement; // Without `export`.
  const text = ({ start, end }) => code.slice(start, end).replace(/\s+/g, '').replace(/;$/, '');
  const { type, id, declarations = [], superClass, expression } = node;
  const { callee, left, operator, argument, arguments: given } = expression ?? {};
  const isFunction = Boolean(id) || (declarations.length === 1 && /Function/.test(declarations[0].init?.type));
  const names = id ? [id.name] : declarations.map((one) => text(one.id));
  const values = [superClass, ...declarations.map(({ init }) => init)].filter((value) => value && !/Function/.test(value.type));
  const uses = new Set(values.flatMap((value) => [...nodesOf(value)].map(({ name }) => name)));
  const isValue = declarations.length > 0 || type === 'ClassDeclaration';
  const basis = { names, uses, isValue, isFunction, isOwn: isFunction, hasName: true };
  if (names.length) return { ...basis, key: names.join() };
  if (/^(Method|Property)Definition$/.test(type)) return { ...basis, isOwn: true, isMember: true, key: `${node.static ? 'static ' : ''}${node.kind ?? ''} ${text(node.key)}` };

  if (expression?.type === 'CallExpression') {
    const name = text(callee);
    const like = callee.property?.name ?? name;
    if (like === 'addEventListener' && given[0]?.type === 'Literal') return { ...basis, isOwn: true, like, key: `${name}(${given[0].raw}` };
    const takesFunction = given.some((one) => /Function/.test(one.type));
    return { ...basis, hasName: takesFunction, like, key: takesFunction ? `${name}(` : text(node) };
  }
  if (expression?.type === 'AssignmentExpression') {
    const name = text(left);
    const isHandler = /\.on[a-z]+$/.test(name);
    return { ...basis, isOwn: isHandler, hasName: isHandler, like: left.property?.name ?? name, key: operator === '=' ? `${name}=` : text(node) };
  }
  const inner = node.body ?? node.consequent ?? node.block ?? node.cases?.[0];
  const key = inner?.start > node.start ? text({ start: node.start, end: inner.start }) : text(node);
  return { ...basis, hasName: false, like: expression?.type === 'UpdateExpression' ? argument.property?.name ?? text(argument) : type, key };
}

/** What keeps a script of the page from being read, or ''. */
export function findMistake(html, acorn) {
  for (const { code, sourceType } of scriptsIn(html)) {
    try {
      acorn.parse(code, { ecmaVersion: 'latest', sourceType });
    } catch ({ message, pos = 0 }) {
      if (pos >= code.trimEnd().length) return 'a bracket is not closed';
      const line = code.slice(code.lastIndexOf('\n', pos - 1) + 1).split('\n', 1)[0].trim();
      return `${message.replace(/ \(\d+:\d+\)$/, '')} at \`${line.slice(0, 120)}\``;
    }
  }
  return '';
}

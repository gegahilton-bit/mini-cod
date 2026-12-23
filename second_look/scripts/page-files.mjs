// Gets a page and the files around it ready for check-page.mjs. The test looks at the code of a page as well, so its own scripts
// and styles are put into it. All else is asked for as on any web server: pictures, sounds, data, libraries and modules.

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { isLocalFile } from '../app/js/page-report.js';
import { guardLoops } from '../app/js/pages.js';
import * as acorn from '../app/vendor/acorn.js';

/** Where the page is on the test's server. It lies three folders deep, so that ../style.css leads to the folder above its own. */
export const PLACE = '/3/2/1/';
const ABOVE = [PLACE, '/3/2/', '/3/'];

const TAG_END = `(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>`;
const PARTS = new RegExp(`<!--[\\s\\S]*?-->|(<script${TAG_END})([\\s\\S]*?)</script\\s*>|<(?:link|meta|a)${TAG_END}`, 'gi');
const IMPORT = /\b(?:from|import)\s*\(?\s*(["'])(\.{0,2}\/[^"'\n]*)\1/g;
const SCRIPT_TYPE = /^((text|application)\/(x-)?(java|ecma)script)?$/i;
const TO_BE_BUILT = /\.(tsx?|jsx|vue|svelte)$/i;
const FILE_IN_STYLE = /(?<=\burl\(\s*|@import\s+)(["'])(.+?)\1|(?<=\burl\(\s*)[^"'()\s]+/gi;

// ---------------------------------------------------------------- finding files

const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
const isWithin = (folder, file) => {
  const way = path.relative(folder, file);
  return !way.startsWith('..') && !path.isAbsolute(way);
};

/** The file behind an address on the test's server, or ''. `folder` is the one that the page is in. */
export function fileAt(address, folder) {
  let name;
  try {
    name = decodeURIComponent(address).replace(/\/$/, '/index.html');
  } catch {
    return '';
  }
  if (/[\\\0]|\/\./.test(name)) return ''; // Hidden files, such as .env, are nobody's business.
  const level = ABOVE.findIndex((start) => name.startsWith(start));
  // An address such as /style.css starts at the top of the site. That can be a folder or two above the page.
  for (const up of level < 0 ? [0, 1, 2, 3] : [level]) {
    const root = path.resolve(folder, '../'.repeat(up));
    if (up && isWithin(root, homedir())) break; // A page has no business in the whole home folder either.
    const file = path.join(root, level < 0 ? name : name.slice(ABOVE[level].length));
    if (isFile(file)) return file;
  }
  return '';
}

/** An address on the test's server as the page would write it, such as "../style.css". */
export function nameOf(address) {
  const level = ABOVE.findIndex((start) => address.startsWith(start));
  const name = level < 0 ? address : '../'.repeat(level) + address.slice(ABOVE[level].length);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Where a name leads that is written in a file at the address `from`, or null if that is another site or no address at all. */
function lead(name, from) {
  try {
    return isLocalFile(name) ? new URL(name, `http://localhost${from}`) : null;
  } catch {
    return null;
  }
}

const read = (file) => readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

/** Nobody looks for a mistake of the page in there, and watching all its loops would make it slow. */
const isLibrary = (file, code) => /[.-]min\.m?js$/i.test(file) || code.length > 300000
  || (code.length > 20000 && code.length / code.split('\n').length > 500);

// ---------------------------------------------------------------- putting the page together

/** The attributes of a tag, such as { src: 'game.js', defer: '' }. */
function attributesOf(tag) {
  const all = tag.replace(/^<\w+|\/?>$/g, '').matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g);
  return Object.fromEntries([...all].map(([, name, ...values]) => [name.toLowerCase(), values.find((value) => value !== undefined)?.trim() ?? '']));
}

const write = (tag, attributes) => `<${tag}${Object.entries(attributes).map(([name, value]) => ` ${name}="${value.replace(/"/g, '&quot;')}"`).join('')}>`;

/**
 * Reads a page and puts its own scripts and styles into it. Returns
 * - `html`, the page for the test,
 * - `scripts`, those that have to stay files of their own: address → { code, first }. The page has their code as well, but only
 *   to be looked at. `first` is the line where it starts there,
 * - `declared`, the names that these scripts declare: name → { line, inside },
 * - `placeOf(line)`, which tells the file and the line in it that a line of `html` comes from,
 * - `notes`, what else there is to say,
 * - `needsServer`, whether browsers would refuse to open it from a file, and `needsBuild`, whether it is no finished page yet.
 */
export function putTogether(page) {
  const folder = path.dirname(page);
  const own = path.basename(page);
  const source = read(page);
  const places = [{ file: own, line: 1 }];
  const scripts = new Map();
  const declared = new Map();
  const notes = [];
  let needsServer = false;
  let needsBuild = false;
  let html = '';
  let done = 0;

  const lineAt = (index) => source.slice(0, index).split('\n').length;
  /** `line` is the one in `file` where the text starts. */
  const add = (text, file, line) => {
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) places.push({ file, line: ++line });
    html += text;
  };
  const addUpTo = (index) => {
    add(source.slice(done, index), own, lineAt(done));
    done = index;
  };
  /** Adds code from a file, which may have a text such as "</script>" in it. Returns the line where it starts. */
  const addCode = (open, code, address, line) => {
    const isStyle = open.startsWith('<style');
    add(open, own, line);
    add('\n', nameOf(address), 0);
    const first = places.length;
    add(isStyle ? code.replace(/<(?=\/style\b)/gi, '\\3C ') : code.replace(/<(?=!--|\/script\b)/gi, '\\x3C'), nameOf(address), 1);
    add(isStyle ? '\n</style>' : '\n</script>', own, line - 1);
    return first;
  };
  /** Shows the test the code of a script that stays a file of its own. */
  const addFile = (code, address, type, line) => {
    const first = addCode('<script type="text/plain">', code, address, line);
    let guarded = code;
    try {
      guarded = guardLoops(acorn, code, type, first, { declared });
    } catch { /* The browser says what is wrong with it. */ }
    scripts.set(address, { code: guarded, first });
  };
  /** Does so with all modules that a piece of code asks for, and with those that they ask for. */
  const addModules = (code, from, line) => {
    for (const [, , name] of code.matchAll(IMPORT)) {
      const { pathname: address = '' } = lead(name, from) ?? {};
      const file = fileAt(address, folder);
      if (!file || scripts.has(address)) continue;
      needsServer = true;
      needsBuild ||= TO_BE_BUILT.test(file);
      const text = /\.m?js$/i.test(file) ? read(file) : '';
      if (!text || isLibrary(file, text)) continue;
      addFile(text, address, 'module', line);
      addModules(text, address, line);
    }
  };

  const addScript = ({ attributes: { src, defer, async, integrity, crossorigin, ...rest }, line, stays }) => {
    const { pathname: address = '' } = lead(src, PLACE) ?? {};
    const file = fileAt(address, folder);
    const code = file && read(file);
    const wait = stays ? { defer: '' } : {};
    if (!file) add(`${write('script', { ...rest, src, ...wait, ...(integrity && { integrity }), ...(crossorigin !== undefined && { crossorigin }) })}</script>`, own, line);
    else if (stays || isLibrary(file, code)) add(`${write('script', { ...rest, src, ...wait })}</script>`, own, line);
    else addCode(write('script', rest), code, address, line);
    if (file && stays && !isLibrary(file, code)) addFile(code, address, 'script', line);
  };

  const addStyle = ({ href, crossorigin, integrity, ...rest }, line) => {
    const { pathname: address } = lead(href, PLACE);
    if (Object.keys(rest).some((name) => !/^(rel|type|media)$/.test(name))) { // The page may do something with this very tag.
      add(write('link', { ...rest, href }), own, line);
      return;
    }
    const code = read(fileAt(address, folder)).replace(FILE_IN_STYLE, (all, quote, name = all) => {
      const { pathname, search, hash } = lead(name, address) ?? {};
      return pathname ? `"${pathname}${search}${hash}"` : all;
    });
    addCode(write('style', rest.media ? { media: rest.media } : {}), code, address, line);
  };

  const parts = [...source.matchAll(PARTS)].map(({ 0: all, 1: open, 2: code, index }) => {
    const attributes = attributesOf(open ?? (all.startsWith('<!') ? '' : all));
    const { src, href, rel, type = '', defer, async } = attributes;
    const { pathname = '' } = lead(src ?? href, PLACE) ?? {};
    const isThere = Boolean(fileAt(pathname, folder));
    const isDeferred = defer !== undefined && async === undefined;
    let kind = '';
    if (open && /^module$/i.test(type)) kind = src === undefined ? 'module' : isThere ? 'module file' : '';
    else if (open && src !== undefined && SCRIPT_TYPE.test(type)) kind = isDeferred || (isThere && async !== undefined) ? 'later' : isThere ? 'script' : '';
    else if (/^<link/i.test(all) && isThere && /^stylesheet$/i.test(rel ?? '')) kind = 'style';
    else if (/^<meta/i.test(all) && /^content-security-policy$/i.test(attributes['http-equiv'] ?? '')) kind = 'policy';
    else if (/^<a/i.test(all) && !isThere && /\.\w+$/.test(pathname)) notes.push(`The link to ${nameOf(pathname)} leads nowhere, because there is no such file.`);
    if (/^(module file|later|script)$/.test(kind)) needsBuild ||= TO_BE_BUILT.test(pathname);
    return { all, code, index, attributes, kind, isThere };
  });
  const has = (...kinds) => parts.some(({ kind, isThere }) => isThere && kinds.includes(kind));
  // Scripts that wait for the page keep their order at its end. Without one of its own among them, they can stay where they are.
  const mayWait = has('later');
  const isChanged = has('later', 'script', 'style', 'module file');
  const later = [];
  let hadModule = false;
  for (const { all, code, index, attributes, kind } of parts) {
    if (!kind || (kind === 'later' && !mayWait) || (kind === 'policy' && !isChanged)) continue;
    const line = lineAt(index);
    if (kind === 'module') {
      hadModule = true;
      addUpTo(index + all.length);
      addModules(code, PLACE, line);
      continue;
    }
    addUpTo(index);
    done += all.length;
    if (kind === 'style') addStyle(attributes, line);
    if (kind === 'script') addScript({ attributes, line });
    if (kind === 'later' && hadModule) addScript({ attributes, line, stays: true }); // Modules wait as well, and this one comes after them.
    else if (kind === 'later') later.push({ attributes, line });
    if (kind === 'module file') {
      hadModule = true;
      const start = `import ${JSON.stringify(lead(attributes.src, PLACE).pathname)};`;
      add(`<script type="module">${start}</script>`, own, line);
      addModules(start, PLACE, line);
    }
    if (kind === 'policy') notes.push('The test left out its Content-Security-Policy.');
  }
  addUpTo(source.length);
  later.forEach(addScript);
  return { html, scripts, declared, placeOf: (line) => places[line - 1] ?? { file: own, line }, notes: [...new Set(notes)], needsServer, needsBuild };
}

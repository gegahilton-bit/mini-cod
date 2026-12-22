// What came out of trying a page, in words: for the person who gets the page, and for the model that repairs it.

import { count, formatDuration, listOf } from './text.js';

/** Refusals that come from the sandbox or from having no real click, not from a mistake in the page. */
const NOT_THE_PAGE = /pointer ?lock|AudioContext|fullscreen|full screen|ResizeObserver loop|play\(\)|user (gesture|activation|interact)|not allowed by the user agent|sandbox|insecure|permission|denied|Script error|(getUserMedia|enumerateDevices|serviceWorker|register|digest|subtle|requestAdapter|share)\b/i;
const OWN_NAME = /^ReferenceError: (Can't find variable: )?(?!webkit|moz)[a-z_$][\w$]*( is not defined|$)|before initialization/;
const NO_NETWORK = /failed to fetch|networkerror|load failed|network request|Failed to (load|construct)|importing a module|dynamically imported module|error loading dynamically/i;

/**
 * Turns raw events into problems to fix and notes about what could not be tested.
 * Each problem has `text` for people and `hint`, an extra line for the model that repairs it.
 */
export function describe(events, prepared, { loaded = true, starts = 1, before, after, tried, hidden = false } = {}) {
  const { source } = prepared;
  const problems = [];
  const outside = new Set();
  const add = (problem) => {
    if (!problems.some((known) => known.text === problem.text)) problems.push(problem);
  };
  const lines = source.split('\n');
  const at = (line) => {
    const code = short((lines[line - 1] ?? '').trim());
    return code ? { line, code } : {};
  };
  const lineAt = (index) => (index < 0 ? {} : at(source.slice(0, index).split('\n').length));

  let lostScript = false; // Then mistakes that follow from it say nothing about the page.
  let noScript = false;
  for (const { type, url, tag, use } of events) {
    if (type !== 'missing' && type !== 'blocked') continue;
    const file = localName(url);
    const isScript = tag === 'script' || /script/.test(use ?? '');
    if (file) {
      const kind = isScript || tag === 'link' || /style/.test(use ?? '') ? 'Put its code inside the page.' : 'There are no other files. Draw it with code or CSS, make the sound with code, or leave it out.';
      add({ kind: 'missing', text: `It needs a file that does not exist: ${file}`, hint: kind });
      noScript ||= isScript;
    } else if (/^https?:/i.test(url) && siteOf(url)) {
      outside.add(siteOf(url));
      lostScript ||= isScript;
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

  for (const { type, name, code, label, message } of events) {
    if (type !== 'handler') continue;
    const [start] = String(code).trim().split('\n');
    const place = lineAt(start ? source.indexOf(start) : -1);
    // Without its closing quotation mark, an attribute goes on into the tags that follow.
    add(/<\/?[a-z]/i.test(code)
      ? { kind: 'error', text: `The quotation mark that ends ${name} is missing`, hint: 'Look at the quotation marks and brackets in this attribute.', ...place }
      : { kind: 'error', text: `The code in ${name} of “${label}” cannot be read: ${message}`, hint: 'If a text is put into this code, its quotation marks get in the way. Use addEventListener instead.', code: short(String(code)), ...place });
  }

  for (const { type, name, message: full, line } of events) {
    if (type !== 'error') continue;
    const message = full.replace("Failed to execute 'dispatchEvent' on 'EventTarget': ", '');
    if (/^(NotAllowedError|SecurityError|AbortError|NotSupportedError)$/.test(name)) continue;
    if (NOT_THE_PAGE.test(message) && !OWN_NAME.test(message)) continue;
    if (outside.size && NO_NETWORK.test(message)) continue;
    // With a library missing, errors about it say nothing about the page itself.
    if (lostScript && /is not defined|undefined|null|Can't find variable/i.test(message)) continue;
    const unreadable = /^SyntaxError/.test(message) && !/JSON/.test(message) && prepared.unreadable !== false;
    const hint = unreadable ? 'The browser ignores the whole script because of this.' : '';
    add({ kind: 'error', text: message, ...at(prepared.sourceLine(line)), hint });
  }

  // The rest is only worth saying when nothing above explains it.
  const notes = [];
  if (!lostScript && !noScript && !problems.some(({ kind }) => kind === 'error' || kind === 'stuck')) {
    const { problems: found, notes: remarks } = describeControls(events, source, lineAt);
    found.forEach(add);
    notes.push(...remarks);
  }
  // A hidden tab does not draw at all.
  if (!problems.some(({ kind }) => kind !== 'deaf') && !outside.size && !hidden && loaded) {
    if (before?.blank && after?.blank) {
      add({ kind: 'blank', text: 'The page is blank: nothing can be seen on it', hint: 'Make the page show its content as soon as it opens.' });
    } else if (before?.emptyCanvas && after?.emptyCanvas) {
      add({ kind: 'blank', text: 'Nothing is ever drawn on the canvas', hint: 'Check that the drawing code runs, has a size to draw in, uses colours that can be seen, and is not painted over afterwards.' });
    }
  }

  return {
    problems: problems.slice(0, 6),
    notes,
    outside: [...outside],
    unsure: lostScript,
    tried: { buttons: tried?.buttons ?? 0, fields: tried?.fields ?? 0, keys: tried?.keys ?? 0, seconds: tried?.seconds ?? 0 },
  };
}

// ---------------------------------------------------------------- what does nothing

const GAME = /\bgame\s?over\b|\bscore\b|\byou (win|won|lose|lost)\b|\blives\b/i;
const BY_ITSELF = /getGamepads|auto-?play|autopilot|\bdemo\b|simulat|screen ?saver|self-playing|\b(AI|bots?)\b/i;
const CLICK = /addEventListener\(\s*['"`](?:(?:dbl)?click|(?:mouse|pointer)(?:down|up)|touch(?:start|end))\b|\.on(?:click|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend)\s*=/;
const HINTS = {
  written: 'No code listens for it. Make it do what it says, or take it out.',
  made: 'They are made without a click listener. Add one when each of them is made.',
  restart: 'What is made for a new start gets no click listener. Add one each time something is made, or listen on the element around them.',
  result: 'It gets the result of a function as its click listener, not the function itself. Write () => doSomething(x) instead of doSomething(x).',
};

/** Buttons, cards and links that do nothing when they are clicked, and games without any controls. */
function describeControls(events, source, lineAt) {
  const problems = [];
  const notes = [];
  const rounds = events.filter(({ type }) => type === 'controls');
  const list = (key) => rounds.flatMap((round) => (Array.isArray(round[key]) ? round[key] : []));
  const texts = (value) => (Array.isArray(value) ? value.filter((text) => typeof text === 'string').map((text) => text.slice(0, 80)) : []);
  if (!rounds.length) return { problems, notes };

  const words = source.replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');
  if (rounds.every(({ deaf }) => deaf) && rounds.some(({ stage }) => stage) && GAME.test(words) && !BY_ITSELF.test(words)) {
    problems.push({ kind: 'deaf', text: 'It cannot be played: the page does not react to keys, clicks or touch', hint: 'Add the controls: listen for keydown, and for clicks or touch as well.' });
  }

  const live = new Set(list('live'));
  const groups = new Map();
  for (const { key, why, id, labels, selectors } of list('idle').filter(Boolean)) {
    if (!texts(labels).length || (live.has(key) && why !== 'restart')) continue; // Or it did something in another round.
    const asked = why === 'early' ? askedForClicks(source, texts(selectors)) : null;
    if (why === 'early' && !asked) continue;
    if (!groups.has(why)) groups.set(why, { names: new Set(), index: -1, asked });
    const group = groups.get(why);
    texts(labels).forEach((label) => group.names.add(label));
    if (group.index < 0) group.index = asked?.index ?? (why === 'written' || why === 'result' ? findButton(source, id, texts(labels)[0]) : -1);
  }
  const unknown = [...new Set(texts(list('unknown')))].slice(0, 3);
  for (const [why, { names, index, asked }] of groups) {
    const what = `${nameSome([...names])} ${names.size === 1 ? 'is' : 'are'} clicked`;
    if (why === 'written' && !hasCode(source)) {
      notes.push(`Nothing happens when ${what}, because the page has no code for that.`);
      continue;
    }
    const hint = asked
      ? `The code asks for "${asked.selector}" before there is any, so none of them gets a click listener. Add it when each of them is made, or listen on the element around them.`
      : [HINTS[why], why === 'written' && unknown.length > 0 && `The code looks for ${listOf(unknown)}, which ${unknown.length === 1 ? 'is' : 'are'} not on the page.`].filter(Boolean).join(' ');
    problems.push({ kind: 'idle', text: `${why === 'restart' ? 'After a new start, nothing' : 'Nothing'} happens when ${what}`, ...lineAt(index), hint });
  }

  const links = new Map(list('links').filter(Boolean).map(({ id, label }) => texts([id, label])).filter((link) => link.length === 2));
  if (links.size) {
    const [id] = links.keys();
    const names = nameSome([...new Set(links.values())]);
    const text = links.size === 1 ? `The link ${names} leads to a part of the page that does not exist` : `The links ${names} lead to parts of the page that do not exist`;
    problems.push({ kind: 'link', text, ...lineAt(source.indexOf(`#${id}`)), hint: `Give the right part of the page id="${id}", or change the link.` });
  }
  return { problems, notes };
}

/** “7”, “8”, “9” and 11 more */
function nameSome(names) {
  const quoted = names.map((name) => `“${name}”`);
  return quoted.length > 4 ? `${quoted.slice(0, 3).join(', ')} and ${quoted.length - 3} more` : listOf(quoted);
}

/** Where the code asks for one of the selectors in order to add click listeners to what it finds, or null. */
function askedForClicks(source, selectors) {
  for (const selector of selectors) {
    const name = escape(selector.replace(/^[.#]/, ''));
    const question = new RegExp(`(?:['"\`]${escape(selector)}|getElement\\w+\\(\\s*['"\`]${name})['"\`]`, 'g');
    for (const { index, 0: found } of source.matchAll(question)) {
      if (CLICK.test(source.slice(index + found.length, index + found.length + 300))) return { selector, index };
      const [, variable] = /([\w$]+)\s*=[^=;\n]*$/.exec(source.slice(Math.max(0, index - 200), index)) ?? [];
      if (variable && new RegExp(`(?<![\\w$])${escape(variable)}\\b[\\s\\S]{0,300}?(?:${CLICK.source})`).test(source.slice(index))) return { selector, index };
    }
  }
  return null;
}

function findButton(source, id, label = '') {
  const pattern = id ? `\\bid\\s*=\\s*["']?${escape(id)}(?![\\w-])` : `>\\s*${escape(label).replace(/ /g, '\\s+')}\\s*<`;
  return source.search(new RegExp(pattern));
}

/** Whether the page does anything by itself. Settings for a style library are no code in this sense. */
function hasCode(source) {
  const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  return scripts.some(([, tag, code]) => /\S/.test(code) && !/\btype\s*=\s*["']?[\w/+.-]*(json|importmap|template)/i.test(tag) && !/^\s*tailwind\.config\b/.test(code))
    || /<[a-z][^>]*\son[a-z]+\s*=/i.test(source);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const short = (text) => (text.length > 160 ? `${text.slice(0, 160)}…` : text);

// ---------------------------------------------------------------- addresses

/** The name of a file the page expected next to itself, or '' for an address elsewhere. */
function localName(url) {
  const base = new URL('.', globalThis.document?.baseURI ?? 'http://localhost/').href;
  if (url.startsWith(base)) return decode(url.slice(base.length));
  const { origin } = new URL(base);
  if (url.startsWith(`${origin}/`)) return url.slice(origin.length);
  return isLocalFile(url) && !/^(inline|eval|data|blob|wasm-eval|trusted-types)/.test(url) ? url : '';
}

/** True for an address without a site, such as "player.png". */
export function isLocalFile(url) {
  return Boolean(url) && !/^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(url);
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
  return listOf([
    buttons && count(buttons, 'button'), fields && count(fields, 'box', 'boxes'), keys && count(keys, 'key'),
    seconds >= 5 && `${formatDuration(seconds)} of random play in fast motion`,
  ].filter(Boolean));
}

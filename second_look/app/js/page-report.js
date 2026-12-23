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
export function describe(events, prepared, { opened = true, loaded = true, starts = 1, before, after, tried = {}, hidden = false, frozen = false } = {}) {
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
  const controls = events.filter(({ type }) => type === 'controls');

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
    } else if (/^(https?|wss?):/i.test(url) && siteOf(url)) {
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

  if (frozen) {
    const { use, label } = events.findLast(({ type }) => type === 'uses') ?? { use: 'opened' };
    add({
      kind: 'stuck', text: `The page stops responding${FROZEN[use]?.(label) ?? ' while it is used'}`, ...(use === 'button' && lineAt(findButton(source, '', label))),
      hint: 'Something takes far too long or never ends. Look for a loop in an attribute or a text, for work on a very long list, and for a regular expression with one repetition inside another, such as (a+)+.',
    });
  }

  for (const { type, message, use, lines: way = [], early } of events) {
    if (type !== 'storm') continue;
    const places = way.map(prepared.sourceLine).filter(Boolean); // From the line that opens it to the one where it all began.
    const place = at(places[0]);
    add(use === 'prompt'
      ? { kind: 'storm', text: `The question “${message}” opens again and again`, ...place, hint: 'Stop asking when prompt() returns null, which means that the person has cancelled.' }
      : { kind: 'storm', text: `The message “${message}” opens again and again`, ...place, hint: whyAgain(places, early, prepared) });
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

  for (const { type, name, message: full, line, early } of events) {
    if (type !== 'error') continue;
    const message = full.replace("Failed to execute 'dispatchEvent' on 'EventTarget': ", '');
    if (/^(NotAllowedError|SecurityError|AbortError|NotSupportedError)$/.test(name)) continue;
    if (NOT_THE_PAGE.test(message) && !OWN_NAME.test(message)) continue;
    if (outside.size && NO_NETWORK.test(message)) continue;
    // With a library missing, errors about it say nothing about the page itself.
    if (lostScript && /is not defined|undefined|null|Can't find variable/i.test(message)) continue;
    const unreadable = /^SyntaxError/.test(message) && !/JSON/.test(message) && prepared.unreadable !== false;
    const hint = unreadable ? 'The browser ignores the whole script because of this.' : explain(message, prepared, at, controls) || whenItHappens(early);
    add({ kind: 'error', text: message, ...at(prepared.sourceLine(line)), hint });
  }

  const notes = [];
  for (const { word, text, entered } of events.filter(({ type }) => type === 'slip')) {
    if (outside.size || noScript || !SLIP.test(word) || DATA.test(text) || isAbout(source, word)) continue;
    const what = `“${word}”${text && text !== word ? `, as in “${text}”` : ''}`;
    // What was typed in or worked out from it may not have made any sense.
    const unclear = /\b(eval|Function)\s*\(/.test(source) || (entered && /^(NaN|Invalid)/.test(word));
    if (unclear) notes.push(`The page showed ${what}, at some point during the test.`);
    else add({ kind: 'slip', text: `The page shows ${what}`, hint: SLIPS[word] ?? SLIPS.object });
  }

  // The rest is only worth saying when nothing above explains it.
  let idle = [];
  let unused = [];
  if (!lostScript && !noScript && !problems.some(({ kind }) => kind === 'error' || kind === 'stuck')) {
    const found = describeControls(controls, source, lineAt);
    found.problems.forEach(add);
    notes.push(...found.notes);
    ({ idle, unused } = found);
  }
  // A hidden tab does not draw at all.
  if (!problems.some(({ kind }) => kind !== 'deaf' && kind !== 'slip') && !outside.size && !hidden && loaded) {
    if (before?.blank && after?.blank) {
      add({ kind: 'blank', text: 'The page is blank: nothing can be seen on it', hint: 'Make the page show its content as soon as it opens.' });
    } else if (before?.emptyCanvas && after?.emptyCanvas) {
      add({ kind: 'blank', text: 'Nothing is ever drawn on the canvas', hint: 'Check that the drawing code runs, has a size to draw in, uses colours that can be seen, and is not painted over afterwards.' });
    }
  }
  // Pictures from other sites do not load during the test, and some pages wait for them.
  const waits = lostScript || (outside.size > 0 && /\b(on)?(load|error|complete|decode|naturalWidth)\b/.test(source));
  if (!problems.length && !waits && !hidden && loaded && controls.length === 1 && controls[0].still === true && !UNSEEN.test(withoutStyles(source))) {
    const clicks = [...source.matchAll(/\bonclick\s*=|addEventListener\(\s*['"`]click\b/g)];
    add({
      kind: 'still', text: 'Nothing on the page changes, whatever is clicked', ...(clicks.length === 1 && lineAt(clicks[0].index)),
      hint: 'The code for a click runs without an error, but it leaves everything as it was. Go through it step by step with the first values, and make the first click change something that can be seen.',
    });
  }

  return {
    problems: problems.slice(0, 6),
    notes,
    outside: [...outside],
    unopened: !opened,
    unsure: lostScript || (opened && !frozen && !tried), // It may have put something else in its own place, or be busy all the time.
    idle, // The names of all buttons that do nothing.
    unused, // The buttons that nobody could ever click.
    tried: { buttons: tried?.buttons ?? 0, fields: tried?.fields ?? 0, keys: tried?.keys ?? 0, seconds: tried?.seconds ?? 0 },
  };
}

/** What came last before a page stopped responding. */
const FROZEN = {
  opened: () => ' as soon as it opens',
  button: (label) => ` after a click on “${label}”`,
  field: (label) => ` after something is entered in “${label}”`,
};

/** Why code cannot use a name, although it is declared somewhere. */
export const WHERE = {
  '': 'this code runs before that.',
  part: 'that only counts inside the function or block around it. Declare it outside of them, where all who use it can see it.',
  module: 'nothing outside of a module can see its names. Leave out type="module".',
};

/** Why a message may come back again and again. The condition that leads to it is often a few lines or a function away. */
function whyAgain(places, early, { conditionAt }) {
  const { line, test } = places.map(conditionAt).find(Boolean) ?? {};
  const condition = test && `the condition at line ${line} ${early ? 'is true from the start' : 'stays true'}: \`${test.slice(0, 400)}\``;
  if (early) {
    return `It opens before anything is clicked or pressed${condition ? `, because ${condition}. Work out which part of it is true with the first values, and change that.` : '. Check what the code does when the page opens.'}`;
  }
  return `Nothing else can be used while it does. ${condition ? `It comes back because ${condition}. ` : ''}Stop the timer before the message is shown.`;
}

/** Models take a mistake at the end of a game for one at its start, unless they are told. */
function whenItHappens(early) {
  if (early === undefined) return '';
  return early
    ? 'This happens as soon as the page opens.'
    : 'This does not happen when the page opens, but later, when something is clicked or a timer runs. Look for what may be different by then, such as a list that is at its end or an element that is gone from the page.';
}

/** What the model should know about an error, because it would have to search for it in the whole page. */
function explain(message, { declared, unreadable }, at, controls) {
  const [, one, other] = /^ReferenceError: (?:([\w$]+) is not defined|Can't find variable: ([\w$]+))/.exec(message) ?? [];
  if (one ?? other) {
    const place = declared?.get(one ?? other);
    if (!place) return unreadable === false ? 'It is never declared. Declare it, or use the name that was meant.' : '';
    return `It is declared at line ${place.line}, \`${at(place.line).code}\`, but ${WHERE[place.inside]}`;
  }
  if (/^RangeError.*call stack|too much recursion/i.test(message)) {
    return 'A function calls itself, or two call each other, without end. Something has to change before each call, so that it stops at some point.';
  }
  if (!/^TypeError.*\bnull\b/.test(message)) return '';
  const [unknown, late] = ['unknown', 'late'].map((key) => [...new Set(controls.flatMap((round) => namesIn(round[key])))].slice(0, 3));
  return [
    unknown.length > 0 && missing(unknown),
    late.length > 0 && `The code looks for ${listOf(late)} before ${late.length === 1 ? 'it is' : 'they are'} on the page. Run it after the HTML.`,
  ].filter(Boolean).join(' ');
}

const namesIn = (value) => (Array.isArray(value) ? value.filter((text) => typeof text === 'string').map((text) => text.slice(0, 80)) : []);
const missing = (selectors) => `The code looks for ${listOf(selectors)}, which ${selectors.length === 1 ? 'is' : 'are'} not on the page.`;

// ---------------------------------------------------------------- words that are there by mistake

const SLIP = /^(undefined|null|NaN|Invalid Date|\[object \w{1,40}\])$/;
const DATA = /"\s*:\s*null\b|[[,]\s*null\s*[,\]]/; // Data that is shown as text, such as {"age": null}.
const SLIPS = {
  undefined: 'A value is shown that does not exist. Look for a misspelled name, a property that is not there or an index that is too high.',
  null: 'A value is shown that is still empty, such as one from localStorage that has not been saved yet. Give it a value to start with.',
  NaN: 'Something is worked out with a value that is not a number, such as one that has not been set yet.',
  'Invalid Date': 'A date is made from something that cannot be read as one.',
  object: 'A whole object is shown as text. Show one of its properties instead.',
};

/** Whether the author has written the word on purpose, as in a quiz about JavaScript. */
function isAbout(source, word) {
  const part = word.startsWith('[object') ? '[object' : word;
  const text = source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi, ' ');
  if (text.includes(part)) return true;
  const code = source.replace(/typeof\s+[\w.$]+\s*[!=]==?\s*(['"`])undefined\1/g, '');
  const strings = code.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\[\s\S])*`/g) ?? [];
  return strings.some((string) => string.replace(/\$\{[^{}]*\}/g, '').includes(part));
}

// ---------------------------------------------------------------- what does nothing

const withoutStyles = (source) => source.replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');

/** Signs that a click may do something that nobody can see on the page, or that the page waits for something else than clicks. */
const UNSEEN = new RegExp([
  /<script[^>]*\ssrc\b|<link[^>]*stylesheet|<(animate|set\b|marquee)/,
  /\b(audio|\w*AudioContext|speechSynthesis|console|navigator|location|history|cookie|fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|Notification|Date|isTrusted)\b/,
  /scroll|selection|fullscreen|pointerLock|popover|styleSheet|cssRules|insertRule|execCommand|attachShadow|postMessage|beginElement|\bdownload\b/,
  /\b(animate|blur|cancelAnimationFrame|clear(Interval|Timeout)|close|focus|open|print|share|submit)\s*\(/,
  /(['"`]|\bon)(dblclick|contextmenu|mouse\w+|pointer\w+|touch\w+|drag\w*|drop|wheel|key\w+|paste|copy|gamepad\w*|device\w*)\b/,
].map((pattern) => pattern.source).join('|'), 'i');

const GAME = /\bgame\s?over\b|\bscore\b|\byou (win|won|lose|lost)\b|\blives\b/i;
const BY_ITSELF = /getGamepads|auto-?play|autopilot|\bdemo\b|simulat|screen ?saver|self-playing|\b(AI|bots?)\b/i;
const CLICK = /addEventListener\(\s*['"`](?:(?:dbl)?click|(?:mouse|pointer)(?:down|up)|touch(?:start|end))\b|\.on(?:click|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend)\s*=/;
const HINTS = {
  written: 'No code listens for it. Make it do what it says, or take it out.',
  made: 'They are made without a click listener. Add one when each of them is made.',
  restart: 'What is made for a new start gets no click listener. Add one each time something is made, or listen on the element around them.',
  result: 'It gets the result of a function as its click listener, not the function itself. Write () => doSomething(x) instead of doSomething(x).',
  backwards: 'It can be seen as long as it has no click listener, and is hidden as soon as it gets one. Hide it at first, and show it when it can be used.',
};
const WRITTEN = ['written', 'result', 'backwards']; // Reasons that are about a button in the page's own HTML.

/** Buttons, cards and links that do nothing when they are clicked, and games without any controls. */
function describeControls(rounds, source, lineAt) {
  const problems = [];
  const notes = [];
  const accused = [];
  const list = (key) => rounds.flatMap((round) => (Array.isArray(round[key]) ? round[key] : []));
  if (!rounds.length) return { problems, notes, idle: accused, unused: [] };

  const words = withoutStyles(source);
  if (rounds.every(({ deaf }) => deaf) && rounds.some(({ stage }) => stage) && GAME.test(words) && !BY_ITSELF.test(words)) {
    problems.push({ kind: 'deaf', text: 'It cannot be played: the page does not react to keys, clicks or touch', hint: 'Add the controls: listen for keydown, and for clicks or touch as well.' });
  }

  const live = new Set(list('live'));
  const groups = new Map();
  for (const { key, why, id, labels, selectors } of list('idle').filter(Boolean)) {
    if (!namesIn(labels).length || (live.has(key) && why !== 'restart')) continue; // Or it did something in another round.
    const asked = why === 'early' ? askedForClicks(source, namesIn(selectors)) : null;
    if (why === 'early' && !asked) continue;
    if (!groups.has(why)) groups.set(why, { names: new Set(), index: -1, asked });
    const group = groups.get(why);
    namesIn(labels).forEach((label) => group.names.add(label));
    accused.push(String(key), ...namesIn(labels));
    if (group.index < 0) group.index = asked?.index ?? (WRITTEN.includes(why) ? findButton(source, id, namesIn(labels)[0]) : -1);
  }
  const unknown = [...new Set(namesIn(list('unknown')))].slice(0, 3);
  for (const [why, { names, index, asked }] of groups) {
    const what = `${nameSome([...names])} ${names.size === 1 ? 'is' : 'are'} clicked`;
    if (why === 'written' && !hasCode(source)) {
      notes.push(`Nothing happens when ${what}, because the page has no code for that.`);
      continue;
    }
    const hint = asked
      ? `The code asks for "${asked.selector}" before there is any, so none of them gets a click listener. Add it when each of them is made, or listen on the element around them.`
      : [HINTS[why], why === 'written' && unknown.length > 0 && missing(unknown)].filter(Boolean).join(' ');
    problems.push({ kind: 'idle', text: `${why === 'restart' ? 'After a new start, nothing' : 'Nothing'} happens when ${what}`, ...lineAt(index), hint });
  }

  const locked = rounds.map(({ disabled }) => namesIn(disabled)).reduce((all, some) => all.filter((label) => some.includes(label)));
  if (locked.length) {
    const names = nameSome([...new Set(locked)]);
    notes.push(locked.length === 1 ? `${names} could never be clicked, because it stayed disabled.` : `${names} could never be clicked, because they stayed disabled.`);
  }

  const links = new Map(list('links').filter(Boolean).map(({ id, label }) => namesIn([id, label])).filter((link) => link.length === 2));
  if (links.size) {
    const [id] = links.keys();
    const names = nameSome([...new Set(links.values())]);
    const text = links.size === 1 ? `The link ${names} leads to a part of the page that does not exist` : `The links ${names} lead to parts of the page that do not exist`;
    problems.push({ kind: 'link', text, ...lineAt(source.indexOf(`#${id}`)), hint: `Give the right part of the page id="${id}", or change the link.` });
  }

  const never = rounds.map(({ unused }) => (Array.isArray(unused) ? unused : []).map((item) => namesIn([item?.name, item?.label])).filter((item) => item.length === 2));
  const unused = never[0].filter(([name]) => never.every((round) => round.some(([other]) => other === name)))
    .map(([name, label]) => ({ name, label, ...lineAt(findButton(source, name.startsWith('#') ? name.slice(1) : '', label)) }));
  return { problems, notes, idle: accused, unused };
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

/** What there is to say about a page that was opened, but could not be tried out. */
export const SILENT = 'It gave no answer after that, so its buttons and keys were not tried.';

/** "3 buttons, 1 box, 10 keys and 2 min of random play in fast motion" */
export function describeTried({ buttons, fields, keys, seconds = 0 }) {
  return listOf([
    buttons && count(buttons, 'button'), fields && count(fields, 'box', 'boxes'), keys && count(keys, 'key'),
    seconds >= 5 && `${formatDuration(seconds)} of random play in fast motion`,
  ].filter(Boolean));
}

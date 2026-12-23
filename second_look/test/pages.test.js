import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acorn from '../app/vendor/acorn.js';
import { pageControls } from '../app/js/page-controls.js';
import { pageHook } from '../app/js/page-hook.js';
import { describe, describeTried } from '../app/js/page-report.js';
import { pageTester } from '../app/js/page-tester.js';
import { fenceLoosePage, findPage, guardLoops, isPage, preparePage, replaceFence } from '../app/js/pages.js';

const page = '<!DOCTYPE html>\n<html>\n<head><title>T</title></head>\n<body>\n<script>\nlet a = 1;\nboom();\n</script>\n</body>\n</html>';
const fence = (lang, code) => `\`\`\`${lang}\n${code}\n\`\`\``;

test('only whole pages are picked up, and the last one wins', () => {
  assert.equal(findPage('No code here'), null);
  assert.equal(findPage(`Use a link:\n${fence('html', '<a href="x">x</a>')}`), null);
  assert.equal(findPage(fence('js', 'const s = "<!doctype html>";')), null);
  assert.equal(findPage('```html\n<!doctype html><p>unfinished'), null);
  assert.equal(findPage('```html\n<!doctype html><p>no fence at the end</html>\n').html, '<!doctype html><p>no fence at the end</html>\n');
  assert.equal(findPage(`${fence('html', page)}\nor\n${fence('', '<!doctype html><p>two')}`).html, '<!doctype html><p>two');
  assert.equal(findPage(fence('html', page)).joined, false);
});

test('a page without <html> counts too, but an example does not', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `// ${index}`).join('\n');
  const part = `<canvas id="c"></canvas>\n<script>\n${lines}\ndraw();\n</script>`;
  assert.equal(findPage(`Here:\n${fence('html', part)}`).html, part);
  assert.equal(findPage(`${fence('html', page)}\n${fence('html', part)}`).html, page, 'a whole page comes first');
  assert.equal(findPage(`\`\`\`html\n${part}`), null, 'still being written');
  for (const [lang, code] of [
    ['html', '<canvas id="c"></canvas>\n<script>\ndraw();\n</script>'], ['js', part], ['', part], ['vue', part],
    ['html', `<div>\n${lines}\n</div>`], ['html', `<div></div>\n<script src="a.js"></script>\n${lines}`], ['html', part.replace('canvas', 'meta')],
  ]) assert.equal(isPage(lang, code), false, code);
});

test('a page in separate files is put together', () => {
  const answer = [
    fence('html', '<!doctype html><html><head><link rel="stylesheet" href="style.css"><link rel="icon" href="x.png"><script src="https://cdn.jsdelivr.net/npm/a"></script><script src="app.js" defer></script></head><body><p>Hi</p></body></html>'),
    fence('css', 'p { color: red }'),
    fence('javascript', 'const a = "$&</script>";'),
  ].join('\n\n');
  const { html, joined } = findPage(answer);
  assert.equal(joined, true);
  assert.match(html, /<style>\np \{ color: red \}\n<\/style><link rel="icon"/);
  assert.match(html, /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/a"><\/script><\/head>/);
  assert.match(html, /<p>Hi<\/p><script>\nconst a = "\$&<\\\/script>";\n<\/script>\n<\/body>/);
});

test('a page without a code fence gets one', () => {
  assert.equal(fenceLoosePage(`Here:\n${page}\nEnjoy`), `Here:\n${fence('html', page)}\nEnjoy`);
  assert.equal(fenceLoosePage(fence('html', page)), fence('html', page));
  assert.equal(fenceLoosePage('Every page starts with <!doctype html> and so on'), 'Every page starts with <!doctype html> and so on');
  assert.equal(fenceLoosePage('<!doctype html>\n<p>still being wr'), '```html\n<!doctype html>\n<p>still being wr');
});

test('fixed code replaces the old block and nothing else', () => {
  const answer = `Before\n${fence('html', page)}\nAfter $& $1`;
  const { fence: old } = findPage(answer);
  assert.equal(replaceFence(answer, old, '<p>$& new</p>\n\n'), `Before\n${fence('html', '<p>$& new</p>')}\nAfter $& $1`);
  const tricky = replaceFence(answer, old, 'a\n```\nb');
  assert.equal(findPage(tricky.replace('a\n', '<!doctype html>a\n')).html, '<!doctype html>a\n```\nb');
});

test('loop guards never change what code does', () => {
  const snippets = [
    'let i=0; while(i<5) i++; out(i)', 'let i=0; do i++\nwhile(i<5)\nout(i)', 'let i=0; do { i++ } while(i<5)\nout(i)',
    'let s=0; for(let a=0;a<3;a++) for(let b=0;b<3;b++) s+=a*b; out(s)', 'let i=0; for(;i<3;i++); out(i)',
    'let n=0; outer: for(let a=0;a<3;a++){ for(let b=0;b<3;b++){ if(b==1) continue outer; n++ } } out(n)',
    'let i=0; if(true) while(i<3) i++; else i=9; out(i)', 'const r=[]; for (var x in {a:1,b:2}) r.push(x); for (const c of "hi") r.push(c); out(r.join())',
    'let o=0; a: while(true){ b: while(true){ o++; if(o>3) break a; continue b } } out(o)',
    'const f=()=>{ let q=0; while(q<4) q++; return q }; class A{ static x=(()=>{let z=0; for(let i=0;i<4;i++) z+=i; return z})() } out(f()+A.x)',
    'let t=0; for(let i=0;i<2;i++) inner: for(let j=0;j<2;j++) { t++; continue inner } out(t)',
    'let t=""; for (const [k,{v}] of [["a",{v:1}]]) t+=k+v; out(t)', 'function* g(){ let i=0; while(i<3) yield i++ } out([...g()].join())',
    // Functions that call themselves.
    'const f = n => n < 2 ? n : f(n - 1) + f(n - 2); out(f(9))', 'const f = (n) => ({ n, next: n ? f(n - 1) : null }); out(JSON.stringify(f(2)))',
    'function f(n) { "use strict"; return n ? f(n - 1) : String(this) } out(f(2))', 'function $a(n){return n?$a(n-1)+1:0} out($a(5))',
    'let f, i = 0; while (i < 2) f = n => n ? f(n - 1) : i++\nout(i = f ? 2 : 0)'.replace('i < 2', 'i++ < 2'),
    'class T { #walk(n) { return n ? 1 + this.#walk(n - 1) : 0 } get deep() { return this.#walk(4) } } out(new T().deep)',
    'const o = { f(n) { return n ? o.f(n - 1) : "end" }, g: function g(n) { return n > 0 ? g(n - 1) : n } }; out(o.f(3) + o.g(2))',
  ];
  const run = (code) => {
    let result;
    new Function('out', code)((value) => { result = value; });
    return result;
  };
  for (const code of snippets) {
    const guarded = guardLoops(acorn, code, 'script');
    assert.ok(guarded.includes('__loopGuard'), code);
    assert.equal(run(guarded), run(code), code);
  }
});

test('functions that call themselves are guarded, and others are left alone', () => {
  const guard = (code) => guardLoops(acorn, code, 'script');
  assert.equal(guard('function f(n) { "use strict"; return f(n) }'), 'function f(n) { "use strict"; globalThis.__loopGuard?.(1, \'function\');return f(n) }');
  assert.equal(guard('\nconst f = n => f(n)'), "\nconst f = n => (globalThis.__loopGuard?.(2, 'function'),f(n))");
  for (const code of ['function f(n) { return g(n) }', 'const f = () => prefixf()', 'f(1); const g = [() => f(2)]']) assert.equal(guard(code), code);
});

test('preparing a page guards its scripts and leaves everything else alone', () => {
  const html = '<!-- <head> --><!DOCTYPE html>\n<html>\n<head lang="a>b">\n<script type="application/json">{"while":1}</script>\n<script src="x.js"></script>\n<script>\nwhile (go()) step();\n</script><script type="module">\nlet x = ;\n</script></head></html>';
  const prepared = preparePage(html, { acorn, testing: true, limit: 9, base: 'http://localhost/' });
  assert.ok(prepared.html.includes('{"while":1}</script>'));
  assert.ok(prepared.html.includes('while (go()) {globalThis.__loopGuard?.(7);step();}'));
  assert.ok(prepared.html.includes('\nlet x = ;\n</script>'), 'a script with a mistake is left for the browser to report');
  assert.ok(prepared.html.includes('<head lang="a>b"><base href="http://localhost/"><script>('));
  assert.ok(prepared.html.includes('({"limit":9,"files":[]})'));
  assert.match(prepared.html, /function pageTester\([\s\S]+function pageControls\([\s\S]+function pageHook\(/);
  assert.doesNotMatch(preparePage(html, { acorn }).html, /pageTester|pageControls/, 'a page that is only opened does not need the tester');
  assert.equal(prepared.source, html);
  assert.deepEqual([prepared, preparePage(page, { acorn }), preparePage(page)].map(({ unreadable }) => unreadable), [true, false, undefined]);
  assert.equal(preparePage('<script src="x.js">let x = ;</script>', { acorn }).unreadable, false, 'what is in there is never run');
  const start = (page) => preparePage(page).html.split('<base')[0];
  assert.equal(start('<!doctype html><p>x'), '<!doctype html>');
  assert.equal(start('<p>x'), '');
  assert.equal(start('<!doctype html><html lang=en><header>x</header>'), '<!doctype html><html lang=en>');
  assert.equal(start('<!doctype html><script>const a = "<head>";</script><p>'), '<!doctype html>');
});

test('line numbers are turned back into those of the original page', () => {
  for (const source of [page, page.replaceAll('\n<h', '<h'), '<p>a\n<p>b\n<p>c']) {
    const prepared = preparePage(source, { acorn });
    const shown = prepared.html.split('\n');
    const lines = source.split('\n');
    lines.forEach((text, index) => {
      if (index === 0 || shown.indexOf(text) < 0) return;
      assert.equal(prepared.sourceLine(shown.lastIndexOf(text) + 1), index + 1, text);
    });
  }
});

test('events become problems with the line they came from', () => {
  const prepared = preparePage(page, { acorn });
  const shown = prepared.html.split('\n').lastIndexOf('boom();') + 1;
  const base = 'http://localhost/';
  const report = describe([
    { type: 'error', name: 'ReferenceError', message: 'ReferenceError: boom is not defined', line: shown },
    { type: 'missing', url: `${base}player.png`, tag: 'img' },
    { type: 'blocked', url: `${base}player.png`, use: 'img-src' },
    { type: 'stuck', line: 6 },
    { type: 'error', name: 'NotAllowedError', message: 'NotAllowedError: play() failed', line: 0 },
    { type: 'error', name: 'SyntaxError', message: 'SyntaxError: Unexpected token', line: 0 },
  ], prepared, { tried: { buttons: 1, fields: 0, keys: 10 } });
  assert.deepEqual(report.problems.map((p) => [p.kind, p.text, p.line, p.code]), [
    ['missing', 'It needs a file that does not exist: player.png', undefined, undefined],
    ['stuck', 'A loop never ends, which would freeze the page', 6, 'let a = 1;'],
    ['error', 'ReferenceError: boom is not defined', 7, 'boom();'],
    ['error', 'SyntaxError: Unexpected token', undefined, undefined],
  ]);
  assert.deepEqual(report.tried, { buttons: 1, fields: 0, keys: 10, seconds: 0 });
});

const findings = (source, ...rounds) => describe(rounds.map((round) => ({ type: 'controls', idle: [], live: [], links: [], unknown: [], ...round })), preparePage(source, { acorn }));
const withCode = (body, code) => `<!doctype html>\n<body>\n${body}\n<script>\n${code}\n</script>`;

test('buttons that do nothing are named, with a hint that helps to fix them', () => {
  const source = withCode('<button id="add">Add</button>\n<button>Two\n words</button>', "document.querySelector('#addButton');");
  const add = { key: '#add', why: 'written', id: 'add', labels: ['Add'], selectors: [] };
  const [problem, ...others] = findings(source, { idle: [add], unknown: ['#addButton'] }).problems;
  assert.deepEqual(others, []);
  assert.deepEqual([problem.kind, problem.text, problem.line], ['idle', 'Nothing happens when “Add” is clicked', 3]);
  assert.match(problem.hint, /No code listens for it\..+The code looks for #addButton, which is not on the page\./);

  const words = (names) => findings(source, { idle: names.map((name) => ({ key: name, why: 'written', id: '', labels: [name], selectors: [] })) }).problems.map(({ text, line }) => [text, line]);
  assert.deepEqual(words(['Two words']), [['Nothing happens when “Two words” is clicked', 4]]);
  assert.deepEqual(words(['a', 'b']), [['Nothing happens when “a” and “b” are clicked', undefined]]);
  assert.deepEqual(words([...'123456']), [['Nothing happens when “1”, “2”, “3” and 3 more are clicked', undefined]]);

  const reasons = { made: /without a click listener/, result: /not the function itself/, restart: /each time something is made/ };
  for (const [why, hint] of Object.entries(reasons)) assert.match(findings(source, { idle: [{ ...add, why }] }).problems[0].hint, hint);
  assert.equal(findings(source, { idle: [{ ...add, why: 'restart' }], live: ['#add'] }).problems[0].text, 'After a new start, nothing happens when “Add” is clicked');
});

test('nothing is blamed that worked at some point, that other mistakes explain, or that never had any code', () => {
  const source = withCode('<button id="add">Add</button>', 'go();');
  const idle = [{ key: '#add', why: 'written', id: 'add', labels: ['Add'], selectors: [] }];
  assert.equal(findings(source, { idle }).problems.length, 1);
  assert.deepEqual(findings(source, { idle }, { live: ['#add'] }).problems, []);
  const also = (...events) => describe([{ type: 'controls', idle, live: [], links: [], unknown: [] }, ...events], preparePage(source, { acorn })).problems.map(({ kind }) => kind);
  assert.deepEqual(also({ type: 'error', name: 'TypeError', message: 'TypeError: x', line: 0 }), ['error']);
  assert.deepEqual(also({ type: 'stuck', line: 1 }), ['stuck']);
  assert.deepEqual(also({ type: 'missing', url: 'http://localhost/app.js', tag: 'script' }), ['missing']);
  assert.deepEqual(also({ type: 'missing', url: 'https://cdn.example/lib.js', tag: 'script' }), []);
  assert.deepEqual(also({ type: 'missing', url: 'http://localhost/cat.png', tag: 'img' }), ['missing', 'idle']);

  for (const code of ['', '<script></script>', '<script src="https://cdn.tailwindcss.com"></script><script>tailwind.config = {}</script>', '<script type="application/ld+json">{}</script>']) {
    const { problems, notes } = findings(`<!doctype html><button id="add">Add</button>${code}`, { idle });
    assert.deepEqual(problems, [], code);
    assert.deepEqual(notes, ['Nothing happens when “Add” is clicked, because the page has no code for that.'], code);
  }
});

test('things are only expected to react when the code tries to make them', () => {
  const early = (code, selectors = ['.card']) => findings(withCode('<div id="b"></div>', code), { idle: [{ key: 'div.card', why: 'early', id: '', labels: ['card'], selectors }] }).problems;
  for (const code of [
    "document.querySelectorAll('.card').forEach((card) => {\n  card.addEventListener('click', flip);\n});",
    'const cards = document.querySelectorAll(".card");\nstart();\ncards.forEach(c => c.onclick = flip);',
    "for (const c of document.getElementsByClassName('card')) c.addEventListener('pointerdown', flip);",
  ]) {
    const [{ text, line, hint }] = early(code);
    assert.deepEqual([text, line], ['Nothing happens when “card” is clicked', 5]);
    assert.match(hint, /asks for "\.card" before there is any/);
  }
  for (const code of ["document.querySelectorAll('.card').forEach((card) => observer.observe(card));", "document.querySelectorAll('.cards').forEach((c) => { c.onclick = flip; });"]) assert.deepEqual(early(code), [], code);
});

test('links that lead nowhere and games without controls are found', () => {
  const source = withCode('<a href="#menu">Menu</a>', '');
  const [link] = findings(source, { links: [{ label: 'Menu', id: 'menu' }] }).problems;
  assert.deepEqual([link.kind, link.text, link.line], ['link', 'The link “Menu” leads to a part of the page that does not exist', 3]);
  assert.equal(findings(source, { links: [{ label: 'A', id: 'a' }, { label: 'B', id: 'b' }] }).problems[0].text, 'The links “A” and “B” lead to parts of the page that do not exist');

  const game = (words, state = { deaf: true, stage: true }) => findings(withCode(`<canvas></canvas><p>${words}</p>`, 'loop();'), state).problems.map(({ kind }) => kind);
  assert.deepEqual(game('Score: 0'), ['deaf']);
  assert.deepEqual(game('Score: 0', { deaf: true, stage: false }), []);
  assert.deepEqual(game('Score: 0', { deaf: false, stage: true }), []);
  assert.deepEqual(game('Score of the bot: 0'), []);
  assert.deepEqual(game('Stars'), []);
});

test('code in an attribute that cannot be read is explained', () => {
  const source = '<!doctype html>\n<button onclick="add(\'=\')}>=</button>\n<button class="wide">Clear</button>\n<button onclick="say(\'it\'s\')">Say</button>';
  const handler = (code) => describe([{ type: 'handler', name: 'onclick', label: 'Say', code, message: 'Invalid or unexpected token' }], preparePage(source, { acorn })).problems[0];
  const open = handler("add('=')}>=</button>\n<button class=");
  assert.deepEqual([open.kind, open.text, open.line], ['error', 'The quotation mark that ends onclick is missing', 2]);
  const other = handler("say('it's')");
  assert.deepEqual([other.text, other.line], ['The code in onclick of “Say” cannot be read: Invalid or unexpected token', 4]);
  const made = handler("buy('Bob's')"); // Put together by a script, so it is nowhere in the page.
  assert.deepEqual([made.line, made.code], [undefined, "buy('Bob's')"]);
});

test('a script is only called unreadable when it is', () => {
  const event = { type: 'error', name: 'SyntaxError', message: "SyntaxError: Failed to execute 'dispatchEvent' on 'EventTarget': Unexpected end of input", line: 0 };
  const hint = (source, options) => describe([event], preparePage(source, options)).problems.map((problem) => [problem.text, problem.hint])[0];
  const broken = withCode('', 'let x = ;');
  assert.deepEqual(hint(broken, { acorn }), ['SyntaxError: Unexpected end of input', 'The browser ignores the whole script because of this.']);
  assert.match(hint(broken, {})[1], /whole script/, 'without the parser nobody knows');
  assert.equal(hint(page, { acorn })[1], '');
});

test('a button that is hidden as soon as it works is found, and one that stays disabled is mentioned', () => {
  const source = withCode('<button id="next">Next</button>\n<button id="reset" disabled>Reset</button>', 'go();');
  const [problem] = findings(source, { idle: [{ key: '#next', why: 'backwards', id: 'next', labels: ['Next'], selectors: [] }] }).problems;
  assert.deepEqual([problem.kind, problem.text, problem.line], ['idle', 'Nothing happens when “Next” is clicked', 3]);
  assert.match(problem.hint, /Hide it at first/);

  const notes = (...rounds) => findings(source, ...rounds.map((disabled) => ({ disabled }))).notes;
  assert.deepEqual(notes(['Reset']), ['“Reset” could never be clicked, because it stayed disabled.']);
  assert.deepEqual(notes(['A', 'B']), ['“A” and “B” could never be clicked, because they stayed disabled.']);
  assert.deepEqual([notes(['Reset'], []), notes(['Reset'], undefined), notes([])], [[], [], []], 'it could be in another round');
});

test('words that get onto a page by mistake are found', () => {
  const slip = (source, word, more = {}) => describe([{ type: 'slip', word, text: '', entered: false, ...more }], preparePage(source, { acorn }));
  const list = withCode('<ul id="list"></ul>', "list.innerHTML = items.map((item) => `<li>${item.nam}</li>`).join('');");
  const { problems: [problem], notes } = slip(list, 'undefined', { text: 'Buy undefined today' });
  assert.deepEqual([problem.kind, problem.text, notes], ['slip', 'The page shows “undefined”, as in “Buy undefined today”', []]);
  assert.match(problem.hint, /misspelled name/);
  assert.equal(slip(list, 'undefined', { text: 'undefined' }).problems[0].text, 'The page shows “undefined”');
  assert.match(slip(list, '[object Object]').problems[0].hint, /one of its properties/);

  const remark = ({ problems, notes: [note] }) => [problems.length, note];
  assert.deepEqual(remark(slip(list, 'NaN', { entered: true, text: 'BMI: NaN' })), [0, 'The page showed “NaN”, as in “BMI: NaN”, at some point during the test.']);
  assert.deepEqual(remark(slip(withCode('<input id="sum">', 'sum.value = eval(sum.value);'), 'undefined')), [0, 'The page showed “undefined”, at some point during the test.']);

  const nothing = ({ problems, notes: remarks }) => assert.deepEqual([problems, remarks], [[], []]);
  for (const code of ["const answers = ['null', 'undefined'];", 'say("It is undefined");', "say('It\\'s undefined');", 'say(`${name} is undefined`);']) nothing(slip(withCode('', code), 'undefined'));
  nothing(slip(withCode('<p>In JavaScript, 0 / 0 is NaN.</p>', 'go();'), 'NaN'));
  nothing(slip(withCode('', "if (Object.prototype.toString.call(x) === '[object Array]') go();"), '[object Object]'));
  nothing(describe([{ type: 'missing', url: 'https://api.example/weather.js', tag: 'script' }, { type: 'slip', word: 'undefined', text: '' }], preparePage(list, { acorn })));
  for (const code of ["if (typeof Chart === 'undefined') go();", 'if (x === undefined) go();', 'say(`${x === undefined ? 1 : 2}`);', '// It is undefined\n']) assert.equal(slip(withCode('', code), 'undefined').problems.length, 1, code);
  for (const word of ['constructor', '', 'nullify', 'x undefined']) nothing(slip(list, word));
  assert.match(slip(withCode('', "best.textContent = localStorage.getItem('best');"), 'null').problems[0].hint, /localStorage/);
  nothing(slip(withCode('<p>null und nichtig</p>', 'go();'), 'null'));
  for (const text of ['{"a":null}', '{ "name": "Ann", "age": null }', '[1, null, 3]', '[null,2]']) nothing(slip(list, 'null', { text }));
  for (const text of ['Best: null', 'Hello, null!', 'null', '']) assert.equal(slip(list, 'null', { text }).problems.length, 1, text);
});

test('a page that sends nonsense cannot break the report', () => {
  const odd = [null, 5, 'x', [], {}, { key: {}, why: 'written', labels: 7 }, { key: 1, why: '__proto__', labels: [{ toString: 1 }, null], selectors: {} }, { why: 'early', labels: ['a'], selectors: [5, '((', null] }];
  for (const value of [undefined, null, 'x', 7, {}, odd]) {
    const { problems, notes, unused } = findings(page, { idle: value, live: value, links: value, unknown: value, late: value, disabled: value, unused: value });
    assert.deepEqual([problems, notes.length < 2, unused], [[], true, []]);
  }
  assert.doesNotThrow(() => describe([{ type: 'handler', name: '', label: '', code: '', message: '' }], preparePage(page)));
});

test('the code that is put into a page uses no name that the page could take for itself', () => {
  for (const code of [pageHook, pageControls, pageTester]) {
    const made = new Set();
    const used = new Set();
    const make = (pattern) => {
      if (pattern?.type === 'Identifier') made.add(pattern.name);
      else if (pattern) [pattern.left, pattern.argument, ...(pattern.elements ?? []), ...(pattern.properties ?? []).map((item) => item.value ?? item)].forEach(make);
    };
    const visit = (node) => {
      if (/Function/.test(node.type)) [node.id, ...node.params].forEach(make);
      if (node.type === 'VariableDeclarator') make(node.id);
      if (node.type === 'CatchClause') make(node.param);
      for (const [key, value] of Object.entries(node)) {
        for (const child of [value].flat()) {
          if (child?.type === 'Identifier' && (node.computed || !/^(key|property)$/.test(key))) used.add(child.name);
          else if (child?.type) visit(child);
        }
      }
    };
    visit(acorn.parse(`(${code})`, { ecmaVersion: 'latest' }));
    const cannotBeTaken = ['window', 'document', 'location', 'undefined', 'Infinity', 'arguments'];
    assert.deepEqual([...used].filter((name) => !made.has(name) && !cannotBeTaken.includes(name)), [], code.name);
  }
});

test('pages that lock people out are a problem', () => {
  const prepared = preparePage(page, { acorn });
  const report = describe([
    { type: 'storm', message: 'Game over', use: 'alert' },
    { type: 'storm', message: 'Your guess?', use: 'prompt' },
    { type: 'stuck', line: 6, use: 'function' },
  ], prepared, { starts: 3 });
  assert.deepEqual(report.problems.map((p) => [p.kind, p.text]), [
    ['stuck', 'A function that calls itself takes too long, which would freeze the page'],
    ['storm', 'The message “Game over” opens again and again'],
    ['storm', 'The question “Your guess?” opens again and again'],
    ['storm', 'The page keeps loading itself again'],
  ]);
  assert.match(report.problems[2].hint, /cancelled/);
  assert.deepEqual(describe([], prepared, { starts: 2 }).problems, []);
});

test('the model is told where a message comes from that opens again and again, and which condition leads to it', () => {
  const source = withCode('<p>Hi</p>', `let left = 0;
function over() {
  alert('Game over');
}
function step() {
  if (left
    <= 0) {
    over();
  }
}
if (left) alert('one'); if (!left) alert('two');
if (left === 0) {
  addEventListener('click', () => {
    alert('three');
  });
}`);
  const prepared = preparePage(source, { acorn, testing: true });
  const lineIn = (html, text) => html.slice(0, html.indexOf(text)).split('\n').length;
  /** `way` has the lines from the one that opens the message to the one where it began, after one of the code that was put in. */
  const again = (way, more = {}) => describe([{ type: 'storm', message: 'x', use: 'alert', ...more, lines: ['tools.storm(', ...way].map((text) => lineIn(prepared.html, text)) }], prepared).problems[0];

  const early = again(["alert('Game over')", 'over();\n  }'], { early: true });
  assert.deepEqual([early.line, early.code], [lineIn(source, "alert('Game over')"), "alert('Game over');"]);
  assert.match(early.hint, new RegExp(`before anything is clicked or pressed, because the condition at line ${lineIn(source, 'if (left\n')} is true from the start: \`left <= 0\``));
  assert.match(again(["alert('Game over')", 'over();\n  }']).hint, /It comes back because the condition at line \d+ stays true: `left <= 0`\. Stop the timer/);

  const unknown = 'Nothing else can be used while it does. Stop the timer before the message is shown.';
  assert.equal(again(["alert('Game over')"]).hint, unknown);
  assert.equal(again(["alert('two')"]).hint, unknown, 'there are two conditions in this line');
  assert.equal(again(["alert('three')"]).hint, unknown, 'this one only has to be true for the listener to be added');
  assert.equal(again([], { early: true }).hint, 'It opens before anything is clicked or pressed. Check what the code does when the page opens.');
  assert.deepEqual([again([]).line, again(["alert('two')"], { use: 'prompt' }).line], [undefined, lineIn(source, "alert('two')")]);
});

test('a forgotten variable is a mistake, a missing browser feature is not', () => {
  const prepared = preparePage(page, { acorn });
  const errors = (...messages) => describe(messages.map((message) => ({ type: 'error', name: message.split(':')[0], message, line: 0 })), prepared, {}).problems.map((p) => p.text);
  const mistakes = ['ReferenceError: audioContext is not defined', "ReferenceError: Can't find variable: share", "ReferenceError: Cannot access 'audioContext' before initialization"];
  assert.deepEqual(errors(...mistakes), mistakes);
  assert.deepEqual(errors('ReferenceError: AudioContext is not defined', "ReferenceError: Can't find variable: webkitAudioContext", 'TypeError: navigator.share is not a function'), []);
});

test('the model is told where a name is declared, and what is not on the page', () => {
  const code = 'let best = 0, size = 5;\nfunction setUp() {\n  const wide = 9;\n  class Ball {}\n}\nsetUp();';
  const source = withCode('<p id="there"></p>', code);
  const hint = (message, html = source, controls = []) => describe([{ type: 'error', name: message.split(':')[0], message, line: 5 }, ...controls], preparePage(html, { acorn })).problems.at(-1).hint;
  const when = (early, message = 'TypeError: q is undefined') => describe([{ type: 'error', name: '', message, line: 5, early }], preparePage(source, { acorn })).problems[0].hint;
  assert.deepEqual([when(true), when(undefined)], ['This happens as soon as the page opens.', '']);
  assert.match(when(false), /does not happen when the page opens, but later/);
  assert.doesNotMatch(when(false, 'ReferenceError: size is not defined'), /later/, 'the place where it is declared says more');
  for (const message of ['RangeError: Maximum call stack size exceeded', 'InternalError: too much recursion']) assert.match(hint(message), /^A function calls itself/);
  assert.match(hint('ReferenceError: wide is not defined'), /^It is declared at line 7, `const wide = 9;`, but that only counts inside the function/);
  assert.match(hint("ReferenceError: Can't find variable: Ball"), /declared at line 8, `class Ball \{\}`, but that only counts inside/);
  for (const name of ['size', 'setUp']) assert.match(hint(`ReferenceError: ${name} is not defined`), /declared at line [56], `.+`, but this code runs before that\./);
  for (const script of [source, source.replace('let best', 'export let best')]) {
    const inModule = hint('ReferenceError: size is not defined', script.replace('<script>', '<script type="module">'));
    assert.match(inModule, /declared at line 5, `.+`, but nothing outside of a module can see its names\. Leave out type="module"\./);
  }
  assert.match(hint('ReferenceError: width is not defined'), /^It is never declared\./);
  assert.equal(hint('ReferenceError: width is not defined', source.replace('best = 0', 'best = ;')), '', 'it may be in the script that cannot be read');

  const empty = "TypeError: Cannot read properties of null (reading 'onclick')";
  const looked = (...rounds) => rounds.map((round) => ({ type: 'controls', idle: [], live: [], links: [], unknown: [], late: [], ...round }));
  assert.equal(hint(empty, source, looked({ unknown: ['#go'] }, { unknown: ['#go', '#stop'] })), 'The code looks for #go and #stop, which are not on the page.');
  assert.equal(hint(empty, source, looked({ late: ['#there'] })), 'The code looks for #there before it is on the page. Run it after the HTML.');
  assert.deepEqual([hint(empty), hint(empty, source, looked({})), hint('TypeError: x is not a function', source, looked({ unknown: ['#go'] }))], ['', '', '']);
});

test('buttons that nobody can ever use are listed, for comparing a repair with what was there before', () => {
  const source = withCode('<button id="next" hidden>Next</button>\n<button hidden>Two</button>', 'go();');
  const [next, two] = [{ name: '#next', label: 'Next' }, { name: 'Two', label: 'Two' }];
  const unused = (...rounds) => findings(source, ...rounds.map((list) => ({ unused: list }))).unused;
  assert.deepEqual(unused([next, two]), [{ ...next, line: 3, code: '<button id="next" hidden>Next</button>' }, { ...two, line: 4, code: '<button hidden>Two</button>' }]);
  assert.deepEqual([unused([next, two], [two]).length, unused([next], []), unused(undefined)], [1, [], []], 'it could be in another round');
  assert.deepEqual(findings(source, { idle: [{ key: '#next', why: 'written', id: 'next', labels: ['Next'], selectors: [] }] }).idle, ['#next', 'Next']);
});

test('what the sandbox blocks is not blamed on the page', () => {
  const prepared = preparePage(page, { acorn });
  const report = describe([
    { type: 'blocked', url: 'https://api.weather.example/v1', use: 'connect-src' },
    { type: 'error', name: 'TypeError', message: 'TypeError: Failed to fetch' },
    { type: 'missing', url: 'https://cdn.other.example/lib.js', tag: 'script' },
    { type: 'error', name: 'ReferenceError', message: 'ReferenceError: Lib is not defined', line: 3 },
    { type: 'blocked', url: 'wss://chat.example/room', use: 'connect-src' },
  ], prepared, {});
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.outside, ['api.weather.example', 'cdn.other.example', 'chat.example']);
  assert.equal(report.unsure, true);
});

test('a page that stops responding has a problem, and one that was never opened has not been tested', () => {
  const prepared = preparePage('<!doctype html>\n<input name="town">\n<button onclick="while (true) {}">Go</button>', { acorn });
  const frozen = (...events) => describe(events.map((event) => ({ type: 'uses', ...event })), prepared, { frozen: true, loaded: false, before: null, after: null, tried: null });
  const said = (...events) => frozen(...events).problems.map(({ kind, text, line }) => [kind, text.replace('The page stops responding ', ''), line]);
  assert.deepEqual(said(), [['stuck', 'as soon as it opens', undefined]]);
  assert.deepEqual(said({ use: '' }), [['stuck', 'while it is used', undefined]]);
  assert.deepEqual(said({ use: '' }, { use: 'field', label: 'town' }), [['stuck', 'after something is entered in “town”', undefined]]);
  assert.deepEqual(said({ use: 'field', label: 'town' }, { use: 'button', label: 'Go' }), [['stuck', 'after a click on “Go”', 3]], 'what came last is to blame');
  assert.deepEqual([frozen().unsure, frozen().unopened], [false, false], 'that much is certain');

  const never = describe([], prepared, { opened: false, loaded: false, before: null, after: null, tried: null });
  assert.deepEqual([never.problems, never.unopened, never.unsure], [[], true, false]);
  assert.equal(describe([], prepared, { tried: null }).unsure, true, 'it does not answer, for example because it has put something else in its place');
});

test('addresses that make no sense do not stop the test', () => {
  const prepared = preparePage(page, { acorn });
  const report = describe([
    { type: 'missing', url: 'http://localhost/50%-off.png', tag: 'img' },
    { type: 'missing', url: 'http://[bad', tag: 'img' },
    { type: 'blocked', url: 'https://', use: 'img-src' },
  ], prepared, {});
  assert.deepEqual(report.problems.map((p) => p.text), ['It needs a file that does not exist: 50%-off.png']);
  assert.deepEqual(report.outside, []);
});

test('blank pages count only when nothing else explains them', () => {
  const prepared = preparePage('<!doctype html><body></body>', { acorn });
  const blank = { before: { blank: true }, after: { blank: true } };
  assert.equal(describe([], prepared, blank).problems[0].kind, 'blank');
  assert.equal(describe([], prepared, { ...blank, hidden: true }).problems.length, 0);
  assert.equal(describe([], prepared, { before: { blank: true }, after: { blank: false } }).problems.length, 0);
  assert.deepEqual(describe([{ type: 'error', message: 'TypeError: x' }], prepared, blank).problems.map((p) => p.kind), ['error']);
  assert.match(describe([], prepared, { before: { emptyCanvas: true }, after: { emptyCanvas: true } }).problems[0].text, /canvas/);
});

test('a page where clicks change nothing is only a problem when that is certain', () => {
  const page = (code, more = '') => `<!doctype html><button id="b">Go</button>${more}\n<script>\nlet n = 0;\ndocument.getElementById('b').onclick = () => { ${code} };\n</script>`;
  const round = { type: 'controls', idle: [], live: ['#b'], links: [], unknown: [], still: true };
  const found = (source, events = [round], state = {}) => describe(events, preparePage(source, { acorn }), state).problems.map(({ kind, line }) => [kind, line]);
  assert.deepEqual(found(page('n++;')), [['still', 4]]);
  assert.deepEqual(found(page('n++;', '<b onclick="n--">Less</b>')), [['still', undefined]], 'it could be either of the two');
  assert.deepEqual(found(page('n++;', '<style>b { cursor: default; } /* fetch, scroll */</style><img src="https://example.com/a.png">'),
    [round, { type: 'blocked', url: 'https://example.com/a.png', use: 'img-src' }]), [['still', 4]]);

  const unseen = ['new AudioContext();', 'console.log(n);', 'navigator.vibrate(100);', 'open("https://example.com");', 'if (new Date().getMonth() === 11) show();', 'localStorage.n = n;',
    'document.execCommand("copy");', 'end.scrollIntoView();', 'addEventListener("keydown", go);', 'box.ondblclick = go;', 'box.onmousedown = go;', 'box.animate([], 100);', 'clearInterval(reminder);'];
  for (const code of unseen) assert.deepEqual(found(page(code)), [], code);
  assert.deepEqual(found(page('n++;', '<script src="https://example.com/sound.js"></script>')), []);
  assert.deepEqual(found(page('if (n) go();', '<img src="https://example.com/a.png" onload="n++">'), [round, { type: 'blocked', url: 'https://example.com/a.png', use: 'img-src' }]), []);

  assert.deepEqual(found(page('n++;'), [{ ...round, still: false }]), []);
  assert.deepEqual(found(page('n++;'), [round, round]), [], 'it has loaded itself again');
  for (const state of [{ hidden: true }, { loaded: false }]) assert.deepEqual(found(page('n++;'), [round], state), []);
  assert.deepEqual(found(page('n++;'), [round, { type: 'error', message: 'TypeError: x' }]), [['error', undefined]]);
});

test('what was tried reads naturally', () => {
  assert.equal(describeTried({ buttons: 3, fields: 1, keys: 10 }), '3 buttons, 1 box and 10 keys');
  assert.equal(describeTried({ buttons: 1, fields: 0, keys: 10, seconds: 600 }), '1 button, 10 keys and 10 min of random play in fast motion');
  assert.equal(describeTried({ buttons: 0, fields: 0, keys: 10, seconds: 3 }), '10 keys');
  assert.equal(describeTried({ buttons: 0, fields: 0, keys: 0, seconds: 0 }), '');
});

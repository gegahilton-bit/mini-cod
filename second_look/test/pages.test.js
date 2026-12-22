import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acorn from '../app/vendor/acorn.js';
import { pageHook } from '../app/js/page-hook.js';
import { pageTester } from '../app/js/page-tester.js';
import { describe, describeTried, fenceLoosePage, findPage, guardLoops, preparePage, replaceFence } from '../app/js/pages.js';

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
  assert.ok(prepared.html.includes('({"limit":9})'));
  assert.ok(prepared.html.includes('function pageTester('));
  assert.ok(!preparePage(html, { acorn }).html.includes('pageTester'), 'a page that is only opened does not need the tester');
  assert.equal(prepared.source, html);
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

test('the code that is put into a page uses no name that the page could take for itself', () => {
  for (const code of [pageHook, pageTester]) {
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
    const cannotBeTaken = ['window', 'document', 'location', 'undefined', 'Infinity'];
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

test('a forgotten variable is a mistake, a missing browser feature is not', () => {
  const prepared = preparePage(page, { acorn });
  const errors = (...messages) => describe(messages.map((message) => ({ type: 'error', name: message.split(':')[0], message, line: 0 })), prepared, {}).problems.map((p) => p.text);
  const mistakes = ['ReferenceError: audioContext is not defined', "ReferenceError: Can't find variable: share", "ReferenceError: Cannot access 'audioContext' before initialization"];
  assert.deepEqual(errors(...mistakes), mistakes);
  assert.deepEqual(errors('ReferenceError: AudioContext is not defined', "ReferenceError: Can't find variable: webkitAudioContext", 'TypeError: navigator.share is not a function'), []);
});

test('what the sandbox blocks is not blamed on the page', () => {
  const prepared = preparePage(page, { acorn });
  const report = describe([
    { type: 'blocked', url: 'https://api.weather.example/v1', use: 'connect-src' },
    { type: 'error', name: 'TypeError', message: 'TypeError: Failed to fetch' },
    { type: 'missing', url: 'https://cdn.other.example/lib.js', tag: 'script' },
    { type: 'error', name: 'ReferenceError', message: 'ReferenceError: Lib is not defined', line: 3 },
  ], prepared, {});
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.outside, ['api.weather.example', 'cdn.other.example']);
  assert.equal(report.unsure, true);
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

test('what was tried reads naturally', () => {
  assert.equal(describeTried({ buttons: 3, fields: 1, keys: 10 }), '3 buttons, 1 box and 10 keys');
  assert.equal(describeTried({ buttons: 1, fields: 0, keys: 10, seconds: 600 }), '1 button, 10 keys and 10 min of random play in fast motion');
  assert.equal(describeTried({ buttons: 0, fields: 0, keys: 10, seconds: 3 }), '10 keys');
  assert.equal(describeTried({ buttons: 0, fields: 0, keys: 0, seconds: 0 }), '');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acorn from '../app/vendor/acorn.js';
import { findMistake, swapStatements } from '../app/js/patch.js';

const script = `
    const board = document.getElementById('board');
    let score = 0;

    function deal() {
        board.innerHTML = '';
        for (const sign of ['A', 'B']) {
            const card = document.createElement('div');
            card.textContent = sign;
            board.append(card);
        }
    }

    document.addEventListener('keydown', (event) => {
        if (event.key === 'r') deal();
    });
    deal();
`;
const page = (code) => `<!DOCTYPE html>\n<div id="board"></div>\n<script src="lib.js"></script>\n<script type="application/json">{}</script>\n<script>${code}</script>\n<p>End</p>`;
const swap = (code, before = script) => {
  const after = swapStatements(page(before), code, acorn);
  return after && after.split('<script>')[1].split('</script>')[0];
};

test('a function takes the place of the one with the same name', () => {
  const now = "function deal() {\n    board.innerHTML = '';\n    score = 0;\n}";
  const wanted = `${script.slice(0, script.indexOf('    function'))}    function deal() {\n        board.innerHTML = '';\n        score = 0;\n    }\n\n    document${script.split('\n    document')[1]}`;
  assert.equal(swap(now), wanted);
  assert.equal(swap(`<script>\n${now}\n</script>`), wanted);
  assert.equal(swap(`function deal() {}\n${now}`), wanted, 'the last version counts');
  assert.equal(swap(`${now}\n\ndeal();`), wanted, 'what is there already is not added again');
  assert.equal(swap('let score = 9;'), script.replace('score = 0', 'score = 9'));
  assert.equal(swap('const deal = () => 1;', script.replace('function deal() {', 'const deal = function () {')).includes('const deal = () => 1;'), true);
});

test('listeners and other named things are found as well', () => {
  assert.equal(swap("document.addEventListener('keydown', (e) => go(e.key));"), script.replace(/\(event\)[\s\S]+?\n {4}\}/, '(e) => go(e.key)'));
  assert.match(swap("document.addEventListener('click', deal);"), /deal\(\);\n {4}document\.addEventListener\('click', deal\);\n$/, 'one for something else is new');
  const handlers = 'function set() {\n  start.onclick = deal;\n  stop.onclick = halt;\n}';
  assert.equal(swap('start.onclick = () => deal(1);', handlers), handlers.replace('= deal', '= () => deal(1)'));
  assert.equal(swap('lock = true;\nsetTimeout(() => open(), 9);', 'function a() {\n  lock = true;\n  setTimeout(() => {\n    close();\n  }, 5);\n}'), 'function a() {\n  lock = true;\n  setTimeout(() => open(), 9);\n}');
  const game = 'class Game {\n    #n = 0;\n    draw() { a(); }\n    static draw() { b(); }\n    get n() { return this.#n; }\n}\nnew Game();';
  assert.equal(swap('draw() { c(); }', game), game.replace('a()', 'c()'));
  assert.equal(swap('#n = 5;\nget n() { return 7; }', game), game.replace('n = 0', 'n = 5').replace('this.#n', '7'));
  const classes = 'class A { draw() { a(); } }\nclass B { draw() { b(); } stop() {} }';
  assert.equal(swap('draw() { c(); }\nstop() { d(); }', classes), classes.replace('b();', 'c();').replace('stop() {}', 'stop() { d(); }'));
});

test('new lines go next to their neighbours', () => {
  const part = "const card = document.createElement('div');\ncard.textContent = sign;\ncard.onclick = () => flip(card);\nboard.append(card);";
  assert.equal(swap(part), script.replace('= sign;\n', '= sign;\n            card.onclick = () => flip(card);\n'));
  assert.equal(swap('const size = 9;\nlet score = 0;'), script.replace('    let score', '    const size = 9;\n    let score'));
  assert.equal(swap('let score = 0;\nconst size = 9;\nconst half = 4;'), script.replace('score = 0;', 'score = 0;\n    const size = 9;\n    const half = 4;'));
  assert.equal(swap("if (event.repeat) return;\nif (event.key === 'r') deal();"), script.replace("        if (event.key", "        if (event.repeat) return;\n        if (event.key"));
  // The same names in another place do not count.
  const twins = 'function a() {\n  const n = 1;\n  go(n);\n}\nfunction b() {\n  const n = 2;\n  go(n);\n  stop();\n}';
  assert.equal(swap('const n = 5;\ngo(n);\nstop();', twins), twins.replace('n = 2', 'n = 5'));
  const drawing = 'function draw() {\n  pen.color = 1;\n  dot();\n  pen.color = 2;\n  dot();\n}';
  assert.equal(swap('pen.color = 1;\ndot();\npen.color = 5;\ndot();', drawing), drawing.replace('= 2', '= 5'), 'one after the other');
  assert.equal(swap('a();\na();\nb();', 'b();'), 'a();\na();\nb();');
  assert.equal(swap('function b() { c(); }\nfunction a() {}\nfunction c() {}', 'function a() {}function b() {}'), 'function a() {}\nfunction c() {}function b() { c(); }');
  const inside = "addEventListener('load', () => {\n  let score = 0;\n  function draw() { one(); }\n  draw();\n});";
  assert.equal(swap('let score = 5;\nfunction draw() { two(); }', inside), inside.replace('score = 0', 'score = 5').replace('one', 'two'));
});

test('without a neighbour, values come before they are used and everything else at the end', () => {
  assert.equal(swap('const size = 9;'), script.replace('    const board', '    const size = 9;\n    const board'));
  assert.equal(swap("const pen = board.querySelector('canvas');"), script.replace("('board');", "('board');\n    const pen = board.querySelector('canvas');"));
  assert.equal(swap('const pick = () => score;'), script.replace('    const board', '    const pick = () => score;\n    const board'));
  assert.equal(swap('class B extends A {}', 'class A {}\nnew B();'), 'class A {}\nclass B extends A {}\nnew B();');
  assert.equal(swap('function flip(card) {\n  card.hidden = true;\n}\nflip(board);'), `${script}    function flip(card) {\n      card.hidden = true;\n    }\n    flip(board);\n`);
  assert.equal(swapStatements('<script>let a = 1;</script><script>go();</script>', 'function b() {}', acorn), '<script>let a = 1;</script><script>go();\nfunction b() {}</script>');
});

test('spaces in text and missing semicolons are taken care of', () => {
  const map = 'const map = `\n#..#\n  ##`;';
  assert.equal(swap(`function level() {\n  ${map}\n  return map;\n}`, '\n    function level() { }'), `\n    function level() {\n      ${map}\n      return map;\n    }`);
  assert.equal(swap(`        function level() {\n            ${map}\n        }`, '\n  function level() { }'), `\n  function level() {\n      ${map}\n  }`);
  assert.equal(swap('function level() {\n        a();\n    }', '\n    function level() { }'), '\n    function level() {\n        a();\n    }', 'only the first line has lost its spaces');
  const loose = 'let a = 1\nlet b = 2\n;(() => go(a))()';
  assert.equal(swap('let a = 1;\nlet b = 2;', loose), null);
  assert.equal(swap('let b = 2\nconst c = b', loose), 'let a = 1\nlet b = 2\n;\nconst c = b;(() => go(a))()');
});

test('nothing is changed when it is not clear what is meant', () => {
  for (const code of [
    'deal();;', 'let score = 0;', script, // It is there already.
    'function deal() {\n  // ... the rest of the code\n  score = 0;\n}', // Not all of it.
    "if (event.key === 'x') deal();", 'for (const sign of [1]) board.append(sign);', 'card.textContent = sign;\ngrid.append(card);', // Another version of something?
    'flip(board);', '9', 'score = 5;', 'draw() { go(); }', // Where to?
    'function deal( {', 'return 5;', '', '// Nothing', '<button id="a">A</button>', '.card { color: red; }',
  ]) assert.equal(swap(code), null, code);

  const refused = [ // With the old statement next to it, the new one would come on top.
    ['setInterval(tick, 500);\nstart();', 'setInterval(tick, 50);\nstart();'],
    ["grid.className = 'b';\nstart();", "board.className = 'a';\nstart();"],
    ['n++;\nstart();', 'n += 2;\nstart();'],
    ['if (n > 2) stop();\nstart();', 'if (n > 1) stop();\nstart();'],
    // Something else has this name.
    ['function start() {}', "const start = document.querySelector('button');"],
    // It is there more than once.
    ['const n = 3;', 'function a() { const n = 1; }\nfunction b() { const n = 2; }'],
    ['go();\nfunction c() {}', 'function a() { go(); }\nfunction b() { go(); }'],
    ['fill();\nconst half = 4;', 'function draw() { fill(); a(); fill(); }'],
    ['a();\nfill();\nconst half = 4;', 'function draw() { fill(); a(); fill(); }'],
    ['function go() { c(); }\nfunction stop() { d(); }', 'function a() { function go() {} }\nfunction b() { function go() { a(); } }\nfunction stop() {}'],
    ['a();\na();\nb();\nconst c = 1;', 'a();\nb();'],
    // One is inside the other.
    ['function a() { b(1); }\nfunction b() { return 2; }', 'function a() { function b() { return 1; } }'],
    ['let a = 1;', 'let a = ;'], // A script with a mistake cannot be read.
  ];
  for (const [code, before] of refused) assert.equal(swap(code, before), null, code);
  assert.equal(swapStatements('<p>No script</p>', 'let a = 1;', acorn), null);
});

test('what keeps a script from being read is found', () => {
  assert.equal(findMistake(page(script), acorn), '');
  assert.equal(findMistake(page('\nlet a = 1;\n  });\n'), acorn), 'Unexpected token at `});`');
  assert.equal(findMistake(page('if (a) {\n\n'), acorn), 'a bracket is not closed');
  assert.equal(findMistake(page('a();\r\u2028b(;\u2029c();'), acorn), 'Unexpected token at `a();\r\u2028b(;\u2029c();`');
  assert.equal(findMistake('<script type="module">await 1;</script><script>let x = 1;</script>', acorn), '');
});

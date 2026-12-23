import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acorn from '../app/vendor/acorn.js';
import { askForRepair, isBetter, readRepair, whatWentWrong, wordsOf } from '../app/js/repair.js';

const html = `<!DOCTYPE html>
<html>
<body>
<button id="add" onclick="add('=')}>=</button>
<script>
    let score = 0;

    function draw() {
        for (let i = 0; i < 3; i++) {
            box(i, size);
        }
    }

    function hit() {
        for (let i = 0; i < 3; i++) {
            check(i, size);
        }
    }
</script>
</body>
</html>`;
const fence = (code, lang = '') => `\`\`\`${lang}\n${code}\n\`\`\``;
const pair = (old, now) => `OLD:\n${fence(old)}\nNEW:\n${fence(now)}`;
const read = (answer) => readRepair(answer, html, acorn);
const NOTHING = { html: '', lost: [], broken: '' };

test('changed lines are found whatever the spaces around them', () => {
  const { html: page, lost } = read(`The size is missing.\n\n${pair('let score = 0;\nfunction draw() {', 'let score = 0;\nconst size = 9;\n\nfunction draw() {\n  clear();')}`);
  assert.deepEqual(lost, []);
  assert.equal(page, html.replace('    let score = 0;\n\n    function draw() {', '    let score = 0;\n    const size = 9;\n\n    function draw() {\n      clear();'));
});

test('the way models label the lines does not matter', () => {
  const wanted = html.replace('check(i, size)', 'check(i, 9)');
  const [old, now] = ['            check(i, size);', '            check(i, 9);'].map((line) => fence(line, 'javascript'));
  for (const answer of [
    `OLD:\n${old}\nNEW:\n${now}`, `**OLD:**\n${old}\n\n**NEW:**\n${now}`, `### Old\n${old}\n### New code\n${now}\nDone.`,
    `Here are the lines to change:\n\n${old}\nNEW:\n${now}`, `OLD:\n${old}\n${now}`,
  ]) assert.equal(read(answer).html, wanted, answer);
  for (const answer of [`OLD:\n${old}`, `OLD:\n${old}\nNEW:\n${now.slice(0, -4)}`, 'Nothing to do.', '']) {
    assert.deepEqual(read(answer), NOTHING, answer);
  }
});

test('text between backticks keeps its spaces', () => {
  const page = html.replace('let score = 0;', 'const map = `\n#.#`;');
  assert.equal(readRepair(pair('const map = `', 'let a;\nconst map = `\n  ##'), page, acorn).html, page.replace('const map = `', 'let a;\n    const map = `\n  ##'));
});

test('whole functions need no old lines', () => {
  const now = 'function hit() {\n    check(0, 9);\n}';
  const wanted = `${html.slice(0, html.indexOf('    function hit'))}    function hit() {\n        check(0, 9);\n    }\n</script>\n</body>\n</html>`;
  assert.equal(read(`Here is the corrected function:\n\n${fence(now, 'javascript')}`).html, wanted);
  assert.equal(read(pair('function hit() {\n    // The loop\n}', now)).html, wanted, 'the old lines are not like this in the page');
  assert.equal(read(`${pair('let score = 0;', 'let score = 1;')}\n\nAnd:\n${fence(now)}`).html, wanted.replace('score = 0', 'score = 1'));
  assert.deepEqual(readRepair(fence(now), html), NOTHING, 'without the parser there is no telling where it belongs');
});

test('a change that breaks the script is refused, and the reason is told', () => {
  const { html: page, broken } = read(pair('        for (let i = 0; i < 3; i++) {\n            check(i, size);', '            check(i, size);'));
  assert.equal(page, '');
  assert.match(broken, /^Unexpected token at `.+`$/);
  const worse = html.replace('let score = 0;', 'let score = ;');
  assert.equal(readRepair(pair('let score = ;', 'let score = 0;\nlet n = ;'), worse, acorn).broken, '', 'it could not be read before either');
});

test('several changes, parts of a line and lines that go', () => {
  const answer = [
    pair(`onclick="add('=')}>`, `onclick="add('=')">`),
    pair('let score = 0;', 'let score = 0;'), // Models like to repeat what stays the same.
    pair('box(i, size);', ''),
  ].join('\n\n');
  assert.equal(read(answer).html, html.replace(`'=')}>`, `'=')">`).replace('            box(i, size);\n', ''));
});

test('lines that are not there, or more than once, are left alone and reported', () => {
  const loop = 'for (let i = 0; i < 3; i++) {';
  assert.deepEqual(read(pair(loop, `let size = 9;\n${loop}`)), { ...NOTHING, lost: [loop] });
  assert.deepEqual(read(pair('size', '9')), { ...NOTHING, lost: ['size'] });
  const { html: page, lost } = read(`${pair('points++;', 'points += 2;')}\n${pair('let score = 0;', 'let score = 1;')}`);
  assert.deepEqual([page, lost], [html.replace('score = 0', 'score = 1'), ['points++;']]);
  assert.deepEqual(read(pair('\n', '')).lost, []);
});

test('a whole page is taken as well, but not a copy, a piece or a shortened one', () => {
  const better = html.replace('box(i, size)', 'box(i, 9)');
  assert.equal(read(`Here it is:\n${fence(better, 'html')}`).html, better);
  assert.equal(read(better).html, better, 'without a fence');
  assert.equal(read(`Change this:\n${pair('let score = 0;', 'let score = 5;')}\nAll of it:\n${fence(better, 'html')}`).html, better);
  const body = '<body>\n<p>New</p>\n</body>';
  assert.equal(read(pair(html.slice(html.indexOf('<body>'), html.indexOf('</html>') - 1), body)).html, '', 'most of the page would be gone');
  const short = '<!DOCTYPE html>\n<html>\n<body>\n<p>One</p>\n</body>\n</html>';
  assert.equal(readRepair(pair('<body>\n<p>One</p>\n</body>', '<body>\n<p>Two</p>\n</body>'), short).html, short.replace('One', 'Two'), 'only the body was meant');
  assert.equal(read(fence(html, 'html')).html, '');
  assert.equal(read(fence(html.replaceAll('    ', '\t'), 'html')).html, '');
  assert.equal(read(pair('box(i, size);', '// ... rest of the code')).html, '');
});

test('the model hears what went wrong and what was tried', () => {
  const report = { problems: [{ kind: 'error', text: 'ReferenceError: size is not defined', line: 10, code: 'box(i, size);', hint: 'H.' }, { kind: 'idle', text: 'Nothing happens' }], notes: ['A note.'] };
  const ask = (options) => askForRepair({ html, report, request: 'A game', ...options })[1].text;
  const first = ask();
  assert.ok(first.startsWith(fence(html, 'html')));
  assert.match(first, /“A game”[\s\S]+\n1\. ReferenceError: size is not defined, at line 10: `box\(i, size\);`\. H\.\n2\. Nothing happens\n\nThis may be a mistake as well: A note\.\n\nFirst say/);
  assert.match(first, /OLD:\n```\n\(.+\)\n```\nNEW:\n```\n\(.+\)\n```$/);
  assert.match(ask({ form: 'functions' }), /every function that has to change as a whole[\s\S]+outside of all functions, copy the lines[\s\S]+NEW:/);
  assert.match(ask({ form: 'page' }), /the complete corrected page/);
  assert.doesNotMatch(first, /before/);

  const answer = `My idea.\n\nIt is new.\n\n${pair('let a;', 'let b;')}`;
  const after = (result) => {
    const [, told] = /(Someone tried[\s\S]+?)\n\nFirst say/.exec(ask({ tried: { answer, problems: [], lost: [], broken: '', ...result } }));
    assert.doesNotMatch(told, /let b/, 'the model would take the code for a part of the page');
    assert.match(told, /\n\nThe page above is without those changes\.$/);
    return told;
  };
  assert.match(after({}), /^Someone tried this before: “My idea\. It is new\.”\n\nIt did not change anything on the page\./);
  assert.match(after({ problems: [{ text: 'TypeError: a' }, { text: 'TypeError: b' }] }), /”\n\nIt did not help\. With the changes, this went wrong: TypeError: a; TypeError: b\. So look for another cause\.\n\nThe page/);
  assert.match(after({ broken: 'Unexpected token at `});`' }), /”\n\nThe new lines did not fit in, [^\n]+ \(Unexpected token at `}\);`\)\. The idea itself may be right\.\n\nThe page/);
  assert.match(after({ lost: ['let points;', 'n++;'] }), /could not be replaced[^\n]+\n\n```\nlet points;\n```\n```\nn\+\+;\n```\n\nCopy them exactly/);
  assert.match(after({ answer: fence(html, 'html') }), /^Someone tried to fix this before\.\n\nIt did/);
  assert.match(after({ answer: 'long '.repeat(500) }), /^Someone tried this before: “(long ){120}…”/);
});

test('what the model said is told apart from its code', () => {
  const words = 'The size is missing.\n\n1. It is `size`.\n2. Add it.';
  for (const more of ['', 'Here are the lines that change:\n\n', '**Changes:**\n\n']) assert.equal(wordsOf(`${words}\n\n${more}${pair('a', 'b')}`), words);
  assert.equal(wordsOf(`${words}\n\n${html}`), words, 'a page without a fence');
  assert.equal(wordsOf(words), words);
  assert.deepEqual([wordsOf(''), wordsOf(pair('a', 'b')), wordsOf(fence(html))], ['', '', '']);
});

test('which of two pages is better', () => {
  const report = (...problems) => ({ problems });
  const [error, idle, deaf] = [{ kind: 'error', text: 'TypeError: a' }, { kind: 'idle', text: 'b' }, { kind: 'deaf', text: 'c' }];
  const unreadable = { kind: 'error', text: 'SyntaxError: d' };
  const still = { kind: 'still', text: 'e' };
  for (const [better, worse] of [[[], [idle]], [[idle], [error]], [[error], [deaf]], [[error, deaf], [unreadable]], [[error, deaf], [still]], [[idle], [idle, idle]]]) {
    assert.ok(isBetter(report(...better), report(...worse)));
    assert.ok(!isBetter(report(...worse), report(...better)));
  }
  assert.ok(!isBetter(report(idle), report(idle)));
  assert.ok(isBetter(report({ kind: 'idle', text: 'e' }), report(idle)), 'something else is wrong now, so the first problem is gone');
});

test('a page that could not be tested does not count as better', () => {
  const tested = { problems: [{ kind: 'missing', text: 'a' }], outside: [], unsure: false, unopened: false };
  const [silent, unopened, offline] = [{ unsure: true }, { unopened: true }, { unsure: true, outside: ['cdn.example'] }].map((what) => ({ ...tested, problems: [], ...what }));
  for (const unknown of [silent, unopened, offline]) {
    assert.ok(!isBetter(unknown, tested));
    assert.ok(isBetter({ ...unknown, problems: [] }, { ...unknown, problems: tested.problems }), 'both could only be tested in part');
  }
  const said = [silent, unopened, offline, tested, { ...tested, problems: [] }].map((report) => whatWentWrong(report).map(({ text }) => text).join());
  assert.deepEqual(said, ['the page did not answer any more', 'the page did not answer any more', 'the page needs something from cdn.example, which cannot be reached', 'a', '']);
});

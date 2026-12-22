import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askForRepair, isBetter, readRepair, wordsOf } from '../app/js/repair.js';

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
const read = (answer) => readRepair(answer, html);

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
  for (const answer of [`${old}\n${now}`, `OLD:\n${old}`, `OLD:\n${old}\nNEW:\n${now.slice(0, -4)}`, 'Nothing to do.', '']) {
    assert.deepEqual(read(answer), { html: '', lost: [] }, answer);
  }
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
  assert.deepEqual(read(pair(loop, `let size = 9;\n${loop}`)), { html: '', lost: [loop] });
  assert.deepEqual(read(pair('size', '9')), { html: '', lost: ['size'] });
  const { html: page, lost } = read(`${pair('let points = 0;', 'let points = 1;')}\n${pair('let score = 0;', 'let score = 1;')}`);
  assert.deepEqual([page, lost], [html.replace('score = 0', 'score = 1'), ['let points = 0;']]);
  assert.deepEqual(read(pair('\n', 'let a;')).lost, ['']);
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
  assert.match(first, /OLD:\n```\nlet n = 1;\n```\nNEW:\n```\nlet n = 2;\n```$/);
  assert.match(ask({ whole: true }), /the complete corrected page/);

  const problems = [{ text: 'TypeError: a' }];
  assert.match(ask({ tried: { answer: 'My idea', problems: [], lost: [] } }), /An earlier answer to this did not change anything/);
  const helpless = ask({ tried: { answer: 'My idea', problems, lost: [] } });
  assert.match(helpless, /<earlier_answer>\nMy idea\n<\/earlier_answer>\n\nIt did not help\. With it, this went wrong: TypeError: a\./);
  assert.doesNotMatch(helpless, /could not be replaced/);
  const mistaken = ask({ tried: { answer: fence(html, 'html'), problems, lost: ['let points;'] } });
  assert.doesNotMatch(mistaken, /earlier_answer/, 'a whole page would only take up room');
  assert.match(mistaken, /could not be replaced[^\n]+\n\n```\nlet points;\n```/);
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
  for (const [better, worse] of [[[], [idle]], [[idle], [error]], [[error], [deaf]], [[error, deaf], [unreadable]], [[idle], [idle, idle]]]) {
    assert.ok(isBetter(report(...better), report(...worse)));
    assert.ok(!isBetter(report(...worse), report(...better)));
  }
  assert.ok(!isBetter(report(idle), report(idle)));
  assert.ok(isBetter(report({ kind: 'idle', text: 'e' }), report(idle)), 'something else is wrong now, so the first problem is gone');
});

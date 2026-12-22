import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ThinkSplitter, count, estimateTokens, findFences, formatDuration, formatMoment, formatSize, isStuck, listOf, makeTitle, newId } from '../app/js/text.js';

const split = (text, size) => {
  const splitter = new ThinkSplitter();
  const total = { thinking: '', text: '' };
  const add = (part) => {
    if (part.wasThinking) [total.thinking, total.text] = [total.thinking + total.text, ''];
    total.thinking += part.thinking;
    total.text += part.text;
  };
  for (let at = 0; at < text.length; at += size) add(splitter.push(text.slice(at, at + size)));
  add(splitter.end());
  return total;
};

test('reasoning tags are separated at any chunk size', () => {
  const cases = [
    ['<think>a < b</think>\n\nYes.', { thinking: 'a < b', text: 'Yes.' }],
    ['  <think></think>Hi', { thinking: '', text: 'Hi' }],
    ['Hello <think>not at the start</think>', { thinking: '', text: 'Hello <think>not at the start</think>' }],
    ['<think>never closed </thi', { thinking: 'never closed </thi', text: '' }],
    ['<thin', { thinking: '', text: '<thin' }],
    ['<b>bold</b>', { thinking: '', text: '<b>bold</b>' }],
    ['', { thinking: '', text: '' }],
    // The opening tag is missing.
    ['Two and two.\n</think>\n\nIt is 4.', { thinking: 'Two and two.\n', text: 'It is 4.' }],
    ['So it is 4.</think>It is 4.', { thinking: 'So it is 4.', text: 'It is 4.' }],
    ['</think>\n\nHi', { thinking: '', text: 'Hi' }],
    ['Here is the page:\n</think>\n\n', { thinking: '', text: 'Here is the page:\n' }],
    ['One\n</think>\nTwo\n</think>\nThree', { thinking: 'One\nTwo\n', text: 'Three' }],
    ['<think>One</think>Two\n</think>\nThree', { thinking: 'OneTwo\n', text: 'Three' }],
    // Answers about the tags.
    ...['It ends with `</think>`, always.', 'The tag </think> comes last.', 'Like this:\n<think>\nhm\n</think>\nYes', 'a </thin', '<td>1</td></tr>'].map((text) => [text, { thinking: '', text }]),
  ];
  for (const [text, expected] of cases) {
    for (let size = 1; size <= text.length + 1; size++) assert.deepEqual(split(text, size), expected, `${text} / ${size}`);
  }
});

test('stuck replies are recognised', () => {
  assert.equal(isStuck('The answer is 4. '.repeat(300)), true);
  assert.equal(isStuck('intro '.repeat(3) + 'ha'.repeat(1500)), true);
  assert.equal(isStuck('7'.repeat(3000)), true);
  assert.equal(isStuck(Array.from({ length: 3000 }, (_, i) => (i * 7919 + (i >> 3)) % 10).join('')), true);
});

test('ordinary long replies are not called stuck', () => {
  const list = Array.from({ length: 400 }, (_, i) => `${i + 1}. Item number ${i + 1}`).join('\n');
  const map = Array.from({ length: 30 }, (_, i) => `  [1,0,0,0,0,0,0,0,0,${i % 3},0,0,0,0,0,1],`).join('\n');
  assert.equal(isStuck(list), false);
  assert.equal(isStuck(map.repeat(4)), false);
  assert.equal(isStuck('short '.repeat(20)), false);
  assert.equal(isStuck('-'.repeat(2000)), false);
  // The squares of a sudoku and the rows of a map, one by one. But at some point it is enough.
  const square = '      <input type="text" maxlength="1" class="cell" inputmode="numeric">\n';
  const row = `  [1,${'0,'.repeat(38)}1],\n`;
  for (const [line, fine, stuck] of [[square, 100, 200], [row, 32, 80], ['И снова то же самое.\n', 100, 130]]) {
    for (let n = 1; n <= fine; n++) assert.equal(isStuck(`Here it is:\n${line.repeat(n)}`), false, `${n} times ${line}`);
    assert.equal(isStuck(line.repeat(stuck)), true, line);
  }
});

test('fenced code is found with its position', () => {
  const text = 'Hi\n```html\n<p>\n</p>\n```\nbye\n~~~js title=x\na```b\n~~~';
  const [html, js] = findFences(text);
  assert.equal(html.lang, 'html');
  assert.equal(html.code, '<p>\n</p>');
  assert.equal(text.slice(html.start, html.end), '```html\n<p>\n</p>\n```');
  assert.equal(text.slice(html.codeStart, html.codeEnd), '<p>\n</p>\n');
  assert.equal(js.lang, 'js');
  assert.equal(js.code, 'a```b');
  assert.equal(js.end, text.length);
});

test('fences: unfinished, longer, indented and empty', () => {
  const [open] = findFences('```js\nlet a = 1;');
  assert.deepEqual([open.closed, open.code], [false, 'let a = 1;']);
  const [outer, ...rest] = findFences('````md\n```js\nx\n```\n````');
  assert.equal(rest.length, 0);
  assert.equal(outer.code, '```js\nx\n```');
  const [inList] = findFences('1. Do this:\n   ```py\n   if x:\n       y()\n   ```');
  assert.equal(inList.code, 'if x:\n    y()');
  assert.equal(findFences('```\n```')[0].code, '');
  assert.equal(findFences('```').length, 1);
  assert.equal(findFences('Use ```inline``` code').length, 0);
});

test('titles are short and readable', () => {
  assert.equal(makeTitle('  # Make a snake game  \nwith colours'), 'Make a snake game');
  assert.equal(makeTitle('```js\nx\n```'), 'New chat');
  assert.equal(makeTitle('```js\nx\n```\nWhat does this do?'), 'What does this do?');
  assert.equal(makeTitle('Explain the difference between a virus and a bacterium, please'), 'Explain the difference between a virus and a…');
  assert.equal(makeTitle('👩‍🚀'.repeat(3)), '👩‍🚀👩‍🚀👩‍🚀');
  assert.ok([...makeTitle('x'.repeat(200))].length <= 49);
});

test('small helpers', () => {
  assert.equal(formatSize(3413361621), '3.4 GB');
  assert.equal(formatSize(14e9), '14 GB');
  assert.equal(formatSize(420e6), '420 MB');
  assert.equal(formatSize(11500), '12 KB');
  assert.equal(formatSize(10), '1 KB');
  assert.equal(formatSize(undefined), '');
  assert.equal(formatDuration(0.2), '1 second');
  assert.equal(formatDuration(125), '2 min 5 s');
  assert.equal(formatDuration(120), '2 min');
  const noon = new Date(2026, 5, 10, 12).getTime(); // A Wednesday.
  assert.match(formatMoment(noon + 3600000, noon), /^at \D*1\D+00/);
  assert.equal(formatMoment(new Date(2026, 5, 11).getTime(), noon), 'at midnight');
  assert.match(formatMoment(noon + 20 * 3600000, noon), /^on Thursday at \D*0?8\D+00/);
  assert.equal(formatMoment(new Date(2026, 6, 1).getTime(), noon), 'on 1 July');
  assert.equal(count(1, 'button'), '1 button');
  assert.equal(count(2, 'box', 'boxes'), '2 boxes');
  assert.deepEqual([listOf([]), listOf(['a']), listOf(['a', 'b', 'c'])], ['', 'a', 'a, b and c']);
  assert.equal(estimateTokens(''), 0);
  const ids = Array.from({ length: 500 }, newId);
  assert.equal(new Set(ids).size, 500);
});

test('the guess at the number of tokens is close, and rather too high than too low', () => {
  const numbers = Array.from({ length: 220 }, (_, i) => (i * 7919 % 100000) / 100).join(', ');
  for (const [text, real] of [ // Counted with Qwen 3.5.
    ['Die Impfung zeigt dem Körper einen harmlosen Teil des Erregers. Das Immunsystem bildet daraufhin Antikörper und Gedächtniszellen, die bei einer späteren Ansteckung sofort reagieren. Geschwindigkeitsbegrenzungen auf Bundesstraßen gelten übrigens auch für Lastkraftwagen und Omnibusse. '.repeat(5), 345],
    ['疫苗会向身体展示病原体中一个无害的部分。免疫系统随后产生抗体和记忆细胞，在以后感染时可以立即作出反应。今天的天气很好，我们一起去公园散步，然后在小餐馆里吃午饭。'.repeat(8), 346],
    ['Вакцина показывает организму безвредную часть возбудителя. Иммунная система вырабатывает антитела и клетки памяти, которые сразу реагируют при последующем заражении. '.repeat(8), 331],
    ['😀🎉👩‍💻🚀❤️👍🏽🌍🍕 '.repeat(30), 850],
    [numbers, 1714],
  ]) {
    const guess = estimateTokens(text) / real;
    assert.ok(guess > 0.95 && guess < 1.9, `${text.slice(0, 30)}: ${guess.toFixed(2)} of the real number`);
  }
});

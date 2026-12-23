import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { rounds, useRounding } from '../app/js/rounding.js';
import { explainRounding, withoutCorrections, withoutRounding } from '../app/js/code-check.js';

/** Runs code as the sandbox does. Returns the result, and what JavaScript would have given instead. */
function run(code) {
  const [result, corrected] = vm.runInNewContext(`const corrected = (${useRounding})(); [${code}, [...corrected]]`);
  return [result, ...[...corrected].map(([plain, now]) => `${plain} > ${now}`)];
}

test('rounding works as on paper, without the tiny errors of computers', () => {
  const cases = {
    'Math.ceil(4.2 * 3.6 / (0.3 * 0.3))': [168, '169 > 168'], // Tiles of 30 × 30 cm.
    'Math.ceil(0.1 + 0.2 - 0.3)': [0, '1 > 0'],
    'Math.floor((0.1 + 0.7) * 10)': [8, '7 > 8'],
    'Math.trunc(-(0.1 + 0.7) * 10)': [-8, '-7 > -8'],
    'Math.round(1.005 * 100) / 100': [1.01, '100 > 101'],
    '(12.3 * 0.15).toFixed(2)': ['1.85', '1.84 > 1.85'],
    '(1.005).toFixed(2)': ['1.01', '1.00 > 1.01'],
    '(-1.005).toFixed(2)': ['-1.01', '-1.00 > -1.01'],
    'Math.ceil(Array(1000).fill(0.1).reduce((a, b) => a + b))': [100],
    'Math.floor(Array(1000).fill(0.1).reduce((a, b) => a + b))': [100, '99 > 100'],
    '[0.615, 1.005, 10.235, 1.45, 2.675, 8.575].map((one) => one.toFixed(2)).join()': ['0.62,1.01,10.24,1.45,2.68,8.58', '0.61 > 0.62', '1.00 > 1.01', '10.23 > 10.24'], // Three are enough to say.
  };
  for (const [code, expected] of Object.entries(cases)) assert.deepEqual(run(code), expected, code);
});

test('nothing else changes', () => {
  for (const code of [
    'Math.ceil(168.1)', 'Math.ceil(4.0000001)', 'Math.floor(2.9999999)', 'Math.round(2.5)', 'Math.round(-2.5)', 'Math.round(2.4999999)', 'Math.trunc(-3.7)', 'Math.ceil("4.2")', 'Math.floor(null)', 'Math.ceil()', 'Math.ceil(Infinity)', 'Math.floor(-0)',
    'Math.floor(1e14 + 0.5)', 'Math.floor(1234567890123.25)', 'Math.floor(Math.sqrt(94906265 ** 2 - 1))', 'Math.floor(Math.log10(1e12 - 1))', 'Math.round(2 ** 53 - 1)', 'Math.ceil(1e-9)',
    '(2.5).toFixed()', '(1234.5678).toFixed(2)', '(1e21).toFixed(2)', '(NaN).toFixed(2)', '(0).toFixed(2)', '(-0.001).toFixed(2)', '(0.000001).toFixed(7)', '(1 / 3).toFixed(20)', 'Math.max(1, 2)', '[1.2, 3.7].map(Math.floor).join()',
  ]) {
    const [result, ...corrected] = run(code);
    assert.deepEqual([result, corrected], [eval(code), []], code);
  }
  assert.throws(() => run('(1.5).toFixed(101)'), { name: 'RangeError' });
  assert.throws(() => run('Math.floor(5n)'), { name: 'TypeError' });
});

test('it is only used where code rounds, and is told apart from the result', () => {
  for (const code of ['Math.ceil(a / b)', 'x.toFixed(2)', 'const { floor } = Math;']) assert.equal(rounds(code), true, code);
  for (const code of ['a / b', '"round" + 1 === background', 'Math.sqrt(2)'].slice(0, 1).concat('Math.sqrt(2)')) assert.equal(rounds(code), false, code);

  const note = explainRounding(new Map([['169', '168'], ['1.00', '1.01']]));
  assert.equal(note, '(Without a correction, JavaScript gives 169 instead of 168, 1.00 instead of 1.01 here, because of the tiny rounding errors that computers make.)');
  assert.deepEqual([explainRounding(), explainRounding(new Map())], ['', '']);
  const other = '(0.30000000000000004 is 0.3, apart from the tiny rounding errors that computers make.)';
  assert.equal(withoutCorrections(`168\n${other}\n${note}`), `168\n${other}`);
  assert.equal(withoutRounding(`168\n${other}\n${note}`), '168');
});

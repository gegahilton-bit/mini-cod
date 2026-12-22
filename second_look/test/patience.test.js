import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineError } from '../app/js/engines.js';
import { chatPatiently, sleep, waitFor } from '../app/js/patience.js';

const problem = (kind, wait = 0) => new EngineError(kind, kind, '', wait && Date.now() + wait);

/** Runs one scripted try after the other: errors are thrown, everything else is passed on. */
async function listen(...tries) {
  const waits = [];
  const heard = [];
  let count = 0;
  const engine = {
    async *chat() {
      for (const step of tries[count++]) {
        if (step instanceof Error) throw step;
        yield step;
      }
    },
  };
  let error = null;
  try {
    for await (const event of chatPatiently(engine, {}, async (ms, kind) => { waits.push([Math.round(ms / 1000), kind]); })) heard.push(event);
  } catch (caught) {
    error = caught;
  }
  return { waits, heard: heard.join(''), count, error };
}

test('short limits are waited out', async () => {
  // Half a second is added, so this one is between 12.6 and 13 s, also on a slow computer.
  assert.deepEqual(await listen([problem('rush', 12490)], ['a', 'b']), { waits: [[13, 'rush']], heard: 'ab', count: 2, error: null });
  assert.deepEqual((await listen([problem('rush')], [problem('rush')], ['a'])).waits, [[20, 'rush'], [40, 'rush']], 'a minute in all when the end is not known');
  assert.deepEqual((await listen([problem('busy')], ['a'])).waits, [[5, 'busy']]);
});

test('waiting comes to an end', async () => {
  for (const [kind, tries] of [['rush', 3], ['busy', 2], ['limit', 1], ['unreachable', 1], ['key', 1]]) {
    const { count, error } = await listen(...Array.from({ length: 9 }, () => [problem(kind)]));
    assert.equal(count, tries, kind);
    assert.equal(error.kind, kind);
    assert.equal(error.turnedDown, true, 'another model could take over');
  }
});

test('an answer that has begun is never started again', async () => {
  const { heard, count, error } = await listen(['The first ', problem('rush', 1000)]);
  assert.deepEqual([heard, count, error.kind, error.turnedDown], ['The first ', 1, 'rush', undefined]);
  assert.equal((await listen([new TypeError('oops')])).error.message, 'oops');
});

test('a clock that is wrong does not lead to endless waiting', () => {
  assert.equal(waitFor(problem('rush', -864e5), 1), 20000);
  assert.equal(waitFor(problem('rush', 864e5), 1), 20000);
  assert.equal(waitFor(problem('busy', 864e5), 1), 5000);
});

test('stopping ends the wait at once', async () => {
  const controller = new AbortController();
  const waiting = sleep(60000, controller.signal);
  controller.abort(new Error('enough'));
  await assert.rejects(waiting, /enough/);
  await assert.rejects(sleep(60000, controller.signal), /enough/);
  await sleep(1);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEvents, readJsonLines, readLines } from '../app/js/streams.js';
import { shred } from './fake-server.js';

const responseOf = (chunks, onCancel) => {
  let at = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (at < chunks.length) controller.enqueue(new Uint8Array(chunks[at++]));
      else controller.close();
    },
    cancel: onCancel,
  }));
};
const all = async (iterator) => {
  const list = [];
  for await (const item of iterator) list.push(item);
  return list;
};

test('lines survive any chunk size, including split characters', async () => {
  const text = 'först\nzwölf 🧪\r\n\nend';
  for (let size = 1; size <= 12; size++) {
    assert.deepEqual(await all(readLines(responseOf(shred(text, size)))), ['först', 'zwölf 🧪', '', 'end'], `size ${size}`);
  }
});

test('JSON lines skip blank lines and accept a missing final newline', async () => {
  assert.deepEqual(await all(readJsonLines(responseOf(shred('{"a":1}\n\n{"a":"é"}', 3)))), [{ a: 1 }, { a: 'é' }]);
});

test('events skip comments, join multi-line data and keep an unfinished last event', async () => {
  const text = ': waiting\n\ndata: one\n\nevent: x\ndata: two\ndata: more\n\ndata:three';
  for (const size of [1, 5, 100]) {
    assert.deepEqual(await all(readEvents(responseOf(shred(text, size)))), ['one', 'two\nmore', 'three']);
  }
});

test('stopping early cancels the response', async () => {
  let cancelled = false;
  for await (const line of readLines(responseOf(shred('a\nb\nc\n', 2), () => { cancelled = true; }))) {
    assert.equal(line, 'a');
    break;
  }
  assert.equal(cancelled, true);
});

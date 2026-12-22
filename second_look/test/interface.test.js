import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode } from '../app/js/attachments.js';
import { askForFix, describeCheck, listOf } from '../app/js/check.js';
import { contextSize, loadSettings, saveSettings } from '../app/js/settings.js';
import { suggestModel } from '../app/js/setup.js';
import { MemoryStore } from '../app/js/store.js';

const page = (check) => describeCheck({ status: 'done', parts: [], check: { problems: [], fixed: [], outside: [], unsure: false, tried: { buttons: 1, fields: 0, keys: 10 }, ...check } });

test('the tag under an answer only claims what was checked', () => {
  const plain = { status: 'done', check: null };
  assert.equal(describeCheck({ ...plain, parts: [{ type: 'text', text: 'Paris.' }] }).kind, 'none');
  const ran = { type: 'code', ok: true, computed: true, output: '32.256000000000004' };
  assert.equal(describeCheck({ ...plain, parts: [ran, { type: 'text', text: 'Each of you pays 32.26.' }] }).kind, 'pass');
  assert.equal(describeCheck({ ...plain, parts: [ran, { type: 'text', text: 'Each of you pays 28.80.' }] }).kind, 'fail', 'the answer has to show the result');
  assert.equal(describeCheck({ ...plain, parts: [{ ...ran, ok: false }] }).kind, 'none', 'code that failed proves nothing');
  const printed = describeCheck({ ...plain, parts: [{ ...ran, computed: false }] });
  assert.equal(printed.kind, 'none', 'code that only prints a finished answer proves nothing');
  assert.match(printed.more[0], /proves nothing/);
  assert.equal(describeCheck({ ...plain, status: 'stopped', parts: [ran] }), null);
  assert.equal(describeCheck({ ...plain, status: 'running', parts: [] }), null);
});

test('the tag tells a passed, a fixed, a failed and a half-tested page apart', () => {
  assert.equal(page({ state: 'testing' }), null);
  assert.equal(page({ state: 'passed' }).kind, 'pass');
  assert.match(page({ state: 'passed' }).more.join(' '), /1 button and 10 keys.*not that it does everything/s);

  const fixed = page({ state: 'fixed', fixed: [{ text: 'ReferenceError: x is not defined' }] });
  assert.equal(fixed.kind, 'pass');
  assert.match(fixed.text, /1 problem found, none left/);
  assert.match(fixed.more[0], /x is not defined/);

  const failed = page({ state: 'failed', problems: [{ text: 'a' }, { text: 'b' }], tooBig: true });
  assert.equal(failed.kind, 'fail');
  assert.match(failed.text, /it has 2 problems/);
  assert.match(failed.more.join(' '), /too long for the model/);
  assert.match(page({ state: 'failed', problems: [{ text: 'a' }], fixed: [{ text: 'b' }] }).text, /still has a problem/);

  const partly = page({ state: 'passed', unsure: true, outside: ['cdn.example'] });
  assert.equal(partly.kind, 'partly');
  assert.match(partly.more.join(' '), /cannot reach cdn\.example/);
  assert.equal(page({ state: 'untested' }).kind, 'none');
});

test('problems can be sent back to the model', () => {
  assert.equal(askForFix([{ text: 'It broke', line: 3, code: 'x()' }]), 'The page has a problem:\n- It broke (line 3: `x()`)\n\nPlease fix it and write out the whole page again.');
  assert.match(askForFix([{ text: 'One' }, { text: 'Two' }]), /some problems:\n- One\n- Two\n\nPlease fix them/);
  assert.equal(listOf(['a', 'b', 'c']), 'a, b and c');
});

test('attached files are read in the usual encodings, and other files are turned down', () => {
  assert.equal(decode(new TextEncoder().encode('Zoë, 日本')), 'Zoë, 日本');
  assert.equal(decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), 'a');
  assert.equal(decode(new Uint8Array([0xff, 0xfe, 0x61, 0, 0x62, 0])), 'ab');
  assert.equal(decode(new Uint8Array([0x5a, 0x6f, 0xeb])), 'Zoë', 'old Windows text');
  assert.equal(decode(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0xff])), null, 'a zip file');
  assert.equal(decode(new Uint8Array(200).map((_, index) => (index % 25) + 1 + (index % 2) * 128)), null, 'noise');
});

test('the memory size follows the computer, the server and the model', () => {
  const auto = { context: 0 };
  const local = { kind: 'ollama' };
  const model = { context: 262144 };
  assert.equal(contextSize(auto, local, model, 16), 16384);
  assert.equal(contextSize(auto, local, model, 8), 8192);
  assert.equal(contextSize(auto, local, model, 0), 16384);
  assert.equal(contextSize(auto, local, { context: 4096 }, 16), 4096);
  assert.equal(contextSize({ context: 32768 }, local, model, 8), 32768, 'what the user chose wins');
  assert.equal(contextSize(auto, { kind: 'openrouter' }, { context: 131072 }, 8), 65536);
  assert.equal(contextSize(auto, { kind: 'custom' }, { context: 0 }, 64), 8192);
  assert.equal(contextSize({ context: 32768 }, { kind: 'custom' }, { context: 0 }, 64), 32768);
});

test('the suggested model fits the computer', () => {
  const suggest = (memoryGB, appleChip = false) => suggestModel({ memoryGB, appleChip });
  assert.equal(suggest(4), 'qwen3.5:2b');
  assert.equal(suggest(8), 'qwen3.5:4b');
  assert.equal(suggest(0), 'qwen3.5:4b', 'when nothing is known');
  assert.equal(suggest(64), 'qwen3.5:4b', 'without a graphics card a large model is too slow');
  assert.equal(suggest(8, true), 'qwen3.5:4b');
  assert.equal(suggest(16, true), 'qwen3.5:9b');
  assert.equal(suggest(64, true), 'qwen3.6:35b');
});

test('settings survive a reload, and damaged ones fall back to the defaults', () => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  try {
    assert.equal(loadSettings().testPages, true);
    const settings = loadSettings();
    Object.assign(settings, { testPages: false, connection: { kind: 'ollama', url: '' } });
    settings.models.ollama = 'x:1b';
    saveSettings(settings);
    assert.deepEqual(loadSettings(), settings);
    kept.set('second-look', '{"theme":5,"connection":"yes","models":null,"instructions":"Hi"}');
    const { theme, connection, models, instructions } = loadSettings();
    assert.deepEqual({ theme, connection, models, instructions }, { theme: 'system', connection: null, models: {}, instructions: 'Hi' });
    kept.set('second-look', '{broken');
    assert.equal(loadSettings().theme, 'system');
    loadSettings().models.changed = true;
    assert.deepEqual(loadSettings().models, {}, 'the defaults are not shared');
  } finally {
    delete globalThis.localStorage;
  }
});

test('the store without a disk behaves like the real one', async () => {
  const store = new MemoryStore();
  const chat = { id: 'a', title: 'Tea', created: 1, updated: 1, messages: [{ role: 'user', text: 'Boil water' }, { role: 'assistant', parts: [{ type: 'thinking', text: 'secret' }, { type: 'text', text: 'At 96 degrees' }] }] };
  await store.put(chat);
  await store.put({ ...chat, id: 'b', title: 'Coffee', updated: 2, messages: [] });
  chat.title = 'changed later';
  assert.equal((await store.get('a')).title, 'Tea', 'it keeps its own copy');
  assert.deepEqual((await store.list()).map(({ id }) => id), ['b', 'a']);
  assert.deepEqual([...await store.search('water DEGREES')], ['a']);
  assert.deepEqual([...await store.search('secret')], [], 'thinking is not searched');
  await store.remove('a');
  assert.equal(await store.get('a'), undefined);
  await store.clear();
  assert.deepEqual(await store.list(), []);
});

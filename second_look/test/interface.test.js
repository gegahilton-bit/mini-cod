import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode, readAttachment } from '../app/js/attachments.js';
import { askForFix, describeCheck } from '../app/js/check.js';
import { contextSize, loadSettings, saveSettings } from '../app/js/settings.js';
import { suggestModel } from '../app/js/setup.js';
import { MemoryStore } from '../app/js/store.js';

const page = (check) => describeCheck({ status: 'done', parts: [], check: { problems: [], fixed: [], outside: [], unsure: false, tried: { buttons: 1, fields: 0, keys: 10 }, ...check } });

test('the tag under an answer only claims what was checked', () => {
  const plain = { status: 'done', check: null };
  assert.equal(describeCheck({ ...plain, parts: [{ type: 'text', text: 'Paris.' }] }).kind, 'none');
  const ran = { type: 'code', ok: true, computed: true, output: '32.256000000000004' };
  assert.equal(describeCheck({ ...plain, parts: [ran] }).kind, 'pass');
  assert.equal(describeCheck({ ...plain, parts: [ran], mismatch: true }).kind, 'fail', 'an answer that says something else than the code');
  assert.match(describeCheck({ ...plain, parts: [ran] }).more[0], /^The code above was run before the answer was given\. Look/);
  const corrected = describeCheck({ ...plain, parts: [ran], again: 'corrected', was: 'It is 45.' });
  assert.deepEqual([corrected.text, ...corrected.more], ['Worked out with code. The first answer was different',
    'At first the answer said: “It is 45.”', 'The code above gives another result, so the model wrote the answer again. Look the code over if a lot depends on it.']);
  assert.match(describeCheck({ ...plain, parts: [ran], again: 'confirmed' }).more[0], /^The code above was written without looking at the answer, and both give the same result\. Look/);
  assert.match(describeCheck({ ...plain, parts: [ran, ran], again: 'confirmed' }).more[0], /^The last code above was written without/);
  assert.match(describeCheck({ ...plain, parts: [{ ...ran, alone: true }, ran], again: 'confirmed' }).more[0], /^Two programs .* give the same result, but a third one gave another\. Look/);
  assert.equal(describeCheck({ ...plain, parts: [ran, ran], again: 'undecided' }).kind, 'partly', 'programs that do not confirm the answer');
  assert.equal(describeCheck({ ...plain, parts: [ran, ran], again: 'undecided', mismatch: true }).kind, 'fail');
  const gives = (...outputs) => describeCheck({ ...plain, again: 'undecided', parts: outputs.map((one) => ({ ...ran, ...(typeof one === 'string' ? { output: one } : one) })) }).more[0];
  assert.equal(gives('16.4', '16.529999999999998'), 'The code gives: 16.53', 'so that it can be seen without opening the code');
  for (const outputs of [['42 and more. '.repeat(9)], [''], ['42', { output: '43', alone: true }], [{ output: '42', computed: false }]]) assert.match(gives(...outputs), /^Open “Ran code”/, 'too long, nothing, not agreed on, or not worked out');
  assert.equal(describeCheck({ ...plain, parts: [ran, ran], again: 'doubted' }).kind, 'partly', 'other code gave another result');
  assert.deepEqual(['', 'It is 45.'].map((was) => describeCheck({ ...plain, parts: [ran, ran], again: 'doubted', was }).more.length), [1, 2]);
  const concluded = (output) => describeCheck({ ...plain, again: 'concluded', parts: [{ ...ran, output }] });
  assert.deepEqual([concluded('4.8').kind, ...concluded('4.8').more], ['partly', 'The code gives: 4.8', 'See whether the answer follows from that.'], 'a yes or no that the code did not give');
  assert.match(concluded('42 and more. '.repeat(9)).more.join(), /^Open “Ran code” above and see whether the answer follows from it\.$/);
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
  assert.match(partly.more.join(' '), /^The page was opened and tried out: 1 button and 10 keys\. Pages here cannot reach cdn\.example/);
  assert.deepEqual(page({ state: 'passed', unsure: true, tried: { buttons: 0, fields: 0, keys: 0, seconds: 0 } }).more, ['The page was opened. It gave no answer after that, so its buttons and keys were not tried.']);
  assert.equal(page({ state: 'untested' }).kind, 'none');
  const unopened = page({ state: 'passed', unopened: true });
  assert.deepEqual([unopened.kind, unopened.text], ['none', 'Page not tested, because the browser did not open it']);

  const unseen = page({ state: 'passed', unseen: true, fixed: [{ text: 'b' }] });
  assert.equal(unseen.kind, 'partly', 'nobody knows whether the problem is gone');
  assert.match(unseen.text, /never ran into your problem/);
  assert.equal(unseen.more[0], 'Fixed: b');

  const notes = ['Nothing happens when “Buy” is clicked, because the page has no code for that.'];
  assert.ok(page({ state: 'failed', notes, problems: [{ text: 'a' }] }).more.includes(notes[0]));
  for (const [state, text] of [['passed', /no errors, 1 remark$/], ['fixed', /none left, 1 remark$/]]) {
    const noted = page({ state, notes });
    assert.match(noted.text, text);
    assert.deepEqual([noted.kind, noted.problems], ['pass', [{ text: notes[0] }]]);
  }
});

test('problems can be sent back to the model', () => {
  assert.equal(askForFix([{ text: 'It broke', line: 3, code: 'x()' }]), 'The page has a problem:\n- It broke (line 3: `x()`)\n\nPlease say what causes it, and fix it.');
  assert.match(askForFix([{ text: 'One' }, { text: 'Two' }]), /some problems:\n- One\n- Two\n\nPlease say what causes them, and fix them/);
  assert.match(askForFix([{ text: 'No line', code: 'x()' }]), /- No line \(`x\(\)`\)\n/);
});

test('attached files are read in the usual encodings, and other files are turned down', () => {
  assert.equal(decode(new TextEncoder().encode('Zoë, 日本')), 'Zoë, 日本');
  assert.equal(decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), 'a');
  assert.equal(decode(new Uint8Array([0xff, 0xfe, 0x61, 0, 0x62, 0])), 'ab');
  assert.equal(decode(new Uint8Array([0x5a, 0x6f, 0xeb])), 'Zoë', 'old Windows text');
  assert.equal(decode(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0xff])), null, 'a zip file');
  assert.equal(decode(new Uint8Array(200).map((_, index) => (index % 25) + 1 + (index % 2) * 128)), null, 'noise');
  assert.equal(decode(new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0x41])), null, 'an MP3 file');
});

test('files that cannot be used are turned down with the right reason', async () => {
  const file = (name, bytes, type = '') => Object.assign(new Blob([bytes], { type }), { name });
  const big = (start) => { const bytes = new Uint8Array(3e6).fill(0x61); bytes.set(start); return bytes; };
  assert.deepEqual(await readAttachment(file('a.txt', 'Tea', 'text/plain')), { file: { name: 'a.txt', text: 'Tea' } });
  assert.deepEqual(await readAttachment(file('logo.svg', '<svg/>', 'image/svg+xml')), { file: { name: 'logo.svg', text: '<svg/>' } });
  for (const [name, bytes, type, reason] of [
    ['bill.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1]), 'application/pdf', /is a PDF/],
    ['big.PDF', big([0x25, 0x50, 0x44, 0x46, 0]), '', /is a PDF/],
    ['letter.docx', new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), '', /not a text file or a picture/],
    ['film.mp4', big([0, 0, 0, 0x20]), 'video/mp4', /not a text file or a picture/],
    ['song.mp3', big([0xff, 0xfb, 0x90, 0, 0]), 'audio/mpeg', /not a text file or a picture/],
    ['log.txt', big([]), 'text/plain', /too big/],
    ['utf16.txt', big([0xff, 0xfe, 0x61, 0]), 'text/plain', /too big/],
    ['nothing.txt', ' \n', 'text/plain', /is empty/],
    ['photo.heic', new Uint8Array([0, 0, 0, 0x18]), '', /Save it as a JPEG or PNG/],
    ['scan.tiff', new Uint8Array([0x49, 0x49, 0x2a, 0]), 'image/tiff', /Save it as a JPEG or PNG/],
  ]) await assert.rejects(readAttachment(file(name, bytes, type)), (error) => reason.test(error.message) && error.message.includes(name), name);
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
    assert.deepEqual(loadSettings(), { ...settings, connections: { ollama: settings.connection } }, 'the connection is also known by its kind');
    kept.set('second-look', '{"theme":5,"connection":"yes","connections":7,"models":null,"instructions":"Hi"}');
    const { theme, connection, connections, models, instructions } = loadSettings();
    assert.deepEqual({ theme, connection, connections, models, instructions }, { theme: 'system', connection: null, connections: {}, models: {}, instructions: 'Hi' });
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

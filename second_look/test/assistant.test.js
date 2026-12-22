import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acorn from '../app/vendor/acorn.js';
import { answer, newReply, systemPrompt, textOf } from '../app/js/assistant.js';
import { contradicts, provesSomething } from '../app/js/code-check.js';
import { costOf, fitMessages } from '../app/js/context.js';
import { EngineError } from '../app/js/engines.js';
import { codeFrom, prepareCode } from '../app/js/runner.js';

const model = { id: 'm', name: 'm', tools: true, thinks: true };
const text = (value) => ({ type: 'text', text: value });
const thinking = (value) => ({ type: 'thinking', text: value });
const call = (code, name = 'run_javascript') => ({ type: 'tool', id: `c${code}`, name, args: { code } });
const end = (reason = 'stop') => ({ type: 'end', reason, tokens: 1, seconds: 1 });

/** Plays back one scripted turn per request. A turn can also be an error or a function. */
function script(...turns) {
  const requests = [];
  return {
    requests,
    async *chat(request) {
      requests.push(request);
      let turn = turns[requests.length - 1];
      if (typeof turn === 'function') turn = turn(request);
      if (turn instanceof Error) throw turn;
      assert.ok(turn, `unexpected request ${requests.length}: ${JSON.stringify(request.messages.at(-1))}`);
      for (const event of turn) {
        request.signal?.throwIfAborted();
        yield event;
      }
      if (turn.at(-1)?.type !== 'end') yield end();
    },
  };
}

const ask = async (engine, options = {}) => {
  const reply = newReply(model);
  const history = [{ role: 'user', text: options.question ?? 'Hi' }];
  await answer({ engine, model, think: false, history, instructions: '', context: 16384, reply, ...options });
  return reply;
};
const kinds = (reply) => reply.parts.map((part) => part.type).join();

test('a plain answer', async () => {
  const engine = script([thinking('\n'), text('\n\n'), thinking('Hm.'), text('Hel'), text('lo!')]);
  const reply = await ask(engine, { think: true });
  assert.equal(reply.status, 'done');
  assert.equal(kinds(reply), 'thinking,text');
  assert.equal(textOf(reply), 'Hello!');
  assert.equal(engine.requests[0].tools.length, 0, 'no runner, no tool');
  assert.deepEqual(engine.requests[0].messages.map((m) => m.role), ['system', 'user']);
});

test('text that turns out to be thinking is not shown as the answer', async () => {
  const late = { type: 'was-thinking' };
  const reply = await ask(script([text('Two and '), text('two.\n'), late, text('It is 4.')]));
  assert.deepEqual(reply.parts.map((part) => [part.type, part.text]), [['thinking', 'Two and two.\n'], ['text', 'It is 4.']]);
  assert.ok(reply.parts[0].seconds >= 0);
  const both = await ask(script([thinking('Hm.'), text('So:'), late, text('Yes.')]), { think: true });
  assert.deepEqual(both.parts.map((part) => [part.type, part.text]), [['thinking', 'Hm.\n\nSo:'], ['text', 'Yes.']]);
  assert.equal(kinds(await ask(script([late, text('Hi')]))), 'text', 'nothing was written before the tag');
  // Then the text does not go back to the model as something it has said.
  const engine = script([text('A sum.'), late, text('Let me see.'), call('1+1')], [text('It is 2.')]);
  await ask(engine, { run: async () => ({ ok: true, output: '2', ms: 1, computed: true }) });
  assert.deepEqual(engine.requests[1].messages[2], { role: 'assistant', text: 'Let me see.', thinking: 'A sum.', calls: [call('1+1')] });
});

test('code is run and its result is given to the model', async () => {
  const engine = script([thinking('sum'), call('1+1')], [text('It is 2.')]);
  const ran = [];
  const reply = await ask(engine, { run: async (code) => { ran.push(code); return { ok: true, output: '2', ms: 1, computed: true }; } });
  assert.deepEqual(ran, ['1+1']);
  assert.equal(kinds(reply), 'thinking,code,text');
  assert.deepEqual({ ...reply.parts[1] }, { type: 'code', code: '1+1', output: '2', ok: true, ms: 1, computed: true });
  assert.deepEqual(engine.requests[1].messages.slice(2), [
    { role: 'assistant', text: '', thinking: 'sum', calls: [call('1+1')] },
    { role: 'tool', name: 'run_javascript', callId: 'c1+1', text: '2' },
  ]);
});

test('pictures only go to a model that can see them', async () => {
  const history = [{ role: 'user', text: 'What is this?', images: ['data:image/jpeg;base64,QUJD'], files: [{ name: 'a.txt', text: 'Tea' }] }];
  const sees = script([text('A cat')]);
  await ask(sees, { history, model: { ...model, sees: true } });
  assert.deepEqual(sees.requests[0].messages[1].images, ['data:image/jpeg;base64,QUJD']);
  assert.equal(sees.requests[0].messages[1].text, 'File: a.txt\n````\nTea\n````\n\nWhat is this?');

  const blind = script([text('I cannot see it')]);
  await ask(blind, { history, model: { ...model, sees: false } });
  assert.deepEqual(blind.requests[0].messages[1].images, []);
  assert.match(blind.requests[0].messages[1].text, /What is this\?\n\n\(A picture was attached here, but you cannot see pictures\./);
});

test('repeated, unknown, empty and endless calls all lead to an answer', async () => {
  const run = async (code) => ({ ok: true, output: `=${code}`, ms: 1 });
  let engine = script([call('a')], [call('a')], [call('x', 'search')], [call('')], [text('Done')]);
  let reply = await ask(engine, { run });
  assert.equal(textOf(reply), 'Done');
  assert.equal(reply.parts.filter((part) => part.type === 'code').length, 1);
  const said = engine.requests.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.text);
  assert.match(said[1], /already run.*\n=a/);
  assert.match(said[2], /no tool called search/);
  assert.match(said[3], /no code/);

  const endless = (request) => (request.tools.length ? [call(`n${request.messages.length}`)] : [text('Enough')]);
  engine = script(...Array(9).fill(endless));
  reply = await ask(engine, { run });
  assert.equal(textOf(reply), 'Enough');
  assert.equal(engine.requests.length, 7);

  const same = (request) => (request.tools.length ? [call('same')] : [text('Fine')]);
  reply = await ask(script(...Array(9).fill(same)), { run });
  assert.equal(textOf(reply), 'Fine');
});

test('a model that only ever makes calls is stopped at some point', async () => {
  let count = 0;
  const always = (make) => Array(20).fill((request) => make(request.messages.length));
  const run = async () => ({ ok: true, output: String(++count), ms: 1 });
  for (const make of [() => [call('1', 'search')], () => [call('')], () => [call('1')], (n) => [call(`n${n}`)]]) {
    count = 0;
    const engine = script(...always(make));
    const reply = await ask(engine, { run });
    assert.equal(reply.error?.kind, 'empty');
    assert.equal(engine.requests.length, 12, 'ten calls, one that is ignored and one after being asked for an answer');
    assert.ok(count <= 6);
  }
  // Text that comes with the last call is the answer.
  const reply = await ask(script(...always(() => [text('Sunny.'), call('', 'weather')])), { run });
  assert.equal(reply.status, 'done');
  // Many calls at once.
  count = 0;
  await ask(script(Array.from({ length: 30 }, (none, n) => call(`n${n}`)), [text('Done')]), { run });
  assert.equal(count, 6);
});

test('what code prints leaves room for the answer', async () => {
  const digits = Array.from({ length: 1500 }, (none, n) => n).join(', '); // Two of these are more than the model takes in.
  const used = ({ messages }) => messages.reduce((sum, message) => sum + costOf(message), 0);
  for (const said of [[], [thinking(Array.from({ length: 100 }, (none, n) => `After ${n} comes ${n + 1}.`).join(' '))]]) {
    const engine = script(...Array(9).fill((request) => (request.tools.length ? [...said, call(`n${request.messages.length}`)] : [text('Done')])));
    const reply = await ask(engine, { context: 8192, run: async () => ({ ok: true, output: digits, ms: 1 }) });
    assert.equal(textOf(reply), 'Done');
    assert.ok(engine.requests.length > 1 && engine.requests.length < 6, 'no more code is run once there is no room for what it prints');
    for (const request of engine.requests) assert.ok(used(request) + request.limit <= 8192, `${used(request)} + ${request.limit}`);
    assert.ok(engine.requests.at(-1).limit >= 512);
    const [first] = engine.requests[1].messages.filter(({ role }) => role === 'tool');
    assert.match(first.text, /^0, 1, 2, .*… \(cut short, because there is no room for more\)$/);
    assert.equal(reply.parts.find((part) => part.type === 'code').output, digits, 'the user sees all of it');
  }
  // Where there was little room to begin with, short results still get through.
  const engine = script([call('6*7')], [text('It is 42.')]);
  await ask(engine, { context: 2048, question: 'word '.repeat(640), run: async () => ({ ok: true, output: '42', ms: 1 }) });
  assert.ok(engine.requests[0].limit < 800);
  assert.equal(engine.requests[0].tools.length, 1);
  assert.equal(engine.requests[1].messages.at(-1).text, '42');
});

test('an unreadable tool call falls back to answering without tools', async () => {
  const engine = script(new EngineError('failed', 'x', 'error parsing tool call: raw=…'), [text('Four')]);
  const reply = await ask(engine, { run: async () => assert.fail() });
  assert.equal(textOf(reply), 'Four');
  assert.deepEqual(engine.requests.map((request) => request.tools.length), [1, 0]);
});

test('when an online service has had enough, the spare model answers', async () => {
  const usedUp = () => new EngineError('limit', 'Used up', '', 5);
  const small = { ...model, name: 'small', tools: false };
  const run = async () => ({ ok: true, output: '2', ms: 1, computed: true });
  const long = [{ role: 'user', text: 'old '.repeat(3000) }, { role: 'assistant', parts: [text('Yes.')] }, { role: 'user', text: 'Hi' }];

  // At the first request, and in the middle of an answer.
  for (const turns of [[usedUp()], [[text('Let me see.'), call('1+1')], usedUp()]]) {
    const local = script([text('Two.')]);
    const reply = await ask(script(...turns), { run, history: long, think: true, spare: async () => ({ engine: local, model: small, think: false, context: 4096 }) });
    assert.equal(reply.status, 'done');
    assert.equal(kinds(reply), 'text', 'started again');
    assert.equal(textOf(reply), 'Two.');
    assert.equal(reply.model, 'small');
    assert.deepEqual(reply.instead, { task: 'answer', model: 'small', kind: 'limit', retryAt: 5 });
    assert.equal(reply.dropped, 2, 'cut to the size of the spare model');
    const [{ messages, tools, think, context }] = local.requests;
    assert.deepEqual([messages.length, tools.length, think, context], [2, 0, false, 4096]);
    assert.match(messages[0].text, /cannot run code/);
  }
});

test('the spare model is left alone when it cannot help', async () => {
  const spare = async () => ({ engine: script([text('Me!')]), model, think: false, context: 4096 });
  for (const kind of ['key', 'no-model', 'too-long', 'memory', 'failed']) {
    assert.equal((await ask(script(new EngineError(kind, 'x')), { spare })).error.kind, kind);
  }
  // Text that was already written is worth more than a new start.
  const broken = { async *chat() { yield text('The first half'); throw new EngineError('limit', 'Used up'); } };
  const half = await ask(broken, { spare });
  assert.deepEqual([textOf(half), half.error.kind], ['The first half', 'limit']);
  // No spare model, or one that fails as well.
  assert.equal((await ask(script(new EngineError('limit', 'Used up')), { spare: async () => null })).error.message, 'Used up');
  const reply = await ask(script(new EngineError('limit', 'Used up')), { spare: async () => ({ engine: script(new EngineError('memory', 'Too big')), model, context: 4096 }) });
  assert.deepEqual([reply.error.message, reply.instead.kind], ['Too big', 'limit']);
  // Stopped while the spare model was looked for.
  const controller = new AbortController();
  const stopped = await ask(script(new EngineError('limit', 'Used up')), { signal: controller.signal, spare: async () => { controller.abort(); return spare(); } });
  assert.equal(stopped.status, 'stopped');
});

test('empty answers are asked for once more, then explained', async () => {
  let engine = script([text('  ')], [text('Here')]);
  assert.equal(textOf(await ask(engine)), 'Here');
  assert.match(engine.requests[1].messages.at(-1).text, /write your answer/);
  const reply = await ask(script([], []));
  assert.equal(reply.status, 'error');
  assert.equal(reply.error.kind, 'empty');
});

test('thinking that never ends is dropped in favour of an answer', async () => {
  for (const turn of [[thinking('hm '), end('length')], [thinking('wait, no. '.repeat(400))]]) {
    const engine = script(turn, [text('Short answer')]);
    const reply = await ask(engine, { think: true });
    assert.equal(textOf(reply), 'Short answer');
    assert.deepEqual(engine.requests.map((request) => request.think), [true, false]);
  }
});

test('an answer that repeats itself or runs out of room says so', async () => {
  let reply = await ask(script(Array(600).fill(text('and so on '))));
  assert.deepEqual([reply.status, reply.note], ['done', 'stuck']);
  reply = await ask(script([text('Once upon'), end('length')]));
  assert.deepEqual([reply.status, reply.note, textOf(reply)], ['done', 'cut', 'Once upon']);
});

test('stopping keeps what was written', async () => {
  const controller = new AbortController();
  const engine = script([text('One '), text('two')]);
  const reply = await ask(engine, { signal: controller.signal, onChange() { if (engine.requests.length) controller.abort(); } });
  assert.equal(reply.status, 'stopped');
  assert.equal(reply.error, null);
});

test('errors are kept with their kind', async () => {
  const reply = await ask(script(new EngineError('memory', 'Too big', 'x')));
  assert.deepEqual([reply.status, reply.error.kind, reply.error.message], ['error', 'memory', 'Too big']);
  const odd = await ask(script(new TypeError('bug')));
  assert.equal(odd.error.message, 'Something went wrong in the app.');
});

// ------------------------------------------------------------ pages

const filler = '<!-- a longer page, so that a fix is not mistaken for a shortened one -->\n'.repeat(4);
const page = (body) => `<!DOCTYPE html>\n<html>\n<body>\n${filler}${body}\n</body>\n</html>`;
const block = (html) => `\`\`\`html\n${html}\n\`\`\``;
const report = (...problems) => ({ problems: problems.map((p) => (typeof p === 'string' ? { kind: 'error', text: p } : p)), outside: [], unsure: false, tried: { buttons: 1, fields: 0, keys: 10 } });
/** Decides a page's report from a word in it. */
const tester = (table) => {
  const seen = [];
  const run = async (html, signal) => {
    signal?.throwIfAborted();
    seen.push(html);
    return table[Object.keys(table).find((word) => html.includes(word))] ?? report();
  };
  return Object.assign(run, { seen });
};

test('a good page is tested and left alone', async () => {
  const check = tester({});
  const reply = await ask(script([text(`Here you go:\n${block(page('GOOD'))}\nEnjoy!`)]), { test: check });
  assert.equal(reply.check.state, 'passed');
  assert.equal(check.seen.length, 1);
  assert.ok(textOf(reply).endsWith('Enjoy!'));
  assert.equal((await ask(script([text('No page')]), { test: check })).check, null);
});

test('a broken page is fixed in place', async () => {
  const engine = script([text(`Before\n${block(page('BAD'))}\nAfter`)], [text(`Sure!\n${block(page('GOOD'))}`)]);
  const reply = await ask(engine, { question: 'Make a game', test: tester({ BAD: report({ kind: 'error', text: 'ReferenceError: x is not defined', line: 5, code: 'x()', hint: 'H' }) }) });
  assert.equal(reply.check.state, 'fixed');
  assert.deepEqual(reply.check.fixed.map((problem) => problem.text), ['ReferenceError: x is not defined']);
  assert.deepEqual(reply.check.problems, []);
  assert.equal(textOf(reply), `Before\n${block(page('GOOD'))}\nAfter`);
  const prompt = engine.requests[1].messages[1].text;
  assert.match(prompt, /“Make a game”/);
  assert.match(prompt, /1\. ReferenceError: x is not defined, at line 5: `x\(\)`\. H/);
  assert.ok(prompt.includes(block(page('BAD'))));
});

test('notes and code without a line are passed on', async () => {
  const noted = { ...report(), notes: ['Nothing happens when “Buy” is clicked, because the page has no code for that.'] };
  const passed = await ask(script([text(block(page('GOOD')))]), { test: async () => noted });
  assert.deepEqual([passed.check.state, passed.check.notes], ['passed', noted.notes]);
  const engine = script([text(block(page('BAD')))], [text(block(page('GOOD')))]);
  await ask(engine, { test: tester({ BAD: report({ kind: 'error', text: 'The code in onclick cannot be read', code: "say('it's')", hint: 'H' }) }) });
  assert.match(engine.requests[1].messages[1].text, /1\. The code in onclick cannot be read: `say\('it's'\)`\. H/);
  assert.doesNotMatch(engine.requests[1].messages[1].text, /may be a mistake/);

  const both = script([text(block(page('BAD')))], [text(block(page('GOOD')))]);
  await ask(both, { test: tester({ BAD: { ...report('TypeError: a'), notes: ['“Reset” stayed disabled.'] } }) });
  assert.match(both.requests[1].messages[1].text, /\n\nThis may be a mistake as well: “Reset” stayed disabled\.\n\n/);
});

test('a page that runs but has dead buttons is better than one that does not run', async () => {
  const idle = { kind: 'idle', text: 'Nothing happens when “Add” is clicked' };
  const engine = script([text(block(page('BAD')))], [text(block(page('DEAD')))], [text(block(page('BAD again')))]);
  const reply = await ask(engine, { test: tester({ BAD: report('TypeError: a'), DEAD: report(idle) }) });
  assert.ok(textOf(reply).includes('DEAD'));
  assert.deepEqual([reply.check.state, reply.check.problems, reply.check.fixed.length], ['failed', [idle], 1]);
});

test('fixing one mistake can uncover the next', async () => {
  const engine = script([text(block(page('ONE')))], [text(block(page('TWO')))], [text(block(page('GOOD')))]);
  const reply = await ask(engine, { test: tester({ ONE: report('SyntaxError: Unexpected token'), TWO: report('ReferenceError: y', 'TypeError: z') }) });
  assert.equal(reply.check.state, 'fixed');
  assert.ok(textOf(reply).includes('GOOD'));
});

test('the best version is kept when a page cannot be fixed', async () => {
  const engine = script([text(block(page('ONE')))], [text(block(page('WORSE')))], [text(block(page('ALSO')))], [text(block(page('ALSO')))]);
  const reply = await ask(engine, { test: tester({ ONE: report('TypeError: a'), WORSE: report('TypeError: a', 'TypeError: b'), ALSO: report('TypeError: a') }) });
  assert.equal(reply.check.state, 'failed');
  assert.ok(textOf(reply).includes('ONE'));
  assert.deepEqual(reply.check.problems.map((problem) => problem.text), ['TypeError: a']);
  assert.deepEqual(reply.check.fixed, []);
  assert.deepEqual([reply.check.round, reply.check.progress], [undefined, undefined]);
  assert.match(engine.requests[2].messages[1].text, /tried to fix this before.*\n\nIt did not help.*TypeError: a; TypeError: b/);
});

const change = (old, now) => `The cause is this line.\n\nOLD:\n\`\`\`js\n${old}\n\`\`\`\nNEW:\n\`\`\`js\n${now}\n\`\`\``;

test('changed lines are put into the page', async () => {
  const engine = script([text(`Before\n${block(page('one\n  BAD\nthree'))}\nAfter`)], [text(change('BAD', 'GOOD'))]);
  const reply = await ask(engine, { test: tester({ BAD: report('TypeError: a') }) });
  assert.equal(reply.check.state, 'fixed');
  assert.equal(textOf(reply), `Before\n${block(page('one\n  GOOD\nthree'))}\nAfter`);
});

test('a function is put in its place, and one that breaks the script is not tried out', async () => {
  const before = page('<script>\nfunction start() {\n  BAD();\n}\nstart();\n</script>');
  const engine = script([text(block(before))], [text(change('  BAD();\n}', '  GOOD();\n}\n}'))], [text('It is the call.\n\n```javascript\nfunction start() {\n  GOOD();\n}\n```')]);
  const seen = [];
  const reply = await ask(engine, { test: async (html) => { seen.push(html); return tester({ BAD: report('TypeError: a') })(html); } });
  assert.equal(reply.check.state, 'fixed');
  assert.equal(textOf(reply), block(before.replace('BAD', 'GOOD')));
  assert.equal(seen.length, 2);
  assert.match(engine.requests[2].messages[1].text, /“The cause is this line\.”\n\nThe new lines did not fit in, .+ \(Unexpected token at `}`\)\./);
});

test('every attempt at a repair is a different one, and the last one is for the whole page', async () => {
  const copy = text(block(page('BAD\nother')));
  const engine = script([copy], [copy], [text(change('BED', 'GOOD'))], [text(change('other', 'BAD too'))]);
  const states = [];
  const onChange = () => {};
  const reply = await ask(engine, { onChange, test: async (html) => { states.push(html); return report('TypeError: a'); } });
  assert.equal(reply.check.state, 'failed');
  const [, first, second, third] = engine.requests.map(({ messages }) => messages[1].text);
  assert.match(first, /write only the lines that change/);
  assert.doesNotMatch(first, /before/);
  assert.match(second, /It did not change anything[\s\S]+write every function that has to change as a whole/);
  assert.match(third, /could not be replaced.*\n\n```\nBED\n```/);
  assert.match(third, /write the complete corrected page/);
  assert.equal(states.length, 2, 'a copy is not tested again');
});

test('a button that did nothing is not repaired by hiding it', async () => {
  const dead = { ...report({ kind: 'idle', text: 'Nothing happens when “Next” is clicked' }), idle: ['#next', 'Next'], unused: [] };
  const hidden = { ...report(), idle: [], unused: [{ name: '#menu', label: 'Menu' }, { name: '#next', label: 'Next', line: 3, code: '<button>' }] };
  const engine = script([text(block(page('DEAD')))], [text(block(page('HIDDEN')))], [text(block(page('GOOD')))]);
  const reply = await ask(engine, { test: tester({ DEAD: dead, HIDDEN: hidden }) });
  assert.equal(reply.check.state, 'fixed');
  assert.ok(textOf(reply).includes('GOOD'));
  assert.match(engine.requests[2].messages[1].text, /1\. “Next” was there before the repair, and can never be used now, at line 3: `<button>`\. /);
  const only = await ask(script([text(block(page('HIDDEN')))]), { test: tester({ HIDDEN: hidden }) });
  assert.equal(only.check.state, 'passed', 'nothing is known against a button that was never seen');
});

test('shortened, cut off or missing repairs are refused', async () => {
  const bad = { test: tester({ BAD: report('TypeError: a') }) };
  const shortened = text(block(page('<script>\nfixed();\n// ... rest of the code stays the same\n</script>')));
  const engine = script([text(block(page('BAD')))], [shortened], [text(block(page('NEW')).slice(0, -20)), end('length')], [text('I cannot do that.')]);
  const reply = await ask(engine, bad);
  assert.equal(reply.check.state, 'failed');
  assert.ok(textOf(reply).includes('BAD'));
  assert.equal(bad.test.seen.length, 1);
  const tiny = text(block('<!doctype html><p>tiny'));
  const refused = await ask(script([text(block(page('BAD')))], [tiny], [tiny], [tiny]), bad);
  assert.equal(refused.check.state, 'failed');
});

test('a page in separate files gets its corrected version added below', async () => {
  const files = `${block(page('<script src="a.js"></script>'))}\n\n\`\`\`js\nBAD\n\`\`\``;
  const reply = await ask(script([text(files)], [text(block(page('GOOD')))]), { test: tester({ BAD: report('TypeError: a') }) });
  assert.equal(reply.check.state, 'fixed');
  assert.ok(textOf(reply).startsWith(files));
  assert.ok(textOf(reply).endsWith(`in one file:**\n\n${block(page('GOOD'))}`));
});

test('the spare model can go on with a page', async () => {
  const local = script([text(block(page('GOOD')))]);
  const spare = async () => ({ engine: local, model: { ...model, name: 'small' }, think: false, context: 8192 });
  const reply = await ask(script([text(block(page('BAD')))], new EngineError('limit', 'Used up')), { test: tester({ BAD: report('oops') }), spare });
  assert.equal(reply.check.state, 'fixed');
  assert.deepEqual([reply.model, reply.instead.model, reply.instead.task], [model.name, 'small', 'repair']);
  assert.equal(local.requests.length, 1);
});

test('a repair that is stopped or fails does not spoil the answer', async () => {
  const controller = new AbortController();
  const stopping = script([text(block(page('BAD')))], () => { controller.abort(); return [text('x')]; });
  let reply = await ask(stopping, { signal: controller.signal, test: tester({ BAD: report('TypeError: a') }) });
  assert.deepEqual([reply.status, reply.check.state, reply.check.repairStopped], ['done', 'failed', true]);
  assert.ok(textOf(reply).includes('BAD'));
  reply = await ask(script([text(block(page('BAD')))], new EngineError('limit', 'Used up')), { test: tester({ BAD: report('TypeError: a') }) });
  assert.deepEqual([reply.status, reply.check.state, reply.check.repairError], ['done', 'failed', 'Used up']);
});

test('a repair that goes on and on is cut short, and what is complete by then still counts', async () => {
  let written = 0;
  const endless = function* (start) {
    yield text(start);
    for (; written < 100000; written++) yield text(`Or line ${written} may be the one. `);
  };
  const answers = [[text(block(page('BAD')))], endless(`${change('BAD', 'GOOD')}\n\n`)];
  const engine = { async *chat() { yield* answers.shift(); } };
  const reply = await ask(engine, { test: tester({ BAD: report('TypeError: a') }) });
  assert.deepEqual([reply.check.state, answers.length], ['fixed', 0]);
  assert.ok(written < 300, `${written} sentences`);

  // Changed lines and functions never take as much as the page itself, but a whole page has to fit.
  const long = page(`BAD\n${'<p>One of many lines.</p>\n'.repeat(600)}`);
  const lengths = [];
  const lost = {
    async *chat() {
      if (lengths.push(0) === 1) return yield text(block(long));
      for (let n = 0; n < 5000; n++) {
        const piece = `Or line ${n} may be the one. `;
        lengths[lengths.length - 1] += piece.length;
        yield text(piece);
      }
    },
  };
  assert.equal((await ask(lost, { test: tester({ BAD: report('TypeError: a') }) })).check.state, 'failed');
  const [, lines, functions, whole] = lengths.map((length) => length / long.length);
  assert.ok(lines < 1 && functions < 1 && whole > 1.5 && whole < 2, String(lengths));
});

test('a big page is repaired without writing all of it, and one that is too big is reported', async () => {
  const words = (number) => Array.from({ length: number }, (none, index) => `<p>word ${index}</p>`).join('\n');
  const engine = script([text(block(page(`BAD\n${words(1200)}`)))], [text('Hm.')], [text('Hm.')], [text(change('BAD', 'GOOD'))]);
  const reply = await ask(engine, { test: tester({ BAD: report('TypeError: a') }) });
  assert.equal(reply.check.state, 'fixed');
  assert.match(engine.requests[3].messages[1].text, /Do not write the whole page/, 'there is no room for it');

  const most = script([text(block(page(`BAD\n${words(4000)}`)))]);
  const left = await ask(most, { test: tester({ BAD: report('TypeError: a') }) });
  assert.deepEqual([left.check.state, left.check.tooBig, most.requests.length], ['failed', true, 1]);
});

test('when a page is to be fixed, the answer is a better version that has been tried out', async () => {
  const problem = { kind: 'error', text: 'TypeError: a', line: 9, code: 'BAD' };
  const history = (problems = [problem]) => [
    { role: 'user', text: 'Make a clock' }, { role: 'assistant', parts: [text(block(page('BAD')))] },
    { role: 'user', text: 'The page has a problem: TypeError: a', fix: { html: page('BAD'), problems } },
  ];
  const fix = async (engine, { problems, ...options }) => {
    const reply = newReply(model);
    await answer({ engine, model, think: false, history: history(problems), instructions: '', context: 16384, reply, ...options });
    return reply;
  };
  const engine = script([text(change('BAD', 'GOOD'))]);
  const fixed = await fix(engine, { test: tester({ BAD: report(problem) }) });
  assert.deepEqual([fixed.status, fixed.check.state, fixed.check.unseen], ['done', 'fixed', undefined]);
  assert.equal(textOf(fixed), `The cause is this line.\n\n${block(page('GOOD'))}`);
  assert.match(engine.requests[0].messages[1].text, /“Make a clock”[\s\S]+1\. TypeError: a, at line 9: `BAD`/);

  // A remark becomes a problem when someone wants it gone.
  const remark = '“Reset” stayed disabled.';
  const noted = { ...report(), notes: ['Something else.', remark] };
  const minded = script([text(change('BAD', 'SAME'))], [text(change('BAD', 'GOOD'))]);
  const rid = await fix(minded, { problems: [{ text: remark }], test: tester({ BAD: noted, SAME: noted, GOOD: { ...report(), notes: ['Something else.'] } }) });
  assert.deepEqual([rid.check.state, rid.check.fixed.map((one) => one.text), rid.check.notes, minded.requests.length], ['fixed', [remark], ['Something else.'], 2]);

  // What someone ran into may never happen in the test. Then nobody knows whether it is gone.
  const unseen = await fix(script([text(change('BAD', 'GOOD'))]), { test: tester({}) });
  assert.deepEqual([unseen.check.state, unseen.check.unseen, unseen.check.fixed], ['passed', true, []]);
  assert.ok(textOf(unseen).includes('GOOD'));
  const worse = await fix(script(...Array.from({ length: 3 }, () => [text(change('BAD', 'WORSE'))])), { test: tester({ WORSE: report('SyntaxError: b') }) });
  assert.deepEqual([worse.check.state, worse.note, worse.parts, worse.check.problems], ['failed', 'unfixed', [], [problem]]);

  const failed = await fix(script(new EngineError('unreachable', 'Gone')), { test: tester({ BAD: report(problem) }) });
  assert.deepEqual([failed.status, failed.error.message, failed.check, failed.parts], ['error', 'Gone', null, []]);
  const controller = new AbortController();
  const stopped = await fix(script(() => { controller.abort(); return [text('x')]; }), { signal: controller.signal, test: tester({ BAD: report(problem) }) });
  assert.deepEqual([stopped.status, stopped.error, stopped.check], ['stopped', null, null]);
  const plain = script([text('Hm.')]);
  assert.equal(textOf(await fix(plain, {})), 'Hm.', 'without the test it is a question like any other');
  assert.equal(plain.requests[0].messages.length, 4);
});

test('a page written without a code fence is still tested', async () => {
  const check = tester({});
  const reply = await ask(script([text(`${page('GOOD')}`)]), { test: check });
  assert.equal(reply.check.state, 'passed');
  assert.equal(textOf(reply), block(page('GOOD')));
});

// ------------------------------------------------------------ context

const user = (value) => ({ role: 'user', text: value });
const assistant = (value) => ({ role: 'assistant', text: value });
const long = (word, times) => `${word} `.repeat(times);

test('a short chat is sent whole', () => {
  const history = [user('a'), assistant('b'), user('c')];
  const fit = fitMessages({ system: 'S', history, context: 8192 });
  assert.deepEqual(fit.messages, [{ role: 'system', text: 'S' }, ...history]);
  assert.equal(fit.dropped, 0);
  assert.ok(fit.room > 7000 && fit.room < 8192);
});

test('the oldest messages go first and a chat still begins with the user', () => {
  const history = [user(long('one', 1200)), assistant(long('two', 1200)), user(long('three', 1200)), assistant(long('four', 1200)), user('last')];
  const all = fitMessages({ system: 'S', history, context: 32768 });
  const each = (32768 - all.room) / 4;
  // Room for three and a half of the long messages, so the third one, an answer, has to go as well.
  const fit = fitMessages({ system: 'S', history, context: Math.round((each * 3.5) / 0.6) });
  assert.equal(all.dropped, 0);
  assert.equal(fit.dropped, 2);
  assert.deepEqual(fit.messages.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  // Room for one and a half: only an answer would fit, and a chat cannot begin with that.
  const least = fitMessages({ system: 'S', history, context: Math.round((each * 1.5) / 0.6) });
  assert.deepEqual([least.dropped, least.messages.map((m) => m.role)], [4, ['system', 'user']]);
});

test('old versions of a page make way before whole messages do', () => {
  const big = (name) => assistant(block(`<!doctype html><p>${name}${long('text', 1200)}`));
  const history = [user('v1'), big('FIRST'), user('v2'), big('SECOND'), user('v3'), big('THIRD'), user('go on')];
  const fit = fitMessages({ system: 'S', history, context: 5000 });
  const sent = fit.messages.map((m) => m.text).join('\n');
  assert.equal(fit.dropped, 0);
  assert.ok(sent.includes('THIRD') && !sent.includes('SECOND') && !sent.includes('FIRST'));
  assert.equal(history[1].text.includes('FIRST'), true, 'the chat itself is not changed');
});

test('a message that cannot fit is refused with advice', () => {
  assert.equal(fitMessages({ system: 'S', history: [user('Hi')], context: 8192, extra: 300 }).room, fitMessages({ system: 'S', history: [user('Hi')], context: 8192 }).room - 300);
  assert.throws(() => fitMessages({ system: 'S', history: [user(long('word', 9000))], context: 8192 }), (error) => error.kind === 'too-long' && /Shorten it by about \d+%/.test(error.message));
});

test('the system prompt mentions only what is there', () => {
  const now = new Date(2026, 11, 22);
  assert.match(systemPrompt({ tools: true, now }), /Tuesday,? 22 December 2026/);
  assert.match(systemPrompt({ tools: true, now }), /run_javascript/);
  assert.doesNotMatch(systemPrompt({ tools: false, now }), /run_javascript|also asks/);
  assert.match(systemPrompt({ tools: false, instructions: ' Be brief ', now }), /also asks:\nBe brief$/);
  assert.match(systemPrompt({ tools: true, now }), /\n\nWhen asked for a web page, app or game, write it right away/);
  assert.match(systemPrompt({ tools: false, now }), /\n\nOnly when asked for a web page/);
});

// ------------------------------------------------------------ code

test('code is found in whatever form a model sends it', () => {
  assert.equal(codeFrom({ code: ' 1+1 ' }), '1+1');
  assert.equal(codeFrom('{"code":"1+1"}'), '1+1');
  assert.equal(codeFrom({ javascript: '2' }), '2');
  assert.equal(codeFrom('console.log(1)'), 'console.log(1)');
  assert.equal(codeFrom({ code: '```js\nlet a;\n```' }), 'let a;');
  for (const nothing of [{}, null, undefined, '', '{"code": "unfin', { code: 5 }]) assert.equal(codeFrom(nothing), '', JSON.stringify(nothing));
});

test('the last expression becomes the result', async () => {
  const AsyncFunction = (async () => {}).constructor;
  const value = (code) => new AsyncFunction(prepareCode(acorn, code).runnable)();
  assert.equal(await value('const a = 2; a * 21'), 42);
  assert.equal(await value('const a = await Promise.resolve(3)\na // done'), 3);
  assert.deepEqual(await value('({ a: 1 })'), { a: 1 });
  assert.equal(await value('if (true) { 5 }'), undefined);
  assert.equal(await value('return 7'), 7);
  assert.equal(await value('"use strict"'), undefined);
  assert.equal(await value('"just text"'), 'just text');
  assert.equal(await value('1, 2;'), 2);
  assert.equal(await value(''), undefined);
  assert.throws(() => prepareCode(acorn, 'let a = 1;\nlet b = ;'), /SyntaxError: Unexpected token, on line 2: let b = ;/);
  assert.throws(() => prepareCode(acorn, 'import x from "x"'), /cannot be imported/);
});

test('code that only prints a finished answer is told apart from real work', () => {
  const computed = (code) => prepareCode(acorn, code).computed;
  for (const code of [
    'console.log("Canberra")',
    'const answer = "Canberra";\nconsole.log("The answer is " + answer);',
    'console.log(`It is ${42}`)',
    'function f() { return 42 } console.log(f())',
    'console.log(JSON.stringify({ a: [1, 2] }), String(5), (-3).toString())',
    '"4711"',
  ]) assert.equal(computed(code), false, code);
  for (const code of [
    '86.4 * 1.12 / 3',
    'const a = 2, b = 3; console.log(a + b)',
    'console.log("strawberry".split("r").length - 1)',
    'console.log("strawberry".length)',
    'console.log(new Date(1969, 6, 20).getDay())',
    'console.log(parseInt("1101", 2))',
    'let n = 0; for (const c of "abc") n += 1; console.log(n)',
    'console.log("Sum: " + (1 + 2))',
    'console.log([3, 1, 2].sort())',
    'console.log(Math.max(3, 7))',
  ]) assert.equal(computed(code), true, code);
});

test('an answer that says something else than the code is found', () => {
  for (const [output, text, question = 'How much is it?'] of [
    ['32.256', 'That is £28.80 each.'],
    ['859', 'The number is 3543.'],
    ['442450701', 'The answer is 442,252,701.'],
    ['5400', 'It takes about 5 hours.'],
    ['95.2', 'About 100.'],
    ['[120,345]', 'They are 121 and 346.'],
    ['0.125', 'The chance is 1/6.'],
    ['Sunday', 'It was a **Wednesday**.'],
    ['0\n(In getDay(), 0 is Sunday.)', '20 July 1969 was a Wednesday.', 'What day was 20 July 1969?'],
    ['Sun Jul 20 1969', 'No, it was a Saturday, not a Monday.', 'Was 20 July 1969 a Monday?'],
  ]) assert.equal(contradicts([output], text, question), true, `${output} | ${text}`);
  for (const [output, text, question = 'How much is it?'] of [
    ['32.256000000000004', 'That is £32.26 each.'],
    ['32.256', 'Rund 32,26 € pro Person.'],
    ['32.3', 'That is 32.26.'],
    ['1234567', 'It comes to 1,234,567.'],
    ['1234567', 'About 1.2 million.'],
    ['1234567.891', 'Genau 1 234 567,89.'],
    ['0.175', 'That is 17.5%.'],
    ['99.96', 'Roughly 100.0 km'],
    ['99.96', '100'],
    ['5002', 'About 5,000.'],
    ['442450701', '48213 × 9177 = 442,450,701'],
    ['Total: 45\nSteps: 12', 'The total is 45.'],
    ['120 345', 'They are 120 and 345.'],
    ['[120,345]', 'They are 120 and 345.'],
    ['0.16666666666666666', 'The chance is 1/6.'],
    ['0.1667', 'The chance is $\\frac{1}{6}$.'],
    ['6', 'There are six of them, or 2 for each of the 3.'],
    ['Sunday', 'It was a Sunday, 14 days before the 3rd.'],
    ['Sunday', 'Es war ein Sonntag.'],
    ['Friday', 'If today is Wednesday, it is Friday in 100 days.', 'Today is Wednesday. What day is it in 100 days?'],
    ['Friday', 'Yes, that is a Friday, and the day before is a Thursday.', 'Is 5 June 2026 a Friday?'],
    ['Friday', 'Yes. It comes after Thursday.', 'Is 5 June 2026 a Friday, the day after Thursday?'],
    ['Sat Jun 22 2024', 'It is 22 June 2024. The office is open from Monday to Friday.'],
    ['Monday\nFriday', 'The third one is a Wednesday.'],
    ['7919 is prime', 'Yes, it is.'],
    ['12', 'That makes twelve.'],
    ['3486784401 2147483648', '3^20 is larger than 2^31.', 'Which is larger, 3^20 or 2^31?'],
    ['3486784401', '1. Both were worked out.\n2. The first one is larger.'],
    ['true', 'Here it is:\n```js\nconst sizes = [120, 345];\n```\nIt works.', 'Write a list of sizes'],
    ['442450701', 'The result:\n```\n442450701\n```\nThat has 9 digits, or about 28 bits.'],
  ]) assert.equal(contradicts([output], text, question), false, `${output} | ${text}`);
  assert.equal(contradicts([], 'It is 4711.', 'What is it?'), false, 'nothing was run');
  assert.equal(contradicts(['17', '4711'], 'It is 17.', 'What is it?'), false, 'one of several runs');
});

test('printed numbers for days and months are explained, because they count from 0', () => {
  const explain = (code, output) => prepareCode(acorn, code).explain(output);
  for (const [code, output, note] of [
    ['console.log(new Date("1969-07-20").getDay());', '0', '(In getDay(), 0 is Sunday.)'],
    ['new Date(1969, 6, 20).getUTCDay()', '0', '(In getDay(), 0 is Sunday.)'],
    ['const day = new Date("1969-07-21").getDay(); console.log("Day of the week:", day)', 'Day of the week: 1', '(In getDay(), 1 is Monday.)'],
    ['console.log(`Day ${d.getDay()} of ${days}`)', 'Day 6 of 31', '(In getDay(), 6 is Saturday.)'],
    ['console.log("Day: " + d.getDay())', 'Day: 3', '(In getDay(), 3 is Wednesday.)'],
    ['console.log([a.getDay(), b.getDay()])', '[1, 5]', '(In getDay(), 1 is Monday, 5 is Friday.)'],
    ['console.log({ month: d.getMonth(), year: d.getFullYear() })', '{ month: 6, year: 1969 }', '(In getMonth(), 6 is July.)'],
  ]) assert.equal(explain(code, output), note, code);
  for (const [code, output] of [
    ['console.log(names[new Date("1969-07-20").getDay()])', 'Sunday'],
    ['console.log(d.getMonth() + 1)', '7'],
    ['const month = d.getMonth(); console.log(month + 1)', '7'],
    ['let n = 0; for (const d of dates) if (d.getDay() === 5) n++; console.log(n)', '3'],
    ['console.log(new Date("1969-07-20").getDate())', '20'],
    ['console.log(d.getDay(), d.toISOString())', 'NaN'],
    ['', ''],
  ]) assert.equal(explain(code, output), '', code);
});

test('code that printed nothing of use proves nothing', () => {
  for (const output of ['', '\n', 'NaN', 'undefined\nNaN', 'null', '[object Object]', '-Infinity']) assert.equal(provesSomething(output), false, output);
  for (const output of ['0', 'false', 'Sunday', 'Total: NaN of 3', '[ 1, 2 ]']) assert.equal(provesSomething(output), true, output);
});

test('an answer that differs from the code is written again, and the new one has to agree', async () => {
  const sum = (...answers) => {
    const engine = script([call('6 * 7')], ...answers.map((said) => (typeof said === 'string' ? [text(said)] : said)));
    return { engine, reply: ask(engine, { question: 'How much is it?', run: async () => ({ ok: true, output: '42', ms: 1, computed: true }) }) };
  };
  const state = async ({ reply }) => { const { status, mismatch, corrected, activity, parts } = await reply; return [status, mismatch, corrected, activity, kinds({ parts }), parts.at(-1).text]; };

  const right = sum('It is 42.');
  assert.deepEqual(await state(right), ['done', false, false, '', 'code,text', 'It is 42.']);
  assert.equal(right.engine.requests.length, 2, 'nothing to correct');

  const slip = sum('It is 45.', 'Sorry, it is **42**.');
  assert.deepEqual(await state(slip), ['done', false, true, '', 'code,text', 'Sorry, it is **42**.']);
  const { messages, tools, limit } = slip.engine.requests[2];
  assert.deepEqual(messages.map(({ role }) => role), ['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
  assert.equal(messages[4].text, 'It is 45.');
  assert.match(messages[5].text, /not give the same result as the code.*write the whole answer again/);
  assert.equal(tools.length, 0);
  assert.ok(limit > 10000);

  for (const [what, second] of [
    ['the same again', 'It is 45.'], ['another wrong one', 'It is 47.'], ['no result at all', 'Sorry about that. It is right now.'], ['nothing', ''],
    ['cut off', [text('Sorry, it is 42, because'), end('length')]], ['without end', [text('It is 42 over and over. '.repeat(500))]], ['a failure', new EngineError('unreachable', 'Gone.')],
  ]) assert.deepEqual(await state(sum('It is 45.', second)), ['done', true, false, '', 'code,text', 'It is 45.'], what);

  const failed = await ask(script([call('6 * 7')], [text('It is 45.')]), { run: async () => ({ ok: false, output: '42', ms: 1, computed: true }) });
  assert.equal(failed.mismatch, false, 'code that failed is not compared');
});

test('a page is not written again because of a number in it', async () => {
  const engine = script([call('primes.length')], [text(`Primes up to 97:\n\n${block(page('97'))}`)]);
  const reply = await ask(engine, { run: async () => ({ ok: true, output: '25', ms: 1, computed: true }), test: async () => report() });
  assert.deepEqual([reply.status, reply.mismatch, reply.corrected, engine.requests.length], ['done', false, false, 2]);
});

test('a correction can be stopped, and is left out when there is no room or the answer is not complete', async () => {
  const run = async () => ({ ok: true, output: '42', ms: 1, computed: true });
  const stop = new AbortController();
  const stopped = await ask(script([call('6 * 7')], [text('It is 45.')], () => { stop.abort(); return [text('It is 42.')]; }), { run, signal: stop.signal });
  assert.deepEqual([stopped.status, stopped.mismatch, textOf(stopped)], ['done', true, 'It is 45.']);
  const cut = await ask(script([call('6 * 7')], [text('It is 45, and'), end('length')]), { run });
  assert.deepEqual([cut.note, cut.mismatch, textOf(cut)], ['cut', true, 'It is 45, and']);
  const full = await ask(script([call('6 * 7')], [text('It is 45.')]), { run, context: 1000 });
  assert.deepEqual([full.status, full.mismatch], ['done', true]);
});

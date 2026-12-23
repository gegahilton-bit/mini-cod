import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as acorn from '../app/vendor/acorn.js';
import { answer, newReply, systemPrompt, textOf } from '../app/js/assistant.js';
import { provesSomething, withoutRounding } from '../app/js/code-check.js';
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

test('a version that could not be tested does not take the place of one that was', async () => {
  const engine = script([text(block(page('BAD')))], [text(block(page('SILENT')))], [text(block(page('GOOD')))]);
  const reply = await ask(engine, { test: tester({ BAD: report('TypeError: a'), SILENT: { ...report(), unsure: true } }) });
  assert.match(engine.requests[2].messages[1].text, /BAD[\s\S]+It did not help\. With the changes, this went wrong: the page did not answer any more\./);
  assert.equal(reply.check.state, 'fixed');
  assert.ok(textOf(reply).includes('GOOD'));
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
  assert.equal(await value('const a = 1, b = 2;\nfor (const c of [3, 4]) a += b * c;\nif (a) { const d = a; d++; a = d; }\na'), 16, 'const can be changed');
  assert.equal(await value('const say = "const a = 1"; say'), 'const a = 1');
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

test('a number with a tiny rounding error is printed as it is, and explained', () => {
  const explain = (output) => prepareCode(acorn, 'a * b').explain(output);
  const why = 'apart from the tiny rounding errors that computers make.)';
  for (const [output, note] of [
    ['0.30000000000000004', `(0.30000000000000004 is 0.3, ${why}`],
    ['Each: 32.256000000000004, all: 96.76800000000001', `(32.256000000000004 is 32.256, 96.76800000000001 is 96.768, ${why}`],
    ['0.7999999999999998', `(0.7999999999999998 is 0.8, ${why}`],
    ['99.99999999999986', `(99.99999999999986 is 100, ${why}`],
    ['11.142857142857142', ''], ['17.166666666666668', ''], ['1628.8946267774416', ''], ['0.125', ''], ['1.0000000001', ''], ['3.141592653589793', ''],
  ]) assert.equal(explain(output), note, output);
  const noted = `0.30000000000000004\n${explain('0.30000000000000004')}`;
  assert.equal(withoutRounding(noted), '0.30000000000000004');
  assert.equal(withoutRounding(`${noted}\n7\n${noted}`), '0.30000000000000004\n7\n0.30000000000000004', 'of several programs');
});

test('code that printed nothing of use proves nothing', () => {
  for (const output of ['', '\n', 'NaN', 'undefined\nNaN', 'null', '[object Object]', '-Infinity', 'Invalid Date']) assert.equal(provesSomething(output), false, output);
  for (const output of ['0', 'false', 'Sunday', 'Total: NaN of 3', '[ 1, 2 ]']) assert.equal(provesSomething(output), true, output);
});

/** Runs code as the sandbox does. Code without a calculation proves nothing. */
const calculate = async (code) => {
  try {
    return { ok: true, output: String(eval(code)), ms: 1, computed: /\*/.test(code) };
  } catch (error) {
    return { ok: false, output: String(error), ms: 1 };
  }
};
const program = (code) => [text(`${'```'}javascript\n${code}\n${'```'}`)];

test('an answer that differs from the code is checked with another program', async () => {
  const sum = (...answers) => {
    const engine = script([call('6 * 7')], ...answers.map((said) => (typeof said === 'string' ? [text(said)] : said)));
    return ask(engine, { question: 'How much is 6 times 7?', run: calculate }).then((reply) => ({ ...reply, requests: engine.requests }));
  };
  const state = ({ requests, status, mismatch, again, activity, parts }) => [requests.length, status, mismatch, again, activity, kinds({ parts }), parts.at(-1).text];

  const slip = await sum('It is 45.', program('7 * 6'), '**42**');
  assert.deepEqual(state(slip), [4, 'done', false, 'corrected', '', 'code,code,text', '**42**']);
  assert.equal(slip.was, 'It is 45.', 'so that nobody has to wonder what was changed');
  const [, , wish, correction] = slip.requests;
  assert.match(wish.messages[0].text, /^You write short JavaScript programs .* write only: no result$/);
  assert.deepEqual(wish.messages.slice(1).map(({ role, text }) => [role, text]), [['user', 'How much is 6 times 7?']], 'it is not shown what was there before');
  assert.deepEqual([wish.think, wish.tools], [false, []]);
  assert.deepEqual(correction.messages.map(({ role }) => role), ['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
  assert.equal(correction.messages[4].text, 'It is 45.');
  assert.match(correction.messages[5].text, /This code gives the right one:\n```javascript\n7 \* 6\n```\nIt prints:\n42\n\nWrite the whole answer again/);

  // The answer was right, but the code had only worked out a part of it.
  assert.deepEqual(state(await sum('Twice, so it is 84.', program('6 * 7 * 2'))), [3, 'done', false, 'confirmed', '', 'code,code,text', 'Twice, so it is 84.']);
  assert.deepEqual(state(await sum('It is 45.', program('6 * 7'), '**42**')).slice(3), ['corrected', '', 'code,text', '**42**'], 'the same code is not shown twice');

  for (const [what, ...second] of [
    ['the same again', 'It is 45.'], ['another wrong one', 'It is 47.'], ['no result at all', 'Sorry about that. It is right now.'], ['nothing', '', ''],
    ['the right number, but not as the result', 'The code gives 42, so it is **45**.'], ['both', 'It was 45, but it is 42.'],
    ['cut off', [text('Sorry, it is 42, because'), end('length')]], ['without end', [text('It is 42 over and over. '.repeat(500))]], ['a failure', new EngineError('unreachable', 'Gone.')],
  ]) assert.deepEqual(state(await sum('It is 45.', program('6 * 7'), ...second)).slice(1), ['done', true, '', '', 'code,text', 'It is 45.'], what);

  const undecided = await sum('It is 45.', program('6 * 8'), program('6 * 9'), program('6 * 10'));
  assert.deepEqual(state(undecided), [5, 'done', true, 'undecided', '', 'code,code,code,code,text', 'It is 45.']);

  const failed = await ask(script([call('6 * 7')], [text('It is 45.')]), { run: async () => ({ ok: false, output: '42', ms: 1, computed: true }) });
  assert.equal(failed.mismatch, false, 'code that failed is not compared');
  const open = script([call('6 * 7')], [text('It is 45.')]);
  const marked = await ask(open, { question: 'How much is it?', run: calculate });
  assert.deepEqual([open.requests.length, marked.mismatch, marked.again], [2, true, ''], 'a question without numbers says nothing about whether a program fits it');
});

test('code can be wrong too, so its result is checked with another program', async () => {
  const ask6times7 = (code, answers, options = {}) => {
    const engine = script([call(code)], ...answers.map((said) => (typeof said === 'string' ? [text(said)] : said)));
    return ask(engine, { question: options.question ?? 'How much is 6 times 7?', run: calculate, ...options })
      .then(({ mismatch, again, parts }) => [engine.requests.length, mismatch, again, kinds({ parts }), parts.at(-1).text]);
  };
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.', program('7 * 6')]), [3, false, 'confirmed', 'code,code,text', 'It is 42.']);
  assert.deepEqual(await ask6times7('6 * 8', ['It is 48.', program('6 * 7'), program('7 * 6'), 'It is 42.']), [5, false, 'doubted', 'code,code,code,text', 'It is 42.'], 'two against one, so it is said');
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.', program('6 * 8'), program('7 * 6'), program('2 * 3 * 7')]), [5, false, 'confirmed', 'code,code,code,code,text', 'It is 42.'], 'the other program can be wrong as well');
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.', program('6 * 8'), program('7 * 6'), program('8 * 6')]), [5, false, 'doubted', 'code,code,code,code,text', 'It is 42.'], 'two against two');
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.', program('6 * 8'), program('6 * 9'), 'no result']), [5, false, 'doubted', 'code,code,code,text', 'It is 42.'], 'nothing is settled');
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.', 'no result']), [3, false, '', 'code,text', 'It is 42.']);
  const drive = { question: 'How many hours is a drive of 215 km at 86 km/h?' };
  assert.deepEqual(await ask6times7('86', ['It is 2.51.', program('215 / 86 * 1'), 'no result'], drive), [4, false, 'undecided', 'code,code,text', 'It is 2.51.'], '2.5 is exact here, not 2.51 rounded');
  const list = 'They are:\n\n- 42\n- 48';
  assert.deepEqual(await ask6times7('[6 * 7, 6 * 8]', [list], { question: 'How much are 6 times 7 and 6 times 8?' }), [2, false, '', 'code,text', list], 'lists hardly ever come out the same');
  // Yes, no and words cannot be confirmed by a number. The app says so, unless the code has printed them itself.
  const isMore = { question: 'Is 6 times 7 more than 40?' };
  assert.deepEqual(await ask6times7('6 * 7 > 40', ['Yes, it is.'], isMore), [2, false, '', 'code,text', 'Yes, it is.']);
  assert.deepEqual(await ask6times7('6 * 7 > 40', ['No, it is less.'], isMore), [2, false, 'undecided', 'code,text', 'No, it is less.']);
  assert.deepEqual(await ask6times7('6 * 7', ['No, 42 is less.'], isMore), [2, false, 'concluded', 'code,text', 'No, 42 is less.'], 'the number is right, but the answer is wrong');
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42, which is less.'], isMore), [2, false, 'concluded', 'code,text', 'It is 42, which is less.']);
  assert.deepEqual(await ask6times7("'abc'.split('').reverse().join('').repeat(1 * 1)", ['cba'], { question: 'Spell "abc" backwards.' }), [2, false, '', 'code,text', 'cba']);
  // A choice is compared as well, as long as it is clear which one it is.
  const which = { question: 'Which is more, 6 times 7 or 5 times 8?' };
  const [six, five, sixToo, fiveToo] = ["'6 times 7'.repeat(1 * 1)", "'5 times 8'.repeat(1 * 1)", "'6 times 7' + ''.repeat(1 * 1)", "'5 times 8' + ''.repeat(1 * 1)"];
  const [right, wrong] = ['**6 times 7** is more.', '**5 times 8** is more.'];
  assert.deepEqual(await ask6times7(six, [right, program(sixToo)], which), [3, false, 'confirmed', 'code,code,text', right]);
  assert.deepEqual(await ask6times7(six, [wrong, program(sixToo), right], which), [4, false, 'corrected', 'code,code,text', right]);
  assert.deepEqual(await ask6times7(five, [wrong, program(six), program(sixToo), right], which), [5, false, 'doubted', 'code,code,code,text', right], 'code can choose the wrong one');
  assert.deepEqual(await ask6times7(six, [wrong], { ...which, context: 1000 }), [2, false, 'undecided', 'code,text', wrong], 'no room to look again');
  assert.deepEqual(await ask6times7(six, ['The first one is more.'], which), [2, false, '', 'code,text', 'The first one is more.'], 'not when it is unclear');
  const file = `How much is 6 times 7?\n${'1,2,3\n'.repeat(400)}`;
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.'], { question: file }), [2, false, '', 'code,text', 'It is 42.'], 'not when there is a long file to work on');

  // Where only so many requests a day are free, it takes a reason.
  assert.deepEqual(await ask6times7('6 * 7', ['It is 42.'], { limited: true }), [2, false, '', 'code,text', 'It is 42.']);
  assert.deepEqual(await ask6times7('6 * 7', ['It is 45.', program('7 * 6'), 'It is 42.'], { limited: true }), [4, false, 'corrected', 'code,code,text', 'It is 42.']);
  const local = script([call('6 * 7')], [text('It is 42.')], program('7 * 6'));
  const reply = await ask(script(new EngineError('limit', 'Used up')), {
    question: 'How much is 6 times 7?', run: calculate, limited: true, spare: async () => ({ engine: local, model, think: false, context: 16384 }),
  });
  assert.deepEqual([local.requests.length, reply.again], [3, 'confirmed'], 'the spare model has no limits');
});

test('a result that was worked out without code is checked with a program', async () => {
  const wrong = 'That is 28 × 1.35 = 38.70 pounds.';
  const right = 'That is 28 × 1.35 = 37.80 pounds.';
  let requests;
  const pens = (turns, options = {}) => {
    const engine = script(...turns.map((said) => (typeof said === 'string' ? [text(said)] : said)));
    requests = engine.requests;
    return ask(engine, { question: 'How much are 28 pens at £1.35?', run: calculate, ...options })
      .then(({ status, mismatch, again, parts, note }) => [requests.length, status, mismatch, again + note, kinds({ parts }), parts.at(-1).text]);
  };
  const [good, other, bad, empty, oops] = ['28 * 1.35', '1.35 * 28', '28 * 1.35 * 2', '38.70', 'oops'].map(program);

  assert.deepEqual(await pens([right, good]), [2, 'done', false, 'confirmed', 'code,text', right], 'the answer stays as it is');
  assert.deepEqual(await pens([right, [text('Let me see.\n\n```js\n28 * 1.35\n```\n\nThat is it.')]]), [2, 'done', false, 'confirmed', 'code,text', right], 'words around the code');
  assert.deepEqual(await pens([right, [text('```js\n28 * 1.53\n```\n\nWait, that is wrong:\n\n```js\n28 * 1.35\n```')]]), [2, 'done', false, 'confirmed', 'code,text', right], 'the last of several versions');
  assert.deepEqual(await pens([right, [text('console.log("")\n28 * 1.35')]]), [2, 'done', false, 'confirmed', 'code,text', right], 'code without a frame');
  assert.deepEqual(await pens([right, good], { model: { ...model, tools: false } }), [2, 'done', false, 'confirmed', 'code,text', right], 'a model that cannot call tools');
  assert.deepEqual(await pens([wrong, good, other, right]), [4, 'done', false, 'corrected', 'code,code,text', right]);
  assert.deepEqual(await pens([wrong, good, good, right]), [4, 'done', false, 'corrected', 'code,text', right]);
  assert.deepEqual(await pens([right, bad, good, other]), [4, 'done', false, 'confirmed', 'code,code,code,text', right], 'one program can be wrong');
  assert.deepEqual(await pens([right, bad, good, good]), [4, 'done', false, 'confirmed', 'code,code,text', right]);
  for (const last of [bad, oops, 'no result', new EngineError('unreachable', 'Gone.')]) assert.deepEqual(await pens([right, bad, good, last]), [4, 'done', false, 'doubted', 'code,code,text', right], 'one against one');
  assert.deepEqual(await pens([wrong, good, other, wrong]), [4, 'done', true, 'undecided', 'code,code,text', wrong], 'it is marked');
  assert.deepEqual(await pens([wrong, good, oops, 'I would rather not.']), [4, 'done', false, 'undecided', 'code,text', wrong], 'one program is not enough for that');
  assert.deepEqual(await pens([wrong, good, bad, program('28 * 1.35 * 3')]), [4, 'done', false, 'undecided', 'code,code,code,text', wrong], 'nor are three with different results');
  const more = '28 × 1.35 = 37.80 pounds.\n\nWith the postage, that is 39.90 pounds.';
  assert.deepEqual(await pens([more, good, good, 'no result']), [3, 'done', false, 'undecided', 'code,text', more], 'not another result, but not confirmed');

  const [made, mixed] = ['200 * 1.5', '28 * 1.35 + 500'].map(program);
  for (const [program, why] of [[[text('It is 37.80.')], 'There is no code in that.'], [made, 'It has numbers of its own instead of those in the question.'], [mixed, 'It has numbers of its own instead of those in the question.'],
    [oops, 'It failed: ReferenceError: oops is not defined'], [empty, 'It did not work anything out. It printed: 38.7']]) {
    assert.deepEqual(await pens([right, program, good]), [3, 'done', false, 'confirmed', 'code,text', right]);
    const [question, before, wish] = requests[2].messages.slice(1);
    assert.deepEqual([question.text, before.role, before.text], ['How much are 28 pens at £1.35?', 'assistant', program[0].text]);
    assert.equal(wish.text, `${why}\n\nWrite the whole program again. Begin with the numbers or words of the question as variables, have the code work out the answer from them, and print it.`);
  }
  for (const [what, count, ...turns] of [
    ['nothing to work out', 2, 'no result'], ['no useful code', 3, oops, empty], ['made-up numbers', 3, made, made], ['nothing', 2, ''], ['words', 3, 'It is 37.80.', 'As I said, it is 37.80.'], ['code for nothing', 2, '```js\nconsole.log("no result");\n```'],
    ['code without end', 2, [text('```js\n28 * 1.35;\n'), end('length')]], ['far too much code', 2, `\`\`\`js\n${Array.from({ length: 200 }, (_, i) => `28 * 1.35 + ${i};`).join('\n')}\n\`\`\``],
    ['no connection', 2, new EngineError('unreachable', 'Gone.')], ['a limit', 2, Object.assign(new EngineError('limit', 'Enough.'), { turnedDown: true })],
  ]) assert.deepEqual(await pens([wrong, ...turns]), [count, 'done', false, '', 'text', wrong], what);

  // A right number does not make a yes or no right, so it is not confirmed. A wrong number is noticed.
  const isEnough = { question: 'Is £40 enough for 28 pens at £1.35?' };
  const [yes, no] = ['Yes, 28 × 1.35 = 37.80 pounds.', 'No, 28 × 1.35 = 40.80 pounds.'];
  assert.deepEqual(await pens([yes, good], isEnough), [2, 'done', false, '', 'text', yes]);
  assert.deepEqual(await pens([yes, program('28 * 1.35 <= 40'), program('40 >= 28 * 1.35')], isEnough), [3, 'done', false, '', 'text', yes], 'and no number confirms it');
  assert.deepEqual(await pens([no, good, other, yes], isEnough), [4, 'done', false, 'corrected', 'code,code,text', yes]);

  assert.deepEqual(await pens([wrong], { context: 1000 }), [1, 'done', false, '', 'text', wrong], 'no room');
  assert.deepEqual(await pens([wrong], { run: undefined }), [1, 'done', false, '', 'text', wrong], 'nothing to run code with');
  assert.deepEqual(await pens([wrong], { question: 'How do I work out what a few pens cost?' }), [1, 'done', false, '', 'text', wrong], 'an example that the model made up');
  const chat = [{ role: 'user', text: 'A pen costs £1.35.' }, { role: 'assistant', parts: [{ type: 'text', text: 'Good to know.' }] }, { role: 'user', text: 'How much are 28?' }];
  assert.deepEqual(await pens([right, good], { history: chat }), [2, 'done', false, 'confirmed', 'code,text', right], 'numbers from earlier in the chat');
  assert.deepEqual(requests[1].messages.slice(1).map(({ text }) => text), ['A pen costs £1.35.', 'Good to know.', 'How much are 28?']);
  const long = [{ role: 'user', text: 'Tell me a story. '.repeat(400) }, { role: 'assistant', parts: [{ type: 'text', text: 'Once upon a time.' }] }, { role: 'user', text: 'How much are 28 pens at £1.35?' }];
  assert.deepEqual(await pens([right, good], { history: long }), [2, 'done', false, 'confirmed', 'code,text', right]);
  assert.deepEqual(requests.map(({ messages }) => messages.length), [4, 2], 'a long chat is not read again');
  for (const said of ['That depends on the shop.', '28 pens at £1.35 each. Shall I add the postage?', `It works:\n\n${block(page('6 × 7 = 42'))}`, 'Use this:\n```js\nconst a = 6 * 7;\n```']) {
    assert.deepEqual(await pens([said], { test: async () => report() }), [1, 'done', false, '', 'text', said], said);
  }
});

test('a count, day or number that is just stated is checked as well', async () => {
  const count = (question, turns) => {
    const engine = script(...turns.map((said) => (typeof said === 'string' ? [text(said)] : said)));
    return ask(engine, { question, run: calculate }).then(({ mismatch, again, parts }) => [engine.requests.length, mismatch, again, parts.at(-1).text]);
  };
  const letters = program('"strawberry".split("r").length * 1 - 1');
  const HOW_MANY = "How many r's are in strawberry?";
  assert.deepEqual(await count(HOW_MANY, ['There are 3.', letters]), [2, false, 'confirmed', 'There are 3.']);
  assert.deepEqual(await count(HOW_MANY, ['There are **three** of them.', letters]), [2, false, 'confirmed', 'There are **three** of them.']);
  assert.deepEqual(await count(HOW_MANY, ['There are two.', letters, letters, 'There are 3.']), [4, false, 'corrected', 'There are 3.']);
  assert.deepEqual(await count(HOW_MANY, ['There are 2.', letters, letters, 'There are three.']), [4, false, 'corrected', 'There are three.']);
  assert.deepEqual(await count('How much are 28 pens at £1.35?', ['They cost £37.80.', program('28 * 1.35')]), [2, false, 'confirmed', 'They cost £37.80.']);
  const sunday = program('["Sunday", "Monday"][new Date(1969, 6, 20).getDay() * 1]');
  assert.deepEqual(await count('What day was 20 July 1969?', ['It was a Friday.', sunday, sunday, 'It was a Sunday.']), [4, false, 'corrected', 'It was a Sunday.']);
  assert.deepEqual(await count('Who won the World Cup in 2014?', ['Germany won 1–0.', 'no result']), [2, false, '', 'Germany won 1–0.']);
  const file = `How many lines are there?\n${'1,2,3\n'.repeat(400)}`;
  assert.deepEqual(await count(file, ['There are 398 lines.']), [1, false, '', 'There are 398 lines.'], 'a long file is not read again for this');
});

test('an answer that ignores what its code printed is not called worked out', async () => {
  const digits = (...turns) => {
    const engine = script([call('[..."98765"].length * 0')], [text('It is 35 (9 + 8 + 7 + 6 + 5).')], ...turns);
    return ask(engine, { question: 'What is the sum of the digits of 98765?', run: calculate }).then(({ mismatch, again, parts }) => [engine.requests.length, mismatch, again, parts.at(-1).text]);
  };
  const said = 'It is 35 (9 + 8 + 7 + 6 + 5).';
  assert.deepEqual(await digits(program('[..."98765"].reduce((sum, digit) => sum + digit * 1, 0)')), [3, false, 'confirmed', said]);
  assert.deepEqual(await digits([text('no result')]), [3, false, 'undecided', said], 'the code printed 0');
  assert.deepEqual(await digits(new EngineError('unreachable', 'Gone.')), [3, false, 'undecided', said]);
});

test('a check can be stopped, and is left out when the answer is a page or not complete', async () => {
  const run = async () => ({ ok: true, output: '42', ms: 1, computed: true });
  const stop = new AbortController();
  const question = 'How much is 6 times 7?';
  const stopped = await ask(script([call('6 * 7')], [text('It is 45.')], () => { stop.abort(); return program('6 * 7'); }), { question, run, signal: stop.signal });
  assert.deepEqual([stopped.status, stopped.mismatch, stopped.activity, textOf(stopped)], ['done', true, '', 'It is 45.']);
  const cut = await ask(script([call('6 * 7')], [text('It is 45, and'), end('length')]), { question, run });
  assert.deepEqual([cut.note, cut.mismatch, textOf(cut)], ['cut', true, 'It is 45, and']);
  const full = await ask(script([call('6 * 7')], [text('It is 45.')]), { question, run, context: 1000 });
  assert.deepEqual([full.status, full.mismatch], ['done', true]);
  const engine = script([call('primes.length')], [text(`Primes up to 97:\n\n${block(page('97'))}`)]);
  const made = await ask(engine, { question: 'Show the primes up to 100', run: async () => ({ ok: true, output: '25', ms: 1, computed: true }), test: async () => report() });
  assert.deepEqual([made.status, made.mismatch, made.again, engine.requests.length], ['done', false, '', 2], 'a number in a page is not a result');
});

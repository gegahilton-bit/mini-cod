import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanUrl, createEngine } from '../app/js/engines.js';
import { events, fakeServer, jsonLines, shred } from './fake-server.js';

let server;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const collect = async (stream) => {
  const got = { thinking: '', text: '', calls: [], end: null };
  for await (const part of stream) {
    if (part.type === 'tool') got.calls.push(part);
    else if (part.type === 'end') got.end = part;
    else got[part.type] += part.text;
  }
  return got;
};
const say = [{ role: 'user', text: 'Hi' }];
const model = { id: 'm', family: '', tools: true, thinks: true, sees: true };
const tools = [{ type: 'function', function: { name: 'run_javascript' } }];
const failsWith = (kind, pattern = /./) => (error) => {
  assert.equal(error.kind, kind, `${error.kind}: ${error.message} | ${error.detail}`);
  assert.match(error.message, pattern);
  return true;
};

// ------------------------------------------------------------ Ollama

test('Ollama: models are described, and search-only models left out', async () => {
  server = await fakeServer({
    '/api/tags': {
      models: [
        { name: 'a:latest', size: 5, details: { family: 'qwen35', context_length: 1000 }, capabilities: ['completion', 'tools', 'thinking', 'vision'] },
        { name: 'embed', size: 5, details: {}, capabilities: ['embedding'] },
        { name: 'old', size: 7, details: { family: 'llama' } },
        { name: 'big-cloud', size: 300, remote_host: 'https://ollama.com', details: {}, capabilities: ['completion'] },
      ],
    },
    '/api/show': { capabilities: ['completion', 'tools'], model_info: { 'llama.context_length': 8192 } },
  });
  const models = await createEngine({ kind: 'ollama', url: server.url }).models();
  assert.deepEqual(models.map((m) => [m.id, m.name, m.tools, m.thinks, m.sees, m.context, m.remote]), [
    ['a:latest', 'a', true, true, true, 1000, false],
    ['old', 'old', true, false, false, 8192, false],
    ['big-cloud', 'big-cloud', false, false, false, 0, true],
  ]);
});

test('another program on the port is not mistaken for a model server', async () => {
  for (const reply of [undefined, {}, { models: 'many' }, { models: {} }, '[]', 'null', '"hello"', '<!doctype html><h1>My router</h1>']) {
    server = await fakeServer({ '/api/tags': reply });
    await assert.rejects(createEngine({ kind: 'ollama', url: server.url }).models(), failsWith('failed', /Something other than Ollama answered/));
    await server.close();
  }
  for (const reply of ['null', '{}', '{"data":null}', '"hello"']) {
    server = await fakeServer({ '/models': reply });
    await assert.rejects(createEngine({ kind: 'openai', url: server.url }).models(), failsWith('failed'));
    await server.close();
  }
  server = await fakeServer({ '/api/tags': { models: null }, '/models': { data: [null, {}, { id: 'good' }] } });
  assert.deepEqual(await createEngine({ kind: 'ollama', url: server.url }).models(), []);
  assert.deepEqual((await createEngine({ kind: 'openai', url: server.url }).models()).map(({ id }) => id), ['good']);
});

test('Ollama: thinking, text and a tool call in the last chunk', async () => {
  const stream = jsonLines(
    { message: { role: 'assistant', content: '', thinking: 'Hm' }, done: false },
    { message: { role: 'assistant', content: 'Grüße ' }, done: false },
    { message: { role: 'assistant', content: '🌍' }, done: false },
    { message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { index: 0, name: 'run_javascript', arguments: { code: '1+1' } } }] }, done: true, done_reason: 'stop', eval_count: 9, eval_duration: 2e9 },
  );
  for (const size of [1, 7, 4096]) {
    server = await fakeServer({ '/api/chat': { type: 'application/x-ndjson', chunks: shred(stream, size) } });
    const got = await collect(createEngine({ kind: 'ollama', url: server.url }).chat({ model, messages: say, tools, think: true, context: 4096 }));
    assert.equal(got.thinking, 'Hm');
    assert.equal(got.text, 'Grüße 🌍');
    assert.deepEqual(got.calls, [{ type: 'tool', id: 'c1', name: 'run_javascript', args: { code: '1+1' } }]);
    assert.deepEqual(got.end, { type: 'end', reason: 'stop', tokens: 9, seconds: 2 });
    const { body } = server.requests[0];
    assert.equal(body.think, true);
    assert.deepEqual(body.options, { num_ctx: 4096 });
    assert.equal(body.tools.length, 1);
    await server.close();
  }
});

test('Ollama: requests match what each model can do', async () => {
  server = await fakeServer({ '/api/chat': { chunks: [jsonLines({ message: { content: 'ok' }, done: true, done_reason: 'length' })] } });
  const engine = createEngine({ kind: 'ollama', url: server.url });
  const messages = [
    { role: 'system', text: 'S' },
    { role: 'user', text: 'Look', images: ['data:image/png;base64,QUJD'] },
    { role: 'assistant', text: '', calls: [{ id: 'c', name: 'run_javascript', args: { code: '1' } }] },
    { role: 'tool', text: '1', name: 'run_javascript', callId: 'c' },
  ];
  const got = await collect(engine.chat({ model: { ...model, tools: false, thinks: false }, messages, tools, think: true, context: 8192, limit: 700 }));
  assert.equal(got.end.reason, 'length');
  const plain = server.requests[0].body;
  assert.equal('tools' in plain || 'think' in plain, false);
  assert.deepEqual(plain.options, { num_ctx: 8192, num_predict: 700 });
  assert.deepEqual(plain.messages, [
    { role: 'system', content: 'S' },
    { role: 'user', content: 'Look', images: ['QUJD'] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c', function: { name: 'run_javascript', arguments: { code: '1' } } }] },
    { role: 'tool', content: '1', tool_name: 'run_javascript' },
  ]);
  for (const think of [true, false]) await collect(engine.chat({ model: { ...model, id: 'gpt-oss:20b', family: 'gptoss' }, messages: say, think, context: 1 }));
  assert.deepEqual(server.requests.slice(1).map((r) => r.body.think), ['medium', 'low']);
});

test('Ollama: problems are explained', async () => {
  const chat = (reply, extra) => {
    const engine = createEngine({ kind: 'ollama', url: server.url });
    return collect(engine.chat({ model, messages: say, context: 1, ...extra }));
  };
  const cases = [
    [{ status: 404, chunks: ['{"error":"model \'m\' not found"}'] }, 'no-model', /called “m”/],
    [{ status: 500, chunks: ['{"error":"model requires more system memory (9.1 GiB) than is available (3.2 GiB)"}'] }, 'memory', /smaller model/],
    [{ chunks: [jsonLines({ message: { content: 'Hal' }, done: false }, { error: 'boom' })] }, 'failed'],
    [{ chunks: [jsonLines({ message: { content: 'Hal' }, done: false })] }, 'lost'],
    [{ chunks: [jsonLines({ message: { content: 'Hal' }, done: false })], drop: true }, 'lost'],
    [{ chunks: ['<html>'] }, 'failed', /unreadable/],
    [{ status: 403, chunks: [''] }, 'unreachable', /OLLAMA_ORIGINS/],
  ];
  for (const [reply, kind, pattern] of cases) {
    server = await fakeServer({ '/api/chat': reply });
    await assert.rejects(chat(), failsWith(kind, pattern));
    await server.close();
  }
  const { url } = server;
  server = undefined;
  await assert.rejects(createEngine({ kind: 'ollama', url }).models(), failsWith('unreachable', /not answering/));
});

test('Ollama: downloads add up their parts and must finish', async () => {
  const parts = [
    { status: 'pulling manifest' },
    { status: 'pulling aa', digest: 'aa', total: 100 },
    { status: 'pulling aa', digest: 'aa', total: 100, completed: 60 },
    { status: 'pulling bb', digest: 'bb', total: 20, completed: 20 },
  ];
  const run = async (...list) => {
    await server?.close();
    server = await fakeServer({ '/api/pull': { chunks: [jsonLines(...list)] } });
    const seen = [];
    for await (const step of createEngine({ kind: 'ollama', url: server.url }).pull('x')) seen.push([step.done, step.total]);
    return seen;
  };
  assert.deepEqual(await run(...parts, { status: 'success' }), [[0, 0], [0, 100], [60, 100], [80, 120], [80, 120]]);
  await assert.rejects(run(...parts), failsWith('lost', /Start it again/));
  await assert.rejects(run({ error: 'pull model manifest: file does not exist' }), failsWith('no-model', /called “x”/));
  // The next two are what Ollama really said without a connection and on a full disk.
  await assert.rejects(run({ error: 'pull model manifest: Get "http://nowhere.invalid/v2/library/a/manifests/1b": dial tcp: lookup nowhere.invalid on 203.0.113.53:53: no such host' }), failsWith('failed', /Check the internet connection/));
  await assert.rejects(run(parts[1], { error: 'write /models/blobs/sha256-b139-partial: no space left on device' }), failsWith('failed', /disk is full/));
});

test('stopping an answer ends the request without an explained error', async () => {
  let closed;
  const gone = new Promise((resolve) => { closed = resolve; });
  const { createServer } = await import('node:http');
  const slow = createServer((request, response) => {
    response.write(jsonLines({ message: { content: 'word ' }, done: false }));
    response.on('close', closed);
  });
  await new Promise((resolve) => slow.listen(0, '127.0.0.1', resolve));
  const controller = new AbortController();
  const stream = createEngine({ kind: 'ollama', url: `http://127.0.0.1:${slow.address().port}` }).chat({ model, messages: say, context: 1, signal: controller.signal });
  assert.deepEqual((await stream.next()).value, { type: 'text', text: 'word ' });
  controller.abort();
  await assert.rejects(stream.next(), { name: 'AbortError' });
  await gone;
  slow.close();
});

// ------------------------------------------------------------ OpenAI-compatible

const delta = (value, finish = null) => ({ choices: [{ index: 0, delta: value, finish_reason: finish }] });

test('OpenAI-compatible: text, reasoning and a tool call sent in pieces', async () => {
  const stream = ': OPENROUTER PROCESSING\n\n' + events(
    delta({ role: 'assistant', content: '', reasoning: 'Let me ', reasoning_details: [{ type: 'reasoning.text', text: 'Let me ' }] }),
    delta({ reasoning_content: 'see' }),
    delta({ content: 'Größe' }),
    delta({ tool_calls: [{ index: 0, id: 'a1', type: 'function', function: { name: 'run_javascript', arguments: '' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '{"code":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '"2+2"}' } }] }),
    delta({}, 'tool_calls'),
    { choices: [], usage: { completion_tokens: 12 } },
    '[DONE]',
  );
  for (const size of [1, 11, 9999]) {
    server = await fakeServer({ '/v1/chat/completions': { type: 'text/event-stream', chunks: shred(stream, size) } });
    const got = await collect(createEngine({ kind: 'custom', url: `${server.url}/v1/`, key: ' k ' }).chat({ model, messages: say, tools, think: true, context: 1 }));
    assert.equal(got.thinking, 'Let me see');
    assert.equal(got.text, 'Größe');
    assert.deepEqual(got.calls, [{ type: 'tool', id: 'a1', name: 'run_javascript', args: '{"code":"2+2"}' }]);
    assert.equal(got.end.tokens, 12);
    assert.equal(server.requests[0].headers.authorization, 'Bearer k');
    assert.equal('reasoning' in server.requests[0].body, false);
    await server.close();
  }
});

test('OpenAI-compatible: messages are converted', async () => {
  server = await fakeServer({ '/chat/completions': { type: 'text/event-stream', chunks: [events(delta({ content: 'ok' }, 'stop'), '[DONE]')] } });
  const messages = [
    { role: 'user', text: 'Look', images: ['data:image/png;base64,QUJD'] },
    { role: 'assistant', text: '', calls: [{ id: 'c', name: 'run_javascript', args: { code: '1' } }] },
    { role: 'tool', text: '1', name: 'run_javascript', callId: 'c' },
  ];
  await collect(createEngine({ kind: 'openrouter', url: server.url, key: 'k' }).chat({ model, messages, think: true, context: 1 }));
  const { body, headers } = server.requests[0];
  assert.deepEqual(body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'run_javascript', arguments: '{"code":"1"}' } }] },
    { role: 'tool', tool_call_id: 'c', content: '1' },
  ]);
  assert.deepEqual(body.reasoning, { effort: 'medium' });
  assert.equal('http-referer' in headers || 'x-title' in headers, false);
});

test('OpenAI-compatible: the longest answer is only named where the server can take it', async () => {
  server = await fakeServer({ '/chat/completions': { type: 'text/event-stream', chunks: [events(delta({ content: 'ok' }, 'stop'), '[DONE]')] } });
  const ask = async (kind, longest) => {
    await collect(createEngine({ kind, url: server.url, key: 'k' }).chat({ model: { ...model, longest }, messages: say, context: 1, limit: 9000 }));
    return server.requests.at(-1).body.max_tokens;
  };
  assert.equal(await ask('custom'), 9000);
  assert.equal(await ask('openrouter', 0), undefined);
  assert.equal(await ask('openrouter', 4000), 4000);
  assert.equal(await ask('openrouter', 32000), 9000);
});

test('OpenAI-compatible: servers that ignore streaming or refuse tools still work', async () => {
  server = await fakeServer({
    '/chat/completions': ({ body }) => (body.tools
      ? { status: 400, chunks: ['{"error":{"message":"this model does not support tools"}}'] }
      : { choices: [{ message: { role: 'assistant', content: '<think>hm</think>Whole answer' }, finish_reason: 'stop' }], usage: { completion_tokens: 3 } }),
  });
  const own = { ...model };
  const engine = createEngine({ kind: 'custom', url: server.url });
  for (let i = 0; i < 2; i++) {
    const got = await collect(engine.chat({ model: own, messages: say, tools, context: 1 }));
    assert.deepEqual([got.thinking, got.text, got.end.reason], ['hm', 'Whole answer', 'stop']);
  }
  assert.equal(server.requests.length, 3, 'the refusal is remembered');
});

test('OpenAI-compatible: problems are explained', async () => {
  const cases = [
    [{ status: 401, chunks: ['{"error":{"message":"No auth credentials found","code":401}}'] }, 'key'],
    [{ status: 429, chunks: ['{"error":{"message":"Rate limit exceeded: free-models-per-day. Add 10 credits"}}'] }, 'limit', /used up\. You can continue (at|on) .+ no limits/],
    [{ status: 429, chunks: ['{"error":{"message":"Rate limit exceeded: free-models-per-min."}}'] }, 'rush', /minute/],
    [{ status: 429, chunks: ['{"error":{"message":"Provider returned error","metadata":{"raw":"x is temporarily rate-limited upstream"}}}'] }, 'busy'],
    [{ status: 429, chunks: ['{"error":{"message":"Slow down","metadata":{"limit_source":"upstream_provider_shared_pool"}}}'] }, 'busy'],
    [{ status: 402, chunks: ['{"error":{"message":"Insufficient credits"}}'] }, 'limit', /no credit/],
    [{ status: 404, chunks: ['{"error":{"message":"No endpoints found matching your data policy (Free model training)."}}'] }, 'privacy', /settings\/privacy/],
    [{ status: 404, chunks: ['{"error":{"message":"No endpoints found for x"}}'] }, 'no-model'],
    [{ status: 503, chunks: ['upstream down'] }, 'busy'],
    [{ status: 400, chunks: ['{"error":{"message":"This endpoint\'s maximum context length is 8192 tokens"}}'] }, 'too-long'],
    [{ type: 'text/event-stream', chunks: [events(delta({ content: 'Ha' }), { error: { code: 502, message: 'Provider disconnected' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] })] }, 'busy'],
    [{ type: 'text/event-stream', chunks: [events(delta({ content: 'Ha' }))] }, 'lost'],
    [{ type: 'text/event-stream', chunks: ['data: {oops\n\n'] }, 'failed', /unreadable/],
  ];
  for (const [reply, kind, pattern] of cases) {
    server = await fakeServer({ '/chat/completions': reply });
    await assert.rejects(collect(createEngine({ kind: 'openrouter', url: server.url, key: 'k' }).chat({ model, messages: say, context: 1 })), failsWith(kind, pattern));
    await server.close();
  }
  server = undefined;
});

test('it is known when a limit ends', async () => {
  const minute = Date.now() + 60000;
  const about = (reset) => JSON.stringify({ error: { message: 'Rate limit exceeded: free-models-per-min.', metadata: { headers: { 'X-RateLimit-Reset': reset } } } });
  const cases = [
    [{ chunks: [about(String(minute))] }, minute],
    [{ chunks: [about(Math.floor(minute / 1000))] }, Math.floor(minute / 1000) * 1000],
    [{ chunks: ['slow down'], headers: { 'retry-after': '60' } }, minute],
    [{ chunks: ['slow down'], headers: { 'retry-after': new Date(minute).toUTCString() } }, minute],
    [{ chunks: ['slow down'], headers: { 'retry-after': 'later' } }, 0],
    [{ chunks: [about('soon')] }, 0],
    [{ chunks: ['{"error":{"message":"free-models-per-day"}}'] }, new Date().setUTCHours(24, 0, 0, 0)],
  ];
  for (const [reply, expected] of cases) {
    server = await fakeServer({ '/chat/completions': { status: 429, ...reply } });
    const { retryAt } = await collect(createEngine({ kind: 'openrouter', url: server.url }).chat({ model, messages: say, context: 1 })).catch((error) => error);
    assert.ok(Math.abs(retryAt - expected) < 3000, `${JSON.stringify(reply)}: ${retryAt - expected}`);
    await server.close();
  }
  // Ollama has limits only for models that run on its own computers.
  server = await fakeServer({ '/api/chat': { status: 429, chunks: ['{"error":"you have reached your usage limit"}'] } });
  await assert.rejects(collect(createEngine({ kind: 'ollama', url: server.url }).chat({ model, messages: say, context: 1 })), failsWith('limit', /online models .* no limits/));
});

test('OpenRouter: the free requests of today are counted', async () => {
  const replies = [
    [{ data: { free_model_daily_requests: { limit: 50, remaining: 31, used: 19 } } }, { left: 31, limit: 50 }],
    [{ data: { free_model_daily_requests: { limit: 50, remaining: -2, used: 52 } } }, { left: 0, limit: 50 }],
    [{ data: { is_free_tier: true } }, null],
    ['null', null],
  ];
  for (const [reply, expected] of replies) {
    server = await fakeServer({ '/key': reply });
    assert.deepEqual(await createEngine({ kind: 'openrouter', url: server.url, key: 'k' }).quota(), expected);
    assert.equal(await createEngine({ kind: 'custom', url: server.url }).quota(), null);
    await server.close();
  }
  server = undefined;
});

test('OpenRouter: only free models are offered, the automatic one first', async () => {
  const entry = (id, prompt, more = {}) => ({ id, name: `${id} (free)`, pricing: { prompt, completion: prompt }, context_length: 32000, supported_parameters: ['tools', 'reasoning'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, ...more });
  server = await fakeServer({
    '/models': { data: [entry('zed', '0'), entry('paid', '0.001'), entry('abc', '0', { supported_parameters: [], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }), entry('openrouter/free', '0'), entry('pictures', '0', { architecture: { output_modalities: ['image'] } }), { id: 'odd' }] },
    '/key': ({ headers }) => (headers.authorization === 'Bearer good' ? { data: {} } : { status: 401, chunks: ['{"error":{"message":"nope"}}'] }),
  });
  const models = await createEngine({ kind: 'openrouter', url: server.url, key: 'good' }).models();
  assert.deepEqual(models.map((m) => [m.id, m.name, m.tools, m.thinks, m.sees]), [
    ['openrouter/free', 'Any free model', true, true, true],
    ['abc', 'abc', false, false, false],
    ['zed', 'zed', true, true, true],
  ]);
  await createEngine({ kind: 'openrouter', url: server.url, key: 'good' }).checkKey();
  await assert.rejects(createEngine({ kind: 'openrouter', url: server.url, key: 'bad' }).checkKey(), failsWith('key'));
});

test('addresses are tidied', () => {
  assert.equal(cleanUrl(' localhost:1234/v1/ '), 'http://localhost:1234/v1');
  assert.equal(cleanUrl('192.168.1.5:8080'), 'http://192.168.1.5:8080');
  for (const near of ['my-pc:11434', 'my-pc', 'nas/v1', 'my-pc.local:11434', 'box.lan', 'server.home/v1', 'gpu.internal:8000']) {
    assert.equal(cleanUrl(near), `http://${near}`);
  }
  for (const far of ['example.com/v1', 'local.example.com', 'home.org:8080']) assert.equal(cleanUrl(far), `https://${far}`);
  assert.equal(cleanUrl('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
  assert.equal(cleanUrl(''), '');
  assert.equal(cleanUrl('http://'), '');
});

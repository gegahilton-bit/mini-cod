import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.js');
let port;

const start = (wanted = port) => {
  const run = spawn(process.execPath, [script], { env: { ...process.env, PORT: String(wanted), HOST: '' } });
  run.output = '';
  run.stdout.on('data', (data) => { run.output += data; });
  run.stderr.on('data', (data) => { run.output += data; });
  return run;
};
// Written with http.request because fetch tidies "../" away before sending.
const get = (url, { host = `localhost:${port}`, method = 'GET' } = {}) => new Promise((resolve, reject) => {
  const request = http.request({ host: '127.0.0.1', port, path: url, method, headers: { host } }, (response) => {
    let body = '';
    response.on('data', (data) => { body += data; });
    response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
  });
  request.on('error', reject);
  request.end();
});

port = await new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port: free } = probe.address();
    probe.close(() => resolve(free));
  });
});
const child = start();
await new Promise((resolve) => { child.stdout.once('data', resolve); });
after(() => child.kill());

test('serves the app with the right types', async () => {
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /text\/html/);
  assert.match(home.body, /Second Look/);
  assert.match((await get('/js/text.js')).headers['content-type'], /javascript/);
  assert.equal((await get('/js/text.js', { method: 'HEAD' })).body, '');
  const computer = JSON.parse((await get('/system')).body);
  assert.ok(computer.memoryGB > 0);
  assert.equal(typeof computer.appleChip, 'boolean');
});

test('the list of sites for pages goes with the preview, and only with that', async () => {
  const { headers, body } = await get('/preview.html');
  const list = headers['connection-allowlist'];
  assert.match(list, /^\("https:\/\/[\w.-]+\/\*"( "https:\/\/[\w.-]+\/\*")*\);redirects=allow$/, 'with a mistake in it, browsers would let nothing through');
  const [, policy] = /content="(default-src [^"]+)"/.exec(body);
  assert.deepEqual(new Set(list.match(/https:\/\/[^/]+/g)), new Set(policy.match(/https:\/\/[^\s;]+/g)));
  for (const other of ['/', '/index.html', '/js/pages.js']) assert.equal((await get(other)).headers['connection-allowlist'], undefined, other);
});

test('explains a port that cannot be used', async () => {
  await Promise.all(['abc', '0', '70000', '80.5', '-1'].map(async (wanted) => {
    const run = start(wanted);
    assert.equal(await new Promise((resolve) => { run.once('close', resolve); }), 1, wanted);
    assert.equal(run.output, `PORT has to be a number from 1 to 65535, not “${wanted}”.\n`);
  }));
});

test('stays inside its folder', async () => {
  for (const url of ['/../server.js', '/..%2fserver.js', '/js/../../server.js', '/%2e%2e/package.json', '/js', '/nope.js', '/%00', '/js/text.js/']) {
    assert.equal((await get(url)).status, 404, url);
  }
  assert.equal((await get('/%zz')).status, 400);
  assert.equal((await get('/', { method: 'POST' })).status, 405);
});

test('uses one address, so chats are kept in one place', async () => {
  const reply = await get('/preview.html?x=1', { host: `127.0.0.1:${port}` });
  assert.equal(reply.status, 302);
  assert.equal(reply.headers.location, `http://localhost:${port}/preview.html?x=1`);
});

test('says so when the port is taken', async () => {
  const second = start();
  const code = await new Promise((resolve) => second.on('exit', resolve));
  assert.equal(code, 1);
  assert.match(second.output, /already in use/);
});

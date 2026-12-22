// The whole app in a real browser, with a stand-in for the model.
// This needs Playwright and Node 20 or newer. Without them, these tests are skipped:
//   npm install --no-save playwright && npx playwright install chromium
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFakeOllama } from './fake-ollama.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function openBrowser() {
  if (parseInt(process.versions.node, 10) < 20) return null; // Playwright would end the whole run.
  try {
    return await createRequire(import.meta.url)('playwright').chromium.launch();
  } catch {
    return null;
  }
}

const browser = await openBrowser();

describe('the app in a browser', { skip: browser ? false : 'Playwright cannot be used here' }, () => {
  let server;
  let ollama;
  let url;
  let page;
  let errors;

  before(async () => {
    ollama = await startFakeOllama({ delay: 1 });
    const free = net.createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => { free.once('listening', resolve); });
    const { port } = free.address();
    await new Promise((resolve) => { free.close(resolve); });
    server = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '' } });
    await new Promise((resolve) => { server.stdout.once('data', resolve); });
    url = `http://localhost:${port}/`;
  });

  after(async () => {
    await browser.close();
    server.kill();
    ollama.stop();
  });

  beforeEach(async () => {
    await page?.context().close();
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(15000);
    errors = [];
    await page.exposeFunction('noteError', (text) => { errors.push(text); });
    // Only the stand-in may be used, even if a real Ollama is running on this computer.
    await page.route('http://127.0.0.1:11434/**', (route) => route.abort('connectionrefused'));
    await page.addInitScript((address) => {
      if (window !== top) return; // The pages that are being tested have mistakes of their own.
      addEventListener('error', (event) => window.noteError(event.message));
      addEventListener('unhandledrejection', (event) => window.noteError(String(event.reason)));
      if (localStorage.getItem('second-look')) return;
      localStorage.setItem('second-look', JSON.stringify({ connection: { kind: 'ollama', url: address, key: '' } }));
    }, ollama.url);
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#model').value === 'fake:4b');
  });

  const ask = async (question) => {
    const count = await page.locator('.reply').count();
    await page.fill('#question', question);
    await page.press('#question', 'Enter');
    await page.waitForFunction((before) => document.querySelectorAll('.reply').length > before && document.querySelector('#stop').hidden, count);
    await page.waitForSelector('.message:last-child .message-actions');
    return page.locator('.reply').last();
  };

  test('sums are worked out with code', async () => {
    const reply = await ask('What is the sum?');
    assert.match(await reply.locator('.prose').innerText(), /32\.26/);
    assert.match(await reply.locator('.tag').innerText(), /Worked out with code/);
    assert.deepEqual(errors, []);
  });

  test('code counts as a check only when it proves something', async () => {
    assert.match(await (await ask('Just guess')).locator('.tag').innerText(), /Not checked/);
    assert.match(await (await ask('Let it differ')).locator('.tag').innerText(), /The answer gives a different number than the code/);
    assert.deepEqual(errors, []);
  });

  test('a broken page is found, sent back and shown fixed', async () => {
    const reply = await ask('Make something broken');
    assert.match(await reply.locator('.tag').innerText(), /Page tested and fixed: 1 problem found, none left/);
    await reply.getByText('Open page').click();
    const inside = page.frameLocator('#panel iframe').frameLocator('iframe');
    await inside.locator('#more').click();
    assert.equal(await inside.locator('#more').innerText(), '1');
    assert.deepEqual(errors, []);
  });

  test('a mistake that only shows after a minute and a half is found within seconds', async () => {
    const reply = await ask('A timer that fails late');
    assert.match(await reply.locator('.tag').innerText(), /Page tested and fixed: 1 problem found, none left/);
    const { messages } = ollama.log.findLast((entry) => entry.path === '/api/chat').body;
    assert.match(messages.at(-1).content, /ring is not defined/);
    assert.deepEqual(errors, []);
  });

  test('message boxes that never stop are held back, and a fix is offered', async () => {
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem('second-look'));
      localStorage.setItem('second-look', JSON.stringify({ ...settings, testPages: false }));
    });
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#model').value === 'fake:4b');
    let shown = 0;
    page.on('dialog', (dialog) => { shown++; dialog.accept(); });
    const reply = await ask('Too many boxes');
    await reply.getByText('Open page').click();
    await page.getByText('The message “Game over” opens again and again').waitFor();
    await page.waitForTimeout(700);
    assert.equal(shown, 4);
    assert.ok(await page.getByText('Ask for a fix').isVisible());
    assert.deepEqual(errors, []);
  });

  test('thinking about an answer does not count as an endless loop', async () => {
    let guesses = 0;
    page.on('dialog', async (dialog) => {
      await new Promise((resolve) => { setTimeout(resolve, 150); });
      await dialog.accept(String(++guesses));
    });
    const events = await page.evaluate(async () => {
      const { loadParser, openPage, preparePage } = await import('/js/pages.js');
      const html = '<!doctype html><script>let n = 0; while (n !== 6) n = Number(prompt("Guess")); while (true);</script>';
      const prepared = preparePage(html, { limit: 400, acorn: await loadParser(), base: document.baseURI });
      return new Promise((resolve) => {
        const events = [];
        openPage(document.body, prepared, { onEvent: (event) => { events.push(event.type); if (event.type === 'loaded') resolve(events); } });
      });
    });
    assert.equal(guesses, 6);
    assert.deepEqual(events, ['stuck', 'loaded'], 'only the loop that really never ends is stopped');
  });

  test('a page can use the names of the browser for things of its own', async () => {
    const report = await page.evaluate(async () => {
      const { testPage } = await import('/js/pages.js');
      return testPage(`<!doctype html><button id="b">Add</button><ul id="list"></ul><script>
        class Event { constructor(title) { if (!title) throw new Error('An event needs a title'); this.title = title; } }
        class Element {} class Map {} class MouseEvent {} class KeyboardEvent {} class PointerEvent {}
        const history = [], innerWidth = 1, console = null, handlers = { add: () => {} };
        function dispatchEvent() { throw new Error('Not for others'); }
        addEventListener('message', (event) => { handlers[event.data.type](); });
        document.getElementById('b').onclick = () => {
          history.push(new Event('Tea'));
          document.getElementById('list').textContent = history.length + ' events';
          postMessage({ type: 'add' }, '*');
        };
      <\/script>`);
    });
    assert.deepEqual(report.problems, []);
    assert.equal(report.tried.buttons, 1);
    assert.ok(report.tried.seconds > 60);
  });

  test('code can use variables it has not declared', async () => {
    const result = await page.evaluate(async () => {
      const { Runner } = await import('/js/runner.js');
      return new Runner().run('lines = [1, 2]; size = 3; number = 4; lines.length + size + number');
    });
    assert.equal(result.output, '9');
  });

  test('a page that cannot be fixed is not called good', async () => {
    const reply = await ask('Make something hopeless');
    assert.match(await reply.innerText(), /nothing is not defined/);
    assert.match(await reply.locator('.tag').innerText(), /Page tested: it (still )?has a problem/);
    assert.deepEqual(errors, []);
  });

  test('what a model writes cannot run in the app', async () => {
    const reply = await ask('Show me markdown');
    assert.equal(await reply.locator('table td').count(), 4);
    assert.equal(await reply.locator('script, img, a[href^="javascript"]').count(), 0);
    assert.doesNotMatch(await page.title(), /hacked/);
    assert.deepEqual(errors, []);
  });

  test('chats are kept, and a deleted one can be brought back', async () => {
    await ask('Remember the milk');
    await page.reload();
    await page.waitForSelector('.message');
    assert.match(await page.locator('.reply').innerText(), /You said: Remember the milk/);
    await page.locator('.chats li').hover();
    await page.click('[aria-label="Delete “Remember the milk”"]');
    await page.waitForSelector('.welcome');
    assert.equal(await page.locator('.chats li').count(), 0);
    await page.click('.toast-action');
    await page.waitForSelector('.message');
    assert.equal(await page.locator('.message').count(), 2);
    assert.deepEqual(errors, []);
  });

  test('what is changed in one tab is not undone by another', async () => {
    const other = await page.context().newPage();
    await other.goto(url);
    await other.waitForFunction(() => document.querySelector('#model').value === 'fake:4b');
    const stored = () => other.evaluate(() => JSON.parse(localStorage.getItem('second-look')));
    await other.click('#open-settings');
    await other.fill('dialog[open] textarea', 'Answer in rhymes.');
    await page.selectOption('#model', 'plain:1b');
    await page.waitForFunction(() => /plain/.test(localStorage.getItem('second-look')));
    const { instructions, models } = await stored();
    assert.equal(instructions, 'Answer in rhymes.');
    assert.deepEqual(Object.values(models), ['plain:1b']);
    assert.equal(await other.inputValue('#model'), 'fake:4b', 'each tab keeps the model it is using');
    assert.deepEqual(errors, []);
  });

  test('an answer can be stopped, and the chat goes on', async () => {
    await page.fill('#question', 'A slow one');
    await page.press('#question', 'Enter');
    await page.waitForFunction(() => /Word 5\./.test(document.querySelector('.reply .prose')?.textContent));
    await page.click('#stop');
    await page.waitForSelector('.message:last-child .message-actions');
    const reply = await ask('Still there?');
    assert.match(await reply.innerText(), /You said: Still there\?/);
    assert.deepEqual(errors, []);
  });
});

// The whole app in a real browser, with a stand-in for the model.
// This needs Playwright and Node 20 or newer. Without them, these tests are skipped:
//   npm install --no-save playwright && npx playwright install chromium
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFakeOllama } from './fake-ollama.js';
import { events, fakeServer } from './fake-server.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function openBrowser() {
  if (parseInt(process.versions.node, 10) < 20) return null; // Playwright would end the whole run.
  try {
    // Like the browsers people use, and unlike the small one for tests, it runs a page and the app around it side by side.
    return await createRequire(import.meta.url)('playwright').chromium.launch({ args: ['--site-per-process'] });
  } catch {
    return null;
  }
}

const browser = await openBrowser();
after(() => browser?.close());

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

  after(() => {
    server.kill();
    ollama.stop();
  });

  beforeEach(async () => {
    await page?.context().close();
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(15000);
    errors = [];
    await page.exposeFunction('noteError', (text) => { errors.push(text); });
    page.on('console', (message) => { // The test of a page must not break down itself.
      if (/page test ended early|controls could not be looked at/.test(message.text())) errors.push(message.text().split('\n')[0]);
    });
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

  /** Texts and symbols that are hard to tell from what is behind them, in the light and in the dark colours. */
  const unreadable = () => page.evaluate(() => {
    const paper = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    const read = (color) => { // As red, green, blue and alpha.
      paper.clearRect(0, 0, 1, 1);
      paper.fillStyle = color;
      paper.fillRect(0, 0, 1, 1);
      return [...paper.getImageData(0, 0, 1, 1).data];
    };
    const brightness = (color) => {
      const [r, g, b] = read(color).map((value) => (value <= 10 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const behind = (element) => {
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const color = node.matches('.tag') ? style.getPropertyValue('--back') : style.backgroundColor;
        if (read(color)[3] === 255) return color;
      }
      return 'white';
    };
    const found = new Set();
    const root = document.documentElement;
    const { theme } = root.dataset;
    const dialog = document.querySelector('dialog[open]');
    for (const name of ['light', 'dark']) {
      root.dataset.theme = name;
      for (const element of (dialog ?? document.body).querySelectorAll('*')) {
        if (element.closest('[inert], :disabled') || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const symbol = element.matches('svg');
        const empty = element.placeholder && !element.value;
        const text = symbol ? element.parentElement.ariaLabel ?? element.parentElement.textContent
          : element.placeholder || [...element.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? node.data.trim() : '')).join('');
        if (!symbol && !text) continue;
        const [dark, bright] = [getComputedStyle(element, empty ? '::placeholder' : null).color, behind(element)].map(brightness).sort((a, b) => a - b);
        const contrast = (bright + 0.05) / (dark + 0.05);
        if (contrast < (symbol ? 3 : 4.5)) found.add(`${name}: ${symbol ? 'symbol of ' : ''}“${text.trim().slice(0, 40)}” ${contrast.toFixed(1)}`);
      }
    }
    root.dataset.theme = theme;
    return [...found];
  });
  afterEach(async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(await unreadable(), [], 'everything can be read');
  });

  const ask = async (question) => {
    const count = await page.locator('.reply').count();
    await page.fill('#question', question);
    await page.press('#question', 'Enter');
    await page.waitForFunction((before) => document.querySelectorAll('.reply').length > before && document.querySelector('#stop').hidden, count);
    await page.waitForSelector('.message:last-child .message-actions');
    return page.locator('.reply').last();
  };

  /** Starts a stand-in for OpenRouter that allows `left` more requests today, and connects the app to it. */
  const goOnline = async (left, settings = {}) => {
    const online = { left };
    const says = (text) => ({ type: 'text/event-stream', chunks: [events({ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]')] });
    const { url: address, close } = await fakeServer({
      '/models': { data: [{ id: 'openrouter/free', name: 'Free Models Router', pricing: { prompt: '0', completion: '0' }, context_length: 65536, supported_parameters: ['tools'] }] },
      '/key': () => ({ data: { free_model_daily_requests: { limit: 50, remaining: online.left, used: 50 - online.left } } }),
      '/chat/completions': () => {
        if (online.left) return says(`Online, ${online.left--} left`);
        return { status: 429, chunks: ['{"error":{"code":429,"message":"Rate limit exceeded: free-models-per-day."}}'] };
      },
    });
    await page.evaluate((value) => localStorage.setItem('second-look', value), JSON.stringify({
      connection: { kind: 'openrouter', url: address, key: 'secret-key' },
      connections: { ollama: { kind: 'ollama', url: ollama.url, key: '' } },
      ...settings,
    }));
    await page.reload();
    return { online, close };
  };
  /** Waits for the line under the message box to say something. */
  const place = (wanted) => page.waitForFunction(([source]) => new RegExp(source).test(document.querySelector('#place').textContent), [wanted.source]);

  test('when the free online requests are used up, the model on this computer goes on', async () => {
    await place(/^Runs on your computer, without limits\.$/);
    const { online, close } = await goOnline(1, { models: { openrouter: 'openrouter/free', ollama: 'fake:4b' } });
    try {
      await place(/^1 of 50 free requests left today\. Then fake:4b on your computer takes over\.$/);
      assert.match(await (await ask('Hello')).innerText(), /Online, 1 left/);
      await place(/^Today’s free requests are used up\. fake:4b on your computer answers until they come back\.$/);
      const reply = await ask('What is the sum?');
      assert.match(await reply.innerText(), /32\.26[\s\S]+The free online requests are used up, so fake:4b on your computer answered\. They come back (at|on) /);
      assert.match(await reply.locator('.tag').innerText(), /Worked out with code/);
      // The next day it is online again by itself.
      online.left = 50;
      assert.match(await (await ask('And now?')).innerText(), /Online, 50 left/);
      await page.reload();
      await page.waitForSelector('.reply');
      assert.match(await page.locator('.reply').nth(1).innerText(), /so fake:4b on your computer answered/, 'it is still said after a reload');
    } finally {
      await close();
    }
  });

  test('a model without limits can be set up while an online one is in use', async () => {
    const bare = await startFakeOllama({ delay: 1, models: [] });
    const { close } = await goOnline(0, { connections: { ollama: { kind: 'ollama', url: bare.url, key: '' } } });
    try {
      await place(/^Today’s free requests are used up\. Get a model without limits$/);
      const reply = await ask('Hello');
      assert.match(await reply.locator('.error').innerText(), /used up\. You can continue .+ A model on your own computer has no limits\./);
      await reply.getByRole('button', { name: 'Get a model without limits' }).click();
      await page.getByRole('button', { name: 'Download qwen3.5:2b' }).click();
      await place(/qwen3\.5:2b on your computer answers until they come back/);
      assert.equal(await page.locator('#model').inputValue(), 'openrouter/free', 'the online model stays chosen');
      assert.match(await (await ask('And now?')).innerText(), /so qwen3\.5:2b on your computer answered/);
      // The key can be taken out of the browser again.
      await page.selectOption('#model', '');
      await page.getByRole('button', { name: 'Forget this key' }).click();
      await place(/^Runs on your computer, without limits\.$/);
      assert.ok(!(await page.evaluate(() => JSON.stringify({ ...localStorage }))).includes('secret-key'));
    } finally {
      await close();
      bare.stop();
    }
  });

  test('a model that was typed in is used if it can chat', async () => {
    const bare = await startFakeOllama({ delay: 1, models: [] });
    try {
      await page.evaluate((value) => localStorage.setItem('second-look', value), JSON.stringify({ connection: { kind: 'ollama', url: bare.url, key: '' } }));
      await page.reload();
      const download = async (name) => {
        const box = page.getByRole('textbox', { name: 'Name of the model' });
        if (!(await box.isVisible())) await page.getByText('Another model', { exact: true }).click();
        await box.fill(name);
        await box.press('Enter');
      };
      await download('search:1b');
      await page.getByText('Ollama has no model called “search:1b” that can chat.').waitFor();
      assert.equal(await page.locator('#model').inputValue(), 'none');
      await download('Other'); // Ollama does not tell capital letters from small ones.
      await page.waitForFunction(() => document.querySelector('#model').value === 'other:latest');
      assert.match(await (await ask('Hello')).innerText(), /You said: Hello/);
      await page.selectOption('#model', '');
      await download('Zebra:2B');
      await page.waitForFunction(() => document.querySelector('#model').value === 'zebra:2b');
    } finally {
      bare.stop();
    }
  });

  test('sums are worked out with code', async () => {
    const reply = await ask('What is the sum?');
    assert.match(await reply.locator('.prose').innerText(), /32\.26/);
    assert.match(await reply.locator('.tag').innerText(), /Worked out with code/);
  });

  test('code counts as a check only when it proves something', async () => {
    assert.match(await (await ask('Just guess')).locator('.tag').innerText(), /Not checked/);
    assert.match(await (await ask('Let it differ')).locator('.tag').innerText(), /The answer gives a different result than the code\s+The code gives: [\d.]+\s+Open “Ran code”/);
    assert.match(await (await ask('Is the sum more than £30 each?')).locator('.tag').textContent(), /Worked out with code, but the conclusion is the model’s own\s*The code gives: 32\.26/);
  });

  test('sums that do not agree with the code, or were done without it, get a second look', async () => {
    const slip = await ask('Make a slip with 6 times 7');
    assert.match(await slip.locator('.tag').textContent(), /Worked out with code.*At first the answer said: “The result is 45\.”.*The code above gives another result, so the model wrote the answer again/s);
    assert.equal(await slip.locator('.prose').innerText(), 'The result is 42.');

    const head = await ask('Do 28 times 1.35 in your head');
    assert.match(await head.innerText(), /Ran code[\s\S]*That is 28 × 1\.35 = 37\.80 in all\.[\s\S]*Worked out with code/);
    assert.match(await head.locator('.tag').textContent(), /The code above was written without looking at the answer, and both give the same result/);

    const wrong = await ask('Now miscount 28 times 1.35');
    assert.equal(await wrong.locator('.prose').innerText(), 'That is 28 × 1.35 = 37.80 in all.');
    await page.reload();
    assert.match(await page.locator('.reply').last().textContent(), /37\.80 in all\.[\s\S]*At first the answer said: “That is 28 × 1\.35 = 38\.70 in all\.”/, 'it is still said after a reload');
  });

  test('a broken page is found, sent back and shown fixed', async () => {
    const reply = await ask('Make something broken');
    assert.match(await reply.locator('.tag').innerText(), /Page tested and fixed: 1 problem found, none left/);
    await reply.getByText('Open page').click();
    const inside = page.frameLocator('#panel iframe').frameLocator('iframe');
    await inside.locator('#more').click();
    assert.equal(await inside.locator('#more').innerText(), '1');
    assert.equal(await inside.locator('h1').innerText(), 'Broken', 'only the line with the mistake was changed');
  });

  test('a mistake that only shows after a minute and a half is found within seconds', async () => {
    const reply = await ask('A timer that fails late');
    assert.match(await reply.locator('.tag').innerText(), /Page tested and fixed: 1 problem found, none left/);
    const { messages } = ollama.log.findLast((entry) => entry.path === '/api/chat').body;
    assert.match(messages.at(-1).content, /ring is not defined/);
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

    // The fixed page is tried out as well, although testing is switched off, and takes the place of the open one.
    await page.getByText('Ask for a fix').click();
    await page.getByText('The page was fixed, so it has been started again.').waitFor();
    const fixed = page.locator('.reply').last();
    assert.match(await fixed.locator('.tag').innerText(), /Page tested and fixed: 2 problems found, none left/, 'it has a dead button as well');
    assert.equal(await page.locator('#panel h2').innerText(), 'Fixed');
    assert.equal(await page.locator('.panel-notice').innerText(), '');
    assert.match(ollama.log.at(-1).body.messages.at(-1).content, /made for the request: “Too many boxes”[\s\S]+“Game over” opens again and again, at line \d+: `setInterval\(.+`\. It opens before anything is clicked or pressed\./);
  });

  test('a fix that was asked for is tried out, and one that does not help is not shown', async () => {
    const wish = async (reply, button) => {
      const count = await page.locator('.reply').count();
      await reply.getByText(button, { exact: true }).click();
      await page.waitForFunction((before) => document.querySelectorAll('.reply').length > before && document.querySelector('#stop').hidden, count);
      return page.locator('.reply').last();
    };
    const remark = await ask('Make one with a dead button');
    await remark.locator('summary').click();
    const fixed = await wish(remark, 'Ask for a fix');
    assert.match(await page.locator('.question').last().innerText(), /The page has a problem:\n- “Reset” could never be clicked[\s\S]+Please say what causes it, and fix it\./);
    assert.match(await fixed.locator('.tag').innerText(), /Page tested and fixed: 1 problem found, none left/);

    let reply = await ask('Make something hopeless');
    for (let round = 0; round < 2; round++) { // The page has to be known the second time too.
      reply = await wish(reply, 'Ask for another fix');
      assert.match(await reply.innerText(), /Nothing that was tried has helped, so the page stays as it was\.[\s\S]+Page tested: it has a problem[\s\S]+nothing is not defined/);
      assert.equal(await reply.getByText('Open page').count(), 0);
    }
    assert.match(ollama.log.at(-1).body.messages.at(-1).content, /made for the request: “Make something hopeless”/);

    // After a change by hand, it is a question like any other.
    await page.locator('.question').last().getByLabel('Edit and ask again').click();
    await page.locator('.edit textarea').fill('Never mind, just echo');
    await page.locator('.edit').getByText('Ask again').click();
    await page.waitForFunction(() => /"content":"Never mind/.test(document.querySelector('.message:last-child').textContent) && document.querySelector('#stop').hidden);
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

  /** Tests pages in the app, one after the other. Returns the texts of the problems and the hints of each. */
  const tryOut = (...pages) => page.evaluate(async (all) => {
    const { testPage } = await import('/js/pages.js');
    const reports = [];
    for (const html of all) reports.push((await testPage(html)).problems.map(({ text, hint }) => [text, hint]));
    return reports;
  }, pages);
  const cards = (code) => `<!doctype html>
<style>.card { cursor: pointer; }</style>
<button id="again">New game</button><div id="board"></div>
<script>
const board = document.getElementById('board'), again = document.getElementById('again');
const deal = () => { board.innerHTML = '<div class="card">A</div><div class="card">B</div>'; };
const wire = () => document.querySelectorAll('.card').forEach((card) => card.addEventListener('click', () => card.classList.toggle('open')));
${code}
</script>`;

  test('cards that do nothing when they are clicked are found', async () => {
    const [early, later, ...good] = await tryOut(
      cards('wire(); deal(); again.onclick = deal;'),
      cards('deal(); wire(); again.onclick = deal;'),
      cards('const start = () => { deal(); wire(); }; start(); again.onclick = start;'),
      cards("deal(); board.onclick = ({ target }) => target.classList.toggle('open'); again.onclick = deal;"),
    );
    assert.deepEqual(early.map(([text]) => text), ['Nothing happens when “card” is clicked']);
    assert.match(early[0][1], /asks for "\.card" before there is any/);
    assert.deepEqual(later.map(([text]) => text), ['After a new start, nothing happens when “card” is clicked']);
    assert.deepEqual(good, [[], []]);
  });

  test('buttons without code and code that cannot be read are found', async () => {
    const list = (add, code) => `<!doctype html><input id="item"><button ${add}>Add</button><button onclick="list.textContent = ''">Clear</button><p id="list"></p><script>${code}</script>`;
    const [dead, quote, good, menu] = await tryOut(
      list('id="add"', "document.getElementById('addButton')?.addEventListener('click', () => { list.textContent += item.value; });"),
      list('onclick="add(item.value)}', 'function add(text) { list.textContent += text; }'),
      list('id="add"', "document.getElementById('add')?.addEventListener('click', () => { list.textContent += item.value; });"),
      '<!doctype html><style>ul { display: none; } nav:hover ul { display: block; }</style><nav><button>Menu</button><ul><li><a href="#a">A</a></li></ul></nav><h2 id="a">A</h2><script>document.title = "Menu";</script>',
    );
    assert.deepEqual(dead.map(([text]) => text), ['Nothing happens when “Add” is clicked']);
    assert.match(dead[0][1], /The code looks for #addButton, which is not on the page/);
    assert.deepEqual(quote.map(([text]) => text), ['The quotation mark that ends onclick is missing']);
    assert.deepEqual([good, menu], [[], []], 'a menu that opens with CSS alone needs no code');
  });

  test('the model is told why a name cannot be found', async () => {
    const press = (open, code) => `<!doctype html><button onclick="go()">Go</button><p id="n"></p>\n<${open}>\n${code}\n</script>`;
    const go = "function go() { document.getElementById('n').textContent += 'x'; }";
    const pages = await tryOut(press('script', go), press('script', `const setUp = () => { ${go} };\nsetUp();`), press('script type="module"', go), press('script', go.replace('go', 'begin')));
    assert.deepEqual(pages.map((problems) => problems.map(([text]) => text.replace("Can't find variable: go", 'go is not defined'))), [[], ...Array(3).fill(['ReferenceError: go is not defined'])]);
    const [, [[, inside]], [[, module]], [[, never]]] = pages;
    assert.match(inside, /^It is declared at line 3, .+ only counts inside the function/);
    assert.match(module, /^It is declared at line 3, .+ Leave out type="module"\.$/);
    assert.match(never, /^It is never declared\./);
  });

  test('the model is told whether a mistake shows at once or only later', async () => {
    const quiz = (first) => `<!doctype html><p id="q"></p><button id="next">Next</button><script>
      const list = ['One?', 'Two?', 'Three?'], q = document.getElementById('q');
      let at = ${first};
      const ask = () => { q.textContent = list[at].toUpperCase(); };
      document.getElementById('next').onclick = () => { at++; ask(); };
      ask();
    </script>`;
    const [[[now, atOnce]], [[end, later]]] = await tryOut(quiz(3), quiz(0));
    for (const text of [now, end]) assert.match(text, /^TypeError: .*undefined/);
    assert.match(atOnce, /as soon as the page opens/);
    assert.match(later, /not happen when the page opens, but later/);
  });

  test('a button that works only when it is hidden is found, and one that works late is not blamed', async () => {
    const quiz = (then) => `<!doctype html><style>.hidden { display: none; }</style>
      <p id="q"></p><button id="yes">Yes</button><button id="next">Next</button>
      <script>
        let n = 0;
        const next = document.getElementById('next');
        const show = () => { document.getElementById('q').textContent = 'Question ' + ++n; next.classList.remove('hidden'); };
        document.getElementById('yes').onclick = () => { next.onclick = show; ${then} };
        show();
      </script>`;
    const late = `<!doctype html><div id="menu"><button id="go">Start</button></div><p id="game" hidden>Go!</p>
      <script>
        const start = () => { document.getElementById('menu').hidden = true; document.getElementById('game').hidden = false; };
        setTimeout(() => {
          document.getElementById('go').addEventListener('click', start);
          document.addEventListener('keydown', ({ key }) => { if (key === 'Enter') start(); });
        }, 5000);
      </script>`;
    const [backwards, good, slow] = await tryOut(quiz("next.classList.add('hidden');"), quiz(''), late);
    assert.deepEqual(backwards.map(([text]) => text), ['Nothing happens when “Next” is clicked']);
    assert.match(backwards[0][1], /hidden as soon as it gets one/);
    assert.deepEqual([good, slow], [[], []]);
  });

  test('a button that a repair has hidden for good is known to be there', async () => {
    const quiz = (then, more = '') => `<!doctype html><style>.hidden { display: none; }</style>
      <button id="yes">Yes</button>
      <button id="next" class="hidden">Next</button><button id="off" disabled>Off</button>${more}
      <script>
        document.getElementById('next').onclick = ({ target }) => target.classList.add('hidden');
        document.getElementById('yes').onclick = () => { ${then} };
      </script>`;
    const unused = await page.evaluate(async (all) => {
      const { testPage } = await import('/js/pages.js');
      const reports = [];
      for (const html of all) reports.push(await testPage(html));
      return reports.map((report) => report.unused.map(({ name, label, line }) => [name, label, line]));
    }, [quiz(''), quiz("document.getElementById('next').classList.remove('hidden');"), quiz("document.getElementById('off').disabled = false; setTimeout(() => { document.getElementById('off').disabled = true; }, 300);")]);
    assert.deepEqual(unused, [[['#next', 'Next', 3], ['#off', 'Off', 3]], [['#off', 'Off', 3]], [['#next', 'Next', 3]]]);
  });

  test('a page where nothing changes is found, and one that only looks like it is not blamed', async () => {
    const game = (code, style = '') => `<!doctype html><style>.card { display: inline-block; width: 60px; height: 60px; background: #ccc; cursor: pointer; ${style} }</style>
      <h1 id="top">Cards</h1><div id="game"></div>
      <script>
        const game = document.getElementById('game'), names = ['A', 'B', 'A', 'B'];
        let open = [], clicks = 0;
        const draw = () => {
          game.innerHTML = '';
          names.forEach((name, i) => { const card = document.createElement('div'); card.className = 'card'; card.addEventListener('click', () => flip(card, i)); game.append(card); });
        };
        const flip = (card, i) => { ${code} };
        draw();
      </script>`;
    const text = 'Nothing on the page changes, whatever is clicked';
    const dead = await tryOut(
      game('if (open.length < 2) return; card.textContent = names[i];'),
      game('open = [i]; card.style.background = "#ccc"; card.style.width = "60px";'),
      game('open.push(i); draw();'),
    );
    assert.deepEqual(dead.map((problems) => problems.map(([what]) => what)), [[text], [text], [text]]);
    const fine = await tryOut(
      game('card.style.background = "gold";'),
      game('card.style.transform = "rotate(180deg)";', 'transition: transform 1s;'),
      game('if (++clicks > 40) card.textContent = names[i];'),
      game('setTimeout(() => { card.textContent = names[i]; }, 5000);'),
      game('alert(names[i]);'),
      game('document.title = names[i];'),
      game('game.style.setProperty("--size", ++clicks);'),
    );
    assert.deepEqual(fine, fine.map(() => []));
  });

  test('a page that stops responding is found, and others are not blamed', async () => {
    const endless = '/^(a+)+$/.test("a".repeat(40) + "!");'; // The guard for loops does not notice this one.
    // Each has a window of its own. In one window, they would share a process, and all stop with the first.
    const report = async (html, before = '') => {
      const context = await browser.newContext();
      const tab = await context.newPage();
      await tab.goto(url);
      const result = await tab.evaluate(async ([text, other]) => {
        const { openPage, preparePage, testPage } = await import('/js/pages.js');
        if (other) openPage(document.body, preparePage(other));
        if (other) await new Promise((resolve) => { setTimeout(resolve, 1500); });
        const { problems, unopened } = await testPage(text);
        return [...problems.map(({ kind, text: what, line }) => [kind, what, line]), ...(unopened ? ['not opened'] : [])];
      }, [html, before]);
      await context.close();
      return result;
    };
    assert.deepEqual(await Promise.all([
      report('<!doctype html><p>Hi</p>\n<button onclick="while (true) {}">Go</button>'),
      report(`<!doctype html><p>Hi</p><script>${endless}</script>`),
      report(`<!doctype html><input id="town"><script>document.getElementById("town").oninput = () => { ${endless} };</script>`),
      report('<!doctype html><button onclick="location.href = \'about:blank\'">Leave</button>'),
      report('<!doctype html><p>This page is fine.</p>', `<!doctype html><p>This one is open next to the chat.</p><script>${endless}</script>`),
    ]), [
      [['stuck', 'The page stops responding after a click on “Go”', 2]],
      [['stuck', 'The page stops responding as soon as it opens', undefined]],
      [['stuck', 'The page stops responding after something is entered in “town”', undefined]],
      [],
      ['not opened'],
    ]);
  });

  test('a page that keeps writing to the console does not fill up the memory', async () => {
    let written = 0;
    page.on('console', () => { written++; });
    const [busy, early] = await tryOut(
      '<!doctype html><p>Hi</p><script>const frame = () => { console.log("frame"); console.table([1]); Promise.reject(new Error("no")); requestAnimationFrame(frame); }; frame();</script>',
      '<!doctype html><head><script>document.getElementById("go").onclick = () => {};</script></head><button id="go">Go</button>',
    );
    assert.deepEqual(busy.map(([text]) => text), ['Error: no']);
    assert.ok(written < 5, `${written} messages`); // The browser reports the mistake in the second page.
    assert.match(early[0][0], /^TypeError: /);
    assert.equal(early[0][1], 'The code looks for #go before it is on the page. Run it after the HTML.');
  });

  test('a button that stays disabled is mentioned, and never clicked', async () => {
    const notes = await page.evaluate(async (all) => {
      const { testPage } = await import('/js/pages.js');
      const reports = [];
      for (const html of all) reports.push(await testPage(html));
      return reports.map(({ problems, notes: remarks }) => [problems, remarks]);
    }, ['', 'reset.disabled = false;', 'reset.disabled = false; setTimeout(() => { reset.disabled = true; }, 100);'].map((more) => `<!doctype html><p id="n">0</p><button id="start">Start</button><button id="reset" disabled>Reset</button>
      <script>
        const start = document.getElementById('start'), reset = document.getElementById('reset');
        let past = [];
        start.onclick = () => { past.push(1); document.getElementById('n').textContent = past.length; ${more} };
        reset.onclick = () => { past.pop().toFixed(); reset.disabled = !past.length; };
      </script>`));
    assert.deepEqual(notes, [[[], ['“Reset” could never be clicked, because it stayed disabled.']], [[], []], [[], []]]);
  });

  test('typing and clicking are like those of a person', async () => {
    const [lists, brief, echo, picky] = await tryOut(
      `<!doctype html><select id="kind"><option>Fruit<option>Nothing</select><select id="thing"><option>Apple<option>Pear</select><script>
        document.getElementById('kind').onchange = () => { document.getElementById('thing').replaceChildren(); };
      </script>`,
      `<!doctype html><p id="box"><input id="a"> <input id="b"></p><script>
        const box = document.getElementById('box');
        for (const id of ['a', 'b']) {
          const input = document.getElementById(id);
          input.onchange = () => {
            box.replaceChildren();
            setTimeout(() => { box.append(input); }, 500);
          };
          input.oninput = input.onkeydown = input.onkeyup = () => { input.parentElement.title = 'Typing'; };
        }
      </script>`,
      `<!doctype html><input id="field"><p id="echo"></p><script>
        document.getElementById('field').addEventListener('input', ({ data }) => { document.getElementById('echo').textContent += data; });
      </script>`,
      `<!doctype html><button id="b">One</button><p id="n"></p><script>
        const b = document.getElementById('b');
        let busy = false;
        const done = () => { busy = b.disabled = false; };
        for (const type of ['pointerdown', 'click']) {
          b.addEventListener(type, () => {
            if (type === 'click') return;
            if (busy) nobodyCanDoThis();
            busy = b.disabled = true;
            setTimeout(done, 900);
          });
        }
      </script>`,
    );
    assert.deepEqual([lists, brief, echo, picky], [[], [], [], []]);
  });

  test('words that get onto a page by mistake are found', async () => {
    const [list, drawn, told, best, quiz] = await tryOut(
      "<!doctype html><ul id=\"list\"></ul><script>list.innerHTML = [{ name: 'Tea' }].map((item) => '<li>Buy <b>' + item.title + '</b> today</li>').join('');</script>",
      "<!doctype html><canvas></canvas><button>Go</button><script>let score; const pen = document.querySelector('canvas').getContext('2d'); document.querySelector('button').onclick = () => { score += 1; pen.fillText('Score: ' + score, 9, 20); };</script>",
      "<!doctype html><button>Finish</button><script>document.querySelector('button').onclick = () => alert('You got ' + ({}).points + ' points');</script>",
      "<!doctype html><p id=\"best\"></p><button>Play</button><script>best.textContent = 'Best: ' + localStorage.getItem('best'); document.querySelector('button').onclick = () => { localStorage.setItem('best', 5); };</script>",
      "<!doctype html><p>What is typeof x?</p><button>number</button><script>document.querySelector('button').onclick = ({ target }) => { target.textContent = target.textContent === 'number' ? 'undefined' : 'number'; };</script>",
    );
    assert.deepEqual([list, drawn, told, best].map((problems) => problems.map(([text]) => text)), [
      ['The page shows “undefined”, as in “Buy undefined today”'], ['The page shows “NaN”, as in “Score: NaN”'], ['The page shows “undefined”, as in “You got undefined points”'],
      ['The page shows “null”, as in “Best: null”'],
    ]);
    assert.deepEqual(quiz, [], 'here the word is meant to be there');
  });

  test('a mistake that needs a click anywhere, or a timer that never stops, is found', async () => {
    const timer = (end) => `<!doctype html><button id="go">Start</button><p id="left">30</p><script>
      let left = 30, clock;
      const go = document.getElementById('go');
      go.onclick = () => { clearInterval(clock); left = 30; clock = setInterval(() => { document.getElementById('left').textContent = --left; if (left <= 0) { ${end} alert('Time is up!'); } }, 1000); };
    </script>`;
    const [anywhere, again, good] = await tryOut(
      '<!doctype html><p>Click anywhere</p><script>let n = 0; document.addEventListener("click", () => { if (++n === 5) burst(); });</script>',
      timer(''),
      timer('clearInterval(clock);'),
    );
    assert.match(anywhere.join(), /burst is not defined/);
    assert.deepEqual(again.map(([text]) => text), ['The message “Time is up!” opens again and again']);
    assert.match(again[0][1], /comes back because the condition at line \d+ stays true: `left <= 0`/);
    assert.deepEqual(good, []);
  });

  test('thinking without an opening tag is not taken for the answer', async () => {
    const reply = await ask('An untagged one');
    assert.equal(await reply.locator('.prose').innerText(), 'It is 4.');
    assert.match(await reply.locator('details.aside summary').innerText(), /^Thought for/);
    assert.match(await reply.locator('.aside-text').textContent(), /^Two and two make four\.\s*$/);
  });

  test('code can use variables it has not declared, and numbers are printed as they are', async () => {
    const outputs = await page.evaluate(async () => {
      const { Runner } = await import('/js/runner.js');
      const runner = new Runner();
      const codes = ['lines = [1, 2]; size = 3; number = 4; lines.length + size + number', 'console.log(0.1 + 0.2)', '[0.5, 1e21, -0, 1 / 3]'];
      const results = [];
      for (const code of codes) results.push((await runner.run(code)).output);
      return results;
    });
    assert.deepEqual(outputs, ['9', '0.30000000000000004\n(0.30000000000000004 is 0.3, apart from the tiny rounding errors that computers make.)', '[0.5, 1e+21, 0, 0.3333333333333333]']);
  });

  test('code that changes a const works, and the digits of a number are not taken for those of a text', async () => {
    const results = await page.evaluate(async () => {
      const { Runner } = await import('/js/runner.js');
      const runner = new Runner();
      const codes = [
        'const total = 0;\nfor (const n of [1, 2, 3]) total += n;\nconsole.log(total);',
        'const digits = 1101;\nlet n = 0;\nfor (let i = 0; i < digits.length; i++) n++;\nconsole.log(n);',
        'console.log([1, 2].length, "abc".length, String(1101).length, [[1], [2, 3]].flat().length)',
      ];
      const results = [];
      for (const code of codes) results.push(await runner.run(code));
      return results.map(({ ok, output }) => [ok, output]);
    });
    assert.deepEqual(results, [
      [true, '6'],
      [false, 'TypeError: 1101 is a number, so it has no length. Make a text of it first: String(1101)'],
      [true, '2 3 4 3'],
    ]);
  });

  test('code rounds as people do on paper, and it is said where plain JavaScript would not', async () => {
    const results = await page.evaluate(async () => {
      const { Runner } = await import('/js/runner.js');
      const runner = new Runner();
      const codes = [
        'const tiles = Math.ceil(4.2 * 3.6 / (0.3 * 0.3));\nconsole.log(tiles);',
        '(new Date(2024, 0, 15).getDate() * 12.3 / 100).toFixed(2)', // Dates and rounding in one.
        'console.log((2.5).toFixed(1), Math.floor(7.9));',
        'const corrected = Math.ceil(2.1); corrected',
        'let sum = 0;\nfor (let i = 0; i < 2e7; i++) sum += Math.floor(i / 3);\nsum',
      ];
      const results = [];
      for (const code of codes) results.push(await runner.run(code));
      return results.map(({ ok, output }) => [ok, output]);
    });
    const note = (what) => `\n(Without a correction, JavaScript gives ${what} here, because of the tiny rounding errors that computers make.)`;
    assert.deepEqual(results, [[true, `168${note('169 instead of 168')}`], [true, `1.85${note('1.84 instead of 1.85')}`], [true, '2.5 7'], [true, '3'], [true, '66666656666667']]);
  });

  test('code gets the same day of the week west and east of London', async () => {
    for (const timezoneId of ['America/New_York', 'Asia/Tokyo']) {
      const context = await browser.newContext({ timezoneId });
      const there = await context.newPage();
      await there.goto(url);
      const outputs = await there.evaluate(async () => {
        const { Runner } = await import('/js/runner.js');
        const runner = new Runner();
        const codes = ['console.log(new Date("1969-07-20").getDay())', 'new Date(1969, 6, 20)', 'new Date("2024-07-20T15:00:00Z").getHours()'];
        const results = [];
        for (const code of codes) results.push((await runner.run(code)).output);
        return results;
      });
      await context.close();
      assert.deepEqual(outputs, ['0\n(In getDay(), 0 is Sunday.)', '1969-07-20T00:00:00.000Z (Sun Jul 20 1969)', timezoneId === 'Asia/Tokyo' ? '0' : '11']);
    }
  });

  test('a page that cannot be fixed is not called good', async () => {
    const reply = await ask('Make something hopeless');
    assert.match(await reply.innerText(), /nothing is not defined/);
    assert.match(await reply.locator('.tag').innerText(), /Page tested: it (still )?has a problem/);
    const asked = ollama.log.filter(({ path }) => path === '/api/chat').slice(-3).map(({ body }) => body.messages.at(-1).content);
    assert.equal(new Set(asked).size, 3, 'the same question would only get the same answer');
    assert.match(asked[0], /It is never declared\.[\s\S]+OLD:[\s\S]+NEW:/);
    assert.match(asked[1], /did not change anything[\s\S]+every function that has to change[\s\S]+OLD:[\s\S]+NEW:/);
    assert.match(asked[2], /the complete corrected page/);
  });

  test('everything can be read, whatever is open', async () => {
    const look = async (what) => assert.deepEqual(await unreadable(), [], what);
    await look('the start');
    for (const question of ['Make something broken', 'Make something hopeless', 'Just guess', 'What is the sum?', 'Let it differ', 'Please think', 'This will fail', 'Make one with a dead button']) {
      const reply = await ask(question);
      await reply.locator('details').evaluateAll((parts) => parts.forEach((part) => { part.open = true; }));
      await look(question);
    }
    assert.match(await page.locator('.reply .tag').last().innerText(), /1 remark[\s\S]+stayed disabled[\s\S]+Ask for a fix/);
    await page.locator('.reply').last().getByText('Open page').click();
    await look('a page beside the chat');
    await page.click('#open-sidebar');
    await look('the list of chats over it');
    await page.click('#open-settings');
    await look('the settings');
    await page.keyboard.press('Escape');
    await page.selectOption('#model', '');
    await look('the choice of a model');
  });

  test('jumping to a word far up in the chat does not move the app out of its place', async () => {
    for (let i = 0; i < 5; i++) await ask('Show me markdown');
    const places = await page.evaluate(() => [...document.querySelectorAll('.message')].map((message) => {
      message.scrollIntoView();
      return [scrollY, document.body.scrollTop, document.querySelector('.top').getBoundingClientRect().top];
    }));
    assert.equal(places.length, 10);
    assert.deepEqual(places.filter((place) => place.some(Boolean)), []);
  });

  test('what a model writes cannot run in the app', async () => {
    const reply = await ask('Show me markdown');
    assert.equal(await reply.locator('table td').count(), 4);
    assert.equal(await reply.locator('script, img, a[href^="javascript"]').count(), 0);
    assert.doesNotMatch(await page.title(), /hacked/);
  });

  test('an answer that nobody could read does not stop the app', async () => {
    const reply = await ask('Something nested');
    const look = async () => {
      assert.match(await reply.locator('.prose').innerText(), /^Here it comes\.\s+(?:> - ){50}/);
      assert.equal(await reply.locator('.note').innerText(), 'The model began repeating itself, so it was stopped.');
    };
    await look();
    await page.reload();
    await page.waitForSelector('.message:last-child .message-actions');
    await look();
    assert.match(await (await ask('And now?')).innerText(), /You said: And now/);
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
  });

  test('an answer can be stopped, and the chat goes on', async () => {
    await page.fill('#question', 'A slow one');
    await page.press('#question', 'Enter');
    await page.waitForFunction(() => /Word 5\./.test(document.querySelector('.reply .prose')?.textContent));
    await page.click('#stop');
    await page.waitForSelector('.message:last-child .message-actions');
    const reply = await ask('Still there?');
    assert.match(await reply.innerText(), /You said: Still there\?/);
  });
});

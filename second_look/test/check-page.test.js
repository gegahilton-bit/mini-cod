// Runs scripts/check-page.mjs on small sites, the way a person or an assistant would. Needs Chrome, Edge or Chromium.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PLACE, fileAt, nameOf, putTogether } from '../scripts/page-files.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/check-page.mjs', import.meta.url));
const home = mkdtempSync(path.join(tmpdir(), 'check-page-'));
after(() => rmSync(home, { recursive: true, force: true }));

// Another site, which pages must not get to.
const arrived = [];
const elsewhere = http.createServer((request, response) => {
  arrived.push(request.url);
  response.end();
});
await new Promise((resolve) => { elsewhere.listen(0, '127.0.0.1', resolve); });
after(() => elsewhere.close());
const ELSEWHERE = `http://127.0.0.1:${elsewhere.address().port}`;

/** Writes files, given as { 'js/app.js': 'code' }, and returns the folder they are in. */
function write(name, files) {
  const folder = path.join(home, name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), text);
  }
  return folder;
}

const run = (...args) => new Promise((resolve) => {
  execFile(process.execPath, [SCRIPT, ...args], { env: { ...process.env, TMPDIR: home } }, (error, text) => resolve({ code: error?.code ?? 0, text }));
});

const page = (body, head = '') => `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Test</title>${head}</head>\n<body>\n${body}\n</body>\n</html>\n`;
const COUNTER = '<button id="more">More</button> <p id="count">0</p>';
const count = (step) => `let n = 0;\ndocument.getElementById('more').addEventListener('click', () => {\n  n += 1;\n  document.getElementById('count').textContent = ${step};\n});\n`;
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><circle cx="4" cy="4" r="4"/></svg>';
const FINE = 0;
const WRONG = 1;
const UNTESTED = 2;

/** Each site has its files, the arguments, the number it has to end with, what has to be said and what must not be. */
const sites = {
  'a page with its own files next to it': {
    files: {
      'site/index.html': page(`<img src="img/logo%201.svg" alt="">${COUNTER}<p id="words"></p><script src='js/app.js'></script>`, '<LINK REL=stylesheet HREF=css/style.css>'),
      'site/css/style.css': '@import "../../shared/base.css";\nbody { background: url( "../img/logo 1.svg" ); }',
      'shared/base.css': 'button { color: green; }',
      'site/img/logo 1.svg': LOGO,
      'site/js/app.js': `${count('n')}fetch('data/words.json', { credentials: 'include' }).then((answer) => answer.json()).then(([word]) => { document.getElementById('words').textContent = word.toUpperCase(); });`,
      'site/data/words.json': '["one"]',
    },
    open: 'site', code: FINE, says: [/^No problems found in index\.html\./, /does not work when the file is opened with a double click/],
  },
  'a mistake in a script next to the page': {
    files: { 'index.html': page(`${COUNTER}<script src="app.js"></script>`), 'app.js': `const words = ['a', 'b'];\n${count('words[n].toUpperCase()')}` },
    code: WRONG, says: [/^index\.html has a problem:/, /TypeError: .*undefined/, /\n {3}app\.js, line 5: document\.getElementById\('count'\)/], not: [/double click/],
  },
  'a script that cannot be read': {
    files: { 'index.html': page(`${COUNTER}<script src="app.js"></script>`), 'app.js': 'let a = 1;\nlet b = ;\n' },
    code: WRONG, says: [/SyntaxError/, /app\.js, line 2: let b = ;/, /ignores the whole script/],
  },
  'code that has the end of a script in a text': {
    files: { 'index.html': page(`${COUNTER}<script src="app.js"></script>`), 'app.js': `const text = '</script><!-- <script>';\nif (text.length !== 22) missing();\n${count('text.length + n')}` },
    code: FINE,
  },
  'scripts that wait for the page': {
    files: {
      'index.html': page(`${COUNTER}<p id="late"></p>`, '<script defer src="lib.min.js"></script><script src="first.js"></script><script src="app.js" defer></script>'),
      'lib.min.js': 'window.double=(n)=>2*n;',
      'first.js': 'if (window.double || document.body) missing();',
      'app.js': count('double(n)'),
    },
    code: FINE,
  },
  'a script that waits for a module': {
    files: {
      'index.html': page(`${COUNTER}<script type="module">import { double } from './double.js'; window.double = double;</script><script defer src="app.js"></script>`),
      'double.js': 'export const double = (n) => 2 * n;',
      'app.js': `const twice = double;\n${count('twice(n) + (n > 2 ? lost : 0)')}`,
    },
    code: WRONG, says: [/ReferenceError: lost is not defined/, /app\.js, line 5: /, /never declared/], not: [/double is not defined/],
  },
  'modules that ask for modules': {
    files: {
      'site/index.html': page(COUNTER, '<script type="module" src="./js/main.js"></script>'),
      'site/js/main.js': `import { words } from './parts/words.js';\nimport { small } from '/js/small.js';\n${count('small(words[n])')}`,
      'site/js/parts/words.js': "export * from '../../../shared/words.js';\n",
      'site/js/small.js': '\n\nexport const small = (word) =>\n  word.toLowerCase();\n',
      'shared/words.js': "export const words = ['A', 'B', 'C'];\n",
    },
    open: 'site', code: WRONG, says: [/TypeError: .*undefined/, /js\/small\.js, line 4: word\.toLowerCase\(\);/, /double click/],
  },
  'a module that does not exist': {
    files: { 'index.html': page(COUNTER, '<script type="module" src="js/main.js"></script>'), 'js/main.js': "import { x } from './lost.js';\n" },
    code: WRONG, says: [/It needs a file that does not exist: js\/lost\.js\n {3}There is no such file/],
  },
  'a name that only a module knows': {
    files: { 'index.html': page('<button onclick="start()">Start</button>', '<script type="module" src="main.js"></script>'), 'main.js': "\nfunction start() { document.body.append('!'); }\n" },
    code: WRONG, says: [/ReferenceError: start is not defined/, /It is declared at main\.js, line 2, but nothing outside of a module can see its names\. Export it/],
  },
  'a loop that never ends in a module': {
    files: {
      'index.html': page(COUNTER, '<script type="module" src="main.js"></script>'),
      'main.js': "document.getElementById('more').onclick = () => {\n  let n = 1;\n  while (n > 0) {\n    n += 1;\n  }\n};\n",
    },
    code: WRONG, says: [/A loop never ends/, /main\.js, line 3: while \(n > 0\) \{/],
  },
  'code that the guard for loops cannot reach': {
    files: { 'index.html': page('<button onclick="while (true) {}">Go</button>') },
    code: WRONG, says: [/The page stops responding after a click on “Go”/, /line 5: <button onclick/],
  },
  'a page that never lets go': {
    files: { 'index.html': page('<p>Hello</p><script>/^(a+)+$/.test(`${"a".repeat(40)}!`);</script>') },
    code: WRONG, says: [/The page stops responding as soon as it opens/],
  },
  'a very long page': {
    files: { 'index.html': page(`${COUNTER}<script>${count('n')}</script><!-- ${'x'.repeat(3e6)} -->`) },
    code: FINE, says: [/tried out: 1 button/],
  },
  'workers from files': {
    files: {
      'index.html': page(`${COUNTER}<p id="sums"></p><script src="app.js"></script>`),
      'app.js': `${count('n')}for (const [name, type] of [['work/old.js', 'classic'], ['work/new.js', 'module']]) {
  const worker = new Worker(name, { type });
  worker.onmessage = ({ data }) => {
    document.getElementById('sums').textContent += data;
    if (document.getElementById('sums').textContent.length === 6) throw new TypeError('all is well with the workers');
  };
  worker.postMessage(20);
}`,
      'work/old.js': "importScripts('add.js');\nonmessage = async ({ data }) => postMessage(add(data, Number(await (await fetch('ten.txt')).text())) + 'a,');\n",
      'work/add.js': 'const add = (a, b) => a + b;\n',
      'work/ten.txt': '10',
      'work/new.js': "import { add } from './add.mjs';\nonmessage = ({ data }) => postMessage(add(data, 10));\n",
      'work/add.mjs': 'export const add = (a, b) => a + b;\n',
    },
    code: WRONG, says: [/^index\.html has a problem:/, /all is well with the workers/, /double click/],
  },
  'what only pages on a server have': {
    files: {
      'index.html': page(`<object data="logo.svg" type="image/svg+xml"></object><p id="log"></p><script src="app.js"></script>`),
      'logo.svg': LOGO,
      'app.js': `const log = (word) => {
  document.getElementById('log').textContent += word;
  if (document.getElementById('log').textContent.length === 9) throw new TypeError('all is well with storage and cache');
};
const wish = indexedDB.open('notes', 1);
wish.onupgradeneeded = () => wish.result.createObjectStore('notes').put('one', 1);
wish.onsuccess = () => { wish.result.transaction('notes').objectStore('notes').get(1).onsuccess = (event) => log(event.target.result); };
navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => caches.match('data.txt')).then((found) => found.text()).then(log);
crypto.subtle.digest('SHA-256', new Uint8Array(3)).then(() => log('new'));
`,
      'data.txt': 'two',
      'sw.js': "addEventListener('install', (event) => event.waitUntil(caches.open('v1').then((cache) => cache.addAll(['./', 'data.txt', 'logo.svg']))));\n",
    },
    code: WRONG, says: [/^index\.html has a problem:/, /all is well with storage and cache/],
  },
  'a page that talks to a server': {
    files: { 'index.html': page(`${COUNTER}<script>${count('n')}new WebSocket('wss://no-such-site.example/room').onmessage = ({ data }) => document.body.append(data);</script>`) },
    code: FINE, says: [/could not load anything from no-such-site\.example, so what depends on that was not tested/],
  },
  'a page that sends something to another site': {
    files: {
      'index.html': page(`${COUNTER}<script src="app.js"></script>`),
      'app.js': `${count('n')}const send = (way) => \`${ELSEWHERE}/\${way}\`;
document.head.insertAdjacentHTML('beforeend', \`<link rel="prerender" href="\${send('prerender')}"><link rel="prefetch" href="\${send('prefetch')}">\`);
fetch(send('fetch'), { mode: 'no-cors' }).catch(() => {});
parent.fetch(send('parent'), { mode: 'no-cors' }).catch(() => {});
new Worker('worker.js').postMessage(send('worker'));
document.getElementById('more').addEventListener('click', () => { if (n > 1) location.href = send('address'); });
`,
      'worker.js': "onmessage = ({ data }) => fetch(data, { mode: 'no-cors' }).catch(() => {});\n",
    },
    code: FINE, says: [/could not load anything from 127\.0\.0\.1/],
  },
  'files that are not there': {
    files: {
      'index.html': page(`${COUNTER}<script src="app.js"></script>`, '<link rel="stylesheet" href="css/style.css">'),
      'css/style.css': 'body { background: url(../img/none.png); }',
      'app.js': `${count('n')}fetch('/api/save', { method: 'POST', body: '1' }).catch(() => {});\nfetch('.secret').catch(() => {});\n`,
      '.secret': 'not for pages',
    },
    code: WRONG, says: [/has 3 problems/, /not exist: img\/none\.png\n/, /It sends data to \/api\/save, but there is nothing that takes it\n/, /not exist: \.secret\n/, /If a server makes it/],
  },
  'a picture that cannot be shown': {
    files: { 'index.html': page(`<img src="logo.svg" alt="">${COUNTER}<script>${count('n')}</script>`), 'logo.svg': LOGO.replace(/ xmlns="[^"]+"/, '') },
    code: WRONG, says: [/The browser cannot show the picture logo\.svg/, /xmlns=/], not: [/does not exist/],
  },
  'things to know about a page that works': {
    files: {
      'index.html': page(`<a href="about.html">About</a> <a href="team.html?a=1#b">Team</a> <a href="/prices">Prices</a>${COUNTER}<script src="app.js"></script>`,
        '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">'),
      'about.html': page('<p>About</p>'),
      'app.js': count('n'),
    },
    code: FINE, says: [/The link to team\.html leads nowhere/, /The test left out its Content-Security-Policy/], not: [/about\.html/, /prices/],
  },
  'a library that cannot be reached': {
    files: { 'index.html': page('<div id="app"></div>', '<script src="https://no-such-site.example/lib.js"></script><script>const app = Lib.start();</script>') },
    code: UNTESTED, says: [/could only be tested in part/, /could not load anything from no-such-site\.example/],
  },
  'a page that puts another in its place': {
    files: { 'index.html': page("<script>onload = () => { document.open(); document.write('<p>New</p>'); document.close(); };</script>") },
    code: UNTESTED, says: [/could only be tested in part/, /It gave no answer after that/],
  },
  'a page with a name of its own': {
    files: { 'Größe & more (1)/preview.html': page(`${COUNTER}<script src="app.js"></script>`), 'Größe & more (1)/app.js': count('n') },
    open: 'Größe & more (1)/preview.html', code: FINE, says: [/No problems found in preview\.html/],
  },
  'a project that has to be built': {
    files: { 'index.html': page('<div id="root"></div><script type="module" src="/src/main.tsx"></script>'), 'src/main.tsx': 'const x: number = 1;' },
    code: UNTESTED, says: [/not a finished page.* build it/],
  },
  'several pages': {
    files: { 'a.html': page('<p>A</p>'), 'b.html': page('<p>B</p><script>let b = ;</script>') },
    open: ['a.html', 'b.html', 'c.html'], code: WRONG, says: [/No problems found in a\.html[\s\S]+\n\nb\.html has a problem[\s\S]+\n\nThere is no file .+c\.html/],
  },
  'something else than a page': { files: { 'app.js': '' }, open: 'app.js', code: UNTESTED, says: [/not a finished page/] },
  'a page on the web': { files: {}, open: ['https://example.com/'], code: UNTESTED, says: [/Only pages in files/] },
  'nothing at all': { files: {}, open: [], code: UNTESTED, says: [/^Usage: /] },
};

const isMissing = /There is no Chrome/.test((await run(path.join(write('first', { 'index.html': page('<p>Hello</p>') }), 'index.html'))).text);

describe('the page test on the command line', { skip: isMissing ? 'There is no browser here' : false }, () => {
  // Several at a time, because each takes about five seconds.
  const waiting = Object.entries(sites).map(([name, site], index) => {
    const folder = write(String(index), site.files);
    const args = [site.open ?? 'index.html'].flat().map((file) => (/^https?:/.test(file) ? file : path.join(folder, file)));
    let finish;
    const result = new Promise((resolve) => { finish = resolve; });
    it(name, async () => {
      const { code, text } = await result;
      for (const pattern of site.says ?? []) assert.match(text, pattern);
      for (const pattern of site.not ?? []) assert.doesNotMatch(text, pattern);
      assert.equal(code, site.code, text);
    });
    return { args, finish };
  });
  for (let worker = 0; worker < Math.max(2, Math.min(6, cpus().length)) && !isMissing; worker++) {
    (async () => {
      while (waiting.length) {
        const { args, finish } = waiting.shift();
        finish(await run(...args));
      }
    })();
  }
  it('leaves nothing behind, and lets nothing out', () => {
    assert.deepEqual(readdirSync(home).filter((name) => /second-look|chrom/i.test(name)), []);
    assert.deepEqual(arrived, []);
  });
});

it('only files around the page can be asked for', () => {
  const folder = write('around', { 'a/b/c/d/index.html': '', 'a/b/c/d/x.js': '', 'a/b/c/x.js': '', 'a/x.js': '', 'x.js': '', 'a/b/c/d/.env': '', 'a/b/c/d/.git/config': '' });
  const inside = path.join(folder, 'a/b/c/d');
  const find = (address) => path.relative(folder, fileAt(address, inside) || folder).split(path.sep).join('/');
  assert.equal(find(`${PLACE}x.js`), 'a/b/c/d/x.js');
  assert.equal(find(PLACE), 'a/b/c/d/index.html');
  assert.equal(find('/3/2/x.js'), 'a/b/c/x.js');
  assert.equal(find('/x.js'), 'a/b/c/d/x.js', 'the nearest one counts');
  for (const address of ['/3/x.js', '/y.js', `${PLACE}.env`, `${PLACE}.git/config`, `${PLACE}..%2F..%2F..%2F..%2Fx.js`, `${PLACE}..%5Cx.js`, `${PLACE}%00`, `${PLACE}%`, `${PLACE}b`]) assert.equal(find(address), '', address);
  assert.equal(nameOf(`${PLACE}img/a%20b.png`), 'img/a b.png');
  assert.equal(nameOf('/3/x.js'), '../../x.js');
  assert.equal(nameOf('/x%.js'), '/x%.js');
});

it('each line of a page that was put together is known by its file', () => {
  const source = '<!doctype html>\r\n<!-- <script src="a.js"></script> -->\r\n<link rel="stylesheet" href="a.css"><p>1</p>\r\n<script src="a.js" id="x"></script>\r\n<p>2</p>\r\n<script defer src="b.js"></script>\r\n<p>3</p>';
  const folder = write('lines', { 'index.html': source, 'a.css': 'p {\n  color: red;\n}\n', 'a.js': '\uFEFFlet a = 1;\nlet b = 2;', 'b.js': 'let c = 3;\n' });
  const { html, placeOf } = putTogether(path.join(folder, 'index.html'));
  const where = (text) => Object.values(placeOf(html.slice(0, html.indexOf(text)).split('\n').length)).join(':');
  const expected = { '<!-- <script src="a.js">': 'index.html:2', 'color: red': 'a.css:2', '<p>1': 'index.html:3', '<script id="x">': 'index.html:4', 'let a': 'a.js:1', 'let b': 'a.js:2', '<p>2': 'index.html:5', '<p>3': 'index.html:7', 'let c': 'b.js:1' };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((text) => [text, where(text)])), expected);
  assert.equal(html.match(/let a/g).length, 1, 'what is in a comment stays there');
  assert.ok(html.indexOf('let c') > html.indexOf('<p>3'), 'what waits for the page comes last');
});

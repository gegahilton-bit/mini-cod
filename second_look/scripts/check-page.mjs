#!/usr/bin/env node
// Tests web pages from the command line, the way the app does it: opens them in a browser, uses their buttons
// and keys, plays them in fast motion and says what goes wrong. It needs Node 18+ and Chrome, Edge or Chromium.
//
//   node scripts/check-page.mjs page.html
//
// It ends with 0 if nothing went wrong, with 1 if something did, and with 2 if not all of it could be tested.

import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, rmdirSync, statSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { SILENT, WHERE, describeTried } from '../app/js/page-report.js';
import { count, listOf } from '../app/js/text.js';
import { PLACE, fileAt, nameOf, putTogether } from './page-files.mjs';

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const START_TIME = 30000; // For the browser to open, in ms.
const TEST_TIME = 90000; // The test itself takes 5 to 20 seconds.

// ---------------------------------------------------------------- the server

const TYPES = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', wasm: 'application/wasm',
};
const typeOf = (file) => TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';

// The test itself is at 127.0.0.1 and the page at localhost. For the browser these are two sites, so the page can have all that
// pages on a server have, and still cannot reach the test. If it hangs, the test goes on.
const RUNNER = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Page test</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/css/app.css">
<body>
<script type="module">
import { testPage } from '/js/pages.js';
const { html, base, files } = await (await fetch('/task')).json();
document.head.append(Object.assign(document.createElement('base'), { href: base }));
const result = await testPage(html, { files, isElsewhere: true }).catch((error) => ({ failed: String(error?.stack ?? error) }));
await fetch(location.origin + '/result', { method: 'POST', body: JSON.stringify(result) });
</script>`;

// This takes the place of the app's preview.html. There, a page is a data: address, for the sake of Safari. Those have no files
// around them, and Chrome does not open long ones. So here the page goes back to the server first, and gets its real name.
const PREVIEW = (address) => `<!doctype html>
<meta charset="utf-8">
<title>Preview</title>
<style>html, body, iframe { display: block; width: 100%; height: 100%; margin: 0; border: 0; }</style>
<body>
<script>
addEventListener('message', async ({ source, data }) => {
  if (source !== parent || typeof data?.html !== 'string') return;
  const frame = document.createElement('iframe');
  frame.src = ${JSON.stringify(address)};
  await fetch(frame.src, { method: 'POST', body: data.html });
  document.body.replaceChildren(frame);
});
parent.postMessage({ from: 'page', type: 'ready' }, '*');
</script>`;

/** What pages may load: the same as in the app, and the files around them. For the second header, see server.js. */
const [, POLICY] = /content="(default-src [^"]+)"/.exec(readFileSync(path.join(APP, 'preview.html'), 'utf8'));
const policyFor = (site) => ({
  'Content-Security-Policy': `${POLICY.replace(/\b(script|style|font|img|media|connect|frame|worker)-src/g, `$& ${site}`)}; object-src ${site}`,
  'Connection-Allowlist': `(${[site, ...new Set(POLICY.match(/https:\/\/[\w.-]+/g))].map((allowed) => `"${allowed}/*"`).join(' ')});redirects=allow`,
});

const linesIn = (text) => text.split('\n').length;

async function textOf(request) {
  let text = '';
  for await (const part of request.setEncoding('utf8')) text += part;
  return text;
}

/**
 * Serves the test at 127.0.0.1, and the page with the files around it at localhost. `started` and `result` resolve once the browser
 * has asked for the page and once it is done. `missing` has the addresses that lead nowhere, each with whether data was sent there.
 * `asked()` tells whether the page's code has asked for files.
 */
async function serve(page, { html, scripts }) {
  const folder = path.dirname(page);
  const address = PLACE + encodeURIComponent(path.basename(page));
  const missing = new Map();
  let prepared = '';
  let hasPreview = false;
  let asked = false;
  const events = {};
  const [started, result] = ['started', 'result'].map((name) => new Promise((resolve) => { events[name] = resolve; }));

  const answer = async (request, response) => {
    const { method, headers } = request;
    const { port } = server.address();
    const site = `http://localhost:${port}`;
    const [pathname] = request.url.split('?');
    const send = (type, text, more) => response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, ...more }).end(text);
    const sendFile = (file, more) => {
      response.writeHead(200, { 'Content-Type': typeOf(file), 'Content-Length': statSync(file).size, ...more });
      if (method === 'HEAD') response.end();
      else pipeline(createReadStream(file), response, () => {}); // If it cannot be read, the browser says so.
    };
    response.setHeader('Cache-Control', 'no-store');

    if (headers.host === `127.0.0.1:${port}`) {
      const file = path.join(APP, pathname);
      if (pathname === '/') {
        send(TYPES.html, RUNNER);
      } else if (pathname === '/task') {
        events.started(true);
        send(TYPES.json, JSON.stringify({ html, base: site + address, files: [address, ...scripts.keys()].map((name) => site + name) }));
      } else if (pathname === '/result') {
        events.result(JSON.parse(await textOf(request)));
        response.writeHead(204).end();
      } else if (file.startsWith(APP) && existsSync(file)) {
        sendFile(file);
      } else {
        response.writeHead(404).end();
      }
      return;
    }

    if (headers.host !== `localhost:${port}`) {
      response.writeHead(403).end();
      return;
    }
    const policy = policyFor(site);
    const isSent = !/^(GET|HEAD)$/.test(method) || Boolean(headers.upgrade);
    const script = scripts.get(pathname);
    const file = fileAt(pathname, folder);
    if (pathname === `${PLACE}preview.html` && !hasPreview) { // After that, it is a page of that name.
      hasPreview = true;
      send(TYPES.html, PREVIEW(address), policy);
    } else if (pathname === address && !prepared) {
      prepared = await textOf(request);
      response.writeHead(204).end();
    } else {
      asked ||= !isSent && headers['sec-fetch-dest'] === 'empty';
      if (isSent || !file) {
        missing.set(pathname, isSent);
        response.writeHead(isSent ? 405 : 404).end();
      } else if (pathname === address) {
        send(TYPES.html, prepared, policy);
      } else if (script) {
        // Its lines get the numbers that they have in the page, where the test looks them up.
        send(TYPES.js, '\n'.repeat(script.first - 1 + linesIn(prepared) - linesIn(html)) + script.code, policy);
      } else {
        sendFile(file, policy);
      }
    }
  };
  const server = http.createServer((request, response) => { answer(request, response).catch(() => response.destroy()); });
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  return {
    address: `http://127.0.0.1:${server.address().port}/`,
    started,
    result,
    missing,
    asked: () => asked,
    close() {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

// ---------------------------------------------------------------- the browser

const PROGRAMS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'];
const DOWNLOADED = /^(chrome|chrome\.exe|chrome-headless-shell|chrome-headless-shell\.exe|headless_shell|Chromium|Google Chrome for Testing)$/;

/** Browsers of the Chrome family on this computer. CHROME_PATH comes first, and last what Playwright or Puppeteer once downloaded. */
function* browsers() {
  const { env, platform } = process;
  const home = homedir();
  if (env.CHROME_PATH) yield env.CHROME_PATH;
  if (platform === 'darwin') {
    for (const name of ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Brave Browser']) {
      for (const folder of ['/Applications', path.join(home, 'Applications')]) yield path.join(folder, `${name}.app/Contents/MacOS/${name}`);
    }
  } else if (platform === 'win32') {
    for (const name of ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe']) {
      for (const folder of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) if (folder) yield path.join(folder, name);
    }
  } else {
    for (const name of PROGRAMS) for (const folder of (env.PATH ?? '').split(path.delimiter)) if (folder) yield path.join(folder, name);
  }
  const caches = [env.LOCALAPPDATA, path.join(home, '.cache'), path.join(home, 'Library/Caches')].filter(Boolean);
  const kept = caches.flatMap((folder) => [path.join(folder, 'ms-playwright'), path.join(folder, 'puppeteer')]);
  for (const folder of [env.PLAYWRIGHT_BROWSERS_PATH, ...kept, '/opt/pw-browsers']) if (folder) yield* programsIn(folder, 6);
}

function* programsIn(folder, depth) {
  let entries = [];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch { /* There is no such folder. */ }
  for (const entry of entries) {
    const place = path.join(folder, entry.name);
    if (entry.isDirectory() && depth) yield* programsIn(place, depth - 1);
    else if (DOWNLOADED.test(entry.name)) yield place;
  }
}

/**
 * Opens an address in a browser that nobody sees. Returns { ended, stop }, where `ended` resolves to what it said last.
 * The two extra pipes are not used. They tell the browser to end when this program does, whatever may have happened to it.
 */
function open(program, address, extra) {
  const profile = mkdtempSync(path.join(tmpdir(), 'second-look-'));
  const child = spawn(program, [
    '--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--site-per-process', '--enable-unsafe-swiftshader', '--mute-audio', '--window-size=1280,900',
    '--remote-debugging-pipe', ...extra, address,
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  let said = '';
  child.stderr.on('data', (data) => { said = (said + data).slice(-4000); });
  for (const pipe of child.stdio) pipe?.on('error', () => {});
  const ended = new Promise((resolve) => {
    child.once('error', (error) => resolve(error.message));
    child.once('close', () => resolve(said.trim()));
  });
  const stop = () => { // With all the processes it started.
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else process.kill(-child.pid, 'SIGKILL');
    } catch { /* It has ended already. */ }
    try { // It has a socket in a folder of its own, where only this link leads.
      const folder = path.dirname(readlinkSync(path.join(profile, 'SingletonSocket')));
      for (const name of ['SingletonSocket', 'SingletonCookie']) rmSync(path.join(folder, name), { force: true });
      rmdirSync(folder);
    } catch { /* There is none. */ }
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch { /* The system clears its folder for temporary files some day. */ }
  };
  return { ended, stop };
}

const within = (ms, promise) => {
  let timer;
  return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
};

const SIGNALS = ['SIGHUP', 'SIGINT', 'SIGTERM'];

/**
 * Tests a page in one browser. Returns { report, missing, asked }, or without a report { said }, the last words of a browser that has
 * ended. `asked` is undefined if the browser never got as far as the page.
 */
async function testIn(program, extra, page, parts) {
  const server = await serve(page, parts);
  try {
    const browser = open(program, server.address, extra);
    const interrupted = () => {
      browser.stop();
      process.exit(2);
    };
    for (const signal of SIGNALS) process.once(signal, interrupted);
    const ended = browser.ended.then((said) => ({ said }));
    const isOpen = await within(START_TIME, Promise.race([server.started, ended]));
    const last = isOpen === true ? await within(TEST_TIME, Promise.race([server.result.then((report) => ({ report })), ended])) : isOpen;
    for (const signal of SIGNALS) process.off(signal, interrupted);
    browser.stop();
    return { ...last, ...(isOpen === true && { missing: [...server.missing], asked: server.asked() }) };
  } finally {
    server.close();
  }
}

/** Tests a page in the first browser that works. Returns { report, missing, asked }, or { failed } with the reason. */
async function test(page, parts) {
  const programs = [...new Set(browsers())].filter((program) => existsSync(program));
  if (!programs.length) return { failed: 'There is no Chrome, Edge or Chromium here. Install one, or set CHROME_PATH to where it is.' };
  let failed = '';
  for (const program of programs) {
    // Root is not allowed to use the browser's own sandbox, and some containers have none. The page still runs in the two of the app.
    const isRoot = process.platform === 'linux' && process.getuid() === 0;
    for (const extra of isRoot ? [['--no-sandbox']] : [[], ['--no-sandbox']]) {
      const { report, said, missing, asked } = await testIn(program, extra, page, parts);
      if (report?.failed) return { failed: `Something went wrong in the test itself: ${report.failed}` };
      if (report) return { report, missing, asked };
      if (asked !== undefined) return { failed: said === undefined ? `The test took longer than ${TEST_TIME / 1000} seconds.` : 'The browser broke down during the test.' };
      failed = `${program} did not open: ${said?.split('\n').at(-1) || `nothing happened for ${START_TIME / 1000} seconds`}`;
      if (!/sandbox/i.test(said ?? '')) break;
    }
  }
  return { failed };
}

// ---------------------------------------------------------------- the report

const RUNS_ONLY = 'This shows that the page runs without errors. It does not show that it does what was asked for.';
const NO_FILE = 'There is no such file next to the page. Write it, correct its address, or do without it. If a server makes it, test the page on that server instead, because this test cannot tell whether it works.';
const NO_SERVER = 'If the page is meant to work on its own, keep the data in the page, for example in localStorage. If it belongs to a server, this test cannot tell whether that part works.';
const NO_PICTURE = 'The file is there, but it is empty, damaged or no picture. An SVG file needs xmlns="http://www.w3.org/2000/svg" and has to be correct XML.';
const WORKER = /\bnew\s+(Shared)?Worker\s*\(\s*["'`](?!data:|blob:)/;

/** What came out, in words, and the number that the program ends with. */
function describe({ report, missing, asked }, { page, html, declared, placeOf, notes: remarks, needsServer }) {
  const name = path.basename(page);
  const at = (line) => {
    const { file, line: own } = placeOf(line);
    return `${file === name ? '' : `${file}, `}line ${own}`;
  };
  /** The app only knows the scripts that are in the page. */
  const hintFor = ({ text, hint = '' }) => {
    const [, wanted] = /^ReferenceError: ([\w$]+) is not defined/.exec(text) ?? [];
    const { line, inside } = (/never declared/.test(hint) && declared.get(wanted)) || {};
    const found = line ? `It is declared at line ${line}, but ${WHERE[inside]}` : hint;
    return found.replace('Leave out type="module".', 'Export it there and import it here. If code in the HTML needs it, set it on window.')
      .replace(/\bline (\d+)\b/g, (all, number) => at(Number(number)));
  };
  const { notes, outside, unsure, unopened, tried } = report;
  if (unopened) return { text: `${name} was not tested, because the browser did not open it.`, code: 2 };

  const pictures = report.problems.filter(({ kind }) => kind === 'missing').map(({ text }) => / exist: (.+)$/.exec(text)[1])
    .filter((picture) => /\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(picture) && fileAt(picture.startsWith('/') ? picture : PLACE + picture, path.dirname(page)));
  const problems = [
    ...missing.map(([address, isSent]) => (isSent
      ? { text: `It sends data to ${nameOf(address)}, but there is nothing that takes it`, hint: NO_SERVER }
      : { text: `It needs a file that does not exist: ${nameOf(address)}`, hint: NO_FILE })),
    ...pictures.map((picture) => ({ text: `The browser cannot show the picture ${nameOf(picture)}`, hint: NO_PICTURE })),
    ...report.problems.filter(({ kind }) => kind !== 'missing'),
  ];
  const said = [...notes, ...remarks];
  const did = describeTried(tried);
  const paragraphs = [
    problems.length ? `${name} has ${problems.length === 1 ? 'a problem' : count(problems.length, 'problem')}:` : unsure ? `${name} could only be tested in part.` : `No problems found in ${name}.`,
    ...problems.map((problem, index) => [
      `${index + 1}. ${problem.text}`,
      problem.code && `   ${problem.line ? `${at(problem.line)}: ` : ''}${problem.code}`,
      problem.hint && `   ${hintFor(problem)}`,
    ].filter(Boolean).join('\n')),
    said.length > 0 && `This may be meant that way:\n${said.map((note) => `- ${note}`).join('\n')}`,
    (needsServer || asked || WORKER.test(html)) && 'It loads modules, workers or data from files. Browsers only allow that on a web server, so it does not work when the file is opened with a double click.',
    outside.length > 0 && `The test could not load anything from ${listOf(outside)}, so what depends on that was not tested.`,
    `The page was opened${did ? ` and tried out: ${did}` : ''}.${problems.length ? '' : unsure ? (did ? '' : ` ${SILENT}`) : ` ${RUNS_ONLY}`}`,
  ];
  return { text: paragraphs.filter(Boolean).join('\n\n'), code: problems.length ? 1 : unsure ? 2 : 0 };
}

async function check(given) {
  if (/^https?:/i.test(given)) return { text: 'Only pages in files can be tested, not addresses.', code: 2 };
  const isFolder = statSync(given, { throwIfNoEntry: false })?.isDirectory();
  const page = path.resolve(isFolder ? path.join(given, 'index.html') : given);
  if (!existsSync(page)) return { text: `There is no file ${page}`, code: 2 };
  const parts = /\.x?html?$/i.test(page) ? putTogether(page) : { needsBuild: true };
  if (parts.needsBuild) return { text: `${path.basename(page)} was not tested, because it is not a finished page. If it belongs to a project that is built, build it and test the page that comes out.`, code: 2 };
  const result = await test(page, parts);
  if (result.failed) return { text: `${path.basename(page)} was not tested. ${result.failed}`, code: 2 };
  return describe(result, { page, ...parts });
}

const pages = process.argv.slice(2);
if (!pages.length || pages.some((given) => given.startsWith('-'))) {
  console.log('Usage: node check-page.mjs page.html');
  process.exitCode = 2;
} else {
  const codes = [];
  for (const given of pages) {
    const { text, code } = await check(given).catch((error) => ({ text: `${given} was not tested. ${error.message}`, code: 2 }));
    console.log(`${codes.length ? '\n' : ''}${text}`);
    codes.push(code);
  }
  process.exitCode = [1, 2, 0].find((code) => codes.includes(code));
}

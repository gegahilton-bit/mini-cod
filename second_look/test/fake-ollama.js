// A stand-in for Ollama with fixed answers, for testing the app in a browser.
import http from 'node:http';

const filler = Array.from({ length: 12 }, (_, i) => `  <p>Line ${i + 1} of the page.</p>`).join('\n');
const page = (script, title = 'Counter') => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>body { font-family: sans-serif; background: #eef; } button { font-size: 2rem; }</style>
</head>
<body>
  <h1>${title}</h1>
  <button id="more">0</button>
${filler}
<script>
${script}
</script>
</body>
</html>`;
const runs = (code) => [{ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'run_javascript', arguments: { code } } }] } }];
const fence = (code, lang = 'html') => `\`\`\`${lang}\n${code}\n\`\`\``;
const change = (old, now) => `The button calls a function that does not exist.\n\nOLD:\n${fence(old, 'javascript')}\nNEW:\n${fence(now, 'javascript')}`;

export const PAGES = {
  good: page("let n = 0;\nconst more = document.getElementById('more');\nmore.onclick = () => { more.textContent = ++n; };\naddEventListener('keydown', (event) => { document.title = event.key; });"),
  broken: page("let n = 0;\nmore.onclick = () => { count(); };", 'Broken'),
  fixed: page("let n = 0;\nmore.onclick = () => { more.textContent = ++n; };", 'Fixed'),
  hopeless: page('nothing.here();', 'Hopeless'),
  late: page('let left = 90;\nconst clock = setInterval(() => {\n  more.textContent = --left;\n  if (left > 0) return;\n  clearInterval(clock);\n  ring();\n}, 1000);', 'Timer'),
  dead: page("more.onclick = () => { more.textContent = 'Go on'; };\nreset.onclick = () => { more.textContent = 0; };", 'Dead')
    .replace('</button>', '</button> <button id="reset" disabled>Reset</button>'),
  boxes: page("setInterval(() => { alert('Game over'); }, 50);", 'Boxes'),
};

const MARKDOWN = `# Everything at once

Some **bold**, *slanted* and \`inline code\`, H~2~O the plain way: H<sub>2</sub>O.<br>After a break. A tag as text: <div class="x">.

1. First
2. Second
   - inner one
   - inner two

- [x] done
- [ ] open

> A quote with a [link](https://example.com/a?b=1&c=2) and a [bad one](javascript:alert(1)).

| Name | Amount |
|:-----|-------:|
| Tea  | 1.20   |
| Cake | 3.40   |

Inline maths \\(a^2 + b^2 = c^2\\) and $x_1$ but it costs $5 or $6.

$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$

\`\`\`js
// A comment
const add = (a, b) => a + b;
console.log(add(1, 2), "text");
\`\`\`

![A cat](https://example.com/cat.png)

<img src=x onerror="document.title='hacked'"><script>document.title='hacked'</script>

The end.`;

/** Returns the turns of the answer: strings are text, objects are sent as they are. */
function reply({ messages, tools }) {
  const last = messages.at(-1);
  const system = messages[0].content;
  const asked = messages.findLast((message) => message.role === 'user')?.content ?? '';
  if (system.startsWith('You find and fix mistakes')) {
    if (asked.includes('Hopeless')) return [fence(PAGES.hopeless)]; // Small models send back a copy quite often.
    if (asked.includes('Broken')) return [change('more.onclick = () => { count(); };', 'more.onclick = () => { more.textContent = ++n; };')];
    return [fence(PAGES.fixed)]; // Not what was asked for, but good enough.
  }
  const isWrong = (text) => text.startsWith('Your result is wrong.');
  const question = messages.findLast(({ role, content }) => role === 'user' && !isWrong(content))?.content ?? '';
  const isSlip = /\bslip\b/i.test(question);
  if (system.startsWith('You write short JavaScript programs')) return [`\`\`\`javascript\nconsole.log(${/\b(head|miscount)\b/i.test(question) ? '28 * 1.35' : '7 * 6'});\n\`\`\``];
  if (isWrong(asked)) return [isSlip ? 'The result is **42**.' : /\bmiscount\b/i.test(question) ? 'That is 28 × 1.35 = 37.80 in all.' : 'The result is 45.'];
  if (last.role === 'tool') return [isSlip || /\bdiffer\b/i.test(question) ? 'The result is 45.' : `The result is ${last.content}.`];
  if (asked === 'Please write your answer now.') return ['']; // Asked for when the first answer was empty.
  const word = /\b(sum|guess|head|miscount|differ|slip|markdown|nested|page|broken|hopeless|late|dead|boxes|slow|think|untagged|fail|lost|cut|again|memory|empty|echo|picture)\b/i.exec(asked)?.[1].toLowerCase();
  switch (word) {
    case 'sum': return tools ? runs('const a = 86.4 * 1.12 / 3;\nconsole.log(a.toFixed(2))') : ['About 32.'];
    case 'guess': return runs('console.log("Canberra");');
    case 'head': return ['That is 28 × 1.35 = 37.80 in all.'];
    case 'miscount': return ['That is 28 × 1.35 = 38.70 in all.'];
    case 'differ':
    case 'slip': return runs('console.log(6 * 7);');
    case 'markdown': return [MARKDOWN];
    case 'nested': return ['Here it comes. ', `\n\n${'> - '.repeat(5000)}the end`];
    case 'page': return [`Here is the page:\n\n${fence(PAGES.good)}\n\nPress the button to count.`];
    case 'broken': return [`Here you go.\n\n${fence(PAGES.broken)}`];
    case 'hopeless': return [fence(PAGES.hopeless)];
    case 'late': return [fence(PAGES.late)];
    case 'dead': return [fence(PAGES.dead)];
    case 'boxes': return [fence(PAGES.boxes)];
    case 'slow': return Array.from({ length: 400 }, (_, i) => `Word ${i + 1}. `);
    case 'think': return [{ message: { role: 'assistant', content: '', thinking: 'First I look at it from one side. ' } }, { message: { role: 'assistant', content: '', thinking: 'Then from the other.' } }, 'Both sides agree.'];
    case 'untagged': return ['Two and two make four.\n</think>\n\nIt is 4.'];
    case 'fail': return [{ status: 500, error: 'the model runner has crashed' }];
    case 'memory': return [{ status: 500, error: 'model requires more system memory (9.9 GiB) than is available (3.1 GiB)' }];
    case 'lost': return ['The first half of the answer, ', { drop: true }];
    case 'cut': return ['This stops in the middle of', { end: 'length' }];
    case 'again': return Array.from({ length: 500 }, () => 'over and over ');
    case 'empty': return [''];
    case 'echo': return [JSON.stringify(messages.map(({ role, content, images }) => ({ role, content, images: images?.length })))];
    case 'picture': return [last.images?.length ? `I see ${last.images.length} picture.` : 'I see no picture.'];
    default: return [`You said: ${asked}`];
  }
}

/** Starts the server. `log` collects what was asked for. */
export async function startFakeOllama({ port = 0, delay = 3, models = ['fake:4b', 'plain:1b'] } = {}) {
  const log = [];
  const known = new Set(models);
  const describe = (name) => ({
    name,
    model: name,
    size: 3.4e9,
    details: { family: 'fake', context_length: 32768 },
    capabilities: name.startsWith('search') ? ['embedding'] : name.startsWith('plain') ? ['completion'] : ['completion', 'tools', 'thinking', 'vision'],
  });
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const sent = body ? JSON.parse(body) : null;
    log.push({ path: request.url, method: request.method, body: sent, headers: request.headers });
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', '*');
    if (request.method === 'OPTIONS') return response.writeHead(204).end();
    const line = (value) => response.write(`${JSON.stringify(value)}\n`);
    const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

    if (request.url === '/api/tags') return response.end(JSON.stringify({ models: [...known].map(describe) }));
    if (request.url === '/api/pull') {
      if (sent.model.startsWith('missing')) return response.end(`${JSON.stringify({ error: 'pull model manifest: file does not exist' })}\n`);
      line({ status: 'pulling manifest' });
      for (let part = 1; part <= 20 && !response.destroyed; part++) {
        line({ status: 'pulling abc', digest: 'abc', total: 3.4e9, completed: 1.7e8 * part });
        await pause(delay * 20);
      }
      if (response.destroyed) return undefined;
      known.add(`${sent.model.toLowerCase()}${sent.model.includes(':') ? '' : ':latest'}`); // As the real one lists it.
      return response.end(`${JSON.stringify({ status: 'success' })}\n`);
    }
    if (request.url !== '/api/chat') return response.writeHead(404).end('{"error":"not found"}');

    const turns = reply(sent);
    if (turns[0].status) return response.writeHead(turns[0].status).end(JSON.stringify({ error: turns[0].error }));
    response.setHeader('Content-Type', 'application/x-ndjson');
    let end = 'stop';
    for (const turn of turns) {
      if (turn.drop) {
        await pause(150); // Browsers throw away what they have not passed on yet.
        return response.destroy();
      }
      if (turn.end) end = turn.end;
      else if (typeof turn !== 'string') line(turn);
      else {
        for (const piece of turn.match(/[\s\S]{1,24}/g) ?? ['']) {
          line({ message: { role: 'assistant', content: piece }, done: false });
          await pause(delay);
        }
      }
      if (response.destroyed) {
        log.push({ path: 'stopped' });
        return undefined;
      }
    }
    return response.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: end, eval_count: 5, eval_duration: 1e8 })}\n`);
  });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}`, log, known, stop: () => { server.closeAllConnections(); server.close(); } };
}

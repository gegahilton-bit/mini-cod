// Producing one answer: the model writes, runs code when it helps, and any web page it makes
// is opened and tried. If the page has problems, the model gets to fix them.

import { contradicts } from './code-check.js';
import { fitMessages } from './context.js';
import { EngineError } from './engines.js';
import { fenceLoosePage, findPage, replaceFence } from './pages.js';
import { TOOL, codeFrom } from './runner.js';
import { estimateTokens, isStuck, newId } from './text.js';

const MOST_RUNS = 6;
const MOST_REPAIRS = 2;
const TOOL_COST = 320; // Tokens for the description of the tool, measured with Qwen 3.5.

export function systemPrompt({ tools, instructions = '', now = new Date() }) {
  const today = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return [
    `You are a helpful assistant. Today is ${today}.`,
    'Answer in the language the user writes in. Be clear and direct, and keep simple answers short. Say so when you are not sure of a fact. Never make up sources, links or quotes.',
    tools
      ? 'You can run JavaScript with run_javascript. Use it for every calculation, count, date or logic puzzle instead of working it out in your head, then give the result in your answer. Do not use it for anything else.'
      : 'You cannot run code. Work out calculations, counts, dates and logic puzzles yourself, in small steps, before you give the result.',
    `${tools ? 'When' : 'Only when'} asked for a web page, app or game, write one complete HTML file in a single \`\`\`html block, with all of its CSS and JavaScript inside. Do not use other files, pictures or libraries: draw with CSS, SVG or canvas. Always write the whole file, even for a small change.`,
    instructions.trim() && `The user also asks:\n${instructions.trim()}`,
  ].filter(Boolean).join('\n\n');
}

/** An empty reply, ready to be filled in. `parts` holds thinking, text and code runs in order. */
export function newReply(model) {
  return { id: newId(), role: 'assistant', model: model.name, parts: [], status: 'running', activity: 'waiting', check: null, mismatch: false, note: '', error: null, dropped: 0, seconds: 0 };
}

export function textOf(message) {
  if (message.role === 'user') return message.text;
  return message.parts.filter((part) => part.type === 'text').map((part) => part.text.trim()).filter(Boolean).join('\n\n');
}

/** What the model gets of an earlier message: attached files are written out, thinking is left out. */
function toModel(message, model) {
  if (message.role === 'assistant') return { role: 'assistant', text: textOf(message) };
  const { files = [], images = [] } = message;
  const text = [
    ...files.map((file) => `File: ${file.name}\n\`\`\`\`\n${file.text}\n\`\`\`\``),
    message.text,
    // Without this, a model that gets no picture tends to make up what is on it.
    images.length > 0 && !model.sees && `(${images.length === 1 ? 'A picture was' : `${images.length} pictures were`} attached here, but you cannot see pictures. Say so if the answer depends on it.)`,
  ];
  return { role: 'user', text: text.filter(Boolean).join('\n\n'), images: model.sees ? images : [] };
}

/**
 * Fills in `reply` for the last message of `history`, calling `onChange` after every change.
 * `run(code, signal)` runs JavaScript and `test(html, signal)` tries out a page; either can be left out.
 * Never throws: problems end up in `reply.error`.
 */
export async function answer({ engine, model, think, history, instructions, context, reply, signal, run, test, onChange = () => {} }) {
  const started = Date.now();
  try {
    const usable = history.filter((message) => message.role === 'user' || textOf(message));
    const tools = run && model.tools ? [TOOL] : [];
    const fit = fitMessages({ system: systemPrompt({ tools: tools.length > 0, instructions }), history: usable.map((message) => toModel(message, model)), context, extra: tools.length ? TOOL_COST : 0 });
    reply.dropped = fit.dropped;
    const talk = { engine, model, think, context, room: fit.room, signal, onChange };
    await write(reply, { ...talk, messages: fit.messages, tools, run });
    const runs = reply.parts.filter((part) => part.type === 'code' && part.ok && part.computed);
    reply.mismatch = contradicts(runs.map((part) => part.output), textOf(reply), fit.messages.at(-1).text);
    if (test) await checkPage(reply, { ...talk, request: usable.at(-1), test });
    reply.status = 'done';
  } catch (error) {
    if (reply.check?.state === 'testing') reply.check.state = 'untested';
    if (signal?.aborted) {
      reply.status = 'stopped';
    } else {
      reply.status = 'error';
      reply.error = error instanceof EngineError
        ? { kind: error.kind, message: error.message, detail: error.detail }
        : { kind: 'failed', message: 'Something went wrong in the app.', detail: String(error?.stack ?? error) };
    }
  }
  reply.activity = '';
  reply.seconds = (Date.now() - started) / 1000;
  onChange();
  return reply;
}

// ---------------------------------------------------------------- writing

async function write(reply, { messages, tools, run, onChange, ...talk }) {
  const results = new Map();
  let think = talk.think;
  let nudged = false;
  for (;;) {
    let turn;
    reply.activity = 'waiting';
    onChange();
    const before = reply.parts.length;
    try {
      turn = await listen({ ...talk, think, messages, tools: results.size < MOST_RUNS ? tools : [], onChange, into: reply });
    } catch (error) {
      // Small models sometimes write a tool call that cannot be read. They can still just answer.
      if (!tools.length || !(error instanceof EngineError) || !/tool.?call/i.test(error.detail)) throw error;
      reply.parts.length = before;
      tools = [];
      continue;
    }

    if (turn.calls.length) {
      messages = [...messages, { role: 'assistant', text: turn.text, thinking: turn.thinking, calls: turn.calls }];
      for (const call of turn.calls) {
        const text = await runCall(call, { results, reply, run, signal: talk.signal, onChange });
        messages.push({ role: 'tool', name: call.name, callId: call.id, text });
      }
      continue;
    }
    if (turn.stuck === 'text') {
      reply.note = 'stuck';
      return;
    }
    if (turn.text.trim()) {
      if (turn.reason === 'length') reply.note = 'cut';
      return;
    }
    // Nothing was written. Thinking may have used up all the room or gone round in circles.
    if (think && (turn.stuck || turn.reason === 'length')) {
      think = false;
    } else if (!nudged) {
      nudged = true;
      messages = [...messages, { role: 'user', text: 'Please write your answer now.' }];
    } else {
      throw new EngineError('empty', 'The model did not write an answer. Try again, or choose another model.');
    }
  }
}

/** Listens to one turn of the model and adds what it says to `into.parts`. */
async function listen({ engine, model, messages, tools, think, context, room, signal, onChange, into }) {
  const turn = { text: '', thinking: '', calls: [], reason: 'stop', stuck: '' };
  const parts = {};
  const since = { text: 0, thinking: 0 };
  const now = Date.now();
  for await (const event of engine.chat({ model, messages, tools, think, context, limit: room, signal })) {
    if (event.type === 'tool') {
      turn.calls.push(event);
    } else if (event.type === 'end') {
      turn.reason = event.reason;
    } else {
      const { type, text } = event;
      if (!parts[type]) {
        if (!text.trim()) continue; // Some models start with blank lines.
        parts[type] = { type, text: '' };
        into.parts.push(parts[type]);
      }
      turn[type] += text;
      parts[type].text += text;
      if (type === 'thinking') parts[type].seconds = (Date.now() - now) / 1000;
      into.activity = type === 'thinking' ? 'thinking' : 'writing';
      onChange();
      if (turn[type].length - since[type] > 400) {
        since[type] = turn[type].length;
        if (isStuck(turn[type])) {
          turn.stuck = type;
          return turn; // Leaving the loop also tells the model to stop.
        }
      }
    }
  }
  return turn;
}

async function runCall(call, { results, reply, run, signal, onChange }) {
  if (call.name !== TOOL.function.name) return `There is no tool called ${call.name}. Answer without it.`;
  const code = codeFrom(call.args);
  if (!code) return 'The call had no code in it. Put the JavaScript in "code".';
  if (results.has(code)) {
    const result = `This exact code has already run. The result was:\n${results.get(code)}\nGive the user the answer now.`;
    results.set(`${code}\n// again ${results.size}`, ''); // Counts towards the limit, so this cannot go on forever.
    return result;
  }
  const part = { type: 'code', code, output: '', ok: null, ms: 0 };
  reply.parts.push(part);
  reply.activity = 'running';
  onChange();
  const { ok, output, ms, computed } = await run(code, signal);
  Object.assign(part, { ok, output, ms, computed });
  results.set(code, output);
  onChange();
  if (results.size >= MOST_RUNS) return `${output}\n\nNo more code can be run. Answer with what is known.`;
  return output;
}

// ---------------------------------------------------------------- checking

async function checkPage(reply, { request, test, ...talk }) {
  const { signal, onChange } = talk;
  for (const part of reply.parts) if (part.type === 'text') part.text = fenceLoosePage(part.text);
  const part = reply.parts.findLast((item) => item.type === 'text' && findPage(item.text));
  if (!part) return;
  const page = findPage(part.text);
  const check = { state: 'testing', problems: [], fixed: [], tried: null, outside: [], unsure: false };
  reply.check = check;
  reply.activity = 'testing';
  onChange();

  let best = { html: page.html, report: await test(page.html, signal) };
  const first = best.report.problems;
  const settle = (state) => {
    const { problems, tried, outside, unsure } = best.report;
    Object.assign(check, { state, problems, tried, outside, unsure });
    check.fixed = best.html === page.html ? [] : first.filter((old) => !problems.some((left) => left.text === old.text));
  };
  settle(first.length ? 'fixing' : 'passed');

  let failed = null;
  try {
    for (let round = 0; best.report.problems.length && round < MOST_REPAIRS; round++) {
      reply.activity = 'fixing';
      check.progress = 0;
      onChange();
      const html = await repair(best, { ...talk, request, check, failed });
      if (check.tooBig) break;
      if (!html || html === best.html) continue;
      reply.activity = 'testing';
      onChange();
      const next = { html, report: await test(html, signal) };
      if (isBetter(next.report, best.report)) best = next;
      else failed = next.report;
      settle('fixing');
      onChange();
    }
  } catch (error) {
    // The answer is already there, so a repair that is stopped or fails must not spoil it.
    if (!signal?.aborted) check.repairError = error.message;
    else check.repairStopped = true;
  }
  delete check.progress;
  settle(best.report.problems.length ? 'failed' : best.html === page.html ? 'passed' : 'fixed');
  if (best.html !== page.html) {
    part.text = page.joined
      ? `${part.text}\n\n**Corrected version, in one file:**\n\n${replaceFence('', { start: 0, end: 0 }, best.html)}`
      : replaceFence(part.text, page.fence, best.html);
  }
}

const WEIGHT = { stuck: 6, blank: 6, storm: 6, error: 3, missing: 1 };

/** A script that cannot be read hides every other mistake in it, so it counts for the most. */
function severity({ problems }) {
  return problems.reduce((sum, { kind, text }) => sum + (/^SyntaxError/.test(text) ? 12 : WEIGHT[kind] ?? 3), 0);
}

function isBetter(report, than) {
  const difference = severity(report) - severity(than);
  if (difference) return difference < 0;
  return report.problems.map((problem) => problem.text).join() !== than.problems.map((problem) => problem.text).join();
}

/** Asks the model for a corrected page. Returns '' when what comes back cannot be used. */
async function repair({ html, report }, { engine, model, think, context, request, check, failed, signal, onChange }) {
  const list = report.problems.map(({ text, line, code, hint }, index) =>
    [`${index + 1}. ${text}${line ? `, at line ${line}: \`${code}\`` : ''}`, hint].filter(Boolean).join('. '));
  const warning = failed && `An earlier attempt at fixing it led to this instead: ${failed.problems.map(({ text }) => text).join('; ')}`;
  const messages = [
    { role: 'system', text: 'You fix web pages. You reply with the whole corrected page and nothing else.' },
    {
      role: 'user',
      text: [
        `This page was made for the request: “${request.text.slice(0, 1500)}”`,
        `It was opened in a browser and tried, and this went wrong:\n${list.join('\n')}`,
        warning,
        replaceFence('', { start: 0, end: 0 }, html),
        'Find what causes each problem and fix it. Keep everything else as it is. Reply with the complete page in one ```html block, from the first line to </html>, leaving nothing out.',
      ].filter(Boolean).join('\n\n'),
    },
  ];
  const used = messages.reduce((sum, { text }) => sum + estimateTokens(text) + 8, 0);
  const room = context - used - 128;
  if (room < estimateTokens(html) * 1.1) {
    check.tooBig = true;
    return '';
  }
  const scratch = { parts: [] };
  const turn = await listen({
    engine, model, messages, tools: [], think, context, room, signal, into: scratch,
    onChange() {
      const written = scratch.parts.find((part) => part.type === 'text')?.text.length ?? 0;
      check.progress = Math.min(0.99, written / html.length);
      onChange();
    },
  });
  if (turn.stuck || turn.reason === 'length') return '';
  const page = findPage(fenceLoosePage(turn.text))?.html ?? '';
  return isWhole(page, html) ? page : '';
}

/** Models like to shorten: "// the rest stays the same". Such a page would be worse than the broken one. */
function isWhole(page, original) {
  if (page.length < original.length * 0.5) return false;
  const shortcut = /(\/\/|\/\*|<!--|#)\s*(\.\.\.|…|\(?\s*(the )?(rest|remaining|remainder|other|existing|previous)\b[^\n]*\b(code|same|unchanged|here|functions?|styles?|of the)\b)/i;
  return !shortcut.test(page) || shortcut.test(original);
}

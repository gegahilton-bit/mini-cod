// Producing one answer: the model writes, runs code when it helps, and any web page it makes
// is opened and tried. If the page has problems, the model gets to fix them. A result gets a second
// look: it has to come out of another program as well. When an online service has reached a limit,
// a model on this computer carries on.

import { withoutRounding } from './code-check.js';
import { calculates, canCompare, concludes, confirms, contradicts, differs, fitsQuestion, hasInput, hasOneResult, isInWords, makesChoice, opposes, resultLine, statesResult } from './compare.js';
import { costOf, fitMessages, shorten, takeNewest } from './context.js';
import { EngineError } from './engines.js';
import { fenceLoosePage, findPage, loadParser, replaceFence } from './pages.js';
import { chatPatiently, sleep } from './patience.js';
import { askForRepair, isBetter, readRepair, whatWentWrong, withLosses, wordsOf } from './repair.js';
import { exactly } from './rounding.js';
import { TOOL, codeFrom, parseCode } from './runner.js';
import { estimateTokens, findFences, isStuck, newId } from './text.js';

const MOST_RUNS = 6;
const MOST_ROUNDS = 10; // Including calls that could not be used, such as one for a tool that does not exist.
const NO_MORE = 'No more code can be run. Answer with what is known.';
const PROGRAMMER = 'You write short JavaScript programs that work out the answer to a question and print it with console.log. Begin with the numbers or words of the question as variables, and do not make any up. The program has to do all of the working out: never put a result into it yourself. Use Date for days and dates. Write nothing but the code, in one ```javascript block. If there is nothing to work out, because the question asks for a fact, a price or a text, write only: no result';
const MOST_PROGRAMS = 3; // The first one mostly settles it. If it gives another result, it takes two that agree.
const LONGEST_PROGRAM = 1500; // Letters. Those for everyday sums rarely have more than 500.
const PROGRAM_ROOM = 2000; // Tokens, because some models cannot do without thinking.
const LITTLE_CHAT = 1000; // Tokens. A question may be about what was said just before.
const LONG_QUESTION = 2000; // Letters. Mostly a text or a file to work on.
const REPAIRS = ['lines', 'functions', 'page']; // What the model is asked for, one after the other, until the page works.
const LEAST_ROOM = 800; // Tokens to write with. Short answers and changed lines of a page rarely need more.
const TOOL_COST = 320; // Tokens for the description of the tool, measured with Qwen 3.5.
const PASSED_ON = ['limit', 'rush', 'busy', 'unreachable']; // Problems that another model does not have.

export function systemPrompt({ tools, instructions = '', now = new Date() }) {
  const today = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return [
    `You are a helpful assistant. Today is ${today}.`,
    'Answer in the language the user writes in. Be clear and direct, and keep simple answers short. Say so when you are not sure of a fact. Never make up sources, links or quotes.',
    tools
      ? 'You can run JavaScript with run_javascript. Use it for every calculation, count, date or logic puzzle instead of working it out in your head, then give the result in your answer. Do not use it for anything else.'
      : 'You cannot run code. Work out calculations, counts, dates and logic puzzles yourself, in small steps, before you give the result.',
    `${tools ? 'When' : 'Only when'} asked for a web page, app or game, write it right away, without asking back: one complete HTML file in a single \`\`\`html block, with all of its CSS and JavaScript inside. Do not use other files, pictures or libraries: draw with CSS, SVG or canvas. Every button and link has to work. Always write the whole file, even for a small change.`,
    instructions.trim() && `The user also asks:\n${instructions.trim()}`,
  ].filter(Boolean).join('\n\n');
}

/** An empty reply, ready to be filled in. `parts` holds thinking, text and code runs in order. */
export function newReply(model) {
  return { id: newId(), role: 'assistant', model: model.name, parts: [], status: 'running', activity: 'waiting', check: null, mismatch: false, again: '', was: '', note: '', error: null, dropped: 0, seconds: 0 };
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
 * `run(code, signal)` runs JavaScript and `test(html, signal)` tries out a page. `spare(error)` finds
 * another { engine, model, think, context } for when the first one turns requests down. All three can
 * be left out. With `limited`, there are only so many requests a day, so none is made that can be spared.
 * Never throws: problems end up in `reply.error`.
 */
export async function answer({ engine, model, think, history, instructions, context, limited, reply, signal, run, test, spare, onChange = () => {} }) {
  const started = Date.now();
  try {
    const usable = history.filter((message) => message.role === 'user' || textOf(message));
    const pause = async (ms, kind) => {
      reply.pause = { kind, until: Date.now() + ms };
      onChange();
      try {
        await sleep(ms, signal);
      } finally {
        delete reply.pause;
      }
      onChange();
    };
    let talk = { engine, model, think, context, limited, signal, pause, onChange };
    /** Does `work(talk)`. When the model turns requests down, the spare one does it instead. */
    const persist = async (work, task) => {
      try {
        return await work(talk);
      } catch (error) {
        const other = spare && error.turnedDown && PASSED_ON.includes(error.kind) && !reply.instead && (await spare(error));
        signal?.throwIfAborted();
        if (!other) throw error;
        reply.instead = { task, model: other.model.name, kind: error.kind, retryAt: error.retryAt };
        onChange();
        talk = { ...talk, ...other, limited: false };
        return work(talk);
      }
    };

    const asked = usable.at(-1);
    if (asked.fix?.html && test) {
      const request = usable.findLast((message) => message.role === 'user' && !message.fix) ?? asked;
      await fixPage(reply, asked.fix, { request, test, persist, signal, onChange });
    } else {
      const question = toModel(asked, model).text;
      await persist(async (current) => {
        const tools = run && current.model.tools ? [TOOL] : [];
        const chat = usable.map((message) => toModel(message, current.model));
        const { messages, room, dropped } = fitMessages({
          system: systemPrompt({ tools: tools.length > 0, instructions }),
          history: chat,
          context: current.context,
          extra: tools.length ? TOOL_COST : 0,
        });
        Object.assign(reply, { parts: [], model: current.model.name, dropped });
        const written = await write(reply, { ...current, messages, room, tools, run });
        if (written) await lookAgain(reply, { ...current, ...written, history: chat, tools, run });
      }, 'answer');
      reply.mismatch = isOff(reply.parts, question, contradicts);
      if (!reply.mismatch && !reply.again) {
        if ([differs, opposes].some((isOther) => isOff(reply.parts, question, isOther))) reply.again = 'undecided';
        else if (isOff(reply.parts, question, concludes)) reply.again = 'concluded';
      }
      if (test) await checkPage(reply, { request: asked, test, persist, signal, onChange });
    }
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

/** Has the model write into `reply.parts` until there is an answer. Returns where the talk stands then, or null when the answer is not complete. */
async function write(reply, { messages, room, tools, run, results = new Map(), most = MOST_RUNS, onChange, ...talk }) {
  let rounds = 0;
  let think = talk.think;
  let nudged = false;
  for (;;) {
    let turn;
    reply.activity = 'waiting';
    onChange();
    const before = reply.parts.length;
    try {
      const offered = results.size < most && rounds < MOST_ROUNDS && (!rounds || room > LEAST_ROOM) ? tools : [];
      turn = await listen({ ...talk, think, messages, room: Math.max(512, room), tools: offered, onChange, into: reply });
    } catch (error) {
      // Small models sometimes write a tool call that cannot be read. They can still just answer.
      if (!tools.length || !(error instanceof EngineError) || !/tool.?call/i.test(error.detail)) throw error;
      reply.parts.length = before;
      tools = [];
      continue;
    }

    if (turn.calls.length && rounds < MOST_ROUNDS) {
      rounds++;
      messages = [...messages];
      const add = (message) => {
        messages.push(message);
        room -= costOf(message);
      };
      add({ role: 'assistant', text: turn.text, thinking: turn.thinking, calls: turn.calls });
      for (const call of turn.calls) {
        const text = await runCall(call, { results, most, reply, run, signal: talk.signal, onChange });
        add({ role: 'tool', name: call.name, callId: call.id, text: shorten(text, Math.max(room - LEAST_ROOM, room / 2)) });
      }
      continue;
    }
    if (turn.stuck === 'text') {
      reply.note = 'stuck';
      return null;
    }
    if (turn.text.trim()) {
      const last = { role: 'assistant', text: turn.text };
      if (turn.reason !== 'length') return { messages: [...messages, last], room: room - costOf(last), results };
      reply.note = 'cut';
      return null;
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
async function listen({ engine, model, messages, tools, think, context, room, enough = Infinity, signal, pause, onChange, into }) {
  const turn = { text: '', thinking: '', calls: [], reason: 'stop', stuck: '' };
  const parts = {};
  const since = { text: 0, thinking: 0 };
  let begun = Date.now();
  const rest = async (...args) => {
    await pause(...args);
    begun = Date.now();
  };
  for await (const event of chatPatiently(engine, { model, messages, tools, think, context, limit: room, signal }, rest)) {
    if (event.type === 'tool') {
      turn.calls.push(event);
    } else if (event.type === 'end') {
      turn.reason = event.reason;
    } else if (event.type === 'was-thinking') {
      if (!parts.text) continue;
      const { thinking, text } = parts;
      into.parts.splice(into.parts.indexOf(text), 1);
      if (thinking) thinking.text += `\n\n${text.text}`;
      else into.parts.push(parts.thinking = { type: 'thinking', text: text.text, seconds: (Date.now() - begun) / 1000 });
      delete parts.text;
      turn.thinking += turn.text;
      turn.text = '';
      since.text = 0;
      onChange();
    } else {
      const { type, text } = event;
      if (!parts[type]) {
        if (!text.trim()) continue; // Some models start with blank lines.
        parts[type] = { type, text: '' };
        into.parts.push(parts[type]);
      }
      turn[type] += text;
      parts[type].text += text;
      if (type === 'thinking') parts[type].seconds = (Date.now() - begun) / 1000;
      into.activity = type === 'thinking' ? 'thinking' : 'writing';
      onChange();
      if (turn[type].length - since[type] > 400) {
        since[type] = turn[type].length;
        if (isStuck(turn[type])) {
          turn.stuck = type;
          return turn; // Leaving the loop also tells the model to stop.
        }
      }
      if (turn.text.length > enough) {
        turn.reason = 'length';
        return turn;
      }
    }
  }
  return turn;
}

async function runCall(call, { results, most, reply, run, signal, onChange }) {
  if (call.name !== TOOL.function.name) return `There is no tool called ${call.name}. Answer without it.`;
  const code = codeFrom(call.args);
  if (!code) return 'The call had no code in it. Put the JavaScript in "code".';
  if (results.has(code)) {
    const result = `This exact code has already run. The result was:\n${results.get(code)}\nGive the user the answer now.`;
    results.set(`${code}\n// again ${results.size}`, ''); // Counts towards the limit, so this cannot go on forever.
    return result;
  }
  if (results.size >= most) return NO_MORE;
  const part = { type: 'code', code, output: '', ok: null, ms: 0 };
  reply.parts.push(part);
  reply.activity = 'running';
  onChange();
  const { ok, output, ms, computed } = await run(code, signal);
  Object.assign(part, { ok, output, ms, computed });
  results.set(code, output);
  onChange();
  return results.size < most ? output : `${output}\n\n${NO_MORE}`;
}

// ---------------------------------------------------------------- checking

/** What code printed that really worked something out. A program that is `alone` with its result says nothing against an answer. */
function resultsOf(parts, read = (part) => part.output) {
  return parts.filter((part) => part.type === 'code' && part.ok && part.computed && !part.alone).map(read);
}

/** True when an answer does not go with the code that was run for it, as `contradicts`, `differs` or `concludes` sees it. */
function isOff(parts, question, isOther) {
  const text = textOf({ parts });
  return !hasPage(text) && isOther(resultsOf(parts), text, question);
}

const hasPage = (text) => Boolean(findPage(fenceLoosePage(text)));

/**
 * Has a result checked: the model writes a program for the question, without being shown its answer. When that gives
 * the same result, the answer stays as it is. When it does not, two programs have to agree: on the answer, or on
 * another result, and then the model writes the answer again with it. This is also done for a single result that came
 * from code, because the code can be wrong. Where requests are limited, that is done only if the answer says something
 * else than the code.
 */
async function lookAgain(reply, { history, messages, room, results, tools, run, limited, onChange, ...talk }) {
  const question = history.at(-1).text;
  const first = reply.parts.findLast(({ type }) => type === 'text');
  const found = resultsOf(reply.parts, exactly);
  const said = hasPage(textOf(reply)) ? '' : textOf(reply);
  const isShort = question.length < LONG_QUESTION;
  const isPick = makesChoice(said, question);
  const hasResult = found.length
    ? isShort && !limited && (isPick ?? (hasOneResult(said, question) && !isInWords(said, question)))
    : isPick ?? (calculates(said) || (isShort && statesResult(said, question)));
  if (!run || room < 2 * LEAST_ROOM || !hasInput(question) || !(hasResult || isOff(reply.parts, question, differs))) return;

  const isBacked = found.some((output) => confirms(output, first.text, question)); // Then any other result means that programs disagree.
  const recent = takeNewest(history, costOf(history.at(-1)) + LITTLE_CHAT).messages;
  const chat = recent.slice(0, -1).map(({ text }) => text).join('\n');
  const programs = [];
  const withText = (text) => reply.parts.flatMap((part) => (part === first ? [...programs, text] : [part]));
  const settle = (text, again) => Object.assign(reply, { parts: withText(text), again });
  const setAside = (some) => some.forEach((program) => Object.assign(program, { alone: true }));
  const others = []; // Programs with another result than the answer.
  let backing = 0; // How many give the same one.
  let agreed = null;
  try {
    reply.activity = 'checking';
    onChange();
    let failed = null;
    for (let tries = 0; tries < MOST_PROGRAMS && !agreed; tries++) {
      const { words, program } = await writeProgram({ ...talk, history: recent, room, run, failed });
      const flaw = words && (await flawOf(program, { question, chat, answer: first.text }));
      if (!words || (flaw && failed)) break; // Two in a row that are of no use: there is nothing to work out, or the model cannot do it.
      failed = flaw ? { words, flaw } : null;
      if (failed) continue;
      if (![...reply.parts, ...programs].some(({ code }) => code === program.code)) programs.push(program);
      const result = exactly(program);
      if (confirms(result, first.text, question)) {
        if (isInWords(first.text, question)) return;
        backing++;
        if (backing <= others.length) continue;
        setAside(others);
        settle(first, 'confirmed');
        return;
      }
      if (found.some((other) => confirms(other, withoutRounding(result), question))) agreed = program;
      found.push(result);
      others.push(program);
    }
    const wish = agreed && !backing && { role: 'user', text: `Your result is wrong. This code gives the right one:\n\`\`\`javascript\n${agreed.code}\n\`\`\`\nIt prints:\n${shorten(agreed.output, 500)}\n\nWrite the whole answer again with the right result, without a word about this check.` };
    const left = wish && room - costOf(wish);
    if (left >= LEAST_ROOM && differs([agreed.output], first.text, question)) {
      reply.activity = 'correcting';
      onChange();
      const second = { parts: [] };
      const done = await write(second, { ...talk, messages: [...messages, wish], room: left, tools, run, results, most: results.size + 1, onChange });
      const text = done && second.parts.findLast(({ type }) => type === 'text');
      if (text && confirms(exactly(agreed), text.text, question, first.text)) {
        settle(text, isBacked ? 'doubted' : 'corrected');
        reply.was = resultLine(first.text, question);
        return;
      }
    }
  } catch {
    // The answer is already there, so nothing is lost when this is stopped or fails.
  }
  if (!programs.length) return;
  if (!agreed) setAside(programs);
  settle(first, isBacked || backing ? 'doubted' : 'undecided');
}

/**
 * Has the model write a program that answers the last question of `history`, and runs it. Returns its words, if
 * they are of any use, and the part with the code, if there is some. `failed` are its words from before and what
 * was wrong with them. This is asked for apart from the chat and without the tool: it confuses small models
 * less, and Ollama does not have to read a long chat again afterwards.
 */
async function writeProgram({ history, room, run, failed, ...talk }) {
  const messages = [{ role: 'system', text: PROGRAMMER }, ...history];
  if (failed) {
    messages.push(
      { role: 'assistant', text: failed.words },
      { role: 'user', text: `${failed.flaw}\n\nWrite the whole program again. Begin with the numbers or words of the question as variables, have the code work out the answer from them, and print it.` },
    );
  }
  const turn = await listen({
    ...talk, think: false, messages, tools: [], room: Math.min(room, PROGRAM_ROOM), enough: LONGEST_PROGRAM, onChange() {}, into: { parts: [] },
  });
  if (turn.reason === 'length' || turn.stuck || /\bno result\b/i.test(turn.text)) return {};
  const block = findFences(turn.text).findLast(({ lang, code }) => /^(js|javascript|mjs|node|)$/.test(lang) && code.trim()); // After "Wait, that is wrong" comes a better one.
  const code = block?.code.trim() ?? (turn.text.includes('console.log(') ? turn.text.trim() : '');
  if (!code) return { words: turn.text.trim() };
  return { words: `\`\`\`javascript\n${code}\n\`\`\``, program: { type: 'code', code, ...(await run(code, talk.signal)) } };
}

/** Why a program is of no use for checking an answer, or nothing. */
async function flawOf(program, { question, chat, answer }) {
  if (!program) return 'There is no code in that.';
  const { code, ok, computed, output } = program;
  if (!ok) return `It failed: ${shorten(output, 200)}`;
  if (!computed) return `It did not work anything out. It printed: ${shorten(output, 200)}`;
  if (!fitsQuestion(parseCode(await loadParser(), code), question, chat)) return 'It has numbers of its own instead of those in the question.';
  return canCompare(output, answer, question) ? '' : `It does not print what the question asks for. It printed: ${shorten(output, 200)}`;
}

/** Tries out the page in an answer, if there is one, and puts a repaired version in its place. */
async function checkPage(reply, options) {
  for (const part of reply.parts) if (part.type === 'text') part.text = fenceLoosePage(part.text);
  const part = reply.parts.findLast((item) => item.type === 'text' && findPage(item.text));
  if (!part) return;
  const page = findPage(part.text);
  const { html } = await improve(reply, page.html, options);
  if (html === page.html) return;
  part.text = page.joined
    ? `${part.text}\n\n**Corrected version, in one file:**\n\n${replaceFence('', { start: 0, end: 0 }, html)}`
    : replaceFence(part.text, page.fence, html);
}

/** Has a page fixed that is there already. The answer is the new version, with what the model said about it. */
async function fixPage(reply, { html, problems }, options) {
  try {
    const { html: better, words } = await improve(reply, html, { ...options, wanted: problems });
    if (better === html) reply.note = 'unfixed';
    else reply.parts.push({ type: 'text', text: [words, replaceFence('', { start: 0, end: 0 }, better)].filter(Boolean).join('\n\n') });
  } catch (error) {
    reply.check = null; // There is no new page that it could be about.
    throw error;
  }
}

/**
 * Tries out a page and has it repaired until nothing is wrong with it, or enough was tried.
 * `wanted` has the problems that the user wants to be rid of. Returns the best version and the model's words about it.
 */
async function improve(reply, html, { request, wanted = [], test, persist, signal, onChange }) {
  const check = { state: 'testing', problems: [], fixed: [], tried: null, outside: [], unsure: false };
  reply.check = check;
  reply.activity = 'testing';
  onChange();

  const accused = new Set(); // Buttons that did nothing.
  const judge = async (page) => {
    const report = withLosses(await test(page, signal), accused);
    const isWanted = (note) => wanted.some(({ text }) => text === note); // Then it is more than a remark.
    const [minded, notes] = [true, false].map((wish) => (report.notes ?? []).filter((note) => isWanted(note) === wish));
    return { ...report, notes, problems: [...report.problems, ...minded.map((text) => ({ kind: 'note', text }))] };
  };
  let best = { html, report: await judge(html) };
  // What someone ran into does not have to happen again in the test.
  const unseen = wanted.filter(({ text }) => !best.report.problems.some((problem) => problem.text === text));
  best.report.problems.push(...unseen);
  const first = best.report.problems;
  const settle = (state) => {
    const { problems, notes, tried, outside, unopened, unsure } = best.report;
    check.fixed = best.html === html ? [] : first.filter((old) => !unseen.includes(old) && !problems.some((left) => left.text === old.text));
    Object.assign(check, { problems, notes, tried, outside, unopened, unsure, state: state ?? (problems.length ? 'failed' : check.fixed.length ? 'fixed' : 'passed') });
  };
  settle(first.length ? 'fixing' : 'passed');

  const words = [];
  let tried = null;
  try {
    for (let round = 1; best.report.problems.length && round <= REPAIRS.length; round++) {
      best.report.idle?.forEach((name) => accused.add(name));
      Object.assign(check, { round, progress: 0 });
      reply.activity = 'fixing';
      onChange();
      const answered = await persist((talk) => repair(best, { ...talk, request, check, tried, form: REPAIRS[round - 1] }), 'repair');
      if (check.tooBig) break;
      const { html: page, lost, broken } = readRepair(answered, best.html, await loadParser());
      tried = { answer: answered, lost, broken, problems: [] };
      if (!page) continue;
      reply.activity = 'testing';
      onChange();
      const next = { html: page, report: await judge(page) };
      if (isBetter(next.report, best.report)) {
        best = next;
        tried = null;
        words.push(wordsOf(answered));
      } else {
        tried.problems = whatWentWrong(next.report);
      }
      settle('fixing');
      onChange();
    }
  } catch (error) {
    if (wanted.length && best.html === html) throw error; // The repair was all that was asked for.
    // Otherwise the answer is already there, so a repair that is stopped or fails must not spoil it.
    if (!signal?.aborted) check.repairError = error.message;
    else check.repairStopped = true;
  }
  delete check.progress;
  delete check.round;
  settle();
  if (unseen.length && best.html !== html) check.unseen = true;
  return { html: best.html, words: words.filter(Boolean).join('\n\n') };
}

/** Asks the model for a repair and returns its answer. It only writes the whole page if there is room for that. */
async function repair({ html, report }, { engine, model, think, context, request, check, tried, form, signal, pause, onChange }) {
  const size = estimateTokens(html);
  const ask = (form) => {
    const messages = askForRepair({ html, report, request: request.text, form, tried });
    const used = messages.reduce((sum, message) => sum + costOf(message), 0);
    return { form, messages, room: context - used - 128 };
  };
  let wish = ask(form);
  if (form === 'page' && wish.room < size * 1.1) wish = ask('functions');
  if (wish.room < LEAST_ROOM) {
    check.tooBig = true;
    return '';
  }
  // A model that loses its way would go on until its memory is full. On a slow computer that can take an hour.
  const enough = wish.form === 'page' ? html.length * 1.5 + 4000 : html.length * 0.5 + 6000;
  const scratch = { parts: [] };
  const turn = await listen({
    engine, model, messages: wish.messages, tools: [], think, context, room: wish.room, enough, signal, pause, into: scratch,
    onChange() {
      const written = scratch.parts.find((part) => part.type === 'text')?.text.length ?? 0;
      if (wish.form === 'page') check.progress = Math.min(0.99, written / html.length);
      onChange();
    },
  });
  return turn.stuck ? '' : turn.text;
}

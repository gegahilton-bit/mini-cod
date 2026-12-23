// Running small pieces of JavaScript for the model, so that sums and counts are worked out, not guessed.

import { countsDays, useCalendar } from './calendar.js';
import { computes, explainNumbers, explainRounding, nodesOf, provesSomething } from './code-check.js';
import { loadParser } from './pages.js';
import { rounds, useRounding } from './rounding.js';
import { newId } from './text.js';

const LIMIT = 5000;

export const TOOL = {
  type: 'function',
  function: {
    name: 'run_javascript',
    description: 'Runs JavaScript and returns what it prints. Use it for arithmetic, counting, dates, sorting and puzzles that code can settle. It has no internet, no files and no web page.',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: 'The JavaScript to run. Use Date for days and dates. Print the result with console.log, and days and months by name.' } },
      required: ['code'],
    },
  },
};

/** The code from a tool call. Models do not always send exactly what was asked for. */
export function codeFrom(args) {
  let value = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      // Some models send the code itself instead of an object. Broken JSON is not code, though.
      return /^\s*\{\s*"/.test(value) ? '' : tidy(value);
    }
  }
  if (value && typeof value === 'object') value = value.code ?? Object.values(value).find((item) => typeof item === 'string');
  return typeof value === 'string' ? tidy(value) : '';
}

function tidy(code) {
  return code.replace(/^\s*```[a-z]*\n([\s\S]*?)\n?```\s*$/i, '$1').trim();
}

export function parseCode(acorn, code) {
  return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true });
}

/**
 * Returns { runnable, computed, explain }. In `runnable` the last expression is the result, as in a console,
 * so code that forgets to print still gives an answer. What is declared with `const` can be changed there:
 * small models often do that, and the result is what they mean. `computed` is false when the code only prints
 * something fixed. `explain(output)` says what printed numbers mean when they are easy to get wrong.
 * Throws an error with a readable message when the code does not parse.
 */
export function prepareCode(acorn, code) {
  let tree;
  try {
    tree = parseCode(acorn, code);
  } catch (error) {
    if (/import|export/.test(error.message)) throw new Error('Modules cannot be imported here. Use plain JavaScript.');
    const line = code.split('\n')[(error.loc?.line ?? 1) - 1]?.trim() ?? '';
    throw new Error(`SyntaxError: ${error.message.replace(/ \(\d+:\d+\)$/, '')}, on line ${error.loc?.line ?? 1}: ${line}`);
  }
  let runnable = code;
  for (const { type, kind, start } of nodesOf(tree)) {
    if (type === 'VariableDeclaration' && kind === 'const') runnable = `${runnable.slice(0, start)}let  ${runnable.slice(start + 5)}`;
  }
  const last = tree.body.at(-1);
  if (last?.type === 'ExpressionStatement' && last.directive !== 'use strict') {
    const { start, end } = last.expression;
    runnable = `${runnable.slice(0, last.start)}return (${runnable.slice(start, end)}\n);`;
  }
  return { runnable, computed: computes(tree), explain: (output) => explainNumbers(tree, output) };
}

export class Runner {
  #frame = null;
  #ready = null;

  /** Resolves to { ok, output, ms, computed }. Only stopping rejects. */
  async run(code, signal) {
    signal?.throwIfAborted();
    const acorn = await loadParser();
    let prepared = { runnable: code, computed: true, explain: () => '' };
    if (acorn) {
      try {
        prepared = prepareCode(acorn, code);
      } catch (error) {
        return { ok: false, output: error.message, ms: 0 };
      }
    }
    try {
      const before = [countsDays(code) && `(${useCalendar})();`, rounds(code) && `return (${useRounding})();`].filter(Boolean).join('\n');
      const result = await this.#send({ code: prepared.runnable, before }, signal);
      const note = result.ok && (result.output ? prepared.explain(result.output) : '(The code ran but printed nothing. Print the result with console.log.)');
      const output = [result.output, note, result.ok && explainRounding(result.corrected)].filter(Boolean).join('\n');
      return { ok: result.ok, output, ms: Math.round(result.ms), computed: prepared.computed && provesSomething(result.output) };
    } catch (error) {
      signal?.throwIfAborted();
      this.#close();
      return { ok: false, output: `The code could not be run: ${error.message}`, ms: 0 };
    }
  }

  async #send(work, signal) {
    await this.#open();
    const id = newId();
    const target = this.#frame.contentWindow;
    return new Promise((resolve, reject) => {
      const finish = (action, value) => {
        clearTimeout(late);
        removeEventListener('message', receive);
        signal?.removeEventListener('abort', stop);
        action(value);
      };
      const receive = (event) => {
        if (event.source === target && event.data?.from === 'runner' && event.data.id === id) finish(resolve, event.data);
      };
      const stop = () => {
        target.postMessage({ id }, '*');
        finish(reject, signal.reason);
      };
      const late = setTimeout(() => finish(reject, new Error('no reply from the sandbox')), LIMIT + 5000);
      addEventListener('message', receive);
      signal?.addEventListener('abort', stop, { once: true });
      target.postMessage({ id, ...work, limit: LIMIT }, '*');
    });
  }

  #open() {
    this.#ready ??= new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.title = 'Code runner';
      frame.hidden = true;
      frame.src = 'sandbox.html';
      const late = setTimeout(() => {
        removeEventListener('message', receive);
        reject(new Error('the sandbox did not start'));
      }, 15000);
      const receive = (event) => {
        if (event.source !== frame.contentWindow || !event.data?.ready) return;
        clearTimeout(late);
        removeEventListener('message', receive);
        resolve();
      };
      addEventListener('message', receive);
      this.#frame = frame;
      document.body.append(frame);
    });
    return this.#ready;
  }

  #close() {
    this.#frame?.remove();
    this.#frame = null;
    this.#ready = null;
  }
}

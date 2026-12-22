// The line under an answer that says what was checked, and what was not.

import { showsResult } from './code-check.js';
import { describeTried } from './pages.js';
import { count } from './text.js';

const RUNS = 'This shows that the page runs, not that it does everything you asked for.';

/**
 * Returns { kind, text, more, problems } or null when there is nothing to say.
 * `kind` is 'pass', 'fail', 'partly' or 'none'. `more` has the details, one line each.
 */
export function describeCheck({ status, check, parts }) {
  if (check) return describePage(check);
  if (status !== 'done') return null;
  return describeRuns(parts.filter((part) => part.type === 'code' && part.ok), parts);
}

function describeRuns(runs, parts) {
  const answer = parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
  const real = runs.filter((run) => run.computed !== false);
  if (real.some((run) => showsResult(run.output, answer))) {
    return { kind: 'pass', text: 'Worked out with code', more: ['The code above was run and its result is in the answer. Look the code over if a lot depends on it.'], problems: [] };
  }
  if (real.length) {
    return { kind: 'fail', text: 'The answer does not match what the code found', more: ['Open “Ran code” above and compare the two before you rely on the answer.'], problems: [] };
  }
  const more = runs.length ? ['The code above only prints an answer the model already had, so it proves nothing.'] : [];
  return { kind: 'none', text: 'Not checked. Verify anything important.', more, problems: [] };
}

function describePage({ state, problems, fixed, tried, outside, unsure, tooBig, repairStopped, repairError }) {
  if (state === 'testing' || state === 'fixing') return null;
  if (state === 'untested') return { kind: 'none', text: 'Page not tested, because it was stopped first', more: [], problems: [] };
  const did = tried ? describeTried(tried) : '';
  const opened = `The page was opened${did ? ` and used: ${did}` : ''}.`;
  const blocked = outside.length ? `Pages here cannot reach ${listOf(outside)}, so that part was not tested.` : '';

  if (state === 'failed') {
    const why = [
      tooBig && 'The page is too long for the model to write again. A larger memory size in Settings would make room.',
      repairStopped && 'Fixing it was stopped.',
      repairError && `Fixing it did not work: ${repairError}`,
    ];
    return {
      kind: 'fail',
      text: `Page tested: it ${fixed.length ? 'still ' : ''}has ${problems.length === 1 ? 'a problem' : `${problems.length} problems`}`,
      more: [...why, blocked].filter(Boolean),
      problems,
    };
  }
  if (unsure) return { kind: 'partly', text: 'Page only partly tested', more: [opened, blocked].filter(Boolean), problems: [] };
  if (state === 'fixed') {
    return {
      kind: 'pass',
      text: `Page tested and fixed: ${count(fixed.length, 'problem')} found, none left`,
      more: [...fixed.map(({ text }) => `Fixed: ${text}`), opened, blocked, RUNS].filter(Boolean),
      problems: [],
    };
  }
  return { kind: 'pass', text: 'Page tested: no errors', more: [opened, blocked, RUNS].filter(Boolean), problems: [] };
}

export function listOf(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** What to ask the model when a page has problems. */
export function askForFix(problems) {
  const list = problems.map(({ text, line, code }) => `- ${text}${line ? ` (line ${line}: \`${code}\`)` : ''}`);
  return `The page has ${problems.length === 1 ? 'a problem' : 'some problems'}:\n${list.join('\n')}\n\nPlease fix ${problems.length === 1 ? 'it' : 'them'} and write out the whole page again.`;
}

// The line under an answer that says what was checked, and what was not.

import { readable } from './code-check.js';
import { SILENT, describeTried } from './page-report.js';
import { count, listOf } from './text.js';

const RUNS = 'This shows that the page runs, not that it does everything you asked for.';

/**
 * Returns { kind, text, more, problems } or null when there is nothing to say.
 * `kind` is 'pass', 'fail', 'partly' or 'none'. `more` has the details, one line each.
 * `problems` is what the model can be asked to fix. For a good page, these are remarks that may be nothing.
 */
export function describeCheck({ status, check, mismatch, again, was, parts }) {
  if (check) return describePage(check);
  if (status !== 'done') return null;
  const runs = parts.filter((part) => part.type === 'code' && part.ok);
  if (mismatch || again === 'undecided') {
    const more = [resultOf(runs), 'Open “Ran code” above and compare the two before you rely on the answer.'].filter(Boolean);
    return mismatch
      ? { kind: 'fail', text: 'The answer gives a different result than the code', more, problems: [] }
      : { kind: 'partly', text: 'Code was run, but it does not confirm the answer', more, problems: [] };
  }
  if (again === 'concluded') {
    const result = resultOf(runs);
    const more = result ? [result, 'See whether the answer follows from that.'] : ['Open “Ran code” above and see whether the answer follows from it.'];
    return { kind: 'partly', text: 'Worked out with code, but the conclusion is the model’s own', more, problems: [] };
  }
  const before = was && `At first the answer said: “${was}”`;
  if (again === 'doubted') {
    const more = [before, 'Open “Ran code” above and see which one does what you asked for before you rely on the answer.'];
    return { kind: 'partly', text: 'Worked out with code, but other code gave another result', more: more.filter(Boolean), problems: [] };
  }
  if (runs.some((run) => run.computed !== false)) {
    const isSplit = runs.some(({ alone }) => alone);
    const more = [
      again === 'confirmed' && !isSplit && `The ${runs.length > 1 ? 'last code' : 'code'} above was written without looking at the answer, and both give the same result.`,
      again === 'confirmed' && isSplit && 'Two programs that were written without looking at the answer give the same result, but a third one gave another.',
      again === 'corrected' && 'The code above gives another result, so the model wrote the answer again.',
      !again && 'The code above was run before the answer was given.',
      'Look the code over if a lot depends on it.',
    ];
    return { kind: 'pass', text: `Worked out with code${again === 'corrected' ? '. The first answer was different' : ''}`, more: [before, more.filter(Boolean).join(' ')].filter(Boolean), problems: [] };
  }
  const more = runs.length ? ['The code above only prints an answer the model already had, so it proves nothing.'] : [];
  return { kind: 'none', text: 'Not checked. Verify anything important.', more, problems: [] };
}

/** What the code gives in the end, if that is short, and if no other code gives something else. */
function resultOf(runs) {
  const result = readable(runs.findLast(({ computed }) => computed !== false)?.output ?? '');
  return result && result.length <= 80 && !runs.some(({ alone }) => alone) ? `The code gives: ${result}` : '';
}

function describePage({ state, problems, notes = [], fixed, tried, outside, unopened, unsure, unseen, tooBig, repairStopped, repairError }) {
  if (state === 'testing' || state === 'fixing') return null;
  if (state === 'untested') return { kind: 'none', text: 'Page not tested, because it was stopped first', more: [], problems: [] };
  if (unopened) return { kind: 'none', text: 'Page not tested, because the browser did not open it', more: [], problems };
  const did = tried ? describeTried(tried) : '';
  const opened = `The page was opened${did ? ` and tried out: ${did}` : ''}.`;
  const blocked = outside.length ? `Pages here cannot reach ${listOf(outside)}, so that part was not tested.` : '';
  const remarks = notes.map((text) => ({ text }));
  const noted = notes.length ? `, ${count(notes.length, 'remark')}` : '';

  if (state === 'failed') {
    const why = [
      tooBig && 'The page is too long for the model to fix it. A larger memory size in Settings would make room.',
      repairStopped && 'Fixing it was stopped.',
      repairError && `Fixing it did not work: ${repairError}`,
    ];
    return {
      kind: 'fail',
      text: `Page tested: it ${fixed.length ? 'still ' : ''}has ${problems.length === 1 ? 'a problem' : `${problems.length} problems`}`,
      more: [...why, blocked, ...notes].filter(Boolean),
      problems,
    };
  }
  if (unsure) return { kind: 'partly', text: `Page only partly tested${noted}`, more: [did ? opened : `${opened} ${SILENT}`, blocked].filter(Boolean), problems: remarks };
  if (unseen) {
    return {
      kind: 'partly',
      text: `Page tested: no errors${noted}. But the test never ran into your problem, so please try it yourself`,
      more: [...fixed.map(({ text }) => `Fixed: ${text}`), opened, blocked].filter(Boolean),
      problems: remarks,
    };
  }
  if (state === 'fixed') {
    return {
      kind: 'pass',
      text: `Page tested and fixed: ${count(fixed.length, 'problem')} found, none left${noted}`,
      more: [...fixed.map(({ text }) => `Fixed: ${text}`), opened, blocked, RUNS].filter(Boolean),
      problems: remarks,
    };
  }
  return { kind: 'pass', text: `Page tested: no errors${noted}`, more: [opened, blocked, RUNS].filter(Boolean), problems: remarks };
}

/** What to ask the model when a page has problems. */
export function askForFix(problems) {
  const list = problems.map(({ text, line, code }) => `- ${text}${code ? ` (${line ? `line ${line}: ` : ''}\`${code}\`)` : ''}`);
  return `The page has ${problems.length === 1 ? 'a problem' : 'some problems'}:\n${list.join('\n')}\n\nPlease say what causes ${problems.length === 1 ? 'it, and fix it' : 'them, and fix them'}.`;
}

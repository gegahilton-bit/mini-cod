// Having a page repaired by a model: what to ask, how to read the answer and whether it helped.
// The model is first asked for the lines that change, not for the whole page. Small models copy a long
// page as it is, mistakes included, and without a graphics card that takes them several minutes.

import { fenceLoosePage, findPage, replaceFence } from './pages.js';
import { SHORTCUT, findMistake, swapLines, swapStatements } from './patch.js';
import { findFences, listOf } from './text.js';

const EXPLAIN = 'First say in one or two sentences which lines of the code cause this, and what they have to say instead.';
// No code as an example here: small models take it for a part of the page.
const COPY = `copy the lines as they are now, and write the new ones below them, like this:

OLD:
\`\`\`
(the lines as they are now)
\`\`\`
NEW:
\`\`\`
(the lines that take their place)
\`\`\``;

/** The ways to ask for a repair. The later ones take longer, but there is less that can go wrong. */
const FORMS = {
  lines: `${EXPLAIN} Then write only the lines that change, not the whole page. For each place, ${COPY}`,
  functions: `${EXPLAIN} Then write every function that has to change as a whole, from its first line to its last bracket, in a \`\`\`javascript block. It takes the place of the function with the same name. Do not write the whole page.

For a change in the HTML, the CSS or outside of all functions, ${COPY}`,
  page: `${EXPLAIN} Then write the complete corrected page in one \`\`\`html block, from the first line to </html>, leaving nothing out.`,
};

/**
 * The messages for the model. `form` is one of the FORMS.
 * `tried` is what the last attempt came to, when it did not help: { answer, problems, lost, broken }.
 */
export function askForRepair({ html, report, request, form = 'lines', tried = null }) {
  const list = report.problems.map(({ text, line, code, hint }, index) =>
    [`${index + 1}. ${text}${code ? `${line ? `, at line ${line}` : ''}: \`${code}\`` : ''}`, hint].filter(Boolean).join('. '));
  const text = [
    replaceFence('', { start: 0, end: 0 }, html),
    `This page was made for the request: “${request.slice(0, 1500)}”`,
    `It was opened in a browser and tried, and this went wrong:\n${list.join('\n')}`,
    report.notes?.length > 0 && `This may be a mistake as well: ${report.notes.join(' ')}`,
    tried && describeAttempt(tried),
    FORMS[form],
  ];
  return [
    { role: 'system', text: 'You find and fix mistakes in web pages.' },
    { role: 'user', text: text.filter(Boolean).join('\n\n') },
  ];
}

/** Only the idea is told, not the code. Seeing that again, models take it for a part of the page. */
function describeAttempt({ answer, problems, lost, broken }) {
  const idea = wordsOf(answer).replace(/\s+/g, ' ');
  const before = idea ? `Someone tried this before: “${idea.length > 600 ? `${idea.slice(0, 600)}…` : idea}”` : 'Someone tried to fix this before.';
  const missing = lost.map((old) => `\`\`\`\n${old.slice(0, 400)}\n\`\`\``).join('\n');
  const results = [
    broken && `The new lines did not fit in, so that the script could not be read any more (${broken}). The idea itself may be right.`,
    problems.length > 0 && `It did not help. With the changes, this went wrong: ${problems.map(({ text }) => text).join('; ')}. So look for another cause.`,
    lost.length > 0 && `These lines could not be replaced, because they are not in the page like this, or more than once:\n\n${missing}\n\nCopy them exactly, together with a line above or below that is only there once.`,
  ].filter(Boolean);
  if (!results.length) results.push('It did not change anything on the page.');
  return `${before}\n\n${results.join('\n\n')}\n\nThe page above is without those changes.`;
}

/**
 * Finds the repaired page in an answer, as { html, lost, broken }. `html` is '' when there is none that can be used.
 * `lost` has the lines that were to be changed but could not be found, and `broken` what is wrong with a script that cannot
 * be read any more. `acorn` is the JavaScript parser. Without it, code only counts when it comes with the lines it replaces.
 */
export function readRepair(answer, html, acorn = null) {
  const page = findPage(fenceLoosePage(answer))?.html ?? '';
  const { edited, lost } = applyChanges(html, answer, acorn);
  const versions = (/<html[\s>]|<!doctype/i.test(page) ? [page, edited] : [edited, page])
    .filter((version) => !isSame(version, html) && isWhole(version, html));
  const mistakes = versions.map((version) => (acorn && !findMistake(html, acorn) ? findMistake(version, acorn) : ''));
  return { html: versions[mistakes.indexOf('')] ?? '', lost, broken: mistakes.includes('') ? '' : mistakes[0] ?? '' };
}

/** What the model said before it wrote any code, for people to read. */
export function wordsOf(answer) {
  const [first] = findFences(fenceLoosePage(answer));
  const paragraphs = answer.slice(0, first?.start).trim().split(/\n\s*\n/);
  while (/:[\s*_]*$/.test(paragraphs.at(-1) ?? '')) paragraphs.pop(); // “Here are the lines that change:”
  return paragraphs.join('\n\n');
}

const isSame = (one, other) => one.replace(/\s+/g, ' ').trim() === other.replace(/\s+/g, ' ').trim();

/** Models like to shorten: "// the rest stays the same". Such a page would be worse than the broken one. */
function isWhole(page, original) {
  return page.length >= original.length * 0.5 && (!SHORTCUT.test(page) || SHORTCUT.test(original));
}

/** Puts everything into the page that an answer wants to change: pairs of old and new lines, and code that shows by itself where it belongs. */
function applyChanges(html, answer, acorn) {
  const fences = findFences(answer).filter(({ closed }) => closed);
  const lost = [];
  let edited = html;
  const place = (code) => {
    const changed = acorn && swapStatements(edited, code, acorn);
    if (changed) edited = changed;
    return Boolean(changed);
  };
  for (let index = 0; index < fences.length; index++) {
    const [old, now] = [fences[index], fences[index + 1]];
    if (!now || !isPair(answer, fences[index - 1]?.end ?? 0, old, now)) {
      if (!/<html[\s>]|<!doctype/i.test(old.code)) place(old.code);
      continue;
    }
    index++;
    if (isSame(old.code, now.code)) continue;
    const changed = swapLines(edited, old.code, now.code);
    if (changed !== null) edited = changed;
    else if (!place(now.code)) lost.push(old.code.trim());
  }
  return { edited, lost };
}

/** Whether two code blocks are old lines and what comes in their place. The label for the old ones is left out quite often. */
function isPair(answer, start, old, now) {
  const between = answer.slice(old.end, now.start);
  return /\bnew\b[^\n]*\s*$/i.test(between) || (/\bold\b[^\n]*\s*$/i.test(answer.slice(start, old.start)) && !between.trim());
}

// ---------------------------------------------------------------- whether it helped

const WEIGHT = { still: 12, stuck: 6, blank: 6, storm: 6, deaf: 6, error: 3, idle: 2, slip: 2, missing: 1, link: 1, note: 1 };

/** A script that cannot be read hides every other mistake in it, so it counts for the most. So does one that never gets anything done. */
function severity({ problems }) {
  return problems.reduce((sum, { kind, text }) => sum + (/^SyntaxError/.test(text) ? 12 : WEIGHT[kind] ?? 3), 0);
}

/** A page that could not be tested has no problems on its list either. That does not make it better than one that was tested. */
const isKnown = ({ unsure, unopened }) => !unsure && !unopened;

export function isBetter(report, than) {
  if (isKnown(than) && !isKnown(report)) return false;
  const difference = severity(report) - severity(than);
  if (difference) return difference < 0;
  return report.problems.map(({ text }) => text).join() !== than.problems.map(({ text }) => text).join();
}

/** What the model has to know about a version that did not help. */
export function whatWentWrong({ outside = [], ...report }) {
  if (report.problems.length || isKnown(report)) return report.problems;
  return [{ text: outside.length ? `the page needs something from ${listOf(outside)}, which cannot be reached` : 'the page did not answer any more' }];
}

/**
 * A button that did nothing is not repaired by hiding it for good.
 * `accused` has the names of all buttons that did nothing before.
 */
export function withLosses(report, accused) {
  const lost = (report.unused ?? []).filter(({ name, label }) => accused.has(name) || accused.has(label));
  if (!lost.length) return report;
  const [{ line, code }] = lost;
  const names = listOf(lost.map(({ label }) => `“${label}”`));
  const problem = {
    kind: 'idle',
    text: `${names} ${lost.length === 1 ? 'was' : 'were'} there before the repair, and can never be used now`,
    hint: 'It has to show up and do its work as soon as it is needed.',
    ...(code && { line, code }),
  };
  return { ...report, problems: [...report.problems, problem] };
}

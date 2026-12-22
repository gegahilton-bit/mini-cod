// Having a page repaired by a model: what to ask, how to read the answer and whether it helped.
// The model is asked for the lines that change, not for the whole page. Small models copy a long page
// as it is, mistakes included, and without a graphics card that takes them several minutes.

import { fenceLoosePage, findPage, replaceFence } from './pages.js';
import { findFences, listOf } from './text.js';

const EXPLAIN = 'First say in one or two sentences which lines of the code cause this, and what they have to say instead.';
const ONLY_CHANGES = `${EXPLAIN} Then write only the lines that change, not the whole page. For each place, copy the lines as they are now, and write the new ones below them, like this:

OLD:
\`\`\`
let n = 1;
\`\`\`
NEW:
\`\`\`
let n = 2;
\`\`\``;
const WHOLE_PAGE = `${EXPLAIN} Then write the complete corrected page in one \`\`\`html block, from the first line to </html>, leaving nothing out.`;

/**
 * The messages for the model. With `whole`, it is asked for the whole page.
 * `tried` is what the last attempt came to, when it did not help: { answer, problems, lost }.
 */
export function askForRepair({ html, report, request, whole = false, tried = null }) {
  const list = report.problems.map(({ text, line, code, hint }, index) =>
    [`${index + 1}. ${text}${code ? `${line ? `, at line ${line}` : ''}: \`${code}\`` : ''}`, hint].filter(Boolean).join('. '));
  const text = [
    replaceFence('', { start: 0, end: 0 }, html),
    `This page was made for the request: “${request.slice(0, 1500)}”`,
    `It was opened in a browser and tried, and this went wrong:\n${list.join('\n')}`,
    report.notes?.length > 0 && `This may be a mistake as well: ${report.notes.join(' ')}`,
    tried && describeAttempt(tried),
    whole ? WHOLE_PAGE : ONLY_CHANGES,
  ];
  return [
    { role: 'system', text: 'You find and fix mistakes in web pages.' },
    { role: 'user', text: text.filter(Boolean).join('\n\n') },
  ];
}

function describeAttempt({ answer, problems, lost }) {
  if (!lost.length && !problems.length) return 'An earlier answer to this did not change anything on the page.';
  const quote = answer.length < 4000 && !findPage(answer) ? `:\n\n<earlier_answer>\n${answer.trim()}\n</earlier_answer>` : '.';
  const missing = lost.map((old) => `\`\`\`\n${old.slice(0, 400)}\n\`\`\``).join('\n');
  return [
    `This was tried before${quote}`,
    problems.length > 0 && `It did not help. With it, this went wrong: ${problems.map(({ text }) => text).join('; ')}. So look for another cause.`,
    lost.length > 0 && `These lines could not be replaced, because they are not in the page like this, or more than once:\n\n${missing}\n\nCopy them exactly, together with a line above or below that is only there once.`,
  ].filter(Boolean).join('\n\n');
}

/** Returns the repaired page, or '' when the answer has none, and the lines that were to be changed but could not be found. */
export function readRepair(answer, html) {
  const page = findPage(fenceLoosePage(answer))?.html ?? '';
  const { edited, lost } = applyChanges(html, answer);
  const versions = /<html[\s>]|<!doctype/i.test(page) ? [page, edited] : [edited, page];
  return { html: versions.find((version) => !isSame(version, html) && isWhole(version, html)) ?? '', lost };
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
  if (page.length < original.length * 0.5) return false;
  const shortcut = /(\/\/|\/\*|<!--|#)\s*(\.\.\.|…|\(?\s*(the )?(rest|remaining|remainder|other|existing|previous)\b[^\n]*\b(code|same|unchanged|here|functions?|styles?|of the)\b)/i;
  return !shortcut.test(page) || shortcut.test(original);
}

// ---------------------------------------------------------------- putting changed lines into the page

/** Goes through all pairs of code blocks, one with the old lines and one with the new ones. */
function applyChanges(html, answer) {
  const fences = findFences(answer);
  const lost = [];
  let edited = html;
  for (let index = 1; index < fences.length; index++) {
    const [old, now] = [fences[index - 1], fences[index]];
    const before = answer.slice(fences[index - 2]?.end ?? 0, old.start);
    const between = answer.slice(old.end, now.start);
    // The label for the old lines is left out quite often.
    const isPair = /\bnew\b[^\n]*\s*$/i.test(between) || (/\bold\b[^\n]*\s*$/i.test(before) && !between.trim());
    if (!isPair || !now.closed) continue;
    index++;
    if (isSame(old.code, now.code)) continue;
    const changed = swap(edited, old.code, now.code);
    if (changed === null) lost.push(old.code.trim());
    else edited = changed;
  }
  return { edited, lost };
}

const squash = (line) => line.trim().replace(/\s+/g, ' ');
const indentOf = (line) => /^\s*/.exec(line)[0];

/** Puts `now` in the place of `old`. Returns null when that is not in the page, or more than once. */
function swap(html, old, now) {
  const lines = html.split('\n');
  const wanted = old.split('\n').filter((line) => line.trim());
  if (!wanted.length) return null;
  const places = placesOf(lines.map(squash), wanted.map(squash));
  if (places.length > 1) return null;
  if (places.length) { // Models often change the spaces at the start of the lines.
    const [[from, to]] = places;
    const [was, is] = [indentOf(wanted[0]), indentOf(lines[from])];
    const fresh = now.trim() ? now.split('\n').map((line) => (line.trim() ? is + (line.startsWith(was) ? line.slice(was.length) : line.trimStart()) : '')) : [];
    return [...lines.slice(0, from), ...fresh, ...lines.slice(to)].join('\n');
  }
  const part = old.trim(); // It may be only a part of a line.
  const at = html.indexOf(part);
  if (at < 0 || html.includes(part, at + 1)) return null;
  return html.slice(0, at) + now.trim() + html.slice(at + part.length);
}

/** Everywhere `wanted` is found in `lines`, as [first line, line after the last one]. Empty lines do not matter. */
function placesOf(lines, wanted) {
  const places = [];
  for (let from = 0; from < lines.length; from++) {
    let to = from;
    let found = 0;
    while (to < lines.length && found < wanted.length && (lines[to] === wanted[found] || (found && !lines[to]))) {
      if (lines[to]) found++;
      to++;
    }
    if (found === wanted.length) places.push([from, to]);
  }
  return places;
}

// ---------------------------------------------------------------- whether it helped

const WEIGHT = { stuck: 6, blank: 6, storm: 6, deaf: 6, error: 3, idle: 2, slip: 2, missing: 1, link: 1, note: 1 };

/** A script that cannot be read hides every other mistake in it, so it counts for the most. */
function severity({ problems }) {
  return problems.reduce((sum, { kind, text }) => sum + (/^SyntaxError/.test(text) ? 12 : WEIGHT[kind] ?? 3), 0);
}

export function isBetter(report, than) {
  const difference = severity(report) - severity(than);
  if (difference) return difference < 0;
  return report.problems.map(({ text }) => text).join() !== than.problems.map(({ text }) => text).join();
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

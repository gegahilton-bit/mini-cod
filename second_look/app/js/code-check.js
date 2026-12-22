// A look at the code a model wrote, before its result is trusted.

/** Every node of a syntax tree made by Acorn. */
export function* nodesOf(tree) {
  const queue = [tree];
  while (queue.length) {
    const node = queue.pop();
    yield node;
    for (const key in node) {
      const value = node[key];
      if (key === 'loc' || value === null || typeof value !== 'object') continue;
      if (Array.isArray(value)) queue.push(...value.filter((item) => item && typeof item.type === 'string'));
      else if (typeof value.type === 'string') queue.push(value);
    }
  }
}

// Calls that only bring a value into shape or print it.
const SHOWS = /^(log|info|warn|error|table|dir|stringify|toString|toLocaleString|join|trim)$/;

/**
 * False when the code only prints what the model had already decided, as in console.log("Canberra").
 * Running that proves nothing, so it must not count as a check.
 */
export function computes(tree) {
  for (const node of nodesOf(tree)) {
    if (node.type === 'BinaryExpression' && !isText(node)) return true;
    if (node.type === 'AssignmentExpression' && node.operator !== '=' && !isText(node.right)) return true;
    if (node.type === 'UpdateExpression' || node.type === 'NewExpression') return true;
    if (node.type === 'MemberExpression' && /^(length|size)$/.test(node.property.name)) return true;
    if (node.type !== 'CallExpression') continue;
    // What a function of the code itself does is seen when its body is looked at.
    const { type, name, property } = node.callee;
    if (type === 'Identifier' ? /^(parseInt|parseFloat|eval)$/.test(name) : type === 'MemberExpression' && !SHOWS.test(property.name)) return true;
  }
  return false;
}

/** True for texts and for texts put together, such as 'The answer is ' + answer. */
function isText(node) {
  if (node.type === 'TemplateLiteral') return true;
  if (node.type === 'Literal') return typeof node.value === 'string';
  return node.type === 'BinaryExpression' && node.operator === '+' && (isText(node.left) || isText(node.right));
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** What the numbers mean that code printed for a day of the week or a month. They count from 0, which is easy to get wrong. */
export function explainNumbers(tree, output) {
  return [['Day', WEEKDAYS], ['Month', MONTHS]].map(([part, names]) => {
    if (!prints(tree, new RegExp(`^get(UTC)?${part}$`))) return '';
    const known = [...new Set(output.match(/(?<![\d.,:/-])\d{1,2}(?![\d.,:/-]*\d)/g))].filter((number) => names[number]);
    return known.length ? `(In get${part}(), ${known.map((number) => `${number} is ${names[number]}`).join(', ')}.)` : '';
  }).filter(Boolean).join('\n');
}

/** Whether code prints what a method such as getDay() returned, just as it is. */
function prints(tree, method) {
  const nodes = [...nodesOf(tree)];
  const isCall = (node) => node?.type === 'CallExpression' && method.test(node.callee.property?.name);
  const names = nodes.filter((node) => node.type === 'VariableDeclarator' && isCall(node.init)).map((node) => node.id.name);
  const holds = (node) => {
    if (node?.type === 'Identifier') return names.includes(node.name);
    if (node?.type === 'BinaryExpression') return isText(node) && [node.left, node.right].some(holds);
    return isCall(node) || [...(node?.expressions ?? []), ...(node?.elements ?? []), ...(node?.properties ?? []).map((item) => item.value)].some(holds);
  };
  const logged = nodes.flatMap((node) => (node.type === 'CallExpression' && node.callee.object?.name === 'console' ? node.arguments : []));
  return [...logged, tree.body.at(-1)?.expression].some(holds);
}

/** False for output that settles nothing, such as an empty one or NaN. */
export function provesSomething(output) {
  return !/^(\s|NaN|undefined|null|-?Infinity|\[object \w+\])*$/.test(output);
}

/**
 * True when the answer gives another day of the week or other numbers than the code that was run for it.
 * Rounded numbers, fractions, percentages and "1.2 million" count as the same, and what is repeated from
 * the question or belongs to a block of code does not count. Single digits are often written as words, so
 * when the code printed nothing longer, no numbers are compared.
 */
export function contradicts(outputs, answer, question) {
  const output = outputs.join('\n');
  const [printed, named] = [weekdays(output), weekdays(answer)];
  if (printed.length === 1 && !named.includes(printed[0]) && named.filter((day) => !weekdays(question).includes(day)).length === 1) return true;
  if (!numbers(output).some((digits) => digits.length > 1)) return false;
  const text = answer.replace(/^\s*\d+[.)]\s/gm, ''); // The numbers of a list.
  if (shareNumber(text, output)) return false;
  const known = [...numbers(question), ...pieces(question)];
  return numbers(text.replace(/```[\s\S]*?(```|$)/g, '')).some((given) => !known.includes(given));
}

/** True when a result of the code can be found in the answer. */
export function repeats(outputs, answer) {
  const output = outputs.join('\n');
  return shareNumber(answer, output) || weekdays(output).some((day) => weekdays(answer).includes(day));
}

/** The first three letters of every day of the week in a text, also in "Sun Jul 20 1969". */
const weekdays = (text) => [...new Set(text.match(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(?=(s|nes|rs|ur)?day\b| [A-Z][a-z]{2} \d)/g))];

function shareNumber(one, other) {
  const [these, those] = [one, other].map((text) => [...numbers(text), ...fractions(text)]);
  if (these.some((a) => those.some((b) => isSame(a, b)))) return true;
  const parts = pieces(other); // "120,345" may also be two numbers.
  return pieces(one).some((piece) => parts.includes(piece));
}

/** The digits that matter in every number of a text: "1,250.00" and "0.0125" both give "125". */
const numbers = (text) => digitsOf(text.match(/\d{1,3}(?:[.,'’\s]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g));
const pieces = (text) => digitsOf(text.match(/\d+(?:\.\d+)?/g));

/** "1/8" and "\\frac{1}{8}" as the digits of 0.125. */
function fractions(text) {
  const found = [...text.matchAll(/(\d+)\s*\/\s*(\d+)|frac\{(\d+)\}\{(\d+)\}/g)];
  return digitsOf(found.map(([, a, b, c, d]) => String((a ?? c) / (b ?? d))));
}

function digitsOf(found) {
  return (found ?? []).map((number) => number.replace(/\D/g, '').replace(/^0+|0+$/g, '')).filter(Boolean);
}

/** The same digits, or the same after rounding one of the two. */
function isSame(one, other) {
  const near = 0.50001 * 10 ** -Math.max(2, Math.min(one.length, other.length));
  const [a, b] = [Number(`0.${one}`), Number(`0.${other}`)];
  return [a - b, a - b * 10, a * 10 - b].some((difference) => Math.abs(difference) <= near); // 99.96 may become 100.
}

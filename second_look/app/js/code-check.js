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

/** False for output that settles nothing, such as an empty one or NaN. */
export function provesSomething(output) {
  return !/^(\s|NaN|undefined|null|-?Infinity|\[object \w+\])*$/.test(output);
}

/**
 * True when the answer gives other numbers than the code that was run for it. Rounded numbers, fractions,
 * percentages and "1.2 million" count as the same, and numbers repeated from the question do not count.
 * Single digits are often written as words, so when the code printed nothing longer, nothing is compared.
 */
export function contradicts(outputs, answer, question) {
  const output = outputs.join('\n');
  if (!numbers(output).some((digits) => digits.length > 1)) return false;
  const text = answer.replace(/^\s*\d+[.)]\s/gm, ''); // The numbers of a list.
  if (shareNumber(text, output)) return false;
  const known = [...numbers(question), ...pieces(question)];
  return numbers(text).some((given) => !known.includes(given));
}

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

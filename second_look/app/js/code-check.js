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

/** What to know about the numbers that code printed: days and months count from 0, and 0.1 + 0.2 gives 0.30000000000000004. */
export function explainNumbers(tree, output) {
  const named = [['Day', WEEKDAYS], ['Month', MONTHS]].map(([part, names]) => {
    if (!prints(tree, new RegExp(`^get(UTC)?${part}$`))) return '';
    const known = [...new Set(output.match(/(?<![\d.,:/-])\d{1,2}(?![\d.,:/-]*\d)/g))].filter((number) => names[number]);
    return known.length ? `(In get${part}(), ${known.map((number) => `${number} is ${names[number]}`).join(', ')}.)` : '';
  });
  const tails = [...new Set(output.match(LONG_NUMBER))]
    .filter((number) => withoutTail(number) !== number)
    .slice(0, 5).map((number) => `${number} is ${withoutTail(number)}`);
  return [...named, tails.length && `(${tails.join(', ')}, apart from ${ROUNDING}.)`].filter(Boolean).join('\n');
}

const LONG_NUMBER = /(?<![\w.])\d+\.\d{9,}(?![\w.])/g;
/** 0.3 for 0.30000000000000004, and other numbers just as they are. */
const withoutTail = (number) => {
  const short = String(Number(Number(number).toPrecision(13)));
  return number.length - short.length > 6 ? short : number;
};
const ROUNDING = 'the tiny rounding errors that computers make';

/** What to know about the results that rounding.js has put right. */
export function explainRounding(corrected = new Map()) {
  const changes = [...corrected].map(([plain, result]) => `${plain} instead of ${result}`);
  return changes.length ? `(Without a correction, JavaScript gives ${changes.join(', ')} here, because of ${ROUNDING}.)` : '';
}

const without = (output, words) => output.replace(new RegExp(`\n\\([^\n]*${words} ${ROUNDING}\\.\\)$`, 'gm'), '');
/** Printed text without what JavaScript would have printed instead. */
export const withoutCorrections = (output) => without(output, 'because of');
/** Printed text without all that was said about rounding, because the rest only repeats the results. */
export const withoutRounding = (output) => without(withoutCorrections(output), 'apart from');
/** Printed text for people, on one line: without what was said about rounding, and with 0.3 instead of 0.30000000000000004. */
export const readable = (output) => withoutRounding(output).replace(LONG_NUMBER, withoutTail).replace(/\s+/g, ' ').trim();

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
  return !/^(\s|NaN|undefined|null|-?Infinity|Invalid Date|\[object \w+\])*$/.test(output);
}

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

/**
 * False when the code printed a number and the answer gives other ones instead. Rounded numbers,
 * percentages and "1.2 million" count as the same. Words and small numbers can be said in many ways,
 * so they are not compared.
 */
export function showsResult(output, answer) {
  const printed = digitsIn(output).filter((digits) => digits.length > 1);
  if (!printed.length) return true;
  const shown = digitsIn(answer);
  return printed.some((exact) => shown.some((given) => exact === given || isRounded(exact, given)));
}

/** The digits that matter in every number of a text: "1,250.00" and "0.0125" both give "125". */
function digitsIn(text) {
  const numbers = text.match(/\d{1,3}(?:[.,'’\s]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g) ?? [];
  return numbers.map((number) => number.replace(/\D/g, '').replace(/^0+|0+$/g, '')).filter(Boolean);
}

function isRounded(exact, given) {
  const near = 0.50001 * 10 ** -Math.max(2, given.length);
  const [a, b] = [Number(`0.${exact}`), Number(`0.${given}`)];
  return Math.abs(a - b) <= near || Math.abs(a - b * 10) <= near; // The second is for 99.96, which becomes 100.
}

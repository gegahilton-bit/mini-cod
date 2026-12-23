// Rounding in the code that a model writes. For a computer, 15.12 / 0.09 is 168.00000000000003, so rounding up makes 169
// tiles of it, and 1.845 is a tiny bit less than that, so it becomes 1.84. Two programs would agree on the same mistake.

/** Whether code rounds numbers. */
export const rounds = (code) => /\b(ceil|floor|trunc|round|toFixed)\b/.test(code);
const ANY_ROUNDING = /\b(ceil|floor|trunc|f?round|toFixed|toPrecision|toLocaleString|NumberFormat|parseInt)\b|~~|\|\s*0\b|>>/;

/**
 * What a program printed, with its digits written out if it is one exact number: when a program does not round,
 * 2.5 means 2.500000000000, and an answer of 2.51 is not the same.
 */
export function exactly({ code, output }) {
  const [number, part] = output.trim().match(/^-?\d+(\.\d+)?$/) ?? [];
  return !number || ANY_ROUNDING.test(code) ? output : `${number}${part ? '' : '.'}${'0'.repeat(12)}`;
}

/**
 * Makes rounding work as on paper. Returns what plain JavaScript would have given, and what it is now, for the first few
 * numbers where that differs. This function is copied into the sandbox, so it must not use anything from outside itself.
 */
export function useRounding() {
  const { Math, Number, Map, String } = globalThis;
  const { abs, max, min, round } = Math;
  const { toFixed } = Number.prototype;
  const corrected = new Map();
  /** The multiple of `step` that a number would be without the errors of the computer, or else the number itself. */
  const onPaper = (number, step) => {
    const near = round(number / step) * step;
    return abs(number - near) <= min(1e-9, max(1, abs(number)) * 2 ** -46) ? near : number;
  };
  const correct = (plain, result) => {
    if (plain !== result && corrected.size < 3 && String(plain) !== String(result)) corrected.set(String(plain), String(result)); // NaN is not equal to NaN.
    return result;
  };
  for (const [name, step] of [['ceil', 1], ['floor', 1], ['trunc', 1], ['round', 0.5]]) {
    const plain = Math[name];
    Math[name] = (number) => correct(plain(number), plain(onPaper(number, step)));
  }
  Number.prototype.toFixed = function (digits = 0) {
    const size = 10 ** digits;
    const scaled = onPaper(this * size, 0.5);
    const isHalf = abs(scaled % 1) === 0.5; // 184.5 goes up to 185, and -184.5 to -185.
    return correct(toFixed.call(this, digits), toFixed.call(isHalf ? (scaled + (scaled < 0 ? -0.5 : 0.5)) / size : this, digits));
  };
  return corrected;
}

// Text helpers with no browser dependency.

let counter = 0;

/** A short id that is unique in this browser and sorts by creation time. */
export function newId() {
  counter = (counter + 1) % 1296;
  const random = Math.floor(Math.random() * 60466176).toString(36).padStart(5, '0');
  return Date.now().toString(36).padStart(9, '0') + counter.toString(36).padStart(2, '0') + random;
}

/**
 * Some servers put a model's reasoning inside the reply as "<think>…</think>".
 * This takes it out again, however the text is cut up. Only an opening tag at the
 * very start counts, so an answer that talks about the tag is left alone.
 */
export class ThinkSplitter {
  #mode = 'start';
  #held = '';
  #trim = false;

  push(piece) {
    this.#held += piece;
    const out = { thinking: '', text: '' };
    if (this.#mode === 'start') {
      const seen = this.#held.trimStart();
      if (seen.length < OPEN.length && OPEN.startsWith(seen)) return out;
      if (seen.startsWith(OPEN)) {
        this.#mode = 'thinking';
        this.#held = seen.slice(OPEN.length);
      } else {
        this.#mode = 'text';
      }
    }
    if (this.#mode === 'thinking') {
      const end = this.#held.indexOf(CLOSE);
      if (end < 0) {
        const keep = overlap(this.#held, CLOSE);
        out.thinking = this.#held.slice(0, this.#held.length - keep);
        this.#held = this.#held.slice(this.#held.length - keep);
        return out;
      }
      out.thinking = this.#held.slice(0, end);
      this.#held = this.#held.slice(end + CLOSE.length);
      this.#mode = 'text';
      this.#trim = true;
    }
    if (this.#trim) {
      this.#held = this.#held.trimStart();
      if (!this.#held) return out;
      this.#trim = false;
    }
    out.text = this.#held;
    this.#held = '';
    return out;
  }

  end() {
    const held = this.#held;
    this.#held = '';
    if (this.#mode === 'thinking') return { thinking: held, text: '' };
    return { thinking: '', text: this.#trim ? held.trimStart() : held };
  }
}

const OPEN = '<think>';
const CLOSE = '</think>';

/** Length of the longest end of `text` that is also a start of `word`. */
function overlap(text, word) {
  for (let n = Math.min(text.length, word.length - 1); n > 0; n--) {
    if (text.endsWith(word.slice(0, n))) return n;
  }
  return 0;
}

/**
 * True when a reply is stuck: the same passage at least 12 times over 2,400 characters,
 * or thousands of digits in a row. Small models can do this until something stops them.
 */
export function isStuck(text) {
  const span = 2400;
  if (text.length < span) return false;
  if (/^\d{3000}$/.test(text.slice(-3000))) return true;
  const end = text.length;
  for (let period = 1; period <= span / 12; period++) {
    let i = end - 1;
    const stop = end - span;
    while (i - period >= stop && text[i] === text[i - period]) i--;
    if (i - period < stop) return true;
  }
  return false;
}

/** A cautious guess at how many tokens a text takes. It leans high, so requests fit. */
export function estimateTokens(text) {
  let tokens = 0;
  for (let i = 0; i < text.length; i++) tokens += weight(text.charCodeAt(i), text.charCodeAt(i - 1), text.charCodeAt(i + 1));
  return Math.ceil(tokens);
}

const isDigit = (code) => code >= 48 && code <= 57;

/** Fitted to the tokenizers of Qwen 3.5, gpt-oss and Llama 3. */
function weight(code, before, after) {
  if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90)) return 0.25;
  if (isDigit(code)) return 1;
  if (code < 128) return isDigit(before) || isDigit(after) ? 1 : code === 32 ? 0.05 : 0.7;
  if (code >= 0xd800 && code <= 0xdfff) return 1.4; // Half of an emoji.
  if (code >= 0x370 && code < 0x1e00) return 0.5; // Greek, Cyrillic, Arabic, Hindi, Thai and others.
  return code >= 0x2e80 ? 0.8 : 1; // Chinese, Japanese and Korean, or letters with accents and symbols.
}

/**
 * Finds the fenced code blocks in a Markdown text.
 * `start` and `end` cover the whole block, `codeStart` and `codeEnd` only the code.
 */
export function findFences(text) {
  const fences = [];
  let open = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const next = at + line.length + 1;
    if (open) {
      const close = line.match(/^[ \t]*(`{3,}|~{3,})[ \t\r]*$/);
      if (close && close[1][0] === open.mark[0] && close[1].length >= open.mark.length) {
        fences.push(finish(open, at, Math.min(next - 1, text.length), true));
        open = null;
      }
    } else {
      const start = line.match(/^([ \t]*(?:[-*+] |\d+[.)] )?[ \t]*)(`{3,}|~{3,})[ \t]*([^`\r]*?)[ \t\r]*$/);
      if (start) {
        open = { at, codeStart: next, indent: start[1].length, mark: start[2], info: start[3] };
      }
    }
    at = next;
  }
  if (open) fences.push(finish(open, text.length, text.length, false));
  return fences;

  function finish({ at: start, codeStart, indent, info }, codeEnd, end, closed) {
    const from = Math.min(codeStart, text.length);
    let code = text.slice(from, Math.max(from, codeEnd));
    if (code.endsWith('\n') && closed) code = code.slice(0, -1);
    if (indent) code = code.replace(new RegExp(`^[ \\t]{1,${indent}}`, 'gm'), '');
    return { lang: (info.split(/[\s{,:]/)[0] || '').toLowerCase(), code, start, end, codeStart: from, codeEnd, closed };
  }
}

/** A chat title made from the first message. */
export function makeTitle(text, limit = 48) {
  const line = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .split('\n')
    .map((part) => part.replace(/^[#>*\-\s]+/, '').trim())
    .find(Boolean);
  if (!line) return 'New chat';
  const chars = [...line.replace(/\s+/g, ' ')];
  if (chars.length <= limit) return chars.join('');
  const cut = chars.slice(0, limit).join('');
  const space = cut.lastIndexOf(' ');
  return (space > limit / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '') + '…';
}

/** "3.4 GB", "420 MB", "12 KB" */
export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.ceil(bytes / 1e3)} KB`;
}

/** "8 seconds", "2 min 5 s" */
export function formatDuration(seconds) {
  const whole = Math.max(1, Math.round(seconds));
  if (whole < 60) return whole === 1 ? '1 second' : `${whole} seconds`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)} min${rest ? ` ${rest} s` : ''}`;
}

/** A time to come: "at 14:30", "at midnight", "on Tuesday at 08:00" or "on 3 January" */
export function formatMoment(time, now = Date.now()) {
  const date = new Date(time);
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  if (Math.abs(time - midnight) < 60000) return 'at midnight';
  const clock = `at ${date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (time < midnight) return clock;
  if (time - now < 6 * 864e5) return `on ${date.toLocaleDateString('en-GB', { weekday: 'long' })} ${clock}`;
  return `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
}

/** "1 button", "3 buttons" */
export function count(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

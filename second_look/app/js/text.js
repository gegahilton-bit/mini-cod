// Text helpers with no browser dependency.

let counter = 0;

/** A short id that is unique in this browser and sorts by creation time. */
export function newId() {
  counter = (counter + 1) % 1296;
  const random = Math.floor(Math.random() * 60466176).toString(36).padStart(5, '0');
  return Date.now().toString(36).padStart(9, '0') + counter.toString(36).padStart(2, '0') + random;
}

/**
 * Some servers leave a model's reasoning inside the reply, as "<think>…</think>" at the start.
 * This takes it out again, however the text is cut up. Others leave out the opening tag, so that
 * only the end shows that everything before it was reasoning. `wasThinking` says so: it means the
 * text that has been passed on so far. An answer that talks about the tags is left alone.
 */
export class ThinkSplitter {
  #mode = 'start';
  #held = ''; // Not passed on yet, because it may be part of a tag.
  #past = ''; // The last bit of the text that was passed on.
  #hasOpening = false;
  #late = false; // Whether the reasoning only turned out to be that at its end.

  push(piece) {
    const out = { wasThinking: false, thinking: '', text: '' };
    this.#held += piece;
    while (this.#step(out));
    return out;
  }

  end() {
    const held = this.#held;
    this.#held = '';
    if (this.#mode === 'thinking') return { wasThinking: false, thinking: held, text: '' };
    return { wasThinking: false, thinking: '', text: this.#mode === 'gap' ? held.trimStart() : held };
  }

  /** Works through what is held. Returns false when more has to arrive first. */
  #step(out) {
    if (this.#mode === 'start') {
      const seen = this.#held.trimStart();
      if (seen.length < OPEN.length && OPEN.startsWith(seen)) return false;
      this.#mode = seen.startsWith(OPEN) ? 'thinking' : 'text';
      if (this.#mode === 'thinking') this.#held = seen.slice(OPEN.length);
      return true;
    }
    if (this.#mode === 'gap') { // Between the end of the reasoning and the answer.
      this.#held = this.#held.trimStart();
      if (!this.#held) return false;
      if (this.#late) {
        out.wasThinking = true;
        out.thinking += out.text;
        out.text = '';
      }
      this.#mode = 'text';
      this.#past = '';
      return true;
    }

    const at = this.#held.indexOf(CLOSE);
    const before = this.#take(at < 0 ? this.#held.length - overlap(this.#held, CLOSE) : at);
    if (this.#mode === 'thinking') {
      out.thinking += before;
      if (at < 0) return false;
      this.#take(CLOSE.length);
      this.#mode = 'gap';
      return true;
    }
    this.#passOn(before, out);
    if (at < 0) return false;
    const tag = this.#take(CLOSE.length);
    if (!this.#hasOpening && ENDS_THINKING.test(this.#past)) {
      this.#mode = 'gap';
      this.#late = true;
    } else {
      this.#passOn(tag, out);
    }
    return true;
  }

  #take(length) {
    const taken = this.#held.slice(0, length);
    this.#held = this.#held.slice(length);
    return taken;
  }

  #passOn(text, out) {
    out.text += text;
    this.#past += text;
    this.#hasOpening ||= this.#past.includes(OPEN);
    this.#past = this.#past.slice(-40);
  }
}

const OPEN = '<think>';
const CLOSE = '</think>';
/** What comes before a tag that is meant as one: the start of a line, or the last word of the reasoning. */
const ENDS_THINKING = /(^|\n)[ \t]*$|[^\s"'`“”‘’«»([{]$/;

/** Length of the longest end of `text` that is also a start of `word`. */
function overlap(text, word) {
  for (let n = Math.min(text.length, word.length - 1); n > 0; n--) {
    if (text.endsWith(word.slice(0, n))) return n;
  }
  return 0;
}

/**
 * True when a reply is stuck: it says the same thing again and again, or writes thousands of digits in a
 * row. Small models can do this until something stops them. The squares of a board and the rows of a map
 * may repeat for longer than words, because they are often written out one by one.
 */
export function isStuck(text) {
  if (/^\d{3000}$/.test(text.slice(-3000))) return true;
  for (let period = 1; period <= 200; period++) {
    let at = text.length;
    while (at > period && text[at - 1] === text[at - 1 - period]) at--;
    const length = text.length - at + period;
    if (length < 2400) continue;
    const passage = text.slice(-2 * period);
    if (length >= (/<\/?[a-z]/i.test(passage) ? 9000 : /\p{L}/u.test(passage) ? 2400 : 5000)) return true;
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

/** "a, b and c" */
export function listOf(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

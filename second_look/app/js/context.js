// Fitting a chat into the model's memory. When it does not fit, the oldest messages are left out.

import { EngineError } from './engines.js';
import { findPage, replaceFence } from './pages.js';
import { estimateTokens } from './text.js';

const PICTURE = 1500;

/**
 * `history` ends with the message to answer, and `extra` is what else is sent along, in tokens.
 * Returns the messages to send, how many earlier ones were left out, and how many tokens remain for the answer.
 */
export function fitMessages({ system, history, context, extra = 0 }) {
  const reserve = Math.min(8192, Math.round(context * 0.4));
  const budget = context - reserve;
  const fixed = costOf({ text: system }) + extra;
  const last = history.at(-1);
  if (fixed + costOf(last) > budget) {
    const over = Math.min(99, Math.ceil((1 - Math.max(0, budget - fixed) / costOf(last)) * 100));
    throw new EngineError('too-long', `This message is too long for the model. Shorten it by about ${over}%, or raise the memory size in Settings.`);
  }
  let fit = takeNewest(history, budget - fixed);
  if (fit.dropped) {
    // Old versions of a page take the most room and matter least.
    const lean = takeNewest(withoutOldPages(history), budget - fixed);
    if (lean.dropped < fit.dropped) fit = lean;
  }
  return {
    messages: [{ role: 'system', text: system }, ...fit.messages],
    dropped: fit.dropped,
    room: Math.max(512, context - fixed - fit.used - 128),
  };
}

/** The newest messages that take no more than `budget` tokens. Returns { messages, dropped, used }. */
export function takeNewest(history, budget) {
  let start = history.length;
  let used = 0;
  while (start > 0) {
    const next = costOf(history[start - 1]);
    if (used + next > budget) break;
    used += next;
    start--;
  }
  // A chat has to begin with something the user said.
  while (start < history.length - 1 && history[start].role !== 'user') used -= costOf(history[start++]);
  return { messages: history.slice(start), dropped: start, used };
}

/** About how many tokens a message takes. */
export function costOf({ text = '', thinking = '', calls = [], images = [] }) {
  return estimateTokens(text + thinking) + calls.reduce((sum, { args }) => sum + estimateTokens(JSON.stringify(args ?? '')), 0) + images.length * PICTURE + 8;
}

/** The start of a text, so that it takes no more than about `most` tokens. */
export function shorten(text, most) {
  let end = text.length;
  while (end && estimateTokens(text.slice(0, end)) > most) end = Math.floor(end * 0.9);
  return end < text.length ? `${text.slice(0, end)}… (cut short, because there is no room for more)` : text;
}

function withoutOldPages(history) {
  const lean = [...history];
  let newest = true;
  for (let at = lean.length - 1; at >= 0; at--) {
    const page = lean[at].role === 'assistant' && findPage(lean[at].text);
    if (!page) continue;
    if (!newest) {
      const note = '<!-- An older version of the page. The newest one is further down. -->';
      lean[at] = { ...lean[at], text: replaceFence(lean[at].text, page.fence, note) };
    }
    newest = false;
  }
  return lean;
}

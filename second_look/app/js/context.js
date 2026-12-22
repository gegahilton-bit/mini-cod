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
  const fixed = cost({ text: system }) + extra;
  const last = history.at(-1);
  if (fixed + cost(last) > budget) {
    const over = Math.min(99, Math.ceil((1 - Math.max(0, budget - fixed) / cost(last)) * 100));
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

function takeNewest(history, budget) {
  let start = history.length;
  let used = 0;
  while (start > 0) {
    const next = cost(history[start - 1]);
    if (used + next > budget) break;
    used += next;
    start--;
  }
  // A chat has to begin with something the user said.
  while (start < history.length - 1 && history[start].role !== 'user') used -= cost(history[start++]);
  return { messages: history.slice(start), dropped: start, used };
}

function cost({ text, images }) {
  return estimateTokens(text ?? '') + 8 + (images?.length ?? 0) * PICTURE;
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

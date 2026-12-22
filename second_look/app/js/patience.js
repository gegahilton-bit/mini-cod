// Waiting out short limits. Online services take only so many requests a minute, and a popular model can
// be too busy for a moment. Neither should stop an answer, so the request is simply made again.

import { EngineError } from './engines.js';

const MINUTE = 60000;

/**
 * Like engine.chat(). `pause(ms, kind)` does the waiting. An error that arrives before anything was
 * written gets `turnedDown: true`: another model can take over then, without anything being lost.
 */
export async function* chatPatiently(engine, request, pause) {
  for (let tries = 1; ; tries++) {
    let begun = false;
    try {
      for await (const event of engine.chat(request)) {
        begun = true;
        yield event;
      }
      return;
    } catch (error) {
      if (begun || !(error instanceof EngineError)) throw error;
      error.turnedDown = true;
      const wait = waitFor(error, tries);
      if (!wait) throw error;
      await pause(wait, error.kind);
    }
  }
}

/** How long to wait before asking again, in ms. 0 means that waiting does not help. */
export function waitFor({ kind, retryAt }, tries) {
  const told = retryAt - Date.now(); // Useless when one of the two clocks is wrong.
  // Requests that fail count as well, so do not make many of them.
  if (kind === 'busy') return tries > 1 ? 0 : told > 0 && told < MINUTE / 4 ? told + 500 : 5000;
  if (kind !== 'rush' || tries > 2) return 0;
  return told > 0 && told <= MINUTE ? told + 500 : tries * MINUTE / 3;
}

/** Resolves after `ms`, and rejects as soon as `signal` says stop. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

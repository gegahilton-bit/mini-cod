// Talking to models. Ollama and OpenAI-compatible servers look the same to the rest of the app:
//
//   engine.models()          what can be used, and what each model is able to do
//   engine.chat({ ... })     yields { type: 'thinking' | 'text', text }, { type: 'tool', id, name, args },
//                            { type: 'was-thinking' } when the text so far turns out to be thinking,
//                            and finally { type: 'end', reason: 'stop' | 'length', tokens, seconds }
//   engine.quota()           how many free requests are left today, where there is such a limit
//
// Messages use one neutral shape: { role, text, thinking?, images?, calls?, callId?, name? }.

import { readEvents, readJsonLines } from './streams.js';
import { ThinkSplitter, formatMoment, newId } from './text.js';

export const OLLAMA_URL = 'http://127.0.0.1:11434';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1';

/**
 * A problem worth explaining. `kind` lets the interface offer the right next step. `retryAt` is when the
 * server takes requests again, in milliseconds since 1970, or 0 when that is not known.
 */
export class EngineError extends Error {
  constructor(kind, message, detail = '', retryAt = 0) {
    super(message);
    this.name = 'EngineError';
    Object.assign(this, { kind, detail, retryAt });
  }
}

export function createEngine(connection) {
  return connection.kind === 'ollama' ? new Ollama(connection) : new OpenAiCompatible(connection);
}

/** Accepts what people type: "localhost:1234", "http://localhost:1234/v1/", and so on. */
export function cleanUrl(text) {
  let url = String(text ?? '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    // Names without a dot, such as "localhost" or "my-pc", are always in the same network.
    const local = /^(\[?::1|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|([^./:]+|[^/:]+\.(local|lan|home|internal))([:/]|$))/i.test(url);
    url = `${local ? 'http' : 'https'}://${url}`;
  }
  try {
    return new URL(url).href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- Ollama

class Ollama {
  kind = 'ollama';

  constructor({ url } = {}) {
    this.url = cleanUrl(url) || OLLAMA_URL;
  }

  async models(signal) {
    const reply = await this.#json('/api/tags', { signal });
    const list = reply?.models === null ? [] : reply?.models; // Old versions send null when there are none.
    if (!Array.isArray(list)) throw this.#notOllama();
    const known = await Promise.all(list.filter((model) => model?.name).map((model) => this.#describe(model, signal)));
    return known.filter(Boolean);
  }

  async #describe(model, signal) {
    let abilities = model.capabilities;
    let context = model.details?.context_length;
    if (!Array.isArray(abilities)) {
      // Older versions list abilities only on the page of each model.
      try {
        const info = await this.#json('/api/show', { body: { model: model.name }, signal });
        abilities = info.capabilities;
        context ??= Object.entries(info.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1];
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    abilities ??= ['completion'];
    if (!abilities.includes('completion')) return null; // Search-only models cannot chat.
    return {
      id: model.name,
      name: model.name.replace(/:latest$/, ''),
      size: model.remote_host ? 0 : model.size,
      family: model.details?.family ?? '',
      tools: abilities.includes('tools'),
      thinks: abilities.includes('thinking'),
      sees: abilities.includes('vision'),
      context: context || 0,
      remote: Boolean(model.remote_host),
    };
  }

  async *chat({ model, messages, tools, think, context, limit, signal }) {
    const body = {
      model: model.id,
      messages: messages.map(toOllama),
      stream: true,
      options: { num_ctx: context, ...(limit && { num_predict: limit }) },
    };
    if (tools?.length && model.tools) body.tools = tools;
    // gpt-oss cannot switch thinking off; it takes a level instead.
    if (model.thinks) body.think = isGptOss(model) ? (think ? 'medium' : 'low') : Boolean(think);

    const response = await this.#send('/api/chat', { body, signal });
    const splitter = new ThinkSplitter();
    let end = null;
    try {
      for await (const part of readJsonLines(response)) {
        if (part.error) throw this.#explain(200, { detail: String(part.error) }, model);
        const message = part.message ?? {};
        if (message.thinking) yield { type: 'thinking', text: message.thinking };
        if (message.content) yield* pieces(splitter.push(message.content));
        for (const call of message.tool_calls ?? []) {
          yield { type: 'tool', id: call.id || newId(), name: call.function?.name ?? '', args: call.function?.arguments ?? {} };
        }
        if (part.done) {
          end = {
            type: 'end',
            reason: part.done_reason === 'length' ? 'length' : 'stop',
            tokens: part.eval_count ?? 0,
            seconds: (part.eval_duration ?? 0) / 1e9,
          };
        }
      }
    } catch (error) {
      throw asReadError(error, signal);
    }
    yield* pieces(splitter.end());
    if (!end) throw lostConnection();
    yield end;
  }

  /** Downloads a model. Yields { status, done, total } with sizes in bytes. */
  async *pull(name, signal) {
    const response = await this.#send('/api/pull', { body: { model: name, stream: true }, signal });
    const layers = new Map();
    let finished = false;
    try {
      for await (const part of readJsonLines(response)) {
        if (part.error) throw this.#explainDownload(part.error, name);
        if (part.digest && part.total) layers.set(part.digest, { done: part.completed ?? 0, total: part.total });
        let done = 0;
        let total = 0;
        for (const layer of layers.values()) {
          done += layer.done;
          total += layer.total;
        }
        if (part.status === 'success') finished = true;
        yield { status: part.status ?? '', done, total };
      }
    } catch (error) {
      throw asReadError(error, signal);
    }
    if (!finished) throw new EngineError('lost', 'The download stopped before it was finished. Start it again to carry on from where it was.');
  }

  async #json(path, options) {
    const response = await this.#send(path, options);
    try {
      return await response.json();
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      throw this.#notOllama();
    }
  }

  async #send(path, { body, signal } = {}) {
    let response;
    try {
      response = await fetch(this.url + path, {
        method: body ? 'POST' : 'GET',
        // Without this header the browser sends text/plain, which Ollama also accepts, but be exact.
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body && JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const place = this.url === OLLAMA_URL ? '. Check that it is running on this computer.' : ` at ${this.url}. Check that it is running there.`;
      throw new EngineError('unreachable', `Ollama is not answering${place}`, String(error?.message ?? error));
    }
    if (!response.ok) throw this.#explain(response.status, await readProblem(response), { id: body?.model });
    return response;
  }

  #notOllama(detail) {
    return new EngineError('failed', `Something other than Ollama answered at ${this.url}.`, detail);
  }

  #explainDownload(detail, name) {
    if (/no space left|not enough space/i.test(detail)) {
      return new EngineError('failed', 'The disk is full. Free some space and start the download again, or choose a smaller model.', detail);
    }
    if (/dial tcp|no such host|time ?out|deadline exceeded|unreachable|connection re(set|fused)/i.test(detail)) {
      return new EngineError('failed', 'Ollama could not reach its library. Check the internet connection and start the download again.', detail);
    }
    return this.#explain(200, { detail }, { id: name });
  }

  #explain(status, { detail, retryAt }, model) {
    if (/more system memory|out of memory|unable to allocate|cannot allocate|resource limitations/i.test(detail)) {
      return new EngineError('memory', 'This model needs more memory than the computer has free. Close other programs, or choose a smaller model.', detail);
    }
    if (model?.id && (status === 404 || /not found|file does not exist/i.test(detail))) {
      return new EngineError('no-model', `Ollama has no model called “${model.id}”.`, detail);
    }
    if (status === 404) return this.#notOllama(detail);
    // Only the models that run on Ollama's own computers have limits.
    if (status === 429 || status === 402) return usedUp('Ollama’s online models cannot be used any more for now.', detail, retryAt);
    if (status === 403) {
      return new EngineError('unreachable', 'Ollama refused this web page. Open the app at http://localhost, or add this page’s address to the OLLAMA_ORIGINS setting.', detail);
    }
    if (/requires a newer version/i.test(detail)) {
      return new EngineError('failed', 'This model needs a newer version of Ollama. Update Ollama and try again.', detail);
    }
    if (isTooLong(detail)) return tooLong(detail);
    return new EngineError('failed', 'Ollama reported a problem.', detail);
  }
}

function toOllama({ role, text, thinking, images, calls, name }) {
  const message = { role, content: text ?? '' };
  if (thinking) message.thinking = thinking;
  if (images?.length) message.images = images.map((url) => url.slice(url.indexOf(',') + 1));
  if (calls?.length) message.tool_calls = calls.map((call) => ({ id: call.id, function: { name: call.name, arguments: call.args } }));
  if (role === 'tool') message.tool_name = name;
  return message;
}

function isGptOss(model) {
  return /gpt-?oss/i.test(`${model.family} ${model.id}`);
}

// ---------------------------------------------------------------- OpenAI-compatible servers

class OpenAiCompatible {
  constructor({ kind, url, key }) {
    this.kind = kind;
    this.url = kind === 'openrouter' ? cleanUrl(url) || OPENROUTER_URL : cleanUrl(url);
    this.key = (key ?? '').trim();
  }

  async models(signal) {
    const reply = await this.#json('/models', { signal });
    const list = Array.isArray(reply) ? reply : reply?.data;
    if (!Array.isArray(list)) throw new EngineError('failed', `The server at ${this.url} did not send a list of models.`);
    if (this.kind === 'openrouter') return freeModels(list);
    return list
      .filter((model) => model?.id && !/embed|rerank|whisper|tts/i.test(model.id))
      .map((model) => ({
        id: model.id,
        name: model.name || model.id,
        size: 0,
        family: '',
        // These servers do not say what a model can do. If tools are refused, chat() carries on without them.
        tools: true,
        thinks: false,
        sees: true,
        context: model.context_length || model.max_model_len || model.meta?.n_ctx || model.meta?.n_ctx_train || 0,
        remote: false,
      }));
  }

  /** Throws when the key is wrong. OpenRouter's model list is public, so it proves nothing. */
  async checkKey(signal) {
    if (this.kind === 'openrouter') await this.#json('/key', { signal });
  }

  /** Returns { left, limit }, or null where there is no such limit or nothing is known about it. */
  async quota(signal) {
    if (this.kind !== 'openrouter') return null;
    const { data } = (await this.#json('/key', { signal })) ?? {};
    const { limit, remaining } = data?.free_model_daily_requests ?? {};
    return limit > 0 && Number.isFinite(remaining) ? { left: Math.max(0, remaining), limit } : null;
  }

  async *chat({ model, messages, tools, think, limit, signal }) {
    const body = { model: model.id, messages: messages.map(toOpenAi), stream: true };
    // OpenRouter turns down more than a model allows. Where it does not say how much that is, let it decide.
    if (this.kind !== 'openrouter') body.max_tokens = limit;
    else if (model.longest) body.max_tokens = Math.min(limit ?? Infinity, model.longest);
    if (tools?.length && model.tools) body.tools = tools;
    if (this.kind === 'openrouter' && model.thinks && think) body.reasoning = { effort: 'medium' };

    let response;
    try {
      response = await this.#send('/chat/completions', { body, signal });
    } catch (error) {
      if (!body.tools || error.kind !== 'failed' || !/tool|function|jinja/i.test(error.detail)) throw error;
      model.tools = false;
      delete body.tools;
      response = await this.#send('/chat/completions', { body, signal });
    }

    const started = Date.now();
    const splitter = new ThinkSplitter();
    const calls = [];
    let reason = '';
    let finished = false;
    let usage = null;
    try {
      for await (const chunk of this.#chunks(response)) {
        if (chunk === null) {
          finished = true;
          break;
        }
        if (chunk.error) throw this.#explain(Number(chunk.error.code) || 200, aboutError(chunk.error));
        usage = chunk.usage ?? usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta ?? choice.message ?? {};
        const thinking = reasoningOf(delta);
        if (thinking) yield { type: 'thinking', text: thinking };
        if (typeof delta.content === 'string' && delta.content) yield* pieces(splitter.push(delta.content));
        for (const call of delta.tool_calls ?? []) collect(calls, call);
        if (choice.finish_reason) reason = choice.finish_reason;
      }
    } catch (error) {
      throw asReadError(error, signal);
    }
    yield* pieces(splitter.end());
    if (reason === 'error') throw new EngineError('busy', 'The model stopped with an error. Try again, or choose another model.');
    if (!finished && !reason) throw lostConnection();
    for (const call of calls.filter((entry) => entry?.name)) {
      yield { type: 'tool', id: call.id || newId(), name: call.name, args: call.args };
    }
    yield {
      type: 'end',
      reason: reason === 'length' ? 'length' : 'stop',
      tokens: usage?.completion_tokens ?? 0,
      seconds: (Date.now() - started) / 1000,
    };
  }

  /** Yields parsed chunks, then null at the end marker. Copes with servers that ignore `stream`. */
  async *#chunks(response) {
    if (/application\/json/i.test(response.headers.get('content-type') ?? '')) {
      yield await response.json();
      yield null;
      return;
    }
    for await (const data of readEvents(response)) {
      if (data.trim() === '[DONE]') {
        yield null;
        return;
      }
      yield JSON.parse(data);
    }
  }

  async #json(path, options) {
    const response = await this.#send(path, options);
    try {
      return await response.json();
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      throw new EngineError('failed', `The address ${this.url} did not answer like a model server. It usually ends in /v1.`);
    }
  }

  async #send(path, { body, signal } = {}) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (this.key) headers.Authorization = `Bearer ${this.key}`;
    let response;
    try {
      response = await fetch(this.url + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      const message =
        this.kind === 'openrouter'
          ? 'OpenRouter could not be reached. Check the internet connection.'
          : `Nothing answered at ${this.url}. Check that the server is running and that it allows requests from web pages (often a setting called CORS).`;
      throw new EngineError('unreachable', message, String(error?.message ?? error));
    }
    if (!response.ok) throw this.#explain(response.status, await readProblem(response));
    return response;
  }

  #explain(status, { detail, source, retryAt }) {
    const online = this.kind === 'openrouter';
    if (status === 401) return new EngineError('key', 'The key was not accepted. Copy it again and paste the whole key.', detail);
    if (/data policy|privacy/i.test(detail) && online) {
      return new EngineError('privacy', 'OpenRouter needs your permission to use free models. Allow them at openrouter.ai/settings/privacy, then try again.', detail);
    }
    if (status === 429 || status === 402) {
      if (/per[-_ ]day|daily/i.test(`${detail} ${source}`)) return usedUp('Today’s free requests are used up.', detail, retryAt || nextDay());
      if (status === 402) return usedUp('The account has no credit left for this model.', detail);
      if (/upstream|provider returned/i.test(`${detail} ${source}`)) {
        return new EngineError('busy', 'Too many people are using this model right now. Try again in a moment, or choose another one.', detail, retryAt);
      }
      return new EngineError('rush', 'Too many requests in a short time. Wait a minute and try again.', detail, retryAt);
    }
    if (isTooLong(detail)) {
      return online ? tooLong(detail) : new EngineError('too-long', 'This chat is longer than the server allows. Choose a smaller memory size in Settings, so that old messages are left out sooner, or start a new chat.', detail);
    }
    if (status === 404 && !/tool|function/i.test(detail)) {
      return new EngineError('no-model', 'That model is not available right now. Choose another one.', detail);
    }
    if (status === 502 || status === 503 || status === 504 || status === 529) {
      return new EngineError('busy', 'The model is busy or down. Try again in a moment, or choose another one.', detail);
    }
    return new EngineError('failed', 'The model server reported a problem.', detail);
  }
}

/** Only what costs nothing, with OpenRouter's own "pick any free model" option first. */
function freeModels(list) {
  const free = list
    .filter((model) => model?.id && Number(model.pricing?.prompt) === 0 && Number(model.pricing?.completion) === 0)
    .filter((model) => !model.architecture?.output_modalities || model.architecture.output_modalities.includes('text'))
    .map((model) => ({
      id: model.id,
      name: model.id === AUTO_FREE ? 'Any free model' : (model.name || model.id).replace(/\s*\(free\)$/i, ''),
      size: 0,
      family: '',
      tools: model.id === AUTO_FREE || Boolean(model.supported_parameters?.includes('tools')),
      thinks: model.id === AUTO_FREE || Boolean(model.supported_parameters?.includes('reasoning')),
      sees: model.id === AUTO_FREE || Boolean(model.architecture?.input_modalities?.includes('image')),
      context: model.context_length || 0,
      longest: model.top_provider?.max_completion_tokens || 0,
      remote: true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const auto = free.findIndex((model) => model.id === AUTO_FREE);
  if (auto >= 0) free.unshift(...free.splice(auto, 1));
  return free;
}

const AUTO_FREE = 'openrouter/free';

function toOpenAi({ role, text, images, calls, callId }) {
  if (role === 'tool') return { role, tool_call_id: callId, content: text };
  const message = { role, content: text ?? '' };
  if (images?.length) {
    message.content = [
      ...(text ? [{ type: 'text', text }] : []),
      ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
    ];
  }
  if (calls?.length) {
    message.tool_calls = calls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args) },
    }));
  }
  return message;
}

/** Servers name the reasoning text differently, and some send it twice in one chunk. */
function reasoningOf(delta) {
  if (typeof delta.reasoning === 'string' && delta.reasoning) return delta.reasoning;
  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) return delta.reasoning_content;
  if (!Array.isArray(delta.reasoning_details)) return '';
  return delta.reasoning_details.map((part) => part?.text ?? part?.summary ?? '').join('');
}

/** Puts together a tool call that arrives in pieces. */
function collect(calls, piece) {
  const at = Number.isInteger(piece.index) ? piece.index : piece.id ? calls.length : Math.max(0, calls.length - 1);
  const call = (calls[at] ??= { id: '', name: '', args: '' });
  if (piece.id) call.id = piece.id;
  if (piece.function?.name) call.name = piece.function.name;
  const args = piece.function?.arguments;
  if (typeof args === 'string') call.args += args;
  else if (args) call.args = args;
}

// ---------------------------------------------------------------- shared

function* pieces({ wasThinking, thinking, text }) {
  if (wasThinking) yield { type: 'was-thinking' };
  if (thinking) yield { type: 'thinking', text: thinking };
  if (text) yield { type: 'text', text };
}

/** Reads what a server says about a problem: { detail, source, retryAt } */
async function readProblem(response) {
  const body = await response.text().catch(() => '');
  let error;
  try {
    ({ error } = JSON.parse(body));
  } catch {
    // Not JSON, or nothing in it.
  }
  const about = aboutError(error, response.headers);
  return { ...about, detail: about.detail || body.slice(0, 500) || `HTTP ${response.status}` };
}

/** `source` says which limit was reached. OpenRouter writes down when it ends, other servers send a header. */
function aboutError(error, headers) {
  const { headers: sent, limit_source: source } = error?.metadata ?? {};
  const reset = Number(sent?.['X-RateLimit-Reset']);
  const after = headers?.get('Retry-After') ?? '';
  const seconds = Number(after);
  let retryAt = 0;
  if (reset > 0) retryAt = reset > 1e11 ? reset : reset * 1000; // Some count in seconds.
  else if (after) retryAt = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(after) || 0;
  return { detail: messageOf(error), source: String(source ?? ''), retryAt };
}

/** OpenRouter counts the free requests of a day from midnight to midnight in UTC. */
function nextDay() {
  return new Date().setUTCHours(24, 0, 0, 0);
}

function usedUp(message, detail, retryAt = 0) {
  const back = retryAt > Date.now() ? ` You can continue ${formatMoment(retryAt)}.` : '';
  return new EngineError('limit', `${message}${back} A model on your own computer has no limits.`, detail, retryAt);
}

function messageOf(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  const raw = error.metadata?.raw;
  return [error.message, typeof raw === 'string' && raw].filter(Boolean).join(' — ') || JSON.stringify(error);
}

function isTooLong(detail) {
  return /context (length|window|size)|maximum context|prompt is too long|too many tokens|exceeds? .*context/i.test(detail);
}

function tooLong(detail) {
  return new EngineError('too-long', 'This chat is too long for the model. Start a new chat, or raise the memory size in Settings.', detail);
}

function lostConnection() {
  return new EngineError('lost', 'The connection to the model was lost before the answer was finished.');
}

function asReadError(error, signal) {
  if (signal?.aborted || error instanceof EngineError) return error;
  return error instanceof SyntaxError
    ? new EngineError('failed', 'The model server sent something unreadable.', error.message)
    : new EngineError('lost', 'The connection to the model was lost before the answer was finished.', String(error?.message ?? error));
}

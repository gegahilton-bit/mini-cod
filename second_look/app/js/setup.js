// The screen for choosing where the model runs.

import { explain, h, icon } from './dom.js';
import { EngineError, OLLAMA_URL, cleanUrl, createEngine } from './engines.js';
import { count, formatSize } from './text.js';

const GB = 1e9;
/** `memory` is what the computer should have, in GB. A "16 GB" computer reports a little less. */
const SUGGESTED = [
  { id: 'qwen3.5:2b', size: 2.7 * GB, memory: 0, note: 'The fastest. Makes more mistakes.' },
  { id: 'qwen3.5:4b', size: 3.4 * GB, memory: 7, note: 'Works on most laptops with 8 GB of memory or more.' },
  { id: 'qwen3.5:9b', size: 6.6 * GB, memory: 15, note: 'Better answers. Needs 16 GB of memory, and is slow without a graphics card.' },
  { id: 'gpt-oss:20b', size: 14 * GB, memory: 30, note: 'Good at reasoning and code. Needs 32 GB of memory or a strong graphics card.' },
  { id: 'qwen3.6:35b', size: 23 * GB, memory: 46, note: 'The best of these. Needs 48 GB of memory or a strong graphics card.' },
];

/**
 * Apple's own chips run large models at a good speed. On other computers that takes a graphics card,
 * which cannot be seen from here, so there the suggestion stays small.
 */
export function suggestModel({ memoryGB, appleChip }) {
  const fits = SUGGESTED.findLast(({ memory }) => memory <= (memoryGB || 8)).id;
  return appleChip || fits === 'qwen3.5:2b' ? fits : 'qwen3.5:4b';
}

const PLACES = [
  ['ollama', 'This computer', 'Free, private and without limits'],
  ['openrouter', 'Online', 'Larger models, 50 free requests a day'],
  ['custom', 'Another server', 'LM Studio, llama.cpp and others'],
];

export class Setup {
  #place = 'ollama';
  #timer = null;
  #installed = null; // null: not known yet, false: no answer, otherwise the list of models
  #problem = null; // { message, detail }
  #pull = null;
  #outdated = false;

  /** `onDone(connection, modelId, engine, models)` is called when a connection works. */
  constructor(root, { onDone, onForget, onClose }) {
    Object.assign(this, { root, onDone, onForget, onClose });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  /**
   * `known` has the last connection of each kind, and `computer` is what server.js says about this
   * computer: { memoryGB, appleChip }. With `spare`, only a model on this computer can be chosen,
   * which then stands in for the one in use.
   */
  show({ connection, known, computer, canClose, spare = false }) {
    this.known = known;
    this.computer = computer;
    this.spare = spare;
    this.#place = spare ? 'ollama' : connection?.kind ?? 'ollama';
    this.address = known.ollama?.url ?? '';
    this.body = h('div.setup-body');
    const tabs = h('div.places', { role: 'radiogroup', 'aria-label': 'Where the model runs' }, PLACES.map(([kind, name, note]) =>
      h('label', null, h('input', { type: 'radio', name: 'place', value: kind, checked: kind === this.#place, onchange: () => this.#choose(kind) }),
        h('span', null, h('strong', null, name), h('small', null, note)))));
    this.root.replaceChildren(h('div.setup', null,
      h('h1', { tabindex: -1 }, spare ? 'Get a model without limits' : 'Choose where the model runs'),
      h('p', null, spare
        ? 'A model on your computer can be used as much as you like. It takes over by itself whenever the free online requests are used up.'
        : 'Second Look needs an AI model to talk to. All of these are free.'),
      !spare && tabs, this.body,
      canClose && h('button.button', { type: 'button', onclick: () => this.onClose() }, 'Back to the chat')));
    this.root.hidden = false;
    this.#choose(this.#place);
  }

  hide() {
    this.root.hidden = true;
    clearTimeout(this.#timer);
  }

  #choose(kind) {
    this.#place = kind;
    clearTimeout(this.#timer);
    if (kind === 'ollama') {
      this.#installed = null;
      this.#problem = null;
      this.#drawLocal();
      this.#look();
    } else if (kind === 'openrouter') {
      this.body.replaceChildren(...this.#online());
    } else {
      this.body.replaceChildren(...this.#server());
    }
  }

  // -------------------------------------------------------------- this computer

  /** Asks Ollama for its models, again and again until it answers. */
  async #look() {
    clearTimeout(this.#timer);
    const engine = this.#ollama();
    let installed = false;
    try {
      installed = await engine.models(AbortSignal.timeout(8000));
    } catch (error) {
      this.#problem = error instanceof EngineError && error.kind === 'failed' ? error : null;
    }
    if (!this.isOpen || this.#place !== 'ollama' || engine.url !== this.#ollama().url) return;
    const same = JSON.stringify(installed) === JSON.stringify(this.#installed);
    this.#installed = installed;
    if (!same || this.#outdated) this.#drawLocal();
    this.#timer = setTimeout(() => this.#look(), 3000);
  }

  #ollama() {
    return createEngine({ kind: 'ollama', url: this.address });
  }

  #drawLocal() {
    if (this.#place !== 'ollama' || !this.isOpen) return;
    // Do not take the box away from someone who is typing in it.
    this.#outdated = this.body.contains(document.activeElement) && document.activeElement.matches('.models ~ details input');
    if (this.#outdated) return;
    const parts = [];
    if (this.#pull) {
      parts.push(this.#progress());
    } else if (this.#installed === null) {
      parts.push(h('p.state', { role: 'status' }, `Looking for Ollama ${this.address ? `at ${this.address}` : 'on this computer'}…`));
    } else if (this.#installed === false) {
      parts.push(
        h('p', null, 'Ollama is a free program that runs models on your computer. What you write never leaves it.'),
        h('ol.steps', null,
          h('li', null, 'Install Ollama from ', outside('https://ollama.com/download', 'ollama.com/download'), '.'),
          h('li', null, 'Open it. This page notices by itself.')),
        h('p.state', { role: 'status' }, this.#problem?.message || 'Ollama is not answering yet. Looking again every few seconds…'),
        this.#addressForm());
    } else {
      const chat = this.#installed.filter((model) => !model.remote);
      parts.push(h('p.state.good', { role: 'status' }, icon('ticks'), `Ollama is running${chat.length ? ` and has ${count(chat.length, 'model')}` : '. Now download a model'}.`));
      if (this.#problem) parts.push(h('div.error', { role: 'alert' }, explain(this.#problem)));
      if (this.#installed.length) {
        parts.push(h('h2', null, 'Ready to use'), h('ul.models', null, this.#installed.map((model) => h('li', null,
          h('div', null, h('strong', null, model.name), h('small', null, model.remote ? 'Runs on Ollama’s computers, not on yours' : formatSize(model.size))),
          h('button.button', { type: 'button', 'aria-label': `Use ${model.name}`, onclick: () => this.#use(model.id) }, 'Use')))));
      }
      const best = isLocal(this.address) && suggestModel(this.computer); // Nothing is known about other computers.
      const have = new Set(this.#installed.map((model) => model.id));
      const others = SUGGESTED.filter(({ id }) => !have.has(id));
      parts.push(
        h('h2', null, 'Download'),
        h('ul.models', null, others.map(({ id, size, note }) => h('li', null,
          h('div', null, h('strong', null, id), id === best && h('em', null, 'Suggested for this computer'), h('small', null, `${formatSize(size)}. ${note}`)),
          h('button.button', { class: `button${id === best ? ' primary' : ''}`, type: 'button', 'aria-label': `Download ${id}`, onclick: () => this.#download(id) }, 'Download')))),
        this.#otherModelForm());
    }
    this.body.replaceChildren(...parts);
  }

  #addressForm() {
    const box = h('input', { type: 'text', inputmode: 'url', autocapitalize: 'off', spellcheck: 'false', placeholder: OLLAMA_URL, 'aria-label': 'Address of Ollama' });
    box.value = this.address;
    return h('details', { open: Boolean(this.address) }, h('summary', null, 'Ollama is at another address'),
      h('form.row', {
        onsubmit: (event) => {
          event.preventDefault();
          this.address = cleanUrl(box.value);
          box.blur();
          this.#choose('ollama');
        },
      }, box, h('button.button', { type: 'submit' }, 'Look there')));
  }

  #otherModelForm() {
    const box = h('input', { type: 'text', autocapitalize: 'off', spellcheck: 'false', placeholder: 'For example gemma4:12b', 'aria-label': 'Name of the model' });
    return h('details', null, h('summary', null, 'Another model'),
      h('p', null, 'Type the name of any model from ', outside('https://ollama.com/library', 'ollama.com/library'), '. For the best answers, pick one that supports tools.'),
      h('form.row', {
        onsubmit: (event) => {
          event.preventDefault();
          const name = box.value.trim().replace(/^ollama (run|pull) /, '');
          if (name) this.#download(name);
          else box.focus();
        },
      }, box, h('button.button', { type: 'submit' }, 'Download')));
  }

  #progress() {
    const { name, controller } = this.#pull;
    this.bar = h('progress', { max: 1, 'aria-label': `Downloading ${name}` });
    this.amount = h('small', { role: 'status' }, 'Starting…');
    return h('div.pull', null, h('strong', null, `Downloading ${name}`), this.bar, this.amount,
      h('p', null, 'You can keep using the app meanwhile. Keep this tab open.'),
      h('button.button', { type: 'button', onclick: () => controller.abort() }, 'Stop'));
  }

  async #download(name) {
    if (this.#pull) return;
    const controller = new AbortController();
    this.#pull = { name, controller };
    this.#problem = null;
    if (document.activeElement !== document.body) document.activeElement?.blur();
    this.#drawLocal();
    const { address } = this; // It may be a different one by the time the download is finished.
    let shown = 0;
    try {
      for await (const { status, done, total } of this.#ollama().pull(name, controller.signal)) {
        if (Date.now() - shown < 200) continue;
        shown = Date.now();
        if (total) this.bar.value = done / total;
        else this.bar.removeAttribute('value');
        const text = total ? (done >= total ? 'Checking the download…' : `${done >= 1e6 ? formatSize(done) : '0 MB'} of ${formatSize(total)}`) : `${status}…`;
        if (this.amount.textContent !== text) this.amount.textContent = text;
      }
      this.#pull = null;
      await this.#use(name.includes(':') ? name : `${name}:latest`, { address, downloaded: true });
    } catch (error) {
      this.#pull = null;
      this.#problem = controller.signal.aborted ? { message: 'The download was stopped. Starting it again carries on from where it was.' } : error;
      this.#installed ||= [];
      this.#drawLocal();
      this.#look();
    }
  }

  async #use(id, { address = this.address, downloaded = false } = {}) {
    try {
      const connection = { kind: 'ollama', url: address };
      const engine = createEngine(connection);
      const models = await engine.models(AbortSignal.timeout(15000));
      const model = models.find((known) => known.id.toLowerCase() === id.toLowerCase()); // Ollama may list it with other capitals.
      if (!model) throw new EngineError('no-model', `Ollama has no model called “${id.replace(/:latest$/, '')}” that can chat. Choose another one.`);
      if (this.isOpen || downloaded) this.onDone(connection, model.id, engine, models);
    } catch (error) {
      this.#problem = error instanceof EngineError ? error : { message: 'Ollama stopped answering.' };
      this.#drawLocal();
    }
  }

  // -------------------------------------------------------------- elsewhere

  #online() {
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: 'sk-or-…', 'aria-label': 'OpenRouter key' });
    key.value = this.known.openrouter?.key ?? '';
    const forget = key.value && h('button.link', {
      type: 'button',
      onclick: () => {
        key.value = '';
        forget.remove();
        this.onForget('openrouter');
      },
    }, 'Forget this key');
    return [
      h('p', null, 'OpenRouter is a service that runs open models on its partners’ computers. With a free account you get 50 requests a day. A simple question takes one, and running code or fixing a page takes more. When they are used up, a model on this computer takes over, if there is one.'),
      h('p', null, h('strong', null, 'What you write is sent to them.'), ' Companies that offer free models may keep it and train on it, so leave out anything private.'),
      h('ol.steps', null,
        h('li', null, 'Make a key at ', outside('https://openrouter.ai/settings/keys', 'openrouter.ai/settings/keys'), '.'),
        h('li', null, 'Paste it here. It is kept in this browser and only sent to OpenRouter.')),
      this.#form([key], () => {
        if (!key.value.trim()) throw new EngineError('key', 'Paste the key first.');
        return { kind: 'openrouter', url: '', key: key.value.trim() };
      }),
      forget,
    ].filter(Boolean);
  }

  #server() {
    const address = h('input', { type: 'text', inputmode: 'url', autocapitalize: 'off', spellcheck: 'false', placeholder: 'http://localhost:1234/v1' });
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Only if the server asks for one' });
    address.value = this.known.custom?.url ?? '';
    key.value = this.known.custom?.key ?? '';
    return [
      h('p', null, 'Works with any server that understands the OpenAI format. In LM Studio, start the server and turn on “Enable CORS”.'),
      this.#form([h('label', null, 'Address', address), h('label', null, 'Key', key)], () => {
        const url = cleanUrl(address.value);
        if (!url) throw new EngineError('failed', 'Type the address of the server first.');
        return { kind: 'custom', url, key: key.value.trim() };
      }),
    ];
  }

  /** `read()` returns the connection to try, or throws when something is missing. */
  #form(fields, read) {
    const problem = h('div.error', { role: 'alert', hidden: true });
    const button = h('button.button.primary', { type: 'submit' }, 'Connect');
    const form = h('form.fields', {
      onsubmit: async (event) => {
        event.preventDefault();
        problem.hidden = true;
        button.disabled = true;
        button.textContent = 'Connecting…';
        try {
          const connection = read();
          const engine = createEngine(connection);
          const signal = AbortSignal.timeout(20000);
          await engine.checkKey(signal);
          const models = await engine.models(signal);
          if (!models.length) throw new EngineError('failed', 'The server answered, but it has no model to use.');
          // Someone who has gone back to the chat or chosen another place meanwhile no longer wants this one.
          if (this.isOpen && form.isConnected) this.onDone(connection, null, engine, models);
        } catch (error) {
          problem.replaceChildren(...explain(error instanceof EngineError ? error : { message: 'The server took too long to answer. Try again.' }).filter(Boolean));
          problem.hidden = false;
        }
        button.disabled = false;
        button.textContent = 'Connect';
      },
    }, fields, problem, button);
    return form;
  }
}

const isLocal = (url) => !url || /^https?:\/\/(localhost|127\.|\[::1\])/i.test(url);
const outside = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text);

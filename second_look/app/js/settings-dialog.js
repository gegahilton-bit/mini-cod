// The settings window. Every change counts at once, so there is no button for saving.

import { h, iconButton } from './dom.js';
import { count } from './text.js';

const PLACE = { ollama: 'On your computer, with Ollama', openrouter: 'Online, with OpenRouter', custom: 'On another server' };
const SIZES = [4096, 8192, 16384, 32768, 65536, 131072];

export class SettingsDialog {
  /** `onChange()` is called after every change to `settings`. */
  constructor(root, settings, { onChange, onConnection, onClear }) {
    Object.assign(this, { root, settings, onChange, onConnection, onClear });
    root.addEventListener('click', (event) => { if (event.target === root) root.close(); }); // Outside the window.
  }

  /** `size` is the memory size in use, in tokens, and `chats` the number of chats. */
  open({ size, chats }) {
    const { settings, onChange } = this;
    const set = (key, value) => {
      settings[key] = value;
      onChange();
    };

    const instructions = h('textarea', { rows: 3, maxlength: 4000, placeholder: 'For example: Use simple words. I use metric units.', oninput: () => set('instructions', instructions.value) });
    instructions.value = settings.instructions;

    const memory = h('select', { onchange: () => set('context', Number(memory.value)) },
      h('option', { value: 0 }, `Automatic${size ? ` (now ${size.toLocaleString('en')})` : ''}`),
      SIZES.map((value) => h('option', { value }, `${value.toLocaleString('en')} tokens, about ${(value * 0.75).toLocaleString('en', { maximumSignificantDigits: 1 })} words`)));
    memory.value = String(settings.context);

    const test = h('input', { type: 'checkbox', checked: settings.testPages, onchange: () => set('testPages', test.checked) });

    const themes = [['system', 'Same as the computer'], ['light', 'Light'], ['dark', 'Dark']].map(([value, name]) => h('label', null,
      h('input', { type: 'radio', name: 'theme', value, checked: settings.theme === value, onchange: () => set('theme', value) }), h('span', null, name)));

    this.root.replaceChildren(h('div.dialog-body', null,
      h('header', null, h('h2', { id: 'settings-title' }, 'Settings'), iconButton('close', 'Close settings', () => this.root.close())),
      h('section', null, h('h3', null, 'Model'),
        h('div.row', null, h('span', null, PLACE[settings.connection?.kind] ?? 'Not chosen yet'),
          h('button.button', { type: 'button', onclick: () => { this.root.close(); this.onConnection(); } }, 'Change'))),
      h('section', null, h('label', null, h('h3', null, 'Memory size'), memory),
        h('p.quiet', null, 'How much of a chat the model can take in at once. A larger size also needs more of the computer’s memory.')),
      h('section', null, h('label', null, h('h3', null, 'Instructions for every chat'), instructions)),
      h('section', null, h('h3', null, 'Web pages'),
        h('label.check', null, test, h('span', null, 'Test every page and have problems fixed')),
        h('p.quiet', null, 'Each page is opened out of sight and tried for a few seconds. When something is wrong, the model needs more time to fix it.')),
      h('section', null, h('h3', null, 'Colours'), h('div.choices', { role: 'radiogroup', 'aria-label': 'Colours' }, themes)),
      h('section', null, h('h3', null, 'Chats'), this.#clearing(chats))));
    this.root.setAttribute('aria-labelledby', 'settings-title');
    this.root.showModal();
  }

  #clearing(chats) {
    if (!chats) return h('p.quiet', null, 'There are no chats yet.');
    const place = h('div');
    const ask = () => place.replaceChildren(h('p', { role: 'alert' }, `Delete ${chats === 1 ? 'your chat' : `all ${count(chats, 'chat')}`}? This cannot be undone.`),
      h('div.row', null,
        h('button.button.danger', { type: 'button', onclick: () => { this.root.close(); this.onClear(); } }, 'Delete'),
        h('button.button', { type: 'button', onclick: start }, 'Keep')));
    const start = () => place.replaceChildren(h('button.button', { type: 'button', onclick: ask }, 'Delete all chats'));
    start();
    return place;
  }
}

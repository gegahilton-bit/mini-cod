// Code in an answer. A whole web page is shown as a card that opens the page; other code is shown as it is.

import highlighter from '../vendor/highlight.js';
import { copyText, h, icon, iconButton, saveFile } from './dom.js';
import { isPage } from './pages.js';
import { count } from './text.js';

const MOST_HIGHLIGHTED = 60000;

/** Fills an element with coloured code. Colouring is left out when the language is unknown. */
export function showCode(element, code, lang) {
  if (code.length > MOST_HIGHLIGHTED || !highlighter.getLanguage(lang)) {
    element.textContent = code;
  } else {
    element.innerHTML = highlighter.highlight(code, { language: lang, ignoreIllegals: true }).value;
  }
}

export class CodeBlock {
  root = h('div');
  #mode = '';
  #code = '';
  #lang = '';

  /** `openPage(code)` shows a page. Without it, pages are shown as plain code. */
  constructor({ openPage } = {}) {
    this.openPage = openPage;
  }

  /** `open` is true while the model is still writing the code. */
  update(code, info, open) {
    const lang = (info ?? '').trim().split(/[\s{,:]/)[0].toLowerCase();
    this.#code = code;
    this.#lang = lang;
    const page = this.openPage && isPage(lang, code);
    const mode = page ? (open ? 'writing' : 'page') : 'code';
    if (mode !== this.#mode) {
      this.#mode = mode;
      this.root.replaceChildren(...this[`_${mode}`]());
      this.root.className = page ? 'page-card' : 'code-block';
    }
    this.refresh(open);
  }

  _code() {
    this.label = h('span.code-lang');
    this.body = h('code');
    return [
      h('div.code-head', null, this.label, iconButton('copy', 'Copy code', () => copyText(this.#code))),
      h('pre', { tabindex: 0 }, this.body),
    ];
  }

  _writing() {
    this.size = h('span.page-size');
    this.peek = h('pre.peek', { 'aria-hidden': 'true' });
    return [h('div.page-head', null, icon('code'), h('div.page-name', null, h('strong', null, 'Writing a web page'), this.size)), this.peek];
  }

  _page() {
    this.name = h('strong');
    this.size = h('span.page-size');
    this.body = h('code');
    const code = h('div.page-code', { hidden: true }, h('pre', { tabindex: 0 }, this.body));
    const toggle = h('button.button', {
      type: 'button',
      'aria-expanded': 'false',
      onclick() {
        code.hidden = !code.hidden;
        toggle.setAttribute('aria-expanded', String(!code.hidden));
        toggle.textContent = code.hidden ? 'Show code' : 'Hide code';
      },
    }, 'Show code');
    return [
      h('div.page-head', null,
        icon('open'),
        h('div.page-name', null, this.name, this.size),
        h('div.page-actions', null,
          h('button.button.primary', { type: 'button', onclick: () => this.openPage(this.#code) }, 'Open page'),
          toggle,
          iconButton('copy', 'Copy code', () => copyText(this.#code)),
          iconButton('save', 'Save as a file', () => savePage(this.#code)))),
      code,
    ];
  }

  refresh(open) {
    const code = this.#code;
    const lines = count(code.split('\n').length, 'line');
    if (this.#mode === 'writing') {
      this.size.textContent = lines;
      this.peek.textContent = code.trimEnd().split('\n').slice(-6).map((line) => line.slice(0, 200)).join('\n');
      return;
    }
    if (this.#mode === 'page') {
      this.name.textContent = pageTitle(code);
      this.size.textContent = `Web page, ${lines}`;
      showCode(this.body, code, 'xml');
      return;
    }
    this.label.textContent = this.#lang || 'text';
    // Colouring again after every word would be slow, so that waits until the code is finished.
    if (open) this.body.textContent = code;
    else showCode(this.body, code, this.#lang);
  }
}

/** The title a page gives itself. The page is only read here, not run. */
export function pageTitle(html) {
  return new DOMParser().parseFromString(html, 'text/html').title.trim().slice(0, 80) || 'Untitled page';
}

export function savePage(html) {
  const name = pageTitle(html).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  saveFile(`${name || 'page'}.html`, html, 'text/html');
}

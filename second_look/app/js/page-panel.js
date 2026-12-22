// Shows a page the model wrote, next to the chat. The page runs in a sandbox and cannot reach the app.

import { pageTitle, savePage, showCode } from './code-block.js';
import { h, icon, iconButton, toast } from './dom.js';
import { describe, siteOf } from './page-report.js';
import { loadParser, openPage, preparePage } from './pages.js';
import { listOf } from './text.js';

const LOOP_LIMIT = 8000; // Longer than in a test: here someone is watching.

export class PagePanel {
  #key = null;
  #html = '';
  #page = null;
  #opening = 0;
  #events = [];
  #opener = null;

  /** `onFix(html, problems)` asks the model to repair the page. */
  constructor(root, { onFix, onToggle }) {
    this.root = root;
    this.onFix = onFix;
    this.onToggle = onToggle;
    this.title = h('h2');
    this.stage = h('div.stage');
    this.lines = h('pre.gutter', { 'aria-hidden': 'true' });
    this.code = h('code');
    this.source = h('div.source', { tabindex: 0, hidden: true }, this.lines, h('pre', null, this.code));
    this.notice = h('div.panel-notice', { role: 'status' });
    this.toggle = h('button.button', { type: 'button', 'aria-pressed': 'false', onclick: () => this.#showSource(this.source.hidden) }, icon('code'), 'Code');
    root.replaceChildren(
      h('header.panel-head', null, this.title, this.toggle,
        iconButton('again', 'Start the page again', () => this.#start(true)),
        iconButton('save', 'Save as a file', () => savePage(this.#html)),
        iconButton('close', 'Close page', () => this.close())),
      h('div.panel-body', null, this.stage, this.source),
      this.notice);
    root.addEventListener('keydown', (event) => { if (event.key === 'Escape') this.close(); });
  }

  /** `key` tells which message the page belongs to. */
  open(key, html) {
    this.#opener = document.activeElement;
    this.#key = key;
    this.#html = html;
    this.root.hidden = false;
    this.onToggle(true);
    this.#showSource(false);
    this.#start(true);
  }

  /** Shows the newer version of a page, if it is open. `from` is the page that was to be fixed, which belongs to an earlier message. */
  update(key, html, from) {
    const isOpen = this.#key && (this.#key === key || this.#html === from);
    if (!isOpen || !html || html === this.#html) return;
    this.#key = key;
    this.#html = html;
    this.#start(false);
    toast('The page was fixed, so it has been started again.');
  }

  close() {
    if (!this.#key) return;
    this.#key = null;
    this.#opening++;
    this.#page?.close();
    this.#page = null;
    this.root.hidden = true;
    this.onToggle(false);
    if (this.#opener?.isConnected) this.#opener.focus();
  }

  async #start(focus) {
    const turn = ++this.#opening;
    this.#page?.close();
    this.#events = [];
    this.notice.replaceChildren();
    this.title.textContent = pageTitle(this.#html);
    if (!this.source.hidden) this.#showSource(true);
    const prepared = preparePage(this.#html, { limit: LOOP_LIMIT, acorn: await loadParser(), base: document.baseURI });
    if (turn !== this.#opening) return; // Closed or started again in the meantime.
    this.#page = openPage(this.stage, prepared, {
      title: this.title.textContent,
      onEvent: (event) => {
        if (event.type === 'loaded') {
          if (focus && this.source.hidden) this.#page.focus(); // So that the keys work in a game straight away.
        } else if (event.type === 'link') {
          this.#offerLink(event.url);
        } else {
          this.#events.push(event);
          this.#explain(prepared);
        }
      },
    });
  }

  #offerLink(url) {
    if (!url || url === 'about:blank') return toast('New windows open once the page is saved and opened on its own.');
    if (/^(mailto|tel|sms):/i.test(url)) return toast('That link works once the page is saved and opened on its own.');
    if (!/^https?:\/\//i.test(url) || !siteOf(url)) return toast('That link leads to another file, and this page is on its own.');
    toast(`This link leads to ${siteOf(url)}.`, { label: 'Open in a new tab', run: () => window.open(url, '_blank', 'noopener,noreferrer') });
  }

  #explain(prepared) {
    const { problems, outside } = describe(this.#events, prepared);
    const items = [];
    if (problems.length) {
      const [first, ...others] = problems;
      items.push(h('p', null, icon('warn'), h('span', null, `${first.text}${first.line ? ` (line ${first.line})` : ''}${others.length ? `, and ${others.length} more` : ''}`)),
        h('button.button', { type: 'button', onclick: () => this.onFix(this.#html, problems) }, 'Ask for a fix'));
    } else if (outside.length) {
      items.push(h('p', null, icon('dash'), h('span', null, `Pages here can’t reach ${listOf(outside)}, so something may be missing.`)));
    }
    this.notice.replaceChildren(...items);
  }

  #showSource(show) {
    this.source.hidden = !show;
    this.stage.hidden = show;
    this.toggle.setAttribute('aria-pressed', String(show));
    if (!show) return;
    showCode(this.code, this.#html, 'xml');
    this.lines.textContent = this.#html.split('\n').map((line, index) => index + 1).join('\n');
  }
}

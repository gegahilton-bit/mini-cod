// The list of chats.

import { h, iconButton } from './dom.js';

const DAY = 86400000;

export class Sidebar {
  #heads = [];
  #found = null;
  #current = '';
  #running = new Set();
  #searches = 0;

  constructor({ search, onRename, onRemove }) {
    this.actions = { onRename, onRemove };
    this.root = document.getElementById('sidebar');
    this.list = document.getElementById('chats');
    const box = document.getElementById('search');
    let timer;
    box.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const turn = ++this.#searches;
        const found = box.value.trim() ? await search(box.value) : null;
        if (turn !== this.#searches) return; // A newer search is on its way.
        this.#found = found;
        this.#draw();
      }, 150);
    });
    document.getElementById('open-sidebar').addEventListener('click', () => this.open());
    document.getElementById('close-sidebar').addEventListener('click', () => this.close());
    document.getElementById('veil').addEventListener('click', () => this.close());
    addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) this.close();
    });
    // Turning a tablet can make room for the list next to the chat. The chat must not stay out of reach then.
    addEventListener('resize', () => requestAnimationFrame(() => {
      if (!document.documentElement.classList.contains('compact')) this.close();
    }));
    this.list.addEventListener('click', (event) => {
      if (event.target.closest('a')) this.close();
    });
  }

  /** Only on small screens, where the list covers the chat. */
  get isOpen() {
    return this.root.classList.contains('is-open');
  }

  open() {
    this.root.classList.add('is-open');
    document.getElementById('main').inert = true;
    document.getElementById('close-sidebar').focus();
  }

  close() {
    if (!this.isOpen) return;
    this.root.classList.remove('is-open');
    document.getElementById('main').inert = false;
    document.getElementById('open-sidebar').focus();
  }

  show(heads, current, running) {
    this.#heads = heads;
    this.#current = current;
    this.#running = new Set(running);
    if (!this.list.querySelector('input')) this.#draw(); // Leave a title alone while it is being changed.
  }

  #draw() {
    const heads = this.#found ? this.#heads.filter(({ id }) => this.#found.has(id)) : this.#heads;
    const today = new Date().setHours(0, 0, 0, 0);
    const groups = new Map();
    for (const head of heads) {
      const age = today - head.updated;
      const name = age <= 0 ? 'Today' : age <= DAY ? 'Yesterday' : age <= 7 * DAY ? 'Last 7 days' : 'Older';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(head);
    }
    this.list.replaceChildren(...[...groups].flatMap(([name, group]) => [h('h2', null, name), h('ul', null, group.map((head) => this.#item(head)))]));
    if (!heads.length) this.list.append(h('p.quiet', null, this.#found ? 'No chat has these words in it.' : 'Your chats will be listed here. They are kept in this browser only.'));
  }

  #item(head) {
    const item = h('li', { class: this.#running.has(head.id) && 'is-running' },
      h('a', { href: `#${head.id}`, 'aria-current': head.id === this.#current && 'page', title: head.title }, head.title),
      iconButton('edit', `Rename “${head.title}”`, () => this.#rename(item, head)),
      iconButton('bin', `Delete “${head.title}”`, () => this.actions.onRemove(head.id)));
    return item;
  }

  #rename(item, head) {
    const box = h('input', { 'aria-label': 'Chat title', maxlength: 120 });
    box.value = head.title;
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      const title = box.value.trim();
      box.remove();
      if (keep && title && title !== head.title) this.actions.onRename(head.id, title);
      this.#draw();
      this.list.querySelector(`a[href="#${head.id}"]`)?.focus();
    };
    box.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') {
        event.stopPropagation();
        finish(false);
      }
    });
    box.addEventListener('blur', () => finish(true));
    item.replaceChildren(box);
    box.focus();
    box.select();
  }
}

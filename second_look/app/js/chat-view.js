// The messages of the open chat, and the scrolling that follows a reply while it is written.

import { h, icon } from './dom.js';
import { QuestionView, ReplyView } from './message-view.js';

const EXAMPLES = [
  'Make a snake game I can play here',
  'What day of the week was 20 July 1969?',
  'Split a bill of 86.40 between 3 people with a 12% tip',
  'Explain how a vaccine works in five sentences',
];

export class ChatView {
  #views = new Map();
  #waiting = new Set();
  #follow = true;
  #settling = 0;

  /** `scroller` is the element that scrolls. `jump` is the button that leads back to the end. */
  constructor(scroller, jump, actions) {
    this.scroller = scroller;
    this.jump = jump;
    this.actions = actions;
    this.list = h('div.messages');
    scroller.append(this.list);
    scroller.addEventListener('scroll', () => {
      this.#follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 30;
      this.#showJump();
    }, { passive: true });
    jump.addEventListener('click', () => this.toEnd());
    // Maths, pictures and fonts can arrive late and make a message taller.
    new ResizeObserver(() => {
      if (this.#follow && (Date.now() < this.#settling || this.#isRunning())) this.toEnd();
      else this.#showJump();
    }).observe(this.list);
  }

  show(chat) {
    for (const view of this.#views.values()) view.close();
    this.#views.clear();
    this.#waiting.clear();
    this.chat = chat;
    this.list.replaceChildren(...(chat ? [] : [this.#welcome()]));
    this.list.classList.toggle('is-empty', !chat);
    for (const message of chat?.messages ?? []) this.#add(message);
    this.#settling = Date.now() + 1500;
    if (chat) {
      this.toEnd();
    } else {
      this.#follow = false; // The first screen is read from the top.
      this.scroller.scrollTop = 0;
      this.#showJump();
    }
  }

  /** Brings the view in line with the chat after messages were added or a reply has grown. */
  refresh(message) {
    if (!this.#waiting.size) requestAnimationFrame(() => this.#draw());
    this.#waiting.add(message);
  }

  toEnd() {
    this.#follow = true;
    this.scroller.scrollTop = this.scroller.scrollHeight;
    this.#showJump();
  }

  /** True while the user is changing one of the messages. */
  get editing() {
    return [...this.#views.values()].some((view) => view.editing);
  }

  pageOf(message) {
    return this.#views.get(message.id)?.page() ?? null;
  }

  #draw() {
    const messages = [...this.#waiting];
    this.#waiting.clear();
    const follow = this.#follow;
    for (const message of messages) {
      if (!this.chat?.messages.includes(message)) continue;
      if (this.#views.has(message.id)) this.#views.get(message.id).update();
      else this.#add(message);
    }
    if (follow) this.toEnd();
  }

  #add(message) {
    const view = message.role === 'user' ? new QuestionView(message, this.actions) : new ReplyView(message, this.actions);
    this.#views.set(message.id, view);
    this.list.append(view.root);
  }

  #isRunning() {
    return this.chat?.messages.at(-1)?.status === 'running';
  }

  #showJump() {
    this.jump.hidden = this.#follow || !this.chat;
  }

  #welcome() {
    return h('div.welcome', null,
      h('h1', null, 'What do you want to know or make?'),
      h('p', null, 'Sums are worked out with code. Web pages and games are opened and tried, and what goes wrong is sent back to be fixed.'),
      h('ul.examples', null, EXAMPLES.map((text) => h('li', null, h('button', { type: 'button', onclick: () => this.actions.ask(text) }, text, icon('send'))))));
  }
}

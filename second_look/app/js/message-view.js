// One message in a chat. The view of a reply is kept up to date while the reply is being written.

import { textOf } from './assistant.js';
import { describeCheck } from './check.js';
import { showCode } from './code-block.js';
import { copyText, explain, h, icon, iconButton } from './dom.js';
import { MarkdownView } from './markdown.js';
import { findPage } from './pages.js';
import { count, formatDuration, formatMoment, formatSize } from './text.js';

// ---------------------------------------------------------------- the user's messages

export class QuestionView {
  root = h('article.message.question');

  constructor(message, actions) {
    this.message = message;
    this.actions = actions;
    this.show();
  }

  show() {
    const { text, files = [], images = [] } = this.message;
    this.root.replaceChildren(h('h2.sr-only', null, 'You asked'));
    if (images.length || files.length) {
      this.root.append(h('div.attached', null,
        images.map((url) => h('img', { src: url, alt: 'Attached picture' })),
        files.map((file) => h('span.file', { title: file.name }, icon('file'), h('span', null, file.name), h('small', null, formatSize(file.text.length))))));
    }
    if (text) {
      const words = h('div.words', null, text);
      this.root.append(words);
      if (text.length > 1500 || text.split('\n').length > 16) {
        words.classList.add('long');
        const more = h('button.link', { type: 'button', onclick() { words.classList.remove('long'); more.remove(); } }, 'Show all');
        this.root.append(more);
      }
    }
    this.root.append(h('div.message-actions', null,
      text && iconButton('copy', 'Copy message', () => copyText(text)),
      iconButton('edit', 'Edit and ask again', () => this.edit())));
  }

  edit() {
    const box = h('textarea', { 'aria-label': 'Edit your message', rows: 3 });
    box.value = this.message.text;
    const fit = () => {
      box.style.height = 'auto';
      box.style.height = `${box.scrollHeight + 2}px`;
    };
    const send = () => {
      const text = box.value.trim();
      if (!text && !this.message.files?.length && !this.message.images?.length) return box.focus();
      if (this.actions.edit(this.message, text)) this.editing = false;
    };
    const cancel = () => {
      this.editing = false;
      this.show();
      this.root.querySelector('.icon-edit').parentElement.focus();
      this.actions.editEnded();
    };
    box.addEventListener('input', fit);
    box.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') cancel();
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) send();
    });
    this.editing = true;
    this.root.replaceChildren(h('form.edit', { onsubmit(event) { event.preventDefault(); send(); } }, box,
      h('p.quiet', null, 'The answer and everything after it will be replaced.'),
      h('div.row', null,
        h('button.button.primary', { type: 'submit' }, 'Ask again'),
        h('button.button', { type: 'button', onclick: cancel }, 'Cancel'))));
    fit();
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }

  update() {}

  close() {}
}

// ---------------------------------------------------------------- the parts of a reply

class ThinkingView {
  #shown = 0;

  constructor() {
    this.title = h('span');
    this.text = h('div.aside-text');
    this.root = h('details.aside', null, h('summary', null, icon('think'), this.title, icon('down')), this.text);
  }

  update({ text, seconds = 0 }, active) {
    this.title.textContent = active ? 'Thinking' : `Thought for ${formatDuration(seconds)}`;
    this.text.append(text.slice(this.#shown));
    this.#shown = text.length;
  }
}

class RunView {
  constructor() {
    this.title = h('span');
    this.code = h('code');
    this.output = h('pre.output');
    this.root = h('details.aside', null, h('summary', null, icon('code'), this.title, icon('down')),
      h('div.aside-code', null, h('pre', { tabindex: 0 }, this.code), this.output));
  }

  update({ code, output, ok }, active) {
    if (this.shown === code + output + ok + active) return;
    this.shown = code + output + ok + active;
    this.title.textContent = ok === null ? (active ? 'Running code' : 'Code was stopped') : ok ? 'Ran code' : 'Ran code, which gave an error';
    showCode(this.code, code, 'javascript');
    this.output.textContent = output;
    this.output.hidden = !output;
  }
}

class TextView {
  constructor(openPage) {
    this.markdown = new MarkdownView({ openPage });
    this.root = this.markdown.root;
  }

  update({ text }, active) {
    if (this.shown === text && this.active === active) return;
    this.shown = text;
    this.active = active;
    this.markdown.update(text, !active);
  }
}

// ---------------------------------------------------------------- the model's replies

const NEXT_STEP = {
  unreachable: ['Check the connection', 'openSetup'],
  key: ['Change the key', 'openSetup'],
  'no-model': ['Choose a model', 'openSetup'],
  memory: ['Choose a smaller model', 'openSetup'],
  'too-long': ['Open Settings', 'openSettings'],
  limit: ['Get a model without limits', 'openSpare'],
};

/** Why a model on this computer stood in for the one that was chosen. */
const INSTEAD = {
  limit: 'The free online requests are used up',
  rush: 'There were too many online requests in a short time',
  busy: 'The online model is too busy',
  unreachable: 'The online model could not be reached',
};

export class ReplyView {
  root = h('article.message.reply');
  #views = [];
  #resultKey = '';
  #since = Date.now();
  #doing = '';
  #timer = null;

  constructor(message, actions) {
    this.message = message;
    this.actions = actions;
    this.body = h('div.reply-body');
    this.activity = h('p.activity', { hidden: true });
    this.result = h('div.result');
    this.root.append(h('h2.sr-only', null, 'Answer'), this.body, this.activity, this.result);
    this.update();
  }

  update() {
    const running = this.message.status === 'running';
    this.#showParts(running);
    this.#showActivity(running);
    this.#showResult(running);
    if (running) this.#timer ??= setInterval(() => this.#showActivity(true), 1000);
    else this.close();
  }

  close() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  /** The page in this reply, as it can be opened. */
  page() {
    return findPage(textOf(this.message));
  }

  #openPage(code) {
    const page = this.page();
    const whole = page && page.fence.code.trim() === code.trim() ? page.html : code;
    this.actions.openPage(this.message, whole);
  }

  #showParts(running) {
    const { parts, check, activity } = this.message;
    // An unreadable tool call is taken back, so the list can also get shorter.
    for (const { view } of this.#views.splice(parts.length)) view.root.remove();
    parts.forEach((part, index) => {
      const old = this.#views[index];
      if (old?.part !== part) {
        const view = part.type === 'thinking' ? new ThinkingView() : part.type === 'code' ? new RunView() : new TextView((code) => this.#openPage(code));
        if (old) old.view.root.replaceWith(view.root);
        else this.body.append(view.root);
        this.#views[index] = { part, view };
      }
      const active = running && !check && !/checking|correcting/.test(activity) && index === parts.length - 1;
      this.#views[index].view.update(part, active);
    });
  }

  #showActivity(running) {
    this.activity.hidden = !running;
    if (!running) return;
    const { activity, check, elsewhere, pause } = this.message;
    if (activity !== this.#doing) {
      this.#doing = activity;
      this.#since = Date.now();
    }
    const seconds = Math.round((Date.now() - this.#since) / 1000);
    const text = elsewhere ? 'Being answered in another tab' : {
      waiting: seconds >= 5 ? 'Waiting for the model. The first answer takes longer, while the model is loaded' : 'Waiting for the model',
      thinking: 'Thinking',
      writing: 'Writing',
      running: 'Running code',
      checking: 'Checking the result with code',
      correcting: 'The code gives another result, so the answer is written again',
      testing: 'Opening the page and trying it out',
      fixing: `Found ${count(check?.problems.length ?? 1, 'problem')}, fixing the page${check?.round > 1 ? `, attempt ${check.round}` : ''}${check?.progress ? ` (${Math.round(check.progress * 100)}%)` : ''}`,
    }[activity] ?? 'Working';
    let line = `${text}${seconds >= 3 && !elsewhere ? `, ${formatDuration(seconds)}` : ''}`;
    if (pause) {
      const left = formatDuration((pause.until - Date.now()) / 1000);
      line = pause.kind === 'busy' ? `The model is busy. Asking again in ${left}` : `Too many requests in a short time. Going on in ${left}`;
    }
    if (this.activity.lastChild?.textContent !== line) this.activity.replaceChildren(icon('ticks'), h('span', null, line));
  }

  #showResult(running) {
    const { status, note, error, check, dropped, seconds, model, instead } = this.message;
    const key = JSON.stringify([running, status, note, error, dropped, instead, !running && check]);
    if (key === this.#resultKey) return;
    this.#resultKey = key;
    this.result.replaceChildren();
    const add = (...items) => this.result.append(...items.filter(Boolean));

    if (dropped) add(h('p.note', null, `This chat is longer than the model’s memory, so the first ${count(dropped, 'message')} ${dropped === 1 ? 'was' : 'were'} left out.`));
    if (instead) {
      const did = instead.task === 'repair' ? ['is fixing the page', 'went on with the page'] : ['is answering', 'answered'];
      const back = instead.retryAt > Date.now() ? ` They come back ${formatMoment(instead.retryAt)}.` : '';
      add(h('p.note', null, `${INSTEAD[instead.kind]}, so ${instead.model} on your computer ${did[running ? 0 : 1]}.${instead.kind === 'limit' ? back : ''}`));
    }
    if (running) return;
    if (note === 'cut') {
      add(h('p.note', null, 'The answer stopped here because it ran out of room. A larger memory size in Settings gives it more. ',
        h('button.link', { type: 'button', onclick: () => this.actions.ask('Continue from where you stopped.') }, 'Continue')));
    }
    if (note === 'unfixed') add(h('p.note', null, 'Nothing that was tried has helped, so the page stays as it was.'));
    if (note === 'stuck') add(h('p.note', null, 'The model began repeating itself, so it was stopped.'));
    if (status === 'stopped') add(h('p.note', null, note === 'closed' ? 'This answer was cut off because the app was closed.' : 'Stopped before it was finished.'));
    if (error) add(this.#errorBox(error));
    add(this.#checkTag());

    const text = textOf(this.message);
    add(h('div.message-actions', null,
      text && iconButton('copy', 'Copy answer', () => copyText(text)),
      iconButton('again', 'Try again', () => this.actions.retry(this.message)),
      h('span.quiet', null, [model, seconds >= 1 && formatDuration(seconds)].filter(Boolean).join(', '))));
  }

  #errorBox({ kind, message, detail }) {
    const [label, action] = NEXT_STEP[kind] ?? [];
    return h('div.error', { role: 'alert' }, explain({ message, detail }),
      h('div.row', null,
        label && h('button.button.primary', { type: 'button', onclick: () => this.actions[action]() }, label),
        h('button.button', { type: 'button', onclick: () => this.actions.retry(this.message) }, 'Try again')));
  }

  #checkTag() {
    const check = describeCheck(this.message);
    if (!check) return null;
    const { kind, text, more, problems } = check;
    const sign = icon({ pass: 'ticks', fail: 'warn', partly: 'dash', none: 'dash' }[kind]);
    if (!more.length && !problems.length) return h(`div.tag.tag-${kind}`, null, h('div.tag-line', null, sign, h('span', null, text)));
    return h(`details.tag.tag-${kind}`, { open: kind === 'fail' },
      h('summary.tag-line', null, sign, h('span', null, text), icon('down')),
      h('div.tag-more', null,
        problems.length > 0 && h('ul', null, problems.map((problem) => h('li', null, problem.text,
          problem.line && h('span', null, ` (line ${problem.line})`), problem.code && h('code', null, problem.code)))),
        more.map((line) => h('p', null, line)),
        problems.length > 0 && h('button.button', { type: 'button', onclick: () => this.actions.fix(this.message, problems) }, kind === 'fail' ? 'Ask for another fix' : 'Ask for a fix')));
  }
}

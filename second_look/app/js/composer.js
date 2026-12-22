// The box for writing a message, with its attachments and buttons.

import { readAttachment } from './attachments.js';
import { h, icon, iconButton, toast } from './dom.js';
import { formatSize } from './text.js';

const find = (id) => document.getElementById(id);
const DRAFT = 'second-look-draft';

export class Composer {
  #files = [];
  #images = [];
  #reading = Promise.resolve();
  #busy = false;
  #model = null;

  /** `onSend({ text, files, images })` returns false when the message cannot be sent yet. */
  constructor({ onSend, onStop, onThink }) {
    this.onSend = onSend;
    this.form = find('composer');
    this.box = find('question');
    this.think = find('think');
    this.stop = find('stop');
    this.sendButton = find('send');
    this.attached = find('attached');
    const picker = find('files');

    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.send();
    });
    this.box.addEventListener('input', () => this.#changed());
    this.box.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      // On a phone the Enter key is the only way to start a new line.
      if (matchMedia('(pointer: coarse)').matches && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      this.send();
    });
    this.box.addEventListener('paste', (event) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length || event.clipboardData.types.includes('text/plain')) return;
      event.preventDefault();
      this.attach(files);
    });
    this.stop.addEventListener('click', onStop);
    this.think.addEventListener('click', () => {
      const on = this.think.getAttribute('aria-pressed') !== 'true';
      this.think.setAttribute('aria-pressed', String(on));
      onThink(on);
    });
    find('attach').addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      this.attach([...picker.files]);
      picker.value = '';
    });
    this.#acceptDrops();

    try {
      this.box.value = sessionStorage.getItem(DRAFT) ?? '';
    } catch {
      // No storage. A draft is then lost when the page is reloaded.
    }
    this.#changed();
  }

  async send() {
    if (this.#busy) return;
    await this.#reading;
    const text = this.box.value.trim();
    if (this.#busy || (!text && !this.#files.length && !this.#images.length)) return this.focus();
    if (this.onSend({ text, files: this.#files, images: this.#images }) === false) return;
    this.#files = [];
    this.#images = [];
    this.box.value = '';
    this.#showAttached();
    this.#changed();
  }

  focus() {
    this.box.focus();
  }

  setBusy(busy) {
    // The button that is being used may disappear, so the focus moves along.
    const moved = document.activeElement === (busy ? this.sendButton : this.stop);
    this.#busy = busy;
    this.sendButton.hidden = busy;
    this.stop.hidden = !busy;
    if (moved) (busy ? this.stop : this.box).focus();
  }

  setModel(model, think) {
    this.#model = model;
    this.think.hidden = !model?.thinks;
    this.think.setAttribute('aria-pressed', String(think));
    find('no-code').hidden = !model || model.tools;
    if (this.#images.length) this.#checkPictures();
  }

  attach(files) {
    for (const file of files) {
      this.#reading = this.#reading.then(async () => {
        try {
          const { image, file: text } = await readAttachment(file);
          if (text) this.#files.push(text);
          if (image) {
            if (this.#images.length >= 4) throw new Error('Up to 4 pictures can be attached to one message.');
            this.#images.push(image);
            this.#checkPictures();
          }
        } catch (error) {
          toast(error.message);
        }
        this.#showAttached();
      });
    }
    this.focus();
  }

  #checkPictures() {
    if (this.#model && !this.#model.sees) toast(`${this.#model.name} can’t see pictures. Choose another model, or describe the picture in words.`);
  }

  #changed() {
    const { box } = this;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight}px`;
    try {
      sessionStorage.setItem(DRAFT, box.value);
    } catch {
      // Too long, or no storage.
    }
  }

  #showAttached() {
    const remove = (list, item) => () => {
      list.splice(list.indexOf(item), 1);
      this.#showAttached();
      this.focus();
    };
    this.attached.replaceChildren(
      ...this.#images.map((url) => h('span.picture', null, h('img', { src: url, alt: 'Attached picture' }), iconButton('close', 'Remove picture', remove(this.#images, url)))),
      ...this.#files.map((file) => h('span.file', { title: file.name }, icon('file'), h('span', null, file.name), h('small', null, formatSize(file.text.length)), iconButton('close', `Remove ${file.name}`, remove(this.#files, file)))));
    this.attached.hidden = !this.attached.children.length;
  }

  #acceptDrops() {
    const area = find('main');
    const has = (event) => event.dataTransfer?.types.includes('Files');
    let depth = 0;
    const mark = () => area.classList.toggle('is-target', depth > 0);
    addEventListener('dragover', (event) => { if (has(event)) event.preventDefault(); });
    addEventListener('dragenter', (event) => { if (has(event)) { depth++; mark(); } });
    addEventListener('dragleave', (event) => { if (has(event)) { depth = Math.max(0, depth - 1); mark(); } });
    addEventListener('drop', (event) => {
      if (!has(event)) return;
      event.preventDefault(); // Otherwise the browser would leave the app and open the file.
      depth = 0;
      mark();
      this.attach([...event.dataTransfer.files]);
    });
  }
}

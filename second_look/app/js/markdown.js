// Shows Markdown while it is being written. Only the blocks that changed are drawn again.

import { Marked } from '../vendor/marked.js';
import purifier from '../vendor/purify.js';
import { CodeBlock } from './code-block.js';
import { h } from './dom.js';

// ---------------------------------------------------------------- maths

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const BLOCK_MATH = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/;
// A dollar sign is only taken for maths when it cannot be an amount of money: "$5 and $6", "$5-$10".
const INLINE_MATH = /^(?:\$\$([^$\n]+?)\$\$|\\\[([^\n]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d))/

const mathBlock = {
  name: 'mathBlock',
  level: 'block',
  start: (text) => /^ {0,3}(?:\$\$|\\\[)/m.exec(text)?.index,
  tokenizer(text) {
    const found = BLOCK_MATH.exec(text);
    if (found) return { type: 'mathBlock', raw: found[0], text: (found[1] ?? found[2]).trim() };
  },
  renderer: ({ text }) => `<div data-tex="${escapeHtml(text)}"></div>`,
};

const mathInline = {
  name: 'mathInline',
  level: 'inline',
  start: (text) => /\$|\\[([]/.exec(text)?.index,
  tokenizer(text) {
    const found = INLINE_MATH.exec(text);
    if (!found) return undefined;
    const display = found[1] ?? found[2];
    return { type: 'mathInline', raw: found[0], text: (display ?? found[3] ?? found[4]).trim(), display: display !== undefined };
  },
  renderer: ({ text, display }) => `<span data-tex="${escapeHtml(text)}"${display ? ' data-display="1"' : ''}></span>`,
};

let maths = null;
let loading = null;

/** The maths library is large, so it is loaded the first time it is needed. */
function drawMaths(root) {
  const spots = root.querySelectorAll('[data-tex]');
  if (!spots.length) return;
  for (const spot of spots) spot.textContent = spot.dataset.tex;
  if (maths) {
    for (const spot of spots) drawFormula(spot);
    return;
  }
  loading ??= import('../vendor/temml.js').then((module) => { maths = module.default; });
  loading.then(() => drawMaths(root), () => { loading = null; });
}

function drawFormula(spot) {
  const { tex, display } = spot.dataset;
  try {
    maths.render(tex, spot, { displayMode: spot.tagName === 'DIV' || Boolean(display), throwOnError: true });
  } catch {
    spot.replaceChildren(h('code', null, tex)); // Better the source than nothing.
  }
}

// ---------------------------------------------------------------- Markdown to HTML

const HARMLESS_TAG = /^<\/?(abbr|b|br|cite|del|em|i|ins|kbd|mark|q|s|samp|small|strong|sub|sup|u|var|wbr)\b[^>]*>$/i;

const markdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [mathBlock, mathInline],
  tokenizer: {
    // A single ~ means "about" more often than it means crossed out: "~5 or ~6".
    del(text) {
      const found = /^~~(?=\S)([\s\S]*?\S)~~(?!~)/.exec(text);
      return found ? { type: 'del', raw: found[0], text: found[1], tokens: this.lexer.inlineTokens(found[1]) } : undefined;
    },
  },
  renderer: {
    // Tags in an answer are nearly always meant to be read, not used.
    html({ text, block }) {
      if (/^\s*<!--[\s\S]*?-->\s*$/.test(text)) return '';
      const tags = text.match(/<\/?[a-z][^>]*>/gi) ?? [];
      if (tags.length && tags.every((tag) => HARMLESS_TAG.test(tag))) return text;
      return block ? `<p>${escapeHtml(text.trim()).replace(/\n/g, '<br>')}</p>` : escapeHtml(text);
    },
    heading({ tokens, depth }) {
      const level = Math.min(6, depth + 2); // The app and the chat have the first two levels.
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>`;
    },
    // Loading a picture would tell its owner that this chat exists, so it becomes a link.
    image({ href, text }) {
      return `<a href="${escapeHtml(href)}">Picture: ${escapeHtml(text || href)}</a>`;
    },
  },
});

/** A block that shows Markdown as it is. It stands in for what is nested thousands of levels deep, which a model that got stuck can write. */
const asItIs = (text) => ({ type: 'html', block: true, raw: text, text });

function blocksIn(text) {
  try {
    return markdown.lexer(text);
  } catch {
    return Object.assign([asItIs(text)], { links: {} });
  }
}

function htmlOf(token) {
  try {
    return markdown.parser([token]);
  } catch {
    return markdown.parser([asItIs(token.raw)]);
  }
}

const CLEAN = {
  ALLOWED_TAGS: ['a', 'abbr', 'b', 'blockquote', 'br', 'cite', 'code', 'del', 'div', 'em', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul', 'var', 'wbr'],
  ALLOWED_ATTR: ['align', 'checked', 'class', 'data-display', 'data-tex', 'disabled', 'href', 'start', 'title', 'type'],
  ADD_URI_SAFE_ATTR: ['align', 'checked', 'data-display', 'data-tex', 'disabled', 'start', 'type'], // These are not addresses.
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:)/i,
  RETURN_DOM_FRAGMENT: true,
};

function draw(token) {
  const block = h('div.block');
  block.append(purifier.sanitize(htmlOf(token), CLEAN));
  for (const link of block.querySelectorAll('a')) {
    if (link.hasAttribute('href')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else {
      link.replaceWith(...link.childNodes); // It led to a script or something else that is not a web page.
    }
  }
  for (const box of block.querySelectorAll('input')) box.setAttribute('aria-label', box.checked ? 'Done' : 'Not done');
  for (const table of block.querySelectorAll('table')) {
    const scroller = h('div.table', { tabindex: 0, role: 'region', 'aria-label': 'Table' });
    table.replaceWith(scroller);
    scroller.append(table);
  }
  for (const pre of block.querySelectorAll('pre')) {
    const code = new CodeBlock();
    code.update(pre.textContent.replace(/\n$/, ''), /language-(\S+)/.exec(pre.firstElementChild?.className)?.[1], false);
    pre.replaceWith(code.root);
  }
  drawMaths(block);
  return block;
}

const isOpen = (token) => token.codeBlockStyle !== 'indented' && !/\n[ \t]*(`{3,}|~{3,})\s*$/.test(token.raw);

export class MarkdownView {
  root = h('div.prose');
  #blocks = [];

  /** `openPage(code)` is called for a web page in the text. */
  constructor({ openPage } = {}) {
    this.openPage = openPage;
  }

  /** `done` is false while the text is still growing. */
  update(text, done = true) {
    const all = blocksIn(text);
    // Links that are defined at the end change the text before them.
    if (done && Object.keys(all.links).length) this.#cut(0);
    const tokens = all.filter((token) => token.type !== 'space' && token.type !== 'def');
    tokens.forEach((token, index) => {
      const old = this.#blocks[index];
      const isCode = token.type === 'code';
      const open = isCode && !done && index === tokens.length - 1 && isOpen(token);
      if (old && old.raw === token.raw && old.type === token.type && old.open === open) return;
      const block = { type: token.type, raw: token.raw, open };
      if (isCode) {
        block.code = old?.code ?? new CodeBlock({ openPage: this.openPage });
        block.code.update(token.text, token.lang, open);
        block.root = block.code.root;
      } else {
        block.root = draw(token);
      }
      if (!old) this.root.append(block.root);
      else if (old.root !== block.root) old.root.replaceWith(block.root);
      this.#blocks[index] = block;
    });
    this.#cut(tokens.length);
  }

  #cut(length) {
    for (const block of this.#blocks.splice(length)) block.root.remove();
  }
}

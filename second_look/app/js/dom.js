// Small helpers for building the page.

/** Builds an element: h('button.primary', { onclick: save }, 'Save') */
export function h(name, props, ...children) {
  const [tag, ...classes] = name.split('.');
  const element = document.createElement(tag || 'div');
  if (classes.length) element.className = classes.join(' ');
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children.flat().filter((child) => child !== undefined && child !== null && child !== false && child !== ''));
  return element;
}

/** What went wrong, for a box with the class "error". The server's own words can be folded out. */
export function explain({ message, detail }) {
  return [
    h('p', null, message),
    detail && detail !== message && h('details', null, h('summary', null, 'What the server said'), h('pre', null, detail)),
  ];
}

const ICONS = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  plus: 'M12 5v14M5 12h14',
  send: 'M12 19V5.5M6 11l6-6 6 6',
  stop: 'M8 8h8v8H8z',
  clip: 'M19 11.5 12 18.4a4.4 4.4 0 0 1-6.2-6.2l7.4-7.3a3 3 0 0 1 4.2 4.2l-7.3 7.2a1.5 1.5 0 0 1-2.1-2.1l6.6-6.5',
  copy: 'M9 9h10v11H9zM15 9V4H5v11h4',
  tick: 'M5 12.5 10 17.5 19.5 7',
  ticks: 'M2.5 12.5 7 17 15.5 7.5M11.5 15.5 13 17l8.5-9.5',
  close: 'M6 6l12 12M18 6 6 18',
  edit: 'M4 20l1-4.5L16.5 4 20 7.5 8.5 19zM14 6.5 17.5 10',
  again: 'M19.5 12a7.5 7.5 0 1 1-2.3-5.4M19.5 3.5v4.5H15',
  bin: 'M4.5 7h15M9.5 7V4h5v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5',
  save: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  open: 'M4 5h16v14H4zM4 9h16M10 12l4.5 2.5L10 17z',
  code: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5',
  tune: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  down: 'M6 9.5l6 6 6-6',
  warn: 'M12 4 2.8 19.5h18.4zM12 10v4.5M12 17v.2',
  dash: 'M6 12h12',
  think: 'M9.5 18h5M10.5 21h3M12 3a6 6 0 0 0-3.5 10.9c.7.6 1 1.3 1 2.1h5c0-.8.3-1.5 1-2.1A6 6 0 0 0 12 3z',
  file: 'M6 3.5h8l4 4v13H6zM14 3.5v4h4',
  find: 'M10.5 5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM14.5 14.5 20 20',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** A button with only an icon. The label is read out and shown when pointing at it. */
export function iconButton(name, label, onclick, props) {
  return h('button.icon-button', { type: 'button', 'aria-label': label, title: label, onclick, ...props }, icon(name));
}

let toasts;

/** Shows a short message at the bottom. `action` is an optional { label, run }. */
export function toast(message, action) {
  toasts ??= document.getElementById('toasts');
  while (toasts.children.length > 1) toasts.firstChild.remove();
  const close = () => {
    clearTimeout(timer);
    item.remove();
  };
  const item = h('div.toast', null, h('span', null, message), action && h('button.toast-action', {
    type: 'button',
    onclick() {
      close();
      action.run();
    },
  }, action.label), iconButton('close', 'Close', close));
  let timer = setTimeout(close, action ? 9000 : 5000);
  // It stays for as long as someone is on it.
  item.addEventListener('pointerenter', () => clearTimeout(timer));
  item.addEventListener('focusin', () => clearTimeout(timer));
  item.addEventListener('pointerleave', () => { timer = setTimeout(close, 3000); });
  toasts.append(item);
  return close;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older browsers, and pages that are not on https or localhost.
    const box = h('textarea.offscreen', { readonly: true });
    box.value = text;
    const parent = document.querySelector('dialog[open]') ?? document.body;
    parent.append(box);
    box.select();
    const copied = document.execCommand('copy');
    box.remove();
    if (!copied) return toast('Copying did not work. Select the text and copy it by hand.');
  }
  toast('Copied.');
}

/** Saves text as a file on the computer. */
export function saveFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// This function is copied into a page that is being tested, between the one in page-hook.js and the
// one in page-tester.js. It finds out what on the page can be used, and what only looks as if it could.
// It must not use anything from outside itself, apart from `tools`.

export function pageControls(tools) {
  const { tell } = tools;
  // Looked up before the page can use these names for things of its own.
  const {
    Boolean, decodeURIComponent, Document, DOMParser, Element, EventTarget, Function, getComputedStyle, HTMLElement, Map,
    MutationObserver, Object, queueMicrotask, Set, String, SyntaxError, WeakSet,
  } = window;

  // ------------------------------------------------ looking around

  // The page's own questions are noted further down. The ones asked here must not be.
  const inDocument = Document.prototype.querySelectorAll;
  const inElement = Element.prototype.querySelectorAll;
  const byId = Document.prototype.getElementById;
  const all = (selector, from = document) => [...(from instanceof Element ? inElement : inDocument).call(from, selector)];
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    if (element.checkVisibility) {
      return element.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
    }
    return getComputedStyle(element).visibility !== 'hidden';
  };
  const visible = (selector) => all(selector).filter(shown);
  const hasHand = (element) => getComputedStyle(element).cursor === 'pointer';
  /** What a person would call it: the words on it, or else its name in the code. */
  const labelOf = (element) => {
    const words = [element.textContent, element.getAttribute('aria-label'), element.getAttribute('value'), element.title, element.id, element.classList[0]];
    const text = words.map((part) => String(part ?? '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? element.localName;
    return text.length > 40 ? `${[...text].slice(0, 40).join('')}…` : text;
  };

  // ------------------------------------------------ what the page listens to

  // What a click or a tap sets off. The others only count for the very thing they are meant for.
  const CLICKS = ['click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend'];
  const TOUCHES = [...CLICKS, 'mouseover', 'mouseenter', 'pointerover', 'pointerenter', 'focus', 'focusin', 'dragstart', 'dragover', 'drop'];
  const INPUT = /^(key|click|dblclick|contextmenu|mouse|pointer|touch|wheel|drag|drop|input|change|submit|device|gamepad)/;
  const roots = () => [window, document, document.documentElement, document.body];
  const isRoot = (node) => node === window || node === document || node === document.documentElement || node === document.body;
  const heard = new Set();
  const wired = new WeakSet(); // Everything that ever got a listener for one of these.
  const clicked = new WeakSet(); // Everything that ever got one for "click".
  const failed = new WeakSet(); // Got something for a click that is not a function.
  const ready = new WeakSet(); // Buttons that could be seen, and clicked, while they had code of their own.
  const met = new Set(); // The names of all buttons that could be seen, and clicked, at some moment.
  const BUTTONS = 'button, input[type=button], [role=button]';
  const noteReady = (node) => {
    if (ready.has(node) || !(node instanceof Element) || !node.matches(BUTTONS)) return;
    queueMicrotask(() => { // Not before the page is done with it.
      if (node.disabled || !shown(node)) return;
      ready.add(node);
      met.add(nameOf(node));
    });
  };
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener) {
    const target = this ?? window;
    if (listener) {
      heard.add(type);
      if ((isRoot(target) ? CLICKS : TOUCHES).includes(type)) {
        wired.add(target);
        noteReady(target);
      }
      if (type === 'click') clicked.add(target);
    } else if (CLICKS.includes(type)) {
      failed.add(target);
    }
    return listen.apply(target, arguments);
  };
  const onclick = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'onclick');
  if (onclick?.set) {
    Object.defineProperty(HTMLElement.prototype, 'onclick', {
      ...onclick,
      set(listener) {
        if (listener === undefined) failed.add(this); // Usually what a function gave back that was called too early.
        onclick.set.call(this, listener);
        if (listener) noteReady(this);
      },
    });
  }
  const hasListener = (node) => wired.has(node) || (isRoot(node) ? CLICKS : TOUCHES).some((type) => node?.[`on${type}`]);
  const hears = (type) => heard.has(type) || roots().some((node) => node?.[`on${type}`]);
  const hearsClicks = () => roots().some(hasListener);
  /** False when nothing that a person does could change anything. */
  const hearsAnything = () => [...heard].some((type) => INPUT.test(type))
    || roots().some((node) => ['keydown', 'keyup', 'keypress', 'mousemove', 'pointermove', 'touchmove', 'wheel'].some((type) => node?.[`on${type}`]))
    || [...roots().slice(2), ...all('body *')].some((element) => element && (hasListener(element) || [...element.attributes].some(({ name }) => /^on/.test(name))));

  /** Whether a click on an element can set off anything, as far as this can be seen from outside. */
  const reacts = (element) => {
    const meantToListen = failed.has(element); // Then a listener for the whole page is there for something else.
    for (let node = element; node; node = node.parentNode ?? node.host) {
      if (meantToListen && isRoot(node)) return false;
      if (hasListener(node) || node.shadowRoot || node.localName?.includes('-')) return true; // An element of its own kind keeps its secrets.
    }
    return hasListener(window) || all('*', element).some(hasListener);
  };

  // Listeners are often added to everything of a kind before there is anything of that kind.
  const missed = new Set(); // What the page looked for and did not find.
  const note = (owner, name, asSelector) => {
    const ask = owner.prototype[name];
    owner.prototype[name] = function (wanted) {
      const found = ask.apply(this, arguments);
      if (missed.size < 200 && (!found || (!(found instanceof Element) && !found.length))) missed.add(asSelector(String(wanted)));
      return found;
    };
  };
  for (const owner of [Document, Element]) {
    note(owner, 'querySelector', (text) => text);
    note(owner, 'querySelectorAll', (text) => text);
    note(owner, 'getElementsByClassName', (text) => `.${text.trim().replace(/\s+/g, '.')}`);
  }
  note(Document, 'getElementById', (text) => `#${text}`);
  const matches = (element, selector) => {
    try {
      return element.matches(selector);
    } catch {
      return false;
    }
  };

  // ------------------------------------------------ code in attributes, such as onclick="…"

  const HANDLERS = [...TOUCHES, 'change', 'input', 'submit', 'keydown', 'keyup', 'keypress', 'mousemove', 'mouseout', 'mouseleave', 'blur'].map((type) => `on${type}`);
  const checked = new Map(); // The code → what is wrong with it, or ''.
  const mistakeIn = (code) => {
    try {
      new Function('event', code);
      return '';
    } catch (error) {
      return error instanceof SyntaxError ? error.message : '';
    }
  };
  /** Reports code that cannot be read. The browser would only do so once it is needed, in words that lead astray. */
  const readHandlers = () => {
    for (const element of all(HANDLERS.map((name) => `[${name}]`).join())) {
      for (const name of HANDLERS) {
        const code = element.getAttribute(name);
        if (!code) continue;
        const known = checked.has(code);
        if (!known) checked.set(code, mistakeIn(code));
        const message = checked.get(code);
        if (!message) continue;
        element.removeAttribute(name);
        if (!known) tell('handler', { name, label: labelOf(element), code: code.slice(0, 300), message });
      }
    }
  };

  // ------------------------------------------------ what does nothing

  const BUILT_IN = 'a[href], label, summary, [popovertarget], [command], [commandfor]'; // The browser itself does something.
  const FIELDS = 'input, select, textarea, audio, video, iframe, embed, object, canvas, [contenteditable]';
  const isButton = (element) => element.matches(BUTTONS) && !element.closest(`${BUILT_IN}, [aria-disabled=true]`)
    && !(element.form && /^(submit|reset)$/.test(element.type));
  /** Something else that shows a hand, and not just because what it is in does. */
  const isHand = (element) => !isRoot(element) && hasHand(element) && !hasHand(element.parentElement)
    && !element.closest(`${BUILT_IN}, ${FIELDS}, ${BUTTONS}`) && !all(`${BUILT_IN}, ${FIELDS}, ${BUTTONS}`, element).length;

  /** Many menus open with CSS alone, while something is pointed at. */
  const changesOthers = (element) => {
    const affects = (selector) => {
      const [, start] = /^(.*?):(?:hover|active|focus(?:-within|-visible)?)(?![\w-])[^\s>+~]*[\s>+~]+\S/.exec(selector.trim()) ?? [];
      if (start === undefined) return false;
      try {
        return Boolean(element.closest(/(^|[\s>+~])$/.test(start) ? `${start}*` : start.replaceAll('&', '*')));
      } catch {
        return false;
      }
    };
    const search = (rules) => [...rules].some((rule) => String(rule.selectorText ?? '').split(',').some(affects) || (rule.cssRules && search(rule.cssRules)));
    return [...document.styleSheets].some((sheet) => {
      try {
        return search(sheet.cssRules);
      } catch {
        return false; // Styles from other sites cannot be read.
      }
    });
  };

  /** Whether something happens without any code: the browser or a style may answer to a click. */
  const worksAlone = (element) => Boolean(element.closest(BUILT_IN)) || changesOthers(element);
  /** Whether a click on an element runs code that was written for it, and not just for clicks anywhere on the page. */
  const runsCode = (element) => {
    for (let node = element; node && !isRoot(node); node = node.parentNode) if (clicked.has(node) || node.onclick) return true;
    return false;
  };

  // Buttons that are written in the page are told apart. Things that a script makes come and go,
  // so they are taken together with all others of their kind.
  let written = new Set();
  const nameOf = (element) => (element.id ? `#${element.id}` : labelOf(element));
  const kindOf = (element) => {
    const [name] = element.classList;
    const { id, classList } = element.parentElement ?? {};
    return `${element.localName}.${name ?? ''} ${name ? '' : id || (classList?.[0] ?? '')}`;
  };
  const kinds = new Map();
  let began = 0; // When the test did, on the page's clock.
  let restarted = 0;
  let inspections = 0;

  /** Takes note of what is about to be clicked. */
  const use = (target) => {
    const button = target.closest(BUTTONS);
    if (button && hasListener(button)) ready.add(button);
  };
  const enabled = new WeakSet(); // Buttons that could be clicked at some moment, if only for a short one.
  const watch = new MutationObserver((changes) => {
    for (const { target, oldValue } of changes) if (oldValue === null || !target.disabled) enabled.add(target);
  });

  /** Takes note of which of these elements can be used right now. `under` finds what a person would hit. */
  const inspect = (elements, under) => {
    readHandlers();
    inspections++;
    const time = tools.now();
    const groups = new Map();
    for (const element of elements) {
      if (element.matches(BUTTONS)) met.add(nameOf(element));
      const button = isButton(element);
      if (!button && !isHand(element)) continue;
      const own = button && written.has(nameOf(element));
      const key = own ? nameOf(element) : kindOf(element);
      if (!groups.has(key)) groups.set(key, { own, button, members: [] });
      groups.get(key).members.push(element);
    }
    for (const [key, { own, button, members }] of groups) {
      if (!kinds.has(key)) kinds.set(key, { own, button, labels: new Set(), selectors: new Set(), live: 0, idle: 0, looks: 0, late: 0 });
      const kind = kinds.get(key);
      Object.assign(kind, { element: members[0], seen: inspections });
      const live = members.some(reacts);
      kind.fromStart ??= live;
      if (live) {
        Object.assign(kind, { live: time, idle: 0, looks: 0, late: 0 });
        continue;
      }
      if (kind.looks < 3) {
        const [element] = members;
        if (!under(element)) continue; // Something is in front of it, so nobody would try.
        kind.styled ??= changesOthers(element);
        kind.failed ||= members.some((member) => failed.has(member));
        kind.id = element.id;
        for (const selector of missed) if (matches(element, selector)) kind.selectors.add(selector);
      }
      for (const element of members.slice(0, 40)) kind.labels.add(button ? labelOf(element) : element.classList[0] || element.id || labelOf(element));
      kind.idle ||= time;
      kind.looks++;
      if (restarted) kind.late++;
    }
  };
  /** Something that could be used earlier on cannot be used any more. */
  const hasGone = () => [...kinds.values()].some(({ own, live, idle }) => !own && live && idle);
  const LATE_LOOKS = 6; // How often to look after new starts, in all.
  /** From here on it counts whether things can be used after a new start. */
  const restart = () => {
    restarted = tools.now();
    for (const kind of kinds.values()) kind.late = 0;
  };

  const whyIdle = ({ own, button, labels, selectors, fromStart, live, idle, looks, late, styled, failed: broken, element, seen }) => {
    if (!idle || styled) return '';
    // Some things can only be used later on, such as what costs more points than there are at first.
    if (live) return !own && fromStart && live < restarted && late >= LATE_LOOKS ? 'restart' : '';
    const gone = own && element.isConnected && !shown(element) && inspections - seen >= LATE_LOOKS;
    if (gone && hasListener(element)) return 'backwards';
    if (looks < 2 || tools.now() - idle < 3000) return '';
    if (broken) return 'result';
    if (own) return labels.size === 1 ? 'written' : ''; // One that keeps changing is there to show something.
    if (button) return 'made';
    return selectors.size ? 'early' : '';
  };
  const lostLinks = () => {
    if (hears('hashchange') || hears('popstate')) return [];
    return visible('a[href^="#"]').flatMap((link) => {
      let id = link.getAttribute('href').slice(1);
      try {
        id = decodeURIComponent(id);
      } catch { /* A percent sign that means itself. */ }
      const there = !id || /^(top$|[!/])/i.test(id) || byId.call(document, id) || document.getElementsByName(id).length;
      return there || reacts(link) ? [] : [{ label: labelOf(link), id }];
    });
  };
  /** Buttons that would do something, but nobody could ever click them. */
  const neverEnabled = () => (tools.now() - began < 60000 ? [] : visible(BUTTONS).filter((element) => {
    const name = nameOf(element);
    return element.disabled && isButton(element) && hasListener(element) && written.has(name) && !kinds.has(name) && !enabled.has(element);
  }).map(labelOf));
  /** Buttons that nobody could ever click, because they were never there or always disabled. */
  const neverMet = () => all(BUTTONS).map((element) => ({ name: nameOf(element), label: labelOf(element) }))
    .filter(({ name }) => written.has(name) && !met.has(name));
  /** What does nothing when it is clicked, and the names of everything that does something. */
  const conclude = () => {
    const idle = [];
    const live = [];
    for (const [key, kind] of kinds) {
      if (kind.own && ready.has(kind.element)) kind.live ||= 1; // Between two looks.
      if (kind.live) live.push(key);
      const why = whyIdle(kind);
      if (why) idle.push({ key, why, id: kind.id, labels: [...kind.labels], selectors: [...kind.selectors] });
    }
    const asked = [...missed].filter((selector) => /^#[\w-]+$/.test(selector));
    const isThere = (selector) => byId.call(document, selector.slice(1));
    return {
      idle, live, links: lostLinks(), disabled: neverEnabled(), unused: neverMet(),
      unknown: asked.filter((selector) => !isThere(selector)), late: asked.filter(isThere),
    };
  };

  // ------------------------------------------------ what can be used

  const USABLE = 'button, input[type=button], input[type=submit], input[type=checkbox], input[type=radio], [role=button], [onclick], summary, a[href="#"]';
  const listens = (element) => !isRoot(element) && (wired.has(element) || element.onclick || element.onmousedown || element.onpointerdown);
  const usable = () => all('body *').slice(0, 1500).filter((element) => !element.matches('canvas, :disabled')
    && (element.matches(USABLE) || listens(element) || listens(element.parentElement) || hasHand(element)) && shown(element));

  tools.controls = {
    all, shown, visible, labelOf, hears, hearsClicks, hearsAnything, runsCode, worksAlone, use, inspect, hasGone, restart, conclude, usable, USABLE,
    /** Has to come first. `source` is the page as it was written. */
    read(source) {
      began = tools.now();
      written = new Set(all(BUTTONS, new DOMParser().parseFromString(source, 'text/html')).map(nameOf));
      watch.observe(document, { subtree: true, attributeFilter: ['disabled'], attributeOldValue: true });
      readHandlers();
    },
  };
  return tools;
}

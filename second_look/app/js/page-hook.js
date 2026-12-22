// This function is copied into every page the app opens, ahead of the page's own code.
// It reports errors to the app, stops endless loops, and, during a test, tries the page out.
// It must not use anything from outside itself.

export function pageHook({ testing, limit }) {
  const host = window.parent.parent; // The app. The page sits in preview.html, which sits in the app.
  const wait = window.setTimeout.bind(window);
  const clock = performance.now.bind(performance);
  const tell = (type, data) => host.postMessage({ from: 'page', type, ...data }, '*');
  document.currentScript?.remove();

  // ------------------------------------------------ errors

  const reported = new Set();
  const report = (type, data) => {
    const key = JSON.stringify([type, data]);
    if (reported.has(key) || reported.size > 40) return;
    reported.add(key);
    tell(type, data);
  };
  // The page is a data: address, so its own lines can be told apart from those of a library.
  const lineOf = (error, event) => {
    if (event.lineno && String(event.filename).startsWith('data:text/html')) return event.lineno;
    const frame = String(error?.stack ?? '').split('\n').find((text) => text.includes('data:text/html'));
    return Number(/:(\d+):\d+\)?$/.exec(frame ?? '')?.[1]) || 0;
  };
  const fail = (error, event) => {
    if (error?.endlessLoop) return;
    const known = error instanceof Error || typeof error?.message === 'string';
    const name = known ? error.name || 'Error' : '';
    const message = known ? `${name}: ${error.message}` : String(event.message ?? error).replace(/^Uncaught (\(in promise\) )?/, '');
    report('error', { name, message: message.slice(0, 500), line: lineOf(error, event) });
  };
  const missing = (element) => {
    const url = element.currentSrc || element.src || element.href || element.data;
    if (typeof url === 'string' && url) report('missing', { url: url.slice(0, 500), tag: element.tagName.toLowerCase() });
  };
  addEventListener('error', (event) => {
    if (event.target instanceof Element) missing(event.target);
    else fail(event.error, event);
  }, true);
  addEventListener('unhandledrejection', (event) => fail(event.reason, { message: String(event.reason) }));
  addEventListener('securitypolicyviolation', (event) => {
    report('blocked', { url: String(event.blockedURI).slice(0, 500), use: event.effectiveDirective });
  });
  // Pictures and sounds made in code never join the page, so their errors have to be listened for.
  for (const name of ['Image', 'Audio']) {
    const Native = window[name];
    if (!Native) continue;
    window[name] = function (...args) {
      const element = new Native(...args);
      element.addEventListener('error', () => missing(element));
      return element;
    };
    window[name].prototype = Native.prototype;
  }

  // ------------------------------------------------ endless loops

  // Every loop in the page calls this once per round. The timer can only fire when the page
  // lets go, so `since` is the start of the stretch of work that is going on right now.
  let rounds = 0;
  let since = 0;
  let stuck = null;
  window.__loopGuard = (line) => {
    if (!stuck) {
      if (rounds++ > 100 && rounds & 255) return;
      const now = clock();
      if (!since) {
        since = now;
        wait(() => { since = 0; rounds = 0; stuck = null; }, 0);
      }
      if (now - since <= limit) return;
      report('stuck', { line });
      stuck = new Error(`This loop ran for ${limit / 1000} seconds without finishing, so it was stopped.`);
      stuck.endlessLoop = true;
    }
    throw stuck; // Every loop stops until the page lets go, even if the page catches the error.
  };

  // ------------------------------------------------ things a sandboxed page cannot have

  const storage = () => {
    const data = new Map();
    const methods = {
      getItem: (key) => data.get(String(key)) ?? null,
      setItem: (key, value) => { data.set(String(key), String(value)); },
      removeItem: (key) => { data.delete(String(key)); },
      clear: () => data.clear(),
      key: (index) => [...data.keys()][index] ?? null,
    };
    return new Proxy(methods, {
      get: (target, key) => (key === 'length' ? data.size : key in target ? target[key] : data.get(key)),
      set: (target, key, value) => { data.set(String(key), String(value)); return true; },
      has: (target, key) => key in target || data.has(key),
      deleteProperty: (target, key) => { data.delete(key); return true; },
      ownKeys: () => [...data.keys()],
      getOwnPropertyDescriptor: (target, key) => (data.has(key)
        ? { value: data.get(key), writable: true, enumerable: true, configurable: true }
        : undefined),
    });
  };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { value: storage(), configurable: true });
  }
  const cookies = new Map();
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
    set: (text) => {
      const [, key, value] = /^\s*([^=;]+?)\s*=\s*([^;]*)/.exec(String(text)) ?? [];
      if (key) cookies.set(key, value);
    },
  });

  // Browsers may hide these from a sandboxed page, though they work once the page is saved and opened.
  if (!crypto.randomUUID) {
    crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (digit) =>
      (digit ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (digit / 4)))).toString(16));
  }
  if (!navigator.clipboard) {
    const writeText = async (text) => {
      const box = document.createElement('textarea');
      box.value = text;
      document.body.append(box);
      box.select();
      document.execCommand('copy');
      box.remove();
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, readText: async () => '' }, configurable: true });
  }

  // Following a link or sending a form would replace the page with an empty one.
  addEventListener('click', (event) => {
    const link = event.target instanceof Element && event.target.closest('a[href], area[href]');
    if (!link || event.defaultPrevented) return;
    const href = link.getAttribute('href').trim();
    if (/^javascript:/i.test(href)) return;
    if (link.hasAttribute('download') && /^(blob|data):/i.test(href)) return; // A file made by the page itself.
    event.preventDefault();
    if (href.startsWith('#')) jump(href);
    else tell('link', { url: href.slice(0, 500) });
  });
  addEventListener('submit', (event) => event.preventDefault());

  // New windows are not allowed in here either. The page gets one that nobody sees, so that its code goes on.
  window.open = (url = '') => {
    tell('link', { url: String(url).slice(0, 500) });
    const nothing = () => {};
    const inside = document.implementation.createHTMLDocument('');
    for (const name of ['open', 'write', 'writeln', 'close']) inside[name] = nothing;
    return { closed: false, location: {}, document: inside, close: nothing, focus: nothing, print: nothing, postMessage: nothing, addEventListener: nothing };
  };

  // In some browsers, going back in here would move the app itself, and a sandboxed page may not
  // change its address. So the page gets a history of its own, with a state and a #section per visit.
  const address = location.href.split('#')[0];
  const sectionOf = (url) => new URL(url, 'http://page/').hash;
  const visits = [{ state: null, hash: location.hash }];
  let visit = 0;
  const own = []; // Sections the page was moved to by the code below.
  const jump = (hash) => location.replace(address + (hash || '#')); // Leaves nothing in the app's history.
  const settle = () => {
    const { hash } = visits[visit];
    if (hash === location.hash) return;
    own.push(hash);
    jump(hash);
  };
  const visitOf = (state, url) => ({ state: structuredClone(state), hash: sectionOf(url ?? location.hash) });
  const go = (steps) => wait(() => {
    const next = visits[visit + steps];
    if (!next) return;
    visit += steps;
    const before = location.hash;
    settle();
    dispatchEvent(new PopStateEvent('popstate', { state: next.state }));
    if (next.hash !== before) dispatchEvent(new HashChangeEvent('hashchange', { oldURL: address + before, newURL: address + next.hash }));
  }, 0);
  for (const type of ['popstate', 'hashchange']) {
    addEventListener(type, (event) => {
      if (!event.isTrusted) return;
      if (type === 'popstate') {
        if (own.length) event.stopImmediatePropagation();
        return;
      }
      const hash = sectionOf(event.newURL.slice(address.length));
      const at = own.indexOf(hash);
      if (at < 0) {
        visits.splice(++visit, Infinity, { state: null, hash });
      } else {
        own.splice(0, at + 1);
        event.stopImmediatePropagation();
      }
    }, true);
  }
  Object.defineProperty(history, 'state', { configurable: true, get: () => visits[visit].state });
  Object.defineProperty(history, 'length', { configurable: true, get: () => visits.length });
  history.pushState = (state, title, url) => {
    const next = visitOf(state, url); // Fails for things that cannot be copied, as it should.
    visits.splice(++visit, Infinity, next);
    settle();
  };
  history.replaceState = (state, title, url) => {
    visits[visit] = visitOf(state, url);
    settle();
  };
  history.go = (steps = 0) => (steps ? go(Number(steps)) : location.reload());
  history.back = () => go(-1);
  history.forward = () => go(1);

  addEventListener('load', () => tell('loaded'));
  if (!testing) return;

  // ------------------------------------------------ only during a test

  window.alert = () => {};
  window.confirm = () => true;
  window.prompt = (question, value) => value ?? 'test';
  window.print = () => {};

  const contexts = new WeakMap();
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = getContext.call(this, type, ...rest);
    // A browser without 3D graphics gives nothing back, which is no fault of the page.
    if (context || type !== '2d') contexts.set(this, type === '2d' ? context : 'other');
    return context;
  };
  const toOffscreen = HTMLCanvasElement.prototype.transferControlToOffscreen;
  if (toOffscreen) {
    HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
      contexts.set(this, 'other');
      return toOffscreen.call(this);
    };
  }
  let moving = false;
  const nextFrame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => { moving = true; return nextFrame(callback); };
  const repeat = window.setInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => {
    if (delay < 500) moving = true;
    return repeat(callback, delay, ...args);
  };

  const shown = (element) => {
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    if (element.checkVisibility) {
      return element.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
    }
    return getComputedStyle(element).visibility !== 'hidden';
  };
  const MEDIA = 'canvas, svg, img, video, iframe, object, input, button, select, textarea, meter, progress, hr';
  const hasSomething = (element) => {
    if (element.matches(MEDIA)) return true;
    if ([...element.childNodes].some((node) => node.nodeType === 3 && node.data.trim())) return true;
    const style = getComputedStyle(element);
    return style.backgroundImage !== 'none'
      || !/^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor)
      || (parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none')
      || style.boxShadow !== 'none';
  };
  const isEmptyCanvas = (canvas) => {
    const context = contexts.get(canvas);
    if (context === 'other' || !canvas.width || !canvas.height) return false;
    if (!context) return true;
    try {
      const { data } = context.getImageData(0, 0, Math.min(canvas.width, 2000), Math.min(canvas.height, 2000));
      const pixels = new Uint32Array(data.buffer);
      return pixels.every((pixel) => pixel === pixels[0]);
    } catch {
      return false; // Pictures from other sites make a canvas unreadable, so it is not empty.
    }
  };
  const look = () => {
    const all = document.body ? [...document.body.querySelectorAll('*')].slice(0, 4000) : [];
    const bodyText = [...(document.body?.childNodes ?? [])].some((node) => node.nodeType === 3 && node.data.trim());
    const canvases = all.filter((element) => element.tagName === 'CANVAS' && shown(element));
    return {
      blank: !bodyText && !all.some((element) => shown(element) && hasSomething(element)),
      emptyCanvas: moving && canvases.length > 0 && canvases.every(isEmptyCanvas),
    };
  };

  const pause = (ms) => new Promise((resolve) => wait(resolve, ms));
  const change = (element) => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const SAMPLES = { number: '5', range: '5', email: 'test@example.com', url: 'https://example.com', tel: '5550100', date: '2024-05-17', time: '10:30', month: '2024-05', color: '#3366cc' };
  const fill = (element) => {
    if (element.tagName === 'SELECT') {
      if (element.options.length < 2) return false;
      element.selectedIndex = element.selectedIndex === 1 ? 0 : 1;
    } else if (/^(checkbox|radio|button|submit|reset|file|hidden|image)$/.test(element.type)) {
      return false;
    } else if (!element.value) {
      element.value = SAMPLES[element.type] ?? 'test';
    }
    change(element);
    return true;
  };
  const press = (key, code, number) => {
    const target = document.activeElement ?? document.body ?? document;
    for (const type of ['keydown', 'keyup']) {
      const event = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true });
      for (const old of ['keyCode', 'which']) Object.defineProperty(event, old, { value: number });
      target.dispatchEvent(event);
    }
  };
  const KEYS = [['Enter', 'Enter', 13], [' ', 'Space', 32], ['ArrowUp', 'ArrowUp', 38], ['ArrowRight', 'ArrowRight', 39], ['ArrowDown', 'ArrowDown', 40], ['ArrowLeft', 'ArrowLeft', 37], ['w', 'KeyW', 87], ['a', 'KeyA', 65], ['s', 'KeyS', 83], ['d', 'KeyD', 68]];
  const drag = (canvas) => {
    const box = canvas.getBoundingClientRect();
    const at = (part) => ({ bubbles: true, cancelable: true, view: window, button: 0, clientX: box.left + box.width * part, clientY: box.top + box.height * part });
    const steps = [['down', 0.35, 1], ['move', 0.45, 1], ['move', 0.55, 1], ['up', 0.55, 0]];
    for (const [step, part, buttons] of steps) {
      canvas.dispatchEvent(new PointerEvent(`pointer${step}`, { ...at(part), buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      canvas.dispatchEvent(new MouseEvent(`mouse${step}`, { ...at(part), buttons }));
    }
    canvas.dispatchEvent(new MouseEvent('click', at(0.55)));
  };

  const tryOut = async () => {
    const tried = { buttons: 0, fields: 0, keys: 0 };
    for (const element of [...document.querySelectorAll('input, textarea, select')].filter(shown).slice(0, 10)) {
      if (!element.disabled && fill(element)) tried.fields++;
    }
    await pause(30);
    // One click can reveal the next button, so look again after each.
    const clicked = new Set();
    while (tried.buttons < 12) {
      const next = [...document.querySelectorAll('button, input[type=button], input[type=submit], input[type=checkbox], input[type=radio], [role=button], [onclick], summary, a[href="#"]')]
        .find((element) => !clicked.has(element) && !element.disabled && shown(element));
      if (!next) break;
      clicked.add(next);
      next.click();
      tried.buttons++;
      await pause(40);
    }
    for (const canvas of [...document.querySelectorAll('canvas')].filter(shown).slice(0, 2)) drag(canvas);
    for (const key of KEYS) {
      press(...key);
      tried.keys++;
      await pause(25);
    }
    return tried;
  };

  addEventListener('message', async (event) => {
    if (event.source !== host) return;
    if (event.data?.do === 'look') tell('looked', look());
    if (event.data?.do === 'try') tell('tried', await tryOut());
  });
}

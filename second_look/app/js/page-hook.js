// This function is copied into every page the app opens, ahead of the page's own code.
// It reports errors to the app, stops endless loops and message boxes that keep coming back,
// and stands in for what a sandboxed page cannot have. It must not use anything from outside itself.
// It returns what page-controls.js and page-tester.js build on.

export function pageHook({ limit, files }) {
  // The page may use these names for things of its own, such as a class called Map or Event.
  // So they are looked up here, before any of its code runs.
  const {
    addEventListener, crypto, dispatchEvent, Element, Error, HashChangeEvent, history, JSON, Map, navigator, Number,
    Object, performance, PopStateEvent, Proxy, Set, String, structuredClone, Uint8Array, URL,
  } = window;
  const host = window.parent.parent; // The app. The page sits in preview.html, which sits in the app.
  const wait = window.setTimeout.bind(window);
  const clock = performance.now.bind(performance);
  const tell = (type, data) => host.postMessage({ from: 'page', type, ...data }, '*');
  document.currentScript?.remove();

  const tools = { host, tell, wait, clock, now: clock, dialogs: {} };

  // ------------------------------------------------ errors

  let touched = false; // Whether anything has been clicked or pressed. What happens before that happens every time.
  for (const type of ['keydown', 'pointerdown']) addEventListener(type, () => { touched = true; }, true);

  const reported = new Set();
  const report = (type, data) => {
    const key = JSON.stringify([type, data]);
    if (reported.has(key) || reported.size > 40) return;
    reported.add(key);
    tell(type, data);
  };
  // The page is a data: address, so its own lines can be told apart from those of a library.
  const own = ['data:text/html', ...files.map((file) => `${file}:`)];
  const isOwn = (place) => own.some((start) => place.includes(start));
  /** The lines that led to an error, the innermost first. */
  const linesOf = (error) => String(error?.stack ?? '').split('\n').filter(isOwn).map((text) => Number(/:(\d+):\d+\)?$/.exec(text)?.[1]) || 0);
  tools.linesOf = linesOf;
  const lineOf = (error, event) => {
    if (event.lineno && isOwn(`${event.filename}:`)) return event.lineno;
    return linesOf(error)[0] ?? 0;
  };
  const fail = (error, event) => {
    if (error?.endlessLoop) return;
    const known = error instanceof Error || typeof error?.message === 'string';
    const name = known ? error.name || 'Error' : '';
    const message = known ? `${name}: ${error.message}` : String(event.message ?? error).replace(/^Uncaught (\(in promise\) )?/, '');
    report('error', { name, message: message.slice(0, 500), line: lineOf(error, event), early: !touched });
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

  // Every loop in the page calls this once per round, and so does every function that calls itself.
  // The timer can only fire when the page lets go, so `since` is the start of the stretch of work
  // that is going on right now.
  let rounds = 0;
  let since = 0;
  let stuck = null;
  tools.letGo = () => { since = 0; rounds = 0; stuck = null; };
  const quit = (message) => Object.assign(new Error(message), { endlessLoop: true }); // Not reported as an error.
  tools.quit = quit;
  window.__loopGuard = (line, use = 'loop') => {
    if (!stuck) {
      if (rounds++ > 100 && rounds & 255) return;
      const now = clock();
      if (!since) {
        since = now;
        wait(tools.letGo, 0);
      }
      if (now - since <= limit) return;
      report('stuck', { line, use });
      tools.onStuck?.();
      stuck = quit(`This ${use} ran for ${limit / 1000} seconds without finishing, so it was stopped.`);
    }
    throw stuck; // Every loop stops until the page lets go, even if the page catches the error.
  };

  // ------------------------------------------------ message boxes

  // While a message box is open, nothing else can be used. One that comes back at once, over and
  // over, would lock people out of the page, so after a few times it stays shut until they do something.
  const MOST = 5;
  let box = { text: '', times: 0, closed: 0 };
  const early = new Set(); // The messages that came before anything was clicked or pressed.
  const didSomething = () => { touched = true; box.times = 0; };
  tools.storm = (message, use, lines) => report('storm', { message: message.slice(0, 200), use, lines, early: early.has(message) });
  for (const name of ['alert', 'confirm', 'prompt']) {
    tools.dialogs[name] = window[name].bind(window);
    window[name] = (text = '', ...rest) => {
      const message = String(text);
      const opened = clock();
      if (!touched) early.add(message);
      if (message !== box.text || tools.now() - box.closed > 500) box = { text: message, times: 0, closed: 0 };
      if (++box.times >= MOST) {
        box.closed = tools.now();
        if (box.times === MOST) tools.storm(message, name, linesOf(new Error()));
        if (name === 'prompt') throw quit('Cancelled.'); // The page would go on asking until it gets an answer.
        return name === 'alert' ? undefined : false;
      }
      const answer = tools.dialogs[name](text, ...rest);
      box.closed = tools.now();
      if (name === 'prompt' && answer !== null) didSomething();
      if (since) since += clock() - opened; // Thinking about an answer is not time spent in a loop.
      return answer;
    };
  }
  for (const type of ['keydown', 'pointerdown']) addEventListener(type, didSomething, true);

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
  const moves = []; // Sections the page was moved to by the code below.
  const jump = (hash) => location.replace(address + (hash || '#')); // Leaves nothing in the app's history.
  const settle = () => {
    const { hash } = visits[visit];
    if (hash === location.hash) return;
    moves.push(hash);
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
        if (moves.length) event.stopImmediatePropagation();
        return;
      }
      const hash = sectionOf(event.newURL.slice(address.length));
      const at = moves.indexOf(hash);
      if (at < 0) {
        visits.splice(++visit, Infinity, { state: null, hash });
      } else {
        moves.splice(0, at + 1);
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
  return tools;
}

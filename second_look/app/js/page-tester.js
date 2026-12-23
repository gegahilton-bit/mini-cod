// This function is copied into a page that is being tested, after the ones in page-hook.js and
// page-controls.js. It gives the page a clock that can run fast, looks at what can be seen, and uses
// the page the way a person would. It must not use anything from outside itself, apart from `tools`.

export function pageTester(tools) {
  const { host, tell, wait, clock, dialogs, controls } = tools;
  const { all, shown, visible, hears } = controls;
  // Looked up before the page can use these names for things of its own.
  const {
    addEventListener, Array, Boolean, CanvasRenderingContext2D, console, Date: RealDate, Element, Error, Event, getComputedStyle,
    HTMLCanvasElement, InputEvent, KeyboardEvent, Map, Math, MessageChannel, MouseEvent, MutationObserver, Number, Object, parseFloat, performance,
    PointerEvent, Promise, Proxy, Reflect, scrollBy, Set, String, Uint32Array, WeakMap,
  } = window;

  // Every message in the browser's console holds on to a copy of the page's address, which is the whole page here.
  // Many pages write one in each frame. Minutes of play in fast motion would then fill up the memory.
  const warn = console.warn.bind(console);
  for (const name of ['assert', 'count', 'debug', 'dir', 'dirxml', 'error', 'group', 'groupCollapsed', 'info', 'log', 'table', 'time', 'timeEnd', 'timeLog', 'trace', 'warn']) {
    console[name] = () => {};
  }
  addEventListener('unhandledrejection', (event) => event.preventDefault()); // It has been reported already.

  // ------------------------------------------------ the clock

  // At first the page's clock runs like the real one. While the page is being played with, it jumps
  // from one timer to the next instead, so that minutes of play fit into a few seconds.
  const FRAME = 1000 / 60;
  const cancel = window.clearTimeout.bind(window);
  const { port1, port2 } = new MessageChannel();
  const tasks = new Map();
  let lastId = 0;
  let ahead = 0; // How far the page's clock is ahead of the real one, in ms.
  let fast = false;
  let alarm = 0;
  let posted = false;
  let awake = 0; // Since when tasks have been running without a rest.
  let halted = false;
  let nap = 0;
  const now = () => clock() + ahead;
  tools.now = now;

  const first = () => {
    let next = null;
    for (const task of tasks.values()) if (!next || task.due < next.due) next = task;
    return next;
  };
  const plan = () => {
    cancel(alarm);
    if (posted || !tasks.size) return;
    const delay = fast ? 0 : first().due - now();
    // A short rest every now and then keeps the app usable. In a hidden tab it would take a second.
    if (delay > 0 || (clock() - awake > 12 && !document.hidden)) {
      alarm = wait(() => { awake = clock(); work(); }, delay);
    } else {
      posted = true;
      port2.postMessage(0);
    }
  };
  const work = () => {
    if (nap) {
      alarm = wait(work, nap);
      nap = 0;
      return;
    }
    const task = first();
    if (!task) return;
    const early = task.due - now();
    if (early > 0 && !fast) {
      plan();
      return;
    }
    ahead += Math.max(0, early);
    tasks.delete(task.id);
    if (task.every) tasks.set(task.id, { ...task, due: Math.max(task.due + task.every, now()) });
    plan(); // Before the task, because it may fail.
    tools.letGo();
    questions = 0;
    task.run();
  };
  port1.onmessage = () => { posted = false; work(); };
  const add = (run, delay, { every = 0, own = false } = {}) => {
    const id = ++lastId;
    if (own || !halted) tasks.set(id, { id, run, every, own, due: now() + delay });
    plan();
    return id;
  };
  const pause = (ms) => new Promise((resolve) => { add(resolve, ms, { own: true }); });
  /** Nothing the page has planned happens any more. */
  const halt = () => {
    halted = true;
    for (const { id, own } of tasks.values()) if (!own) tasks.delete(id);
  };
  tools.onStuck = halt; // It would only get stuck again, and each time takes seconds.

  // The guard cannot stop everything, such as a search pattern with too many ways to match. The app notices when nothing is heard any more.
  const beat = () => {
    tell('alive');
    wait(beat, 1000);
  };
  tell('opens');
  wait(beat, 1000);

  let moving = false;
  let said = ''; // The message that was opened by the timer that is running.
  let running = null;
  const timer = (repeats) => (callback, delay, ...args) => {
    const ms = Math.max(Number(delay) || 0, repeats ? 4 : 1);
    if (repeats && ms < 500) moving = true;
    const code = String(callback);
    // One that nobody stops can open the same message every second for good. One that sets itself again counts too.
    const self = running?.code === code ? running : { code, message: '', times: 0 };
    return add(() => {
      running = self;
      said = '';
      try {
        if (typeof callback === 'function') callback.apply(window, args);
        else window.eval(code);
      } finally {
        running = null;
        self.times = said && said === self.message ? self.times + 1 : 1;
        self.message = said;
        if (said && self.times === 5 && ms <= 2000) tools.storm(said, 'alert', self.lines);
      }
    }, ms, { every: repeats ? ms : 0 });
  };
  window.setTimeout = timer(false);
  window.setInterval = timer(true);
  window.requestAnimationFrame = (callback) => {
    moving = true;
    const due = (Math.floor(now() / FRAME) + 1) * FRAME;
    return add(() => callback(due), due - now());
  };
  for (const name of ['clearTimeout', 'clearInterval', 'cancelAnimationFrame']) {
    window[name] = (id) => { if (!tasks.get(Number(id))?.own) tasks.delete(Number(id)); };
  }

  performance.now = now;
  const began = RealDate.now() - clock();
  const today = () => Math.round(began + now());
  window.Date = new Proxy(RealDate, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [today()], self === window.Date ? target : self),
    apply: () => new RealDate(today()).toString(),
    get: (target, key) => (key === 'now' ? today : target[key]),
  });
  RealDate.prototype.constructor = window.Date;

  // The same page gets the same luck every time, so that two tests of it do not end differently.
  const dice = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  Math.random = dice(1);

  // ------------------------------------------------ answering questions

  // After a message, some games load themselves again. That takes a moment of real time.
  const rest = (message) => {
    changed = true;
    said = String(message);
    if (running?.times === 4) running.lines = tools.linesOf(new Error()); // It may be the fifth time in a row.
    checkWords(said);
    if ([...document.scripts].some((script) => /\breload\b|location/.test(script.textContent))) nap = 60;
  };
  dialogs.alert = rest;
  // Always the same answer would keep some loops going forever, such as "Play again?" or "Guess the number".
  let confirmed = 0;
  dialogs.confirm = (message) => { rest(message); return ++confirmed % 4 !== 0; };
  const GUESSES = [...Array.from({ length: 100 }, (none, index) => String(index + 1)), ...'etaoinshrdlucmfwypvbgkjqxz'];
  let questions = 0; // Asked in one go.
  dialogs.prompt = (question, value) => {
    changed = true;
    if (++questions > 1000) { // This one needs a clever answer, which people would find.
      halt();
      throw tools.quit('Too many questions.');
    }
    if (questions === 1 && value) return String(value);
    const answers = [...GUESSES, ...(String(question).match(/\p{L}+/gu) ?? [])];
    return answers[(questions - 1) % answers.length];
  };
  window.print = () => {};

  // ------------------------------------------------ looking at the page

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

  const MEDIA = 'canvas, svg, img, video, iframe, object, input, button, select, textarea, meter, progress, hr';
  const hasSomething = (element) => {
    if (element.matches(MEDIA) || element.localName.includes('-')) return true; // What is in a custom element may be hidden from here.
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
    const elements = all('body *').slice(0, 4000);
    const bodyText = [...(document.body?.childNodes ?? [])].some((node) => node.nodeType === 3 && node.data.trim());
    const canvases = elements.filter((element) => element.tagName === 'CANVAS' && shown(element));
    return {
      blank: !bodyText && !elements.some((element) => shown(element) && hasSomething(element)),
      emptyCanvas: moving && canvases.length > 0 && canvases.every(isEmptyCanvas),
    };
  };

  // Words that only get onto a page by mistake.
  const SLIP = /undefined|(?<![\p{L}\d])(?:NaN|null)(?![\p{L}\d])|\[object \w+\]|Invalid Date/u;
  const slips = new Set();
  let entered = false; // Whether anything has been typed in, which may have made no sense.
  const checkWords = (text, words = text) => {
    const [slip] = SLIP.exec(text) ?? [];
    if (!slip || slips.has(slip)) return;
    slips.add(slip);
    const at = Math.max(0, words.search(SLIP) - 30);
    tell('slip', { word: slip, text: `${at ? '…' : ''}${words.slice(at, at + 60)}${words.length > at + 60 ? '…' : ''}`, entered });
  };
  const textOf = (element) => element.textContent.replace(/\s+/g, ' ').trim();
  const checkText = () => {
    if (!document.body) return;
    const nodes = document.createTreeWalker(document.body, 4); // Only the text.
    for (let left = 4000; left && nodes.nextNode(); left--) {
      const { data, parentElement: parent } = nodes.currentNode;
      if (!SLIP.test(data) || !shown(parent)) continue;
      let around = parent; // "Score: NaN" says more than "NaN".
      while (around.parentElement && textOf(around).length < 12 && textOf(around.parentElement).length < 60) around = around.parentElement;
      checkWords(data, textOf(around));
    }
    for (const { value } of visible('input, textarea')) checkWords(String(value));
  };
  for (const name of ['fillText', 'strokeText']) {
    const draw = CanvasRenderingContext2D.prototype[name];
    CanvasRenderingContext2D.prototype[name] = function (text) {
      checkWords(String(text));
      return draw.apply(this, arguments);
    };
  }

  // ------------------------------------------------ whether anything changes

  // Some pages listen for clicks and run without an error, but nothing ever comes of it. Whatever may be
  // a change counts as one, because this is only worth saying when it is certain.
  let changed = false;
  let runs = 0; // How many clicks ran code that was written for them.
  let comparing = 0; // How long looking for changes has taken, in ms of the real clock.
  let markup = '';
  const written = () => document.documentElement.innerHTML;
  /** A new style is no change when it looks the same as the old one. */
  const looksSame = (element, old) => {
    const style = getComputedStyle(element);
    if (/[1-9]/.test(style.transitionDuration)) return false; // It may be on its way to a new look.
    const now = element.getAttribute('style');
    const put = (text) => (text === null ? element.removeAttribute('style') : element.setAttribute('style', text));
    const names = new Set(element.style);
    const read = () => [...names].map((name) => style.getPropertyValue(name)).join();
    put(old);
    for (const name of element.style) names.add(name);
    const before = read();
    put(now);
    const same = before === read() && ![...names].some((name) => /^(--|animation)/.test(name));
    watcher.takeRecords(); // These changes were not made by the page.
    return same;
  };
  const notice = (records) => {
    const start = clock();
    try {
      changed ||= (records.some(({ type }) => type !== 'attributes') && written() !== markup)
        || records.some(({ type, attributeName: name, target, oldValue }) => type === 'attributes'
          && (name === 'style' ? !looksSame(target, oldValue) : target.getAttribute(name) !== oldValue));
      if (!changed) markup = written();
    } catch {
      changed = true;
    }
    comparing += clock() - start;
    changed ||= comparing > 400;
    if (changed) watcher.disconnect();
  };
  const watcher = new MutationObserver(notice);
  const startWatching = () => {
    changed = false;
    markup = written();
    watcher.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true });
  };
  // What these do cannot be noticed like this.
  const SECRETIVE = 'a[href], audio, canvas, embed, iframe, input, object, select, textarea, video';
  /** Whether the page is as it was in the beginning, although a lot was clicked that has code for it. */
  const isStill = () => {
    notice(watcher.takeRecords());
    return !changed && runs >= 50 && !all(SECRETIVE).length && !all('body *').some((element) => element.localName.includes('-'));
  };

  // ------------------------------------------------ hands

  // Otherwise a form that is not filled in correctly takes the keyboard away from the app in Firefox.
  addEventListener('invalid', (event) => event.preventDefault(), true);
  // Browsers only let a real mouse be captured.
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};

  const SAMPLES = {
    number: ['5', '1', '12', '37', '50', '100'], email: ['test@example.com'], url: ['https://example.com'], tel: ['5550100'],
    date: ['2024-05-17', '2030-01-01'], time: ['10:30', '23:59'], month: ['2024-05'], week: ['2024-W20'], 'datetime-local': ['2024-05-17T10:30'], color: ['#3366cc', '#ffcc00'],
  };
  const WORDS = ['test', 'a', 'e', 'Hello world', '7'];
  const choices = (list) => [...list.options].filter((option) => !option.selected && !option.disabled && !option.parentElement.disabled);
  /** Everything that a person could fill in right now. */
  const fields = () => visible('input, textarea, select').filter((element) => !element.matches(':disabled') && !element.readOnly
    && !/^(checkbox|radio|button|submit|reset|file|hidden|image)$/.test(element.type) && (!element.options || choices(element).length > 0));
  /** Fills in a field the way a person could. `pick` chooses from a list. With `keep`, a value that is there stays. */
  const fill = (element, pick, keep = false) => {
    const { type, min, max, maxLength } = element;
    let data = null;
    if (element.options) {
      const option = pick(choices(element));
      if (option) option.selected = true; // Another field may have changed the list.
    } else if (keep && element.value) {
      // Still worth telling the page about, because that is when it does its work.
    } else if (type === 'range') {
      const from = Number(min || 0);
      element.value = String(from + ((max === '' ? 100 : Number(max)) - from) * pick([0.5, 0, 0.25, 0.75, 1]));
    } else {
      const value = pick(SAMPLES[type] ?? WORDS);
      element.value = maxLength > 0 ? value.slice(0, maxLength) : value;
      data = element.value;
      entered = true;
    }
    for (const event of [new InputEvent('input', { bubbles: true, inputType: 'insertText', data }), new Event('change', { bubbles: true })]) {
      if (element.isConnected) element.dispatchEvent(event); // It may be gone as soon as it is filled in.
    }
  };
  const key = (type, [name, code, number], field) => {
    const event = new KeyboardEvent(type, { key: name, code, bubbles: true, cancelable: true });
    for (const old of ['keyCode', 'which']) Object.defineProperty(event, old, { value: number });
    const target = field?.isConnected ? field : document.activeElement ?? document.body ?? document;
    target.dispatchEvent(event);
  };
  const press = (which, target) => {
    key('keydown', which, target);
    if (which[0].length === 1 || which[0] === 'Enter') key('keypress', which, target);
  };
  const ENTER = ['Enter', 'Enter', 13];
  const SPACE = [' ', 'Space', 32];
  const ARROWS = [['ArrowUp', 'ArrowUp', 38], ['ArrowRight', 'ArrowRight', 39], ['ArrowDown', 'ArrowDown', 40], ['ArrowLeft', 'ArrowLeft', 37]];
  const LETTERS = [['w', 'KeyW', 87], ['d', 'KeyD', 68], ['s', 'KeyS', 83], ['a', 'KeyA', 65]];
  const screen = () => document.scrollingElement ?? document.documentElement; // Its size is that of the window.
  /**
   * What a person would hit at a point of an element: the element itself or something inside it,
   * or null when it is covered or cannot be reached. The position goes from 0 to 1 in both directions.
   */
  const under = (element, x = 0.5, y = 0.5) => {
    const point = () => {
      const box = element.getBoundingClientRect();
      return [box.left + box.width * x, box.top + box.height * y];
    };
    const outside = () => !document.elementFromPoint(...point());
    if (outside()) element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    if (outside()) {
      const [left, top] = point();
      const { clientWidth, clientHeight } = screen();
      scrollBy({ left: left - clientWidth / 2, top: top - clientHeight / 2, behavior: 'instant' });
    }
    const [clientX, clientY] = point();
    const target = document.elementFromPoint(clientX, clientY);
    return element.contains(target) ? { target, clientX, clientY } : null;
  };
  /** `step` is "down", "move", "up" or "click". */
  const mouse = ({ target, clientX, clientY }, step, buttons = 0) => {
    // Gone or disabled since the last look or step, so nobody could click it.
    if (!target.isConnected || target.closest('button:disabled, input:disabled, select:disabled, textarea:disabled')) return;
    const init = { bubbles: true, cancelable: true, view: window, button: 0, buttons, clientX, clientY };
    if (step === 'click') {
      // The first click on a label would take the keyboard away from the app in Firefox. A second one does not.
      target.dispatchEvent(new MouseEvent('click', { ...init, detail: target.closest('label') ? 2 : 1 }));
    } else {
      target.dispatchEvent(new PointerEvent(`pointer${step}`, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      target.dispatchEvent(new MouseEvent(`mouse${step}`, init));
    }
  };
  const tap = (spot) => {
    if (!spot) return;
    controls.use(spot.target);
    changed ||= controls.worksAlone(spot.target);
    if (!changed && controls.runsCode(spot.target)) runs++;
    entered ||= /^[\d.,+*/=()×÷−–-]$/.test(textOf(spot.target)); // The keys of a calculator.
    mouse(spot, 'down', 1);
    mouse(spot, 'up');
    mouse(spot, 'click');
  };
  /** A place on the screen, whatever is there. The position goes from 0 to 1 in both directions. */
  const place = (x, y) => {
    const { clientWidth, clientHeight } = screen();
    const target = document.elementFromPoint(clientWidth * x, clientHeight * y);
    return target && { target, clientX: clientWidth * x, clientY: clientHeight * y };
  };

  // ------------------------------------------------ trying everything once

  const tried = { buttons: 0, fields: 0, keys: 0, seconds: 0 };
  let spent = 0; // Real time that went into finding out what can be used, in ms.
  const inspect = (elements = controls.usable()) => {
    const start = clock();
    controls.inspect(elements, under);
    checkText();
    spent += clock() - start;
  };
  const useEverything = async () => {
    fast = document.hidden; // Timers are far too slow in a hidden tab.
    /** In case it is the last that is heard of the page. Browsers only pass it on once the code that is running comes to its end. */
    const say = (use, element) => {
      tell('uses', { use, label: element && controls.labelOf(element) });
      return pause(5);
    };
    await say('');
    for (const element of fields().slice(0, 10)) {
      await say('field', element);
      fill(element, (list) => list[0], true);
      tried.fields++;
    }
    await pause(30);
    inspect();
    // One click can reveal the next button, so look again after each.
    const clicked = new Set();
    while (tried.buttons < 12 && !halted) {
      const next = visible(controls.USABLE).find((element) => !clicked.has(element) && !element.matches(':disabled') && under(element));
      if (!next) break;
      clicked.add(next);
      tried.buttons++;
      await say('button', next);
      tap(under(next));
      await pause(40);
    }
    await say('');
    inspect();
    if (controls.hearsClicks()) tap(place(0.5, 0.5));
    for (const canvas of visible('canvas').slice(0, 2)) {
      const [from, to] = [under(canvas, 0.35, 0.35), under(canvas, 0.55, 0.55)];
      if (!from || !to) continue;
      mouse(from, 'down', 1);
      mouse(to, 'move', 1);
      mouse(to, 'up');
      mouse(to, 'click');
    }
    for (const which of [ENTER, SPACE, ...ARROWS, ...LETTERS]) {
      press(which);
      key('keyup', which);
      tried.keys++;
      await pause(25);
    }
  };

  // ------------------------------------------------ playing

  // Many mistakes only show later: when the game is lost, the time is up or a card is clicked twice.
  const LONGEST = 600000; // On the page's clock, in ms.
  const ENOUGH = 120000;
  let playing = () => {}; // Notes how long it has been going on.
  const STARTS = /\b(start|play|begin|resume)\b/i;
  const ENDS = /\b(new|restart|reset|retry|again|shuffle|clear|stop|pause|quit)\b/i;
  const AGAIN = /\b(new|restart|reset|retry|again|shuffle|deal)\b/i;
  /** All that names a button, with "playAgain" taken apart. */
  const nameOf = (button) => `${button.textContent} ${button.value ?? ''} ${button.id}`.replace(/_|([a-z])(?=[A-Z])/g, '$1 ');
  const code = () => [...document.scripts].map((script) => script.textContent).join('\n');

  /**
   * Plays for `time` ms on the real clock. A slow page gets up to `most`, until enough time has gone by on its own.
   * `idle` is how long nothing is touched at first.
   */
  const play = async ({ time, most, idle }) => {
    const luck = dice(2);
    const any = (list) => list[Math.floor(luck() * list.length)];
    const usesArrows = /arrow|cursor|\b(37|38|39|40)\b/i.test(code());
    const letters = !usesArrows && /['"`]w['"`]|KeyW/i.test(code());
    const usesSpace = /Space|['"`] ['"`]|\b32\b/.test(code());
    const onlySpace = usesSpace && !usesArrows && !letters;
    const [up, right, down, left] = letters ? LETTERS : onlySpace ? [SPACE, SPACE, SPACE, SPACE] : ARROWS;

    const begin = now();
    playing = () => { tried.seconds = Math.round((now() - begin) / 1000); };
    const start = clock();
    const goesOn = () => {
      const played = now() - begin;
      return !halted && played < LONGEST && clock() - start < (played < ENOUGH ? most : time);
    };
    fast = true;
    await pause(idle);
    let buttons = controls.usable();
    inspect(buttons); // Some pages take a moment until they are ready.
    let hearsKeys = false;
    let hearsClicks = false;
    const startIt = () => tap(buttons.filter((button) => STARTS.test(nameOf(button))).map((button) => under(button)).find(Boolean));
    /** Starts it and does nothing. Otherwise Start could be pressed so often that a countdown never gets to its end. */
    const leaveAlone = async () => {
      startIt();
      const from = clock();
      for (let step = 0; step < 20 && tasks.size && goesOn() && clock() - from < 400; step++) await pause(5000);
    };

    startIt();
    for (let turn = 0; goesOn(); turn++) {
      if (turn % 4 === 0) {
        buttons = controls.usable();
        hearsKeys = ['keydown', 'keyup', 'keypress'].some(hears);
        hearsClicks = controls.hearsClicks();
        if (spent < (clock() - start) / 8) inspect(buttons);
      }
      if (turn === 60 || turn === 600) await leaveAlone();
      const canvas = any(visible('canvas'));
      const field = any(fields());
      if (!tasks.size && !hearsKeys && !hearsClicks && !canvas && !field && !buttons.length) break; // Nothing can happen any more.
      // Long games and timers need a stretch in which nothing stops them or starts them again.
      const steady = turn % 500 >= 100 && turn % 500 < 400;
      const choice = steady && hearsKeys ? 0 : luck();
      let held = null;
      if (hearsKeys && choice < 0.65) {
        held = choice < 0.55 ? any(turn % 2 ? [left, right] : [up, down]) : any([SPACE, ENTER]);
        press(held);
        if (!steady && usesSpace && held !== SPACE) {
          press(SPACE);
          key('keyup', SPACE);
        }
      } else if (canvas && choice < 0.85) {
        const spot = under(canvas, luck(), luck());
        if (spot) mouse(spot, 'move');
        if (spot && luck() < 0.6) tap(spot);
      } else if (field && luck() < (buttons.length ? 0.3 : 0.9)) {
        fill(field, any);
        press(ENTER, field);
        key('keyup', ENTER, field);
      } else if (hearsClicks && luck() < (buttons.length ? 0.15 : 1)) {
        tap(place(luck(), luck()));
      } else {
        const others = buttons.filter((button) => !ENDS.test(nameOf(button)));
        const target = any(steady || (others.length && luck() > 0.04) ? others : buttons);
        if (target?.isConnected) tap(under(target));
      }
      await pause(60 + luck() * 700);
      if (held) key('keyup', held);
    }
  };

  /** Some pages make new cards or tiles for every round and forget that those need listeners too. */
  const startAgain = async () => {
    if (!controls.hasGone() || /\breload\b/.test(code())) return;
    for (let round = 0; round < 2 && !halted; round++) {
      const buttons = controls.usable().filter((button) => under(button));
      const again = [AGAIN, STARTS].map((words) => buttons.find((button) => words.test(nameOf(button)))).find(Boolean);
      if (!again) return;
      if (!round) controls.restart();
      tap(under(again));
      await pause(300);
      // It may take another button to get going, such as one for the level.
      for (const button of visible('button, input[type=button], [role=button]').filter((element) => !ENDS.test(nameOf(element))).slice(0, 6)) {
        if (button.isConnected && !button.matches(':disabled')) tap(under(button));
        await pause(100);
      }
      // Some games count down first or show the cards for a while.
      for (const time of [1500, 1500, 7000]) {
        await pause(time);
        inspect();
      }
    }
  };

  const finish = () => {
    playing();
    try {
      const stage = moving && visible('canvas').length > 0;
      tell('controls', { ...controls.conclude(), stage, deaf: !controls.hearsAnything(), still: isStill() });
    } catch (error) {
      warn('The controls could not be looked at.', error);
    }
    tell('tried', tried);
  };

  addEventListener('message', async (event) => {
    if (event.source !== host) return;
    event.stopImmediatePropagation(); // The page may listen to messages too, but not to these.
    const { do: wish, again, time, most, source } = event.data ?? {};
    if (wish === 'look') tell('looked', look());
    if (wish !== 'try') return;
    try {
      controls.read(source);
      startWatching();
      if (!again) await useEverything();
      await play({ time, most, idle: again ? 0 : 3000 });
      await startAgain();
    } catch (error) {
      warn('The page test ended early.', error); // Not the page's fault, so it gets no blame.
    }
    fast = false;
    finish();
  });
  addEventListener('beforeunload', () => {
    halt();
    finish(); // Many games load themselves again when they are over.
    tell('leaves');
  });
}

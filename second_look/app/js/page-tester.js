// This function is copied into a page that is being tested, right after the one in page-hook.js.
// It gives the page a clock that can run fast, looks at what can be seen, and uses the page the way
// a person would. It must not use anything from outside itself, apart from `tools`.

export function pageTester(tools) {
  const { host, tell, wait, clock, dialogs } = tools;
  // Looked up before the page can use these names for things of its own.
  const {
    addEventListener, Array, Boolean, console, Date: RealDate, Element, Event, EventTarget, getComputedStyle,
    HTMLCanvasElement, KeyboardEvent, Map, Math, MessageChannel, MouseEvent, Number, Object, parseFloat, performance,
    PointerEvent, Promise, Proxy, Reflect, scrollBy, Set, String, Uint32Array, WeakMap, WeakSet,
  } = window;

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
        if (said && self.times === 5 && ms <= 2000) tell('storm', { message: said, use: 'alert' });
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
    said = String(message);
    if ([...document.scripts].some((script) => /\breload\b|location/.test(script.textContent))) nap = 60;
  };
  dialogs.alert = rest;
  // Always the same answer would keep some loops going forever, such as "Play again?" or "Guess the number".
  let confirmed = 0;
  dialogs.confirm = (message) => { rest(message); return ++confirmed % 4 !== 0; };
  const GUESSES = [...Array.from({ length: 100 }, (none, index) => String(index + 1)), ...'etaoinshrdlucmfwypvbgkjqxz'];
  let questions = 0; // Asked in one go.
  dialogs.prompt = (question, value) => {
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

  const shown = (element) => {
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    if (element.checkVisibility) {
      return element.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
    }
    return getComputedStyle(element).visibility !== 'hidden';
  };
  const visible = (selector) => [...document.querySelectorAll(selector)].filter(shown);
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

  // ------------------------------------------------ hands

  // What the page listens to shows what can be done with it.
  const heard = new Set();
  const touchable = new WeakSet();
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    heard.add(type);
    if (/^(click|mousedown|mouseup|pointerdown|pointerup)$/.test(type) && this instanceof Element && !this.matches('html, body')) touchable.add(this);
    return listen.call(this ?? window, type, ...rest);
  };
  const hears = (type) => heard.has(type) || [window, document, document.body].some((target) => target?.[`on${type}`]);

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
  const FIELDS = 'input, textarea, select';
  /** Fills in a field the way a person could. `pick` chooses from a list. With `keep`, a value that is there stays. */
  const fill = (element, pick, keep = false) => {
    const { type, min, max, maxLength } = element;
    if (element.matches(':disabled') || element.readOnly) return false;
    if (element.tagName === 'SELECT') {
      const options = [...element.options].filter((option) => !option.selected && !option.disabled && !option.parentElement.disabled);
      if (!options.length) return false;
      pick(options).selected = true;
    } else if (/^(checkbox|radio|button|submit|reset|file|hidden|image)$/.test(type)) {
      return false;
    } else if (keep && element.value) {
      // Still worth telling the page about, because that is when it does its work.
    } else if (type === 'range') {
      const from = Number(min || 0);
      element.value = String(from + ((max === '' ? 100 : Number(max)) - from) * pick([0.5, 0, 0.25, 0.75, 1]));
    } else {
      const value = pick(SAMPLES[type] ?? WORDS);
      element.value = maxLength > 0 ? value.slice(0, maxLength) : value;
    }
    for (const event of ['input', 'change']) element.dispatchEvent(new Event(event, { bubbles: true }));
    return true;
  };
  const key = (type, [name, code, number], target = document.activeElement ?? document.body ?? document) => {
    const event = new KeyboardEvent(type, { key: name, code, bubbles: true, cancelable: true });
    for (const old of ['keyCode', 'which']) Object.defineProperty(event, old, { value: number });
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
      const { clientWidth, clientHeight } = document.scrollingElement ?? document.documentElement;
      scrollBy({ left: left - clientWidth / 2, top: top - clientHeight / 2, behavior: 'instant' });
    }
    const [clientX, clientY] = point();
    const target = document.elementFromPoint(clientX, clientY);
    return element.contains(target) ? { target, clientX, clientY } : null;
  };
  /** `step` is "down", "move", "up" or "click". */
  const mouse = ({ target, clientX, clientY }, step, buttons = 0) => {
    if (!target.isConnected) return; // Gone since the last step, so nobody could click it.
    const init = { bubbles: true, cancelable: true, view: window, button: 0, buttons, clientX, clientY };
    if (step === 'click') {
      target.dispatchEvent(new MouseEvent('click', init));
    } else {
      target.dispatchEvent(new PointerEvent(`pointer${step}`, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      target.dispatchEvent(new MouseEvent(`mouse${step}`, init));
    }
  };
  const tap = (spot) => {
    mouse(spot, 'down', 1);
    mouse(spot, 'up');
    mouse(spot, 'click');
  };

  // ------------------------------------------------ trying everything once

  const BUTTONS = 'button, input[type=button], input[type=submit], input[type=checkbox], input[type=radio], [role=button], [onclick], summary, a[href="#"]';
  const tried = { buttons: 0, fields: 0, keys: 0, seconds: 0 };
  const useEverything = async () => {
    fast = document.hidden; // Timers are far too slow in a hidden tab.
    for (const element of visible(FIELDS).slice(0, 10)) {
      if (fill(element, (list) => list[0], true)) tried.fields++;
    }
    await pause(30);
    // One click can reveal the next button, so look again after each.
    const clicked = new Set();
    while (tried.buttons < 12 && !halted) {
      const next = visible(BUTTONS).find((element) => !clicked.has(element) && !element.matches(':disabled') && under(element));
      if (!next) break;
      clicked.add(next);
      tried.buttons++;
      tap(under(next));
      await pause(40);
    }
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
  const ENDS = /\b(new|restart|reset|again|clear|stop|pause|quit)\b/i;
  const nameOf = (button) => `${button.textContent} ${button.value ?? ''} ${button.id}`;
  const listens = (element) => touchable.has(element)
    || (element !== document.body && ['onclick', 'onmousedown', 'onpointerdown'].some((name) => element?.[name]));
  const targets = () => [...document.querySelectorAll('body *')].slice(0, 1500).filter((element) =>
    !element.matches('canvas, :disabled')
    && (element.matches(BUTTONS) || listens(element) || listens(element.parentElement) || getComputedStyle(element).cursor === 'pointer')
    && shown(element));

  /**
   * Plays for `time` ms on the real clock. A slow page gets up to `most`, until enough time has gone by on its own.
   * `idle` is how long nothing is touched at first.
   */
  const play = async ({ time, most, idle }) => {
    const luck = dice(2);
    const any = (list) => list[Math.floor(luck() * list.length)];
    const code = [...document.scripts].map((script) => script.textContent).join('\n');
    const hearsKeys = hears('keydown') || hears('keyup') || hears('keypress');
    const usesArrows = /arrow|cursor|\b(37|38|39|40)\b/i.test(code);
    const letters = !usesArrows && /['"`]w['"`]|KeyW/i.test(code);
    const usesSpace = /Space|['"`] ['"`]|\b32\b/.test(code);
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
    let buttons = targets();
    const starter = buttons.filter((button) => STARTS.test(nameOf(button))).map((button) => under(button)).find(Boolean);
    if (starter) tap(starter);

    for (let turn = 0; goesOn(); turn++) {
      if (turn % 4 === 0) buttons = targets();
      const canvas = any(visible('canvas'));
      const field = any(visible(FIELDS));
      if (!tasks.size && !hearsKeys && !canvas && !field && !buttons.length) break; // Nothing can happen any more.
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
      } else if (field && choice < 0.9) {
        fill(field, any);
        press(ENTER, field);
        key('keyup', ENTER, field);
      } else {
        const others = buttons.filter((button) => !ENDS.test(nameOf(button)));
        const target = any(steady || (others.length && luck() > 0.04) ? others : buttons);
        const spot = target?.isConnected && under(target);
        if (spot) tap(spot);
      }
      await pause(60 + luck() * 700);
      if (held) key('keyup', held);
    }
    fast = false;
  };

  addEventListener('message', async (event) => {
    if (event.source !== host) return;
    event.stopImmediatePropagation(); // The page may listen to messages too, but not to these.
    const { do: wish, again, time, most } = event.data ?? {};
    if (wish === 'look') tell('looked', look());
    if (wish !== 'try') return;
    try {
      if (!again) await useEverything();
      await play({ time, most, idle: again ? 0 : 3000 });
    } catch (error) {
      console.warn('The page test ended early.', error); // Not the page's fault, so it gets no blame.
    }
    playing();
    tell('tried', tried);
  });
  addEventListener('beforeunload', () => {
    halt();
    playing();
    tell('tried', tried); // Many games load themselves again when they are over.
  });
}

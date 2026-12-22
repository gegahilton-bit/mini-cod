// Dates in the code that a model writes. Such code nearly always means days on a calendar, but JavaScript takes
// "2024-03-14" for midnight in London. The same code would then give the day before to everybody west of there,
// and the days between two dates would not come out even where the clocks are changed for the summer.

const NOW = /new Date\b(?!\s*\(\s*[^\s)])|Date\.now/;
const DAYS = /\.[gs]et(Day|Date|Month|FullYear)\b|new Date\(\s*[^\s)]|Date\.parse|toISOString\(\)\s*\.\s*(split|slice|substr)/;
const ELSEWHERE = /\btimeZone(?!\s*:\s*["'`](UTC|GMT)["'`])|getTimezoneOffset|resolvedOptions/;
// A time with its zone. Midnight in London ("T00:00:00Z") is how some code writes a day, though.
const WITH_ZONE = /:\d\d(\.\d+)?\s*((?<!T00:00(:00(\.0+)?)?)Z|UTC|GMT|[ECMP][SD]T|[+-]\d\d:?\d\d)\b/;
const WORLD_TIME = /UTC|GMT|\.format\(\)/;

/** Whether code is about days on a calendar. Time zones and the time right now need the real dates. */
export function countsDays(code) {
  if (!/\bDate\b/.test(code) || ELSEWHERE.test(code) || WITH_ZONE.test(code)) return false;
  return !NOW.test(code) || (DAYS.test(code) && !WORLD_TIME.test(code));
}

/**
 * Makes dates work without time zones and summer time. "Now" is what the clock on the wall shows.
 * This function is copied into the sandbox, so it must not use anything from outside itself.
 */
export function useCalendar() {
  const { Date, Intl, Proxy, Reflect, Number, Object } = globalThis;
  const { prototype } = Date;
  const parts = ['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'].map((part) => prototype[`get${part}`]);
  const realNow = Date.now;
  /** What the clock on the wall shows at a moment. */
  const onTheWall = (moment) => {
    const date = new Date(moment);
    return Date.UTC(...parts.map((get) => get.call(date)));
  };
  const now = () => onTheWall(realNow());
  const parse = (text) => {
    // These name a zone, or are read as they should be.
    if (/^[+-]?\d{4,6}(-\d\d){0,2}$|\dZ$|\b(GMT|UTC?|[ECMP][SD]T)\b|:\d\d(\.\d+)?\s*[+-]\d\d:?\d\d$/.test(text)) return Date.parse(text);
    const time = Date.parse(text + (/\dT\d/.test(text) ? 'Z' : ' UTC'));
    return Number.isNaN(time) ? onTheWall(Date.parse(text)) : time;
  };

  const Calendar = new Proxy(Date, {
    construct(target, values, self) {
      const [first] = values;
      let time = first;
      if (!values.length) time = now();
      else if (values.length > 1) time = Date.UTC(...values);
      else if (typeof first === 'string') time = parse(first);
      return Reflect.construct(target, [time], self === Calendar ? target : self);
    },
    apply: () => new Date(now()).toString(),
    get: (target, key) => (key === 'now' ? now : key === 'parse' ? parse : target[key]),
  });

  for (const name of Object.getOwnPropertyNames(prototype)) {
    const same = /^[gs]et(?!UTC|Time)/.test(name) && prototype[`${name.slice(0, 3)}UTC${name.slice(3)}`];
    if (same) prototype[name] = same;
  }
  prototype.getTimezoneOffset = () => 0;
  /** “Sun, 20 Jul 1969 10:30:00 GMT” in the order that the other methods use, and without the zone. */
  const inWords = (date, order) => {
    const words = date.toUTCString().replace(',', '').split(' ');
    return words.length < 6 ? 'Invalid Date' : order.map((index) => words[index]).join(' ');
  };
  prototype.toString = function () { return inWords(this, [0, 2, 1, 3, 4]); };
  prototype.toDateString = function () { return inWords(this, [0, 2, 1, 3]); };
  prototype.toTimeString = function () { return inWords(this, [4]); };

  const withZone = (options) => ({ ...options, timeZone: options?.timeZone ?? 'UTC' });
  for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
    const format = prototype[name];
    prototype[name] = function (places, options) { return format.call(this, places, withZone(options)); };
  }
  const Format = new Proxy(Intl.DateTimeFormat, {
    construct: (target, [places, options], self) => Reflect.construct(target, [places, withZone(options)], self === Format ? target : self),
    apply: (target, self, [places, options]) => target(places, withZone(options)),
  });
  Intl.DateTimeFormat = Format;
  globalThis.Date = prototype.constructor = Calendar;
}

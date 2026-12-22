import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import vm from 'node:vm';
import { countsDays, useCalendar } from '../app/js/calendar.js';

const HERE = process.env.TZ;
afterEach(() => {
  if (HERE === undefined) delete process.env.TZ;
  else process.env.TZ = HERE;
});
// The last three change the clocks at midnight, are 14 hours ahead, and are half an hour off.
const ZONES = ['UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/Berlin', 'Asia/Tokyo', 'America/Santiago', 'Pacific/Kiritimati', 'Asia/Kolkata'];

/** Runs code as the sandbox does, for somebody in `zone`. `now` is the real time. */
function run(code, zone, now = '2026-12-23T01:30:00Z') {
  process.env.TZ = zone;
  const calendar = countsDays(code) ? `(${useCalendar})();` : '';
  return vm.runInNewContext(`{ const moment = ${Date.parse(now)}; const Real = Date; Date.now = () => moment;
    globalThis.Date = new Proxy(Real, { construct: (target, values, self) => Reflect.construct(target, values.length ? values : [moment], self) }); }
    ${calendar} ${code}`);
}

test('days come out the same everywhere, however the code asks for them', () => {
  const cases = {
    'new Date("1969-07-20").getDay()': 0,
    'new Date("1969-07-20").toLocaleDateString("en-US", { weekday: "long" })': 'Sunday',
    'new Date("July 20, 1969").toLocaleString("en-US", { weekday: "long" })': 'Sunday',
    'new Date(1969, 6, 20).toDateString()': 'Sun Jul 20 1969',
    'String(new Date("07/20/1969"))': 'Sun Jul 20 1969 00:00:00',
    'new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(new Date("1969-07-20"))': 'Sun',
    'Intl.DateTimeFormat("en-US", { month: "long" }).format(new Date(2024, 2, 1))': 'March',
    'new Date("1969-07-20").getUTCDay()': 0,
    'new Date(1969, 6, 20).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })': 'Sunday',
    'new Date(Date.UTC(1969, 6, 20)).getDay()': 0,
    '(new Date(2024, 6, 1) - new Date(2024, 0, 1)) / 864e5': 182,
    '(new Date("2024-11-02") - new Date("March 14, 2023")) / 864e5': 599,
    '(Date.parse("2024-07-01") - new Date(2024, 0, 1).getTime()) / 864e5': 182,
    '(new Date(2019, 8, 9) - new Date("Sep 8, 2019")) / 864e5': 1,
    'const d = new Date("2024-03-14"); d.setDate(d.getDate() + 100); d.toISOString().split("T")[0]': '2024-06-22',
    'const d = new Date(2024, 0, 31); d.setMonth(d.getMonth() + 1); d.toISOString().slice(0, 10)': '2024-03-02',
    'const d = new Date(2024, 0, 15, 22, 30); d.setMinutes(d.getMinutes() + 465); d.toLocaleString("en-GB")': '16/01/2024, 06:15:00',
    'new Date(new Date("2024-03-10T22:30").getTime() + 7.75 * 36e5).toTimeString()': '06:15:00',
    'new Date("2024-03-31T02:30:00").getHours()': 2,
    'new Date(0).getFullYear()': 1970,
    'new Date("nonsense").toDateString()': 'Invalid Date',
    'Number.isNaN(new Date("nonsense").getTime())': true,
    'class Day extends Date { next() { return new Day(this.getTime() + 864e5); } } const d = new Day("2024-02-28").next(); d instanceof Day && d instanceof Date && d.getDate()': 29,
    'const a = new Date("2024-03-14"); const b = new Date(a); b.setDate(1); a.getDate() + " " + b.getDate()': '14 1',
    // These name a zone.
    'new Date("2024-07-20T15:00:00Z").toLocaleTimeString("en-GB", { timeZone: "Asia/Tokyo" })': '00:00:00',
    'new Date("2024-07-20T15:00:00+02:00").toISOString()': '2024-07-20T13:00:00.000Z',
    'new Date("1969-07-20T00:00:00Z").getDay()': 0,
    'new Date(new Date("2024-03-14T10:00").toISOString()).getHours()': 10,
    'new Date("Sat Jul 20 2024 15:00:00 GMT+0200").getUTCHours()': 13,
    'new Date("July 20, 2024 15:00 EST").toISOString()': '2024-07-20T20:00:00.000Z',
  };
  for (const zone of ZONES) for (const [code, result] of Object.entries(cases)) assert.equal(run(code, zone), result, `${zone}: ${code}`);
});

test('today is the day on the calendar of the person who asks', () => {
  const evening = { UTC: 23, 'America/New_York': 22, 'Asia/Tokyo': 23, 'Pacific/Kiritimati': 23, 'Europe/Berlin': 23 }; // 22 December, 20:30 in New York.
  for (const [zone, day] of Object.entries(evening)) {
    const ask = (code) => run(code, zone);
    assert.equal(ask('new Date().getDate()'), day, zone);
    assert.equal(ask('new Date().toISOString().split("T")[0]'), `2026-12-${day}`);
    assert.equal(ask('const d = new Date(); d.setDate(d.getDate() + 45); d.toISOString().slice(0, 10)'), `2027-02-0${day - 17}`);
    assert.equal(ask('new Date(Date.now() + 45 * 864e5).toDateString()'), new Date(Date.UTC(2027, 1, day - 17)).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+).*/, '$1 $3 $2 $4'));
    for (const christmas of ['new Date("2026-12-25")', 'new Date(2026, 11, 25)', 'new Date(new Date().getFullYear(), 11, 25)']) {
      assert.equal(ask(`Math.ceil((${christmas} - new Date()) / 864e5)`), 25 - day, `${zone}: ${christmas}`);
    }
  }
  assert.equal(run('new Date().getFullYear() - new Date("1990-05-12").getFullYear()', 'America/New_York', '2027-01-01T03:00:00Z'), 36);
});

test('the time right now, here or elsewhere, is the real one', () => {
  for (const zone of ZONES) {
    assert.equal(run('Date.now()', zone), Date.parse('2026-12-23T01:30:00Z'));
    assert.equal(run('Math.floor(new Date().getTime() / 1000)', zone), Date.parse('2026-12-23T01:30:00Z') / 1000);
    assert.equal(run('new Date().toISOString()', zone), '2026-12-23T01:30:00.000Z');
    assert.equal(run('new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Tokyo" })', zone), '10:30:00');
    assert.equal(run('new Date().getUTCHours()', zone), 1);
    assert.equal(run('(new Date("2026-12-23T03:00:00Z") - new Date()) / 36e5', zone), 1.5);
  }
  assert.equal(run('new Date().toLocaleTimeString("en-GB")', 'America/New_York'), '20:30:00');
  assert.equal(run('new Date().getHours()', 'America/New_York'), 20);
  assert.equal(run('new Date().getTimezoneOffset()', 'America/New_York'), 300);
  assert.equal(run('new Date(2024, 6, 1).getTimezoneOffset()', 'America/New_York'), 240);
  assert.equal(run('Intl.DateTimeFormat().resolvedOptions().timeZone', 'Europe/Berlin'), 'Europe/Berlin');
  assert.equal(run('new Date("2024-07-20T15:00").toLocaleTimeString("en-GB", { timeZone: "Asia/Tokyo" })', 'America/New_York'), '04:00:00', '3 pm here is 4 am there');
  assert.equal(run('new Date("2024-07-20T15:00:00Z").getHours()', 'America/New_York'), 11);
  assert.equal(run('new Date("July 20, 2024 15:00 UTC").toLocaleTimeString("en-GB")', 'Europe/Berlin'), '17:00:00');
});

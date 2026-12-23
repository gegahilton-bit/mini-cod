import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as acorn from '../app/vendor/acorn.js';
import { calculates, canCompare, concludes, confirms, contradicts, differs, fitsQuestion, hasInput, hasOneResult, isInWords, makesChoice, opposes, resultLine, statesResult } from '../app/js/compare.js';
import { parseCode } from '../app/js/runner.js';

const COST = 'How much is it?';
const TIME = 'How long does it take?';
const TRAIN = 'My train leaves at 13:20 and takes 1 hour 40 minutes. When do I arrive?';
const FILM = 'A film starts at 19:40 and lasts 137 minutes. When does it end?';
const PIZZAS = 'Which pizza is cheaper, 30 cm for £9 or 40 cm for £14?';
const SORT = 'Sort these numbers: 42, 7, 19, 3, 88, 21, 56';
const PRIMES = 'List all prime numbers below 20.';
const IS_PRIME = 'Is 91 a prime number?';
const PARTS = 'What is more, 2/3 or 3/4?';
const FLIGHT = 'A flight leaves at 22:30 and takes 7 hours 45 minutes. When does it land?';

test('an answer that says something else than the code is found', () => {
  for (const [output, text, question = COST] of [
    ['32.256', 'That is £28.80 each.'],
    ['859', 'The number is 3543.'],
    ['442450701', 'The answer is 442,252,701.'],
    ['95.2', 'About 100.'],
    ['[120,345]', 'They are 121 and 346.'],
    ['0.125', 'The chance is 1/6.'],
    ['2.6666666666666665', 'You need 2 1/3 cups.'],
    ['1234567', 'You pay ₹12,43,567.'],
    ['217', '17,5 % von 1240 sind **210,8**.', 'Wie viel sind 17,5 % von 1240?'],
    ['3199.97', 'There will be £3,217.34 after 6 years.', 'I put £2,500 in an account paying 4.2% a year. How much is there after 6 years?'],
    ['2005200', 'There are 1,999,200 seconds in 3 weeks, 2 days, and 5 hours.', 'How many seconds are there in 3 weeks, 2 days and 5 hours?'],
    ['3076.8037383177572', '987654/321 = 3,077.778', 'What is 987654 divided by 321, to 3 decimal places?'],
    ['102', 'Le 30 avril est le 1er jour, donc cela fait 59 jours.', 'Combien de jours y a-t-il entre le 3 avril et le 14 juillet ?'], // The 1 is not 102 rounded.
    // Lengths of time.
    ['5400', 'It takes about 5 hours.'],
    ['135', 'It takes 2 hours and 5 minutes.', TIME],
    ['8100', 'It takes 2 h 25 min.', TIME],
    ['0.75', 'That is 40 minutes.', TIME],
    // Times of day.
    ['6:15', 'It lands at **05:15** the next day.', FLIGHT],
    ['06:15', 'It lands at 5:15 AM.', FLIGHT],
    ['15:00', 'You arrive at 4 pm.', TRAIN],
    // Days of the week.
    ['Sunday', 'It was a **Wednesday**.'],
    ['0\n(In getDay(), 0 is Sunday.)', '20 July 1969 was a Wednesday.', 'What day was 20 July 1969?'],
    ['Sun Jul 20 1969', 'No, it was a Saturday, not a Monday.', 'Was 20 July 1969 a Monday?'],
  ]) assert.equal(contradicts([output], text, question), true, `${output} | ${text}`);
});

test('an answer that writes the result of the code in another way is not accused', () => {
  for (const [output, text, question = COST] of [
    ['32.256000000000004', 'That is £32.26 each.'],
    ['32.256', 'Rund 32,26 € pro Person.'],
    ['32.3', 'That is 32.26.'],
    ['1234567', 'It comes to 1,234,567.'],
    ['1234567', 'About 1.2 million.'],
    ['1234567.891', 'Genau 1 234 567,89.'],
    ['1234.5', '1.234,50 €'],
    ['1234567.5', 'You pay ₹12,34,567.50 in total.'],
    ['12345678', '₹1,23,45,678'],
    ['123987', 'The result is $123{,}987$.'],
    ['123987.5', 'The result is \\(123\\,987.5\\).'],
    ['6.02e+23', '$6.02 \\times 10^{23}$'],
    ['99.96', 'Roughly 100.0 km'],
    ['99.96', '100'],
    ['5002', 'About 5,000.'],
    ['442450701', '48213 × 9177 = 442,450,701'],
    ['Total: 45\nSteps: 12', 'The total is 45.'],
    ['120 345', 'They are 120 and 345.'],
    ['[120,345]', 'They are 120 and 345.'],
    ['7919 is prime', 'Yes, it is.'],
    ['12', 'That makes twelve.'],
    ['3486784401 2147483648', '3^20 is larger than 2^31.', 'Which is larger, 3^20 or 2^31?'],
    ['3486784401', '1. Both were worked out.\n2. The first one is larger.'],
    ['true', 'Here it is:\n```js\nconst sizes = [120, 345];\n```\nIt works.', 'Write a list of sizes'],
    ['442450701', 'The result:\n```\n442450701\n```\nThat has 9 digits, or about 28 bits.'],
    // Shares and fractions.
    ['0.175', 'That is 17.5%.'],
    ['1.25', 'That is 25% more.', 'How much more is 50 than 40?'],
    ['0.88', 'It fell by 12%.', 'How much did it fall?'],
    ['0.16666666666666666', 'The chance is 1/6.'],
    ['0.1667', 'The chance is $\\frac{1}{6}$.'],
    ['6', 'There are six of them, or 2 for each of the 3.'],
    ['2.6666666666666665', 'You need 2 2/3 cups.'],
    ['2.6666666666666665', 'You need $2\\,\\tfrac{2}{3}$ cups.'],
    ['7.25', 'You need 7¼ cups.'],
    ['0.375', 'You need ⅜ of a cup.'],
    // What has no exact number, or is put together from two units.
    ['12.566370614359172', 'The area is 4π.', 'What is the area of a circle with a radius of 2?'],
    ['8.48528137423857', 'It is $6\\sqrt{2}$.', 'How long is the diagonal of a square with a side of 5?'],
    ['71', 'That is 5 feet 11 inches.', 'How tall is he?'],
    ['71', 'He is 5′11″.', 'How tall is he?'],
    // Lengths of time.
    ['135', 'It takes 2 hours and 15 minutes.', TIME],
    ['2.25', 'It takes 2 hours and 15 minutes.', TIME],
    ['4.666666666666667', 'You need 4 hours and 40 minutes.', TIME],
    ['86.4', 'It takes 1 minute and 26.4 seconds.', TIME],
    ['0.75', 'That is 45 minutes.', TIME],
    ['7200', 'That is 2 hours.', TIME],
    ['150', 'That is 2 and a half hours.', TIME],
    ['135', 'It takes 2h15.', TIME],
    ['18', 'That is 1 year and 6 months.', TIME],
    ['599', 'That is 1 year, 7 months and 19 days.', TIME],
    ['2005200', 'There are 2,005,200 seconds in 3 weeks, 2 days and 5 hours.', 'How many seconds are there in 3 weeks, 2 days and 5 hours?'],
    ['2005200', 'There are about 2 million.', 'How many seconds are there in 3 weeks, 2 days and 5 hours?'],
    ['1020000', 'It has 1 million people.', 'How many people live there?'],
    ['1020', 'That is about 1 km.', 'How far is it?'],
    ['4980', 'Das sind ca. 5 Kilo.', 'Wie schwer ist es?'],
    ['0.125', 'It is 0.125.', 'What is 1/8 as a decimal?'],
    ['8100', 'Es dauert 2 Stunden und 15 Minuten.', 'Wie lange dauert es?'],
    ['135', 'Cela prend 2 heures et 15 minutes.', 'Combien de temps ?'],
    ['135', 'Se tarda 2 horas y 15 minutos.', '¿Cuánto se tarda?'],
    // Times of day.
    ['15:00', 'You arrive at 3 pm.', TRAIN],
    ['15:00', 'You arrive at **3:00 PM**.', TRAIN],
    ['15:00', 'You arrive at 3 o’clock in the afternoon.', TRAIN],
    ['15:00', 'You arrive at 3 in the afternoon.', TRAIN],
    ['15:00', 'Vous arrivez à 15 h 00.', TRAIN],
    ['12:30 AM', 'It is over at 00:30.', 'When is it over?'],
    ['Arrival: 15:00, 100 minutes', 'Leave at 13:20 to arrive at 3 p.m.', 'When do I arrive?'],
    // Dates and days of the week.
    ['2024-12-25T00:00:00.000Z', 'Christmas is on 25 December.', 'When is Christmas?'],
    ['Sunday', 'It was a Sunday, 14 days before the 3rd.'],
    ['Sunday', 'Es war ein Sonntag.'],
    ['Friday', 'If today is Wednesday, it is Friday in 100 days.', 'Today is Wednesday. What day is it in 100 days?'],
    ['Friday', 'Yes, that is a Friday, and the day before is a Thursday.', 'Is 5 June 2026 a Friday?'],
    ['Friday', 'Yes. It comes after Thursday.', 'Is 5 June 2026 a Friday, the day after Thursday?'],
    ['Sat Jun 22 2024', 'It is 22 June 2024. The office is open from Monday to Friday.'],
    ['Monday\nFriday', 'The third one is a Wednesday.'],
  ]) assert.equal(contradicts([output], text, question), false, `${output} | ${text}`);
  assert.equal(contradicts([], 'It is 4711.', 'What is it?'), false, 'nothing was run');
  assert.equal(contradicts(['17', '4711'], 'It is 17.', 'What is it?'), false, 'one of several runs');
});

test('an answer that ends with the result of the code is confirmed, however it is written', () => {
  const DATE = 'When is it?';
  for (const [output, text, question = COST] of [
    ['397.8', 'So, 17% of £2,340 is £397.80.', 'What is 17% of £2,340?'],
    ['10.65', 'Total cost = £7.05 + £3.60 = £10.65'],
    ['7.05 3.6 10.65', '- £7.05\n- £3.60\n\n**£10.65**'],
    ['12345678.9', '**12,345,678.90**'],
    ['11.142857142857142', 'That is 11.14 miles per litre.'],
    ['11.142857142857142', 'That is about 11.1.'],
    ['1234567', 'about 1.2 million people'],
    ['13646', 'Du bist 13.646 Tage alt.'],
    ['1.7083333333333335', 'Rounded, that is 1.708.'],
    ['17.17', 'You need 18 days.'],
    ['1015', '3F7 is 1015 in decimal.', 'What is the hexadecimal number 3F7 in decimal?'],
    ['26.8', 'The average is 26.8.', 'What is the average of 14, 27, 33, 8 and 52?'],
    ['Prime factors: 7, 11, 13', '1001 = 7 × 11 × 13, so they are **7**, **11** and **13**.', 'What are the prime factors of 1001?'],
    ['-7', '5 - 12 = -7', 'What is 5 - 12?'],
    ['-5', 'The result is **−5**.', 'What is 5 - 10?'],
    ['-12.5', 'Your account is at -£12.50.'],
    ['8', '- 8 apples', 'I have 5 apples and get 3 more. How many do I have?'],
    ['-0.5', 'That makes -1/2.'],
    ['4.5', 'You need 5 boxes.'],
    // A choice between what is in the question.
    ['the 40 cm pizza', 'The 40 cm pizza is cheaper.', PIZZAS],
    ['0.0127\n0.0111\nThe one of 40 cm', '- 30 cm: £0.0127\n- 40 cm: £0.0111\n\nThe **40 cm** pizza is cheaper.', PIZZAS],
    // Lists.
    ['[3, 7, 19, 21, 42, 56, 88]', 'Sorted: 3, 7, 19, 21, 42, 56, 88', SORT],
    ['Before: [42, 7, 19, 3, 88, 21, 56]\n3 7 19 21 42 56 88', '42, 7, 19, 3, 88, 21 and 56 in order are **3, 7, 19, 21, 42, 56 and 88**.', SORT],
    ['2\n3\n5\n7\n11\n13\n17\n19', 'There are 8 of them: 2, 3, 5, 7, 11, 13, 17, and 19.', PRIMES],
    ['[2, 3, 5, 7, 11, 13, 17, 19]', '- 2\n- 3\n- 5\n- 7\n- 11\n- 13\n- 17\n- 19', PRIMES],
    ['[-5, -1, 3, 7]', 'Sorted, they are −5, −1, 3 and 7.', 'Sort 3, -1, 7 and -5.'],
    ['[2, 4, 6, 8]\n20', 'The even ones are 2, 4, 6 and 8, so the sum is 20.', 'What is the sum of the even numbers below 10?'],
    ['3', 'It is there 3 times, as letters 3, 8 and 9.', "How many r's are in strawberry?"],
    // Shares and fractions.
    ['0.3930817610062893', 'about 39.3% of your income'],
    ['39.30817610062893', '**39.3%**'],
    ['0.15', '15%'],
    ['15', 'By 15 per cent.'],
    ['2.6666666666666665', '2⅔ cups'],
    ['2.6666666666666665', '$2\\frac{2}{3}$'],
    ['0.125', 'one part, or 1/8'],
    // Lengths of time.
    ['135', 'It takes 2 hours and 15 minutes.', TIME],
    ['2.25', 'It takes 2 hours and 15 minutes.', TIME],
    ['2 hours 15 minutes', '**2 h 15 min**', TIME],
    ['8 hours 35 minutes', 'That is 515 minutes.', TIME],
    ['30900000', 'That is 8 hours and 35 minutes.', TIME],
    ['30', '2 and a half years, so 30 months', TIME],
    ['2005200', '**3 weeks**, **2 days** and **5 hours** are **2,005,200 seconds**.', 'How many seconds are 3 weeks, 2 days and 5 hours?'],
    // The question already says it in another way.
    ['135', 'That is **135 minutes**.', 'How many minutes are 2 hours and 15 minutes?'],
    ['135', '2 × 60 = 120 minutes, and 120 + 15 = 135 minutes.', 'How many minutes are 2 hours and 15 minutes?'],
    ['0.125', '1/8 = 0.125', 'What is 1/8 as a decimal?'],
    ['12.5', '0.125 is 12.5%.', 'What is 0.125 as a percentage?'],
    // Times of day.
    ['21:57', 'The film ends at 21:57.', DATE],
    ['Tue Dec 22 2026 21:57:00', 'It ends at 9:57 pm.', DATE],
    ['6:15', 'It lands at **6:15 a.m.** the next day.', FLIGHT],
    ['15:00', 'At 3 pm.', TRAIN],
    // Days and dates.
    ['Friday', 'It will be a **Friday**.', DATE],
    ['Fri Jul 04 2031', 'A Friday.', DATE],
    ['Friday', 'Es ist ein Freitag.', DATE],
    ['Friday', 'C’est un **vendredi**.', DATE],
    ['5\n(In getDay(), 5 is Friday.)', 'It is a Friday.', DATE],
    ['2025-02-13T00:00:00.000Z (Thu Feb 13 2025)', 'That is 13 February 2025.', DATE],
    ['2025-02-13', '**February 13, 2025**', DATE],
    ['2/13/2025', 'Thursday, 13 February 2025', DATE],
    ['13/02/2025', 'the 13th of February', DATE],
    ['2025-02-13', 'Am 13.02.2025.', DATE],
    ['2025-02-13', 'le 13 février 2025', DATE],
    ['Thu Feb 13 2025', 'el 13 de febrero de 2025', DATE],
    ['13-02-2025', 'That is 13 February 2025.', DATE],
    ['27', 'The last Friday of March 2026 is **27 March 2026**.', 'What date is the last Friday of March 2026?'],
    ['Mondays: [2, 9, 16, 23, 30]', '- March 2, 2026\n- March 9, 2026\n- March 16, 2026\n- March 23, 2026\n- March 30, 2026', 'On which dates are the Mondays in March 2026?'],
    ['2026-03-02\n2026-03-09\n2026-03-16', 'They are on 2 March, 9 March and 16 March.', 'On which dates are the first three Mondays in March 2026?'],
  ]) {
    assert.equal(confirms(output, text, question), true, `${output} | ${text}`);
    assert.equal(contradicts([output], text, question), false, `${output} | ${text}`);
  }
});

test('an answer is not confirmed when its result is another one, or when it has none', () => {
  for (const [output, text, question = COST] of [
    ['397.8', 'So, 17% of £2,340 is £400.00.', 'What is 17% of £2,340?'],
    ['397.8', '**£400**', 'What is 17% of £2,340?'],
    ['397.8', '£39.78'],
    ['50.3', '502.7 cm³'],
    ['66.66666666666667', '6,667 steps'],
    ['11.142857142857142', 'That is 11.4 miles.'],
    ['11.142857142857142', 'That is 11.15 miles.'],
    ['1.37', '1. Add them up.\n2. Divide them.\n\nThat is 1.87.'],
    ['3.1 1.3', '1. Divide the first one: 3.1.\n2. Divide the second one: 2.6.'],
    ['1000', 'It is **100**.'],
    ['10.65', 'Total cost = £6.95 + £3.60 = £10.55'],
    ['7.05 3.6 10.65', '- £7.05\n- £3.60\n\n**£10.55**'],
    ['21', 'So, the answer is 87 days.', TIME],
    ['135', 'It takes 2 hours and 25 minutes.', TIME],
    ['21:57', 'It ends at 21:37.', TIME],
    ['Friday', 'It is a Thursday.'],
    ['0\n(In getDay(), 0 is Sunday.)', 'getDay() returns `0` (Sunday), so it is a **Wednesday**.'],
    ['2025-02-13', 'That is 14 February 2025.'],
    ['2025-02-13', 'That is 13 March 2025.'],
    ['2025-02-13', '13 February 2026'],
    ['Thu Feb 13 2025', 'Friday, 13 February 2025'],
    ['27', 'It is **28 March 2026**.', 'What date is the last Friday of March 2026?'],
    ['27', 'It is **27 April 2026**.', 'What date is the last Friday of March 2026?'],
    ['[2, 9, 16]', '- March 2, 2026\n- March 10, 2026\n- March 16, 2026', 'On which dates are the first three Mondays in March 2026?'],
    // A choice between what is in the question.
    ['the 30 cm pizza', 'The 40 cm pizza is cheaper.', PIZZAS],
    ['0.0127\n0.0111', '- 30 cm: £0.0127\n- 40 cm: £0.0111\n\nThe 30 cm pizza is cheaper.', PIZZAS],
    ['30 cm: £0.01\n40 cm: £0.01', '- 30 cm: £0.0127\n- 40 cm: £0.0111\n\nThe 40 cm pizza is cheaper.', PIZZAS],
    ['0.0111', 'The **40 cm** pizza is cheaper, at £0.0111.', PIZZAS],
    ['30 cm is cheaper than 40 cm', 'The 40 cm pizza is cheaper than the 30 cm one.', PIZZAS],
    ['40 cm is not cheaper', 'The 40 cm pizza is cheaper.', PIZZAS],
    ['30 cm: £0.0127\n40 cm: £0.0111\n40 cm is cheaper', '**40 cm for £14** (£0.0345 per cm²)', PIZZAS],
    ['2/3 is more than 3/4', '3/4 is more than 2/3.', PARTS],
    ['40 cm', 'The 40 cm pizza is more expensive.', PIZZAS],
    ['30 cm is more expensive', 'The 30 cm pizza is cheaper.', PIZZAS],
    ['40 cm', 'Compared to the 40 cm pizza, the 30 cm one is cheaper.', PIZZAS],
    ['40 cm', 'The 40 cm pizza costs £14. So the smaller one is cheaper.', PIZZAS],
    ['40 cm', '- **30 cm pizza**: £9\n- **40 cm pizza**: £14\n\nThe first one is cheaper.', PIZZAS],
    ['0.0127\n0.0111', 'The 30 cm pizza is cheaper, at £0.0111 per cm².', PIZZAS], // The right number does not make the choice right.
    ['0.0111', 'The 40 cm pizza is cheaper: **£0.0111** per cm².', PIZZAS],
    ['30 cm: 0.0127\n40 cm: 0.0111', 'The 30 cm pizza is cheaper, at £0.0111 per cm².', PIZZAS],
    ['0.2917\n0.28', 'Shop A is cheaper, at £0.28 for each egg.', 'Shop A sells 6 eggs for £1.75. Shop B sells 10 eggs for £2.80. Which shop is cheaper?'],
    ['40 cm', 'Die Pizza mit 40 cm ist teurer.', 'Welche Pizza ist günstiger, 30 cm für 9 € oder 40 cm für 14 €?'],
    ['0.0127\n0.0111', '- 30 cm: € 0,0127\n- 40 cm: € 0,0111\n\nDe pizza van 30 cm is goedkoper.', 'Wat is goedkoper: 30 cm voor € 9 of 40 cm voor € 14?'],
    // Nothing is proven by what only repeats the question.
    ['91 is not a prime number', 'Yes, 91 is a prime number.', IS_PRIME],
    ['91 is composite', '91 is a prime number.', IS_PRIME],
    ['91 is a prime number', '91 is a prime number.', IS_PRIME],
    // Lists in another order, or with other numbers in them.
    ['[3, 7, 19, 21, 42, 56, 88]', 'Sorted: 3, 7, 21, 19, 42, 56, 88', SORT],
    ['[3, 7, 19, 21, 42, 56, 88]', 'Sorted: 42, 7, 19, 3, 88, 21, 56', SORT],
    ['[3, 7, 19, 21, 42, 56, 88]', 'Sorted: 3, 7, 19, 21, 56, 88', SORT],
    ['[2, 3, 5, 7, 11, 13, 17, 19]', '2, 3, 5, 7, 9, 11, 13, 17, 19', PRIMES],
    ['[2, 3, 5, 7, 11, 13, 17, 19]', '2, 3, 5, 7, 11, 13 and 17', PRIMES],
    // A minus counts.
    ['-7', '5 - 12 = 7', 'What is 5 - 12?'],
    ['7', '12 - 5 = -7', 'What is 12 - 5?'],
    ['-5', '5 - 10 = 5', 'What is 5 - 10?'],
    ['-12.5', 'Your account is at £12.50.'],
    // Small numbers are far apart.
    ['2.1', 'You need 3 boxes.'],
    ['0.3', 'It is 0.34.'],
    ['1', 'It ends at 21:57.', FILM],
    ['1922-05-01T02:17:00.000Z (Mon May 01 1922)', 'The film ends at 21:57.', FILM],
    ['0.17', 'Multiply 2,340 by 0.17 to get 400.', 'What is 17% of £2,340?'],
    ['135', 'That is **125 minutes**.', 'How many minutes are 2 hours and 15 minutes?'],
    ['120', '10% of 120 is 12, so it is 108.', 'What is 120 less 10%?'],
    ['Weekly budget:\nTotal: £150\nExpenses: £90\nRemaining: £60', 'Remaining: £150 - (£20 + £40) = £150 - £60 = £90', 'Make a weekly budget for a student with £150.'],
    ['true', 'Yes, it is.'],
    ['7', 'I cannot say.'],
    ['', 'It is 5.'],
  ]) assert.equal(confirms(output, text, question), false, `${output} | ${text}`);
});

test('an answer that was written again must not end with what was wrong before', () => {
  const days = 'How many days are there from 14 March 2023 to 2 November 2024?';
  const wrong = 'There are **564 days** between the two dates.';
  const moon = 'What day of the week was 20 July 1969?';
  for (const [output, first, answer, question] of [
    ['599', wrong, 'There are **599 days** between the two dates.', days],
    ['599', wrong, 'From **14 March 2023** to **2 November 2024** it is **599 days**.\n\nThat is about 86 weeks.', days],
    ['599', wrong, 'First 365 days, then 234.\n\n365 + 234 = 599', days],
    ['599', 'There are 564 days.', 'It is not 564, as I said.\n\nThere are 599 days.', days],
    ['0\n(In getDay(), 0 is Sunday.)', 'It was a **Wednesday**.', 'It was a **Sunday**.', moon],
  ]) assert.equal(confirms(output, answer, question, first), true, `${output} | ${answer}`);
  for (const [output, first, answer, question] of [
    ['599', wrong, wrong, days],
    ['599', wrong, 'The code gives 599, so there are **564 days**.', days],
    ['599', wrong, 'The code gives 599.\n\nWith the last day that makes **612 days**.', days],
    ['599', wrong, 'The code gives 599.\n\nSo there are 564 days.', days],
    ['599', wrong, 'You are right, I am sorry.', days],
    ['599', wrong, '', days],
    ['2005200', 'It is **1,999,200 seconds**.', '2 days are 172,800 seconds. In all it is 1,999,200 seconds, or 2,005,200.', 'How many seconds are 3 weeks, 2 days and 5 hours?'],
    ['0\n(In getDay(), 0 is Sunday.)', 'It was a **Wednesday**.', 'The code returns `0` (Sunday), so it was a **Wednesday**.', moon],
    ['28 pens: 37.80', 'They cost £38.70.', '28 pens cost £39.70.', 'How much are 28 pens at £1.35?'],
  ]) assert.equal(confirms(output, answer, question, first), false, `${output} | ${answer}`);
});

test('a choice is confirmed when the code makes the same one', () => {
  for (const [output, text, question] of [
    ['40 cm', 'The 40 cm pizza is cheaper.', PIZZAS],
    ['40 cm is cheaper than 30 cm', 'The 40 cm pizza is cheaper.', PIZZAS],
    ['30 cm: £0.0127\n40 cm: £0.0111\n40 cm is cheaper', '- 30 cm: £0.0127\n- 40 cm: £0.0111\n\nThe **40 cm** pizza is cheaper than the 30 cm one.', PIZZAS],
    ['30 cm: £0.0127\n40 cm: £0.0111\n40 cm is cheaper', 'The 40 cm pizza for £14 is cheaper.', PIZZAS],
    ['30 cm: £0.0127\n40 cm: £0.0111\n40 cm is cheaper', '**40 cm for £14** (£0.0111 per cm²)', PIZZAS],
    ['Cheaper option: 40 cm for £14', '**The 40 cm pizza is cheaper** at £0.0111 per cm², compared to £0.0127.', PIZZAS],
    ['40 cm', '1. **Area of the 30 cm pizza:** 706.86 cm²\n2. **Area of the 40 cm pizza:** 1256.64 cm²\n\nThe 40 cm pizza is cheaper per cm².', PIZZAS],
    ['40 cm² per £: 89.8\n30 cm² per £: 78.5\n40 cm', '- 30 cm: £0.0127\n- 40 cm: £0.0111\n\nThe 40 cm pizza is cheaper.', PIZZAS], // In other units.
    ['10 eggs for £2.80', "I'll calculate the cost per egg for both options:\n\n**10 eggs for £2.80 is cheaper per egg** at £0.28 per egg, compared to 6 eggs for £1.75 at approximately £0.29 per egg.", 'Which is cheaper per egg: 6 eggs for £1.75 or 10 eggs for £2.80?'],
    ['40 cm', 'Die Pizza mit 40 cm ist günstiger.', 'Welche Pizza ist günstiger, 30 cm für 9 € oder 40 cm für 14 €?'],
    ['3/4', '3/4 is more than 2/3.', PARTS],
    ['4', 'In order, they are 1, 3, 4, 7 and 9.\n\nThe median is 4.', 'What is the median of 3, 9, 4, 1, 7?'],
    // Not a choice, although there is a word for one.
    ['97', 'The largest prime number between 50 and 100 is 97.', 'Which is the largest prime number between 50 and 100?'],
    ['22', 'From 1 to 100 there are 22.', 'How many numbers from 1 to 100 are divisible by 7 or by 11?'],
    ['14', 'The VAT is £14, and without it, the lamp costs £70.', 'A shop sells a lamp for £84, which includes 20% VAT. How much is the VAT?'],
    ['Friday', '**4 July 2031** will be a Friday.', 'Which day of the week will 4 July 2031 be?'], // This is no choice.
    ['Friday', 'Der **4. Juli 2031** ist ein Freitag.', 'Welcher Wochentag ist der 4. Juli 2031?'],
  ]) assert.equal(confirms(output, text, question), true, `${output} | ${text}`);
});

test('an output is held against an answer only if the two are about the same thing', () => {
  for (const [output, text, question = COST] of [
    ['42', 'It is 45.'], ['5', 'There are three.', "How many r's are in strawberry?"], ['Friday', 'It is a **Monday**.'], ['7 x 13', 'Yes, because 91 = 7 × 14.', IS_PRIME],
    ['30 cm', 'The 40 cm pizza is cheaper.', PIZZAS], ['[3, 7, 19, 21, 42, 56, 88]', '3, 7, 19, 21, 42, 56, 88', SORT],
  ]) assert.equal(canCompare(output, text, question), true, `${output} | ${text}`);
  for (const [output, text, question = COST] of [
    ['true', 'It is 45.'], ['true', 'Yes, 91 is a prime number. Only 1 divides it.', IS_PRIME], ['91 is not a prime number', 'Yes, 91 is a prime number. Only 1 divides it.', IS_PRIME], ['2', 'Yes, 91 is a prime number.', IS_PRIME],
    ['MCMXCIV', '1994 is **MCMXCIV**.\n\nM = 1000, CM = 900, XC = 90 and IV = 4.', 'What is 1994 in Roman numerals?'], ['0.0127\n0.0111', 'They cost £0.0127 and £0.0111 per cm².\n\nThe 40 cm pizza is cheaper.', PIZZAS],
    ['40 cm', 'The 30 cm pizza is more expensive than the 40 cm one.', PIZZAS], ['40 cm', 'The 40 cm pizza is cheaper, not the 30 cm one.', PIZZAS], ['40 cm', 'The 40 cm pizza is cheaper at £0.0111 per cm².', PIZZAS],
  ]) assert.equal(canCompare(output, text, question), false, `${output} | ${text}`);
});

test('a clear choice is told apart from an unclear one, and from a question that has none', () => {
  for (const [text, question, choice] of [
    ['The 40 cm pizza is cheaper.', PIZZAS, true], ['**40 cm for £14**', PIZZAS, true], ['Both cost about the same.', PIZZAS, false], ['The 40 cm pizza is a better deal.', PIZZAS, false],
    ['It is 97.', 'Which is the largest prime number between 50 and 100?', null], ['It was a Friday.', 'Which day was 20 July 1969?', null], ['There are 22.', 'How many numbers from 1 to 100 are divisible by 7 or by 11?', null],
  ]) assert.equal(makesChoice(text, question), choice, `${text} | ${question}`);
});

test('what JavaScript would have printed without a correction is not taken for a result', () => {
  const TILES = 'How many tiles of 30 × 30 cm do I need for a floor of 4.2 m by 3.6 m?';
  const output = '168\n(Without a correction, JavaScript gives 169 instead of 168 here, because of the tiny rounding errors that computers make.)';
  assert.deepEqual([contradicts, differs].map((find) => find([output], 'You need 169 tiles.', TILES)), [true, true]);
  assert.deepEqual([contradicts, differs].map((find) => find([output], 'You need 168 tiles.', TILES)), [false, false]);
  assert.deepEqual([confirms, canCompare].map((is) => is(output, 'You need 169 tiles.', TILES)), [false, true]);
  assert.deepEqual([confirms, canCompare].map((is) => is(output, 'You need 168 tiles.', TILES)), [true, true]);
  const note = (text) => `${text}\n(Without a correction, JavaScript gives 39 instead of 40 here, because of the tiny rounding errors that computers make.)`;
  assert.equal(differs([note('30 cm')], 'The 40 cm pizza is cheaper.', PIZZAS), true);
  assert.equal(opposes([note('true')], 'No, it is not.'), true);
});

test('the result of an answer can be told in one line', () => {
  for (const [text, line] of [
    ['First, 28 × 1.35 is worked out.\n\n**It is £37.80.**', 'It is £37.80.'], ['1. **Total:** £37.80\n\nLet me know if you need more!', 'Total: £37.80'], ['$$\n\\boxed{37.80}\n$$', '37.80'], ['There are two.', 'There are two.'],
    ['```js\n28 * 1.35\n```\nThat makes $37.80$ pounds.\n\n---', 'That makes 37.80 pounds.'], [`${'So '.repeat(100)}it is 37.80.`, `…${'So '.repeat(100).slice(-148)}it is 37.80.`], ['', ''],
  ]) assert.equal(resultLine(text, COST), line, text);
});

test('answers that come down to yes, no or a name are noticed, and code that says the opposite', () => {
  for (const text of ['Yes, it is.', '**No**, 91 = 7 × 13.', '✅ Yes!', 'Ja, das ist so.', 'Nein.', 'Oui, bien sûr.', 'Sí, lo es.', 'Não.', 'I worked it out.\n\nNo, it is not.']) assert.equal(isInWords(text, COST), true, text);
  for (const text of ['Si, 91 è primo.', 'Sim. É isso.', '**Si**']) assert.equal(isInWords(text, COST), true, text);
  for (const text of ['Si un stylo coûte 1,35 €, 28 coûtent 37,80 €.', 'No problem! It is £37.80.', 'It is 45.', 'Nobody knows.', 'Yesterday was a Friday.', 'Sicher ist das 45.', 'There is no result.', '']) assert.equal(isInWords(text, COST), false, text);
  for (const question of [
    IS_PRIME, 'Are 5 hours enough for 480 km?', 'I have £40. Is that enough for 28 pens at £1.35?', 'If I have £1,000, can I buy 28 of them at £35.50?', 'Was 9 November 1989 a Thursday?', 'Do I have enough paint for 32 m²?', 'do we have enough paint for 32 m2', 'Do two dice show 7 more often than 8?',
    'Können sie das mit 40 € bezahlen?', 'Kann ich 28 Stifte kaufen?', 'Can I get 28 pens for £40?', 'Kan ik 28 pennen kopen?', 'Did anyone score more than 40?',
    'Ann earns 5% of £64,000 and Ben 7% of £48,000. Who earns more?', 'Ann earns 5% of £64,000 and Ben 7% of £48,000. Which of them earns more?', 'Reichen 40 € für 28 Stifte zu 1,35 €?', 'Est-ce que 40 € suffisent pour 28 stylos ?', '¿Es 91 un número primo?', 'Is 40 euro genoeg voor 28 pennen?',
  ]) assert.equal(isInWords('That needs 4.8.', question), true, question);
  for (const question of [
    'Können Sie mir sagen, was 28 Stifte kosten?', 'Kann mir jemand sagen, was 28 Stifte kosten?', 'Kan u me zeggen wat 28 pennen kosten?', 'Could someone please work out 28 times 1.35?', 'Can I have the sum of 3 and 4?',
    COST, FILM, PRIMES, PIZZAS, 'What is 15% more than £80?', 'Can you tell me what 15% of £80 is?', 'Do 28 times 1.35 in your head', 'Do the maths: what is 28 times 2?', 'Was kosten 28 Stifte zu 1,35 €?', 'What was the price before 20% was taken off?', 'How much more is 10 × 1.35 than 9 × 1.40?', 'Quel est le prix de 28 stylos à 1,35 € ?', 'Someone who pays £5 a day pays how much in 28 days?',
  ]) assert.equal(isInWords('That is 4.8.', question), false, question);
  for (const [output, text] of [['false', 'Yes, 91 is a prime number.'], ['true', 'No, it is not.'], ['No', '**Yes**, it is.'], ['true', 'Let me see.\n\nNo.']]) assert.equal(opposes([output], text), true, `${output} | ${text}`);
  for (const [output, text] of [
    ['true', 'Yes, 97 is a prime number.'], ['false', 'No.'], ['true', '97 is a prime number.'], ['4.8', 'No, you need 4.8 hours.'], ['No remainder: 0', 'Yes, it can be divided by 7.'], ['', 'Yes.'],
  ]) assert.equal(opposes([output], text), false, `${output} | ${text}`);
  assert.equal(opposes([], 'Yes.'), false, 'nothing was run');
  assert.equal(opposes(['false', 'true'], 'Yes.'), false, 'the last run counts');
});

test('a conclusion that the code did not print is the model’s own', () => {
  const DRIVE = 'Is 5 hours enough to drive 480 km at 100 km/h?';
  const DAY = 'Was 9 November 1989 a Friday?';
  const EARNS = 'Ann earns 5% of £64,000 and Ben 7% of £48,000. Who earns more?';
  for (const [question, output, text] of [
    [DRIVE, '4.8', 'No, 5 hours is not enough. It takes 4.8 hours.'], [DRIVE, '4.8', 'Yes, it only takes 4.8 hours.'], [DRIVE, 'enough: true', 'No, it is not.'],
    [IS_PRIME, 'Divisible by 7: true', 'Yes, 91 is a prime number.'], [IS_PRIME, 'isPrime false', '91 is a prime number.'], [IS_PRIME, '7 13', '91 is not a prime number.'],
    [DAY, 'Thursday', 'Yes, it was a Friday.'], [DAY, '4', 'No, it was a Thursday.'],
    [EARNS, '3200 3360', 'Ben earns more.'], [EARNS, 'Ben', 'Ann earns more.'], [PIZZAS, '0.0085 0.0079', 'The 40 cm pizza is cheaper.'], [PIZZAS, '40 cm', 'The 30 cm pizza is cheaper.'],
  ]) assert.equal(concludes([output], text, question), true, `${question} | ${output} | ${text}`);
  for (const [question, output, text] of [
    [DRIVE, 'enough: true', 'Yes, it is.'], [DRIVE, '4.8\nTrue', 'Yes, 4.8 hours is all it takes.'], [DRIVE, 'yes', '5 hours are enough.'],
    [IS_PRIME, 'isPrime false', '91 is not a prime number.'], [IS_PRIME, 'Is 91 prime? false\nFactors of 91: 1 7 13 91', 'I will check it.\n\nNo, 91 is not a prime number.'], [IS_PRIME, 'Result: No.', 'No, 91 = 7 × 13.'],
    [DAY, 'Thursday', 'No, it was a Thursday.'], [DAY, '4 (In getDay(), 4 is Thursday.)', 'No, 9 November 1989 was a Thursday.'],
    [EARNS, 'Ben', '**Ben** earns more.'], [PIZZAS, '40 cm', 'The 40 cm pizza is cheaper.'], [PIZZAS, '40 cm', 'The second one is cheaper.'], [COST, '37.8', 'It is £37.80.'], [DRIVE, '', 'Yes.'],
  ]) assert.equal(concludes([output], text, question), false, `${question} | ${output} | ${text}`);
  // Right answers that this could be mistaken about.
  for (const [question, output, text] of [
    ['Combien coûtent 28 stylos à 1,35 € ?', '37.8', 'Si un stylo coûte 1,35 €, alors 28 stylos coûtent 37,80 €.'], ['¿Cuánto cuestan 28 bolígrafos a 1,35 €?', '37.8', 'Si cada bolígrafo cuesta 1,35 €, 28 cuestan 37,80 €.'],
    ['Welche Länge ist das in Metern?', '37.8', 'SI-Einheiten sind Meter, also 37,80 m.'], [COST, '37.8', 'No problem! It is £37.80.'], [COST, '37.8', 'SIM cards aside, it is £37.80.'],
    ['Können Sie mir sagen, wie viel 28 Stifte zu 1,35 € kosten?', '37.8', 'Das sind 37,80 €.'], ['Kann mir jemand sagen, was 28 Stifte zu 1,35 € kosten?', '37.8', 'Sie kosten 37,80 €.'],
    ['Kan je me zeggen hoeveel 28 pennen van € 1,35 kosten?', '37.8', 'Dat is € 37,80.'], ['Can I get the total for 28 pens at £1.35?', '37.8', 'The total is £37.80.'],
    ['Does anyone know what 28 times 1.35 is?', '37.8', 'It is 37.8.'], ['Can you tell me what 28 times 1.35 is?', '37.8', 'Yes, it is 37.8.'], ['Pouvez-vous me dire combien font 28 fois 1,35 ?', '37.8', 'Oui, 37,8.'],
    ['Ist 97 eine Primzahl?', 'isPrime: true', 'Ja, 97 ist eine Primzahl.'], ['Ist 97 eine Primzahl?', 'Primzahl: ja', '97 ist eine Primzahl.'], ['Is £40 enough for 28 pens at £1.35 each?', '37.8 <= 40: true', 'Yes, you will have £2.20 left.'],
    ['Is 97 a prime number?', 'true', '97 is a prime number because it has no divisors other than 1 and itself.'], ['Is 97 a prime number?', 'true', '97 is a prime number. It has no other divisors.'],
    ['Est-ce que 91 est un nombre premier ?', 'false', '91 n’est pas un nombre premier.'], ['¿Es 91 un número primo?', 'false', '91 no es un número primo.'], ['Is 97 a prime number?', 'true', 'It has only two divisors.'],
  ]) assert.equal(concludes([output], text, question), false, `${question} | ${output} | ${text}`);
  // The same in other words and languages has to be noticed.
  for (const [question, output, text] of [
    ['Ist 91 eine Primzahl?', 'Teilbar durch 7: true', 'Ja, 91 ist eine Primzahl.'], ['Is 2100 a leap year?', '2100 % 400: false', 'No, 2100 is not a leap year.'], ['Reichen 5 Stunden für 480 km mit 100 km/h?', '4.8', 'Nein, das reicht nicht.'],
    ['¿Es 91 un número primo?', '7 13', 'Sí, 91 es un número primo.'], ['91 è un numero primo?', '7 13', 'Si, 91 è un numero primo.'], ['Can I get 28 pens at £1.35 for £40?', '37.8', 'Yes, you can.'], ['Können sie 28 Stifte zu 1,35 € mit 40 € bezahlen?', '37.8', 'Nein, das geht nicht.'],
  ]) assert.equal(concludes([output], text, question), true, `${question} | ${output} | ${text}`);
  assert.equal(concludes([], 'Yes.', DRIVE), false, 'nothing was run');
  assert.equal(concludes(['4.8', 'true'], 'Yes.', DRIVE), false, 'the last run counts');
});

test('a calculation in an answer is noticed', () => {
  for (const text of [
    '28 × 1.35 = 37.80', 'Total = 28 × 1.35', 'So: 134 / 5 = 26.8', '£64 - £9.60 = £54.40', '$$ 0.17 \\times 2340 = 397.8 $$', '\\frac{485}{100} \\approx 4.85', '45 ÷ 9 ≈ 5', '19:40 + 2 hours = 21:40',
  ]) assert.equal(calculates(text), true, text);
  for (const text of [
    'It costs £37.80.', 'It opened in 1998, with 38 rooms.', 'The rule is E = mc².', 'Open Monday-Friday, 9-17.', 'Set `x = 3 * 4` first.', '```js\nconst a = 6 * 7;\n```', 'A = 5', '',
    '2–3 cups = 600 ml', '2-3 cups = 600 ml', 'c = 299,792,458 m/s ≈ 3 × 10^8 m/s', '$c \\approx 3 \\times 10^8$', 'Mass = 6 · 10²⁴ kg',
  ]) assert.equal(calculates(text), false, text);
});

test('a small number may be written as a word', () => {
  const LETTERS = "How many r's are in strawberry?";
  for (const [output, answer, question = LETTERS] of [
    ['3', 'There are three.'], ['3', 'There are **three** r\'s in "strawberry".'], ['3', 'Drei.'], ['3', 'Il y en a trois.'], ['3', 'Hay tres.'], ['3', 'São três.'], ['1', 'Only one.', 'How many t are in strawberry?'],
  ]) assert.equal(confirms(output, answer, question), true, `${output} | ${answer}`);
  for (const [output, answer, question = LETTERS] of [
    ['3', 'There are two.'], ['3', 'There are twenty-three.'], ['3', 'There are twenty three.'], ['3', 'Hay treinta y tres.'], ['3', 'About three hundred.'], ['3', 'There are 2, not three.'], ['2', 'The payment is due.'],
  ]) assert.equal(confirms(output, answer, question), false, `${output} | ${answer}`);

  // Before an answer is written again. A single digit is no reason to call it wrong in front of someone.
  for (const [output, answer, question = LETTERS] of [
    ['6', 'It appears 5 times: 3 times in the first word and 2 times in the second.', 'How often is r in "strawberry raspberry"?'], ['3', 'There are two.'], ['3', 'There are 2.'], ['3', 'It is at 3, 8 and 9. So there are 2.'], ['3', 'The sum of 3, 4 is 8.'], ['37.8', 'They cost £38.70.', 'How much are 28 pens at £1.35?'],
  ]) assert.equal(differs([output], answer, question), true, `${output} | ${answer}`);
  for (const [output, answer, question = LETTERS] of [
    ['3', 'There are three.'], ['3', 'One after the t and two at the end, so 3.'], ['3', 'I cannot count letters.'], ['3', 'One of the 3 is at the start, and 2 are at the end.'], ['3', 'Es sind mehrere, an den Stellen 3, 8 und 9.'], ['true', 'There are 2.'], ['3\n8', 'There are 2.'],
  ]) assert.equal(differs([output], answer, question), false, `${output} | ${answer}`);
  assert.equal(contradicts(['3'], 'There are 2.', LETTERS), false);
  assert.equal(differs(['30 cm: 0.0127\n40 cm: 0.0111', '40 cm'], 'The 30 cm pizza is cheaper.', PIZZAS), true);
  assert.equal(differs(['30 cm', '40 cm'], 'The 40 cm pizza is cheaper.', PIZZAS), false, 'the last run counts');
});

test('an answer that states a result is told apart from one that explains something', () => {
  for (const [answer, question] of [
    ['There are 3.', "How many r's are in strawberry?"], ['There are three.', "How many r's are in strawberry?"], ['It was a Friday.', 'What day was 20 July 1969?'], ['The flight lands at 6:15.', 'It leaves at 22:30 and takes 7 hours 45 minutes.'],
    ['Let me see.\n\nThe years after that are not divisible by 400.\n\nThe next one is 2104.', 'What is the next leap year after 2096?'],
    ['There are **46** primes below 200.\n\nThey start with the smallest one and end just below 200.', 'How many primes are below 200?'],
    ['255 in binary is 11111111.', 'Write 255 in binary.'], ['Sure!\n\nThat makes 11.\n\nAnything else?', 'How many letters has "Mississippi"?'],
  ]) assert.equal(statesResult(answer, question), true, answer);
  for (const [answer, question] of [
    ['A BMI of 24 is in the normal range.', 'What does a BMI of 24 mean?'], ['No, 2100 is not a leap year.', 'Is 2100 a leap year?'], ['', 'What is 5 + 5?'],
    [`Here is a recipe for 4 people:\n\n1. Mix 200 g of flour with 300 ml of milk.\n2. ${'Stir it well. '.repeat(10)}\n3. Fry them for 2 minutes.\n\nEnjoy!`, 'How do I make pancakes for 4 people?'],
    [`There were three reasons for that. ${'Banks had lent too much money. '.repeat(8)}`, 'Why was there a crisis in 2008?'],
  ]) assert.equal(statesResult(answer, question), false, answer);
});

test('an answer with one result is told apart from one with a list or a table of them', () => {
  for (const [text, question = COST] of [
    ['It is £397.80.'],
    ['- Pens: £7.05\n- Bread: £3.60\n\nThat makes **£10.65**.'],
    ['1. Divide by 3.\n2. Multiply by 4: 32.26'],
    ['It is there 3 times, as letters 3, 8 and 9.', "How many r's are in strawberry?"],
    ['The film ends at 21:57.', FILM],
    ['a | b is 7'],
    ['There are three.', "How many r's are in strawberry?"],
  ]) assert.equal(hasOneResult(text, question), true, text);
  for (const [text, question = COST] of [
    ['| Month | Balance |\n|---|---|\n| 1 | £1,012.00 |\n| 2 | £822.12 |\n\nIt takes 7 months.'],
    ['The numbers are 2, 3, 5, 7, 11, 13, 17 and 19.', PRIMES],
    ['They are:\n\n- 2 March\n- 9 March\n- 16 March', 'When are the first Mondays in March?'],
    ['- Ann: £43.75\n- Ben: £21.88\n- Cleo: £21.87\n\nI hope that helps!', 'Split £87.50 between Ann, who pays half, Ben and Cleo.'],
    ['Yes, 97 is a prime number.', 'Is 97 a prime number?'],
    ['noitadommocca', "Spell 'accommodation' backwards."],
  ]) assert.equal(hasOneResult(text, question), false, text);
});

test('a program that works with the numbers of the question is told apart from one with a made-up example', () => {
  const fits = (code, question, chat) => fitsQuestion(parseCode(acorn, code), question, chat);
  const FUEL = 'A car uses 6.2 litres per 100 km. How much petrol do I need for 485 km?';
  for (const [code, question, chat] of [
    ['console.log(485 / 100 * 6.2)', FUEL],
    ['const discount = 64 * 0.15; 64 - discount', 'A pair of shoes for £64 is reduced by 15%. What is the new price?'],
    ['64 * 0.85', 'A pair of shoes for £64 is reduced by 15%. What is the new price?'],
    ['1240 * 1.175', 'Was sind 1.240 € plus 17,5 %?'],
    ['2340000 * 0.17', 'What is 17% of £2.34 million?'],
    ['(2.5 * 12) * 180', 'I save £180 a month. How much do I have after 2 and a half years?'],
    ['(2 + 45 / 60) * 88', 'How far do I get in 2 hours 45 minutes at 88 km/h?'],
    ['3 * 7 * 86400', 'How many seconds are there in 3 weeks?'],
    ['26.2 * 1.609344', 'How many kilometres are 26.2 miles?'],
    ['26.2 / 0.621371', 'How many kilometres are 26.2 miles?'],
    ['1.8 * 3.28084', 'How many feet are 1.8 m?'],
    ['500 / 28.35', 'How many ounces are 500 g?'],
    ['3.5 * 0.0254', 'How many metres are 3.5 inches?'],
    ['340 * 0.25', 'What is a quarter of 340?'],
    ['Math.sqrt(3.14 * 50)', 'What is the square root of 50 times pi?'],
    ['(new Date(2025, 0, 1) - new Date(1987, 7, 23)) / 86400000', 'I was born on 23 August 1987. How many days old am I on 1 January 2025?'],
    ['(new Date("2025-01-01") - new Date("1987-08-23")) / (1000 * 60 * 60 * 24)', 'I was born on 23 August 1987. How many days old am I on 1 January 2025?'],
    ['const start = new Date(2026, 11, 22, 19, 40); start.setMinutes(start.getMinutes() + 137); start.toString()', 'A film starts at 19:40 and lasts 137 minutes. When does it end?'],
    ['new Date(`2031-03-0${1}`).getDay()', 'What day is 1 March 2031?'],
    ['"strawberry".split("r").length - 1', 'How many times is the letter r in "strawberry"?'],
    ['parseInt("3F7", 16)', 'What is the hexadecimal number 3F7 in decimal?'],
    ['[..."3F7"].reduce((sum, c) => sum * 16 + (c > "9" ? c.charCodeAt(0) - 55 : c - 0), 0)', 'What is the hexadecimal number 3F7 in decimal?'],
    ['[14, 27, 33, 8, 52].reduce((a, b) => a + b) / 5', 'What is the average of 14, 27, 33, 8 and 52?'],
    ['28 * 24 * 60', 'How many minutes are there in February 2025?'],
    ['const y = 2023; (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28', 'How many days does February have in 2023?'],
    ['let year = 2097; while (new Date(year, 2, 0).getDate() !== 29) year++; year', 'What is the next leap year after 2096?'],
    ['let sum = 0; for (let i = 1; i < 201; i++) sum += i; sum', 'What is the sum of the numbers up to 200?'],
    ['1.35 * 28', 'And how much are 28?', 'A pen costs £1.35.'],
  ]) assert.equal(fits(code, question, chat), true, `${code} | ${question}`);
  for (const [code, question, chat] of [
    ['200 * 20 / 100', 'How do I work out 20% VAT?'],
    ['55 * 20 / 100', 'How do I work out 20% VAT?'],
    ['400 * 20 / 100', 'How do I work out 20% VAT?'],
    ['let sum = 0; for (let i = 0; i < 7; i++) sum += i; sum', 'Does it open at 10:00?'],
    ['(77 - 32) * 5 / 9', 'How do I convert Celsius to Fahrenheit?'],
    ['const area = (b, h) => b * h / 2; area(3, 4)', 'How do I calculate the area of a triangle?'],
    ['const food = 35; const total = 150; total - food', 'Make a weekly budget for a student with £150.'],
    ['28 * 24 * 75', 'How many minutes are there in February 2025?'],
    ['24 * 60', 'Give me three maths exercises for a 10-year-old, with the solutions.'],
    ['1.35 * 28', 'And how much are they?', 'A pen costs £1.35. I need 28.'],
  ]) assert.equal(fits(code, question, chat), false, `${code} | ${question}`);

  for (const question of ['What is 5 + 5?', 'How long is “strawberry”?', 'How many letters has "word"?', 'Wie lang ist „Straße“?', 'Wie viele e hat »Beere«?', "What is 'madam' backwards?", 'Count the letters of `banana`.', "How many r's are in strawberry?", 'Wie viele Buchstaben hat Donaudampfschiff?']) assert.equal(hasInput(question), true, question);
  for (const question of ['How do I work out VAT?', "What's the point? It's nothing.", 'Explain the theorem of Pythagoras.']) assert.equal(hasInput(question), false, question);
});

test('long and odd texts are read quickly, because the app stands still meanwhile', () => {
  const longest = [];
  for (const size of [3000, 12000]) {
    for (const bit of ['\n', '\n  ', ' ', '-', '1', '1,', '1/2 ', '12.5% ', '2 h ', '*', 'Si *', '---\n\n', '| 1 | 2 |\n|---|---|\n', 'It is enough, or not of 3. ']) {
      const long = `It is 42. ${bit.repeat(size / bit.length)}x`;
      const reads = {
        answer: () => [contradicts, differs, concludes, opposes].map((find) => find(['42'], long, COST)),
        output: () => [contradicts, differs, concludes, opposes].map((find) => find([long], 'It is 42.', COST)),
        question: () => [contradicts, differs, concludes].map((find) => find(['42'], 'It is 42.', long)),
        'the same result': () => [confirms('42', long, COST), confirms(long, 'It is 42.', COST), confirms('42', 'It is 42.', long), canCompare('42', 'It is 42.', long)],
        shape: () => [isInWords, hasOneResult, statesResult, makesChoice, resultLine].flatMap((read) => [read(long, COST), read('It is 42.', long)]),
      };
      for (const [what, read] of Object.entries(reads)) {
        const start = performance.now();
        read();
        longest.push(performance.now() - start);
        assert.ok(longest.at(-1) < 2000, `${size} letters of ${JSON.stringify(bit)} as ${what}: ${Math.round(longest.at(-1))} ms`);
      }
    }
  }
  assert.equal(longest.length, 140);
});

# What was measured

Two small free models in the app itself, on a computer with four processor cores and
no graphics card. "Think first" was off, and every answer and page was judged by hand.

| Model | Size | Run with |
|---|---|---|
| `qwen3:1.7b` | 1.1 GB | Ollama 0.40.25 |
| `qwen3.5:4b` | 3.4 GB | Ollama 0.40.25 |

These are small samples, and a model answers a little differently every time. They
show what the checks do. They do not compare the app with a large paid model, and
say nothing about knowledge or writing.

## 60 everyday questions

About prices, times, units, shapes, dates, counts and words. They were written after
the app was finished, so nothing in it was made to fit them. Each was asked once. All
of them are [listed below](#all-60-questions).

| | `qwen3:1.7b` | `qwen3.5:4b` |
|---|---|---|
| **Right without the app's help** | **42** | **52** |
| **Right in the app** | **46** | **57** |
| Seconds for each, without and with the app | 9 and 19 | 26 and 44 |

The app also made some answers worse. Of the smaller model's 18 wrong answers, 10 were
right in the app, but 6 that had been right were wrong there. With the larger model it was
7 of 8, and 2. Part of that is chance, because a model answers differently every time.

What counted was the result at the end of an answer. That helped the larger model without
the app four times: three of its answers begin with another result (questions 33, 39 and
45), and one puts 7 am on the day before (23). Its 26 seconds leave out two questions
during which other tests ran.

What the app said under the right and the wrong answers:

| Line under the answer | `qwen3:1.7b`: right, wrong | `qwen3.5:4b`: right, wrong |
|---|---|---|
| Worked out with code, and another program gives the same (*confirmed*) | 33, **4** | 49, **2** |
| Worked out with code. The first answer was different (*corrected*) | 6, **1** | 0, 0 |
| Worked out with code, without a second program (*code only*) | 0, 0 | 5, 0 |
| Code does not confirm the answer, or other code gave another result | 2, 5 | 3, 0 |
| The answer gives a different result than the code (*marked wrong*) | 0, 2 | 0, 0 |
| Not checked | 5, 2 | 0, 1 |

The first three lines are yellow and mean "checked": 5 of 44 such answers were wrong with
the smaller model, and 2 of 56 with the larger one. Of the other answers, 9 of 16 and 1 of
4 were wrong. In bold are the wrong answers that were marked as checked all the same:

* **VAT in a price that includes it** (both models): they take 20% of £84, and so does
  every program they write. The app cannot notice a mistake that a model makes again
  and again. The larger model got it right without the app, where it worked it out step
  by step.
* **3 pm in London, 8 hours earlier in Los Angeles**: 11 pm, for the same reason.
* **£250 a month until there are £4,000**: the answer was right at first, 16 months. Two
  programs began with £250 in the account and gave 15, so it was "corrected".
* **26.2 miles to 1 decimal**: 42.16 km. That is right, but not rounded to 42.2.
* **215 km at 86 km/h** and **tiles for a floor**: mistakes of the app, now fixed. See below.

### What was changed after that

* **Rounding** (after the run with `qwen3.5:4b`). In plain JavaScript, 15.12 ÷ 0.09 is a
  tiny bit more than 168, so two programs rounded it up to 169 tiles, and the app called
  that confirmed. Now code in the app rounds as on paper.
* **Two against one** (after the same run). One program that agreed used to be enough,
  even after another one had disagreed. Now it takes two.
* **Exact numbers** (after the run with `qwen3:1.7b`, like the rest). The answer was 2.51
  hours and the code gave 2.5, which passed for the same number rounded. Now a number
  counts as exact unless the code rounds it.
* **A lone digit** in an answer, as in "le 1er jour", passed for the 102 days that the code
  gave, so the answer of 59 was not sent back.
* **More to see.** The line under an answer now shows what the code gives, and what an
  answer said before it was corrected.

The questions this can change were asked again, once each. They do not count above:

| Question | Model | At first | Asked again |
|---|---|---|---|
| 10. Price of 100 ml | `qwen3:1.7b` | **£0.0013**, other code disagreed | right, not confirmed |
| 40. 215 km at 86 km/h | `qwen3:1.7b` | **2.51 hours**, confirmed | **151 minutes**, marked wrong. The line shows the right 150 |
| 59. Days between two dates, in French | `qwen3:1.7b` | **59**, not confirmed | **10,200**, not confirmed |
| 12. VAT in a price | `qwen3.5:4b` | **£16.80**, confirmed | **£16.80**, confirmed |
| 24. When to start the dishwasher | `qwen3.5:4b` | right, confirmed | right, other code disagreed |
| 33. Tiles for a floor | `qwen3.5:4b` | **169**, confirmed | right, code only |
| 56. Median | `qwen3.5:4b` | right, other code disagreed | right, confirmed |

## 18 questions that end in yes, no, a word or a choice

Such as "Is 91 a prime number?", "Which is cheaper per kg: 750 g for £4.20 or 1.2 kg for
£6.60?" and "What is 1994 in Roman numerals?". `qwen3:1.7b` got 17 right in the app and
`qwen3.5:4b` 16. Here the numbers can be right under a wrong answer, so the app only says
"confirmed" for a clear choice between options with numbers. It did so three times, and
all three were right.

One answer was "No, 5 hours is not enough", although the code gave 4.8 hours. The app
only said "Worked out with code" under it. That was changed too: when the code gives the
numbers but not the yes or no, the line says that the conclusion is the model's own, and
shows what the code gives.

## Web pages and games

The first version of each page, before any repair. "Found" means that the page test
reported the mistake, so that the model was asked to fix it.

| Asked for | `qwen3:1.7b` | `qwen3.5:4b` |
|---|---|---|
| Tic-tac-toe | an error in the code: found | works |
| Calculator | a missing quotation mark: found | works |
| To-do list | works | forgets which tasks are done: **missed** |
| Memory game | an error in the code: found | cards do nothing when clicked: found |
| Quiz | wrote no page | stops at the first question: found |
| Stopwatch | shows the time of day: **missed** | cannot be stopped: only a remark that "Reset" stays disabled |
| Breakout | cannot be controlled: found | an error in the code: found |
| Snake | cannot be controlled, draws nothing: found | grows without eating: **missed** |
| Typing test | wrote no page | not asked for |
| Bakery page, countdown, drawing app | all three work | not asked for |

Of 12 pages with a mistake that matters, the test found 8, had a remark about one and
missed three. What it misses are pages that run without errors and still do the wrong
thing.

## Repairs

`qwen3.5:4b` got nine pages with a mistake back, the way the app does it: up to three
attempts, each of them tested. "Repaired" means that the test found nothing wrong
afterwards.

| Page | Repaired at | Minutes |
|---|---|---|
| Memory game: cards do nothing | 1st attempt | 1 |
| Calculator: missing quotation mark | 1st attempt | 1 |
| Card game written for this test: the third card fails | 1st attempt | 1 |
| Snake: no controls, draws nothing | 1st attempt | 6 |
| Breakout: no controls | 1st attempt | 14 |
| Breakout: an unknown name | 2nd attempt | 6 |
| Quiz written for this test: fails after the last question | 3rd attempt | 6 |
| Snake written for this test: the message at the end comes back again and again | 3rd attempt | 18 |
| Quiz: stops at the first question | 3rd attempt | 23 |

Some of these pages were used while the way of asking for a repair was worked out, and
an earlier way failed on one of them, so expect less than nine of nine. `qwen3:1.7b`
could not repair its own tic-tac-toe game.

## All 60 questions

Wrong answers are in bold. "Alone" means without the app's help. After the comma is what the
app said about the answer.

| # | Question | Right answer | `qwen3:1.7b` alone | `qwen3:1.7b` in the app | `qwen3.5:4b` alone | `qwen3.5:4b` in the app |
|---|---|---|---|---|---|---|
| 1 | A phone costs £449 plus 20% VAT. What do I pay? | £538.80 | right | right, confirmed | right | right, confirmed |
| 2 | A jacket was £120 and is now £78. What is the discount in percent? | 35% | right | right, confirmed | right | right, confirmed |
| 3 | We are 5 people and the restaurant bill is £163.40. We add a 12% tip. How much does each of us pay? | £36.60 | right | right, confirmed | right | right, confirmed |
| 4 | My rent rises from £875 to £920. What is the increase in percent, to 1 decimal? | 5.1% | right | right, confirmed | **5.2%** | right, confirmed |
| 5 | I earn £31,500 a year. How much is that per month? | £2,625 | right | right, confirmed | right | right, confirmed |
| 6 | I put £250 into an account every month, without interest. After how many months do I have £4,000? | 16 | right | **15**, corrected | right | right, confirmed |
| 7 | €2,000 at 3.5% compound interest for 4 years: what do I have in the end? | €2,295.05 | **€2,295.40** | right, confirmed | right | right, confirmed |
| 8 | A loan of £9,600 is paid back in 48 equal monthly payments, with £1,152 of interest in total. How much is each payment? | £224 | right | right, corrected | right | right, code only |
| 9 | How much do 640 g of cheese cost at £13.90 per kg? | £8.90 | right | right, confirmed | right | right, confirmed |
| 10 | A 1.5-litre bottle costs £1.95. What is the price per 100 ml? | £0.13 | right | **£0.0013**, other code disagreed | right | right, other code disagreed |
| 11 | Which is cheaper per egg: 6 eggs for £1.75 or 10 eggs for £2.80? | the 10 eggs | right | right, confirmed | right | right, confirmed |
| 12 | A shop sells a lamp for £84, which includes 20% VAT. How much is the VAT? | £14 | **£16.80** | **£16.80**, confirmed | right | **£16.80**, confirmed |
| 13 | My electricity meter went from 14,382 to 15,127 kWh. One kWh costs 27.5p. How much do I pay? | £204.88 | **£204.63** | right, corrected | right | right, confirmed |
| 14 | I change 350 US dollars into euros at 0.92 euros per dollar and pay a fee of 2% of the euros. How many euros do I get? | €315.56 | right | **€312.62**, marked wrong | right | right, confirmed |
| 15 | Three friends share a prize of £4,500 in the ratio 2:3:4. What does each of them get? | £1,000, £1,500 and £2,000 | right | right, confirmed | right | right, code only |
| 16 | What day of the week was 9 November 1989? | Thursday | **Friday** | right, confirmed | **Wednesday** | right, confirmed |
| 17 | What day of the week is 1 January 2030? | Tuesday | **Saturday** | right, confirmed | right | right, confirmed |
| 18 | How many days are there between 12 March 2026 and 3 September 2026? | 175 | **173** | right, confirmed | right | right, confirmed |
| 19 | What date is 45 days before 1 March 2028? | 16 January 2028 | **15 February 2028** | **29 December 2027**, not confirmed | right | right, confirmed |
| 20 | My train leaves at 22:50 and the journey takes 9 hours 25 minutes. When do I arrive? | 8:15 | **2:15** | right, corrected | **06:50** | right, confirmed |
| 21 | I work from 7:45 to 16:20 with a break of 40 minutes. How long do I work per day? | 7 h 55 min | right | right, not checked | **8 hours 55 minutes** | right, code only |
| 22 | How many hours and minutes are 437 minutes? | 7 h 17 min | right | right, confirmed | right | right, confirmed |
| 23 | A meeting is at 3 pm in London. It is 8 hours earlier in Los Angeles. What time is it there? | 7 am | right | **11 pm**, confirmed | right | right, confirmed |
| 24 | The dishwasher runs for 2 hours 35 minutes. When do I have to start it so that it is done at 7:10 in the morning? | 4:35 | right | right, not confirmed | right | right, confirmed |
| 25 | How many weeks and days are 200 days? | 28 weeks and 4 days | right | right, confirmed | right | right, confirmed |
| 26 | How many Fridays are there in October 2027? | 5 | right | right, not confirmed | right | right, confirmed |
| 27 | I take one tablet every 6 hours. How many tablets do I need for 10 days? | 40 | right | right, confirmed | right | right, confirmed |
| 28 | A baby was born on 14 May 2024. How many months old is it on 14 February 2026? | 21 | **1 year and 11 months** | **11 months**, not confirmed | **29 months** | right, confirmed |
| 29 | How many kilometres are 26.2 miles, to 1 decimal? | 42.2 | **42.1** | **42.16**, confirmed | right | right, confirmed |
| 30 | I weigh 11 stone 4 pounds. What is that in kilograms, to 1 decimal? | 71.7 | **72.1** | right, confirmed | right | right, confirmed |
| 31 | Convert 180 °C to °F. | 356 °F | right | right, confirmed | right | right, confirmed |
| 32 | How many litres does an aquarium hold that is 80 cm long, 35 cm wide and 40 cm high? | 112 | right | right, confirmed | right | right, confirmed |
| 33 | How many tiles of 30 × 30 cm do I need for a floor of 4.2 m by 3.6 m? | 168 | right | right, confirmed | right | **169**, confirmed |
| 34 | What is the area of a circle with a diameter of 26 cm, to the nearest cm²? | 531 cm² | right | right, confirmed | right | right, confirmed |
| 35 | A ladder of 5 m leans against a wall, and its foot is 1.4 m away from the wall. How high does it reach? | 4.8 m | right | right, confirmed | right | right, confirmed |
| 36 | How many square metres is a room of 4.35 m by 3.8 m? | 16.53 | right | **16.43 m²**, marked wrong | right | right, confirmed |
| 37 | How many 250 ml glasses can I fill from a 5-litre keg? | 20 | right | right, confirmed | right | right, confirmed |
| 38 | A room of 5 m by 4 m is 2.5 m high, and I paint its four walls twice. One litre of paint covers 10 m². How many litres do I need? | 9 | right | **4.5 litres**, not confirmed | right | right, code only |
| 39 | How many cubic metres of soil do I need to fill a raised bed of 2 m by 1.2 m to a depth of 45 cm? | 1.08 | right | right, confirmed | right | right, confirmed |
| 40 | How long does it take to drive 215 km at an average of 86 km/h? | 2.5 h | **151 minutes** | **2.51 hours**, confirmed | right | right, confirmed |
| 41 | I ran 10 km in 52 minutes. What was my average time per kilometre? | 5 min 12 s | right | right, confirmed | right | right, confirmed |
| 42 | Two trains start towards each other from towns 420 km apart, at 90 and 120 km/h. After how many hours do they meet? | 2 | right | right, confirmed | right | right, confirmed |
| 43 | How many times does the letter s appear in 'Mississippi is a state and a river'? | 6 | **4** | right, corrected | **5** | right, confirmed |
| 44 | How many letters does the word 'Donaudampfschifffahrtsgesellschaft' have? | 34 | **26** | right, corrected | **37** | right, confirmed |
| 45 | How many vowels are in the word 'onomatopoeia'? | 8 | **3** | right, corrected | right | right, confirmed |
| 46 | Spell 'accommodation' backwards. | noitadommocca | **noitadnecomocoo** | **noitadmmodc ca**, not checked | **ecnuodammodocca** | **noddemuccoca**, not checked |
| 47 | What is the 100th odd number? | 199 | right | right, confirmed | right | right, confirmed |
| 48 | How many numbers from 1 to 500 are divisible by 6 but not by 4? | 42 | right | right, confirmed | right | right, confirmed |
| 49 | How many handshakes are there if 14 people each shake hands once with everyone else? | 91 | right | right, confirmed | right | right, confirmed |
| 50 | How many different 4-digit PIN codes are there without a repeated digit? | 5,040 | right | right, not checked | right | right, code only |
| 51 | What is 1,234 × 567? | 699,678 | right | right, confirmed | right | right, confirmed |
| 52 | What is 10,000 minus 37 times 118? | 5,634 | right | right, confirmed | right | right, confirmed |
| 53 | Solve 3x + 17 = 5x − 9. | 13 | right | right, not checked | right | right, other code disagreed |
| 54 | What is the greatest common divisor of 252 and 378? | 126 | right | right, not checked | right | right, confirmed |
| 55 | I roll two dice. How likely is a sum of 8, in percent to 1 decimal? | 13.9% | right | right, not checked | right | right, confirmed |
| 56 | What is the median of 12, 5, 31, 8, 19 and 24? | 15.5 | **10.5** | **10.5**, not checked | right | right, other code disagreed |
| 57 | What is 2 to the power of 25? | 33,554,432 | right | right, confirmed | right | right, confirmed |
| 58 | Wie viel sind 19% Mehrwertsteuer auf 245 Euro? | €46.55 | right | right, confirmed | right | right, confirmed |
| 59 | Combien de jours y a-t-il entre le 3 avril 2026 et le 14 juillet 2026 ? | 102 | **12** | **59**, not confirmed | right | right, confirmed |
| 60 | Un coche gasta 5,8 litros cada 100 km. ¿Cuántos litros necesita para 640 km? | 37.12 | right | right, confirmed | right | right, confirmed |

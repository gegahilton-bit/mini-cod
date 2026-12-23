# Second Look: a free AI assistant that tests its own work

![A chat with a request for a tic-tac-toe game. Under the answer a yellow tag says "Page tested: no errors", and the finished game is open next to it.](docs/screenshot.png)

*The game in this picture was written by `qwen3.5:4b`, a free model of 3.4 GB, in six
minutes on a computer without a graphics card.*

A chat app for open AI models. It runs in your browser, costs nothing, and can
keep everything on your own computer. Sums are worked out with code instead of
guessed. Web pages and games are opened and tried before you get them, and what
goes wrong is sent back to the model to be fixed.

> **What to expect.** The model you pick decides how good the answers are. The
> free models that fit on a laptop know less and make more mistakes than the
> best paid ones, and this app does not change that. It catches some of those
> mistakes, and it tells you what was checked and what was not.

## Features

| # | Feature | Where |
|---|---------|-------|
| 1 | Runs open models on your computer with [Ollama](https://ollama.com), LM Studio or llama.cpp, or online with the free models of [OpenRouter](https://openrouter.ai) | `engines.js` |
| 2 | Works out sums, counts and dates with JavaScript in a sandbox, and shows the code. The result gets a second look: another program has to give the same one | `runner.js`, `code-check.js`, `calendar.js`, `rounding.js`, `compare.js` |
| 3 | Opens every web page the model writes, uses its buttons and keys, plays it for up to ten minutes in fast motion, and has errors, endless loops, blank screens and dead buttons repaired | `pages.js`, `page-tester.js`, `page-controls.js`, `repair.js`, `patch.js` |
| 4 | Never leaves you stuck at a limit: a model on your computer can be used as much as you like, and it takes over when the free online requests are used up | `patience.js`, `assistant.js` |
| 5 | Says under each answer what was checked. Yellow always means "checked" | `check.js` |
| 6 | Shows finished pages next to the chat, with their code, and saves them as a file | `page-panel.js` |
| 7 | Reads text files and, with a model that can see, pictures | `attachments.js` |
| 8 | Keeps chats in your browser: search, rename, edit and ask again, undo | `store.js`, `sidebar.js` |
| 9 | Formatted text, tables, maths and coloured code, also while the answer is being written | `markdown.js` |
| 10 | Light and dark, works on phones and with the keyboard alone | `app.css` |
| 11 | Works as a [skill for Claude](#as-a-skill-for-claude), and tests your own pages from the command line | `SKILL.md`, `scripts/` |

## Running

Requires **[Node.js](https://nodejs.org) 18+** and a browser from 2024 or later. There is
nothing else to install and no build step.

```bash
cd second_look
npm start
```

Then open <http://localhost:8642>. The first screen helps you choose where the
model runs:

| Choice | Cost | What you write | Needs |
|---|---|---|---|
| **This computer** | free, no limits | stays on your computer | [Ollama](https://ollama.com/download) and a download of 3 GB or more. The app suggests a model that fits |
| **Online** | free, up to 50 requests a day | goes to OpenRouter and the company that runs the model. Free ones may keep it and train on it | a free OpenRouter key |
| **Another server** | up to you | goes to that server | its address |

### Unlimited use

A model on your own computer has no limits. Online, OpenRouter gives a free
account [50 requests a day and 20 a minute](https://openrouter.ai/docs/api/reference/limits),
and this app does not get around that. A simple question takes one request, and
running code, checking a result or fixing a page takes more. The line under the
message box shows how many are left. The best of both is an online model with one on
your computer in reserve:

* When the minute's requests are used up, the app waits and goes on by itself.
* When the day's requests are used up, or there is no internet, the model on your
  computer answers. The answer says so, and the online model is back the next day.
* It never happens the other way round. What you ask a model on your computer is
  not sent anywhere.

To use another port, set `PORT`. Chats belong to one address, so each port has its own.

## How it works

```
question ──► model ──► writes code? ──► sandbox runs it ──► result goes back to the model ──┐
               ▲                                                                            │
               └────────────────────────────────────────────────────────────────────────────┘
             answer ──► has a result? ──► another program gives the same one, or the answer is written again
                    ──► has a web page? ──► opened out of sight and tried ──► no errors ──► shown
                             ▲                        │
                             └── repaired ◄─ up to 3 times ─ errors, with the line they came from
```

* **Code** runs in a worker inside a sandboxed frame, without network, for up to
  five seconds. "Worked out with code" appears only if the code really computed
  something. Code that merely prints an answer does not count, and an answer that
  gives a different number or day of the week than the code is marked in red.
* **Dates and rounding** work as on a calendar and on paper. In plain JavaScript,
  "14 March" can become the day before, depending on where you live, and a floor of
  4.2 by 3.6 metres takes 169 tiles of 30 centimetres instead of 168. Two programs
  would agree on that mistake, so it is put right before the code runs, and said below
  the result.
* **A second look** is for results: those the model worked out in its head, and those
  that came from code, because the code can be wrong as well. The model writes a
  program for the question without being shown its answer. If both give the same
  result, the answer is confirmed. If not, it writes up to two more, and two have to
  agree: on the answer, or on another result, and then the model writes the answer
  again with that. The line under it shows what it said before. Otherwise the answer
  stays as it is, and the line under it tells you that code does not confirm it, or
  that other code gave another result. A program with made-up numbers does not count.
* **What it can compare** is a number, a day, a date, a time, or a choice such as "the
  40 cm pizza". A yes or no can be wrong even if its numbers are right, so it is never
  called confirmed, and neither is an answer in words. If the code only gave the numbers
  for it, the line under the answer says that the conclusion is the model's own. Tables
  and long lists are left out, because two programs hardly ever print the same one.
* **What it costs** is one more request in most cases. Online, where only so many
  requests a day are free, a result from code is not checked again unless the answer
  says something else. The look also works with models that cannot call tools.
* **Pages** run in two nested sandboxed frames. They cannot reach the app, your
  chats or your settings, and can load only a short list of well-known libraries,
  fonts and picture sites. Every loop, and every function that calls itself, gets a
  guard, so an endless one is stopped and reported instead of freezing the browser.
  Where the guard cannot reach, such as in an `onclick` attribute, the app notices
  that the page has gone silent. Message boxes that come back over and over are held
  back as well.
* **The test** gives a page its own clock. First every button and key is used once.
  Then the page is played at random while its clock jumps from one timer to the
  next, so up to ten minutes of play fit into three seconds. That is enough to lose
  a game or to let the time run out, which is when many mistakes show.
* **Dead buttons** are noticed too: buttons and cards with no code behind them, or
  that stop working after a new start, links that lead nowhere, games that react to
  no key or click, and pages where nothing changes, whatever is clicked. So are words
  like "undefined" or "NaN" that get onto a page by mistake. The model is told what
  to look for in its code.
* **Remarks** are for what may be meant that way, such as a button that stayed
  disabled the whole time. Nothing is changed because of them unless you ask for it.
* **A repair** is a few changed lines, not the whole page again. Small models tend
  to copy a long page as it is, mistakes included. The model first says what causes
  the problem and then writes the old and the new lines, and the app puts them in.
  After an attempt that did not help, it is told so and writes whole functions. The
  third time, it writes the whole page. A change that would keep a script from
  running at all is not put in.
* **It counts only if it helps.** The new version is tested like the first one, and
  the better of the two is kept. Hiding a dead button does not count as a repair.

## As a skill for Claude

This folder is also a skill: with it, [Claude](https://claude.ai) tests each page it writes
with the page test of this app, and has sums confirmed by a second program.

* **In Claude Code:** copy this folder to `~/.claude/skills/second-look`.
* **In the Claude app:** copy this folder, name the copy `second-look`, make a ZIP file of
  it, and upload that where you manage your skills.

Claude then still answers with its own model, within the limits of your plan. The free
models without limits are only in the app.

The page test also works without Claude. It needs Chrome, Edge or Chromium, and takes the
scripts, styles, pictures and data next to a page into account:

```bash
node scripts/check-page.mjs page.html
```

It names each problem with its file and line. It ends with 0 if nothing went wrong, with 1 if
something did, and with 2 if the page could not be tested, or only in part.

## What was measured

Two small models answered 60 everyday questions about prices, times, units, dates and
words, on a computer without a graphics card. The questions were written after the
app was finished, and every answer was read by hand:

| | `qwen3:1.7b` (1.1 GB) | `qwen3.5:4b` (3.4 GB) |
|---|---|---|
| Right without the app's help | 42 of 60 | 52 of 60 |
| Right in the app | 46 of 60 | 57 of 60 |
| Answers that the app marked as checked | 44, of which 5 were wrong | 56, of which 2 were wrong |
| Answers that it did not mark as checked | 16, of which 9 were wrong | 4, of which 1 was wrong |
| Pages and games with a mistake that the test found | 5 of 6 | 3 of 6 |

The app helps more often than it harms, but it does both: 6 answers that the smaller
model had right without it were wrong in the app, and 2 with the larger one.
[`docs/benchmark.md`](docs/benchmark.md) has all questions, the wrong answers, the
pages, and what was changed because of them.

## Limits

* The code that works out a result is written by the model as well, and can be wrong.
  So can the second look: it is done by the same model, which can make the same
  mistake twice.
* A page that passes the test runs without errors, and its buttons have code behind
  them. That does not show that they do the right thing, or everything you asked
  for, and random play does not reach the last level of a game. Facts are never
  checked.
* Without a graphics card, writing a page takes minutes, and every attempt to fix
  it takes another minute or more.
* In Safari, the first key press in a game may get lost. In Safari and Firefox, a page that
  freezes where the guard cannot reach can freeze the app too, until you let the browser stop
  the page or close the tab. Chrome and Edge keep them apart.
* Inside the app, a page cannot fetch data such as the weather, or use the camera
  or other files. Save it and open it on its own for that.
* PDF files cannot be read. Copy the text and paste it.

## Tests

```bash
npm test
```

This needs nothing but Node. With [Playwright](https://playwright.dev) installed,
it also runs the whole app in a real browser, with a stand-in for the model. With Chrome,
Edge or Chromium, it also runs the page test from the command line. What it does not find
is skipped.

## Code and fonts by others

The app includes Marked, DOMPurify, highlight.js, Temml, Acorn and the Atkinson
Hyperlegible fonts, so it loads nothing from other sites. Versions and licences
are listed in [`app/vendor/README.md`](app/vendor/README.md).

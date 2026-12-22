# Second Look: a free AI assistant that tests its own work

![Second Look](docs/screenshot.png)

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
| 2 | Works out sums, counts and dates with JavaScript in a sandbox, and shows the code | `runner.js` |
| 3 | Opens every web page the model writes, presses its buttons and keys, and has errors, endless loops and blank screens repaired | `pages.js`, `assistant.js` |
| 4 | Says under each answer what was checked. Yellow always means "checked" | `check.js` |
| 5 | Shows finished pages next to the chat, with their code, and saves them as a file | `page-panel.js` |
| 6 | Reads text files and, with a model that can see, pictures | `attachments.js` |
| 7 | Keeps chats in your browser: search, rename, edit and ask again, undo | `store.js`, `sidebar.js` |
| 8 | Formatted text, tables, maths and coloured code, also while the answer is being written | `markdown.js` |
| 9 | Light and dark, works on phones and with the keyboard alone | `app.css` |

## Running

Requires **[Node.js](https://nodejs.org) 18+**. There is nothing else to install and no build step.

```bash
cd second_look
npm start
```

Then open <http://localhost:8642>. The first screen helps you choose where the
model runs:

| Choice | Cost | What you write | Needs |
|---|---|---|---|
| **This computer** | free, no limits | stays on your computer | [Ollama](https://ollama.com/download) and a download of 3 GB or more. The app suggests a model that fits |
| **Online** | free, 50 requests a day | goes to OpenRouter and the company that runs the model. Free ones may keep it and train on it | a free OpenRouter key |
| **Another server** | up to you | goes to that server | its address |

To use another port, set `PORT`. Chats belong to one address, so each port has its own.

## How it works

```
question ──► model ──► writes code? ──► sandbox runs it ──► result goes back to the model ──┐
               ▲                                                                            │
               └────────────────────────────────────────────────────────────────────────────┘
             answer ──► has a web page? ──► opened out of sight and tried ──► no errors ──► shown
                             ▲                        │
                             └── repaired, up to twice ◄── errors, with the line they came from
```

* **Code** runs in a worker inside a sandboxed frame, without network, for up to
  five seconds. "Worked out with code" appears only if the code really computed
  something. Code that merely prints an answer does not count, and an answer that
  gives a different number than the code is marked in red.
* **Pages** run in two nested sandboxed frames. They cannot reach the app, your
  chats or your settings, and can load only a short list of well-known libraries,
  fonts and picture sites. Every loop gets a guard, so an endless one is stopped
  and reported instead of freezing the browser.
* **A repair counts only if it helps.** The new version is tested like the first
  one, and the better of the two is kept.

## Limits

* A page that passes the test runs without errors. That does not show that it
  does everything you asked for. Facts are never checked.
* Fixing a page takes as long as writing it again, which can be minutes on a
  computer without a graphics card.
* In Safari, the first key press in a game may get lost.
* Inside the app, a page cannot fetch data such as the weather, or use the camera
  or other files. Save it and open it on its own for that.
* PDF files cannot be read. Copy the text and paste it.

## Tests

```bash
npm test
```

This needs nothing but Node. With [Playwright](https://playwright.dev) installed,
it also runs the whole app in a real browser, with a stand-in for the model.

## Code and fonts by others

The app includes Marked, DOMPurify, highlight.js, Temml, Acorn and the Atkinson
Hyperlegible fonts, so it loads nothing from other sites. Versions and licences
are listed in [`app/vendor/README.md`](app/vendor/README.md).

// Starts the app and connects its parts: the connection to a model, the chats and what is on the screen.

import { answer, newReply, textOf } from './assistant.js';
import { ChatView } from './chat-view.js';
import { askForFix } from './check.js';
import { Composer } from './composer.js';
import { h, toast } from './dom.js';
import { EngineError, createEngine } from './engines.js';
import { PagePanel } from './page-panel.js';
import { findPage, testPage } from './pages.js';
import { Runner } from './runner.js';
import { contextSize, loadSettings, saveSettings, watchSettings } from './settings.js';
import { SettingsDialog } from './settings-dialog.js';
import { Setup } from './setup.js';
import { Sidebar } from './sidebar.js';
import { MemoryStore, openStore } from './store.js';
import { count, makeTitle, newId } from './text.js';

const find = (id) => document.getElementById(id);

const settings = loadSettings();
const running = new Map(); // chat id → { chat, reply, controller }
const runner = new Runner();
const tabs = new BroadcastChannel('second-look');

let store = new MemoryStore();
let heads = [];
let chat = null;
let engine = null;
let models = [];
let model = null;
let computer = { memoryGB: 0, appleChip: false };
let quota = null; // Free online requests today: { left, limit }
let reserve; // The model on this computer that takes over from an online one. Undefined until it was looked for.

// ---------------------------------------------------------------- the parts of the screen

const heading = find('chat-title');
const view = new ChatView(find('scroller'), find('jump'), {
  ask: (text) => send({ text, files: [], images: [] }),
  edit: editMessage,
  editEnded: () => { if (outdated) reload(outdated); },
  retry: retryReply,
  fix(reply, problems) {
    const asked = chat.messages[chat.messages.indexOf(reply) - 1]; // It has the page if the last attempt did not help.
    fixPage(findPage(textOf(reply))?.html ?? asked?.fix?.html, problems);
  },
  openPage: (message, html) => panel.open(message.id, html),
  openSetup: () => openSetup(),
  openSpare: () => openSetup({ spare: true }),
  openSettings,
});
const panel = new PagePanel(find('panel'), {
  onFix: fixPage,
  onToggle(open) {
    document.documentElement.classList.toggle('has-panel', open);
    dispatchEvent(new Event('panelchange'));
  },
});
const composer = new Composer({
  onSend: send,
  onStop: () => running.get(chat?.id)?.controller.abort(),
  onThink: (think) => change({ think }),
});
const sidebar = new Sidebar({ search: (text) => store.search(text), onRename: renameChat, onRemove: removeChat });
const setup = new Setup(find('setup'), {
  onDone(connection, id, readyEngine, readyModels) {
    // A download can also finish long after the user has gone back to chatting with an online model.
    if (settings.connection && settings.connection.kind !== connection.kind && (setup.spare || !setup.isOpen)) {
      settings.connections[connection.kind] = connection;
      settings.models[connection.kind] = id;
      change({});
      checkLimits();
      if (setup.isOpen) closeSetup();
      toast(settings.connection.kind === 'openrouter' ? `${id} is ready, and takes over when the free online requests are used up.` : `${id} was downloaded.`);
      return;
    }
    change({ connection });
    if (id) settings.models[connection.kind] = id;
    connected(readyEngine, readyModels);
    if (setup.isOpen) closeSetup();
    else toast(`${model.name} is ready.`);
  },
  onForget(kind) {
    const inUse = settings.connection?.kind === kind;
    delete settings.connections[kind];
    change(inUse ? { connection: null } : {});
    if (inUse) connect();
  },
  onClose: closeSetup,
});
const dialog = new SettingsDialog(find('settings'), settings, {
  onChange: () => change({}),
  onConnection: () => openSetup(),
  onClear: clearChats,
});

find('new-chat').addEventListener('click', newChat);
find('new-chat-top').addEventListener('click', newChat);
find('open-settings').addEventListener('click', openSettings);
find('model').addEventListener('change', (event) => {
  if (event.target.value === '') {
    openSetup();
    showModels();
    return;
  }
  model = models.find(({ id }) => id === event.target.value);
  settings.models[settings.connection.kind] = model.id;
  change({});
  composer.setModel(model, settings.think);
  showPlace();
});
addEventListener('hashchange', route);
addEventListener('visibilitychange', () => {
  // The page may be closed next, so keep what there is.
  if (document.hidden) for (const task of running.values()) save(task.chat);
  else if (engine) checkLimits();
  else if (!setup.isOpen) connect();
});

function change(values) {
  Object.assign(settings, values);
  if (settings.connection) settings.connections[settings.connection.kind] = settings.connection;
  saveSettings(settings);
  dispatchEvent(new Event('themechange'));
}

// Takes over what was changed in another tab. Otherwise the next change here would undo it.
// The model and "Think first" stay as they are, so that two tabs can be used to compare models.
watchSettings(async () => {
  const before = JSON.stringify(settings.connection);
  const latest = loadSettings();
  Object.assign(settings, latest, { think: settings.think, models: { ...latest.models, ...settings.models } });
  dispatchEvent(new Event('themechange'));
  if (JSON.stringify(settings.connection) === before) return;
  const waiting = setup.isOpen && !engine;
  await connect();
  if (waiting && engine && setup.isOpen) closeSetup();
});

// ---------------------------------------------------------------- the connection

let connecting = new AbortController(); // The app starts as if a first try were running.
let retryTimer = null;

/** `first` is true when the app starts. Only then may the set-up screen open by itself. */
async function connect({ first = false } = {}) {
  clearTimeout(retryTimer);
  connecting?.abort();
  const controller = new AbortController();
  connecting = controller;
  const late = setTimeout(() => controller.abort(new EngineError('unreachable', 'The model server is taking too long to answer.')), 15000);
  const connection = settings.connection ?? settings.connections.ollama ?? { kind: 'ollama', url: '' };
  const candidate = createEngine(connection);
  try {
    const found = await candidate.models(controller.signal);
    if (connecting !== controller) return;
    if (!found.length) throw new EngineError('no-model', 'There is no model yet. Download one to start.');
    if (!settings.connection) change({ connection });
    connected(candidate, found);
  } catch (error) {
    if (connecting !== controller) return;
    const known = [error, controller.signal.reason].find((reason) => reason instanceof EngineError);
    disconnected(known ?? new EngineError('failed', 'The model server sent something unexpected.'), first);
  } finally {
    clearTimeout(late);
  }
}

function connected(readyEngine, readyModels) {
  clearTimeout(retryTimer);
  connecting = null;
  engine = readyEngine;
  models = readyModels;
  quota = null;
  reserve = undefined;
  model = pick(models, engine.kind);
  settings.models[engine.kind] = model.id;
  change({});
  showModels();
  showBanner(null);
  composer.setModel(model, settings.think);
  showPlace();
  checkLimits();
}

/** The model used last, or else one that can run code and, with Ollama, is on this computer. */
function pick(from, kind) {
  return from.find(({ id }) => id === settings.models[kind]) ?? from.find(({ tools, remote }) => tools && (!remote || kind === 'openrouter')) ?? from[0];
}

/** Finds a model on this computer to stand in for an online one, or null. */
async function findSpare() {
  const spare = createEngine({ kind: 'ollama', url: settings.connections.ollama?.url });
  const found = await spare.models(AbortSignal.timeout(8000)).catch(() => []);
  const chosen = pick(found.filter(({ remote }) => !remote), 'ollama');
  if (!chosen) return null;
  if (settings.connection?.kind !== 'ollama' && settings.models.ollama !== chosen.id) {
    settings.models.ollama = chosen.id;
    change({ connections: { ...settings.connections, ollama: { kind: 'ollama', url: spare.url } } });
  }
  // A memory size chosen for a large online model can be far too much for this computer.
  const sizes = [settings.context, 0].map((context) => contextSize({ context }, spare, chosen, computer.memoryGB));
  return { engine: spare, model: chosen, think: settings.think && chosen.thinks, context: Math.min(...sizes) };
}

/** Finds out how much an online model can still be used today, and what comes after that. */
async function checkLimits() {
  const asked = engine;
  if (asked.kind !== 'openrouter') return;
  const [left, spare] = await Promise.all([asked.quota(AbortSignal.timeout(10000)).catch(() => null), findSpare()]);
  if (asked !== engine) return;
  quota = left ?? quota;
  reserve = spare?.model.id ?? '';
  showPlace();
}

/** The line under the message box: where the model runs, and how much it can be used. */
function showPlace() {
  find('place').replaceChildren(...(model ? describePlace() : []));
}

function describePlace() {
  if (engine.kind === 'custom') return [`Runs on the server at ${new URL(engine.url).host}.`];
  if (engine.kind === 'ollama' && !model.remote) return ['Runs on your computer, without limits.'];
  let limits = 'The free requests per day are limited.';
  if (engine.kind === 'ollama') limits = 'This model runs on Ollama’s computers, which have limits.';
  else if (quota) limits = quota.left ? `${quota.left} of ${count(quota.limit, 'free request')} left today.` : 'Today’s free requests are used up.';
  const next = engine.kind === 'ollama' ? pick(models.filter(({ remote }) => !remote), 'ollama')?.id ?? '' : reserve;
  if (next === undefined) return [limits];
  if (!next) return [limits, ' ', h('button.link', { type: 'button', onclick: () => openSetup({ spare: true }) }, 'Get a model without limits')];
  return [`${limits} ${quota?.left === 0 ? `${next} on your computer answers until they come back.` : `Then ${next} on your computer takes over.`}`];
}

function disconnected(error, first) {
  connecting = null;
  engine = null;
  model = null;
  models = [];
  showModels();
  showPlace();
  composer.setModel(null, settings.think);
  showBanner(error);
  if (first && (!settings.connection || error.kind === 'no-model')) openSetup();
  else retryTimer = setTimeout(() => { if (!document.hidden && !setup.isOpen) connect(); }, 5000);
}

function showModels() {
  const local = settings.connection?.kind === 'ollama';
  const options = models.map(({ id, name }) => h('option', { value: id }, name));
  if (!options.length) options.push(h('option', { value: 'none' }, 'No model yet'));
  options.push(h('option', { value: '' }, local && models.length ? 'Get another model…' : 'Choose where the model runs…'));
  find('model').replaceChildren(...options);
  find('model').value = model?.id ?? 'none';
}

function showBanner(error) {
  const banner = find('banner');
  banner.hidden = !error;
  if (!error) return banner.replaceChildren();
  if (banner.dataset.message === error.message && banner.children.length) return;
  banner.dataset.message = error.message;
  const { connection, connections, models: { ollama: spare } } = settings;
  const useSpare = () => {
    change({ connection: connections.ollama });
    connect();
  };
  const buttons = [['Try again', () => connect()], ['Change the connection', () => openSetup()]];
  if (connection?.kind === 'openrouter' && connections.ollama && spare) buttons.splice(1, 0, [`Use ${spare} on your computer`, useSpare]);
  banner.replaceChildren(h('p', null, error.message), ...buttons.map(([text, onclick]) => h('button.button', { type: 'button', onclick }, text)));
}

/** With `spare`, only for a model on this computer that stands in for the online one. */
function openSetup({ spare = false } = {}) {
  sidebar.close();
  find('chat').hidden = true;
  const { connection, connections } = settings;
  setup.show({ connection, known: connections, computer, canClose: Boolean(engine || heads.length), spare: spare && connection?.kind !== 'ollama' });
}

function closeSetup() {
  setup.hide();
  find('chat').hidden = false;
  if (!engine && !connecting) connect();
  focusComposer();
}

function openSettings() {
  const size = model && contextSize({ ...settings, context: 0 }, settings.connection, model, computer.memoryGB);
  dialog.open({ size, chats: heads.length });
}

// ---------------------------------------------------------------- chats

async function route() {
  const id = location.hash.slice(1);
  if (id === (chat?.id ?? '')) return;
  let next = null;
  if (id) {
    next = running.get(id)?.chat ?? (await store.get(id).catch(() => undefined));
    if (next) await settle(next);
    if (location.hash.slice(1) !== id) return; // Another chat was chosen in the meantime.
    if (!next) {
      history.replaceState(null, '', ' ');
      toast('That chat is no longer here.');
    }
  }
  showChat(next ?? null);
}

/** Goes to the first screen, and at once, so that a message sent now cannot end up in the chat that was open. */
function leaveChat({ forGood = false } = {}) {
  if (forGood) history.replaceState(null, '', ' ');
  else history.pushState(null, '', ' ');
  showChat(null);
}

/** A reply that was being written when its page went away is marked as stopped. */
async function settle(loaded) {
  const last = loaded.messages.at(-1);
  if (last?.status !== 'running' || running.has(loaded.id)) return;
  if (await isLocked(loaded.id)) {
    last.elsewhere = true;
    awaitOther(loaded.id);
    return;
  }
  last.status = 'stopped';
  last.note = 'closed';
  if (last.check?.state === 'testing') last.check.state = 'untested';
  if (last.check?.state === 'fixing') Object.assign(last.check, { state: 'failed', repairStopped: true });
}

function showChat(next) {
  chat = next;
  panel.close();
  if (setup.isOpen && (chat || engine)) closeSetup();
  view.show(chat);
  showState();
  focusComposer();
}

/** Everything around the messages that depends on which chat is open and what is running. */
function showState() {
  sidebar.show(heads, chat?.id, running.keys());
  composer.setBusy(running.has(chat?.id));
  document.title = chat ? `${chat.title} – Second Look` : 'Second Look';
  heading.textContent = chat?.title ?? '';
  heading.hidden = !chat; // The first screen has a heading of its own.
}

function newChat() {
  sidebar.close();
  if (chat || location.hash) leaveChat();
  else if (setup.isOpen && engine) closeSetup();
  else focusComposer();
}

function focusComposer() {
  // On a phone this would bring up the keyboard and cover half of the chat.
  if (matchMedia('(pointer: coarse)').matches || setup.isOpen) return;
  const now = document.activeElement;
  if (now?.matches('input, textarea') && now.offsetParent) return; // Someone is typing there.
  composer.focus();
}

let warned = false;

async function save(target) {
  const { id, title, created, updated } = target;
  heads = [{ id, title, created, updated }, ...heads.filter((head) => head.id !== id)].sort((a, b) => b.updated - a.updated);
  try {
    await store.put(target);
    tabs.postMessage({ changed: id });
  } catch (error) {
    if (!warned) toast(`This chat could not be saved: ${error?.name === 'QuotaExceededError' ? 'the browser has no room left' : error?.message ?? 'unknown problem'}.`);
    warned = true;
  }
}

async function renameChat(id, title) {
  heads = heads.map((head) => (head.id === id ? { ...head, title } : head));
  if (chat?.id === id) chat.title = title;
  showState(); // Before it is saved, or the old title would come back for a moment.
  const target = running.get(id)?.chat ?? (chat?.id === id ? chat : await store.get(id));
  if (!target) return;
  target.title = title;
  await save(target);
}

async function removeChat(id) {
  const task = running.get(id);
  task?.controller.abort();
  await task?.done;
  const target = chat?.id === id ? chat : await store.get(id);
  await store.remove(id);
  heads = heads.filter((head) => head.id !== id);
  tabs.postMessage({ changed: id });
  if (chat?.id === id) leaveChat({ forGood: true });
  else showState();
  if (target) {
    toast(`“${target.title}” was deleted.`, {
      label: 'Undo',
      async run() {
        await save(target);
        showState();
        location.hash = id;
      },
    });
  }
}

async function clearChats() {
  const tasks = [...running.values()];
  for (const task of tasks) task.controller.abort();
  await Promise.all(tasks.map((task) => task.done));
  await store.clear();
  heads = [];
  tabs.postMessage({ changed: 'all' });
  if (chat) leaveChat({ forGood: true });
  else showState();
  toast('All chats were deleted.');
}

// ---------------------------------------------------------------- asking and answering

/** Has a page fixed. `html` is the page as it is now. */
function fixPage(html, problems) {
  send({ text: askForFix(problems), files: [], images: [], fix: { html, problems } });
}

/**
 * `fix` is there when a page is to be fixed: { html, problems }.
 * Returns false when the message cannot be sent, so that it stays in the box.
 */
function send({ text, files, images, fix }) {
  if (!canAnswer()) return false;
  closeUndo(); // It would take this message away as well.
  if (!chat) {
    const now = Date.now();
    chat = { id: newId(), title: makeTitle(text || files[0]?.name || 'Picture'), created: now, updated: now, messages: [] };
    history.pushState(null, '', `#${chat.id}`);
    view.show(chat);
    focusComposer();
  }
  chat.messages.push({ id: newId(), role: 'user', text, files, images, ...(fix && { fix }) });
  view.refresh(chat.messages.at(-1));
  respond();
  return true;
}

function canAnswer() {
  const last = chat?.messages.at(-1);
  if (running.has(chat?.id)) toast('Wait for the answer, or stop it first.');
  else if (last?.elsewhere) toast('This chat is being answered in another tab.');
  else if (engine) return true;
  else if (connecting) toast('Still connecting to the model. Try again in a moment.');
  else openSetup();
  return false;
}

function editMessage(message, text) {
  if (!canAnswer()) return false;
  const at = chat.messages.indexOf(message);
  replaceFrom(at, [{ ...message, id: newId(), text, fix: undefined }]); // Now it says something else.
  return true;
}

function retryReply(reply) {
  if (canAnswer()) replaceFrom(chat.messages.indexOf(reply), []);
}

let closeUndo = () => {};

/** Puts `messages` in place of everything from `at` on, and asks the model to answer. */
function replaceFrom(at, messages) {
  closeUndo();
  const target = chat;
  const before = target.messages;
  target.messages = [...before.slice(0, at), ...messages];
  panel.close();
  view.show(target);
  respond();
  if (!before.slice(at).some((message) => message.role === 'assistant' && textOf(message))) return;
  closeUndo = toast('The old answer was replaced.', {
    label: 'Undo',
    async run() {
      const task = running.get(target.id);
      task?.controller.abort();
      await task?.done;
      target.messages = before;
      await save(target);
      if (chat === target) view.show(target);
      showState();
    },
  });
}

function respond() {
  const target = chat;
  const reply = newReply(model);
  const controller = new AbortController();
  target.messages.push(reply);
  target.updated = Date.now();
  const task = { chat: target, reply, controller };
  running.set(target.id, task);
  task.done = write(task, { engine, model, think: settings.think && model.thinks });
  view.toEnd();
  view.refresh(reply);
  showState();
}

async function write({ chat: target, reply, controller }, { engine: used, model: usedModel, think }) {
  const release = lock(target.id);
  const saving = setInterval(() => save(target), 2000);
  const { fix } = target.messages.at(-2);
  const limited = used.kind === 'openrouter' || usedModel.remote;
  save(target).then(showState);
  await answer({
    engine: used,
    model: usedModel,
    think,
    reply,
    history: target.messages.slice(0, -1),
    instructions: settings.instructions,
    context: contextSize(settings, { kind: used.kind }, usedModel, computer.memoryGB),
    limited,
    signal: controller.signal,
    run: (code, signal) => runner.run(code, signal),
    test: settings.testPages || fix ? (html, signal) => testPage(html, { signal }) : undefined,
    // Only from online to this computer, never the other way: what is written here must not leave it unasked.
    spare: limited ? findSpare : undefined,
    onChange: () => view.refresh(reply),
  });
  clearInterval(saving);
  target.updated = Date.now();
  await save(target);
  running.delete(target.id);
  release();
  view.refresh(reply);
  if (chat === target) panel.update(reply.id, view.pageOf(reply)?.html, fix?.html);
  showState();
  if (chat === target) find('announcer').textContent = reply.status === 'error' ? 'There was a problem.' : 'The answer is finished.';
  if (reply.error?.kind === 'unreachable') connect();
  else if (engine === used) checkLimits();
}

// ---------------------------------------------------------------- other tabs

/** Tells other tabs that this one is writing in a chat. Returns a function that ends it. */
function lock(id) {
  let release = () => {};
  const held = new Promise((resolve) => { release = resolve; });
  navigator.locks?.request(`second-look-${id}`, () => held).catch(() => {});
  return release;
}

async function isLocked(id) {
  const { held = [] } = (await navigator.locks?.query().catch(() => null)) ?? {};
  return held.some(({ name }) => name === `second-look-${id}`);
}

const awaited = new Set();
let outdated = null;

/** The lock comes free when the other tab has finished, or when it was closed. */
async function awaitOther(id) {
  if (awaited.has(id)) return;
  awaited.add(id);
  await navigator.locks.request(`second-look-${id}`, () => {}).catch(() => {});
  awaited.delete(id);
  await reload(id);
}

/** Shows the open chat again after another tab has changed it, or as soon as nothing is being edited in it. */
async function reload(id) {
  const isFree = () => chat?.id === id && !running.has(id) && !view.editing;
  if (chat?.id === id && view.editing) outdated = id;
  if (!isFree()) return;
  outdated = null;
  const latest = await store.get(id).catch(() => undefined);
  if (latest) await settle(latest);
  if (!isFree()) return;
  if (!latest) {
    leaveChat({ forGood: true });
    return;
  }
  chat = latest;
  view.show(chat);
  showState();
}

tabs.addEventListener('message', async ({ data }) => {
  heads = await store.list().catch(() => heads);
  showState();
  if (chat && (data.changed === chat.id || data.changed === 'all')) await reload(chat.id);
});

// ---------------------------------------------------------------- start

async function start() {
  showChat(null);
  try {
    computer = await (await fetch('system')).json();
  } catch {
    computer.memoryGB = navigator.deviceMemory ?? 0; // Served by something other than server.js.
  }
  store = await openStore();
  if (!store.saves) toast('This browser window does not keep chats. They are gone once it is closed.');
  heads = await store.list().catch(() => []);
  showState();
  await Promise.all([route(), connect({ first: true })]);
}

start();

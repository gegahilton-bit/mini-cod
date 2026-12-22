// What the user has chosen. Kept in the browser, on this computer only.

const KEY = 'second-look';

const DEFAULTS = {
  connection: null, // The one in use: { kind: 'ollama' | 'openrouter' | 'custom', url, key }
  connections: {}, // The last one of each kind, so that it is easy to go back, and Ollama can stand in.
  models: {}, // The model last used with each kind of connection.
  think: false,
  context: 0, // In tokens. 0 lets the app choose.
  instructions: '',
  testPages: true,
  theme: 'system',
};

export function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {
    // Unreadable or blocked storage. The defaults are fine.
  }
  const settings = { ...DEFAULTS, models: {}, connections: {} };
  for (const [key, value] of Object.entries(DEFAULTS)) {
    const same = key === 'connection' ? typeof saved[key]?.kind === 'string' : typeof saved[key] === typeof value && saved[key] !== null;
    if (same) settings[key] = saved[key];
  }
  if (settings.connection) settings.connections[settings.connection.kind] = settings.connection;
  return settings;
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** Calls `changed()` after another tab has saved different settings. */
export function watchSettings(changed) {
  addEventListener('storage', ({ key }) => { if (key === KEY) changed(); });
}

/** How much the model takes in at once, in tokens. */
export function contextSize({ context }, { kind }, model, memoryGB) {
  let size = context;
  if (!size) {
    if (kind === 'openrouter' || model.remote) size = 65536;
    else size = memoryGB && memoryGB < 12 ? 8192 : 16384;
  }
  // Other servers fix the size themselves. Without word from them, assume a small one.
  const most = model.context || (kind === 'custom' && !context ? 8192 : Infinity);
  return Math.max(2048, Math.min(size, most));
}

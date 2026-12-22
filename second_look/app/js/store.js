// Chats are kept in the browser's own database, on this computer only.
// `heads` has what the list needs, so that opening the app does not load every chat.

const NAME = 'second-look';

/** Falls back to keeping chats in memory where the browser has no storage. `saves` tells which it is. */
export async function openStore() {
  const store = new DiskStore();
  try {
    await store.list();
    return store;
  } catch {
    return new MemoryStore();
  }
}

const byDate = (a, b) => b.updated - a.updated;
const headOf = ({ id, title, created, updated }) => ({ id, title, created, updated });
const mentions = (chat, words) => {
  const text = [chat.title, ...chat.messages.flatMap((message) => message.text ?? message.parts.map((part) => (part.type === 'text' ? part.text : '')))].join('\n').toLowerCase();
  return words.every((word) => text.includes(word));
};
const wordsOf = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

class DiskStore {
  saves = true;
  #database = null;

  async list() {
    const heads = await this.#run('readonly', (transaction) => transaction.objectStore('heads').getAll());
    return heads.sort(byDate);
  }

  get(id) {
    return this.#run('readonly', (transaction) => transaction.objectStore('chats').get(id));
  }

  async put(chat) {
    await this.#run('readwrite', (transaction) => {
      transaction.objectStore('chats').put(chat);
      return transaction.objectStore('heads').put(headOf(chat));
    });
  }

  async remove(id) {
    await this.#run('readwrite', (transaction) => {
      transaction.objectStore('chats').delete(id);
      return transaction.objectStore('heads').delete(id);
    });
  }

  async clear() {
    await this.#run('readwrite', (transaction) => {
      transaction.objectStore('chats').clear();
      return transaction.objectStore('heads').clear();
    });
  }

  /** The ids of all chats with every one of the words in them. */
  async search(text) {
    const words = wordsOf(text);
    const found = new Set();
    await this.#run('readonly', (transaction) => {
      const request = transaction.objectStore('chats').openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (mentions(cursor.value, words)) found.add(cursor.key);
        cursor.continue();
      };
    });
    return found;
  }

  async #run(mode, work, again = true) {
    this.#database ??= open();
    let database;
    try {
      database = await this.#database;
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(['heads', 'chats'], mode);
        const request = work(transaction);
        transaction.oncomplete = () => resolve(request?.result);
        transaction.onabort = transaction.onerror = () => reject(transaction.error);
      });
    } catch (error) {
      // The browser may close the database, for example when site data is cleared.
      this.#database = null;
      if (again && error?.name === 'InvalidStateError') return this.#run(mode, work, false);
      throw error;
    }
  }
}

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('heads', { keyPath: 'id' });
      request.result.createObjectStore('chats', { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('The database is in use by an older version of the app.'));
  });
}

export class MemoryStore {
  saves = false;
  #chats = new Map();

  async list() {
    return [...this.#chats.values()].map(headOf).sort(byDate);
  }

  async get(id) {
    return structuredClone(this.#chats.get(id));
  }

  async put(chat) {
    this.#chats.set(chat.id, structuredClone(chat));
  }

  async remove(id) {
    this.#chats.delete(id);
  }

  async clear() {
    this.#chats.clear();
  }

  async search(text) {
    const words = wordsOf(text);
    return new Set([...this.#chats.values()].filter((chat) => mentions(chat, words)).map((chat) => chat.id));
  }
}

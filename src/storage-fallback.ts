/**
 * Web storage that keeps the app usable where the browser refuses it.
 *
 * Several in-app browsers (the webviews inside social and chat apps), private
 * modes and locked-down devices deny localStorage, sessionStorage or IndexedDB.
 * Every local game is stored in IndexedDB, so a refusal used to end at
 * "Couldn't open chess". Here a refused store is replaced by one in page memory
 * before any entry code runs: the page works, and nothing outlives the tab.
 */

/** A Storage held in page memory, for a browser that refuses web storage. */
export class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length(): number { return this.items.size; }
  clear(): void { this.items.clear(); }
  getItem(key: string): string | null { return this.items.get(String(key)) ?? null; }
  key(index: number): string | null { return [...this.items.keys()][index] ?? null; }
  removeItem(key: string): void { this.items.delete(String(key)); }
  setItem(key: string, value: string): void { this.items.set(String(key), String(value)); }
}

const PROBE_KEY = 'kamkmchess.storage-probe';

/** True when the named Storage can be read and written. Old Safari private mode throws only on write. */
function storageWorks(read: () => Storage | null | undefined): boolean {
  try {
    const storage = read();
    if (!storage) return false;
    storage.setItem(PROBE_KEY, '1');
    storage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Replaces a refused localStorage or sessionStorage with one in page memory.
 *
 * Returns the names of the stores that were replaced.
 */
export function installWebStorageFallbacks(target: Window = window): string[] {
  const replaced: string[] = [];
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    if (storageWorks(() => target[name])) continue;
    try {
      Object.defineProperty(target, name, { value: new MemoryStorage(), configurable: true, enumerable: true, writable: false });
      replaced.push(name);
    } catch {
      // A browser that also refuses the replacement keeps its own behaviour; callers already guard reads.
    }
  }
  return replaced;
}

/**
 * Resolves true when IndexedDB opens a database within the deadline.
 *
 * Some webviews leave the open request pending forever instead of failing it,
 * so a request that neither succeeds nor fails in time counts as refused.
 */
export function indexedDbWorks(factory: IDBFactory | undefined, deadlineMs = 5000): Promise<boolean> {
  if (!factory) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (works: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(works);
    };
    const timer = setTimeout(() => finish(false), deadlineMs);
    try {
      const request = factory.open(PROBE_KEY);
      request.onsuccess = () => {
        request.result.close();
        try { factory.deleteDatabase(PROBE_KEY); } catch { /* The probe database is empty either way. */ }
        finish(true);
      };
      request.onerror = () => finish(false);
      request.onblocked = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

/**
 * Makes every store the app uses available before an entry loads.
 *
 * Resolves 'memory' when at least one store had to be replaced.
 */
export async function ensureBrowserStorage(): Promise<'native' | 'memory'> {
  const replaced = installWebStorageFallbacks();
  const nativeIndexedDb = typeof indexedDB === 'undefined' ? undefined : indexedDB;
  if (!await indexedDbWorks(nativeIndexedDb)) {
    const memory = await import('fake-indexeddb');
    const globals: Record<string, unknown> = {
      indexedDB: memory.indexedDB, IDBCursor: memory.IDBCursor, IDBCursorWithValue: memory.IDBCursorWithValue,
      IDBDatabase: memory.IDBDatabase, IDBFactory: memory.IDBFactory, IDBIndex: memory.IDBIndex,
      IDBKeyRange: memory.IDBKeyRange, IDBObjectStore: memory.IDBObjectStore, IDBOpenDBRequest: memory.IDBOpenDBRequest,
      IDBRequest: memory.IDBRequest, IDBTransaction: memory.IDBTransaction, IDBVersionChangeEvent: memory.IDBVersionChangeEvent,
    };
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    replaced.push('indexedDB');
  }
  if (replaced.length === 0) return 'native';
  document.documentElement.dataset.storage = 'memory';
  console.warn(`This browser refused ${replaced.join(', ')}; this tab keeps its games in memory only.`);
  return 'memory';
}

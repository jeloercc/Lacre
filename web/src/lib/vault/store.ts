// Where the vault keeps its data. Everything stored is ciphertext or public data, and everything read back
// is untrusted (another tab or a page script may have written it), so the vault parses it strictly.
// Writes are compare-and-set: a record is replaced only if it still holds what the caller read (two tabs).
import { VaultError } from "./errors.ts";

export interface StoredRecord {
  readonly id: string;
  readonly value: unknown;
}

export interface VaultStore {
  getMeta(): Promise<unknown>;
  /** Writes the vault's metadata once; ALREADY_EXISTS if there is some. */
  createMeta(meta: unknown): Promise<void>;
  getRecord(id: string): Promise<unknown>;
  listRecords(): Promise<readonly StoredRecord[]>;
  /** Writes `value` only if the record still equals `expected` (`undefined`: must not exist yet); else CONFLICT. */
  putRecord(id: string, value: unknown, expected: unknown): Promise<void>;
  /** Deletes only if the record still equals `expected`; else CONFLICT. */
  deleteRecord(id: string, expected: unknown): Promise<void>;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** In memory, for tests. Values are stored as copies, like IndexedDB's structured clone. */
export class MemoryVaultStore implements VaultStore {
  #meta: unknown = undefined;
  readonly #records = new Map<string, unknown>();
  #beforeWrite: (() => Promise<void> | void) | undefined;

  async getMeta(): Promise<unknown> {
    return copy(this.#meta);
  }

  async createMeta(meta: unknown): Promise<void> {
    if (this.#meta !== undefined) throw new VaultError("ALREADY_EXISTS");
    this.#meta = copy(meta);
  }

  async getRecord(id: string): Promise<unknown> {
    return copy(this.#records.get(id));
  }

  async listRecords(): Promise<readonly StoredRecord[]> {
    return [...this.#records.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, value]) => ({ id, value: copy(value) }));
  }

  async putRecord(id: string, value: unknown, expected: unknown): Promise<void> {
    await this.#runBeforeWrite();
    if (!same(this.#records.get(id), expected)) throw new VaultError("CONFLICT");
    this.#records.set(id, copy(value));
  }

  async deleteRecord(id: string, expected: unknown): Promise<void> {
    await this.#runBeforeWrite();
    if (!same(this.#records.get(id), expected)) throw new VaultError("CONFLICT");
    this.#records.delete(id);
  }

  /** Test helpers: simulate tampering, or another tab writing in between. */
  async replaceMetaForTest(meta: unknown): Promise<void> {
    this.#meta = copy(meta);
  }

  async replaceRecordForTest(id: string, value: unknown): Promise<void> {
    this.#records.set(id, copy(value));
  }

  beforeNextWriteForTest(hook: () => Promise<void> | void): void {
    this.#beforeWrite = hook;
  }

  async #runBeforeWrite(): Promise<void> {
    const hook = this.#beforeWrite;
    this.#beforeWrite = undefined;
    await hook?.();
  }
}

const DB_NAME = "lacre-vault";
const DB_VERSION = 1;
const META = "meta";
const RECORDS = "records";
const META_KEY = "vault";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new VaultError("CONFLICT"));
    tx.onerror = () => reject(tx.error);
  });
}

/** IndexedDB in the browser. Covered by the Playwright test (task 10); Node has no IndexedDB. */
export class IndexedDbVaultStore implements VaultStore {
  #db: Promise<IDBDatabase> | undefined;

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(META);
        req.result.createObjectStore(RECORDS);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.#db;
  }

  async getMeta(): Promise<unknown> {
    const db = await this.#open();
    return request(db.transaction(META).objectStore(META).get(META_KEY));
  }

  async createMeta(meta: unknown): Promise<void> {
    const db = await this.#open();
    const tx = db.transaction(META, "readwrite");
    const store = tx.objectStore(META);
    const existing = await request(store.get(META_KEY));
    if (existing !== undefined) {
      tx.abort();
      throw new VaultError("ALREADY_EXISTS");
    }
    store.put(meta, META_KEY);
    await done(tx);
  }

  async getRecord(id: string): Promise<unknown> {
    const db = await this.#open();
    return request(db.transaction(RECORDS).objectStore(RECORDS).get(id));
  }

  async listRecords(): Promise<readonly StoredRecord[]> {
    const db = await this.#open();
    const store = db.transaction(RECORDS).objectStore(RECORDS);
    const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
    return keys.map((key, i) => ({ id: String(key), value: values[i] }));
  }

  async putRecord(id: string, value: unknown, expected: unknown): Promise<void> {
    await this.#compareAndSet(id, expected, (store) => store.put(value, id));
  }

  async deleteRecord(id: string, expected: unknown): Promise<void> {
    await this.#compareAndSet(id, expected, (store) => store.delete(id));
  }

  /** Read, compare and write in one readwrite transaction, so another tab can't write in between. */
  async #compareAndSet(id: string, expected: unknown, write: (store: IDBObjectStore) => void): Promise<void> {
    const db = await this.#open();
    const tx = db.transaction(RECORDS, "readwrite");
    const store = tx.objectStore(RECORDS);
    const current = await request(store.get(id));
    if (!same(current, expected)) {
      tx.abort();
      throw new VaultError("CONFLICT");
    }
    write(store);
    await done(tx);
  }
}

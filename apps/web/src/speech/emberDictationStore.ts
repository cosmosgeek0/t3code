import type { Checkpoint } from "./emberLiveTranscript";

/**
 * The in-flight take lives on this device. Only its header is read on opening a draft.
 * PCM pages use the worklet's 16 kHz mono format and are never rewritten on each append.
 */
export type SavedTake = {
  readonly id: string;
  readonly owner: string;
  readonly grant: string;
  readonly updated: number;
  readonly samples: number;
  readonly checkpoint?: Checkpoint;
  readonly nativeText?: string;
  /** On uncertain insertion, only offer recovery to the still-unchanged draft. */
  readonly beforeInsert?: string | null;
};

type Page = Float32Array<ArrayBuffer>;

const day = 24 * 60 * 60 * 1_000;
const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);
let database: Promise<IDBDatabase> | undefined;

let flushDraft = () => true;

/** Keep the audio until the composer's normally debounced write has run. */
export function bindDictationFlush(flush: () => boolean) {
  flushDraft = flush;
}

export const flushDictationDraft = () => flushDraft();

function drop(transaction: IDBTransaction, id: string) {
  transaction.objectStore("takes").delete(id);
  transaction.objectStore("pages").delete(range(id));
}

function open() {
  if (database) return database;
  const connecting = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("t3code:dictation-recovery", 1);
    request.onupgradeneeded = () => {
      const takes = request.result.createObjectStore("takes", { keyPath: "id" });
      takes.createIndex("owner", "owner");
      takes.createIndex("updated", "updated");
      request.result.createObjectStore("pages");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const forget = () => {
        database = undefined;
        db.close();
      };
      db.onversionchange = forget;
      db.onclose = forget;
      const tx = db.transaction(["takes", "pages"], "readwrite");
      const expired = tx
        .objectStore("takes")
        .index("updated")
        .getAllKeys(IDBKeyRange.upperBound(Date.now() - day));
      expired.onsuccess = () => {
        for (const id of expired.result) drop(tx, String(id));
      };
      resolve(db);
    };
  });
  database = connecting.catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}

async function transact<T>(mode: IDBTransactionMode, run: (tx: IDBTransaction) => () => T) {
  const tx = (await open()).transaction(["takes", "pages"], mode);
  const read = run(tx);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  return read();
}

export function saveTake(take: SavedTake, page?: Page) {
  return transact("readwrite", (tx) => {
    if (page) tx.objectStore("pages").put(page, [take.id, take.samples - page.length]);
    tx.objectStore("takes").put(take);
    return () => {};
  });
}

export function forgetTake(id: string) {
  return transact("readwrite", (tx) => {
    drop(tx, id);
    return () => {};
  });
}

export function savedTakes(owner: string) {
  return transact("readonly", (tx) => {
    const request: IDBRequest<SavedTake[]> = tx.objectStore("takes").index("owner").getAll(owner);
    return () => request.result.sort((a, b) => b.updated - a.updated);
  });
}

export function readTake(take: SavedTake) {
  return transact("readonly", (tx) => {
    const info: IDBRequest<SavedTake | undefined> = tx.objectStore("takes").get(take.id);
    const audio: IDBRequest<Page[]> = tx.objectStore("pages").getAll(range(take.id));
    return () => {
      const saved = info.result;
      if (
        !saved ||
        saved.owner !== take.owner ||
        saved.grant !== take.grant ||
        saved.samples !== audio.result.reduce((count, page) => count + page.length, 0)
      ) {
        throw new Error("This recording is incomplete or no longer available.");
      }
      return { saved, pages: audio.result };
    };
  });
}

// Large gallery drafts belong in IndexedDB, not localStorage. They survive the email-confirmation
// trip and are removed only after the profile and gallery have both saved.
const NAME = "cherishly-gallery-draft";
const STORE = "files";
const KEY = "profile";

type Draft = { images: File[]; videos: File[] };

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    let value: T;
    work(transaction.objectStore(STORE), (result) => { value = result; });
    transaction.oncomplete = () => { db.close(); resolve(value); };
    transaction.onerror = () => { db.close(); reject(transaction.error); };
  });
}

export async function readMediaDraft(): Promise<Draft | null> {
  if (typeof indexedDB === "undefined") return null;
  return transact("readonly", (store, done) => {
    const request = store.get(KEY);
    request.onsuccess = () => {
      const value = request.result as Draft | undefined;
      done(value && Array.isArray(value.images) && Array.isArray(value.videos) ? value : null);
    };
  });
}

export async function writeMediaDraft(draft: Draft | null): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await transact<void>("readwrite", (store, done) => {
    if (draft) store.put(draft, KEY);
    else store.delete(KEY);
    done();
  });
}

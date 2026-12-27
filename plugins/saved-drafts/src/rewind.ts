const DATABASE_NAME = "t3code:rewind-copies";
const STORE_NAME = "copies";
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "commandId" });
    });
    request.addEventListener("success", () => {
      const db = request.result;
      const forget = () => (database = undefined);
      db.addEventListener("close", forget);
      db.addEventListener("versionchange", () => {
        forget();
        db.close();
      });
      resolve(db);
    });
    request.addEventListener("error", () => reject(request.error));
    request.addEventListener("blocked", () =>
      reject(new Error("Storage is in use by another tab.")),
    );
  });
  database = opening;
  // The next use tries again, because the user may have allowed site data since.
  opening.catch(() => (database = undefined));
  return opening;
}

/** Longer than saving a message with large files takes. */
const ANSWER_TIMEOUT_MS = 10_000;

/**
 * Resolves once the transaction is complete, not when its request succeeds. Rejects when storage
 * does not answer in time, though what was asked can still happen later.
 */
export async function inStore<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A> | void,
): Promise<A | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Storage did not answer.")), ANSWER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([runInStore(mode, use), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function runInStore<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A> | void,
): Promise<A | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode, { durability: "strict" });
    const request = use(transaction.objectStore(STORE_NAME));
    transaction.addEventListener("complete", () => resolve(request?.result));
    transaction.addEventListener("abort", () => reject(transaction.error));
  });
}

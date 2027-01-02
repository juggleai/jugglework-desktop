// Only scope IDs, a non-exportable CryptoKey and authenticated ciphertext cross
// the IDB boundary. Never substitute localStorage or a serialized key.
type Database = "jugglework-sound-history" | "jugglework-music-history";
const table = "projects";
const encoder = new TextEncoder();
type Row = { key: CryptoKey; revision: number; iv?: Uint8Array<ArrayBuffer>; ciphertext?: ArrayBuffer };

function open(database: Database) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (globalThis.isSecureContext !== true || !globalThis.crypto?.subtle) throw Error("secure_storage_unavailable");
    const request = indexedDB.open(database, 1);
    let blocked = false;
    request.onblocked = () => { blocked = true; reject(Error("storage_blocked")); };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => request.result.createObjectStore(table);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

// Do not await crypto inside a transaction: compare and replace synchronously
// in the get callback, and acknowledge the write only after transaction commit.
async function access(database: Database, scope: string, update?: (current?: Row) => Row | undefined) {
  const db = await open(database);
  try {
    return await new Promise<Row | undefined>((resolve, reject) => {
      const tx = db.transaction(table, update ? "readwrite" : "readonly");
      const store = tx.objectStore(table);
      const read = store.get(scope);
      let result: Row | undefined;
      tx.onabort = () => reject(tx.error ?? Error("storage_aborted"));
      tx.oncomplete = () => resolve(result);
      read.onsuccess = () => {
        try {
          result = read.result;
          const next = update?.(result);
          if (next) store.put(next, scope);
        } catch { tx.abort(); } // Some containers cannot structured-clone CryptoKey.
      };
    });
  } finally { db.close(); }
}

function params(database: Database, scope: string, revision: number, iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([database, 1, scope, revision])) };
}

export async function openHistory(database: Database, scope: string) {
  let row = await access(database, scope);
  if (row === undefined) {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    // Two panels can open an empty project concurrently. Only install the first
    // key, then verify that the container can actually round-trip a CryptoKey.
    await access(database, scope, current => current === undefined ? { key, revision: 0 } : undefined);
    row = await access(database, scope);
  }
  if (!row || row.key?.extractable !== false || row.key.algorithm.name !== "AES-GCM" ||
      !row.key.usages.includes("encrypt") || !row.key.usages.includes("decrypt")) throw Error("invalid_key");
  const { key, revision, iv, ciphertext } = row;
  let history: unknown;
  if (revision !== 0 || iv !== undefined || ciphertext !== undefined) {
    if (!Number.isSafeInteger(revision) || revision < 1 || iv?.byteLength !== 12 || !ciphertext) throw Error("invalid_record");
    const clear = await crypto.subtle.decrypt(params(database, scope, revision, iv), key, ciphertext);
    history = JSON.parse(new TextDecoder().decode(clear));
  }
  let expected = revision;
  return { history, get revision() { return expected; }, async save(next: number, data: unknown) {
    const base = expected;
    if (next <= base) return false;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(params(database, scope, next, iv), key, encoder.encode(JSON.stringify(data)));
    const previous = await access(database, scope, current => current?.revision === base ? { key, revision: next, iv, ciphertext } : undefined);
    if (previous?.revision !== base) return false;
    expected = next;
    return true;
  } };
}

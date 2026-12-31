type Design = { revision: number; project: unknown };
const storeName = "projects";

class DesignStorageError extends Error {}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("jugglework.design", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new DesignStorageError("设计存储正在升级，请关闭其他设计窗口后重试。"));
    };
  });
}

async function transact<T>(
  scope: string,
  mode: "readonly" | "readwrite",
  operation: (current: Design | null, store: IDBObjectStore) => T,
): Promise<T> {
  let db: IDBDatabase | undefined;
  try {
    db = await openDatabase();
    const tx = db.transaction(storeName, mode);
    return await new Promise<T>((resolve, reject) => {
      const store = tx.objectStore(storeName);
      const read = store.get(scope);
      let result: T;
      let failure: unknown;
      read.onsuccess = () => {
        try {
          // Keep the revision check and write in the same active transaction.
          result = operation(read.result ?? null, store);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error);
    });
  } catch (error) {
    if (error instanceof DesignStorageError) throw error;
    if (error instanceof DOMException && error.name === "QuotaExceededError") {
      throw new Error("本机存储空间不足，请释放空间后重新保存设计。", { cause: error });
    }
    if (error instanceof DOMException && error.name === "DataCloneError") {
      throw new Error("设计中包含无法保存的数据，请检查设计内容。", { cause: error });
    }
    const action = mode === "readonly" ? "读取" : "保存";
    throw new Error(`无法${action}设计，请检查本机存储权限后重试。`, { cause: error });
  } finally {
    db?.close();
  }
}

export function loadDesign(scope: string): Promise<Design | null> {
  return transact(scope, "readonly", current => current);
}

export async function saveDesign(scope: string, expectedRevision: number, project: unknown): Promise<number> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision === Number.MAX_SAFE_INTEGER) {
    throw new DesignStorageError("设计版本号无效，请重新加载后重试。");
  }
  return transact(scope, "readwrite", (current, store) => {
    if ((current ? current.revision : 0) !== expectedRevision) {
      throw new DesignStorageError("设计版本冲突，请重新加载最新设计后再保存。");
    }
    const revision = expectedRevision + 1;
    store.put({ revision, project }, scope);
    return revision;
  });
}

import { QUEUE_STORE, SHARE_DB_NAME, SHARE_DB_VERSION, SHARE_STORE } from "./share-target";

export type QueueState = "waiting" | "uploading" | "saved" | "duplicate" | "failed";

export interface QueueItem {
  id: string;
  name: string;
  size: number;
  type: string;
  state: QueueState;
  percent: number;
  error?: string;
  sha256?: string;
  uploadId?: string;
  assetId?: string;
  completedParts: { partNumber: number; etag: string }[];
  blob: Blob;
}

export interface ShareInboxItem {
  id: string;
  name: string;
  type: string;
  size: number;
  lastModified: number;
  blob: Blob;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, SHARE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function queueItemFromFile(file: File): QueueItem {
  return {
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    type: file.type,
    state: "waiting",
    percent: 0,
    completedParts: [],
    blob: file,
  };
}

export async function loadQueue(): Promise<QueueItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, "readonly");
    const req = tx.objectStore(QUEUE_STORE).getAll();
    req.onsuccess = () => resolve(req.result as QueueItem[]);
    req.onerror = () => reject(req.error);
  });
}

export async function saveQueueItem(item: QueueItem): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, "readwrite");
    tx.objectStore(QUEUE_STORE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function removeQueueItem(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, "readwrite");
    tx.objectStore(QUEUE_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveShareInboxFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE, "readwrite");
    const store = tx.objectStore(SHARE_STORE);
    for (const file of files) {
      const item: ShareInboxItem = {
        id: crypto.randomUUID(),
        name: file.name,
        type: file.type,
        size: file.size,
        lastModified: file.lastModified,
        blob: file,
      };
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function takeShareInboxFiles(): Promise<File[]> {
  const db = await openDb();
  const items = await new Promise<ShareInboxItem[]>((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE, "readwrite");
    const store = tx.objectStore(SHARE_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      store.clear();
      resolve(req.result as ShareInboxItem[]);
    };
    req.onerror = () => reject(req.error);
  });
  return items.map((item) => new File([item.blob], item.name, { type: item.type, lastModified: item.lastModified }));
}

export async function shareInboxCount(): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE, "readonly");
    const req = tx.objectStore(SHARE_STORE).count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

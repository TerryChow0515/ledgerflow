const SHARE_IDB_NAME = 'ledgerflow-share-inbox-v1';
const SHARE_STORE = 'items';
const SHARE_EXPIRY_MS = 15 * 60 * 1000;

export interface StoredSharedPayload {
  id: string;
  createdAtMs: number;
  text: string;
  files: Array<{
    name: string;
    type: string;
    blob: Blob;
  }>;
}

function openShareInboxIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function consumePendingSharedFiles(): Promise<{
  files: File[];
  text: string;
} | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openShareInboxIdb();
    const all = await new Promise<StoredSharedPayload[]>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite');
      const store = tx.objectStore(SHARE_STORE);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const res = (getAllReq.result as StoredSharedPayload[]) ?? [];
        store.clear();
        resolve(res);
      };
      getAllReq.onerror = () => reject(getAllReq.error);
    });
    db.close();

    const now = Date.now();
    const fresh = all.filter((item) => now - item.createdAtMs <= SHARE_EXPIRY_MS);
    if (fresh.length === 0) return null;

    const files: File[] = [];
    const texts: string[] = [];
    for (const item of fresh) {
      if (item.text?.trim()) texts.push(item.text.trim());
      for (const f of item.files ?? []) {
        files.push(new File([f.blob], f.name || 'shared-file', { type: f.type || f.blob.type }));
      }
    }
    if (files.length === 0 && texts.length === 0) return null;
    return { files, text: texts.join('\n') };
  } catch {
    return null;
  }
}

export function classifyIncomingFiles(files: FileList | File[]): {
  pdfFiles: File[];
  csvFile: File | null;
  imageFiles: File[];
} {
  const list = Array.from(files);
  const pdfFiles = list.filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
  );
  const csvFile =
    list.find(
      (f) =>
        f.type === 'text/csv' ||
        f.name.toLowerCase().endsWith('.csv'),
    ) ?? null;
  const imageFiles = list.filter(
    (f) =>
      f.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|heic|gif)$/i.test(f.name),
  );
  return { pdfFiles, csvFile, imageFiles };
}

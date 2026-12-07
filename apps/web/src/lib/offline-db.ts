const DB_NAME = 'ledgerflow-offline-db-v2';
const DB_VERSION = 1;
const RECEIPT_STORE = 'pending_receipts';

export interface PendingOfflineReceiptRecord {
  id: string;
  blob: Blob;
  fileName: string;
  mimeType: string;
  createdAt: string;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('此環境不支援 IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECEIPT_STORE)) {
        db.createObjectStore(RECEIPT_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('無法開啟離線資料庫'));
  });
}

export async function savePendingReceiptBlob(file: File): Promise<string> {
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `rcpt_${crypto.randomUUID()}`
      : `rcpt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const db = await openOfflineDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECEIPT_STORE, 'readwrite');
      const record: PendingOfflineReceiptRecord = {
        id,
        blob: file,
        fileName: file.name || `receipt-${Date.now()}.jpg`,
        mimeType: file.type || 'image/jpeg',
        createdAt: new Date().toISOString(),
      };
      tx.objectStore(RECEIPT_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('離線儲存收據失敗'));
    });
    return id;
  } finally {
    db.close();
  }
}

export async function loadPendingReceiptFile(id: string): Promise<File | null> {
  try {
    const db = await openOfflineDb();
    try {
      const record = await new Promise<PendingOfflineReceiptRecord | undefined>(
        (resolve, reject) => {
          const tx = db.transaction(RECEIPT_STORE, 'readonly');
          const req = tx.objectStore(RECEIPT_STORE).get(id);
          req.onsuccess = () => resolve(req.result as PendingOfflineReceiptRecord | undefined);
          req.onerror = () => reject(req.error);
        },
      );
      if (!record?.blob) return null;
      return new File([record.blob], record.fileName, {
        type: record.mimeType || record.blob.type || 'image/jpeg',
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function deletePendingReceiptBlob(id: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(RECEIPT_STORE, 'readwrite');
        tx.objectStore(RECEIPT_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // ignore cleanup errors
  }
}

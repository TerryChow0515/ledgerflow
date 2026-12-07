import type { ManualTransactionInput } from '@ledgerflow/shared';
import { ApiClientError, api } from './api';
import { isNativeApp, nativePrefs } from './native';
import { deletePendingReceiptBlob, loadPendingReceiptFile } from './offline-db';

export const OFFLINE_QUEUE_STORAGE_KEY = 'ledgerflow-offline-queue-v1';
const BATCH_CHUNK_SIZE = 10;

export interface OfflineQueueItem {
  clientDedupeKey: string;
  queuedAt: string;
  payload: ManualTransactionInput;
  merchantName: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'transfer' | 'refund';
  accountName?: string;
  /** 若離線時一併拍攝收據，相片檔案會先暫存於 IndexedDB，恢復連線時先上傳再綁定 */
  pendingReceiptLocalId?: string | null;
  lastError?: string | null;
}

export interface SyncOfflineQueueResult {
  syncedCount: number;
  failedCount: number;
  networkStopped: boolean;
  remaining: OfflineQueueItem[];
}

export function createClientDedupeKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `offline_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `offline_${Date.now().toString(36)}_${rand}`;
}

function isValidQueueItem(raw: unknown): raw is OfflineQueueItem {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Partial<OfflineQueueItem>;
  return (
    typeof item.clientDedupeKey === 'string' &&
    item.clientDedupeKey.length >= 8 &&
    typeof item.queuedAt === 'string' &&
    Boolean(item.payload && typeof item.payload === 'object') &&
    typeof item.merchantName === 'string' &&
    typeof item.amountCents === 'number' &&
    (item.txKind === 'expense' ||
      item.txKind === 'income' ||
      item.txKind === 'transfer' ||
      item.txKind === 'refund')
  );
}

export function readOfflineQueue(): OfflineQueueItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidQueueItem);
  } catch {
    return [];
  }
}

export async function hydrateOfflineQueue(): Promise<OfflineQueueItem[]> {
  if (!isNativeApp()) return readOfflineQueue();
  const raw = await nativePrefs.get(OFFLINE_QUEUE_STORAGE_KEY);
  if (!raw) return readOfflineQueue();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(isValidQueueItem);
      try {
        window.localStorage.setItem(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify(valid));
      } catch {
        // ignore
      }
      return valid;
    }
  } catch {
    // ignore
  }
  return readOfflineQueue();
}

function writeOfflineQueue(items: OfflineQueueItem[]): void {
  if (typeof window === 'undefined') return;
  if (items.length === 0) {
    void nativePrefs.remove(OFFLINE_QUEUE_STORAGE_KEY);
  } else {
    void nativePrefs.set(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify(items));
  }
}

function registerBackgroundSyncIfSupported(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || isNativeApp()) {
    return;
  }
  void navigator.serviceWorker.ready
    .then((reg) => {
      const syncMgr = (reg as ServiceWorkerRegistration & {
        sync?: { register: (tag: string) => Promise<void> };
      }).sync;
      if (syncMgr && typeof syncMgr.register === 'function') {
        return syncMgr.register('ledgerflow-sync-queue');
      }
      return undefined;
    })
    .catch(() => {});
}

export function enqueueOfflineTransaction(item: OfflineQueueItem): OfflineQueueItem[] {
  const current = readOfflineQueue();
  if (current.some((existing) => existing.clientDedupeKey === item.clientDedupeKey)) {
    return current;
  }
  const next = [...current, item];
  writeOfflineQueue(next);
  registerBackgroundSyncIfSupported();
  return next;
}

export function removeOfflineQueueItems(keys: string[]): OfflineQueueItem[] {
  if (keys.length === 0) return readOfflineQueue();
  const keySet = new Set(keys);
  const current = readOfflineQueue();
  for (const item of current) {
    if (keySet.has(item.clientDedupeKey) && item.pendingReceiptLocalId) {
      void deletePendingReceiptBlob(item.pendingReceiptLocalId);
    }
  }
  const next = current.filter((item) => !keySet.has(item.clientDedupeKey));
  writeOfflineQueue(next);
  return next;
}

export function markOfflineQueueItemError(key: string, errorMsg: string): OfflineQueueItem[] {
  const next = readOfflineQueue().map((item) =>
    item.clientDedupeKey === key ? { ...item, lastError: errorMsg } : item,
  );
  writeOfflineQueue(next);
  return next;
}

export function clearOfflineQueueItemError(key: string): OfflineQueueItem[] {
  const next = readOfflineQueue().map((item) =>
    item.clientDedupeKey === key ? { ...item, lastError: null } : item,
  );
  writeOfflineQueue(next);
  return next;
}

export function clearAllOfflineQueueErrors(): OfflineQueueItem[] {
  const next = readOfflineQueue().map((item) => ({ ...item, lastError: null }));
  writeOfflineQueue(next);
  return next;
}

export function clearOfflineQueue(): void {
  const current = readOfflineQueue();
  for (const item of current) {
    if (item.pendingReceiptLocalId) {
      void deletePendingReceiptBlob(item.pendingReceiptLocalId);
    }
  }
  writeOfflineQueue([]);
}

function isClientValidationError(err: unknown): err is ApiClientError {
  return err instanceof ApiClientError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

/**
 * 若離線項目附帶暫存於 IndexedDB 的收據相片，先上傳換取 receiptKey 並更新佇列。
 */
async function resolvePendingReceiptsForItems(
  items: OfflineQueueItem[],
): Promise<{ ready: OfflineQueueItem[]; networkFailed: boolean }> {
  const ready: OfflineQueueItem[] = [];
  for (const item of items) {
    if (!item.pendingReceiptLocalId || item.payload.receiptKey) {
      ready.push(item);
      continue;
    }
    const file = await loadPendingReceiptFile(item.pendingReceiptLocalId);
    if (!file) {
      ready.push({ ...item, pendingReceiptLocalId: null });
      continue;
    }
    try {
      const uploaded = await api.uploadReceipt(file);
      const updatedItem: OfflineQueueItem = {
        ...item,
        pendingReceiptLocalId: null,
        payload: { ...item.payload, receiptKey: uploaded.receiptKey },
      };
      // 立即更新佇列並刪除本地暫存檔，避免重複上傳
      const queueNow = readOfflineQueue().map((q) =>
        q.clientDedupeKey === item.clientDedupeKey ? updatedItem : q,
      );
      writeOfflineQueue(queueNow);
      await deletePendingReceiptBlob(item.pendingReceiptLocalId);
      ready.push(updatedItem);
    } catch (err) {
      if (isClientValidationError(err)) {
        markOfflineQueueItemError(item.clientDedupeKey, `收據上傳失敗：${err.message}`);
      } else {
        return { ready, networkFailed: true };
      }
    }
  }
  return { ready, networkFailed: false };
}

export async function syncOfflineQueue(options?: {
  retryFailed?: boolean;
}): Promise<SyncOfflineQueueResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      syncedCount: 0,
      failedCount: 0,
      networkStopped: true,
      remaining: readOfflineQueue(),
    };
  }

  if (options?.retryFailed) {
    clearAllOfflineQueueErrors();
  }

  const queue = readOfflineQueue();
  const pendingItems = queue.filter((item) => !item.lastError);
  if (pendingItems.length === 0) {
    return {
      syncedCount: 0,
      failedCount: queue.filter((item) => Boolean(item.lastError)).length,
      networkStopped: false,
      remaining: queue,
    };
  }

  let syncedCount = 0;
  let failedCount = 0;
  let networkStopped = false;

  for (let i = 0; i < pendingItems.length; i += BATCH_CHUNK_SIZE) {
    const rawChunk = pendingItems.slice(i, i + BATCH_CHUNK_SIZE);
    const { ready: chunk, networkFailed } = await resolvePendingReceiptsForItems(rawChunk);
    if (networkFailed && chunk.length === 0) {
      networkStopped = true;
      break;
    }
    if (chunk.length === 0) continue;

    const entries = chunk.map((item) => ({
      ...item.payload,
      clientDedupeKey: item.clientDedupeKey,
    }));

    try {
      await api.createManualBatch({ entries });
      removeOfflineQueueItems(chunk.map((item) => item.clientDedupeKey));
      syncedCount += chunk.length;
    } catch (err) {
      if (isClientValidationError(err)) {
        for (const item of chunk) {
          try {
            await api.createManualTransaction({
              ...item.payload,
              clientDedupeKey: item.clientDedupeKey,
            });
            removeOfflineQueueItems([item.clientDedupeKey]);
            syncedCount += 1;
          } catch (itemErr) {
            if (isClientValidationError(itemErr)) {
              markOfflineQueueItemError(item.clientDedupeKey, itemErr.message);
              failedCount += 1;
            } else {
              networkStopped = true;
              break;
            }
          }
        }
        if (networkStopped) break;
      } else {
        networkStopped = true;
        break;
      }
    }

    if (networkFailed) {
      networkStopped = true;
      break;
    }
  }

  return {
    syncedCount,
    failedCount,
    networkStopped,
    remaining: readOfflineQueue(),
  };
}

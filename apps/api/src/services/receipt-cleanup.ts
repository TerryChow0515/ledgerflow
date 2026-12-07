import type { OrphanReceiptCleanupResultDto } from '@ledgerflow/shared';
import type { DbClient } from '../db/types.js';
import type { ReceiptStore } from './storage.js';

export const DEFAULT_ORPHAN_RETENTION_HOURS = 24;
export const AUTO_ORPHAN_CLEANUP_COOLDOWN_MS = 6 * 3600 * 1000; // 6 小時

let lastAutoCleanupAtMs: number | null = null;

export function resetAutoOrphanCleanupCooldownForTests(): void {
  lastAutoCleanupAtMs = null;
}

export async function cleanupOrphanReceipts(
  db: DbClient,
  store: ReceiptStore,
  options?: {
    retentionHours?: number;
    dryRun?: boolean;
    now?: Date;
  },
): Promise<OrphanReceiptCleanupResultDto> {
  const rawRetention = options?.retentionHours ?? DEFAULT_ORPHAN_RETENTION_HOURS;
  const retentionHours =
    Number.isFinite(rawRetention) && rawRetention >= 0
      ? rawRetention
      : DEFAULT_ORPHAN_RETENTION_HOURS;
  const retentionMs = retentionHours * 3600 * 1000;
  const dryRun = Boolean(options?.dryRun);
  const nowMs = (options?.now ?? new Date()).getTime();

  const [objects, refRes] = await Promise.all([
    store.list('receipts/'),
    db.query<{ receipt_key: string }>(
      `SELECT DISTINCT receipt_key
       FROM journal_entries
       WHERE receipt_key IS NOT NULL`,
    ),
  ]);

  const referencedKeys = new Set<string>();
  for (const row of refRes.rows) {
    if (row.receipt_key) {
      referencedKeys.add(row.receipt_key);
    }
  }

  let referencedCount = 0;
  let orphanCount = 0;
  let skippedRecentCount = 0;
  const deletedKeys: string[] = [];

  for (const obj of objects) {
    if (referencedKeys.has(obj.key)) {
      referencedCount += 1;
      continue;
    }

    orphanCount += 1;
    const ageMs = nowMs - obj.lastModified.getTime();
    if (ageMs < retentionMs) {
      skippedRecentCount += 1;
      continue;
    }

    if (!dryRun) {
      await store.delete(obj.key);
      deletedKeys.push(obj.key);
    }
  }

  return {
    scannedCount: objects.length,
    referencedCount,
    orphanCount,
    deletedCount: deletedKeys.length,
    skippedRecentCount,
    deletedKeys,
    dryRun,
  };
}

export function scheduleAutoOrphanCleanup(
  c: any,
  resolveReceiptStore?: (c: any) => ReceiptStore | null,
  resolveDb?: (c: any) => Promise<{ db: DbClient; cleanup?: () => Promise<void> }>,
  retentionHours: number = DEFAULT_ORPHAN_RETENTION_HOURS,
): void {
  if (!resolveReceiptStore || !resolveDb) {
    return;
  }

  const store = resolveReceiptStore(c);
  if (!store) {
    return;
  }

  const nowMs = Date.now();
  if (
    lastAutoCleanupAtMs !== null &&
    nowMs - lastAutoCleanupAtMs < AUTO_ORPHAN_CLEANUP_COOLDOWN_MS
  ) {
    return;
  }
  lastAutoCleanupAtMs = nowMs;

  let ctx: { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
  try {
    ctx = c?.executionCtx;
  } catch {
    ctx = undefined;
  }

  const task = (async () => {
    let bgCleanup: (() => Promise<void>) | undefined;
    try {
      const resolved = await resolveDb(c);
      bgCleanup = resolved.cleanup;
      await cleanupOrphanReceipts(resolved.db, store, { retentionHours });
    } catch (err) {
      console.warn('[LedgerFlow AutoOrphanCleanup] 背景清理失敗（已忽略）:', err);
    } finally {
      if (bgCleanup) {
        try {
          await bgCleanup();
        } catch {
          // 忽略背景連線釋放錯誤
        }
      }
    }
  })();

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(task);
  } else {
    void task.catch(() => undefined);
  }
}

import type { DashboardSummaryDto, LedgerResponseDto } from '@ledgerflow/shared';

const OFFLINE_SNAPSHOT_KEY = 'ledgerflow-offline-snapshot-v1';

export interface OfflineSnapshot {
  summary: DashboardSummaryDto;
  ledger: LedgerResponseDto;
  savedAt: string;
}

export function readOfflineSnapshot(): OfflineSnapshot | null {
  try {
    const raw = window.localStorage.getItem(OFFLINE_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSnapshot>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.summary &&
      parsed.ledger &&
      typeof parsed.savedAt === 'string'
    ) {
      return {
        summary: parsed.summary,
        ledger: parsed.ledger,
        savedAt: parsed.savedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveOfflineSnapshot(
  summary: DashboardSummaryDto,
  ledger: LedgerResponseDto,
): void {
  try {
    const payload: OfflineSnapshot = {
      summary,
      ledger,
      savedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(OFFLINE_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // 忽略隱私瀏覽模式或儲存空間不足錯誤
  }
}

export function clearOfflineSnapshot(): void {
  try {
    window.localStorage.removeItem(OFFLINE_SNAPSHOT_KEY);
  } catch {
    // ignore
  }
}

import type { JournalEntryDto } from '@ledgerflow/shared';
import { recordLearningFeedbackInMemory } from './learning-memory';
import {
  loadVault,
  recomputeAllAccountBalances,
  runVaultTransaction,
  saveVault,
  SYSTEM_UNCAT_NAME,
  toEpochMs,
} from './local-engine/vault-store';
import { detectGenericFpsTransfer } from './pdf-statement';

/** 銀行 FPS／eDDA 自動轉帳與 AlipayHK／PayMe／Keeta 實際消費的配對時間窗（預設 36 小時，涵蓋跨午夜 T+1 過帳） */
const DEFAULT_FPS_WINDOW_MS = 36 * 60 * 60 * 1000;

export interface IncomingPassThroughCandidate {
  id: string;
  occurredAt: string;
  merchantName: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  expenseAccountId?: string | null;
  receiptKey?: string | null;
}

export interface FpsPassThroughMatchResult {
  /**
   * 方向 A（先入銀行月結單、後入 AlipayHK／Keeta 真實消費）：
   * key = incoming.id，value = 帳本內已存在的籠統銀行 FPS 分錄（可一鍵就地升級為真實商戶＋分類＋收據，免重計！）
   */
  upgradeTargetsByIncomingId: Map<string, JournalEntryDto>;
  /**
   * 方向 B（先記了 Keeta／AlipayHK 真實消費、後匯入銀行月結單的籠統 FPS 行）：
   * key = incoming.id，value = 帳本內已存在的真實商戶分錄（匯入預覽自動取消勾選此 FPS 行，免重計！）
   */
  alreadyCoveredByRealEntryId: Map<string, JournalEntryDto>;
}

/**
 * 雙向偵測「銀行籠統 FPS／自動轉帳扣款 ⇄ 電子錢包／外賣真實商戶消費」：
 * 解決香港中銀／滙豐月結單只顯示 `FPS` 全部變「待分類」，或與收據重複扣數的痛點。
 */
export function findFpsPassThroughMatches(
  existingEntries: JournalEntryDto[],
  incomingRows: IncomingPassThroughCandidate[],
  options?: { windowHours?: number },
): FpsPassThroughMatchResult {
  const windowMs = (options?.windowHours ?? 36) * 60 * 60 * 1000 || DEFAULT_FPS_WINDOW_MS;
  const upgradeTargetsByIncomingId = new Map<string, JournalEntryDto>();
  const alreadyCoveredByRealEntryId = new Map<string, JournalEntryDto>();

  const existingExpenses = existingEntries.filter(
    (e) => e.txKind === 'expense' && e.amountCents > 0,
  );
  const existingGenericFps = existingExpenses.filter((e) =>
    detectGenericFpsTransfer(e.merchantName),
  );
  const existingRealMerchants = existingExpenses.filter(
    (e) => !detectGenericFpsTransfer(e.merchantName),
  );

  const usedExistingFpsIds = new Set<string>();
  const usedExistingRealIds = new Set<string>();

  for (const row of incomingRows) {
    if ((row.txKind !== 'expense' && row.txKind !== 'transfer') || row.amountCents <= 0) continue;
    const rowMs = toEpochMs(row.occurredAt);
    const incomingIsGenericFps = detectGenericFpsTransfer(row.merchantName);

    if (!incomingIsGenericFps) {
      // 方向 A：匯入的是真實商戶（如「棋哥燒鵝」），尋找帳本內同金額、時間窗內尚未配對的籠統 FPS／轉賬交易分錄
      let bestMatch: JournalEntryDto | null = null;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (const cand of existingGenericFps) {
        if (usedExistingFpsIds.has(cand.id)) continue;
        if (cand.amountCents !== row.amountCents) continue;
        const diff = Math.abs(toEpochMs(cand.occurredAt) - rowMs);
        if (diff <= windowMs && diff < bestDiff) {
          bestDiff = diff;
          bestMatch = cand;
        }
      }
      if (bestMatch) {
        usedExistingFpsIds.add(bestMatch.id);
        upgradeTargetsByIncomingId.set(row.id, bestMatch);
      }
    } else if (row.txKind === 'expense') {
      // 方向 B：匯入的是銀行月結單上的籠統 FPS，尋找帳本內是否已有同金額、36h 內的真實商戶記錄
      let bestReal: JournalEntryDto | null = null;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (const cand of existingRealMerchants) {
        if (usedExistingRealIds.has(cand.id)) continue;
        if (cand.amountCents !== row.amountCents) continue;
        const diff = Math.abs(toEpochMs(cand.occurredAt) - rowMs);
        if (diff <= windowMs && diff < bestDiff) {
          bestDiff = diff;
          bestReal = cand;
        }
      }
      if (bestReal) {
        usedExistingRealIds.add(bestReal.id);
        alreadyCoveredByRealEntryId.set(row.id, bestReal);
      }
    }
  }

  return {
    upgradeTargetsByIncomingId,
    alreadyCoveredByRealEntryId,
  };
}

export interface FpsPassThroughUpgradeInput {
  targetEntryId: string;
  merchantName: string;
  expenseAccountId?: string | null;
  receiptKey?: string | null;
  noteSuffix?: string | null;
}

/**
 * 將帳本內籠統的銀行 `FPS` 分錄就地升級為真實商戶名稱、正確支出分類及收據附件：
 * 保持原有付款銀行帳戶與借貸金額 100% 不變，零重複扣帳、零餘額偏移！
 */
export async function localApplyFpsPassThroughUpgrades(
  upgrades: FpsPassThroughUpgradeInput[],
): Promise<{ upgradedCount: number; entries: JournalEntryDto[] }> {
  if (upgrades.length === 0) return { upgradedCount: 0, entries: [] };

  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const upgraded: JournalEntryDto[] = [];

    for (const u of upgrades) {
      const entry = vault.entries.find((e) => e.id === u.targetEntryId);
      if (!entry || entry.txKind !== 'expense') continue;

      const prevRawMerchant = entry.merchantName;
      const nextMerchant = u.merchantName.trim();
      if (!nextMerchant) continue;

      entry.merchantName = nextMerchant.slice(0, 120);

      if (u.expenseAccountId) {
        const cat = vault.accounts.find(
          (a) => a.id === u.expenseAccountId && a.kind === 'expense',
        );
        if (cat && !entry.isSplit) {
          entry.lines = entry.lines.map((l) =>
            l.accountKind === 'expense'
              ? { ...l, accountId: cat.id, accountName: cat.name }
              : l,
          );
        }
      }

      if (u.receiptKey && !entry.receiptKey) {
        entry.receiptKey = u.receiptKey;
      }

      const provenance = `穿透配對自銀行「${prevRawMerchant}」${u.noteSuffix ? ` · ${u.noteSuffix}` : ''}`;
      entry.note = entry.note
        ? entry.note.includes('穿透配對')
          ? entry.note
          : `${entry.note} · ${provenance}`.slice(0, 240)
        : provenance.slice(0, 240);
      entry.status = 'confirmed';
      entry.isUserLocked = true;

      const finalExpLine = entry.lines.find((l) => l.accountKind === 'expense');
      const payLine = entry.lines.find(
        (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
      );
      if (finalExpLine && finalExpLine.accountName !== SYSTEM_UNCAT_NAME) {
        vault.learningMemory = recordLearningFeedbackInMemory(
          vault.learningMemory,
          {
            rawMerchantName: nextMerchant,
            correctedMerchantName: null,
            txKind: 'expense',
            accountId: payLine?.accountId ?? null,
            counterAccountId: null,
            expenseAccountId: finalExpLine.accountId,
            wasCorrected: true,
            source: 'edit_entry',
          },
          vault.accounts,
        );
      }

      upgraded.push(entry);
    }

    if (upgraded.length > 0) {
      recomputeAllAccountBalances(vault);
      await saveVault(vault);
    }
    return { upgradedCount: upgraded.length, entries: upgraded };
  });
}

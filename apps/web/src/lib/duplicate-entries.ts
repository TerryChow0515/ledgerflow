import { getHkDateKey, normalizeMerchantName, type JournalEntryDto } from '@ledgerflow/shared';
import { toEpochMs } from './local-engine/vault-store';

export interface SamePaymentDuplicateGroup {
  id: string;
  amountCents: number;
  entries: JournalEntryDto[];
  recommendedKeepId: string;
  gapHours: number;
  latestOccurredAt: string;
  merchantSummary: string;
}

const DEFAULT_SAME_ACCOUNT_WINDOW_MS = 12 * 60 * 60 * 1000;
const DEFAULT_SAME_MERCHANT_WINDOW_MS = 48 * 60 * 60 * 1000;
const RECENT_CREATED_DUP_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * 取得交易分錄的主要付款／收款帳戶 ID（資產或信用卡負債帳戶）
 */
export function getPrimaryPaymentAccountId(entry: JournalEntryDto): string | null {
  const line = entry.lines.find(
    (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
  );
  return line?.accountId ?? null;
}

function scoreEntryToKeep(entry: JournalEntryDto): number {
  let score = 0;
  if (entry.receiptKey) score += 100;
  if (entry.note && entry.note.trim().length > 0) score += 20;
  if (entry.tags && entry.tags.length > 0) score += 10;
  // 偏向保留商戶名稱較詳細的記錄（例如「棋哥燒鵝 (寶文街)」優先於「棋哥燒鵝」或「Keeta」）
  const len = entry.merchantName.trim().length;
  score += Math.min(len, 40);
  // 若商戶名稱為通用外賣／錢包平台，微幅降權以優先保留實際餐廳名
  if (/^(keeta|foodpanda|deliveroo|alipay|alipayhk|payme|wechat\s*pay|fps)$/i.test(entry.merchantName.trim())) {
    score -= 15;
  }
  return score;
}

/**
 * 偵測「疑似同一筆付款」的重複支出群組：
 * - 同金額（整數港仙完全相同）
 * - 符合以下任一條件即歸為同一組：
 *   1) 24 小時內且使用同一付款帳戶（即使商戶名不同，例如「棋哥燒鵝 (寶文街)」、「棋哥燒鵝」、「Keeta」）；
 *   2) 48 小時內且正規化商戶名稱相同。
 */
export function findSamePaymentDuplicateGroups(
  entries: JournalEntryDto[],
  options?: {
    sameAccountWindowHours?: number;
    sameMerchantWindowHours?: number;
    lookbackDays?: number;
    now?: Date;
  },
): SamePaymentDuplicateGroup[] {
  const sameAccWindowMs =
    (options?.sameAccountWindowHours ?? 12) * 60 * 60 * 1000 || DEFAULT_SAME_ACCOUNT_WINDOW_MS;
  const sameMerchWindowMs =
    (options?.sameMerchantWindowHours ?? 48) * 60 * 60 * 1000 || DEFAULT_SAME_MERCHANT_WINDOW_MS;
  const lookbackStartMs =
    options?.lookbackDays !== undefined
      ? (options.now ?? new Date()).getTime() - options.lookbackDays * 24 * 60 * 60 * 1000
      : Number.NEGATIVE_INFINITY;

  const expenses = entries
    .filter(
      (e) =>
        e.txKind === 'expense' &&
        e.amountCents > 0 &&
        (toEpochMs(e.occurredAt) >= lookbackStartMs || toEpochMs(e.createdAt) >= lookbackStartMs),
    )
    .sort((a, b) => toEpochMs(a.occurredAt) - toEpochMs(b.occurredAt));

  // 先按精確金額分組，再在同金額組內用相鄰時間視窗聚類（Union-Find / BFS）
  const byAmount = new Map<number, JournalEntryDto[]>();
  for (const e of expenses) {
    const arr = byAmount.get(e.amountCents) ?? [];
    arr.push(e);
    byAmount.set(e.amountCents, arr);
  }

  const groups: SamePaymentDuplicateGroup[] = [];

  for (const [amountCents, list] of byAmount.entries()) {
    if (list.length < 2) continue;

    const visited = new Array<boolean>(list.length).fill(false);

    for (let i = 0; i < list.length; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const cluster: JournalEntryDto[] = [list[i]!];
      const queue: number[] = [i];

      while (queue.length > 0) {
        const curIdx = queue.shift()!;
        const cur = list[curIdx]!;
        const curMs = toEpochMs(cur.occurredAt);
        const curAcc = getPrimaryPaymentAccountId(cur);
        const curNorm = normalizeMerchantName(cur.merchantName);

        for (let j = 0; j < list.length; j++) {
          if (visited[j]) continue;
          const cand = list[j]!;
          const diffMs = Math.abs(toEpochMs(cand.occurredAt) - curMs);
          const createdDiffMs = Math.abs(toEpochMs(cand.createdAt) - toEpochMs(cur.createdAt));

          const candAcc = getPrimaryPaymentAccountId(cand);
          const candNorm = normalizeMerchantName(cand.merchantName);

          const sameAccount = Boolean(curAcc && candAcc && curAcc === candAcc);
          const sameAccountMatch =
            sameAccount &&
            ((getHkDateKey(cur.occurredAt) === getHkDateKey(cand.occurredAt) &&
              diffMs <= sameAccWindowMs) ||
              // 涵蓋 OCR 收據辨識錯年份但於 2 小時內連掃兩張單據的情況
              (createdDiffMs <= RECENT_CREATED_DUP_WINDOW_MS &&
                getHkDateKey(cur.occurredAt).slice(5) === getHkDateKey(cand.occurredAt).slice(5)));
          const sameMerchantMatch =
            Boolean(curNorm && candNorm && curNorm === candNorm) && diffMs <= sameMerchWindowMs;

          if (sameAccountMatch || sameMerchantMatch) {
            visited[j] = true;
            cluster.push(cand);
            queue.push(j);
          }
        }
      }

      if (cluster.length >= 2) {
        cluster.sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));
        const newestMs = toEpochMs(cluster[0]!.occurredAt);
        const oldestMs = toEpochMs(cluster[cluster.length - 1]!.occurredAt);

        let best = cluster[0]!;
        let bestScore = scoreEntryToKeep(best);
        for (let k = 1; k < cluster.length; k++) {
          const s = scoreEntryToKeep(cluster[k]!);
          if (s > bestScore) {
            best = cluster[k]!;
            bestScore = s;
          }
        }

        const uniqueNames = Array.from(new Set(cluster.map((c) => c.merchantName.trim()))).filter(
          Boolean,
        );
        const merchantSummary =
          uniqueNames.length <= 2
            ? uniqueNames.join(' / ')
            : `${uniqueNames[0]} / ${uniqueNames[1]} 等`;

        groups.push({
          id: `dup_${amountCents}_${oldestMs}_${cluster.map((c) => c.id.slice(0, 6)).join('_')}`,
          amountCents,
          entries: cluster,
          recommendedKeepId: best.id,
          gapHours: Number(((newestMs - oldestMs) / 3_600_000).toFixed(1)),
          latestOccurredAt: cluster[0]!.occurredAt,
          merchantSummary,
        });
      }
    }
  }

  groups.sort((a, b) => toEpochMs(b.latestOccurredAt) - toEpochMs(a.latestOccurredAt));
  return groups;
}

/**
 * 記帳／掃描收據前即時檢查：24 小時內是否已有同金額且同付款帳戶（或同日同金額）的支出，
 * 協助用戶避免把餐廳單據、外賣 App 截圖與信用卡扣款重複記成多筆。
 */
export function findPotentialDuplicateForDraft(
  entries: JournalEntryDto[],
  draft: {
    txKind: 'expense' | 'income' | 'transfer' | 'refund';
    amountCents: number;
    accountId: string;
    occurredAtIso: string;
  },
): JournalEntryDto | null {
  if (draft.txKind !== 'expense' || !Number.isSafeInteger(draft.amountCents) || draft.amountCents <= 0) {
    return null;
  }

  const draftMs = toEpochMs(draft.occurredAtIso);
  const draftDateKey = getHkDateKey(draft.occurredAtIso);
  const draftMonthDay = draftDateKey.slice(5);
  const nowMs = Date.now();
  let bestMatch: JournalEntryDto | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;

  for (const e of entries) {
    if (e.txKind !== 'expense' || e.amountCents !== draft.amountCents) continue;
    const diffMs = Math.abs(toEpochMs(e.occurredAt) - draftMs);
    const sameAccount = getPrimaryPaymentAccountId(e) === draft.accountId;
    const sameDate = getHkDateKey(e.occurredAt) === draftDateKey;
    const recentlyScannedSameMonthDay =
      sameAccount &&
      Math.abs(nowMs - toEpochMs(e.createdAt)) <= RECENT_CREATED_DUP_WINDOW_MS &&
      getHkDateKey(e.occurredAt).slice(5) === draftMonthDay;

    if ((sameAccount && diffMs <= DEFAULT_SAME_ACCOUNT_WINDOW_MS) || sameDate || recentlyScannedSameMonthDay) {
      if (diffMs < bestDiff) {
        bestDiff = diffMs;
        bestMatch = e;
      }
    }
  }

  return bestMatch;
}

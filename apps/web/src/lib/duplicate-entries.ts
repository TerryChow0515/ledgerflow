import {
  cleanBankMerchantPrefix,
  getHkDateKey,
  normalizeMerchantName,
  type JournalEntryDto,
  type LocalLearningMemoryDto,
} from '@ledgerflow/shared';
import { lookupLearningSuggestion } from './learning-memory';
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
const DEFAULT_SAME_MERCHANT_WINDOW_MS = 72 * 60 * 60 * 1000; // T+3 銀行過帳時差視窗
const DRAFT_SAME_MERCHANT_WINDOW_MS = 48 * 60 * 60 * 1000;
const RECENT_CREATED_DUP_WINDOW_MS = 2 * 60 * 60 * 1000;

const HK_MERCHANT_ALIAS_GROUPS: Array<{ canonical: string; pattern: RegExp }> = [
  { canonical: 'mcdonalds', pattern: /mcdonald|麥當勞/i },
  { canonical: 'tamjai', pattern: /tamjai|譚仔/i },
  { canonical: 'starbucks', pattern: /starbucks|星巴克/i },
  { canonical: 'parknshop', pattern: /parknshop|百佳/i },
  { canonical: 'wellcome', pattern: /wellcome|惠康/i },
  { canonical: '7eleven', pattern: /7\s*eleven|7\s*11|7eleven/i },
  { canonical: 'mannings', pattern: /mannings|萬寧/i },
  { canonical: 'watsons', pattern: /watsons|屈臣氏/i },
  { canonical: 'sushiro', pattern: /sushiro|壽司郎/i },
  { canonical: 'genkisushi', pattern: /genki|元気|元氣/i },
  { canonical: 'fairwood', pattern: /fairwood|大快活/i },
  { canonical: 'cafedecoral', pattern: /cafe\s*de\s*coral|大家樂/i },
  { canonical: 'tsuiwah', pattern: /tsui\s*wah|翠華/i },
  { canonical: 'donki', pattern: /don\s*don\s*donki|donki|驚安/i },
  { canonical: 'keeta', pattern: /\bkeeta\b/i },
  { canonical: 'mtr', pattern: /\bmtr\b|港鐵/i },
];

/**
 * 跨來源商戶規範化（用於去重與 T+3 跨行／跨錢包比對）：
 * 剝除 `##`、`ALIPAYHK*`、`PAYME*`、`KEETA*`、`HKG`、`HONG KONG` 及分店括號備註，
 * 並統一名稱與中英香港常見商戶別名（及本機學習記憶別名）。
 */
export function canonicalizeMerchantForDedup(
  name: string,
  learningMemory?: LocalLearningMemoryDto | null,
): string {
  let base = cleanBankMerchantPrefix(name).normalize('NFKC').trim();
  if (!base) return '';

  if (learningMemory) {
    const learned = lookupLearningSuggestion(learningMemory, base);
    if (learned?.canonicalMerchantName) {
      base = learned.canonicalMerchantName.normalize('NFKC').trim();
    }
  }

  // 剝除電子錢包／外賣平台前綴（如 AlipayHK*KEETA -> KEETA）
  base = base.replace(
    /^(?:alipayhk|alipay|payme|wechat\s*pay|wechat|keeta|foodpanda|deliveroo)\s*\*\s*/i,
    '',
  );

  // 若剝除分店括號（如「棋哥燒鵝 (寶文街)」或「PARKNSHOP (HK) LTD」）後仍具辨識度，予以清理
  const withoutParens = base.replace(/\s*[(（][^()（）]{1,32}[)）]/g, ' ').replace(/\s+/g, ' ').trim();
  if (withoutParens.length >= 2) {
    base = withoutParens;
  }

  // 剝除尾碼地區／公司後綴
  const withoutSuffix = base
    .replace(/\s+(?:hong\s*kong|hkg|hk|ltd|limited)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (withoutSuffix.length >= 2) {
    base = withoutSuffix;
  }

  const norm = normalizeMerchantName(base);
  if (!norm) return '';

  for (const group of HK_MERCHANT_ALIAS_GROUPS) {
    if (group.pattern.test(norm)) {
      return group.canonical;
    }
  }
  return norm;
}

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

  // 優先保留已分類紀錄，降權「待分類」
  const expenseLine = entry.lines.find((l) => l.accountKind === 'expense');
  if (expenseLine?.accountName && expenseLine.accountName !== '待分類') {
    score += 25;
  } else if (expenseLine?.accountName === '待分類') {
    score -= 10;
  }

  const trimmedName = entry.merchantName.trim();
  // 偏向保留商戶名稱較詳細、乾淨的記錄（例如「棋哥燒鵝 (寶文街)」優先於「棋哥燒鵝」或「Keeta」）
  score += Math.min(trimmedName.length, 40);

  // 降權未清洗之銀行前綴/地區代碼原始字串
  if (/^##/.test(trimmedName) || /\b(?:HKG|HONG\s*KONG)$/i.test(trimmedName)) {
    score -= 12;
  }

  // 若商戶名稱為通用外賣／錢包平台，降權以優先保留實際餐廳名
  if (/^(keeta|foodpanda|deliveroo|alipay|alipayhk|payme|wechat\s*pay|fps)$/i.test(trimmedName)) {
    score -= 15;
  }
  return score;
}

/**
 * 偵測「疑似同一筆付款」的重複支出群組：
 * - 同金額（整數港仙完全相同）
 * - 符合以下任一條件即歸為同一組：
 *   1) 同日 12 小時內且使用同一付款帳戶（或 2 小時內重掃錯年份收據）；
 *   2) T+3（72 小時）內且跨來源規範化商戶名稱／中英別名相同（含銀行過帳時差）。
 */
export function findSamePaymentDuplicateGroups(
  entries: JournalEntryDto[],
  options?: {
    sameAccountWindowHours?: number;
    sameMerchantWindowHours?: number;
    lookbackDays?: number;
    now?: Date;
    learningMemory?: LocalLearningMemoryDto | null;
  },
): SamePaymentDuplicateGroup[] {
  const sameAccWindowMs =
    (options?.sameAccountWindowHours ?? 12) * 60 * 60 * 1000 || DEFAULT_SAME_ACCOUNT_WINDOW_MS;
  const sameMerchWindowMs =
    (options?.sameMerchantWindowHours ?? 72) * 60 * 60 * 1000 || DEFAULT_SAME_MERCHANT_WINDOW_MS;
  const learningMemory = options?.learningMemory ?? null;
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

  // 先按精確金額分組，再在同金額組內用相鄰時間視窗聚類（BFS）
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
        const curCanon = canonicalizeMerchantForDedup(cur.merchantName, learningMemory);

        for (let j = 0; j < list.length; j++) {
          if (visited[j]) continue;
          const cand = list[j]!;
          const diffMs = Math.abs(toEpochMs(cand.occurredAt) - curMs);
          const createdDiffMs = Math.abs(toEpochMs(cand.createdAt) - toEpochMs(cur.createdAt));

          const candAcc = getPrimaryPaymentAccountId(cand);
          const candCanon = canonicalizeMerchantForDedup(cand.merchantName, learningMemory);

          const sameAccount = Boolean(curAcc && candAcc && curAcc === candAcc);
          const sameAccountMatch =
            sameAccount &&
            ((getHkDateKey(cur.occurredAt) === getHkDateKey(cand.occurredAt) &&
              diffMs <= sameAccWindowMs) ||
              // 涵蓋 OCR 收據辨識錯年份但於 2 小時內連掃兩張單據的情況
              (createdDiffMs <= RECENT_CREATED_DUP_WINDOW_MS &&
                getHkDateKey(cur.occurredAt).slice(5) === getHkDateKey(cand.occurredAt).slice(5)));

          const sameMerchantMatch =
            Boolean(curCanon && candCanon && curCanon === candCanon) &&
            diffMs <= sameMerchWindowMs;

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
 * 記帳／掃描收據前即時檢查：
 * - 12 小時內同付款帳戶或同日同金額支出；
 * - 48 小時內跨日同／相似商戶（含中英別名與學習別名）預警。
 */
export function findPotentialDuplicateForDraft(
  entries: JournalEntryDto[],
  draft: {
    txKind: 'expense' | 'income' | 'transfer' | 'refund';
    amountCents: number;
    accountId: string;
    occurredAtIso: string;
    merchantName?: string;
    learningMemory?: LocalLearningMemoryDto | null;
  },
): JournalEntryDto | null {
  if (draft.txKind !== 'expense' || !Number.isSafeInteger(draft.amountCents) || draft.amountCents <= 0) {
    return null;
  }

  const draftMs = toEpochMs(draft.occurredAtIso);
  const draftDateKey = getHkDateKey(draft.occurredAtIso);
  const draftMonthDay = draftDateKey.slice(5);
  const draftCanon = draft.merchantName
    ? canonicalizeMerchantForDedup(draft.merchantName, draft.learningMemory)
    : '';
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
    const crossDaySameMerchant =
      Boolean(draftCanon) &&
      diffMs <= DRAFT_SAME_MERCHANT_WINDOW_MS &&
      canonicalizeMerchantForDedup(e.merchantName, draft.learningMemory) === draftCanon;

    if (
      (sameAccount && diffMs <= DEFAULT_SAME_ACCOUNT_WINDOW_MS) ||
      sameDate ||
      recentlyScannedSameMonthDay ||
      crossDaySameMerchant
    ) {
      if (diffMs < bestDiff) {
        bestDiff = diffMs;
        bestMatch = e;
      }
    }
  }

  return bestMatch;
}

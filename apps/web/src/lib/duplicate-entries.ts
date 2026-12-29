import {
  cleanBankMerchantPrefix,
  getHkDateKey,
  normalizeMerchantName,
  type JournalEntryDto,
  type LocalLearningMemoryDto,
} from '@ledgerflow/shared';
import { lookupLearningSuggestion } from './learning-memory';
import { getActiveLedgerId, toEpochMs } from './local-engine/vault-store';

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
const REFUND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const INFLOW_BEFORE_MS = 3 * 24 * 60 * 60 * 1000;
const INFLOW_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const DISMISSED_DUP_GROUPS_PREFIX = 'ledgerflow-dismissed-dup-groups-v1:';
const MAX_DISMISSED_DUP_KEYS = 300;
const memoryDismissedByLedger = new Map<string, string[]>();
const dismissListeners = new Set<() => void>();

/**
 * 通用銀行／轉帳佔位標籤（非特定商戶名）：
 * 不得觸發跨日（T+3 / 48–72h）同商戶重複規則，以免連續兩日 HK$500 轉帳誤報重複。
 */
const GENERIC_NON_MERCHANT_LABELS = new Set<string>([
  '轉賬交易',
  '轉帳交易',
  '轉賬',
  '轉帳',
  '銀行轉帳',
  '銀行轉賬',
  '轉數快',
  '轉數快轉賬',
  '轉數快轉帳',
  'fps',
  'fps 轉數快',
  'fps 轉賬',
  'fps 轉帳',
  'fps transfer',
  'fps payment',
  'transfer',
  'bank transfer',
  'payment',
  '現金',
  '現金提款',
  '自動櫃員機提款',
  'atm',
  'atm withdrawal',
  '一般消費',
  '日常消費',
  '月結單消費',
  '快速記帳',
  '待分類',
  '未命名',
  '支票',
  '自動轉賬',
  '自動轉帳',
  'autopay',
  'direct debit',
]);

export function isGenericNonMerchantLabel(canonicalName: string): boolean {
  const norm = normalizeMerchantName(canonicalName);
  if (!norm) return true;
  return GENERIC_NON_MERCHANT_LABELS.has(norm);
}

function resolveDismissLedgerId(ledgerId?: string): string {
  return ledgerId && ledgerId.trim() ? ledgerId.trim() : getActiveLedgerId();
}

function readDismissedList(ledgerId?: string): string[] {
  const id = resolveDismissLedgerId(ledgerId);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(`${DISMISSED_DUP_GROUPS_PREFIX}${id}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const clean = parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
          memoryDismissedByLedger.set(id, clean);
          return clean;
        }
      }
    } catch {
      // ignore storage read error and fallback to memory
    }
  }
  return memoryDismissedByLedger.get(id) ?? [];
}

function writeDismissedList(keys: string[], ledgerId?: string): void {
  const id = resolveDismissLedgerId(ledgerId);
  const capped = keys.slice(-MAX_DISMISSED_DUP_KEYS);
  memoryDismissedByLedger.set(id, capped);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(`${DISMISSED_DUP_GROUPS_PREFIX}${id}`, JSON.stringify(capped));
    } catch {
      // ignore storage quota error
    }
  }
}

function notifyDismissedChanged(): void {
  for (const cb of dismissListeners) {
    try {
      cb();
    } catch {
      // keep notifying other listeners
    }
  }
}

export function getDuplicateGroupFingerprint(entryIds: string[]): string {
  return Array.from(new Set(entryIds.filter(Boolean))).sort().join('|');
}

export function getDismissedDuplicateGroupFingerprints(ledgerId?: string): Set<string> {
  return new Set(readDismissedList(ledgerId));
}

export function isDuplicateGroupDismissed(entryIds: string[], ledgerId?: string): boolean {
  const fp = getDuplicateGroupFingerprint(entryIds);
  if (!fp) return false;
  return getDismissedDuplicateGroupFingerprints(ledgerId).has(fp);
}

export function dismissDuplicateGroup(entryIds: string[], ledgerId?: string): string {
  const fp = getDuplicateGroupFingerprint(entryIds);
  if (!fp) return '';
  const list = readDismissedList(ledgerId);
  if (!list.includes(fp)) {
    writeDismissedList([...list, fp], ledgerId);
  }
  notifyDismissedChanged();
  return fp;
}

export function dismissDuplicateGroups(
  groups: Array<Pick<SamePaymentDuplicateGroup, 'entries'>>,
  ledgerId?: string,
): number {
  const list = readDismissedList(ledgerId);
  const existing = new Set(list);
  let added = 0;
  for (const group of groups) {
    const fp = getDuplicateGroupFingerprint(group.entries.map((e) => e.id));
    if (!fp || existing.has(fp)) continue;
    existing.add(fp);
    list.push(fp);
    added += 1;
  }
  if (added > 0) {
    writeDismissedList(list, ledgerId);
    notifyDismissedChanged();
  }
  return added;
}

export function clearDismissedDuplicateGroups(ledgerId?: string): void {
  const id = resolveDismissLedgerId(ledgerId);
  memoryDismissedByLedger.delete(id);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.removeItem(`${DISMISSED_DUP_GROUPS_PREFIX}${id}`);
    } catch {
      // ignore storage error
    }
  }
  notifyDismissedChanged();
}

export function onDismissedDuplicateGroupsChanged(cb: () => void): () => void {
  dismissListeners.add(cb);
  return () => {
    dismissListeners.delete(cb);
  };
}

function countOffsettingInflowsForCluster(
  entries: JournalEntryDto[],
  cluster: JournalEntryDto[],
  amountCents: number,
  oldestMs: number,
  newestMs: number,
): number {
  const clusterIds = new Set(cluster.map((c) => c.id));
  const clusterAccountIds = new Set<string>();
  for (const c of cluster) {
    const accId = getPrimaryPaymentAccountId(c);
    if (accId) clusterAccountIds.add(accId);
  }

  let count = 0;
  for (const e of entries) {
    if (clusterIds.has(e.id) || e.amountCents !== amountCents) continue;
    const ms = toEpochMs(e.occurredAt);
    if (e.txKind === 'refund') {
      if (ms >= oldestMs - REFUND_WINDOW_MS && ms <= newestMs + REFUND_WINDOW_MS) {
        count += 1;
      }
      continue;
    }
    if (e.txKind === 'income') {
      if (ms >= oldestMs - INFLOW_BEFORE_MS && ms <= newestMs + INFLOW_AFTER_MS) {
        const incAcc = getPrimaryPaymentAccountId(e) ?? '';
        if (clusterAccountIds.size === 0 || clusterAccountIds.has(incAcc)) {
          count += 1;
        }
      }
      continue;
    }
    if (e.txKind === 'transfer') {
      if (ms >= oldestMs - INFLOW_BEFORE_MS && ms <= newestMs + INFLOW_AFTER_MS) {
        const isOffsettingInflow = e.lines.some(
          (l) =>
            clusterAccountIds.has(l.accountId) &&
            Math.abs(l.deltaCents) === amountCents &&
            ((l.accountKind === 'asset' && l.deltaCents > 0) ||
              (l.accountKind === 'liability' && l.deltaCents < 0)),
        );
        if (isOffsettingInflow) {
          count += 1;
        }
      }
    }
  }
  return count;
}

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
    includeDismissed?: boolean;
    ledgerId?: string;
  },
): SamePaymentDuplicateGroup[] {
  const sameAccWindowMs =
    (options?.sameAccountWindowHours ?? 12) * 60 * 60 * 1000 || DEFAULT_SAME_ACCOUNT_WINDOW_MS;
  const sameMerchWindowMs =
    (options?.sameMerchantWindowHours ?? 72) * 60 * 60 * 1000 || DEFAULT_SAME_MERCHANT_WINDOW_MS;
  const learningMemory = options?.learningMemory ?? null;
  const dismissedSet = options?.includeDismissed
    ? null
    : getDismissedDuplicateGroupFingerprints(options?.ledgerId);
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
            Boolean(
              curCanon &&
                candCanon &&
                curCanon === candCanon &&
                !isGenericNonMerchantLabel(curCanon),
            ) && diffMs <= sameMerchWindowMs;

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

        // 若有同金額退款／退回入帳／同帳戶回流轉帳抵銷（退錢再俾），自動排除重複警報
        const offsettingInflows = countOffsettingInflowsForCluster(
          entries,
          cluster,
          amountCents,
          oldestMs,
          newestMs,
        );
        if (cluster.length - offsettingInflows <= 1) {
          continue;
        }

        // 若用戶已將完全相同的這組記錄標記為「並非重複・全部保留」，不再重複提醒
        const fingerprint = getDuplicateGroupFingerprint(cluster.map((c) => c.id));
        if (dismissedSet && dismissedSet.has(fingerprint)) {
          continue;
        }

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
      !isGenericNonMerchantLabel(draftCanon) &&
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

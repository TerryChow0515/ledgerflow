import {
  formatHkd,
  getHkDateKey,
  getHkDateParts,
  normalizeMerchantName,
  type AccountDto,
  type JournalEntryDto,
  type JournalLineDto,
} from '@ledgerflow/shared';
import { lookupLearningSuggestion, recordLearningFeedbackInMemory } from './learning-memory';
import {
  loadVault,
  nextUuid,
  recomputeAllAccountBalances,
  runVaultTransaction,
  saveVault,
  SYSTEM_UNCAT_NAME,
  toEpochMs,
  type LedgerVaultData,
} from './local-engine/vault-store';
import { detectGenericFpsTransfer } from './pdf-statement';

export interface DecodedMerchantHint {
  decodedLabel: string;
  lookupGuide: string;
  suggestedCategoryTokens?: string[];
  isPassThroughWallet?: boolean;
}

const HK_MERCHANT_CODE_DECODERS: Array<{
  re: RegExp;
  decodedLabel: string;
  lookupGuide: (dateStr: string, amtStr: string) => string;
  suggestedCategoryTokens?: string[];
  isPassThroughWallet?: boolean;
}> = [
  {
    re: /\balipay(?:\s*hk)?\b|支付寶/i,
    decodedLabel: 'AlipayHK 自動扣帳／掃碼付款',
    lookupGuide: (d, a) =>
      `打開 AlipayHK「我的 → 賬單」查 ${d} 的 ${a}（可直接截圖多筆一次過丟入上方拼圖區自動合併）`,
    isPassThroughWallet: true,
  },
  {
    re: /\bpayme\b/i,
    decodedLabel: 'PayMe 付款或自動增值',
    lookupGuide: (d, a) =>
      `打開 PayMe 首頁交易紀錄查 ${d} 的 ${a}，截圖丟入上方拼圖區即可還原收款商戶`,
    isPassThroughWallet: true,
  },
  {
    re: /wechat\s*pay|微信支付/i,
    decodedLabel: 'WeChat Pay HK 扣款',
    lookupGuide: (d, a) =>
      `打開 WeChat「我 → 服務 → 錢包 → 帳單」查 ${d} 的 ${a}（可截圖丟入拼圖區）`,
    isPassThroughWallet: true,
  },
  {
    re: /(?:^|[\s\-/])fps(?:$|[\s\-/])|\bedda\b|轉數快|快速支付|電子直接付款/i,
    decodedLabel: '銀行 FPS 轉數快／綁定錢包自動扣款',
    lookupGuide: (d, a) =>
      `多數為 AlipayHK／PayMe／Keeta 綁定銀行自動扣數：去錢包 App 查 ${d} 前後的 ${a}，或截圖錢包帳單丟入上方拼圖區！`,
    isPassThroughWallet: true,
  },
  {
    re: /apple\.com\/bill|itunes\.com\/bill/i,
    decodedLabel: 'Apple App Store / iCloud 月費或內購',
    lookupGuide: (d, a) =>
      `打開 iPhone「設定 → 最頂 Apple 帳戶 → 媒體與購買項目 → 購買紀錄」核對 ${d} 的 ${a}`,
    suggestedCategoryTokens: ['訂閱', '娛樂', '固定'],
  },
  {
    re: /\bgoogle\s*\*/i,
    decodedLabel: 'Google Play / YouTube / Google One 扣款',
    lookupGuide: (d, a) =>
      `於 Gmail 搜尋「Google Play」或到 payments.google.com 查 ${d} 的 ${a}`,
    suggestedCategoryTokens: ['訂閱', '娛樂', '固定'],
  },
  {
    re: /hketoll|autotoll|易通行|快易通/i,
    decodedLabel: '香港隧道費（易通行 HKeToll）',
    lookupGuide: (d, a) => `易通行 App 隧道自動繳費（${d} · ${a}）`,
    suggestedCategoryTokens: ['交通'],
  },
  {
    re: /\boctopus\b|aavs|八達通/i,
    decodedLabel: '八達通自動增值（AAVS）',
    lookupGuide: (d, a) =>
      `八達通 App「消費紀錄」可查明細，或直接歸入日常交通／餐飲（${d} · ${a}）`,
    suggestedCategoryTokens: ['交通'],
  },
  {
    re: /taobao|cainiao|tmall|淘寶|天貓|菜鳥/i,
    decodedLabel: '淘寶／天貓網購或菜鳥集運',
    lookupGuide: (d, a) => `打開淘寶「我的訂單」對照 ${d} 折算 ${a} 的訂單`,
    suggestedCategoryTokens: ['購物', '日常'],
  },
];

export function decodeHkStatementMerchantHint(
  merchantName: string,
  occurredAtIso: string,
  amountCents: number,
): DecodedMerchantHint {
  const hk = getHkDateParts(new Date(occurredAtIso));
  const dateStr = `${hk.month}月${hk.day}日`;
  const amtStr = formatHkd(amountCents);

  for (const rule of HK_MERCHANT_CODE_DECODERS) {
    if (rule.re.test(merchantName)) {
      return {
        decodedLabel: rule.decodedLabel,
        lookupGuide: rule.lookupGuide(dateStr, amtStr),
        suggestedCategoryTokens: rule.suggestedCategoryTokens,
        isPassThroughWallet: rule.isPassThroughWallet,
      };
    }
  }

  return {
    decodedLabel: '銀行／信用卡英文商戶簡稱',
    lookupGuide: `可於 Gmail／SMS 搜尋「${amtStr.replace('HK$', '')}」或於 Google 搜尋「${merchantName} HK」確認店舖類型`,
  };
}

export interface UncategorizedClue {
  kind: 'same_amount_history' | 'decoded_code' | 'recurring_pattern' | 'scene_hint';
  confidence: 'high' | 'medium' | 'low';
  badge: string;
  detail: string;
  suggestedMerchantName?: string | null;
  suggestedCategoryId?: string | null;
  suggestedCategoryName?: string | null;
}

export interface UncategorizedEntryAnalysis {
  entry: JournalEntryDto;
  paymentAccountName: string;
  isPassThroughFps: boolean;
  lookupGuide: string;
  sameMerchantEntryIds: string[];
  clues: UncategorizedClue[];
  topSuggestion: {
    merchantName: string | null;
    categoryId: string;
    categoryName: string;
    confidence: 'high' | 'medium' | 'low';
    badge: string;
  } | null;
}

function findCategoryByTokens(
  expenseAccounts: AccountDto[],
  tokens?: string[],
): AccountDto | undefined {
  if (!tokens || tokens.length === 0) return undefined;
  for (const tok of tokens) {
    const hit = expenseAccounts.find(
      (a) => a.name !== SYSTEM_UNCAT_NAME && a.name.includes(tok),
    );
    if (hit) return hit;
  }
  return undefined;
}

export function isEntryUncategorized(entry: JournalEntryDto): boolean {
  if (entry.txKind !== 'expense' && entry.txKind !== 'refund') return false;
  if (entry.isSplit) return false;
  const expLine = entry.lines.find((l) => l.accountKind === 'expense');
  return !expLine || expLine.accountName === SYSTEM_UNCAT_NAME;
}

/**
 * 本機「待分類線索偵探」：對每筆待分類分錄綜合比對過往同金額真實商戶、商戶代碼解碼、每月固定扣款規律及時段場景，
 * 讓用戶唔使靠估都知道該筆扣款極可能係咩，或應該打開邊個 App 查。
 */
export function analyzeUncategorizedEntries(
  vault: LedgerVaultData,
): UncategorizedEntryAnalysis[] {
  const expenseAccounts = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
  const validCatIds = new Set(
    expenseAccounts.filter((a) => a.name !== SYSTEM_UNCAT_NAME).map((a) => a.id),
  );

  const uncatEntries = vault.entries
    .filter(isEntryUncategorized)
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));

  if (uncatEntries.length === 0) return [];

  const categorizedEntries = vault.entries.filter(
    (e) =>
      (e.txKind === 'expense' || e.txKind === 'refund') &&
      !isEntryUncategorized(e),
  );

  // 1) 建立「同金額 -> 歷史真實商戶＋分類頻次」索引
  const byExactAmount = new Map<
    number,
    Map<
      string,
      {
        merchantName: string;
        categoryId: string;
        categoryName: string;
        count: number;
      }
    >
  >();

  for (const e of categorizedEntries) {
    if (detectGenericFpsTransfer(e.merchantName)) continue;
    const expLine = e.lines.find(
      (l) => l.accountKind === 'expense' && l.accountName !== SYSTEM_UNCAT_NAME,
    );
    if (!expLine || !validCatIds.has(expLine.accountId)) continue;
    const bucket = byExactAmount.get(e.amountCents) ?? new Map();
    const key = `${normalizeMerchantName(e.merchantName)}|${expLine.accountId}`;
    const cur = bucket.get(key);
    if (cur) {
      cur.count += 1;
    } else {
      bucket.set(key, {
        merchantName: e.merchantName,
        categoryId: expLine.accountId,
        categoryName: expLine.accountName,
        count: 1,
      });
    }
    byExactAmount.set(e.amountCents, bucket);
  }

  // 2) 建立「同金額跨月固定週期」索引（偵測隱藏月費訂閱）
  const allExpensesByAmount = new Map<number, JournalEntryDto[]>();
  for (const e of vault.entries) {
    if (e.txKind !== 'expense') continue;
    const arr = allExpensesByAmount.get(e.amountCents) ?? [];
    arr.push(e);
    allExpensesByAmount.set(e.amountCents, arr);
  }

  // 3) 同商戶名稱群組（方便非 FPS 的神秘英文商戶一鍵批量歸類）
  const uncatIdsByNormMerch = new Map<string, string[]>();
  for (const e of uncatEntries) {
    if (detectGenericFpsTransfer(e.merchantName)) continue;
    const nm = normalizeMerchantName(e.merchantName);
    if (!nm) continue;
    const list = uncatIdsByNormMerch.get(nm) ?? [];
    list.push(e.id);
    uncatIdsByNormMerch.set(nm, list);
  }

  const fixedBillCat = findCategoryByTokens(expenseAccounts, ['訂閱', '固定', '水電', '娛樂']);
  const foodCat = findCategoryByTokens(expenseAccounts, ['餐飲', '飲食']);
  const transportCat = findCategoryByTokens(expenseAccounts, ['交通']);

  return uncatEntries.map((entry) => {
    const payLine = entry.lines.find(
      (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
    );
    const isPassThroughFps = detectGenericFpsTransfer(entry.merchantName);
    const decoded = decodeHkStatementMerchantHint(
      entry.merchantName,
      entry.occurredAt,
      entry.amountCents,
    );
    const clues: UncategorizedClue[] = [];

    // 線索 A：學習記憶或商戶代碼解碼
    if (!isPassThroughFps) {
      const learned = lookupLearningSuggestion(
        vault.learningMemory,
        entry.merchantName,
        'expense',
        validCatIds,
      );
      if (learned?.expenseAccountId) {
        const cat = expenseAccounts.find((c) => c.id === learned.expenseAccountId);
        if (cat) {
          clues.push({
            kind: 'decoded_code',
            confidence: 'high',
            badge: '學習記憶吻合',
            detail: `與過往確認過的「${learned.canonicalMerchantName ?? entry.merchantName}」相同`,
            suggestedMerchantName: learned.canonicalMerchantName ?? null,
            suggestedCategoryId: cat.id,
            suggestedCategoryName: cat.name,
          });
        }
      }
    }

    if (decoded.suggestedCategoryTokens) {
      const cat = findCategoryByTokens(expenseAccounts, decoded.suggestedCategoryTokens);
      if (cat) {
        clues.push({
          kind: 'decoded_code',
          confidence: 'high',
          badge: decoded.decodedLabel,
          detail: decoded.lookupGuide,
          suggestedCategoryId: cat.id,
          suggestedCategoryName: cat.name,
        });
      }
    }

    // 線索 B：過往完全同金額的已分類真實消費
    const sameAmtMap = byExactAmount.get(entry.amountCents);
    if (sameAmtMap && sameAmtMap.size > 0) {
      const ranked = Array.from(sameAmtMap.values()).sort((a, b) => b.count - a.count);
      const top = ranked[0]!;
      clues.push({
        kind: 'same_amount_history',
        confidence: top.count >= 2 || ranked.length === 1 ? 'high' : 'medium',
        badge: `同金額曾出現 ${top.count} 次`,
        detail: `過往同為 ${formatHkd(entry.amountCents)} 的消費為「${top.merchantName}（${top.categoryName}）」`,
        suggestedMerchantName: isPassThroughFps ? top.merchantName : null,
        suggestedCategoryId: top.categoryId,
        suggestedCategoryName: top.categoryName,
      });
    }

    // 線索 C：跨月同日（±3 天）同金額固定扣款（疑似月費訂閱）
    const sameAmtAll = allExpensesByAmount.get(entry.amountCents) ?? [];
    if (sameAmtAll.length >= 2) {
      const curHk = getHkDateParts(new Date(entry.occurredAt));
      const distinctMonthsNearSameDay = new Set<string>();
      for (const cand of sameAmtAll) {
        const hk = getHkDateParts(new Date(cand.occurredAt));
        if (Math.abs(hk.day - curHk.day) <= 3) {
          distinctMonthsNearSameDay.add(`${hk.year}-${hk.month}`);
        }
      }
      if (distinctMonthsNearSameDay.size >= 2 && fixedBillCat) {
        clues.push({
          kind: 'recurring_pattern',
          confidence: 'medium',
          badge: `每月約 ${curHk.day} 號固定同額`,
          detail: `已在 ${distinctMonthsNearSameDay.size} 個不同月份的相近日子出現 ${formatHkd(entry.amountCents)}，極可能為固定月費／訂閱`,
          suggestedCategoryId: fixedBillCat.id,
          suggestedCategoryName: fixedBillCat.name,
        });
      }
    }

    // 線索 D：金額與香港時間場景輔助判斷（僅作低信心提示，絕不自動胡亂覆寫）
    if (clues.length === 0) {
      const d = new Date(entry.occurredAt);
      const hkHour = (d.getUTCHours() + 8) % 24;
      const hkMin = d.getUTCMinutes();
      const hasRealClockTime = !(hkHour === 12 && hkMin === 0);

      if (entry.amountCents >= 450 && entry.amountCents <= 2800 && transportCat) {
        clues.push({
          kind: 'scene_hint',
          confidence: 'low',
          badge: '小額車費／便利店區間',
          detail: `${formatHkd(entry.amountCents)} 常見於港鐵／巴士車費或便利店飲品`,
          suggestedCategoryId: transportCat.id,
          suggestedCategoryName: transportCat.name,
        });
      } else if (
        hasRealClockTime &&
        ((hkHour >= 7 && hkHour <= 10) || (hkHour >= 11 && hkHour <= 14) || (hkHour >= 18 && hkHour <= 21)) &&
        entry.amountCents >= 2800 &&
        entry.amountCents <= 18000 &&
        foodCat
      ) {
        clues.push({
          kind: 'scene_hint',
          confidence: 'low',
          badge: '用餐時段金額吻合',
          detail: `發生於 ${String(hkHour).padStart(2, '0')}:${String(hkMin).padStart(2, '0')} 用餐時段（${formatHkd(entry.amountCents)}）`,
          suggestedCategoryId: foodCat.id,
          suggestedCategoryName: foodCat.name,
        });
      }
    }

    const actionable = clues.find((c) => c.suggestedCategoryId);
    const normM = normalizeMerchantName(entry.merchantName);
    const clusterIds = !isPassThroughFps && normM ? (uncatIdsByNormMerch.get(normM) ?? [entry.id]) : [entry.id];

    return {
      entry,
      paymentAccountName: payLine?.accountName ?? '帳戶',
      isPassThroughFps,
      lookupGuide: decoded.lookupGuide,
      sameMerchantEntryIds: clusterIds,
      clues,
      topSuggestion: actionable?.suggestedCategoryId
        ? {
            merchantName: actionable.suggestedMerchantName ?? null,
            categoryId: actionable.suggestedCategoryId,
            categoryName: actionable.suggestedCategoryName ?? '',
            confidence: actionable.confidence,
            badge: actionable.badge,
          }
        : null,
    };
  });
}

// --- 多截圖／多來源「拼圖合併引擎（Multi-Source Puzzle Solver）」 ---

export interface PuzzlePiece {
  id: string;
  sourceLabel: string; // e.g. 'alipay_shot1.png' / '貼上文字'
  merchantName: string;
  amountCents: number;
  occurredAt: string;
  hasExplicitDate: boolean;
  txKind: 'expense' | 'refund' | 'income';
  suggestedCategoryId: string | null;
  suggestedCategoryName: string | null;
  receiptKey?: string | null;
}

export interface PuzzleMatchProposal {
  id: string;
  kind: 'single' | 'combo_split';
  targetEntry: JournalEntryDto;
  pieces: PuzzlePiece[];
  confidence: 'high' | 'medium';
  matchReason: string;
  ambiguousCollision: boolean;
  selected: boolean;
}

/**
 * 將用戶丟入的多張 AlipayHK／PayMe／Keeta／收據截圖或 CSV 文字碎片，
 * 與帳本中「待分類」的銀行月結單分錄作拼圖配對（支援 1 對 1 精準配對 + 多筆子單加總拆帳配對！）。
 */
export function solveUncategorizedPuzzle(
  uncatEntries: JournalEntryDto[],
  pieces: PuzzlePiece[],
): {
  matches: PuzzleMatchProposal[];
  unmatchedPieces: PuzzlePiece[];
} {
  // 只配對具有真實商戶資訊的支出碎片（過濾掉另一張同樣只寫 FPS 的碎片及還款通知）
  const validPieces = pieces.filter(
    (p) =>
      p.txKind === 'expense' &&
      p.amountCents > 0 &&
      p.merchantName.trim().length > 0 &&
      !detectGenericFpsTransfer(p.merchantName),
  );

  const candidates = uncatEntries
    .filter((e) => e.txKind === 'expense' && e.amountCents > 0)
    .slice()
    .sort((a, b) => toEpochMs(a.occurredAt) - toEpochMs(b.occurredAt));

  // 統計同一日同金額的待分類筆數，用於防誤配碰撞保護（v8.1 A4）
  const uncatDayAmtCount = new Map<string, number>();
  const uncatGlobalAmtCount = new Map<number, number>();
  for (const u of candidates) {
    const dk = `${getHkDateKey(u.occurredAt)}|${u.amountCents}`;
    uncatDayAmtCount.set(dk, (uncatDayAmtCount.get(dk) ?? 0) + 1);
    uncatGlobalAmtCount.set(u.amountCents, (uncatGlobalAmtCount.get(u.amountCents) ?? 0) + 1);
  }

  const pieceGlobalAmtCount = new Map<number, number>();
  for (const p of validPieces) {
    pieceGlobalAmtCount.set(p.amountCents, (pieceGlobalAmtCount.get(p.amountCents) ?? 0) + 1);
  }

  const usedEntryIds = new Set<string>();
  const usedPieceIds = new Set<string>();
  const matches: PuzzleMatchProposal[] = [];

  // Pass 1：1 對 1 同金額配對（按時間差距最小優先）
  interface PairScore {
    entry: JournalEntryDto;
    piece: PuzzlePiece;
    diffHours: number;
    confidence: 'high' | 'medium';
    reason: string;
    ambiguous: boolean;
    score: number;
  }

  const pairCandidates: PairScore[] = [];
  for (const entry of candidates) {
    const entryMs = toEpochMs(entry.occurredAt);
    const entryDayKey = getHkDateKey(entry.occurredAt);

    for (const piece of validPieces) {
      if (piece.amountCents !== entry.amountCents) continue;
      const pieceMs = toEpochMs(piece.occurredAt);
      const diffMs = Math.abs(entryMs - pieceMs);
      const diffHours = diffMs / (60 * 60 * 1000);
      const sameHkDay = piece.hasExplicitDate && getHkDateKey(piece.occurredAt) === entryDayKey;
      const uniqueAmountEverywhere =
        (uncatGlobalAmtCount.get(entry.amountCents) ?? 0) === 1 &&
        (pieceGlobalAmtCount.get(piece.amountCents) ?? 0) === 1;

      if (piece.hasExplicitDate) {
        // 有明確日期：一般容許 T+3（72 小時）銀行過帳時差；若全帳本唯一同金額（含截圖無年份被預設為今日的情況）放寬至 35 天
        const maxHours = uniqueAmountEverywhere ? 35 * 24 : 72;
        if (diffHours > maxHours) continue;

        const dayCollision = (uncatDayAmtCount.get(`${entryDayKey}|${entry.amountCents}`) ?? 0) > 1;
        const confidence: 'high' | 'medium' =
          (sameHkDay || diffHours <= 24) && !dayCollision ? 'high' : 'medium';
        const reason = sameHkDay
          ? `同日（${entryDayKey.slice(5)}）金額完全吻合`
          : diffHours <= 72
            ? `相距約 ${Math.max(1, Math.round(diffHours))} 小時（銀行過帳時差內）且金額完全吻合`
            : `唯一精確金額 ${formatHkd(entry.amountCents)} 跨日配對吻合`;

        pairCandidates.push({
          entry,
          piece,
          diffHours,
          confidence,
          reason,
          ambiguous: dayCollision,
          score: (sameHkDay ? 1000 : diffHours <= 72 ? 600 : 250) - Math.min(diffHours, 240),
        });
      } else if (uniqueAmountEverywhere) {
        // 截圖未印日期，但此精確金額（如 HK$94.70）在待分類與截圖碎片中均為唯一一筆
        pairCandidates.push({
          entry,
          piece,
          diffHours: 999,
          confidence: 'medium',
          reason: `唯一精確金額 ${formatHkd(entry.amountCents)} 吻合（截圖未顯示日期）`,
          ambiguous: false,
          score: 200,
        });
      }
    }
  }

  pairCandidates.sort((a, b) => b.score - a.score);

  for (const cand of pairCandidates) {
    if (usedEntryIds.has(cand.entry.id) || usedPieceIds.has(cand.piece.id)) continue;
    usedEntryIds.add(cand.entry.id);
    usedPieceIds.add(cand.piece.id);
    matches.push({
      id: `puz_1to1_${cand.entry.id}`,
      kind: 'single',
      targetEntry: cand.entry,
      pieces: [cand.piece],
      confidence: cand.confidence,
      matchReason: cand.reason,
      ambiguousCollision: cand.ambiguous,
      // 若同日有多筆同金額碰撞，預設不自動勾選，交由用戶確認（防誤配）
      selected: !cand.ambiguous,
    });
  }

  // Pass 2：2 筆或 3 筆同日碎片加總 = 單筆待分類銀行扣款（例如兩張單合併扣數或一次增值分兩次買）
  const remainingEntries = candidates.filter((e) => !usedEntryIds.has(e.id));
  const remainingPieces = validPieces.filter((p) => !usedPieceIds.has(p.id));

  for (const entry of remainingEntries) {
    if (usedEntryIds.has(entry.id)) continue;
    const entryMs = toEpochMs(entry.occurredAt);
    const nearby = remainingPieces.filter(
      (p) =>
        !usedPieceIds.has(p.id) &&
        p.amountCents < entry.amountCents &&
        (!p.hasExplicitDate || Math.abs(toEpochMs(p.occurredAt) - entryMs) <= 36 * 60 * 60 * 1000),
    );
    if (nearby.length < 2) continue;

    let comboFound: PuzzlePiece[] | null = null;
    // 嘗試 2 筆組合
    for (let i = 0; i < nearby.length && !comboFound; i++) {
      for (let j = i + 1; j < nearby.length; j++) {
        if (nearby[i]!.amountCents + nearby[j]!.amountCents === entry.amountCents) {
          comboFound = [nearby[i]!, nearby[j]!];
          break;
        }
      }
    }
    // 嘗試 3 筆組合（上限前 15 個候選避免組合爆炸）
    if (!comboFound && nearby.length >= 3) {
      const cap = Math.min(15, nearby.length);
      for (let i = 0; i < cap && !comboFound; i++) {
        for (let j = i + 1; j < cap && !comboFound; j++) {
          for (let k = j + 1; k < cap; k++) {
            if (
              nearby[i]!.amountCents + nearby[j]!.amountCents + nearby[k]!.amountCents ===
              entry.amountCents
            ) {
              comboFound = [nearby[i]!, nearby[j]!, nearby[k]!];
              break;
            }
          }
        }
      }
    }

    if (comboFound) {
      usedEntryIds.add(entry.id);
      for (const p of comboFound) usedPieceIds.add(p.id);
      matches.push({
        id: `puz_combo_${entry.id}`,
        kind: 'combo_split',
        targetEntry: entry,
        pieces: comboFound,
        confidence: 'medium',
        matchReason: `${comboFound.length} 筆碎片金額相加正好等於 ${formatHkd(entry.amountCents)}（自動拆帳合併）`,
        ambiguousCollision: false,
        selected: true,
      });
    }
  }

  const unmatchedPieces = validPieces.filter((p) => !usedPieceIds.has(p.id));
  return { matches, unmatchedPieces };
}

export interface ApplyPuzzleResolutionItem {
  targetEntryId: string;
  pieces: Array<{
    merchantName: string;
    amountCents: number;
    expenseAccountId: string;
    receiptKey?: string | null;
    sourceLabel?: string | null;
  }>;
}

/**
 * 原子寫入拼圖合併結果：
 * - 1 對 1：就地更新商戶名稱、支出分類與收據附件
 * - 多對 1（combo_split）：就地升級為平衡的多分類拆帳分錄（借方拆為多行支出，貸方原付款帳戶金額分毫不變！）
 */
export async function localApplyPuzzleResolutions(
  items: ApplyPuzzleResolutionItem[],
): Promise<{ resolvedCount: number; entries: JournalEntryDto[] }> {
  if (items.length === 0) return { resolvedCount: 0, entries: [] };

  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const expById = new Map(
      vault.accounts.filter((a) => a.kind === 'expense').map((a) => [a.id, a]),
    );
    const defaultExp =
      vault.accounts.find((a) => a.kind === 'expense' && a.name !== SYSTEM_UNCAT_NAME) ??
      vault.accounts.find((a) => a.kind === 'expense');

    const resolved: JournalEntryDto[] = [];

    for (const item of items) {
      if (item.pieces.length === 0) continue;
      const entry = vault.entries.find((e) => e.id === item.targetEntryId);
      if (!entry || entry.txKind !== 'expense') continue;

      const payLine = entry.lines.find(
        (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
      );
      if (!payLine) continue;

      const prevRawName = entry.merchantName;
      const firstReceipt = item.pieces.find((p) => p.receiptKey)?.receiptKey ?? null;
      if (firstReceipt && !entry.receiptKey) {
        entry.receiptKey = firstReceipt;
      }

      if (item.pieces.length === 1) {
        const p = item.pieces[0]!;
        const cat = expById.get(p.expenseAccountId) ?? defaultExp;
        if (!cat) continue;
        entry.merchantName = p.merchantName.trim().slice(0, 120) || entry.merchantName;
        entry.lines = [
          {
            id: nextUuid(),
            entryId: entry.id,
            accountId: cat.id,
            accountName: cat.name,
            accountKind: 'expense',
            side: 'debit',
            deltaCents: entry.amountCents,
            note: null,
          },
          payLine,
        ];
        entry.isSplit = false;
        const noteTag = `🧩 拼圖還原自「${prevRawName}」`;
        entry.note = entry.note
          ? entry.note.includes('拼圖還原')
            ? entry.note
            : `${entry.note} · ${noteTag}`.slice(0, 240)
          : noteTag.slice(0, 240);

        vault.learningMemory = recordLearningFeedbackInMemory(
          vault.learningMemory,
          {
            rawMerchantName: entry.merchantName,
            correctedMerchantName: null,
            txKind: 'expense',
            accountId: payLine.accountId,
            counterAccountId: null,
            expenseAccountId: cat.id,
            wasCorrected: true,
            source: 'edit_entry',
          },
          vault.accounts,
        );
      } else {
        const pieceSum = item.pieces.reduce((s, p) => s + p.amountCents, 0);
        if (pieceSum !== entry.amountCents) continue;

        const splitLines: JournalLineDto[] = [];
        for (const p of item.pieces) {
          const cat = expById.get(p.expenseAccountId) ?? defaultExp;
          if (!cat) continue;
          splitLines.push({
            id: nextUuid(),
            entryId: entry.id,
            accountId: cat.id,
            accountName: cat.name,
            accountKind: 'expense',
            side: 'debit',
            deltaCents: p.amountCents,
            note: p.merchantName.trim().slice(0, 80) || null,
          });
        }
        if (splitLines.length < 2) continue;

        const joinedNames = item.pieces
          .map((p) => p.merchantName.trim())
          .filter(Boolean)
          .join(' + ')
          .slice(0, 120);
        entry.merchantName = joinedNames || entry.merchantName;
        entry.lines = [...splitLines, payLine];
        entry.isSplit = true;
        entry.note = `🧩 組合拼圖拆帳（原紀錄：${prevRawName}）`.slice(0, 240);
      }

      entry.status = 'confirmed';
      entry.isUserLocked = true;
      resolved.push(entry);
    }

    if (resolved.length > 0) {
      recomputeAllAccountBalances(vault);
      await saveVault(vault);
    }
    return { resolvedCount: resolved.length, entries: resolved };
  });
}

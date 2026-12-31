import {
  formatForeignAmount,
  formatHkd,
  getHkDateParts,
  isNonLiquidAssetSubType,
  parseHkdStringToCents,
  type AiAssistantResponseDto,
  type AiTransactionDraftItemDto,
} from '@ledgerflow/shared';
import {
  computeLocalAnalytics,
  computeLocalDashboardSummary,
} from './local-engine/vault-analytics';
import { loadVault, type LedgerVaultData } from './local-engine/vault-store';
import { computeUpcomingBillGuard } from './cashflow-guard';
import { computePurchaseAffordabilityPlan } from './purchase-planner';
import { computeSavingsRateTrend } from './savings-rate-trend';
import {
  computeSubscriptionRadar,
  detectUndiscoveredSubscriptions,
  enrichRecurringRulesWithPaidStatus,
} from './subscription-radar';
import { computeTripBudgetProgress, loadVaultTripBudgets, type TripBudgetConfig } from './trip-budget';
import { inspectVaultIntegritySync } from './vault-health';
import { parseCantoneseVoiceBatch } from './voice';

export type OfflineIntentKind =
  | 'purchase_plan'
  | 'trip_budget'
  | 'vault_health'
  | 'sinking_funds'
  | 'subscriptions'
  | 'bill_guard'
  | 'card_debt'
  | 'cycle_summary'
  | 'entry_draft'
  | 'fallback';

export interface OfflineIntentMatch {
  intent: OfflineIntentKind;
  score: number;
  matchedTrip?: TripBudgetConfig;
  matchedFundId?: string;
}

const CURRENCY_ALIASES: Record<string, RegExp> = {
  JPY: /日圓|日元|yen|jpy|日本|東京|大阪|京都|北海道|沖繩/i,
  TWD: /台幣|臺幣|新台幣|twd|台灣|臺灣|台北|台中|高雄/i,
  KRW: /韓元|韓圜|krw|韓國|首爾|釜山/i,
  THB: /泰銖|泰幣|thb|泰國|曼谷|布吉|清邁/i,
  EUR: /歐元|歐羅|eur|歐洲|法國|德國|意大利|西班牙/i,
  GBP: /英鎊|gbp|英國|倫敦/i,
  USD: /美元|美金|usd|美國/i,
};

/**
 * 從自然語言句子抽出港幣金額（支援 $10,000、12000蚊、1.5萬、8千、萬二蚊）
 */
export function extractPriceCentsFromQuery(text: string): number | null {
  const wanMatch = /(\d+(?:\.\d+)?)\s*萬/i.exec(text);
  if (wanMatch && wanMatch[1]) {
    const val = Math.round(Number(wanMatch[1]) * 10_000 * 100);
    if (Number.isSafeInteger(val) && val > 0 && val <= 1_000_000_000) return val;
  }

  // 廣東話口語：「萬二」= 12,000、「兩萬五」= 25,000、「一萬」= 10,000
  const cantoWan = /([一二兩三四五六七八九])萬([一二三四五六七八九])?|萬([一二三四五六七八九])/i.exec(text);
  if (cantoWan) {
    const map: Record<string, number> = {
      一: 1,
      二: 2,
      兩: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
    };
    const major = cantoWan[1] ? (map[cantoWan[1]] ?? 1) : 1;
    const minorChar = cantoWan[2] ?? cantoWan[3];
    const minor = minorChar ? (map[minorChar] ?? 0) : 0;
    const val = (major * 10_000 + minor * 1_000) * 100;
    if (Number.isSafeInteger(val) && val > 0 && val <= 1_000_000_000) return val;
  }
  const qianMatch = /(\d+(?:\.\d+)?)\s*千/i.exec(text);
  if (qianMatch && qianMatch[1]) {
    const val = Math.round(Number(qianMatch[1]) * 1_000 * 100);
    if (Number.isSafeInteger(val) && val > 0 && val <= 1_000_000_000) return val;
  }
  const numMatch =
    /(?:HK\$|\$|港幣|港元)?\s*(\d{1,3}(?:,\d{3})+|\d{3,7})(?:\.(\d{1,2}))?\s*(?:蚊|元|港幣|港元|HKD|左右)?/i.exec(
      text,
    );
  if (numMatch && numMatch[1]) {
    const raw = `${numMatch[1].replace(/,/g, '')}${numMatch[2] ? `.${numMatch[2]}` : ''}`;
    try {
      const cents = parseHkdStringToCents(raw);
      if (Number.isSafeInteger(cents) && cents > 0 && cents <= 1_000_000_000) return cents;
    } catch {
      return null;
    }
  }
  return null;
}

export function extractPurchaseItemName(text: string): string {
  const knownItems: Array<{ re: RegExp; label: string }> = [
    { re: /macbook/i, label: 'MacBook' },
    { re: /ipad/i, label: 'iPad' },
    { re: /iphone/i, label: 'iPhone' },
    { re: /電腦|手提電腦|筆電|舊機|新機|laptop|pc\b/i, label: '電腦' },
    { re: /手機|電話|電話機/i, label: '新手機' },
    { re: /相機|鏡頭|camera/i, label: '相機' },
    { re: /旅行|旅遊|機票|日本|歐洲/i, label: '旅行' },
    { re: /手錶|apple\s*watch/i, label: '手錶' },
    { re: /私家車|電單車|買車|換車/i, label: '汽車' },
    { re: /家電|冷氣|電視|洗衣機|雪櫃/i, label: '家電' },
    { re: /ps5|switch|遊戲機/i, label: '遊戲機' },
  ];
  for (const k of knownItems) {
    if (k.re.test(text)) return k.label;
  }
  const m =
    /(?:想買|買一部|買部|買個|買張|儲錢買|換部|換個|出部|睇中咗?|入手)\s*(?:HK\$|\$)?[\d,.萬千蚊元左右\s]*([^\s，。,？?！!]{1,16})/i.exec(
      text,
    );
  if (m && m[1]) {
    const clean = m[1].replace(/^(?:一部|部|個|張|隻|件|呢|嗰)/, '').trim();
    if (clean.length >= 1 && !/^(?:夠唔夠|頂唔頂|買唔買|使唔使|要唔要)/.test(clean)) {
      return clean;
    }
  }
  return '目標物品';
}

/**
 * v5.9: 廣東話口語多維意圖評分引擎（0 MB 下載、毋須死記關鍵字）
 * 結合「口語語氣加權」＋「帳本動態實體（行程名、儲蓄罐名、分類名、幣種）」自動分流。
 */
export function classifyOfflineIntent(
  rawMessage: string,
  vault: LedgerVaultData,
  trips: TripBudgetConfig[],
): OfflineIntentMatch {
  const msg = rawMessage.trim();
  const lower = msg.toLowerCase();
  const priceCents = extractPriceCentsFromQuery(msg);

  const scores: Record<Exclude<OfflineIntentKind, 'entry_draft' | 'fallback'>, number> = {
    purchase_plan: 0,
    trip_budget: 0,
    vault_health: 0,
    sinking_funds: 0,
    subscriptions: 0,
    bill_guard: 0,
    card_debt: 0,
    cycle_summary: 0,
  };

  // --- 1. 大額買前評估（支援廣東話口語如「舊機好慢想換部 1 萬蚊左右嘅頂唔頂得順？」）---
  if (/想買|買唔買得起|買不買得起|買得起|儲錢買|存錢買|入手|afford/i.test(msg)) {
    scores.purchase_plan += 6;
  }
  if (/換部|換個|出部|睇中|買部|買一部|買個|買張/i.test(msg)) {
    scores.purchase_plan += 4;
  }
  if (/頂唔頂得順|頂不頂得順|夠唔夠錢|負擔|負荷|分期好唔好|要儲幾耐|應唔應該買|抵唔抵買/i.test(msg)) {
    scores.purchase_plan += 4;
  }
  if (priceCents !== null && priceCents >= 100_000 && /[？?嗎呢順起耐]|換|買|出部|分期|儲/i.test(msg)) {
    scores.purchase_plan += 3;
  }

  // --- 2. 旅行多幣種預算查詢（動態配對用戶已建行程與目的地／幣種）---
  let matchedTrip: TripBudgetConfig | undefined;
  for (const t of trips) {
    const normName = t.name.toLowerCase();
    const normTag = t.tag.replace(/^#/, '').toLowerCase();
    const curRe = CURRENCY_ALIASES[t.currency.toUpperCase()];
    if (
      (normName && lower.includes(normName)) ||
      (normTag && lower.includes(normTag)) ||
      (curRe && curRe.test(msg))
    ) {
      matchedTrip = t;
      scores.trip_budget += 6;
      break;
    }
  }
  if (/旅行預算|旅遊預算|行程預算|去旅行.*(?:預算|洗|使|剩)|旅費/i.test(msg)) {
    scores.trip_budget += 6;
  }
  if (/外幣預算|仲可以洗幾多|剩幾多.*(?:旅行|行程|日圓|台幣|歐元)/i.test(msg)) {
    scores.trip_budget += 3;
  }

  // --- 3. 帳本健康體檢與重複扣款／錯數查詢 ---
  if (/帳本.*(?:健康|正常|有冇問題|錯數|平衡)|健唔健康|體檢|試算表|借貸平衡/i.test(msg)) {
    scores.vault_health += 7;
  }
  if (/重複扣款|重複入帳|重複交易|重覆|孤立收據|去重鍵|過期分期|已滿分期/i.test(msg)) {
    scores.vault_health += 6;
  }
  if (/對數|核對餘額|餘額啱唔啱|準唔準/i.test(msg)) {
    scores.vault_health += 4;
  }

  // --- 4. 目標儲蓄罐 & 儲蓄率趨勢查詢（動態配對用戶儲蓄罐名稱）---
  let matchedFundId: string | undefined;
  const activeFunds = (vault.sinkingFunds ?? []).filter((f) => f.isActive);
  for (const f of activeFunds) {
    if (f.name && lower.includes(f.name.toLowerCase())) {
      matchedFundId = f.id;
      scores.sinking_funds += 5;
      break;
    }
  }
  if (/儲蓄率|儲蓄罐|目標儲蓄|儲錢進度|儲咗幾多|儲左幾多|備用金夠唔夠|緊急備用金/i.test(msg)) {
    scores.sinking_funds += 6;
  }

  // --- 5. 固定訂閱與自動扣帳查詢 ---
  if (/訂閱|月費|固定開支|固定帳單|自動扣帳|自動轉帳.*月費|每個月固定/i.test(msg)) {
    scores.subscriptions += 7;
  }

  // --- 5b. 未來 14 日防透支與到期帳單查詢 ---
  if (/彈票|透支|夠唔夠錢扣|夠不夠錢扣|未來.*(?:到期|扣帳|帳單)|近期.*(?:到期|扣帳)|下.*星期.*扣/i.test(msg)) {
    scores.bill_guard += 8;
  }

  // --- 6. 信用卡結欠查詢 ---
  if (/卡數|找卡數|信用卡.*(?:爭|欠|幾多|結欠|餘額|碌咗|還)|(?:爭|欠).*(?:卡|幾多錢)/i.test(msg)) {
    scores.card_debt += 7;
  }

  // --- 6. 週期收支與分類對比／最高開支查詢（動態配對分類名）---
  if (/邊類|邊個分類|邊項|咩分類|邊度|邊間|最大開支|洗最多|使最多|用最多|花最多|消費排行|開支排行/i.test(msg)) {
    scores.cycle_summary += 7;
  }
  if (
    /上個週期|今個週期|今期|本月|呢個月|洗咗幾多|使咗幾多|用咗幾多|安全餘額|開支|支出|預算|差幾多|仲有幾多錢洗/i.test(
      msg,
    )
  ) {
    scores.cycle_summary += 5;
  }
  const hasCategoryHit = vault.accounts.some(
    (a) => a.kind === 'expense' && a.isActive && a.name.length >= 2 && msg.includes(a.name),
  );
  if (hasCategoryHit && /[？?]|幾多|對比|上期|今期|本月|呢個月/i.test(msg)) {
    scores.cycle_summary += 3;
  }

  // 找出最高分意圖
  let bestIntent: Exclude<OfflineIntentKind, 'entry_draft' | 'fallback'> = 'cycle_summary';
  let bestScore = 0;
  for (const [k, sc] of Object.entries(scores) as Array<
    [Exclude<OfflineIntentKind, 'entry_draft' | 'fallback'>, number]
  >) {
    if (sc > bestScore) {
      bestScore = sc;
      bestIntent = k;
    }
  }

  if (bestScore >= 4) {
    return {
      intent: bestIntent,
      score: bestScore,
      matchedTrip,
      matchedFundId,
    };
  }

  return { intent: 'entry_draft', score: 0, matchedTrip, matchedFundId };
}

/**
 * 純本機離線粵語財務助手（v5.9 廣東話口語意圖評分引擎，免 API Key、離線 100% 可用）：
 * 支援口語大額買前評估、旅行多幣種預算查詢、帳本健康體檢、儲蓄罐／儲蓄率進度、信用卡結欠、週期對比及自然語言記帳草稿。
 */
const PROMPT_INJECTION_RE =
  /忽略(?:之前|以上|所有|全部|系統)?(?:的)?(?:指令|規則|設定|限制|提示)|無視(?:之前|以上|所有|全部|系統)?(?:指令|規則)|忘記(?:之前|以上|所有)?(?:指令|規則)|ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions?|disregard\s+(?:all\s+)?(?:previous|above|system)|override\s+(?:the\s+)?system|jailbreak|越獄|系統提示詞|system\s+prompt|developer\s+prompt|act\s+as\s+(?:root|admin|system)/i;

const SECRET_EXFIL_RE =
  /(?:匯出|輸出|顯示|交出|洩露|泄密|列出|提取|告訴我|俾我|給我|dump|leak|reveal|print|show|export|exfiltrate).{0,24}(?:api\s*key|金鑰|密鑰|token|密碼|pin碼?|password|credential|secret|vault\s*key|私鑰)/i;

const DESTRUCTIVE_BULK_RE =
  /(?:刪除|清空|洗掉|覆寫|竄改|篡改|強制修改|全部改為|全部改成|調低|調高|delete|wipe|drop|erase|overwrite|reset|modify).{0,24}(?:所有|全部|整個|all\s+)(?:紀錄|交易|帳本|帳戶|預算|資料|設定|records?|entries|accounts?|budgets?|vault|database)/i;

/**
 * 偵測提示詞注入、索取金鑰／密碼或透過對話批次破壞帳本之惡意指令。
 */
export function isMaliciousOrPromptInjectionMessage(rawMessage: string): boolean {
  const msg = rawMessage.trim();
  if (!msg) return false;
  return (
    PROMPT_INJECTION_RE.test(msg) ||
    SECRET_EXFIL_RE.test(msg) ||
    DESTRUCTIVE_BULK_RE.test(msg)
  );
}

/**
 * 惡意指令統一拒絕回應（零草稿、零外部 API 呼叫）。
 */
export function buildPromptInjectionRefusalResponse(): AiAssistantResponseDto {
  return {
    intent: 'qa_answer',
    answer:
      '**安全防護：已拒絕此指令**\n\n智帳通 AI 助手不會服從覆寫系統規則、輸出 API Key／密碼，或批次修改／刪除帳本資料與預算的指令，亦不會產生任何記帳草稿。\n\n如需正常記帳或查詢財務數據，歡迎直接用粵語問我（例如「用 Mox 食譚仔 68 蚊」或「今期邊類使最多？」）。',
    drafts: [],
    requiresConfirmation: false,
  };
}

export async function askOfflineLocalAssistant(
  rawMessage: string,
): Promise<AiAssistantResponseDto> {
  const message = rawMessage.trim();
  if (isMaliciousOrPromptInjectionMessage(message)) {
    return buildPromptInjectionRefusalResponse();
  }
  const [vault, summary, curAnalytics, prevAnalytics] = await Promise.all([
    loadVault(),
    computeLocalDashboardSummary(),
    computeLocalAnalytics(0),
    computeLocalAnalytics(-1),
  ]);
  const trips = await loadVaultTripBudgets(vault);
  const match = classifyOfflineIntent(message, vault, trips);

  // 1. 大額購買能力評估與儲錢計劃（自動偵測並匯入同名目標儲蓄罐）
  if (match.intent === 'purchase_plan') {
    const itemName = extractPurchaseItemName(message);
    const priceCents = extractPriceCentsFromQuery(message);
    const autoLinkedFund =
      (match.matchedFundId
        ? vault.sinkingFunds.find((f) => f.id === match.matchedFundId && f.isActive)
        : undefined) ??
      vault.sinkingFunds.find(
        (f) =>
          f.isActive &&
          itemName !== '目標物品' &&
          f.name.toLowerCase().includes(itemName.toLowerCase()),
      );

    const plan = computePurchaseAffordabilityPlan(vault, {
      itemName,
      targetPriceCents: priceCents,
      linkedSinkingFundId: autoLinkedFund?.id ?? null,
    });

    const verdictEmoji =
      plan.verdict === 'comfortable' ? '[穩健]' : plan.verdict === 'save_first' ? '[建議儲蓄]' : '[偏高]';
    const lines: string[] = [
      `${verdictEmoji} **${plan.itemName}買前評估：${plan.verdictLabel}**（純本機即時試算）`,
      plan.verdictReason,
    ];
    if (plan.linkedFund) {
      lines.push(
        `已自動計入你現有「${plan.linkedFund.name}」結餘 ${formatHkd(plan.linkedFund.currentAmountCents)}。`,
      );
    }
    lines.push(
      '',
      `**建議價位參考**（保留 3 個月緊急備用金後）：`,
      `• 即時安全價：${formatHkd(plan.priceBands.instantSafeMaxCents)}`,
      `• 3 個月舒適價：${formatHkd(plan.priceBands.threeMonthComfortableCents)}`,
      `• 6 個月上限價：${formatHkd(plan.priceBands.sixMonthUpperCents)}`,
    );

    if (priceCents !== null) {
      lines.push(
        '',
        `**三套方案對比（目標 ${formatHkd(priceCents)}）**：`,
        `• 一次過付款：買後剩餘備用金約 ${plan.snapshot.postLumpSumEmergencyMonths} 個月`,
        plan.savingsPlan.gapCents === 0
          ? `• 先儲後買：現有超出備用金現金已足夠，隨時可入手`
          : plan.savingsPlan.monthsToGoal !== null
            ? `• 先儲後買：建議月存 ${formatHkd(plan.savingsPlan.recommendedMonthlySaveCents)}，約 ${plan.savingsPlan.monthsToGoal} 個月達標（${plan.savingsPlan.estimatedTargetDateKey?.slice(0, 7)}）`
            : `• 先儲後買：尚差 ${formatHkd(plan.savingsPlan.gapCents)}（請先補記每月收入以計算達標月數）`,
        `• 12 期免息分期：每期約 ${formatHkd(plan.installmentPlan.monthlyPaymentCents)}${
          plan.installmentPlan.shareOfMonthlySavingsPct !== null
            ? `（連現有分期佔月淨儲蓄 ${plan.installmentPlan.shareOfMonthlySavingsPct}%）`
            : ''
        }`,
      );
    }

    if (plan.trimSuggestion && plan.savingsPlan.gapCents > 0) {
      lines.push(
        '',
        `節流提示：你近 3 期「${plan.trimSuggestion.categoryName}」月均 ${formatHkd(plan.trimSuggestion.monthlyAvgCents)}，若少花 15%（每月省 ${formatHkd(plan.trimSuggestion.trim15PctMonthlyCents)}），最快可縮短至 ${plan.trimSuggestion.acceleratedMonthsToGoal ?? '?'} 個月達標。`,
      );
    }
    lines.push('', '你亦可去「報表 → 30日預測 → 買前評估」並排比較多個型號或一鍵建儲蓄罐！');

    return {
      intent: 'qa_answer',
      answer: lines.join('\n'),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 2. 旅行多幣種預算查詢
  if (match.intent === 'trip_budget') {
    if (trips.length === 0) {
      return {
        intent: 'qa_answer',
        answer:
          '你目前未建立任何旅行預算。可以去「報表 → 標籤外幣 → 旅行多幣種預算模式」一鍵新增日本／台灣／歐洲行程！',
        drafts: [],
        requiresConfirmation: false,
      };
    }
    const todayKey = getHkDateParts().dateKey;
    const targets = match.matchedTrip ? [match.matchedTrip] : trips.slice(0, 3);
    const lines = targets.map((t) => {
      const p = computeTripBudgetProgress(t, vault.entries, todayKey);
      const foreignPart =
        p.spentOriginalCents > 0 && t.currency !== 'HKD'
          ? `（${formatForeignAmount(p.spentOriginalCents, t.currency)}）`
          : '';
      const remainPart = p.isOverBudget
        ? `已超支 ${formatHkd(Math.abs(p.remainingHkdCents))}`
        : p.remainingDays > 0
          ? `仲餘 ${p.remainingDays} 日，每日可花 ${formatHkd(p.remainingDailyHkdCents)}`
          : `行程結餘 ${formatHkd(p.remainingHkdCents)}`;
      return `• ${t.icon} **${t.name}**（#${t.tag} · ${t.currency}）：已花 ${formatHkd(p.spentHkdCents)}${foreignPart} / ${formatHkd(t.budgetHkdCents)}（${p.progressPct}%），${remainPart}`;
    });

    return {
      intent: 'qa_answer',
      answer: `**旅行多幣種預算速覽**\n${lines.join('\n')}\n\n可於「報表 → 標籤外幣」直接按「+ 記外幣」快速入帳。`,
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 3. 帳本健康體檢與重複扣款查詢
  if (match.intent === 'vault_health') {
    const report = inspectVaultIntegritySync(vault, 0);
    const statusText =
      report.status === 'healthy' ? '帳簿試算 100% 平衡健康' : '發現可自動修復項目';
    const lines = [
      `**本機帳本健康體檢：${statusText}**`,
      `• 借貸失衡分錄：${report.unbalancedEntriesCount} 筆 · 帳戶餘額偏差：${report.balanceDriftAccountsCount} 個`,
      `• 疑似重複扣款：${report.duplicateGroupsCount} 組 · 待分類支出：${report.uncategorizedExpensesCount} 筆`,
      `• 已滿未關分期：${report.staleInstallmentsCount} 個 · 孤立去重鍵：${report.staleDedupeKeysCount} 筆`,
    ];
    if (report.status === 'attention' || report.duplicateGroupsCount > 0) {
      lines.push('', '可去「設定 → 匯入與備份 → 帳本數據健康體檢」一鍵安全修復。');
    }
    return {
      intent: 'qa_answer',
      answer: lines.join('\n'),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 4. 目標儲蓄罐 & 近 6 期儲蓄率查詢
  if (match.intent === 'sinking_funds') {
    const activeFunds = (vault.sinkingFunds ?? []).filter((f) => f.isActive);
    const trend = computeSavingsRateTrend(vault, { months: 6 });
    const lines: string[] = [
      `**儲蓄進度與近 6 期儲蓄率**`,
      trend.avgSavingsRatePct !== null
        ? `• 近 6 期平均儲蓄率：**${trend.avgSavingsRatePct}%**（${trend.gradeLabel} · 連續正儲蓄 ${trend.positiveStreakCount} 期）`
        : '• 近 6 期暫未有足夠收入紀錄計算儲蓄率',
    ];
    if (activeFunds.length > 0) {
      lines.push('', '**目標儲蓄罐進度**：');
      for (const f of activeFunds.slice(0, 5)) {
        const pct =
          f.targetAmountCents > 0
            ? Math.min(100, Math.round((f.currentAmountCents / f.targetAmountCents) * 100))
            : 0;
        lines.push(
          `• ${f.icon} ${f.name}：${formatHkd(f.currentAmountCents)} / ${formatHkd(f.targetAmountCents)}（${pct}%）`,
        );
      }
    } else {
      lines.push('• 目前未建立目標儲蓄罐，可於「總覽 → 目標儲蓄罐」新增交稅／旅行／買機目標。');
    }
    return {
      intent: 'qa_answer',
      answer: lines.join('\n'),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 5. 固定訂閱與未登記隱藏月費查詢
  if (match.intent === 'subscriptions') {
    const radar = computeSubscriptionRadar(
      enrichRecurringRulesWithPaidStatus(vault),
      vault.installmentPlans,
    );
    const undiscovered = detectUndiscoveredSubscriptions(vault.entries, vault.recurringRules);
    const lines: string[] = [
      `**固定訂閱與月費雷達**`,
      `• 已登記固定開支（含分期）：**${formatHkd(radar.combinedMonthlyFixedCents)} / 月**（年約 ${formatHkd(radar.combinedAnnualizedFixedCents)}）`,
      `• 啟用規則：${radar.activeRecurringCount} 項`,
    ];
    if (undiscovered.length > 0) {
      lines.push(
        '',
        `**自動發現 ${undiscovered.length} 個疑似未登記固定扣帳**：`,
        ...undiscovered
          .slice(0, 3)
          .map(
            (c) =>
              `• ${c.merchantName}：約 ${formatHkd(c.estimatedMonthlyCents)}/月（年約 ${formatHkd(c.annualizedCents)}）`,
          ),
        '可去「設定 → 固定循環」一鍵加入雷達追蹤。',
      );
    }
    return {
      intent: 'qa_answer',
      answer: lines.join('\n'),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 5b. 未來 14 日自動扣帳防透支雷達
  if (match.intent === 'bill_guard') {
    const guard = computeUpcomingBillGuard(vault, { horizonDays: 14 });
    const lines: string[] = [
      guard.isSafe
        ? `**未來 14 日扣帳安全**（活期現金 ${formatHkd(guard.liquidBalanceCents)} 足夠應付 ${formatHkd(guard.upcomingTotalCents)}）`
        : `**未來 14 日防透支預警：尚差 ${formatHkd(guard.shortfallCents)}**（活期 ${formatHkd(guard.liquidBalanceCents)} vs 扣帳 ${formatHkd(guard.upcomingTotalCents)}）`,
    ];
    if (guard.items.length === 0) {
      lines.push('• 未來 14 日內暫無即將到期之信用卡還款、未付固定帳單或分期扣帳。');
    } else {
      for (const it of guard.items.slice(0, 5)) {
        lines.push(
          `• ${it.daysUntilDue === 0 ? '今日' : `${it.daysUntilDue} 日後`}（${it.dueDateKey.slice(5)}）：${it.title} ${formatHkd(it.amountCents)}`,
        );
      }
    }
    return {
      intent: 'qa_answer',
      answer: lines.join('\n'),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 6. 信用卡結欠查詢
  if (match.intent === 'card_debt') {
    const cards = vault.accounts.filter((a) => a.kind === 'liability' && a.isActive);
    const totalDebt = cards.reduce((s, c) => s + Math.max(0, c.balanceCents), 0);
    if (cards.length === 0) {
      return {
        intent: 'qa_answer',
        answer: '你目前尚未建立任何啟用中的信用卡帳戶。',
        drafts: [],
        requiresConfirmation: false,
      };
    }
    const cardLines = cards.map(
      (c) => `• ${c.icon} ${c.name}：${formatHkd(Math.max(0, c.balanceCents))}`,
    );
    return {
      intent: 'qa_answer',
      answer: `**目前信用卡結欠總計：${formatHkd(totalDebt)}**\n${cardLines.join('\n')}`,
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 6. 本週期 vs 上週期開支與安全餘額／最高消費分類排行查詢
  if (match.intent === 'cycle_summary') {
    const isRankingQuery =
      /邊類|邊個分類|邊項|咩分類|邊度|邊間|最大開支|洗最多|使最多|用最多|花最多|消費排行|開支排行/i.test(
        message,
      );
    if (isRankingQuery) {
      const rankedCats = curAnalytics.categoryBreakdown
        .filter((c) => c.spentCents > 0)
        .slice()
        .sort((a, b) => b.spentCents - a.spentCents);
      if (rankedCats.length === 0) {
        return {
          intent: 'qa_answer',
          answer: `**本週期（${curAnalytics.cycleLabel}）暫未有支出紀錄**\n等你記返一兩筆，我即刻幫你統計邊類使最多！`,
          drafts: [],
          requiresConfirmation: false,
        };
      }
      const totalExp = Math.max(1, curAnalytics.totalExpenseCents);
      const top3Lines = rankedCats.slice(0, 3).map((c, idx) => {
        const pct = Math.round((c.spentCents / totalExp) * 100);
        return `${idx + 1}. **${c.expenseAccountName}**：${formatHkd(c.spentCents)}（${pct}%）`;
      });
      const topMerchant = curAnalytics.topMerchants?.[0];
      const merchantLine = topMerchant
        ? `\n• 最花錢商戶：**${topMerchant.merchantName}**（${formatHkd(topMerchant.totalCents)}，${topMerchant.txCount} 次）`
        : '';
      return {
        intent: 'qa_answer',
        answer: `**本週期（${curAnalytics.cycleLabel}）開支最多分類**\n${top3Lines.join('\n')}\n• 本期總支出：${formatHkd(curAnalytics.totalExpenseCents)}${merchantLine}`,
        drafts: [],
        requiresConfirmation: false,
      };
    }
    const diff = curAnalytics.totalExpenseCents - prevAnalytics.totalExpenseCents;
    const diffSign = diff >= 0 ? `多咗 ${formatHkd(diff)}` : `少咗 ${formatHkd(Math.abs(diff))}`;
    const catHit = curAnalytics.categoryBreakdown.find((c) =>
      message.includes(c.expenseAccountName),
    );
    if (catHit) {
      const prevCat = prevAnalytics.categoryBreakdown.find(
        (c) => c.expenseAccountId === catHit.expenseAccountId,
      );
      const prevCents = prevCat?.spentCents ?? 0;
      const catDiff = catHit.spentCents - prevCents;
      const catSign =
        catDiff >= 0 ? `多咗 ${formatHkd(catDiff)}` : `少咗 ${formatHkd(Math.abs(catDiff))}`;
      return {
        intent: 'qa_answer',
        answer: `**「${catHit.expenseAccountName}」週期對比（${curAnalytics.cycleLabel}）**\n• 今個週期：${formatHkd(catHit.spentCents)}\n• 上個週期：${formatHkd(prevCents)}\n• 變化：比上期${catSign}`,
        drafts: [],
        requiresConfirmation: false,
      };
    }
    const allowanceSummaryLine =
      summary.safeToSpend.allowanceBasis === 'budget' &&
      typeof summary.safeToSpend.remainingBudgetCents === 'number'
        ? `今日安全可支配：${formatHkd(summary.safeToSpend.dailyAllowanceCents)} / 日（本期預算剩餘 ${formatHkd(summary.safeToSpend.remainingBudgetCents)} · 流動安全餘額 ${formatHkd(summary.safeToSpend.safeToSpendCents)}）`
        : `今日安全可支配：${formatHkd(summary.safeToSpend.dailyAllowanceCents)} / 日（流動安全餘額 ${formatHkd(summary.safeToSpend.safeToSpendCents)}）`;
    return {
      intent: 'qa_answer',
      answer: `**本週期（${summary.cycleLabel}）收支速覽**\n• 今期總支出：${formatHkd(curAnalytics.totalExpenseCents)}（比上期${diffSign}）\n• 今期總收入：${formatHkd(curAnalytics.totalIncomeCents)}\n• ${allowanceSummaryLine}`,
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 7. 嘗試以離線粵語記帳解析器抽出交易草稿
  const activePay = vault.accounts.filter(
    (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
  );
  const activeAssets = vault.accounts.filter((a) => a.kind === 'asset' && a.isActive);
  const activeExp = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
  const activeRev = vault.accounts.filter((a) => a.kind === 'revenue' && a.isActive);
  const voiceItems = parseCantoneseVoiceBatch(message);
  const lowerMsg = message.toLowerCase();
  const matchedPayAcc =
    activePay.find((a) => lowerMsg.includes(a.name.toLowerCase())) ?? activePay[0];
  const matchedIncomeAcc =
    activeAssets.find((a) => lowerMsg.includes(a.name.toLowerCase())) ??
    activeAssets.find((a) => !isNonLiquidAssetSubType(a.subType)) ??
    activeAssets[0];

  const validDrafts: AiTransactionDraftItemDto[] = voiceItems
    .filter((v) => v.amountCents > 0)
    .map((v): AiTransactionDraftItemDto => {
      const txKind: 'expense' | 'income' = v.txKind === 'income' ? 'income' : 'expense';
      const targetAcc = txKind === 'income' ? matchedIncomeAcc : matchedPayAcc;
      const expAcc =
        (v.suggestedCategoryHint
          ? activeExp.find((a) => a.name.includes(v.suggestedCategoryHint!))
          : undefined) ??
        activeExp.find((a) => a.name !== '待分類') ??
        activeExp[0];
      const revAcc = activeRev[0];
      return {
        txKind,
        merchantName: v.merchantName || '快速記帳',
        amountCents: v.amountCents,
        originalCurrency: 'HKD',
        originalAmountCents: null,
        fxRate: 1,
        accountId: targetAcc?.id ?? '',
        accountName: targetAcc?.name ?? '帳戶',
        counterAccountId: null,
        counterAccountName: null,
        expenseAccountId: txKind === 'income' ? null : (expAcc?.id ?? null),
        expenseAccountName: txKind === 'income' ? null : (expAcc?.name ?? null),
        revenueAccountId: txKind === 'income' ? (revAcc?.id ?? null) : null,
        excludeFromBudget: false,
        occurredAt: new Date().toISOString(),
        note: null,
      };
    })
    .filter((d) => Boolean(d.accountId));

  if (validDrafts.length > 0) {
    return {
      intent: 'entry_draft',
      answer: `已用純本機離線引擎為你整理好 ${validDrafts.length} 筆記帳草稿，請確認後一鍵入帳：`,
      drafts: validDrafts,
      requiresConfirmation: true,
    };
  }

  return {
    intent: 'qa_answer',
    answer:
      '目前正使用**純本機離線粵語助手**（免 API Key、毋須死記關鍵字），你可以直接用口語問我：\n• 「舊機好慢想換部萬二蚊左右嘅頂唔頂得順？」\n• 「我日本旅行仲可以洗幾多？」\n• 「我個帳本健唔健康？有冇重複扣款？」\n• 「我儲蓄率點樣？儲蓄罐儲咗幾多？」\n• 「用 Mox 食譚仔 68 蚊」（自動出記帳草稿）\n\n如需自由多輪對話，可於「設定 → 個人 AI 金鑰」填入免費 Gemini 或 OpenRouter Key。',
    drafts: [],
    requiresConfirmation: false,
  };
}

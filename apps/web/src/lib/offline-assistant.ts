import {
  formatHkd,
  parseHkdStringToCents,
  type AiAssistantResponseDto,
  type AiTransactionDraftItemDto,
} from '@ledgerflow/shared';
import {
  computeLocalAnalytics,
  computeLocalDashboardSummary,
} from './local-engine/vault-analytics';
import { loadVault } from './local-engine/vault-store';
import { computePurchaseAffordabilityPlan } from './purchase-planner';
import { parseCantoneseVoiceBatch } from './voice';

const PURCHASE_INTENT_RE =
  /想買|買唔買得起|買不買得起|買得起|買一部|買部|買個|買張|儲錢買|存錢買|入手|afford/i;
const CARD_DEBT_RE = /卡數|信用卡.*(?:爭|欠|幾多|結欠|餘額)|(?:爭|欠).*(?:卡|幾多錢)/i;
const CYCLE_COMPARE_RE =
  /上個週期|今個週期|今期|本月|呢個月|洗咗幾多|使咗幾多|用咗幾多|安全餘額|開支|支出|預算|差幾多/i;

/**
 * 從自然語言句子抽出港幣金額（支援 $10,000、12000蚊、1.5萬、8千）
 */
export function extractPriceCentsFromQuery(text: string): number | null {
  const wanMatch = /(\d+(?:\.\d+)?)\s*萬/i.exec(text);
  if (wanMatch && wanMatch[1]) {
    const val = Math.round(Number(wanMatch[1]) * 10_000 * 100);
    if (Number.isSafeInteger(val) && val > 0 && val <= 1_000_000_000) return val;
  }
  const qianMatch = /(\d+(?:\.\d+)?)\s*千/i.exec(text);
  if (qianMatch && qianMatch[1]) {
    const val = Math.round(Number(qianMatch[1]) * 1_000 * 100);
    if (Number.isSafeInteger(val) && val > 0 && val <= 1_000_000_000) return val;
  }
  const numMatch = /(?:HK\$|\$|港幣|港元)?\s*(\d{1,3}(?:,\d{3})+|\d{3,7})(?:\.(\d{1,2}))?\s*(?:蚊|元|港幣|港元|HKD)?/i.exec(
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
    { re: /電腦|手提電腦|筆電|laptop|pc\b/i, label: '電腦' },
    { re: /手機|電話|電話機/i, label: '新手機' },
    { re: /相機|camera/i, label: '相機' },
    { re: /旅行|旅遊|機票|日本|歐洲/i, label: '旅行' },
    { re: /手錶|apple\s*watch/i, label: '手錶' },
    { re: /車|私家車|電單車/i, label: '汽車' },
    { re: /家電|冷氣|電視|洗衣機|雪櫃/i, label: '家電' },
  ];
  for (const k of knownItems) {
    if (k.re.test(text)) return k.label;
  }
  const m = /(?:想買|買一部|買部|買個|買張|儲錢買)\s*(?:HK\$|\$)?[\d,.萬千蚊元\s]*([^\s，。,？?！!]{1,16})/i.exec(
    text,
  );
  if (m && m[1]) {
    const clean = m[1].replace(/^(?:一部|部|個|張|隻|件)/, '').trim();
    if (clean.length >= 1) return clean;
  }
  return '目標物品';
}

/**
 * 純本機離線粵語財務助手（免 API Key、離線 100% 可用）：
 * 支援大額買前評估、信用卡結欠查詢、週期開支對比及自然語言記帳草稿。
 */
export async function askOfflineLocalAssistant(
  rawMessage: string,
): Promise<AiAssistantResponseDto> {
  const message = rawMessage.trim();
  const [vault, summary, curAnalytics, prevAnalytics] = await Promise.all([
    loadVault(),
    computeLocalDashboardSummary(),
    computeLocalAnalytics(0),
    computeLocalAnalytics(-1),
  ]);

  // 1. 大額購買能力評估與儲錢計劃
  if (PURCHASE_INTENT_RE.test(message)) {
    const itemName = extractPurchaseItemName(message);
    const priceCents = extractPriceCentsFromQuery(message);
    const plan = computePurchaseAffordabilityPlan(vault, {
      itemName,
      targetPriceCents: priceCents,
    });

    const verdictEmoji =
      plan.verdict === 'comfortable' ? '🟢' : plan.verdict === 'save_first' ? '🟡' : '🟠';
    const lines: string[] = [
      `${verdictEmoji} **${plan.itemName}買前評估：${plan.verdictLabel}**（純本機即時試算）`,
      plan.verdictReason,
      '',
      `💰 **建議價位參考**（保留 3 個月緊急備用金後）：`,
      `• 即時安全價：${formatHkd(plan.priceBands.instantSafeMaxCents)}`,
      `• 3 個月舒適價：${formatHkd(plan.priceBands.threeMonthComfortableCents)}`,
      `• 6 個月上限價：${formatHkd(plan.priceBands.sixMonthUpperCents)}`,
    ];

    if (priceCents !== null) {
      lines.push(
        '',
        `📊 **三套方案對比（目標 ${formatHkd(priceCents)}）**：`,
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
        `💡 節流提示：你近 3 期「${plan.trimSuggestion.categoryName}」月均 ${formatHkd(plan.trimSuggestion.monthlyAvgCents)}，若少花 15%（每月省 ${formatHkd(plan.trimSuggestion.trim15PctMonthlyCents)}），最快可縮短至 ${plan.trimSuggestion.acceleratedMonthsToGoal ?? '?'} 個月達標。`,
      );
    }
    lines.push('', '👉 你亦可去「總覽 → 目標儲蓄罐 → 買前評估」一鍵建立儲蓄罐！');

    return {
      intent: 'qa_answer',
      answer: lines.join('\n'),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 2. 信用卡結欠查詢
  if (CARD_DEBT_RE.test(message)) {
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
      answer: `💳 **目前信用卡結欠總計：${formatHkd(totalDebt)}**\n${cardLines.join('\n')}`,
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 3. 本週期 vs 上週期開支與安全餘額查詢
  if (CYCLE_COMPARE_RE.test(message)) {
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
        answer: `📊 **「${catHit.expenseAccountName}」週期對比（${curAnalytics.cycleLabel}）**\n• 今個週期：${formatHkd(catHit.spentCents)}\n• 上個週期：${formatHkd(prevCents)}\n• 變化：比上期${catSign}`,
        drafts: [],
        requiresConfirmation: false,
      };
    }
    return {
      intent: 'qa_answer',
      answer: `📊 **本週期（${summary.cycleLabel}）收支速覽**\n• 今期總支出：${formatHkd(curAnalytics.totalExpenseCents)}（比上期${diffSign}）\n• 今期總收入：${formatHkd(curAnalytics.totalIncomeCents)}\n• 今日安全可支配：${formatHkd(summary.safeToSpend.dailyAllowanceCents)} / 日（本期安全餘額 ${formatHkd(summary.safeToSpend.safeToSpendCents)}）`,
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 4. 嘗試以離線粵語記帳解析器抽出交易草稿
  const activePay = vault.accounts.filter(
    (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
  );
  const activeExp = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
  const activeRev = vault.accounts.filter((a) => a.kind === 'revenue' && a.isActive);
  const voiceItems = parseCantoneseVoiceBatch(message);
  const lowerMsg = message.toLowerCase();
  const matchedPayAcc =
    activePay.find((a) => lowerMsg.includes(a.name.toLowerCase())) ?? activePay[0];

  const validDrafts: AiTransactionDraftItemDto[] = voiceItems
    .filter((v) => v.amountCents > 0)
    .map((v): AiTransactionDraftItemDto => {
      const txKind: 'expense' | 'income' = v.txKind === 'income' ? 'income' : 'expense';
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
        accountId: matchedPayAcc?.id ?? '',
        accountName: matchedPayAcc?.name ?? '帳戶',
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
      '目前正使用**純本機離線助手**（免 API Key），你可以直接問我：\n• 「我想買一部 $10,000 電腦，買唔買得起？」\n• 「我而家各張信用卡爭幾多錢？」\n• 「今個週期餐飲比上期差幾多？」\n• 「用 Mox 食譚仔 68 蚊」（自動出記帳草稿）\n\n如需自由多輪對話，可於「設定 → 個人 AI 金鑰」填入免費 Gemini 或 OpenRouter Key。',
    drafts: [],
    requiresConfirmation: false,
  };
}

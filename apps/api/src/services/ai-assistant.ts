import {
  convertForeignCentsToHkdCents,
  formatHkd,
  getCurrencyInfo,
  getHkBillingCycleByOffset,
  getHkDateParts,
  normalizeMerchantName,
  toSafeCents,
  type AiAssistantRequestInput,
  type AiAssistantResponseDto,
  type AiTransactionDraftItemDto,
  type AccountKind,
  type AccountSubType,
} from '@ledgerflow/shared';
import {
  DEFAULT_PAYDAY_OF_MONTH,
  SYSTEM_REVENUE_ACCOUNT_NAME,
  SYSTEM_UNCAT_ACCOUNT_NAME,
} from '../../db/seed-data.js';
import type { DbClient } from '../db/types.js';
import { fetchLiveRatesToHkd } from '../routes/fx.js';
import type { AiChatMessage, AiGatewayClient } from './ai-gateway.js';
import { parseSanitizedAmountToCents } from './ai-ocr.js';
import { ApiError, fetchEntriesWithLines } from './ledger.js';
import { matchMerchantRule } from './matcher.js';
import { computeDashboardSummary } from './metrics.js';

interface ActiveAccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  sub_type: AccountSubType;
  currency: string;
  icon: string;
  balance_cents: string;
}

interface SinkingFundRow {
  id: string;
  name: string;
  icon: string;
  target_amount_cents: string;
  current_amount_cents: string;
  target_date: string | Date | null;
}

interface RawAiDraftItem {
  txKind?: unknown;
  merchantName?: unknown;
  amount?: unknown;
  amountCents?: unknown;
  currency?: unknown;
  accountId?: unknown;
  accountName?: unknown;
  counterAccountId?: unknown;
  counterAccountName?: unknown;
  expenseAccountId?: unknown;
  expenseAccountName?: unknown;
  categoryName?: unknown;
  revenueAccountId?: unknown;
  revenueAccountName?: unknown;
  excludeFromBudget?: unknown;
  occurredAt?: unknown;
  note?: unknown;
  splits?: unknown;
}

interface RawAiAssistantResponse {
  intent?: unknown;
  answer?: unknown;
  drafts?: unknown;
  referencedCycleLabel?: unknown;
}

const ACCOUNT_ALIAS_KEYWORDS: Array<{ aliases: string[]; matchTokens: string[] }> = [
  { aliases: ['mox', 'moxcard', 'mox卡', 'mox信用卡'], matchTokens: ['mox'] },
  { aliases: ['payme'], matchTokens: ['payme'] },
  { aliases: ['八達通', 'octopus', '嘟卡'], matchTokens: ['octopus', '八達通'] },
  { aliases: ['中銀', 'boc', '中國銀行'], matchTokens: ['中國銀行', 'boc'] },
  { aliases: ['alipay', 'alipayhk', '支付寶'], matchTokens: ['alipay'] },
  { aliases: ['wechat', 'wechatpay', '微信', '微信支付'], matchTokens: ['wechat'] },
  { aliases: ['銀包', '現金', 'cash', 'wallet'], matchTokens: ['銀包', 'cash'] },
];

function matchAccountFromList(
  candidates: ActiveAccountRow[],
  refId: unknown,
  refName: unknown,
): ActiveAccountRow | undefined {
  if (typeof refId === 'string' && refId.trim()) {
    const byId = candidates.find((a) => a.id === refId.trim());
    if (byId) return byId;
  }
  if (typeof refName !== 'string' || !refName.trim()) {
    return undefined;
  }

  const raw = refName.trim();
  const lower = raw.toLowerCase();
  const norm = normalizeMerchantName(raw);

  // 1. 精準名稱比對
  const exact = candidates.find((a) => a.name.trim().toLowerCase() === lower);
  if (exact) return exact;

  // 2. 子字串比對
  const substr = candidates.find((a) => {
    const aLower = a.name.trim().toLowerCase();
    const aNorm = normalizeMerchantName(a.name);
    return (
      aLower.includes(lower) ||
      lower.includes(aLower) ||
      (norm.length > 0 && (aNorm.includes(norm) || norm.includes(aNorm)))
    );
  });
  if (substr) return substr;

  // 3. 香港常用別名比對
  for (const group of ACCOUNT_ALIAS_KEYWORDS) {
    if (group.aliases.some((alias) => lower.includes(alias) || norm.includes(alias))) {
      const aliasHit = candidates.find((a) => {
        const aLower = a.name.trim().toLowerCase();
        return group.matchTokens.some((tok) => aLower.includes(tok));
      });
      if (aliasHit) return aliasHit;
    }
  }

  return undefined;
}

function normalizeIsoTimestamp(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const d = new Date(`${trimmed}T12:00:00+08:00`);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const year = parsed.getUTCFullYear();
      if (year >= 2000 && year <= 2100) {
        return parsed.toISOString();
      }
    }
  }
  return new Date().toISOString();
}

function formatDateOnly(val: string | Date | null): string | null {
  if (!val) return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString().slice(0, 10);
  }
  return String(val).slice(0, 10);
}

/**
 * R2 粵語／自然語言 AI 財務助手（嚴格唯讀：絕不直接寫入 journal_entries，草稿須由用戶確認後才入帳）。
 */
export async function runAiAssistant(
  db: DbClient,
  aiClient: AiGatewayClient,
  input: AiAssistantRequestInput,
  now: Date = new Date(),
): Promise<AiAssistantResponseDto> {
  // 1. 平行載入真實帳簿背景（嚴格純整數 cents）
  const [summary, accountsRes, sinkingFundsRes, recentIdsRes] = await Promise.all([
    computeDashboardSummary(db, now),
    db.query<ActiveAccountRow>(
      `SELECT id, name, kind, sub_type, currency, icon, balance_cents
       FROM accounts
       WHERE is_active = TRUE
       ORDER BY kind ASC, sort_order ASC, created_at ASC`,
    ),
    db.query<SinkingFundRow>(
      `SELECT id, name, icon, target_amount_cents, current_amount_cents, target_date
       FROM sinking_funds
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, created_at ASC`,
    ),
    db.query<{ id: string }>(
      `SELECT id FROM journal_entries ORDER BY occurred_at DESC, created_at DESC LIMIT 25`,
    ),
  ]);

  const settingsRes = await db.query<{ payday_of_month: number }>(
    `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
  );
  const paydayOfMonth = Number(settingsRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);

  // 建立過去 12 個香港出糧日週期（-11..0）
  const cycles = Array.from({ length: 12 }, (_, idx) => {
    const offset = idx - 11;
    const c = getHkBillingCycleByOffset(paydayOfMonth, offset, now);
    return {
      offset,
      cycleKey: c.cycleKey,
      cycleLabel: c.cycleLabel,
      startIso: c.startIso,
      endExclusiveIso: c.endExclusiveIso,
      startMs: new Date(c.startIso).getTime(),
      endMs: new Date(c.endExclusiveIso).getTime(),
      incomeCents: 0,
      expenseCents: 0,
      categories: new Map<string, number>(),
    };
  });

  const oldestCycle = cycles[0]!;
  const currentCycle = cycles[cycles.length - 1]!;
  const recent3StartIso = cycles[9]!.startIso;

  const [cycleEntriesRes, recent3CatRes, recentEntries] = await Promise.all([
    db.query<{
      tx_kind: 'expense' | 'refund' | 'income';
      amount_cents: string;
      occurred_at: string | Date;
    }>(
      `SELECT tx_kind, amount_cents, occurred_at
       FROM journal_entries
       WHERE tx_kind IN ('expense', 'refund', 'income')
         AND exclude_from_budget = FALSE
         AND occurred_at >= $1 AND occurred_at < $2`,
      [oldestCycle.startIso, currentCycle.endExclusiveIso],
    ),
    db.query<{
      account_name: string;
      delta_cents: string;
      occurred_at: string | Date;
    }>(
      `SELECT a.name AS account_name, jl.delta_cents, je.occurred_at
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE a.kind = 'expense'
         AND je.tx_kind IN ('expense', 'refund')
         AND je.exclude_from_budget = FALSE
         AND je.occurred_at >= $1 AND je.occurred_at < $2`,
      [recent3StartIso, currentCycle.endExclusiveIso],
    ),
    fetchEntriesWithLines(
      db,
      recentIdsRes.rows.map((r) => r.id),
    ),
  ]);

  for (const row of cycleEntriesRes.rows) {
    const ts = new Date(row.occurred_at).getTime();
    const amt = toSafeCents(row.amount_cents);
    for (const c of cycles) {
      if (ts >= c.startMs && ts < c.endMs) {
        if (row.tx_kind === 'income') {
          c.incomeCents += amt;
        } else if (row.tx_kind === 'expense') {
          c.expenseCents += amt;
        } else if (row.tx_kind === 'refund') {
          c.expenseCents -= amt;
        }
        break;
      }
    }
  }

  for (const row of recent3CatRes.rows) {
    const ts = new Date(row.occurred_at).getTime();
    const delta = toSafeCents(row.delta_cents);
    for (let i = 9; i < 12; i++) {
      const c = cycles[i]!;
      if (ts >= c.startMs && ts < c.endMs) {
        c.categories.set(row.account_name, (c.categories.get(row.account_name) ?? 0) + delta);
        break;
      }
    }
  }

  const allAccounts = accountsRes.rows;
  const paymentAccounts = allAccounts.filter((a) => a.kind === 'asset' || a.kind === 'liability');
  const assetAccounts = allAccounts.filter((a) => a.kind === 'asset');
  const expenseAccounts = allAccounts.filter((a) => a.kind === 'expense');
  const revenueAccounts = allAccounts.filter((a) => a.kind === 'revenue');

  const uncatExpense =
    expenseAccounts.find((a) => a.name === SYSTEM_UNCAT_ACCOUNT_NAME) ?? expenseAccounts[0];
  const defaultRevenue =
    revenueAccounts.find((a) => a.name === SYSTEM_REVENUE_ACCOUNT_NAME) ?? revenueAccounts[0];
  const defaultPayment =
    paymentAccounts.find((a) => a.sub_type === 'credit_card') ??
    paymentAccounts.find((a) => a.kind === 'asset') ??
    paymentAccounts[0];
  const defaultAsset =
    assetAccounts.find((a) => a.sub_type === 'bank') ?? assetAccounts[0];

  if (!uncatExpense || !defaultPayment || !defaultAsset) {
    throw new ApiError(500, '系統缺少必要帳戶資料，請先執行 db:seed');
  }

  const overspentCategories = summary.envelopes
    .filter((env) => env.allocatedCents > 0 && env.spentCents > env.allocatedCents)
    .map((env) => ({
      category: env.expenseAccountName,
      allocatedHkd: formatHkd(env.allocatedCents),
      spentHkd: formatHkd(env.spentCents),
      overByHkd: formatHkd(env.spentCents - env.allocatedCents),
    }));

  const contextSnapshot = {
    currentHkDate: getHkDateParts(now).dateKey,
    paydayOfMonth,
    currentCycle: {
      cycleKey: summary.monthKey,
      cycleLabel: summary.cycleLabel,
      startDate: summary.cycleStartDate,
      endDate: summary.cycleEndDate,
      daysUntilNextPayday: summary.safeToSpend.daysUntilNextPayday,
    },
    safeToSpend: {
      liquidAssetsHkd: formatHkd(summary.safeToSpend.liquidAssetsCents),
      creditDebtHkd: formatHkd(summary.safeToSpend.creditDebtCents),
      remainingFixedBillsHkd: formatHkd(summary.safeToSpend.remainingFixedBillsCents),
      monthlySavingsGoalHkd: formatHkd(summary.safeToSpend.monthlySavingsGoalCents),
      reservedFundHkd: formatHkd(summary.safeToSpend.reservedFundCents),
      safeToSpendHkd: formatHkd(summary.safeToSpend.safeToSpendCents),
      dailyAllowanceHkd: formatHkd(summary.safeToSpend.dailyAllowanceCents),
    },
    accounts: paymentAccounts.map((a) => ({
      name: a.name,
      kind: a.kind,
      subType: a.sub_type,
      balanceHkd: formatHkd(toSafeCents(a.balance_cents)),
    })),
    expenseCategories: expenseAccounts.map((a) => a.name),
    revenueCategories: revenueAccounts.map((a) => a.name),
    currentCycleEnvelopes: summary.envelopes.map((e) => ({
      category: e.expenseAccountName,
      allocatedHkd: formatHkd(e.allocatedCents),
      spentHkd: formatHkd(e.spentCents),
      remainingHkd: formatHkd(e.remainingCents),
    })),
    overspentCategories,
    sinkingFunds: sinkingFundsRes.rows.map((f) => {
      const current = toSafeCents(f.current_amount_cents);
      const target = toSafeCents(f.target_amount_cents);
      const pct = target > 0 ? Math.round((current * 1000) / target) / 10 : 0;
      return {
        name: f.name,
        currentHkd: formatHkd(current),
        targetHkd: formatHkd(target),
        completionPercent: pct,
        targetDate: formatDateOnly(f.target_date),
      };
    }),
    last12Cycles: cycles.map((c) => ({
      offset: c.offset,
      cycleKey: c.cycleKey,
      cycleLabel: c.cycleLabel,
      incomeHkd: formatHkd(c.incomeCents),
      expenseHkd: formatHkd(c.expenseCents),
      netSavingsHkd: formatHkd(c.incomeCents - c.expenseCents),
      ...(c.offset >= -2
        ? {
            categoryBreakdown: Array.from(c.categories.entries())
              .filter(([, v]) => v !== 0)
              .sort((a, b) => b[1] - a[1])
              .map(([name, cents]) => ({ category: name, netSpentHkd: formatHkd(cents) })),
          }
        : {}),
    })),
    recentEntries: recentEntries.map((e) => ({
      occurredAtHk: getHkDateParts(new Date(e.occurredAt)).dateKey,
      txKind: e.txKind,
      merchantName: e.merchantName,
      amountHkd: formatHkd(e.amountCents),
      accounts: e.lines.map((l) => `${l.accountName}(${l.accountKind})`).join(' / '),
      note: e.note,
    })),
  };

  const systemPrompt = [
    '你是香港個人理財應用「智帳通 (LedgerFlow)」的粵語／繁體中文 AI 財務助手。',
    '請以自然親切的香港繁體中文回覆（可使用適度粵語口吻，例如：港幣/HK$、出糧日、八達通、還卡數、AA 夾錢、儲蓄罐），並嚴格只回傳 JSON 物件。',
    '',
    '以下為用戶此刻真實帳簿資料（所有金額已格式化為 HK$，請絕對以這些數字為準，嚴禁自行捏造數字）：',
    JSON.stringify(contextSnapshot),
    '',
    '任務判斷規則：',
    '1. 若用戶想記帳（例如：「用 Mox 食譚仔 240，PayMe 收返朋友 120 AA」、「八達通搭車 12.5」、「出糧 28000 入中銀」、「中銀過數 3000 還 Mox 卡數」）：',
    '   - intent 設為 "entry_draft"。',
    '   - 拆解為 1 筆或多筆 drafts（例如消費 + AA 退款拆為兩筆：[expense, refund]）。',
    '   - 每個 draft 的 accountName / counterAccountName / categoryName / revenueAccountName 必須從上方真實列表選取最吻合名稱。',
    '   - amount 填寫純數字金額字串（原幣金額，預設 currency="HKD"）。',
    '   - 在 answer 中簡潔說明已為用戶準備好預覽草稿，提醒確認無誤後按「確認入帳」（強調目前尚未寫入帳簿）。',
    '2. 若用戶是在查詢財務狀況（例如：「比較今期同上期餐飲使費」、「Mox 卡欠幾多」、「邊個分類超支」、「今個月剩低幾多 Safe-to-Spend」、「儲蓄罐進度點樣」）：',
    '   - intent 設為 "qa_answer"，drafts 設為 []。',
    '   - 嚴格依據上方 contextSnapshot 的真實港幣數字回答，並於 referencedCycleLabel 標明相關帳期（如適用）。',
    '',
    '回傳 JSON 格式必須嚴格符合：',
    '{',
    '  "intent": "entry_draft | qa_answer",',
    '  "answer": "繁體中文回覆",',
    '  "referencedCycleLabel": "例如 11/07 – 12/06 或 null",',
    '  "drafts": [',
    '    {',
    '      "txKind": "expense | income | transfer | refund",',
    '      "merchantName": "商戶或說明",',
    '      "amount": "240",',
    '      "currency": "HKD",',
    '      "accountName": "帳戶名稱",',
    '      "counterAccountName": "轉入帳戶名稱（僅 transfer 需要，否則 null）",',
    '      "categoryName": "支出分類名稱（expense / refund 需要，否則 null）",',
    '      "revenueAccountName": "收入分類名稱（僅 income 需要，否則 null）",',
    '      "excludeFromBudget": false,',
    '      "occurredAt": "ISO-8601 或 null（代表現在）",',
    '      "note": "備註或 null"',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  const messages: AiChatMessage[] = [{ role: 'system', content: systemPrompt }];
  if (Array.isArray(input.history)) {
    for (const h of input.history.slice(-10)) {
      const content = h.content.trim();
      if (!content) continue;
      messages.push({ role: h.role, content });
    }
  }
  messages.push({ role: 'user', content: input.message.trim() });

  const raw = await aiClient.completeJson<RawAiAssistantResponse>({
    messages,
    temperature: 0.15,
    maxTokens: 2048,
  });

  const referencedCycleLabel =
    typeof raw.referencedCycleLabel === 'string' && raw.referencedCycleLabel.trim()
      ? raw.referencedCycleLabel.trim()
      : undefined;

  const rawAnswer =
    typeof raw.answer === 'string' && raw.answer.trim()
      ? raw.answer.trim()
      : '';

  if (raw.intent === 'entry_draft' && Array.isArray(raw.drafts) && raw.drafts.length > 0) {
    let liveRatesCache: Record<string, number> | null = null;
    const resolveRate = async (code: string): Promise<number> => {
      if (code === 'HKD') return 1;
      if (!liveRatesCache) {
        const res = await fetchLiveRatesToHkd();
        liveRatesCache = res.ratesToHkd;
      }
      const r = liveRatesCache[code];
      if (typeof r === 'number' && Number.isFinite(r) && r > 0) {
        return r;
      }
      return getCurrencyInfo(code).defaultRateToHkd;
    };

    const drafts: AiTransactionDraftItemDto[] = [];
    const resolutionNotes: string[] = [];

    for (const item of (raw.drafts as RawAiDraftItem[]).slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const txKindRaw = item.txKind;
      const txKind: AiTransactionDraftItemDto['txKind'] =
        txKindRaw === 'expense' ||
        txKindRaw === 'income' ||
        txKindRaw === 'transfer' ||
        txKindRaw === 'refund'
          ? txKindRaw
          : 'expense';

      const originalCurrency =
        typeof item.currency === 'string' && /^[A-Z]{3}$/i.test(item.currency.trim())
          ? item.currency.trim().toUpperCase()
          : 'HKD';

      const parsedOriginalCents = parseSanitizedAmountToCents(item.amount, item.amountCents);
      if (parsedOriginalCents === null || parsedOriginalCents <= 0) {
        continue;
      }

      const fxRate = await resolveRate(originalCurrency);
      let amountCents: number;
      if (originalCurrency === 'HKD') {
        amountCents = parsedOriginalCents;
      } else {
        try {
          amountCents = convertForeignCentsToHkdCents(parsedOriginalCents, fxRate);
        } catch {
          throw new ApiError(422, '外幣金額過小，換算港幣後不足 1 仙');
        }
      }

      const merchantName =
        typeof item.merchantName === 'string' && item.merchantName.trim()
          ? item.merchantName.trim().slice(0, 120)
          : txKind === 'transfer'
            ? '帳戶轉帳'
            : '手動記帳';

      // 解析主要帳戶（依交易類型確保資產/負債相容性）
      let primaryAccount: ActiveAccountRow | undefined;
      if (txKind === 'income' || txKind === 'transfer') {
        primaryAccount = matchAccountFromList(assetAccounts, item.accountId, item.accountName);
        if (!primaryAccount) {
          primaryAccount = defaultAsset;
          resolutionNotes.push(`未能確定「${merchantName}」的資金帳戶，暫設為「${defaultAsset.name}」`);
        }
      } else {
        primaryAccount = matchAccountFromList(paymentAccounts, item.accountId, item.accountName);
        if (!primaryAccount) {
          primaryAccount = defaultPayment;
          resolutionNotes.push(`未能確定「${merchantName}」的付款帳戶，暫設為「${defaultPayment.name}」`);
        }
      }

      let counterAccountId: string | null = null;
      let counterAccountName: string | null = null;
      let expenseAccountId: string | null = null;
      let expenseAccountName: string | null = null;
      let revenueAccountId: string | null = null;

      if (txKind === 'transfer') {
        const counterCandidates = paymentAccounts.filter((a) => a.id !== primaryAccount!.id);
        const counterAcc =
          matchAccountFromList(
            counterCandidates,
            item.counterAccountId,
            item.counterAccountName,
          ) ??
          counterCandidates.find((a) => a.sub_type === 'credit_card') ??
          counterCandidates[0];
        if (!counterAcc) {
          continue;
        }
        counterAccountId = counterAcc.id;
        counterAccountName = counterAcc.name;
      } else if (txKind === 'income') {
        const revAcc =
          matchAccountFromList(revenueAccounts, item.revenueAccountId, item.revenueAccountName) ??
          defaultRevenue;
        revenueAccountId = revAcc?.id ?? null;
      } else {
        // expense or refund
        const aiCat = matchAccountFromList(
          expenseAccounts,
          item.expenseAccountId,
          item.categoryName ?? item.expenseAccountName,
        );
        if (aiCat) {
          expenseAccountId = aiCat.id;
          expenseAccountName = aiCat.name;
        } else {
          const rule = await matchMerchantRule(db, merchantName);
          const ruleAcc = rule
            ? expenseAccounts.find((a) => a.id === rule.expenseAccountId)
            : undefined;
          const resolvedExp = ruleAcc ?? uncatExpense;
          expenseAccountId = resolvedExp.id;
          expenseAccountName = resolvedExp.name;
        }
      }

      // 處理可選拆帳明細
      let resolvedSplits: AiTransactionDraftItemDto['splits'];
      if ((txKind === 'expense' || txKind === 'refund') && Array.isArray(item.splits) && item.splits.length >= 2) {
        const splitItems: NonNullable<AiTransactionDraftItemDto['splits']> = [];
        for (const sp of item.splits.slice(0, 20)) {
          if (!sp || typeof sp !== 'object') continue;
          const spObj = sp as {
            expenseAccountId?: unknown;
            expenseAccountName?: unknown;
            categoryName?: unknown;
            amount?: unknown;
            amountCents?: unknown;
            note?: unknown;
          };
          const spCents = parseSanitizedAmountToCents(spObj.amount, spObj.amountCents);
          if (!spCents || spCents <= 0) continue;
          const spCat =
            matchAccountFromList(
              expenseAccounts,
              spObj.expenseAccountId,
              spObj.categoryName ?? spObj.expenseAccountName,
            ) ?? uncatExpense;
          splitItems.push({
            expenseAccountId: spCat.id,
            expenseAccountName: spCat.name,
            amountCents: spCents,
            note: typeof spObj.note === 'string' && spObj.note.trim() ? spObj.note.trim().slice(0, 120) : null,
          });
        }
        if (splitItems.length >= 2) {
          const sum = splitItems.reduce((acc, s) => acc + s.amountCents, 0);
          if (sum === amountCents) {
            resolvedSplits = splitItems;
          }
        }
      }

      drafts.push({
        txKind,
        merchantName,
        amountCents,
        originalCurrency,
        originalAmountCents: originalCurrency === 'HKD' ? amountCents : parsedOriginalCents,
        fxRate,
        accountId: primaryAccount.id,
        accountName: primaryAccount.name,
        counterAccountId,
        counterAccountName,
        expenseAccountId,
        expenseAccountName,
        revenueAccountId,
        excludeFromBudget: Boolean(item.excludeFromBudget),
        occurredAt: normalizeIsoTimestamp(item.occurredAt),
        note: typeof item.note === 'string' && item.note.trim() ? item.note.trim().slice(0, 240) : null,
        ...(resolvedSplits ? { splits: resolvedSplits } : {}),
      });
    }

    if (drafts.length === 0) {
      throw new ApiError(422, 'AI 未能解析出有效金額的交易草稿，請補充金額後再試');
    }

    const baseAnswer =
      rawAnswer || `已為你整理 ${drafts.length} 筆待確認記帳草稿，請檢查無誤後按「確認入帳」。`;
    const fullAnswer =
      resolutionNotes.length > 0
        ? `${baseAnswer}\n（提示：${resolutionNotes.join('；')}）`
        : baseAnswer;

    return {
      intent: 'entry_draft',
      answer: fullAnswer,
      drafts,
      requiresConfirmation: true,
      ...(referencedCycleLabel ? { referencedCycleLabel } : {}),
    };
  }

  return {
    intent: 'qa_answer',
    answer: rawAnswer || '暫時未能整理出回覆，請換個方式提問。',
    drafts: [],
    requiresConfirmation: false,
    ...(referencedCycleLabel ? { referencedCycleLabel } : {}),
  };
}

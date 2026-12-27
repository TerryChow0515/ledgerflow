import {
  csvImportCommitSchema,
  DEFAULT_FX_RATES_TO_HKD,
  getHkBillingCycleByOffset,
  getHkDateKey,
  getHkDateParts,
  jsonRestorePayloadSchema,
  normalizeMerchantName,
  parseHkdStringToCents,
  type BackupRestoreCommitResultDto,
  type BackupRestorePreviewDto,
  type CsvImportCommitInput,
  type CsvImportPreviewInput,
  type CsvImportPreviewResponseDto,
  type CsvImportPreviewRowDto,
  type FxRatesResponseDto,
  type JournalEntryDto,
  type OrphanReceiptCleanupResultDto,
} from '@ledgerflow/shared';
import { deleteReceiptFromGoogleDrive } from '../google-drive';
import {
  createEmptyLearningMemory,
  normalizeLearningMemory,
  recordLearningFeedbackInMemory,
} from '../learning-memory';
import { loadCsvLayoutFingerprint } from '../csv-column-fingerprint';
import {
  applySharedStatementSemantics,
  guessCategoryForStatementMerchant,
  markStatementDuplicates,
  resolveRevenueAccountForIncome,
} from '../pdf-statement';
import { insertManualIntoVault, LocalEngineError } from './vault-core';
import {
  canonicalizeIsoTimestamp,
  collectAllReferencedReceiptKeysAcrossAllLedgers,
  deleteLocalReceipt,
  listAllLocalReceipts,
  loadVault,
  lockAccountBalanceAnchorInMemory,
  nextMonotonicNowIso,
  nextUuid,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  runVaultTransaction,
  saveVault,
  SYSTEM_UNCAT_NAME,
  toEpochMs,
  type LedgerVaultData,
} from './vault-store';

const FX_CACHE_KEY = 'ledgerflow-fx-cache-v3';
const FX_TTL_MS = 6 * 60 * 60 * 1000;

export async function getLocalFxRates(): Promise<FxRatesResponseDto> {
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(FX_CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as { expiresAt: number; payload: FxRatesResponseDto };
        if (cached && cached.expiresAt > Date.now() && cached.payload?.ratesToHkd) {
          return cached.payload;
        }
      }
    } catch {
      // ignore
    }
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    const res = await fetch('https://open.er-api.com/v6/latest/HKD', {
      signal: controller.signal,
    }).finally(() => window.clearTimeout(timer));
    if (res.ok) {
      const json = (await res.json()) as { result?: string; rates?: Record<string, number> };
      if (json.result === 'success' && json.rates) {
        const ratesToHkd: Record<string, number> = { ...DEFAULT_FX_RATES_TO_HKD };
        for (const code of Object.keys(DEFAULT_FX_RATES_TO_HKD)) {
          const perHkd = json.rates[code];
          if (typeof perHkd === 'number' && perHkd > 0) {
            ratesToHkd[code] = Number((1 / perHkd).toFixed(6));
          }
        }
        ratesToHkd.HKD = 1;
        const payload: FxRatesResponseDto = {
          base: 'HKD',
          source: 'live',
          updatedAt: new Date().toISOString(),
          ratesToHkd,
        };
        try {
          window.localStorage.setItem(
            FX_CACHE_KEY,
            JSON.stringify({ expiresAt: Date.now() + FX_TTL_MS, payload }),
          );
        } catch {
          // ignore
        }
        return payload;
      }
    }
  } catch {
    // fallback offline rates
  }

  return {
    base: 'HKD',
    source: 'fallback',
    updatedAt: new Date().toISOString(),
    ratesToHkd: { ...DEFAULT_FX_RATES_TO_HKD },
  };
}

function csvCell(val: string | number | boolean | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  // SEC-05: 防範 Excel / Google Sheets 公式注入（包含前導空白、Tab 與 CR）
  const safe = /^[\s\t\r]*[=+\-@]|^[\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function buildLocalExportFile(
  format: 'csv' | 'json',
  scope: 'all' | 'cycle' = 'all',
  cycleOffset = 0,
  options?: { anonymize?: boolean },
): Promise<{ filename: string; blob: Blob }> {
  const vault = await loadVault();
  const hk = getHkDateParts();
  const anonymize = Boolean(options?.anonymize);
  let entries = vault.entries
    .slice()
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));

  if (scope === 'cycle') {
    const cycle = getHkBillingCycleByOffset(vault.budgetSettings.paydayOfMonth, cycleOffset);
    const startMs = toEpochMs(cycle.startIso);
    const endMs = toEpochMs(cycle.endExclusiveIso);
    entries = entries.filter((e) => {
      const t = toEpochMs(e.occurredAt);
      return t >= startMs && t < endMs;
    });
  }

  if (anonymize) {
    entries = entries.map((e, idx) => ({
      ...e,
      merchantName: `已去敏商戶 #${idx + 1}`,
      note: e.note ? '[已去敏備註]' : null,
      lines: e.lines.map((l) => ({
        ...l,
        note: l.note ? '[已去敏]' : null,
      })),
    }));
  }

  if (format === 'json') {
    // 產出與 v1.6 100% 相容的完整備份 JSON（附帶回收桶與保養期，可無損還原）
    const entryTags: Array<{ entryId: string; tag: string; createdAt: string }> = [];
    for (const e of entries) {
      for (const tag of e.tags ?? []) {
        entryTags.push({ entryId: e.id, tag, createdAt: e.createdAt });
      }
    }
    const snapshot = {
      version: '1.6',
      schemaVersion: '1.6',
      scope,
      exportedAt: new Date().toISOString(),
      budgetSettings: vault.budgetSettings,
      accounts: vault.accounts,
      envelopes: vault.envelopes,
      merchantRules: vault.merchantRules,
      recurringRules: vault.recurringRules,
      quickTemplates: vault.quickTemplates,
      sinkingFunds: vault.sinkingFunds,
      sinkingFundEvents: vault.sinkingFundEvents,
      aaReceivables: vault.aaReceivables,
      entryTags,
      entryCount: entries.length,
      entries,
      ...(scope === 'all'
        ? {
            trashedEntries: vault.trashedEntries ?? [],
            warranties: vault.warranties ?? {},
            cardRewardRules: vault.cardRewardRules ?? {},
            assetMeta: vault.assetMeta ?? {},
            installmentPlans: vault.installmentPlans ?? [],
            tripBudgets: vault.tripBudgets ?? [],
            balanceAnchors: vault.balanceAnchors ?? {},
            ...(vault.learningMemory ? { learningMemory: vault.learningMemory } : {}),
          }
        : {}),
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    return {
      filename: `ledgerflow-${scope}${anonymize ? '-anonymized' : ''}-${hk.dateKey}.json`,
      blob,
    };
  }

  const header = [
    '日期時間',
    '類型',
    '商戶/摘要',
    '金額(HKD)',
    '原幣',
    '原幣金額',
    '匯率',
    '分類',
    '帳戶',
    '標籤',
    '不計收支',
    '備註',
  ];
  const rows = entries.map((e) => {
    const expCats = e.lines
      .filter((l) => l.accountKind === 'expense')
      .map((l) => l.accountName)
      .join(' + ');
    const payAccs = e.lines
      .filter((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
      .map((l) => l.accountName)
      .join(' / ');
    return [
      csvCell(e.occurredAt),
      csvCell(e.txKind),
      csvCell(e.merchantName),
      csvCell((e.amountCents / 100).toFixed(2)),
      csvCell(e.originalCurrency),
      csvCell(e.originalAmountCents !== null ? (e.originalAmountCents / 100).toFixed(2) : ''),
      csvCell(e.fxRate),
      csvCell(expCats),
      csvCell(payAccs),
      csvCell((e.tags ?? []).map((t) => `#${t}`).join(' ')),
      csvCell(e.excludeFromBudget ? '是' : '否'),
      csvCell(e.note),
    ].join(',');
  });

  const csvContent = `\uFEFF${header.map(csvCell).join(',')}\n${rows.join('\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  return {
    filename: `ledgerflow-${scope}${anonymize ? '-anonymized' : ''}-${hk.dateKey}.csv`,
    blob,
  };
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

const MONTH_ABBR_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/**
 * DE-07: 明確按香港銀行常見日期格式解析為標準 UTC ISO 時間戳：
 * 支援 DD/MM/YYYY、DD-MM-YYYY、YYYY/MM/DD、YYYY-MM-DD、DD MMM YYYY 以及完整 ISO 時間戳。
 */
export function parseCsvDateToUtcIso(rawDate: string): string | null {
  const s = rawDate.trim();
  if (!s) return null;

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const buildHkIso = (y: number, m: number, d: number, time = '12:00:00'): string | null => {
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const candidate = `${y}-${pad2(m)}-${pad2(d)}T${time}+08:00`;
    const dt = new Date(candidate);
    if (Number.isNaN(dt.getTime())) return null;
    // 確保日期沒有溢位（如 2 月 31 日）
    const hk = getHkDateParts(dt);
    if (hk.year !== y || hk.month !== m || hk.day !== d) return null;
    return dt.toISOString();
  };

  // 1. 完整 ISO 時間戳 (含 T 與時區)
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const dt = new Date(s);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }

  // 2. YYYY-MM-DD 或 YYYY/MM/DD（可選附帶 HH:mm[:ss]）
  const ymd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (ymd) {
    const time = ymd[4] ? `${pad2(Number(ymd[4]))}:${ymd[5]}:${ymd[6] ?? '00'}` : '12:00:00';
    return buildHkIso(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), time);
  }

  // 3. DD/MM/YYYY 或 DD-MM-YYYY（香港銀行月結單最常見，如 HSBC / 恒生 / 中銀 / Citi）
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const year = Number(dmy[3]);
    const time = dmy[4] ? `${pad2(Number(dmy[4]))}:${dmy[5]}:${dmy[6] ?? '00'}` : '12:00:00';
    // 優先當 DD/MM/YYYY；若 second > 12 則回退 MM/DD/YYYY
    const day = second > 12 && first <= 12 ? second : first;
    const month = second > 12 && first <= 12 ? first : second;
    return buildHkIso(year, month, day, time);
  }

  // 4. DD MMM YYYY（如 15 Mar 2026 / 15-Mar-2026）
  const dMonY = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s-]+(\d{4})$/);
  if (dMonY) {
    const m = MONTH_ABBR_MAP[dMonY[2]!.toLowerCase()];
    if (m) return buildHkIso(Number(dMonY[3]), m, Number(dMonY[1]));
  }

  // 5. 其他可解析日期回退
  const fallback = new Date(s);
  return Number.isNaN(fallback.getTime()) ? null : fallback.toISOString();
}

export async function localPreviewCsvImport(
  payload: CsvImportPreviewInput,
): Promise<CsvImportPreviewResponseDto> {
  const vault = await loadVault();
  const matrix = parseCsvLines(payload.csvText);
  if (matrix.length < 2) {
    throw new LocalEngineError('CSV 內容不足（至少須包含標題列與一筆資料）', 400);
  }

  const header = matrix[0]!.map((h) => h.toLowerCase());
  const savedMapping = loadCsvLayoutFingerprint(matrix[0]!);
  const effectiveMapping = payload.columnMapping ?? savedMapping;
  const findCol = (pats: string[]) =>
    header.findIndex((h) => pats.some((p) => h.includes(p)));

  const dateCol = effectiveMapping ? effectiveMapping.dateCol : findCol(['date', 'time', '日期', '時間']);
  const descCol = effectiveMapping
    ? (effectiveMapping.descCol ?? -1)
    : findCol(['desc', 'merchant', 'details', 'particulars', '商戶', '摘要', '項目', '詳情', '備註']);
  const debitCol = effectiveMapping
    ? (effectiveMapping.debitCol ?? -1)
    : findCol(['debit', 'withdrawal', '支出', '提款', '扣款']);
  const creditCol = effectiveMapping
    ? (effectiveMapping.creditCol ?? -1)
    : findCol(['credit', 'deposit', '收入', '存入', '入帳']);
  const amtCol = effectiveMapping
    ? (effectiveMapping.amountCol !== null && effectiveMapping.amountCol !== effectiveMapping.balanceCol
        ? effectiveMapping.amountCol
        : -1)
    : header.findIndex(
        (h) =>
          ['amount', 'hkd', '金額'].some((p) => h.includes(p)) &&
          !/(?:balance|結餘|餘額|debit|withdraw|credit|deposit|支出|提款|扣款|存入|入帳)/i.test(h),
      );

  if (dateCol < 0 || (amtCol < 0 && debitCol < 0 && creditCol < 0)) {
    throw new LocalEngineError('未能自動識別 CSV 的日期與金額欄位，請確認標題列名稱', 400);
  }

  const targetAccount = vault.accounts.find((a) => a.id === payload.accountId);
  const isCreditCardAccount = targetAccount?.kind === 'liability';

  const uncat = vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME);
  const byId = new Map(vault.accounts.map((a) => [a.id, a]));
  const activeRules = vault.merchantRules
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority);

  const rows: Array<CsvImportPreviewRowDto & { rawMerchantName?: string }> = [];
  let duplicateCount = 0;
  let skippedCount = 0;

  for (let i = 1; i < matrix.length; i++) {
    const cols = matrix[i]!;
    const rawDate = cols[dateCol] ?? '';
    const occurredAt = parseCsvDateToUtcIso(rawDate);
    if (!occurredAt) {
      skippedCount += 1;
      continue;
    }

    let amountCents = 0;
    let txKind: 'expense' | 'income' | 'refund' = 'expense';

    if (amtCol >= 0) {
      const rawCell = (cols[amtCol] ?? '').trim();
      const hasCrSuffix = /\bCR$/i.test(rawCell);
      const raw = rawCell.replace(/\bCR$/i, '').replace(/[HK$,\s]/gi, '');
      if (!raw) {
        skippedCount += 1;
        continue;
      }
      const isNeg = raw.startsWith('-');
      try {
        amountCents = parseHkdStringToCents(raw.replace(/^[+-]/, ''));
      } catch {
        skippedCount += 1;
        continue;
      }
      if (amountCents <= 0) {
        skippedCount += 1;
        continue;
      }
      if (isCreditCardAccount) {
        // 信用卡月結單：正數為簽帳消費，負數或 CR 後綴為退款／回贈
        txKind = isNeg || hasCrSuffix ? 'refund' : 'expense';
      } else {
        txKind = isNeg ? 'expense' : 'income';
      }
    } else {
      const rawDebit = debitCol >= 0 ? (cols[debitCol] ?? '').replace(/[HK$,\s-]/gi, '') : '';
      const rawCredit = creditCol >= 0 ? (cols[creditCol] ?? '').replace(/[HK$,\s+]/gi, '') : '';
      try {
        if (rawDebit) {
          amountCents = parseHkdStringToCents(rawDebit);
          txKind = 'expense';
        } else if (rawCredit) {
          amountCents = parseHkdStringToCents(rawCredit);
          txKind = isCreditCardAccount ? 'refund' : 'income';
        }
      } catch {
        skippedCount += 1;
        continue;
      }
      if (amountCents <= 0) {
        skippedCount += 1;
        continue;
      }
    }

    const merchantName = (descCol >= 0 ? cols[descCol] : '')?.trim() || 'CSV 匯入交易';
    const normMerch = normalizeMerchantName(merchantName);
    const matchedRule = activeRules.find((r) =>
      normMerch.includes(normalizeMerchantName(r.keyword)),
    );
    const guess =
      txKind === 'income'
        ? null
        : guessCategoryForStatementMerchant(
            merchantName,
            vault.merchantRules,
            vault.accounts,
            txKind,
            vault.learningMemory,
          );
    const finalMerchant = guess?.canonicalMerchantName
      ? guess.canonicalMerchantName.slice(0, 120)
      : merchantName;
    const matchedCatId =
      txKind === 'income'
        ? null
        : (guess?.id ?? matchedRule?.expenseAccountId ?? uncat?.id ?? null);

    rows.push({
      rowIndex: i,
      occurredAt,
      merchantName: finalMerchant,
      rawMerchantName: merchantName,
      txKind:
        guess?.learningMatched &&
        guess.preferredTxKind === 'transfer' &&
        guess.counterAccountId
          ? 'transfer'
          : txKind,
      amountCents,
      expenseAccountId: txKind === 'income' ? null : matchedCatId,
      expenseAccountName:
        txKind === 'income' ? null : (matchedCatId ? (byId.get(matchedCatId)?.name ?? null) : null),
      counterAccountId: guess?.counterAccountId ?? null,
      counterAccountName: guess?.counterAccountId ? (byId.get(guess.counterAccountId)?.name ?? null) : null,
      matchedKeyword: matchedRule?.keyword ?? null,
      isDuplicate: false,
      note: null,
    });
  }

  const semRows = applySharedStatementSemantics(rows, {
    accounts: vault.accounts,
    targetAccountId: payload.accountId,
    merchantRules: vault.merchantRules,
    learningMemory: vault.learningMemory,
  });
  // v9.1: 計數型跨格式去重（支援 CSV/PDF 重匯、收入／轉帳／退款及 rawMerchantName 比對）
  const dupFlags = markStatementDuplicates(semRows, vault.entries, payload.accountId);
  duplicateCount = 0;
  const enrichedRows: CsvImportPreviewRowDto[] = semRows.map((r, idx) => {
    const isDuplicate = Boolean(dupFlags[idx]);
    if (isDuplicate) duplicateCount += 1;
    const { rawMerchantName: _raw, ...cleanRow } = r;
    return {
      ...cleanRow,
      isDuplicate,
      revenueAccountId:
        r.txKind === 'income'
          ? (r.revenueAccountId ?? resolveRevenueAccountForIncome(r.merchantName, vault.accounts)?.id ?? null)
          : null,
      counterAccountName: r.counterAccountId ? (byId.get(r.counterAccountId)?.name ?? null) : null,
    };
  });

  return {
    totalParsed: enrichedRows.length,
    duplicateCount,
    skippedCount,
    detectedFormat: isCreditCardAccount
      ? '香港信用卡月結單 CSV'
      : '通用香港銀行 / 電子錢包 CSV',
    rows: enrichedRows,
  };
}

export async function localCommitCsvImport(
  payload: CsvImportCommitInput,
  options?: { preserveCurrentBalance?: boolean },
): Promise<{ importedCount: number; entries: JournalEntryDto[] }> {
  const parsed = csvImportCommitSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(parsed.error.issues[0]?.message ?? 'CSV 匯入資料無效', 400);
  }
  const data = parsed.data;

  // DE-07: 直接在單一事務中寫入最多 500 筆 CSV 交易（不受 manualBatch 10 筆上限限制）
  return runVaultTransaction(async () => {
    const vault = await loadVault();
    const uncat = vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME);
    const imported: JournalEntryDto[] = [];
    const preserve = Boolean(options?.preserveCurrentBalance);
    const preBalances = new Map<string, number>();

    if (preserve) {
      const candidateIds = new Set<string>([data.accountId]);
      for (const r of data.rows) {
        if (r.txKind === 'transfer' && r.counterAccountId) {
          candidateIds.add(r.counterAccountId);
        }
      }
      for (const id of candidateIds) {
        const acc = vault.accounts.find(
          (a) => a.id === id && (a.kind === 'asset' || a.kind === 'liability'),
        );
        if (acc) {
          preBalances.set(acc.id, acc.balanceCents);
        }
      }
    }

    for (const r of data.rows) {
      const expenseAccountId =
        r.txKind === 'income' || r.txKind === 'transfer'
          ? undefined
          : (r.expenseAccountId ?? uncat?.id ?? undefined);
      const isInflowTransfer =
        r.txKind === 'transfer' && r.transferDirection === 'in' && Boolean(r.counterAccountId);
      const effectiveFromAccountId = isInflowTransfer ? r.counterAccountId! : data.accountId;
      const counterAccountId =
        r.txKind === 'transfer'
          ? isInflowTransfer
            ? data.accountId
            : (r.counterAccountId ?? undefined)
          : undefined;
      const entry = insertManualIntoVault(
        vault,
        {
          txKind: r.txKind,
          merchantName: r.merchantName,
          amountCents: r.amountCents,
          accountId: effectiveFromAccountId,
          counterAccountId,
          expenseAccountId,
          revenueAccountId:
            r.txKind === 'income'
              ? (r.revenueAccountId ?? resolveRevenueAccountForIncome(r.merchantName, vault.accounts)?.id ?? undefined)
              : undefined,
          receiptKey: r.receiptKey ?? undefined,
          excludeFromBudget: r.excludeFromBudget ?? false,
          occurredAt: r.occurredAt,
          note: r.note ?? 'CSV 批次匯入',
        },
        { source: 'csv_import', skipRecompute: true },
      );
      imported.push(entry);
      if (
        (r.txKind === 'expense' || r.txKind === 'refund') &&
        expenseAccountId &&
        expenseAccountId !== uncat?.id
      ) {
        // 用戶在預覽確認的分類，寫入本機學習記憶，下次匯入同商戶或相似分店自動命中
        vault.learningMemory = recordLearningFeedbackInMemory(
          vault.learningMemory,
          {
            rawMerchantName: r.merchantName,
            correctedMerchantName: null,
            txKind: r.txKind,
            accountId: data.accountId,
            counterAccountId: null,
            expenseAccountId,
            wasCorrected: true,
            source: 'csv_import',
          },
          vault.accounts,
        );
      } else if (r.txKind === 'transfer' && r.counterAccountId) {
        vault.learningMemory = recordLearningFeedbackInMemory(
          vault.learningMemory,
          {
            rawMerchantName: r.merchantName,
            correctedMerchantName: null,
            txKind: 'transfer',
            accountId: data.accountId,
            counterAccountId: r.counterAccountId,
            expenseAccountId: null,
            wasCorrected: true,
            source: 'csv_import',
          },
          vault.accounts,
        );
      }
    }

    if (preserve && imported.length > 0 && preBalances.size > 0) {
      const maxImportedMs = imported.reduce((m, e) => Math.max(m, toEpochMs(e.occurredAt)), 0);
      const anchorIso = nextMonotonicNowIso(maxImportedMs + 1);
      for (const [accId, targetBal] of preBalances.entries()) {
        lockAccountBalanceAnchorInMemory(vault, accId, targetBal, anchorIso);
      }
    }

    recomputeAllAccountBalances(vault);
    await saveVault(vault);
    return { importedCount: imported.length, entries: imported };
  });
}

export async function localPreviewJsonRestore(payload: unknown): Promise<BackupRestorePreviewDto> {
  const parsed = jsonRestorePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(
      parsed.error.issues[0]?.message ?? '備份 JSON 格式驗證失敗',
      400,
    );
  }
  const d = parsed.data;
  const accountIds = new Set(d.accounts.map((a) => a.id));
  for (const e of d.entries) {
    for (const l of e.lines) {
      if (!accountIds.has(l.accountId)) {
        throw new LocalEngineError(`備份檔分錄「${e.merchantName}」引用了不存在的帳戶 ID`, 400);
      }
    }
  }
  const vault = await loadVault();

  const dates = d.entries
    .map((e) => canonicalizeIsoTimestamp(e.occurredAt))
    .sort((a, b) => toEpochMs(a) - toEpochMs(b));
  const totalLiquidAssetsCents = d.accounts
    .filter((a) => a.kind === 'asset' && a.isActive)
    .reduce((s, a) => s + a.balanceCents, 0);
  const totalCreditDebtCents = d.accounts
    .filter((a) => a.kind === 'liability' && a.isActive)
    .reduce((s, a) => s + Math.max(0, a.balanceCents), 0);

  return {
    valid: true,
    version: d.version,
    exportedAt: d.exportedAt,
    scope: 'all',
    counts: {
      accounts: d.accounts.length,
      envelopes: d.envelopes.length,
      merchantRules: d.merchantRules.length,
      recurringRules: d.recurringRules.length,
      quickTemplates: d.quickTemplates.length,
      sinkingFunds: d.sinkingFunds.length,
      entries: d.entries.length,
      aaReceivables: d.aaReceivables.length,
      entryTags: d.entryTags.length,
    },
    dateRange: {
      earliest: dates[0] ?? null,
      latest: dates[dates.length - 1] ?? null,
    },
    totalLiquidAssetsCents,
    totalCreditDebtCents,
    currentCounts: {
      accounts: vault.accounts.length,
      entries: vault.entries.length,
      sinkingFunds: vault.sinkingFunds.length,
    },
  };
}

export async function localCommitJsonRestore(
  payload: unknown,
): Promise<BackupRestoreCommitResultDto> {
  const parsed = jsonRestorePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new LocalEngineError(
      parsed.error.issues[0]?.message ?? '備份 JSON 格式驗證失敗，已取消還原',
      400,
    );
  }
  const d = parsed.data;
  const accountsById = new Map(d.accounts.map((a) => [a.id, a]));
  for (const e of d.entries) {
    for (const l of e.lines) {
      if (!accountsById.has(l.accountId)) {
        throw new LocalEngineError(`備份檔分錄「${e.merchantName}」引用了不存在的帳戶 ID，已取消還原`, 400);
      }
    }
  }

  return runVaultTransaction(async () => {
    const current = await loadVault();

    // 合併 entryTags 與 entry.tags
    const tagsByEntryId = new Map<string, string[]>();
    for (const row of d.entryTags) {
      const list = tagsByEntryId.get(row.entryId) ?? [];
      list.push(row.tag);
      tagsByEntryId.set(row.entryId, list);
    }

    const nowIso = new Date().toISOString();
    const mapRestoredEntry = (e: (typeof d.entries)[number]): JournalEntryDto => {
      const mergedTags = Array.from(
        new Set([...(e.tags ?? []), ...(tagsByEntryId.get(e.id) ?? [])]),
      );
      return {
        id: e.id,
        txKind: e.txKind,
        merchantName: e.merchantName,
        amountCents: e.amountCents,
        originalCurrency: e.originalCurrency,
        originalAmountCents: e.originalAmountCents ?? null,
        fxRate: e.fxRate,
        receiptKey: e.receiptKey ?? null,
        note: e.note ?? null,
        source: e.source,
        status: e.status,
        isRecurring: e.isRecurring,
        excludeFromBudget: e.excludeFromBudget,
        isUserLocked: e.isUserLocked,
        isSplit: Boolean(e.isSplit),
        occurredAt: canonicalizeIsoTimestamp(e.occurredAt),
        createdAt: canonicalizeIsoTimestamp(e.createdAt ?? nowIso),
        tags: mergedTags,
        lines: e.lines.map((l) => {
          const acc = accountsById.get(l.accountId);
          return {
            id: l.id ?? nextUuid(),
            entryId: e.id,
            accountId: l.accountId,
            accountName: acc?.name ?? l.accountName ?? '帳戶',
            accountKind: acc?.kind ?? l.accountKind ?? 'asset',
            side: l.side,
            deltaCents: l.deltaCents,
            note: l.note ?? null,
          };
        }),
      };
    };

    const nextVault: LedgerVaultData = {
      version: '3.0',
      revision: current.revision + 1,
      updatedAt: nowIso,
      budgetSettings: d.budgetSettings
        ? {
            paydayOfMonth: d.budgetSettings.paydayOfMonth,
            monthlySavingsGoalCents: d.budgetSettings.monthlySavingsGoalCents,
            reservedFundCents: d.budgetSettings.reservedFundCents,
            updatedAt: d.budgetSettings.updatedAt ?? nowIso,
          }
        : {
            paydayOfMonth: 7,
            monthlySavingsGoalCents: 0,
            reservedFundCents: 0,
            updatedAt: nowIso,
          },
      accounts: d.accounts.map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.kind,
        subType: a.subType,
        currency: a.currency,
        icon: a.icon ?? '📌',
        sortOrder: a.sortOrder,
        balanceCents: a.balanceCents,
        isActive: a.isActive,
        statementDay: a.statementDay ?? null,
        paymentDueDay: a.paymentDueDay ?? null,
        createdAt: a.createdAt ?? nowIso,
      })),
      envelopes: d.envelopes.map((e) => ({
        id: e.id ?? nextUuid(),
        expenseAccountId: e.expenseAccountId,
        monthKey: e.monthKey,
        icon: e.icon ?? '📌',
        allocatedCents: e.allocatedCents,
        isEssential: e.isEssential,
      })),
      merchantRules: d.merchantRules.map((r) => ({
        id: r.id ?? nextUuid(),
        keyword: r.keyword,
        expenseAccountId: r.expenseAccountId,
        expenseAccountName: accountsById.get(r.expenseAccountId)?.name,
        priority: r.priority,
        isActive: r.isActive,
      })),
      recurringRules: d.recurringRules.map((r) => ({
        id: r.id ?? nextUuid(),
        title: r.title,
        merchantPattern: r.merchantPattern ?? null,
        amountCents: r.amountCents,
        lastAmountCents: r.lastAmountCents ?? null,
        dayOfMonth: r.dayOfMonth,
        expenseAccountId: r.expenseAccountId ?? null,
        accountId: r.accountId ?? null,
        lastGeneratedCycle: r.lastGeneratedCycle ?? null,
        isActive: r.isActive,
      })),
      quickTemplates: d.quickTemplates.map((t) => ({
        id: t.id ?? nextUuid(),
        title: t.title,
        icon: t.icon,
        txKind: t.txKind,
        merchantName: t.merchantName,
        amountCents: t.amountCents ?? null,
        accountId: t.accountId ?? null,
        counterAccountId: t.counterAccountId ?? null,
        expenseAccountId: t.expenseAccountId ?? null,
        note: t.note ?? null,
        excludeFromBudget: t.excludeFromBudget,
        sortOrder: t.sortOrder,
        createdAt: t.createdAt ?? nowIso,
      })),
      sinkingFunds: d.sinkingFunds.map((f) => ({
        id: f.id,
        name: f.name,
        icon: f.icon,
        color: f.color,
        targetAmountCents: f.targetAmountCents,
        currentAmountCents: f.currentAmountCents,
        targetDate: f.targetDate ?? null,
        isActive: f.isActive,
        sortOrder: f.sortOrder,
        createdAt: f.createdAt ?? nowIso,
        updatedAt: f.updatedAt ?? nowIso,
      })),
      sinkingFundEvents: d.sinkingFundEvents.map((ev) => ({
        id: ev.id ?? nextUuid(),
        fundId: ev.fundId,
        eventType: ev.eventType,
        amountCents: ev.amountCents,
        note: ev.note ?? null,
        createdAt: ev.createdAt ?? nowIso,
      })),
      aaReceivables: d.aaReceivables.map((aa) => ({
        id: aa.id ?? nextUuid(),
        sourceEntryId: aa.sourceEntryId ?? null,
        counterpartyName: aa.counterpartyName,
        merchantName: aa.merchantName,
        totalCents: aa.totalCents,
        settledCents: aa.settledCents,
        expenseAccountId: aa.expenseAccountId ?? null,
        status: aa.status,
        note: aa.note ?? null,
        createdAt: aa.createdAt ?? nowIso,
        updatedAt: aa.updatedAt ?? nowIso,
      })),
      entries: d.entries.map(mapRestoredEntry),
      dedupeKeys: {},
      trashedEntries: (d.trashedEntries ?? []).map((t) => ({
        entry: mapRestoredEntry(t.entry),
        deletedAt: canonicalizeIsoTimestamp(t.deletedAt),
      })),
      warranties: d.warranties ? { ...d.warranties } : {},
      cardRewardRules: d.cardRewardRules ? { ...d.cardRewardRules } : {},
      assetMeta: d.assetMeta ? { ...d.assetMeta } : {},
      installmentPlans: (d.installmentPlans ?? []).map((p) => ({
        ...p,
        expenseAccountId: p.expenseAccountId ?? null,
        lastPostedCycle: p.lastPostedCycle ?? null,
        note: p.note ?? null,
      })),
      tripBudgets: (d.tripBudgets ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        icon: t.icon || '✈️',
        tag: t.tag || '',
        currency: t.currency.toUpperCase(),
        budgetHkdCents: t.budgetHkdCents,
        startDateKey: t.startDateKey,
        endDateKey: t.endDateKey,
        createdAt: t.createdAt,
      })),
      learningMemory: d.learningMemory
        ? normalizeLearningMemory(d.learningMemory, new Set(d.accounts.map((a) => a.id)))
        : createEmptyLearningMemory(),
      balanceAnchors: d.balanceAnchors ? { ...d.balanceAnchors } : {},
    };

    recomputeAllAccountBalances(nextVault);
    recomputeReservedFundFromSinkingFunds(nextVault);
    await saveVault(nextVault);

    return {
      restored: true,
      counts: {
        accounts: nextVault.accounts.length,
        envelopes: nextVault.envelopes.length,
        merchantRules: nextVault.merchantRules.length,
        recurringRules: nextVault.recurringRules.length,
        quickTemplates: nextVault.quickTemplates.length,
        sinkingFunds: nextVault.sinkingFunds.length,
        entries: nextVault.entries.length,
        aaReceivables: nextVault.aaReceivables.length,
        entryTags: d.entryTags.length,
      },
    };
  });
}

export async function localCleanupOrphanReceipts(options?: {
  dryRun?: boolean;
}): Promise<OrphanReceiptCleanupResultDto> {
  // DE-08: 跨所有帳本及 30 天回收桶收集仍被引用的收據鍵，避免誤刪其他帳本或可復原交易的收據
  const referenced = await collectAllReferencedReceiptKeysAcrossAllLedgers();
  const allLocal = await listAllLocalReceipts();
  const orphans = allLocal.filter((r) => !referenced.has(r.receiptKey));
  const deletedKeys: string[] = [];

  if (!options?.dryRun) {
    for (const o of orphans) {
      await deleteLocalReceipt(o.receiptKey);
      void deleteReceiptFromGoogleDrive(o.receiptKey).catch(() => false);
      deletedKeys.push(o.receiptKey);
    }
  }

  return {
    scannedCount: allLocal.length,
    referencedCount: referenced.size,
    orphanCount: orphans.length,
    deletedCount: deletedKeys.length,
    skippedRecentCount: 0,
    deletedKeys,
    dryRun: Boolean(options?.dryRun),
  };
}

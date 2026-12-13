import {
  DEFAULT_FX_RATES_TO_HKD,
  getHkBillingCycleByOffset,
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
import { LocalEngineError, localCreateManualBatch } from './vault-core';
import {
  deleteLocalReceipt,
  listAllLocalReceipts,
  loadVault,
  nextUuid,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  saveVault,
  SYSTEM_UNCAT_NAME,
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
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function buildLocalExportFile(
  format: 'csv' | 'json',
  scope: 'all' | 'cycle' = 'all',
  cycleOffset = 0,
): Promise<{ filename: string; blob: Blob }> {
  const vault = await loadVault();
  const hk = getHkDateParts();
  let entries = vault.entries.slice().sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

  if (scope === 'cycle') {
    const cycle = getHkBillingCycleByOffset(vault.budgetSettings.paydayOfMonth, cycleOffset);
    entries = entries.filter(
      (e) => e.occurredAt >= cycle.startIso && e.occurredAt < cycle.endExclusiveIso,
    );
  }

  if (format === 'json') {
    // 產出與 v1.6 100% 相容的完整備份 JSON（可隨時在任何版本無縫還原）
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
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    return { filename: `ledgerflow-${scope}-${hk.dateKey}.json`, blob };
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
  return { filename: `ledgerflow-${scope}-${hk.dateKey}.csv`, blob };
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

export async function localPreviewCsvImport(
  payload: CsvImportPreviewInput,
): Promise<CsvImportPreviewResponseDto> {
  const vault = await loadVault();
  const matrix = parseCsvLines(payload.csvText);
  if (matrix.length < 2) {
    throw new LocalEngineError('CSV 內容不足（至少須包含標題列與一筆資料）', 400);
  }

  const header = matrix[0]!.map((h) => h.toLowerCase());
  const findCol = (pats: string[]) =>
    header.findIndex((h) => pats.some((p) => h.includes(p)));

  const dateCol = findCol(['date', 'time', '日期', '時間']);
  const descCol = findCol(['desc', 'merchant', 'details', '商戶', '摘要', '項目', '備註']);
  const amtCol = findCol(['amount', 'hkd', '金額']);
  const debitCol = findCol(['debit', 'withdrawal', '支出', '提款']);
  const creditCol = findCol(['credit', 'deposit', '收入', '存入']);

  if (dateCol < 0 || (amtCol < 0 && debitCol < 0 && creditCol < 0)) {
    throw new LocalEngineError('未能自動識別 CSV 的日期與金額欄位，請確認標題列名稱', 400);
  }

  const uncat = vault.accounts.find((a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME);
  const byId = new Map(vault.accounts.map((a) => [a.id, a]));
  const activeRules = vault.merchantRules
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority);

  const rows: CsvImportPreviewRowDto[] = [];
  let duplicateCount = 0;
  let skippedCount = 0;

  for (let i = 1; i < matrix.length; i++) {
    const cols = matrix[i]!;
    const rawDate = cols[dateCol] ?? '';
    const parsedDate = new Date(rawDate.replace(/\//g, '-'));
    if (Number.isNaN(parsedDate.getTime())) {
      skippedCount += 1;
      continue;
    }

    let amountCents = 0;
    let txKind: 'expense' | 'income' | 'refund' = 'expense';

    if (amtCol >= 0) {
      const raw = (cols[amtCol] ?? '').replace(/[HK$,\s]/gi, '');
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
      txKind = isNeg ? 'expense' : 'income';
    } else {
      const rawDebit = debitCol >= 0 ? (cols[debitCol] ?? '').replace(/[HK$,\s-]/gi, '') : '';
      const rawCredit = creditCol >= 0 ? (cols[creditCol] ?? '').replace(/[HK$,\s+]/gi, '') : '';
      try {
        if (rawDebit) {
          amountCents = parseHkdStringToCents(rawDebit);
          txKind = 'expense';
        } else if (rawCredit) {
          amountCents = parseHkdStringToCents(rawCredit);
          txKind = 'income';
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
    const matchedCatId = matchedRule?.expenseAccountId ?? uncat?.id ?? null;

    const occurredAt = parsedDate.toISOString();
    const dayKey = occurredAt.slice(0, 10);
    const isDuplicate = vault.entries.some(
      (e) =>
        e.occurredAt.slice(0, 10) === dayKey &&
        e.amountCents === amountCents &&
        normalizeMerchantName(e.merchantName) === normMerch,
    );
    if (isDuplicate) duplicateCount += 1;

    rows.push({
      rowIndex: i,
      occurredAt,
      merchantName,
      txKind,
      amountCents,
      expenseAccountId: txKind === 'income' ? null : matchedCatId,
      expenseAccountName:
        txKind === 'income' ? null : (matchedCatId ? (byId.get(matchedCatId)?.name ?? null) : null),
      matchedKeyword: matchedRule?.keyword ?? null,
      isDuplicate,
      note: null,
    });
  }

  return {
    totalParsed: rows.length,
    duplicateCount,
    skippedCount,
    detectedFormat: '通用香港銀行 / 電子錢包 CSV',
    rows,
  };
}

export async function localCommitCsvImport(
  payload: CsvImportCommitInput,
): Promise<{ importedCount: number; entries: JournalEntryDto[] }> {
  const entriesToCreate = payload.rows.map((r) => ({
    txKind: r.txKind,
    merchantName: r.merchantName,
    amountCents: r.amountCents,
    accountId: payload.accountId,
    expenseAccountId: r.txKind === 'income' ? undefined : (r.expenseAccountId ?? undefined),
    occurredAt: r.occurredAt,
    note: r.note ?? 'CSV 批次匯入',
  }));

  const res = await localCreateManualBatch({ entries: entriesToCreate });
  return { importedCount: res.entries.length, entries: res.entries };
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
  const vault = await loadVault();

  const dates = d.entries.map((e) => e.occurredAt).sort();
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
  const current = await loadVault();
  const accountsById = new Map(d.accounts.map((a) => [a.id, a]));

  // 合併 entryTags 與 entry.tags
  const tagsByEntryId = new Map<string, string[]>();
  for (const row of d.entryTags) {
    const list = tagsByEntryId.get(row.entryId) ?? [];
    list.push(row.tag);
    tagsByEntryId.set(row.entryId, list);
  }

  const nowIso = new Date().toISOString();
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
    entries: d.entries.map((e) => {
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
        occurredAt: e.occurredAt,
        createdAt: e.createdAt ?? nowIso,
        tags: mergedTags,
        lines: e.lines.map((l) => {
          const acc = accountsById.get(l.accountId);
          return {
            id: l.id ?? nextUuid(),
            entryId: e.id,
            accountId: l.accountId,
            accountName: acc?.name ?? '帳戶',
            accountKind: acc?.kind ?? 'asset',
            side: l.side,
            deltaCents: l.deltaCents,
            note: l.note ?? null,
          };
        }),
      };
    }),
    dedupeKeys: {},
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
}

export async function localCleanupOrphanReceipts(options?: {
  dryRun?: boolean;
}): Promise<OrphanReceiptCleanupResultDto> {
  const vault = await loadVault();
  const referenced = new Set(
    vault.entries.map((e) => e.receiptKey).filter((k): k is string => Boolean(k)),
  );
  const allLocal = await listAllLocalReceipts();
  const orphans = allLocal.filter((r) => !referenced.has(r.receiptKey));
  const deletedKeys: string[] = [];

  if (!options?.dryRun) {
    for (const o of orphans) {
      await deleteLocalReceipt(o.receiptKey);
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

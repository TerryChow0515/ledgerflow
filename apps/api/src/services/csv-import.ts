import {
  getHkDateKey,
  normalizeMerchantName,
  parseHkdStringToCents,
  toSafeCents,
  type CsvImportCommitInput,
  type CsvImportPreviewResponseDto,
  type CsvImportPreviewRowDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { SYSTEM_REVENUE_ACCOUNT_NAME, SYSTEM_UNCAT_ACCOUNT_NAME } from '../../db/seed-data.js';
import type { DbClient } from '../db/types.js';
import { ApiError, fetchEntriesWithLines } from './ledger.js';

/**
 * RFC-4180 CSV 解析器（支援 UTF-8 BOM、引號內逗號、雙引號轉義與 CRLF/LF 換行）。
 */
export function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }
  return rows;
}

const MONTH_ABBR: Record<string, number> = {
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

function buildHkIso(
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0,
): string | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    Number.isNaN(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  // 轉為香港時間（UTC+8）對應的 UTC ISO
  return new Date(check.getTime() - 8 * 60 * 60 * 1000).toISOString();
}

/**
 * 彈性解析香港銀行／電子錢包 CSV 常見日期格式（支援 YYYY-MM-DD、DD/MM/YYYY、YYYY/MM/DD、DD-MMM-YYYY 等）。
 */
export function parseFlexibleHkDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD (可含 HH:mm[:ss])
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (ymd) {
    return buildHkIso(
      Number(ymd[1]),
      Number(ymd[2]),
      Number(ymd[3]),
      ymd[4] !== undefined ? Number(ymd[4]) : 12,
      ymd[5] !== undefined ? Number(ymd[5]) : 0,
      ymd[6] !== undefined ? Number(ymd[6]) : 0,
    );
  }

  // 2. DD/MM/YYYY or DD-MM-YYYY (香港銀行最常見格式，日/月/年)
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const year = Number(dmy[3]);
    // 優先視為 DD/MM/YYYY；若第二位 > 12 則視為 MM/DD/YYYY
    const day = second > 12 ? second : first;
    const month = second > 12 ? first : second;
    return buildHkIso(
      year,
      month,
      day,
      dmy[4] !== undefined ? Number(dmy[4]) : 12,
      dmy[5] !== undefined ? Number(dmy[5]) : 0,
      dmy[6] !== undefined ? Number(dmy[6]) : 0,
    );
  }

  // 3. DD MMM YYYY or DD-MMM-YYYY (例如 05 Dec 2026)
  const dMonY = /^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-](\d{4})/.exec(s);
  if (dMonY) {
    const m = MONTH_ABBR[dMonY[2]!.slice(0, 3).toLowerCase()];
    if (m) {
      return buildHkIso(Number(dMonY[3]), m, Number(dMonY[1]));
    }
  }

  // 4. 完整 ISO 字串
  if (s.includes('T') && (s.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(s))) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }

  return null;
}

function parseOptionalAmountCents(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^(?:HKD|HK\$|USD|US\$|CNY|RMB|\$)\s*/i, '')
    .replace(/,/g, '')
    .replace(/\(([^)]+)\)/, '-$1') // 會計括號負數 ($120.00) -> -120.00
    .trim();
  if (!cleaned || cleaned === '-' || cleaned === '0' || cleaned === '0.00') {
    return null;
  }
  try {
    return parseHkdStringToCents(cleaned);
  } catch {
    return null;
  }
}

interface DetectedColumns {
  formatLabel: string;
  dateIdx: number;
  merchantIdx: number;
  amountIdx: number;
  debitIdx: number;
  creditIdx: number;
  typeIdx: number;
  noteIdx: number;
  startRow: number;
}

function detectColumns(rows: string[][]): DetectedColumns {
  const header = rows[0]!.map((h) => h.toLowerCase().trim());

  const findIdx = (patterns: RegExp[]): number =>
    header.findIndex((col) => patterns.some((re) => re.test(col)));

  const dateIdx = findIdx([/^日期/, /日期時間/, /date/, /time/, /交易日/, /posting/]);
  const merchantIdx = findIdx([
    /商戶/,
    /描述/,
    /說明/,
    /摘要/,
    /項目/,
    /merchant/,
    /description/,
    /details/,
    /payee/,
    /counterparty/,
    /對方/,
    /名稱/,
  ]);
  const debitIdx = findIdx([/支出/, /付款/, /借方/, /扣款/, /debit/, /withdrawal/, /out/]);
  const creditIdx = findIdx([/收入/, /存入/, /貸方/, /退款/, /credit/, /deposit/, /in$/]);
  const amountIdx = findIdx([/港幣金額/, /金額/, /amount/, /hkd/, /total/, /數額/]);
  const typeIdx = findIdx([/交易類型/, /^類型$/, /^type$/, /收支/]);
  const noteIdx = findIdx([/備註/, /note/, /memo/, /remark/]);

  const hasHeader =
    dateIdx >= 0 && (merchantIdx >= 0 || amountIdx >= 0 || debitIdx >= 0 || creditIdx >= 0);

  if (hasHeader) {
    const resolvedMerchant = merchantIdx >= 0 ? merchantIdx : dateIdx === 0 ? 1 : 0;
    const formatLabel =
      debitIdx >= 0 || creditIdx >= 0 ? '銀行雙欄格式 (支出/存入)' : '標準帳單 CSV 格式';
    return {
      formatLabel,
      dateIdx,
      merchantIdx: resolvedMerchant,
      amountIdx,
      debitIdx,
      creditIdx,
      typeIdx,
      noteIdx,
      startRow: 1,
    };
  }

  // 無標頭模式：預設 [日期, 商戶, 金額, (備註)]
  return {
    formatLabel: '簡易三欄格式 (日期, 商戶, 金額)',
    dateIdx: 0,
    merchantIdx: 1,
    amountIdx: 2,
    debitIdx: -1,
    creditIdx: -1,
    typeIdx: -1,
    noteIdx: 3,
    startRow: 0,
  };
}

/**
 * 預覽 CSV 匯入內容：解析欄位、套用商戶規則自動分類、偵測重複交易。
 */
export async function previewCsvImport(
  db: DbClient,
  accountId: string,
  csvText: string,
): Promise<CsvImportPreviewResponseDto> {
  const accRes = await db.query<{ id: string; kind: string }>(
    `SELECT id, kind FROM accounts WHERE id = $1 LIMIT 1`,
    [accountId],
  );
  const targetAcc = accRes.rows[0];
  if (!targetAcc || (targetAcc.kind !== 'asset' && targetAcc.kind !== 'liability')) {
    throw new ApiError(400, '匯入目標帳戶必須為有效的資產或信用卡帳戶');
  }

  const rawRows = parseCsvText(csvText);
  if (rawRows.length === 0) {
    throw new ApiError(400, 'CSV 檔案內沒有可解析的資料列');
  }

  const cols = detectColumns(rawRows);

  // 讀取所有啟用中的商戶規則與現有近期交易（供去重比對）
  const [rulesRes, existingRes] = await Promise.all([
    db.query<{
      keyword: string;
      expense_account_id: string;
      expense_account_name: string;
      priority: number;
    }>(
      `SELECT mr.keyword, mr.expense_account_id, a.name AS expense_account_name, mr.priority
       FROM merchant_rules mr
       JOIN accounts a ON a.id = mr.expense_account_id
       WHERE mr.is_active = TRUE AND a.is_active = TRUE
       ORDER BY mr.priority ASC, LENGTH(mr.keyword) DESC`,
    ),
    db.query<{
      merchant_name: string;
      amount_cents: string;
      occurred_at: string | Date;
    }>(
      `SELECT merchant_name, amount_cents, occurred_at
       FROM journal_entries
       ORDER BY occurred_at DESC
       LIMIT 1500`,
    ),
  ]);

  // 建立快速重複比對索引：`${hkDate}|${amountCents}|${normalizedMerchant}`
  const existingKeys = new Set<string>();
  for (const ex of existingRes.rows) {
    const dateKey = getHkDateKey(new Date(ex.occurred_at).toISOString());
    const norm = normalizeMerchantName(ex.merchant_name);
    existingKeys.add(`${dateKey}|${toSafeCents(ex.amount_cents)}|${norm}`);
  }

  const parsedRows: CsvImportPreviewRowDto[] = [];
  let skippedCount = 0;
  let duplicateCount = 0;
  const hasNegativeAmounts =
    cols.amountIdx >= 0 &&
    rawRows.slice(cols.startRow).some((x) => (x[cols.amountIdx] ?? '').includes('-'));

  for (let i = cols.startRow; i < rawRows.length; i += 1) {
    const r = rawRows[i]!;
    const occurredAt = parseFlexibleHkDate(r[cols.dateIdx] ?? '');
    const merchantRaw = (r[cols.merchantIdx] ?? '').trim();
    if (!occurredAt || !merchantRaw) {
      skippedCount += 1;
      continue;
    }

    let txKind: 'expense' | 'income' | 'refund' = 'expense';
    let amountCents = 0;

    if (cols.debitIdx >= 0 || cols.creditIdx >= 0) {
      const debitVal = cols.debitIdx >= 0 ? parseOptionalAmountCents(r[cols.debitIdx]) : null;
      const creditVal = cols.creditIdx >= 0 ? parseOptionalAmountCents(r[cols.creditIdx]) : null;

      if (debitVal !== null && debitVal !== 0) {
        txKind = 'expense';
        amountCents = Math.abs(debitVal);
      } else if (creditVal !== null && creditVal !== 0) {
        txKind = targetAcc.kind === 'liability' ? 'refund' : 'income';
        amountCents = Math.abs(creditVal);
      } else {
        skippedCount += 1;
        continue;
      }
    } else if (cols.amountIdx >= 0) {
      const amtVal = parseOptionalAmountCents(r[cols.amountIdx]);
      if (amtVal === null || amtVal === 0) {
        skippedCount += 1;
        continue;
      }
      const typeRaw = cols.typeIdx >= 0 ? (r[cols.typeIdx] ?? '').toLowerCase() : '';
      if (typeRaw.includes('收入') || typeRaw.includes('income') || typeRaw.includes('credit')) {
        txKind = targetAcc.kind === 'liability' ? 'refund' : 'income';
      } else if (typeRaw.includes('退款') || typeRaw.includes('refund')) {
        txKind = 'refund';
      } else if (typeRaw.includes('支出') || typeRaw.includes('expense') || typeRaw.includes('debit')) {
        txKind = 'expense';
      } else if (amtVal < 0) {
        txKind = 'expense';
      } else if (amtVal > 0 && targetAcc.kind === 'asset' && hasNegativeAmounts) {
        // 若檔案明顯同時有正負號，且為資產帳戶，正數代表收入
        txKind = 'income';
      } else {
        txKind = 'expense';
      }
      amountCents = Math.abs(amtVal);
    } else {
      skippedCount += 1;
      continue;
    }

    if (amountCents <= 0) {
      skippedCount += 1;
      continue;
    }

    // 套用香港商戶規則自動歸類
    let expenseAccountId: string | null = null;
    let expenseAccountName: string | null = null;
    let matchedKeyword: string | null = null;

    if (txKind === 'expense' || txKind === 'refund') {
      const rawLower = merchantRaw.toLowerCase();
      const normMerchant = normalizeMerchantName(merchantRaw);
      for (const rule of rulesRes.rows) {
        const kwLower = rule.keyword.trim().toLowerCase();
        const kwNorm = normalizeMerchantName(rule.keyword);
        if (
          (kwLower && rawLower.includes(kwLower)) ||
          (kwNorm && normMerchant.includes(kwNorm))
        ) {
          expenseAccountId = rule.expense_account_id;
          expenseAccountName = rule.expense_account_name;
          matchedKeyword = rule.keyword;
          break;
        }
      }
    }

    const hkDate = getHkDateKey(occurredAt);
    const dedupeSig = `${hkDate}|${amountCents}|${normalizeMerchantName(merchantRaw)}`;
    const isDuplicate = existingKeys.has(dedupeSig);
    if (isDuplicate) {
      duplicateCount += 1;
    }

    const noteVal = cols.noteIdx >= 0 ? (r[cols.noteIdx] ?? '').trim() || null : null;

    parsedRows.push({
      rowIndex: i + 1,
      occurredAt,
      merchantName: merchantRaw.slice(0, 120),
      txKind,
      amountCents,
      expenseAccountId,
      expenseAccountName,
      matchedKeyword,
      isDuplicate,
      note: noteVal,
    });

    if (parsedRows.length >= 500) break;
  }

  return {
    totalParsed: parsedRows.length,
    duplicateCount,
    skippedCount,
    detectedFormat: cols.formatLabel,
    rows: parsedRows,
  };
}

/**
 * 單一 SQL Transaction 原子批次寫入已確認的 CSV 匯入交易，確保複式借貸與帳戶餘額零誤差。
 */
export async function commitCsvImport(
  db: DbClient,
  input: CsvImportCommitInput,
): Promise<{ importedCount: number; entries: JournalEntryDto[] }> {
  return db.transaction(async (tx) => {
    const accRes = await tx.query<{ id: string; kind: string }>(
      `SELECT id, kind FROM accounts WHERE id = $1 LIMIT 1`,
      [input.accountId],
    );
    const payAcc = accRes.rows[0];
    if (!payAcc || (payAcc.kind !== 'asset' && payAcc.kind !== 'liability')) {
      throw new ApiError(400, '匯入目標帳戶必須為有效的資產或信用卡帳戶');
    }

    const [uncatRes, revRes, validExpRes] = await Promise.all([
      tx.query<{ id: string }>(
        `SELECT id FROM accounts WHERE name = $1 AND kind = 'expense' LIMIT 1`,
        [SYSTEM_UNCAT_ACCOUNT_NAME],
      ),
      tx.query<{ id: string }>(
        `SELECT id FROM accounts WHERE name = $1 AND kind = 'revenue' LIMIT 1`,
        [SYSTEM_REVENUE_ACCOUNT_NAME],
      ),
      tx.query<{ id: string }>(`SELECT id FROM accounts WHERE kind = 'expense'`),
    ]);
    const uncatId = uncatRes.rows[0]?.id;
    const revenueId = revRes.rows[0]?.id;
    if (!uncatId || !revenueId) {
      throw new ApiError(500, '系統缺少待分類或收入預設科目');
    }
    const validExpenseIds = new Set(validExpRes.rows.map((r) => r.id));

    const createdIds: string[] = [];
    const balanceDeltas = new Map<string, number>();

    const addDelta = (accId: string, delta: number) => {
      balanceDeltas.set(accId, (balanceDeltas.get(accId) ?? 0) + delta);
    };

    const entryRows: Array<{
      id: string;
      txKind: 'expense' | 'income' | 'refund';
      merchantName: string;
      amountCents: number;
      note: string | null;
      status: 'confirmed' | 'pending_review';
      excludeFromBudget: boolean;
      isUserLocked: boolean;
      occurredAt: string;
    }> = [];
    const lineRows: Array<{
      entryId: string;
      accountId: string;
      side: 'debit' | 'credit';
      deltaCents: number;
    }> = [];

    for (const row of input.rows) {
      const amount = toSafeCents(row.amountCents);
      const effectiveKind =
        row.txKind === 'income' && payAcc.kind === 'liability' ? 'refund' : row.txKind;
      const occurredIso = new Date(row.occurredAt).toISOString();
      const noteVal = row.note?.trim() ? row.note.trim() : null;

      let catId = uncatId;
      if (effectiveKind === 'expense' || effectiveKind === 'refund') {
        if (row.expenseAccountId && validExpenseIds.has(row.expenseAccountId)) {
          catId = row.expenseAccountId;
        }
      }

      const status =
        (effectiveKind === 'expense' || effectiveKind === 'refund') && catId === uncatId
          ? 'pending_review'
          : 'confirmed';

      const entryId = crypto.randomUUID();
      createdIds.push(entryId);
      entryRows.push({
        id: entryId,
        txKind: effectiveKind,
        merchantName: row.merchantName.trim(),
        amountCents: amount,
        note: noteVal,
        status,
        excludeFromBudget: Boolean(row.excludeFromBudget),
        isUserLocked: status === 'confirmed',
        occurredAt: occurredIso,
      });

      let lines: Array<{ accountId: string; side: 'debit' | 'credit'; deltaCents: number }>;
      if (effectiveKind === 'expense') {
        lines = [
          { accountId: catId, side: 'debit', deltaCents: amount },
          {
            accountId: payAcc.id,
            side: 'credit',
            deltaCents: payAcc.kind === 'asset' ? -amount : amount,
          },
        ];
      } else if (effectiveKind === 'refund') {
        lines = [
          {
            accountId: payAcc.id,
            side: 'debit',
            deltaCents: payAcc.kind === 'asset' ? amount : -amount,
          },
          { accountId: catId, side: 'credit', deltaCents: -amount },
        ];
      } else {
        // income (asset only)
        lines = [
          { accountId: payAcc.id, side: 'debit', deltaCents: amount },
          { accountId: revenueId, side: 'credit', deltaCents: amount },
        ];
      }

      for (const l of lines) {
        lineRows.push({
          entryId,
          accountId: l.accountId,
          side: l.side,
          deltaCents: l.deltaCents,
        });
        addDelta(l.accountId, l.deltaCents);
      }
    }

    const ENTRY_BATCH_SIZE = 100;
    for (let start = 0; start < entryRows.length; start += ENTRY_BATCH_SIZE) {
      const chunk = entryRows.slice(start, start + ENTRY_BATCH_SIZE);
      const valuesSql: string[] = [];
      const params: unknown[] = [];
      for (const e of chunk) {
        const base = params.length;
        valuesSql.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, 'HKD', $${base + 4}, 1.0, $${base + 5}, 'csv_import', $${base + 6}, FALSE, $${base + 7}, $${base + 8}, $${base + 9})`,
        );
        params.push(
          e.id,
          e.txKind,
          e.merchantName,
          e.amountCents,
          e.note,
          e.status,
          e.excludeFromBudget,
          e.isUserLocked,
          e.occurredAt,
        );
      }
      await tx.query(
        `INSERT INTO journal_entries
           (id, tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
            fx_rate, note, source, status, is_recurring, exclude_from_budget, is_user_locked, occurred_at)
         VALUES ${valuesSql.join(', ')}`,
        params,
      );
    }

    const LINE_BATCH_SIZE = 200;
    for (let start = 0; start < lineRows.length; start += LINE_BATCH_SIZE) {
      const chunk = lineRows.slice(start, start + LINE_BATCH_SIZE);
      const valuesSql: string[] = [];
      const params: unknown[] = [];
      for (const l of chunk) {
        const base = params.length;
        valuesSql.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
        params.push(l.entryId, l.accountId, l.side, l.deltaCents);
      }
      await tx.query(
        `INSERT INTO journal_lines (entry_id, account_id, side, delta_cents)
         VALUES ${valuesSql.join(', ')}`,
        params,
      );
    }

    const nonZeroDeltas = Array.from(balanceDeltas.entries()).filter(([, delta]) => delta !== 0);
    if (nonZeroDeltas.length > 0) {
      await tx.query(
        `UPDATE accounts AS a
         SET balance_cents = a.balance_cents + v.delta
         FROM UNNEST($1::uuid[], $2::bigint[]) AS v(id, delta)
         WHERE a.id = v.id`,
        [nonZeroDeltas.map(([id]) => id), nonZeroDeltas.map(([, delta]) => delta)],
      );
    }

    const entries = await fetchEntriesWithLines(tx, createdIds);
    return { importedCount: entries.length, entries };
  });
}

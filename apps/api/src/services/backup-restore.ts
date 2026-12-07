import {
  jsonRestorePayloadSchema,
  normalizeTag,
  toSafeCents,
  type BackupRestoreCommitResultDto,
  type BackupRestorePreviewDto,
  type JsonRestorePayload,
} from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH } from '../../db/seed-data.js';
import type { DbClient, DbExecutor } from '../db/types.js';
import { ApiError } from './ledger.js';
import { syncReservedFundCentsTx } from './sinking-funds.js';

export type ValidatedBackupSnapshot = JsonRestorePayload;

function assertUniqueIds(items: ReadonlyArray<{ id: string }>, tableLabel: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) {
      throw new ApiError(400, `備份檔案中的 ${tableLabel} 包含重複 ID (${item.id})`);
    }
    seen.add(item.id);
  }
}

export function validateAndNormalizeBackupSnapshot(rawPayload: unknown): ValidatedBackupSnapshot {
  const parsed = jsonRestorePayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new ApiError(400, firstIssue?.message ?? '備份檔案格式驗證失敗');
  }

  const snapshot = parsed.data;

  // 1. 主鍵唯一性檢查
  assertUniqueIds(snapshot.accounts, '帳戶 (accounts)');
  assertUniqueIds(snapshot.envelopes, '信封預算 (envelopes)');
  assertUniqueIds(snapshot.merchantRules, '商戶規則 (merchantRules)');
  assertUniqueIds(snapshot.recurringRules, '固定開支 (recurringRules)');
  assertUniqueIds(snapshot.quickTemplates, '快捷範本 (quickTemplates)');
  assertUniqueIds(snapshot.sinkingFunds, '儲蓄罐 (sinkingFunds)');
  assertUniqueIds(snapshot.sinkingFundEvents, '儲蓄罐異動紀錄 (sinkingFundEvents)');
  assertUniqueIds(snapshot.entries, '交易主紀錄 (entries)');
  assertUniqueIds(snapshot.aaReceivables, 'AA 待收款 (aaReceivables)');

  // 非負債帳戶不保留信用卡截數日／還款日
  for (const acc of snapshot.accounts) {
    if (acc.kind !== 'liability') {
      acc.statementDay = null;
      acc.paymentDueDay = null;
    }
  }

  // 分錄明細 ID 全局唯一
  const lineIds = new Set<string>();
  for (const entry of snapshot.entries) {
    for (const line of entry.lines) {
      if (lineIds.has(line.id)) {
        throw new ApiError(400, `備份檔案中的分錄明細包含重複 ID (${line.id})`);
      }
      lineIds.add(line.id);
    }
  }

  // 信封 (expenseAccountId, monthKey) 唯一性檢查
  const envelopeKeys = new Set<string>();
  for (const env of snapshot.envelopes) {
    const key = `${env.expenseAccountId}:${env.monthKey}`;
    if (envelopeKeys.has(key)) {
      throw new ApiError(
        400,
        `備份檔案中的信封預算包含重複週期分類 (${env.expenseAccountId} / ${env.monthKey})`,
      );
    }
    envelopeKeys.add(key);
  }

  // 非空 dedupeKey 唯一性檢查（空字串正規化為 null，避免 PostgreSQL 23505 唯一索引衝突）
  const dedupeKeys = new Set<string>();
  for (const entry of snapshot.entries) {
    entry.dedupeKey = entry.dedupeKey === '' ? null : entry.dedupeKey ?? null;
    if (entry.dedupeKey !== null) {
      if (dedupeKeys.has(entry.dedupeKey)) {
        throw new ApiError(400, `備份檔案包含重複的去重識別碼 (dedupeKey: ${entry.dedupeKey})`);
      }
      dedupeKeys.add(entry.dedupeKey);
    }
  }

  // 2. 記憶體內外鍵完整性檢查
  const accountById = new Map(snapshot.accounts.map((a) => [a.id, a]));
  const fundById = new Map(snapshot.sinkingFunds.map((f) => [f.id, f]));
  const entryById = new Map(snapshot.entries.map((e) => [e.id, e]));

  for (const env of snapshot.envelopes) {
    const acc = accountById.get(env.expenseAccountId);
    if (!acc) {
      throw new ApiError(400, `信封預算參照了不存在的分類帳戶 (${env.expenseAccountId})`);
    }
    if (acc.kind !== 'expense') {
      throw new ApiError(400, `信封預算關聯帳戶 (${acc.name}) 必須為支出分類 (expense)`);
    }
  }

  for (const mr of snapshot.merchantRules) {
    const acc = accountById.get(mr.expenseAccountId);
    if (!acc || acc.kind !== 'expense') {
      throw new ApiError(400, `商戶規則 (${mr.keyword}) 參照了無效的支出分類 (${mr.expenseAccountId})`);
    }
  }

  for (const rr of snapshot.recurringRules) {
    if (rr.expenseAccountId !== null) {
      const acc = accountById.get(rr.expenseAccountId);
      if (!acc || acc.kind !== 'expense') {
        throw new ApiError(400, `固定開支 (${rr.title}) 參照了無效的支出分類 (${rr.expenseAccountId})`);
      }
    }
    if (rr.accountId !== null) {
      const payAcc = accountById.get(rr.accountId);
      if (!payAcc || (payAcc.kind !== 'asset' && payAcc.kind !== 'liability')) {
        throw new ApiError(400, `固定開支 (${rr.title}) 參照了無效的付款帳戶 (${rr.accountId})`);
      }
    }
  }

  for (const qt of snapshot.quickTemplates) {
    if (qt.accountId !== null && !accountById.has(qt.accountId)) {
      throw new ApiError(400, `快捷範本 (${qt.title}) 參照了不存在的帳戶 (${qt.accountId})`);
    }
    if (qt.counterAccountId !== null && !accountById.has(qt.counterAccountId)) {
      throw new ApiError(400, `快捷範本 (${qt.title}) 參照了不存在的對方帳戶 (${qt.counterAccountId})`);
    }
    if (qt.expenseAccountId !== null) {
      const acc = accountById.get(qt.expenseAccountId);
      if (!acc || acc.kind !== 'expense') {
        throw new ApiError(400, `快捷範本 (${qt.title}) 參照了無效的支出分類 (${qt.expenseAccountId})`);
      }
    }
  }

  for (const ev of snapshot.sinkingFundEvents) {
    if (!fundById.has(ev.fundId)) {
      throw new ApiError(400, `儲蓄罐異動紀錄參照了不存在的儲蓄罐 (${ev.fundId})`);
    }
  }

  for (const aa of snapshot.aaReceivables) {
    if (aa.sourceEntryId !== null && !entryById.has(aa.sourceEntryId)) {
      throw new ApiError(
        400,
        `AA 待收款 (${aa.counterpartyName}) 參照了不存在的原始交易 (${aa.sourceEntryId})`,
      );
    }
    if (aa.expenseAccountId !== null) {
      const expAcc = accountById.get(aa.expenseAccountId);
      if (!expAcc || expAcc.kind !== 'expense') {
        throw new ApiError(
          400,
          `AA 待收款 (${aa.counterpartyName}) 參照了無效的支出分類 (${aa.expenseAccountId})`,
        );
      }
    }
    if (aa.settledCents > aa.totalCents) {
      throw new ApiError(400, `AA 待收款 (${aa.counterpartyName}) 已收金額不可超過總應收金額`);
    }
    if (aa.status === 'open' && aa.settledCents === aa.totalCents) {
      throw new ApiError(400, `AA 待收款 (${aa.counterpartyName}) 已全額收款時狀態不可為 open`);
    }
  }

  for (const et of snapshot.entryTags) {
    if (!entryById.has(et.entryId)) {
      throw new ApiError(400, `交易標籤 (${et.tag}) 參照了不存在的交易紀錄 (${et.entryId})`);
    }
  }

  // 3. 所有 5 種交易類型的複式分錄檢查 + 帳戶餘額累積比對
  const lineSumByAccount = new Map<string, number>();

  for (const entry of snapshot.entries) {
    if (entry.lines.length < 2) {
      throw new ApiError(400, `交易 (${entry.merchantName}) 分錄明細少於 2 行`);
    }

    let expenseDeltaSum = 0;
    let assetDeltaSum = 0;
    let liabilityDeltaSum = 0;
    let revenueDeltaSum = 0;
    let paymentEffectSum = 0;
    let transferAssetOutflowSum = 0;
    let transferInflowOrDebtReductionSum = 0;
    let totalDeltaSum = 0;
    let paymentLineCount = 0;
    let expenseLineCount = 0;
    let assetLineCount = 0;
    let liabilityLineCount = 0;
    let revenueLineCount = 0;

    for (const line of entry.lines) {
      if (line.entryId !== entry.id) {
        throw new ApiError(400, `分錄明細 (${line.id}) 的 entryId 與主交易 (${entry.id}) 不符`);
      }
      const acc = accountById.get(line.accountId);
      if (!acc) {
        throw new ApiError(400, `交易 (${entry.merchantName}) 的分錄參照了不存在的帳戶 (${line.accountId})`);
      }

      const delta = toSafeCents(line.deltaCents);
      totalDeltaSum += delta;
      lineSumByAccount.set(acc.id, (lineSumByAccount.get(acc.id) ?? 0) + delta);

      if (acc.kind === 'expense') {
        expenseLineCount += 1;
        expenseDeltaSum += delta;
      } else if (acc.kind === 'asset') {
        assetLineCount += 1;
        assetDeltaSum += delta;
        paymentLineCount += 1;
        paymentEffectSum += entry.txKind === 'expense' ? -delta : delta;
        if (delta < 0) {
          transferAssetOutflowSum += -delta;
        } else if (delta > 0) {
          transferInflowOrDebtReductionSum += delta;
        }
      } else if (acc.kind === 'liability') {
        liabilityLineCount += 1;
        liabilityDeltaSum += delta;
        paymentLineCount += 1;
        paymentEffectSum += entry.txKind === 'expense' ? delta : -delta;
        if (delta < 0) {
          transferInflowOrDebtReductionSum += -delta;
        }
      } else if (acc.kind === 'revenue') {
        revenueLineCount += 1;
        revenueDeltaSum += delta;
      }
    }

    if (entry.txKind === 'adjustment') {
      if (totalDeltaSum !== 0) {
        throw new ApiError(
          400,
          `交易「${entry.merchantName}」(${entry.txKind}) 複式分錄借貸不平衡 (SUM=${totalDeltaSum})`,
        );
      }
    } else if (entry.txKind === 'transfer') {
      if (
        entry.lines.length < 2 ||
        entry.lines.length !== assetLineCount + liabilityLineCount ||
        assetLineCount < 1 ||
        assetDeltaSum - liabilityDeltaSum !== 0 ||
        transferAssetOutflowSum !== entry.amountCents ||
        transferInflowOrDebtReductionSum !== entry.amountCents
      ) {
        throw new ApiError(
          400,
          `轉帳／還卡數交易「${entry.merchantName}」複式分錄借貸不平衡或與主交易金額 (${entry.amountCents}) 不符`,
        );
      }
    } else if (entry.txKind === 'expense') {
      if (
        expenseLineCount === 0 ||
        paymentLineCount === 0 ||
        expenseDeltaSum !== entry.amountCents ||
        paymentEffectSum !== entry.amountCents ||
        entry.lines.length !== expenseLineCount + paymentLineCount
      ) {
        throw new ApiError(
          400,
          `支出交易「${entry.merchantName}」複式分錄金額與主交易金額 (${entry.amountCents}) 不符`,
        );
      }
    } else if (entry.txKind === 'refund') {
      if (
        expenseLineCount === 0 ||
        paymentLineCount === 0 ||
        expenseDeltaSum !== -entry.amountCents ||
        paymentEffectSum !== entry.amountCents ||
        entry.lines.length !== expenseLineCount + paymentLineCount
      ) {
        throw new ApiError(
          400,
          `AA 退款交易「${entry.merchantName}」複式分錄金額與主交易金額 (${entry.amountCents}) 不符`,
        );
      }
    } else if (entry.txKind === 'income') {
      if (
        assetLineCount === 0 ||
        revenueLineCount === 0 ||
        assetDeltaSum !== entry.amountCents ||
        revenueDeltaSum !== entry.amountCents ||
        entry.lines.length !== assetLineCount + revenueLineCount
      ) {
        throw new ApiError(
          400,
          `收入交易「${entry.merchantName}」複式分錄金額與主交易金額 (${entry.amountCents}) 不符`,
        );
      }
    }
  }

  // 4. 所有 5 類帳戶餘額必須嚴格等於分錄 delta_cents 總和
  for (const acc of snapshot.accounts) {
    const expectedBalance = lineSumByAccount.get(acc.id) ?? 0;
    if (acc.balanceCents !== expectedBalance) {
      throw new ApiError(
        400,
        `帳戶「${acc.name}」餘額 (${acc.balanceCents}) 與分錄累計總和 (${expectedBalance}) 不符，無法還原`,
      );
    }
  }

  return snapshot;
}

function collectDeduplicatedEntryTags(
  snapshot: ValidatedBackupSnapshot,
): Array<{ entryId: string; tag: string; createdAt: string }> {
  const deduped = new Map<string, { entryId: string; tag: string; createdAt: string }>();

  for (const et of snapshot.entryTags) {
    const tag = normalizeTag(et.tag);
    if (!tag) continue;
    const key = `${et.entryId}:${tag.toLowerCase()}`;
    if (!deduped.has(key)) {
      deduped.set(key, { entryId: et.entryId, tag, createdAt: et.createdAt });
    }
  }

  for (const entry of snapshot.entries) {
    for (const rawTag of entry.tags ?? []) {
      const tag = normalizeTag(rawTag);
      if (!tag) continue;
      const key = `${entry.id}:${tag.toLowerCase()}`;
      if (!deduped.has(key)) {
        deduped.set(key, { entryId: entry.id, tag, createdAt: entry.createdAt });
      }
    }
  }

  return Array.from(deduped.values());
}

function buildSnapshotCounts(
  snapshot: ValidatedBackupSnapshot,
  entryTagsCount: number,
): BackupRestorePreviewDto['counts'] {
  return {
    accounts: snapshot.accounts.length,
    envelopes: snapshot.envelopes.length,
    merchantRules: snapshot.merchantRules.length,
    recurringRules: snapshot.recurringRules.length,
    quickTemplates: snapshot.quickTemplates.length,
    sinkingFunds: snapshot.sinkingFunds.length,
    entries: snapshot.entries.length,
    aaReceivables: snapshot.aaReceivables.length,
    entryTags: entryTagsCount,
  };
}

export async function previewBackupRestore(
  db: DbClient,
  rawPayload: unknown,
): Promise<BackupRestorePreviewDto> {
  const snapshot = validateAndNormalizeBackupSnapshot(rawPayload);
  const dedupedEntryTags = collectDeduplicatedEntryTags(snapshot);

  let earliestMs: number | null = null;
  let latestMs: number | null = null;
  for (const entry of snapshot.entries) {
    const ms = Date.parse(entry.occurredAt);
    if (!Number.isNaN(ms)) {
      if (earliestMs === null || ms < earliestMs) earliestMs = ms;
      if (latestMs === null || ms > latestMs) latestMs = ms;
    }
  }

  let totalLiquidAssetsCents = 0;
  let totalCreditDebtCents = 0;
  for (const acc of snapshot.accounts) {
    if (!acc.isActive) continue;
    if (acc.kind === 'asset') totalLiquidAssetsCents += acc.balanceCents;
    if (acc.kind === 'liability') totalCreditDebtCents += acc.balanceCents;
  }

  const currentCountsRes = await db.query<{
    accounts: number;
    entries: number;
    sinking_funds: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM accounts) AS accounts,
       (SELECT COUNT(*)::int FROM journal_entries) AS entries,
       (SELECT COUNT(*)::int FROM sinking_funds) AS sinking_funds`,
  );
  const currentRow = currentCountsRes.rows[0];

  return {
    valid: true,
    version: snapshot.schemaVersion ?? snapshot.version,
    exportedAt: snapshot.exportedAt,
    scope: 'all',
    counts: buildSnapshotCounts(snapshot, dedupedEntryTags.length),
    dateRange: {
      earliest: earliestMs !== null ? new Date(earliestMs).toISOString() : null,
      latest: latestMs !== null ? new Date(latestMs).toISOString() : null,
    },
    totalLiquidAssetsCents,
    totalCreditDebtCents,
    currentCounts: {
      accounts: Number(currentRow?.accounts ?? 0),
      entries: Number(currentRow?.entries ?? 0),
      sinkingFunds: Number(currentRow?.sinking_funds ?? 0),
    },
  };
}

async function batchInsertRows<T>(
  tx: DbExecutor,
  rows: ReadonlyArray<T>,
  chunkSize: number,
  buildSqlAndParams: (chunk: ReadonlyArray<T>) => { sql: string; params: unknown[] },
): Promise<void> {
  if (rows.length === 0) return;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const { sql, params } = buildSqlAndParams(chunk);
    await tx.query(sql, params);
  }
}

export async function commitBackupRestore(
  db: DbClient,
  rawPayload: unknown,
): Promise<BackupRestoreCommitResultDto> {
  const snapshot = validateAndNormalizeBackupSnapshot(rawPayload);
  const dedupedEntryTags = collectDeduplicatedEntryTags(snapshot);
  const counts = buildSnapshotCounts(snapshot, dedupedEntryTags.length);

  await db.transaction(async (tx) => {
    // 1. 清除現有所有帳務與設定資料（按外鍵相依順序）
    await tx.query(`DELETE FROM aa_receivables`);
    await tx.query(`DELETE FROM entry_tags`);
    await tx.query(`DELETE FROM sinking_fund_events`);
    await tx.query(`DELETE FROM sinking_funds`);
    await tx.query(`DELETE FROM quick_templates`);
    await tx.query(`DELETE FROM journal_lines`);
    await tx.query(`DELETE FROM journal_entries`);
    await tx.query(`DELETE FROM recurring_rules`);
    await tx.query(`DELETE FROM merchant_rules`);
    await tx.query(`DELETE FROM envelopes`);
    await tx.query(`DELETE FROM accounts`);
    await tx.query(`DELETE FROM budget_settings`);

    // 2. 寫入 budget_settings（若為 null 則建立預設值）
    if (snapshot.budgetSettings) {
      await tx.query(
        `INSERT INTO budget_settings
           (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents, updated_at)
         VALUES (1, $1, $2, $3, $4)`,
        [
          snapshot.budgetSettings.paydayOfMonth,
          snapshot.budgetSettings.monthlySavingsGoalCents,
          snapshot.budgetSettings.reservedFundCents,
          snapshot.budgetSettings.updatedAt,
        ],
      );
    } else {
      await tx.query(
        `INSERT INTO budget_settings
           (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents, updated_at)
         VALUES (1, $1, 0, 0, NOW())`,
        [DEFAULT_PAYDAY_OF_MONTH],
      );
    }

    // 3. 寫入 accounts（含信用卡截數日／還款日）
    await batchInsertRows(tx, snapshot.accounts, 150, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const a of chunk) {
        const b = params.length;
        values.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12})`,
        );
        params.push(
          a.id,
          a.name,
          a.kind,
          a.subType,
          a.currency,
          a.icon,
          a.sortOrder,
          a.balanceCents,
          a.isActive,
          a.kind === 'liability' ? a.statementDay ?? null : null,
          a.kind === 'liability' ? a.paymentDueDay ?? null : null,
          a.createdAt,
        );
      }
      return {
        sql: `INSERT INTO accounts
                (id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
                 statement_day, payment_due_day, created_at)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 4. 寫入 envelopes
    await batchInsertRows(tx, snapshot.envelopes, 200, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const e of chunk) {
        const b = params.length;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`);
        params.push(e.id, e.expenseAccountId, e.monthKey, e.icon, e.allocatedCents, e.isEssential);
      }
      return {
        sql: `INSERT INTO envelopes
                (id, expense_account_id, month_key, icon, allocated_cents, is_essential)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 5. 寫入 merchant_rules
    await batchInsertRows(tx, snapshot.merchantRules, 200, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const m of chunk) {
        const b = params.length;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5})`);
        params.push(m.id, m.keyword, m.expenseAccountId, m.priority, m.isActive);
      }
      return {
        sql: `INSERT INTO merchant_rules
                (id, keyword, expense_account_id, priority, is_active)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 6. 寫入 recurring_rules（含綁定帳戶與已生成週期）
    await batchInsertRows(tx, snapshot.recurringRules, 150, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const r of chunk) {
        const b = params.length;
        values.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10})`,
        );
        params.push(
          r.id,
          r.title,
          r.merchantPattern,
          r.amountCents,
          r.lastAmountCents,
          r.dayOfMonth,
          r.expenseAccountId,
          r.accountId ?? null,
          r.lastGeneratedCycle ?? null,
          r.isActive,
        );
      }
      return {
        sql: `INSERT INTO recurring_rules
                (id, title, merchant_pattern, amount_cents, last_amount_cents, day_of_month,
                 expense_account_id, account_id, last_generated_cycle, is_active)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 7. 寫入 quick_templates
    await batchInsertRows(tx, snapshot.quickTemplates, 150, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const q of chunk) {
        const b = params.length;
        values.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13})`,
        );
        params.push(
          q.id,
          q.title,
          q.icon,
          q.txKind,
          q.merchantName,
          q.amountCents,
          q.accountId,
          q.counterAccountId,
          q.expenseAccountId,
          q.note,
          q.excludeFromBudget,
          q.sortOrder,
          q.createdAt,
        );
      }
      return {
        sql: `INSERT INTO quick_templates
                (id, title, icon, tx_kind, merchant_name, amount_cents, account_id, counter_account_id,
                 expense_account_id, note, exclude_from_budget, sort_order, created_at)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 8. 寫入 sinking_funds & sinking_fund_events（含 v1.4 reservedFundCents 自動匯入）
    if (snapshot.sinkingFunds.length > 0) {
      await batchInsertRows(tx, snapshot.sinkingFunds, 150, (chunk) => {
        const values: string[] = [];
        const params: unknown[] = [];
        for (const f of chunk) {
          const b = params.length;
          values.push(
            `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11})`,
          );
          params.push(
            f.id,
            f.name,
            f.icon,
            f.color,
            f.targetAmountCents,
            f.currentAmountCents,
            f.targetDate,
            f.isActive,
            f.sortOrder,
            f.createdAt,
            f.updatedAt,
          );
        }
        return {
          sql: `INSERT INTO sinking_funds
                  (id, name, icon, color, target_amount_cents, current_amount_cents, target_date,
                   is_active, sort_order, created_at, updated_at)
                VALUES ${values.join(', ')}`,
          params,
        };
      });

      await batchInsertRows(tx, snapshot.sinkingFundEvents, 200, (chunk) => {
        const values: string[] = [];
        const params: unknown[] = [];
        for (const ev of chunk) {
          const b = params.length;
          values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`);
          params.push(ev.id, ev.fundId, ev.eventType, ev.amountCents, ev.note, ev.createdAt);
        }
        return {
          sql: `INSERT INTO sinking_fund_events
                  (id, fund_id, event_type, amount_cents, note, created_at)
                VALUES ${values.join(', ')}`,
          params,
        };
      });

      await syncReservedFundCentsTx(tx);
    } else if (snapshot.budgetSettings && snapshot.budgetSettings.reservedFundCents > 0) {
      const legacyReserved = snapshot.budgetSettings.reservedFundCents;
      const fundInsert = await tx.query<{ id: string }>(
        `INSERT INTO sinking_funds
           (name, icon, color, target_amount_cents, current_amount_cents, is_active, sort_order)
         VALUES ('備用金', '🛡️', '#34C759', $1, $2, TRUE, 10)
         RETURNING id`,
        [Math.max(legacyReserved, 1_000_000), legacyReserved],
      );
      const fundId = fundInsert.rows[0]?.id;
      if (fundId) {
        await tx.query(
          `INSERT INTO sinking_fund_events (fund_id, event_type, amount_cents, note)
           VALUES ($1, 'contribution', $2, '從 v1.4 預留基金自動還原匯入')`,
          [fundId, legacyReserved],
        );
      }
      await syncReservedFundCentsTx(tx);
    }

    // 9. 寫入 journal_entries（含 adjustment）與 journal_lines
    await batchInsertRows(tx, snapshot.entries, 100, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const je of chunk) {
        const b = params.length;
        values.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13}, $${b + 14}, $${b + 15}, $${b + 16}, $${b + 17})`,
        );
        params.push(
          je.id,
          je.txKind,
          je.merchantName,
          je.amountCents,
          je.originalCurrency,
          je.originalAmountCents,
          je.fxRate,
          je.receiptKey,
          je.source,
          je.status,
          je.isRecurring,
          je.excludeFromBudget,
          je.isUserLocked,
          je.dedupeKey,
          je.note,
          je.occurredAt,
          je.createdAt,
        );
      }
      return {
        sql: `INSERT INTO journal_entries
                (id, tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
                 fx_rate, receipt_key, source, status, is_recurring, exclude_from_budget, is_user_locked,
                 dedupe_key, note, occurred_at, created_at)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    const allLines = snapshot.entries.flatMap((e) => e.lines);
    await batchInsertRows(tx, allLines, 200, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const jl of chunk) {
        const b = params.length;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`);
        params.push(jl.id, jl.entryId, jl.accountId, jl.side, jl.deltaCents, jl.note);
      }
      return {
        sql: `INSERT INTO journal_lines (id, entry_id, account_id, side, delta_cents, note)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 9b. 寫入已去重的 entry_tags
    await batchInsertRows(tx, dedupedEntryTags, 200, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const t of chunk) {
        const b = params.length;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3})`);
        params.push(t.entryId, t.tag, t.createdAt);
      }
      return {
        sql: `INSERT INTO entry_tags (entry_id, tag, created_at)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 9c. 寫入 aa_receivables
    await batchInsertRows(tx, snapshot.aaReceivables, 150, (chunk) => {
      const values: string[] = [];
      const params: unknown[] = [];
      for (const aa of chunk) {
        const b = params.length;
        values.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11})`,
        );
        params.push(
          aa.id,
          aa.sourceEntryId,
          aa.counterpartyName,
          aa.merchantName,
          aa.totalCents,
          aa.settledCents,
          aa.expenseAccountId,
          aa.status,
          aa.note,
          aa.createdAt,
          aa.updatedAt,
        );
      }
      return {
        sql: `INSERT INTO aa_receivables
                (id, source_entry_id, counterparty_name, merchant_name, total_cents,
                 settled_cents, expense_account_id, status, note, created_at, updated_at)
              VALUES ${values.join(', ')}`,
        params,
      };
    });

    // 10. SQL 層複式總帳餘額不變量最終核驗（任何異常即刻拋錯並完整 ROLLBACK）
    const mismatchRes = await tx.query<{ id: string }>(
      `SELECT a.id
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       GROUP BY a.id, a.balance_cents
       HAVING a.balance_cents <> COALESCE(SUM(jl.delta_cents), 0)
       LIMIT 1`,
    );
    if (mismatchRes.rows[0]) {
      throw new ApiError(400, '還原後帳戶餘額與複式分錄總和不符，已完整回滾');
    }
  });

  return {
    restored: true,
    counts,
  };
}

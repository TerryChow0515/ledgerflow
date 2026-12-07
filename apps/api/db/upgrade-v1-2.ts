import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';
import { SYSTEM_UNCAT_ACCOUNT_NAME } from './seed-data.js';

/**
 * v1.2 非破壞性、冪等資料庫升級腳本：
 * 1. 套用最新 schema.sql（新增 accounts.icon、accounts.sort_order、journal_entries.note、journal_lines.note 與索引）
 * 2. 在單一交易中冪等補齊既有帳戶的 icon（僅針對 icon = ''）與 sort_order（僅針對 sort_order = 0）
 */
async function main() {
  const { db: directDb, mode: directMode } = await createNodeDbClientFromEnv({
    connectionMode: 'direct',
  });
  try {
    const schemaSql = await loadSchemaSql();
    if (!directDb.execRaw) {
      throw new Error('DB Client 不支援執行 Schema SQL');
    }
    await directDb.execRaw(schemaSql);
    console.log(`[upgrade-v1.2] Schema 檢查與欄位補齊完成 (mode=${directMode})`);
  } finally {
    await directDb.close?.();
  }

  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'pooled' });
  try {
    await db.transaction(async (tx) => {
      // 1. 補齊支出分類帳戶的 icon（優先取最新信封圖示，其次依系統待分類或預設 📌）
      const expenseIconsRes = await tx.query<{ id: string }>(
        `UPDATE accounts a
         SET icon = COALESCE(
           NULLIF((
             SELECT e.icon
             FROM envelopes e
             WHERE e.expense_account_id = a.id
               AND e.icon <> ''
             ORDER BY e.month_key DESC
             LIMIT 1
           ), ''),
           CASE WHEN a.name = $1 THEN '❓' ELSE '📌' END
         )
         WHERE a.kind = 'expense'
           AND a.icon = ''
         RETURNING a.id`,
        [SYSTEM_UNCAT_ACCOUNT_NAME],
      );

      // 2. 補齊資產、負債、收入與權益帳戶的 icon
      const nonExpenseIconsRes = await tx.query<{ id: string }>(
        `UPDATE accounts
         SET icon = CASE
           WHEN kind = 'revenue' THEN '💵'
           WHEN kind = 'equity' THEN '⚖️'
           WHEN sub_type = 'bank' THEN '🏦'
           WHEN sub_type = 'ewallet' THEN '📱'
           WHEN sub_type = 'octopus' THEN '🐙'
           WHEN sub_type = 'cash' THEN '💵'
           WHEN sub_type = 'credit_card' THEN '💳'
           WHEN sub_type = 'adjustment' THEN '⚖️'
           ELSE '💰'
         END
         WHERE kind IN ('asset', 'liability', 'revenue', 'equity')
           AND icon = ''
         RETURNING id`,
      );

      // 3. 補齊 sort_order = 0 的帳戶排序（付款帳戶 asset/liability 共用序列，其餘依 kind 分組，按 created_at, name 遞增）
      const sortOrderRes = await tx.query<{ id: string }>(
        `WITH max_orders AS (
           SELECT
             CASE WHEN kind IN ('asset', 'liability') THEN 'payment' ELSE kind END AS grp,
             COALESCE(MAX(sort_order), 0) AS max_sort
           FROM accounts
           GROUP BY 1
         ),
         ranked AS (
           SELECT
             a.id,
             m.max_sort + ROW_NUMBER() OVER (
               PARTITION BY CASE WHEN a.kind IN ('asset', 'liability') THEN 'payment' ELSE a.kind END
               ORDER BY a.created_at ASC, a.name ASC, a.id ASC
             ) AS next_sort
           FROM accounts a
           JOIN max_orders m
             ON m.grp = CASE WHEN a.kind IN ('asset', 'liability') THEN 'payment' ELSE a.kind END
           WHERE a.sort_order = 0
         )
         UPDATE accounts a
         SET sort_order = r.next_sort
         FROM ranked r
         WHERE a.id = r.id
         RETURNING a.id`,
      );

      console.log(
        `[upgrade-v1.2] 資料補齊完成 (mode=${mode})：` +
          `支出圖示 +${expenseIconsRes.rows.length}, 帳戶圖示 +${nonExpenseIconsRes.rows.length}, 排序補齊 +${sortOrderRes.rows.length}`,
      );
    });
  } finally {
    await db.close?.();
  }
}

main().catch((err) => {
  console.error('[upgrade-v1.2] 失敗:', err);
  process.exit(1);
});

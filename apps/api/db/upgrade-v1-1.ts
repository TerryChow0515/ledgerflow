import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';
import { DEFAULT_PAYDAY_OF_MONTH, seedDatabase } from './seed-data.js';

const LEGACY_SAMPLE_ASSETS = ['滙豐儲蓄', '八達通', 'PayMe', 'AlipayHK', '現金'];

/**
 * v1.1 非破壞性資料庫升級腳本：
 * 1. 補齊 exclude_from_budget 欄位（保留既有資料表與所有紀錄）
 * 2. 將出糧日從舊預設 1 號更新為每月 7 號
 * 3. 寫入 ckc_* 真實帳戶與 Patsy / 零食 / 社交 / 日用品 / 生活繳費 分類與信封
 * 4. 若舊版範例帳戶尚未有任何交易分錄，將其安全停用 (is_active = FALSE) 以免影響 Safe-to-Spend
 */
async function main() {
  const { db: directDb, mode: directMode } = await createNodeDbClientFromEnv({
    connectionMode: 'direct',
  });
  try {
    const schemaSql = await loadSchemaSql();
    await directDb.execRaw!(schemaSql);
    console.log(`[upgrade-v1.1] Schema 檢查與欄位補齊完成 (mode=${directMode})`);
  } finally {
    await directDb.close?.();
  }

  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'pooled' });
  try {
    const seedRes = await seedDatabase(db);

    await db.transaction(async (tx) => {
      // 若出糧日仍為舊預設 1 號，更新為每月 7 號
      await tx.query(
        `UPDATE budget_settings
         SET payday_of_month = $1, updated_at = NOW()
         WHERE id = 1 AND payday_of_month = 1`,
        [DEFAULT_PAYDAY_OF_MONTH],
      );

      // 安全停用完全沒有任何分錄的舊範例帳戶（保留有交易的帳戶與所有歷史紀錄）
      const deactivated = await tx.query<{ name: string }>(
        `UPDATE accounts a
         SET is_active = FALSE
         WHERE a.kind = 'asset'
           AND a.name = ANY($1::text[])
           AND a.is_active = TRUE
           AND NOT EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.account_id = a.id)
         RETURNING a.name`,
        [LEGACY_SAMPLE_ASSETS],
      );

      console.log(
        `[upgrade-v1.1] 完成個人化升級 (mode=${mode}, cycle=${seedRes.monthKey})：` +
          `新增帳戶 +${seedRes.insertedAccounts}, 新增信封 +${seedRes.insertedEnvelopes}, ` +
          `停用未使用舊範例帳戶=${deactivated.rows.map((r) => r.name).join(', ') || '無'}`,
      );
    });
  } finally {
    await db.close?.();
  }
}

main().catch((err) => {
  console.error('[upgrade-v1.1] 失敗:', err);
  process.exit(1);
});

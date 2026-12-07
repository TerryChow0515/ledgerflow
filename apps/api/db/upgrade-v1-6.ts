import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';

/**
 * v1.6 非破壞性、冪等資料庫升級腳本：
 * 使用 direct 連線套用最新 schema.sql（新增 accounts.statement_day / payment_due_day、
 * recurring_rules.account_id / last_generated_cycle、entry_tags、aa_receivables 表與索引）。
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
    console.log(`[upgrade-v1.6] Schema 升級完成 (mode=${directMode})`);
  } finally {
    await directDb.close?.();
  }
}

main().catch((err) => {
  console.error('[upgrade-v1.6] 升級失敗:', err);
  process.exit(1);
});

import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';

/**
 * v2.0 非破壞性、冪等資料庫升級腳本：
 * 套用最新 schema.sql（新增 device_tokens 原生裝置配對表與 push_subscriptions Web Push 訂閱表）。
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
    console.log(`[upgrade-v2.0] Schema 升級完成 (mode=${directMode})`);
  } finally {
    await directDb.close?.();
  }
}

main().catch((err) => {
  console.error('[upgrade-v2.0] 升級失敗:', err);
  process.exit(1);
});

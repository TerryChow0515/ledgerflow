import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';

async function main() {
  // 依 neon-postgres skill 規範：Schema 遷移必須優先使用 direct (DATABASE_URL_UNPOOLED) 連線
  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'direct' });
  try {
    const schemaSql = await loadSchemaSql();
    if (!db.execRaw) {
      throw new Error('DB Client 不支援執行 Schema SQL');
    }
    await db.execRaw(schemaSql);
    console.log(`[db:migrate] 完成 PostgreSQL Schema 建表 (mode=${mode})`);
  } finally {
    await db.close?.();
  }
}

main().catch((err) => {
  console.error('[db:migrate] 失敗:', err);
  process.exit(1);
});

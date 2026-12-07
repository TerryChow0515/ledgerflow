import { createNodeDbClientFromEnv } from '../src/db/node-client.js';
import { seedDatabase } from './seed-data.js';

async function main() {
  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'pooled' });
  try {
    const result = await seedDatabase(db);
    console.log(
      `[db:seed] 完成香港預設資料初始化 (mode=${mode}, month=${result.monthKey})：` +
        `帳戶 +${result.insertedAccounts}, 信封 +${result.insertedEnvelopes}, ` +
        `商戶規則 +${result.insertedMerchantRules}, 固定訂閱 +${result.insertedRecurringRules}`,
    );
  } finally {
    await db.close?.();
  }
}

main().catch((err) => {
  console.error('[db:seed] 失敗:', err);
  process.exit(1);
});

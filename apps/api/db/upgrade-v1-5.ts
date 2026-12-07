import { toSafeCents } from '@ledgerflow/shared';
import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';

/**
 * v1.5 非破壞性、冪等資料庫升級腳本：
 * 1. 使用 direct 連線套用最新 schema.sql（新增 sinking_funds、sinking_fund_events 表與索引）
 * 2. 若 sinking_funds 為空且 budget_settings.reserved_fund_cents > 0，自動將舊預留基金無縫遷移為「備用金」儲蓄罐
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
    console.log(`[upgrade-v1.5] Schema 升級完成 (mode=${directMode})`);
  } finally {
    await directDb.close?.();
  }

  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'pooled' });
  try {
    await db.transaction(async (tx) => {
      const countRes = await tx.query<{ cnt: number | string }>(
        `SELECT COUNT(*)::int AS cnt FROM sinking_funds`,
      );
      const count = Number(countRes.rows[0]?.cnt ?? 0);
      if (count > 0) {
        console.log(`[upgrade-v1.5] sinking_funds 已有資料 (${count} 筆)，略過自動遷移 (mode=${mode})`);
        return;
      }

      const settingsRes = await tx.query<{ reserved_fund_cents: string | number }>(
        `SELECT reserved_fund_cents FROM budget_settings WHERE id = 1 LIMIT 1`,
      );
      const reservedFundCents = toSafeCents(settingsRes.rows[0]?.reserved_fund_cents ?? 0);

      if (reservedFundCents <= 0) {
        console.log(
          `[upgrade-v1.5] budget_settings.reserved_fund_cents 為 0，保持儲蓄罐空白初始狀態 (mode=${mode})`,
        );
        return;
      }

      const targetAmountCents = Math.max(reservedFundCents, 1_000_000);
      const insertFundRes = await tx.query<{ id: string }>(
        `INSERT INTO sinking_funds
           (name, icon, color, target_amount_cents, current_amount_cents, is_active, sort_order)
         VALUES ($1, $2, $3, $4, $5, TRUE, 10)
         RETURNING id`,
        ['備用金', '🛡️', '#34C759', targetAmountCents, reservedFundCents],
      );
      const fundId = insertFundRes.rows[0]?.id;
      if (!fundId) {
        throw new Error('建立預設「備用金」儲蓄罐失敗');
      }

      await tx.query(
        `INSERT INTO sinking_fund_events (fund_id, event_type, amount_cents, note)
         VALUES ($1, 'contribution', $2, $3)`,
        [fundId, reservedFundCents, '從 v1.4 預留基金自動升級匯入'],
      );

      console.log(
        `[upgrade-v1.5] 已將 v1.4 預留基金 (${reservedFundCents} cents) 自動遷移為「備用金」儲蓄罐 (mode=${mode})`,
      );
    });
  } finally {
    await db.close?.();
  }
}

main().catch((err) => {
  console.error('[upgrade-v1.5] 升級失敗:', err);
  process.exit(1);
});

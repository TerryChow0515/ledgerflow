import { createNodeDbClientFromEnv, loadSchemaSql } from '../src/db/node-client.js';

/**
 * v1.4 非破壞性、冪等資料庫升級腳本：
 * 1. 使用 direct 連線套用最新 schema.sql（新增 quick_templates 表與索引）
 * 2. 若 quick_templates 為空，依據現有帳戶自動植入 4 組香港日常快捷範本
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
    console.log(`[upgrade-v1.4] Schema 升級完成 (mode=${directMode})`);
  } finally {
    await directDb.close?.();
  }

  const { db, mode } = await createNodeDbClientFromEnv({ connectionMode: 'pooled' });
  try {
    await db.transaction(async (tx) => {
      const countRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM quick_templates`,
      );
      if (Number(countRes.rows[0]?.cnt ?? 0) > 0) {
        console.log(`[upgrade-v1.4] quick_templates 已有資料，略過預設植入 (mode=${mode})`);
        return;
      }

      const accsRes = await tx.query<{ id: string; name: string; kind: string; sub_type: string }>(
        `SELECT id, name, kind, sub_type FROM accounts WHERE is_active = TRUE ORDER BY sort_order ASC, created_at ASC`,
      );
      const byName = new Map(accsRes.rows.map((a) => [a.name, a.id]));
      const firstAsset = accsRes.rows.find((a) => a.kind === 'asset')?.id ?? null;
      const firstCard = accsRes.rows.find((a) => a.kind === 'liability')?.id ?? null;
      const octopus =
        accsRes.rows.find((a) => a.sub_type === 'octopus')?.id ?? firstAsset;
      const payme =
        accsRes.rows.find((a) => a.name.toLowerCase().includes('payme'))?.id ?? firstAsset;

      const defaults = [
        {
          title: '搭車',
          icon: '🚇',
          txKind: 'expense',
          merchantName: '港鐵 / 巴士',
          accountId: octopus,
          counterAccountId: null,
          expenseAccountId: byName.get('交通') ?? null,
          sortOrder: 10,
        },
        {
          title: '午餐',
          icon: '🍜',
          txKind: 'expense',
          merchantName: '午餐',
          accountId: payme,
          counterAccountId: null,
          expenseAccountId: byName.get('餐飲') ?? null,
          sortOrder: 20,
        },
        {
          title: '買野飲',
          icon: '🧋',
          txKind: 'expense',
          merchantName: '飲品 / 咖啡',
          accountId: payme,
          counterAccountId: null,
          expenseAccountId: byName.get('零食') ?? byName.get('餐飲') ?? null,
          sortOrder: 30,
        },
        {
          title: '還卡數',
          icon: '💳',
          txKind: 'transfer',
          merchantName: '還信用卡數',
          accountId: firstAsset,
          counterAccountId: firstCard,
          expenseAccountId: null,
          sortOrder: 40,
        },
      ];

      for (const tpl of defaults) {
        await tx.query(
          `INSERT INTO quick_templates
             (title, icon, tx_kind, merchant_name, amount_cents, account_id, counter_account_id, expense_account_id, sort_order)
           VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8)`,
          [
            tpl.title,
            tpl.icon,
            tpl.txKind,
            tpl.merchantName,
            tpl.accountId,
            tpl.counterAccountId,
            tpl.expenseAccountId,
            tpl.sortOrder,
          ],
        );
      }

      console.log(`[upgrade-v1.4] 已植入 ${defaults.length} 組香港日常快捷範本 (mode=${mode})`);
    });
  } finally {
    await db.close?.();
  }
}

main().catch((err) => {
  console.error('[upgrade-v1.4] 升級失敗:', err);
  process.exit(1);
});

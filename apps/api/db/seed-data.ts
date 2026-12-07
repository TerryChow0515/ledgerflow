import { getHkBillingCycle } from '@ledgerflow/shared';
import type { DbClient } from '../src/db/types.js';

export interface SeedAccountDef {
  name: string;
  kind: 'asset' | 'liability' | 'expense' | 'revenue' | 'equity';
  subType: 'bank' | 'ewallet' | 'octopus' | 'cash' | 'credit_card' | 'adjustment' | 'general';
  currency?: string;
  icon?: string;
  sortOrder?: number;
  initialBalanceCents: number;
}

export const SYSTEM_UNCAT_ACCOUNT_NAME = '待分類';
export const SYSTEM_REVENUE_ACCOUNT_NAME = '薪金及收入';
export const SYSTEM_EQUITY_ADJUSTMENT_NAME = '餘額校準';
export const DEFAULT_PAYDAY_OF_MONTH = 7;

export const DEFAULT_ACCOUNTS: SeedAccountDef[] = [
  // 用戶真實個人流動資產帳戶
  { name: 'ckc_銀包', kind: 'asset', subType: 'cash', currency: 'HKD', icon: '💵', sortOrder: 1, initialBalanceCents: 0 },
  { name: 'ckc_中國銀行', kind: 'asset', subType: 'bank', currency: 'HKD', icon: '🏦', sortOrder: 2, initialBalanceCents: 0 },
  { name: 'ckc_中國銀行外匯', kind: 'asset', subType: 'bank', currency: 'HKD', icon: '🏦', sortOrder: 3, initialBalanceCents: 0 },
  { name: 'ckc_AlipayHK', kind: 'asset', subType: 'ewallet', currency: 'HKD', icon: '📱', sortOrder: 4, initialBalanceCents: 0 },
  { name: 'ckc_octopus', kind: 'asset', subType: 'octopus', currency: 'HKD', icon: '🐙', sortOrder: 5, initialBalanceCents: 0 },
  { name: 'ckc_Payme', kind: 'asset', subType: 'ewallet', currency: 'HKD', icon: '📱', sortOrder: 6, initialBalanceCents: 0 },
  { name: 'ckc_WechatpayHK', kind: 'asset', subType: 'ewallet', currency: 'HKD', icon: '📱', sortOrder: 7, initialBalanceCents: 0 },
  { name: 'ckc_Wechatpay (CNY)', kind: 'asset', subType: 'ewallet', currency: 'CNY', icon: '📱', sortOrder: 8, initialBalanceCents: 0 },

  // 信用卡負債群組（balance_cents >= 0 代表未還欠款）
  { name: 'Mox 信用卡', kind: 'liability', subType: 'credit_card', currency: 'HKD', icon: '💳', sortOrder: 9, initialBalanceCents: 0 },

  // 支出分類帳戶（含個人常用分類）
  { name: '餐飲', kind: 'expense', subType: 'general', icon: '🍜', sortOrder: 1, initialBalanceCents: 0 },
  { name: '交通', kind: 'expense', subType: 'general', icon: '🚇', sortOrder: 2, initialBalanceCents: 0 },
  { name: 'Patsy', kind: 'expense', subType: 'general', icon: '💝', sortOrder: 3, initialBalanceCents: 0 },
  { name: '零食', kind: 'expense', subType: 'general', icon: '🧋', sortOrder: 4, initialBalanceCents: 0 },
  { name: '社交', kind: 'expense', subType: 'general', icon: '🍻', sortOrder: 5, initialBalanceCents: 0 },
  { name: '日用品', kind: 'expense', subType: 'general', icon: '🧻', sortOrder: 6, initialBalanceCents: 0 },
  { name: '生活繳費', kind: 'expense', subType: 'general', icon: '💡', sortOrder: 7, initialBalanceCents: 0 },
  { name: '日用超市', kind: 'expense', subType: 'general', icon: '🛒', sortOrder: 8, initialBalanceCents: 0 },
  { name: '娛樂訂閱', kind: 'expense', subType: 'general', icon: '🎬', sortOrder: 9, initialBalanceCents: 0 },
  { name: '購物服飾', kind: 'expense', subType: 'general', icon: '🛍️', sortOrder: 10, initialBalanceCents: 0 },
  { name: '醫療保健', kind: 'expense', subType: 'general', icon: '💊', sortOrder: 11, initialBalanceCents: 0 },
  { name: SYSTEM_UNCAT_ACCOUNT_NAME, kind: 'expense', subType: 'general', icon: '❓', sortOrder: 12, initialBalanceCents: 0 },

  // 收入與權益校準系統帳戶
  { name: SYSTEM_REVENUE_ACCOUNT_NAME, kind: 'revenue', subType: 'general', icon: '💵', sortOrder: 1, initialBalanceCents: 0 },
  { name: SYSTEM_EQUITY_ADJUSTMENT_NAME, kind: 'equity', subType: 'adjustment', icon: '⚖️', sortOrder: 1, initialBalanceCents: 0 },
];

export const DEFAULT_ENVELOPES: Array<{
  categoryName: string;
  icon: string;
  allocatedCents: number;
  isEssential: boolean;
}> = [
  { categoryName: '餐飲', icon: '🍜', allocatedCents: 450000, isEssential: true },
  { categoryName: '交通', icon: '🚇', allocatedCents: 120000, isEssential: true },
  { categoryName: 'Patsy', icon: '💝', allocatedCents: 200000, isEssential: false },
  { categoryName: '零食', icon: '🧋', allocatedCents: 60000, isEssential: false },
  { categoryName: '社交', icon: '🍻', allocatedCents: 100000, isEssential: false },
  { categoryName: '日用品', icon: '🧻', allocatedCents: 80000, isEssential: true },
  { categoryName: '生活繳費', icon: '💡', allocatedCents: 200000, isEssential: true },
  { categoryName: '日用超市', icon: '🛒', allocatedCents: 150000, isEssential: true },
  { categoryName: '娛樂訂閱', icon: '🎬', allocatedCents: 80000, isEssential: false },
  { categoryName: '購物服飾', icon: '🛍️', allocatedCents: 150000, isEssential: false },
  { categoryName: '醫療保健', icon: '💊', allocatedCents: 60000, isEssential: true },
  { categoryName: SYSTEM_UNCAT_ACCOUNT_NAME, icon: '❓', allocatedCents: 0, isEssential: false },
];

export const DEFAULT_RECURRING_RULES: Array<{
  title: string;
  merchantPattern: string;
  amountCents: number;
  lastAmountCents: number;
  dayOfMonth: number;
  categoryName: string;
}> = [
  {
    title: 'Netflix 標準方案',
    merchantPattern: 'Netflix',
    amountCents: 8800,
    lastAmountCents: 8800,
    dayOfMonth: 15,
    categoryName: '娛樂訂閱',
  },
  {
    title: 'Spotify 個人版',
    merchantPattern: 'Spotify',
    amountCents: 6800,
    lastAmountCents: 6800,
    dayOfMonth: 20,
    categoryName: '娛樂訂閱',
  },
  {
    title: '5G 手機月費 (CMHK)',
    merchantPattern: 'CMHK',
    amountCents: 14800,
    lastAmountCents: 14800,
    dayOfMonth: 25,
    categoryName: '生活繳費',
  },
  {
    title: '家居寬頻 (HKBN)',
    merchantPattern: 'HKBN',
    amountCents: 19800,
    lastAmountCents: 19800,
    dayOfMonth: 28,
    categoryName: '生活繳費',
  },
];

/**
 * 預載超過 90 個香港高頻商戶關鍵字規則（零 AI 成本自動分類）
 */
export const HK_MERCHANT_RULES: Array<{
  keyword: string;
  categoryName: string;
  priority: number;
}> = [
  // 餐飲
  { keyword: '譚仔三哥', categoryName: '餐飲', priority: 10 },
  { keyword: '譚仔', categoryName: '餐飲', priority: 15 },
  { keyword: '大家樂', categoryName: '餐飲', priority: 20 },
  { keyword: '大快活', categoryName: '餐飲', priority: 20 },
  { keyword: '美心', categoryName: '餐飲', priority: 20 },
  { keyword: '麥當勞', categoryName: '餐飲', priority: 20 },
  { keyword: 'McDonald', categoryName: '餐飲', priority: 20 },
  { keyword: 'KFC', categoryName: '餐飲', priority: 20 },
  { keyword: '肯德基', categoryName: '餐飲', priority: 20 },
  { keyword: 'Foodpanda', categoryName: '餐飲', priority: 15 },
  { keyword: 'Keeta', categoryName: '餐飲', priority: 15 },
  { keyword: 'Deliveroo', categoryName: '餐飲', priority: 15 },
  { keyword: 'Starbucks', categoryName: '餐飲', priority: 20 },
  { keyword: '星巴克', categoryName: '餐飲', priority: 20 },
  { keyword: 'Pacific Coffee', categoryName: '餐飲', priority: 20 },
  { keyword: '薩莉亞', categoryName: '餐飲', priority: 20 },
  { keyword: 'Saizeriya', categoryName: '餐飲', priority: 20 },
  { keyword: '元氣壽司', categoryName: '餐飲', priority: 20 },
  { keyword: '壽司郎', categoryName: '餐飲', priority: 20 },
  { keyword: 'Sushiro', categoryName: '餐飲', priority: 20 },
  { keyword: '爭鮮', categoryName: '餐飲', priority: 20 },
  { keyword: '太興', categoryName: '餐飲', priority: 20 },
  { keyword: '翠華', categoryName: '餐飲', priority: 20 },
  { keyword: '吉野家', categoryName: '餐飲', priority: 20 },
  { keyword: '敏華冰廳', categoryName: '餐飲', priority: 20 },
  { keyword: '紅茶冰室', categoryName: '餐飲', priority: 20 },
  { keyword: 'OpenRice', categoryName: '餐飲', priority: 25 },

  // 零食手搖
  { keyword: '天仁茗茶', categoryName: '零食', priority: 15 },
  { keyword: '喜茶', categoryName: '零食', priority: 15 },
  { keyword: '霸王茶姬', categoryName: '零食', priority: 15 },
  { keyword: '759阿信屋', categoryName: '零食', priority: 15 },
  { keyword: '優品360', categoryName: '零食', priority: 15 },

  // 交通
  { keyword: '港鐵', categoryName: '交通', priority: 15 },
  { keyword: 'MTR', categoryName: '交通', priority: 15 },
  { keyword: '九巴', categoryName: '交通', priority: 15 },
  { keyword: 'KMB', categoryName: '交通', priority: 15 },
  { keyword: '城巴', categoryName: '交通', priority: 15 },
  { keyword: 'Citybus', categoryName: '交通', priority: 15 },
  { keyword: 'Uber', categoryName: '交通', priority: 20 },
  { keyword: '的士', categoryName: '交通', priority: 20 },
  { keyword: '易通行', categoryName: '交通', priority: 15 },
  { keyword: 'HKeToll', categoryName: '交通', priority: 15 },
  { keyword: 'Shell', categoryName: '交通', priority: 25 },
  { keyword: '中石化', categoryName: '交通', priority: 25 },

  // 日用超市 & 日用品
  { keyword: '百佳', categoryName: '日用超市', priority: 15 },
  { keyword: 'PARKnSHOP', categoryName: '日用超市', priority: 15 },
  { keyword: '惠康', categoryName: '日用超市', priority: 15 },
  { keyword: 'Wellcome', categoryName: '日用超市', priority: 15 },
  { keyword: 'DONKI', categoryName: '日用超市', priority: 15 },
  { keyword: 'DON DON DONKI', categoryName: '日用超市', priority: 10 },
  { keyword: 'HKTVmall', categoryName: '日用超市', priority: 15 },
  { keyword: '7-Eleven', categoryName: '日用超市', priority: 15 },
  { keyword: '7-11', categoryName: '日用超市', priority: 15 },
  { keyword: 'OK便利店', categoryName: '日用超市', priority: 15 },
  { keyword: 'Circle K', categoryName: '日用超市', priority: 15 },
  { keyword: '一田', categoryName: '日用超市', priority: 20 },
  { keyword: 'AEON', categoryName: '日用超市', priority: 20 },
  { keyword: '萬寧', categoryName: '日用品', priority: 20 },
  { keyword: 'Mannings', categoryName: '日用品', priority: 20 },
  { keyword: '屈臣氏', categoryName: '日用品', priority: 20 },
  { keyword: 'Watsons', categoryName: '日用品', priority: 20 },
  { keyword: '日本城', categoryName: '日用品', priority: 20 },

  // 娛樂訂閱
  { keyword: 'Netflix', categoryName: '娛樂訂閱', priority: 10 },
  { keyword: 'Spotify', categoryName: '娛樂訂閱', priority: 10 },
  { keyword: 'YouTube', categoryName: '娛樂訂閱', priority: 15 },
  { keyword: 'Disney+', categoryName: '娛樂訂閱', priority: 15 },
  { keyword: 'iCloud', categoryName: '娛樂訂閱', priority: 15 },
  { keyword: 'Apple.com/bill', categoryName: '娛樂訂閱', priority: 15 },
  { keyword: 'PlayStation', categoryName: '娛樂訂閱', priority: 20 },
  { keyword: 'Steam', categoryName: '娛樂訂閱', priority: 20 },
  { keyword: 'MCL', categoryName: '娛樂訂閱', priority: 20 },
  { keyword: '英皇戲院', categoryName: '娛樂訂閱', priority: 20 },

  // 購物服飾
  { keyword: 'UNIQLO', categoryName: '購物服飾', priority: 20 },
  { keyword: '無印良品', categoryName: '購物服飾', priority: 20 },
  { keyword: 'MUJI', categoryName: '購物服飾', priority: 20 },
  { keyword: 'ZARA', categoryName: '購物服飾', priority: 20 },
  { keyword: 'Decathlon', categoryName: '購物服飾', priority: 20 },
  { keyword: '豐澤', categoryName: '購物服飾', priority: 20 },
  { keyword: 'IKEA', categoryName: '購物服飾', priority: 20 },
  { keyword: '淘寶', categoryName: '購物服飾', priority: 20 },

  // 生活繳費
  { keyword: '中電', categoryName: '生活繳費', priority: 10 },
  { keyword: 'CLP', categoryName: '生活繳費', priority: 10 },
  { keyword: '煤氣', categoryName: '生活繳費', priority: 10 },
  { keyword: 'Towngas', categoryName: '生活繳費', priority: 10 },
  { keyword: '港燈', categoryName: '生活繳費', priority: 10 },
  { keyword: 'CMHK', categoryName: '生活繳費', priority: 15 },
  { keyword: '中國移動', categoryName: '生活繳費', priority: 15 },
  { keyword: 'CSL', categoryName: '生活繳費', priority: 15 },
  { keyword: 'SmarTone', categoryName: '生活繳費', priority: 15 },
  { keyword: 'HKBN', categoryName: '生活繳費', priority: 15 },

  // 醫療保健
  { keyword: '卓健醫療', categoryName: '醫療保健', priority: 15 },
  { keyword: '盈健醫療', categoryName: '醫療保健', priority: 15 },
  { keyword: '醫院', categoryName: '醫療保健', priority: 25 },
  { keyword: '診所', categoryName: '醫療保健', priority: 25 },
];

export interface SeedResult {
  monthKey: string;
  accountsByName: Record<string, string>;
  insertedAccounts: number;
  insertedEnvelopes: number;
  insertedMerchantRules: number;
  insertedRecurringRules: number;
}

/**
 * 冪等寫入用戶個人帳戶、每月 7 號週期信封預算、固定訂閱與 90+ 香港商戶規則。
 */
export async function seedDatabase(
  db: DbClient,
  options?: { monthKey?: string; now?: Date },
): Promise<SeedResult> {
  const cycle = getHkBillingCycle(DEFAULT_PAYDAY_OF_MONTH, options?.now ?? new Date());
  const monthKey = options?.monthKey ?? cycle.cycleKey;

  return db.transaction(async (tx) => {
    const accountsByName: Record<string, string> = {};
    let insertedAccounts = 0;

    for (const acc of DEFAULT_ACCOUNTS) {
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM accounts WHERE name = $1 AND kind = $2 LIMIT 1`,
        [acc.name, acc.kind],
      );
      if (existing.rows[0]) {
        accountsByName[acc.name] = existing.rows[0].id;
      } else {
        const created = await tx.query<{ id: string }>(
          `INSERT INTO accounts (name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
           RETURNING id`,
          [
            acc.name,
            acc.kind,
            acc.subType,
            acc.currency ?? 'HKD',
            acc.icon ?? '',
            acc.sortOrder ?? 0,
            acc.initialBalanceCents,
          ],
        );
        const id = created.rows[0]?.id;
        if (!id) {
          throw new Error(`建立預設帳戶失敗: ${acc.name}`);
        }
        accountsByName[acc.name] = id;
        insertedAccounts += 1;
      }
    }

    // 預設預算設定 (id = 1, 每月 7 號出糧)
    await tx.query(
      `INSERT INTO budget_settings (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents)
       VALUES (1, $1, 500000, 300000)
       ON CONFLICT (id) DO NOTHING`,
      [DEFAULT_PAYDAY_OF_MONTH],
    );

    // 預設信封預算
    let insertedEnvelopes = 0;
    for (const env of DEFAULT_ENVELOPES) {
      const expenseAccountId = accountsByName[env.categoryName];
      if (!expenseAccountId) continue;
      const res = await tx.query<{ id: string }>(
        `INSERT INTO envelopes (expense_account_id, month_key, icon, allocated_cents, is_essential)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (expense_account_id, month_key) DO NOTHING
         RETURNING id`,
        [expenseAccountId, monthKey, env.icon, env.allocatedCents, env.isEssential],
      );
      if (res.rows[0]) {
        insertedEnvelopes += 1;
      }
    }

    // 預設香港高頻商戶規則
    let insertedMerchantRules = 0;
    for (const rule of HK_MERCHANT_RULES) {
      const expenseAccountId = accountsByName[rule.categoryName];
      if (!expenseAccountId) continue;
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM merchant_rules WHERE LOWER(keyword) = LOWER($1) LIMIT 1`,
        [rule.keyword],
      );
      if (!existing.rows[0]) {
        await tx.query(
          `INSERT INTO merchant_rules (keyword, expense_account_id, priority, is_active)
           VALUES ($1, $2, $3, TRUE)`,
          [rule.keyword, expenseAccountId, rule.priority],
        );
        insertedMerchantRules += 1;
      }
    }

    // 預設固定訂閱規則
    let insertedRecurringRules = 0;
    for (const rec of DEFAULT_RECURRING_RULES) {
      const expenseAccountId = accountsByName[rec.categoryName] ?? null;
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM recurring_rules WHERE title = $1 LIMIT 1`,
        [rec.title],
      );
      if (!existing.rows[0]) {
        await tx.query(
          `INSERT INTO recurring_rules
             (title, merchant_pattern, amount_cents, last_amount_cents, day_of_month, expense_account_id, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
          [
            rec.title,
            rec.merchantPattern,
            rec.amountCents,
            rec.lastAmountCents,
            rec.dayOfMonth,
            expenseAccountId,
          ],
        );
        insertedRecurringRules += 1;
      }
    }

    // 預設常用快捷記帳範本（僅於 quick_templates 為空時植入，避免覆蓋用戶自訂範本）
    const existingTplCount = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM quick_templates`,
    );
    if (Number(existingTplCount.rows[0]?.cnt ?? 0) === 0) {
      const defaultTemplates: Array<{
        title: string;
        icon: string;
        txKind: 'expense' | 'transfer';
        merchantName: string;
        amountCents: number | null;
        accountName: string;
        counterAccountName?: string;
        categoryName?: string;
        sortOrder: number;
      }> = [
        {
          title: '搭車',
          icon: '🚇',
          txKind: 'expense',
          merchantName: '港鐵 / 巴士',
          amountCents: null,
          accountName: 'ckc_octopus',
          categoryName: '交通',
          sortOrder: 10,
        },
        {
          title: '午餐',
          icon: '🍜',
          txKind: 'expense',
          merchantName: '午餐',
          amountCents: null,
          accountName: 'ckc_Payme',
          categoryName: '餐飲',
          sortOrder: 20,
        },
        {
          title: '買野飲',
          icon: '🧋',
          txKind: 'expense',
          merchantName: '飲品 / 咖啡',
          amountCents: null,
          accountName: 'ckc_Payme',
          categoryName: '零食',
          sortOrder: 30,
        },
        {
          title: '還卡數',
          icon: '💳',
          txKind: 'transfer',
          merchantName: '還 Mox 卡數',
          amountCents: null,
          accountName: 'ckc_中國銀行',
          counterAccountName: 'Mox 信用卡',
          sortOrder: 40,
        },
      ];

      for (const tpl of defaultTemplates) {
        const accId = accountsByName[tpl.accountName] ?? null;
        const counterId = tpl.counterAccountName
          ? (accountsByName[tpl.counterAccountName] ?? null)
          : null;
        const catId = tpl.categoryName ? (accountsByName[tpl.categoryName] ?? null) : null;
        await tx.query(
          `INSERT INTO quick_templates
             (title, icon, tx_kind, merchant_name, amount_cents, account_id, counter_account_id, expense_account_id, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            tpl.title,
            tpl.icon,
            tpl.txKind,
            tpl.merchantName,
            tpl.amountCents,
            accId,
            counterId,
            catId,
            tpl.sortOrder,
          ],
        );
      }
    }

    return {
      monthKey,
      accountsByName,
      insertedAccounts,
      insertedEnvelopes,
      insertedMerchantRules,
      insertedRecurringRules,
    };
  });
}

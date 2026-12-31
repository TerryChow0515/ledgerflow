import { z } from 'zod';
import { parseHkdStringToCents, toSafeCents } from './cents.js';
import { MAX_TAGS_PER_ENTRY, normalizeTag, normalizeTags, TAG_MAX_LENGTH } from './tags.js';

const positiveIntCentsSchema = z.number().int().positive('金額必須大於 HK$0.00');

function isValidCalendarDate(dateStr: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCFullYear(year);
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '目標日期格式須為 YYYY-MM-DD')
  .refine(isValidCalendarDate, '目標日期不是有效的日曆日期');

/**
 * 允許 Webhook 傳入整數 amountCents 或任意格式金額字串（如 "HK$45.50"、"$64"、"1,200.5"），
 * 並以純字串整數轉換確保零浮點數誤差。
 */
export const webhookTransactionSchema = z
  .object({
    merchantName: z.string().trim().min(1, '商戶名稱不可為空').max(120, '商戶名稱最多 120 字元'),
    amountCents: positiveIntCentsSchema.optional(),
    amount: z.union([z.string().max(64), z.number()]).optional(),
    accountId: z.string().uuid().optional(),
    accountName: z.string().trim().max(60).optional(),
    externalRef: z.string().trim().min(1).max(120).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    isRecurring: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.amountCents === undefined && data.amount === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '必須提供 amountCents（整數分）或 amount（港幣金額字串）',
        path: ['amountCents'],
      });
    }
    if (data.amountCents === undefined && data.amount !== undefined) {
      try {
        const cents = parseHkdStringToCents(data.amount);
        if (cents <= 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '金額必須大於 0',
            path: ['amount'],
          });
        }
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err instanceof Error ? err.message : '無效金額格式',
          path: ['amount'],
        });
      }
    }
  });

/**
 * POST /api/transactions/ingest-text（接收 Gmail Apps Script 或 iPhone SMS 銀行通知純文字）
 */
export const ingestTextSchema = z.object({
  text: z.string().trim().min(2, '通知文字內容不可為空').max(10000, '通知文字內容過長'),
  subject: z.string().trim().max(200).optional(),
  source: z.enum(['email_worker', 'ios_shortcut', 'manual']).optional().default('email_worker'),
  accountId: z.string().uuid().optional(),
  accountName: z.string().trim().max(60).optional(),
  externalRef: z.string().trim().min(1).max(120).optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
});

export const splitLineSchema = z.object({
  expenseAccountId: z.string().uuid(),
  amountCents: positiveIntCentsSchema,
  note: z.string().trim().max(120).nullable().optional(),
});

const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, '幣種須為 3 位大寫英文字母 (如 HKD, JPY)');

const receiptKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9/_\-.]+$/, '無效的收據路徑格式');

export const tagStringSchema = z
  .string()
  .transform((val) => normalizeTag(val))
  .pipe(
    z
      .string()
      .min(1, '標籤不可為空')
      .max(TAG_MAX_LENGTH, `單個標籤最多 ${TAG_MAX_LENGTH} 字元`),
  );

export const tagsArraySchema = z
  .array(tagStringSchema)
  .max(MAX_TAGS_PER_ENTRY, `每筆交易最多支援 ${MAX_TAGS_PER_ENTRY} 個標籤`)
  .transform((tags) => normalizeTags(tags));

export const clientDedupeKeySchema = z
  .string()
  .trim()
  .min(8, '無效的離線去重識別碼')
  .max(120, '無效的離線去重識別碼')
  .regex(/^[a-zA-Z0-9:_-]+$/, '無效的離線去重識別碼');

export const aaReceivableInlineInputSchema = z.object({
  counterpartyName: z.string().trim().min(1, '請輸入對象名稱').max(60, '對象名稱最多 60 字元'),
  amountCents: positiveIntCentsSchema,
  note: z.string().trim().max(200, '備註最多 200 字元').nullable().optional(),
});

export const manualTransactionSchema = z
  .object({
    txKind: z.enum(['expense', 'income', 'transfer', 'refund']),
    merchantName: z.string().trim().min(1, '商戶或備註不可為空').max(120, '商戶或備註最多 120 字元'),
    amountCents: positiveIntCentsSchema,
    originalCurrency: currencyCodeSchema.optional().default('HKD'),
    originalAmountCents: positiveIntCentsSchema.nullable().optional(),
    fxRate: z.number().positive('匯率必須大於 0').max(100000).optional(),
    receiptKey: receiptKeySchema.nullable().optional(),
    accountId: z.string().uuid('請選擇帳戶'),
    counterAccountId: z.string().uuid().optional(),
    expenseAccountId: z.string().uuid().optional(),
    revenueAccountId: z.string().uuid().optional(),
    note: z.string().trim().max(240).nullable().optional(),
    isRecurring: z.boolean().optional().default(false),
    excludeFromBudget: z.boolean().optional().default(false),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    clientDedupeKey: clientDedupeKeySchema.optional(),
    tags: tagsArraySchema.optional(),
    aaReceivables: z
      .array(aaReceivableInlineInputSchema)
      .max(20, '單筆交易最多建立 20 筆 AA 待收款')
      .optional(),
    splits: z
      .array(splitLineSchema)
      .min(2, '拆帳至少需要 2 個分類項目')
      .max(20, '單筆拆帳最多支援 20 個項目')
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.txKind === 'transfer') {
      if (!data.counterAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '轉帳或還卡數必須指定轉入帳戶 (counterAccountId)',
          path: ['counterAccountId'],
        });
      } else if (data.counterAccountId === data.accountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '轉出與轉入帳戶不可相同',
          path: ['counterAccountId'],
        });
      }
    }
    if (data.txKind === 'refund' && !data.expenseAccountId && !data.splits) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AA 夾錢或退款抵銷必須關聯支出分類 (expenseAccountId)',
        path: ['expenseAccountId'],
      });
    }
    if (data.splits !== undefined) {
      if (data.txKind !== 'expense' && data.txKind !== 'refund') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '只有支出或 AA 退款支援拆帳',
          path: ['splits'],
        });
      }
      const splitSum = data.splits.reduce((sum, line) => sum + line.amountCents, 0);
      if (splitSum !== data.amountCents) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '拆帳金額總和必須等於交易總金額',
          path: ['splits'],
        });
      }
    }
    if (data.aaReceivables !== undefined && data.aaReceivables.length > 0) {
      if (data.txKind !== 'expense') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '只有支出交易可同時建立 AA 待收款清單',
          path: ['aaReceivables'],
        });
      }
      const aaSum = data.aaReceivables.reduce((sum, item) => sum + item.amountCents, 0);
      if (aaSum > data.amountCents) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'AA 待收款總金額不可超過交易總金額',
          path: ['aaReceivables'],
        });
      }
    }
  });

export const updateTransactionSchema = z
  .object({
    txKind: z.enum(['expense', 'income', 'transfer', 'refund']).optional(),
    merchantName: z.string().trim().min(1).max(120).optional(),
    amountCents: positiveIntCentsSchema.optional(),
    originalCurrency: currencyCodeSchema.optional(),
    originalAmountCents: positiveIntCentsSchema.nullable().optional(),
    fxRate: z.number().positive('匯率必須大於 0').max(100000).optional(),
    receiptKey: receiptKeySchema.nullable().optional(),
    accountId: z.string().uuid().optional(),
    counterAccountId: z.string().uuid().optional(),
    expenseAccountId: z.string().uuid().optional(),
    revenueAccountId: z.string().uuid().optional(),
    note: z.string().trim().max(240).nullable().optional(),
    isRecurring: z.boolean().optional(),
    excludeFromBudget: z.boolean().optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    tags: tagsArraySchema.optional(),
    splits: z
      .array(splitLineSchema)
      .min(2, '拆帳至少需要 2 個分類項目')
      .max(20, '單筆拆帳最多支援 20 個項目')
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.splits !== undefined) {
      if (data.txKind !== undefined && data.txKind !== 'expense' && data.txKind !== 'refund') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '只有支出或 AA 退款支援拆帳',
          path: ['splits'],
        });
      }
      if (data.amountCents !== undefined) {
        const splitSum = data.splits.reduce((sum, line) => sum + line.amountCents, 0);
        if (splitSum !== data.amountCents) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '拆帳金額總和必須等於交易總金額',
            path: ['splits'],
          });
        }
      }
    }
  });

const uniqueEntryIdsSchema = z
  .array(z.string().uuid())
  .min(1, '請至少選擇 1 筆交易')
  .max(200, '單次批量操作最多支援 200 筆交易')
  .refine((ids) => new Set(ids).size === ids.length, '不可包含重複的交易 ID');

export const batchTransactionsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('delete'),
    entryIds: uniqueEntryIdsSchema,
  }),
  z.object({
    action: z.literal('update'),
    entryIds: uniqueEntryIdsSchema,
    updates: z
      .object({
        accountId: z.string().uuid().optional(),
        expenseAccountId: z.string().uuid().optional(),
        excludeFromBudget: z.boolean().optional(),
        isRecurring: z.boolean().optional(),
      })
      .refine(
        (u) =>
          u.accountId !== undefined ||
          u.expenseAccountId !== undefined ||
          u.excludeFromBudget !== undefined ||
          u.isRecurring !== undefined,
        { message: '批量更新至少須指定一個修改欄位' },
      ),
  }),
]);

const monthlyDaySchema = z
  .number()
  .int('每月日期須為整數')
  .min(1, '每月日期須介乎 1 至 31')
  .max(31, '每月日期須介乎 1 至 31');

export const createAccountSchema = z
  .object({
    name: z.string().trim().min(1, '帳戶名稱不可為空').max(40, '帳戶名稱最多 40 字元'),
    kind: z.enum(['asset', 'liability']),
    subType: z
      .enum([
        'bank',
        'ewallet',
        'octopus',
        'cash',
        'time_deposit',
        'investment',
        'mpf',
        'credit_card',
        'general',
      ])
      .default('general'),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, '幣種須為 3 位大寫代碼 (如 HKD)')
      .default('HKD'),
    icon: z.string().trim().min(1).max(16).optional(),
    institutionKey: z.string().trim().min(1).max(60).nullable().optional(),
    initialBalanceCents: z.number().int('初始餘額必須為整數分').optional().default(0),
    statementDay: monthlyDaySchema.nullable().optional(),
    paymentDueDay: monthlyDaySchema.nullable().optional(),
    creditLimitCents: z
      .number()
      .int('信用額度必須為整數分')
      .min(0, '信用額度不可為負數')
      .nullable()
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === 'liability' && data.initialBalanceCents < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '信用卡／負債帳戶的初始未還欠款不可為負數',
        path: ['initialBalanceCents'],
      });
    }
  });

export const updateAccountSchema = z.object({
  name: z.string().trim().min(1, '帳戶名稱不可為空').max(40, '帳戶名稱最多 40 字元').optional(),
  subType: z
    .enum([
      'bank',
      'ewallet',
      'octopus',
      'cash',
      'time_deposit',
      'investment',
      'mpf',
      'credit_card',
      'general',
    ])
    .optional(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, '幣種須為 3 位大寫代碼 (如 HKD)')
    .optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  institutionKey: z.string().trim().min(1).max(60).nullable().optional(),
  isActive: z.boolean().optional(),
  statementDay: monthlyDaySchema.nullable().optional(),
  paymentDueDay: monthlyDaySchema.nullable().optional(),
  creditLimitCents: z
    .number()
    .int('信用額度必須為整數分')
    .min(0, '信用額度不可為負數')
    .nullable()
    .optional(),
});

export const reorderAccountsSchema = z.object({
  accountIds: z
    .array(z.string().uuid())
    .min(1, '請提供至少一個帳戶 ID')
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, '不可包含重複的帳戶 ID'),
});

export const confirmTransactionSchema = z
  .object({
    action: z.enum(['categorize', 'transfer']).default('categorize'),
    expenseAccountId: z.string().uuid().optional(),
    destinationAccountId: z.string().uuid().optional(),
    rememberRule: z.boolean().optional().default(false),
    ruleKeyword: z.string().trim().min(1).max(80).optional(),
    merchantName: z.string().trim().min(1).max(120).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'categorize' && !data.expenseAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '確認分類時必須指定支出分類 (expenseAccountId)',
        path: ['expenseAccountId'],
      });
    }
    if (data.action === 'transfer' && !data.destinationAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '轉為內部轉帳時必須指定目標帳戶 (destinationAccountId)',
        path: ['destinationAccountId'],
      });
    }
  });

export const reconcileAccountSchema = z
  .object({
    actualBalanceCents: z.number().int('結餘必須為整數分'),
    note: z.string().trim().max(120).optional(),
    mode: z.enum(['adjustment', 'expense']).optional().default('adjustment'),
    expenseAccountId: z.string().uuid().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'expense' && !data.expenseAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '將校準差額計入支出分類時必須選擇分類 (expenseAccountId)',
        path: ['expenseAccountId'],
      });
    }
  });

export const updateSettingsSchema = z.object({
  budgetSettings: z
    .object({
      paydayOfMonth: z.number().int().min(1).max(31),
      monthlySavingsGoalCents: z.number().int().min(0),
      reservedFundCents: z.number().int().min(0),
    })
    .optional(),
  envelopes: z
    .array(
      z.object({
        expenseAccountId: z.string().uuid(),
        monthKey: z.string().regex(/^\d{4}-\d{2}$/),
        icon: z.string().trim().min(1).max(16).optional(),
        allocatedCents: z.number().int().min(0),
        isEssential: z.boolean().optional(),
      }),
    )
    .optional(),
  createExpenseCategory: z
    .object({
      name: z.string().trim().min(1, '分類名稱不可為空').max(30),
      icon: z.string().trim().min(1).max(16).optional().default('📌'),
      allocatedCents: z.number().int().min(0).optional().default(0),
      isEssential: z.boolean().optional().default(false),
    })
    .optional(),
  updateExpenseCategory: z
    .object({
      accountId: z.string().uuid(),
      name: z.string().trim().min(1, '分類名稱不可為空').max(30).optional(),
      icon: z.string().trim().min(1).max(16).optional(),
      allocatedCents: z.number().int().min(0).optional(),
      isEssential: z.boolean().optional(),
      isActive: z.boolean().optional(),
      monthKey: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    })
    .optional(),
  reorderExpenseCategories: z
    .array(z.string().uuid())
    .min(1)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, '不可包含重複的分類 ID')
    .optional(),
  toggleAccountActive: z
    .object({
      accountId: z.string().uuid(),
      isActive: z.boolean(),
    })
    .optional(),
  upsertMerchantRule: z
    .object({
      id: z.string().uuid().optional(),
      keyword: z.string().trim().min(1).max(80),
      expenseAccountId: z.string().uuid(),
      priority: z.number().int().min(1).max(1000).optional(),
      isActive: z.boolean().optional(),
    })
    .optional(),
  deleteMerchantRuleId: z.string().uuid().optional(),
  upsertRecurringRule: z
    .object({
      id: z.string().uuid().optional(),
      title: z.string().trim().min(1).max(60),
      merchantPattern: z.string().trim().max(80).nullable().optional(),
      amountCents: positiveIntCentsSchema,
      lastAmountCents: z.number().int().positive().nullable().optional(),
      dayOfMonth: z.number().int().min(1).max(31),
      expenseAccountId: z.string().uuid().nullable().optional(),
      accountId: z.string().uuid().nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .optional(),
  deleteRecurringRuleId: z.string().uuid().optional(),
});

export const createQuickTemplateSchema = z.object({
  title: z.string().trim().min(1, '範本名稱不可為空').max(30),
  icon: z.string().trim().min(1).max(16).optional().default('⚡'),
  txKind: z.enum(['expense', 'income', 'transfer', 'refund']).default('expense'),
  merchantName: z.string().trim().min(1, '預設商戶或說明不可為空').max(60),
  amountCents: positiveIntCentsSchema.nullable().optional().default(null),
  accountId: z.string().uuid().nullable().optional().default(null),
  counterAccountId: z.string().uuid().nullable().optional().default(null),
  expenseAccountId: z.string().uuid().nullable().optional().default(null),
  note: z.string().trim().max(240).nullable().optional().default(null),
  excludeFromBudget: z.boolean().optional().default(false),
  sortOrder: z.number().int().min(0).max(10000).optional().default(0),
});

export const updateQuickTemplateSchema = createQuickTemplateSchema.partial();

export const csvColumnMappingSchema = z.object({
  dateCol: z.number().int().min(0).max(64),
  descCol: z.number().int().min(0).max(64).nullable(),
  amountCol: z.number().int().min(0).max(64).nullable(),
  debitCol: z.number().int().min(0).max(64).nullable(),
  creditCol: z.number().int().min(0).max(64).nullable(),
  balanceCol: z.number().int().min(0).max(64).nullable(),
});

export const csvImportPreviewSchema = z.object({
  csvText: z.string().min(5, 'CSV 內容不可為空').max(2_000_000, '單次匯入檔案上限為 2 MB'),
  accountId: z.string().uuid('請選擇匯入目標帳戶'),
  columnMapping: csvColumnMappingSchema.optional(),
});

export const csvImportCommitRowSchema = z
  .object({
    occurredAt: z.string().datetime({ offset: true }),
    merchantName: z.string().trim().min(1).max(120),
    txKind: z.enum(['expense', 'income', 'refund', 'transfer']),
    amountCents: positiveIntCentsSchema,
    expenseAccountId: z.string().uuid().nullable().optional(),
    counterAccountId: z.string().uuid().nullable().optional(),
    revenueAccountId: z.string().uuid().nullable().optional(),
    transferDirection: z.enum(['out', 'in']).optional(),
    receiptKey: receiptKeySchema.nullable().optional(),
    excludeFromBudget: z.boolean().optional().default(false),
    note: z.string().trim().max(240).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.txKind === 'transfer' && !data.counterAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '內部轉帳必須指定目標帳戶 (counterAccountId)',
        path: ['counterAccountId'],
      });
    }
  });

export const csvImportCommitSchema = z.object({
  accountId: z.string().uuid('請選擇匯入目標帳戶'),
  rows: z
    .array(csvImportCommitRowSchema)
    .min(1, '請至少勾選 1 筆交易進行匯入')
    .max(500, '單次最多匯入 500 筆交易'),
});

// --- v1.5 Schemas ---

const ocrReceiptKeySchema = z
  .string()
  .trim()
  .min(1, '請提供收據檔案路徑')
  .max(200)
  .regex(/^receipts\/[a-zA-Z0-9._-]+$/, '無效的收據路徑格式')
  .refine((k) => !k.includes('..'), '無效的收據路徑格式');

export const receiptOcrRequestSchema = z.object({
  receiptKey: ocrReceiptKeySchema,
});

export const aiAssistantRequestSchema = z.object({
  message: z.string().trim().min(1, '請輸入訊息或記帳內容').max(1000, '訊息內容最多 1000 字元'),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(1500),
      }),
    )
    .max(10, '對話歷史最多保留 10 則')
    .optional(),
  includeMerchants: z.boolean().optional(),
  includeNotes: z.boolean().optional(),
  preferOffline: z.boolean().optional(),
});

export const manualBatchTransactionsSchema = z.object({
  entries: z
    .array(manualTransactionSchema)
    .min(1, '請至少提供 1 筆交易')
    .max(10, '單次批量入帳最多支援 10 筆交易'),
});

export const createSinkingFundSchema = z.object({
  name: z.string().trim().min(1, '儲蓄目標名稱不可為空').max(40, '儲蓄目標名稱最多 40 字元'),
  icon: z.string().trim().min(1).max(16).optional().default('🎯'),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, '顏色格式須為 HEX（如 #007AFF）')
    .optional()
    .default('#007AFF'),
  targetAmountCents: positiveIntCentsSchema,
  currentAmountCents: z
    .number()
    .int('初始金額必須為整數分')
    .min(0, '初始金額不可為負數')
    .optional()
    .default(0),
  targetDate: calendarDateSchema.nullable().optional().default(null),
});

export const updateSinkingFundSchema = z.object({
  name: z.string().trim().min(1, '儲蓄目標名稱不可為空').max(40, '儲蓄目標名稱最多 40 字元').optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, '顏色格式須為 HEX（如 #007AFF）').optional(),
  targetAmountCents: positiveIntCentsSchema.optional(),
  targetDate: calendarDateSchema.nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

export const sinkingFundTransactionSchema = z.object({
  type: z.enum(['contribution', 'withdrawal']),
  amountCents: positiveIntCentsSchema,
  note: z.string().trim().max(160, '備註最多 160 字元').nullable().optional(),
});

export const orphanCleanupRequestSchema = z.object({
  retentionHours: z
    .number()
    .min(0, '保留時間不可為負數')
    .max(8760, '保留時間不可超過 8760 小時')
    .optional(),
  dryRun: z.boolean().optional().default(false),
});

// --- v1.6 Schemas ---

export const createAaReceivableSchema = z.object({
  sourceEntryId: z.string().uuid().nullable().optional(),
  counterpartyName: z.string().trim().min(1, '對象名稱不可為空').max(60, '對象名稱最多 60 字元'),
  merchantName: z.string().trim().min(1, '項目說明不可為空').max(120, '項目說明最多 120 字元'),
  totalCents: positiveIntCentsSchema,
  expenseAccountId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(240, '備註最多 240 字元').nullable().optional(),
});

export const updateAaReceivableSchema = z.object({
  counterpartyName: z.string().trim().min(1, '對象名稱不可為空').max(60).optional(),
  merchantName: z.string().trim().min(1, '項目說明不可為空').max(120).optional(),
  totalCents: positiveIntCentsSchema.optional(),
  expenseAccountId: z.string().uuid().nullable().optional(),
  status: z.enum(['open', 'settled']).optional(),
  note: z.string().trim().max(240).nullable().optional(),
});

export const settleAaReceivableSchema = z.object({
  accountId: z.string().uuid('請選擇收款帳戶'),
  amountCents: positiveIntCentsSchema.optional(),
  expenseAccountId: z.string().uuid().optional(),
  excludeFromBudget: z.boolean().optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  note: z.string().trim().max(240).nullable().optional(),
});

function createSafeCentsSchema(options?: { min?: number; positive?: boolean }) {
  return z
    .union([z.number(), z.string(), z.bigint()])
    .transform((val, ctx) => {
      try {
        const cents = toSafeCents(val);
        if (options?.positive && cents <= 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '金額必須大於 0',
          });
          return z.NEVER;
        }
        if (options?.min !== undefined && cents < options.min) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `金額不可小於 ${options.min}`,
          });
          return z.NEVER;
        }
        return cents;
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err instanceof Error ? err.message : '無效的整數金額',
        });
        return z.NEVER;
      }
    });
}

function createNullableSafeCentsSchema(options?: { min?: number; positive?: boolean }) {
  return z
    .union([z.number(), z.string(), z.bigint(), z.null()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined || val === null) {
        return null;
      }
      try {
        const cents = toSafeCents(val);
        if (options?.positive && cents <= 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '金額必須大於 0',
          });
          return z.NEVER;
        }
        if (options?.min !== undefined && cents < options.min) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `金額不可小於 ${options.min}`,
          });
          return z.NEVER;
        }
        return cents;
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err instanceof Error ? err.message : '無效的整數金額',
        });
        return z.NEVER;
      }
    });
}

const safeCentsValueSchema = createSafeCentsSchema();
const positiveSafeCentsValueSchema = createSafeCentsSchema({ positive: true });
const nonNegativeSafeCentsValueSchema = createSafeCentsSchema({ min: 0 });
const nullablePositiveSafeCentsValueSchema = createNullableSafeCentsSchema({ positive: true });

const restoreTimestampSchema = z
  .union([z.string().min(1), z.date()])
  .transform((val, ctx) => {
    const str = val instanceof Date ? val.toISOString() : val.trim();
    if (Number.isNaN(Date.parse(str))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `無效的日期時間格式: ${str}`,
      });
      return z.NEVER;
    }
    return new Date(str).toISOString();
  });

const restoreDateOnlySchema = z
  .union([z.string(), z.date(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === '') {
      return null;
    }
    if (val instanceof Date) {
      if (Number.isNaN(val.getTime())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '無效的日期格式',
        });
        return z.NEVER;
      }
      return val.toISOString().slice(0, 10);
    }
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      if (!isValidCalendarDate(trimmed)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `無效的日曆日期: ${trimmed}`,
        });
        return z.NEVER;
      }
      return trimmed;
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed) && !Number.isNaN(Date.parse(trimmed))) {
      return trimmed.slice(0, 10);
    }
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `無效的日期格式: ${trimmed}`,
    });
    return z.NEVER;
  });

const restoreBudgetSettingsSchema = z
  .object({
    paydayOfMonth: z.coerce.number().int().min(1).max(31).optional(),
    payday_of_month: z.coerce.number().int().min(1).max(31).optional(),
    monthlySavingsGoalCents: nonNegativeSafeCentsValueSchema.optional(),
    monthly_savings_goal_cents: nonNegativeSafeCentsValueSchema.optional(),
    reservedFundCents: nonNegativeSafeCentsValueSchema.optional(),
    reserved_fund_cents: nonNegativeSafeCentsValueSchema.optional(),
    updatedAt: restoreTimestampSchema.optional(),
    updated_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const paydayOfMonth = row.paydayOfMonth ?? row.payday_of_month;
    const monthlySavingsGoalCents = row.monthlySavingsGoalCents ?? row.monthly_savings_goal_cents;
    const reservedFundCents = row.reservedFundCents ?? row.reserved_fund_cents;
    if (paydayOfMonth === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'budgetSettings 缺少 paydayOfMonth',
        path: ['paydayOfMonth'],
      });
      return z.NEVER;
    }
    if (monthlySavingsGoalCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'budgetSettings 缺少 monthlySavingsGoalCents',
        path: ['monthlySavingsGoalCents'],
      });
      return z.NEVER;
    }
    if (reservedFundCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'budgetSettings 缺少 reservedFundCents',
        path: ['reservedFundCents'],
      });
      return z.NEVER;
    }
    return {
      paydayOfMonth,
      monthlySavingsGoalCents,
      reservedFundCents,
      updatedAt: row.updatedAt ?? row.updated_at ?? new Date().toISOString(),
    };
  });

const accountSubTypeEnum = z.enum([
  'bank',
  'ewallet',
  'octopus',
  'cash',
  'time_deposit',
  'investment',
  'mpf',
  'credit_card',
  'adjustment',
  'general',
]);

const restoreMonthlyDaySchema = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === '') {
      return null;
    }
    const num = typeof val === 'number' ? val : Number(val.trim());
    if (!Number.isInteger(num) || num < 1 || num > 31) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '每月日期須為 1 至 31 的整數',
      });
      return z.NEVER;
    }
    return num;
  });

const restoreAccountItemSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['asset', 'liability', 'expense', 'revenue', 'equity']),
    subType: accountSubTypeEnum.optional(),
    sub_type: accountSubTypeEnum.optional(),
    currency: currencyCodeSchema.optional(),
    icon: z.string().max(16).optional(),
    sortOrder: z.coerce.number().int().optional(),
    sort_order: z.coerce.number().int().optional(),
    balanceCents: safeCentsValueSchema.optional(),
    balance_cents: safeCentsValueSchema.optional(),
    isActive: z.boolean().optional(),
    is_active: z.boolean().optional(),
    statementDay: restoreMonthlyDaySchema,
    statement_day: restoreMonthlyDaySchema,
    paymentDueDay: restoreMonthlyDaySchema,
    payment_due_day: restoreMonthlyDaySchema,
    createdAt: restoreTimestampSchema.optional(),
    created_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const balanceCents = row.balanceCents ?? row.balance_cents;
    if (balanceCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '帳戶資料缺少餘額欄位 (balanceCents / balance_cents)',
        path: ['balanceCents'],
      });
      return z.NEVER;
    }
    const rawStatementDay =
      row.statementDay !== undefined && row.statementDay !== null
        ? row.statementDay
        : row.statement_day ?? null;
    const rawPaymentDueDay =
      row.paymentDueDay !== undefined && row.paymentDueDay !== null
        ? row.paymentDueDay
        : row.payment_due_day ?? null;
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      subType: row.subType ?? row.sub_type ?? ('general' as const),
      currency: row.currency ?? 'HKD',
      icon: row.icon ?? '',
      sortOrder: row.sortOrder ?? row.sort_order ?? 0,
      balanceCents,
      isActive: row.isActive ?? row.is_active ?? true,
      statementDay: row.kind === 'liability' ? rawStatementDay : null,
      paymentDueDay: row.kind === 'liability' ? rawPaymentDueDay : null,
      createdAt: row.createdAt ?? row.created_at ?? new Date().toISOString(),
    };
  });

const restoreEnvelopeItemSchema = z
  .object({
    id: z.string().uuid(),
    expenseAccountId: z.string().uuid().optional(),
    expense_account_id: z.string().uuid().optional(),
    monthKey: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    month_key: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    icon: z.string().max(16).optional(),
    allocatedCents: nonNegativeSafeCentsValueSchema.optional(),
    allocated_cents: nonNegativeSafeCentsValueSchema.optional(),
    isEssential: z.boolean().optional(),
    is_essential: z.boolean().optional(),
  })
  .transform((row, ctx) => {
    const expenseAccountId = row.expenseAccountId ?? row.expense_account_id;
    const monthKey = row.monthKey ?? row.month_key;
    const allocatedCents = row.allocatedCents ?? row.allocated_cents;
    if (!expenseAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '信封預算缺少 expenseAccountId',
        path: ['expenseAccountId'],
      });
      return z.NEVER;
    }
    if (!monthKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '信封預算缺少 monthKey',
        path: ['monthKey'],
      });
      return z.NEVER;
    }
    if (allocatedCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '信封預算缺少 allocatedCents',
        path: ['allocatedCents'],
      });
      return z.NEVER;
    }
    return {
      id: row.id,
      expenseAccountId,
      monthKey,
      icon: row.icon ?? '📌',
      allocatedCents,
      isEssential: row.isEssential ?? row.is_essential ?? true,
    };
  });

const restoreMerchantRuleItemSchema = z
  .object({
    id: z.string().uuid(),
    keyword: z.string().trim().min(1).max(120),
    expenseAccountId: z.string().uuid().optional(),
    expense_account_id: z.string().uuid().optional(),
    priority: z.coerce.number().int().optional(),
    isActive: z.boolean().optional(),
    is_active: z.boolean().optional(),
  })
  .transform((row, ctx) => {
    const expenseAccountId = row.expenseAccountId ?? row.expense_account_id;
    if (!expenseAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '商戶規則缺少 expenseAccountId',
        path: ['expenseAccountId'],
      });
      return z.NEVER;
    }
    return {
      id: row.id,
      keyword: row.keyword,
      expenseAccountId,
      priority: row.priority ?? 100,
      isActive: row.isActive ?? row.is_active ?? true,
    };
  });

const restoreRecurringRuleItemSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(120),
    merchantPattern: z.string().max(120).nullable().optional(),
    merchant_pattern: z.string().max(120).nullable().optional(),
    amountCents: positiveSafeCentsValueSchema.optional(),
    amount_cents: positiveSafeCentsValueSchema.optional(),
    lastAmountCents: nullablePositiveSafeCentsValueSchema,
    last_amount_cents: nullablePositiveSafeCentsValueSchema,
    dayOfMonth: z.coerce.number().int().min(1).max(31).optional(),
    day_of_month: z.coerce.number().int().min(1).max(31).optional(),
    expenseAccountId: z.string().uuid().nullable().optional(),
    expense_account_id: z.string().uuid().nullable().optional(),
    accountId: z.string().uuid().nullable().optional(),
    account_id: z.string().uuid().nullable().optional(),
    lastGeneratedCycle: z.string().max(20).nullable().optional(),
    last_generated_cycle: z.string().max(20).nullable().optional(),
    isActive: z.boolean().optional(),
    is_active: z.boolean().optional(),
  })
  .transform((row, ctx) => {
    const amountCents = row.amountCents ?? row.amount_cents;
    const dayOfMonth = row.dayOfMonth ?? row.day_of_month;
    if (amountCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '固定開支規則缺少 amountCents',
        path: ['amountCents'],
      });
      return z.NEVER;
    }
    if (dayOfMonth === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '固定開支規則缺少 dayOfMonth',
        path: ['dayOfMonth'],
      });
      return z.NEVER;
    }
    const rawLastCycle =
      row.lastGeneratedCycle !== undefined
        ? row.lastGeneratedCycle
        : row.last_generated_cycle !== undefined
          ? row.last_generated_cycle
          : null;
    return {
      id: row.id,
      title: row.title,
      merchantPattern:
        row.merchantPattern !== undefined
          ? row.merchantPattern
          : row.merchant_pattern !== undefined
            ? row.merchant_pattern
            : null,
      amountCents,
      lastAmountCents:
        row.lastAmountCents !== null && row.lastAmountCents !== undefined
          ? row.lastAmountCents
          : row.last_amount_cents ?? null,
      dayOfMonth,
      expenseAccountId:
        row.expenseAccountId !== undefined
          ? row.expenseAccountId
          : row.expense_account_id !== undefined
            ? row.expense_account_id
            : null,
      accountId:
        row.accountId !== undefined
          ? row.accountId
          : row.account_id !== undefined
            ? row.account_id
            : null,
      lastGeneratedCycle: rawLastCycle && rawLastCycle.trim() !== '' ? rawLastCycle.trim() : null,
      isActive: row.isActive ?? row.is_active ?? true,
    };
  });

const restoreQuickTemplateItemSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(60),
    icon: z.string().max(16).optional(),
    txKind: z.enum(['expense', 'income', 'transfer', 'refund']).optional(),
    tx_kind: z.enum(['expense', 'income', 'transfer', 'refund']).optional(),
    merchantName: z.string().trim().min(1).max(120).optional(),
    merchant_name: z.string().trim().min(1).max(120).optional(),
    amountCents: nullablePositiveSafeCentsValueSchema,
    amount_cents: nullablePositiveSafeCentsValueSchema,
    accountId: z.string().uuid().nullable().optional(),
    account_id: z.string().uuid().nullable().optional(),
    counterAccountId: z.string().uuid().nullable().optional(),
    counter_account_id: z.string().uuid().nullable().optional(),
    expenseAccountId: z.string().uuid().nullable().optional(),
    expense_account_id: z.string().uuid().nullable().optional(),
    note: z.string().max(240).nullable().optional(),
    excludeFromBudget: z.boolean().optional(),
    exclude_from_budget: z.boolean().optional(),
    sortOrder: z.coerce.number().int().optional(),
    sort_order: z.coerce.number().int().optional(),
    createdAt: restoreTimestampSchema.optional(),
    created_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const txKind = row.txKind ?? row.tx_kind;
    const merchantName = row.merchantName ?? row.merchant_name;
    if (!txKind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '快捷範本缺少 txKind',
        path: ['txKind'],
      });
      return z.NEVER;
    }
    if (!merchantName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '快捷範本缺少 merchantName',
        path: ['merchantName'],
      });
      return z.NEVER;
    }
    return {
      id: row.id,
      title: row.title,
      icon: row.icon ?? '⚡',
      txKind,
      merchantName,
      amountCents:
        row.amountCents !== null && row.amountCents !== undefined
          ? row.amountCents
          : row.amount_cents ?? null,
      accountId:
        row.accountId !== undefined
          ? row.accountId
          : row.account_id !== undefined
            ? row.account_id
            : null,
      counterAccountId:
        row.counterAccountId !== undefined
          ? row.counterAccountId
          : row.counter_account_id !== undefined
            ? row.counter_account_id
            : null,
      expenseAccountId:
        row.expenseAccountId !== undefined
          ? row.expenseAccountId
          : row.expense_account_id !== undefined
            ? row.expense_account_id
            : null,
      note: row.note ?? null,
      excludeFromBudget: row.excludeFromBudget ?? row.exclude_from_budget ?? false,
      sortOrder: row.sortOrder ?? row.sort_order ?? 0,
      createdAt: row.createdAt ?? row.created_at ?? new Date().toISOString(),
    };
  });

const restoreSinkingFundItemSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(60),
    icon: z.string().max(16).optional(),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    targetAmountCents: positiveSafeCentsValueSchema.optional(),
    target_amount_cents: positiveSafeCentsValueSchema.optional(),
    currentAmountCents: nonNegativeSafeCentsValueSchema.optional(),
    current_amount_cents: nonNegativeSafeCentsValueSchema.optional(),
    targetDate: restoreDateOnlySchema,
    target_date: restoreDateOnlySchema,
    isActive: z.boolean().optional(),
    is_active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().optional(),
    sort_order: z.coerce.number().int().optional(),
    createdAt: restoreTimestampSchema.optional(),
    created_at: restoreTimestampSchema.optional(),
    updatedAt: restoreTimestampSchema.optional(),
    updated_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const targetAmountCents = row.targetAmountCents ?? row.target_amount_cents;
    const currentAmountCents = row.currentAmountCents ?? row.current_amount_cents ?? 0;
    if (targetAmountCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '儲蓄罐缺少 targetAmountCents',
        path: ['targetAmountCents'],
      });
      return z.NEVER;
    }
    const nowIso = new Date().toISOString();
    return {
      id: row.id,
      name: row.name,
      icon: row.icon ?? '🎯',
      color: row.color ?? '#007AFF',
      targetAmountCents,
      currentAmountCents,
      targetDate: row.targetDate ?? row.target_date ?? null,
      isActive: row.isActive ?? row.is_active ?? true,
      sortOrder: row.sortOrder ?? row.sort_order ?? 0,
      createdAt: row.createdAt ?? row.created_at ?? nowIso,
      updatedAt: row.updatedAt ?? row.updated_at ?? nowIso,
    };
  });

const restoreSinkingFundEventItemSchema = z
  .object({
    id: z.string().uuid(),
    fundId: z.string().uuid().optional(),
    fund_id: z.string().uuid().optional(),
    eventType: z.enum(['contribution', 'withdrawal']).optional(),
    event_type: z.enum(['contribution', 'withdrawal']).optional(),
    amountCents: positiveSafeCentsValueSchema.optional(),
    amount_cents: positiveSafeCentsValueSchema.optional(),
    note: z.string().max(240).nullable().optional(),
    createdAt: restoreTimestampSchema.optional(),
    created_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const fundId = row.fundId ?? row.fund_id;
    const eventType = row.eventType ?? row.event_type;
    const amountCents = row.amountCents ?? row.amount_cents;
    if (!fundId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '儲蓄罐紀錄缺少 fundId',
        path: ['fundId'],
      });
      return z.NEVER;
    }
    if (!eventType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '儲蓄罐紀錄缺少 eventType',
        path: ['eventType'],
      });
      return z.NEVER;
    }
    if (amountCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '儲蓄罐紀錄缺少 amountCents',
        path: ['amountCents'],
      });
      return z.NEVER;
    }
    return {
      id: row.id,
      fundId,
      eventType,
      amountCents,
      note: row.note ?? null,
      createdAt: row.createdAt ?? row.created_at ?? new Date().toISOString(),
    };
  });

const restoreJournalLineItemSchema = z
  .object({
    id: z.string().uuid(),
    entryId: z.string().uuid().optional(),
    entry_id: z.string().uuid().optional(),
    accountId: z.string().uuid().optional(),
    account_id: z.string().uuid().optional(),
    accountName: z.string().optional(),
    accountKind: z.enum(['asset', 'liability', 'expense', 'revenue', 'equity']).optional(),
    side: z.enum(['debit', 'credit']),
    deltaCents: safeCentsValueSchema.optional(),
    delta_cents: safeCentsValueSchema.optional(),
    note: z.string().max(500).nullable().optional(),
  })
  .transform((row, ctx) => {
    const entryId = row.entryId ?? row.entry_id;
    const accountId = row.accountId ?? row.account_id;
    const deltaCents = row.deltaCents ?? row.delta_cents;
    if (!entryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '分錄明細缺少 entryId',
        path: ['entryId'],
      });
      return z.NEVER;
    }
    if (!accountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '分錄明細缺少 accountId',
        path: ['accountId'],
      });
      return z.NEVER;
    }
    if (deltaCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '分錄明細缺少 deltaCents',
        path: ['deltaCents'],
      });
      return z.NEVER;
    }
    return {
      id: row.id,
      entryId,
      accountId,
      accountName: row.accountName,
      accountKind: row.accountKind,
      side: row.side,
      deltaCents,
      note: row.note ?? null,
    };
  });

const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasDangerousOwnKeys(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.getOwnPropertyNames(value).some((k) => DANGEROUS_OBJECT_KEYS.has(k));
}

function guardDangerousObjectKeys<T extends z.ZodTypeAny>(schema: T) {
  return z
    .unknown()
    .superRefine((val, ctx) => {
      if (hasDangerousOwnKeys(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '包含不合法的原型屬性鍵',
        });
      }
    })
    .pipe(schema);
}

const safeLearningIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((k) => !DANGEROUS_OBJECT_KEYS.has(k), '包含不合法的原型屬性鍵');

const safeLearningTextSchema = (maxLen: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLen)
    .refine((k) => !DANGEROUS_OBJECT_KEYS.has(k), '包含不合法的原型屬性鍵');

export const learningFeedbackSourceSchema = z.enum([
  'quick_entry',
  'edit_entry',
  'review_queue',
  'pdf_import',
  'gmail_import',
  'csv_import',
  'ocr_draft',
]);

export const merchantLearningRuleSchema = guardDangerousObjectKeys(
  z.object({
    id: safeLearningIdSchema,
    normalizedPattern: safeLearningTextSchema(120),
    displayPattern: safeLearningTextSchema(120),
    canonicalMerchantName: safeLearningTextSchema(120).nullable().optional().default(null),
    expenseAccountId: safeLearningIdSchema.nullable().optional().default(null),
    expenseAccountName: safeLearningTextSchema(80).nullable().optional().default(null),
    preferredAccountId: safeLearningIdSchema.nullable().optional().default(null),
    preferredTxKind: z.enum(['expense', 'income', 'refund', 'transfer']).nullable().optional().default(null),
    counterAccountId: safeLearningIdSchema.nullable().optional().default(null),
    confidenceScore: z.number().int().min(0).max(100),
    confirmCount: z.number().int().min(0).max(1_000_000),
    correctionCount: z.number().int().min(0).max(1_000_000),
    isActive: z.boolean().default(true),
    lastSource: learningFeedbackSourceSchema.default('review_queue'),
    createdAt: restoreTimestampSchema,
    updatedAt: restoreTimestampSchema,
    lastUsedAt: restoreTimestampSchema,
  }),
);

export const bankTemplateHintSchema = guardDangerousObjectKeys(
  z.object({
    id: safeLearningIdSchema,
    bankHint: safeLearningTextSchema(80),
    accountId: safeLearningIdSchema,
    preferredFpsTargetAccountId: safeLearningIdSchema.nullable().optional().default(null),
    hitCount: z.number().int().min(0).max(1_000_000),
    updatedAt: restoreTimestampSchema,
  }),
);

export const localLearningMemorySchema = guardDangerousObjectKeys(
  z.object({
    version: z.literal(1),
    merchantRules: z.array(merchantLearningRuleSchema).max(500, '學習規則最多 500 條').default([]),
    bankHints: z.array(bankTemplateHintSchema).max(100, '銀行範本提示最多 100 條').default([]),
    totalFeedbackEvents: z.number().int().min(0).max(10_000_000).default(0),
    updatedAt: restoreTimestampSchema,
  }),
);

export const learningFeedbackInputSchema = z.object({
  rawMerchantName: z.string().trim().min(1, '商戶名稱不可為空').max(200),
  correctedMerchantName: z.string().trim().max(120).nullable().optional(),
  txKind: z.enum(['expense', 'income', 'refund', 'transfer']),
  accountId: safeLearningIdSchema.nullable().optional(),
  counterAccountId: safeLearningIdSchema.nullable().optional(),
  expenseAccountId: safeLearningIdSchema.nullable().optional(),
  bankHint: z.string().trim().max(80).nullable().optional(),
  wasCorrected: z.boolean(),
  source: learningFeedbackSourceSchema,
});

const safeCategoryRateKeySchema = z
  .string()
  .min(1)
  .max(80)
  .refine((k) => !DANGEROUS_OBJECT_KEYS.has(k), '包含不合法的原型屬性鍵');

const restoreJournalEntryItemSchema = z
  .object({
    id: z.string().uuid(),
    txKind: z.enum(['expense', 'income', 'transfer', 'refund', 'adjustment']),
    merchantName: z.string().trim().min(1).max(300),
    amountCents: positiveSafeCentsValueSchema,
    originalCurrency: currencyCodeSchema.optional().default('HKD'),
    originalAmountCents: nullablePositiveSafeCentsValueSchema,
    fxRate: z.coerce.number().positive('匯率必須大於 0').max(100000).optional().default(1),
    receiptKey: receiptKeySchema.nullable().optional().default(null),
    note: z.string().max(1000).nullable().optional().default(null),
    source: z.enum(['ios_shortcut', 'csv_import', 'email_worker', 'manual', 'reconcile']),
    status: z.enum(['confirmed', 'pending_review', 'reconciled']),
    isRecurring: z.boolean().optional().default(false),
    excludeFromBudget: z.boolean().optional().default(false),
    isUserLocked: z.boolean().optional().default(false),
    isSplit: z.boolean().optional(),
    dedupeKey: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .transform((v) => (v === '' || v === undefined ? null : v)),
    occurredAt: restoreTimestampSchema,
    createdAt: restoreTimestampSchema,
    tags: tagsArraySchema.optional().default([]),
    lines: z.array(restoreJournalLineItemSchema).min(2, '每筆分錄至少須包含 2 行明細'),
  })
  .superRefine((entry, ctx) => {
    let debitSum = 0;
    let creditSum = 0;
    for (const line of entry.lines) {
      const absAmt = Math.abs(line.deltaCents);
      if (line.side === 'debit') debitSum += absAmt;
      else creditSum += absAmt;
    }
    if (debitSum !== creditSum) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines'],
        message: '每筆分錄的借方與貸方總額必須相等',
      });
    }
  });

const restoreAaReceivableItemSchema = z
  .object({
    id: z.string().uuid(),
    sourceEntryId: z.string().uuid().nullable().optional(),
    source_entry_id: z.string().uuid().nullable().optional(),
    counterpartyName: z.string().trim().min(1).max(60).optional(),
    counterparty_name: z.string().trim().min(1).max(60).optional(),
    merchantName: z.string().trim().min(1).max(120).optional(),
    merchant_name: z.string().trim().min(1).max(120).optional(),
    totalCents: positiveSafeCentsValueSchema.optional(),
    total_cents: positiveSafeCentsValueSchema.optional(),
    settledCents: nonNegativeSafeCentsValueSchema.optional(),
    settled_cents: nonNegativeSafeCentsValueSchema.optional(),
    expenseAccountId: z.string().uuid().nullable().optional(),
    expense_account_id: z.string().uuid().nullable().optional(),
    status: z.enum(['open', 'settled']).optional(),
    note: z.string().max(500).nullable().optional(),
    createdAt: restoreTimestampSchema.optional(),
    created_at: restoreTimestampSchema.optional(),
    updatedAt: restoreTimestampSchema.optional(),
    updated_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const counterpartyName = row.counterpartyName ?? row.counterparty_name;
    const merchantName = row.merchantName ?? row.merchant_name;
    const totalCents = row.totalCents ?? row.total_cents;
    const settledCents = row.settledCents ?? row.settled_cents ?? 0;

    if (!counterpartyName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AA 待收款缺少 counterpartyName',
        path: ['counterpartyName'],
      });
      return z.NEVER;
    }
    if (!merchantName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AA 待收款缺少 merchantName',
        path: ['merchantName'],
      });
      return z.NEVER;
    }
    if (totalCents === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AA 待收款缺少 totalCents',
        path: ['totalCents'],
      });
      return z.NEVER;
    }
    if (settledCents > totalCents) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AA 待收款已收金額不可超過總應收金額',
        path: ['settledCents'],
      });
      return z.NEVER;
    }
    const status = row.status ?? (settledCents >= totalCents ? 'settled' : 'open');
    if (status === 'open' && settledCents === totalCents) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AA 待收款已全額收款時狀態不可為 open',
        path: ['status'],
      });
      return z.NEVER;
    }

    const nowIso = new Date().toISOString();
    return {
      id: row.id,
      sourceEntryId:
        row.sourceEntryId !== undefined
          ? row.sourceEntryId
          : row.source_entry_id !== undefined
            ? row.source_entry_id
            : null,
      counterpartyName,
      merchantName,
      totalCents,
      settledCents,
      expenseAccountId:
        row.expenseAccountId !== undefined
          ? row.expenseAccountId
          : row.expense_account_id !== undefined
            ? row.expense_account_id
            : null,
      status,
      note: row.note ?? null,
      createdAt: row.createdAt ?? row.created_at ?? nowIso,
      updatedAt: row.updatedAt ?? row.updated_at ?? nowIso,
    };
  });

const restoreEntryTagItemSchema = z
  .object({
    entryId: z.string().uuid().optional(),
    entry_id: z.string().uuid().optional(),
    tag: tagStringSchema,
    createdAt: restoreTimestampSchema.optional(),
    created_at: restoreTimestampSchema.optional(),
  })
  .transform((row, ctx) => {
    const entryId = row.entryId ?? row.entry_id;
    if (!entryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '交易標籤缺少 entryId',
        path: ['entryId'],
      });
      return z.NEVER;
    }
    return {
      entryId,
      tag: row.tag,
      createdAt: row.createdAt ?? row.created_at ?? new Date().toISOString(),
    };
  });

export const jsonRestorePayloadSchema = z.object({
  version: z.enum(['1.4', '1.5', '1.6'], {
    errorMap: () => ({ message: '不支援的備份檔案版本，僅支援 v1.4、v1.5 或 v1.6 完整 JSON 備份' }),
  }),
  schemaVersion: z.enum(['1.4', '1.5', '1.6']).optional(),
  scope: z.literal('all', {
    errorMap: () => ({ message: '僅支援完整備份 (scope="all") 還原，不支援單週期匯出檔' }),
  }),
  exportedAt: restoreTimestampSchema,
  budgetSettings: restoreBudgetSettingsSchema.nullable(),
  accounts: z.array(restoreAccountItemSchema).min(1, '備份檔案至少須包含帳戶資料'),
  envelopes: z.array(restoreEnvelopeItemSchema).optional().default([]),
  merchantRules: z.array(restoreMerchantRuleItemSchema).optional().default([]),
  recurringRules: z.array(restoreRecurringRuleItemSchema).optional().default([]),
  quickTemplates: z.array(restoreQuickTemplateItemSchema).optional().default([]),
  sinkingFunds: z.array(restoreSinkingFundItemSchema).optional().default([]),
  sinkingFundEvents: z.array(restoreSinkingFundEventItemSchema).optional().default([]),
  aaReceivables: z.array(restoreAaReceivableItemSchema).optional().default([]),
  entryTags: z.array(restoreEntryTagItemSchema).optional().default([]),
  entryCount: z.number().int().min(0).optional(),
  entries: z.array(restoreJournalEntryItemSchema),
  trashedEntries: z
    .array(
      z.object({
        entry: restoreJournalEntryItemSchema,
        deletedAt: restoreTimestampSchema,
      }),
    )
    .optional(),
  warranties: z
    .record(
      z.string().uuid(),
      z.object({
        months: z.number().int().min(1).max(120),
        expiresAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
    .optional(),
  cardRewardRules: z
    .record(
      z.string().uuid(),
      z.object({
        presetId: z.string().max(40).optional(),
        baseRateBps: z.number().int().min(0).max(5000),
        categoryRatesBps: z
          .record(safeCategoryRateKeySchema, z.number().int().min(0).max(5000))
          .default({}),
        monthlyRewardCapCents: z.number().int().min(0).nullable().optional(),
        note: z.string().max(160).nullable().optional(),
      }),
    )
    .optional(),
  assetMeta: z
    .record(
      z.string().uuid(),
      z.object({
        aprBps: z.number().int().min(0).max(5000).nullable().optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        maturityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        costBasisCents: z.number().int().min(0).nullable().optional(),
        foreignBalanceCents: z.number().int().nullable().optional(),
        fxCostRateToHkd: z.number().positive().max(1000).nullable().optional(),
      }),
    )
    .optional(),
  installmentPlans: z
    .array(
      z.object({
        id: z.string().uuid(),
        title: z.string().trim().min(1).max(100),
        totalAmountCents: z.number().int().positive(),
        totalInstallments: z.number().int().min(2).max(120),
        paidInstallments: z.number().int().min(0).max(120),
        billingDay: z.number().int().min(1).max(31),
        accountId: z.string().uuid(),
        expenseAccountId: z.string().uuid().nullable().optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        lastPostedCycle: z.string().max(16).nullable().optional(),
        isActive: z.boolean().default(true),
        note: z.string().max(240).nullable().optional(),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    )
    .max(200)
    .optional(),
  learningMemory: localLearningMemorySchema.optional(),
  tripBudgets: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().trim().min(1).max(60),
        icon: z.string().max(16).default('✈️'),
        tag: z.string().trim().max(40).default(''),
        currency: z.string().trim().min(3).max(8),
        budgetHkdCents: z.number().int().positive(),
        startDateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        endDateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        createdAt: z.string(),
      }),
    )
    .max(50)
    .optional(),
  balanceAnchors: z
    .record(
      z.string().uuid(),
      z.object({
        accountId: z.string().uuid(),
        anchorAt: restoreTimestampSchema,
        targetBalanceCents: z.number().int(),
        anchorEntryId: z.string().uuid(),
      }),
    )
    .optional(),
});

export const pairDeviceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '請輸入裝置名稱（例如 Terry 的 iPhone）')
    .max(60, '裝置名稱最多 60 字元'),
  platform: z.enum(['ios', 'android', 'web']).optional().default('ios'),
});

export const pushSubscribeSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .url('推播端點 URL 無效')
    .refine((v) => v.startsWith('https://'), '推播端點必須使用 HTTPS'),
  keys: z.object({
    p256dh: z.string().trim().min(16, '無效的 p256dh 公鑰').max(256),
    auth: z.string().trim().min(8, '無效的 auth 驗證金鑰').max(128),
  }),
  userAgent: z.string().trim().max(300).optional(),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().url('推播端點 URL 無效'),
});

export type WebhookTransactionInput = z.input<typeof webhookTransactionSchema>;
export type IngestTextInput = z.input<typeof ingestTextSchema>;
export type ManualTransactionInput = z.input<typeof manualTransactionSchema>;
export type SplitLineInput = z.input<typeof splitLineSchema>;
export type UpdateTransactionInput = z.input<typeof updateTransactionSchema>;
export type BatchTransactionsInput = z.input<typeof batchTransactionsSchema>;
export type ConfirmTransactionInput = z.input<typeof confirmTransactionSchema>;
export type ReconcileAccountInput = z.input<typeof reconcileAccountSchema>;
export type CreateAccountInput = z.input<typeof createAccountSchema>;
export type UpdateAccountInput = z.input<typeof updateAccountSchema>;
export type ReorderAccountsInput = z.input<typeof reorderAccountsSchema>;
export type UpdateSettingsInput = z.input<typeof updateSettingsSchema>;
export type CreateQuickTemplateInput = z.input<typeof createQuickTemplateSchema>;
export type UpdateQuickTemplateInput = z.input<typeof updateQuickTemplateSchema>;
export type CsvImportPreviewInput = z.input<typeof csvImportPreviewSchema>;
export type CsvImportCommitInput = z.input<typeof csvImportCommitSchema>;
export type ReceiptOcrRequestInput = z.input<typeof receiptOcrRequestSchema>;
export type AiAssistantRequestInput = z.input<typeof aiAssistantRequestSchema>;
export type ManualBatchTransactionsInput = z.input<typeof manualBatchTransactionsSchema>;
export type CreateSinkingFundInput = z.input<typeof createSinkingFundSchema>;
export type UpdateSinkingFundInput = z.input<typeof updateSinkingFundSchema>;
export type SinkingFundTransactionInput = z.input<typeof sinkingFundTransactionSchema>;
export type OrphanCleanupRequestInput = z.input<typeof orphanCleanupRequestSchema>;
export type AaReceivableInlineInput = z.input<typeof aaReceivableInlineInputSchema>;
export type CreateAaReceivableInput = z.input<typeof createAaReceivableSchema>;
export type UpdateAaReceivableInput = z.input<typeof updateAaReceivableSchema>;
export type SettleAaReceivableInput = z.input<typeof settleAaReceivableSchema>;
export type JsonRestorePayloadInput = z.input<typeof jsonRestorePayloadSchema>;
export type JsonRestorePayload = z.output<typeof jsonRestorePayloadSchema>;
export type PairDeviceInput = z.input<typeof pairDeviceSchema>;
export type PushSubscribeInput = z.input<typeof pushSubscribeSchema>;
export type PushUnsubscribeInput = z.input<typeof pushUnsubscribeSchema>;

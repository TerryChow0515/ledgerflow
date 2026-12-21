import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
function installGlobals() {
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
      setItem: (k: string, v: string) => void lsMap.set(k, v),
      removeItem: (k: string) => void lsMap.delete(k),
      clear: () => void lsMap.clear(),
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setTimeout: ((...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof clearTimeout,
    location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true,
  });
}
installGlobals();

import type { AccountDto, JournalEntryDto } from '@ledgerflow/shared';
import {
  buildReceiptOcrPrompt,
  buildStatementAiPrompt,
  cleanBankMerchantPrefix,
  parseBankStatementAiResponsePayload,
  parseBankStatementWithByokAi,
  parseReceiptOcrResponsePayload,
  saveByokAiSettings,
} from '../src/lib/byok-ai';
import {
  canonicalizeMerchantForDedup,
  findPotentialDuplicateForDraft,
  findSamePaymentDuplicateGroups,
} from '../src/lib/duplicate-entries';
import { parseBankAlertEmail } from '../src/lib/gmail-alerts';
import {
  createEmptyLearningMemory,
  recordLearningFeedbackInMemory,
} from '../src/lib/learning-memory';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
  SYSTEM_UNCAT_NAME,
} from '../src/lib/local-engine/vault-store';
import { suggestFromMerchantHistory } from '../src/lib/merchant-history-suggest';
import {
  detectBankHint,
  matchAccountForBankHint,
  parseHkBankStatementLines,
} from '../src/lib/pdf-statement';
import { redactPiiText, redactStatementLinesForAi } from '../src/lib/pii-redact';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function makeAcc(overrides: Partial<AccountDto>): AccountDto {
  return {
    id: overrides.id ?? 'acc-1',
    name: overrides.name ?? 'HSBC Red',
    kind: overrides.kind ?? 'liability',
    subType: overrides.subType ?? 'credit_card',
    icon: '💳',
    currency: 'HKD',
    balanceCents: 0,
    isActive: true,
    sortOrder: 1,
    statementDay: null,
    paymentDueDay: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeEntry(overrides: {
  id: string;
  merchantName: string;
  amountCents: number;
  occurredAt: string;
  accountId?: string;
  expenseName?: string;
  receiptKey?: string | null;
}): JournalEntryDto {
  const accId = overrides.accountId ?? 'acc-card';
  return {
    id: overrides.id,
    txKind: 'expense',
    merchantName: overrides.merchantName,
    amountCents: overrides.amountCents,
    originalCurrency: 'HKD',
    originalAmountCents: null,
    fxRate: 1,
    receiptKey: overrides.receiptKey ?? null,
    note: null,
    source: 'manual',
    status: 'confirmed',
    isRecurring: false,
    excludeFromBudget: false,
    isUserLocked: true,
    isSplit: false,
    occurredAt: overrides.occurredAt,
    createdAt: overrides.occurredAt,
    tags: [],
    lines: [
      {
        id: `${overrides.id}_exp`,
        entryId: overrides.id,
        accountId: 'exp-1',
        accountName: overrides.expenseName ?? '餐飲',
        accountKind: 'expense',
        side: 'debit',
        deltaCents: overrides.amountCents,
        note: null,
      },
      {
        id: `${overrides.id}_pay`,
        entryId: overrides.id,
        accountId: accId,
        accountName: 'Card',
        accountKind: 'liability',
        side: 'credit',
        deltaCents: overrides.amountCents,
        note: null,
      },
    ],
  };
}

describe('R2 Parser Benchmark & Regression Suite', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  it('matches or exceeds authentic pre-M3 baseline across every metric in benchmark-report.json', () => {
    const baselinePath = path.join(REPO_ROOT, 'reports', 'baseline-metrics.json');
    const reportPath = path.join(REPO_ROOT, 'reports', 'benchmark-report.json');
    expect(fs.existsSync(baselinePath)).toBe(true);
    expect(fs.existsSync(reportPath)).toBe(true);

    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
      baseline: { gitHead: string; fileHashes: Record<string, string> };
      comparison: Array<{ metric: string; baseline: number; optimized: number; delta: number }>;
      optimized: {
        metrics: {
          overall: Record<string, number>;
          pdfStatements: Record<string, number>;
          paymentScreenshots: Record<string, number>;
          gmailAlerts: Record<string, number>;
          piiRedaction: Record<string, number>;
          duplicateDetection: Record<string, number>;
          aiOcrFixtures: Record<string, number>;
        };
      };
    };

    expect(report.baseline.gitHead).toMatch(/^[0-9a-f]{40}$/i);
    expect(Object.keys(report.baseline.fileHashes)).toHaveLength(6);

    for (const row of report.comparison) {
      expect(row.optimized).toBeGreaterThanOrEqual(row.baseline);
    }

    const { overall, pdfStatements, paymentScreenshots, piiRedaction, duplicateDetection, aiOcrFixtures } =
      report.optimized.metrics;
    expect(overall.bankAndMethodRecognitionRate).toBe(1);
    expect(overall.pdfTransactionF1).toBe(1);
    expect(pdfStatements.amountExactCentsAccuracy).toBe(1);
    expect(pdfStatements.dateAccuracy).toBe(1);
    expect(paymentScreenshots.bankOrMethodAccuracy).toBe(1);
    expect(piiRedaction.f1).toBe(1);
    expect(duplicateDetection.f1).toBe(1);
    expect(aiOcrFixtures.accuracy).toBe(1);
  });

  it('deterministically passes all ai_ocr_fixtures without live API calls and preserves hallucination defense', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'datasets', 'manifest.json'), 'utf8'),
    ) as { companionFiles: Array<{ suite: string; id: string; filePath: string }> };
    const aiFixtures = manifest.companionFiles.filter((f) => f.suite === 'ai_ocr_fixtures');
    expect(aiFixtures.length).toBeGreaterThanOrEqual(6);

    const categories = [
      { id: 'cat_food', name: '餐飲' },
      { id: 'cat_transport', name: '交通' },
      { id: 'cat_daily', name: '日常雜費' },
      { id: 'cat_health', name: '醫療保健' },
      { id: 'cat_uncat', name: SYSTEM_UNCAT_NAME },
    ];

    const ocrPrompt = buildReceiptOcrPrompt(categories, { dateKey: '2026-12-15', year: 2026 });
    expect(ocrPrompt.systemPrompt).toContain('PayMe');
    expect(ocrPrompt.systemPrompt).toContain('WeChat Pay HK');
    expect(ocrPrompt.systemPrompt).toContain('八達通');

    const stmtPrompt = buildStatementAiPrompt(categories, ['03 DEC TAMJAI 64.00']);
    expect(stmtPrompt.systemPrompt).toContain('untrusted_statement_lines');

    for (const item of aiFixtures) {
      const fx = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'datasets', item.filePath), 'utf8'),
      ) as {
        id: string;
        kind: string;
        rawAiResponse: string;
        expected: Record<string, unknown>;
      };

      if (fx.kind === 'receipt_ocr') {
        const parsed = parseReceiptOcrResponsePayload(
          fx.rawAiResponse,
          `receipts/${fx.id}.png`,
          categories,
          '2026-12-15T12:00:00+08:00',
        );
        expect(parsed.merchantName).toBe(fx.expected.merchantName);
        if (fx.expected.amountCents) expect(parsed.amountCents).toBe(fx.expected.amountCents);
        if (fx.expected.originalAmountCents) {
          expect(parsed.originalAmountCents).toBe(fx.expected.originalAmountCents);
        }
        if (fx.expected.categoryName) {
          expect(parsed.suggestedExpenseAccountName).toBe(fx.expected.categoryName);
        }
      } else if (fx.kind === 'receipt_ocr_batch') {
        const parsed = parseReceiptOcrResponsePayload(
          fx.rawAiResponse,
          `receipts/${fx.id}.png`,
          categories,
          '2026-12-15T12:00:00+08:00',
        );
        expect(parsed.batchItems?.length).toBe(fx.expected.batchCount);
        if (fx.expected.primaryMerchantName) {
          expect(parsed.merchantName).toBe(fx.expected.primaryMerchantName);
        }
        if (fx.id === 'ai_05_missing_ids_and_cn_category') {
          expect(parsed.batchItems![0]!.suggestedExpenseAccountId).toBe('cat_food');
          expect(parsed.batchItems![1]!.suggestedExpenseAccountId).toBe('cat_transport');
        }
      } else if (fx.kind === 'statement_reparse') {
        const rows = parseBankStatementAiResponsePayload(
          fx.rawAiResponse,
          categories,
          '2026-12-15',
        );
        expect(rows).toHaveLength(Number(fx.expected.validRowCount));
        expect(rows[0]!.suggestedExpenseAccountId).toBeNull();
        expect(rows[1]!.suggestedExpenseAccountId).toBeNull();
      }
    }

    // cleanBankMerchantPrefix preserves HKG / HONG KONG by default
    expect(cleanBankMerchantPrefix('##MCDONALD\'S HK 164 HONG KONG HKG')).toBe(
      "MCDONALD'S HK 164 HONG KONG HKG",
    );
  });

  it('batches >320 statement lines in parseBankStatementWithByokAi and deduplicates overlap window', async () => {
    await saveByokAiSettings({
      provider: 'openrouter',
      apiKey: 'sk-test-batch',
      model: 'google/gemini-2.0-flash-exp:free',
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    });

    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callCount += 1;
        const payload =
          callCount === 1
            ? {
                transactions: [
                  { date: '2026-12-01', merchantName: 'TAMJAI', amountCents: 6400, txKind: 'expense' },
                  { date: '2026-12-10', merchantName: 'OVERLAP SHOP', amountCents: 5000, txKind: 'expense' },
                ],
              }
            : {
                transactions: [
                  { date: '2026-12-10', merchantName: 'OVERLAP SHOP', amountCents: 5000, txKind: 'expense' },
                  { date: '2026-12-28', merchantName: 'TAIL PAGE SHOP', amountCents: 19900, txKind: 'expense' },
                ],
              };
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const lines = Array.from({ length: 360 }, (_, idx) => `05/12/2026 ITEM_${idx} 10.00`);
    const rows = await parseBankStatementWithByokAi(lines);
    expect(callCount).toBe(2);
    expect(rows.map((r) => r.merchantName)).toEqual([
      'TAMJAI',
      'OVERLAP SHOP',
      'TAIL PAGE SHOP',
    ]);
  });

  it('handles R2 PDF enhancements: two-pass bank hints, wrapped lines, multi-format dates, savings signs, and learning memory', () => {
    expect(detectBankHint('PayMe from HSBC\nCompleted')).toBe('PayMe');
    expect(detectBankHint('THE BANK OF EAST ASIA (BEA)\nStatement')).toBe('東亞銀行 BEA');
    expect(detectBankHint('WeChat Pay HK\nHKD 88.00')).toBe('WeChat Pay HK');
    expect(detectBankHint('Livi Bank Statement')).toBe('Livi Bank');
    expect(detectBankHint('WeLab Bank Monthly Statement')).toBe('WeLab Bank');
    expect(detectBankHint('Airstar Bank Statement')).toBe('Airstar 天星');
    expect(detectBankHint('PAObank Statement')).toBe('PAObank');
    expect(detectBankHint('American Express Card Statement')).toBe('American Express');

    const food = makeAcc({ id: 'exp-food', name: '餐飲', kind: 'expense' });
    const uncat = makeAcc({ id: 'exp-uncat', name: '待分類', kind: 'expense' });
    const cardA = makeAcc({ id: 'card-a', name: '中銀 Chill', kind: 'liability' });
    const cardB = makeAcc({ id: 'card-b', name: 'HSBC Red', kind: 'liability' });

    const lines = [
      'BANK OF CHINA (HONG KONG) - SAVINGS ACCOUNT',
      'Statement Date: 2026年12月15日',
      '03-12-2026 ##WRAPPED CAFE HONG KONG',
      'HKG 58.00',
      'DEC 05, 2026 ATM WITHDRAWAL -200.00 9800.00',
      '2026年12月06日 INTEREST PAID 12.50 CR 9812.50',
      '08-12-2026 UNKNOWN BOUTIQUE 350.00 9462.50',
    ];

    let mem = recordLearningFeedbackInMemory(
      createEmptyLearningMemory(),
      {
        rawMerchantName: 'UNKNOWN BOUTIQUE',
        correctedMerchantName: '精品咖啡店',
        txKind: 'expense',
        accountId: cardB.id,
        expenseAccountId: food.id,
        bankHint: '中銀香港 BOC',
        wasCorrected: true,
        source: 'pdf_import',
      },
      [cardA, cardB, food, uncat],
    );

    expect(matchAccountForBankHint('中銀香港 BOC', [cardA, cardB], mem)).toBe(cardB.id);

    const parsed = parseHkBankStatementLines(lines, {
      fallbackYear: 2026,
      expenseAccounts: [food, uncat],
      learningMemory: mem,
    });
    expect(parsed).toHaveLength(4);
    expect(parsed[0]!.dateKey).toBe('2026-12-03');
    expect(parsed[0]!.merchantName).toBe('WRAPPED CAFE');
    expect(parsed[0]!.amountCents).toBe(5800);

    expect(parsed[1]!.txKind).toBe('expense');
    expect(parsed[1]!.amountCents).toBe(20000);

    expect(parsed[2]!.txKind).toBe('income');
    expect(parsed[2]!.amountCents).toBe(1250);

    expect(parsed[3]!.merchantName).toBe('精品咖啡店');
    expect(parsed[3]!.expenseAccountId).toBe(food.id);
    expect(parsed[3]!.learningMatched).toBe(true);
  });

  it('handles R2 Gmail alerts (labeled amount over balance, suffix currency, CJK merchant, learning memory)', () => {
    const food = makeAcc({ id: 'exp-food', name: '餐飲', kind: 'expense' });
    const card = makeAcc({ id: 'card-boc', name: '中銀 Chill', kind: 'liability' });
    const mem = recordLearningFeedbackInMemory(
      createEmptyLearningMemory(),
      {
        rawMerchantName: '龍記燒味茶餐廳',
        correctedMerchantName: '龍記燒味',
        txKind: 'expense',
        accountId: card.id,
        expenseAccountId: food.id,
        wasCorrected: true,
        source: 'gmail_import',
      },
      [card, food],
    );

    const row = parseBankAlertEmail(
      {
        id: 'e-r2-1',
        from: 'alerts@bochk.com',
        subject: '中銀信用卡通知',
        bodyText: '可用餘額：50,000.00 港元\n已向 龍記燒味茶餐廳 付款\n消費金額：128.00 港元',
        internalDateMs: Date.parse('2026-12-14T06:00:00Z'),
      },
      { accounts: [card, food], learningMemory: mem },
    );

    expect(row).not.toBeNull();
    expect(row!.amountCents).toBe(12800);
    expect(row!.merchantName).toBe('龍記燒味');
    expect(row!.expenseAccountId).toBe(food.id);
    expect(row!.learningMatched).toBe(true);
  });

  it('handles R2 PII redaction for masked cards, unlabeled HKID, Passport, FPS ID, names, and phones without damaging dates/amounts', () => {
    const sample =
      'Account Holder: CHAN TAI MAN, Card 4123-45**-****-2345, 尾號 8899, HKID: A1234567, Passport: KJ1234567, FPS ID: 85291234567, Tel: 9123-4567, Dear Mr. Chan Tai Man, 05/12/2026 TAMJAI 68.50 10,234.50';
    const { text } = redactPiiText(sample);
    expect(text).not.toContain('CHAN TAI MAN');
    expect(text).not.toContain('4123-45**-****-2345');
    expect(text).not.toContain('8899');
    expect(text).not.toContain('A1234567');
    expect(text).not.toContain('KJ1234567');
    expect(text).not.toContain('85291234567');
    expect(text).not.toContain('9123-4567');
    expect(text).not.toContain('Chan Tai Man');

    expect(text).toContain('05/12/2026');
    expect(text).toContain('TAMJAI');
    expect(text).toContain('68.50');
    expect(text).toContain('10,234.50');

    const { sanitizedLines } = redactStatementLinesForAi([
      '致：陳大文先生',
      '通訊地址：香港九龍旺角彌敦道100號',
      '05/12/2026 麥當勞 48.00',
    ]);
    expect(sanitizedLines).toEqual(['05/12/2026 麥當勞 48.00']);
  });

  it('handles R2 cross-source canonicalization, T+3 posting lag, keep scoring, and 48h draft duplicate checks', () => {
    expect(canonicalizeMerchantForDedup("##MCDONALD'S HK 164 HONG KONG HKG")).toBe('mcdonalds');
    expect(canonicalizeMerchantForDedup('麥當勞 (旺角)')).toBe('mcdonalds');
    expect(canonicalizeMerchantForDedup('AlipayHK*TAMJAI')).toBe('tamjai');
    expect(canonicalizeMerchantForDedup('譚仔三哥米線')).toBe('tamjai');

    const e1 = makeEntry({
      id: 'e-hand',
      merchantName: '麥當勞',
      amountCents: 4850,
      occurredAt: '2026-12-10T12:00:00+08:00',
      accountId: 'acc-cash',
      expenseName: '餐飲',
    });
    const e2 = makeEntry({
      id: 'e-bank',
      merchantName: "##MCDONALD'S HK 164 HONG KONG HKG",
      amountCents: 4850,
      occurredAt: '2026-12-13T10:00:00+08:00', // +70h (within T+3 72h)
      accountId: 'acc-boc',
      expenseName: '待分類',
    });

    const groups = findSamePaymentDuplicateGroups([e1, e2]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.recommendedKeepId).toBe('e-hand');

    const draftDup = findPotentialDuplicateForDraft([e1], {
      txKind: 'expense',
      amountCents: 4850,
      accountId: 'acc-boc',
      occurredAtIso: '2026-12-11T19:00:00+08:00',
      merchantName: "##MCDONALD'S HK 164",
    });
    expect(draftDup?.id).toBe('e-hand');
  });

  it('applies merchantRules -> learningMemory -> history priority in suggestFromMerchantHistory', () => {
    const vault = createStarterVault();
    const card = vault.accounts.find((a) => a.kind === 'liability')!;
    const food = vault.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
    const fun = vault.accounts.find((a) => a.kind === 'expense' && a.name === '娛樂購物')!;

    vault.learningMemory = recordLearningFeedbackInMemory(
      createEmptyLearningMemory(),
      {
        rawMerchantName: 'Sushiro',
        correctedMerchantName: '壽司郎',
        txKind: 'expense',
        accountId: card.id,
        expenseAccountId: food.id,
        wasCorrected: true,
        source: 'edit_entry',
      },
      vault.accounts,
    );

    const learnedHit = suggestFromMerchantHistory('Sushiro', vault, 'expense');
    expect(learnedHit).not.toBeNull();
    expect(learnedHit!.accountId).toBe(card.id);
    expect(learnedHit!.expenseAccountId).toBe(food.id);
    expect(learnedHit!.learningMatched).toBe(true);
    expect(learnedHit!.canonicalMerchantName).toBe('壽司郎');
    expect(learnedHit!.source).toBe('learning');

    // Explicit merchantRule outranks learningMemory for expenseAccountId
    vault.merchantRules.push({
      id: 'rule-sushiro',
      keyword: 'sushiro',
      expenseAccountId: fun.id,
      expenseAccountName: fun.name,
      priority: 1,
      isActive: true,
    });
    const ruleHit = suggestFromMerchantHistory('Sushiro', vault, 'expense');
    expect(ruleHit!.expenseAccountId).toBe(fun.id);
    expect(ruleHit!.source).toBe('rule_and_history');
  });
});

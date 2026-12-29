import { describe, expect, it } from 'vitest';
import {
  detectHkAppHomeScreenFingerprint,
  type AccountDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { resolveDefaultOcrAccountId } from '../src/components/ReceiptOcrPreview';
import { findFpsPassThroughMatches } from '../src/lib/fps-passthrough';
import { parseHkBankSmsBatch } from '../src/lib/hk-bank-sms';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import { SYSTEM_UNCAT_NAME, type LedgerVaultData } from '../src/lib/local-engine/vault-store';
import { detectGenericFpsTransfer } from '../src/lib/pdf-statement';

const REAL_ALIPAY_HISTORY_OCR = `20:05
交易紀錄
申請匯出
全部 過數 餘額 淘寶 匯款 篩選
11/2026 v
支出 HKD 19,393.53 | 收入 HKD 8,991.55 收支總覽 >
來自瓜瓜瓜的收款
+HKD 4,500.00
30/11 10:38
給瓜瓜瓜的過數
-HKD 100.00
28/11 19:09
給CHOW K*** C***的過數
-HKD 905.98
26/11 00:23
給CHOW K*** C***的過數
-HKD 908.82
26/11 00:23
專營巴士
-HKD 6.00
25/11 21:46
來自瓜瓜瓜的收款
+HKD 250.00
25/11 18:55
Apple Services
-HKD 23.00
25/11 16:44
EAST ISLAND ANIMAL HOS
-HKD 126.00
24/11 22:20
Apple Services
-HKD 33.00
23/11 22:35`;

const TEST_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-transport', name: '交通' },
  { id: 'cat-daily', name: '日常雜費' },
  { id: 'cat-fun', name: '娛樂購物' },
  { id: 'cat-sub', name: '固定訂閱' },
  { id: 'cat-health', name: '醫療保健' },
  { id: 'cat-uncat', name: SYSTEM_UNCAT_NAME },
];

function makeAccount(overrides: Partial<AccountDto> & Pick<AccountDto, 'id' | 'name' | 'kind'>): AccountDto {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind,
    subType: overrides.subType ?? (overrides.kind === 'asset' ? 'bank' : overrides.kind === 'liability' ? 'credit_card' : 'other'),
    institutionKey: overrides.institutionKey ?? null,
    currency: 'HKD',
    icon: null,
    color: null,
    balanceCents: overrides.balanceCents ?? 0,
    creditLimitCents: null,
    statementDay: null,
    dueDay: null,
    isActive: true,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeMockVault(accounts: AccountDto[], entries: JournalEntryDto[]): LedgerVaultData {
  return {
    version: 1,
    activeLedgerId: 'default',
    ledgers: [],
    accounts,
    entries,
    envelopes: [],
    merchantRules: [],
    quickTemplates: [],
    subscriptions: [],
    sinkingFunds: [],
    aaReceivables: [],
    warranties: [],
    trips: [],
    balanceAnchors: {},
    dismissedDuplicateKeys: [],
    learningMemory: {
      merchantMap: {},
      tokenMap: {},
      feedbackLog: [],
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    settings: {
      cycleStartDay: 1,
      monthlyBudgetCents: 1_000_000,
    },
  } as unknown as LedgerVaultData;
}

describe('v10.2 AlipayHK multi-tx OCR/paste & bank auto-debit cross-matching', () => {
  it('detects AlipayHK 交易紀錄 screen fingerprint and maps renamed wallet account', () => {
    const fp = detectHkAppHomeScreenFingerprint(REAL_ALIPAY_HISTORY_OCR);
    expect(fp?.key).toBe('alipayhk');

    const draft = parseHkReceiptOrScreenshotOcrText(REAL_ALIPAY_HISTORY_OCR, {
      receiptKey: 'receipts/alipay-list.png',
      categories: TEST_CATEGORIES,
      now: new Date('2026-12-29T12:00:00+08:00'),
    });

    expect(draft.accountHint).toBe('AlipayHK');
    expect(draft.batchItems?.length).toBe(9);

    const bankAcc = makeAccount({ id: 'acc-boc', name: '中銀香港 BOC', kind: 'asset', subType: 'bank', institutionKey: 'bochk', balanceCents: 500_000 });
    const renamedWallet = makeAccount({ id: 'acc-wallet', name: '日常支付寶', kind: 'asset', subType: 'bank', institutionKey: 'alipayhk', balanceCents: 4_700 });

    const resolvedId = resolveDefaultOcrAccountId({
      draft,
      paymentAccounts: [bankAcc, renamedWallet],
      defaultAccountId: bankAcc.id,
    });
    expect(resolvedId).toBe(renamedWallet.id);
  });

  it('classifies AlipayHK P2P income/expense/self-transfer & merchants accurately without fake 餐飲', () => {
    const draft = parseHkReceiptOrScreenshotOcrText(REAL_ALIPAY_HISTORY_OCR, {
      receiptKey: 'receipts/alipay-list.png',
      categories: TEST_CATEGORIES,
      now: new Date('2026-12-29T12:00:00+08:00'),
    });

    const items = draft.batchItems ?? [];
    expect(items).toHaveLength(9);

    const income1 = items.find((i) => i.amountCents === 450_000);
    expect(income1?.txKind).toBe('income');
    expect(income1?.occurredAt).toBe('2026-11-30T10:38:00+08:00');

    const p2pOut = items.find((i) => i.amountCents === 10_000);
    expect(p2pOut?.txKind).toBe('expense');
    expect(p2pOut?.isP2pTransfer).toBe(true);
    expect(p2pOut?.suggestedExpenseAccountName).toBe(SYSTEM_UNCAT_NAME);
    expect(p2pOut?.suggestedExpenseAccountName).not.toBe('餐飲');
    expect(p2pOut?.occurredAt).toBe('2026-11-28T19:09:00+08:00');

    const maskedSelf = items.find((i) => i.amountCents === 90_598);
    expect(maskedSelf?.txKind).toBe('transfer');
    expect(maskedSelf?.isP2pTransfer).toBe(true);
    expect(maskedSelf?.occurredAt).toBe('2026-11-26T00:23:00+08:00');

    const bus = items.find((i) => i.amountCents === 600);
    expect(bus?.suggestedExpenseAccountName).toBe('交通');

    const income2 = items.find((i) => i.amountCents === 25_000);
    expect(income2?.txKind).toBe('income');

    const apple1 = items.find((i) => i.amountCents === 2_300);
    expect(apple1?.suggestedExpenseAccountName).toBe('固定訂閱');

    const vet = items.find((i) => i.amountCents === 12_600);
    expect(vet?.suggestedExpenseAccountName).toBe('醫療保健');

    const apple2 = items.find((i) => i.amountCents === 3_300);
    expect(apple2?.suggestedExpenseAccountName).toBe('固定訂閱');
  });

  it('recognizes BOC 轉賬交易 as generic auto-debit and cross-matches AlipayHK items', () => {
    expect(detectGenericFpsTransfer('轉賬交易')).toBe(true);
    expect(detectGenericFpsTransfer('轉帳交易')).toBe(true);
    expect(detectGenericFpsTransfer('自動轉帳')).toBe(true);
    expect(detectGenericFpsTransfer('自動轉帳還款')).toBe(false);

    const bankEntries: JournalEntryDto[] = [
      {
        id: 'boc-vet-1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 12_600,
        occurredAt: '2026-11-25T12:00:00+08:00',
        status: 'confirmed',
        isSplit: false,
        excludeFromBudget: false,
        lines: [
          { id: 'l1', accountId: 'acc-boc', accountName: '中銀香港 BOC', accountKind: 'asset', direction: 'credit', amountCents: 12_600 },
          { id: 'l2', accountId: 'cat-uncat', accountName: SYSTEM_UNCAT_NAME, accountKind: 'expense', direction: 'debit', amountCents: 12_600 },
        ],
        tags: [],
        note: null,
        createdAt: '2026-11-25T12:00:00+08:00',
      } as JournalEntryDto,
      {
        id: 'boc-p2p-1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 10_000,
        occurredAt: '2026-11-29T10:00:00+08:00',
        status: 'confirmed',
        isSplit: false,
        excludeFromBudget: false,
        lines: [
          { id: 'l3', accountId: 'acc-boc', accountName: '中銀香港 BOC', accountKind: 'asset', direction: 'credit', amountCents: 10_000 },
          { id: 'l4', accountId: 'cat-uncat', accountName: SYSTEM_UNCAT_NAME, accountKind: 'expense', direction: 'debit', amountCents: 10_000 },
        ],
        tags: [],
        note: null,
        createdAt: '2026-11-29T10:00:00+08:00',
      } as JournalEntryDto,
    ];

    const matches = findFpsPassThroughMatches(
      bankEntries,
      [
        {
          id: 'vet',
          occurredAt: '2026-11-24T22:20:00+08:00',
          merchantName: 'EAST ISLAND ANIMAL HOS',
          amountCents: 12_600,
          txKind: 'expense',
        },
        {
          id: 'p2p',
          occurredAt: '2026-11-28T19:09:00+08:00',
          merchantName: '給瓜瓜瓜的過數',
          amountCents: 10_000,
          txKind: 'expense',
        },
      ],
      { windowHours: 48 },
    );

    expect(matches.upgradeTargetsByIncomingId.get('vet')?.id).toBe('boc-vet-1');
    expect(matches.upgradeTargetsByIncomingId.get('p2p')?.id).toBe('boc-p2p-1');

    const accounts: AccountDto[] = [
      makeAccount({ id: 'acc-boc', name: '中銀香港 BOC', kind: 'asset', subType: 'bank', institutionKey: 'bochk', balanceCents: 500_000 }),
      makeAccount({ id: 'acc-alipay', name: 'AlipayHK', kind: 'asset', subType: 'bank', institutionKey: 'alipayhk', balanceCents: 4_700 }),
      ...TEST_CATEGORIES.map((c) => makeAccount({ id: c.id, name: c.name, kind: 'expense', subType: 'other' })),
      makeAccount({ id: 'rev-other', name: '其他收入', kind: 'revenue', subType: 'other' }),
    ];

    const smsRes = parseHkBankSmsBatch(REAL_ALIPAY_HISTORY_OCR, makeMockVault(accounts, bankEntries), {
      now: new Date('2026-12-29T12:00:00+08:00'),
    });

    expect(smsRes.rows.length).toBe(9);
    const smsVet = smsRes.rows.find((r) => r.amountCents === 12_600);
    expect(smsVet?.suggestedAccountId).toBe('acc-alipay');
    expect(smsVet?.matchedFpsUpgradeEntryId).toBe('boc-vet-1');
    expect(smsVet?.matchedFpsAccountName).toBe('中銀香港 BOC');
    expect(smsVet?.isDuplicate).toBe(false);
    expect(smsVet?.selected).toBe(true);

    const smsP2p = smsRes.rows.find((r) => r.amountCents === 10_000);
    expect(smsP2p?.expenseAccountName).toBe(SYSTEM_UNCAT_NAME);
    expect(smsP2p?.matchedFpsUpgradeEntryId).toBe('boc-p2p-1');

    const smsSelf = smsRes.rows.find((r) => r.amountCents === 90_598);
    expect(smsSelf?.txKind).toBe('transfer');
    expect(smsSelf?.possibleBankAutopay).toBe(true);
  });
});

import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountDto } from '@ledgerflow/shared';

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
    setTimeout: ((...args: Parameters<typeof setTimeout>) =>
      globalThis.setTimeout(...args)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof clearTimeout,
    location: { origin: 'https://terrychow0515.github.io', pathname: '/ledgerflow/', search: '' },
  });
  vi.stubGlobal('navigator', { onLine: true });
}
installGlobals();

import { prepareQuickEntrySubmission } from '../src/lib/quick-entry-draft';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { askOfflineLocalAssistant } from '../src/lib/offline-assistant';
import { parseAccountBalancesFromOcrText } from '../src/lib/account-screenshot-init';
import {
  clearCustomScreenshotRulesForTesting,
  deleteCustomScreenshotRule,
  listCustomScreenshotRules,
  sanitizeSuggestedScreenshotRule,
  saveApprovedScreenshotRule,
} from '../src/lib/screenshot-rules';
import {
  parseAccountScreenshotAiResponsePayload,
  parseRedactedAccountScreenshotsWithByokAi,
  saveByokAiSettings,
} from '../src/lib/byok-ai';

describe('v9.14 P0 收入記帳修復 + 香港真圖 OCR (恒生/中銀/ZA) + 去敏文字 AI 兜底與本機規則庫', () => {
  beforeEach(async () => {
    installGlobals();
    lsMap.clear();
    clearCustomScreenshotRulesForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(async () => {
    await saveByokAiSettings(null).catch(() => undefined);
    clearCustomScreenshotRulesForTesting();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    installGlobals();
  });

  describe('1. P0 收入記帳全入口加固', () => {
    it('prepareQuickEntrySubmission 喺 income 模式下自動修正空值或信用卡 accountId 並修正跨帳本舊 revenueAccountId', async () => {
      const vault = await loadVault();
      const assets = vault.accounts.filter((a) => a.kind === 'asset' && a.isActive);
      const liabilities = vault.accounts.filter((a) => a.kind === 'liability' && a.isActive);
      const revenues = vault.accounts.filter((a) => a.kind === 'revenue' && a.isActive);
      const expenses = vault.accounts.filter((a) => a.kind === 'expense' && a.isActive);
      const bank = assets[0]!;
      const card = liabilities[0]!;

      const resFromEmpty = prepareQuickEntrySubmission({
        txKind: 'income',
        expr: '25000',
        merchantName: '公司出糧',
        note: '',
        accountId: '',
        counterAccountId: '',
        expenseAccountId: '',
        revenueAccountId: '00000000-0000-4000-8000-999999999999',
        includeInBudget: true,
        datePreset: 'today',
        customDateTimeLocal: '',
        currency: 'HKD',
        isForeign: false,
        parsedFxRate: 1,
        receiptKey: null,
        splitMode: false,
        splitRows: [],
        parsedSplitAmounts: [],
        hasInvalidSplitRow: false,
        splitSumCents: 0,
        tags: [],
        aaDraftRows: [],
        visibleExpenseAccounts: expenses,
        revenueAccounts: revenues,
        assetAccounts: assets,
        hideAmounts: false,
        bypassGuard: false,
        clientDedupeKey: 'qm_inc_empty_1',
      });
      expect(resFromEmpty.ok).toBe(true);
      if (!resFromEmpty.ok || resFromEmpty.needsGuardConfirm) return;
      expect(resFromEmpty.payload.accountId).toBe(bank.id);
      expect(resFromEmpty.payload.revenueAccountId).toBe(revenues[0]!.id);

      const resFromCard = prepareQuickEntrySubmission({
        txKind: 'income',
        expr: '1500',
        merchantName: '退稅',
        note: '',
        accountId: card.id,
        counterAccountId: '',
        expenseAccountId: '',
        revenueAccountId: '',
        includeInBudget: true,
        datePreset: 'today',
        customDateTimeLocal: '',
        currency: 'HKD',
        isForeign: false,
        parsedFxRate: 1,
        receiptKey: null,
        splitMode: false,
        splitRows: [],
        parsedSplitAmounts: [],
        hasInvalidSplitRow: false,
        splitSumCents: 0,
        tags: [],
        aaDraftRows: [],
        visibleExpenseAccounts: expenses,
        revenueAccounts: revenues,
        assetAccounts: assets,
        hideAmounts: false,
        bypassGuard: false,
        clientDedupeKey: 'qm_inc_card_1',
      });
      expect(resFromCard.ok).toBe(true);
      if (!resFromCard.ok || resFromCard.needsGuardConfirm) return;
      expect(resFromCard.payload.accountId).toBe(bank.id);

      const beforeBal = bank.balanceCents;
      const created = await localCreateManualTransaction(resFromCard.payload);
      expect(created.entry.txKind).toBe('income');
      const vAfter = await loadVault();
      expect(vAfter.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(beforeBal + 150_000);
    });

    it('prepareQuickEntrySubmission 喺無任何資產帳戶時回傳清晰中文錯誤', () => {
      const res = prepareQuickEntrySubmission({
        txKind: 'income',
        expr: '1000',
        merchantName: '出糧',
        note: '',
        accountId: '',
        counterAccountId: '',
        expenseAccountId: '',
        revenueAccountId: '',
        includeInBudget: true,
        datePreset: 'today',
        customDateTimeLocal: '',
        currency: 'HKD',
        isForeign: false,
        parsedFxRate: 1,
        receiptKey: null,
        splitMode: false,
        splitRows: [],
        parsedSplitAmounts: [],
        hasInvalidSplitRow: false,
        splitSumCents: 0,
        tags: [],
        aaDraftRows: [],
        visibleExpenseAccounts: [],
        revenueAccounts: [],
        assetAccounts: [],
        hideAmounts: false,
        bypassGuard: false,
        clientDedupeKey: 'qm_inc_no_asset',
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error).toContain('目前沒有可用的資產帳戶');
    });

    it('askOfflineLocalAssistant 即使信用卡排第一，收入草稿仍必選資產帳戶並可成功入帳', async () => {
      const vault = await loadVault();
      for (const a of vault.accounts) {
        if (a.kind === 'liability') a.sortOrder = 1;
        if (a.kind === 'asset') a.sortOrder = 50;
      }
      await saveVault(vault, { silentSync: true, bumpRevision: false });

      const aiRes = await askOfflineLocalAssistant('收到人工 25000');
      expect(aiRes.drafts.length).toBeGreaterThan(0);
      const incDraft = aiRes.drafts.find((d) => d.txKind === 'income');
      expect(incDraft).toBeDefined();
      const targetAcc = vault.accounts.find((a) => a.id === incDraft!.accountId);
      expect(targetAcc?.kind).toBe('asset');

      await expect(
        localCreateManualTransaction({
          txKind: 'income',
          merchantName: incDraft!.merchantName,
          amountCents: incDraft!.amountCents,
          accountId: incDraft!.accountId,
          revenueAccountId: incDraft!.revenueAccountId ?? undefined,
          originalCurrency: 'HKD',
          fxRate: 1,
        }),
      ).resolves.toBeTruthy();
    });

    it('QuickEntryModal / VoiceQuickEntryModal / SmsImportModal 靜態檢查：收入保留金額並只列資產戶口', () => {
      const qe = readFileSync(
        resolve(__dirname, '../src/components/QuickEntryModal.tsx'),
        'utf8',
      );
      expect(qe).toContain('assetAccounts: effectiveAssetAccounts');
      expect(qe).toContain("tpl.txKind === 'income' ? assetAccounts : paymentAccounts");
      const switchIdx = qe.indexOf('function handleSwitchTxKind');
      const switchBlock = qe.slice(switchIdx, switchIdx + 1200);
      expect(switchBlock).not.toContain("setExpr('')");

      const voice = readFileSync(
        resolve(__dirname, '../src/components/VoiceQuickEntryModal.tsx'),
        'utf8',
      );
      expect(voice).toContain("row.txKind === 'income' ? assetAccounts : paymentAccounts");
      expect(voice).toContain('defaultAssetAccountId');

      const sms = readFileSync(
        resolve(__dirname, '../src/components/SmsImportModal.tsx'),
        'utf8',
      );
      expect(sms).toContain("row.txKind === 'income' ? activeAssets : paymentAccounts");
      expect(sms).toContain('defaultAssetId');
    });
  });

  describe('2. 香港銀行官方真圖 OCR 修正（恒生 / 中銀 / ZA Bank）', () => {
    it('恒生無品牌字樣官方截圖（12,520.85）：正確識別「恒生」名稱與金額', async () => {
      const vault = await loadVault();
      const raw = '綜合戶口\n總結餘\nHKD 12,520.85\nFUN Dollars 88\n轉賬及付款';
      const res = parseAccountBalancesFromOcrText(raw, {
        sourceLabel: '恒生真圖',
        existingAccounts: vault.accounts,
      });
      expect(res.drafts).toHaveLength(1);
      expect(res.drafts[0]!.name).toContain('恒生');
      expect(res.drafts[0]!.institutionKey).toBe('hang_seng');
      expect(res.drafts[0]!.kind).toBe('asset');
      expect(res.drafts[0]!.subType).toBe('bank');
      expect(res.drafts[0]!.balanceCents).toBe(1_252_085);
      expect(res.drafts[0]!.confidence).toBe('high');

      const raw2 = '優進理財\n總結餘 HKD 12,520.85\nHARO';
      const res2 = parseAccountBalancesFromOcrText(raw2, {
        sourceLabel: '恒生真圖2',
        existingAccounts: vault.accounts,
      });
      expect(res2.drafts).toHaveLength(1);
      expect(res2.drafts[0]!.name).toContain('恒生');
      expect(res2.drafts[0]!.balanceCents).toBe(1_252_085);
    });

    it('中銀香港官方總覽真圖（178,539.16）：合併總值唔拆細重複計算，並保留獨立信用卡結欠', async () => {
      const vault = await loadVault();
      const raw = [
        '中銀香港',
        '智盈理財',
        '資產總值',
        'HKD',
        '178,539.16',
        '港元儲蓄戶口 012-875-1-012345-6',
        'HKD 120,000.00',
        '港元往來戶口 012-875-0-001234-5',
        'HKD 58,539.16',
      ].join('\n');
      const res = parseAccountBalancesFromOcrText(raw, {
        sourceLabel: '中銀真圖',
        existingAccounts: vault.accounts,
      });
      expect(res.drafts).toHaveLength(1);
      expect(res.drafts[0]!.name).toContain('中銀');
      expect(res.drafts[0]!.institutionKey).toBe('bochk');
      expect(res.drafts[0]!.kind).toBe('asset');
      expect(res.drafts[0]!.balanceCents).toBe(17_853_916);
      expect(res.drafts[0]!.confidence).toBe('high');

      const rawWithCard = `${raw}\n中銀Chill Platinum\n現時結欠 HK$2,400.00\n信用額度 HK$50,000`;
      const resWithCard = parseAccountBalancesFromOcrText(rawWithCard, {
        sourceLabel: '中銀總覽連卡',
        existingAccounts: vault.accounts,
      });
      expect(resWithCard.drafts).toHaveLength(2);
      const bank = resWithCard.drafts.find((d) => d.kind === 'asset')!;
      const card = resWithCard.drafts.find((d) => d.kind === 'liability')!;
      expect(bank.balanceCents).toBe(17_853_916);
      expect(card.balanceCents).toBe(240_000);
    });

    it('ZA Bank 官方真圖（3,832.43 + ZA Card Debit + VISA）：認作銀行資產戶口而唔係空白信用卡', async () => {
      const vault = await loadVault();
      const raw = ['ZA Bank', '總餘額', 'HKD 3,832.43', '活期', 'ZA Card', 'VISA'].join('\n');
      const res = parseAccountBalancesFromOcrText(raw, {
        sourceLabel: 'ZA 真圖',
        existingAccounts: vault.accounts,
      });
      expect(res.drafts).toHaveLength(1);
      expect(res.drafts[0]!.name).toBe('ZA Bank');
      expect(res.drafts[0]!.institutionKey).toBe('za_bank');
      expect(res.drafts[0]!.kind).toBe('asset');
      expect(res.drafts[0]!.subType).toBe('bank');
      expect(res.drafts[0]!.balanceCents).toBe(383_243);
      expect(res.drafts[0]!.confidence).toBe('high');

      const rawBrandless = ['活期寶', '港元活期', '3,832.43', 'ZA Card', 'VISA'].join('\n');
      const res2 = parseAccountBalancesFromOcrText(rawBrandless, {
        sourceLabel: 'ZA 無品牌真圖',
        existingAccounts: vault.accounts,
      });
      expect(res2.drafts).toHaveLength(1);
      expect(res2.drafts[0]!.kind).toBe('asset');
      expect(res2.drafts[0]!.institutionKey).toBe('za_bank');
      expect(res2.drafts[0]!.balanceCents).toBe(383_243);
    });
  });

  describe('3. 用戶批准之本機截圖規則庫（screenshot-rules.ts）', () => {
    it('sanitizeSuggestedScreenshotRule 徹底清除 PII／長數字／佔位符，並支援儲存去重與刪除', () => {
      const sanitized = sanitizeSuggestedScreenshotRule({
        accountName: 'MySpecialVault 012-875-1-012345-6',
        kind: 'asset',
        subType: 'bank',
        brandKeywords: ['MySpecialVault', '01287510123456', '[ACCT]', '12345678(9)'],
        balanceKeywords: ['淨值總額', '012-875-1-012345-6'],
        ignoreKeywords: ['積分回贈'],
      });
      expect(sanitized).not.toBeNull();
      expect(sanitized!.accountName).toBe('MySpecialVault');
      expect(sanitized!.brandKeywords).toEqual(['MySpecialVault']);
      expect(sanitized!.balanceKeywords).toEqual(['淨值總額']);
      expect(sanitized!.ignoreKeywords).toEqual(['積分回贈']);

      const saved1 = saveApprovedScreenshotRule(sanitized!);
      const saved2 = saveApprovedScreenshotRule(sanitized!);
      expect(listCustomScreenshotRules()).toHaveLength(1);
      expect(saved2.id).toBe(saved1.id);

      deleteCustomScreenshotRule(saved1.id);
      expect(listCustomScreenshotRules()).toHaveLength(0);
    });

    it('parseAccountBalancesFromOcrText 套用已批准本機規則，離線秒認自訂版面高信心金額', async () => {
      const vault = await loadVault();
      const rule = saveApprovedScreenshotRule({
        accountName: 'MySpecialVault',
        kind: 'asset',
        subType: 'bank',
        icon: '🏦',
        brandKeywords: ['MySpecialVault'],
        balanceKeywords: ['淨值總額'],
        ignoreKeywords: ['積分回贈'],
      });

      const res = parseAccountBalancesFromOcrText(
        'MySpecialVault App\n積分回贈 99,999.00\n淨值總額 4,567.89',
        {
          sourceLabel: '自訂版面截圖',
          existingAccounts: vault.accounts,
          customRules: [rule],
        },
      );
      expect(res.drafts).toHaveLength(1);
      expect(res.drafts[0]!.name).toBe('MySpecialVault');
      expect(res.drafts[0]!.balanceCents).toBe(456_789);
      expect(res.drafts[0]!.confidence).toBe('high');
    });
  });

  describe('4. 去敏文字專屬 AI 兜底與規則批准（絕不傳原圖）', () => {
    it('parseRedactedAccountScreenshotsWithByokAi 只傳送已去敏純文字（不含原圖／帳號），並回傳草稿與去敏新規則建議', async () => {
      const vault = await loadVault();
      await saveByokAiSettings({
        provider: 'openrouter',
        apiKey: 'sk-mock-v914',
        model: 'google/gemini-2.0-flash-exp:free',
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      });

      let capturedBody = '';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string | URL, init?: RequestInit) => {
          capturedBody = String(init?.body ?? '');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      accounts: [
                        {
                          sourceLabel: '截圖 1',
                          name: 'SpecialBank',
                          kind: 'asset',
                          subType: 'bank',
                          currency: 'HKD',
                          balanceCents: 987654,
                          creditLimitCents: null,
                          confidence: 'high',
                          warnings: [],
                        },
                      ],
                      suggestedRules: [
                        {
                          accountName: 'SpecialBank 012-875-1-012345-6',
                          kind: 'asset',
                          subType: 'bank',
                          brandKeywords: ['SpecialBank', '12345678(9)'],
                          balanceKeywords: ['最新淨值'],
                          ignoreKeywords: ['推廣獎賞'],
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );

      const res = await parseRedactedAccountScreenshotsWithByokAi(
        [
          {
            sourceLabel: '截圖 1',
            text: 'SpecialBank\n戶口 012 875 1 012345 6\n八達通 12345678(9)\n最新淨值 HK$9,876.54',
            redactions: 0,
            tags: [],
          },
        ],
        vault.accounts as AccountDto[],
      );

      expect(capturedBody).toContain('[ACCT]');
      expect(capturedBody).toContain('[OCTOPUS_NO]');
      expect(capturedBody).not.toContain('012 875 1 012345 6');
      expect(capturedBody).not.toContain('12345678(9)');
      expect(capturedBody).not.toContain('image_url');
      expect(capturedBody).not.toContain('inline_data');
      expect(capturedBody).not.toContain('data:image');

      expect(res.drafts).toHaveLength(1);
      expect(res.drafts[0]!.name).toBe('SpecialBank');
      expect(res.drafts[0]!.balanceCents).toBe(987_654);

      expect(res.suggestedRules).toHaveLength(1);
      expect(res.suggestedRules[0]!.accountName).toBe('SpecialBank');
      expect(res.suggestedRules[0]!.brandKeywords).toEqual(['SpecialBank']);

      const standalone = parseAccountScreenshotAiResponsePayload(
        {
          accounts: [
            {
              name: 'DemoCard 4123-4567-8901-2345',
              kind: 'liability',
              subType: 'credit_card',
              balanceCents: -500,
              creditLimitCents: 3_000_000,
            },
          ],
        },
        vault.accounts,
        ['截圖 1'],
      );
      expect(standalone.drafts[0]!.name).not.toContain('4123');
      expect(standalone.drafts[0]!.balanceCents).toBe(0);
    });

    it('ScreenshotAccountSetupPanel 靜態檢查：提供去敏文字 AI 兜底按鈕與用戶批准本機規則 UI', () => {
      const src = readFileSync(
        resolve(__dirname, '../src/components/ScreenshotAccountSetupPanel.tsx'),
        'utf8',
      );
      expect(src).toContain('絕不傳原圖');
      expect(src).toContain('批准加入本機規則庫');
      expect(src).toContain('parseRedactedAccountScreenshotsWithByokAi');
      expect(src).toContain('saveApprovedScreenshotRule');
    });
  });
});

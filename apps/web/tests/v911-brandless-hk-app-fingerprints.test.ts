import { beforeEach, describe, expect, it } from 'vitest';
import { detectHkAppHomeScreenFingerprint } from '@ledgerflow/shared';
import { parseAccountBalancesFromOcrText } from '../src/lib/account-screenshot-init';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';

describe('v9.11 Brandless HK App Home-Screen UI Fingerprints & Promo Guards', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  const cases = [
    {
      title: 'WeChat Pay HK',
      ocr: [
        '錢 包',
        '零 錢',
        'HK$328.40',
        '生 活 繳 費  跨 境 遊  電 子 利 是',
        '信 用 卡 還 款',
        '立 減 金 HK$20',
      ].join('\n'),
      expectedName: 'WeChat Pay HK',
      expectedKey: 'wechat_pay_hk',
      expectedSubType: 'ewallet',
      expectedCents: 32_840,
      checkLocalOcr: true,
    },
    {
      title: '八達通 Octopus',
      ocr: [
        '好 賞 嘟',
        '可 用 餘 額',
        'HK$186.20',
        '可 領 取 補 貼 HK$215.40',
        '公 共 交 通 費 用 補 貼',
        '自 動 增 值',
      ].join('\n'),
      expectedName: '八達通',
      expectedKey: 'octopus',
      expectedSubType: 'octopus',
      expectedCents: 18_620,
      expectedAction: 'update' as const,
      checkLocalOcr: true,
    },
    {
      title: 'HSBC HK',
      ocr: [
        '卓 越 理 財',
        '綜 合 理 財 總 值',
        'HK$125,400.00',
        '獎 賞 錢 $128',
        '分 期 萬 應 錢 高 達 HK$500,000',
      ].join('\n'),
      expectedName: 'HSBC 滙豐',
      expectedKey: 'hsbc',
      expectedSubType: 'bank',
      expectedCents: 12_540_000,
    },
    {
      title: '中銀香港 BOCHK',
      ocr: [
        '智 盈 理 財',
        '賬 戶 概 覽',
        '港 元 儲 蓄',
        '可 用 餘 額 HK$68,920.50',
        '易 達 錢 高 達 HK$300,000',
      ].join('\n'),
      expectedName: '中銀香港 BOC',
      expectedKey: 'bochk',
      expectedSubType: 'bank',
      expectedCents: 6_892_050,
    },
    {
      title: '恒生銀行 Hang Seng',
      ocr: [
        '優 進 理 財',
        '總 存 款',
        'HK$42,100.00',
        '+FUN Dollars $350',
        '卡 數 一 筆 清 高 達 HK$200,000',
      ].join('\n'),
      expectedName: '恒生銀行',
      expectedKey: 'hang_seng',
      expectedSubType: 'bank',
      expectedCents: 4_210_000,
    },
    {
      title: 'ZA Bank',
      ocr: [
        '錢 罌',
        '活 期 寶',
        '總 餘 額',
        'HK$19,850.00',
        'ZA Coin 12,300',
        '百 萬 勁 抽 HK$1,000,000',
      ].join('\n'),
      expectedName: 'ZA Bank',
      expectedKey: 'za_bank',
      expectedSubType: 'bank',
      expectedCents: 1_985_000,
    },
    {
      title: 'Mox Bank',
      ocr: [
        '目 標 戶 口',
        '每 日 派 息',
        '總 結 餘',
        'HK$33,600.00',
        '推 薦 獎 賞 HK$400',
      ].join('\n'),
      expectedName: 'Mox Bank',
      expectedKey: 'mox',
      expectedSubType: 'bank',
      expectedCents: 3_360_000,
    },
  ];

  for (const c of cases) {
    it(`detects brandless ${c.title} home screen accurately and ignores promo traps`, async () => {
      const vault = await loadVault();
      const res = parseAccountBalancesFromOcrText(c.ocr, {
        sourceLabel: `${c.title} 截圖`,
        existingAccounts: vault.accounts,
      });

      expect(res.drafts).toHaveLength(1);
      expect(res.drafts[0]?.name).toBe(c.expectedName);
      expect(res.drafts[0]?.institutionKey).toBe(c.expectedKey);
      expect(res.drafts[0]?.kind).toBe('asset');
      expect(res.drafts[0]?.subType).toBe(c.expectedSubType);
      expect(res.drafts[0]?.balanceCents).toBe(c.expectedCents);
      if (c.expectedAction) {
        expect(res.drafts[0]?.action).toBe(c.expectedAction);
      }

      if (c.checkLocalOcr) {
        const categories = vault.accounts
          .filter((a) => a.kind === 'expense' && a.isActive)
          .map((a) => ({ id: a.id, name: a.name }));
        const ocrDraft = parseHkReceiptOrScreenshotOcrText(c.ocr, {
          receiptKey: `v911-${c.expectedKey}`,
          categories,
          accounts: vault.accounts,
          merchantRules: vault.merchantRules,
        });
        expect(ocrDraft.accountHint).toBe(c.expectedName);
        expect(ocrDraft.amountCents).toBe(c.expectedCents);
      }
    });
  }

  it('returns null for generic unrelated text (false-positive guard)', () => {
    expect(detectHkAppHomeScreenFingerprint('普通備忘錄\n總餘額 HK$100.00')).toBeNull();
  });
});

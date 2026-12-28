import { beforeEach, describe, expect, it } from 'vitest';
import {
  HK_INSTITUTIONS,
  doesAccountMatchInstitutionKey,
  getHkInstitutionByKey,
  inferInstitutionKeyFromText,
} from '@ledgerflow/shared';
import {
  applyScreenshotAccountSetupBatch,
  parseAccountBalancesFromOcrText,
} from '../src/lib/account-screenshot-init';
import { localCreateAccount, localUpdateAccount } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { detectBankHint, findExactAccountForHint } from '../src/lib/pdf-statement';

describe('v9.8 HK Institutions Registry & Persistent institutionKey Rename Alignment', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('preserves institutionKey when starter PayMe is renamed and aligns screenshot OCR updates', async () => {
    const initialVault = await loadVault();
    const payme = initialVault.accounts.find((a) => a.name === 'PayMe');
    expect(payme).toBeDefined();
    expect(payme?.institutionKey).toBe('payme');

    const { account: renamed } = await localUpdateAccount(payme!.id, {
      name: '買餸日常錢包',
    });
    expect(renamed.name).toBe('買餸日常錢包');
    expect(renamed.institutionKey).toBe('payme');

    const afterVault = await loadVault();
    const { drafts } = parseAccountBalancesFromOcrText('PayMe\n銀包餘額 HK$88.50', {
      sourceLabel: 'PayMe 截圖',
      existingAccounts: afterVault.accounts,
    });

    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.action).toBe('update');
    expect(drafts[0]?.matchedAccountId).toBe(payme!.id);
    expect(drafts[0]?.institutionKey).toBe('payme');
    expect(drafts[0]?.balanceCents).toBe(8_850);
  });

  it('keeps HSBC statement alignment intact after renaming HSBC One to a custom nickname', async () => {
    const { account: created } = await localCreateAccount({
      name: 'HSBC One',
      kind: 'asset',
      subType: 'bank',
      currency: 'HKD',
      icon: '🏦',
      initialBalanceCents: 100_000,
    });
    expect(created.institutionKey).toBe('hsbc');

    const { account: renamed } = await localUpdateAccount(created.id, {
      name: '出糧主戶口',
    });
    expect(renamed.name).toBe('出糧主戶口');
    expect(renamed.institutionKey).toBe('hsbc');

    const vault = await loadVault();
    const matched = findExactAccountForHint('HSBC 滙豐', vault.accounts);
    expect(matched?.id).toBe(created.id);
    expect(matched?.name).toBe('出糧主戶口');
  });

  it('updates renamed AlipayHK account via batch screenshot setup instead of creating a duplicate', async () => {
    const { account: alipay } = await localCreateAccount({
      name: 'AlipayHK',
      kind: 'asset',
      subType: 'ewallet',
      currency: 'HKD',
      icon: '💙',
      initialBalanceCents: 1_000,
    });
    expect(alipay.institutionKey).toBe('alipayhk');

    await localUpdateAccount(alipay.id, { name: '老婆零用錢包' });
    const beforeVault = await loadVault();
    const countBefore = beforeVault.accounts.filter((a) => a.kind === 'asset').length;

    const { drafts } = parseAccountBalancesFromOcrText('AlipayHK\nAlipayHK 餘額 HK$47.00', {
      sourceLabel: 'AlipayHK 截圖',
      existingAccounts: beforeVault.accounts,
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.action).toBe('update');
    expect(drafts[0]?.matchedAccountId).toBe(alipay.id);

    await applyScreenshotAccountSetupBatch(drafts, beforeVault.accounts);
    const afterVault = await loadVault();
    const countAfter = afterVault.accounts.filter((a) => a.kind === 'asset').length;
    expect(countAfter).toBe(countBefore);

    const updated = afterVault.accounts.find((a) => a.id === alipay.id);
    expect(updated?.name).toBe('老婆零用錢包');
    expect(updated?.institutionKey).toBe('alipayhk');
  });

  it('supports explicit institutionKey assignment and parent-child matching', () => {
    const redCard = {
      id: 'acc-red',
      name: '日常網購卡',
      kind: 'liability' as const,
      subType: 'credit_card' as const,
      currency: 'HKD',
      icon: '💳',
      institutionKey: 'hsbc_red',
      isArchived: false,
      sortOrder: 0,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };
    expect(doesAccountMatchInstitutionKey(redCard, 'hsbc_red')).toBe(true);
    expect(doesAccountMatchInstitutionKey(redCard, 'hsbc')).toBe(false);
    expect(doesAccountMatchInstitutionKey(redCard, 'hsbc', { allowParentFallback: true })).toBe(true);
    expect(doesAccountMatchInstitutionKey(redCard, 'bochk', { allowParentFallback: true })).toBe(false);
    expect(getHkInstitutionByKey('mox')?.group).toBe('digital_bank');
    expect(HK_INSTITUTIONS.filter((r) => r.group === 'digital_bank')).toHaveLength(8);
  });

  it('detects comprehensive HK banks, digital banks, e-wallets, credit cards, and brokers', () => {
    const cases: Array<[string, string]> = [
      ['Tap & Go 拍住賞 Monthly Statement', 'Tap & Go 拍住賞'],
      ['BoC Pay 消費記錄', 'BoC Pay'],
      ['TNG Wallet Statement', 'TNG 錢包'],
      ['雲閃付 UnionPay HK Transaction', '雲閃付 UnionPay'],
      ['工銀亞洲 ICBC (Asia) e-Statement', '工銀亞洲 ICBC'],
      ['建行亞洲 CCB (Asia) Consolidated Statement', '建行亞洲 CCB'],
      ['信銀國際 CNCBI e-Statement', '信銀國際 CNCBI'],
      ['招商永隆銀行 Wing Lung Statement', '招商永隆銀行'],
      ['大新銀行 Dah Sing Bank Statement', '大新銀行 Dah Sing'],
      ['華僑銀行 OCBC Hong Kong Statement', '華僑銀行 OCBC'],
      ['創興銀行 Chong Hing Bank Statement', '創興銀行 Chong Hing'],
      ['上海商業銀行 Shacom Statement', '上海商業銀行 Shacom'],
      ['富邦銀行 Fubon Bank Statement', '富邦銀行 Fubon'],
      ['南洋商業銀行 NCB Statement', '南洋商業銀行 NCB'],
      ['大眾銀行 Public Bank Statement', '大眾銀行 Public Bank'],
      ['交通銀行香港 BoCom Statement', '交通銀行香港 BoCom'],
      ['集友銀行 Chiyu Bank Statement', '集友銀行 Chiyu'],
      ['富融銀行 Fusion Bank Statement', '富融銀行 Fusion'],
      ['螞蟻銀行 Ant Bank Statement', '螞蟻銀行 Ant Bank'],
      ['sim Credit Card Monthly Statement', 'sim Credit Card'],
      ['長橋證券 Longbridge Statement', '長橋證券'],
      ['微牛 Webull HK Statement', '微牛 Webull'],
    ];

    for (const [sample, expectedLabel] of cases) {
      const detected = detectBankHint(sample);
      expect(detected, `Failed detectBankHint for: ${sample}`).toBe(expectedLabel);
      const key = inferInstitutionKeyFromText(sample);
      expect(key, `Failed inferInstitutionKeyFromText for: ${sample}`).toBeTruthy();
    }
  });

  it('isolates Ant Bank shortcut icon on AlipayHK home screen while matching explicit Ant Bank statements', async () => {
    const vault = await loadVault();
    const alipayHomeOcr = [
      '21:37 5G 36',
      '總餘額 HKD',
      '47.00',
      '昨日收益 + 0.00',
      'AlipayHK 餘額 | Ant Bank 活期',
      '47.00 | 0.00',
      '繳費服務 匯款 A+ Rewards 旅行+ 螞蟻銀行',
      '信用卡還款 淘寶 Apple Pay 北上消費 查看全部',
      'HKD10優惠券',
    ].join('\n');

    const { drafts } = parseAccountBalancesFromOcrText(alipayHomeOcr, {
      sourceLabel: 'AlipayHK 首頁',
      existingAccounts: vault.accounts,
    });
    expect(drafts.some((d) => d.institutionKey === 'ant_bank')).toBe(false);
    expect(drafts.some((d) => d.institutionKey === 'alipayhk' && d.balanceCents === 4_700)).toBe(true);

    expect(detectBankHint('Ant Bank Statement')).toBe('螞蟻銀行 Ant Bank');
  });
});

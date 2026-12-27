import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyScreenshotAccountSetupBatch,
  parseAccountBalancesFromOcrText,
  parseMultipleAccountScreenshots,
} from '../src/lib/account-screenshot-init';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

describe('v8.5 Screenshot Onboarding Auto-Account Setup', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('Test 1: parses multi-account HK bank overview screenshot (HSBC One + Time Deposit + HSBC Red Card)', async () => {
    const vault = await loadVault();
    const rawOcr = [
      '19:28 98%',
      'HSBC 滙豐',
      '戶口號碼: 123-456789-833',
      'HSBC One 港元儲蓄戶口',
      '可用餘額',
      'HK$25,680.50',
      '定期存款',
      'HK$100,000.00',
      'HSBC Red 信用卡',
      '信用額度 HK$50,000',
      '現時結欠 HK$4,280.00',
      '可用信用額 HK$45,720.00',
      '最低還款額 HK$200.00',
    ].join('\n');

    const { drafts, redactedText } = parseAccountBalancesFromOcrText(rawOcr, {
      sourceLabel: '截圖 1',
      existingAccounts: vault.accounts,
    });

    expect(drafts).toHaveLength(3);

    const savings = drafts.find((d) => d.subType === 'bank')!;
    expect(savings.name).toContain('HSBC');
    expect(savings.balanceCents).toBe(2_568_050);
    expect(savings.action).toBe('create');
    expect(savings.confidence).toBe('high');

    const td = drafts.find((d) => d.subType === 'time_deposit')!;
    expect(td.name).toContain('HSBC');
    expect(td.balanceCents).toBe(10_000_000);

    const card = drafts.find((d) => d.subType === 'credit_card')!;
    expect(card.kind).toBe('liability');
    expect(card.name).toBe('HSBC Red 信用卡');
    expect(card.balanceCents).toBe(428_000);
    expect(card.creditLimitCents).toBe(5_000_000);
    expect(card.availableCreditCents).toBe(4_572_000);
    expect(card.confidence).toBe('high');

    // PII scrubbed cleanly
    expect(redactedText.text).not.toContain('123-456789-833');
    expect(redactedText.redactions).toBeGreaterThan(0);
    expect(savings.redactedSnippet).not.toContain('123-456789-833');
  });

  it('Test 2: derives used credit balance from Credit Limit minus Available Credit when explicit balance missing', async () => {
    const vault = await loadVault();
    const rawOcr = [
      'Mox Credit',
      '信用額度 HK$80,000.00',
      '可用信用額 HK$67,500.00',
    ].join('\n');

    const { drafts } = parseAccountBalancesFromOcrText(rawOcr, {
      sourceLabel: '截圖 1',
      existingAccounts: vault.accounts,
    });

    expect(drafts).toHaveLength(1);
    const card = drafts[0]!;
    expect(card.kind).toBe('liability');
    expect(card.name).toBe('Mox Credit');
    expect(card.creditLimitCents).toBe(8_000_000);
    expect(card.availableCreditCents).toBe(6_750_000);
    expect(card.balanceCents).toBe(1_250_000);
    expect(card.derivedFromLimitMinusAvailable).toBe(true);
    expect(card.confidence).toBe('medium');
    expect(card.warnings.length).toBeGreaterThan(0);
  });

  it('Test 3: never copies Credit Limit into used debt balance when only limit is shown', async () => {
    const vault = await loadVault();
    const rawOcr = [
      'ZA Card',
      '信用額度 HK$50,000',
    ].join('\n');

    const { drafts } = parseAccountBalancesFromOcrText(rawOcr, {
      sourceLabel: '截圖 1',
      existingAccounts: vault.accounts,
    });

    expect(drafts).toHaveLength(1);
    const card = drafts[0]!;
    expect(card.balanceCents).toBe(0);
    expect(card.creditLimitCents).toBe(5_000_000);
    expect(card.confidence).toBe('low');
    expect(card.warnings.length).toBeGreaterThan(0);
  });

  it('Test 4: matches existing wallets (PayMe/八達通) to update, creates new accounts (AlipayHK/BOC card), and redacts all PII', async () => {
    const vault = await loadVault();
    const res = parseMultipleAccountScreenshots(
      [
        {
          sourceLabel: '截圖 1',
          rawText: 'PayMe\n餘額 HK$348.50',
        },
        {
          sourceLabel: '截圖 2',
          rawText: '八達通 Octopus\n餘額 HK$215.20',
        },
        {
          sourceLabel: '截圖 3',
          rawText: 'AlipayHK\n可用餘額 HK$1,280.00',
        },
        {
          sourceLabel: '截圖 4',
          rawText: [
            '中銀Chill Platinum Mastercard (5520********0017)',
            '戶口號碼: 012-875-1-012345-6',
            'HKID A123456(7)',
            'Flat A 12/F Happy Court, Kowloon',
            '現時結欠 HK$3,474.50',
            '信用額度 HK$60,000',
          ].join('\n'),
        },
      ],
      vault.accounts,
    );

    expect(res.originalImagesDiscarded).toBe(true);
    expect(res.drafts).toHaveLength(4);

    const payme = res.drafts.find((d) => d.name === 'PayMe')!;
    expect(payme.action).toBe('update');
    expect(payme.matchedAccountId).toBe(vault.accounts.find((a) => a.name === 'PayMe')!.id);
    expect(payme.balanceCents).toBe(34_850);

    const octopus = res.drafts.find((d) => d.name === '八達通')!;
    expect(octopus.action).toBe('update');
    expect(octopus.balanceCents).toBe(21_520);

    const alipay = res.drafts.find((d) => d.name === 'AlipayHK')!;
    expect(alipay.action).toBe('create');
    expect(alipay.balanceCents).toBe(128_000);

    const bocCard = res.drafts.find((d) => d.kind === 'liability')!;
    expect(bocCard.action).toBe('create');
    expect(bocCard.name).toBe('中銀 Chill Platinum');
    expect(bocCard.name).not.toContain('5520');
    expect(bocCard.balanceCents).toBe(347_450);
    expect(bocCard.creditLimitCents).toBe(6_000_000);

    const bocRedacted = res.redactedTexts[3]!.text;
    expect(bocRedacted).not.toContain('5520********0017');
    expect(bocRedacted).not.toContain('012-875-1-012345-6');
    expect(bocRedacted).not.toContain('A123456(7)');
    expect(bocRedacted).not.toContain('Happy Court');
  });

  it('Test 5: deduplicates and merges complementary credit card screenshots across a batch', async () => {
    const vault = await loadVault();
    const res = parseMultipleAccountScreenshots(
      [
        {
          sourceLabel: '截圖 1',
          rawText: 'Mox Credit\n信用額度 HK$80,000',
        },
        {
          sourceLabel: '截圖 2',
          rawText: 'Mox Credit\n現時結欠 HK$6,500.00',
        },
      ],
      vault.accounts,
    );

    expect(res.drafts).toHaveLength(1);
    expect(res.drafts[0]!.creditLimitCents).toBe(8_000_000);
    expect(res.drafts[0]!.balanceCents).toBe(650_000);
    expect(res.drafts[0]!.confidence).toBe('high');
    expect(res.drafts[0]!.sourceLabel).toContain('截圖 1');
    expect(res.drafts[0]!.sourceLabel).toContain('截圖 2');
  });

  it('Test 6: applies batch to vault, locks balance anchors so historical backfill preserves current balances, and keeps double-entry healthy', async () => {
    const vault0 = await loadVault();
    const parsed = parseMultipleAccountScreenshots(
      [
        { sourceLabel: '截圖 1', rawText: 'PayMe\n餘額 HK$500.00' },
        { sourceLabel: '截圖 2', rawText: 'AlipayHK\n可用餘額 HK$1,200.00' },
        {
          sourceLabel: '截圖 3',
          rawText: '中銀Chill Platinum\n現時結欠 HK$2,000.00\n信用額度 HK$40,000',
        },
      ],
      vault0.accounts,
    );

    const applied = await applyScreenshotAccountSetupBatch(parsed.drafts, vault0.accounts);
    expect(applied.createdCount).toBe(2);
    expect(applied.updatedCount).toBe(1);
    expect(applied.lockedCount).toBe(3);

    const v1 = await loadVault();
    expect(inspectVaultIntegritySync(v1, 0).status).toBe('healthy');
    expect(v1.accounts.find((a) => a.name === 'PayMe')!.balanceCents).toBe(50_000);
    const alipay = v1.accounts.find((a) => a.name === 'AlipayHK')!;
    expect(alipay.balanceCents).toBe(120_000);
    const bocCard = v1.accounts.find((a) => a.name === '中銀 Chill Platinum')!;
    expect(bocCard.balanceCents).toBe(200_000);
    expect(bocCard.creditLimitCents).toBe(4_000_000);

    // 補錄更早的歷史支出（不應改動鎖定後的現時 AlipayHK 餘額 HK$1,200）
    const food = v1.accounts.find((a) => a.name === '餐飲')!;
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '舊收據茶餐廳',
      amountCents: 6_800,
      accountId: alipay.id,
      expenseAccountId: food.id,
      occurredAt: '2026-11-15T12:00:00+08:00',
    });

    const v2 = await loadVault();
    expect(inspectVaultIntegritySync(v2, 0).status).toBe('healthy');
    expect(v2.accounts.find((a) => a.id === alipay.id)!.balanceCents).toBe(120_000);
  });

  it('Test 7: ignores AlipayHK home-screen promo banners (HKD10優惠券, 銀聯10倍分) and shortcuts (信用卡還款, 螞蟻銀行), extracting AlipayHK HK$47.00 asset', async () => {
    const vault = await loadVault();
    const rawOcr = [
      '21:37 5G 36',
      '查年度賬單拎福利',
      '理財 | 本港生活 | 北上消費',
      '銀聯：學費10倍分',
      '總餘額 HKD',
      '入錢',
      '47.00',
      '昨日收益 + 0.00',
      'A. Point',
      '492',
      'AlipayHK 餘額',
      'Ant Bank 活期',
      '47.00',
      '0.00',
      '繳費服務 匯款 A+ Rewards 旅行+ 螞蟻銀行',
      '信用卡還款 淘寶 Apple Pay 北上消費 查看全部',
      'HKD10優惠券',
      '中移動用戶專屬',
      '立即領取 >',
      'HKD 10',
      '為你推薦',
      '全部 購買禮券 兌換禮券 領取禮券',
      '-$25',
      '交通',
      '過數 掃描 收/付款 交通 我的',
    ].join('\n');

    const { drafts } = parseAccountBalancesFromOcrText(rawOcr, {
      sourceLabel: 'AlipayHK 截圖',
      existingAccounts: vault.accounts,
    });

    expect(drafts).toHaveLength(1);
    const alipay = drafts[0]!;
    expect(alipay.name).toBe('AlipayHK');
    expect(alipay.kind).toBe('asset');
    expect(alipay.subType).toBe('ewallet');
    expect(alipay.balanceCents).toBe(4_700);
    expect(alipay.confidence).toBe('high');
  });

  it('Test 8: handles garbled AlipayHK balance label and separate HKD 10 coupon line without turning into $10 credit card', async () => {
    const vault = await loadVault();
    const rawOcr = [
      '信用卡還款',
      '銀聯：學費10倍分',
      'HKD 10',
      '優惠券',
      '中移動用戶專屬',
      '47.00',
      'AlipayHK',
      '螞蟻銀行',
    ].join('\n');

    const { drafts } = parseAccountBalancesFromOcrText(rawOcr, {
      sourceLabel: 'AlipayHK 截圖 2',
      existingAccounts: vault.accounts,
    });

    expect(drafts).toHaveLength(1);
    const alipay = drafts[0]!;
    expect(alipay.name).toBe('AlipayHK');
    expect(alipay.kind).toBe('asset');
    expect(alipay.subType).toBe('ewallet');
    expect(alipay.balanceCents).toBe(4_700);
    expect(alipay.confidence).not.toBe('low');
  });
});

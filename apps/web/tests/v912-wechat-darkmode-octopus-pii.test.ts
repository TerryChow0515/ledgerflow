import { beforeEach, describe, expect, it } from 'vitest';
import { detectHkAppHomeScreenFingerprint } from '@ledgerflow/shared';
import { parseAccountBalancesFromOcrText } from '../src/lib/account-screenshot-init';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  collapseCjkOcrSpaces,
  isDarkModeRgbaPixels,
  parseHkReceiptOrScreenshotOcrText,
} from '../src/lib/local-ocr';
import { redactPiiText } from '../src/lib/pii-redact';

// Verbatim raw output captured from tesseract.js (eng + chi_tra) on the user's real WeChat Pay HK dark-mode services screenshot
const REAL_WECHAT_DARK_SERVICES_OCR = [
  '01:05 ol 68',
  '< 支付 與 服務 Co',
  '生 活 服務',
  '@ 全 回 命',
  'WepPoints 積 分 內 地 遊 電訊 繳費 生 活 繳費',
  'is J [2] sp',
  '優惠 專區 Eo] 內 地 團購 外 賣 拼 多 多 .',
  '限時 推 廣',
  '資金 服務',
  '= [co] = |',
  '轉 數 快 跨 境 匯款 信用 卡 還 款 保險',
  '交通 出 行',
  '台 Le >= :',
  '搭車 碼 滴 滴 出 行 機 票 火車 票 酒店',
].join('\n');

// Verbatim raw output captured from tesseract.js (eng + chi_tra) on the user's real WeChat Pay HK My Balance screenshot
const REAL_WECHAT_MY_BALANCE_OCR = [
  '01:04 ol 人 2',
  'X _-',
  '我 的 餘額',
  'HKS0 00',
  '收 款 賬戶',
  '5 轉 數 快 收 款 賬戶',
  '( ® ws)',
  '餘額 明細 身份 認證',
].join('\n');

describe('v9.12 Real WeChat Pay HK OCR (Dark Mode + HKS0 00 + SVF) & Octopus/BOCHK PII Redaction', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('Test 1: parses real WeChat Pay HK 我的餘額 OCR (HKS0 00 typo) as WeChat Pay HK HK$0.00', async () => {
    expect(collapseCjkOcrSpaces('HKS0 00')).toBe('HK$0.00');
    expect(collapseCjkOcrSpaces('HKS 47.00')).toBe('HK$47.00');
    expect(collapseCjkOcrSpaces('HK$128 50')).toBe('HK$128.50');

    const vault = await loadVault();
    const initRes = parseAccountBalancesFromOcrText(REAL_WECHAT_MY_BALANCE_OCR, {
      sourceLabel: 'WeChat 我的餘額',
      existingAccounts: vault.accounts,
    });

    expect(initRes.drafts).toHaveLength(1);
    expect(initRes.drafts[0]?.name).toBe('WeChat Pay HK');
    expect(initRes.drafts[0]?.institutionKey).toBe('wechat_pay_hk');
    expect(initRes.drafts[0]?.kind).toBe('asset');
    expect(initRes.drafts[0]?.subType).toBe('ewallet');
    expect(initRes.drafts[0]?.balanceCents).toBe(0);
    expect(initRes.drafts[0]?.confidence).toBe('high');

    const categories = vault.accounts
      .filter((a) => a.kind === 'expense' && a.isActive)
      .map((a) => ({ id: a.id, name: a.name }));
    const ocrDraft = parseHkReceiptOrScreenshotOcrText(REAL_WECHAT_MY_BALANCE_OCR, {
      receiptKey: 'real-wechat-balance',
      categories,
      accounts: vault.accounts,
      merchantRules: vault.merchantRules,
    });
    expect(ocrDraft.accountHint).toBe('WeChat Pay HK');
    expect(ocrDraft.amountCents).toBe(0);
  });

  it('Test 2: parses real WeChat Pay HK Dark Mode 支付與服務 OCR without turning 信用卡還款 into a credit card', async () => {
    const vault = await loadVault();
    const rawRes = parseAccountBalancesFromOcrText(REAL_WECHAT_DARK_SERVICES_OCR, {
      sourceLabel: 'WeChat 深色服務頁',
      existingAccounts: vault.accounts,
    });
    expect(rawRes.drafts).toHaveLength(1);
    expect(rawRes.drafts[0]?.name).toBe('WeChat Pay HK');
    expect(rawRes.drafts[0]?.institutionKey).toBe('wechat_pay_hk');
    expect(rawRes.drafts[0]?.kind).toBe('asset');
    expect(rawRes.drafts[0]?.subType).toBe('ewallet');
    expect(rawRes.drafts[0]?.balanceCents).toBe(0);

    const invertedOcr = [
      '< 支付 與 服務',
      '收 付 款  餘 額  銀 行 卡',
      'HK$128.50',
      '生 活 服務',
      'WepPoints 積 分 內 地 遊 電訊 繳費 生 活 繳費',
      '信 用 卡 還 款',
    ].join('\n');
    const invRes = parseAccountBalancesFromOcrText(invertedOcr, {
      sourceLabel: 'WeChat 反白服務頁',
      existingAccounts: vault.accounts,
    });
    expect(invRes.drafts).toHaveLength(1);
    expect(invRes.drafts[0]?.institutionKey).toBe('wechat_pay_hk');
    expect(invRes.drafts[0]?.balanceCents).toBe(12_850);
    expect(invRes.drafts[0]?.confidence).toBe('high');
  });

  it('Test 3: recognizes official HKMA SVF licence codes cleanly', () => {
    expect(detectHkAppHomeScreenFingerprint('儲值支付工具牌照號碼：SVF0005')?.key).toBe('wechat_pay_hk');
    expect(detectHkAppHomeScreenFingerprint('SVF0001')?.key).toBe('octopus');
    expect(detectHkAppHomeScreenFingerprint('SVF0002')?.key).toBe('tap_and_go');
    expect(detectHkAppHomeScreenFingerprint('SVF0004')?.key).toBe('alipayhk');
    expect(detectHkAppHomeScreenFingerprint('SVF0020')?.key).toBe('payme');
  });

  it('Test 4: redacts Octopus card numbers and spaced BOCHK account numbers without touching amounts', async () => {
    const oct1 = redactPiiText('八達通號碼：12345678(9) 可用餘額 HK$186.20');
    expect(oct1.text).not.toContain('12345678');
    expect(oct1.text).toContain('[OCTOPUS_NO]');
    expect(oct1.text).toContain('HK$186.20');

    const oct2 = redactPiiText('成人八達通 8765 4321（2） 餘額 HK$52.30');
    expect(oct2.text).not.toContain('8765');
    expect(oct2.text).toContain('[OCTOPUS_NO]');
    expect(oct2.text).toContain('HK$52.30');

    const boc = redactPiiText('中銀香港 012 875 1 012345 6 港元儲蓄 HK$25,000.00');
    expect(boc.text).not.toContain('012345');
    expect(boc.text).toContain('[ACCT]');
    expect(boc.text).toContain('HK$25,000.00');

    const vault = await loadVault();
    const res = parseAccountBalancesFromOcrText('八達通 12345678(9)\n可用餘額 HK$186.20', {
      sourceLabel: '八達通截圖',
      existingAccounts: vault.accounts,
    });
    expect(res.drafts[0]?.name).toBe('八達通');
    expect(res.drafts[0]?.balanceCents).toBe(18_620);
    expect(res.redactedText.text).not.toContain('12345678');
    expect(res.redactedText.text).toContain('[OCTOPUS_NO]');
    expect(res.redactedText.redactions).toBeGreaterThanOrEqual(1);
  });

  it('Test 5: detects dark-mode RGBA buffers accurately via luminance helper', () => {
    const dark = new Uint8ClampedArray(16 * 4);
    const light = new Uint8ClampedArray(16 * 4);
    for (let i = 0; i < 16; i += 1) {
      dark[i * 4] = 0x11;
      dark[i * 4 + 1] = 0x11;
      dark[i * 4 + 2] = 0x11;
      dark[i * 4 + 3] = 255;

      light[i * 4] = 0xf5;
      light[i * 4 + 1] = 0xf5;
      light[i * 4 + 2] = 0xf7;
      light[i * 4 + 3] = 255;
    }
    expect(isDarkModeRgbaPixels(dark)).toBe(true);
    expect(isDarkModeRgbaPixels(light)).toBe(false);
  });
});

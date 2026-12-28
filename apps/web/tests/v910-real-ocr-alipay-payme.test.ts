import { beforeEach, describe, expect, it } from 'vitest';
import {
  parseAccountBalancesFromOcrText,
  parseMultipleAccountScreenshots,
} from '../src/lib/account-screenshot-init';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';

// Verbatim raw output captured from tesseract.js (eng + chi_tra) on the user's real AlipayHK screenshot
const REAL_ALIPAY_OCR = [
  '21:37 \\ 56 o/',
  'Q 查 年 度 賬單 拎 福利 ) & =',
  'x /',
  '理財 本 港 生 活 北上 消費',
  '銀聯 : 學 費 10 倍 分',
  '總 餘額 HKD ©',
  '47.00',
  '昨日 收益',
  'A. Point AlipayHK 餘額 | Ant Bank 活期',
  '492 47.00 0.00',
  '= 8 & x',
  'WEEE 匯款  A+ Hewards 旅行 + 螞蟻 銀行',
  'X [1]',
  '全 © = ® 站',
  '信用 卡 還 款 9H 。 Apple Pay 北上 消費 查看 全 部',
  'PNA D10ze: J',
  'JOP 中 移動 用 戶 專屬 I % 4/93',
  '% ae Ll',
  '\\ a - a 角',
  '為 你 推 薦',
  '(ew) 購買 禮券  smms 領取 禮券',
  '[aun ON A',
  '7, ay /',
  '® 5 <q 8',
  '過 數 掃描 收 / 付 款 交通 我 的',
].join('\n');

// Verbatim raw output captured from tesseract.js (eng + chi_tra) on the user's real PayMe screenshot
const REAL_PAYME_OCR = [
  '00:45 “TD',
  '+ 一 g',
  '總 結餘',
  '港幣 0.00 ~',
  '傅 港幣 錢包 港幣 0.00',
  '快捷 功能',
  '只 ram',
  '時 ®&@ [fF',
  '過 數 收 款 利 是 掃描',
  '+ $',
  '© © F @',
  '增值 WEEE REAR 策劃 人 生',
  '消費 賺 回 贈',
  'ZEEE',
  '區 三 Go) SS ACP C8 LL ob 人',
  'B12 ERB 205% » as',
  'I RCHKD 10 愈',
  '穩定 幣 券 ! oa',
  '8 2 人 @',
  '主 頁 Ak AEH a 我 的 賬',
].join('\n');

describe('v9.10 Real Tesseract OCR Fixtures (AlipayHK $47.00 & PayMe $0.00)', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('Slice 1: parses real AlipayHK home screen Tesseract output (A. Point + AlipayHK 餘額 on same line) as AlipayHK HK$47.00 ewallet', async () => {
    const vault = await loadVault();
    const categories = vault.accounts
      .filter((a) => a.kind === 'expense' && a.isActive)
      .map((a) => ({ id: a.id, name: a.name }));

    const initRes = parseAccountBalancesFromOcrText(REAL_ALIPAY_OCR, {
      sourceLabel: 'AlipayHK 真實截圖',
      existingAccounts: vault.accounts,
    });

    expect(initRes.drafts).toHaveLength(1);
    expect(initRes.drafts[0]?.name).toBe('AlipayHK');
    expect(initRes.drafts[0]?.kind).toBe('asset');
    expect(initRes.drafts[0]?.subType).toBe('ewallet');
    expect(initRes.drafts[0]?.institutionKey).toBe('alipayhk');
    expect(initRes.drafts[0]?.balanceCents).toBe(4_700);
    expect(initRes.drafts[0]?.confidence).toBe('high');

    const ocrDraft = parseHkReceiptOrScreenshotOcrText(REAL_ALIPAY_OCR, {
      receiptKey: 'real-alipay-47',
      categories,
      accounts: vault.accounts,
      merchantRules: vault.merchantRules,
    });
    expect(ocrDraft.amountCents).toBe(4_700);
    expect(ocrDraft.accountHint).toBe('AlipayHK');
  });

  it('Slice 2: recognizes real PayMe home screen Tesseract output without the word PayMe as PayMe HK$0.00 and ignores RCHKD 10', async () => {
    const vault = await loadVault();
    const categories = vault.accounts
      .filter((a) => a.kind === 'expense' && a.isActive)
      .map((a) => ({ id: a.id, name: a.name }));

    const initRes = parseAccountBalancesFromOcrText(REAL_PAYME_OCR, {
      sourceLabel: 'PayMe 真實截圖',
      existingAccounts: vault.accounts,
    });

    expect(initRes.drafts).toHaveLength(1);
    expect(initRes.drafts[0]?.name).toBe('PayMe');
    expect(initRes.drafts[0]?.kind).toBe('asset');
    expect(initRes.drafts[0]?.subType).toBe('ewallet');
    expect(initRes.drafts[0]?.institutionKey).toBe('payme');
    expect(initRes.drafts[0]?.balanceCents).toBe(0);
    expect(initRes.drafts[0]?.action).toBe('update');
    expect(initRes.drafts[0]?.confidence).toBe('high');

    const ocrDraft = parseHkReceiptOrScreenshotOcrText(REAL_PAYME_OCR, {
      receiptKey: 'real-payme-0',
      categories,
      accounts: vault.accounts,
      merchantRules: vault.merchantRules,
    });
    expect(ocrDraft.accountHint).toBe('PayMe');
    expect(ocrDraft.amountCents).toBe(0);
  });

  it('Slice 2: parses combined batch of real AlipayHK ($47.00) + real PayMe ($0.00) screenshots accurately', async () => {
    const vault = await loadVault();
    const batch = parseMultipleAccountScreenshots(
      [
        { sourceLabel: '截圖 1', rawText: REAL_ALIPAY_OCR },
        { sourceLabel: '截圖 2', rawText: REAL_PAYME_OCR },
      ],
      vault.accounts,
    );

    expect(batch.drafts).toHaveLength(2);
    const alipay = batch.drafts.find((d) => d.institutionKey === 'alipayhk');
    const payme = batch.drafts.find((d) => d.institutionKey === 'payme');

    expect(alipay).toBeDefined();
    expect(alipay?.kind).toBe('asset');
    expect(alipay?.subType).toBe('ewallet');
    expect(alipay?.balanceCents).toBe(4_700);

    expect(payme).toBeDefined();
    expect(payme?.kind).toBe('asset');
    expect(payme?.subType).toBe('ewallet');
    expect(payme?.balanceCents).toBe(0);
    expect(payme?.action).toBe('update');
  });
});

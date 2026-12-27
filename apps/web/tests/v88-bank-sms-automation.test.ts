import { beforeEach, describe, expect, it } from 'vitest';
import {
  parseHkBankSmsBatch,
  parseHkBankSmsMessage,
} from '../src/lib/hk-bank-sms';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  getOrCreateShortcutToken,
  resolveShortcutAutoEntryUrl,
} from '../src/lib/shortcut-auto-entry';

describe('v8.8 Local HK Bank SMS Parser & iOS Message Automation', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('Test 1: strictly rejects OTP, verification codes, and login security alerts', async () => {
    const vault = await loadVault();
    const samples = [
      '【中銀香港】您的一次性密碼為 482913，切勿向他人透露。',
      'HSBC: Your verification code is 993812 for HK$1,200.00 transaction. Do not share this code.',
      'Your OTP for login alert is 654321.',
      '【Mox】您已成功登入帳戶，如非本人操作請立即致電熱線。',
    ];
    for (const s of samples) {
      expect(parseHkBankSmsMessage(s, vault).status).toBe('otp');
    }
  });

  it('Test 2: parses BOCHK, HSBC Red, Mox, PayMe received, AlipayHK, Octopus top-up, and Citi USD SMS', async () => {
    const vault = await loadVault();
    const now = new Date('2026-12-27T04:30:00.000Z');

    const boc = parseHkBankSmsMessage(
      '【中銀香港】您尾號0017的中銀信用卡於2026/12/27 12:30在TAMJAI SAMGOR消費HKD68.00。',
      vault,
      { now },
    );
    expect(boc.status).toBe('ok');
    if (boc.status === 'ok') {
      expect(boc.transaction.txKind).toBe('expense');
      expect(boc.transaction.amountCents).toBe(6_800);
      expect(boc.transaction.merchantName).toContain('TAMJAI SAMGOR');
      expect(boc.transaction.expenseAccountName).toBe('餐飲');
    }

    const hsbc = parseHkBankSmsMessage(
      'HSBC Red Card ending 1234: HKD 128.50 spent at WELLCOME on 27/12/2026.',
      vault,
      { now },
    );
    expect(hsbc.status).toBe('ok');
    if (hsbc.status === 'ok') {
      expect(hsbc.transaction.txKind).toBe('expense');
      expect(hsbc.transaction.amountCents).toBe(12_850);
      expect(hsbc.transaction.merchantName).toBe('WELLCOME');
      expect(hsbc.transaction.expenseAccountName).toBe('日常雜費');
    }

    const payme = parseHkBankSmsMessage(
      'PayMe: You received HK$200.00 from Alex on 27 Dec 2026.',
      vault,
      { now },
    );
    expect(payme.status).toBe('ok');
    if (payme.status === 'ok') {
      expect(payme.transaction.txKind).toBe('income');
      expect(payme.transaction.amountCents).toBe(20_000);
      expect(payme.transaction.suggestedAccountName).toBe('PayMe');
    }

    const alipay = parseHkBankSmsMessage(
      '【AlipayHK】已成功於麥當勞付款HK$42.50。',
      vault,
      { now },
    );
    expect(alipay.status).toBe('ok');
    if (alipay.status === 'ok') {
      expect(alipay.transaction.txKind).toBe('expense');
      expect(alipay.transaction.amountCents).toBe(4_250);
      expect(alipay.transaction.merchantName).toBe('麥當勞');
      expect(alipay.transaction.expenseAccountName).toBe('餐飲');
    }

    const oct = parseHkBankSmsMessage(
      '八達通自動增值 HK$500.00 已完成。',
      vault,
      { now },
    );
    expect(oct.status).toBe('ok');
    if (oct.status === 'ok') {
      expect(oct.transaction.txKind).toBe('transfer');
      expect(oct.transaction.amountCents).toBe(50_000);
      expect(oct.transaction.suggestedCounterAccountId).toBe(
        vault.accounts.find((a) => a.name === '八達通')!.id,
      );
    }

    const citiUsd = parseHkBankSmsMessage(
      'Citi Card: USD 19.99 charged at OPENAI on 27/12/2026.',
      vault,
      { now },
    );
    expect(citiUsd.status).toBe('ok');
    if (citiUsd.status === 'ok') {
      expect(citiUsd.transaction.originalCurrency).toBe('USD');
      expect(citiUsd.transaction.originalAmountCents).toBe(1_999);
      expect(citiUsd.transaction.amountCents).toBeGreaterThan(15_000);
      expect(citiUsd.transaction.merchantName).toBe('OPENAI');
    }
  });

  it('Test 3: scrubs raw card, bank account, and HKID from preview and merchant name', async () => {
    const vault = await loadVault();
    const res = parseHkBankSmsMessage(
      'BOCHK Card 5520********0017 acct 012-875-1-012345-6 HKID A123456(7) at STARBUCKS HKD 45.00',
      vault,
    );
    expect(res.status).toBe('ok');
    if (res.status === 'ok') {
      expect(res.transaction.rawRedactedPreview).not.toContain('5520********0017');
      expect(res.transaction.rawRedactedPreview).not.toContain('012-875-1-012345-6');
      expect(res.transaction.rawRedactedPreview).not.toContain('A123456(7)');
      expect(res.transaction.merchantName).not.toContain('5520');
    }
  });

  it('Test 4: batch parses multi-SMS text, skips OTPs, and flags duplicates against existing vault entries', async () => {
    const vault0 = await loadVault();
    const card = vault0.accounts.find((a) => a.name === '信用卡')!;
    const food = vault0.accounts.find((a) => a.name === '餐飲')!;
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'TAMJAI SAMGOR',
      amountCents: 6_800,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-27T12:00:00+08:00',
    });

    const vault = await loadVault();
    const batch = parseHkBankSmsBatch(
      [
        '【中銀香港】您尾號0017的中銀信用卡於2026/12/27 12:30在TAMJAI SAMGOR消費HKD68.00。',
        '',
        '【AlipayHK】已成功於麥當勞付款HK$42.50。',
        '',
        '【中銀香港】您的一次性密碼為 112233，切勿向他人透露。',
      ].join('\n'),
      vault,
      { now: new Date('2026-12-27T04:30:00.000Z') },
    );

    expect(batch.rows).toHaveLength(2);
    expect(batch.skippedOtpCount).toBe(1);
    const dupRow = batch.rows.find((r) => r.merchantName.includes('TAMJAI'))!;
    expect(dupRow.isDuplicate).toBe(true);
    expect(dupRow.selected).toBe(false);
    const freshRow = batch.rows.find((r) => r.merchantName === '麥當勞')!;
    expect(freshRow.isDuplicate).toBe(false);
    expect(freshRow.selected).toBe(true);
  });

  it('Test 5: resolveShortcutAutoEntryUrl handles &sms= with token guard and blocks OTP SMS completely', async () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };
    try {
      const token = getOrCreateShortcutToken();
      const smsTx = '【AlipayHK】已成功於麥當勞付款HK$42.50。';
      const smsOtp = '【HSBC】您的一次性密碼為 888999，切勿向他人透露。';

      // Without token → needs_confirmation draft (0 entries written)
      const unauth = await resolveShortcutAutoEntryUrl(
        `?auto=1&sms=${encodeURIComponent(smsTx)}`,
      );
      expect(unauth?.mode).toBe('needs_confirmation');
      expect((await loadVault()).entries).toHaveLength(0);

      // OTP SMS even with valid token → ignored (null, 0 entries written)
      const otpRes = await resolveShortcutAutoEntryUrl(
        `?auto=1&token=${encodeURIComponent(token)}&sms=${encodeURIComponent(smsOtp)}`,
      );
      expect(otpRes).toBeNull();
      expect((await loadVault()).entries).toHaveLength(0);

      // Valid token + real SMS → committed cleanly
      const okRes = await resolveShortcutAutoEntryUrl(
        `?auto=1&token=${encodeURIComponent(token)}&sms=${encodeURIComponent(smsTx)}&dedupe=smsshot01`,
      );
      expect(okRes?.mode).toBe('committed');
      const vAfter = await loadVault();
      expect(vAfter.entries).toHaveLength(1);
      expect(vAfter.entries[0]!.amountCents).toBe(4_250);
      expect(vAfter.entries[0]!.merchantName).toBe('麥當勞');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

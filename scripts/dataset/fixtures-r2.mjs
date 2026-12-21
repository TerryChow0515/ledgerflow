/**
 * R2 companion benchmark suites: emails (>=16), pii_samples (>=15), duplicate_pairs (>=16), ai_ocr_fixtures.
 */

const TS_DEC = (day, h = 12, m = 0) => Date.UTC(2026, 11, day, h - 8, m, 0);

function buildEmailFixtures() {
  const mk = (id, from, subject, bodyText, day, expected) => ({
    id, from, subject, bodyText, internalDateMs: TS_DEC(day), expected,
  });
  return [
    mk('email_01_hsbc_tamjai', 'hsbc@notification.hsbc.com.hk', 'HSBC Credit Card Transaction Alert', 'You spent HKD 64.00 at TAMJAI SAMGOR MIXIAN on 03 Dec 2026. Available credit: HKD 45,000.00.', 3, { merchantName: 'TAMJAI SAMGOR MIXIAN', amountCents: 6400, txKind: 'expense', bankHint: 'HSBC 滙豐', category: '餐飲', isPaymentNotice: false }),
    mk('email_02_bochk_chill_hash', 'alerts@bochk.com', '中銀信用卡交易提示', '閣下之中銀Chill卡於 譚仔三哥米線 消費港幣 72.50，可用信用額為港幣 32,000.00。', 4, { merchantName: '譚仔三哥米線', amountCents: 7250, txKind: 'expense', bankHint: '中銀香港 BOC', category: '餐飲', isPaymentNotice: false }),
    mk('email_03_alipayhk_keeta', 'notice@alipayhk.com', 'AlipayHK 付款成功通知', '商戶名稱：AlipayHK*KEETA\n交易金額：HK$ 128.00\n錢包餘額：HK$ 412.00', 5, { merchantName: 'AlipayHK*KEETA', amountCents: 12800, txKind: 'expense', bankHint: 'AlipayHK', category: '餐飲', isPaymentNotice: false }),
    mk('email_04_payme_dinner', 'no-reply@payme.hsbc.com.hk', 'PayMe Payment Sent', 'Payee: CHAN TAI MAN\nAmount: HKD 185.50\nRemaining balance: HKD 1,240.50.', 5, { merchantName: 'CHAN TAI MAN', amountCents: 18550, txKind: 'expense', bankHint: 'PayMe', category: '餐飲', isPaymentNotice: false }),
    mk('email_05_hangseng_parknshop', 'ebanking@hangseng.com', '恒生信用卡簽賬通知', '閣下於 百佳超級市場 簽帳 HKD 218.40。', 6, { merchantName: '百佳超級市場', amountCents: 21840, txKind: 'expense', bankHint: '恒生銀行', category: '日常雜費', isPaymentNotice: false }),
    mk('email_06_sc_mannings', 'alert@sc.com', 'Standard Chartered Card Alert', 'Card ending 6677 used at MANNINGS STORE 104 for HKD 168.00 on 07 Dec 2026.', 7, { merchantName: 'MANNINGS STORE 104', amountCents: 16800, txKind: 'expense', bankHint: '渣打銀行', category: '醫療保健', isPaymentNotice: false }),
    mk('email_07_citi_sushiro', 'alerts@citibank.com.hk', 'Citi Cash Back Transaction', 'Merchant: SUSHIRO HONG KONG\nAmount: HKD 312.00', 8, { merchantName: 'SUSHIRO HONG KONG', amountCents: 31200, txKind: 'expense', bankHint: 'Citi 花旗', category: '餐飲', isPaymentNotice: false }),
    mk('email_08_dbs_spotify', 'alerts@dbs.com.hk', 'DBS Card Spending Alert', 'Spent HKD 68.00 at SPOTIFY HONG KONG on 09 Dec 2026.', 9, { merchantName: 'SPOTIFY HONG KONG', amountCents: 6800, txKind: 'expense', bankHint: 'DBS 星展', category: '娛樂購物', isPaymentNotice: false }),
    mk('email_09_mox_refund', 'support@mox.com', 'Mox Card Refund Credited', 'Merchant: APPLE.COM/BILL\nRefund HKD 68.00 CR has been credited to your Mox account.', 10, { merchantName: 'APPLE.COM/BILL', amountCents: 6800, txKind: 'refund', bankHint: 'Mox Bank', category: '娛樂購物', isPaymentNotice: false }),
    mk('email_10_hsbc_payment_notice', 'hsbc@notification.hsbc.com.hk', 'HSBC Credit Card Payment - Thank You', 'We have received your Payment - Thank You of HKD 2,500.00 CR on 11 Dec 2026.', 11, { merchantName: 'HSBC Credit Card Payment - Thank You', amountCents: 250000, txKind: 'refund', bankHint: 'HSBC 滙豐', category: null, isPaymentNotice: true }),
    mk('email_11_bochk_payment_notice_cn', 'alerts@bochk.com', '中銀信用卡自動轉帳還款通知', '多謝付款：閣下已繳付卡數 HKD 1,800.00。', 12, { merchantName: '中銀信用卡自動轉帳還款通知', amountCents: 180000, txKind: 'expense', bankHint: '中銀香港 BOC', category: null, isPaymentNotice: true }),
    mk('email_12_zabank_salary', 'notice@bank.za.group', 'ZA Bank Salary Deposit', 'Payroll salary received from ACME HK LTD for HKD 32,000.00.', 1, { merchantName: 'ACME HK LTD', amountCents: 3200000, txKind: 'income', bankHint: 'ZA Bank', category: null, isPaymentNotice: false }),
    mk('email_13_bochk_fps_edda', 'alerts@bochk.com', '中銀香港 FPS eDDA 扣帳通知', '收款商戶：FPS ALIPAYHK EDDA\n金額：HKD 500.00', 4, { merchantName: 'FPS ALIPAYHK EDDA', amountCents: 50000, txKind: 'expense', bankHint: '中銀香港 BOC', isGenericFpsTransfer: true, isPaymentNotice: false }),
    mk('email_14_octopus_mtr', 'no-reply@octopus.com.hk', 'Octopus Auto Top-Up Notice', 'Merchant: OCTOPUS AUTO TOPUP\nAmount: HK$ 250.00', 11, { merchantName: 'OCTOPUS AUTO TOPUP', amountCents: 25000, txKind: 'expense', bankHint: '八達通', category: '交通', isPaymentNotice: false }),
    mk('email_15_clp_autopay', 'ebill@clp.com.hk', 'CLP Power Autopay Confirmation', 'Merchant Name: CLP POWER HONG KONG\nAmount: HKD 542.60', 9, { merchantName: 'CLP POWER HONG KONG', amountCents: 54260, txKind: 'expense', bankHint: null, category: '固定訂閱', isPaymentNotice: false }),
    mk('email_16_bochk_hash_prefix', 'alerts@bochk.com', 'BOC Chill Card Alert', 'Spent HKD 126.65 at ##KEETA FOOD HKG on 11 Dec 2026.', 11, { merchantName: 'KEETA FOOD HKG', amountCents: 12665, txKind: 'expense', bankHint: '中銀香港 BOC', category: '餐飲', isPaymentNotice: false }),
    mk('email_17_no_amount_newsletter', 'promo@hsbc.com.hk', 'HSBC Premier Dining Offer', 'Enjoy 15% off dining privileges this December in Hong Kong.', 12, null),
  ];
}

function buildPiiSamples() {
  const s = (id, text, spans, mustPreserveNonPii) => ({ id, text, spans, mustPreserveNonPii });
  return [
    s('pii_01_hkid_single', 'HKID: A123456(7) 03 DEC TAMJAI 64.00', [{ type: 'hkid', raw: 'A123456(7)', placeholder: '[HKID]' }], ['03 DEC', 'TAMJAI', '64.00']),
    s('pii_02_hkid_double_prefix', 'Identity Card: AB654321(A) 05/12/2026 HKD 128.00', [{ type: 'hkid', raw: 'AB654321(A)', placeholder: '[HKID]' }], ['05/12/2026', '128.00']),
    s('pii_03_card_spaces', 'Card 4532 8810 2234 9901 spent 438.90 at HKTVMALL on 06 DEC', [{ type: 'card', raw: '4532 8810 2234 9901', placeholder: '[CARD]' }], ['438.90', 'HKTVMALL', '06 DEC']),
    s('pii_04_card_dashes', 'Card No: 5412-7700-3311-8822 02/12 PARKNSHOP 218.40', [{ type: 'card', raw: '5412-7700-3311-8822', placeholder: '[CARD]' }], ['02/12', 'PARKNSHOP', '218.40']),
    s('pii_05_bochk_account', '01/12 PAYROLL 32000.00 to 012-875-1-012345-6', [{ type: 'account', raw: '012-875-1-012345-6', placeholder: '[ACCT]' }], ['01/12', 'PAYROLL', '32000.00']),
    s('pii_06_hsbc_account', '04/12 CLP POWER 542.60 from 123-456789-833', [{ type: 'account', raw: '123-456789-833', placeholder: '[ACCT]' }], ['04/12', 'CLP POWER', '542.60']),
    s('pii_07_email', 'Send statement to taiman.chan@example.hk for 09 DEC MTR 16.50', [{ type: 'email', raw: 'taiman.chan@example.hk', placeholder: '[EMAIL]' }], ['09 DEC', 'MTR', '16.50']),
    s('pii_08_hk_mobile_852', 'Call +852 9123 4567 re: 07 DEC MANNINGS 168.00', [{ type: 'phone', raw: '+852 9123 4567', placeholder: '[PHONE]' }], ['07 DEC', 'MANNINGS', '168.00']),
    s('pii_09_hk_phone_label', 'Tel: 6234 5678 10/12 NETFLIX 78.00', [{ type: 'phone', raw: '6234 5678', placeholder: '[PHONE]' }], ['10/12', 'NETFLIX', '78.00']),
    s('pii_10_header_name_drop', 'Account Holder: CHAN TAI MAN\n03 DEC TAMJAI 64.00', [{ type: 'name', raw: 'Account Holder: CHAN TAI MAN', placeholder: '[DROPPED_HEADER]' }], ['03 DEC', 'TAMJAI', '64.00']),
    s('pii_11_header_address_drop', 'Address: Flat A, 12/F, Tower 2, Taikoo Shing, Hong Kong\n05 DEC STARBUCKS 45.00', [{ type: 'address', raw: 'Address: Flat A, 12/F, Tower 2, Taikoo Shing, Hong Kong', placeholder: '[DROPPED_HEADER]' }], ['05 DEC', 'STARBUCKS', '45.00']),
    s('pii_12_cn_header_drop', '客戶姓名：陳大文\n通訊地址：九龍旺角彌敦道100號\n2026-12-08 大家樂 49.00', [{ type: 'name', raw: '客戶姓名：陳大文', placeholder: '[DROPPED_HEADER]' }, { type: 'address', raw: '通訊地址：九龍旺角彌敦道100號', placeholder: '[DROPPED_HEADER]' }], ['2026-12-08', '大家樂', '49.00']),
    s('pii_13_fps_id_digits', 'FPS ID 85291234567 paid 2026-12-10 FAIRWOOD 52.00', [{ type: 'fps_id', raw: '85291234567', placeholder: '[ACCT]' }], ['2026-12-10', 'FAIRWOOD', '52.00']),
    s('pii_14_tx_line_with_email_preserved', '12 DEC UBER TRIP HKG 92.40 receipt taiman@example.hk', [{ type: 'email', raw: 'taiman@example.hk', placeholder: '[EMAIL]' }], ['12 DEC', 'UBER TRIP HKG', '92.40']),
    s('pii_15_clean_tx_no_redaction', '14 DEC DON DON DONKI HKG 228.00', [], ['14 DEC', 'DON DON DONKI HKG', '228.00']),
  ];
}

function entry(id, merchantName, amountCents, accountId, occurredAt, createdAt, opts = {}) {
  return {
    id,
    txKind: opts.txKind ?? 'expense',
    merchantName,
    amountCents,
    occurredAt,
    createdAt: createdAt ?? occurredAt,
    receiptKey: opts.receiptKey ?? null,
    note: opts.note ?? null,
    tags: opts.tags ?? [],
    lines: [{ accountId, accountKind: opts.accountKind ?? 'liability' }],
  };
}

function buildDuplicatePairs() {
  return [
    { id: 'dup_01_keeta_same_account', expectedDuplicate: true, entries: [entry('e1', '棋哥燒鵝 (寶文街)', 12665, 'acc_boc', '2026-12-11T12:15:00+08:00', null, { receiptKey: 'rcpt_1' }), entry('e2', 'Keeta', 12665, 'acc_boc', '2026-12-11T12:18:00+08:00')] },
    { id: 'dup_02_alipayhk_keeta_lag_t1', expectedDuplicate: true, entries: [entry('e1', 'AlipayHK*KEETA', 12665, 'acc_alipay', '2026-12-11T19:00:00+08:00'), entry('e2', '##KEETA FOOD HKG', 12665, 'acc_alipay', '2026-12-11T23:30:00+08:00')] },
    { id: 'dup_03_hash_prefix_same_merchant_t1', expectedDuplicate: true, entries: [entry('e1', 'STARBUCKS COFFEE HKG', 4500, 'acc_boc', '2026-12-05T09:10:00+08:00'), entry('e2', 'STARBUCKS COFFEE HKG', 4500, 'acc_hsbc', '2026-12-06T12:00:00+08:00')] },
    { id: 'dup_04_tamjai_t2_lag', expectedDuplicate: true, entries: [entry('e1', 'TAMJAI SAMGOR MIXIAN', 6400, 'acc_hsbc', '2026-12-03T13:15:00+08:00'), entry('e2', 'TAMJAI SAMGOR MIXIAN', 6400, 'acc_hsbc', '2026-12-05T12:00:00+08:00')] },
    { id: 'dup_05_cross_year_ocr_rescan', expectedDuplicate: true, entries: [entry('e1', 'TSUI WAH RESTAURANT', 7000, 'acc_oct', '2026-12-02T12:35:00+08:00', '2026-12-15T10:00:00+08:00'), entry('e2', 'TSUI WAH RESTAURANT', 7000, 'acc_oct', '2025-12-02T12:35:00+08:00', '2026-12-15T10:15:00+08:00')] },
    { id: 'dup_06_triple_receipt_email_pdf', expectedDuplicate: true, entries: [entry('e1', 'PARKNSHOP (HK) LTD', 19390, 'acc_hsbc', '2026-12-04T18:50:00+08:00', null, { receiptKey: 'rcpt_pns' }), entry('e2', 'PARKNSHOP (HK) LTD', 19390, 'acc_hsbc', '2026-12-04T18:52:00+08:00'), entry('e3', 'PARKNSHOP (HK) LTD', 19390, 'acc_hsbc', '2026-12-06T12:00:00+08:00')] },
    { id: 'dup_07_punctuation_normalization', expectedDuplicate: true, entries: [entry('e1', 'DON DON DONKI - HK', 22800, 'acc_boc', '2026-12-06T21:15:00+08:00'), entry('e2', 'DON DON DONKI HK', 22800, 'acc_boc', '2026-12-07T12:00:00+08:00')] },
    { id: 'dup_08_fullwidth_nfkc_match', expectedDuplicate: true, entries: [entry('e1', '7-ELEVEN', 2250, 'acc_alipay', '2026-12-07T08:25:00+08:00'), entry('e2', '７－ＥＬＥＶＥＮ', 2250, 'acc_mox', '2026-12-07T12:00:00+08:00')] },
    { id: 'dup_09_keep_receipt_over_plain', expectedDuplicate: true, recommendedKeepId: 'e1', entries: [entry('e1', 'KEETA', 8800, 'acc_boc', '2026-12-08T19:00:00+08:00', null, { receiptKey: 'rcpt_k' }), entry('e2', '大家樂', 8800, 'acc_boc', '2026-12-08T19:05:00+08:00')] },
    { id: 'dup_10_keep_detailed_restaurant_over_keeta', expectedDuplicate: true, recommendedKeepId: 'e2', entries: [entry('e1', 'Keeta', 9500, 'acc_hsbc', '2026-12-09T12:30:00+08:00'), entry('e2', '棋哥燒鵝 (寶文街)', 9500, 'acc_hsbc', '2026-12-09T12:35:00+08:00')] },
    { id: 'nondup_11_diff_amount_1cent', expectedDuplicate: false, entries: [entry('e1', 'TAMJAI SAMGOR MIXIAN', 6400, 'acc_hsbc', '2026-12-03T13:15:00+08:00'), entry('e2', 'TAMJAI SAMGOR MIXIAN', 6401, 'acc_hsbc', '2026-12-03T13:16:00+08:00')] },
    { id: 'nondup_12_same_merchant_72h_apart', expectedDuplicate: false, entries: [entry('e1', 'STARBUCKS COFFEE HKG', 4500, 'acc_boc', '2026-12-01T09:00:00+08:00'), entry('e2', 'STARBUCKS COFFEE HKG', 4500, 'acc_boc', '2026-12-04T09:30:00+08:00')] },
    { id: 'nondup_13_diff_account_diff_merchant_same_day', expectedDuplicate: false, entries: [entry('e1', 'MTR CENTRAL', 1500, 'acc_oct', '2026-12-10T09:00:00+08:00'), entry('e2', '7-ELEVEN', 1500, 'acc_cash', '2026-12-10T18:00:00+08:00')] },
    { id: 'nondup_14_same_account_next_day_diff_merchant', expectedDuplicate: false, entries: [entry('e1', 'FAIRWOOD', 5200, 'acc_oct', '2026-12-10T12:30:00+08:00'), entry('e2', 'CAFE DE CORAL', 5200, 'acc_oct', '2026-12-11T12:30:00+08:00')] },
    { id: 'nondup_15_refund_vs_expense', expectedDuplicate: false, entries: [entry('e1', 'APPLE.COM/BILL', 6800, 'acc_mox', '2026-12-11T10:00:00+08:00', null, { txKind: 'expense' }), entry('e2', 'APPLE.COM/BILL', 6800, 'acc_mox', '2026-12-11T11:00:00+08:00', null, { txKind: 'refund' })] },
    { id: 'nondup_16_same_amount_two_weeks_apart', expectedDuplicate: false, entries: [entry('e1', 'NETFLIX.COM', 7800, 'acc_hsbc', '2026-11-10T12:00:00+08:00'), entry('e2', 'NETFLIX.COM', 7800, 'acc_hsbc', '2026-12-10T12:00:00+08:00')] },
  ];
}

function buildAiOcrFixtures() {
  return [
    {
      id: 'ai_01_valid_json_receipt',
      kind: 'receipt_ocr',
      rawAiResponse: JSON.stringify({ receiptType: 'restaurant', accountHint: 'PayMe', merchantName: 'TAMJAI SAMGOR MIXIAN', occurredAt: '2026-12-03T13:15:00+08:00', originalCurrency: 'HKD', originalAmountCents: 6400, suggestedExpenseAccountId: 'cat_food', confidence: 'high' }),
      expected: { merchantName: 'TAMJAI SAMGOR MIXIAN', amountCents: 6400, categoryName: '餐飲', currency: 'HKD' },
    },
    {
      id: 'ai_02_markdown_fenced_json',
      kind: 'receipt_ocr',
      rawAiResponse: '```json\n{"receiptType":"supermarket","merchantName":"PARKNSHOP (HK) LTD","occurredAt":"2026-12-04T18:50:00+08:00","originalCurrency":"HKD","originalAmountCents":19390,"suggestedExpenseAccountId":"cat_daily"}\n```',
      expected: { merchantName: 'PARKNSHOP (HK) LTD', amountCents: 19390, categoryName: '日常雜費', currency: 'HKD' },
    },
    {
      id: 'ai_03_hash_prefix_cleaned_in_batch',
      kind: 'receipt_ocr_batch',
      rawAiResponse: JSON.stringify({
        receiptType: 'general',
        accountHint: 'BOC Chill',
        merchantName: '##KEETA FOOD HKG',
        originalCurrency: 'HKD',
        originalAmountCents: 12665,
        batchItems: [
          { merchantName: '##KEETA FOOD HKG', occurredAt: '2026-12-11T12:00:00+08:00', amountCents: 12665, txKind: 'expense', suggestedExpenseAccountId: 'cat_food', isPaymentNotice: false },
          { merchantName: '##MCDONALD S HKG', occurredAt: '2026-12-11T18:00:00+08:00', amountCents: 4850, txKind: 'expense', suggestedExpenseAccountId: 'cat_food', isPaymentNotice: false },
          { merchantName: 'PAYMENT THANK YOU', occurredAt: '2026-12-12T12:00:00+08:00', amountCents: 250000, txKind: 'refund', isPaymentNotice: true },
        ],
      }),
      expected: { primaryMerchantName: 'KEETA FOOD HKG', batchCount: 3, paymentNoticeCount: 1 },
    },
    {
      id: 'ai_04_invalid_uuid_hallucination_defense',
      kind: 'statement_reparse',
      rawAiResponse: JSON.stringify({
        transactions: [
          { date: '2026-12-05', merchantName: 'STARBUCKS HK', amountCents: 4500, txKind: 'expense', suggestedExpenseAccountId: 'hallucinated-uuid-9999' },
          { date: '2026-12-06', merchantName: 'SALARY', amountCents: 3200000, txKind: 'income', suggestedExpenseAccountId: 'cat_food' },
        ],
      }),
      expected: { validRowCount: 2, firstSuggestedExpenseAccountId: null, secondSuggestedExpenseAccountId: null },
    },
    {
      id: 'ai_05_missing_ids_and_cn_category',
      kind: 'receipt_ocr_batch',
      rawAiResponse: JSON.stringify([
        { merchantName: '翠華餐廳', amountCents: 7000, categoryName: '餐飲' },
        { merchantName: '港鐵', amountCents: 1480, categoryName: '交通' },
      ]),
      expected: { batchCount: 2, fallbackUsed: true },
    },
    {
      id: 'ai_06_jpy_fx_conversion',
      kind: 'receipt_ocr',
      rawAiResponse: JSON.stringify({ receiptType: 'travel', merchantName: 'MATSUMOTO KIYOSHI SHINJUKU', occurredAt: '2026-12-12T16:20:00+08:00', originalCurrency: 'JPY', originalAmountCents: 3200, suggestedExpenseAccountId: 'cat_health' }),
      expected: { merchantName: 'MATSUMOTO KIYOSHI SHINJUKU', originalCurrency: 'JPY', originalAmountCents: 3200, categoryName: '醫療保健' },
    },
  ];
}

export function buildR2CompanionSuites() {
  return {
    emails: buildEmailFixtures(),
    pii_samples: buildPiiSamples(),
    duplicate_pairs: buildDuplicatePairs(),
    ai_ocr_fixtures: buildAiOcrFixtures(),
  };
}

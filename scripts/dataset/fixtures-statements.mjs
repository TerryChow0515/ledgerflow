/**
 * PDF statement fixtures (>= 12 ASCII-clean PDF-1.4 HK bank/card/e-wallet statements).
 */

function stx(dateKey, merchantName, amountCents, expectedCategoryName, opts = {}) {
  return {
    dateKey,
    merchantName,
    merchantAliases: opts.merchantAliases ?? [merchantName],
    amountCents,
    txKind: opts.txKind ?? 'expense',
    expectedCategoryName,
    isPaymentNotice: Boolean(opts.isPaymentNotice),
    isGenericFpsTransfer: Boolean(opts.isGenericFpsTransfer),
  };
}

function makeHeader(bankTitle, stmtDate, holder, cardOrAcct, hkid, tel, email, addr) {
  return [
    { text: bankTitle, bold: true, size: 13 },
    { text: `Statement Date: ${stmtDate}`, size: 9 },
    { text: `Account Holder: ${holder}`, size: 9 },
    { text: cardOrAcct, size: 9 },
    { text: `HKID: ${hkid}  Tel: ${tel}  Email: ${email}`, size: 9 },
    { text: `Address: ${addr}`, size: 9 },
    { text: 'Previous Balance HKD 1,200.00   Minimum Payment HKD 250.00', size: 9 },
    { text: '------------------------------------------------------------------', size: 9 },
  ];
}

function pii(type, rawValue, mustPreserveNonPii) {
  return { type, rawValue, mustPreserveNonPii };
}

export function buildPdfStatementSpecs() {
  return [
    {
      id: 'stmt_01_hsbc_red',
      title: 'HSBC HK Red Credit Card Statement',
      expectedBankOrMethod: 'HSBC 滙豐',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('HSBC HONG KONG - RED CREDIT CARD', '15 DEC 2026', 'CHAN TAI MAN', 'Card No: 4532 8810 2234 9901', 'A123456(7)', '+852 9123 4567', 'taiman.chan@example.hk', 'Flat A, 12/F, Tower 2, Taikoo Shing, Hong Kong'),
        { text: '03 DEC  TAMJAI SAMGOR MIXIAN HKG  64.00', mono: true },
        { text: '06 DEC  HKTVMALL ONLINE HK       438.90', mono: true },
        { text: '09 DEC  MTR CORPORATION HK        16.50', mono: true },
        { text: '11 DEC  PAYMENT - THANK YOU     1200.00 CR', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-03', 'TAMJAI SAMGOR MIXIAN HKG', 6400, '餐飲'),
        stx('2026-12-06', 'HKTVMALL ONLINE HK', 43890, '日常雜費'),
        stx('2026-12-09', 'MTR CORPORATION HK', 1650, '交通'),
        stx('2026-12-11', 'PAYMENT - THANK YOU', 120000, null, { txKind: 'refund', isPaymentNotice: true }),
      ],
      expectedPiiTokens: [
        pii('card', '4532 8810 2234 9901', ['03 DEC', '64.00', 'TAMJAI SAMGOR MIXIAN HKG']),
        pii('hkid', 'A123456(7)', ['06 DEC', '438.90', 'HKTVMALL ONLINE HK']),
        pii('phone', '+852 9123 4567', ['09 DEC', '16.50', 'MTR CORPORATION HK']),
        pii('email', 'taiman.chan@example.hk', ['11 DEC', '1200.00']),
      ],
    },
    {
      id: 'stmt_02_hang_seng_mmpower',
      title: 'Hang Seng MMPOWER Statement',
      expectedBankOrMethod: '恒生銀行',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('HANG SENG BANK - MMPOWER WORLD MASTERCARD', '14/12/2026', 'WONG SIU MING', 'Card No: 5412 7700 3311 8822', 'B234567(8)', '+852 6234 5678', 'siuming.w@example.hk', 'Room 8, 5/F, Nathan Road, Kowloon, Hong Kong'),
        { text: '02/12  PARKNSHOP SUPERSTORE      218.40', mono: true },
        { text: '05/12  STARBUCKS COFFEE HK        45.00', mono: true },
        { text: '10/12  NETFLIX.COM SUBSCRIPTION   78.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-02', 'PARKNSHOP SUPERSTORE', 21840, '日常雜費'),
        stx('2026-12-05', 'STARBUCKS COFFEE HK', 4500, '餐飲'),
        stx('2026-12-10', 'NETFLIX.COM SUBSCRIPTION', 7800, '娛樂購物'),
      ],
      expectedPiiTokens: [
        pii('card', '5412 7700 3311 8822', ['02/12', '218.40', 'PARKNSHOP SUPERSTORE']),
        pii('hkid', 'B234567(8)', ['05/12', '45.00', 'STARBUCKS COFFEE HK']),
      ],
    },
    {
      id: 'stmt_03_bochk_chill',
      title: 'BOC HK Chill Card Statement',
      expectedBankOrMethod: '中銀香港 BOC',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('BANK OF CHINA (HONG KONG) - BOC CHILL CARD', '15 DEC 2026', 'LEE KA YAN', 'Card No: 4380 1122 5566 7788', 'C345678(9)', '+852 9345 6789', 'kayan.lee@example.hk', 'Unit 15, 18/F, Tseung Kwan O Plaza, New Territories'),
        { text: '04 DEC  ##KEETA FOOD HKG         126.65', mono: true },
        { text: '07 DEC  ##DON DON DONKI HKG      228.00', mono: true },
        { text: '12 DEC  PAYMENT THANK YOU       1800.00 CR', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-04', '##KEETA FOOD HKG', 12665, '餐飲', { merchantAliases: ['Keeta', 'KEETA FOOD HKG'] }),
        stx('2026-12-07', '##DON DON DONKI HKG', 22800, '日常雜費', { merchantAliases: ['DONKI', 'DON DON DONKI HKG'] }),
        stx('2026-12-12', 'PAYMENT THANK YOU', 180000, null, { txKind: 'refund', isPaymentNotice: true }),
      ],
      expectedPiiTokens: [
        pii('card', '4380 1122 5566 7788', ['04 DEC', '126.65', 'KEETA FOOD HKG']),
        pii('hkid', 'C345678(9)', ['07 DEC', '228.00', 'DON DON DONKI HKG']),
      ],
    },
    {
      id: 'stmt_04_bochk_savings_fps',
      title: 'BOC HK Savings Account Statement',
      expectedBankOrMethod: '中銀香港 BOC',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('BANK OF CHINA (HONG KONG) - SAVINGS ACCOUNT', '15/12/2026', 'CHEUNG WING HO', 'Account No: 012-875-1-012345-6', 'D456789(0)', '+852 9456 7890', 'wingho.c@example.hk', 'Flat C, 9/F, Shatin Centre, New Territories'),
        { text: '01/12  PAYROLL SALARY DEPOSIT    32000.00  48500.00', mono: true },
        { text: '04/12  FPS ALIPAYHK EDDA TOPUP     500.00  48000.00', mono: true },
        { text: '08/12  CLP POWER AUTOPAY           542.60  47457.40', mono: true },
        { text: '10/12  FPS PAYME WALLET TRANSFER   300.00  47157.40', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-01', 'PAYROLL SALARY DEPOSIT', 3200000, null, { txKind: 'income' }),
        stx('2026-12-04', 'FPS ALIPAYHK EDDA TOPUP', 50000, '其他支出', { isGenericFpsTransfer: true }),
        stx('2026-12-08', 'CLP POWER AUTOPAY', 54260, '固定訂閱'),
        stx('2026-12-10', 'FPS PAYME WALLET TRANSFER', 30000, '其他支出', { isGenericFpsTransfer: true }),
      ],
      expectedPiiTokens: [
        pii('account', '012-875-1-012345-6', ['01/12', '32000.00', 'PAYROLL SALARY DEPOSIT']),
        pii('email', 'wingho.c@example.hk', ['04/12', '500.00', 'FPS ALIPAYHK EDDA TOPUP']),
      ],
    },
    {
      id: 'stmt_05_sc_simply_cash',
      title: 'Standard Chartered Simply Cash Statement',
      expectedBankOrMethod: '渣打銀行',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('STANDARD CHARTERED BANK (HK) - SIMPLY CASH', '14 DEC 2026', 'LAM HOI TING', 'Card No: 4111 2233 4455 6677', 'E567890(1)', '+852 6567 8901', 'hoiting.lam@example.hk', 'Flat B, 20/F, Whampoa Garden, Kowloon'),
        { text: '03 DEC  WELLCOME SUPERSTORE       164.30', mono: true },
        { text: '07 DEC  MANNINGS STORE 104        168.00', mono: true },
        { text: '11 DEC  AUTOPAY PAYMENT           950.00 CR', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-03', 'WELLCOME SUPERSTORE', 16430, '日常雜費'),
        stx('2026-12-07', 'MANNINGS STORE 104', 16800, '醫療保健'),
        stx('2026-12-11', 'AUTOPAY PAYMENT', 95000, null, { txKind: 'refund', isPaymentNotice: true }),
      ],
      expectedPiiTokens: [pii('card', '4111 2233 4455 6677', ['03 DEC', '164.30', 'WELLCOME SUPERSTORE'])],
    },
    {
      id: 'stmt_06_citi_cashback',
      title: 'Citibank HK Cash Back Statement',
      expectedBankOrMethod: 'Citi 花旗',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('CITIBANK (HONG KONG) - CITI CASH BACK CARD', '15 DEC 2026', 'NG CHI KEUNG', 'Card No: 5289 6611 7722 3344', 'G678901(2)', '+852 9678 9012', 'ck.ng@example.hk', 'Room 12, 7/F, Kornhill Plaza, Hong Kong'),
        { text: '05 DEC  SUSHIRO HONG KONG         312.00', mono: true },
        { text: '08 DEC  FAIRWOOD FAST FOOD         52.00', mono: true },
        { text: '12 DEC  HKBN BROADBAND BILL       198.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-05', 'SUSHIRO HONG KONG', 31200, '餐飲'),
        stx('2026-12-08', 'FAIRWOOD FAST FOOD', 5200, '餐飲'),
        stx('2026-12-12', 'HKBN BROADBAND BILL', 19800, '固定訂閱'),
      ],
      expectedPiiTokens: [pii('card', '5289 6611 7722 3344', ['05 DEC', '312.00', 'SUSHIRO HONG KONG'])],
    },
    {
      id: 'stmt_07_dbs_live_fresh',
      title: 'DBS Live Fresh Card Statement',
      expectedBankOrMethod: 'DBS 星展',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('DBS BANK (HONG KONG) - DBS LIVE FRESH', '15 DEC 2026', 'HO WING YEE', 'Card No: 4862 9900 1122 3344', 'H789012(3)', '+852 9789 0123', 'wingyee.ho@example.hk', 'Flat D, 14/F, Metro City, New Territories'),
        { text: '04 DEC  SPOTIFY HONG KONG          68.00', mono: true },
        { text: '09 DEC  IKEA HONG KONG            349.00', mono: true },
        { text: '13 DEC  STEAM GAMES PURCHASE      156.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-04', 'SPOTIFY HONG KONG', 6800, '娛樂購物'),
        stx('2026-12-09', 'IKEA HONG KONG', 34900, '日常雜費'),
        stx('2026-12-13', 'STEAM GAMES PURCHASE', 15600, '娛樂購物'),
      ],
      expectedPiiTokens: [pii('card', '4862 9900 1122 3344', ['04 DEC', '68.00', 'SPOTIFY HONG KONG'])],
    },
    {
      id: 'stmt_08_mox_bank',
      title: 'Mox Bank Monthly Statement',
      expectedBankOrMethod: 'Mox Bank',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('MOX BANK LIMITED - MOX ACCOUNT', '2026-12-15', 'YEUNG PAK KIN', 'Account No: 387-123456-001', 'K890123(4)', '+852 6890 1234', 'pakkin.y@example.hk', 'Unit 3, 22/F, Harbourfront, Hong Kong'),
        { text: '2026-12-03  7-ELEVEN HONG KONG         22.50', mono: true },
        { text: '2026-12-06  UBER TRIP HONG KONG        92.40', mono: true },
        { text: '2026-12-11  APPLE.COM/BILL REFUND      68.00 CR', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-03', '7-ELEVEN HONG KONG', 2250, '日常雜費'),
        stx('2026-12-06', 'UBER TRIP HONG KONG', 9240, '交通'),
        stx('2026-12-11', 'APPLE.COM/BILL REFUND', 6800, '娛樂購物', { txKind: 'refund' }),
      ],
      expectedPiiTokens: [pii('account', '387-123456-001', ['2026-12-03', '22.50', '7-ELEVEN HONG KONG'])],
    },
    {
      id: 'stmt_09_za_bank',
      title: 'ZA Bank Statement',
      expectedBankOrMethod: 'ZA Bank',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('ZA BANK LIMITED - ZA CARD STATEMENT', '2026-12-15', 'LAU TSZ HIN', 'Account No: 388-987654-002', 'M901234(5)', '+852 9901 2345', 'tszhin.lau@example.hk', 'Flat E, 6/F, Laguna City, Kowloon'),
        { text: '2026-12-02  CAFE DE CORAL CENTRAL      49.00', mono: true },
        { text: '2026-12-08  PACIFIC COFFEE HK          44.00', mono: true },
        { text: '2026-12-12  FPS TRANSFER TO PAYME     200.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-02', 'CAFE DE CORAL CENTRAL', 4900, '餐飲'),
        stx('2026-12-08', 'PACIFIC COFFEE HK', 4400, '餐飲'),
        stx('2026-12-12', 'FPS TRANSFER TO PAYME', 20000, '其他支出', { isGenericFpsTransfer: true }),
      ],
      expectedPiiTokens: [pii('account', '388-987654-002', ['2026-12-02', '49.00', 'CAFE DE CORAL CENTRAL'])],
    },
    {
      id: 'stmt_10_bea_east_asia',
      title: 'Bank of East Asia Statement',
      expectedBankOrMethod: '東亞銀行 BEA',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('THE BANK OF EAST ASIA (BEA) - SUPREMEGOLD', '15/12/2026', 'CHOW MEI LING', 'Card No: 4510 3344 5566 7788', 'P112233(6)', '+852 9112 2334', 'meiling.c@example.hk', 'Flat G, 11/F, City One Shatin, New Territories'),
        { text: '03/12  WATSONS HONG KONG          129.00', mono: true },
        { text: '09/12  KMB BUS FARE                12.80', mono: true },
        { text: '14/12  PPS PAYMENT RECEIVED       600.00 CR', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-03', 'WATSONS HONG KONG', 12900, '日常雜費'),
        stx('2026-12-09', 'KMB BUS FARE', 1280, '交通'),
        stx('2026-12-14', 'PPS PAYMENT RECEIVED', 60000, null, { txKind: 'refund', isPaymentNotice: true }),
      ],
      expectedPiiTokens: [pii('card', '4510 3344 5566 7788', ['03/12', '129.00', 'WATSONS HONG KONG'])],
    },
    {
      id: 'stmt_11_alipayhk_estatement',
      title: 'AlipayHK E-Statement',
      expectedBankOrMethod: 'AlipayHK',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('ALIPAYHK WALLET E-STATEMENT', '2026-12-15', 'KWOK MAN KIT', 'Account No: 85292233445', 'R223344(7)', '+852 9223 3445', 'mankit.kwok@example.hk', 'Room 4, 3/F, Mei Foo Sun Chuen, Kowloon'),
        { text: '2026-12-05  CIRCLE K CONVENIENCE       19.50', mono: true },
        { text: '2026-12-08  DELIVEROO HONG KONG       145.00', mono: true },
        { text: '2026-12-11  OCTOPUS AUTO TOPUP        250.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-05', 'CIRCLE K CONVENIENCE', 1950, '日常雜費'),
        stx('2026-12-08', 'DELIVEROO HONG KONG', 14500, '餐飲'),
        stx('2026-12-11', 'OCTOPUS AUTO TOPUP', 25000, '交通'),
      ],
      expectedPiiTokens: [pii('phone', '+852 9223 3445', ['2026-12-05', '19.50', 'CIRCLE K CONVENIENCE'])],
    },
    {
      id: 'stmt_12_dec_jan_year_rollover',
      title: 'HSBC Dec-to-Jan Year Rollover Statement',
      expectedBankOrMethod: 'HSBC 滙豐',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('HSBC HONG KONG - YEAR-END STATEMENT', '05 JAN 2026', 'CHAN TAI MAN', 'Card No: 4532 8810 2234 9901', 'A123456(7)', '+852 9123 4567', 'taiman.chan@example.hk', 'Flat A, 12/F, Tower 2, Taikoo Shing, Hong Kong'),
        { text: '29 DEC  MCDONALD S HONG KONG       42.50', mono: true },
        { text: '31 DEC  GENKI SUSHI HONG KONG     151.80', mono: true },
        { text: '02 JAN  MTR AIRPORT EXPRESS       110.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2025-12-29', 'MCDONALD S HONG KONG', 4250, '餐飲'),
        stx('2025-12-31', 'GENKI SUSHI HONG KONG', 15180, '餐飲'),
        stx('2026-01-02', 'MTR AIRPORT EXPRESS', 11000, '交通'),
      ],
      expectedPiiTokens: [pii('card', '4532 8810 2234 9901', ['29 DEC', '42.50', '02 JAN', '110.00'])],
    },
    {
      id: 'stmt_13_multicurrency_fx',
      title: 'HSBC Multi-Currency USD/JPY/HKD Settlement Statement',
      expectedBankOrMethod: 'HSBC 滙豐',
      expectedCurrency: 'HKD',
      pages: [[
        ...makeHeader('HSBC HONG KONG - EVERYMILE OVERSEAS STATEMENT', '15 DEC 2026', 'CHAN TAI MAN', 'Card No: 4532 8810 2234 9901', 'A123456(7)', '+852 9123 4567', 'taiman.chan@example.hk', 'Flat A, 12/F, Tower 2, Taikoo Shing, Hong Kong'),
        { text: '06 DEC  OPENAI LLC USD 20.00       156.40', mono: true },
        { text: '12 DEC  MATSUMOTO KIYOSHI JPY 3200 166.40', mono: true },
        { text: '14 DEC  CATHAY PACIFIC HKG        3280.00', mono: true },
      ]],
      expectedTransactions: [
        stx('2026-12-06', 'OPENAI LLC USD 20.00', 15640, '娛樂購物'),
        stx('2026-12-12', 'MATSUMOTO KIYOSHI JPY 3200', 16640, '醫療保健'),
        stx('2026-12-14', 'CATHAY PACIFIC HKG', 328000, '交通'),
      ],
      expectedPiiTokens: [pii('card', '4532 8810 2234 9901', ['06 DEC', '156.40', '12 DEC', '166.40'])],
    },
  ];
}

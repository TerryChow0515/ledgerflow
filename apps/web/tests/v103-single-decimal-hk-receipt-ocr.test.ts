import { describe, expect, it } from 'vitest';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import { SYSTEM_UNCAT_NAME } from '../src/lib/local-engine/vault-store';

const TEST_CATEGORIES = [
  { id: 'cat-food', name: '餐飲' },
  { id: 'cat-transport', name: '交通' },
  { id: 'cat-daily', name: '日常雜費' },
  { id: 'cat-fun', name: '娛樂購物' },
  { id: 'cat-sub', name: '固定訂閱' },
  { id: 'cat-health', name: '醫療保健' },
  { id: 'cat-uncat', name: SYSTEM_UNCAT_NAME },
];

const SUSHIRO_SAME_LINE_OCR = `スシロー
英皇道1060號柏惠苑購物商場UG樓B號舖
壽司郎(Quarry Bay)
電話:28366695
2026-12-29 20:19:41
店號19 機號1991 序:91021314
桌號:34
總人數:1
4 x $12 【紅】 $48.0
1 x $17 【銀】 $17.0
1 x $34 【白】 $34.0
1 x $48 【白】 $48.0
1 x $19 茶碗蒸【19】 $19.0
1 x $38 四方【黑】 $38.0
1 x $25 黑容器 $25.0
1 x $28 黑容器 $28.0
1 x $19 Horoyoi $19.0
1 x $38 芭菲 $38.0
1 x $30 澪有氣清酒 $30.0
購買件數 14件
小計 $344.0
服務費 $34.4
合計: $378.0
Master $378.0
Card No :XXXXXXXXXXXX7998
Balance :$0.0`;

const SUSHIRO_SPLIT_LINE_OCR = `スシロー
英皇道1060號柏惠苑購物商場UG樓B號舖
壽司郎(Quarry Bay)
電話:28366695
2026-12-29 20:19:41
店號19 機號1991 序:91021314
桌號:34
總人數:1
4 x $12 【紅】 $48.0
1 x $17 【銀】 $17.0
1 x $34 【白】 $34.0
1 x $48 【白】 $48.0
1 x $19 茶碗蒸【19】 $19.0
1 x $38 四方【黑】 $38.0
1 x $25 黑容器 $25.0
1 x $28 黑容器 $28.0
1 x $19 Horoyoi $19.0
1 x $38 芭菲 $38.0
1 x $30 澪有氣清酒 $30.0
購買件數
14件
小計
$344.0
服務費
$34.4
合計:
$378.0
Master
$378.0
Balance :$0.0`;

describe('v10.3 single-decimal HK paper receipt OCR', () => {
  it('parses same-line Sushiro thermal receipt total $378.0 (not $48) and skips address header', () => {
    const draft = parseHkReceiptOrScreenshotOcrText(SUSHIRO_SAME_LINE_OCR, {
      receiptKey: 'receipts/sushiro-1.jpg',
      categories: TEST_CATEGORIES,
      now: new Date('2026-12-30T02:20:00+08:00'),
    });

    expect(draft.batchItems).toBeUndefined();
    expect(draft.amountCents).toBe(37800);
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.note).toContain('Quarry Bay');
    expect(draft.suggestedExpenseAccountName).toBe('餐飲');
    expect(draft.occurredAt).toBe('2026-12-29T20:19:41+08:00');
    expect(draft.confidence).toBe('high');
  });

  it('parses split-line 合計:\\n$378.0 on thermal receipt accurately', () => {
    const draft = parseHkReceiptOrScreenshotOcrText(SUSHIRO_SPLIT_LINE_OCR, {
      receiptKey: 'receipts/sushiro-2.jpg',
      categories: TEST_CATEGORIES,
      now: new Date('2026-12-30T02:20:00+08:00'),
    });

    expect(draft.batchItems).toBeUndefined();
    expect(draft.amountCents).toBe(37800);
    expect(draft.merchantName).toBe('壽司郎');
    expect(draft.note).toContain('Quarry Bay');
    expect(draft.suggestedExpenseAccountName).toBe('餐飲');
    expect(draft.occurredAt).toBe('2026-12-29T20:19:41+08:00');
  });

  it('ignores non-zero thermal receipt footer Balance :$888.5', () => {
    const receiptWithBalance = `大家樂
2026-12-29 12:30:00
叉燒飯 $42.0
凍奶茶 $14.5
合計: $56.5
Octopus $56.5
Balance :$888.5`;

    const draft = parseHkReceiptOrScreenshotOcrText(receiptWithBalance, {
      receiptKey: 'receipts/cdc-bal.jpg',
      categories: TEST_CATEGORIES,
      now: new Date('2026-12-30T02:20:00+08:00'),
    });

    expect(draft.batchItems).toBeUndefined();
    expect(draft.amountCents).toBe(5650);
    expect(draft.suggestedExpenseAccountName).toBe('餐飲');
  });
});

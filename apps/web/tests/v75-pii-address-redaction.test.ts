import { describe, expect, it } from 'vitest';
import { redactPiiText, redactStatementLinesForAi } from '../src/lib/pii-redact';

describe('v7.5 HK Address Redaction & Clear Diff Audit', () => {
  it('strips multi-line HK English mailing address block AND preceding standalone name while keeping bank headers & transactions', () => {
    const lines = [
      'BANK OF CHINA (HONG KONG) LIMITED',
      'MONTHLY STATEMENT',
      'CHAN TAI MAN',
      'FLAT A, 12/F, TOWER 3',
      'METRO CITY PHASE 2',
      '8 YAN KING ROAD, TSEUNG KWAN O',
      'NEW TERRITORIES',
      'HONG KONG',
      'Account No: 012-875-1-012345-6',
      '12/12/2026  ##MCDONALDS HK 164 HONG KONG  61.50',
      '14/12/2026  UBER B.V. CENTRAL & WES HKG  126.65',
    ];

    const res = redactStatementLinesForAi(lines);
    const joined = res.sanitizedLines.join('\n');

    // Address & name completely removed
    expect(joined).not.toContain('CHAN TAI MAN');
    expect(joined).not.toContain('FLAT A');
    expect(joined).not.toContain('METRO CITY');
    expect(joined).not.toContain('YAN KING ROAD');
    expect(joined).not.toContain('NEW TERRITORIES');
    expect(joined).not.toContain('012-875-1-012345-6');

    // Bank header & real transactions preserved intact
    expect(joined).toContain('BANK OF CHINA (HONG KONG) LIMITED');
    expect(joined).toContain('MCDONALDS HK 164 HONG KONG');
    expect(joined).toContain('61.50');
    expect(joined).toContain('UBER B.V. CENTRAL & WES HKG');
    expect(joined).toContain('126.65');

    // Audit metadata accurately categorizes dropped lines
    expect(res.summaryByCategory.address).toBeGreaterThanOrEqual(4);
    expect(res.summaryByCategory.name).toBeGreaterThanOrEqual(1);
    expect(res.summaryByCategory.accountCard).toBeGreaterThanOrEqual(1);
    expect(res.droppedEntries.some((d) => d.category === 'address' && d.original.includes('FLAT A'))).toBe(true);
    expect(res.droppedEntries.some((d) => d.category === 'name' && d.original === 'CHAN TAI MAN')).toBe(true);
  });

  it('strips multi-line HK Chinese mailing addresses (estate, floor, street, district)', () => {
    const lines = [
      '香港上海滙豐銀行月結單',
      '陳大文',
      '新界將軍澳欣景路8號',
      '新都城二期3座12樓A室',
      '香港',
      '2026/12/15 棋哥燒鵝（寶文街） 94.70',
    ];

    const res = redactStatementLinesForAi(lines);
    const joined = res.sanitizedLines.join('\n');

    expect(joined).not.toContain('陳大文');
    expect(joined).not.toContain('欣景路');
    expect(joined).not.toContain('新都城');
    expect(joined).not.toContain('12樓A室');
    expect(joined).toContain('棋哥燒鵝');
    expect(joined).toContain('94.70');
    expect(res.summaryByCategory.address).toBeGreaterThanOrEqual(3);
  });

  it('redacts inline Chinese and English HK address snippets in redactPiiText', () => {
    const en = redactPiiText('Customer lives at Flat 8B, 18/F, Tower 2, Lohas Park');
    expect(en.text).toContain('[ADDRESS]');
    expect(en.text).not.toContain('Flat 8B');
    expect(en.tags).toContain('[ADDRESS]');

    const zh = redactPiiText('寄送至 新界沙田第一城12座5樓B室 備註');
    expect(zh.text).toContain('[ADDRESS]');
    expect(zh.text).not.toContain('沙田第一城');
    expect(zh.tags).toContain('[ADDRESS]');
  });
});

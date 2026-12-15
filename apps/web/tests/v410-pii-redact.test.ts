import { describe, expect, it } from 'vitest';
import { redactPiiText, redactStatementLinesForAi } from '../src/lib/pii-redact';

describe('v4.10 Local PII Redaction Before BYOK AI Calls', () => {
  it('redacts HK bank accounts, credit card numbers, HKID, phone, and email while keeping dates & amounts intact', () => {
    const sample =
      'BOC 012-875-1-012345-6 HSBC 123-456789-833 Card 4123 4567 8901 2345 HKID A123456(7) +852 9123 4567 user@example.com 05/12/2026 TAMJAI 68.50 10,234.50';
    const { text, redactions } = redactPiiText(sample);

    expect(redactions).toBeGreaterThanOrEqual(6);
    expect(text).not.toContain('012-875-1-012345-6');
    expect(text).not.toContain('123-456789-833');
    expect(text).not.toContain('4123 4567 8901 2345');
    expect(text).not.toContain('A123456(7)');
    expect(text).not.toContain('9123 4567');
    expect(text).not.toContain('user@example.com');

    // Dates, merchant name, and HKD amounts must remain untouched
    expect(text).toContain('05/12/2026');
    expect(text).toContain('TAMJAI');
    expect(text).toContain('68.50');
    expect(text).toContain('10,234.50');
  });

  it('drops personal header/address lines from PDF bank statements while preserving real transaction lines', () => {
    const rawLines = [
      'BANK OF CHINA (HONG KONG) LIMITED',
      '戶口持有人：CHAN TAI MAN',
      'FLAT A, 12/F, TOWER 2, PACIFIC PLACE',
      '住址：香港九龍尖沙咀廣東道 100 號 18 樓 A 室',
      'Account No.: 012-875-1-012345-6',
      'Card No.: 4123 4567 8901 2345',
      'HKID: AB123456(A)',
      '05/12/2026 FPS TRANSFER 94.70 9,879.50',
      '06/12/2026 TAMJAI SAMGOR HK 68.00 9,811.50',
      '15/12/2026 CLP POWER HK 1,280.50 8,531.00',
    ];

    const { sanitizedLines, droppedHeaderLines } = redactStatementLinesForAi(rawLines);
    const joined = sanitizedLines.join('\n');

    expect(droppedHeaderLines).toBeGreaterThanOrEqual(5);
    expect(joined).not.toContain('CHAN TAI MAN');
    expect(joined).not.toContain('PACIFIC PLACE');
    expect(joined).not.toContain('尖沙咀廣東道');
    expect(joined).not.toContain('012-875-1-012345-6');
    expect(joined).not.toContain('4123 4567 8901 2345');
    expect(joined).not.toContain('AB123456(A)');

    // All 3 real transactions preserved accurately
    expect(joined).toContain('05/12/2026 FPS TRANSFER 94.70 9,879.50');
    expect(joined).toContain('06/12/2026 TAMJAI SAMGOR HK 68.00 9,811.50');
    expect(joined).toContain('15/12/2026 CLP POWER HK 1,280.50 8,531.00');
  });
});

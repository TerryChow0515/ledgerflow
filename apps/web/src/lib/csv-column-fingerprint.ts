import type { CsvColumnMappingDto } from '@ledgerflow/shared';

const STORAGE_KEY = 'ledgerflow-csv-layout-fingerprints-v1';
const MAX_SAVED_LAYOUTS = 30;

interface SavedLayoutEntry {
  fingerprint: string;
  mapping: CsvColumnMappingDto;
  savedAt: string;
}

export function computeCsvHeaderFingerprint(headers: string[]): string {
  return headers
    .map((h) => h.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' '))
    .join('|');
}

function readAllFingerprints(): SavedLayoutEntry[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedLayoutEntry[]) : [];
  } catch {
    return [];
  }
}

function writeAllFingerprints(list: SavedLayoutEntry[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_SAVED_LAYOUTS)));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCsvLayoutFingerprint(headers: string[]): CsvColumnMappingDto | null {
  const fp = computeCsvHeaderFingerprint(headers);
  if (!fp) return null;
  const hit = readAllFingerprints().find((e) => e.fingerprint === fp);
  return hit ? hit.mapping : null;
}

/** 僅儲存 CSV 表頭指紋與欄索引（零交易資料、零商戶名稱、零金額） */
export function saveCsvLayoutFingerprint(headers: string[], mapping: CsvColumnMappingDto): void {
  const fp = computeCsvHeaderFingerprint(headers);
  if (!fp) return;
  const filtered = readAllFingerprints().filter((e) => e.fingerprint !== fp);
  filtered.unshift({ fingerprint: fp, mapping, savedAt: new Date().toISOString() });
  writeAllFingerprints(filtered);
}

export function clearCsvLayoutFingerprintsForTesting(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

function quickParseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
      if (rows.length >= 4) break;
    } else {
      field += ch;
    }
  }
  if (rows.length < 4 && (field.length > 0 || row.length > 0)) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

export function detectCsvColumnsHeuristic(headers: string[]): CsvColumnMappingDto {
  const lower = headers.map((h) => h.toLowerCase());
  const findCol = (pats: string[]) => lower.findIndex((h) => pats.some((p) => h.includes(p)));
  const dateIdx = findCol(['date', 'time', '日期', '時間']);
  const descIdx = findCol(['desc', 'merchant', 'details', 'particulars', '商戶', '摘要', '項目', '詳情', '備註']);
  const debitIdx = findCol(['debit', 'withdrawal', '支出', '提款', '扣款']);
  const creditIdx = findCol(['credit', 'deposit', '收入', '存入', '入帳']);
  const balanceIdx = lower.findIndex((h) => /balance|結餘|餘額|running\s*bal/i.test(h));
  const amtIdx = lower.findIndex(
    (h) =>
      ['amount', 'hkd', '金額'].some((p) => h.includes(p)) &&
      !/(?:balance|結餘|餘額|debit|withdraw|credit|deposit|支出|提款|扣款|存入|入帳)/i.test(h),
  );
  return {
    dateCol: dateIdx >= 0 ? dateIdx : 0,
    descCol: descIdx >= 0 ? descIdx : null,
    amountCol: amtIdx >= 0 ? amtIdx : null,
    debitCol: debitIdx >= 0 ? debitIdx : null,
    creditCol: creditIdx >= 0 ? creditIdx : null,
    balanceCol: balanceIdx >= 0 ? balanceIdx : null,
  };
}

export function inspectCsvColumns(csvText: string): {
  headers: string[];
  sampleRows: string[][];
  autoMapping: CsvColumnMappingDto;
  matchedSavedFingerprint: boolean;
} {
  const matrix = quickParseCsvMatrix(csvText);
  if (matrix.length === 0) {
    return {
      headers: [],
      sampleRows: [],
      autoMapping: {
        dateCol: 0,
        descCol: null,
        amountCol: null,
        debitCol: null,
        creditCol: null,
        balanceCol: null,
      },
      matchedSavedFingerprint: false,
    };
  }
  const headers = matrix[0]!;
  const saved = loadCsvLayoutFingerprint(headers);
  const autoMapping = saved ?? detectCsvColumnsHeuristic(headers);
  return {
    headers,
    sampleRows: matrix.slice(1, 3),
    autoMapping,
    matchedSavedFingerprint: Boolean(saved),
  };
}

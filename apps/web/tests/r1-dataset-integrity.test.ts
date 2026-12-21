import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const DATASETS_DIR = path.join(REPO_ROOT, 'datasets');
const MANIFEST_PATH = path.join(DATASETS_DIR, 'manifest.json');
const README_PATH = path.join(DATASETS_DIR, 'README.md');

const VALID_DATASET_CLASSES = new Set(['payment_screenshot', 'pdf_statement', 'receipt_photo']);
const VALID_SOURCE_TYPES = new Set(['public_fetched', 'public_schema_mirror', 'synthetic_hk']);
const VALID_TX_KINDS = new Set(['expense', 'income', 'refund', 'transfer']);
const VALID_PII_TYPES = new Set(['email', 'hkid', 'card', 'account', 'phone', 'name', 'address', 'fps_id']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const BANK_HEADER_TOKENS: Record<string, RegExp> = {
  'HSBC 滙豐': /\bHSBC\b/i,
  '恒生銀行': /\bHANG\s+SENG\b/i,
  '中銀香港 BOC': /\bBANK\s+OF\s+CHINA\b/i,
  '渣打銀行': /\bSTANDARD\s+CHARTERED\b/i,
  'Citi 花旗': /\bCITIBANK\b/i,
  'DBS 星展': /\bDBS\b/i,
  'Mox Bank': /\bMOX\s+BANK\b/i,
  'ZA Bank': /\bZA\s+BANK\b/i,
  '東亞銀行 BEA': /\bBANK\s+OF\s+EAST\s+ASIA\b/i,
  AlipayHK: /\bALIPAYHK\b/i,
};

interface ManifestSample {
  id: string;
  datasetClass: 'payment_screenshot' | 'pdf_statement' | 'receipt_photo';
  sourceType: 'public_fetched' | 'public_schema_mirror' | 'synthetic_hk';
  sourceRef: string;
  filePath: string;
  gtPath: string;
  mimeType: string;
  sha256: string;
  gtSha256: string;
  bytes: number;
}

interface ManifestCompanion {
  suite: 'emails' | 'pii_samples' | 'duplicate_pairs' | 'ai_ocr_fixtures';
  id: string;
  filePath: string;
  sha256: string;
  bytes: number;
}

interface DatasetManifest {
  schemaVersion: string;
  seed: number;
  counts: {
    payment_screenshots: number;
    pdf_statements: number;
    receipt_photos: number;
    receipt_photos_public: number;
    receipt_photos_synthetic_hk: number;
    emails: number;
    pii_samples: number;
    duplicate_pairs: number;
    ai_ocr_fixtures: number;
    totalPrimarySamples: number;
    totalCompanionItems: number;
  };
  samples: ManifestSample[];
  companionFiles: ManifestCompanion[];
}

interface GroundTruthTx {
  dateKey: string;
  merchantName: string;
  merchantAliases?: string[];
  amountCents: number;
  txKind: string;
  expectedCategoryName: string | null;
  isPaymentNotice: boolean;
  isGenericFpsTransfer: boolean;
  lineItems?: Array<{
    name: string;
    amountCents: number;
    categoryName: string;
  }>;
}

interface GroundTruthSample {
  id: string;
  datasetClass: string;
  sourceType: string;
  sourceRef: string;
  filePath: string;
  mimeType: string;
  expectedBankOrMethod: string | null;
  expectedCurrency: string;
  expectedTransactions: GroundTruthTx[];
  expectedPiiTokens?: Array<{
    type: string;
    rawValue: string;
    mustPreserveNonPii: string[];
  }>;
  ocrText?: string;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCFullYear(year);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function readManifest(): DatasetManifest {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as DatasetManifest;
}

describe('R1 Dataset Integrity & Reproducibility', () => {
  it('documents public dataset sources (ICDAR 2019 SROIE & CORD-v2), licenses, and offline reproducibility in datasets/README.md', () => {
    expect(fs.existsSync(README_PATH)).toBe(true);
    const readme = fs.readFileSync(README_PATH, 'utf8');

    expect(readme).toContain('ICDAR 2019 SROIE');
    expect(readme).toContain('CORD-v2');
    expect(readme).toMatch(/MIT/i);
    expect(readme).toMatch(/CC-BY-4\.0/i);
    expect(readme).toContain('public-mirrors');
    expect(readme).toContain('--offline');
    expect(readme).toContain('dataset:fetch-public');
    expect(readme).toContain('dataset:generate');
  });

  it('meets required primary sample class counts (including public + synthetic_hk receipts) and companion suite counts', () => {
    expect(fs.existsSync(MANIFEST_PATH)).toBe(true);
    const manifest = readManifest();

    expect(Array.isArray(manifest.samples)).toBe(true);
    expect(Array.isArray(manifest.companionFiles)).toBe(true);

    const screenshots = manifest.samples.filter((s) => s.datasetClass === 'payment_screenshot');
    const statements = manifest.samples.filter((s) => s.datasetClass === 'pdf_statement');
    const receipts = manifest.samples.filter((s) => s.datasetClass === 'receipt_photo');
    const publicReceipts = receipts.filter(
      (s) => s.sourceType === 'public_schema_mirror' || s.sourceType === 'public_fetched',
    );
    const syntheticHkReceipts = receipts.filter((s) => s.sourceType === 'synthetic_hk');

    expect(screenshots.length).toBeGreaterThanOrEqual(18);
    expect(statements.length).toBeGreaterThanOrEqual(12);
    expect(receipts.length).toBeGreaterThanOrEqual(18);
    expect(publicReceipts.length).toBeGreaterThanOrEqual(1);
    expect(syntheticHkReceipts.length).toBeGreaterThanOrEqual(1);

    // Ensure both SROIE and CORD-v2 are represented in receipt_photos
    expect(publicReceipts.some((s) => s.sourceRef === 'ICDAR-2019-SROIE')).toBe(true);
    expect(publicReceipts.some((s) => s.sourceRef === 'CORD-v2')).toBe(true);

    const emails = manifest.companionFiles.filter((c) => c.suite === 'emails');
    const piiSamples = manifest.companionFiles.filter((c) => c.suite === 'pii_samples');
    const duplicatePairs = manifest.companionFiles.filter((c) => c.suite === 'duplicate_pairs');
    const aiOcrFixtures = manifest.companionFiles.filter((c) => c.suite === 'ai_ocr_fixtures');

    expect(emails.length).toBeGreaterThanOrEqual(16);
    expect(piiSamples.length).toBeGreaterThanOrEqual(15);
    expect(duplicatePairs.length).toBeGreaterThanOrEqual(16);
    expect(aiOcrFixtures.length).toBeGreaterThanOrEqual(6);

    // Manifest summary counts match actual arrays and IDs are unique
    expect(manifest.counts.payment_screenshots).toBe(screenshots.length);
    expect(manifest.counts.pdf_statements).toBe(statements.length);
    expect(manifest.counts.receipt_photos).toBe(receipts.length);
    expect(manifest.counts.receipt_photos_public).toBe(publicReceipts.length);
    expect(manifest.counts.receipt_photos_synthetic_hk).toBe(syntheticHkReceipts.length);
    expect(manifest.counts.emails).toBe(emails.length);
    expect(manifest.counts.pii_samples).toBe(piiSamples.length);
    expect(manifest.counts.duplicate_pairs).toBe(duplicatePairs.length);
    expect(manifest.counts.ai_ocr_fixtures).toBe(aiOcrFixtures.length);
    expect(manifest.counts.totalPrimarySamples).toBe(manifest.samples.length);
    expect(manifest.counts.totalCompanionItems).toBe(manifest.companionFiles.length);

    expect(new Set(manifest.samples.map((s) => s.id)).size).toBe(manifest.samples.length);
    expect(new Set(manifest.companionFiles.map((c) => c.id)).size).toBe(manifest.companionFiles.length);
  });

  it('matches all SHA-256 hashes on disk and validates every .gt.json and companion JSON schema', () => {
    const manifest = readManifest();

    for (const entry of manifest.samples) {
      const mediaAbs = path.join(DATASETS_DIR, entry.filePath);
      const gtAbs = path.join(DATASETS_DIR, entry.gtPath);

      expect(fs.existsSync(mediaAbs), `missing media file: ${entry.filePath}`).toBe(true);
      expect(fs.existsSync(gtAbs), `missing ground-truth file: ${entry.gtPath}`).toBe(true);

      const mediaBuf = fs.readFileSync(mediaAbs);
      const gtBuf = fs.readFileSync(gtAbs);

      expect(mediaBuf.length, `byte length mismatch for ${entry.id}`).toBe(entry.bytes);
      expect(sha256Hex(mediaBuf), `media sha256 mismatch for ${entry.id}`).toBe(entry.sha256);
      expect(sha256Hex(gtBuf), `gt sha256 mismatch for ${entry.id}`).toBe(entry.gtSha256);

      const gt = JSON.parse(gtBuf.toString('utf8')) as GroundTruthSample;
      expect(gt.id).toBe(entry.id);
      expect(VALID_DATASET_CLASSES.has(gt.datasetClass)).toBe(true);
      expect(gt.datasetClass).toBe(entry.datasetClass);
      expect(VALID_SOURCE_TYPES.has(gt.sourceType)).toBe(true);
      expect(gt.sourceType).toBe(entry.sourceType);
      expect(gt.sourceRef).toBe(entry.sourceRef);
      expect(gt.filePath).toBe(entry.filePath);
      expect(gt.mimeType).toBe(entry.mimeType);
      expect(gt.expectedBankOrMethod === null || typeof gt.expectedBankOrMethod === 'string').toBe(true);
      expect(gt.expectedCurrency).toMatch(/^[A-Z]{3}$/);
      expect(Array.isArray(gt.expectedTransactions)).toBe(true);
      expect(gt.expectedTransactions.length).toBeGreaterThan(0);

      for (const tx of gt.expectedTransactions) {
        expect(isValidCalendarDate(tx.dateKey), `invalid dateKey on ${entry.id}: ${tx.dateKey}`).toBe(true);
        expect(typeof tx.merchantName).toBe('string');
        expect(tx.merchantName.trim().length).toBeGreaterThan(0);
        expect(Number.isSafeInteger(tx.amountCents), `non-integer amountCents on ${entry.id}`).toBe(true);
        expect(tx.amountCents, `non-positive amountCents on ${entry.id}`).toBeGreaterThan(0);
        expect(VALID_TX_KINDS.has(tx.txKind), `invalid txKind on ${entry.id}: ${tx.txKind}`).toBe(true);
        expect(tx.expectedCategoryName === null || typeof tx.expectedCategoryName === 'string').toBe(true);
        expect(typeof tx.isPaymentNotice).toBe('boolean');
        expect(typeof tx.isGenericFpsTransfer).toBe('boolean');

        if (tx.lineItems !== undefined) {
          expect(Array.isArray(tx.lineItems)).toBe(true);
          for (const li of tx.lineItems) {
            expect(typeof li.name).toBe('string');
            expect(li.name.trim().length).toBeGreaterThan(0);
            expect(Number.isSafeInteger(li.amountCents) && li.amountCents > 0).toBe(true);
            expect(typeof li.categoryName).toBe('string');
            expect(li.categoryName.trim().length).toBeGreaterThan(0);
          }
        }
      }

      if (gt.expectedPiiTokens !== undefined) {
        expect(Array.isArray(gt.expectedPiiTokens)).toBe(true);
        for (const tok of gt.expectedPiiTokens) {
          expect(VALID_PII_TYPES.has(tok.type)).toBe(true);
          expect(typeof tok.rawValue).toBe('string');
          expect(tok.rawValue.length).toBeGreaterThan(0);
          expect(Array.isArray(tok.mustPreserveNonPii)).toBe(true);
        }
      }
    }

    for (const comp of manifest.companionFiles) {
      const compAbs = path.join(DATASETS_DIR, comp.filePath);
      expect(fs.existsSync(compAbs), `missing companion file: ${comp.filePath}`).toBe(true);
      const compBuf = fs.readFileSync(compAbs);
      expect(compBuf.length, `byte length mismatch for ${comp.id}`).toBe(comp.bytes);
      expect(sha256Hex(compBuf), `sha256 mismatch for ${comp.id}`).toBe(comp.sha256);

      const parsed = JSON.parse(compBuf.toString('utf8')) as { id?: string };
      expect(parsed.id).toBe(comp.id);
    }
  });

  it('verifies all .png files have valid PNG magic bytes and IHDR width/height > 0', () => {
    const manifest = readManifest();
    const pngSamples = manifest.samples.filter(
      (s) => s.mimeType === 'image/png' || s.filePath.toLowerCase().endsWith('.png'),
    );
    expect(pngSamples.length).toBeGreaterThanOrEqual(36);

    for (const entry of pngSamples) {
      const buf = fs.readFileSync(path.join(DATASETS_DIR, entry.filePath));
      expect(buf.length, `PNG too small: ${entry.filePath}`).toBeGreaterThanOrEqual(29);
      expect(buf.subarray(0, 8).equals(PNG_SIGNATURE), `invalid PNG magic bytes: ${entry.filePath}`).toBe(true);

      const ihdrLength = buf.readUInt32BE(8);
      const ihdrType = buf.subarray(12, 16).toString('ascii');
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);

      expect(ihdrLength, `invalid IHDR length: ${entry.filePath}`).toBe(13);
      expect(ihdrType, `first chunk is not IHDR: ${entry.filePath}`).toBe('IHDR');
      expect(width, `PNG width <= 0: ${entry.filePath}`).toBeGreaterThan(0);
      expect(height, `PNG height <= 0: ${entry.filePath}`).toBeGreaterThan(0);
    }
  });

  it('decodes every .pdf in datasets/generated/pdf_statements/ via pdfjs-dist with zero mojibake and expected header/transactions', async () => {
    const manifest = readManifest();
    const pdfDir = path.join(DATASETS_DIR, 'generated', 'pdf_statements');
    const diskPdfFiles = fs
      .readdirSync(pdfDir)
      .filter((name) => name.toLowerCase().endsWith('.pdf'))
      .sort();

    const manifestPdfs = manifest.samples.filter((s) => s.datasetClass === 'pdf_statement');
    expect(diskPdfFiles.length).toBe(manifestPdfs.length);
    expect(diskPdfFiles.length).toBeGreaterThanOrEqual(12);

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const standardFontDir = path.join(REPO_ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts');
    const standardFontDataUrl = fs.existsSync(standardFontDir)
      ? `${pathToFileURL(standardFontDir).href}/`
      : undefined;

    for (const fileName of diskPdfFiles) {
      const pdfAbs = path.join(pdfDir, fileName);
      const gtAbs = path.join(pdfDir, fileName.replace(/\.pdf$/i, '.gt.json'));
      expect(fs.existsSync(gtAbs), `missing gt for ${fileName}`).toBe(true);

      const pdfBytes = fs.readFileSync(pdfAbs);
      const headerStr = pdfBytes.subarray(0, 8).toString('latin1');
      const tailStr = pdfBytes.subarray(Math.max(0, pdfBytes.length - 16)).toString('latin1');
      expect(headerStr.startsWith('%PDF-1.4'), `unexpected PDF header in ${fileName}`).toBe(true);
      expect(tailStr.trimEnd().endsWith('%%EOF'), `missing %%EOF in ${fileName}`).toBe(true);

      const doc = await pdfjs.getDocument({
        data: new Uint8Array(pdfBytes),
        useSystemFonts: false,
        standardFontDataUrl,
        verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
      }).promise;

      expect(doc.numPages, `PDF has 0 pages: ${fileName}`).toBeGreaterThanOrEqual(1);

      const pageTexts: string[] = [];
      for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
        const page = await doc.getPage(pageNo);
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ('str' in item && typeof item.str === 'string' ? item.str : ''))
          .join(' ');
        pageTexts.push(text);
      }
      await doc.destroy();

      const fullText = pageTexts.join('\n').replace(/\s+/g, ' ').trim();
      expect(fullText.length, `empty extracted text in ${fileName}`).toBeGreaterThan(0);
      expect(fullText.includes('\uFFFD'), `mojibake U+FFFD detected in ${fileName}`).toBe(false);
      expect(fullText).toMatch(/Statement Date:/i);

      const gt = JSON.parse(fs.readFileSync(gtAbs, 'utf8')) as GroundTruthSample;
      if (gt.expectedBankOrMethod && BANK_HEADER_TOKENS[gt.expectedBankOrMethod]) {
        expect(
          fullText,
          `expected bank header (${gt.expectedBankOrMethod}) missing in ${fileName}`,
        ).toMatch(BANK_HEADER_TOKENS[gt.expectedBankOrMethod]!);
      }

      for (const tx of gt.expectedTransactions) {
        const merchantCandidates = [tx.merchantName, ...(tx.merchantAliases ?? [])];
        const matchedMerchant = merchantCandidates.some((candidate) => fullText.includes(candidate));
        expect(
          matchedMerchant,
          `expected merchant "${tx.merchantName}" missing from extracted text in ${fileName}`,
        ).toBe(true);

        const expectedDecimal = (tx.amountCents / 100).toFixed(2);
        expect(
          fullText.includes(expectedDecimal),
          `expected amount ${expectedDecimal} missing from extracted text in ${fileName}`,
        ).toBe(true);
      }
    }
  });
});

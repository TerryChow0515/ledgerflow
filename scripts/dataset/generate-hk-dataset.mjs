import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DATASET_SEED,
  assertValidGroundTruthSample,
  createPrng,
  sha256Hex,
} from './types.mjs';
import { buildTextPdf14, renderDocumentPng } from './png-pdf-encoder.mjs';
import {
  REPO_ROOT,
  ensurePublicMirrors,
  loadNormalizedPublicReceipts,
} from './fetch-public-datasets.mjs';
import { buildPaymentScreenshotSpecs } from './fixtures-screenshots.mjs';
import { buildPdfStatementSpecs } from './fixtures-statements.mjs';
import { buildHkReceiptSpecs } from './fixtures-receipts.mjs';
import { buildR2CompanionSuites } from './fixtures-r2.mjs';

function writeDeterministicJson(filePath, data) {
  const json = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(filePath, json, 'utf8');
  return Buffer.from(json, 'utf8');
}

export function generateHkDataset(rootDir = REPO_ROOT, seed = DEFAULT_DATASET_SEED) {
  const rng = createPrng(seed);
  const prngCheck = Math.floor(rng() * 1_000_000_000);

  ensurePublicMirrors(rootDir);
  const publicReceipts = loadNormalizedPublicReceipts(rootDir);

  const datasetsDir = path.join(rootDir, 'datasets');
  const genDir = path.join(datasetsDir, 'generated');
  fs.rmSync(genDir, { recursive: true, force: true });

  const subdirs = [
    'payment_screenshots',
    'pdf_statements',
    'receipt_photos',
    'emails',
    'pii_samples',
    'duplicate_pairs',
    'ai_ocr_fixtures',
  ];
  for (const sub of subdirs) {
    fs.mkdirSync(path.join(genDir, sub), { recursive: true });
  }

  const samples = [];
  const companionFiles = [];

  // 1. Payment Screenshots (>= 18)
  const screenshotSpecs = buildPaymentScreenshotSpecs();
  for (const spec of screenshotSpecs) {
    const mediaRel = `generated/payment_screenshots/${spec.id}.png`;
    const gtRel = `generated/payment_screenshots/${spec.id}.gt.json`;
    const mediaBuf = renderDocumentPng(spec.png);
    fs.writeFileSync(path.join(datasetsDir, mediaRel), mediaBuf);

    const sample = {
      id: spec.id,
      datasetClass: 'payment_screenshot',
      sourceType: 'synthetic_hk',
      sourceRef: 'hk-synthetic-v1',
      filePath: mediaRel,
      mimeType: 'image/png',
      expectedBankOrMethod: spec.expectedBankOrMethod,
      expectedCurrency: spec.expectedCurrency,
      expectedTransactions: spec.expectedTransactions,
      ocrText: spec.ocrText,
    };
    assertValidGroundTruthSample(sample);
    const gtBuf = writeDeterministicJson(path.join(datasetsDir, gtRel), sample);
    samples.push({
      id: sample.id,
      datasetClass: sample.datasetClass,
      sourceType: sample.sourceType,
      sourceRef: sample.sourceRef,
      filePath: mediaRel,
      gtPath: gtRel,
      mimeType: sample.mimeType,
      sha256: sha256Hex(mediaBuf),
      gtSha256: sha256Hex(gtBuf),
      bytes: mediaBuf.length,
    });
  }

  // 2. PDF Statements (>= 12)
  const statementSpecs = buildPdfStatementSpecs();
  for (const spec of statementSpecs) {
    const mediaRel = `generated/pdf_statements/${spec.id}.pdf`;
    const gtRel = `generated/pdf_statements/${spec.id}.gt.json`;
    const pdfBuf = buildTextPdf14(spec.pages, spec.title);
    fs.writeFileSync(path.join(datasetsDir, mediaRel), pdfBuf);

    const sample = {
      id: spec.id,
      datasetClass: 'pdf_statement',
      sourceType: 'synthetic_hk',
      sourceRef: 'hk-synthetic-v1',
      filePath: mediaRel,
      mimeType: 'application/pdf',
      expectedBankOrMethod: spec.expectedBankOrMethod,
      expectedCurrency: spec.expectedCurrency,
      expectedTransactions: spec.expectedTransactions,
      expectedPiiTokens: spec.expectedPiiTokens,
    };
    assertValidGroundTruthSample(sample);
    const gtBuf = writeDeterministicJson(path.join(datasetsDir, gtRel), sample);
    samples.push({
      id: sample.id,
      datasetClass: sample.datasetClass,
      sourceType: sample.sourceType,
      sourceRef: sample.sourceRef,
      filePath: mediaRel,
      gtPath: gtRel,
      mimeType: sample.mimeType,
      sha256: sha256Hex(pdfBuf),
      gtSha256: sha256Hex(gtBuf),
      bytes: pdfBuf.length,
    });
  }

  // 3a. Public Receipts (SROIE + CORD-v2 mirrors)
  for (const pub of publicReceipts) {
    const mediaRel = `generated/receipt_photos/${pub.id}.png`;
    const gtRel = `generated/receipt_photos/${pub.id}.gt.json`;
    const mediaBuf = fs.readFileSync(pub.mirrorImagePath);
    fs.writeFileSync(path.join(datasetsDir, mediaRel), mediaBuf);

    const sample = {
      id: pub.id,
      datasetClass: 'receipt_photo',
      sourceType: pub.sourceType,
      sourceRef: pub.sourceRef,
      filePath: mediaRel,
      mimeType: 'image/png',
      expectedBankOrMethod: pub.expectedBankOrMethod,
      expectedCurrency: pub.expectedCurrency,
      expectedTransactions: pub.expectedTransactions,
      ocrText: pub.ocrText,
    };
    assertValidGroundTruthSample(sample);
    const gtBuf = writeDeterministicJson(path.join(datasetsDir, gtRel), sample);
    samples.push({
      id: sample.id,
      datasetClass: sample.datasetClass,
      sourceType: sample.sourceType,
      sourceRef: sample.sourceRef,
      filePath: mediaRel,
      gtPath: gtRel,
      mimeType: sample.mimeType,
      sha256: sha256Hex(mediaBuf),
      gtSha256: sha256Hex(gtBuf),
      bytes: mediaBuf.length,
    });
  }

  // 3b. Synthetic HK Receipts (>= 8)
  const hkReceipts = buildHkReceiptSpecs();
  for (const spec of hkReceipts) {
    const mediaRel = `generated/receipt_photos/${spec.id}.png`;
    const gtRel = `generated/receipt_photos/${spec.id}.gt.json`;
    const mediaBuf = renderDocumentPng(spec.png);
    fs.writeFileSync(path.join(datasetsDir, mediaRel), mediaBuf);

    const sample = {
      id: spec.id,
      datasetClass: 'receipt_photo',
      sourceType: 'synthetic_hk',
      sourceRef: 'hk-synthetic-v1',
      filePath: mediaRel,
      mimeType: 'image/png',
      expectedBankOrMethod: spec.expectedBankOrMethod,
      expectedCurrency: spec.expectedCurrency,
      expectedTransactions: spec.expectedTransactions,
      ocrText: spec.ocrText,
    };
    assertValidGroundTruthSample(sample);
    const gtBuf = writeDeterministicJson(path.join(datasetsDir, gtRel), sample);
    samples.push({
      id: sample.id,
      datasetClass: sample.datasetClass,
      sourceType: sample.sourceType,
      sourceRef: sample.sourceRef,
      filePath: mediaRel,
      gtPath: gtRel,
      mimeType: sample.mimeType,
      sha256: sha256Hex(mediaBuf),
      gtSha256: sha256Hex(gtBuf),
      bytes: mediaBuf.length,
    });
  }

  // 4. R2 Companion Suites
  const suites = buildR2CompanionSuites();
  for (const [suiteName, items] of Object.entries(suites)) {
    for (const item of items) {
      const rel = `generated/${suiteName}/${item.id}.json`;
      const buf = writeDeterministicJson(path.join(datasetsDir, rel), item);
      companionFiles.push({
        suite: suiteName,
        id: item.id,
        filePath: rel,
        sha256: sha256Hex(buf),
        bytes: buf.length,
      });
    }
  }

  const counts = {
    payment_screenshots: screenshotSpecs.length,
    pdf_statements: statementSpecs.length,
    receipt_photos: publicReceipts.length + hkReceipts.length,
    receipt_photos_public: publicReceipts.length,
    receipt_photos_synthetic_hk: hkReceipts.length,
    emails: suites.emails.length,
    pii_samples: suites.pii_samples.length,
    duplicate_pairs: suites.duplicate_pairs.length,
    ai_ocr_fixtures: suites.ai_ocr_fixtures.length,
    totalPrimarySamples: samples.length,
    totalCompanionItems: companionFiles.length,
  };

  const manifest = {
    schemaVersion: '1.0',
    seed,
    prngCheck,
    counts,
    samples,
    companionFiles,
  };

  const manifestPath = path.join(datasetsDir, 'manifest.json');
  writeDeterministicJson(manifestPath, manifest);
  return { manifestPath, counts };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = generateHkDataset(REPO_ROOT, DEFAULT_DATASET_SEED);
  console.log(JSON.stringify(result, null, 2));
}

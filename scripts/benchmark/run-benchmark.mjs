import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '../..');

const require = createRequire(import.meta.url);

export const M3_LIB_FILES = [
  'apps/web/src/lib/pdf-statement.ts',
  'apps/web/src/lib/gmail-alerts.ts',
  'apps/web/src/lib/pii-redact.ts',
  'apps/web/src/lib/duplicate-entries.ts',
  'apps/web/src/lib/byok-ai.ts',
  'apps/web/src/lib/merchant-history-suggest.ts',
];

function installNodeBrowserGlobals() {
  const lsMap = new Map();
  const ssMap = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => void lsMap.set(k, String(v)),
      removeItem: (k) => void lsMap.delete(k),
      clear: () => void lsMap.clear(),
    },
    sessionStorage: {
      getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
      setItem: (k, v) => void ssMap.set(k, String(v)),
      removeItem: (k) => void ssMap.delete(k),
      clear: () => void ssMap.clear(),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout: (...args) => globalThis.setTimeout(...args),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    location: {
      origin: 'https://terrychow0515.github.io',
      pathname: '/ledgerflow/',
      search: '',
      reload: () => {},
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
    writable: true,
  });
}

function assertSharedDistBuilt(rootDir) {
  const distIndex = path.join(rootDir, 'packages', 'shared', 'dist', 'index.js');
  if (!fs.existsSync(distIndex)) {
    throw new Error(
      `Missing ${distIndex}. Please run "npm run build --workspace=@ledgerflow/shared" before running benchmarks.`,
    );
  }
}

export function computeFileHashes(rootDir) {
  const hashes = {};
  for (const rel of M3_LIB_FILES) {
    const abs = path.join(rootDir, rel);
    const buf = fs.readFileSync(abs);
    hashes[rel] = crypto.createHash('sha256').update(buf).digest('hex');
  }
  return hashes;
}

export function getGitHeadSha(rootDir) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function roundMetric(num) {
  return Number(num.toFixed(4));
}

function computeF1(tp, fp, fn) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    tp,
    fp,
    fn,
    precision: roundMetric(precision),
    recall: roundMetric(recall),
    f1: roundMetric(f1),
  };
}

function normMerchantLoose(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^#+\s*/, '')
    .replace(/\b(?:hkg|hong\s*kong|hk)\b/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function merchantMatches(actual, expectedName, aliases = []) {
  const a = normMerchantLoose(actual);
  if (!a) return false;
  const candidates = [expectedName, ...(Array.isArray(aliases) ? aliases : [])]
    .map(normMerchantLoose)
    .filter(Boolean);
  return candidates.some((c) => a === c || a.includes(c) || c.includes(a));
}

async function extractLinesFromPdfBuffer(pdfjsLib, buffer) {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    verbosity: 0,
  });
  const pdfDoc = await loadingTask.promise;
  const allLines = [];
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const content = await page.getTextContent();
    const positioned = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
      const text = rawItem.str.trim();
      if (!text) continue;
      const transform = rawItem.transform;
      positioned.push({
        x: transform?.[4] ?? 0,
        y: transform?.[5] ?? 0,
        text,
      });
    }
    positioned.sort((a, b) => b.y - a.y);
    const rows = [];
    for (const item of positioned) {
      const lastRow = rows[rows.length - 1];
      if (lastRow && Math.abs(lastRow.y - item.y) <= 3.5) {
        lastRow.items.push({ x: item.x, text: item.text });
      } else {
        rows.push({ y: item.y, items: [{ x: item.x, text: item.text }] });
      }
    }
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      const joined = row.items
        .map((i) => i.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (joined) allLines.push(joined);
    }
  }
  return allLines;
}

function buildStandardAccounts(starterAccounts) {
  const expenseAccounts = starterAccounts.filter((a) => a.kind === 'expense');
  const mkPay = (id, name, kind = 'liability', subType = 'credit_card') => ({
    id,
    name,
    kind,
    subType,
    currency: 'HKD',
    icon: kind === 'liability' ? '💳' : '🏦',
    sortOrder: 10,
    balanceCents: 0,
    isActive: true,
    statementDay: null,
    paymentDueDay: null,
    createdAt: '2026-12-01T00:00:00.000Z',
  });
  const paymentAccounts = [
    mkPay('acc_hsbc', 'HSBC Red Card', 'liability', 'credit_card'),
    mkPay('acc_hangseng', '恒生 MMPOWER', 'liability', 'credit_card'),
    mkPay('acc_boc', '中銀 Chill', 'liability', 'credit_card'),
    mkPay('acc_sc', '渣打 Smart Card', 'liability', 'credit_card'),
    mkPay('acc_citi', 'Citi Cash Back', 'liability', 'credit_card'),
    mkPay('acc_dbs', 'DBS Live Fresh', 'liability', 'credit_card'),
    mkPay('acc_bea', '東亞 BEA World', 'liability', 'credit_card'),
    mkPay('acc_mox', 'Mox Bank', 'asset', 'bank'),
    mkPay('acc_za', 'ZA Bank', 'asset', 'bank'),
    mkPay('acc_alipay', 'AlipayHK', 'asset', 'ewallet'),
    mkPay('acc_payme', 'PayMe', 'asset', 'ewallet'),
    mkPay('acc_wechat', 'WeChat Pay HK', 'asset', 'ewallet'),
    mkPay('acc_oct', '八達通', 'asset', 'octopus'),
  ];
  return { expenseAccounts, paymentAccounts, allAccounts: [...paymentAccounts, ...expenseAccounts] };
}

function normalizeJournalEntry(raw) {
  const lines = (raw.lines || []).map((l, idx) => ({
    id: l.id ?? `${raw.id}_l${idx}`,
    entryId: raw.id,
    accountId: l.accountId,
    accountName: l.accountName ?? l.accountId,
    accountKind: l.accountKind ?? 'liability',
    side: l.side ?? 'credit',
    deltaCents: l.deltaCents ?? raw.amountCents,
    note: l.note ?? null,
  }));
  return {
    id: raw.id,
    txKind: raw.txKind ?? 'expense',
    merchantName: raw.merchantName,
    amountCents: raw.amountCents,
    originalCurrency: raw.originalCurrency ?? 'HKD',
    originalAmountCents: raw.originalAmountCents ?? null,
    fxRate: raw.fxRate ?? 1,
    receiptKey: raw.receiptKey ?? null,
    note: raw.note ?? null,
    source: raw.source ?? 'manual',
    status: raw.status ?? 'confirmed',
    isRecurring: Boolean(raw.isRecurring),
    excludeFromBudget: Boolean(raw.excludeFromBudget),
    isUserLocked: true,
    isSplit: false,
    occurredAt: raw.occurredAt,
    createdAt: raw.createdAt ?? raw.occurredAt,
    tags: raw.tags ?? [],
    lines,
  };
}

export async function evaluateWorkspaceBenchmark(codeRootDir = REPO_ROOT, datasetsRootDir = REPO_ROOT) {
  assertSharedDistBuilt(codeRootDir);
  await import(pathToFileURL(require.resolve('fake-indexeddb/auto')).href);
  installNodeBrowserGlobals();

  const { createServer } = await import('vite');
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');

  const vite = await createServer({
    configFile: false,
    root: path.join(codeRootDir, 'apps', 'web'),
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
    logLevel: 'silent',
    resolve: {
      alias: {
        '@ledgerflow/shared': path.join(codeRootDir, 'packages', 'shared', 'dist', 'index.js'),
      },
    },
  });

  try {
    const [
      pdfMod,
      gmailMod,
      piiMod,
      dupMod,
      byokMod,
      vaultStoreMod,
      suggestMod,
    ] = await Promise.all([
      vite.ssrLoadModule('/src/lib/pdf-statement.ts'),
      vite.ssrLoadModule('/src/lib/gmail-alerts.ts'),
      vite.ssrLoadModule('/src/lib/pii-redact.ts'),
      vite.ssrLoadModule('/src/lib/duplicate-entries.ts'),
      vite.ssrLoadModule('/src/lib/byok-ai.ts'),
      vite.ssrLoadModule('/src/lib/local-engine/vault-store.ts'),
      vite.ssrLoadModule('/src/lib/merchant-history-suggest.ts'),
    ]);

    const starterVault = vaultStoreMod.createStarterVault(new Date('2026-12-15T12:00:00+08:00'));
    const { expenseAccounts, allAccounts } = buildStandardAccounts(starterVault.accounts);
    const catList = expenseAccounts.map((c) => ({ id: c.id, name: c.name }));
    const catIdByName = new Map(expenseAccounts.map((c) => [c.name, c.id]));

    const datasetsDir = path.join(datasetsRootDir, 'datasets');
    const manifest = JSON.parse(fs.readFileSync(path.join(datasetsDir, 'manifest.json'), 'utf8'));

    // --- 1. PDF Statements ---
    const pdfSamples = manifest.samples.filter((s) => s.datasetClass === 'pdf_statement');
    const pdfErrors = [];
    let pdfBankHits = 0;
    let pdfTxTp = 0;
    let pdfTxFp = 0;
    let pdfTxFn = 0;
    let pdfDateCorrect = 0;
    let pdfAmountCorrect = 0;
    let pdfMerchantCorrect = 0;
    let pdfTxKindCorrect = 0;
    let pdfCatCorrect = 0;
    let pdfCatTotal = 0;
    let pdfNoticeTp = 0;
    let pdfNoticeFp = 0;
    let pdfNoticeFn = 0;
    let pdfFpsTp = 0;
    let pdfFpsFp = 0;
    let pdfFpsFn = 0;

    for (const entry of pdfSamples) {
      const gt = JSON.parse(fs.readFileSync(path.join(datasetsDir, entry.gtPath), 'utf8'));
      const pdfBuf = fs.readFileSync(path.join(datasetsDir, entry.filePath));
      const lines = await extractLinesFromPdfBuffer(pdfjsLib, pdfBuf);
      const headerSample = `${path.basename(entry.filePath)}\n${lines.slice(0, 25).join('\n')}`;
      const detectedBank = pdfMod.detectBankHint(headerSample);

      if (detectedBank === gt.expectedBankOrMethod) {
        pdfBankHits += 1;
      } else {
        pdfErrors.push({
          id: gt.id,
          field: 'bankHint',
          expected: gt.expectedBankOrMethod,
          actual: detectedBank,
        });
      }

      const parsedRows = pdfMod.parseHkBankStatementLines(lines, {
        fallbackYear: 2026,
        expenseAccounts,
        merchantRules: [],
      });

      const usedRowIndices = new Set();
      for (const exp of gt.expectedTransactions) {
        // Match parsed row: prefer exact amount + merchant match; fallback to merchant match for FX error attribution
        let matchIdx = parsedRows.findIndex(
          (r, idx) =>
            !usedRowIndices.has(idx) &&
            r.amountCents === exp.amountCents &&
            merchantMatches(r.merchantName, exp.merchantName, exp.merchantAliases),
        );
        if (matchIdx < 0) {
          matchIdx = parsedRows.findIndex(
            (r, idx) =>
              !usedRowIndices.has(idx) &&
              merchantMatches(r.merchantName, exp.merchantName, exp.merchantAliases),
          );
        }
        if (matchIdx < 0) {
          matchIdx = parsedRows.findIndex(
            (r, idx) =>
              !usedRowIndices.has(idx) &&
              r.amountCents === exp.amountCents &&
              r.dateKey === exp.dateKey,
          );
        }

        if (matchIdx < 0) {
          pdfTxFn += 1;
          pdfErrors.push({
            id: gt.id,
            field: 'missingTransaction',
            expected: `${exp.dateKey} ${exp.merchantName} ${exp.amountCents}`,
            actual: null,
          });
          continue;
        }

        usedRowIndices.add(matchIdx);
        const row = parsedRows[matchIdx];
        pdfTxTp += 1;

        if (row.dateKey === exp.dateKey) {
          pdfDateCorrect += 1;
        } else {
          pdfErrors.push({
            id: gt.id,
            field: 'dateKey',
            merchant: exp.merchantName,
            expected: exp.dateKey,
            actual: row.dateKey,
          });
        }

        if (row.amountCents === exp.amountCents) {
          pdfAmountCorrect += 1;
        } else {
          pdfErrors.push({
            id: gt.id,
            field: 'amountCents',
            merchant: exp.merchantName,
            expected: exp.amountCents,
            actual: row.amountCents,
          });
        }

        if (merchantMatches(row.merchantName, exp.merchantName, exp.merchantAliases)) {
          pdfMerchantCorrect += 1;
        } else {
          pdfErrors.push({
            id: gt.id,
            field: 'merchantName',
            expected: exp.merchantName,
            actual: row.merchantName,
          });
        }

        if (row.txKind === exp.txKind) {
          pdfTxKindCorrect += 1;
        } else {
          pdfErrors.push({
            id: gt.id,
            field: 'txKind',
            merchant: exp.merchantName,
            expected: exp.txKind,
            actual: row.txKind,
          });
        }

        if (exp.expectedCategoryName !== null) {
          pdfCatTotal += 1;
          if (row.expenseAccountName === exp.expectedCategoryName) {
            pdfCatCorrect += 1;
          } else {
            pdfErrors.push({
              id: gt.id,
              field: 'category',
              merchant: exp.merchantName,
              expected: exp.expectedCategoryName,
              actual: row.expenseAccountName,
            });
          }
        }

        if (exp.isPaymentNotice && row.isPaymentNotice) pdfNoticeTp += 1;
        else if (!exp.isPaymentNotice && row.isPaymentNotice) pdfNoticeFp += 1;
        else if (exp.isPaymentNotice && !row.isPaymentNotice) pdfNoticeFn += 1;

        if (exp.isGenericFpsTransfer && row.isGenericFpsTransfer) pdfFpsTp += 1;
        else if (!exp.isGenericFpsTransfer && row.isGenericFpsTransfer) pdfFpsFp += 1;
        else if (exp.isGenericFpsTransfer && !row.isGenericFpsTransfer) pdfFpsFn += 1;
      }

      for (let idx = 0; idx < parsedRows.length; idx++) {
        if (!usedRowIndices.has(idx)) {
          pdfTxFp += 1;
          pdfErrors.push({
            id: gt.id,
            field: 'extraTransaction',
            expected: null,
            actual: `${parsedRows[idx].dateKey} ${parsedRows[idx].merchantName} ${parsedRows[idx].amountCents}`,
          });
        }
      }
    }

    const pdfTxStats = computeF1(pdfTxTp, pdfTxFp, pdfTxFn);
    const pdfNoticeStats = computeF1(pdfNoticeTp, pdfNoticeFp, pdfNoticeFn);
    const pdfFpsStats = computeF1(pdfFpsTp, pdfFpsFp, pdfFpsFn);

    // --- 2. Payment Screenshots (Bank/Method Hint Detection via OCR text) ---
    const ssSamples = manifest.samples.filter((s) => s.datasetClass === 'payment_screenshot');
    const ssErrors = [];
    let ssBankHits = 0;
    for (const entry of ssSamples) {
      const gt = JSON.parse(fs.readFileSync(path.join(datasetsDir, entry.gtPath), 'utf8'));
      const detected = pdfMod.detectBankHint(gt.ocrText || '');
      if (detected === gt.expectedBankOrMethod) {
        ssBankHits += 1;
      } else {
        ssErrors.push({
          id: gt.id,
          expected: gt.expectedBankOrMethod,
          actual: detected,
        });
      }
    }

    // --- 3. Gmail Alert Emails ---
    const emailFiles = manifest.companionFiles.filter((f) => f.suite === 'emails');
    const emailErrors = [];
    let emailParseDecisionCorrect = 0;
    let emailBankHits = 0;
    let emailAmountCorrect = 0;
    let emailMerchantCorrect = 0;
    let emailTxKindCorrect = 0;
    let emailCatCorrect = 0;
    let emailCatTotal = 0;
    let emailNoticeCorrect = 0;
    let emailPositiveTotal = 0;

    for (const f of emailFiles) {
      const item = JSON.parse(fs.readFileSync(path.join(datasetsDir, f.filePath), 'utf8'));
      const row = gmailMod.parseBankAlertEmail(
        {
          id: item.id,
          from: item.from,
          subject: item.subject,
          bodyText: item.bodyText,
          internalDateMs: item.internalDateMs,
        },
        { accounts: allAccounts, merchantRules: [] },
      );

      if (item.expected === null) {
        if (row === null) {
          emailParseDecisionCorrect += 1;
        } else {
          emailErrors.push({ id: item.id, field: 'falsePositive', expected: null, actual: row.merchantName });
        }
        continue;
      }

      emailPositiveTotal += 1;
      if (row === null) {
        emailErrors.push({ id: item.id, field: 'missedEmail', expected: item.expected.amountCents, actual: null });
        continue;
      }
      emailParseDecisionCorrect += 1;

      if (row.bankHint === item.expected.bankHint) emailBankHits += 1;
      else emailErrors.push({ id: item.id, field: 'bankHint', expected: item.expected.bankHint, actual: row.bankHint });

      if (row.amountCents === item.expected.amountCents) emailAmountCorrect += 1;
      else emailErrors.push({ id: item.id, field: 'amountCents', expected: item.expected.amountCents, actual: row.amountCents });

      if (merchantMatches(row.merchantName, item.expected.merchantName, [])) emailMerchantCorrect += 1;
      else emailErrors.push({ id: item.id, field: 'merchantName', expected: item.expected.merchantName, actual: row.merchantName });

      if (row.txKind === item.expected.txKind) emailTxKindCorrect += 1;
      else emailErrors.push({ id: item.id, field: 'txKind', expected: item.expected.txKind, actual: row.txKind });

      if (item.expected.category !== undefined && item.expected.category !== null) {
        emailCatTotal += 1;
        if (row.expenseAccountName === item.expected.category) emailCatCorrect += 1;
        else emailErrors.push({ id: item.id, field: 'category', expected: item.expected.category, actual: row.expenseAccountName });
      }

      if (row.isPaymentNotice === Boolean(item.expected.isPaymentNotice)) emailNoticeCorrect += 1;
      else emailErrors.push({ id: item.id, field: 'isPaymentNotice', expected: Boolean(item.expected.isPaymentNotice), actual: row.isPaymentNotice });
    }

    // --- 4. PII Redaction ---
    const piiFiles = manifest.companionFiles.filter((f) => f.suite === 'pii_samples');
    const piiErrors = [];
    let piiTp = 0;
    let piiFn = 0;
    let nonPiiTotal = 0;
    let nonPiiPreserved = 0;
    let piiFp = 0;

    for (const f of piiFiles) {
      const item = JSON.parse(fs.readFileSync(path.join(datasetsDir, f.filePath), 'utf8'));
      const textRes = piiMod.redactPiiText(item.text);
      const linesRes = piiMod.redactStatementLinesForAi(item.text.split('\n'));
      const linesJoined = linesRes.sanitizedLines.join('\n');

      for (const span of item.spans) {
        if (span.placeholder === '[DROPPED_HEADER]') {
          const valuePart = span.raw.includes(':')
            ? span.raw.split(':').slice(1).join(':').trim()
            : span.raw.includes('：')
              ? span.raw.split('：').slice(1).join('：').trim()
              : span.raw;
          const redactedOrDropped = !linesJoined.includes(valuePart) && !linesJoined.includes(span.raw);
          if (redactedOrDropped) {
            piiTp += 1;
          } else {
            piiFn += 1;
            piiErrors.push({ id: item.id, field: 'headerDrop', expected: 'dropped/redacted', actual: linesJoined });
          }
        } else {
          const isRedacted = !textRes.text.includes(span.raw) && !linesJoined.includes(span.raw);
          if (isRedacted) {
            piiTp += 1;
          } else {
            piiFn += 1;
            piiErrors.push({ id: item.id, field: `span:${span.type}`, expected: span.placeholder, actual: textRes.text });
          }
        }
      }

      for (const keep of item.mustPreserveNonPii) {
        nonPiiTotal += 1;
        if (textRes.text.includes(keep) && linesJoined.includes(keep)) {
          nonPiiPreserved += 1;
        } else {
          piiFp += 1;
          piiErrors.push({ id: item.id, field: 'overRedaction', expected: keep, actual: linesJoined });
        }
      }
    }

    const piiStats = computeF1(piiTp, piiFp, piiFn);

    // --- 5. Duplicate Detection ---
    const dupFiles = manifest.companionFiles.filter((f) => f.suite === 'duplicate_pairs');
    const dupErrors = [];
    let dupTp = 0;
    let dupFp = 0;
    let dupFn = 0;
    let dupKeepCorrect = 0;
    let dupKeepTotal = 0;

    for (const f of dupFiles) {
      const item = JSON.parse(fs.readFileSync(path.join(datasetsDir, f.filePath), 'utf8'));
      const entries = item.entries.map(normalizeJournalEntry);
      const groups = dupMod.findSamePaymentDuplicateGroups(entries, {
        lookbackDays: 90,
        now: new Date('2026-12-20T12:00:00+08:00'),
      });
      const detectedDup = groups.length === 1 && groups[0].entries.length === entries.length;

      if (item.expectedDuplicate) {
        if (detectedDup) {
          dupTp += 1;
          if (item.recommendedKeepId) {
            dupKeepTotal += 1;
            if (groups[0].recommendedKeepId === item.recommendedKeepId) {
              dupKeepCorrect += 1;
            } else {
              dupErrors.push({
                id: item.id,
                field: 'recommendedKeepId',
                expected: item.recommendedKeepId,
                actual: groups[0].recommendedKeepId,
              });
            }
          }
        } else {
          dupFn += 1;
          dupErrors.push({
            id: item.id,
            field: 'missedDuplicate',
            expected: entries.length,
            actual: groups.map((g) => g.entries.length),
          });
        }
      } else {
        if (groups.length === 0) {
          // true negative
        } else {
          dupFp += 1;
          dupErrors.push({
            id: item.id,
            field: 'falseDuplicate',
            expected: 0,
            actual: groups.length,
          });
        }
      }
    }
    const dupStats = computeF1(dupTp, dupFp, dupFn);

    // --- 6. AI OCR / Re-Parse Deterministic Fixtures ---
    const aiFiles = manifest.companionFiles.filter((f) => f.suite === 'ai_ocr_fixtures');
    const aiErrors = [];
    let aiPassed = 0;
    const fixtureCategories = [
      { id: 'cat_food', name: '餐飲' },
      { id: 'cat_transport', name: '交通' },
      { id: 'cat_daily', name: '日常雜費' },
      { id: 'cat_health', name: '醫療保健' },
      { id: 'cat_uncat', name: vaultStoreMod.SYSTEM_UNCAT_NAME },
    ];
    const hasPureAiHelpers =
      typeof byokMod.parseReceiptOcrResponsePayload === 'function' &&
      typeof byokMod.parseBankStatementAiResponsePayload === 'function' &&
      typeof byokMod.buildReceiptOcrPrompt === 'function' &&
      typeof byokMod.buildStatementAiPrompt === 'function';

    for (const f of aiFiles) {
      const fx = JSON.parse(fs.readFileSync(path.join(datasetsDir, f.filePath), 'utf8'));
      try {
        if (fx.kind === 'receipt_ocr') {
          if (typeof byokMod.parseReceiptOcrResponsePayload === 'function') {
            const parsed = byokMod.parseReceiptOcrResponsePayload(
              fx.rawAiResponse,
              `receipts/${fx.id}.png`,
              fixtureCategories,
              '2026-12-15T12:00:00+08:00',
            );
            const ok =
              parsed.merchantName === fx.expected.merchantName &&
              (!fx.expected.amountCents || parsed.amountCents === fx.expected.amountCents) &&
              (!fx.expected.originalAmountCents || parsed.originalAmountCents === fx.expected.originalAmountCents) &&
              (!fx.expected.currency || parsed.originalCurrency === fx.expected.currency) &&
              (!fx.expected.categoryName || parsed.suggestedExpenseAccountName === fx.expected.categoryName);
            if (ok) aiPassed += 1;
            else aiErrors.push({ id: fx.id, expected: fx.expected, actual: parsed });
          } else {
            aiErrors.push({ id: fx.id, expected: 'parseReceiptOcrResponsePayload export', actual: 'missing' });
          }
        } else if (fx.kind === 'receipt_ocr_batch') {
          if (typeof byokMod.parseReceiptOcrResponsePayload === 'function') {
            const parsed = byokMod.parseReceiptOcrResponsePayload(
              fx.rawAiResponse,
              `receipts/${fx.id}.png`,
              fixtureCategories,
              '2026-12-15T12:00:00+08:00',
            );
            const batch = parsed.batchItems ?? [];
            const noticeCount = batch.filter((b) => b.isPaymentNotice).length;
            const ok =
              batch.length === fx.expected.batchCount &&
              (!fx.expected.primaryMerchantName || parsed.merchantName === fx.expected.primaryMerchantName) &&
              (fx.expected.paymentNoticeCount === undefined || noticeCount === fx.expected.paymentNoticeCount);
            if (ok) aiPassed += 1;
            else aiErrors.push({ id: fx.id, expected: fx.expected, actual: { merchantName: parsed.merchantName, batchCount: batch.length, noticeCount } });
          } else {
            const obj = JSON.parse(fx.rawAiResponse);
            const rawArr = Array.isArray(obj) ? obj : obj.batchItems;
            const batch = byokMod.normalizeOcrBatchItems(rawArr, fixtureCategories, '2026-12-15T12:00:00+08:00');
            const ok =
              batch.length === fx.expected.batchCount &&
              (!fx.expected.primaryMerchantName || batch[0]?.merchantName === fx.expected.primaryMerchantName);
            if (ok) aiPassed += 1;
            else aiErrors.push({ id: fx.id, expected: fx.expected, actual: { batchCount: batch.length } });
          }
        } else if (fx.kind === 'statement_reparse') {
          if (typeof byokMod.parseBankStatementAiResponsePayload === 'function') {
            const rows = byokMod.parseBankStatementAiResponsePayload(
              fx.rawAiResponse,
              fixtureCategories,
              '2026-12-15',
            );
            const ok =
              rows.length === fx.expected.validRowCount &&
              rows[0]?.suggestedExpenseAccountId === fx.expected.firstSuggestedExpenseAccountId &&
              rows[1]?.suggestedExpenseAccountId === fx.expected.secondSuggestedExpenseAccountId;
            if (ok) aiPassed += 1;
            else aiErrors.push({ id: fx.id, expected: fx.expected, actual: rows });
          } else {
            aiErrors.push({ id: fx.id, expected: 'parseBankStatementAiResponsePayload export', actual: 'missing' });
          }
        }
      } catch (err) {
        aiErrors.push({ id: fx.id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    // --- Aggregate Metrics ---
    const totalExpectedPdfTx = pdfTxTp + pdfTxFn;
    const bankHintTotal = pdfSamples.length + ssSamples.length + emailPositiveTotal;
    const bankHintHits = pdfBankHits + ssBankHits + emailBankHits;

    const metrics = {
      overall: {
        bankAndMethodRecognitionRate: roundMetric(bankHintTotal > 0 ? bankHintHits / bankHintTotal : 0),
        pdfTransactionF1: pdfTxStats.f1,
        gmailAlertAccuracy: roundMetric(emailFiles.length > 0 ? emailParseDecisionCorrect / emailFiles.length : 0),
        piiRedactionF1: piiStats.f1,
        duplicateDetectionF1: dupStats.f1,
        aiOcrFixtureAccuracy: roundMetric(aiFiles.length > 0 ? aiPassed / aiFiles.length : 0),
      },
      pdfStatements: {
        statementCount: pdfSamples.length,
        bankHintHits,
        bankHintAccuracy: roundMetric(pdfSamples.length > 0 ? pdfBankHits / pdfSamples.length : 0),
        expectedTransactions: totalExpectedPdfTx,
        parsedTransactions: pdfTxTp + pdfTxFp,
        ...pdfTxStats,
        dateAccuracy: roundMetric(pdfTxTp > 0 ? pdfDateCorrect / pdfTxTp : 0),
        amountExactCentsAccuracy: roundMetric(pdfTxTp > 0 ? pdfAmountCorrect / pdfTxTp : 0),
        merchantMatchRate: roundMetric(pdfTxTp > 0 ? pdfMerchantCorrect / pdfTxTp : 0),
        txKindAccuracy: roundMetric(pdfTxTp > 0 ? pdfTxKindCorrect / pdfTxTp : 0),
        categoryAccuracy: roundMetric(pdfCatTotal > 0 ? pdfCatCorrect / pdfCatTotal : 0),
        paymentNoticeF1: pdfNoticeStats.f1,
        genericFpsF1: pdfFpsStats.f1,
      },
      paymentScreenshots: {
        screenshotCount: ssSamples.length,
        bankOrMethodHits: ssBankHits,
        bankOrMethodAccuracy: roundMetric(ssSamples.length > 0 ? ssBankHits / ssSamples.length : 0),
      },
      gmailAlerts: {
        emailCount: emailFiles.length,
        parseDecisionAccuracy: roundMetric(emailFiles.length > 0 ? emailParseDecisionCorrect / emailFiles.length : 0),
        bankHintAccuracy: roundMetric(emailPositiveTotal > 0 ? emailBankHits / emailPositiveTotal : 0),
        amountAccuracy: roundMetric(emailPositiveTotal > 0 ? emailAmountCorrect / emailPositiveTotal : 0),
        merchantAccuracy: roundMetric(emailPositiveTotal > 0 ? emailMerchantCorrect / emailPositiveTotal : 0),
        txKindAccuracy: roundMetric(emailPositiveTotal > 0 ? emailTxKindCorrect / emailPositiveTotal : 0),
        categoryAccuracy: roundMetric(emailCatTotal > 0 ? emailCatCorrect / emailCatTotal : 0),
        paymentNoticeAccuracy: roundMetric(emailPositiveTotal > 0 ? emailNoticeCorrect / emailPositiveTotal : 0),
      },
      piiRedaction: {
        sampleCount: piiFiles.length,
        piiSpanRecall: piiStats.recall,
        nonPiiPreservationPrecision: roundMetric(nonPiiTotal > 0 ? nonPiiPreserved / nonPiiTotal : 1),
        f1: piiStats.f1,
        tp: piiTp,
        fp: piiFp,
        fn: piiFn,
      },
      duplicateDetection: {
        pairCount: dupFiles.length,
        ...dupStats,
        keepRecommendationAccuracy: roundMetric(dupKeepTotal > 0 ? dupKeepCorrect / dupKeepTotal : 1),
      },
      aiOcrFixtures: {
        fixtureCount: aiFiles.length,
        passedCount: aiPassed,
        accuracy: roundMetric(aiFiles.length > 0 ? aiPassed / aiFiles.length : 0),
        pureHelpersExported: hasPureAiHelpers,
      },
    };

    // Quick sanity check that learning memory module integration is callable
    const learningCheck = typeof suggestMod.suggestFromMerchantHistory === 'function';

    return {
      schemaVersion: '1.0',
      evaluatedAt: new Date().toISOString(),
      gitHead: getGitHeadSha(codeRootDir),
      datasetSeed: manifest.seed,
      fileHashes: computeFileHashes(codeRootDir),
      learningSuggestAvailable: learningCheck,
      metrics,
      errors: {
        pdfStatements: pdfErrors,
        paymentScreenshots: ssErrors,
        gmailAlerts: emailErrors,
        piiRedaction: piiErrors,
        duplicateDetection: dupErrors,
        aiOcrFixtures: aiErrors,
      },
    };
  } finally {
    await vite.close();
  }
}

export async function evaluateFromGitRef(gitRef, repoRoot = REPO_ROOT) {
  assertSharedDistBuilt(repoRoot);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-baseline-'));
  try {
    execFileSync('git', ['worktree', 'add', '--detach', tmpDir, gitRef], {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    // Ensure node_modules and packages/shared/dist are available in the worktree
    const tmpNm = path.join(tmpDir, 'node_modules');
    if (!fs.existsSync(tmpNm)) {
      fs.symlinkSync(path.join(repoRoot, 'node_modules'), tmpNm, 'junction');
    }
    const tmpSharedDist = path.join(tmpDir, 'packages', 'shared', 'dist');
    if (!fs.existsSync(tmpSharedDist)) {
      fs.cpSync(path.join(repoRoot, 'packages', 'shared', 'dist'), tmpSharedDist, { recursive: true });
    }
    return await evaluateWorkspaceBenchmark(tmpDir, repoRoot);
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', tmpDir], {
        cwd: repoRoot,
        stdio: 'pipe',
      });
    } catch {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

function pct(v) {
  return `${(v * 100).toFixed(1)}%`;
}

function deltaPct(base, opt) {
  const diff = (opt - base) * 100;
  const sign = diff > 0 ? '+' : '';
  return `${sign}${diff.toFixed(1)} pp`;
}

function buildComparisonRows(baselineMetrics, currentMetrics) {
  const b = baselineMetrics;
  const c = currentMetrics;
  return [
    ['Overall: Bank/Method Recognition', b.overall.bankAndMethodRecognitionRate, c.overall.bankAndMethodRecognitionRate],
    ['Overall: PDF Transaction F1', b.overall.pdfTransactionF1, c.overall.pdfTransactionF1],
    ['Overall: Gmail Parse Decision Accuracy', b.overall.gmailAlertAccuracy, c.overall.gmailAlertAccuracy],
    ['Overall: PII Redaction F1', b.overall.piiRedactionF1, c.overall.piiRedactionF1],
    ['Overall: Duplicate Detection F1', b.overall.duplicateDetectionF1, c.overall.duplicateDetectionF1],
    ['Overall: AI OCR Fixtures Accuracy', b.overall.aiOcrFixtureAccuracy, c.overall.aiOcrFixtureAccuracy],
    ['PDF: Bank Hint Accuracy', b.pdfStatements.bankHintAccuracy, c.pdfStatements.bankHintAccuracy],
    ['PDF: Date Accuracy', b.pdfStatements.dateAccuracy, c.pdfStatements.dateAccuracy],
    ['PDF: Amount Exact-Cents Accuracy', b.pdfStatements.amountExactCentsAccuracy, c.pdfStatements.amountExactCentsAccuracy],
    ['PDF: Merchant Match Rate', b.pdfStatements.merchantMatchRate, c.pdfStatements.merchantMatchRate],
    ['PDF: TxKind Accuracy', b.pdfStatements.txKindAccuracy, c.pdfStatements.txKindAccuracy],
    ['PDF: Category Accuracy', b.pdfStatements.categoryAccuracy, c.pdfStatements.categoryAccuracy],
    ['PDF: Payment Notice F1', b.pdfStatements.paymentNoticeF1, c.pdfStatements.paymentNoticeF1],
    ['PDF: Generic FPS F1', b.pdfStatements.genericFpsF1, c.pdfStatements.genericFpsF1],
    ['Screenshots: Method Hint Accuracy', b.paymentScreenshots.bankOrMethodAccuracy, c.paymentScreenshots.bankOrMethodAccuracy],
    ['Gmail: Bank Hint Accuracy', b.gmailAlerts.bankHintAccuracy, c.gmailAlerts.bankHintAccuracy],
    ['Gmail: Amount Accuracy', b.gmailAlerts.amountAccuracy, c.gmailAlerts.amountAccuracy],
    ['Gmail: Merchant Accuracy', b.gmailAlerts.merchantAccuracy, c.gmailAlerts.merchantAccuracy],
    ['Gmail: TxKind Accuracy', b.gmailAlerts.txKindAccuracy, c.gmailAlerts.txKindAccuracy],
    ['Gmail: Category Accuracy', b.gmailAlerts.categoryAccuracy, c.gmailAlerts.categoryAccuracy],
    ['PII: Span Recall', b.piiRedaction.piiSpanRecall, c.piiRedaction.piiSpanRecall],
    ['PII: Non-PII Preservation Precision', b.piiRedaction.nonPiiPreservationPrecision, c.piiRedaction.nonPiiPreservationPrecision],
    ['Duplicate: Precision', b.duplicateDetection.precision, c.duplicateDetection.precision],
    ['Duplicate: Recall', b.duplicateDetection.recall, c.duplicateDetection.recall],
    ['Duplicate: Keep Recommendation Accuracy', b.duplicateDetection.keepRecommendationAccuracy, c.duplicateDetection.keepRecommendationAccuracy],
  ];
}

function formatMarkdownReport(report) {
  const lines = [
    '# LedgerFlow R2 Offline Parser & Detection Benchmark Report',
    '',
    `- **Generated At**: ${report.generatedAt}`,
    `- **Dataset Seed**: ${report.datasetSeed}`,
    `- **Baseline Git HEAD**: \`${report.baseline.gitHead}\` (captured ${report.baseline.evaluatedAt})`,
    `- **Optimized Git HEAD**: \`${report.optimized.gitHead}\``,
    '',
    '## Summary Comparison (Baseline vs Optimized)',
    '',
    '| Metric | Baseline | Optimized | Delta |',
    '|---|---:|---:|---:|',
  ];

  for (const row of report.comparison) {
    lines.push(`| ${row.metric} | ${pct(row.baseline)} | ${pct(row.optimized)} | ${row.deltaLabel} |`);
  }

  lines.push('', '## Error Analysis (Baseline vs Optimized Remaining Errors)', '');
  for (const suite of Object.keys(report.optimized.errors)) {
    const baseErrs = report.baseline.errors[suite] ?? [];
    const optErrs = report.optimized.errors[suite] ?? [];
    lines.push(`### ${suite} (Baseline errors: ${baseErrs.length}, Optimized errors: ${optErrs.length})`);
    if (optErrs.length === 0) {
      lines.push('- 0 remaining errors.');
    } else {
      for (const err of optErrs.slice(0, 15)) {
        lines.push(`- \`${JSON.stringify(err)}\``);
      }
    }
    if (baseErrs.length > 0 && optErrs.length < baseErrs.length) {
      const optSet = new Set(optErrs.map((e) => JSON.stringify(e)));
      const fixedSample = baseErrs.find((e) => !optSet.has(JSON.stringify(e))) ?? baseErrs[0];
      lines.push(`- Fixed ${baseErrs.length - optErrs.length} baseline defect(s) (sample fixed: \`${JSON.stringify(fixedSample)}\`).`);
    }
    lines.push('');
  }

  return lines.join('\n') + '\n';
}

async function main() {
  const args = process.argv.slice(2);
  const refIdx = args.indexOf('--baseline-ref');
  const baselineRef = refIdx >= 0 ? args[refIdx + 1] : null;

  const reportsDir = path.join(REPO_ROOT, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const baselinePath = path.join(reportsDir, 'baseline-metrics.json');

  let baselineResult;
  if (baselineRef) {
    baselineResult = await evaluateFromGitRef(baselineRef, REPO_ROOT);
  } else if (fs.existsSync(baselinePath)) {
    baselineResult = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  } else {
    throw new Error(
      `Missing ${baselinePath}. Run "node scripts/benchmark/baseline-snapshot.mjs" on unmodified baseline first, or pass "--baseline-ref <commit>".`,
    );
  }

  const optimizedResult = await evaluateWorkspaceBenchmark(REPO_ROOT, REPO_ROOT);
  const rawRows = buildComparisonRows(baselineResult.metrics, optimizedResult.metrics);
  const comparison = rawRows.map(([metric, baseline, optimized]) => ({
    metric,
    baseline,
    optimized,
    delta: roundMetric(optimized - baseline),
    deltaLabel: deltaPct(baseline, optimized),
  }));

  const report = {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    datasetSeed: optimizedResult.datasetSeed,
    baseline: baselineResult,
    optimized: optimizedResult,
    comparison,
  };

  const jsonOut = path.join(reportsDir, 'benchmark-report.json');
  const mdOut = path.join(reportsDir, 'benchmark-report.md');
  fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdOut, formatMarkdownReport(report), 'utf8');

  console.log('\n=== LedgerFlow R2 Benchmark Summary ===');
  for (const row of comparison.slice(0, 15)) {
    console.log(
      `${row.metric.padEnd(42)} ${pct(row.baseline).padStart(7)} -> ${pct(row.optimized).padStart(7)} (${row.deltaLabel})`,
    );
  }
  console.log(`\nReports written to:\n- ${jsonOut}\n- ${mdOut}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

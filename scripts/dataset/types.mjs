import crypto from 'node:crypto';

export const DEFAULT_DATASET_SEED = 20261215;

export const VALID_DATASET_CLASSES = new Set([
  'payment_screenshot',
  'pdf_statement',
  'receipt_photo',
]);

export const VALID_SOURCE_TYPES = new Set([
  'public_fetched',
  'public_schema_mirror',
  'synthetic_hk',
]);

export const VALID_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'application/pdf',
]);

export const VALID_TX_KINDS = new Set([
  'expense',
  'income',
  'refund',
  'transfer',
]);

export const VALID_PII_TYPES = new Set([
  'email',
  'hkid',
  'card',
  'account',
  'phone',
  'name',
  'address',
  'fps_id',
]);

/**
 * Deterministic Mulberry32 PRNG
 */
export function createPrng(seed = DEFAULT_DATASET_SEED) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickOne(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

export function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

export function sha256Hex(bufferOrString) {
  return crypto.createHash('sha256').update(bufferOrString).digest('hex');
}

export function assertValidGroundTruthSample(sample) {
  if (!sample || typeof sample !== 'object') {
    throw new Error('Sample must be an object');
  }
  if (typeof sample.id !== 'string' || !sample.id) {
    throw new Error(`Invalid sample id: ${String(sample.id)}`);
  }
  if (!VALID_DATASET_CLASSES.has(sample.datasetClass)) {
    throw new Error(`Invalid datasetClass on ${sample.id}: ${sample.datasetClass}`);
  }
  if (!VALID_SOURCE_TYPES.has(sample.sourceType)) {
    throw new Error(`Invalid sourceType on ${sample.id}: ${sample.sourceType}`);
  }
  if (typeof sample.sourceRef !== 'string' || !sample.sourceRef) {
    throw new Error(`Invalid sourceRef on ${sample.id}`);
  }
  if (typeof sample.filePath !== 'string' || !sample.filePath) {
    throw new Error(`Invalid filePath on ${sample.id}`);
  }
  if (!VALID_MIME_TYPES.has(sample.mimeType)) {
    throw new Error(`Invalid mimeType on ${sample.id}: ${sample.mimeType}`);
  }
  if (sample.expectedBankOrMethod !== null && typeof sample.expectedBankOrMethod !== 'string') {
    throw new Error(`Invalid expectedBankOrMethod on ${sample.id}`);
  }
  if (typeof sample.expectedCurrency !== 'string' || !/^[A-Z]{3}$/.test(sample.expectedCurrency)) {
    throw new Error(`Invalid expectedCurrency on ${sample.id}: ${sample.expectedCurrency}`);
  }
  if (!Array.isArray(sample.expectedTransactions) || sample.expectedTransactions.length === 0) {
    throw new Error(`expectedTransactions must be a non-empty array on ${sample.id}`);
  }
  for (const [idx, tx] of sample.expectedTransactions.entries()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tx.dateKey)) {
      throw new Error(`Invalid dateKey on ${sample.id}[${idx}]: ${tx.dateKey}`);
    }
    if (typeof tx.merchantName !== 'string' || !tx.merchantName.trim()) {
      throw new Error(`Invalid merchantName on ${sample.id}[${idx}]`);
    }
    if (!Number.isSafeInteger(tx.amountCents) || tx.amountCents <= 0) {
      throw new Error(`amountCents must be positive safe integer on ${sample.id}[${idx}]: ${tx.amountCents}`);
    }
    if (!VALID_TX_KINDS.has(tx.txKind)) {
      throw new Error(`Invalid txKind on ${sample.id}[${idx}]: ${tx.txKind}`);
    }
    if (tx.expectedCategoryName !== null && typeof tx.expectedCategoryName !== 'string') {
      throw new Error(`Invalid expectedCategoryName on ${sample.id}[${idx}]`);
    }
    if (typeof tx.isPaymentNotice !== 'boolean' || typeof tx.isGenericFpsTransfer !== 'boolean') {
      throw new Error(`isPaymentNotice and isGenericFpsTransfer must be boolean on ${sample.id}[${idx}]`);
    }
    if (tx.lineItems !== undefined) {
      if (!Array.isArray(tx.lineItems)) {
        throw new Error(`lineItems must be an array on ${sample.id}[${idx}]`);
      }
      for (const li of tx.lineItems) {
        if (!li.name || !Number.isSafeInteger(li.amountCents) || li.amountCents <= 0 || !li.categoryName) {
          throw new Error(`Invalid lineItem on ${sample.id}[${idx}]`);
        }
      }
    }
  }
  if (sample.expectedPiiTokens !== undefined) {
    if (!Array.isArray(sample.expectedPiiTokens)) {
      throw new Error(`expectedPiiTokens must be array on ${sample.id}`);
    }
    for (const tok of sample.expectedPiiTokens) {
      if (!VALID_PII_TYPES.has(tok.type) || typeof tok.rawValue !== 'string' || !Array.isArray(tok.mustPreserveNonPii)) {
        throw new Error(`Invalid expectedPiiTokens item on ${sample.id}`);
      }
    }
  }
  return true;
}

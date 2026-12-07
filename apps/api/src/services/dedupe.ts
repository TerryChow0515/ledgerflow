import { normalizeMerchantName } from '@ledgerflow/shared';

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface DedupeKeyParams {
  accountId: string;
  amountCents: number;
  merchantName: string;
  occurredAtMs: number;
  externalRef?: string | null;
}

/**
 * 雙層原子去重鍵（SPEC 4.3）：
 * 1. 有外部單號：SHA256("ext:" + accountId + ":" + externalRef.trim())
 * 2. 無外部單號：以 5 分鐘時間桶 bucket = Math.floor(timestampMs / 300000)
 *    SHA256("tx:" + accountId + ":" + amountCents + ":" + normalizedMerchant + ":" + bucket)
 */
export async function computeDedupeKey(params: DedupeKeyParams): Promise<string> {
  const trimmedRef = params.externalRef?.trim();
  if (trimmedRef) {
    return sha256Hex(`ext:${params.accountId}:${trimmedRef}`);
  }

  const bucket = Math.floor(params.occurredAtMs / 300_000);
  const normalizedMerchant = normalizeMerchantName(params.merchantName);
  return sha256Hex(
    `tx:${params.accountId}:${params.amountCents}:${normalizedMerchant}:${bucket}`,
  );
}

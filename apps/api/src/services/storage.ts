/**
 * 零依賴 Web Crypto S3 SigV4 客戶端（相容 Cloudflare Workers 與 Node.js），
 * 專為 Neon Object Storage（強制 path-style: `${endpoint}/${bucket}/${key}`）設計。
 */

export interface S3StorageConfig {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  region: string;
  bucket: string;
}

export interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
}

export interface ListedReceiptObject {
  key: string;
  lastModified: Date;
  size?: number;
}

export interface ReceiptStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<ListedReceiptObject[]>;
}

export interface MemoryReceiptStore extends ReceiptStore {
  setLastModified(key: string, date: Date): void;
}

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const raw = typeof data === 'string' ? encoder.encode(data) : data;
  const buf = new Uint8Array(raw.byteLength);
  buf.set(raw);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return toHex(digest);
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const keyBytes = key instanceof Uint8Array ? new Uint8Array(key) : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message));
}

async function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Promise<ArrayBuffer> {
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(pathStr: string): string {
  return pathStr
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function buildCanonicalQueryString(query?: Record<string, string | undefined>): string {
  if (!query) return '';
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    pairs.push([encodeRfc3986(k), encodeRfc3986(v)]);
  }
  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  return pairs.map(([ek, ev]) => `${ek}=${ev}`).join('&');
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          if (entity.startsWith('#x')) {
            const cp = Number.parseInt(entity.slice(2), 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
          }
          if (entity.startsWith('#')) {
            const cp = Number.parseInt(entity.slice(1), 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
          }
          return match;
        }
      }
    },
  );
}

function extractXmlTag(xml: string, tagName: string): string | null {
  const re = new RegExp(
    `<(?:[\\w-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tagName}>`,
    'i',
  );
  const m = re.exec(xml);
  return m ? decodeXmlEntities(m[1]!.trim()) : null;
}

function parseListObjectsV2Xml(xml: string): {
  objects: ListedReceiptObject[];
  isTruncated: boolean;
  nextContinuationToken: string | null;
} {
  const objects: ListedReceiptObject[] = [];
  const contentsRe = /<(?:[\w-]+:)?Contents(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w-]+:)?Contents>/gi;
  let match: RegExpExecArray | null;
  while ((match = contentsRe.exec(xml)) !== null) {
    const block = match[1]!;
    const key = extractXmlTag(block, 'Key');
    if (!key) continue;

    const rawLastModified = extractXmlTag(block, 'LastModified');
    let lastModified: Date;
    if (rawLastModified) {
      const parsed = new Date(rawLastModified);
      lastModified = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    } else {
      lastModified = new Date();
    }

    const rawSize = extractXmlTag(block, 'Size');
    const parsedSize = rawSize !== null ? Number(rawSize) : undefined;
    objects.push({
      key,
      lastModified,
      ...(parsedSize !== undefined && Number.isFinite(parsedSize) ? { size: parsedSize } : {}),
    });
  }

  const isTruncatedRaw = extractXmlTag(xml, 'IsTruncated');
  const isTruncated = isTruncatedRaw?.toLowerCase() === 'true';
  const nextTokenRaw = extractXmlTag(xml, 'NextContinuationToken');
  const nextContinuationToken = nextTokenRaw && nextTokenRaw.length > 0 ? nextTokenRaw : null;

  return { objects, isTruncated, nextContinuationToken };
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8), // YYYYMMDD
  };
}

export function createNeonS3ReceiptStore(config: S3StorageConfig): ReceiptStore {
  const baseEndpoint = config.endpoint.trim().replace(/\/+$/, '');
  const bucket = config.bucket.trim();
  const region = config.region.trim() || 'us-east-1';

  async function signedFetch(
    method: 'PUT' | 'GET' | 'DELETE',
    key: string,
    body?: Uint8Array,
    contentType?: string,
    query?: Record<string, string | undefined>,
  ): Promise<Response> {
    const cleanKey = key.replace(/^\/+/, '');
    const basePathUrl = cleanKey
      ? `${baseEndpoint}/${encodeS3Path(bucket)}/${encodeS3Path(cleanKey)}`
      : `${baseEndpoint}/${encodeS3Path(bucket)}`;
    const canonicalQueryString = buildCanonicalQueryString(query);
    const fullUrl = canonicalQueryString ? `${basePathUrl}?${canonicalQueryString}` : basePathUrl;
    const url = new URL(fullUrl);
    const payloadHash = await sha256Hex(body ?? new Uint8Array(0));
    const { amzDate, dateStamp } = formatAmzDate(new Date());

    const headersToSign: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) {
      headersToSign['content-type'] = contentType;
    }

    const sortedKeys = Object.keys(headersToSign).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      method,
      url.pathname,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      await sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = await deriveSigningKey(config.secretAccessKey, dateStamp, region, 's3');
    const signature = toHex(await hmacSha256(signingKey, stringToSign));

    const reqHeaders = new Headers();
    reqHeaders.set('x-amz-date', amzDate);
    reqHeaders.set('x-amz-content-sha256', payloadHash);
    if (contentType) {
      reqHeaders.set('content-type', contentType);
    }
    reqHeaders.set(
      'authorization',
      `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    );

    let fetchBody: ArrayBuffer | undefined;
    if (body) {
      fetchBody = new ArrayBuffer(body.byteLength);
      new Uint8Array(fetchBody).set(body);
    }

    return fetch(fullUrl, {
      method,
      headers: reqHeaders,
      body: fetchBody,
    });
  }

  return {
    async put(key, bytes, contentType) {
      const res = await signedFetch('PUT', key, bytes, contentType);
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Neon Object Storage 上傳失敗 (HTTP ${res.status}): ${text.slice(0, 160)}`);
      }
    },

    async get(key) {
      const res = await signedFetch('GET', key);
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        throw new Error(`Neon Object Storage 讀取失敗 (HTTP ${res.status})`);
      }
      const arr = new Uint8Array(await res.arrayBuffer());
      const contentType = res.headers.get('content-type') || 'application/octet-stream';
      return { bytes: arr, contentType };
    },

    async delete(key) {
      const res = await signedFetch('DELETE', key);
      if (res.status === 404) return;
      if (!res.ok) {
        throw new Error(`Neon Object Storage 刪除失敗 (HTTP ${res.status})`);
      }
    },

    async list(prefix = 'receipts/') {
      const allObjects: ListedReceiptObject[] = [];
      let continuationToken: string | undefined;
      const MAX_PAGES = 100;

      for (let page = 0; page < MAX_PAGES; page += 1) {
        const res = await signedFetch('GET', '', undefined, undefined, {
          'list-type': '2',
          prefix,
          'continuation-token': continuationToken,
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`Neon Object Storage 列表讀取失敗 (HTTP ${res.status}): ${text.slice(0, 160)}`);
        }
        const xml = await res.text();
        const parsed = parseListObjectsV2Xml(xml);
        allObjects.push(...parsed.objects);

        if (!parsed.isTruncated || !parsed.nextContinuationToken) {
          break;
        }
        continuationToken = parsed.nextContinuationToken;
      }

      return allObjects;
    },
  };
}

export function createMemoryReceiptStore(): MemoryReceiptStore {
  const map = new Map<string, StoredObject & { lastModified: Date }>();
  return {
    async put(key, bytes, contentType) {
      map.set(key, {
        bytes: new Uint8Array(bytes),
        contentType,
        lastModified: new Date(),
      });
    },
    async get(key) {
      const item = map.get(key);
      if (!item) return null;
      return { bytes: item.bytes, contentType: item.contentType };
    },
    async delete(key) {
      map.delete(key);
    },
    async list(prefix = 'receipts/') {
      const result: ListedReceiptObject[] = [];
      for (const [key, item] of map.entries()) {
        if (key.startsWith(prefix)) {
          result.push({
            key,
            lastModified: new Date(item.lastModified.getTime()),
            size: item.bytes.byteLength,
          });
        }
      }
      result.sort((a, b) => a.key.localeCompare(b.key));
      return result;
    },
    setLastModified(key, date) {
      const item = map.get(key);
      if (item) {
        item.lastModified = new Date(date.getTime());
      }
    },
  };
}

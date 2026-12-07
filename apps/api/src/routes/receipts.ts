import { Hono, type Context } from 'hono';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import type { ReceiptStore } from '../services/storage.js';

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const SAFE_SERVE_MIME = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const SAFE_RECEIPT_KEY_RE = /^receipts\/[a-zA-Z0-9._-]+$/;

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  if (bytes.length < end) return '';
  let out = '';
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function detectImageMimeFromMagicBytes(bytes: Uint8Array): string | null {
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (bytes.length >= 6) {
    const hdr = asciiSlice(bytes, 0, 6);
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return 'image/gif';
    }
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    asciiSlice(bytes, 0, 4) === 'RIFF' &&
    asciiSlice(bytes, 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  // HEIC / HEIF: ISO Base Media File Format ftyp box
  if (bytes.length >= 12 && asciiSlice(bytes, 4, 8) === 'ftyp') {
    const brand = asciiSlice(bytes, 8, 12);
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') {
      return 'image/heic';
    }
    if (brand === 'mif1' || brand === 'msf1') {
      return 'image/heif';
    }
  }
  return null;
}

function isMimeCompatible(declaredMime: string, detectedMime: string): boolean {
  const normalizedDeclared = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
  if (normalizedDeclared === detectedMime) {
    return true;
  }
  const isHeifPair =
    (normalizedDeclared === 'image/heic' || normalizedDeclared === 'image/heif') &&
    (detectedMime === 'image/heic' || detectedMime === 'image/heif');
  return isHeifPair;
}

export function createReceiptsRoutes(
  getConfig: (c: Context) => AppRuntimeConfig,
  resolveReceiptStore?: (c: Context) => ReceiptStore | null,
) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  function getStoreOrError(c: Context): ReceiptStore | null {
    return resolveReceiptStore ? resolveReceiptStore(c) : null;
  }

  // POST /api/receipts (multipart/form-data with field "file")
  router.post('/', accessAuth, async (c) => {
    const store = getStoreOrError(c);
    if (!store) {
      return c.json(
        { error: '尚未設定 Neon Object Storage 憑證，暫時無法上傳收據圖片' },
        503,
      );
    }

    const formData = await c.req.formData().catch(() => null);
    const file = formData?.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ error: '請選擇要上傳的收據圖片 (field: file)' }, 400);
    }

    const declaredMime = (file.type || '').toLowerCase().split(';')[0]!.trim();
    if (declaredMime && !MIME_TO_EXT[declaredMime]) {
      return c.json({ error: '僅支援 JPG、PNG、GIF、WebP 或 HEIC 圖片格式' }, 400);
    }

    if (file.size <= 0 || file.size > MAX_RECEIPT_BYTES) {
      return c.json({ error: '收據圖片大小須介於 1 Byte 至 5 MB 之間' }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength <= 0 || bytes.byteLength > MAX_RECEIPT_BYTES) {
      return c.json({ error: '收據圖片大小須介於 1 Byte 至 5 MB 之間' }, 400);
    }

    const detectedMime = detectImageMimeFromMagicBytes(bytes);
    if (!detectedMime) {
      return c.json({ error: '圖片檔案內容驗證失敗，僅支援有效的 JPG、PNG、GIF、WebP 或 HEIC 圖片' }, 400);
    }

    if (declaredMime && !isMimeCompatible(declaredMime, detectedMime)) {
      return c.json({ error: '圖片檔案內容與宣告的 MIME 格式不符' }, 400);
    }

    const ext = MIME_TO_EXT[detectedMime]!;
    const id = crypto.randomUUID();
    const receiptKey = `receipts/${id}.${ext}`;

    await store.put(receiptKey, bytes, detectedMime);
    return c.json({ receiptKey, contentType: detectedMime, size: bytes.byteLength }, 201);
  });

  // GET /api/receipts/receipts/:filename
  router.get('/receipts/:filename', accessAuth, async (c) => {
    const store = getStoreOrError(c);
    if (!store) {
      return c.json({ error: '尚未設定 Neon Object Storage 憑證' }, 503);
    }

    const filename = c.req.param('filename');
    const key = `receipts/${filename}`;
    if (!SAFE_RECEIPT_KEY_RE.test(key) || filename.includes('..')) {
      return c.json({ error: '無效的收據路徑' }, 400);
    }

    const obj = await store.get(key);
    if (!obj) {
      return c.json({ error: '找不到收據圖片' }, 404);
    }

    const rawMime = (obj.contentType || '').toLowerCase().split(';')[0]!.trim();
    const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    const safeContentType = SAFE_SERVE_MIME.has(normalizedMime)
      ? normalizedMime
      : 'application/octet-stream';

    const body = new ArrayBuffer(obj.bytes.byteLength);
    new Uint8Array(body).set(obj.bytes);

    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': safeContentType,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Frame-Options': 'DENY',
      },
    });
  });

  // DELETE /api/receipts/receipts/:filename
  router.delete('/receipts/:filename', accessAuth, async (c) => {
    const store = getStoreOrError(c);
    if (!store) {
      return c.json({ error: '尚未設定 Neon Object Storage 憑證' }, 503);
    }

    const filename = c.req.param('filename');
    const key = `receipts/${filename}`;
    if (!SAFE_RECEIPT_KEY_RE.test(key) || filename.includes('..')) {
      return c.json({ error: '無效的收據路徑' }, 400);
    }

    await store.delete(key);
    return c.json({ deleted: true, receiptKey: key }, 200);
  });

  return router;
}

import zlib from 'node:zlib';

// Precompute IEEE 802.3 CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, data, crcBuf]);
}

/**
 * Encode an RGB pixel buffer (width * height * 3 bytes) into a valid PNG Buffer.
 */
export function encodeRgbToPng(width, height, rgbBuffer) {
  const stride = width * 3;
  if (rgbBuffer.length !== stride * height) {
    throw new Error(`Invalid RGB buffer length: expected ${stride * height}, got ${rgbBuffer.length}`);
  }
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    rgbBuffer.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Minimal 5x7 bitmap font (5 columns x 7 rows, each row is 5-bit mask MSB left)
const FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '"': [10, 10, 10, 0, 0, 0, 0],
  '#': [10, 10, 31, 10, 31, 10, 10],
  '$': [4, 15, 20, 14, 5, 30, 4],
  '%': [24, 25, 2, 4, 8, 19, 3],
  '&': [12, 18, 20, 8, 21, 18, 13],
  "'": [4, 4, 8, 0, 0, 0, 0],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '*': [0, 4, 21, 14, 21, 4, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  ',': [0, 0, 0, 0, 0, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 0, 4],
  '/': [1, 2, 2, 4, 8, 8, 16],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  ':': [0, 0, 4, 0, 0, 4, 0],
  ';': [0, 0, 4, 0, 0, 4, 8],
  '<': [2, 4, 8, 16, 8, 4, 2],
  '=': [0, 0, 31, 0, 31, 0, 0],
  '>': [8, 4, 2, 1, 2, 4, 8],
  '?': [14, 17, 1, 2, 4, 0, 4],
  '@': [14, 17, 23, 21, 23, 16, 14],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 17, 25, 21, 19, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '[': [14, 8, 8, 8, 8, 8, 14],
  '\\': [16, 8, 8, 4, 2, 2, 1],
  ']': [14, 2, 2, 2, 2, 2, 14],
  '^': [4, 10, 17, 0, 0, 0, 0],
  _: [0, 0, 0, 0, 0, 0, 31],
  '`': [8, 4, 2, 0, 0, 0, 0],
  '{': [2, 4, 4, 8, 4, 4, 2],
  '|': [4, 4, 4, 4, 4, 4, 4],
  '}': [8, 4, 4, 2, 4, 4, 8],
  '~': [0, 0, 8, 21, 2, 0, 0],
};

function getGlyph(ch) {
  const upper = ch.toUpperCase();
  if (FONT_5X7[ch]) return FONT_5X7[ch];
  if (FONT_5X7[upper]) return FONT_5X7[upper];
  // Deterministic fallback glyph for CJK/extended characters so layout renders visibly
  const code = ch.charCodeAt(0);
  return [
    31,
    17 | ((code >> 1) & 14),
    17 | ((code >> 4) & 14),
    17 | ((code >> 7) & 14),
    17 | ((code >> 10) & 14),
    17 | ((code >> 13) & 14),
    31,
  ];
}

class CanvasRgb {
  constructor(width, height, bgRgb = [255, 255, 255]) {
    this.width = width;
    this.height = height;
    this.buf = Buffer.alloc(width * height * 3);
    this.fillRect(0, 0, width, height, bgRgb);
  }

  setPixel(x, y, rgb) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const idx = (y * this.width + x) * 3;
    this.buf[idx] = rgb[0];
    this.buf[idx + 1] = rgb[1];
    this.buf[idx + 2] = rgb[2];
  }

  fillRect(x, y, w, h, rgb) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const idx = (py * this.width + px) * 3;
        this.buf[idx] = rgb[0];
        this.buf[idx + 1] = rgb[1];
        this.buf[idx + 2] = rgb[2];
      }
    }
  }

  drawText(text, x, y, rgb = [20, 20, 24], scale = 2) {
    let cursorX = x;
    const step = 6 * scale;
    for (const ch of String(text)) {
      if (cursorX + 5 * scale > this.width - 8) break;
      const rows = getGlyph(ch);
      for (let r = 0; r < 7; r++) {
        const mask = rows[r];
        for (let c = 0; c < 5; c++) {
          if (mask & (1 << (4 - c))) {
            this.fillRect(cursorX + c * scale, y + r * scale, scale, scale, rgb);
          }
        }
      }
      cursorX += step;
    }
  }

  toPngBuffer() {
    return encodeRgbToPng(this.width, this.height, this.buf);
  }
}

/**
 * Render a clean synthetic receipt or payment screenshot PNG.
 */
export function renderDocumentPng({
  title,
  subtitle = '',
  badge = '',
  accentRgb = [0, 122, 255],
  bgRgb = [247, 247, 250],
  cardRgb = [255, 255, 255],
  lines = [],
  width = 540,
  height = 0,
}) {
  const computedHeight = height > 0 ? height : Math.max(360, 140 + lines.length * 24 + 40);
  const canvas = new CanvasRgb(width, computedHeight, bgRgb);

  // Outer card
  canvas.fillRect(16, 16, width - 32, computedHeight - 32, cardRgb);
  // Header banner
  canvas.fillRect(16, 16, width - 32, 68, accentRgb);
  canvas.drawText(title, 32, 30, [255, 255, 255], 2);
  if (subtitle) {
    canvas.drawText(subtitle, 32, 56, [235, 244, 255], 1);
  }
  if (badge) {
    const bw = Math.min(180, badge.length * 7 + 16);
    canvas.fillRect(width - 32 - bw, 28, bw, 22, [255, 255, 255]);
    canvas.drawText(badge, width - 24 - bw, 35, accentRgb, 1);
  }

  // Divider line
  canvas.fillRect(28, 96, width - 56, 2, [229, 229, 234]);

  let y = 112;
  for (const line of lines) {
    if (y > computedHeight - 40) break;
    if (line === '---') {
      canvas.fillRect(28, y + 6, width - 56, 1, [215, 215, 222]);
      y += 16;
      continue;
    }
    const isTotal = /^(?:TOTAL|SUBTOTAL|AMOUNT|HK\$|HKD|PAID)/i.test(line.trim());
    canvas.drawText(line, 28, y, isTotal ? [18, 18, 22] : [58, 58, 64], 2);
    y += 22;
  }

  // Footer
  canvas.fillRect(28, computedHeight - 36, width - 56, 1, [229, 229, 234]);
  canvas.drawText('LEDGERFLOW SYNTHETIC DATASET', 28, computedHeight - 28, [142, 142, 147], 1);

  return canvas.toPngBuffer();
}

function escapePdfLiteral(str) {
  return String(str)
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function toUtf16BeHex(str) {
  let hex = 'FEFF';
  for (let i = 0; i < str.length; i++) {
    hex += str.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return hex;
}

function hasNonAscii(str) {
  return /[^\x20-\x7e]/.test(str);
}

/**
 * Generate a valid multi-page PDF-1.4 document with selectable text streams
 * compatible with pdfjs-dist/legacy/build/pdf.mjs.
 *
 * Page lines must be clean ASCII/WinAnsi so standard Type1 /Helvetica extracts
 * with zero mojibake in pdfjs-dist.
 */
export function buildTextPdf14(pages, title = 'HK Bank Statement') {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error('At least 1 page is required');
  }

  const encoder = new TextEncoder();
  const chunks = [];
  let length = 0;
  const offsets = [];

  const push = (data) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const beginObj = (id) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Font F1 (Helvetica)
  // 4: Font F2 (Helvetica-Bold)
  // 5: Font F3 (Courier)
  // 6..: Pairs of (Page, ContentStream) for each page
  // Last: Info
  const pageObjId = (idx) => 6 + idx * 2;
  const contentObjId = (idx) => 7 + idx * 2;
  const infoId = 6 + pages.length * 2;

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  beginObj(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  beginObj(2);
  push(
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageObjId(i)} 0 R`).join(' ')}] >>\nendobj\n`,
  );

  beginObj(3);
  push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');

  beginObj(4);
  push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n');

  beginObj(5);
  push('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>\nendobj\n');

  for (let i = 0; i < pages.length; i++) {
    const pid = pageObjId(i);
    const cid = contentObjId(i);
    const lines = pages[i];

    const ops = [];
    let y = 790;
    for (const rawItem of lines) {
      const item = typeof rawItem === 'string' ? { text: rawItem } : rawItem;
      const size = item.size ?? 10;
      const fontKey = item.bold ? '/F2' : item.mono ? '/F3' : '/F1';

      if (Array.isArray(item.columns)) {
        for (const col of item.columns) {
          const textVal = String(col.text ?? '');
          if (!textVal) continue;
          if (hasNonAscii(textVal)) {
            throw new Error(`PDF Type1 line contains non-ASCII character: "${textVal}"`);
          }
          ops.push(
            `BT ${fontKey} ${size} Tf 1 0 0 1 ${col.x} ${y} Tm (${escapePdfLiteral(textVal)}) Tj ET`,
          );
        }
      } else {
        const textVal = String(item.text ?? '');
        if (textVal) {
          if (hasNonAscii(textVal)) {
            throw new Error(`PDF Type1 line contains non-ASCII character: "${textVal}"`);
          }
          ops.push(
            `BT ${fontKey} ${size} Tf 1 0 0 1 42 ${y} Tm (${escapePdfLiteral(textVal)}) Tj ET`,
          );
        }
      }
      y -= size + 5;
      if (y < 42) break;
    }

    const streamStr = ops.join('\n');
    const streamBytes = encoder.encode(streamStr);

    beginObj(pid);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${cid} 0 R >>\nendobj\n`,
    );

    beginObj(cid);
    push(`<< /Length ${streamBytes.length} >>\nstream\n`);
    push(streamBytes);
    push('\nendstream\nendobj\n');
  }

  beginObj(infoId);
  push(`<< /Title <${toUtf16BeHex(title)}> /Producer (LedgerFlow R1 Generator) >>\nendobj\n`);

  const xrefOffset = length;
  const objectCount = infoId + 1;
  push(`xref\n0 ${objectCount}\n0000000000 65535 f \n`);
  for (let id = 1; id < objectCount; id++) {
    push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${objectCount} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

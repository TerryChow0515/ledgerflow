/**
 * 極簡 PDF 寫入器：把每頁一張 JPEG 封裝成 A4 PDF（DCTDecode），零依賴，
 * 文字由瀏覽器 Canvas 先渲染成圖片，因此中文字體不會亂碼。
 */

export interface PdfJpegPage {
  jpeg: Uint8Array;
  widthPx: number;
  heightPx: number;
}

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;

export function buildPdfFromJpegPages(pages: PdfJpegPage[], title = 'LedgerFlow Report'): Uint8Array {
  if (pages.length === 0) throw new Error('PDF 至少需要一頁');

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const offsets: number[] = [];

  const push = (data: Uint8Array | string) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const beginObject = (id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  // 物件編號：1 Catalog、2 Pages、之後每頁 3 個（Page / Contents / Image）、最後 Info
  const pageObjId = (i: number) => 3 + i * 3;
  const infoId = 3 + pages.length * 3;

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  beginObject(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  beginObject(2);
  push(
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageObjId(i)} 0 R`).join(' ')}] >>\nendobj\n`,
  );

  pages.forEach((page, i) => {
    const pid = pageObjId(i);
    const cid = pid + 1;
    const iid = pid + 2;

    beginObject(pid);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT} ${A4_HEIGHT_PT}] ` +
        `/Resources << /XObject << /Im0 ${iid} 0 R >> >> /Contents ${cid} 0 R >>\nendobj\n`,
    );

    const content = `q ${A4_WIDTH_PT} 0 0 ${A4_HEIGHT_PT} 0 0 cm /Im0 Do Q`;
    beginObject(cid);
    push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);

    beginObject(iid);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
    );
    push(page.jpeg);
    push('\nendstream\nendobj\n');
  });

  beginObject(infoId);
  push(`<< /Title <${toUtf16Hex(title)}> /Producer (LedgerFlow) >>\nendobj\n`);

  const xrefOffset = length;
  const objectCount = infoId + 1;
  push(`xref\n0 ${objectCount}\n0000000000 65535 f \n`);
  for (let id = 1; id < objectCount; id++) {
    push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${objectCount} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function toUtf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return hex;
}

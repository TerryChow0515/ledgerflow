import { describe, expect, it } from 'vitest';
import { buildPdfFromJpegPages } from '../src/lib/pdf-writer';

// 1x1 JPEG；本測試只驗證 PDF 結構，不渲染圖片
const TINY_JPEG = Uint8Array.from(
  atob(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  ),
  (c) => c.charCodeAt(0),
);

describe('PDF 寫入器', () => {
  it('xref 位移正確、頁數正確並可被 pdf.js 開啟', async () => {
    const pdf = buildPdfFromJpegPages(
      [
        { jpeg: TINY_JPEG, widthPx: 1240, heightPx: 1754 },
        { jpeg: TINY_JPEG, widthPx: 1240, heightPx: 1754 },
      ],
      '月度總結',
    );
    const latin1 = new TextDecoder('latin1').decode(pdf);
    expect(latin1.startsWith('%PDF-1.4')).toBe(true);
    expect(latin1.trimEnd().endsWith('%%EOF')).toBe(true);

    const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(latin1)![1]);
    expect(latin1.slice(startxref, startxref + 4)).toBe('xref');
    const entries = [...latin1.slice(startxref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(entries.length).toBeGreaterThanOrEqual(8);
    entries.forEach((offset, i) => {
      expect(latin1.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: pdf.slice(), useSystemFonts: false }).promise;
    expect(doc.numPages).toBe(2);
    const page = await doc.getPage(1);
    expect(Math.round(page.getViewport({ scale: 1 }).width)).toBe(595);
  });

  it('沒有頁面時拒絕建立', () => {
    expect(() => buildPdfFromJpegPages([])).toThrow();
  });
});

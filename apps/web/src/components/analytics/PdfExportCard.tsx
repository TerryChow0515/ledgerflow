import { useState } from 'react';
import { FileDown, Loader2 } from 'lucide-react';
import { deliverPdf, exportMonthlyPdf } from '../../lib/monthly-pdf-report';
import { triggerHaptic } from '../../lib/native';

interface PdfExportCardProps {
  cycleLabel: string;
  cycleOffset: number;
  defaultHideAmounts: boolean;
}

export function PdfExportCard({ cycleLabel, cycleOffset, defaultHideAmounts }: PdfExportCardProps) {
  const [hideAmounts, setHideAmounts] = useState(defaultHideAmounts);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  async function handleExport() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const { filename, blob } = await exportMonthlyPdf(cycleOffset, { hideAmounts });
      const mode = await deliverPdf(filename, blob);
      triggerHaptic('success');
      setMessage({ text: mode === 'shared' ? '已開啟分享面板' : `已匯出 ${filename}`, isError: false });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setMessage({ text: err instanceof Error ? err.message : '匯出 PDF 失敗', isError: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center gap-2.5">
        <span className="lf-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
          <FileDown className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">月度財務總結 PDF</h3>
          <p className="text-[11px] text-[#8E8E93]">
            {cycleLabel} · 收支、分類、預算、資產淨值、大額支出（於本機生成）
          </p>
        </div>
      </div>

      <label className="flex items-center justify-between gap-3 rounded-2xl bg-[#F2F2F7]/85 px-3 py-2.5 dark:bg-[#2C2C2E]">
        <span className="min-w-0">
          <span className="block text-[13px] font-medium text-[#1D1D1F] dark:text-white">隱藏金額版本</span>
          <span className="block text-[11px] text-[#8E8E93]">金額以 •••• 顯示，適合分享給人睇</span>
        </span>
        <input
          type="checkbox"
          checked={hideAmounts}
          onChange={(e) => setHideAmounts(e.target.checked)}
          className="h-5 w-5 shrink-0 accent-[#007AFF]"
        />
      </label>

      <button
        type="button"
        disabled={busy}
        onClick={() => void handleExport()}
        className="lf-accent-bg inline-flex w-full items-center justify-center gap-1.5 rounded-[12px] py-2.5 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
        {busy ? '生成中...' : `匯出 ${cycleLabel} PDF`}
      </button>

      {message && (
        <p
          className={`text-[11px] ${message.isError ? 'text-[#FF3B30] dark:text-[#FF453A]' : 'text-[#248A3D] dark:text-[#30D158]'}`}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}

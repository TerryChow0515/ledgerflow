import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, RefreshCw, Sparkles } from 'lucide-react';
import {
  generateMonthlyFinancialReport,
  readCachedMonthlyReport,
  type MonthlyFinancialReport,
} from '../../lib/ai-monthly-report';
import { readByokAiSettingsSync } from '../../lib/byok-ai';
import { triggerHaptic } from '../../lib/native';

interface AiMonthlyReportCardProps {
  cycleKey: string;
  cycleLabel: string;
  cycleOffset: number;
  hideAmounts: boolean;
}

const GRADE_STYLES: Record<
  MonthlyFinancialReport['grade'],
  { bg: string; text: string; label: string }
> = {
  A: {
    bg: 'bg-[#34C759]/16 dark:bg-[#30D158]/22',
    text: 'text-[#248A3D] dark:text-[#30D158]',
    label: 'A 級 · 優秀',
  },
  B: {
    bg: 'bg-[#007AFF]/14 dark:bg-[#0A84FF]/22',
    text: 'text-[#007AFF] dark:text-[#64D2FF]',
    label: 'B 級 · 良好',
  },
  C: {
    bg: 'bg-[#FF9500]/16 dark:bg-[#FF9F0A]/22',
    text: 'text-[#C93400] dark:text-[#FF9F0A]',
    label: 'C 級 · 留意',
  },
  D: {
    bg: 'bg-[#FF3B30]/16 dark:bg-[#FF453A]/22',
    text: 'text-[#D70015] dark:text-[#FF453A]',
    label: 'D 級 · 需調整',
  },
};

export function AiMonthlyReportCard({
  cycleKey,
  cycleLabel,
  cycleOffset,
  hideAmounts,
}: AiMonthlyReportCardProps) {
  const [report, setReport] = useState<MonthlyFinancialReport | null>(() =>
    readCachedMonthlyReport(cycleKey),
  );
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [copied, setCopied] = useState(false);
  const hasByokKey = Boolean(readByokAiSettingsSync());

  useEffect(() => {
    setReport(readCachedMonthlyReport(cycleKey));
  }, [cycleKey]);

  async function handleGenerate(forceRefresh: boolean) {
    if (loading) return;
    setLoading(true);
    try {
      const next = await generateMonthlyFinancialReport(cycleOffset, { forceRefresh });
      setReport(next);
      setExpanded(true);
      triggerHaptic('success');
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.cantoneseSummary);
      setCopied(true);
      triggerHaptic('light');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard denial
    }
  }

  const gradeMeta = report ? GRADE_STYLES[report.grade] : null;

  return (
    <section className="ios-card overflow-hidden p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="lf-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                AI 財務月報一鍵總結
              </h3>
              {report && (
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    report.source === 'ai'
                      ? 'bg-[#AF52DE]/14 text-[#AF52DE] dark:bg-[#BF5AF2]/22 dark:text-[#DA8FFF]'
                      : 'bg-[#767680]/14 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                  }`}
                >
                  {report.source === 'ai' ? 'AI 深度' : '本機體檢'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#8E8E93]">
              {hasByokKey
                ? `${cycleLabel} · 個人 AI 粵語體檢與慳錢建議`
                : `${cycleLabel} · 離線即時體檢（可選配免費 AI Key）`}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!report ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleGenerate(false)}
              className="lf-accent-bg inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold transition active:opacity-80 disabled:opacity-50"
            >
              <Sparkles className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {loading ? '分析中...' : '一鍵生成'}
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleGenerate(true)}
                aria-label="重新生成月報"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] transition active:opacity-70 disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-label={expanded ? '收合月報' : '展開月報'}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] transition active:opacity-70 dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
              >
                {expanded ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {report && expanded && (
        <div className="mt-3.5 space-y-3 border-t border-black/[0.06] pt-3.5 animate-fade-in dark:border-white/[0.08]">
          {/* 評級與一句總評 */}
          <div className="flex items-start gap-2.5">
            {gradeMeta && (
              <span
                className={`shrink-0 rounded-xl px-2.5 py-1 text-[11px] font-bold ${gradeMeta.bg} ${gradeMeta.text}`}
              >
                {gradeMeta.label}
              </span>
            )}
            <p className="text-[13px] font-semibold leading-snug text-[#1D1D1F] dark:text-white">
              {hideAmounts ? '已開啟私隱遮罩，關閉右上角眼睛即可查看完整金額分析。' : report.headline}
            </p>
          </div>

          {!hideAmounts && (
            <>
              {/* 重點洞察 */}
              <ul className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/80 p-3 text-[12px] leading-relaxed text-[#3A3A3C] dark:bg-[#2C2C2E]/80 dark:text-[#E5E5EA]">
                {report.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                    <span>{h}</span>
                  </li>
                ))}
              </ul>

              {/* 3 大慳錢行動建議 */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold text-[#8E8E93]">
                  💡 下週期 3 大慳錢行動建議
                </p>
                {report.actionItems.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-black/[0.05] bg-white/70 px-3 py-2.5 dark:border-white/[0.08] dark:bg-[#1C1C1E]/80"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                        {idx + 1}. {item.title}
                      </p>
                      {item.potentialSavingHkd && item.potentialSavingHkd > 0 && (
                        <span className="shrink-0 rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-bold tabular-nums text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                          可省 ~HK${item.potentialSavingHkd.toLocaleString('en-US')}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                      {item.detail}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}

          {report.fallbackNote && (
            <p className="text-[10px] leading-relaxed text-[#8E8E93]">{report.fallbackNote}</p>
          )}

          <div className="flex items-center justify-between pt-0.5">
            <span className="text-[10px] text-[#8E8E93]">
              健康評分 {report.score}/100
              {report.providerLabel ? ` · ${report.providerLabel}` : ''}
            </span>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] transition active:opacity-70 dark:bg-[#2C2C2E] dark:text-white"
            >
              {copied ? <Check className="h-3 w-3 text-[#34C759]" /> : <Copy className="h-3 w-3" />}
              {copied ? '已複製月報' : '複製文字'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

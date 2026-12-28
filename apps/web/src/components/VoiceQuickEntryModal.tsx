import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Mic, MicOff, Sparkles, Trash2, X } from 'lucide-react';
import {
  isNonLiquidAssetSubType,
  parseHkdStringToCents,
  type AccountDto,
  type ManualTransactionInput,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd, usePrivacyMode } from '../lib/privacy';
import { triggerHaptic } from '../lib/native';
import { parseCantoneseVoiceBatch, type ParsedVoiceBatchItem } from '../lib/voice';
import { ModalSheet } from './ModalSheet';

interface VoiceDraftRow extends ParsedVoiceBatchItem {
  id: string;
  accountId: string;
  expenseAccountId: string;
}

interface VoiceQuickEntryModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  revenueAccounts: AccountDto[];
}

const EXAMPLE_PHRASES = [
  '午飯五十二蚊',
  '喺百佳買餸三百四十二',
  '的士一百二',
  '收到人工三萬蚊',
  '食飯 55 膠紙 15',
];

export function VoiceQuickEntryModal({
  open,
  onClose,
  onSuccess,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
  revenueAccounts,
}: VoiceQuickEntryModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const paymentAccounts = useMemo(
    () => [...assetAccounts, ...liabilityAccounts],
    [assetAccounts, liabilityAccounts],
  );
  const visibleExpenseAccounts = useMemo(
    () => expenseAccounts.filter((a) => a.name !== '待分類'),
    [expenseAccounts],
  );

  const [transcript, setTranscript] = useState('');
  const [listening, setListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(true);
  const [drafts, setDrafts] = useState<VoiceDraftRow[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<any>(null);

  const defaultAccountId = paymentAccounts[0]?.id ?? '';
  const defaultAssetAccountId =
    assetAccounts.find((a) => !isNonLiquidAssetSubType(a.subType))?.id ??
    assetAccounts[0]?.id ??
    '';
  const defaultExpenseId = visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? '';

  useEffect(() => {
    if (!open) {
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }
    setTranscript('');
    setDrafts([]);
    setError(null);
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setSpeechSupported(Boolean(SpeechRec));
  }, [open]);

  function resolveExpenseId(hint: string | null): string {
    if (hint) {
      const exact = visibleExpenseAccounts.find(
        (c) => c.name.includes(hint) || hint.includes(c.name),
      );
      if (exact) return exact.id;
    }
    return defaultExpenseId;
  }

  function applyTranscript(text: string) {
    setTranscript(text);
    setError(null);
    const parsed = parseCantoneseVoiceBatch(text);
    setDrafts(
      parsed.map((item, idx) => ({
        ...item,
        id: `vd_${idx}_${Date.now()}`,
        accountId:
          item.txKind === 'income'
            ? defaultAssetAccountId || defaultAccountId
            : defaultAccountId,
        expenseAccountId: resolveExpenseId(item.suggestedCategoryHint),
      })),
    );
  }

  function toggleListening() {
    setError(null);
    if (listening) {
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }

    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setSpeechSupported(false);
      setError('此瀏覽器不支援直接語音收音；可點下方輸入框並用 iPhone 鍵盤麥克風聽寫，同樣免 AI 自動拆單！');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'zh-HK';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        setListening(true);
        triggerHaptic('light');
      };
      rec.onend = () => {
        setListening(false);
      };
      rec.onerror = (ev: any) => {
        setListening(false);
        if (ev?.error !== 'aborted' && ev?.error !== 'no-speech') {
          setError(`收音未完成（${ev?.error ?? '請檢查麥克風權限'}），你亦可直接輸入或用鍵盤聽寫。`);
        }
      };
      rec.onresult = (event: any) => {
        let combined = '';
        for (let i = 0; i < event.results.length; i++) {
          combined += event.results[i]?.[0]?.transcript ?? '';
        }
        if (combined.trim()) {
          applyTranscript(combined.trim());
        }
      };
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      setError('無法啟動麥克風，請改用下方輸入框或鍵盤聽寫');
    }
  }

  async function handleCommitAll() {
    if (drafts.length === 0 || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const nowIso = new Date().toISOString();
      const items: ManualTransactionInput[] = drafts.map((d) => {
        const cents = parseHkdStringToCents(d.amountText);
        if (cents <= 0) throw new Error(`「${d.merchantName}」金額必須大於 HK$0`);
        let targetAccountId = d.accountId;
        if (d.txKind === 'income') {
          if (!assetAccounts.some((a) => a.id === targetAccountId)) {
            targetAccountId = defaultAssetAccountId;
          }
          if (!targetAccountId) {
            throw new Error('收入必須記入資產帳戶，請先建立銀行或現金戶口');
          }
        }
        if (!targetAccountId) throw new Error('請為每筆項目選擇帳戶');
        return {
          txKind: d.txKind,
          merchantName: d.merchantName.trim() || '語音記帳',
          amountCents: cents,
          originalCurrency: 'HKD',
          fxRate: 1,
          accountId: targetAccountId,
          expenseAccountId: d.txKind === 'expense' ? d.expenseAccountId || undefined : undefined,
          revenueAccountId: d.txKind === 'income' ? revenueAccounts[0]?.id : undefined,
          note: d.aaReceivables?.length ? '本機語音記帳（自動拆 AA）' : '本機語音記帳',
          isRecurring: false,
          excludeFromBudget: false,
          occurredAt: nowIso,
          aaReceivables:
            d.txKind === 'expense' && d.aaReceivables && d.aaReceivables.length > 0
              ? d.aaReceivables.map((r) => ({
                  counterpartyName: r.payerName,
                  amountCents: r.amountCents,
                  note: null,
                }))
              : undefined,
        };
      });

      if (items.length === 1) {
        await api.createManualTransaction(items[0]!);
      } else {
        await api.createManualBatch({ entries: items });
      }
      triggerHaptic('success');
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次入帳失敗');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="用講的記帳"
      panelClassName="max-h-[90dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-[19px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              用講的記帳
            </h2>
            <p className="text-[11px] text-[#8E8E93]">
              純本機粵語辨識 · 免 AI Key · 支援一句拆多筆
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Big Pulsing Mic Orb */}
        <div className="flex flex-col items-center py-3">
          <button
            type="button"
            onClick={toggleListening}
            className={`relative flex h-24 w-24 items-center justify-center rounded-full text-white transition active:scale-95 ${
              listening
                ? 'bg-[#FF3B30] shadow-[0_0_0_12px_rgba(255,59,48,0.16)] dark:bg-[#FF453A]'
                : 'lf-accent-bg lf-accent-pill-shadow'
            }`}
            aria-label={listening ? '停止收音' : '開始廣東話語音記帳'}
          >
            {listening ? <MicOff className="h-10 w-10 animate-pulse" /> : <Mic className="h-10 w-10" />}
          </button>
          <p className="mt-3 text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
            {listening ? '正在聆聽廣東話... 再點一下結束' : '不用按住，點一下直接講'}
          </p>
          <p className="mt-0.5 text-[11px] text-[#8E8E93]">
            {speechSupported
              ? '無限次免費本機解析，不耗任何 AI 額度'
              : '提示：可直接點下方輸入框並用鍵盤麥克風聽寫'}
          </p>
        </div>

        {/* Live Transcript / Manual Dictation Box */}
        <div className="space-y-1.5">
          <textarea
            rows={2}
            value={transcript}
            onChange={(e) => applyTranscript(e.target.value)}
            placeholder="例如：食飯 55 膠紙 15  或  午飯五十二蚊，的士一百二"
            className="w-full rounded-2xl border border-black/[0.08] bg-[#F2F2F7]/75 px-3.5 py-2.5 text-[14px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          />
        </div>

        {/* Tap-to-try Examples */}
        {drafts.length === 0 && (
          <div className="rounded-2xl bg-[#F2F2F7]/80 p-3.5 dark:bg-[#2C2C2E]/85">
            <p className="mb-2 flex items-center gap-1 text-[11px] font-semibold text-[#8E8E93]">
              <Sparkles className="h-3 w-3" />
              可以這樣講（點擊試玩）
            </p>
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLE_PHRASES.map((phrase) => (
                <button
                  key={phrase}
                  type="button"
                  onClick={() => applyTranscript(phrase)}
                  className="rounded-full bg-white px-3 py-1.5 text-[12px] font-medium text-[#1D1D1F] shadow-xs transition active:scale-95 dark:bg-[#1C1C1E] dark:text-white"
                >
                  「{phrase}」
                </button>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}

        {/* Parsed Multi-Entry Preview Cards */}
        {drafts.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[12px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                已辨識 {drafts.length} 筆交易（可微調後一鍵入帳）
              </span>
              <span className="text-[12px] font-bold tabular-nums lf-accent-text">
                合計 {displayHkd(drafts.reduce((s, d) => s + d.amountCents, 0), hideAmounts)}
              </span>
            </div>

            <div className="max-h-56 space-y-2 overflow-y-auto pr-0.5">
              {drafts.map((row) => (
                <div
                  key={row.id}
                  className="space-y-2 rounded-2xl border border-black/[0.06] bg-[#F2F2F7]/75 p-3 dark:border-white/[0.08] dark:bg-[#2C2C2E]"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDrafts((prev) =>
                          prev.map((d) => {
                            if (d.id !== row.id) return d;
                            const nextKind = d.txKind === 'expense' ? 'income' : 'expense';
                            const nextAccId =
                              nextKind === 'income' && !assetAccounts.some((a) => a.id === d.accountId)
                                ? defaultAssetAccountId || d.accountId
                                : d.accountId;
                            return { ...d, txKind: nextKind, accountId: nextAccId };
                          }),
                        )
                      }
                      className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-bold ${
                        row.txKind === 'income'
                          ? 'bg-[#34C759]/16 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]'
                          : 'bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
                      }`}
                    >
                      {row.txKind === 'income' ? '收入' : '支出'}
                    </button>
                    <input
                      type="text"
                      value={row.merchantName}
                      onChange={(e) =>
                        setDrafts((prev) =>
                          prev.map((d) =>
                            d.id === row.id ? { ...d, merchantName: e.target.value } : d,
                          ),
                        )
                      }
                      className="min-w-0 flex-1 rounded-lg bg-white px-2 py-1 text-[13px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] text-[#8E8E93]">HK$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={row.amountText}
                        onChange={(e) => {
                          const val = e.target.value;
                          let cents = row.amountCents;
                          try {
                            cents = parseHkdStringToCents(val);
                          } catch {
                            // keep previous while typing
                          }
                          setDrafts((prev) =>
                            prev.map((d) =>
                              d.id === row.id ? { ...d, amountText: val, amountCents: cents } : d,
                            ),
                          );
                        }}
                        className="w-20 rounded-lg bg-white px-2 py-1 text-right text-[13px] font-bold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setDrafts((prev) => prev.filter((d) => d.id !== row.id))}
                      aria-label="刪除此筆草稿"
                      className="p-1 text-[#8E8E93] hover:text-[#FF3B30]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={row.accountId}
                      onChange={(e) =>
                        setDrafts((prev) =>
                          prev.map((d) =>
                            d.id === row.id ? { ...d, accountId: e.target.value } : d,
                          ),
                        )
                      }
                      className="rounded-xl bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                    >
                      {(row.txKind === 'income' ? assetAccounts : paymentAccounts).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>

                    {row.txKind === 'expense' ? (
                      <select
                        value={row.expenseAccountId}
                        onChange={(e) =>
                          setDrafts((prev) =>
                            prev.map((d) =>
                              d.id === row.id ? { ...d, expenseAccountId: e.target.value } : d,
                            ),
                          )
                        }
                        className="rounded-xl bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {visibleExpenseAccounts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.icon} {c.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="flex items-center rounded-xl bg-white/60 px-2.5 py-1.5 text-[12px] text-[#8E8E93] dark:bg-[#1C1C1E]/60">
                        薪金／一般收入
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleCommitAll()}
              className="lf-accent-bg lf-accent-pill-shadow flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3.5 text-[15px] font-semibold transition active:scale-[0.98] disabled:opacity-60"
            >
              <Check className="h-4.5 w-4.5" />
              {submitting ? '正在入帳...' : `一鍵入帳（${drafts.length} 筆）`}
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}

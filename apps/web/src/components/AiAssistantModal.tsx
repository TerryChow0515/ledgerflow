import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatForeignAmount,
  formatHkDateTime,
  type AiAssistantResponseDto,
  type AiTransactionDraftItemDto,
  type ManualTransactionInput,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import {
  buildAiAssistantContextObject,
  BYOK_PROVIDER_PRESETS,
  readByokAiSettingsSync,
  type ByokAiSettings,
} from '../lib/byok-ai';
import { probeHomeGpuHealth } from '../lib/home-gpu-ocr';
import { displayHkd, maskAmountsInText } from '../lib/privacy';
import { ModalSheet } from './ModalSheet';
import { SafeMarkdownText } from './SafeMarkdownText';

export interface AiAssistantModalProps {
  open: boolean;
  hideAmounts?: boolean;
  onClose: () => void;
  onPosted: () => void;
  onEditDraft: (draft: AiTransactionDraftItemDto) => void;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  response?: AiAssistantResponseDto;
  posted?: boolean;
}

const QUICK_PROMPTS = [
  '用 Mox 食譚仔 68 蚊',
  '我想買一部 $10,000 電腦，幫我計下買唔買得起同點儲錢',
  '上個週期同今個週期餐飲差幾多？',
  '我而家各張信用卡爭幾多錢？',
];

const TX_KIND_META: Record<
  AiTransactionDraftItemDto['txKind'],
  { label: string; cls: string; sign: string }
> = {
  expense: {
    label: '支出',
    cls: 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
    sign: '-',
  },
  income: {
    label: '收入',
    cls: 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
    sign: '+',
  },
  refund: {
    label: 'AA 退款',
    cls: 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
    sign: '+',
  },
  transfer: {
    label: '轉帳',
    cls: 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]',
    sign: '',
  },
};

function mapDraftToManualInput(d: AiTransactionDraftItemDto): ManualTransactionInput {
  const isForeign = (d.originalCurrency || 'HKD') !== 'HKD';
  const hasSplits = Array.isArray(d.splits) && d.splits.length >= 2;
  return {
    txKind: d.txKind,
    merchantName: d.merchantName,
    amountCents: d.amountCents,
    originalCurrency: d.originalCurrency || 'HKD',
    originalAmountCents:
      isForeign && d.originalAmountCents && d.originalAmountCents > 0
        ? d.originalAmountCents
        : undefined,
    fxRate: isForeign && d.fxRate > 0 ? d.fxRate : undefined,
    accountId: d.accountId,
    counterAccountId: d.counterAccountId ?? undefined,
    expenseAccountId: hasSplits ? undefined : d.expenseAccountId ?? undefined,
    revenueAccountId: d.revenueAccountId ?? undefined,
    note: d.note ?? null,
    isRecurring: false,
    excludeFromBudget: d.excludeFromBudget,
    occurredAt: d.occurredAt || undefined,
    splits: hasSplits
      ? d.splits!.map((s) => ({
          expenseAccountId: s.expenseAccountId,
          amountCents: s.amountCents,
          note: s.note ?? null,
        }))
      : undefined,
  };
}

export function AiAssistantModal({
  open,
  hideAmounts = false,
  onClose,
  onPosted,
  onEditDraft,
}: AiAssistantModalProps) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [postingTurnId, setPostingTurnId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [includeMerchants, setIncludeMerchants] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [showPayloadPreview, setShowPayloadPreview] = useState(false);
  const [payloadPreviewObj, setPayloadPreviewObj] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeByok, setActiveByok] = useState<ByokAiSettings | null>(() =>
    readByokAiSettingsSync(),
  );
  const [preferOffline, setPreferOffline] = useState(false);
  const [homeGpuOnline, setHomeGpuOnline] = useState<'checking' | 'online' | 'offline' | null>(null);
  const hasExternalByok = Boolean(activeByok) && !preferOffline;

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    if (!open) {
      recognitionRef.current?.stop?.();
      setListening(false);
      setHomeGpuOnline(null);
      return;
    }
    setError(null);
    const current = readByokAiSettingsSync();
    setActiveByok(current);
    if (current?.provider === 'home_gpu') {
      let cancelled = false;
      setHomeGpuOnline('checking');
      const healthBase = current.baseUrl
        .replace(/\/+$/, '')
        .replace(/\/v1\/chat\/completions$/i, '')
        .replace(/\/v1$/i, '');
      void probeHomeGpuHealth({
        enabled: true,
        baseUrl: healthBase,
        apiToken: current.apiKey,
        model: current.model,
        healthTimeoutMs: 2500,
        allowVisionForNonSensitive: true,
      })
        .then((res) => {
          if (!cancelled) {
            setHomeGpuOnline(res.online ? 'online' : 'offline');
          }
        })
        .catch(() => {
          if (!cancelled) {
            setHomeGpuOnline('offline');
          }
        });
      return () => {
        cancelled = true;
      };
    }
    setHomeGpuOnline(null);
  }, [open]);

  useEffect(() => {
    if (open) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, turns, asking]);

  if (!open) return null;

  async function handleSendMessage(rawMessage?: string) {
    const text = (rawMessage ?? input).trim();
    if (!text || asking) return;

    setError(null);
    if (!rawMessage) setInput('');

    const history = turns.slice(-10).map((t) => ({
      role: t.role,
      content: t.content.slice(0, 1500),
    }));

    const userTurn: ChatTurn = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: text,
    };

    setTurns((prev) => [...prev, userTurn]);
    setAsking(true);

    try {
      const res = await api.askAiAssistant({
        message: text,
        history,
        includeMerchants,
        includeNotes,
        preferOffline,
      });
      const assistantTurn: ChatTurn = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: 'assistant',
        content: res.answer,
        response: res,
        posted: false,
      };
      setTurns((prev) => [...prev, assistantTurn]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 助手暫時無法回應，請稍後再試');
    } finally {
      setAsking(false);
    }
  }

  async function handleConfirmBatchPost(turnId: string, drafts: AiTransactionDraftItemDto[]) {
    if (postingTurnId || drafts.length === 0) return;
    setError(null);
    setPostingTurnId(turnId);
    try {
      const entries = drafts.map(mapDraftToManualInput);
      await api.createManualBatch({ entries });
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, posted: true } : t)),
      );
      onPosted();
    } catch (err) {
      setError(err instanceof Error ? err.message : '批次入帳失敗，請檢查草稿或編輯後重試');
    } finally {
      setPostingTurnId(null);
    }
  }

  function handleVoiceToggle() {
    setError(null);
    if (listening) {
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }

    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('此瀏覽器暫不支援粵語語音輸入（請使用 Chrome 或新版 Safari）');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'zh-HK';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onstart = () => setListening(true);
      rec.onend = () => setListening(false);
      rec.onerror = (ev: any) => {
        setListening(false);
        setError(`語音辨識失敗：${ev?.error ?? '請檢查麥克風權限'}`);
      };
      rec.onresult = (event: any) => {
        const transcript: string = event?.results?.[0]?.[0]?.transcript ?? '';
        if (transcript.trim()) {
          setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript.trim()}` : transcript.trim()));
        }
      };
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      setError('無法啟動麥克風語音辨識');
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="粵語 AI 財務助手"
      panelClassName="flex h-[88dvh] max-h-[88dvh] flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-4 pb-3 pt-2.5 dark:border-white/[0.08] sm:pt-4">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]">
            <Sparkles className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-[16px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              粵語 AI 財務助手
            </h2>
            <p className="text-[11px] text-[#8E8E93]">自然語言記帳草稿 · 真實帳本問答</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setTurns([]);
                setError(null);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              aria-label="清除對話"
              title="清除對話"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
            aria-label="關閉"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Chat Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
        {/* P1-13: AI 傳送範圍與商戶／備註去敏開關及即時預覽 */}
        <div className="space-y-2 rounded-2xl border border-black/[0.06] bg-white/95 p-3 text-[11px] dark:border-white/[0.08] dark:bg-[#2C2C2E]">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[#1D1D1F] dark:text-white">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  !activeByok || preferOffline
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : activeByok.provider === 'home_gpu'
                      ? homeGpuOnline === 'online'
                        ? 'bg-[#34C759] dark:bg-[#30D158]'
                        : homeGpuOnline === 'offline'
                          ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                          : 'bg-[#007AFF] dark:bg-[#64D2FF]'
                      : 'bg-[#007AFF] dark:bg-[#64D2FF]'
                }`}
              />
              <span className="truncate">
                {!activeByok || preferOffline
                  ? '100% 離線本機粵語助手（資料不離開裝置）'
                  : activeByok.provider === 'home_gpu'
                    ? homeGpuOnline === 'online'
                      ? `屋企 GPU（${activeByok.model}）· 在線 ($0)`
                      : homeGpuOnline === 'offline'
                        ? '屋企 GPU · 離線（提問將自動轉本機助手）'
                        : `屋企 GPU（${activeByok.model}）· 連線探測中...`
                    : `${BYOK_PROVIDER_PRESETS[activeByok.provider].label.split('（')[0]}（${activeByok.model}）`}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {activeByok && (
                <button
                  type="button"
                  onClick={() => setPreferOffline((v) => !v)}
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                    preferOffline
                      ? 'bg-[#34C759]/16 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]'
                      : 'bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]'
                  }`}
                >
                  本次純離線
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const next = !showPayloadPreview;
                  setShowPayloadPreview(next);
                  if (next) {
                    const obj = await buildAiAssistantContextObject({
                      includeMerchants,
                      includeNotes,
                    });
                    setPayloadPreviewObj(obj);
                  }
                }}
                className="inline-flex items-center gap-1 font-semibold text-[#007AFF] dark:text-[#64D2FF]"
              >
                <Eye className="h-3 w-3" />
                {showPayloadPreview ? '收起傳送預覽' : '預覽傳送內容'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={includeMerchants}
                onChange={async (e) => {
                  const v = e.target.checked;
                  setIncludeMerchants(v);
                  if (showPayloadPreview) {
                    const obj = await buildAiAssistantContextObject({
                      includeMerchants: v,
                      includeNotes,
                    });
                    setPayloadPreviewObj(obj);
                  }
                }}
                className="h-3.5 w-3.5 rounded accent-[#007AFF]"
              />
              <span>包含商戶名（經本機去敏）</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={includeNotes}
                onChange={async (e) => {
                  const v = e.target.checked;
                  setIncludeNotes(v);
                  if (showPayloadPreview) {
                    const obj = await buildAiAssistantContextObject({
                      includeMerchants,
                      includeNotes: v,
                    });
                    setPayloadPreviewObj(obj);
                  }
                }}
                className="h-3.5 w-3.5 rounded accent-[#007AFF]"
              />
              <span>包含備註明文</span>
            </label>
          </div>

          {showPayloadPreview && payloadPreviewObj && (
            <div className="space-y-1.5">
              <div className="rounded-xl bg-[#FF9500]/12 px-2.5 py-1.5 text-[10.5px] font-medium leading-relaxed text-[#C93400] dark:bg-[#FF9F0A]/16 dark:text-[#FF9F0A]">
                以下係將會傳送俾 AI 嘅真實金額，遮罩模式唔適用於此預覽（未按「傳送」不會發送至外部 AI）。
              </div>
              <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-xl bg-[#F2F2F7] p-2.5 font-mono text-[10px] leading-relaxed text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-[#EBEBF5]">
                {JSON.stringify(payloadPreviewObj, null, 2)}
              </pre>
            </div>
          )}
        </div>
        {turns.length === 0 ? (
          <div className="space-y-4 py-3">
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                講句粵語或中文，幫你記帳或查數
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                所有記帳都會先生成<strong>未入帳草稿</strong>，經你確認先會正式寫入複式帳簿，唔會擅自扣數。
              </p>
            </div>

            <div>
              <p className="mb-2 px-1 text-[11px] font-semibold text-[#8E8E93]">試下咁問：</p>
              <div className="flex flex-wrap gap-2">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void handleSendMessage(prompt)}
                    className="rounded-2xl bg-white px-3 py-2 text-left text-[12px] font-medium text-[#007AFF] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition active:scale-98 dark:bg-[#2C2C2E] dark:text-[#0A84FF]"
                  >
                    「{prompt}」
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          turns.map((turn) => {
            if (turn.role === 'user') {
              return (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[84%] rounded-[18px] rounded-br-sm bg-[#007AFF] px-3.5 py-2.5 text-[13px] leading-relaxed text-white dark:bg-[#0A84FF]">
                    {turn.content}
                  </div>
                </div>
              );
            }

            const resp = turn.response;
            const drafts = resp?.drafts ?? [];

            return (
              <div key={turn.id} className="space-y-2">
                <div className="max-w-[92%] rounded-[18px] rounded-bl-sm bg-white px-3.5 py-2.5 text-[13px] leading-relaxed text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-white">
                  {resp?.referencedCycleLabel && (
                    <span className="mb-1.5 inline-block rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]">
                      週期 {resp.referencedCycleLabel}
                    </span>
                  )}
                  <SafeMarkdownText text={turn.content} hideAmounts={hideAmounts} />
                </div>

                {drafts.length > 0 && (
                  <div className="space-y-2 rounded-2xl border border-[#007AFF]/20 bg-white p-3 shadow-[0_2px_8px_rgba(0,122,255,0.06)] dark:border-[#0A84FF]/30 dark:bg-[#2C2C2E]">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                        {turn.posted
                          ? `已入帳（共 ${drafts.length} 筆）`
                          : `待確認草稿（共 ${drafts.length} 筆，未入帳）`}
                      </span>
                      {turn.posted && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                          <CheckCircle2 className="h-3 w-3" /> 已記帳
                        </span>
                      )}
                    </div>

                    <div className="space-y-2">
                      {drafts.map((draft, idx) => {
                        const meta = TX_KIND_META[draft.txKind];
                        const isForeign = draft.originalCurrency !== 'HKD';
                        const hasSplits = Array.isArray(draft.splits) && draft.splits.length >= 2;
                        return (
                          <div
                            key={idx}
                            className="rounded-xl bg-[#F2F2F7] p-2.5 dark:bg-[#1C1C1E]"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${meta.cls}`}
                                  >
                                    {meta.label}
                                  </span>
                                  <span className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                                    {draft.merchantName}
                                  </span>
                                  {draft.excludeFromBudget && (
                                    <span className="rounded-md bg-[#767680]/14 px-1.5 py-0.5 text-[10px] text-[#8E8E93]">
                                      不計收支
                                    </span>
                                  )}
                                </div>
                                <p className="mt-1 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                                  {draft.accountName}
                                  {draft.counterAccountName ? ` → ${draft.counterAccountName}` : ''}
                                  {!hasSplits && draft.expenseAccountName
                                    ? ` · ${draft.expenseAccountName}`
                                    : ''}
                                  {hasSplits ? ` · 拆帳 ${draft.splits!.length} 項` : ''}
                                  {' · '}
                                  {formatHkDateTime(draft.occurredAt)}
                                </p>
                                {draft.note && (
                                  <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                                    備註：{draft.note}
                                  </p>
                                )}
                              </div>

                              <div className="shrink-0 text-right">
                                <p className="text-[14px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                                  {meta.sign}
                                  {displayHkd(draft.amountCents, hideAmounts)}
                                </p>
                                {isForeign && draft.originalAmountCents !== null && (
                                  <p className="text-[10px] tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                                    {hideAmounts
                                      ? `${draft.originalCurrency} ••••`
                                      : formatForeignAmount(
                                          draft.originalAmountCents,
                                          draft.originalCurrency,
                                        )}
                                  </p>
                                )}
                              </div>
                            </div>

                            {hasSplits && (
                              <div className="mt-2 space-y-0.5 border-t border-black/[0.06] pt-1.5 dark:border-white/[0.08]">
                                {draft.splits!.map((s, sIdx) => (
                                  <div
                                    key={sIdx}
                                    className="flex justify-between text-[11px] text-[#6E6E73] dark:text-[#98989D]"
                                  >
                                    <span>
                                      {s.expenseAccountName}
                                      {s.note ? ` (${s.note})` : ''}
                                    </span>
                                    <span className="tabular-nums">
                                      {displayHkd(s.amountCents, hideAmounts)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {!turn.posted && (
                              <div className="mt-2 flex justify-end">
                                <button
                                  type="button"
                                  disabled={postingTurnId !== null}
                                  onClick={() => onEditDraft(draft)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] shadow-[0_1px_2px_rgba(0,0,0,0.04)] active:opacity-75 dark:bg-[#2C2C2E] dark:text-[#0A84FF]"
                                >
                                  <Pencil className="h-3 w-3" />
                                  編輯草稿
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {!turn.posted && (
                      <button
                        type="button"
                        disabled={postingTurnId !== null}
                        onClick={() => void handleConfirmBatchPost(turn.id, drafts)}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#34C759] py-2.5 text-[13px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#30D158]"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {postingTurnId === turn.id
                          ? '入帳中...'
                          : drafts.length > 1
                            ? `一鍵確認全部（${drafts.length} 筆）入帳`
                            : '確認入帳'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}

        {asking && (
          <div className="flex items-center gap-2 rounded-2xl bg-white px-3.5 py-2.5 text-[12px] text-[#8E8E93] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
            <Loader2 className="h-4 w-4 animate-spin text-[#007AFF] dark:text-[#0A84FF]" />
            <span>正在查閱帳本與分析中...</span>
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSendMessage();
        }}
        className="shrink-0 border-t border-black/[0.06] bg-white/90 px-3 py-2.5 dark:border-white/[0.08] dark:bg-[#1C1C1E] safe-bottom"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleVoiceToggle}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
              listening
                ? 'animate-pulse bg-[#FF3B30] text-white'
                : 'bg-[#F2F2F7] text-[#007AFF] dark:bg-[#2C2C2E] dark:text-[#0A84FF]'
            }`}
            aria-label={listening ? '停止粵語語音輸入' : '粵語語音輸入'}
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={1000}
            placeholder="講一句記帳或問數（例：用 Mox 食譚仔 68）"
            className="min-w-0 flex-1 rounded-full bg-[#F2F2F7] px-4 py-2 text-[14px] text-[#1D1D1F] outline-none placeholder:text-[#8E8E93] dark:bg-[#2C2C2E] dark:text-white"
          />

          <button
            type="submit"
            disabled={asking || !input.trim()}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#007AFF] text-white transition active:scale-95 disabled:opacity-40 dark:bg-[#0A84FF]"
            aria-label="傳送"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    </ModalSheet>
  );
}

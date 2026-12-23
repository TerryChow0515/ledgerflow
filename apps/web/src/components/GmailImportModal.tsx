import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Mail, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { formatHkd, type AccountDto } from '@ledgerflow/shared';
import { api } from '../lib/api';
import { scanGmailBankAlerts, type ParsedGmailAlertRow } from '../lib/gmail-alerts';
import { triggerHaptic } from '../lib/native';
import { ModalSheet } from './ModalSheet';

interface GmailImportModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
}

export function GmailImportModal({
  open,
  onClose,
  onSuccess,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
}: GmailImportModalProps) {
  const paymentAccounts = useMemo(
    () => [...liabilityAccounts, ...assetAccounts],
    [assetAccounts, liabilityAccounts],
  );
  const visibleExpenseAccounts = useMemo(
    () => expenseAccounts.filter((a) => a.name !== '待分類'),
    [expenseAccounts],
  );

  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [scanning, setScanning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [scannedEmails, setScannedEmails] = useState<number | null>(null);
  const [rows, setRows] = useState<ParsedGmailAlertRow[]>([]);
  const initialRowsRef = useRef<Map<string, ParsedGmailAlertRow>>(new Map());
  const [targetAccountId, setTargetAccountId] = useState<string>('');
  const [preserveCurrentBalance, setPreserveCurrentBalance] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setRows([]);
    setScannedEmails(null);
    setPreserveCurrentBalance(true);
    setTargetAccountId(paymentAccounts[0]?.id ?? '');
  }, [open, paymentAccounts]);

  async function handleScan() {
    if (scanning) return;
    setError(null);
    setScanning(true);
    try {
      const res = await scanGmailBankAlerts({ days });
      setScannedEmails(res.scannedEmails);
      initialRowsRef.current = new Map(res.rows.map((r) => [r.id, { ...r }]));
      setRows(res.rows);
      const firstSuggested = res.rows.find((r) => r.suggestedAccountId)?.suggestedAccountId;
      if (firstSuggested) {
        setTargetAccountId(firstSuggested);
      }
      if (res.rows.length > 0) {
        triggerHaptic('success');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法掃描 Gmail 銀行通知');
    } finally {
      setScanning(false);
    }
  }

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);

  async function handleCommit() {
    if (selectedRows.length === 0 || committing) return;
    if (!targetAccountId) {
      setError('請先選擇要匯入的預設帳戶');
      return;
    }
    setError(null);
    setCommitting(true);
    try {
      const defaultExp = visibleExpenseAccounts[0]?.id ?? expenseAccounts[0]?.id ?? null;

      // 按各自匹配帳戶分組批次寫入（若單筆沒有特定帳戶則使用預設帳戶）
      const byAccount = new Map<string, ParsedGmailAlertRow[]>();
      for (const r of selectedRows) {
        const accId = r.suggestedAccountId || targetAccountId;
        const list = byAccount.get(accId) ?? [];
        list.push(r);
        byAccount.set(accId, list);
      }

      for (const [accId, group] of byAccount.entries()) {
        await api.commitCsvImport(
          {
            accountId: accId,
            rows: group.map((r) => ({
              occurredAt: r.occurredAt,
              merchantName: r.merchantName.trim() || '銀行電郵交易',
              txKind: r.txKind,
              amountCents: r.amountCents,
              expenseAccountId:
                r.txKind === 'expense' || r.txKind === 'refund'
                  ? (r.expenseAccountId ?? defaultExp)
                  : null,
              excludeFromBudget: false,
              note: `Gmail 交易通知匯入${r.bankHint ? `（${r.bankHint}）` : ''}`,
            })),
          },
          { preserveCurrentBalance },
        );
      }

      for (const r of selectedRows) {
        const orig = initialRowsRef.current.get(r.id);
        const rawMerchant = orig?.merchantName ?? r.merchantName;
        const finalMerchant = r.merchantName.trim() || '銀行電郵交易';
        const finalExpId =
          r.txKind === 'expense' || r.txKind === 'refund'
            ? (r.expenseAccountId ?? defaultExp)
            : null;
        const finalAccId = r.suggestedAccountId || targetAccountId;
        const wasCorrected = Boolean(
          orig &&
            (orig.merchantName !== finalMerchant ||
              orig.expenseAccountId !== finalExpId ||
              orig.txKind !== r.txKind),
        );
        try {
          await api.recordLearningFeedback({
            rawMerchantName: rawMerchant,
            correctedMerchantName: finalMerchant !== rawMerchant ? finalMerchant : null,
            txKind: r.txKind,
            accountId: finalAccId,
            expenseAccountId: finalExpId,
            bankHint: r.bankHint ?? null,
            wasCorrected,
            source: 'gmail_import',
          });
        } catch {
          // ignore non-fatal learning error
        }
      }

      triggerHaptic('success');
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '匯入 Gmail 交易失敗');
    } finally {
      setCommitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="掃描 Gmail 銀行交易通知"
      panelClassName="max-h-[90dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-[18px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              <Mail className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
              Gmail 銀行／AlipayHK 通知匯入
            </h2>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-[#34C759] dark:text-[#30D158]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              唯讀權限 · 100% 瀏覽器本機解析並自動去重，絕不經第三方伺服器
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Lookback & Scan Controls */}
        <div className="space-y-2.5 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
              掃描範圍
            </span>
            <div className="flex items-center gap-1 rounded-full bg-white p-0.5 dark:bg-[#1C1C1E]">
              {([7, 14, 30] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                    days === d
                      ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                      : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                  }`}
                >
                  近 {d} 日
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={scanning}
            onClick={() => void handleScan()}
            className="lf-accent-bg flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-bold transition active:scale-[0.98] disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? '正在搜尋並本機解析電郵...' : '授權並掃描 Gmail 銀行通知'}
          </button>

          <p className="text-[10px] leading-relaxed text-[#8E8E93]">
            支援中銀、滙豐、恒生、Mox、Citi、渣打、DBS、AlipayHK、PayMe 交易通知電郵（請確保已於銀行 App 開啟電郵通知，並於 Google Cloud Console 啟用 Gmail API）。
          </p>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {scannedEmails !== null && rows.length === 0 && !error && (
          <div className="rounded-2xl bg-[#F2F2F7]/75 p-4 text-center text-[12px] text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
            已檢查近 {days} 日共 {scannedEmails} 封相關電郵，暫未找到含港幣金額的銀行／錢包消費通知。
          </div>
        )}

        {rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-2xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <span className="shrink-0 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                預設帳戶：
              </span>
              <select
                value={targetAccountId}
                onChange={(e) => setTargetAccountId(e.target.value)}
                className="min-w-0 flex-1 rounded-xl bg-white px-2.5 py-1 text-[12px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
              >
                {paymentAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.icon} {acc.name}（{acc.kind === 'liability' ? '信用卡' : '資產'}）
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between px-0.5 text-[12px]">
              <span className="font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                解析到 {rows.length} 筆交易（已自動略過重複與還卡數項）
              </span>
              <span className="font-bold text-[#1D1D1F] dark:text-white">
                已選 {selectedRows.length} 筆
              </span>
            </div>

            <div className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
              {rows.map((row) => (
                <div
                  key={row.id}
                  className={`space-y-1.5 rounded-2xl border p-2.5 transition ${
                    row.selected
                      ? 'border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E]'
                      : 'border-transparent bg-[#F2F2F7]/60 opacity-60 dark:bg-[#1C1C1E]/60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, selected: e.target.checked } : r,
                          ),
                        )
                      }
                      className="h-4 w-4 shrink-0 rounded accent-[#007AFF]"
                    />
                    <span className="shrink-0 font-mono text-[11px] text-[#8E8E93]">
                      {row.dateKey.slice(5)}
                    </span>
                    <input
                      type="text"
                      value={row.merchantName}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, merchantName: e.target.value } : r,
                          ),
                        )
                      }
                      className="min-w-0 flex-1 truncate rounded-lg bg-[#F2F2F7]/70 px-2 py-0.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <span
                      className={`shrink-0 text-[12px] font-bold tabular-nums ${
                        row.txKind === 'expense'
                          ? 'text-[#1D1D1F] dark:text-white'
                          : 'text-[#34C759] dark:text-[#30D158]'
                      }`}
                    >
                      {row.txKind === 'expense' ? '-' : '+'}
                      {formatHkd(row.amountCents)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 pl-6">
                    <div className="flex flex-wrap items-center gap-1">
                      {row.learningMatched && (
                        <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          已套用學習記憶
                        </span>
                      )}
                      {row.bankHint && (
                        <span className="lf-accent-soft rounded-md px-1.5 py-0.5 text-[10px] font-bold">
                          {row.bankHint}
                        </span>
                      )}
                      {row.isDuplicate && (
                        <span className="rounded-md bg-[#FF9500]/16 px-1.5 py-0.5 text-[10px] font-bold text-[#C93400] dark:text-[#FF9F0A]">
                          已入帳
                        </span>
                      )}
                      {row.isPaymentNotice && (
                        <span className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-bold text-[#5856D6] dark:text-[#A5A4FF]">
                          還卡數項
                        </span>
                      )}
                    </div>

                    {(row.txKind === 'expense' || row.txKind === 'refund') && (
                      <select
                        value={row.expenseAccountId ?? ''}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id ? { ...r, expenseAccountId: e.target.value } : r,
                            ),
                          )
                        }
                        className="rounded-lg bg-[#F2F2F7] px-2 py-0.5 text-[11px] text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {expenseAccounts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.icon} {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#34C759]/30 bg-[#34C759]/8 px-3.5 py-2.5 dark:border-[#30D158]/28 dark:bg-[#30D158]/10">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                  <span>僅補齊歷史資料（保持現時戶口餘額不變）</span>
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-[#6E6E73] dark:text-[#AEAEB2]">
                  {preserveCurrentBalance
                    ? '只補齊過往通知明細與圖表，不扣減現時戶口結餘'
                    : '已關閉保護：匯入交易將直接增減現時戶口結餘'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preserveCurrentBalance}
                aria-label="僅補齊歷史資料（保持現時戶口餘額不變）"
                onClick={() => setPreserveCurrentBalance((v) => !v)}
                className={`relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-full transition-colors ${
                  preserveCurrentBalance
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : 'bg-[#767680]/30 dark:bg-[#39393D]'
                }`}
              >
                <span
                  className={`inline-block h-[22px] w-[22px] transform rounded-full bg-white shadow-xs transition-transform ${
                    preserveCurrentBalance ? 'translate-x-[22px]' : 'translate-x-[2px]'
                  }`}
                />
              </button>
            </div>

            <button
              type="button"
              disabled={committing || selectedRows.length === 0}
              onClick={() => void handleCommit()}
              className="lf-accent-bg lf-accent-pill-shadow flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3 text-[14px] font-bold transition active:scale-[0.98] disabled:opacity-50"
            >
              <Check className="h-4.5 w-4.5" />
              {committing ? '匯入中...' : `確認匯入已選交易（${selectedRows.length} 筆）`}
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}

import { useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Loader2,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatForeignAmount,
  isNonLiquidAssetSubType,
  type AccountDto,
} from '@ledgerflow/shared';
import { localApplyFpsPassThroughUpgrades } from '../lib/fps-passthrough';
import { formatFriendlyErrorMessage } from '../lib/error-i18n';
import { displayHkd, usePrivacyMode } from '../lib/privacy';
import {
  parseHkBankSmsBatch,
  type ParsedHkSmsTransaction,
  type SmsTxKind,
} from '../lib/hk-bank-sms';
import { localCreateManualTransaction } from '../lib/local-engine/vault-core';
import { loadVault } from '../lib/local-engine/vault-store';
import { ModalSheet } from './ModalSheet';

interface SmsImportModalProps {
  open: boolean;
  onClose: () => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  onImported: (count: number) => void;
}

const SAMPLE_HK_SMS_TEXT = `【中銀香港】您尾號0017的中銀信用卡於2026/12/27 12:30在TAMJAI SAMGOR消費HKD68.00。

PayMe: You received HK$200.00 from Alex on 27 Dec 2026.

【AlipayHK】已成功於麥當勞付款HK$42.50。

【中銀香港】您的一次性密碼為 482913，切勿向他人透露。`;

const KIND_BADGE: Record<SmsTxKind, { label: string; cls: string }> = {
  expense: {
    label: '支出',
    cls: 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
  },
  income: {
    label: '收入',
    cls: 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  },
  refund: {
    label: '退款',
    cls: 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]',
  },
  transfer: {
    label: '轉帳／增值',
    cls: 'bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]',
  },
};

export function SmsImportModal({
  open,
  onClose,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
  onImported,
}: SmsImportModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [rawText, setRawText] = useState('');
  const [rows, setRows] = useState<ParsedHkSmsTransaction[]>([]);
  const [skippedOtpCount, setSkippedOtpCount] = useState(0);
  const [skippedNonTxCount, setSkippedNonTxCount] = useState(0);
  const [parsedOnce, setParsedOnce] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeAssets = assetAccounts.filter((a) => a.isActive);
  const defaultAssetId =
    activeAssets.find((a) => !isNonLiquidAssetSubType(a.subType))?.id ??
    activeAssets[0]?.id ??
    '';
  const paymentAccounts = [...assetAccounts, ...liabilityAccounts].filter((a) => a.isActive);
  const activeExpenses = expenseAccounts.filter((a) => a.isActive);

  async function handlePasteClipboard() {
    setError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setError('剪貼簿暫時沒有文字內容');
        return;
      }
      setRawText((prev) => (prev.trim() ? `${prev.trim()}\n\n${text.trim()}` : text.trim()));
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '未能讀取剪貼簿，請直接長按貼上至文字欄'));
    }
  }

  async function handleParse() {
    setError(null);
    if (!rawText.trim()) {
      setError('請先貼上至少一條銀行或電子錢包 SMS 通知');
      return;
    }
    setParsing(true);
    try {
      const vault = await loadVault();
      const res = parseHkBankSmsBatch(rawText, vault);
      setRows(res.rows);
      setSkippedOtpCount(res.skippedOtpCount);
      setSkippedNonTxCount(res.skippedNonTxCount);
      setParsedOnce(true);
      if (res.rows.length === 0) {
        setError(
          res.skippedOtpCount > 0
            ? `已安全攔截 ${res.skippedOtpCount} 條 OTP 驗證碼／保安訊息，未有可匯入交易。`
            : '未能從輸入文字辨識出含幣種金額的交易通知。',
        );
      }
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '解析短訊失敗，請重試'));
    } finally {
      setParsing(false);
    }
  }

  function updateRow(id: string, patch: Partial<ParsedHkSmsTransaction>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  const selectedRows = rows.filter((r) => r.selected);

  async function handleCommit() {
    if (committing || selectedRows.length === 0) return;
    setError(null);
    setCommitting(true);
    try {
      let imported = 0;
      const toUpgrade: Array<{
        targetEntryId: string;
        merchantName: string;
        expenseAccountId?: string | null;
        noteSuffix?: string | null;
      }> = [];
      const toInsert: ParsedHkSmsTransaction[] = [];

      for (const row of selectedRows) {
        if (row.matchedFpsUpgradeEntryId && (row.txKind === 'expense' || row.txKind === 'transfer')) {
          toUpgrade.push({
            targetEntryId: row.matchedFpsUpgradeEntryId,
            merchantName: row.merchantName.trim() || 'SMS 通知交易',
            expenseAccountId: row.txKind === 'expense' ? (row.expenseAccountId ?? null) : null,
            noteSuffix: 'SMS／錢包紀錄穿透配對',
          });
        } else {
          toInsert.push(row);
        }
      }

      if (toUpgrade.length > 0) {
        const upRes = await localApplyFpsPassThroughUpgrades(toUpgrade);
        imported += upRes.upgradedCount;
      }

      for (const row of toInsert) {
        let targetAccountId = row.suggestedAccountId ?? '';
        if (row.txKind === 'income') {
          if (!activeAssets.some((a) => a.id === targetAccountId)) {
            targetAccountId = defaultAssetId;
          }
          if (!targetAccountId) {
            throw new Error(`「${row.merchantName}」為收入，請先建立銀行或現金資產帳戶`);
          }
        }
        if (!targetAccountId) continue;
        if (row.txKind === 'transfer' && (!row.suggestedCounterAccountId || row.suggestedCounterAccountId === targetAccountId)) {
          throw new Error(`「${row.merchantName}」尚未選擇有效的轉帳目標帳戶`);
        }
        await localCreateManualTransaction({
          txKind: row.txKind,
          merchantName: row.merchantName.trim() || 'SMS 通知交易',
          amountCents: row.amountCents,
          originalCurrency: row.originalCurrency,
          originalAmountCents:
            row.originalCurrency !== 'HKD' ? row.originalAmountCents : undefined,
          fxRate: row.fxRate,
          accountId: targetAccountId,
          counterAccountId:
            row.txKind === 'transfer' ? (row.suggestedCounterAccountId ?? undefined) : undefined,
          expenseAccountId:
            row.txKind === 'expense' || row.txKind === 'refund'
              ? (row.expenseAccountId ?? undefined)
              : undefined,
          revenueAccountId:
            row.txKind === 'income' ? (row.revenueAccountId ?? undefined) : undefined,
          note: '本機銀行 SMS 批次匯入',
          occurredAt: row.occurredAt,
          isRecurring: false,
          excludeFromBudget: false,
        });
        imported += 1;
      }
      setRawText('');
      setRows([]);
      setParsedOnce(false);
      setSkippedOtpCount(0);
      setSkippedNonTxCount(0);
      onImported(imported);
      onClose();
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '匯入 SMS 交易失敗，請檢查欄位後重試'));
    } finally {
      setCommitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="銀行 SMS / 付款通知批次匯入"
      panelClassName="flex max-h-[90dvh] flex-col overflow-hidden"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-4 pb-3 pt-3 dark:border-white/[0.08]">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]">
            <MessageSquareText className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-[16px] font-bold text-[#1D1D1F] dark:text-white">
              貼上銀行 SMS 批次匯入
            </h2>
            <p className="text-[11px] text-[#8E8E93]">
              中銀、HSBC、Mox、ZA、Citi、PayMe、AlipayHK、八達通
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉 SMS 匯入"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
        <div className="flex items-start gap-2 rounded-xl bg-[#34C759]/10 px-3 py-2 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            100% 本機離線解析 · 自動攔截 OTP 驗證碼並去除卡號／戶口號，確認後先會入帳（絕不儲存未去敏原文）。
          </span>
        </div>

        <div className="space-y-2">
          <textarea
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            rows={4}
            placeholder="貼上一條或多條銀行／錢包交易短訊（以空行或換行分隔）..."
            className="w-full rounded-2xl border border-black/[0.08] bg-white p-3 text-[12px] leading-relaxed text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePasteClipboard()}
              className="inline-flex items-center gap-1 rounded-xl bg-white px-3 py-2 text-[11px] font-semibold text-[#1D1D1F] shadow-xs active:opacity-75 dark:bg-[#2C2C2E] dark:text-white"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              貼上剪貼簿
            </button>
            <button
              type="button"
              onClick={() => {
                setRawText(SAMPLE_HK_SMS_TEXT);
                setError(null);
              }}
              className="inline-flex items-center gap-1 rounded-xl bg-white px-3 py-2 text-[11px] font-semibold text-[#007AFF] shadow-xs active:opacity-75 dark:bg-[#2C2C2E] dark:text-[#64D2FF]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入範例
            </button>
            <button
              type="button"
              disabled={parsing}
              onClick={() => void handleParse()}
              className="ml-auto inline-flex items-center gap-1 rounded-xl bg-[#007AFF] px-4 py-2 text-[12px] font-semibold text-white active:opacity-85 disabled:opacity-50 dark:bg-[#0A84FF]"
            >
              {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              解析短訊
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}

        {parsedOnce && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
            <span>辨識到 {rows.length} 筆交易</span>
            {skippedOtpCount > 0 && (
              <span className="rounded-full bg-[#34C759]/12 px-2 py-0.5 text-[10px] text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                已安全攔截 {skippedOtpCount} 條 OTP 驗證碼
              </span>
            )}
            {skippedNonTxCount > 0 && (
              <span className="rounded-full bg-[#767680]/14 px-2 py-0.5 text-[10px]">
                略過 {skippedNonTxCount} 條非交易訊息
              </span>
            )}
          </div>
        )}

        {rows.length > 0 && (
          <div className="space-y-2">
            {rows.map((row) => {
              const badge = KIND_BADGE[row.txKind];
              return (
                <div
                  key={row.id}
                  className={`space-y-2 rounded-xl border bg-white p-3 transition dark:bg-[#2C2C2E] ${
                    row.selected
                      ? 'border-black/[0.08] dark:border-white/[0.12]'
                      : 'border-dashed border-black/[0.08] opacity-60 dark:border-white/[0.1]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) => updateRow(row.id, { selected: e.target.checked })}
                        className="h-4 w-4 accent-[#007AFF]"
                      />
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {row.matchedFpsUpgradeEntryId && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]">
                          <ArrowLeftRight className="h-2.5 w-2.5" />
                          銀行自動轉帳 · 已配對「{row.matchedFpsAccountName || '銀行'}」（將升級原紀錄免重計）
                        </span>
                      )}
                      {row.possibleBankAutopay && (
                        <span className="shrink-0 rounded bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
                          高於餘額 · 疑為銀行自動轉帳
                        </span>
                      )}
                      {row.isDuplicate && (
                        <span className="shrink-0 rounded bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
                          疑似重複
                        </span>
                      )}
                    </label>
                    <div className="text-right tabular-nums">
                      <span className="text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                        {displayHkd(row.amountCents, hideAmounts)}
                      </span>
                      {row.originalCurrency !== 'HKD' && (
                        <p className="text-[10px] text-[#8E8E93]">
                          原幣 {hideAmounts ? '••••' : formatForeignAmount(row.originalAmountCents, row.originalCurrency)}
                        </p>
                      )}
                    </div>
                  </div>

                  <input
                    type="text"
                    value={row.merchantName}
                    onChange={(e) => updateRow(row.id, { merchantName: e.target.value })}
                    className="w-full rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                  />

                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={row.suggestedAccountId ?? ''}
                      onChange={(e) => updateRow(row.id, { suggestedAccountId: e.target.value })}
                      className="rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2 py-1.5 text-[11px] font-medium text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    >
                      {(row.txKind === 'income' ? activeAssets : paymentAccounts).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>

                    {row.txKind === 'transfer' ? (
                      <select
                        value={row.suggestedCounterAccountId ?? ''}
                        onChange={(e) =>
                          updateRow(row.id, { suggestedCounterAccountId: e.target.value })
                        }
                        className="rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2 py-1.5 text-[11px] font-medium text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        <option value="">選擇目標帳戶</option>
                        {paymentAccounts
                          .filter((a) => a.id !== row.suggestedAccountId)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              → {a.name}
                            </option>
                          ))}
                      </select>
                    ) : row.txKind === 'expense' || row.txKind === 'refund' ? (
                      <select
                        value={row.expenseAccountId ?? ''}
                        onChange={(e) => updateRow(row.id, { expenseAccountId: e.target.value })}
                        className="rounded-lg border border-black/[0.08] bg-[#F2F2F7] px-2 py-1.5 text-[11px] font-medium text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {activeExpenses.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="flex items-center justify-center rounded-lg bg-[#34C759]/10 px-2 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
                        計入收入
                      </div>
                    )}
                  </div>

                  <p className="truncate text-[10px] text-[#8E8E93]">{row.rawRedactedPreview}</p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-black/[0.06] px-4 py-3 safe-bottom dark:border-white/[0.08]">
        <button
          type="button"
          disabled={committing || selectedRows.length === 0}
          onClick={() => void handleCommit()}
          className="flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#34C759] py-2.5 text-[13px] font-bold text-white transition active:opacity-85 disabled:opacity-50 dark:bg-[#30D158]"
        >
          {committing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Check className="h-4 w-4" />
          )}
          {committing ? '匯入中...' : `確認匯入 ${selectedRows.length} 筆交易`}
        </button>
      </div>
    </ModalSheet>
  );
}

import { useEffect, useState } from 'react';
import { CheckCircle2, HandCoins, Trash2, Users } from 'lucide-react';
import {
  centsToDecimalString,
  formatHkDateTime,
  parseHkdStringToCents,
  type AaReceivableDto,
  type AccountDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd } from '../lib/privacy';

interface AaReceivablesSectionProps {
  receivables: AaReceivableDto[];
  totalPendingCents: number;
  paymentAccounts: AccountDto[];
  hideAmounts: boolean;
  onChanged: () => void;
  showSettledToggle?: boolean;
  embedded?: boolean;
}

export function AaReceivablesSection({
  receivables,
  totalPendingCents,
  paymentAccounts,
  hideAmounts,
  onChanged,
  showSettledToggle = false,
  embedded = false,
}: AaReceivablesSectionProps) {
  const [showAll, setShowAll] = useState(false);
  const [allReceivables, setAllReceivables] = useState<AaReceivableDto[] | null>(null);
  const [loadingAll, setLoadingAll] = useState(false);

  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [settleAccountId, setSettleAccountId] = useState<string>('');
  const [settleAmountText, setSettleAmountText] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activePaymentAccounts = paymentAccounts.filter((a) => a.isActive);
  const defaultAccountId =
    activePaymentAccounts.find((a) => a.kind === 'asset')?.id ??
    activePaymentAccounts[0]?.id ??
    '';

  useEffect(() => {
    if (!showAll) return;
    let active = true;
    setLoadingAll(true);
    api
      .getAaReceivables('all')
      .then((res) => {
        if (active) setAllReceivables(res.receivables);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '無法載入 AA 紀錄');
      })
      .finally(() => {
        if (active) setLoadingAll(false);
      });
    return () => {
      active = false;
    };
  }, [showAll, receivables]);

  const displayedItems = showAll && allReceivables ? allReceivables : receivables;

  function openSettlePicker(item: AaReceivableDto) {
    setError(null);
    if (settlingId === item.id) {
      setSettlingId(null);
      return;
    }
    setSettlingId(item.id);
    setSettleAccountId(defaultAccountId);
    setSettleAmountText(centsToDecimalString(item.remainingCents));
  }

  async function handleConfirmSettle(item: AaReceivableDto) {
    setError(null);
    if (!settleAccountId) {
      setError('請先選擇收款帳戶');
      return;
    }
    let amountCents: number;
    try {
      amountCents = parseHkdStringToCents(settleAmountText);
    } catch (err) {
      setError(err instanceof Error ? err.message : '收款金額格式無效');
      return;
    }
    if (amountCents <= 0 || amountCents > item.remainingCents) {
      setError('收款金額須大於 0 且不可超過尚欠餘額');
      return;
    }

    setBusyId(item.id);
    try {
      await api.settleAaReceivable(item.id, {
        accountId: settleAccountId,
        amountCents,
      });
      setSettlingId(null);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '入帳結算失敗');
    } finally {
      setBusyId(null);
    }
  }

  async function handleMarkSettled(item: AaReceivableDto) {
    setError(null);
    setBusyId(item.id);
    try {
      await api.updateAaReceivable(item.id, { status: 'settled' });
      if (settlingId === item.id) setSettlingId(null);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '標記結清失敗');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(item: AaReceivableDto) {
    setError(null);
    setBusyId(item.id);
    try {
      await api.deleteAaReceivable(item.id);
      if (settlingId === item.id) setSettlingId(null);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除 AA 待收款失敗');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section>
      {!embedded && (
        <div className="mb-2 flex items-center justify-between px-1.5">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
              AA 待收款清單
            </h2>
            <span className="rounded-full bg-[#FF9500]/12 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
              待追數 {displayHkd(totalPendingCents, hideAmounts, { hideZeroCents: true })}
            </span>
          </div>
          {showSettledToggle && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="text-[12px] font-medium text-[#007AFF] active:opacity-60 dark:text-[#0A84FF]"
            >
              {showAll ? '只看未結清' : '顯示已結清'}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="mb-2 rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </div>
      )}

      <div
        className={
          embedded
            ? 'overflow-hidden rounded-2xl bg-[#F2F2F7]/85 dark:bg-[#2C2C2E]/75'
            : 'ios-card overflow-hidden'
        }
      >
        {loadingAll && showAll && !allReceivables ? (
          <div className="p-4 text-center text-[12px] text-[#8E8E93]">載入 AA 紀錄中...</div>
        ) : displayedItems.length === 0 ? (
          <div className="p-5 text-center text-[12px] text-[#8E8E93]">
            目前沒有待收的 AA 墊支項目
          </div>
        ) : (
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {displayedItems.map((item) => {
              const isOpen = item.status === 'open';
              const isSettling = settlingId === item.id;
              const isBusy = busyId === item.id;

              return (
                <div key={item.id} className="p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] ${
                          isOpen
                            ? 'bg-[#FF9500]/14 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                            : 'bg-[#34C759]/14 text-[#34C759] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                        }`}
                      >
                        <Users className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                            {item.counterpartyName}
                          </span>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                              isOpen
                                ? 'bg-[#FF9500]/12 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                                : 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                            }`}
                          >
                            {isOpen ? '未收齊' : '已結清'}
                          </span>
                          {item.expenseAccountName && (
                            <span className="rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">
                              {item.expenseAccountName}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[12px] text-[#6E6E73] dark:text-[#AEAEB2]">
                          {item.merchantName}
                          {item.note ? ` · ${item.note}` : ''}
                        </p>
                        <p className="mt-0.5 text-[10px] tabular-nums text-[#8E8E93]">
                          總墊支 {displayHkd(item.totalCents, hideAmounts)}
                          {item.settledCents > 0
                            ? ` · 已收 ${displayHkd(item.settledCents, hideAmounts)}`
                            : ''}{' '}
                          · {formatHkDateTime(item.createdAt)}
                        </p>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <p
                        className={`text-[15px] font-bold tabular-nums ${
                          isOpen
                            ? 'text-[#FF9500] dark:text-[#FF9F0A]'
                            : 'text-[#34C759] dark:text-[#30D158]'
                        }`}
                      >
                        {isOpen
                          ? displayHkd(item.remainingCents, hideAmounts)
                          : displayHkd(item.settledCents, hideAmounts)}
                      </p>
                      <p className="text-[10px] text-[#8E8E93]">
                        {isOpen ? '尚欠餘額' : '已收回'}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
                    {isOpen && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy || activePaymentAccounts.length === 0}
                          onClick={() => openSettlePicker(item)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-3 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-75 disabled:opacity-40 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                        >
                          <HandCoins className="h-3 w-3" />
                          {isSettling ? '收合' : '已收款入帳'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleMarkSettled(item)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] transition active:opacity-75 disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          標記結清
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(item)}
                      aria-label={`刪除 ${item.counterpartyName} AA 待收款`}
                      className="inline-flex items-center gap-1 rounded-full bg-[#FF3B30]/10 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] transition active:opacity-75 disabled:opacity-40 dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                    >
                      <Trash2 className="h-3 w-3" />
                      刪除
                    </button>
                  </div>

                  {isOpen && isSettling && (
                    <div className="mt-2.5 space-y-2 rounded-2xl bg-[#F2F2F7] p-3 animate-fade-in dark:bg-[#2C2C2E]">
                      <p className="text-[11px] font-semibold text-[#1D1D1F] dark:text-white">
                        確認收款並寫入 AA 抵銷分錄（自動計入帳戶餘額）
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-0.5 block text-[10px] text-[#8E8E93]">
                            收款帳戶 (PayMe / FPS / 銀行)
                          </label>
                          <select
                            aria-label="選擇收款帳戶"
                            value={settleAccountId}
                            onChange={(e) => setSettleAccountId(e.target.value)}
                            className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                          >
                            {activePaymentAccounts.map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.icon ? `${acc.icon} ` : ''}
                                {acc.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-0.5 block text-[10px] text-[#8E8E93]">
                            實收金額 (HK$)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label="實收金額"
                            value={settleAmountText}
                            onChange={(e) => setSettleAmountText(e.target.value)}
                            className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 text-right text-xs font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSettlingId(null)}
                          className="rounded-xl bg-white px-3 py-1.5 text-[11px] font-semibold text-[#6E6E73] ring-1 ring-black/[0.08] dark:bg-[#1C1C1E] dark:text-[#AEAEB2] dark:ring-white/[0.1]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConfirmSettle(item)}
                          className="rounded-xl bg-[#007AFF] px-3.5 py-1.5 text-[11px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
                        >
                          {isBusy ? '入帳中...' : '確認入帳'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

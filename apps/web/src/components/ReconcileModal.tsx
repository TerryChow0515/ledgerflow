import { useEffect, useState } from 'react';
import { Scale, ShieldCheck, X } from 'lucide-react';
import {
  centsToDecimalString,
  isNonLiquidAssetSubType,
  parseHkdStringToCents,
  type AccountDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd, usePrivacyMode } from '../lib/privacy';
import { ModalSheet } from './ModalSheet';
import { PrivacyAmountInput } from './PrivacyAmountInput';

interface ReconcileModalProps {
  account: AccountDto | null;
  expenseAccounts: AccountDto[];
  onClose: () => void;
  onSuccess: () => void;
}

export function ReconcileModal({
  account,
  expenseAccounts,
  onClose,
  onSuccess,
}: ReconcileModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [actualText, setActualText] = useState('');
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'adjustment' | 'expense'>('adjustment');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleExpenseAccounts = expenseAccounts.filter((a) => a.name !== '待分類');

  useEffect(() => {
    if (!account) return;
    setActualText(centsToDecimalString(account.balanceCents));
    setNote('');
    setError(null);

    // 若是八達通帳戶（例如 ckc_octopus），預設建議將差額直接計入「交通」
    const isOctopus =
      account.subType === 'octopus' ||
      account.name.toLowerCase().includes('octopus') ||
      account.name.includes('八達通');
    const transportCat = visibleExpenseAccounts.find((a) => a.name === '交通');

    setMode(isOctopus && transportCat ? 'expense' : 'adjustment');
    setExpenseAccountId(transportCat?.id ?? visibleExpenseAccounts[0]?.id ?? '');
  }, [account]);

  if (!account) return null;
  const isInvestmentLike =
    account.kind === 'asset' && isNonLiquidAssetSubType(account.subType);

  let previewDiff: number | null = null;
  try {
    previewDiff = parseHkdStringToCents(actualText) - account.balanceCents;
  } catch {
    previewDiff = null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!account) return;
    setError(null);

    let actualBalanceCents: number;
    try {
      actualBalanceCents = parseHkdStringToCents(actualText);
    } catch (err) {
      setError(err instanceof Error ? err.message : '金額格式無效');
      return;
    }

    setSubmitting(true);
    try {
      await api.reconcileAccount(account.id, {
        actualBalanceCents,
        note: note.trim() || undefined,
        mode,
        expenseAccountId: mode === 'expense' ? expenseAccountId : undefined,
      });
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '校準失敗');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalSheet
      open={Boolean(account)}
      onClose={onClose}
      ariaLabel="一鍵餘額校準"
      panelClassName="px-5 pb-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Scale className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
          <h2 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
            {isInvestmentLike ? '更新市值／定期利息結算' : '一鍵餘額校準'}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

        <div className="mb-4 rounded-2xl bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
          <p className="text-xs text-[#6E6E73] dark:text-[#98989D]">
            {account.name}（{account.kind === 'liability' ? '目前帳面未還欠款' : '目前帳面餘額'}）
          </p>
          <p className="mt-1 text-xl font-bold tabular-nums text-[#1D1D1F] dark:text-white">
            {displayHkd(account.balanceCents, hideAmounts)}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              {account.kind === 'liability' ? '輸入真實未還欠款 (HKD)' : '輸入真實結餘 (HKD)'}
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={actualText}
              onChange={(e) => setActualText(e.target.value)}
              autoFocus
              className="w-full rounded-xl border border-black/[0.08] bg-white px-3.5 py-2.5 text-lg font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
            {previewDiff !== null && (
              <p className="mt-1.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
                校準差額：
                <span
                  className={`font-semibold tabular-nums ${
                    previewDiff === 0
                      ? 'text-[#8E8E93]'
                      : previewDiff > 0
                        ? 'text-[#34C759] dark:text-[#30D158]'
                        : 'text-[#FF3B30] dark:text-[#FF453A]'
                  }`}
                >
                  {displayHkd(previewDiff, hideAmounts, { showSign: true })}
                </span>
              </p>
            )}
          </div>

          {/* 校準差額處理方式：專治 Apple Watch 八達通 */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              差額處理方式
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode('expense')}
                className={`rounded-xl border p-2.5 text-left text-xs transition ${
                  mode === 'expense'
                    ? 'border-[#007AFF] bg-[#007AFF]/10 text-[#007AFF] dark:border-[#0A84FF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
                    : 'border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                }`}
              >
                <p className="font-bold">計入指定分類</p>
                <p className="mt-0.5 text-[10px] opacity-80">適合八達通對帳兼計交通費</p>
              </button>
              <button
                type="button"
                onClick={() => setMode('adjustment')}
                className={`rounded-xl border p-2.5 text-left text-xs transition ${
                  mode === 'adjustment'
                    ? 'border-[#007AFF] bg-[#007AFF]/10 text-[#007AFF] dark:border-[#0A84FF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
                    : 'border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                }`}
              >
                <p className="font-bold">僅作餘額調整</p>
                <p className="mt-0.5 text-[10px] opacity-80">對沖權益帳戶，不計入支出</p>
              </button>
            </div>

            {mode === 'adjustment' && (
              <div className="flex items-start gap-1.5 rounded-xl bg-[#34C759]/10 px-3 py-2 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  校準後會鎖定為「現時餘額基準」：之後補匯入早於此刻的舊月結單或舊收據，只會補齊明細與圖表，不會改變現時餘額。
                </span>
              </div>
            )}

            {mode === 'expense' && (
              <select
                value={expenseAccountId}
                onChange={(e) => setExpenseAccountId(e.target.value)}
                className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs font-medium text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              >
                {visibleExpenseAccounts.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    計入分類：{cat.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              備註（選填）
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：對照 Watch 八達通 / 網銀結餘"
              className="w-full rounded-xl border border-black/[0.08] bg-white px-3.5 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>

          {error && (
            <p className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-[14px] bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            {submitting ? '校準中...' : '確認對齊餘額'}
          </button>
        </form>
    </ModalSheet>
  );
}

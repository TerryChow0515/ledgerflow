import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Scale, ShieldCheck, X } from 'lucide-react';
import { parseHkdStringToCents, type AccountDto } from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { triggerHaptic } from '../../lib/native';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';
import { PrivacyAmountInput } from '../PrivacyAmountInput';

interface BatchReconcileModalProps {
  open: boolean;
  accounts: AccountDto[];
  onClose: () => void;
  onSuccess: (updatedCount: number) => void;
}

export function BatchReconcileModal({
  open,
  accounts,
  onClose,
  onSuccess,
}: BatchReconcileModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const initial: Record<string, string> = {};
    for (const acc of accounts) {
      initial[acc.id] = (acc.balanceCents / 100).toFixed(2);
    }
    setInputs(initial);
  }, [open, accounts]);

  const changes = useMemo(() => {
    const list: Array<{
      account: AccountDto;
      actualBalanceCents: number;
      deltaCents: number;
      invalid: boolean;
    }> = [];

    for (const acc of accounts) {
      const raw = (inputs[acc.id] ?? '').trim();
      if (!raw) continue;
      try {
        const parsed = parseHkdStringToCents(raw);
        const delta = parsed - acc.balanceCents;
        if (delta !== 0) {
          list.push({
            account: acc,
            actualBalanceCents: parsed,
            deltaCents: delta,
            invalid: false,
          });
        }
      } catch {
        list.push({
          account: acc,
          actualBalanceCents: acc.balanceCents,
          deltaCents: 0,
          invalid: true,
        });
      }
    }
    return list;
  }, [accounts, inputs]);

  const hasInvalid = changes.some((c) => c.invalid);
  const validChanges = changes.filter((c) => !c.invalid);

  async function handleSubmit() {
    if (submitting || hasInvalid || accounts.length === 0) return;
    setSubmitting(true);
    setError(null);
    let done = 0;
    try {
      for (const item of validChanges) {
        await api.reconcileAccount(item.account.id, {
          actualBalanceCents: item.actualBalanceCents,
          note: '30 秒一頁快速對數校準',
          mode: 'adjustment',
        });
        done += 1;
      }
      await api.lockCurrentBalancesAsAnchor(accounts.map((a) => a.id));
      triggerHaptic('success');
      onSuccess(validChanges.length > 0 ? done : accounts.length);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? `已完成 ${done} 個，其餘失敗：${err.message}`
          : '批次校準失敗，請稍後重試',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="30 秒一頁快速對數"
      panelClassName="flex max-h-[90dvh] flex-col overflow-hidden"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-4 py-3.5 dark:border-white/[0.08]">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
            <Scale className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-[16px] font-bold text-[#1D1D1F] dark:text-white">
              30 秒一頁快速對數
            </h2>
            <p className="text-[11px] text-[#8E8E93]">
              輸入各戶口最新實際結餘（HK$），自動產生複式校準
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
        <div className="flex items-start gap-2 rounded-2xl bg-[#34C759]/10 px-3 py-2 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            對數後會同步鎖定各戶口為「現時餘額基準」：日後補錄更早之前的月結單或舊收據，只會補齊明細，不會影響現時餘額。
          </span>
        </div>
        {accounts.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#8E8E93]">暫無活躍帳戶可供對數。</p>
        ) : (
          accounts.map((acc) => {
            const raw = inputs[acc.id] ?? '';
            const change = changes.find((c) => c.account.id === acc.id);
            const isLiability = acc.kind === 'liability';
            return (
              <div
                key={acc.id}
                className="rounded-2xl bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.05] dark:bg-[#2C2C2E] dark:ring-white/[0.08]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                      {acc.name}
                    </p>
                    <p className="text-[11px] tabular-nums text-[#8E8E93]">
                      {isLiability ? '目前卡數：' : '目前帳面：'}
                      {displayHkd(acc.balanceCents, hideAmounts)}
                    </p>
                  </div>
                  <div className="w-32 shrink-0">
                    <PrivacyAmountInput
                      hideAmounts={hideAmounts}
                      type="text"
                      inputMode="decimal"
                      aria-label={`${acc.name} 實際餘額`}
                      value={raw}
                      onChange={(e) =>
                        setInputs((prev) => ({ ...prev, [acc.id]: e.target.value }))
                      }
                      className={`w-full rounded-xl border px-2.5 py-1.5 text-right text-[14px] font-bold tabular-nums outline-none transition ${
                        change?.invalid
                          ? 'border-[#FF3B30] bg-[#FF3B30]/8 text-[#FF3B30] dark:border-[#FF453A] dark:text-[#FF453A]'
                          : change
                            ? 'border-[#007AFF] bg-[#007AFF]/6 text-[#1D1D1F] dark:border-[#0A84FF] dark:bg-[#0A84FF]/14 dark:text-white'
                            : 'border-black/[0.08] bg-[#F2F2F7] text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white'
                      }`}
                    />
                  </div>
                </div>
                {change && !change.invalid && (
                  <p className="mt-1.5 text-right text-[11px] font-semibold tabular-nums text-[#007AFF] dark:text-[#64D2FF]">
                    差額調整：{!hideAmounts && change.deltaCents > 0 ? '+' : ''}
                    {displayHkd(change.deltaCents, hideAmounts)}
                  </p>
                )}
                {change?.invalid && (
                  <p className="mt-1.5 text-right text-[11px] font-medium text-[#FF3B30] dark:text-[#FF453A]">
                    請輸入有效金額（例如 1250.50）
                  </p>
                )}
              </div>
            );
          })
        )}

        {error && (
          <div className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-black/[0.06] bg-white/90 px-4 py-3 safe-bottom dark:border-white/[0.08] dark:bg-[#1C1C1E]/95">
        <button
          type="button"
          disabled={submitting || hasInvalid || accounts.length === 0}
          onClick={() => void handleSubmit()}
          className="lf-accent-cta flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl text-[14px] font-bold transition active:scale-[0.98] disabled:opacity-45"
        >
          <CheckCircle2 className="h-4.5 w-4.5" />
          <span>
            {submitting
              ? '正在鎖定與校準...'
              : validChanges.length > 0
                ? `一鍵校準 ${validChanges.length} 個戶口並鎖定基準`
                : '鎖定現時餘額基準（補舊單不改餘額）'}
          </span>
        </button>
      </div>
    </ModalSheet>
  );
}

import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Pencil,
  Plus,
  Scale,
} from 'lucide-react';
import {
  getNextMonthlyDayCountdown,
  isNonLiquidAssetSubType,
  type AccountDto,
} from '@ledgerflow/shared';
import { displayHkd } from '../../lib/privacy';

interface LedgerAccountsSectionProps {
  activePaymentAccounts: AccountDto[];
  archivedAccounts: AccountDto[];
  manageAccountsMode: boolean;
  showArchivedAccounts: boolean;
  accountBusyId: string | null;
  hideAmounts: boolean;
  onToggleManageMode: () => void;
  onToggleShowArchived: () => void;
  onAddAccount: () => void;
  onEditAccount: (account: AccountDto) => void;
  onReconcile: (account: AccountDto) => void;
  onRepayCreditCard?: (accountId: string, amountCents: number) => void;
  onReorderAccount: (index: number, direction: -1 | 1) => void;
  onArchiveAccount: (account: AccountDto, archive: boolean) => void;
}

export function LedgerAccountsSection({
  activePaymentAccounts,
  archivedAccounts,
  manageAccountsMode,
  showArchivedAccounts,
  accountBusyId,
  hideAmounts,
  onToggleManageMode,
  onToggleShowArchived,
  onAddAccount,
  onEditAccount,
  onReconcile,
  onRepayCreditCard,
  onReorderAccount,
  onArchiveAccount,
}: LedgerAccountsSectionProps) {
  return (
    <section className="ios-card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">帳戶結餘</h3>
          <p className="text-[11px] text-[#8E8E93]">
            {manageAccountsMode ? '排序、編輯或封存帳戶' : '即時餘額與對帳校準'}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleManageMode}
            className={`rounded-full px-3 py-1 text-[12px] font-semibold transition ${
              manageAccountsMode
                ? 'bg-[#1D1D1F] text-white dark:bg-white dark:text-black'
                : 'bg-[#767680]/12 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white'
            }`}
          >
            {manageAccountsMode ? '完成' : '管理'}
          </button>
          <button
            type="button"
            onClick={onAddAccount}
            className="inline-flex items-center gap-1 rounded-full bg-[#007AFF] px-3 py-1 text-[12px] font-semibold text-white transition active:opacity-80 dark:bg-[#0A84FF]"
          >
            <Plus className="h-3.5 w-3.5" />
            新增
          </button>
        </div>
      </div>

      <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
        {activePaymentAccounts.map((acc, idx) => {
          const isCard = acc.kind === 'liability';
          const isNonLiquid = acc.kind === 'asset' && isNonLiquidAssetSubType(acc.subType);
          const nonLiquidBadge =
            acc.subType === 'time_deposit'
              ? '定期存款'
              : acc.subType === 'investment'
                ? '股票投資'
                : acc.subType === 'mpf'
                  ? '強積金'
                  : null;
          const isBusy = accountBusyId === acc.id;
          const statementCountdown =
            isCard && acc.statementDay ? getNextMonthlyDayCountdown(acc.statementDay) : null;
          const dueCountdown =
            isCard && acc.paymentDueDay ? getNextMonthlyDayCountdown(acc.paymentDueDay) : null;
          const isDueSoon = Boolean(
            isCard && acc.balanceCents > 0 && dueCountdown && dueCountdown.daysUntil <= 5,
          );
          const isUrgentDue = Boolean(isDueSoon && dueCountdown && dueCountdown.daysUntil <= 2);

          return (
            <div key={acc.id} className="py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] text-[17px] ${
                      isCard
                        ? 'bg-[#FF3B30]/10 dark:bg-[#FF453A]/18'
                        : isNonLiquid
                          ? 'bg-[#5856D6]/12 dark:bg-[#5E5CE6]/22'
                          : 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                    }`}
                  >
                    {acc.icon || (isCard ? '💳' : '🏦')}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                        {acc.name}
                      </span>
                      {isCard && (
                        <span className="shrink-0 rounded-md bg-[#FF3B30]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]">
                          信用卡
                        </span>
                      )}
                      {nonLiquidBadge && (
                        <span className="shrink-0 rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          {nonLiquidBadge}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#8E8E93]">
                      {isCard ? '未還欠款' : isNonLiquid ? '帳面市值（不計安全餘額）' : '可用餘額'} · {acc.currency}
                    </p>
                    {isCard && (statementCountdown || dueCountdown) && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {statementCountdown && acc.statementDay && (
                          <span className="rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                            截數 每月{acc.statementDay}日（
                            {statementCountdown.daysUntil === 0
                              ? '今天'
                              : `${statementCountdown.daysUntil}天後`}
                            ）
                          </span>
                        )}
                        {dueCountdown && acc.paymentDueDay && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                              isUrgentDue
                                ? 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/22 dark:text-[#FF453A]'
                                : isDueSoon
                                  ? 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]'
                                  : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                            }`}
                          >
                            還款 每月{acc.paymentDueDay}日（
                            {dueCountdown.daysUntil === 0
                              ? '今天到期'
                              : `剩${dueCountdown.daysUntil}天`}
                            ）
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`text-[14px] font-semibold tabular-nums ${
                      isCard
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[#1D1D1F] dark:text-white'
                    }`}
                  >
                    {displayHkd(acc.balanceCents, hideAmounts)}
                  </span>
                  {!manageAccountsMode && isCard && acc.balanceCents > 0 && onRepayCreditCard && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onRepayCreditCard(acc.id, acc.balanceCents)}
                      className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-70 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                    >
                      還卡數
                    </button>
                  )}
                  {!manageAccountsMode && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onReconcile(acc)}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition active:opacity-70 ${
                        isNonLiquid
                          ? 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                          : 'bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
                      }`}
                    >
                      {isNonLiquid ? '更新市值' : '校準'}
                    </button>
                  )}
                </div>
              </div>

              {manageAccountsMode && (
                <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 animate-fade-in">
                  <button
                    type="button"
                    disabled={idx === 0 || isBusy}
                    onClick={() => onReorderAccount(idx, -1)}
                    aria-label={`上移 ${acc.name}`}
                    title="上移排序"
                    className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] bg-white p-2 text-[#6E6E73] transition hover:bg-[#F2F2F7] disabled:opacity-30 dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:hover:bg-[#3A3A3C]"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === activePaymentAccounts.length - 1 || isBusy}
                    onClick={() => onReorderAccount(idx, 1)}
                    aria-label={`下移 ${acc.name}`}
                    title="下移排序"
                    className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] bg-white p-2 text-[#6E6E73] transition hover:bg-[#F2F2F7] disabled:opacity-30 dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:hover:bg-[#3A3A3C]"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onEditAccount(acc)}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#1D1D1F] transition hover:bg-[#F2F2F7] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:hover:bg-[#3A3A3C]"
                  >
                    <Pencil className="h-3 w-3" />
                    編輯
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onReconcile(acc)}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#007AFF] transition hover:bg-[#007AFF]/10 dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/18"
                  >
                    <Scale className="h-3 w-3" />
                    校準
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onArchiveAccount(acc, true)}
                    title="封存帳戶"
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#6E6E73] transition hover:border-[#FF9500]/40 hover:bg-[#FF9500]/10 hover:text-[#FF9500] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:hover:bg-[#FF9F0A]/18 dark:hover:text-[#FF9F0A]"
                  >
                    <Archive className="h-3 w-3" />
                    封存
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {archivedAccounts.length > 0 && (
        <div className="mt-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={onToggleShowArchived}
            className="flex w-full items-center justify-between rounded-xl bg-[#F2F2F7] px-3 py-2 text-xs font-semibold text-[#6E6E73] transition hover:bg-[#767680]/16 dark:bg-[#2C2C2E] dark:text-[#98989D]"
          >
            <span>顯示已封存帳戶 ({archivedAccounts.length})</span>
            {showArchivedAccounts ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {showArchivedAccounts && (
            <div className="mt-2 divide-y divide-black/[0.06] rounded-xl border border-black/[0.06] bg-[#F2F2F7]/70 px-3 py-1 dark:divide-white/[0.08] dark:border-white/[0.08] dark:bg-[#2C2C2E]/60">
              {archivedAccounts.map((acc) => (
                <div key={acc.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                      {acc.icon || '🏦'} {acc.name}（已封存）
                    </p>
                    <p className="text-[11px] tabular-nums text-[#8E8E93]">
                      結餘：{displayHkd(acc.balanceCents, hideAmounts)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={accountBusyId === acc.id}
                    onClick={() => onArchiveAccount(acc, false)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] ring-1 ring-black/[0.08] transition active:opacity-75 dark:bg-[#1C1C1E] dark:text-[#0A84FF] dark:ring-white/[0.1]"
                  >
                    <ArchiveRestore className="h-3 w-3" />
                    解除封存
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

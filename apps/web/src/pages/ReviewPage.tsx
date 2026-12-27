import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowLeftRight, CheckCircle2, Sparkles } from 'lucide-react';
import {
  formatHkDateTime,
  type AccountDto,
  type JournalEntryDto,
  type LocalLearningMemoryDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import {
  lookupLearningSuggestion,
  type LearningSuggestionMatch,
} from '../lib/learning-memory';
import { displayHkd, usePrivacyMode } from '../lib/privacy';

export function findLearningMatchForPendingEntry(
  memory: LocalLearningMemoryDto | null | undefined,
  entry: JournalEntryDto,
  validAccountIds?: ReadonlySet<string>,
): LearningSuggestionMatch | null {
  if (!memory || entry.txKind === 'adjustment') return null;
  return lookupLearningSuggestion(memory, entry.merchantName, entry.txKind, validAccountIds);
}

interface ReviewPageProps {
  pendingEntries: JournalEntryDto[];
  expenseAccounts: AccountDto[];
  paymentAccounts: AccountDto[];
  loading: boolean;
  onConfirmed: () => void;
  onBackToDashboard?: () => void;
}

export function ReviewPage({
  pendingEntries,
  expenseAccounts,
  paymentAccounts,
  loading,
  onConfirmed,
  onBackToDashboard,
}: ReviewPageProps) {
  const [hideAmounts] = usePrivacyMode();
  const visibleCategories = expenseAccounts.filter((a) => a.name !== '待分類');
  const [selectedCategory, setSelectedCategory] = useState<Record<string, string>>({});
  const [rememberRule, setRememberRule] = useState<Record<string, boolean>>({});
  const [transferMode, setTransferMode] = useState<Record<string, boolean>>({});
  const [destAccount, setDestAccount] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [learningMemory, setLearningMemory] = useState<LocalLearningMemoryDto | null>(null);
  const [learningNotice, setLearningNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const refreshLearningMemory = useCallback(async () => {
    try {
      const mem = await api.getLearningMemory();
      setLearningMemory(mem);
    } catch {
      // 非阻斷性讀取，不影響審核隊列運作
    }
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .getLearningMemory()
      .then((mem) => {
        if (active) setLearningMemory(mem);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [pendingEntries.length]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  function showLearningNotice(message: string) {
    setLearningNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setLearningNotice(null);
      noticeTimerRef.current = null;
    }, 3800);
  }

  const validActiveAccountIds = useMemo(() => {
    const ids = new Set<string>();
    for (const acc of expenseAccounts) {
      if (acc.isActive) ids.add(acc.id);
    }
    for (const acc of paymentAccounts) {
      if (acc.isActive) ids.add(acc.id);
    }
    return ids;
  }, [expenseAccounts, paymentAccounts]);

  const learningMatchByEntryId = useMemo(() => {
    const map = new Map<string, LearningSuggestionMatch>();
    if (!learningMemory) return map;
    for (const entry of pendingEntries) {
      const match = findLearningMatchForPendingEntry(
        learningMemory,
        entry,
        validActiveAccountIds,
      );
      if (match) {
        map.set(entry.id, match);
      }
    }
    return map;
  }, [learningMemory, pendingEntries, validActiveAccountIds]);

  function resolveDefaultCategoryId(entry: JournalEntryDto): string {
    const existingExp = entry.lines.find(
      (l) => l.accountKind === 'expense' && l.accountName !== '待分類',
    );
    if (existingExp && visibleCategories.some((c) => c.id === existingExp.accountId)) {
      return existingExp.accountId;
    }
    const learnedExpId = learningMatchByEntryId.get(entry.id)?.expenseAccountId;
    if (learnedExpId && visibleCategories.some((c) => c.id === learnedExpId)) {
      return learnedExpId;
    }
    return visibleCategories[0]?.id ?? '';
  }

  async function handleConfirmCategory(entry: JournalEntryDto) {
    const expenseAccountId = selectedCategory[entry.id] ?? resolveDefaultCategoryId(entry);
    if (!expenseAccountId) return;

    setBusyId(entry.id);
    setError(null);
    try {
      await api.confirmTransaction(entry.id, {
        action: 'categorize',
        expenseAccountId,
        rememberRule: rememberRule[entry.id] ?? true,
        ruleKeyword: entry.merchantName,
      });
      showLearningNotice(`已確認「${entry.merchantName}」並更新本機持續學習記憶`);
      void refreshLearningMemory();
      onConfirmed();
    } catch (err) {
      setError(err instanceof Error ? err.message : '確認失敗');
    } finally {
      setBusyId(null);
    }
  }

  async function handleConvertTransfer(entry: JournalEntryDto) {
    const paymentLine = entry.lines.find(
      (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
    );
    const candidates = paymentAccounts.filter((a) => a.id !== paymentLine?.accountId);
    const learnedMatch = learningMatchByEntryId.get(entry.id);
    const learnedCounterId =
      learnedMatch?.preferredTxKind === 'transfer' &&
      learnedMatch.counterAccountId &&
      candidates.some((a) => a.id === learnedMatch.counterAccountId)
        ? learnedMatch.counterAccountId
        : undefined;
    const destinationAccountId = destAccount[entry.id] ?? learnedCounterId ?? candidates[0]?.id;
    if (!destinationAccountId) return;

    setBusyId(entry.id);
    setError(null);
    try {
      await api.confirmTransaction(entry.id, {
        action: 'transfer',
        destinationAccountId,
      });
      showLearningNotice(`已將「${entry.merchantName}」轉為內部轉帳並更新學習記憶`);
      void refreshLearningMemory();
      onConfirmed();
    } catch (err) {
      setError(err instanceof Error ? err.message : '轉換內部轉帳失敗');
    } finally {
      setBusyId(null);
    }
  }

  if (loading && pendingEntries.length === 0) {
    return <div className="h-40 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-bold text-[#1D1D1F] dark:text-white">待確認交易審核</h2>
          <p className="text-xs text-[#6E6E73] dark:text-[#98989D]">
            未知商戶會先停在此處，確認後即鎖定並可記住規則
          </p>
        </div>
        {onBackToDashboard && (
          <button
            type="button"
            onClick={onBackToDashboard}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#767680]/12 px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] transition active:opacity-70 dark:bg-[#767680]/28 dark:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回總覽
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </div>
      )}

      {learningNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-2xl bg-[#007AFF]/10 px-3.5 py-2.5 text-xs font-medium text-[#007AFF] dark:bg-[#0A84FF]/16 dark:text-[#0A84FF]"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <span>{learningNotice}</span>
        </div>
      )}

      {pendingEntries.length === 0 ? (
        <div className="ios-card lf-card-rise flex flex-col items-center justify-center border border-dashed border-black/[0.12] px-6 py-12 text-center dark:border-white/[0.14]">
          <CheckCircle2 className="h-10 w-10 text-[#34C759] dark:text-[#30D158]" />
          <p className="mt-3 text-sm font-semibold text-[#1D1D1F] dark:text-white">
            全部交易已審核完畢！
          </p>
          <p className="mt-1 text-xs text-[#6E6E73] dark:text-[#98989D]">
            已命中商戶字典的 Apple Pay 消費會直接自動歸類，無需手動處理。
          </p>
        </div>
      ) : (
        <div className="lf-card-rise space-y-3.5">
          {pendingEntries.map((entry) => {
            const paymentLine = entry.lines.find(
              (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
            );
            const learningMatch = learningMatchByEntryId.get(entry.id) ?? null;
            const isTransfer = Boolean(transferMode[entry.id]);
            const chosenCat = selectedCategory[entry.id] ?? resolveDefaultCategoryId(entry);
            const shouldRemember = rememberRule[entry.id] ?? true;
            const transferCandidates = paymentAccounts.filter(
              (a) => a.id !== paymentLine?.accountId,
            );
            const learnedCounterId =
              learningMatch?.preferredTxKind === 'transfer' &&
              learningMatch.counterAccountId &&
              transferCandidates.some((a) => a.id === learningMatch.counterAccountId)
                ? learningMatch.counterAccountId
                : undefined;
            const chosenDest =
              destAccount[entry.id] ?? learnedCounterId ?? transferCandidates[0]?.id ?? '';
            const isBusy = busyId === entry.id;

            return (
              <article key={entry.id} className="ios-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-base font-bold text-[#1D1D1F] dark:text-white">
                        {entry.merchantName}
                      </h3>
                      {entry.isRecurring && (
                        <span className="rounded-md bg-[#5856D6]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          固定帳單到期
                        </span>
                      )}
                      {learningMatch && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                            learningMatch.preferredTxKind === 'transfer'
                              ? 'bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                              : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
                          }`}
                        >
                          <Sparkles className="h-2.5 w-2.5" />
                          已匹配學習記憶
                          {learningMatch.preferredTxKind === 'transfer'
                            ? ' · 建議轉帳'
                            : learningMatch.expenseAccountName
                              ? ` · ${learningMatch.expenseAccountName}`
                              : learningMatch.canonicalMerchantName
                                ? ` · ${learningMatch.canonicalMerchantName}`
                                : ''}
                          （{learningMatch.confidenceScore}%）
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
                      {paymentLine?.accountName ?? '付款帳戶'} · {formatHkDateTime(entry.occurredAt)}
                    </p>
                  </div>
                  <p className="text-lg font-extrabold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(entry.amountCents, hideAmounts)}
                  </p>
                </div>

                {/* 切換分類確認 vs 內部轉帳 */}
                <div className="ios-segmented mt-3 grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => setTransferMode((m) => ({ ...m, [entry.id]: false }))}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                      !isTransfer
                        ? 'ios-segmented-item-active text-[#007AFF] dark:text-[#0A84FF]'
                        : 'text-[#6E6E73] dark:text-[#98989D]'
                    }`}
                  >
                    <Sparkles className="mr-1 inline h-3.5 w-3.5" />
                    指定消費分類
                  </button>
                  <button
                    type="button"
                    onClick={() => setTransferMode((m) => ({ ...m, [entry.id]: true }))}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                      isTransfer
                        ? 'ios-segmented-item-active text-[#5856D6] dark:text-[#A5A4FF]'
                        : 'text-[#6E6E73] dark:text-[#98989D]'
                    }`}
                  >
                    <ArrowLeftRight className="mr-1 inline h-3.5 w-3.5" />
                    轉為內部轉帳
                  </button>
                </div>

                {!isTransfer ? (
                  <div className="mt-3 space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      {visibleCategories.map((cat) => {
                        const active = chosenCat === cat.id;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() =>
                              setSelectedCategory((prev) => ({ ...prev, [entry.id]: cat.id }))
                            }
                            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                              active
                                ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                                : 'bg-[#767680]/12 text-[#1D1D1F] hover:bg-[#767680]/20 dark:bg-[#2C2C2E] dark:text-white'
                            }`}
                          >
                            {cat.name}
                          </button>
                        );
                      })}
                    </div>

                    <label className="flex items-center gap-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
                      <input
                        type="checkbox"
                        checked={shouldRemember}
                        onChange={(e) =>
                          setRememberRule((prev) => ({ ...prev, [entry.id]: e.target.checked }))
                        }
                        className="h-4 w-4 rounded accent-[#007AFF]"
                      />
                      記住商戶規則「{entry.merchantName}」（下次自動分類）
                    </label>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleConfirmCategory(entry)}
                      className="w-full rounded-[14px] bg-[#007AFF] py-2.5 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
                    >
                      {isBusy ? '處理中...' : '確認歸類並鎖定'}
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="mb-1 block text-xs text-[#6E6E73] dark:text-[#98989D]">
                        選擇轉入帳戶（例如：還信用卡或增值八達通）
                      </label>
                      <select
                        value={chosenDest}
                        onChange={(e) =>
                          setDestAccount((prev) => ({ ...prev, [entry.id]: e.target.value }))
                        }
                        className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-medium text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                      >
                        {transferCandidates.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} {acc.kind === 'liability' ? '(還卡數)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="text-[11px] text-[#5856D6] dark:text-[#A5A4FF]">
                      轉為內部轉帳後將不計入信封支出與燃燒率。
                    </p>
                    <button
                      type="button"
                      disabled={isBusy || paymentLine?.accountKind !== 'asset'}
                      onClick={() => handleConvertTransfer(entry)}
                      className="w-full rounded-[14px] bg-[#5856D6] py-2.5 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#5E5CE6]"
                    >
                      {paymentLine?.accountKind !== 'asset'
                        ? '僅資產帳戶付款可轉為內部轉帳'
                        : isBusy
                          ? '轉換中...'
                          : '確認轉為內部轉帳（不計支出）'}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

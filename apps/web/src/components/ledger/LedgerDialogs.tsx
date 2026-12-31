import { Archive, Trash2, X } from 'lucide-react';
import type { AccountDto, JournalEntryDto } from '@ledgerflow/shared';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { AccountModal } from '../AccountModal';
import { ModalSheet } from '../ModalSheet';

export type BatchActionDialog =
  | null
  | { type: 'category' }
  | { type: 'budget' }
  | { type: 'account' }
  | { type: 'delete' };

interface LedgerDialogsProps {
  accountModalOpen: boolean;
  editingAccount: AccountDto | null;
  onCloseAccountModal: () => void;
  onAccountSaved: () => void;
  batchDialog: BatchActionDialog;
  selectedCount: number;
  batchCategoryId: string;
  onChangeBatchCategoryId: (id: string) => void;
  batchExcludeBudget: boolean;
  onChangeBatchExcludeBudget: (exclude: boolean) => void;
  batchAccountId: string;
  onChangeBatchAccountId: (id: string) => void;
  batchAccountCandidates: AccountDto[];
  requiresAssetForAccountChange: boolean;
  expenseAccounts: AccountDto[];
  batchSubmitting: boolean;
  onCloseBatchDialog: () => void;
  onExecuteBatchAction: () => void;
  pendingDeleteEntry: JournalEntryDto | null;
  deletingId: string | null;
  onCloseDeleteDialog: () => void;
  onConfirmDeleteEntry: () => void;
  pendingArchiveAccount: AccountDto | null;
  accountBusyId: string | null;
  onCloseArchiveDialog: () => void;
  onConfirmArchiveAccount: () => void;
  pendingDeleteAccount: { account: AccountDto; usageCount: number } | null;
  deleteAccountMode: 'archive' | 'reassign' | 'purge';
  onChangeDeleteAccountMode: (mode: 'archive' | 'reassign' | 'purge') => void;
  deleteAccountTargetId: string;
  onChangeDeleteAccountTargetId: (id: string) => void;
  deleteAccountReassignCandidates: AccountDto[];
  onCloseDeleteAccountDialog: () => void;
  onConfirmDeleteAccount: () => void;
}

export function LedgerDialogs({
  accountModalOpen,
  editingAccount,
  onCloseAccountModal,
  onAccountSaved,
  batchDialog,
  selectedCount,
  batchCategoryId,
  onChangeBatchCategoryId,
  batchExcludeBudget,
  onChangeBatchExcludeBudget,
  batchAccountId,
  onChangeBatchAccountId,
  batchAccountCandidates,
  requiresAssetForAccountChange,
  expenseAccounts,
  batchSubmitting,
  onCloseBatchDialog,
  onExecuteBatchAction,
  pendingDeleteEntry,
  deletingId,
  onCloseDeleteDialog,
  onConfirmDeleteEntry,
  pendingArchiveAccount,
  accountBusyId,
  onCloseArchiveDialog,
  onConfirmArchiveAccount,
  pendingDeleteAccount,
  deleteAccountMode,
  onChangeDeleteAccountMode,
  deleteAccountTargetId,
  onChangeDeleteAccountTargetId,
  deleteAccountReassignCandidates,
  onCloseDeleteAccountDialog,
  onConfirmDeleteAccount,
}: LedgerDialogsProps) {
  const [hideAmounts] = usePrivacyMode();
  return (
    <>
      <AccountModal
        open={accountModalOpen}
        account={editingAccount}
        onClose={onCloseAccountModal}
        onSuccess={onAccountSaved}
      />

      {/* 批量操作確認視窗 */}
      <ModalSheet
        open={Boolean(batchDialog)}
        onClose={onCloseBatchDialog}
        ariaLabel="批量操作確認"
        panelClassName="p-5 pt-2.5 sm:pt-5 safe-bottom"
      >
        {batchDialog && (
          <>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
                {batchDialog.type === 'category'
                  ? '批量修改支出分類'
                  : batchDialog.type === 'budget'
                    ? '批量修改計入收支設定'
                    : batchDialog.type === 'account'
                      ? '批量更換付款／入帳帳戶'
                      : '確認批量刪除交易'}
              </h3>
              <button
                type="button"
                onClick={onCloseBatchDialog}
                aria-label="關閉"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mb-3 text-xs text-[#6E6E73] dark:text-[#98989D]">
              將套用至已選取的 <strong className="text-[#1D1D1F] dark:text-white">{selectedCount}</strong>{' '}
              筆交易，並即時重算帳戶餘額。
            </p>

            {batchDialog.type === 'category' && (
              <div className="mb-4">
                <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                  目標分類
                </label>
                <select
                  value={batchCategoryId}
                  onChange={(e) => onChangeBatchCategoryId(e.target.value)}
                  className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                >
                  {expenseAccounts.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {batchDialog.type === 'budget' && (
              <div className="mb-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onChangeBatchExcludeBudget(false)}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                    !batchExcludeBudget
                      ? 'border-[#007AFF] bg-[#007AFF]/10 text-[#007AFF] dark:border-[#0A84FF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
                      : 'border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                  }`}
                >
                  計入收支預算
                </button>
                <button
                  type="button"
                  onClick={() => onChangeBatchExcludeBudget(true)}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                    batchExcludeBudget
                      ? 'border-[#007AFF] bg-[#007AFF]/10 text-[#007AFF] dark:border-[#0A84FF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
                      : 'border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                  }`}
                >
                  不計收支（代買/報銷）
                </button>
              </div>
            )}

            {batchDialog.type === 'account' && (
              <div className="mb-4">
                <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                  目標帳戶{requiresAssetForAccountChange ? '（所選含轉帳/收入，僅顯示資產帳戶）' : ''}
                </label>
                <select
                  value={batchAccountId}
                  onChange={(e) => onChangeBatchAccountId(e.target.value)}
                  className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                >
                  {batchAccountCandidates.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                      {acc.kind === 'liability' ? ' (信用卡)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {batchDialog.type === 'delete' && (
              <div className="mb-4 rounded-xl border border-[#FF3B30]/25 bg-[#FF3B30]/10 p-3 text-xs text-[#FF3B30] dark:border-[#FF453A]/30 dark:bg-[#FF453A]/15 dark:text-[#FF453A]">
                刪除後將移至「最近刪除」（30 天內可隨時還原），並自動重算相關帳戶結餘。
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onCloseBatchDialog}
                className="min-h-[44px] rounded-[14px] bg-[#767680]/14 py-2.5 text-[14px] font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#767680]/28 dark:text-white"
              >
                取消
              </button>
              <button
                type="button"
                disabled={batchSubmitting}
                onClick={onExecuteBatchAction}
                className={`min-h-[44px] rounded-[14px] py-2.5 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 ${
                  batchDialog.type === 'delete'
                    ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                    : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                }`}
              >
                {batchSubmitting
                  ? '處理中...'
                  : batchDialog.type === 'delete'
                    ? '確認批量刪除'
                    : '確認套用'}
              </button>
            </div>
          </>
        )}
      </ModalSheet>

      {/* 單筆交易刪除確認視窗 */}
      <ModalSheet
        open={Boolean(pendingDeleteEntry)}
        onClose={() => {
          if (!deletingId) onCloseDeleteDialog();
        }}
        ariaLabel="確認刪除交易"
        panelClassName="p-5 pt-2.5 sm:pt-5 safe-bottom"
      >
        {pendingDeleteEntry && (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#FF3B30] dark:text-[#FF453A]">
                <Trash2 className="h-5 w-5" />
                <h3 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
                  確認刪除交易
                </h3>
              </div>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={onCloseDeleteDialog}
                aria-label="關閉"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mb-4 text-[13px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
              確定刪除「<strong className="text-[#1D1D1F] dark:text-white">{pendingDeleteEntry.merchantName}</strong>」
              （<span className="tabular-nums font-semibold">{displayHkd(pendingDeleteEntry.amountCents, hideAmounts)}</span>）？系統將移至「最近刪除」（保留 30 天，隨時可撤銷或還原）並自動重算帳戶餘額。
            </p>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={onCloseDeleteDialog}
                className="min-h-[44px] rounded-[14px] bg-[#767680]/14 py-2.5 text-[14px] font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#767680]/28 dark:text-white"
              >
                取消
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={onConfirmDeleteEntry}
                className="min-h-[44px] rounded-[14px] bg-[#FF3B30] py-2.5 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#FF453A]"
              >
                {deletingId === pendingDeleteEntry.id ? '回滾中...' : '確認刪除並回滾'}
              </button>
            </div>
          </>
        )}
      </ModalSheet>

      {/* 帳戶封存確認視窗 */}
      <ModalSheet
        open={Boolean(pendingArchiveAccount)}
        onClose={() => {
          if (!accountBusyId) onCloseArchiveDialog();
        }}
        ariaLabel="確認封存帳戶"
        panelClassName="p-5 pt-2.5 sm:pt-5 safe-bottom"
      >
        {pendingArchiveAccount && (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#FF9500] dark:text-[#FF9F0A]">
                <Archive className="h-5 w-5" />
                <h3 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
                  確認封存帳戶
                </h3>
              </div>
              <button
                type="button"
                disabled={Boolean(accountBusyId)}
                onClick={onCloseArchiveDialog}
                aria-label="關閉"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mb-4 text-[13px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
              確定封存帳戶「<strong className="text-[#1D1D1F] dark:text-white">{pendingArchiveAccount.name}</strong>」？封存後會從快速記帳與日常選單隱藏，但會完整保留歷史交易與結餘紀錄，隨時可解除封存。
            </p>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={Boolean(accountBusyId)}
                onClick={onCloseArchiveDialog}
                className="min-h-[44px] rounded-[14px] bg-[#767680]/14 py-2.5 text-[14px] font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#767680]/28 dark:text-white"
              >
                取消
              </button>
              <button
                type="button"
                disabled={Boolean(accountBusyId)}
                onClick={onConfirmArchiveAccount}
                className="min-h-[44px] rounded-[14px] bg-[#FF9500] py-2.5 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#FF9F0A]"
              >
                {accountBusyId === pendingArchiveAccount.id ? '處理中...' : '確認封存'}
              </button>
            </div>
          </>
        )}
      </ModalSheet>

      {/* 帳戶刪除確認視窗 */}
      <ModalSheet
        open={Boolean(pendingDeleteAccount)}
        onClose={() => {
          if (!accountBusyId) onCloseDeleteAccountDialog();
        }}
        ariaLabel="確認刪除帳戶"
        panelClassName="p-5 pt-2.5 sm:pt-5 safe-bottom"
      >
        {pendingDeleteAccount && (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#FF3B30] dark:text-[#FF453A]">
                <Trash2 className="h-5 w-5" />
                <h3 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
                  確認刪除帳戶
                </h3>
              </div>
              <button
                type="button"
                disabled={Boolean(accountBusyId)}
                onClick={onCloseDeleteAccountDialog}
                aria-label="關閉"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pendingDeleteAccount.usageCount === 0 ? (
              <p className="mb-4 text-[13px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                此帳戶目前沒有任何交易紀錄，確定永久刪除「
                <strong className="text-[#1D1D1F] dark:text-white">
                  {pendingDeleteAccount.account.name}
                </strong>
                」？刪除後無法還原。
              </p>
            ) : (
              <div className="mb-4 space-y-2.5">
                <p className="text-[13px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                  帳戶「
                  <strong className="text-[#1D1D1F] dark:text-white">
                    {pendingDeleteAccount.account.name}
                  </strong>
                  」有{' '}
                  <strong className="tabular-nums text-[#1D1D1F] dark:text-white">
                    {pendingDeleteAccount.usageCount}
                  </strong>{' '}
                  筆歷史交易紀錄，請選擇處理方式：
                </p>

                {pendingDeleteAccount.account.isActive && (
                  <button
                    type="button"
                    onClick={() => onChangeDeleteAccountMode('archive')}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      deleteAccountMode === 'archive'
                        ? 'border-[#007AFF] bg-[#007AFF]/10 dark:border-[#0A84FF] dark:bg-[#0A84FF]/18'
                        : 'border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E]'
                    }`}
                  >
                    <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      改為封存（推薦・保留歷史對數）
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                      從日常選單隱藏，但完整保留所有歷史交易與結餘紀錄，隨時可解除封存。
                    </p>
                  </button>
                )}

                {deleteAccountReassignCandidates.length > 0 && (
                  <div
                    className={`rounded-xl border p-3 transition ${
                      deleteAccountMode === 'reassign'
                        ? 'border-[#007AFF] bg-[#007AFF]/10 dark:border-[#0A84FF] dark:bg-[#0A84FF]/18'
                        : 'border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onChangeDeleteAccountMode('reassign')}
                      className="w-full text-left"
                    >
                      <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                        轉移歷史交易到其他帳戶後刪除
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                        把 {pendingDeleteAccount.usageCount} 筆交易無損搬去同類型帳戶，再永久刪除此帳戶。
                      </p>
                    </button>
                    {deleteAccountMode === 'reassign' && (
                      <select
                        value={deleteAccountTargetId}
                        onChange={(e) => onChangeDeleteAccountTargetId(e.target.value)}
                        className="mt-2.5 w-full rounded-lg border border-black/[0.08] bg-white px-2.5 py-2 text-[12px] font-medium text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        {deleteAccountReassignCandidates.map((cand) => (
                          <option key={cand.id} value={cand.id}>
                            {cand.name}
                            {!cand.isActive ? '（已封存）' : ''}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => onChangeDeleteAccountMode('purge')}
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    deleteAccountMode === 'purge'
                      ? 'border-[#FF3B30] bg-[#FF3B30]/10 dark:border-[#FF453A] dark:bg-[#FF453A]/18'
                      : 'border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E]'
                  }`}
                >
                  <p className="text-[13px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                    連同 {pendingDeleteAccount.usageCount} 筆歷史交易一併永久刪除
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#8E8E93]">
                    不可還原，並會自動重算其他受影響帳戶的結餘。
                  </p>
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={Boolean(accountBusyId)}
                onClick={onCloseDeleteAccountDialog}
                className="min-h-[44px] rounded-[14px] bg-[#767680]/14 py-2.5 text-[14px] font-semibold text-[#1D1D1F] transition active:opacity-75 dark:bg-[#767680]/28 dark:text-white"
              >
                取消
              </button>
              <button
                type="button"
                disabled={
                  Boolean(accountBusyId) ||
                  (pendingDeleteAccount.usageCount > 0 &&
                    deleteAccountMode === 'reassign' &&
                    !deleteAccountTargetId)
                }
                onClick={onConfirmDeleteAccount}
                className={`min-h-[44px] rounded-[14px] py-2.5 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 ${
                  pendingDeleteAccount.usageCount > 0 && deleteAccountMode === 'archive'
                    ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                    : 'bg-[#FF3B30] dark:bg-[#FF453A]'
                }`}
              >
                {accountBusyId === pendingDeleteAccount.account.id
                  ? '處理中...'
                  : pendingDeleteAccount.usageCount === 0
                    ? '確認永久刪除'
                    : deleteAccountMode === 'archive'
                      ? '確認封存'
                      : deleteAccountMode === 'reassign'
                        ? '轉移並刪除'
                        : '確認一併刪除'}
              </button>
            </div>
          </>
        )}
      </ModalSheet>
    </>
  );
}

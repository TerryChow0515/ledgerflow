import { useState } from 'react';
import { Activity, CheckCircle2, RefreshCw, Wrench } from 'lucide-react';
import {
  repairVaultHealth,
  runFullVaultHealthCheck,
  trashLegacyPollutedEntries,
  type VaultHealthReport,
} from '../../lib/vault-health';
import { triggerHaptic } from '../../lib/native';

interface VaultHealthCardProps {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onRepaired: () => void;
}

export function VaultHealthCard({ showToast, setError, onRepaired }: VaultHealthCardProps) {
  const [report, setReport] = useState<VaultHealthReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [repairing, setRepairing] = useState(false);

  async function handleRunCheck() {
    if (checking) return;
    setChecking(true);
    setError(null);
    try {
      const next = await runFullVaultHealthCheck();
      setReport(next);
      triggerHaptic('light');
    } catch (err) {
      setError(err instanceof Error ? err.message : '帳本數據體檢失敗');
    } finally {
      setChecking(false);
    }
  }

  async function handleRepair() {
    if (repairing) return;
    setRepairing(true);
    setError(null);
    try {
      const res = await repairVaultHealth();
      setReport(res.report);
      triggerHaptic('success');
      const parts: string[] = ['已重算帳戶餘額與儲蓄池'];
      if (res.cleanedOrphans > 0) parts.push(`清理 ${res.cleanedOrphans} 張孤立收據`);
      if (res.closedInstallments > 0) parts.push(`結清 ${res.closedInstallments} 個已供滿分期`);
      if (res.prunedDedupeKeys > 0) parts.push(`移除 ${res.prunedDedupeKeys} 個孤立去重鍵`);
      showToast(parts.join('、'));
      onRepaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : '修復失敗');
    } finally {
      setRepairing(false);
    }
  }

  async function handleTrashLegacyPolluted() {
    if (!report || report.legacyPollutedEntryIds.length === 0 || repairing) return;
    setRepairing(true);
    setError(null);
    try {
      const res = await trashLegacyPollutedEntries(report.legacyPollutedEntryIds);
      setReport(res.report);
      triggerHaptic('success');
      showToast(`已將 ${res.movedToTrashCount} 筆疑似舊結餘欄污染分錄移至回收桶（30 天可還原）`);
      onRepaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : '清理疑似舊污染分錄失敗');
    } finally {
      setRepairing(false);
    }
  }

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]">
            <Activity className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              帳本數據健康體檢
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              核對複式借貸平衡、餘額一致性與孤立收據
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={checking}
          onClick={() => void handleRunCheck()}
          className="lf-accent-soft inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold transition active:opacity-75 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
          {checking ? '掃描中...' : report ? '重新體檢' : '立即體檢'}
        </button>
      </div>

      {report && (
        <div className="space-y-2.5 border-t border-black/[0.06] pt-3 animate-fade-in dark:border-white/[0.08]">
          <div className="flex items-center justify-between">
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                report.status === 'healthy'
                  ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                  : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {report.status === 'healthy' ? '帳簿試算 100% 平衡健康' : '發現可自動優化項目'}
            </span>
            <span className="text-[10px] tabular-nums text-[#8E8E93]">
              {report.totalEntries} 筆分錄 · {report.totalAccounts} 個科目
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <p className="text-[#8E8E93]">借貸失衡分錄</p>
              <p
                className={`mt-0.5 font-bold tabular-nums ${
                  report.unbalancedEntriesCount === 0
                    ? 'text-[#248A3D] dark:text-[#30D158]'
                    : 'text-[#D70015] dark:text-[#FF453A]'
                }`}
              >
                {report.unbalancedEntriesCount} 筆
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <p className="text-[#8E8E93]">帳戶餘額偏差</p>
              <p
                className={`mt-0.5 font-bold tabular-nums ${
                  report.balanceDriftAccountsCount === 0
                    ? 'text-[#248A3D] dark:text-[#30D158]'
                    : 'text-[#C93400] dark:text-[#FF9F0A]'
                }`}
              >
                {report.balanceDriftAccountsCount} 個
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <p className="text-[#8E8E93]">待分類支出 / 待確認</p>
              <p className="mt-0.5 font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {report.uncategorizedExpensesCount} / {report.pendingReviewCount} 筆
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <p className="text-[#8E8E93]">孤立收據 / 回收桶</p>
              <p className="mt-0.5 font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {report.orphanReceiptsCount} 張 / {report.trashedCount} 筆
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <p className="text-[#8E8E93]">疑似重複扣款</p>
              <p
                className={`mt-0.5 font-bold tabular-nums ${
                  report.duplicateGroupsCount === 0
                    ? 'text-[#248A3D] dark:text-[#30D158]'
                    : 'text-[#C93400] dark:text-[#FF9F0A]'
                }`}
              >
                {report.duplicateGroupsCount} 組
              </p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              <p className="text-[#8E8E93]">已滿分期 / 孤立去重鍵</p>
              <p
                className={`mt-0.5 font-bold tabular-nums ${
                  report.staleInstallmentsCount === 0 && report.staleDedupeKeysCount === 0
                    ? 'text-[#248A3D] dark:text-[#30D158]'
                    : 'text-[#C93400] dark:text-[#FF9F0A]'
                }`}
              >
                {report.staleInstallmentsCount} 個 / {report.staleDedupeKeysCount} 筆
              </p>
            </div>
          </div>

          {report.legacyPollutedEntriesCount > 0 && (
            <div className="space-y-2 rounded-xl border border-[#FF9500]/30 bg-[#FF9500]/10 p-3 dark:border-[#FF9F0A]/30 dark:bg-[#FF9F0A]/14">
              <p className="text-[11px] leading-relaxed text-[#C93400] dark:text-[#FF9F0A]">
                偵測到 <strong>{report.legacyPollutedEntriesCount} 筆</strong> 疑似早期版本（v8.0–v8.8）誤讀結餘欄（Balance）作為交易金額的分錄。可安全移至回收桶並重算報表，30 天內隨時可還原。
              </p>
              <button
                type="button"
                disabled={repairing}
                onClick={() => void handleTrashLegacyPolluted()}
                className="w-full rounded-[10px] bg-[#FF9500] py-1.5 text-[11px] font-bold text-white transition active:scale-[0.98] disabled:opacity-50"
              >
                移至回收桶並重算報表（30 天可還原）
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={repairing}
            onClick={() => void handleRepair()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#767680]/14 py-2 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-white"
          >
            <Wrench className="h-3.5 w-3.5" />
            {repairing ? '重算修復中...' : '一鍵安全修復（餘額／分期／去重鍵／收據）'}
          </button>
        </div>
      )}
    </section>
  );
}

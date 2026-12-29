import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Camera,
  Compass,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Info,
  Lock,
  Mail,
  Pencil,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type QuickTemplateDto,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import { api, type RefreshScope } from '../../lib/api';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { PrivacyAmountInput } from '../PrivacyAmountInput';
import { getDisplayAppVersion } from '../../lib/pwa-update';
import { VaultHealthCard } from './VaultHealthCard';
import {
  getDailyReminderEnabled,
  requestNotificationPermissionIfNeeded,
  setDailyReminderEnabled,
} from '../../lib/notifications';
import { isCountUpEnabled, setCountUpEnabled as setGlobalCountUpEnabled } from '../../lib/useAnimatedCents';
import { triggerHaptic } from '../../lib/native';
import {
  EntityIcon,
  TEMPLATE_ICON_OPTIONS,
  VectorIconPicker,
} from '../EntityIcon';
import { ModalSheet } from '../ModalSheet';
import { ScreenshotAccountSetupPanel } from '../ScreenshotAccountSetupPanel';
import { SinkingFundsSection } from '../SinkingFundsSection';

interface SettingsGeneralTabProps {
  section?: 'budget' | 'backup' | 'all';
  settings: SettingsResponseDto;
  templates: QuickTemplateDto[];
  saving: boolean;
  setSaving: (v: boolean) => void;
  setError: (msg: string | null) => void;
  showToast: (msg: string) => void;
  onUpdated: (scope?: RefreshScope) => void;
  onTemplatesChanged?: () => void;
  onOpenCsvImport?: () => void;
  onOpenPdfImport?: () => void;
  onOpenGmailImport?: () => void;
  onOpenJsonRestore: () => void;
  onOpenOnboarding?: () => void;
}

export function SettingsGeneralTab({
  section = 'all',
  settings,
  templates,
  saving,
  setSaving,
  setError,
  showToast,
  onUpdated,
  onTemplatesChanged,
  onOpenCsvImport,
  onOpenPdfImport,
  onOpenGmailImport,
  onOpenJsonRestore,
  onOpenOnboarding,
}: SettingsGeneralTabProps) {
  const [hideAmounts] = usePrivacyMode();
  const showBudget = section === 'all' || section === 'budget';
  const showBackup = section === 'all' || section === 'backup';
  const [dailyReminder, setDailyReminder] = useState<boolean>(() => getDailyReminderEnabled());
  const [reminderHint, setReminderHint] = useState<string | null>(null);
  const [payday, setPayday] = useState('7');
  const [savingsGoal, setSavingsGoal] = useState('0.00');
  const [reservedFund, setReservedFund] = useState('0.00');
  const [envelopeDrafts, setEnvelopeDrafts] = useState<Record<string, string>>({});

  const [exportScope, setExportScope] = useState<'all' | 'cycle'>('all');
  const [anonymizeExport, setAnonymizeExport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('ledgerflow-anonymize-export-v1') === 'true';
    } catch {
      return false;
    }
  });
  const [countUpEnabled, setCountUpEnabled] = useState<boolean>(() => isCountUpEnabled());
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [cleanupSummary, setCleanupSummary] = useState<string | null>(null);
  const [screenshotSetupOpen, setScreenshotSetupOpen] = useState(false);

  const [tplIcon, setTplIcon] = useState('zap');
  const [tplTitle, setTplTitle] = useState('');
  const [tplAmount, setTplAmount] = useState('');
  const [tplCatId, setTplCatId] = useState('');
  const [tplAccId, setTplAccId] = useState('');
  const [editingTplId, setEditingTplId] = useState<string | null>(null);
  const [editTplIcon, setEditTplIcon] = useState('zap');
  const [editTplTitle, setEditTplTitle] = useState('');
  const [editTplAmount, setEditTplAmount] = useState('');
  const [editTplCatId, setEditTplCatId] = useState('');
  const [editTplAccId, setEditTplAccId] = useState('');

  const sinkingFundsSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPayday(String(settings.budgetSettings.paydayOfMonth));
    setSavingsGoal(centsToDecimalString(settings.budgetSettings.monthlySavingsGoalCents));
    setReservedFund(centsToDecimalString(settings.budgetSettings.reservedFundCents));

    const drafts: Record<string, string> = {};
    for (const env of settings.envelopes) {
      drafts[env.expenseAccountId] = centsToDecimalString(env.allocatedCents);
    }
    setEnvelopeDrafts(drafts);

    const visibleCats = settings.expenseAccounts.filter((a) => a.name !== '待分類');
    if (!tplCatId && visibleCats[0]) setTplCatId(visibleCats[0].id);
    if (!tplAccId && settings.paymentAccounts[0]) setTplAccId(settings.paymentAccounts[0].id);
  }, [settings]);

  const visibleExpenseAccounts = settings.expenseAccounts.filter((a) => a.name !== '待分類');
  const sinkingFunds = settings.sinkingFunds ?? [];
  const hasSinkingFunds = sinkingFunds.length > 0;

  async function handleToggleDailyReminder() {
    setReminderHint(null);
    if (dailyReminder) {
      setDailyReminderEnabled(false);
      setDailyReminder(false);
      showToast('已關閉每日待辦通知提醒');
      return;
    }

    const perm = await requestNotificationPermissionIfNeeded();
    if (perm === 'unsupported') {
      setDailyReminderEnabled(false);
      setDailyReminder(false);
      setReminderHint('此瀏覽器或主畫面模式暫不支援 Web 通知（仍支援圖示未讀角標）。');
      return;
    }
    if (perm === 'denied') {
      setDailyReminderEnabled(false);
      setDailyReminder(false);
      setReminderHint('瀏覽器已封鎖通知權限，請於系統設定中允許通知後再試。');
      return;
    }
    if (perm === 'granted') {
      setDailyReminderEnabled(true);
      setDailyReminder(true);
      showToast('已開啟每日待辦通知提醒');
    } else {
      setReminderHint('尚未授予通知權限。');
    }
  }

  async function handleSaveBudgetAndEnvelopes(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    try {
      const paydayNum = Number(payday);
      if (!Number.isInteger(paydayNum) || paydayNum < 1 || paydayNum > 31) {
        throw new Error('出糧日必須為 1 至 31 之間的整數');
      }
      const monthlySavingsGoalCents = parseHkdStringToCents(savingsGoal);
      const reservedFundCents = hasSinkingFunds
        ? settings.budgetSettings.reservedFundCents
        : parseHkdStringToCents(reservedFund);
      if (monthlySavingsGoalCents < 0 || reservedFundCents < 0) {
        throw new Error('儲蓄目標與預留基金不可為負數');
      }

      const envelopes = settings.envelopes.map((env) => ({
        expenseAccountId: env.expenseAccountId,
        monthKey: settings.monthKey,
        icon: env.icon,
        allocatedCents: parseHkdStringToCents(envelopeDrafts[env.expenseAccountId] ?? '0'),
        isEssential: env.isEssential,
      }));

      setSaving(true);
      await api.updateSettings({
        budgetSettings: {
          paydayOfMonth: paydayNum,
          monthlySavingsGoalCents,
          reservedFundCents,
        },
        envelopes,
      });
      onUpdated('settings');
      showToast('已儲存出糧週期與信封預算設定');
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleCleanupOrphanReceipts() {
    if (cleaningOrphans) return;
    setError(null);
    setCleaningOrphans(true);
    try {
      const res = await api.cleanupOrphanReceipts({ dryRun: false });
      const msg = `已掃描 ${res.scannedCount} 張收據，清理 ${res.deletedCount} 張無關聯過期收據，保留 ${res.skippedRecentCount} 張近期暫存`;
      setCleanupSummary(msg);
      showToast(
        res.deletedCount > 0
          ? `已清理 ${res.deletedCount} 張孤兒收據`
          : '沒有需要清理的過期孤兒收據',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '清理孤兒收據失敗');
    } finally {
      setCleaningOrphans(false);
    }
  }

  return (
    <div className="space-y-5 animate-tab-enter">
      {/* 新手引導 & PWA 每日提醒 */}
      {showBudget && (
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FF9500]/12 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
              <Bell className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                每日待辦提醒通知
              </p>
              <p className="text-[11px] text-[#8E8E93]">
                有待確認交易、AA 未收款或信用卡臨近到期時每日提醒一次
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={dailyReminder}
            aria-label="切換每日待辦提醒通知"
            onClick={() => void handleToggleDailyReminder()}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
              dailyReminder
                ? 'bg-[#34C759] dark:bg-[#30D158]'
                : 'bg-[#767680]/30 dark:bg-[#39393D]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition ${
                dailyReminder ? 'translate-x-5.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        {reminderHint && (
          <p className="rounded-xl bg-[#FF9500]/12 px-3 py-2 text-[11px] font-medium text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
            {reminderHint}
          </p>
        )}

        {onOpenOnboarding && (
          <div className="border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="lf-accent-soft flex w-full items-center justify-center gap-1.5 rounded-[12px] py-2.5 text-[12px] font-semibold transition active:opacity-75"
            >
              <Compass className="h-3.5 w-3.5" />
              重新開啟 1 分鐘新手引導
            </button>
          </div>
        )}
      </section>
      )}

      {/* 出糧日、儲蓄目標、儲蓄罐鎖定與信封預算 */}
      {showBudget && (
      <form onSubmit={handleSaveBudgetAndEnvelopes} className="ios-card space-y-4 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
            出糧週期與 Safe-to-Spend 參數
          </h3>
          <span className="rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
            {settings.cycleLabel}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              每月出糧日
            </label>
            <input
              type="number"
              min={1}
              max={31}
              value={payday}
              onChange={(e) => setPayday(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 text-[14px] font-medium tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              每月儲蓄目標 (HK$)
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={savingsGoal}
              onChange={(e) => setSavingsGoal(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 text-[14px] font-medium tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>
        </div>

        {hasSinkingFunds ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#F2F2F7] px-3.5 py-2.5 dark:bg-[#2C2C2E]">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                <Lock className="h-3 w-3 text-[#007AFF] dark:text-[#0A84FF]" />
                <span>儲蓄罐鎖定總額（唯讀同步）</span>
              </div>
              <p className="mt-0.5 text-[15px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(settings.budgetSettings.reservedFundCents, hideAmounts)}
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                sinkingFundsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="shrink-0 rounded-full bg-[#007AFF]/12 px-3 py-1.5 text-[11px] font-semibold text-[#007AFF] active:opacity-75 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
            >
              管理儲蓄罐
            </button>
          </div>
        ) : (
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              預留基金 (HK$)
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={reservedFund}
              onChange={(e) => setReservedFund(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 text-[14px] font-medium tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>
        )}

        <div className="border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <h4 className="mb-2.5 text-[12px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
            本週期信封預算快速調整（{settings.cycleLabel}）
          </h4>
          <div className="space-y-2">
            {settings.envelopes
              .filter((e) => e.expenseAccountName !== '待分類')
              .map((env) => (
                <div key={env.id} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2 text-[13px] font-medium text-[#1D1D1F] dark:text-white">
                    <EntityIcon icon={env.icon} size={15} className="lf-accent-text" />
                    <span>{env.expenseAccountName}</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12px] text-[#8E8E93]">HK$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={envelopeDrafts[env.expenseAccountId] ?? '0.00'}
                      onChange={(e) =>
                        setEnvelopeDrafts((prev) => ({
                          ...prev,
                          [env.expenseAccountId]: e.target.value,
                        }))
                      }
                      className="w-28 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-2.5 py-1.5 text-right text-[13px] font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                    />
                  </div>
                </div>
              ))}
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="w-full rounded-[14px] bg-[#007AFF] py-3 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
        >
          {saving ? '儲存中...' : '儲存週期與預算設定'}
        </button>
      </form>
      )}

      {/* 大額目標儲蓄罐管理 */}
      {showBudget && (
      <div ref={sinkingFundsSectionRef}>
        <SinkingFundsSection
          funds={sinkingFunds}
          reservedFundCents={settings.budgetSettings.reservedFundCents}
          showInactive={true}
          onChanged={() => onUpdated('settings')}
        />
      </div>
      )}

      {/* 資料備份、JSON 還原、CSV 匯入與收據清理 */}
      {showBackup && (
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Download className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              資料備份、還原與維護
            </h3>
          </div>
          <div className="ios-segmented inline-flex text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setExportScope('all')}
              className={`px-2 py-0.5 transition ${
                exportScope === 'all' ? 'ios-segmented-item-active' : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => setExportScope('cycle')}
              className={`px-2 py-0.5 transition ${
                exportScope === 'cycle' ? 'ios-segmented-item-active' : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              本週期
            </button>
          </div>
        </div>

        <div className="space-y-2 rounded-xl bg-[#F2F2F7]/90 p-3 text-[11px] dark:bg-[#2C2C2E]">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-[#1D1D1F] dark:text-white">
                去識別化匯出（遮蔽商戶名稱與備註）
              </p>
              <p className="text-[10.5px] text-[#8E8E93]">
                {anonymizeExport
                  ? '已開啟：匯出檔案將遮蔽所有商戶名與備註，適合分享排查問題'
                  : '未開啟：匯出檔案含完整明文金額與商戶（即使主畫面開啟隱藏金額仍為明文備份）'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={anonymizeExport}
              onClick={() =>
                setAnonymizeExport((v) => {
                  const next = !v;
                  try {
                    window.localStorage.setItem(
                      'ledgerflow-anonymize-export-v1',
                      next ? 'true' : 'false',
                    );
                  } catch {
                    // ignore
                  }
                  return next;
                })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
                anonymizeExport
                  ? 'bg-[#34C759] dark:bg-[#30D158]'
                  : 'bg-[#767680]/30 dark:bg-[#39393D]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition ${
                  anonymizeExport ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-black/[0.06] pt-2 dark:border-white/[0.08]">
            <div>
              <p className="font-semibold text-[#1D1D1F] dark:text-white">
                金額滾動動畫（Count-Up）
              </p>
              <p className="text-[10.5px] text-[#8E8E93]">
                關閉後首頁金額即時切換，舊裝置更省電順暢
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={countUpEnabled}
              onClick={() =>
                setCountUpEnabled((v) => {
                  const next = !v;
                  setGlobalCountUpEnabled(next);
                  return next;
                })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
                countUpEnabled
                  ? 'bg-[#34C759] dark:bg-[#30D158]'
                  : 'bg-[#767680]/30 dark:bg-[#39393D]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition ${
                  countUpEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={exporting !== null}
            onClick={async () => {
              setError(null);
              setExporting('csv');
              try {
                const fn = await api.downloadExport('csv', exportScope, 0, {
                  anonymize: anonymizeExport,
                });
                showToast(`已下載 ${fn}`);
              } catch (err) {
                setError(err instanceof Error ? err.message : '匯出 CSV 失敗');
              } finally {
                setExporting(null);
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 rounded-[12px] bg-[#007AFF]/10 py-2.5 text-[12px] font-semibold text-[#007AFF] transition active:opacity-70 disabled:opacity-50 dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting === 'csv'
              ? '匯出中...'
              : anonymizeExport
                ? '去敏 CSV'
                : '匯出 CSV (Excel)'}
          </button>

          <button
            type="button"
            disabled={exporting !== null}
            onClick={async () => {
              setError(null);
              setExporting('json');
              try {
                const fn = await api.downloadExport('json', exportScope, 0, {
                  anonymize: anonymizeExport,
                });
                showToast(`已下載 ${fn}`);
              } catch (err) {
                setError(err instanceof Error ? err.message : '匯出 JSON 失敗');
              } finally {
                setExporting(null);
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 rounded-[12px] bg-[#767680]/12 py-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-70 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting === 'json'
              ? '備份中...'
              : anonymizeExport
                ? '去敏 JSON'
                : '完整 JSON 備份'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2">
          <button
            type="button"
            onClick={onOpenJsonRestore}
            className="flex w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#FF9500]/12 py-2.5 text-[12px] font-semibold text-[#C93400] transition active:opacity-70 dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]"
          >
            <FileJson className="h-3.5 w-3.5" />
            從完整 JSON 備份一鍵還原
          </button>

          <button
            type="button"
            onClick={() => setScreenshotSetupOpen(true)}
            className="lf-accent-soft flex w-full items-center justify-center gap-1.5 rounded-[12px] py-2.5 text-[12px] font-semibold transition active:opacity-70"
          >
            <Camera className="h-3.5 w-3.5" />
            截圖一鍵開戶／對齊餘額（支援貼上文字）
          </button>

          {onOpenPdfImport && (
            <button
              type="button"
              onClick={onOpenPdfImport}
              className="lf-accent-soft flex w-full items-center justify-center gap-1.5 rounded-[12px] py-2.5 text-[12px] font-semibold transition active:opacity-70"
            >
              <FileText className="h-3.5 w-3.5" />
              讀取整份 PDF 銀行／信用卡月結單（本機免費）
            </button>
          )}

          {onOpenGmailImport && (
            <button
              type="button"
              onClick={onOpenGmailImport}
              className="flex w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#5856D6]/12 py-2.5 text-[12px] font-semibold text-[#5856D6] transition active:opacity-70 dark:bg-[#5E5CE6]/20 dark:text-[#A5A4FF]"
            >
              <Mail className="h-3.5 w-3.5" />
              掃描 Gmail 銀行／AlipayHK 交易通知電郵
            </button>
          )}

          {onOpenCsvImport && (
            <button
              type="button"
              onClick={onOpenCsvImport}
              className="flex w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#34C759]/12 py-2.5 text-[12px] font-semibold text-[#248A3D] transition active:opacity-70 dark:bg-[#30D158]/20 dark:text-[#30D158]"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              批次匯入銀行 / 電子錢包 CSV 帳單
            </button>
          )}

          <button
            type="button"
            disabled={cleaningOrphans}
            onClick={() => void handleCleanupOrphanReceipts()}
            className="flex w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#767680]/12 py-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-70 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
            {cleaningOrphans ? '清理掃描中...' : '立即清理孤兒收據'}
          </button>
        </div>

        {cleanupSummary && (
          <p className="rounded-xl bg-[#F2F2F7] px-3 py-2 text-[11px] text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">
            {cleanupSummary}
          </p>
        )}
      </section>
      )}

      {/* 常用快捷範本管理（1 秒入帳） */}
      {showBudget && (
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-[#FF9500] dark:text-[#FF9F0A]" />
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              常用快捷範本（{templates.length}）
            </h3>
          </div>
          {(() => {
            const seen = new Set<string>();
            const dupIds: string[] = [];
            for (const t of templates) {
              const k = `${t.txKind}::${t.title.trim().toLowerCase()}`;
              if (seen.has(k)) dupIds.push(t.id);
              else seen.add(k);
            }
            if (dupIds.length === 0) {
              return <span className="text-[11px] text-[#8E8E93]">顯示於 + 記帳頂部</span>;
            }
            return (
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setError(null);
                  setSaving(true);
                  try {
                    for (const id of dupIds) {
                      await api.deleteTemplate(id);
                    }
                    onTemplatesChanged?.();
                    showToast(`已清理 ${dupIds.length} 個重複範本`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : '清理重複範本失敗');
                  } finally {
                    setSaving(false);
                  }
                }}
                className="rounded-full bg-[#FF9500]/14 px-2.5 py-1 text-[11px] font-semibold text-[#C93400] transition active:opacity-75 dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]"
              >
                清理重複範本 ({dupIds.length})
              </button>
            );
          })()}
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!tplTitle.trim()) return;
            setError(null);
            try {
              const amountCents = tplAmount.trim() ? parseHkdStringToCents(tplAmount) : null;
              if (amountCents !== null && amountCents <= 0) {
                throw new Error('預設金額須大於 HK$0.00（或留空）');
              }
              setSaving(true);
              await api.createTemplate({
                title: tplTitle.trim(),
                icon: tplIcon.trim() || 'zap',
                txKind: 'expense',
                merchantName: tplTitle.trim(),
                amountCents,
                accountId: tplAccId || null,
                expenseAccountId: tplCatId || null,
              });
              setTplTitle('');
              setTplAmount('');
              onTemplatesChanged?.();
              showToast('已新增常用範本');
            } catch (err) {
              setError(err instanceof Error ? err.message : '新增範本失敗');
            } finally {
              setSaving(false);
            }
          }}
          className="space-y-2 rounded-2xl bg-[#F2F2F7] p-2.5 dark:bg-[#2C2C2E]"
        >
          <div className="flex gap-1.5">
            <span className="lf-icon-squircle flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
              <EntityIcon icon={tplIcon} size={16} />
            </span>
            <input
              type="text"
              value={tplTitle}
              onChange={(e) => setTplTitle(e.target.value)}
              placeholder="範本名稱 (例：買咖啡)"
              className="min-w-0 flex-1 rounded-xl bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
            />
            <input
              type="text"
              inputMode="decimal"
              value={tplAmount}
              onChange={(e) => setTplAmount(e.target.value)}
              placeholder="金額(選填)"
              className="w-20 rounded-xl bg-white px-2 py-1.5 text-right text-xs tabular-nums text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
            />
          </div>
          <VectorIconPicker
            value={tplIcon}
            options={TEMPLATE_ICON_OPTIONS}
            onChange={(next) => setTplIcon(next)}
            columns={4}
            compact
          />
          <div className="flex gap-1.5">
            <select
              value={tplCatId}
              onChange={(e) => setTplCatId(e.target.value)}
              className="min-w-0 flex-1 rounded-xl bg-white px-2 py-1.5 text-xs text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
            >
              {visibleExpenseAccounts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={tplAccId}
              onChange={(e) => setTplAccId(e.target.value)}
              className="min-w-0 flex-1 rounded-xl bg-white px-2 py-1.5 text-xs text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
            >
              {settings.paymentAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#007AFF] px-3 py-1.5 text-xs font-semibold text-white active:opacity-80 dark:bg-[#0A84FF]"
            >
              新增
            </button>
          </div>
        </form>

        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {templates.map((tpl) => (
            <div key={tpl.id} className="py-2 first:pt-0 last:pb-0">
              {editingTplId === tpl.id ? (
                <div className="space-y-2 rounded-2xl bg-[#F2F2F7] p-2.5 dark:bg-[#2C2C2E]">
                  <div className="flex items-center gap-1.5">
                    <span className="lf-icon-squircle flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
                      <EntityIcon icon={editTplIcon} size={15} />
                    </span>
                    <input
                      type="text"
                      value={editTplTitle}
                      onChange={(e) => setEditTplTitle(e.target.value)}
                      placeholder="範本名稱"
                      className="min-w-0 flex-1 rounded-xl bg-white px-2.5 py-1.5 text-xs font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      value={editTplAmount}
                      onChange={(e) => setEditTplAmount(e.target.value)}
                      placeholder="金額(選填)"
                      className="w-20 rounded-xl bg-white px-2 py-1.5 text-right text-xs tabular-nums text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <VectorIconPicker
                    value={editTplIcon}
                    options={TEMPLATE_ICON_OPTIONS}
                    onChange={(next) => setEditTplIcon(next)}
                    columns={4}
                    compact
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {tpl.txKind !== 'transfer' && (
                      <select
                        value={editTplCatId}
                        onChange={(e) => setEditTplCatId(e.target.value)}
                        className="min-w-0 flex-1 rounded-xl bg-white px-2 py-1.5 text-xs text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                      >
                        <option value="">不指定分類</option>
                        {visibleExpenseAccounts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <select
                      value={editTplAccId}
                      onChange={(e) => setEditTplAccId(e.target.value)}
                      className="min-w-0 flex-1 rounded-xl bg-white px-2 py-1.5 text-xs text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                    >
                      <option value="">不指定帳戶</option>
                      {settings.paymentAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingTplId(null)}
                      className="rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving || !editTplTitle.trim()}
                      onClick={async () => {
                        setError(null);
                        try {
                          const amountCents = editTplAmount.trim()
                            ? parseHkdStringToCents(editTplAmount)
                            : null;
                          if (amountCents !== null && amountCents <= 0) {
                            throw new Error('預設金額須大於 HK$0.00（或留空）');
                          }
                          setSaving(true);
                          await api.updateTemplate(tpl.id, {
                            title: editTplTitle.trim(),
                            icon: editTplIcon.trim() || 'zap',
                            merchantName: editTplTitle.trim(),
                            amountCents,
                            accountId: editTplAccId || null,
                            expenseAccountId:
                              tpl.txKind === 'transfer' ? null : editTplCatId || null,
                          });
                          setEditingTplId(null);
                          onTemplatesChanged?.();
                          showToast(`已更新範本「${editTplTitle.trim()}」`);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : '更新範本失敗');
                        } finally {
                          setSaving(false);
                        }
                      }}
                      className="lf-accent-bg rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    >
                      儲存
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      <EntityIcon icon={tpl.icon} size={14} className="lf-accent-text" />
                      <span className="truncate">{tpl.title}</span>
                      {tpl.amountCents ? (
                        <span className="ml-1 text-[12px] font-medium tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                          {displayHkd(tpl.amountCents, hideAmounts)}
                        </span>
                      ) : null}
                    </p>
                    <p className="truncate text-[11px] text-[#8E8E93]">
                      {tpl.expenseAccountName ?? tpl.counterAccountName ?? tpl.txKind}
                      {tpl.accountName ? ` · ${tpl.accountName}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTplId(tpl.id);
                        setEditTplIcon(tpl.icon || 'zap');
                        setEditTplTitle(tpl.title);
                        setEditTplAmount(
                          tpl.amountCents ? centsToDecimalString(tpl.amountCents) : '',
                        );
                        setEditTplCatId(tpl.expenseAccountId ?? '');
                        setEditTplAccId(tpl.accountId ?? '');
                      }}
                      aria-label={`編輯範本 ${tpl.title}`}
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#6E6E73] hover:bg-black/[0.05] dark:text-[#AEAEB2] dark:hover:bg-white/[0.08]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.deleteTemplate(tpl.id);
                          onTemplatesChanged?.();
                          showToast(`已刪除範本「${tpl.title}」`);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : '刪除範本失敗');
                        }
                      }}
                      aria-label={`刪除範本 ${tpl.title}`}
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-[#8E8E93] hover:bg-[#FF3B30]/10 hover:text-[#FF3B30]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      )}

      {/* v4.0: 帳本數據健康體檢 */}
      {showBackup && (
        <VaultHealthCard
          showToast={showToast}
          setError={setError}
          onRepaired={() => onUpdated('all')}
        />
      )}

      {/* 架構與私隱說明 */}
      {showBackup && (
      <section className="ios-card space-y-2.5 p-4">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 text-[#5856D6] dark:text-[#5E5CE6]" />
          <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
            私隱與零伺服器架構說明
          </h3>
        </div>
        <div className="space-y-2 text-[12px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
          <p>
            智帳通 v{getDisplayAppVersion()} 採用純本機優先（Local-First）PWA 架構，無須任何第三方資料庫或後端伺服器：
          </p>
          <ul className="list-disc space-y-1 pl-4">
            <li>
              <strong className="text-[#1D1D1F] dark:text-white">100% 離線秒開與私人雲端同步：</strong>
              所有複式帳本與收據即時儲存於你的裝置 IndexedDB，登入 Google 後透過 HTTPS 自動同步至你個人 Google Drive 隱藏空間（<code className="font-mono">appDataFolder</code>）。
            </li>
            <li>
              <strong className="text-[#1D1D1F] dark:text-white">個人 AI 金鑰（BYOK）：</strong>
              手動記帳、本機 PDF 月結單與粵語語音解析永久免費；若填寫個人 Gemini 或 OpenRouter API Key，請求將由你的瀏覽器直接經 HTTPS 連線至 AI 服務商，絕不經第三方伺服器轉發。
            </li>
          </ul>
        </div>
      </section>
      )}
      <ModalSheet
        open={screenshotSetupOpen}
        onClose={() => setScreenshotSetupOpen(false)}
        ariaLabel="截圖一鍵開戶／對齊餘額"
        panelClassName="max-h-[90dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Camera className="h-4.5 w-4.5 lf-accent-text" />
            <h3 className="text-[16px] font-bold text-[#1D1D1F] dark:text-white">
              截圖一鍵開戶／對齊餘額
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setScreenshotSetupOpen(false)}
            aria-label="關閉"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <ScreenshotAccountSetupPanel
          accounts={settings.paymentAccounts}
          onApplied={(res) => {
            setScreenshotSetupOpen(false);
            triggerHaptic('success');
            const msgParts: string[] = [];
            if (res.createdCount > 0) msgParts.push(`開立 ${res.createdCount} 個`);
            if (res.updatedCount > 0) msgParts.push(`更新 ${res.updatedCount} 個`);
            onUpdated('all');
            showToast(`截圖開戶完成：${msgParts.join('、') || '已更新'}帳戶（已鎖定現時基準）`);
          }}
        />
      </ModalSheet>
    </div>
  );
}

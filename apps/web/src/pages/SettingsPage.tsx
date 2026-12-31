import { useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Calculator,
  CalendarClock,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CreditCard,
  Download,
  FolderKanban,
  HeartHandshake,
  Palette,
  Repeat,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type { QuickTemplateDto, SettingsResponseDto } from '@ledgerflow/shared';
import type { RefreshScope } from '../lib/api';
import { EntityIcon } from '../components/EntityIcon';
import type { AppLockConfig } from '../lib/app-lock';
import {
  localListActiveWarranties,
  localListTrashedEntries,
} from '../lib/local-engine/vault-core';
import { getActiveLedgerMeta, listLedgers } from '../lib/local-engine/vault-store';
import { displayHkd } from '../lib/privacy';
import { checkForPwaUpdateNow, getDisplayAppVersion } from '../lib/pwa-update';
import {
  ACCENT_THEMES,
  applyAccentTheme,
  applyThemeMode,
  getSavedAccentTheme,
  getSavedThemeMode,
  isDarkModeActive,
  type AccentTheme,
  type ThemeMode,
} from '../lib/theme';
import {
  ALL_MODULES_ENABLED,
  FEATURE_MODULE_LIST,
  MINIMAL_MODULES_PRESET,
  useFeatureModules,
} from '../lib/feature-modules';
import { useUiMode } from '../lib/ui-mode';
import { useToast } from '../lib/useToast';
import { JsonRestoreModal } from '../components/settings/JsonRestoreModal';
import { SettingsCardRewardsPanel } from '../components/settings/SettingsCardRewardsPanel';
import { SettingsCategoriesTab } from '../components/settings/SettingsCategoriesTab';
import { SettingsCloudSyncSection } from '../components/settings/SettingsCloudSyncSection';
import { SettingsGeneralTab } from '../components/settings/SettingsGeneralTab';
import { SettingsHkTaxPanel } from '../components/settings/SettingsHkTaxPanel';
import { SettingsInstallmentsPanel } from '../components/settings/SettingsInstallmentsPanel';
import {
  SettingsLedgersPanel,
  SettingsTrashPanel,
  SettingsWarrantyPanel,
} from '../components/settings/SettingsLedgersAndTrashPanel';
import { SettingsMerchantRulesTab } from '../components/settings/SettingsMerchantRulesTab';
import { SettingsOcrLearningPanel } from '../components/settings/SettingsOcrLearningPanel';
import { SettingsRecurringTab } from '../components/settings/SettingsRecurringTab';
import { isOcrAdminModeUnlocked, setOcrAdminModeUnlocked } from '../lib/ocr-template-learning';
import { SettingsSharedSettlementPanel } from '../components/settings/SettingsSharedSettlementPanel';
import { SettingsShortcutWizardPanel } from '../components/settings/SettingsShortcutWizardPanel';

export type SettingsSubView =
  | 'hub'
  | 'ledgers'
  | 'categories'
  | 'budget'
  | 'backup'
  | 'card_rewards'
  | 'installments'
  | 'hk_tax'
  | 'settlement'
  | 'recurring'
  | 'rules'
  | 'shortcut'
  | 'trash'
  | 'warranty';

interface SettingsPageProps {
  settings: SettingsResponseDto | null;
  templates?: QuickTemplateDto[];
  loading: boolean;
  hideAmounts?: boolean;
  initialSubView?: SettingsSubView;
  onSubViewConsumed?: () => void;
  onUpdated: (scope?: RefreshScope) => void;
  onTemplatesChanged?: () => void;
  onOpenCsvImport?: () => void;
  onOpenPdfImport?: () => void;
  onOpenGmailImport?: () => void;
  onOpenSmsImport?: () => void;
  onRestored?: () => void;
  onOpenOnboarding?: () => void;
  onOpenVoiceEntry?: () => void;
  onAppLockChanged?: (cfg: AppLockConfig | null) => void;
  onLockNow?: () => void;
  onCloudPulled?: () => void;
  onLedgerSwitched?: () => void;
}

const SUBVIEW_TITLES: Record<Exclude<SettingsSubView, 'hub'>, string> = {
  ledgers: '帳本管理',
  categories: '支出分類與排序',
  budget: '出糧週期與預算',
  backup: '匯入、匯出與資料備份',
  card_rewards: '香港信用卡回贈管家',
  installments: '信用卡免息分期管家',
  hk_tax: '香港薪俸稅與扣稅估算',
  settlement: '情侶／家庭月結對數單',
  recurring: '固定開支與訂閱',
  rules: '自動規則與收據讀單',
  shortcut: 'Apple Pay 捷徑自動記帳',
  trash: '最近刪除（30 天還原）',
  warranty: '保養期追蹤',
};

export function SettingsPage({
  settings,
  templates = [],
  loading,
  hideAmounts = false,
  initialSubView,
  onSubViewConsumed,
  onUpdated,
  onTemplatesChanged,
  onOpenCsvImport,
  onOpenPdfImport,
  onOpenGmailImport,
  onOpenSmsImport,
  onRestored,
  onOpenOnboarding,
  onAppLockChanged,
  onLockNow,
  onCloudPulled,
  onLedgerSwitched,
}: SettingsPageProps) {
  const [subView, setSubView] = useState<SettingsSubView>(initialSubView ?? 'hub');
  const [jsonRestoreOpen, setJsonRestoreOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { toast, showToast } = useToast(2600);
  const [error, setError] = useState<string | null>(null);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getSavedThemeMode());
  const [accentTheme, setAccentTheme] = useState<AccentTheme>(() => getSavedAccentTheme());
  const [uiMode, setUiMode] = useUiMode();
  const [featureModules, setFeatureModules] = useFeatureModules();
  const [showModulesDrawer, setShowModulesDrawer] = useState(false);
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [trashCount, setTrashCount] = useState(0);
  const [warrantyCount, setWarrantyCount] = useState(0);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [rulesSubTab, setRulesSubTab] = useState<'merchant' | 'ocr'>('merchant');
  const [versionTapCount, setVersionTapCount] = useState(0);

  const ledgers = listLedgers();
  const activeLedger = getActiveLedgerMeta();

  useEffect(() => {
    if (initialSubView && initialSubView !== 'hub') {
      setSubView(initialSubView);
      onSubViewConsumed?.();
    }
  }, [initialSubView, onSubViewConsumed]);

  useEffect(() => {
    let active = true;
    void Promise.all([localListTrashedEntries(), localListActiveWarranties()]).then(
      ([trashed, warranties]) => {
        if (!active) return;
        setTrashCount(trashed.length);
        setWarrantyCount(warranties.length);
      },
    );
    return () => {
      active = false;
    };
  }, [subView, settings]);

  const orderedCategories = useMemo(() => {
    const raw = settings?.allExpenseAccounts ?? settings?.expenseAccounts ?? [];
    return raw
      .filter((a) => a.name !== '待分類')
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }, [settings?.allExpenseAccounts, settings?.expenseAccounts]);

  const totalBudgetCents = useMemo(
    () => (settings?.envelopes ?? []).reduce((sum, e) => sum + e.allocatedCents, 0),
    [settings?.envelopes],
  );

  function handleSelectAccent(accent: AccentTheme) {
    setAccentTheme(accent);
    applyAccentTheme(accent);
    const label = ACCENT_THEMES.find((t) => t.id === accent)?.label ?? accent;
    showToast(`已切換至「${label}」主題配色`);
  }

  function handleSelectMode(mode: ThemeMode) {
    setThemeMode(mode);
    applyThemeMode(mode);
  }

  if (loading && !settings) {
    return <div className="h-64 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />;
  }

  if (!settings) return null;

  const bentoTiles: Array<{
    key: string;
    title: string;
    subtitle: string;
    icon: typeof BookMarked;
    iconBg: string;
    onClick: () => void;
  }> = [
    {
      key: 'ledgers',
      title: '帳本',
      subtitle: `${ledgers.length} 本獨立帳本`,
      icon: BookMarked,
      iconBg: 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]',
      onClick: () => setSubView('ledgers'),
    },
    {
      key: 'categories',
      title: '分類',
      subtitle: `${orderedCategories.length} 個支出分類`,
      icon: FolderKanban,
      iconBg: 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]',
      onClick: () => setSubView('categories'),
    },
    {
      key: 'budget',
      title: '預算與週期',
      subtitle: `${settings.budgetSettings.paydayOfMonth}號 · ${displayHkd(totalBudgetCents, hideAmounts)}`,
      icon: CalendarClock,
      iconBg: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]',
      onClick: () => setSubView('budget'),
    },
    {
      key: 'card_rewards',
      title: '信用卡回贈',
      subtitle: '香港神卡推薦與上限',
      icon: CreditCard,
      iconBg: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]',
      onClick: () => setSubView('card_rewards'),
    },
    {
      key: 'installments',
      title: '信用卡分期',
      subtitle: '免息分期進度與扣帳',
      icon: CalendarRange,
      iconBg: 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]',
      onClick: () => setSubView('installments'),
    },
    {
      key: 'hk_tax',
      title: '薪俸稅估算',
      subtitle: '扣稅三寶 · 稅季預留',
      icon: Calculator,
      iconBg: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]',
      onClick: () => setSubView('hk_tax'),
    },
    {
      key: 'settlement',
      title: '情侶／家庭對數',
      subtitle: '分攤結算 · WhatsApp',
      icon: HeartHandshake,
      iconBg: 'bg-[#FF2D55]/14 text-[#FF2D55] dark:bg-[#FF375F]/22 dark:text-[#FF6482]',
      onClick: () => setSubView('settlement'),
    },
    {
      key: 'recurring',
      title: '固定收支',
      subtitle: `${settings.recurringRules.length} 項訂閱帳單`,
      icon: Repeat,
      iconBg: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]',
      onClick: () => setSubView('recurring'),
    },
    {
      key: 'rules',
      title: '自動規則與讀單',
      subtitle: `${settings.merchantRules.length} 條分類 · 收據讀單設定`,
      icon: Sparkles,
      iconBg: 'bg-[#AF52DE]/14 text-[#AF52DE] dark:bg-[#BF5AF2]/22 dark:text-[#DA8FFF]',
      onClick: () => {
        setRulesSubTab('merchant');
        setSubView('rules');
      },
    },
    {
      key: 'shortcut',
      title: '自動記帳',
      subtitle: 'Apple Pay 捷徑',
      icon: Zap,
      iconBg: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]',
      onClick: () => setSubView('shortcut'),
    },
    {
      key: 'backup',
      title: '匯入與備份',
      subtitle: 'PDF 月結單 / CSV / JSON',
      icon: Download,
      iconBg: 'bg-[#5AC8FA]/18 text-[#007AFF] dark:bg-[#64D2FF]/20 dark:text-[#64D2FF]',
      onClick: () => setSubView('backup'),
    },
    {
      key: 'trash',
      title: '最近刪除',
      subtitle: trashCount > 0 ? `${trashCount} 筆可還原` : '30 天防誤刪',
      icon: Trash2,
      iconBg: 'bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
      onClick: () => setSubView('trash'),
    },
    {
      key: 'warranty',
      title: '保養期追蹤',
      subtitle: warrantyCount > 0 ? `${warrantyCount} 件追蹤中` : '到期自動提醒',
      icon: Shield,
      iconBg: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]',
      onClick: () => setSubView('warranty'),
    },
  ];

  return (
    <div className="space-y-4 pb-24">
      {toast && (
        <div className="rounded-2xl bg-[#34C759] px-4 py-2.5 text-xs font-bold text-white shadow-sm animate-fade-in dark:bg-[#30D158]">
          {toast}
        </div>
      )}
      {error && (
        <div className="rounded-2xl bg-[#FF3B30]/12 px-4 py-2.5 text-xs font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </div>
      )}

      {subView !== 'hub' && (
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setSubView('hub');
            }}
            className="lf-accent-text inline-flex items-center gap-0.5 text-[14px] font-semibold active:opacity-65"
          >
            <ChevronLeft className="h-4.5 w-4.5" />
            返回設定
          </button>
          <span className="text-[13px] font-bold text-[#1D1D1F] dark:text-white">
            {SUBVIEW_TITLES[subView]}
          </span>
          <span className="w-16" />
        </div>
      )}

      {subView === 'hub' && (
        <div className="space-y-4 animate-tab-enter">
          {/* Active Ledger Banner Card */}
          <button
            type="button"
            onClick={() => setSubView('ledgers')}
            className="lf-bento-tile lf-card-rise flex w-full items-center justify-between gap-3 p-4 text-left"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl"
                style={{ backgroundColor: `${activeLedger.color}1F`, color: activeLedger.color }}
              >
                <EntityIcon icon={activeLedger.icon} size={22} />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[16px] font-bold text-[#1D1D1F] dark:text-white">
                  {activeLedger.name}
                </p>
                <p className="mt-0.5 truncate text-[12px] text-[#8E8E93]">
                  週期 {settings.cycleLabel} · 本機優先版
                </p>
              </div>
            </div>
            <ChevronRight className="h-4.5 w-4.5 shrink-0 text-[#8E8E93]" />
          </button>

          {/* v4.4: 精簡模式 / 專業模式一鍵切換（預設精簡，減少新手疲勞） */}
          <section className="ios-card lf-card-rise lf-stagger-1 space-y-2.5 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 lf-accent-text" />
                <h3 className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                  功能模組與顯示模式
                </h3>
              </div>
              <span className="text-[11px] tabular-nums text-[#8E8E93]">
                已開 {Object.values(featureModules).filter(Boolean).length} / {FEATURE_MODULE_LIST.length}
              </span>
            </div>
            <div className="ios-segmented grid grid-cols-2">
              {(() => {
                const allModulesEnabled = Object.values(featureModules).every(Boolean);
                const showProActive = uiMode === 'pro' || allModulesEnabled;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setUiMode('simple');
                        setFeatureModules(MINIMAL_MODULES_PRESET);
                        setShowAdvancedTools(false);
                        showToast('已套用「日常極簡」：只保留核心記帳與習慣洞察');
                      }}
                      className={`py-1.5 text-[12px] font-semibold transition ${
                        !showProActive
                          ? 'ios-segmented-item-active'
                          : 'text-[#6E6E73] dark:text-[#98989D]'
                      }`}
                    >
                      日常極簡
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUiMode('pro');
                        setFeatureModules(ALL_MODULES_ENABLED);
                        showToast('已套用「全能理財」：開啟全部 6 大理財模組');
                      }}
                      className={`py-1.5 text-[12px] font-semibold transition ${
                        showProActive
                          ? 'ios-segmented-item-active'
                          : 'text-[#6E6E73] dark:text-[#98989D]'
                      }`}
                    >
                      全能理財（全開）
                    </button>
                  </>
                );
              })()}
            </div>

            <button
              type="button"
              onClick={() => setShowModulesDrawer((v) => !v)}
              aria-expanded={showModulesDrawer}
              className="flex w-full items-center justify-between rounded-xl bg-[#F2F2F7]/80 px-3 py-2 text-left text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-70 dark:bg-[#2C2C2E] dark:text-white"
            >
              <span>按需要自訂開關各模組</span>
              {showModulesDrawer ? (
                <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#8E8E93]" />
              )}
            </button>

            {showModulesDrawer && (
              <div className="divide-y divide-black/[0.06] rounded-2xl bg-[#F2F2F7]/65 px-3 py-1 animate-fade-in dark:divide-white/[0.08] dark:bg-black/35">
                {FEATURE_MODULE_LIST.map((mod) => {
                  const enabled = featureModules[mod.key];
                  return (
                    <div
                      key={mod.key}
                      className="flex items-center justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                          <EntityIcon icon={mod.emoji} size={14} className="lf-accent-text" />
                          <span>{mod.title}</span>
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-[#8E8E93]">
                          {mod.description}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={`${enabled ? '關閉' : '開啟'}${mod.title}`}
                        onClick={() => {
                          setFeatureModules((prev) => ({
                            ...prev,
                            [mod.key]: !prev[mod.key],
                          }));
                        }}
                        className={`relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-full transition-colors ${
                          enabled
                            ? 'bg-[#34C759] dark:bg-[#30D158]'
                            : 'bg-[#767680]/30 dark:bg-[#39393D]'
                        }`}
                      >
                        <span
                          className={`inline-block h-[22px] w-[22px] transform rounded-full bg-white shadow-xs transition-transform ${
                            enabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 核心常用設定 4 格 Bento（永遠顯示） */}
          <div className="lf-card-rise lf-stagger-2 grid grid-cols-2 gap-2.5">
            {bentoTiles
              .filter((t) => ['categories', 'budget', 'backup', 'trash'].includes(t.key))
              .map((tile) => {
                const Icon = tile.icon;
                return (
                  <button
                    key={tile.key}
                    type="button"
                    onClick={tile.onClick}
                    className="lf-bento-tile flex flex-col items-start gap-2 p-3.5 text-left"
                  >
                    <span
                      className={`flex h-9 w-9 items-center justify-center rounded-xl ${tile.iconBg}`}
                    >
                      <Icon className="h-4.5 w-4.5" />
                    </span>
                    <div className="min-w-0 w-full">
                      <p className="truncate text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                        {tile.title}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">{tile.subtitle}</p>
                    </div>
                  </button>
                );
              })}
          </div>

          {/* 進階理財工具箱（精簡模式預設收合，專業模式直接展開） */}
          {(() => {
            const advancedTiles = bentoTiles.filter(
              (t) => !['categories', 'budget', 'backup', 'trash'].includes(t.key),
            );
            const isExpanded = uiMode === 'pro' || showAdvancedTools;
            return (
              <section className="space-y-2.5">
                {uiMode === 'simple' ? (
                  <button
                    type="button"
                    onClick={() => setShowAdvancedTools((v) => !v)}
                    aria-expanded={showAdvancedTools}
                    className="ios-card flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition active:scale-[0.99]"
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                        進階理財工具箱（{advancedTiles.length} 項 · 選用）
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
                        信用卡回贈、分期、薪俸稅、情侶對數、捷徑與保養期
                      </p>
                    </div>
                    {showAdvancedTools ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-[#8E8E93]" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[#8E8E93]" />
                    )}
                  </button>
                ) : (
                  <p className="px-1.5 text-[12px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
                    進階理財工具箱（{advancedTiles.length}）
                  </p>
                )}

                {isExpanded && (
                  <div className="grid grid-cols-2 gap-2.5 animate-fade-in">
                    {advancedTiles.map((tile) => {
                      const Icon = tile.icon;
                      return (
                        <button
                          key={tile.key}
                          type="button"
                          onClick={tile.onClick}
                          className="ios-card flex flex-col items-start gap-2 p-3.5 text-left transition active:scale-[0.97]"
                        >
                          <span
                            className={`flex h-9 w-9 items-center justify-center rounded-xl ${tile.iconBg}`}
                          >
                            <Icon className="h-4.5 w-4.5" />
                          </span>
                          <div className="min-w-0 w-full">
                            <p className="truncate text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                              {tile.title}
                            </p>
                            <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
                              {tile.subtitle}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })()}

          {/* 5 套主題配色 + 深淺模式 */}
          <section className="ios-card space-y-3.5 p-4">
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 lf-accent-text" />
              <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
                主題配色與外觀
              </h3>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {ACCENT_THEMES.map((preset) => {
                const selected = accentTheme === preset.id;
                const darkActive = isDarkModeActive(themeMode);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectAccent(preset.id)}
                    className="flex flex-col items-center gap-1.5 py-1 transition active:scale-95"
                  >
                    <span
                      className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                        selected
                          ? 'ring-2 ring-[#1D1D1F] ring-offset-2 dark:ring-white dark:ring-offset-[#1C1C1E]'
                          : 'opacity-85'
                      }`}
                      style={{ backgroundColor: darkActive ? preset.darkSwatch : preset.swatch }}
                    >
                      {selected && <span className="h-2.5 w-2.5 rounded-full bg-white" />}
                    </span>
                    <span
                      className={`text-[11px] ${
                        selected
                          ? 'font-bold text-[#1D1D1F] dark:text-white'
                          : 'font-medium text-[#8E8E93]'
                      }`}
                    >
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="ios-segmented grid grid-cols-3">
              {(
                [
                  { key: 'system', label: '跟隨系統' },
                  { key: 'light', label: '淺色模式' },
                  { key: 'dark', label: '深色模式' },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => handleSelectMode(item.key)}
                  className={`py-1.5 text-[12px] font-semibold transition ${
                    themeMode === item.key
                      ? 'ios-segmented-item-active'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>

          {/* Google Drive 同步、BYOK AI 與 Face ID 安全鎖 */}
          <SettingsCloudSyncSection
            showToast={showToast}
            setError={setError}
            onAppLockChanged={onAppLockChanged}
            onLockNow={onLockNow}
            onCloudPulled={onCloudPulled}
            onOpenOcrRules={() => {
              setRulesSubTab('ocr');
              setSubView('rules');
            }}
          />

          {/* 版本與公開私隱／條款連結（符合 Google OAuth 驗證規範） */}
          <div className="space-y-1.5 pb-2 text-center text-[11px] text-[#8E8E93]">
            <p className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = versionTapCount + 1;
                  if (next >= 5) {
                    const toggled = !isOcrAdminModeUnlocked();
                    setOcrAdminModeUnlocked(toggled);
                    setVersionTapCount(0);
                    showToast(toggled ? '已開啟站長審批模式' : '已關閉站長審批模式');
                  } else {
                    setVersionTapCount(next);
                  }
                }}
                className="cursor-default select-none"
              >
                智帳通 LedgerFlow v{getDisplayAppVersion()} · 零伺服器本機優先版
              </button>
              <button
                type="button"
                disabled={checkingUpdate}
                onClick={async () => {
                  setCheckingUpdate(true);
                  try {
                    const status = await checkForPwaUpdateNow({ force: true });
                    if (status === 'update_found') {
                      showToast('發現新版本，請點擊上方橫幅更新');
                    } else if (status === 'offline') {
                      showToast('離線模式，連線後自動檢查更新');
                    } else {
                      showToast(`目前已是最新版本 v${getDisplayAppVersion()}`);
                    }
                  } finally {
                    setCheckingUpdate(false);
                  }
                }}
                className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] transition active:scale-[0.97] disabled:opacity-50 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
              >
                {checkingUpdate ? '檢查中…' : '檢查更新'}
              </button>
            </p>
            <p className="flex items-center justify-center gap-3">
              <a
                href={`${import.meta.env.BASE_URL}privacy.html`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                私隱權政策
              </a>
              <span>·</span>
              <a
                href={`${import.meta.env.BASE_URL}terms.html`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                服務條款
              </a>
            </p>
          </div>
        </div>
      )}

      {subView === 'ledgers' && (
        <SettingsLedgersPanel
          showToast={showToast}
          setError={setError}
          onLedgerSwitched={() => {
            onLedgerSwitched?.();
            onUpdated('all');
          }}
        />
      )}

      {(subView === 'budget' || subView === 'backup') && (
        <SettingsGeneralTab
          section={subView}
          settings={settings}
          templates={templates}
          saving={saving}
          setSaving={setSaving}
          setError={setError}
          showToast={showToast}
          onUpdated={onUpdated}
          onTemplatesChanged={onTemplatesChanged}
          onOpenCsvImport={onOpenCsvImport}
          onOpenPdfImport={onOpenPdfImport}
          onOpenSmsImport={onOpenSmsImport}
          onOpenGmailImport={onOpenGmailImport}
          onOpenJsonRestore={() => setJsonRestoreOpen(true)}
          onOpenOnboarding={onOpenOnboarding}
        />
      )}

      {subView === 'card_rewards' && (
        <SettingsCardRewardsPanel
          showToast={showToast}
          setError={setError}
          onChanged={() => onUpdated('accounts')}
        />
      )}

      {subView === 'installments' && (
        <SettingsInstallmentsPanel
          settings={settings}
          hideAmounts={hideAmounts}
          showToast={showToast}
          setError={setError}
          onChanged={() => onUpdated('transactions')}
        />
      )}

      {subView === 'hk_tax' && (
        <SettingsHkTaxPanel
          hideAmounts={hideAmounts}
          showToast={showToast}
          setError={setError}
          onFundCreated={() => onUpdated('sinking_funds')}
        />
      )}

      {subView === 'settlement' && (
        <SettingsSharedSettlementPanel
          hideAmounts={hideAmounts}
          showToast={showToast}
          setError={setError}
        />
      )}

      {subView === 'categories' && (
        <SettingsCategoriesTab
          settings={settings}
          orderedCategories={orderedCategories}
          saving={saving}
          setSaving={setSaving}
          setError={setError}
          showToast={showToast}
          onUpdated={onUpdated}
        />
      )}

      {subView === 'recurring' && (
        <SettingsRecurringTab
          settings={settings}
          hideAmounts={hideAmounts}
          saving={saving}
          setSaving={setSaving}
          setError={setError}
          showToast={showToast}
          onUpdated={onUpdated}
        />
      )}

      {subView === 'rules' && (
        <div className="space-y-3">
          <div className="ios-segmented grid grid-cols-2">
            <button
              type="button"
              onClick={() => setRulesSubTab('merchant')}
              className={`py-1.5 text-[12px] font-semibold transition ${
                rulesSubTab === 'merchant'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              商戶自動分類
            </button>
            <button
              type="button"
              onClick={() => setRulesSubTab('ocr')}
              className={`py-1.5 text-[12px] font-semibold transition ${
                rulesSubTab === 'ocr'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              收據讀單設定
            </button>
          </div>
          {rulesSubTab === 'merchant' ? (
            <SettingsMerchantRulesTab
              settings={settings}
              saving={saving}
              setSaving={setSaving}
              setError={setError}
              showToast={showToast}
              onUpdated={onUpdated}
            />
          ) : (
            <SettingsOcrLearningPanel />
          )}
        </div>
      )}

      {subView === 'shortcut' && (
        <SettingsShortcutWizardPanel
          templates={templates}
          accountNames={(settings?.paymentAccounts ?? []).filter((a) => a.isActive).map((a) => a.name)}
          categoryNames={orderedCategories.filter((c) => c.isActive).map((c) => c.name)}
          showToast={showToast}
          setError={setError}
          onAutoEntryCreated={() => onUpdated('transactions')}
          onOpenSmsImport={onOpenSmsImport}
        />
      )}

      {subView === 'trash' && (
        <SettingsTrashPanel
          hideAmounts={hideAmounts}
          showToast={showToast}
          setError={setError}
          onChanged={() => onUpdated('transactions')}
        />
      )}

      {subView === 'warranty' && (
        <SettingsWarrantyPanel
          hideAmounts={hideAmounts}
          showToast={showToast}
          onChanged={() => onUpdated('transactions')}
        />
      )}

      <JsonRestoreModal
        open={jsonRestoreOpen}
        onClose={() => setJsonRestoreOpen(false)}
        onRestored={() => {
          if (onRestored) {
            onRestored();
          } else {
            onUpdated('all');
          }
        }}
        onSuccessToast={showToast}
      />
    </div>
  );
}

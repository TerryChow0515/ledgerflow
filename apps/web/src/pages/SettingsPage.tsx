import { useMemo, useState } from 'react';
import type { QuickTemplateDto, SettingsResponseDto } from '@ledgerflow/shared';
import type { RefreshScope } from '../lib/api';
import type { AppLockConfig } from '../lib/app-lock';
import { useToast } from '../lib/useToast';
import { JsonRestoreModal } from '../components/settings/JsonRestoreModal';
import { SettingsCategoriesTab } from '../components/settings/SettingsCategoriesTab';
import { SettingsGeneralTab } from '../components/settings/SettingsGeneralTab';
import { SettingsMerchantRulesTab } from '../components/settings/SettingsMerchantRulesTab';
import { SettingsRecurringTab } from '../components/settings/SettingsRecurringTab';

interface SettingsPageProps {
  settings: SettingsResponseDto | null;
  templates?: QuickTemplateDto[];
  loading: boolean;
  onUpdated: (scope?: RefreshScope) => void;
  onTemplatesChanged?: () => void;
  onOpenCsvImport?: () => void;
  onRestored?: () => void;
  onOpenOnboarding?: () => void;
  onAppLockChanged?: (cfg: AppLockConfig | null) => void;
  onLockNow?: () => void;
  onNativeUnpaired?: () => void;
}

export function SettingsPage({
  settings,
  templates = [],
  loading,
  onUpdated,
  onTemplatesChanged,
  onOpenCsvImport,
  onRestored,
  onOpenOnboarding,
  onAppLockChanged,
  onLockNow,
  onNativeUnpaired,
}: SettingsPageProps) {
  const [settingsTab, setSettingsTab] = useState<'general' | 'categories' | 'recurring' | 'rules'>(
    'general',
  );
  const [jsonRestoreOpen, setJsonRestoreOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { toast, showToast } = useToast(2600);
  const [error, setError] = useState<string | null>(null);

  const orderedCategories = useMemo(() => {
    const raw = settings?.allExpenseAccounts ?? settings?.expenseAccounts ?? [];
    return raw
      .filter((a) => a.name !== '待分類')
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }, [settings?.allExpenseAccounts, settings?.expenseAccounts]);

  if (loading && !settings) {
    return <div className="h-64 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />;
  }

  if (!settings) return null;

  return (
    <div className="space-y-4">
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

      {/* iOS Segmented Control 設定分頁 */}
      <div className="ios-segmented grid grid-cols-4">
        {(
          [
            { id: 'general', label: '外觀預算' },
            { id: 'categories', label: `分類(${orderedCategories.length})` },
            { id: 'recurring', label: `訂閱(${settings.recurringRules.length})` },
            { id: 'rules', label: `規則(${settings.merchantRules.length})` },
          ] as const
        ).map((tab) => {
          const active = settingsTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSettingsTab(tab.id)}
              className={`py-1.5 text-[11px] font-semibold transition ${
                active ? 'ios-segmented-item-active' : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {settingsTab === 'general' && (
        <SettingsGeneralTab
          settings={settings}
          templates={templates}
          saving={saving}
          setSaving={setSaving}
          setError={setError}
          showToast={showToast}
          onUpdated={onUpdated}
          onTemplatesChanged={onTemplatesChanged}
          onOpenCsvImport={onOpenCsvImport}
          onOpenJsonRestore={() => setJsonRestoreOpen(true)}
          onOpenOnboarding={onOpenOnboarding}
          onAppLockChanged={onAppLockChanged}
          onLockNow={onLockNow}
          onNativeUnpaired={onNativeUnpaired}
        />
      )}

      {settingsTab === 'categories' && (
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

      {settingsTab === 'recurring' && (
        <SettingsRecurringTab
          settings={settings}
          saving={saving}
          setSaving={setSaving}
          setError={setError}
          showToast={showToast}
          onUpdated={onUpdated}
        />
      )}

      {settingsTab === 'rules' && (
        <SettingsMerchantRulesTab
          settings={settings}
          saving={saving}
          setSaving={setSaving}
          setError={setError}
          showToast={showToast}
          onUpdated={onUpdated}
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

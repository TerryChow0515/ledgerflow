import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const srcRoot = resolve(__dirname, '../src');

describe('v11.8 Stage B & C UX consolidation: unified import hub, ledger cleanup bar & 3-tab analytics', () => {
  it('provides UnifiedImportHubModal with all 5 import sources and clean Hallmark styles', () => {
    const hubSrc = readFileSync(resolve(srcRoot, 'components/UnifiedImportHubModal.tsx'), 'utf8');
    expect(hubSrc).toContain('PDF 銀行／信用卡月結單');
    expect(hubSrc).toContain('銀行 / 電子錢包 CSV 帳單');
    expect(hubSrc).toContain('銀行 SMS / 付款通知短訊');
    expect(hubSrc).toContain('Gmail 交易通知電郵');
    expect(hubSrc).toContain('截圖一鍵開戶／對齊餘額');
    expect(hubSrc).not.toMatch(/\b(emerald|slate)-|\btransition-all\b/);
  });

  it('replaces 4 stacked import buttons in SettingsGeneralTab and removes duplicate voice tile in SettingsPage', () => {
    const generalSrc = readFileSync(
      resolve(srcRoot, 'components/settings/SettingsGeneralTab.tsx'),
      'utf8',
    );
    expect(generalSrc).toContain('<UnifiedImportHubModal');
    expect(generalSrc).toContain('ScreenshotAccountSetupPanel');
    expect(generalSrc).toContain('截圖一鍵開戶／對齊餘額');
    expect(generalSrc).not.toContain('讀取整份 PDF 銀行／信用卡月結單（本機免費）');
    expect(generalSrc).not.toContain('批次匯入銀行 / 電子錢包 CSV 帳單');

    const settingsSrc = readFileSync(resolve(srcRoot, 'pages/SettingsPage.tsx'), 'utf8');
    expect(settingsSrc).not.toContain("key: 'voice'");
    expect(settingsSrc).toContain('onOpenSmsImport={onOpenSmsImport}');
  });

  it('consolidates LedgerPage cleanup banners & quick reconcile into one calm collapsible drawer', () => {
    const ledgerSrc = readFileSync(resolve(srcRoot, 'pages/LedgerPage.tsx'), 'utf8');
    expect(ledgerSrc).toContain('帳本整理與對數');
    expect(ledgerSrc).toContain('cleanupDrawerOpen');
    expect(ledgerSrc).toContain('onDismissedDuplicateGroupsChanged');
    expect(ledgerSrc).not.toMatch(/\b(emerald|slate)-|\btransition-all\b/);
  });

  it('streamlines AnalyticsPage to 3 tabs with unified FX card and collapsible deep insights', () => {
    const analyticsSrc = readFileSync(resolve(srcRoot, 'pages/AnalyticsPage.tsx'), 'utf8');
    expect(analyticsSrc).toContain('本月收支');
    expect(analyticsSrc).toContain('資產與外幣');
    expect(analyticsSrc).toContain('預測與目標');
    expect(analyticsSrc).not.toContain('標籤外幣');
    expect(analyticsSrc).toContain('fxSubTab');
    expect(analyticsSrc).toContain('showMoreCycleInsights');
    expect(analyticsSrc).toContain('showMoreAssetInsights');
    expect(analyticsSrc).not.toMatch(/\b(emerald|slate)-|\btransition-all\b/);
  });
});

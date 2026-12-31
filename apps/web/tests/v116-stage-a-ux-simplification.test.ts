import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lsMap = new Map<string, string>();
vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => (lsMap.has(k) ? lsMap.get(k)! : null),
    setItem: (k: string, v: string) => void lsMap.set(k, v),
    removeItem: (k: string) => void lsMap.delete(k),
    clear: () => void lsMap.clear(),
  },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
});

import {
  clearOcrTemplateLearningForTesting,
  isOcrAdminModeUnlocked,
  mapRoutingModeToSimplePreset,
  setOcrAdminModeUnlocked,
  shouldShowOcrAdminQueue,
} from '../src/lib/ocr-template-learning';

describe('v11.6 Stage A UX simplification: unified auto-rules hub & progressive disclosure', () => {
  beforeEach(() => {
    lsMap.clear();
    clearOcrTemplateLearningForTesting();
  });

  it('hides admin rule approval queue from normal users and shows only with Home GPU URL or unlocked admin mode', () => {
    expect(isOcrAdminModeUnlocked()).toBe(false);
    expect(
      shouldShowOcrAdminQueue({ hasHomeGpuUrl: false, adminModeUnlocked: false }),
    ).toBe(false);
    expect(
      shouldShowOcrAdminQueue({ hasHomeGpuUrl: true, adminModeUnlocked: false }),
    ).toBe(true);

    setOcrAdminModeUnlocked(true);
    expect(isOcrAdminModeUnlocked()).toBe(true);
    expect(
      shouldShowOcrAdminQueue({ hasHomeGpuUrl: false, adminModeUnlocked: true }),
    ).toBe(true);

    setOcrAdminModeUnlocked(false);
    expect(isOcrAdminModeUnlocked()).toBe(false);
  });

  it('maps all 5 detailed OCR routing modes cleanly onto 3 simple human-language presets', () => {
    expect(mapRoutingModeToSimplePreset('smart_cascade')).toBe('auto');
    expect(mapRoutingModeToSimplePreset('home_gpu_first')).toBe('auto');
    expect(mapRoutingModeToSimplePreset('local_only')).toBe('offline');
    expect(mapRoutingModeToSimplePreset('ai_text_first')).toBe('ai');
    expect(mapRoutingModeToSimplePreset('cloud_vision_first')).toBe('ai');
  });

  it('moves OCR panel out of main Settings Hub into unified Auto Rules sub-view and collapses Quick Entry clutter', () => {
    const cloudSyncSrc = readFileSync(
      resolve(__dirname, '../src/components/settings/SettingsCloudSyncSection.tsx'),
      'utf8',
    );
    expect(cloudSyncSrc).not.toContain('<SettingsOcrLearningPanel');
    expect(cloudSyncSrc).toContain('onOpenOcrRules');

    const settingsPageSrc = readFileSync(
      resolve(__dirname, '../src/pages/SettingsPage.tsx'),
      'utf8',
    );
    expect(settingsPageSrc).toContain('<SettingsMerchantRulesTab');
    expect(settingsPageSrc).toContain('<SettingsOcrLearningPanel');
    expect(settingsPageSrc).toContain('商戶自動分類');
    expect(settingsPageSrc).toContain('收據讀單設定');

    const quickEntrySrc = readFileSync(
      resolve(__dirname, '../src/components/QuickEntryModal.tsx'),
      'utf8',
    );
    expect(quickEntrySrc).not.toContain('aria-label="讀單分流方案"');

    const previewSrc = readFileSync(
      resolve(__dirname, '../src/components/ReceiptOcrPreview.tsx'),
      'utf8',
    );
    expect(previewSrc).toContain('換個方式重讀');
    expect(previewSrc).toContain('showEngineSwitcher');

    const ocrPanelSrc = readFileSync(
      resolve(__dirname, '../src/components/settings/SettingsOcrLearningPanel.tsx'),
      'utf8',
    );
    expect(ocrPanelSrc).toContain('進階讀單與自架伺服器');
    expect(ocrPanelSrc).toContain('showAdminQueue');
  });
});

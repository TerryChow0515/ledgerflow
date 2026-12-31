import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { standardizeMerchantAndBranch } from '@ledgerflow/shared';

const srcRoot = resolve(__dirname, '../src');

describe('v11.9 Deep QA fixes, branch edge-case hardening & lazy cold-start bundle optimization', () => {
  it('strips residual brackets and HK/LTD corporate filler from branch names cleanly', () => {
    expect(standardizeMerchantAndBranch('壽司郎 (Quarry Bay) HK')).toEqual({
      merchantName: '壽司郎',
      branch: 'Quarry Bay',
    });
    expect(standardizeMerchantAndBranch('SUSHIRO (HONG KONG) LTD')).toEqual({
      merchantName: '壽司郎',
      branch: null,
    });
    expect(standardizeMerchantAndBranch('SUSHIRO - CAUSEWAY BAY HKG')).toEqual({
      merchantName: '壽司郎',
      branch: 'CAUSEWAY BAY',
    });
  });

  it('fixes raw backticks, privacy masking, category labels, and 390px wrapping in SettingsShortcutWizardPanel', () => {
    const src = readFileSync(
      resolve(srcRoot, 'components/settings/SettingsShortcutWizardPanel.tsx'),
      'utf8',
    );
    expect(src).not.toContain('`HK$`');
    expect(src).not.toContain('`訊息內容`');
    expect(src).toContain('Apple Intelligence 字典');
    expect(src).toContain("category: '餐飲'");
    expect(src).not.toContain("category: '飲食'");
    expect(src).toContain('displayHkd(Number(p.amount) * 100');
  });

  it('keeps App.tsx and api.ts free of static byok-ai / shortcut-auto-entry imports for faster cold start', () => {
    const appSrc = readFileSync(resolve(srcRoot, 'App.tsx'), 'utf8');
    const apiSrc = readFileSync(resolve(srcRoot, 'lib/api.ts'), 'utf8');
    expect(appSrc).not.toMatch(/^import\s+\{[^}]*\}\s+from\s+'\.\/lib\/byok-ai'/m);
    expect(appSrc).not.toMatch(/^import\s+\{[^}]*\}\s+from\s+'\.\/lib\/shortcut-auto-entry'/m);
    expect(apiSrc).not.toMatch(/^import\s+\{[^}]*\}\s+from\s+'\.\/byok-ai'/m);
    expect(apiSrc).toContain("await import('./byok-ai')");
  });

  it('applies QA polish fixes in SettingsPage, SettingsCloudSyncSection, and AnalyticsPage', () => {
    const settingsSrc = readFileSync(resolve(srcRoot, 'pages/SettingsPage.tsx'), 'utf8');
    expect(settingsSrc).toContain('allModulesEnabled');

    const cloudSrc = readFileSync(
      resolve(srcRoot, 'components/settings/SettingsCloudSyncSection.tsx'),
      'utf8',
    );
    expect(cloudSrc).toContain('上方「匯入與備份');

    const analyticsSrc = readFileSync(resolve(srcRoot, 'pages/AnalyticsPage.tsx'), 'utf8');
    expect(analyticsSrc).toContain('space-y-5 pb-28');
  });
});

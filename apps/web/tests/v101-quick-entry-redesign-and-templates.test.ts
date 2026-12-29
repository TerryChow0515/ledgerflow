import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  localCreateTemplate,
  localDeleteTemplate,
  localGetTemplates,
  localUpdateTemplate,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v10.1 QuickEntryModal iOS layout shift fix, redesign & inline template manager', () => {
  const srcRoot = path.resolve(__dirname, '../src');

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('prevents iOS 18 WebKit horizontal shift and nested transform gap in ModalSheet & QuickEntryModal', () => {
    const modalSheet = fs.readFileSync(path.join(srcRoot, 'components/ModalSheet.tsx'), 'utf8');
    expect(modalSheet).toContain('overflow-x-hidden');
    expect(modalSheet).toContain(': undefined');

    const quickEntry = fs.readFileSync(path.join(srcRoot, 'components/QuickEntryModal.tsx'), 'utf8');
    expect(quickEntry).toContain('overflow-y-auto overflow-x-hidden overscroll-contain');
    expect(quickEntry).toContain('grid w-full min-w-0 grid-cols-4 gap-2');
    expect(quickEntry).not.toContain('lf-card-rise');
    expect(quickEntry).not.toContain('{c.flag}');
    expect(quickEntry).not.toContain('「${icon} ${title}」');
  });

  it('provides inline template editing, deletion, deduplication & collapsible advanced options', () => {
    const quickEntry = fs.readFileSync(path.join(srcRoot, 'components/QuickEntryModal.tsx'), 'utf8');
    expect(quickEntry).toContain('api.updateTemplate(');
    expect(quickEntry).toContain('api.deleteTemplate(');
    expect(quickEntry).toContain('清理重複');
    expect(quickEntry).toContain('manageTemplatesMode');
    expect(quickEntry).toContain('showMoreOptions');

    const settingsGeneral = fs.readFileSync(
      path.join(srcRoot, 'components/settings/SettingsGeneralTab.tsx'),
      'utf8',
    );
    expect(settingsGeneral).toContain('api.updateTemplate(');
    expect(settingsGeneral).toContain('清理重複範本');
  });

  it('persists template creation, editing, and duplicate cleanup cleanly in the local vault', async () => {
    const initial = (await localGetTemplates()).templates.length;

    const c1 = await localCreateTemplate({
      title: '餐飲',
      icon: 'dining',
      txKind: 'expense',
      merchantName: '餐飲',
      amountCents: 6800,
    });
    const c2 = await localCreateTemplate({
      title: '餐飲',
      icon: 'dining',
      txKind: 'expense',
      merchantName: '餐飲',
      amountCents: null,
    });
    expect((await localGetTemplates()).templates).toHaveLength(initial + 2);

    const updated = await localUpdateTemplate(c1.template.id, {
      title: '茶餐廳午餐',
      icon: 'coffee',
      merchantName: '茶餐廳午餐',
      amountCents: 7500,
    });
    expect(updated.template.title).toBe('茶餐廳午餐');
    expect(updated.template.icon).toBe('coffee');
    expect(updated.template.amountCents).toBe(7500);

    await localDeleteTemplate(c2.template.id);
    const afterCleanup = (await localGetTemplates()).templates;
    expect(afterCleanup).toHaveLength(initial + 1);
    expect(afterCleanup.some((t) => t.id === c1.template.id && t.title === '茶餐廳午餐')).toBe(true);
  });

  it('removes all country flag emojis from TripBudget presets and SettingsCloudSyncSection', () => {
    const flagRe = /[\u{1F1E6}-\u{1F1FF}]/gu;
    const tripLib = fs.readFileSync(path.join(srcRoot, 'lib/trip-budget.ts'), 'utf8');
    const tripUi = fs.readFileSync(
      path.join(srcRoot, 'components/analytics/TripBudgetSection.tsx'),
      'utf8',
    );
    const cloudUi = fs.readFileSync(
      path.join(srcRoot, 'components/settings/SettingsCloudSyncSection.tsx'),
      'utf8',
    );
    expect(tripLib.match(flagRe)).toBeNull();
    expect(tripUi.match(flagRe)).toBeNull();
    expect(cloudUi.match(flagRe)).toBeNull();
  });
});

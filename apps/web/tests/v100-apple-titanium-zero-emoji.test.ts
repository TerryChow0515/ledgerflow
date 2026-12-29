import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveVectorIconKey, stripUiEmojis } from '../src/components/EntityIcon';

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\u{1F1E6}-\u{1F1FF}]/gu;

function listTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listTsxFiles(full));
    } else if (entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('v10.0 Apple Titanium UI/UX, 100% Zero-Emoji Vector Icon System & iOS No-Select Fix', () => {
  const srcRoot = path.resolve(__dirname, '../src');

  it('contains ZERO Unicode pictorial emojis across all .tsx files (excluding EntityIcon legacy lookup map)', () => {
    const offenders: string[] = [];
    for (const file of listTsxFiles(srcRoot)) {
      if (path.basename(file) === 'EntityIcon.tsx') continue;
      const content = fs.readFileSync(file, 'utf8');
      const matches = content.match(EMOJI_RE);
      if (matches && matches.length > 0) {
        offenders.push(
          `${path.relative(srcRoot, file)}: ${Array.from(new Set(matches)).join(' ')}`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('contains ZERO Unicode pictorial emojis across user-facing lib text generators', () => {
    const targets = [
      'lib/offline-assistant.ts',
      'lib/local-engine/vault-analytics.ts',
      'lib/weekly-recap.ts',
      'lib/ai-monthly-report.ts',
      'lib/cashflow-guard.ts',
      'lib/shared-settlement.ts',
      'lib/uncategorized-puzzle.ts',
      'lib/annual-milestones.ts',
      'lib/feature-modules.ts',
      'lib/hk-rule-packs.ts',
    ];
    const offenders: string[] = [];
    for (const rel of targets) {
      const content = fs.readFileSync(path.join(srcRoot, rel), 'utf8');
      const matches = content.match(EMOJI_RE);
      if (matches && matches.length > 0) {
        offenders.push(`${rel}: ${Array.from(new Set(matches)).join(' ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('maps legacy emojis & semantic keys to crisp Lucide vector keys and strips emojis safely', () => {
    expect(resolveVectorIconKey('🏦')).toBe('bank');
    expect(resolveVectorIconKey('💳')).toBe('card');
    expect(resolveVectorIconKey('🍜')).toBe('dining');
    expect(resolveVectorIconKey('🚇')).toBe('transport');
    expect(resolveVectorIconKey('🐙')).toBe('octopus');
    expect(resolveVectorIconKey('💙')).toBe('ewallet');
    expect(resolveVectorIconKey('📘')).toBe('book');
    expect(resolveVectorIconKey('✈️')).toBe('travel');
    expect(resolveVectorIconKey('🎯')).toBe('target');
    expect(resolveVectorIconKey('⚖️')).toBe('transfer');
    expect(resolveVectorIconKey('building')).toBe('building');
    expect(resolveVectorIconKey('unknown-key-xyz')).toBe('tag');

    expect(stripUiEmojis('⚠️ 銀行帳號 🔒 123')).toBe('銀行帳號 123');
  });

  it('enforces iOS native no-text-selection CSS while preserving copyable inputs/select-text', () => {
    const css = fs.readFileSync(path.join(srcRoot, 'index.css'), 'utf8');
    expect(css).toContain('-webkit-user-select: none;');
    expect(css).toContain('user-select: none;');
    expect(css).toContain('-webkit-touch-callout: none;');
    expect(css).toContain('user-select: text;');
    expect(css).toContain('.select-text');
    expect(css).toContain('.lf-icon-squircle');
    expect(css).toContain('.lf-fab-raised');

    const safeMd = fs.readFileSync(path.join(srcRoot, 'components/SafeMarkdownText.tsx'), 'utf8');
    expect(safeMd).toContain('select-text');
  });

  it('wires Apple Titanium vector icons & raised FAB in App.tsx and SettingsPage.tsx with clean Hallmark guards', () => {
    const appSrc = fs.readFileSync(path.join(srcRoot, 'App.tsx'), 'utf8');
    const settingsSrc = fs.readFileSync(path.join(srcRoot, 'pages/SettingsPage.tsx'), 'utf8');

    expect(appSrc).toContain('EntityIcon icon={activeLedgerMeta.icon}');
    expect(appSrc).toContain('lf-fab-raised');
    expect(settingsSrc).toContain('EntityIcon icon={activeLedger.icon}');
    expect(settingsSrc).toContain('EntityIcon icon={mod.emoji}');

    for (const file of listTsxFiles(srcRoot)) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `${path.relative(srcRoot, file)} bad color`).not.toMatch(
        /\b(emerald|slate)-/,
      );
      expect(content, `${path.relative(srcRoot, file)} transition-all`).not.toMatch(
        /\btransition-all\b/,
      );
    }
  });
});

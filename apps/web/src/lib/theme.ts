import { syncNativeStatusBar } from './native';

export type ThemeMode = 'system' | 'light' | 'dark';
export type AccentTheme = 'blue' | 'forest' | 'violet' | 'terracotta' | 'graphite';

export interface AccentThemePreset {
  id: AccentTheme;
  label: string;
  swatch: string;
  darkSwatch: string;
}

export const ACCENT_THEMES: AccentThemePreset[] = [
  { id: 'forest', label: '森林', swatch: '#269A6B', darkSwatch: '#36C98C' },
  { id: 'blue', label: '海藍', swatch: '#007AFF', darkSwatch: '#0A84FF' },
  { id: 'violet', label: '暮紫', swatch: '#6E56CF', darkSwatch: '#9B87F5' },
  { id: 'terracotta', label: '陶紅', swatch: '#D45B41', darkSwatch: '#F07D62' },
  { id: 'graphite', label: '石灰', swatch: '#5B6574', darkSwatch: '#98A2B3' },
];

const MODE_STORAGE_KEY = 'ledgerflow-theme-mode';
const ACCENT_STORAGE_KEY = 'ledgerflow-accent-theme';

export function getSavedThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  const saved = window.localStorage.getItem(MODE_STORAGE_KEY);
  if (saved === 'light' || saved === 'dark' || saved === 'system') {
    return saved;
  }
  return 'system';
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(MODE_STORAGE_KEY, mode);
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const shouldDark = mode === 'dark' || (mode === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', shouldDark);
  syncNativeStatusBar(shouldDark);
}

export function getSavedAccentTheme(): AccentTheme {
  if (typeof window === 'undefined') return 'blue';
  const saved = window.localStorage.getItem(ACCENT_STORAGE_KEY);
  if (
    saved === 'blue' ||
    saved === 'forest' ||
    saved === 'violet' ||
    saved === 'terracotta' ||
    saved === 'graphite'
  ) {
    return saved;
  }
  return 'blue';
}

export function applyAccentTheme(accent: AccentTheme): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  document.documentElement.setAttribute('data-accent', accent);
}

import { syncNativeStatusBar } from './native';

export type ThemeMode = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'ledgerflow-theme-mode';

export function getSavedThemeMode(): ThemeMode {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'light' || saved === 'dark' || saved === 'system') {
    return saved;
  }
  return 'system';
}

export function applyThemeMode(mode: ThemeMode): void {
  window.localStorage.setItem(STORAGE_KEY, mode);
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const shouldDark = mode === 'dark' || (mode === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', shouldDark);
  syncNativeStatusBar(shouldDark);
}

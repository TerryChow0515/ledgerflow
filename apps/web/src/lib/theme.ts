import { nativePrefs, syncNativeStatusBar } from './native';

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

function isThemeMode(v: string | null): v is ThemeMode {
  return v === 'light' || v === 'dark' || v === 'system';
}

function isAccentTheme(v: string | null): v is AccentTheme {
  return (
    v === 'blue' ||
    v === 'forest' ||
    v === 'violet' ||
    v === 'terracotta' ||
    v === 'graphite'
  );
}

export function getSavedThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  const saved = window.localStorage.getItem(MODE_STORAGE_KEY);
  return isThemeMode(saved) ? saved : 'system';
}

export function isDarkModeActive(mode: ThemeMode = getSavedThemeMode()): boolean {
  if (typeof window === 'undefined') return false;
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  return mode === 'dark' || (mode === 'system' && prefersDark);
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof window === 'undefined') return;
  void nativePrefs.set(MODE_STORAGE_KEY, mode);
  const shouldDark = isDarkModeActive(mode);
  document.documentElement.classList.toggle('dark', shouldDark);
  syncNativeStatusBar(shouldDark);
}

export function getSavedAccentTheme(): AccentTheme {
  if (typeof window === 'undefined') return 'blue';
  const saved = window.localStorage.getItem(ACCENT_STORAGE_KEY);
  return isAccentTheme(saved) ? saved : 'blue';
}

export function applyAccentTheme(accent: AccentTheme): void {
  if (typeof window === 'undefined') return;
  void nativePrefs.set(ACCENT_STORAGE_KEY, accent);
  document.documentElement.setAttribute('data-accent', accent);
}

/** UX-11: 從原生 Preferences 還原深淺模式與主題色，確保 Capacitor iOS 升級或清除快取後不流失設定 */
export async function hydrateThemePrefs(): Promise<void> {
  if (typeof window === 'undefined') return;
  const [rawMode, rawAccent] = await Promise.all([
    nativePrefs.get(MODE_STORAGE_KEY),
    nativePrefs.get(ACCENT_STORAGE_KEY),
  ]);
  applyThemeMode(isThemeMode(rawMode) ? rawMode : getSavedThemeMode());
  applyAccentTheme(isAccentTheme(rawAccent) ? rawAccent : getSavedAccentTheme());
}

import { useEffect, useState } from 'react';

export type UiComplexityMode = 'simple' | 'pro';

const UI_MODE_STORAGE_KEY = 'ledgerflow-ui-mode-v44';
const listeners = new Set<(mode: UiComplexityMode) => void>();

export function getSavedUiMode(): UiComplexityMode {
  if (typeof window === 'undefined') return 'simple';
  try {
    const raw = window.localStorage.getItem(UI_MODE_STORAGE_KEY);
    return raw === 'pro' ? 'pro' : 'simple';
  } catch {
    return 'simple';
  }
}

export function saveUiMode(mode: UiComplexityMode): void {
  const next: UiComplexityMode = mode === 'pro' ? 'pro' : 'simple';
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(UI_MODE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // ignore
    }
  }
}

export function subscribeUiMode(listener: (mode: UiComplexityMode) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUiMode(): [UiComplexityMode, (mode: UiComplexityMode) => void] {
  const [mode, setMode] = useState<UiComplexityMode>(() => getSavedUiMode());

  useEffect(() => {
    return subscribeUiMode((next) => setMode(next));
  }, []);

  return [mode, saveUiMode];
}

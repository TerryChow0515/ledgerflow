import { formatHkd } from '@ledgerflow/shared';

const PRIVACY_KEY = 'ledgerflow-hide-amounts';

export function getSavedPrivacyMode(): boolean {
  return window.localStorage.getItem(PRIVACY_KEY) === 'true';
}

export function savePrivacyMode(hidden: boolean): void {
  window.localStorage.setItem(PRIVACY_KEY, hidden ? 'true' : 'false');
}

export function displayHkd(
  cents: number,
  hidden: boolean,
  options?: {
    showPrefix?: boolean;
    showSign?: boolean;
    hideZeroCents?: boolean;
  },
): string {
  if (hidden) {
    return options?.showPrefix === false ? '$••••' : 'HK$••••';
  }
  return formatHkd(cents, options);
}

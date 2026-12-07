import { useEffect, useState } from 'react';
import { Delete, Fingerprint, Lock, ShieldCheck } from 'lucide-react';
import { verifyAppLockPin, type AppLockConfig } from '../lib/app-lock';
import {
  checkNativeBiometricAvailability,
  triggerHaptic,
  verifyNativeBiometric,
} from '../lib/native';

interface AppLockOverlayProps {
  config: AppLockConfig;
  onUnlocked: () => void;
}

const KEYPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const;

export function AppLockOverlay({ config, onUnlocked }: AppLockOverlayProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [biometricLabel, setBiometricLabel] = useState<string | null>(null);
  const [checkingBio, setCheckingBio] = useState(false);

  async function tryBiometric() {
    setCheckingBio(true);
    setError(null);
    const ok = await verifyNativeBiometric('解鎖智帳通 LedgerFlow 帳本');
    setCheckingBio(false);
    if (ok) {
      onUnlocked();
    }
  }

  useEffect(() => {
    let active = true;
    void checkNativeBiometricAvailability().then((info) => {
      if (!active) return;
      if (info.available) {
        setBiometricLabel(info.label);
        if (config.preferBiometric) {
          void tryBiometric();
        }
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleDigit(digit: string) {
    triggerHaptic('light');
    setError(null);
    const next = (pin + digit).slice(0, 6);
    setPin(next);

    if (next.length >= 4) {
      const ok = await verifyAppLockPin(next, config);
      if (ok) {
        triggerHaptic('success');
        onUnlocked();
        return;
      }
      if (next.length === 6) {
        triggerHaptic('warning');
        setError('密碼不正確，請重新輸入');
        setPin('');
      }
    }
  }

  async function handleManualVerify() {
    if (pin.length < 4) return;
    const ok = await verifyAppLockPin(pin, config);
    if (ok) {
      triggerHaptic('success');
      onUnlocked();
    } else {
      triggerHaptic('warning');
      setError('密碼不正確，請重新輸入');
      setPin('');
    }
  }

  return (
    <div className="fixed inset-0 z-70 flex flex-col items-center justify-between bg-[#F2F2F7] px-6 py-12 text-[#1D1D1F] safe-top safe-bottom dark:bg-black dark:text-white">
      <div className="mt-6 flex flex-col items-center text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
          <Lock className="h-7 w-7" />
        </div>
        <h1 className="mt-4 text-[22px] font-bold tracking-tight">智帳通已鎖定</h1>
        <p className="mt-1 text-[13px] text-[#8E8E93]">
          {biometricLabel ? `使用 ${biometricLabel} 或輸入安全密碼解鎖` : '輸入安全密碼以檢視帳務'}
        </p>

        {/* PIN 點陣指示器 */}
        <div className="mt-6 flex items-center gap-3">
          {[0, 1, 2, 3, 4, 5].map((idx) => (
            <span
              key={idx}
              className={`h-3.5 w-3.5 rounded-full transition-all ${
                idx < pin.length
                  ? 'scale-110 bg-[#007AFF] dark:bg-[#0A84FF]'
                  : idx < 4
                    ? 'border border-[#8E8E93]/50 bg-transparent'
                    : 'border border-dashed border-[#8E8E93]/30 bg-transparent'
              }`}
            />
          ))}
        </div>

        {error && (
          <p className="mt-3 text-[12px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
            {error}
          </p>
        )}
      </div>

      {/* Apple 風格數字鍵盤 */}
      <div className="w-full max-w-[280px] space-y-4">
        <div className="grid grid-cols-3 gap-3.5">
          {KEYPAD_KEYS.map((key, idx) => {
            if (key === '') {
              return biometricLabel ? (
                <button
                  key={idx}
                  type="button"
                  disabled={checkingBio}
                  onClick={() => void tryBiometric()}
                  className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#007AFF]/12 text-[#007AFF] transition active:scale-95 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                  aria-label={`使用 ${biometricLabel} 解鎖`}
                >
                  <Fingerprint className="h-7 w-7" />
                </button>
              ) : (
                <div key={idx} />
              );
            }
            if (key === 'del') {
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setPin((p) => p.slice(0, -1));
                  }}
                  className="mx-auto flex h-16 w-16 items-center justify-center rounded-full text-[#6E6E73] transition active:scale-95 dark:text-[#98989D]"
                  aria-label="刪除一位數"
                >
                  <Delete className="h-6 w-6" />
                </button>
              );
            }
            return (
              <button
                key={key}
                type="button"
                onClick={() => void handleDigit(key)}
                className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-white text-[24px] font-semibold tabular-nums shadow-[0_1px_3px_rgba(0,0,0,0.06)] transition active:scale-95 active:bg-[#E5E5EA] dark:bg-[#1C1C1E] dark:active:bg-[#2C2C2E]"
              >
                {key}
              </button>
            );
          })}
        </div>

        {pin.length >= 4 && (
          <button
            type="button"
            onClick={() => void handleManualVerify()}
            className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 dark:bg-[#0A84FF]"
          >
            <ShieldCheck className="h-4 w-4" />
            確認解鎖
          </button>
        )}
      </div>
    </div>
  );
}

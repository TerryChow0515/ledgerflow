import { useEffect, useState } from 'react';
import { Delete, Fingerprint, Lock, ShieldCheck } from 'lucide-react';
import {
  clearFailedPinAttempts,
  readAppLockRateLimitState,
  verifyAppLockPin,
  type AppLockConfig,
} from '../lib/app-lock';
import { unlockLocalData, unlockLocalDataWithBiometricSecret } from '../lib/local-data-encryption';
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
  const [verifying, setVerifying] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState<string | null>(null);
  const [checkingBio, setCheckingBio] = useState(false);
  const [lockoutSecLeft, setLockoutSecLeft] = useState<number>(() => {
    const rl = readAppLockRateLimitState();
    return rl.lockedUntilMs > Date.now() ? Math.ceil((rl.lockedUntilMs - Date.now()) / 1000) : 0;
  });

  useEffect(() => {
    if (lockoutSecLeft <= 0) return;
    const timer = window.setInterval(() => {
      const rl = readAppLockRateLimitState();
      const left = rl.lockedUntilMs > Date.now() ? Math.ceil((rl.lockedUntilMs - Date.now()) / 1000) : 0;
      setLockoutSecLeft(left);
      if (left <= 0) {
        setError(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSecLeft]);

  async function tryBiometric() {
    setCheckingBio(true);
    setError(null);
    const ok = await verifyNativeBiometric('解鎖智帳通 LedgerFlow 帳本');
    if (ok) {
      // 本機資料已加密時，Face ID 通過後需從 Keychain 取回密碼才能解開資料金鑰
      const dataOk = await unlockLocalDataWithBiometricSecret();
      setCheckingBio(false);
      if (dataOk) {
        clearFailedPinAttempts();
        onUnlocked();
      } else {
        setError('帳本資料已加密，請輸入安全密碼解鎖');
      }
      return;
    }
    setCheckingBio(false);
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

  function handleDigit(digit: string) {
    if (lockoutSecLeft > 0 || verifying) return;
    triggerHaptic('light');
    setError(null);
    setPin((prev) => (prev + digit).slice(0, 6));
  }

  async function handleManualVerify() {
    if (pin.length < 4 || lockoutSecLeft > 0 || verifying) return;
    setVerifying(true);
    setError(null);
    try {
      const ok = await verifyAppLockPin(pin, config);
      if (ok) {
        if (!(await unlockLocalData(pin))) {
          triggerHaptic('warning');
          setPin('');
          setError('無法解開加密的帳本資料，請確認密碼');
          return;
        }
        triggerHaptic('success');
        onUnlocked();
        return;
      }
      triggerHaptic('warning');
      setPin('');
      const rl = readAppLockRateLimitState();
      if (rl.lockedUntilMs > Date.now()) {
        const secs = Math.ceil((rl.lockedUntilMs - Date.now()) / 1000);
        setLockoutSecLeft(secs);
        setError(`嘗試次數過多，請於 ${secs} 秒後重試`);
      } else {
        setError('密碼不正確，請重新輸入');
      }
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="fixed inset-0 z-70 flex flex-col items-center justify-between bg-[#F2F2F7] px-6 py-12 text-[#1D1D1F] safe-top safe-bottom dark:bg-black dark:text-white">
      <div className="mt-6 flex flex-col items-center text-center">
        <div className="lf-accent-soft flex h-14 w-14 items-center justify-center rounded-2xl">
          <Lock className="h-7 w-7" />
        </div>
        <h1 className="mt-4 text-[22px] font-bold tracking-tight">智帳通已鎖定</h1>
        <p className="mt-1 text-[13px] text-[#8E8E93]">
          {biometricLabel ? `使用 ${biometricLabel} 或輸入安全密碼解鎖` : '輸入 4–6 位安全密碼並點擊確認解鎖'}
        </p>

        {/* PIN 點陣指示器 */}
        <div className="mt-6 flex items-center gap-3">
          {[0, 1, 2, 3, 4, 5].map((idx) => (
            <span
              key={idx}
              className={`h-3.5 w-3.5 rounded-full transition-[background-color,transform] ${
                idx < pin.length
                  ? 'scale-110 lf-accent-bg'
                  : idx < 4
                    ? 'border border-[#8E8E93]/50 bg-transparent'
                    : 'border border-dashed border-[#8E8E93]/30 bg-transparent'
              }`}
            />
          ))}
        </div>

        {(error || lockoutSecLeft > 0) && (
          <p className="mt-3 text-[12px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
            {lockoutSecLeft > 0 ? `嘗試次數過多，請於 ${lockoutSecLeft} 秒後重試` : error}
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
                  className="lf-accent-soft mx-auto flex h-16 w-16 items-center justify-center rounded-full transition active:scale-95"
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
                  disabled={lockoutSecLeft > 0 || verifying}
                  onClick={() => {
                    triggerHaptic('light');
                    setPin((p) => p.slice(0, -1));
                  }}
                  className="mx-auto flex h-16 w-16 items-center justify-center rounded-full text-[#6E6E73] transition active:scale-95 disabled:opacity-40 dark:text-[#98989D]"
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
                disabled={lockoutSecLeft > 0 || verifying}
                onClick={() => handleDigit(key)}
                className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-white text-[24px] font-semibold tabular-nums shadow-[0_1px_3px_rgba(0,0,0,0.06)] transition active:scale-95 active:bg-[#E5E5EA] disabled:opacity-40 dark:bg-[#1C1C1E] dark:active:bg-[#2C2C2E]"
              >
                {key}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={pin.length < 4 || lockoutSecLeft > 0 || verifying}
          onClick={() => void handleManualVerify()}
          className="lf-accent-bg flex w-full items-center justify-center gap-1.5 rounded-2xl py-3 text-[15px] font-semibold transition active:opacity-80 disabled:opacity-40"
        >
          <ShieldCheck className="h-4 w-4" />
          {verifying ? '驗證中...' : '確認解鎖'}
        </button>
      </div>
    </div>
  );
}

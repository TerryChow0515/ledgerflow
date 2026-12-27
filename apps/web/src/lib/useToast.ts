import { useCallback, useEffect, useRef, useState } from 'react';
import { maskAmountsInText, usePrivacyMode } from './privacy';

export function useToast(defaultDurationMs = 2600) {
  const [rawToast, setRawToast] = useState<string | null>(null);
  const [hideAmounts] = usePrivacyMode();
  const timerRef = useRef<number | null>(null);

  const clearToast = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setRawToast(null);
  }, []);

  const showToast = useCallback(
    (message: string, durationMs = defaultDurationMs) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      setRawToast(message);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setRawToast(null);
      }, durationMs);
    },
    [defaultDurationMs],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const toast = rawToast ? maskAmountsInText(rawToast, hideAmounts) : null;
  return { toast, showToast, clearToast };
}

import { useState } from 'react';
import { CheckCircle2, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import { api } from '../lib/api';
import {
  clearNativeAuth,
  getDefaultNativeApiBaseUrl,
  parsePairingInput,
  saveNativeAuth,
} from '../lib/native-auth';
import { triggerHaptic } from '../lib/native';

interface NativePairingScreenProps {
  initialError?: string | null;
  onPaired: () => void;
}

export function NativePairingScreen({ initialError, onPaired }: NativePairingScreenProps) {
  const [pairingInput, setPairingInput] = useState('');
  const [customApiUrl, setCustomApiUrl] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const parsed = parsePairingInput(pairingInput);
      const apiBaseUrl = customApiUrl.trim()
        ? customApiUrl.trim().replace(/\/+$/, '')
        : parsed.apiBaseUrl;

      await saveNativeAuth({
        apiBaseUrl,
        token: parsed.token,
        pairedAt: new Date().toISOString(),
      });

      // 即時以新權杖向雲端 API 驗證配對是否有效
      await api.getDashboardSummary();
      triggerHaptic('success');
      onPaired();
    } catch (err) {
      await clearNativeAuth();
      triggerHaptic('warning');
      setError(
        err instanceof Error
          ? err.message
          : '配對驗證失敗，請確認配對碼完整且尚未撤銷',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-between bg-[#F2F2F7] px-5 py-10 text-[#1D1D1F] safe-top safe-bottom dark:bg-black dark:text-white">
      <div className="space-y-6">
        <div className="pt-4 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-[20px] bg-[#007AFF] text-white shadow-md dark:bg-[#0A84FF]">
            <Smartphone className="h-8 w-8" />
          </div>
          <h1 className="mt-4 text-[26px] font-bold tracking-tight">配對智帳通原生 App</h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
            原生 iOS App 內嵌完整離線介面，不受瀏覽器與 Cloudflare Access 302 限制。請貼上一次性裝置配對碼完成安全連線。
          </p>
        </div>

        <div className="ios-card space-y-2.5 p-4 text-[12px] text-[#6E6E73] dark:text-[#AEAEB2]">
          <p className="font-semibold text-[#1D1D1F] dark:text-white">如何取得配對碼（只需 10 秒）：</p>
          <ol className="list-decimal space-y-1.5 pl-4">
            <li>用電腦或 Safari 打開網頁版 <span className="font-medium text-[#007AFF] dark:text-[#0A84FF]">ledgerflow-hk.pages.dev</span></li>
            <li>進入底部 <strong>設定 → 外觀預算 → 原生 App 配對與安全</strong></li>
            <li>點擊「產生 iPhone 配對碼」並複製貼入下方欄位</li>
          </ol>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="ios-card space-y-3.5 p-4">
          <div>
            <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
              <KeyRound className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
              裝置配對碼（LFP1:... 或 lf_dev_...）
            </label>
            <textarea
              rows={3}
              value={pairingInput}
              onChange={(e) => setPairingInput(e.target.value)}
              placeholder="貼上由網頁設定頁複製的 LFP1:... 配對碼"
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/70 px-3 py-2.5 font-mono text-[13px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-[11px] font-medium text-[#007AFF] dark:text-[#0A84FF]"
          >
            {showAdvanced ? '收合自訂 API 網址' : '進階：自訂 API 伺服器網址'}
          </button>

          {showAdvanced && (
            <div>
              <label className="mb-1 block text-[11px] text-[#8E8E93]">
                API 伺服器（預設 {getDefaultNativeApiBaseUrl()}）
              </label>
              <input
                type="url"
                value={customApiUrl}
                onChange={(e) => setCustomApiUrl(e.target.value)}
                placeholder={getDefaultNativeApiBaseUrl()}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/70 px-3 py-2 text-[13px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !pairingInput.trim()}
            className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 disabled:opacity-45 dark:bg-[#0A84FF]"
          >
            <CheckCircle2 className="h-4.5 w-4.5" />
            {submitting ? '正在驗證連線...' : '完成配對並進入智帳通'}
          </button>
        </form>
      </div>

      <div className="mt-6 flex items-center justify-center gap-1.5 text-[11px] text-[#8E8E93]">
        <ShieldCheck className="h-3.5 w-3.5 text-[#34C759] dark:text-[#30D158]" />
        <span>256-bit 隨機權杖只存於本機，並可隨時於網頁端一鍵撤銷</span>
      </div>
    </div>
  );
}

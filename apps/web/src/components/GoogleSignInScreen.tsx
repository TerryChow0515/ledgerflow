import { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, KeyRound, Lock, ShieldCheck, Smartphone, X } from 'lucide-react';
import {
  getGoogleClientId,
  preloadGoogleIdentityScript,
  saveGoogleClientIdOverride,
  setGuestModeChosen,
  signInWithGoogleAndSync,
} from '../lib/google-drive';
import { isNativeApp } from '../lib/native';

interface GoogleSignInScreenProps {
  /** 是否作為可關閉的彈層（從頂部列點擊登入時為 true） */
  dismissible?: boolean;
  onSignedIn: () => void;
  onContinueLocal: () => void;
  onClose?: () => void;
}

export function GoogleSignInScreen({
  dismissible = false,
  onSignedIn,
  onContinueLocal,
  onClose,
}: GoogleSignInScreenProps) {
  const [clientIdDraft, setClientIdDraft] = useState(() => getGoogleClientId());
  const [showClientIdInput, setShowClientIdInput] = useState(() => !getGoogleClientId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const native = isNativeApp();

  useEffect(() => {
    preloadGoogleIdentityScript();
  }, []);

  async function handleGoogleLogin() {
    setError(null);
    const cleanId = clientIdDraft.trim();
    if (!cleanId) {
      setShowClientIdInput(true);
      setError('請先貼入你的 Google OAuth Client ID（只需設定一次），或先以「本機離線模式」開始使用。');
      return;
    }

    setBusy(true);
    try {
      if (cleanId !== getGoogleClientId()) {
        await saveGoogleClientIdOverride(cleanId);
      }
      await signInWithGoogleAndSync();
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google 登入失敗，請再試一次');
    } finally {
      setBusy(false);
    }
  }

  async function handleGuestStart() {
    await setGuestModeChosen(true);
    onContinueLocal();
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-between bg-[#F2F2F7] px-5 py-8 text-[#1D1D1F] safe-top safe-bottom dark:bg-black dark:text-white">
      <div className={`flex items-center ${dismissible && onClose ? 'justify-between' : 'justify-center'}`}>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#34C759]/14 px-3 py-1 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
          <ShieldCheck className="h-3.5 w-3.5" />
          零第三方伺服器 · 帳本完全自持
        </span>
        {dismissible && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] transition active:scale-95 dark:bg-[#767680]/28 dark:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="my-auto space-y-6 py-6">
        {/* Hero */}
        <div className="space-y-3 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-[20px] bg-gradient-to-br from-[#007AFF] to-[#5856D6] text-white shadow-[0_10px_28px_rgba(0,122,255,0.32)]">
            <Cloud className="h-8 w-8" />
          </div>
          <h1 className="text-[28px] font-bold tracking-tight">智帳通 LedgerFlow</h1>
          <p className="mx-auto max-w-[300px] text-[13px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
            登入你的 Google 帳戶，複式帳本與收據自動同步至你的私人 Google Drive（HTTPS 傳輸，受你的 Google 帳戶保護；可於設定啟用端對端加密），無須設定任何伺服器或資料庫。
          </p>
        </div>

        {/* Highlights */}
        <div className="ios-card space-y-2.5 p-4 text-[12px]">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
            <div>
              <p className="font-semibold text-[#1D1D1F] dark:text-white">
                私人 Google Drive 隱藏空間同步
              </p>
              <p className="text-[#6E6E73] dark:text-[#98989D]">
                只申請 <code className="font-mono text-[11px]">drive.appdata</code> 權限，無法讀取你 Drive 內其他任何檔案。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
            <div>
              <p className="font-semibold text-[#1D1D1F] dark:text-white">
                100% 離線秒開 · 港鐵隧道照常記帳
              </p>
              <p className="text-[#6E6E73] dark:text-[#98989D]">
                資料先寫入本機 IndexedDB，餘額與每日可動用即時更新，恢復連線自動同步上雲。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]" />
            <div>
              <p className="font-semibold text-[#1D1D1F] dark:text-white">
                零月費 · 自選免費 AI 金鑰（BYOK）
              </p>
              <p className="text-[#6E6E73] dark:text-[#98989D]">
                手動複式記帳永久免費；需要 AI 廣東話記帳或收據 OCR 時，可於設定貼入個人免費 Gemini / OpenRouter Key。
              </p>
            </div>
          </div>
        </div>

        {native && (
          <div className="rounded-2xl bg-[#FF9500]/12 px-3.5 py-2.5 text-[11px] leading-relaxed text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
            提示：iOS 原生殼內建 WebView 受 Google 安全政策限制，可能阻擋彈出式登入；建議先按「本機離線開始使用」，或於 Safari 加入主畫面使用 Google Drive 雲端同步（支援 100% 離線秒開）。
          </div>
        )}

        {/* Primary Actions */}
        <div className="space-y-3">
          {showClientIdInput && (
            <div className="ios-card space-y-2 p-3.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                <KeyRound className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                <span>Google OAuth Client ID（網站管理員或自託管填寫）</span>
              </div>
              <input
                type="text"
                value={clientIdDraft}
                onChange={(e) => setClientIdDraft(e.target.value)}
                placeholder="例如：1234567890-xxxx.apps.googleusercontent.com"
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/70 px-3 py-2 font-mono text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
              <p className="text-[11px] leading-relaxed text-[#8E8E93]">
                於 Google Cloud Console 免費建立 Web OAuth Client ID 並把目前網址加入 Authorized JavaScript origins 即可；若部署時已設定{' '}
                <code className="font-mono">VITE_GOOGLE_CLIENT_ID</code> 則所有用戶可直接一鍵登入。
              </p>
            </div>
          )}

          {error && (
            <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGoogleLogin()}
            className="flex w-full items-center justify-center gap-2.5 rounded-[14px] bg-[#007AFF] py-3.5 text-[15px] font-semibold text-white shadow-[0_6px_18px_rgba(0,122,255,0.3)] transition active:scale-[0.98] disabled:opacity-60 dark:bg-[#0A84FF]"
          >
            <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.38-1.56 4.05-5.27 4.05-3.17 0-5.76-2.62-5.76-5.85s2.59-5.85 5.76-5.85c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 3.91 14.69 3 12.17 3 7.1 3 3 7.1 3 12.28s4.1 9.28 9.17 9.28c5.29 0 8.8-3.72 8.8-8.96 0-.6-.07-1.05-.15-1.5Z"
              />
            </svg>
            {busy ? '正在連接 Google Drive...' : '使用 Google 登入並同步'}
          </button>

          {!showClientIdInput && (
            <button
              type="button"
              onClick={() => setShowClientIdInput(true)}
              className="w-full py-1 text-center text-[11px] font-medium text-[#8E8E93] underline-offset-2 hover:underline"
            >
              自訂 Google OAuth Client ID
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGuestStart()}
            className="w-full rounded-[14px] bg-[#767680]/14 py-3 text-[14px] font-semibold text-[#1D1D1F] transition active:scale-[0.98] dark:bg-[#767680]/28 dark:text-white"
          >
            先以本機離線模式開始使用
          </button>
        </div>
      </div>

      <div className="space-y-1.5 text-center text-[11px] text-[#8E8E93]">
        <p>可隨時於「設定 → Google Drive 同步」登入或透過 JSON 匯入舊版帳本</p>
        <p className="flex items-center justify-center gap-3">
          <a href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            私隱權政策
          </a>
          <span>·</span>
          <a href={`${import.meta.env.BASE_URL}terms.html`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            服務條款
          </a>
        </p>
      </div>
    </div>
  );
}

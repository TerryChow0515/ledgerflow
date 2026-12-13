import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudOff,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  disableAppLock,
  enableAppLockPin,
  readAppLockSync,
  verifyAppLockPin,
  type AppLockConfig,
} from '../../lib/app-lock';
import {
  BYOK_PROVIDER_PRESETS,
  readByokAiSettingsSync,
  saveByokAiSettings,
  testByokAiConnection,
  validateByokAiBaseUrl,
  type ByokAiProvider,
} from '../../lib/byok-ai';
import {
  getDriveSyncSnapshot,
  getGoogleClientId,
  saveGoogleClientIdOverride,
  signInWithGoogleAndSync,
  signOutGoogleDrive,
  subscribeDriveSync,
  syncWithGoogleDrive,
  type DriveSyncSnapshot,
} from '../../lib/google-drive';
import {
  checkNativeBiometricAvailability,
  triggerHaptic,
  verifyNativeBiometric,
} from '../../lib/native';

interface SettingsCloudSyncSectionProps {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onAppLockChanged?: (cfg: AppLockConfig | null) => void;
  onLockNow?: () => void;
  onCloudPulled?: () => void;
}

export function SettingsCloudSyncSection({
  showToast,
  setError,
  onAppLockChanged,
  onLockNow,
  onCloudPulled,
}: SettingsCloudSyncSectionProps) {
  // 1. Google Drive 雲端同步狀態
  const [driveSnap, setDriveSnap] = useState<DriveSyncSnapshot>(() => getDriveSyncSnapshot());
  const [clientIdDraft, setClientIdDraft] = useState(() => getGoogleClientId());
  const [showClientIdConfig, setShowClientIdConfig] = useState(() => !getGoogleClientId());
  const [driveBusy, setDriveBusy] = useState(false);

  // 2. 個人 BYOK AI 金鑰設定
  const savedAi = readByokAiSettingsSync();
  const [aiProvider, setAiProvider] = useState<ByokAiProvider>(savedAi?.provider ?? 'openrouter');
  const [aiApiKey, setAiApiKey] = useState(savedAi?.apiKey ?? '');
  const [aiModel, setAiModel] = useState(
    savedAi?.model ?? BYOK_PROVIDER_PRESETS[savedAi?.provider ?? 'openrouter'].defaultModel,
  );
  const [aiBaseUrl, setAiBaseUrl] = useState(
    savedAi?.baseUrl ?? BYOK_PROVIDER_PRESETS[savedAi?.provider ?? 'openrouter'].defaultBaseUrl,
  );
  const [aiConfigured, setAiConfigured] = useState(() => Boolean(savedAi?.apiKey));
  const [aiTesting, setAiTesting] = useState(false);

  // 3. App Lock (Face ID / PIN) 狀態
  const [lockCfg, setLockCfg] = useState<AppLockConfig | null>(() => readAppLockSync());
  const [biometricLabel, setBiometricLabel] = useState<string | null>(null);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [preferBio, setPreferBio] = useState(true);
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [showDisableConfirm, setShowDisableConfirm] = useState(false);
  const [disablePinInput, setDisablePinInput] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);

  useEffect(() => {
    const unsub = subscribeDriveSync(setDriveSnap);
    let active = true;
    void checkNativeBiometricAvailability().then((info) => {
      if (active && info.available) setBiometricLabel(info.label);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  function handleSelectAiProvider(next: ByokAiProvider) {
    setAiProvider(next);
    const preset = BYOK_PROVIDER_PRESETS[next];
    setAiModel(preset.defaultModel);
    setAiBaseUrl(preset.defaultBaseUrl);
  }

  async function handleGoogleSignIn() {
    setError(null);
    const cleanId = clientIdDraft.trim();
    if (!cleanId) {
      setShowClientIdConfig(true);
      setError('請先貼入 Google OAuth Client ID（免費於 Google Cloud Console 建立）');
      return;
    }
    setDriveBusy(true);
    try {
      if (cleanId !== getGoogleClientId()) {
        await saveGoogleClientIdOverride(cleanId);
      }
      await signInWithGoogleAndSync();
      onCloudPulled?.();
      triggerHaptic('success');
      showToast('已登入 Google 並完成雲端帳本同步');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google 登入失敗');
    } finally {
      setDriveBusy(false);
    }
  }

  async function handleManualSync(preferCloud = false) {
    setError(null);
    setDriveBusy(true);
    try {
      const snap = await syncWithGoogleDrive({ interactive: true, preferCloud });
      if (snap.status === 'error') {
        setError(snap.lastError || '同步失敗');
      } else {
        if (preferCloud) onCloudPulled?.();
        triggerHaptic('success');
        showToast(preferCloud ? '已從 Google Drive 拉取最新雲端帳本' : '已完成 Google Drive 雙向同步');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive 同步失敗');
    } finally {
      setDriveBusy(false);
    }
  }

  async function handleSignOutGoogle() {
    await signOutGoogleDrive();
    showToast('已登出 Google（本機帳本資料仍安全保留於此裝置）');
  }

  async function handleSaveAiSettings(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmedKey = aiApiKey.trim();
    if (!trimmedKey) {
      setError('請貼入有效的 API Key，或按「清除金鑰」停用 AI');
      return;
    }
    const preset = BYOK_PROVIDER_PRESETS[aiProvider];
    try {
      const safeBaseUrl = validateByokAiBaseUrl(aiBaseUrl.trim() || preset.defaultBaseUrl);
      await saveByokAiSettings({
        provider: aiProvider,
        apiKey: trimmedKey,
        model: aiModel.trim() || preset.defaultModel,
        baseUrl: safeBaseUrl,
      });
      setAiBaseUrl(safeBaseUrl);
      setAiConfigured(true);
      triggerHaptic('success');
      showToast('已在本機安全儲存個人 AI 金鑰（可立即使用粵語助手與收據 OCR）');
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存 AI 設定失敗');
    }
  }

  async function handleTestAi() {
    setError(null);
    const trimmedKey = aiApiKey.trim();
    if (!trimmedKey) {
      setError('請先填入 API Key 再測試連線');
      return;
    }
    const preset = BYOK_PROVIDER_PRESETS[aiProvider];
    setAiTesting(true);
    try {
      const safeBaseUrl = validateByokAiBaseUrl(aiBaseUrl.trim() || preset.defaultBaseUrl);
      const reply = await testByokAiConnection({
        provider: aiProvider,
        apiKey: trimmedKey,
        model: aiModel.trim() || preset.defaultModel,
        baseUrl: safeBaseUrl,
      });
      triggerHaptic('success');
      showToast(`AI 測試成功：${reply}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 連線測試失敗');
    } finally {
      setAiTesting(false);
    }
  }

  async function handleClearAi() {
    await saveByokAiSettings(null);
    setAiApiKey('');
    setAiConfigured(false);
    showToast('已清除本機 AI 金鑰（純手動記帳與同步不受影響）');
  }

  async function handleSavePin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{4,6}$/.test(pinDraft)) {
      setError('安全密碼須為 4 至 6 位純數字');
      return;
    }
    if (pinDraft !== pinConfirm) {
      setError('兩次輸入的密碼不一致');
      return;
    }
    try {
      const next = await enableAppLockPin(pinDraft, preferBio);
      setLockCfg(next);
      setShowPinSetup(false);
      setPinDraft('');
      setPinConfirm('');
      onAppLockChanged?.(next);
      triggerHaptic('success');
      showToast(biometricLabel ? `已啟用 ${biometricLabel} 與密碼鎖` : '已啟用 App 安全密碼鎖');
    } catch (err) {
      setError(err instanceof Error ? err.message : '啟用密碼鎖失敗');
    }
  }

  async function handleRequestDisableLock() {
    setError(null);
    if (!lockCfg?.enabled) return;
    if (biometricLabel && lockCfg.preferBiometric) {
      const bioOk = await verifyNativeBiometric('驗證身份以關閉智帳通安全密碼鎖');
      if (bioOk) {
        await disableAppLock();
        setLockCfg(null);
        setShowDisableConfirm(false);
        setDisablePinInput('');
        onAppLockChanged?.(null);
        showToast('已關閉 App 安全密碼鎖');
        return;
      }
    }
    setShowDisableConfirm((v) => !v);
    setDisablePinInput('');
  }

  async function handleConfirmDisableLock(e: React.FormEvent) {
    e.preventDefault();
    if (!lockCfg?.enabled) return;
    setError(null);
    setDisableBusy(true);
    try {
      const ok = await verifyAppLockPin(disablePinInput, lockCfg);
      if (!ok) {
        setError('目前密碼不正確，未能關閉安全密碼鎖');
        setDisablePinInput('');
        return;
      }
      await disableAppLock();
      setLockCfg(null);
      setShowDisableConfirm(false);
      setDisablePinInput('');
      onAppLockChanged?.(null);
      showToast('已關閉 App 安全密碼鎖');
    } finally {
      setDisableBusy(false);
    }
  }

  const syncStatusLabel = (() => {
    switch (driveSnap.status) {
      case 'synced':
        return '已與 Google Drive 同步';
      case 'syncing':
        return '正在同步至 Google Drive...';
      case 'offline':
        return '離線中 · 本機已儲存，連線後自動同步';
      case 'needs_reauth':
        return '已記憶帳戶 · 點擊「立即同步」更新授權';
      case 'error':
        return driveSnap.lastError || '同步發生錯誤';
      default:
        return '目前為本機離線模式（未連結 Google Drive）';
    }
  })();

  const formattedSyncTime = driveSnap.lastSyncedAt
    ? new Date(driveSnap.lastSyncedAt).toLocaleString('zh-HK', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="space-y-4">
      {/* 1. Google Drive 私人雲端同步 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                driveSnap.user
                  ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                  : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
              }`}
            >
              {driveSnap.status === 'offline' ? (
                <CloudOff className="h-4.5 w-4.5" />
              ) : (
                <Cloud className="h-4.5 w-4.5" />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                Google Drive 私人雲端同步
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[#8E8E93]">
                {syncStatusLabel}
                {formattedSyncTime ? ` · 上次同步 ${formattedSyncTime}` : ''}
              </p>
            </div>
          </div>

          {driveSnap.user && (
            <button
              type="button"
              onClick={() => void handleSignOutGoogle()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF3B30]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
            >
              <LogOut className="h-3 w-3" />
              登出
            </button>
          )}
        </div>

        {driveSnap.user ? (
          <div className="space-y-2.5 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
            <div className="flex items-center gap-2.5 rounded-2xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]">
              {driveSnap.user.picture ? (
                <img
                  src={driveSnap.user.picture}
                  alt={driveSnap.user.name}
                  className="h-8 w-8 rounded-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#007AFF] text-xs font-bold text-white">
                  {driveSnap.user.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                  {driveSnap.user.name}
                </p>
                <p className="truncate text-[11px] text-[#8E8E93]">{driveSnap.user.email}</p>
              </div>
              {driveSnap.status === 'synced' && (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={driveBusy || driveSnap.status === 'syncing'}
                onClick={() => void handleManualSync(false)}
                className="lf-accent-bg inline-flex items-center justify-center gap-1.5 rounded-[12px] py-2.5 text-[12px] font-semibold transition active:opacity-80 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${driveBusy || driveSnap.status === 'syncing' ? 'animate-spin' : ''}`}
                />
                {driveBusy || driveSnap.status === 'syncing' ? '同步中...' : '立即同步上雲'}
              </button>
              <button
                type="button"
                disabled={driveBusy || driveSnap.status === 'syncing'}
                onClick={() => void handleManualSync(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-[12px] bg-[#767680]/14 py-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
              >
                <CloudDownload className="h-3.5 w-3.5" />
                從雲端拉取覆蓋
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
            {showClientIdConfig && (
              <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/80 p-3 dark:bg-[#2C2C2E]">
                <label className="flex items-center gap-1 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                  <KeyRound className="h-3 w-3" />
                  Google OAuth Client ID
                </label>
                <input
                  type="text"
                  value={clientIdDraft}
                  onChange={(e) => setClientIdDraft(e.target.value)}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                />
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={driveBusy}
                onClick={() => void handleGoogleSignIn()}
                className="lf-accent-bg flex-1 rounded-[12px] py-2.5 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50"
              >
                {driveBusy ? '連接 Google 中...' : '登入 Google 啟用跨裝置同步'}
              </button>
              <button
                type="button"
                onClick={() => setShowClientIdConfig((v) => !v)}
                className="rounded-[12px] bg-[#767680]/14 px-3 py-2.5 text-[11px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                Client ID
              </button>
            </div>
            <p className="text-[11px] text-[#8E8E93]">
              帳本與收據儲存在你 Google Drive 的私人隱藏空間（appDataFolder），零第三方伺服器、不收月費。舊版用戶可於下方「從完整 JSON 備份一鍵還原」直接匯入舊資料。
            </p>
          </div>
        )}
      </section>

      {/* 2. 個人 AI 金鑰（BYOK，選填） */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                個人 AI 金鑰（BYOK · 選填）
              </p>
              <p className="text-[11px] text-[#8E8E93]">
                {aiConfigured
                  ? `已啟用 ${BYOK_PROVIDER_PRESETS[aiProvider].label.split('（')[0]} · 只存於本機`
                  : '不填寫亦可 100% 免費使用手動記帳與同步'}
              </p>
            </div>
          </div>
          {aiConfigured && (
            <span className="shrink-0 rounded-full bg-[#34C759]/14 px-2.5 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
              已啟用
            </span>
          )}
        </div>

        <form onSubmit={(e) => void handleSaveAiSettings(e)} className="space-y-2.5">
          <div className="ios-segmented grid grid-cols-3">
            {(
              [
                { id: 'openrouter', label: 'OpenRouter' },
                { id: 'gemini', label: 'Gemini' },
                { id: 'custom', label: '自訂端點' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectAiProvider(opt.id)}
                className={`py-1.5 text-[11px] font-semibold transition ${
                  aiProvider === opt.id
                    ? 'ios-segmented-item-active'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <p className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 text-[11px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
            {BYOK_PROVIDER_PRESETS[aiProvider].hint}
            <span className="mt-1 block opacity-85">
              私隱提示：僅於你主動提問 AI 助手、掃描收據或選用 AI 讀 PDF 時，瀏覽器會經 HTTPS 直接傳送必要摘要與最近 20 筆紀錄予你所選的供應商。
            </span>
          </p>

          <div className="space-y-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                API Key（只儲存於你的裝置瀏覽器）
              </label>
              <input
                type="password"
                value={aiApiKey}
                onChange={(e) => setAiApiKey(e.target.value)}
                placeholder={
                  aiProvider === 'gemini'
                    ? '貼入 Google AI Studio API Key (AIza... 或 AQ...)'
                    : aiProvider === 'openrouter'
                      ? '貼入 OpenRouter API Key (sk-or-v1-...)'
                      : '貼入 API Key (sk-...)'
                }
                autoComplete="off"
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 font-mono text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>

            <div className="grid grid-cols-1 gap-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                  模型名稱
                </label>
                <input
                  type="text"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                  className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-1.5 font-mono text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                />
              </div>

              {aiProvider === 'custom' && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    Base URL（OpenAI Chat Completions 相容）
                  </label>
                  <input
                    type="url"
                    value={aiBaseUrl}
                    onChange={(e) => setAiBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1/chat/completions"
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-1.5 font-mono text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="submit"
              className="lf-accent-bg flex-1 rounded-[12px] py-2 text-[12px] font-semibold transition active:opacity-80"
            >
              儲存 AI 金鑰
            </button>
            <button
              type="button"
              disabled={aiTesting}
              onClick={() => void handleTestAi()}
              className="rounded-[12px] bg-[#34C759]/14 px-3.5 py-2 text-[12px] font-semibold text-[#248A3D] transition active:opacity-75 disabled:opacity-50 dark:bg-[#30D158]/20 dark:text-[#30D158]"
            >
              {aiTesting ? '測試中...' : '測試連線'}
            </button>
            {aiConfigured && (
              <button
                type="button"
                onClick={() => void handleClearAi()}
                aria-label="清除 AI 金鑰"
                className="flex h-9 w-9 items-center justify-center rounded-[12px] bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </form>
      </section>

      {/* 3. Face ID / 安全密碼鎖 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
              {biometricLabel ? (
                <Fingerprint className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                {biometricLabel ? `${biometricLabel} 與安全密碼鎖` : 'App 本地安全密碼鎖'}
              </p>
              <p className="text-[11px] text-[#8E8E93]">
                {lockCfg?.enabled
                  ? '已啟用 · 開啟或離開背景逾 60 秒自動上鎖'
                  : '防止他人拿起已解鎖手機直接檢視個人帳務'}
              </p>
            </div>
          </div>

          {lockCfg?.enabled ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {onLockNow && (
                <button
                  type="button"
                  onClick={onLockNow}
                  className="lf-accent-soft rounded-full px-2.5 py-1 text-[11px] font-semibold"
                >
                  立即鎖定
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleRequestDisableLock()}
                className="rounded-full bg-[#FF3B30]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
              >
                {showDisableConfirm ? '取消' : '關閉'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowPinSetup((v) => !v)}
              className="lf-accent-soft shrink-0 rounded-full px-3 py-1.5 text-[12px] font-semibold"
            >
              {showPinSetup ? '取消' : '設定密碼鎖'}
            </button>
          )}
        </div>

        {showDisableConfirm && lockCfg?.enabled && (
          <form
            onSubmit={(e) => void handleConfirmDisableLock(e)}
            className="space-y-2 rounded-2xl bg-[#FF3B30]/8 p-3 animate-fade-in dark:bg-[#FF453A]/12"
          >
            <p className="text-[11px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
              請先輸入目前安全密碼以確認關閉密碼鎖：
            </p>
            <div className="flex items-center gap-2">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={disablePinInput}
                onChange={(e) => setDisablePinInput(e.target.value.replace(/\D/g, ''))}
                placeholder="輸入目前 4–6 位密碼"
                className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-white px-3 py-1.5 text-[13px] text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
              />
              <button
                type="submit"
                disabled={disableBusy || disablePinInput.length < 4}
                className="shrink-0 rounded-xl bg-[#FF3B30] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-45 dark:bg-[#FF453A]"
              >
                {disableBusy ? '驗證中...' : '確認關閉'}
              </button>
            </div>
          </form>
        )}

        {showPinSetup && !lockCfg?.enabled && (
          <form
            onSubmit={(e) => void handleSavePin(e)}
            className="space-y-2.5 rounded-2xl bg-[#F2F2F7]/85 p-3 animate-fade-in dark:bg-[#2C2C2E]"
          >
            <div className="grid grid-cols-2 gap-2">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={pinDraft}
                onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, ''))}
                placeholder="4-6 位數字密碼"
                className="rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-[13px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
              />
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={pinConfirm}
                onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, ''))}
                placeholder="再次確認密碼"
                className="rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-[13px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
              />
            </div>
            {biometricLabel && (
              <label className="flex items-center gap-2 text-[12px] text-[#1D1D1F] dark:text-white">
                <input
                  type="checkbox"
                  checked={preferBio}
                  onChange={(e) => setPreferBio(e.target.checked)}
                />
                優先自動呼叫 {biometricLabel} 解鎖
              </label>
            )}
            <button
              type="submit"
              className="lf-accent-bg flex w-full items-center justify-center gap-1 rounded-xl py-2 text-[13px] font-semibold"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              儲存並啟用安全鎖
            </button>
          </form>
        )}
      </section>
    </div>
  );
}

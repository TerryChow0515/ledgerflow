import { useEffect, useState } from 'react';
import { getOcrRoutingMode, OCR_ROUTING_SCHEMES } from '../../lib/ocr-template-learning';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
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
  BYOK_PROVIDER_MODELS,
  BYOK_PROVIDER_PRESETS,
  fetchAvailableByokModels,
  getByokKeyStorageMode,
  hydrateByokAiSettings,
  readByokAiSettingsSync,
  saveByokAiSettings,
  testByokAiConnection,
  validateByokAiBaseUrl,
  type ByokAiProvider,
  type ByokKeyStorageMode,
  type ByokModelOption,
} from '../../lib/byok-ai';
import { readHomeGpuOcrConfig } from '../../lib/home-gpu-ocr';
import {
  disableDriveE2ee,
  enableDriveE2ee,
  getCanonicalOAuthRedirectUri,
  getDriveSyncSnapshot,
  getGoogleClientId,
  preloadGoogleIdentityScript,
  resetDriveCloudData,
  saveGoogleClientIdOverride,
  signInWithGoogleAndSync,
  signInWithGoogleRedirect,
  signOutGoogleDrive,
  subscribeDriveSync,
  syncWithGoogleDrive,
  unlockDriveE2ee,
  type DriveSyncSnapshot,
} from '../../lib/google-drive';
import {
  disableLocalEncryption,
  enableLocalEncryption,
  isLocalEncryptionEnabled,
} from '../../lib/local-data-encryption';
import {
  checkNativeBiometricAvailability,
  isNativeApp,
  triggerHaptic,
  verifyNativeBiometric,
} from '../../lib/native';
import { useUiMode } from '../../lib/ui-mode';

interface SettingsCloudSyncSectionProps {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onAppLockChanged?: (cfg: AppLockConfig | null) => void;
  onLockNow?: () => void;
  onCloudPulled?: () => void;
  onOpenOcrRules?: () => void;
}

export function SettingsCloudSyncSection({
  showToast,
  setError,
  onAppLockChanged,
  onLockNow,
  onCloudPulled,
  onOpenOcrRules,
}: SettingsCloudSyncSectionProps) {
  // 1. Google Drive 雲端同步狀態
  const [driveSnap, setDriveSnap] = useState<DriveSyncSnapshot>(() => getDriveSyncSnapshot());
  const [clientIdDraft, setClientIdDraft] = useState(() => getGoogleClientId());
  const [showClientIdConfig, setShowClientIdConfig] = useState(() => !getGoogleClientId());
  const [driveBusy, setDriveBusy] = useState(false);
  const [e2eePass, setE2eePass] = useState('');
  const [e2eePassConfirm, setE2eePassConfirm] = useState('');
  const [e2eeConfirmAction, setE2eeConfirmAction] = useState<'disable' | 'reset' | null>(null);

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
  const [uiMode] = useUiMode();
  const [aiConfigured, setAiConfigured] = useState(() => Boolean(savedAi?.apiKey));
  const [aiExpanded, setAiExpanded] = useState(() => Boolean(savedAi?.apiKey) || uiMode === 'pro');
  const [aiSessionOnly, setAiSessionOnly] = useState(() => Boolean(savedAi?.sessionOnly));
  const [aiStorageMode, setAiStorageMode] = useState<ByokKeyStorageMode>(() =>
    getByokKeyStorageMode(),
  );
  const [aiTesting, setAiTesting] = useState(false);
  const [liveModelsByProvider, setLiveModelsByProvider] = useState<
    Partial<Record<ByokAiProvider, ByokModelOption[]>>
  >({});
  const [fetchingModels, setFetchingModels] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(() => {
    const initProvider = savedAi?.provider ?? 'openrouter';
    const initModel = savedAi?.model?.trim() ?? '';
    return Boolean(
      initModel && !BYOK_PROVIDER_MODELS[initProvider].some((m) => m.id === initModel),
    );
  });

  useEffect(() => {
    if (uiMode === 'pro') setAiExpanded(true);
  }, [uiMode]);

  // 3. App Lock (Face ID / PIN) 狀態
  const [lockCfg, setLockCfg] = useState<AppLockConfig | null>(() => readAppLockSync());
  const [biometricLabel, setBiometricLabel] = useState<string | null>(null);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [preferBio, setPreferBio] = useState(true);
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [showDisableConfirm, setShowDisableConfirm] = useState(false);
  const [localEncOn, setLocalEncOn] = useState(() => isLocalEncryptionEnabled());
  const [encPinInput, setEncPinInput] = useState('');
  const [encBusy, setEncBusy] = useState(false);
  const [encConfirmMode, setEncConfirmMode] = useState<'enable' | 'disable' | null>(null);
  const [disablePinInput, setDisablePinInput] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);

  useEffect(() => {
    preloadGoogleIdentityScript();
    const unsub = subscribeDriveSync(setDriveSnap);
    let active = true;
    void checkNativeBiometricAvailability().then((info) => {
      if (active && info.available) setBiometricLabel(info.label);
    });
    void hydrateByokAiSettings().then((hydrated) => {
      if (!active || !hydrated) return;
      setAiProvider(hydrated.provider);
      setAiApiKey(hydrated.apiKey);
      setAiModel(hydrated.model);
      setAiBaseUrl(hydrated.baseUrl);
      setAiSessionOnly(Boolean(hydrated.sessionOnly));
      setAiConfigured(Boolean(hydrated.apiKey));
      setAiStorageMode(getByokKeyStorageMode());
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  function syncFromHomeGpuOcrConfig(showMessage = false) {
    const gpuCfg = readHomeGpuOcrConfig();
    if (!gpuCfg) return false;
    const clean = gpuCfg.baseUrl.replace(/\/+$/, '');
    const normalizedEndpoint = clean.endsWith('/chat/completions')
      ? clean
      : clean.endsWith('/v1')
        ? `${clean}/chat/completions`
        : `${clean}/v1/chat/completions`;
    setAiBaseUrl(normalizedEndpoint);
    if (gpuCfg.apiToken) setAiApiKey(gpuCfg.apiToken);
    if (gpuCfg.model) setAiModel(gpuCfg.model);
    if (showMessage) {
      showToast('已從「屋企 GPU 讀單」同步網址、權杖與模型');
    }
    return true;
  }

  function handleSelectAiProvider(next: ByokAiProvider) {
    setAiProvider(next);
    const preset = BYOK_PROVIDER_PRESETS[next];
    setAiModel(preset.defaultModel);
    setAiBaseUrl(preset.defaultBaseUrl);
    setCustomModelMode(false);
    if (next === 'home_gpu') {
      syncFromHomeGpuOcrConfig(false);
    }
  }

  async function handleFetchModels() {
    if (fetchingModels) return;
    setError(null);
    setFetchingModels(true);
    try {
      const list = await fetchAvailableByokModels(aiProvider, aiApiKey, aiBaseUrl);
      setLiveModelsByProvider((prev) => ({ ...prev, [aiProvider]: list }));
      showToast(`已更新 ${BYOK_PROVIDER_PRESETS[aiProvider].label.split('（')[0]} 模型清單（共 ${list.length} 個）`);
    } catch {
      setError('未能更新線上模型清單，已保留推薦模型');
    } finally {
      setFetchingModels(false);
    }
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
      if (snap.status === 'error' || snap.status === 'needs_passphrase') {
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

  async function runE2eeAction(task: () => Promise<string>) {
    setError(null);
    setDriveBusy(true);
    try {
      const message = await task();
      setE2eePass('');
      setE2eePassConfirm('');
      setE2eeConfirmAction(null);
      onCloudPulled?.();
      triggerHaptic('success');
      showToast(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步加密操作失敗');
    } finally {
      setDriveBusy(false);
    }
  }

  function handleEnableE2ee(e: React.FormEvent) {
    e.preventDefault();
    if (e2eePass !== e2eePassConfirm) {
      setError('兩次輸入的同步密碼不一致');
      return;
    }
    void runE2eeAction(async () => {
      const { failedFiles } = await enableDriveE2ee(e2eePass);
      return failedFiles > 0
        ? `已啟用加密，但有 ${failedFiles} 個舊雲端檔案未能加密，請再按「立即同步上雲」重試`
        : '已啟用端對端加密，雲端帳本與收據已全部加密';
    });
  }

  function handleUnlockE2ee(e: React.FormEvent) {
    e.preventDefault();
    void runE2eeAction(async () => {
      await unlockDriveE2ee(e2eePass);
      return '已解鎖並同步加密帳本';
    });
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
      const safeBaseUrl = validateByokAiBaseUrl(aiBaseUrl.trim() || preset.defaultBaseUrl, {
        allowLan: aiProvider === 'home_gpu',
      });
      await saveByokAiSettings({
        provider: aiProvider,
        apiKey: trimmedKey,
        model: aiModel.trim() || preset.defaultModel,
        baseUrl: safeBaseUrl,
        sessionOnly: !isNativeApp() && aiSessionOnly,
      });
      setAiBaseUrl(safeBaseUrl);
      setAiConfigured(true);
      setAiStorageMode(getByokKeyStorageMode());
      triggerHaptic('success');
      showToast(
        !isNativeApp() && aiSessionOnly
          ? '已於本次工作階段記憶體載入 AI 金鑰（不寫入磁碟）'
          : '已在本機安全儲存個人 AI 金鑰（可立即使用粵語助手與收據 OCR）',
      );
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
      const safeBaseUrl = validateByokAiBaseUrl(aiBaseUrl.trim() || preset.defaultBaseUrl, {
        allowLan: aiProvider === 'home_gpu',
      });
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
    setAiStorageMode('none');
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
    // 本機資料已加密時必須輸入密碼才能先解密還原，不可只靠 Face ID 關閉
    if (biometricLabel && lockCfg.preferBiometric && !localEncOn) {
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
      if (localEncOn) {
        try {
          await disableLocalEncryption(disablePinInput);
          setLocalEncOn(false);
        } catch (err) {
          setError(err instanceof Error ? `未能還原加密資料，已保留密碼鎖：${err.message}` : '未能還原加密資料，已保留密碼鎖');
          return;
        }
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

  async function handleConfirmLocalEncryption(e: React.FormEvent) {
    e.preventDefault();
    if (!lockCfg?.enabled || !encConfirmMode) return;
    setError(null);
    setEncBusy(true);
    try {
      if (!(await verifyAppLockPin(encPinInput, lockCfg))) {
        setError('目前密碼不正確');
        setEncPinInput('');
        return;
      }
      if (encConfirmMode === 'enable') {
        await enableLocalEncryption(encPinInput, {
          rememberForBiometric: Boolean(biometricLabel && lockCfg.preferBiometric),
        });
        setLocalEncOn(true);
        showToast('已加密本機帳本與收據');
      } else {
        await disableLocalEncryption(encPinInput);
        setLocalEncOn(false);
        showToast('已停用本機資料加密');
      }
      triggerHaptic('success');
      setEncConfirmMode(null);
      setEncPinInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '本機資料加密操作失敗');
    } finally {
      setEncBusy(false);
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
      case 'needs_passphrase':
        return '雲端帳本已加密 · 請輸入同步密碼解鎖';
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

            <div className="space-y-2 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
              <div className="flex items-center gap-1.5">
                <ShieldCheck
                  className={`h-4 w-4 ${
                    driveSnap.e2ee === 'unlocked'
                      ? 'text-[#34C759] dark:text-[#30D158]'
                      : driveSnap.e2ee === 'locked'
                        ? 'text-[#FF9500] dark:text-[#FF9F0A]'
                        : 'text-[#8E8E93]'
                  }`}
                />
                <p className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                  端對端加密（AES-256-GCM）
                  {driveSnap.e2ee === 'unlocked' ? ' · 已啟用' : driveSnap.e2ee === 'locked' ? ' · 待解鎖' : ' · 未啟用'}
                </p>
              </div>

              {driveSnap.e2ee === 'off' && (
                <form onSubmit={handleEnableE2ee} className="space-y-2">
                  <p className="text-[11px] leading-relaxed text-[#8E8E93]">
                    以同步密碼在本機加密帳本與收據後才上傳，Google 與任何人都無法讀取內容。
                    <strong className="font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                      同步密碼無法找回
                    </strong>
                    ，忘記只能清空雲端後以本機資料重新上傳；新裝置需輸入同一密碼才能同步。
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={e2eePass}
                      onChange={(e) => setE2eePass(e.target.value)}
                      placeholder="同步密碼（8 字元或以上）"
                      className="rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={e2eePassConfirm}
                      onChange={(e) => setE2eePassConfirm(e.target.value)}
                      placeholder="再輸入一次"
                      className="rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={driveBusy || e2eePass.length < 8}
                    className="lf-accent-bg w-full rounded-[12px] py-2 text-[12px] font-semibold transition active:opacity-80 disabled:opacity-50"
                  >
                    {driveBusy ? '加密處理中...' : '啟用端對端加密'}
                  </button>
                </form>
              )}

              {driveSnap.e2ee === 'locked' && (
                <form onSubmit={handleUnlockE2ee} className="space-y-2">
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={e2eePass}
                    onChange={(e) => setE2eePass(e.target.value)}
                    placeholder="輸入同步密碼"
                    className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={driveBusy || !e2eePass}
                    className="lf-accent-bg w-full rounded-[12px] py-2 text-[12px] font-semibold transition active:opacity-80 disabled:opacity-50"
                  >
                    {driveBusy ? '解鎖中...' : '解鎖並同步'}
                  </button>
                </form>
              )}

              {driveSnap.e2ee !== 'off' && (
                <div className="space-y-1.5">
                  {e2eeConfirmAction === null ? (
                    <div className="flex flex-wrap gap-2">
                      {driveSnap.e2ee === 'unlocked' && (
                        <button
                          type="button"
                          disabled={driveBusy}
                          onClick={() => setE2eeConfirmAction('disable')}
                          className="rounded-full bg-[#767680]/14 px-3 py-1 text-[11px] font-semibold text-[#6E6E73] disabled:opacity-50 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
                        >
                          停用加密
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={driveBusy}
                        onClick={() => setE2eeConfirmAction('reset')}
                        className="rounded-full bg-[#FF3B30]/12 px-3 py-1 text-[11px] font-semibold text-[#FF3B30] disabled:opacity-50 dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                      >
                        忘記密碼？清空雲端重設
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5 rounded-xl bg-[#FF3B30]/8 p-2.5 dark:bg-[#FF453A]/14">
                      <p className="text-[11px] leading-relaxed text-[#FF3B30] dark:text-[#FF453A]">
                        {e2eeConfirmAction === 'disable'
                          ? '停用後雲端帳本與收據會還原為未加密狀態，確定？'
                          : '會刪除 Google Drive 上所有 LedgerFlow 雲端檔案，並以此裝置資料重新上傳（其他裝置未同步的資料會遺失），確定？'}
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={driveBusy}
                          onClick={() =>
                            void runE2eeAction(async () => {
                              if (e2eeConfirmAction === 'disable') {
                                await disableDriveE2ee();
                                return '已停用端對端加密';
                              }
                              await resetDriveCloudData();
                              return '已清空雲端並以本機資料重新同步，可重新啟用加密';
                            })
                          }
                          className="rounded-full bg-[#FF3B30] px-3 py-1 text-[11px] font-semibold text-white disabled:opacity-50 dark:bg-[#FF453A]"
                        >
                          {driveBusy ? '處理中...' : '確定'}
                        </button>
                        <button
                          type="button"
                          disabled={driveBusy}
                          onClick={() => setE2eeConfirmAction(null)}
                          className="rounded-full bg-[#767680]/14 px-3 py-1 text-[11px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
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
                <p className="text-[10px] leading-relaxed text-[#8E8E93]">
                  如使用「跳轉授權」，須喺 Google Cloud Console「已授權的重新導向 URI」加入：
                  <span className="mt-0.5 block break-all font-mono text-[#6E6E73] dark:text-[#AEAEB2]">
                    {getCanonicalOAuthRedirectUri() ?? 'https://terrychow0515.github.io/ledgerflow/'}
                  </span>
                </p>
              </div>
            )}

            <div className="space-y-2">
              {driveSnap.status === 'error' && driveSnap.lastError && (
                <div className="rounded-xl bg-[#FF3B30]/10 px-3 py-2 text-[11px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/16 dark:text-[#FF453A]">
                  {driveSnap.lastError}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={driveBusy}
                  onClick={() => void handleGoogleSignIn()}
                  className="lf-accent-bg flex-1 rounded-[12px] py-2.5 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50"
                >
                  {driveBusy
                    ? '連接 Google 中...'
                    : driveSnap.status === 'error'
                      ? '重試 Google 授權'
                      : '登入 Google 啟用跨裝置同步'}
                </button>
                <button
                  type="button"
                  disabled={driveBusy}
                  onClick={() => {
                    setError(null);
                    try {
                      signInWithGoogleRedirect();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : '無法啟動跳轉授權');
                    }
                  }}
                  title="改用全頁跳轉授權（手機 Safari / PWA 推薦）"
                  className="shrink-0 rounded-[12px] bg-[#767680]/14 px-2.5 py-2.5 text-[11px] font-semibold text-[#1D1D1F] transition active:opacity-75 disabled:opacity-50 dark:bg-[#767680]/28 dark:text-white"
                >
                  跳轉授權
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowClientIdConfig((v) => !v)}
                className="rounded-[12px] bg-[#767680]/14 px-3 py-2.5 text-[11px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                Client ID
              </button>
            </div>
            <p className="text-[11px] text-[#8E8E93]">
              帳本與收據儲存在你 Google Drive 的私人隱藏空間（appDataFolder），零第三方伺服器、不收月費。舊版用戶可於上方「匯入與備份 → 從完整 JSON 備份一鍵還原」直接匯入舊資料。
            </p>
          </div>
        )}
      </section>

      {/* 2. 個人 AI 金鑰（BYOK，選填；精簡模式未設定時預設收合，點擊即可展開） */}
      <section className="ios-card space-y-3 p-4">
        <button
          type="button"
          onClick={() => setAiExpanded((v) => !v)}
          aria-expanded={aiExpanded}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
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
          <div className="flex shrink-0 items-center gap-1.5">
            {aiConfigured && (
              <span
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                  aiStorageMode === 'keychain' ||
                  aiStorageMode === 'local_encrypted' ||
                  aiStorageMode === 'session_only'
                    ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                    : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                }`}
              >
                {aiStorageMode === 'keychain'
                  ? '系統 Keychain'
                  : aiStorageMode === 'local_encrypted'
                    ? 'AES-GCM 加密'
                    : aiStorageMode === 'session_only'
                      ? '僅本次工作階段'
                      : '本機儲存'}
              </span>
            )}
            {aiExpanded ? (
              <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
            ) : (
              <ChevronDown className="h-4 w-4 text-[#8E8E93]" />
            )}
          </div>
        </button>

        {aiExpanded && (
        <form onSubmit={(e) => void handleSaveAiSettings(e)} className="space-y-2.5 animate-fade-in">
          <div className="ios-segmented grid grid-cols-2 gap-0.5 sm:grid-cols-4">
            {(
              [
                { id: 'openrouter', label: 'OpenRouter' },
                { id: 'gemini', label: 'Gemini' },
                { id: 'home_gpu', label: '屋企 GPU' },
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

          {aiProvider === 'gemini' && (
            <div className="rounded-xl border border-[#FF9500]/35 bg-[#FF9500]/12 px-3 py-2 text-[11px] font-semibold leading-relaxed text-[#C93400] dark:border-[#FF9F0A]/35 dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
              香港網絡提示：Google Gemini 官方 API 限制香港 IP 直連（未開 VPN 會連線失敗）；香港用戶推薦點選左方「OpenRouter」免 VPN 直連。
            </div>
          )}

          <p className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 text-[11px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
            {BYOK_PROVIDER_PRESETS[aiProvider].hint}
            <span className="mt-1 block opacity-85">
              私隱與傳送範圍披露：僅於你主動提問 AI 助手時，瀏覽器會經 HTTPS 直連所選供應商，傳送「本週期收支摘要＋最近 20 筆日期、金額、分類與本機去敏商戶名（預設不傳備註）」。你可於 AI 助手視窗內隨時預覽傳送內容並勾選剔除商戶名或備註。
            </span>
            <span className="mt-1 block opacity-80">
              Apple AI（Apple Intelligence）提示：Safari／PWA 瀏覽器無法直接呼叫 Apple 原生模型；待封版轉成 SideStore 原生 .ipa 後可免 Key 接入。
            </span>
          </p>

          <div className="space-y-2">
            {aiProvider === 'home_gpu' && readHomeGpuOcrConfig() && (
              <button
                type="button"
                onClick={() => syncFromHomeGpuOcrConfig(true)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#007AFF]/10 px-3 py-2 text-[11px] font-semibold text-[#007AFF] transition active:opacity-80 dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
              >
                <RefreshCw className="h-3 w-3" />
                同步自「屋企 GPU 讀單」設定
              </button>
            )}
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                {aiProvider === 'home_gpu'
                  ? '屋企 GPU 存取權杖 OCR_API_TOKEN（只存於本機）'
                  : isNativeApp()
                    ? 'API Key（存於系統鑰匙圈 Keychain，不會同步或匯出）'
                    : localEncOn
                      ? 'API Key（已由本機 PIN AES-GCM 靜態加密封裝，不會同步或匯出）'
                      : aiSessionOnly
                        ? 'API Key（僅存於本次分頁記憶體，關閉後自動清除）'
                        : 'API Key（存於本機瀏覽器，不會同步或匯出；建議勾選下方工作階段模式或啟用本機 PIN 加密）'}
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
                      : aiProvider === 'home_gpu'
                        ? '貼入屋企 GPU OCR_API_TOKEN'
                        : '貼入 API Key (sk-...)'
                }
                autoComplete="off"
                className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 font-mono text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
              {!isNativeApp() && (
                <label className="mt-2 flex cursor-pointer items-center gap-2 rounded-xl bg-[#F2F2F7]/70 px-2.5 py-2 text-[11px] font-medium text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#E5E5EA]">
                  <input
                    type="checkbox"
                    checked={aiSessionOnly}
                    onChange={(e) => setAiSessionOnly(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[#007AFF]"
                  />
                  <span>僅本次工作階段記住 API Key（不寫入磁碟，適合共用電腦）</span>
                </label>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2">
              {(() => {
                const curatedModels = BYOK_PROVIDER_MODELS[aiProvider];
                const extraLiveModels = (liveModelsByProvider[aiProvider] ?? []).filter(
                  (m) => !curatedModels.some((c) => c.id === m.id),
                );
                const isKnownModel =
                  curatedModels.some((m) => m.id === aiModel) ||
                  extraLiveModels.some((m) => m.id === aiModel);
                const selectValue = customModelMode || !isKnownModel ? '__custom__' : aiModel;

                return (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                        AI 模型
                      </label>
                      <button
                        type="button"
                        disabled={fetchingModels}
                        onClick={() => void handleFetchModels()}
                        className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] transition active:opacity-75 disabled:opacity-50 dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
                      >
                        <RefreshCw className={`h-2.5 w-2.5 ${fetchingModels ? 'animate-spin' : ''}`} />
                        {fetchingModels ? '載入中...' : '更新清單'}
                      </button>
                    </div>
                    <select
                      aria-label="選擇 AI 模型"
                      value={selectValue}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setCustomModelMode(true);
                        } else {
                          setCustomModelMode(false);
                          setAiModel(val);
                        }
                      }}
                      className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-2 text-[12px] font-medium text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
                    >
                      <optgroup label="推薦模型">
                        {curatedModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </optgroup>
                      {extraLiveModels.length > 0 && (
                        <optgroup label="線上可用模型">
                          {extraLiveModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <option value="__custom__">自訂輸入其他模型 ID...</option>
                    </select>
                    {selectValue === '__custom__' && (
                      <input
                        type="text"
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                        placeholder="例如 google/gemini-3.5-flash-lite"
                        className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7]/60 px-3 py-1.5 font-mono text-[12px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
                      />
                    )}
                  </div>
                );
              })()}

              {(aiProvider === 'custom' || aiProvider === 'home_gpu') && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    {aiProvider === 'home_gpu'
                      ? '屋企 GPU 端點網址（Cloudflare 通道或區網）'
                      : 'Base URL（OpenAI Chat Completions 相容）'}
                  </label>
                  <input
                    type="url"
                    value={aiBaseUrl}
                    onChange={(e) => setAiBaseUrl(e.target.value)}
                    placeholder={
                      aiProvider === 'home_gpu'
                        ? 'https://ledgerflow-ocr-relay.terry-hk-app.workers.dev/v1/chat/completions'
                        : 'https://api.openai.com/v1/chat/completions'
                    }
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
        )}
      </section>

      {/* 2.5 精簡入口：收據讀單與自動規則（統一收斂至「自動規則與收據讀單」子頁，減少主設定頁雜亂感） */}
      {onOpenOcrRules && (() => {
        const activeMode = getOcrRoutingMode();
        const activeLabel =
          OCR_ROUTING_SCHEMES.find((s) => s.value === activeMode)?.shortLabel ?? '智慧分級';
        return (
          <button
            type="button"
            onClick={onOpenOcrRules}
            className="ios-card flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition active:scale-[0.99]"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                  收據讀單與自動規則
                </p>
                <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
                  目前：{activeLabel} · 商戶分類、離線與進階自架設定
                </p>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#8E8E93]" />
          </button>
        );
      })()}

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

        {lockCfg?.enabled && (
          <div className="space-y-2 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                  加密本機帳本與收據（AES-256-GCM）
                  {localEncOn ? ' · 已啟用' : ' · 未啟用'}
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[#8E8E93]">
                  {localEncOn
                    ? '裝置儲存空間內的帳本與收據已加密，沒有安全密碼無法讀取。'
                    : '以安全密碼加密裝置內的帳本與收據，防止他人從裝置檔案或備份直接讀取。'}
                </p>
              </div>
              <button
                type="button"
                disabled={encBusy}
                onClick={() => {
                  setEncPinInput('');
                  setEncConfirmMode((m) => (m ? null : localEncOn ? 'disable' : 'enable'));
                }}
                className="lf-accent-soft shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
              >
                {encConfirmMode ? '取消' : localEncOn ? '停用' : '啟用'}
              </button>
            </div>

            {encConfirmMode && (
              <form onSubmit={(e) => void handleConfirmLocalEncryption(e)} className="space-y-2">
                {encConfirmMode === 'enable' && (
                  <p className="text-[11px] leading-relaxed text-[#FF3B30] dark:text-[#FF453A]">
                    安全密碼無法找回，忘記密碼會令裝置內資料永久無法讀取（只能靠 Google Drive 同步或 JSON 備份還原）。密碼只有 4–6 位數字，強度有限，建議同時設定裝置鎖屏密碼並定期匯出備份。
                  </p>
                )}
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={encPinInput}
                    onChange={(e) => setEncPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="輸入目前安全密碼確認"
                    className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-white px-3 py-1.5 text-[13px] text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={encBusy || encPinInput.length < 4}
                    className="lf-accent-bg shrink-0 rounded-xl px-3 py-1.5 text-[12px] font-semibold disabled:opacity-45"
                  >
                    {encBusy ? '處理中...' : encConfirmMode === 'enable' ? '確認加密' : '確認停用'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {showPinSetup && !lockCfg?.enabled && (
          <form
            onSubmit={(e) => void handleSavePin(e)}
            className="space-y-2.5 rounded-2xl bg-[#F2F2F7]/85 p-3 animate-fade-in dark:bg-[#2C2C2E]"
          >
            <p className="text-[11px] text-[#8E8E93]">
              安全密碼只用於擋住畫面；啟用後可另外開啟「加密本機帳本與收據」。如裝置遺失，請同時設定裝置鎖屏密碼。
            </p>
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

import { useEffect, useState } from 'react';
import {
  BellRing,
  Check,
  Copy,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { DeviceTokenDto, PairDeviceResponseDto, PushStatusDto } from '@ledgerflow/shared';
import { api } from '../../lib/api';
import {
  disableAppLock,
  enableAppLockPin,
  readAppLockSync,
  type AppLockConfig,
} from '../../lib/app-lock';
import {
  checkNativeBiometricAvailability,
  isNativeApp,
  triggerHaptic,
} from '../../lib/native';
import { clearNativeAuth, getNativeAuthSync } from '../../lib/native-auth';
import {
  getActivePushSubscription,
  isWebPushSupported,
  subscribeWebPush,
  unsubscribeWebPush,
} from '../../lib/push-client';

interface SettingsNativeAndPushSectionProps {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onAppLockChanged?: (cfg: AppLockConfig | null) => void;
  onLockNow?: () => void;
  onNativeUnpaired?: () => void;
}

export function SettingsNativeAndPushSection({
  showToast,
  setError,
  onAppLockChanged,
  onLockNow,
  onNativeUnpaired,
}: SettingsNativeAndPushSectionProps) {
  const native = isNativeApp();
  const nativeCreds = getNativeAuthSync();

  // 1. Web Push 狀態
  const [pushStatus, setPushStatus] = useState<PushStatusDto | null>(null);
  const [browserSubscribed, setBrowserSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  // 2. App Lock (Face ID / PIN) 狀態
  const [lockCfg, setLockCfg] = useState<AppLockConfig | null>(() => readAppLockSync());
  const [biometricLabel, setBiometricLabel] = useState<string | null>(null);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [preferBio, setPreferBio] = useState(true);
  const [showPinSetup, setShowPinSetup] = useState(false);

  // 3. 原生裝置配對清單
  const [devices, setDevices] = useState<DeviceTokenDto[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [deviceName, setDeviceName] = useState('我的 iPhone');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [latestPairing, setLatestPairing] = useState<PairDeviceResponseDto | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    let active = true;
    void checkNativeBiometricAvailability().then((info) => {
      if (active && info.available) setBiometricLabel(info.label);
    });

    if (!native) {
      void Promise.all([
        api.getPushStatus().catch(() => null),
        getActivePushSubscription().catch(() => null),
      ]).then(([status, sub]) => {
        if (!active) return;
        if (status) setPushStatus(status);
        setBrowserSubscribed(Boolean(sub));
      });
    }

    setLoadingDevices(true);
    void api
      .listDevices()
      .then((res) => {
        if (active) setDevices(res.devices);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingDevices(false);
      });

    return () => {
      active = false;
    };
  }, [native]);

  async function handleToggleWebPush() {
    setError(null);
    setPushBusy(true);
    try {
      if (browserSubscribed) {
        await unsubscribeWebPush();
        setBrowserSubscribed(false);
        const status = await api.getPushStatus().catch(() => null);
        if (status) setPushStatus(status);
        showToast('已取消本裝置的 Web Push 背景推播');
      } else {
        const status = pushStatus ?? (await api.getPushStatus());
        setPushStatus(status);
        if (!status.configured || !status.publicKey) {
          throw new Error('伺服器尚未完成 VAPID 推播金鑰設定');
        }
        await subscribeWebPush(status.publicKey);
        setBrowserSubscribed(true);
        const refreshed = await api.getPushStatus().catch(() => null);
        if (refreshed) setPushStatus(refreshed);
        showToast('已啟用真背景推播！關閉瀏覽器亦會於每日 09:00 提醒');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '切換推播訂閱失敗');
    } finally {
      setPushBusy(false);
    }
  }

  async function handleTestWebPush() {
    setError(null);
    setPushBusy(true);
    try {
      const res = await api.sendTestPush();
      showToast(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : '發送測試推播失敗');
    } finally {
      setPushBusy(false);
    }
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

  async function handleDisableLock() {
    await disableAppLock();
    setLockCfg(null);
    onAppLockChanged?.(null);
    showToast('已關閉 App 安全密碼鎖');
  }

  async function handlePairNewDevice() {
    setError(null);
    const trimmed = deviceName.trim() || '我的 iPhone';
    setPairingBusy(true);
    try {
      const res = await api.pairDevice({ name: trimmed, platform: 'ios' });
      setLatestPairing(res);
      setDevices((prev) => [res.device, ...prev]);
      showToast(`已產生「${trimmed}」配對碼（只顯示一次，請立即複製）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '產生配對碼失敗');
    } finally {
      setPairingBusy(false);
    }
  }

  async function handleCopyPairingCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
      showToast('已複製配對碼，請直接貼入 iPhone 原生 App');
    } catch {
      setError('無法自動複製，請手動長按全選複製');
    }
  }

  async function handleRevokeDevice(dev: DeviceTokenDto) {
    setError(null);
    try {
      const res = await api.revokeDevice(dev.id);
      setDevices((prev) => prev.map((d) => (d.id === dev.id ? res.device : d)));
      showToast(`已即時撤銷「${dev.name}」的存取權杖`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤銷裝置權杖失敗');
    }
  }

  async function handleUnpairThisNativeDevice() {
    await clearNativeAuth();
    showToast('已解除此裝置配對');
    onNativeUnpaired?.();
  }

  const activeDevices = devices.filter((d) => !d.revokedAt);

  return (
    <div className="space-y-4">
      {/* 1. 真背景推播通知（Web Push + Worker Cron / 原生 iOS 本地通知） */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
              <BellRing className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                {native ? '原生 iOS 離線本地排程通知' : '背景推播通知（Web Push + Cron）'}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[#8E8E93]">
                {native
                  ? '開啟上方「每日待辦提醒通知」後，即使 iPhone 離線或關閉 App，系統仍會於每日 09:00 準時提醒。'
                  : '由 Cloudflare Worker 每日香港時間 09:00 自動執行固定開支檢查並加密推播，關閉瀏覽器亦能接收。'}
              </p>
            </div>
          </div>
        </div>

        {!native && (
          <div className="space-y-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
            {!isWebPushSupported() ? (
              <p className="rounded-xl bg-[#FF9500]/12 px-3 py-2 text-[11px] text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
                目前瀏覽器未啟用 Web Push。iPhone 用戶請先以 Safari 點「分享 → 加入主畫面」，再由主畫面圖示開啟即可啟用真背景推播。
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={() => void handleToggleWebPush()}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                    browserSubscribed
                      ? 'bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
                      : 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                  }`}
                >
                  <BellRing className="h-3.5 w-3.5" />
                  {pushBusy
                    ? '處理中...'
                    : browserSubscribed
                      ? '取消背景推播'
                      : '立即啟用背景推播'}
                </button>

                {browserSubscribed && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={() => void handleTestWebPush()}
                    className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-3 py-2 text-[12px] font-semibold text-[#248A3D] transition active:scale-95 disabled:opacity-50 dark:bg-[#30D158]/20 dark:text-[#30D158]"
                  >
                    <Send className="h-3.5 w-3.5" />
                    發送測試推播
                  </button>
                )}

                {pushStatus && (
                  <span className="ml-auto text-[11px] text-[#8E8E93]">
                    已訂閱裝置：{pushStatus.subscriptionCount} 部
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 2. Face ID / 安全密碼鎖 */}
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
                  className="rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                >
                  立即鎖定
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleDisableLock()}
                className="rounded-full bg-[#FF3B30]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
              >
                關閉
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowPinSetup((v) => !v)}
              className="shrink-0 rounded-full bg-[#007AFF]/12 px-3 py-1.5 text-[12px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
            >
              {showPinSetup ? '取消' : '設定密碼鎖'}
            </button>
          )}
        </div>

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
              className="flex w-full items-center justify-center gap-1 rounded-xl bg-[#007AFF] py-2 text-[13px] font-semibold text-white dark:bg-[#0A84FF]"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              儲存並啟用安全鎖
            </button>
          </form>
        )}
      </section>

      {/* 3. 原生 iPhone App 配對與裝置管理 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
              <Smartphone className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                原生 iOS App 裝置配對
              </p>
              <p className="text-[11px] text-[#8E8E93]">
                {native
                  ? `目前已連線至 ${nativeCreds?.apiBaseUrl ?? '雲端 API'}`
                  : '為 iPhone 原生 App 產生 256-bit 獨立安全權杖，離線秒開免 302 重導向'}
              </p>
            </div>
          </div>
          {native && (
            <button
              type="button"
              onClick={() => void handleUnpairThisNativeDevice()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF3B30]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
            >
              <LogOut className="h-3 w-3" />
              解除配對
            </button>
          )}
        </div>

        {/* 產生新配對碼 */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            maxLength={60}
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            placeholder="裝置名稱（例如 Terry 的 iPhone）"
            className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/70 px-3 py-2 text-[13px] text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          />
          <button
            type="button"
            disabled={pairingBusy}
            onClick={() => void handlePairNewDevice()}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#007AFF] px-3.5 py-2 text-[12px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            <Plus className="h-3.5 w-3.5" />
            {pairingBusy ? '產生中...' : '產生配對碼'}
          </button>
        </div>

        {latestPairing && (
          <div className="space-y-2 rounded-2xl border border-[#34C759]/30 bg-[#34C759]/10 p-3 animate-fade-in dark:border-[#30D158]/35 dark:bg-[#30D158]/14">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                <KeyRound className="h-3.5 w-3.5" />
                「{latestPairing.device.name}」配對碼（僅顯示一次）
              </span>
              <button
                type="button"
                onClick={() => void handleCopyPairingCode(latestPairing.pairingCode)}
                className="inline-flex items-center gap-1 rounded-full bg-[#34C759] px-2.5 py-1 text-[11px] font-semibold text-white dark:bg-[#30D158]"
              >
                {copiedCode ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedCode ? '已複製' : '複製配對碼'}
              </button>
            </div>
            <p className="break-all rounded-xl bg-white/85 px-2.5 py-2 font-mono text-[11px] text-[#1D1D1F] select-all dark:bg-[#1C1C1E] dark:text-white">
              {latestPairing.pairingCode}
            </p>
            <p className="text-[10px] text-[#6E6E73] dark:text-[#AEAEB2]">
              打開 iPhone 上的「智帳通」原生 App 並貼上此配對碼即可完成連線。
            </p>
          </div>
        )}

        {/* 已配對裝置清單 */}
        {loadingDevices ? (
          <p className="text-center text-[11px] text-[#8E8E93]">載入已配對裝置中...</p>
        ) : activeDevices.length > 0 ? (
          <div className="divide-y divide-black/[0.06] overflow-hidden rounded-2xl bg-[#F2F2F7]/75 dark:divide-white/[0.08] dark:bg-[#2C2C2E]/80">
            {activeDevices.map((dev) => (
              <div key={dev.id} className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                    {dev.name}
                    <span className="ml-1.5 rounded-md bg-[#007AFF]/10 px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                      {dev.platform}
                    </span>
                  </p>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-[#8E8E93]">
                    {dev.tokenPrefix}
                    {dev.lastUsedAt ? ` · 最近連線 ${dev.lastUsedAt.slice(0, 10)}` : ' · 尚未連線'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRevokeDevice(dev)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF3B30]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                >
                  <Trash2 className="h-3 w-3" />
                  撤銷
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-[#8E8E93]">
            目前尚未配對原生裝置。安裝 iOS `.ipa` 後按上方「產生配對碼」即可連線。
          </p>
        )}
      </section>
    </div>
  );
}

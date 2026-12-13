import { useState } from 'react';
import { Check, Copy, Play, RefreshCw, ShieldCheck, Smartphone, Zap } from 'lucide-react';
import {
  getOrCreateShortcutToken,
  processShortcutAutoEntryUrl,
  regenerateShortcutToken,
} from '../../lib/shortcut-auto-entry';
import { triggerHaptic } from '../../lib/native';

export function SettingsShortcutWizardPanel({
  showToast,
  setError,
  onAutoEntryCreated,
}: {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onAutoEntryCreated: () => void;
}) {
  const [token, setToken] = useState<string>(() => getOrCreateShortcutToken());
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState(false);

  const origin =
    typeof window !== 'undefined' && window.location.origin.startsWith('http')
      ? window.location.origin
      : 'https://ledgerflow-hk.pages.dev';

  const shortcutTemplateUrl = `${origin}/?auto=1&token=${token}&merchant=商戶名稱&amount=交易金額&card=卡片名稱`;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(shortcutTemplateUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      showToast('已複製含安全權杖的 Apple Pay 捷徑網址範本');
    } catch {
      setError('無法自動複製，請手動長按複製下方網址');
    }
  }

  function handleRotateToken() {
    const next = regenerateShortcutToken();
    setToken(next);
    showToast('已重設本機捷徑安全權杖，請同步更新 iPhone 捷徑內的網址');
  }

  async function handleSimulateTest() {
    setError(null);
    setTesting(true);
    try {
      const res = await processShortcutAutoEntryUrl(
        `?auto=1&token=${encodeURIComponent(token)}&merchant=${encodeURIComponent('7-Eleven (Apple Pay 測試)')}&amount=24.50&card=${encodeURIComponent('信用卡')}&dedupe=test_${Date.now()}`,
      );
      if (res) {
        triggerHaptic('success');
        showToast(res.summaryText);
        onAutoEntryCreated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '測試自動入帳失敗');
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center gap-2.5">
          <span className="lf-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
            <Zap className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              Apple Pay / 八達通自動記帳（零伺服器）
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              透過 iPhone「捷徑 → 銀包交易自動化」，拍卡後一秒直接寫入本機帳本，無須任何雲端 Webhook
            </p>
          </div>
        </div>

        <div className="rounded-2xl bg-[#1C1C1E] p-3 text-[11px] text-[#F2F2F7] dark:bg-black">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[#98989D]">
            <span>iOS 捷徑「打開 URL」範本（含專屬安全權杖）</span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleRotateToken}
                className="inline-flex items-center gap-1 text-[#98989D] transition hover:text-white"
                title="重設安全權杖"
              >
                <RefreshCw className="h-3 w-3" />
                重設權杖
              </button>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 font-semibold text-[#30D158]"
              >
                {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copied ? '已複製' : '複製網址'}
              </button>
            </div>
          </div>
          <code className="block break-all font-mono leading-relaxed">{shortcutTemplateUrl}</code>
        </div>

        <div className="flex items-start gap-2 rounded-xl bg-[#34C759]/10 px-3 py-2 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            安全保護：只有包含此裝置專屬 <code className="font-mono">token</code> 的捷徑網址才會自動入帳；若外部連結缺少權杖，智帳通會改為開啟記帳視窗待你確認。
          </span>
        </div>

        <div className="space-y-2 rounded-2xl bg-[#F2F2F7]/85 p-3.5 text-[12px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
          <p className="flex items-center gap-1.5 font-semibold text-[#1D1D1F] dark:text-white">
            <Smartphone className="h-3.5 w-3.5 lf-accent-text" />
            iPhone 30 秒設定步驟：
          </p>
          <ol className="list-decimal space-y-1.5 pl-4">
            <li>
              打開 iPhone 內建「<strong className="text-[#1D1D1F] dark:text-white">捷徑（Shortcuts）</strong>」App → 底部點「<strong className="text-[#1D1D1F] dark:text-white">自動化</strong>」→ 右上角「+」。
            </li>
            <li>
              選擇「<strong className="text-[#1D1D1F] dark:text-white">交易（Transaction）</strong>」→ 勾選你的 Apple Pay 信用卡／八達通 → 選擇「<strong className="text-[#1D1D1F] dark:text-white">立即執行</strong>」。
            </li>
            <li>
              新增動作「<strong className="text-[#1D1D1F] dark:text-white">URL 編碼</strong>」分別編碼「商戶」與「卡片或通行證」（防止中文／空格亂碼），再新增「<strong className="text-[#1D1D1F] dark:text-white">打開 URL</strong>」。
            </li>
            <li>
              貼入上方網址，並把 <code className="font-mono">商戶名稱</code>、<code className="font-mono">交易金額</code>、<code className="font-mono">卡片名稱</code> 換成捷徑變數即可！智帳通會自動配對帳戶、套用商戶分類規則並即時同步 Google Drive。
            </li>
          </ol>
        </div>

        <button
          type="button"
          disabled={testing}
          onClick={() => void handleSimulateTest()}
          className="lf-accent-bg flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {testing ? '測試寫入中...' : '一鍵模擬 Apple Pay 拍卡入帳（HK$24.50）'}
        </button>
      </section>
    </div>
  );
}

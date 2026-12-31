import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Eye, EyeOff, Link2, MessageSquareText, Play, RefreshCw, ShieldCheck, Smartphone, Sparkles, Zap } from 'lucide-react';
import type { QuickTemplateDto } from '@ledgerflow/shared';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { IconBadge } from '../EntityIcon';
import {
  APPLE_INTELLIGENCE_SHORTCUT_FIELDS,
  buildAppleIntelligenceShortcutPrompt,
  buildAppleIntelligenceShortcutUrlTemplate,
  buildSiriAiManualReviewRulePrompt,
  getOrCreateShortcutToken,
  processShortcutAutoEntryUrl,
  regenerateShortcutToken,
} from '../../lib/shortcut-auto-entry';
import { getNativePlatform, isNativeApp, triggerHaptic } from '../../lib/native';

const LOCK_SCREEN_ACTIONS: Array<{ id: string; icon: string; label: string; desc: string; query: string }> = [
  { id: 'quick', icon: 'plus', label: '一鍵開記帳鍵盤', desc: '鎖屏／動作按鈕直開記帳頁', query: '?action=quick-entry' },
  { id: 'voice', icon: 'mic', label: '粵語語音記帳', desc: '按一下即刻講廣東話入帳', query: '?action=voice-entry' },
  { id: 'ai', icon: 'sparkles', label: 'AI 財務助手', desc: '鎖屏直開對話問數與掃單', query: '?action=ai-assistant' },
];

const DEFAULT_PRESET_SHORTCUTS: Array<{ id: string; icon: string; title: string; merchant: string; amount: string; category: string }> = [
  { id: 'hk_breakfast', icon: 'coffee', title: '茶記早餐', merchant: '早餐', amount: '42', category: '餐飲' },
  { id: 'hk_mtr', icon: 'transport', title: '港鐵通勤', merchant: '港鐵 MTR', amount: '14', category: '交通' },
  { id: 'hk_coffee', icon: 'drinks', title: '日常咖啡', merchant: '咖啡', amount: '38', category: '餐飲' },
];

export function SettingsShortcutWizardPanel({
  templates = [],
  accountNames = [],
  categoryNames = [],
  showToast,
  setError,
  onAutoEntryCreated,
  onOpenSmsImport,
}: {
  templates?: QuickTemplateDto[];
  accountNames?: string[];
  categoryNames?: string[];
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onAutoEntryCreated: () => void;
  onOpenSmsImport?: () => void;
}) {
  const [token, setToken] = useState<string>(() => getOrCreateShortcutToken());
  const [hideAmounts] = usePrivacyMode();
  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedSms, setCopiedSms] = useState(false);
  const [copiedSiriRule, setCopiedSiriRule] = useState(false);
  const [copiedAiDictPrompt, setCopiedAiDictPrompt] = useState(false);
  const [copiedAiDictUrl, setCopiedAiDictUrl] = useState(false);
  const [siriGuideTab, setSiriGuideTab] = useState<'apple_intel' | 'generic'>('apple_intel');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testingSms, setTestingSms] = useState(false);
  const [useNativeScheme, setUseNativeScheme] = useState(
    () => isNativeApp() && getNativePlatform() === 'ios',
  );

  const basePath = import.meta.env.BASE_URL?.startsWith('/')
    ? import.meta.env.BASE_URL
    : '/';
  const webBaseUrl =
    typeof window !== 'undefined' && window.location.origin.startsWith('http')
      ? `${window.location.origin}${basePath}`
      : 'https://terrychow0515.github.io/ledgerflow/';
  const appBaseUrl = useNativeScheme ? 'ledgerflow://' : webBaseUrl;

  const siriReviewPrompt = useMemo(
    () =>
      buildSiriAiManualReviewRulePrompt({
        baseUrl: appBaseUrl,
        accountNames,
        categoryNames,
      }),
    [appBaseUrl, accountNames, categoryNames],
  );

  const appleIntelPrompt = useMemo(
    () =>
      buildAppleIntelligenceShortcutPrompt({
        accountNames,
        categoryNames,
      }),
    [accountNames, categoryNames],
  );

  const appleIntelUrlTemplate = useMemo(
    () => buildAppleIntelligenceShortcutUrlTemplate(appBaseUrl),
    [appBaseUrl],
  );

  async function handleCopySiriRule() {
    try {
      await navigator.clipboard.writeText(siriReviewPrompt);
      setCopiedSiriRule(true);
      triggerHaptic('success');
      window.setTimeout(() => setCopiedSiriRule(false), 2000);
      showToast('已複製 Siri / AI 人手核對記帳規則');
    } catch {
      setError('無法自動複製，請手動長按複製下方規則');
    }
  }

  async function handleCopyAppleIntelPrompt() {
    try {
      await navigator.clipboard.writeText(appleIntelPrompt);
      setCopiedAiDictPrompt(true);
      triggerHaptic('success');
      window.setTimeout(() => setCopiedAiDictPrompt(false), 2000);
      showToast('已複製 Apple Intelligence 字典提示詞');
    } catch {
      setError('無法自動複製，請手動長按複製提示詞');
    }
  }

  async function handleCopyAppleIntelUrl() {
    try {
      await navigator.clipboard.writeText(appleIntelUrlTemplate);
      setCopiedAiDictUrl(true);
      triggerHaptic('success');
      window.setTimeout(() => setCopiedAiDictUrl(false), 2000);
      showToast('已複製「打開 URL」單行範本');
    } catch {
      setError('無法自動複製，請手動長按複製範本');
    }
  }

  const shortcutTemplateUrl = `${appBaseUrl}?auto=1&token=${token}&merchant=商戶名稱&amount=交易金額&card=卡片名稱`;
  const maskedToken = '••••••••••••';
  const displayedShortcutUrl = showToken
    ? shortcutTemplateUrl
    : `${appBaseUrl}?auto=1&token=${maskedToken}&merchant=商戶名稱&amount=交易金額&card=卡片名稱`;

  const smsTemplateUrl = `${appBaseUrl}?auto=1&token=${token}&sms=訊息內容`;
  const displayedSmsUrl = showToken
    ? smsTemplateUrl
    : `${appBaseUrl}?auto=1&token=${maskedToken}&sms=訊息內容`;

  async function handleCopySms() {
    try {
      await navigator.clipboard.writeText(smsTemplateUrl);
      setCopiedSms(true);
      window.setTimeout(() => setCopiedSms(false), 2000);
      showToast('已複製銀行 SMS 自動記帳捷徑網址');
    } catch {
      setError('無法自動複製，請手動長按複製下方網址');
    }
  }

  async function handleSimulateSmsTest() {
    setError(null);
    setTestingSms(true);
    try {
      const sampleSms = '【中銀香港】您尾號0017的中銀信用卡於2026/12/27 12:30在TAMJAI SAMGOR消費HKD68.00。';
      const res = await processShortcutAutoEntryUrl(
        `?auto=1&token=${encodeURIComponent(token)}&sms=${encodeURIComponent(sampleSms)}&dedupe=smstest_${Date.now()}`,
      );
      if (res) {
        triggerHaptic('success');
        showToast(res.summaryText);
        onAutoEntryCreated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '測試 SMS 自動入帳失敗');
    } finally {
      setTestingSms(false);
    }
  }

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

  async function handleCopyCustomUrl(key: string, url: string, label: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      triggerHaptic('light');
      window.setTimeout(() => setCopiedKey(null), 2000);
      showToast(`已複製「${label}」快捷連結`);
    } catch {
      setError('無法自動複製，請稍後再試');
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
      {/* v11.1: Siri / AI 讀單 → 人手核對規則（一鍵複製、零權杖外洩、必經人手確認先入帳） */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
            <Sparkles className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              Siri / AI 讀單 → 人手核對規則
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              一鍵複製貼給 Siri、ChatGPT、Claude 或 Gemini；不含 token，一律打開記帳窗待你人手核對先入帳
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#F2F2F7] p-1 dark:bg-[#1C1C1E]">
          <button
            type="button"
            onClick={() => setUseNativeScheme(false)}
            className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
              !useNativeScheme
                ? 'bg-white text-[#1D1D1F] shadow-xs dark:bg-[#3A3A3C] dark:text-white'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            Safari 網頁版 (https://)
          </button>
          <button
            type="button"
            onClick={() => setUseNativeScheme(true)}
            className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
              useNativeScheme
                ? 'bg-white text-[#1D1D1F] shadow-xs dark:bg-[#3A3A3C] dark:text-white'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            SideStore 原生版 (ledgerflow://)
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#F2F2F7] p-1 dark:bg-[#1C1C1E]">
          <button
            type="button"
            onClick={() => setSiriGuideTab('apple_intel')}
            className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
              siriGuideTab === 'apple_intel'
                ? 'bg-white text-[#1D1D1F] shadow-xs dark:bg-[#3A3A3C] dark:text-white'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            Apple Intelligence 字典
          </button>
          <button
            type="button"
            onClick={() => setSiriGuideTab('generic')}
            className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
              siriGuideTab === 'generic'
                ? 'bg-white text-[#1D1D1F] shadow-xs dark:bg-[#3A3A3C] dark:text-white'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            通用 Siri / ChatGPT / Gemini
          </button>
        </div>

        {siriGuideTab === 'apple_intel' ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                9 個字典欄位：
              </span>
              {APPLE_INTELLIGENCE_SHORTCUT_FIELDS.map((field) => (
                <code
                  key={field}
                  className="rounded bg-[#5856D6]/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
                >
                  {field}
                </code>
              ))}
            </div>

            <div className="rounded-2xl bg-[#1C1C1E] p-3 text-[11px] text-[#F2F2F7] dark:bg-black">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[#98989D]">
                <span>1.「使用 Cloud 模型」提示詞</span>
                <button
                  type="button"
                  onClick={() => void handleCopyAppleIntelPrompt()}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-[#30D158]"
                >
                  {copiedAiDictPrompt ? <Check className="h-3 w-3 shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
                  {copiedAiDictPrompt ? '已複製' : '複製提示詞'}
                </button>
              </div>
              <pre className="select-text max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono leading-relaxed">
                {appleIntelPrompt}
              </pre>
            </div>

            <div className="rounded-2xl bg-[#1C1C1E] p-3 text-[11px] text-[#F2F2F7] dark:bg-black">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[#98989D]">
                <span>2.「文字 → 打開 URL」單行網址範本</span>
                <button
                  type="button"
                  onClick={() => void handleCopyAppleIntelUrl()}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-[#30D158]"
                >
                  {copiedAiDictUrl ? <Check className="h-3 w-3 shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
                  {copiedAiDictUrl ? '已複製' : '複製網址'}
                </button>
              </div>
              <code className="select-text block break-all font-mono leading-relaxed">
                {appleIntelUrlTemplate}
              </code>
            </div>

            <ol className="list-decimal space-y-1 rounded-2xl bg-[#F2F2F7]/85 p-3 pl-7 text-[11px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
              <li>於捷徑頂部設定「從共享工作表接收」，加入「<strong className="text-[#1D1D1F] dark:text-white">使用 Cloud 模型</strong>」並貼上提示詞及建立上述 9 個字典欄位。</li>
              <li>分別加「<strong className="text-[#1D1D1F] dark:text-white">URL 編碼</strong>」處理 <code className="font-mono">merchant</code>、<code className="font-mono">category</code>、<code className="font-mono">card</code>、<code className="font-mono">to</code>、<code className="font-mono">date</code>、<code className="font-mono">note</code>（避免中文或空格令網址失效）。</li>
              <li>想先預覽可加一個「顯示提示」顯示商戶／金額／日期摘要；接著加「<strong className="text-[#1D1D1F] dark:text-white">文字</strong>」只放純一條單行網址（不可夾摘要文字）。</li>
              <li>最後一步必須用「<strong className="text-[#1D1D1F] dark:text-white">打開 URL</strong>」（唔好用「顯示」），先會自動跳入 LedgerFlow 彈出人工核對窗！</li>
            </ol>
          </div>
        ) : (
          <>
            <div className="rounded-2xl bg-[#1C1C1E] p-3 text-[11px] text-[#F2F2F7] dark:bg-black">
              <pre className="select-text max-h-56 overflow-auto whitespace-pre-wrap break-all font-mono leading-relaxed">
                {siriReviewPrompt}
              </pre>
            </div>

            <button
              type="button"
              onClick={() => void handleCopySiriRule()}
              className="flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#5856D6] py-3 text-[13px] font-semibold text-white transition active:opacity-80 dark:bg-[#5E5CE6]"
            >
              {copiedSiriRule ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copiedSiriRule ? '已複製 Siri / AI 規則' : '一鍵複製 Siri / AI 記帳規則'}
            </button>

            <ol className="list-decimal space-y-1 rounded-2xl bg-[#F2F2F7]/85 p-3 pl-7 text-[11px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
              <li>複製上方規則，貼入 iPhone 捷徑「詢問 ChatGPT／Siri AI」或自訂指令。</li>
              <li>影收據／傳截圖或口述消費後，AI 會先輸出 3 行摘要＋一條安全草稿連結（<code className="font-mono">review=1</code>）。</li>
              <li>撳開連結即會帶齊商戶、金額、外幣、帳戶、分類與日期，由你親眼核對後先撳「完成」入帳。</li>
            </ol>
          </>
        )}
      </section>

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
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[#98989D]">
            <span>iOS 捷徑「打開 URL」範本</span>
            <div className="flex shrink-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[#98989D] transition hover:text-white"
                aria-label={showToken ? '隱藏安全權杖' : '顯示安全權杖'}
              >
                {showToken ? (
                  <EyeOff className="h-3 w-3 shrink-0" />
                ) : (
                  <Eye className="h-3 w-3 shrink-0" />
                )}
                {showToken ? '隱藏權杖' : '顯示權杖'}
              </button>
              <button
                type="button"
                onClick={handleRotateToken}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[#98989D] transition hover:text-white"
                title="重設安全權杖"
              >
                <RefreshCw className="h-3 w-3 shrink-0" />
                重設權杖
              </button>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-[#30D158]"
              >
                {copied ? <Check className="h-3 w-3 shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
                {copied ? '已複製' : '複製網址'}
              </button>
            </div>
          </div>
          <code className="select-text block break-all font-mono leading-relaxed">{displayedShortcutUrl}</code>
        </div>

        <div className="flex items-start gap-2 rounded-xl bg-[#FF9500]/12 px-3 py-2 text-[11px] leading-relaxed text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            私隱保護：<code className="font-mono">token</code> 預設已遮罩。請勿在展開明文權杖時截圖公開分享，否則他人可構造連結觸發本機記帳；如懷疑外洩可隨時按「重設權杖」。
          </span>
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

      {/* v8.8: 銀行 SMS / 付款通知自動記帳（iPhone 訊息自動化 + 批次貼上匯入） */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]">
            <MessageSquareText className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              銀行 SMS / 付款通知自動記帳
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              補齊非 Apple Pay 交易：支援中銀、HSBC、Mox、ZA、Citi、PayMe、AlipayHK、八達通
            </p>
          </div>
        </div>

        <div className="rounded-2xl bg-[#1C1C1E] p-3 text-[11px] text-[#F2F2F7] dark:bg-black">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[#98989D]">
            <span className="min-w-0 truncate">iOS 訊息自動化「打開 URL」範本</span>
            <button
              type="button"
              onClick={() => void handleCopySms()}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-[#30D158]"
            >
              {copiedSms ? <Check className="h-3 w-3 shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
              {copiedSms ? '已複製' : '複製網址'}
            </button>
          </div>
          <code className="select-text block break-all font-mono leading-relaxed">{displayedSmsUrl}</code>
        </div>

        <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/85 p-3 text-[11px] leading-relaxed text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
          <p className="font-semibold text-[#1D1D1F] dark:text-white">
            iPhone「訊息」自動化設定（4 步完成）：
          </p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>打開「捷徑 → 自動化」→「+」→ 選擇「訊息（Message）」。</li>
            <li>
              「訊息包含」填入常用關鍵字（例如 <code className="font-mono">HK$</code>、<code className="font-mono">HKD</code>、<code className="font-mono">消費</code> 或 <code className="font-mono">付款</code>）→ 選「立即執行」。
            </li>
            <li>
              先加「URL 編碼」把「捷徑輸入（訊息內容）」編碼，再加「打開 URL」並貼上上方網址（取代 <code className="font-mono">訊息內容</code>）。
            </li>
            <li>完成！收到 OTP 驗證碼／保安編碼會於本機自動攔截略過，絕不寫入帳本亦不保留原文。</li>
          </ol>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={testingSms}
            onClick={() => void handleSimulateSmsTest()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#34C759]/14 py-2.5 text-[12px] font-semibold text-[#248A3D] transition active:opacity-80 disabled:opacity-50 dark:bg-[#30D158]/20 dark:text-[#30D158]"
          >
            <Play className="h-3.5 w-3.5" />
            {testingSms ? '測試解析中...' : '模擬測試中銀 SMS（HK$68）'}
          </button>
          {onOpenSmsImport && (
            <button
              type="button"
              onClick={onOpenSmsImport}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-[14px] bg-[#007AFF]/12 py-2.5 text-[12px] font-semibold text-[#007AFF] transition active:opacity-80 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              貼上多條 SMS 批次匯入
            </button>
          )}
        </div>
      </section>

      {/* v3.7: iOS 鎖屏／主畫面快捷連結生成器 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]">
            <Link2 className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
              鎖屏／主畫面快速記帳連結
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              可配搭 iOS 捷徑「打開 URL」放上 iPhone 鎖屏 Widget、主畫面或 Action Button
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-[11px] font-semibold text-[#8E8E93]">直開頁面捷徑</p>
          <div className="grid grid-cols-1 gap-1.5">
            {LOCK_SCREEN_ACTIONS.map((item) => {
              const url = `${appBaseUrl}${item.query}`;
              const isCopied = copiedKey === item.id;
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <IconBadge icon={item.icon} size="sm" tone="accent" />
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                        {item.label}
                      </p>
                      <p className="truncate text-[10px] text-[#8E8E93]">{item.desc}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyCustomUrl(item.id, url, item.label)}
                    className="shrink-0 inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] shadow-xs transition active:opacity-70 dark:bg-[#1C1C1E] dark:text-[#64D2FF]"
                  >
                    {isCopied ? <Check className="h-3 w-3 text-[#34C759]" /> : <Copy className="h-3 w-3" />}
                    {isCopied ? '已複製' : '複製'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <p className="text-[11px] font-semibold text-[#8E8E93]">
            一鍵自動入帳預設連結（含安全權杖）
          </p>
          <div className="grid grid-cols-1 gap-1.5">
            {templates.filter((t) => t.amountCents && t.amountCents > 0).length > 0
              ? templates
                  .filter((t) => t.amountCents && t.amountCents > 0)
                  .slice(0, 6)
                  .map((tpl) => {
                    const url = `${appBaseUrl}?auto=1&token=${token}&preset=${encodeURIComponent(tpl.id)}`;
                    const key = `tpl_${tpl.id}`;
                    const isCopied = copiedKey === key;
                    return (
                      <div
                        key={tpl.id}
                        className="flex items-center justify-between gap-2 rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <IconBadge icon={tpl.icon || 'zap'} size="sm" tone="accent" />
                          <div className="min-w-0">
                            <p className="truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                              {tpl.title} · {displayHkd(tpl.amountCents!, hideAmounts)}
                            </p>
                            <p className="truncate text-[10px] text-[#8E8E93]">
                              {tpl.merchantName}
                              {tpl.expenseAccountName ? ` · ${tpl.expenseAccountName}` : ''}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyCustomUrl(key, url, tpl.title)}
                          className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-70 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                        >
                          {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          {isCopied ? '已複製' : '複製連結'}
                        </button>
                      </div>
                    );
                  })
              : DEFAULT_PRESET_SHORTCUTS.map((p) => {
                  const url = `${appBaseUrl}?auto=1&token=${token}&merchant=${encodeURIComponent(p.merchant)}&amount=${p.amount}&category=${encodeURIComponent(p.category)}`;
                  const isCopied = copiedKey === p.id;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <IconBadge icon={p.icon} size="sm" tone="accent" />
                        <div className="min-w-0">
                          <p className="truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                            {p.title} · {displayHkd(Number(p.amount) * 100, hideAmounts, { hideZeroCents: true })}
                          </p>
                          <p className="truncate text-[10px] text-[#8E8E93]">
                            一按即入帳至「{p.category}」
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyCustomUrl(p.id, url, p.title)}
                        className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-70 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                      >
                        {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {isCopied ? '已複製' : '複製連結'}
                      </button>
                    </div>
                  );
                })}
          </div>
        </div>
      </section>
    </div>
  );
}

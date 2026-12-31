import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { OcrTemplateRuleDto, OcrTemplateRuleSource } from '@ledgerflow/shared';
import {
  probeHomeGpuHealth,
  readHomeGpuOcrConfig,
  saveHomeGpuOcrConfig,
} from '../../lib/home-gpu-ocr';
import { readByokAiSettingsSync } from '../../lib/byok-ai';
import { getNativePlatform, isNativeApp } from '../../lib/native';
import {
  clearOnnxPaddleOcrCache,
  getOnnxPaddleOcrCacheStatus,
  preloadOnnxPaddleOcrModels,
} from '../../lib/onnx-paddle-ocr';
import {
  approvePendingRuleAsAdmin,
  buildCommunityRuleSubmissionPreview,
  buildGitHubCommunityRuleIssueUrl,
  deleteOcrTemplateRule,
  describeOcrRoutingPlan,
  exportOcrRulePackJson,
  fetchAndMergeCommunityOcrRules,
  fetchPendingRulesForAdmin,
  getGlobalOcrHints,
  getOcrLearningStats,
  getOcrRoutingMode,
  importOcrRulePackJson,
  isOcrAdminModeUnlocked,
  listOcrTemplateRules,
  listUserLearnedOcrRules,
  mapRoutingModeToSimplePreset,
  OCR_ROUTING_SCHEMES,
  rejectRuleAsAdmin,
  setOcrRoutingMode,
  shouldShowOcrAdminQueue,
  submitRulesToCommunityHub,
  type ApprovedCommunityRuleItem,
  type OcrRoutingMode,
  type PendingCommunityRuleItem,
} from '../../lib/ocr-template-learning';

const SOURCE_BADGE: Record<OcrTemplateRuleSource, { label: string; cls: string }> = {
  user_corrected: {
    label: '修正學習',
    cls: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  },
  ai_distilled: {
    label: 'AI 蒸餾',
    cls: 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]',
  },
  community: {
    label: '社群',
    cls: 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]',
  },
  builtin: {
    label: '內置',
    cls: 'bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]',
  },
};

export function SettingsOcrLearningPanel() {
  const [routingMode, setRoutingModeState] = useState<OcrRoutingMode>(() => getOcrRoutingMode());
  const [stats, setStats] = useState(() => getOcrLearningStats());
  const [globalHints, setGlobalHints] = useState(() => getGlobalOcrHints());
  const [rules, setRules] = useState<OcrTemplateRuleDto[]>(() => listOcrTemplateRules());
  const [expandedRules, setExpandedRules] = useState(false);
  const [advancedOcrExpanded, setAdvancedOcrExpanded] = useState(false);
  const [showSharePreview, setShowSharePreview] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const savedGpu = readHomeGpuOcrConfig();
  const [gpuExpanded, setGpuExpanded] = useState(() => Boolean(savedGpu?.enabled));
  const [gpuEnabled, setGpuEnabled] = useState(() => Boolean(savedGpu?.enabled));
  const [gpuBaseUrl, setGpuBaseUrl] = useState(() => savedGpu?.baseUrl ?? '');
  const [gpuApiToken, setGpuApiToken] = useState(() => savedGpu?.apiToken ?? '');
  const [gpuModel, setGpuModel] = useState(() => savedGpu?.model ?? 'qwen2.5vl:7b');
  const [gpuAllowVision, setGpuAllowVision] = useState(
    () => savedGpu?.allowVisionForNonSensitive ?? true,
  );
  const [gpuTrustSensitive, setGpuTrustSensitive] = useState(
    () => savedGpu?.trustHomeGpuForSensitive ?? true,
  );
  const [gpuTesting, setGpuTesting] = useState(false);
  const [gpuStatus, setGpuStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const isIosNative = isNativeApp() && getNativePlatform() === 'ios';
  const [onnxCached, setOnnxCached] = useState(false);
  const [onnxSupported, setOnnxSupported] = useState(true);
  const [onnxBusy, setOnnxBusy] = useState(false);
  const [onnxProgress, setOnnxProgress] = useState<string | null>(null);
  const [submittingHub, setSubmittingHub] = useState(false);
  const [adminExpanded, setAdminExpanded] = useState(false);
  const [adminToken, setAdminToken] = useState(() => savedGpu?.apiToken ?? '');
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminMsg, setAdminMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [adminPending, setAdminPending] = useState<PendingCommunityRuleItem[]>([]);
  const [adminApproved, setAdminApproved] = useState<ApprovedCommunityRuleItem[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function handleSubmitToHub() {
    if (!sharePreview || sharePreview.rules.length === 0 || submittingHub) return;
    setSubmittingHub(true);
    setStatusMsg(null);
    try {
      const res = await submitRulesToCommunityHub(sharePreview.rules);
      setStatusMsg({
        kind: 'ok',
        text: `已送入 24/7 規則站待審區（新增 ${res.accepted}、合併 ${res.merged}${res.skippedApproved > 0 ? `、已存在 ${res.skippedApproved}` : ''}）`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : '提交失敗，請稍後再試',
      });
    } finally {
      setSubmittingHub(false);
    }
  }

  async function handleLoadAdminQueue() {
    if (adminLoading) return;
    setAdminLoading(true);
    setAdminMsg(null);
    try {
      const data = await fetchPendingRulesForAdmin(adminToken);
      setAdminPending(data.pending);
      setAdminApproved(data.approved);
      setAdminMsg({
        kind: 'ok',
        text: `已載入待審 ${data.pending.length} 條、已上架 ${data.approved.length} 條`,
      });
    } catch (err) {
      setAdminMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : '載入待審區失敗',
      });
    } finally {
      setAdminLoading(false);
    }
  }

  async function handleApproveRule(id: string) {
    setAdminMsg(null);
    try {
      await approvePendingRuleAsAdmin(id, adminToken);
      setAdminPending((prev) => prev.filter((item) => item.id !== id));
      await handleLoadAdminQueue();
      setAdminMsg({ kind: 'ok', text: '已批准上架！所有用戶將於 24 小時內自動同步。' });
    } catch (err) {
      setAdminMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : '批准失敗',
      });
    }
  }

  async function handleRejectRule(id: string, fromApproved: boolean) {
    setAdminMsg(null);
    try {
      await rejectRuleAsAdmin(id, adminToken, { fromApproved });
      if (fromApproved) {
        setAdminApproved((prev) => prev.filter((item) => item.id !== id));
      } else {
        setAdminPending((prev) => prev.filter((item) => item.id !== id));
      }
      setAdminMsg({ kind: 'ok', text: fromApproved ? '已從公開規則站下架' : '已駁回並刪除該待審規則' });
    } catch (err) {
      setAdminMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : '操作失敗',
      });
    }
  }

  useEffect(() => {
    if (isIosNative) return;
    let cancelled = false;
    void getOnnxPaddleOcrCacheStatus().then((st) => {
      if (cancelled) return;
      setOnnxCached(st.cached);
      setOnnxSupported(st.supported);
    });
    return () => {
      cancelled = true;
    };
  }, [isIosNative]);

  async function handlePreloadOnnx() {
    if (onnxBusy) return;
    setOnnxBusy(true);
    setOnnxProgress('準備下載 PaddleOCR ONNX 模型...');
    try {
      await preloadOnnxPaddleOcrModels((msg) => setOnnxProgress(msg));
      setOnnxCached(true);
      setOnnxProgress('已快取（約 15.6 MB），以後全離線亦可用高精度識字');
    } catch (err) {
      setOnnxProgress(
        err instanceof Error ? `下載失敗：${err.message}` : '下載失敗，請於 Wi-Fi 環境重試',
      );
    } finally {
      setOnnxBusy(false);
    }
  }

  async function handleClearOnnxCache() {
    if (onnxBusy) return;
    setOnnxBusy(true);
    try {
      await clearOnnxPaddleOcrCache();
      setOnnxCached(false);
      setOnnxProgress('已清除本機 ONNX 模型快取');
    } finally {
      setOnnxBusy(false);
    }
  }

  function handleSaveHomeGpu() {
    setGpuStatus(null);
    try {
      if (!gpuEnabled && !gpuBaseUrl.trim()) {
        saveHomeGpuOcrConfig(null);
        setGpuStatus({ kind: 'ok', text: '已停用屋企電腦 GPU 伺服器' });
        return;
      }
      const effectiveEnabled = Boolean(gpuBaseUrl.trim()) && (gpuEnabled || !readHomeGpuOcrConfig());
      setGpuEnabled(effectiveEnabled);
      saveHomeGpuOcrConfig({
        enabled: effectiveEnabled,
        baseUrl: gpuBaseUrl,
        apiToken: gpuApiToken,
        model: gpuModel,
        healthTimeoutMs: 2500,
        allowVisionForNonSensitive: gpuAllowVision,
        preferHomeGpuFirst: routingMode === 'home_gpu_first',
        trustHomeGpuForSensitive: gpuTrustSensitive,
      });
      setGpuStatus({
        kind: 'ok',
        text: effectiveEnabled
          ? '已啟用並儲存（電腦關機時將於 2.5 秒內自動離線降級）'
          : '已儲存並暫停使用屋企 GPU',
      });
    } catch (err) {
      setGpuStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : '儲存設定失敗',
      });
    }
  }

  async function handleTestHomeGpu() {
    setGpuTesting(true);
    setGpuStatus(null);
    const candidateConfig = {
      enabled: true,
      baseUrl: gpuBaseUrl.trim().replace(/\/+$/, ''),
      apiToken: gpuApiToken.trim(),
      model: gpuModel.trim() || 'qwen2.5vl:7b',
      healthTimeoutMs: 2500,
      allowVisionForNonSensitive: gpuAllowVision,
      preferHomeGpuFirst: routingMode === 'home_gpu_first',
      trustHomeGpuForSensitive: gpuTrustSensitive,
    };
    try {
      const res = await probeHomeGpuHealth(candidateConfig);
      if (res.online) {
        let autoSaved = false;
        try {
          saveHomeGpuOcrConfig(candidateConfig);
          setGpuEnabled(true);
          autoSaved = true;
        } catch {
          // ignore invalid URL save error during health probe
        }
        setGpuStatus({
          kind: 'ok',
          text: `在線（${res.latencyMs} ms）· ${autoSaved ? '已自動啟用並儲存 · ' : ''}${res.modelReady ? `模型 ${res.model} 已就緒` : `請先執行 ollama pull ${gpuModel || 'qwen2.5vl:7b'}`}`,
        });
      } else {
        setGpuStatus({
          kind: 'err',
          text: `目前離線（${res.error ?? '電腦可能已關機'}）— 掃單時會自動降級本機`,
        });
      }
    } finally {
      setGpuTesting(false);
    }
  }

  function refreshState() {
    setStats(getOcrLearningStats());
    setGlobalHints(getGlobalOcrHints());
    setRules(listOcrTemplateRules());
  }

  function handleSelectMode(next: OcrRoutingMode) {
    setOcrRoutingMode(next);
    setRoutingModeState(next);
    const existingGpu = readHomeGpuOcrConfig();
    if (next === 'home_gpu_first') {
      if (existingGpu?.baseUrl) {
        try {
          saveHomeGpuOcrConfig({
            ...existingGpu,
            enabled: true,
            preferHomeGpuFirst: true,
          });
          setGpuEnabled(true);
        } catch {
          // ignore invalid URL
        }
      } else {
        setGpuExpanded(true);
      }
    } else if (next === 'smart_cascade' && existingGpu?.preferHomeGpuFirst) {
      try {
        saveHomeGpuOcrConfig({
          ...existingGpu,
          preferHomeGpuFirst: false,
        });
      } catch {
        // ignore invalid URL
      }
    }
    const chosen = OCR_ROUTING_SCHEMES.find((s) => s.value === next);
    setStatusMsg({
      kind: 'ok',
      text: `已切換分流方案：${chosen?.label ?? next}`,
    });
  }

  async function handleUpgradeCommunity() {
    if (upgrading) return;
    setUpgrading(true);
    setStatusMsg(null);
    try {
      const res = await fetchAndMergeCommunityOcrRules();
      refreshState();
      setStatusMsg({
        kind: 'ok',
        text: `已更新至社群規則庫 ${res.packVersion}（新增 ${res.added} 條、更新 ${res.updated} 條）`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? `升級失敗：${err.message}` : '暫時無法連線社群規則庫',
      });
    } finally {
      setUpgrading(false);
    }
  }

  function handleExportJson() {
    const json = exportOcrRulePackJson(rules.filter((r) => r.source !== 'builtin'));
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledgerflow-ocr-rules-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg({ kind: 'ok', text: '已匯出匿名 OCR 規則包 (.json)' });
  }

  async function handleImportJsonFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = importOcrRulePackJson(text);
      refreshState();
      setStatusMsg({
        kind: 'ok',
        text: `已匯入規則包（新增 ${res.added} 條、更新 ${res.updated} 條、略過 ${res.skipped} 條）`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : '匯入規則包失敗',
      });
    }
  }

  async function handleCopySubmissionJson(json: string) {
    try {
      await navigator.clipboard.writeText(json);
      setStatusMsg({ kind: 'ok', text: '已複製匿名規則 JSON' });
    } catch {
      setStatusMsg({ kind: 'err', text: '未能存取剪貼簿，請手動選取複製' });
    }
  }

  function handleDeleteRule(id: string) {
    deleteOcrTemplateRule(id);
    refreshState();
  }

  const userLearned = listUserLearnedOcrRules();
  const sharePreview = showSharePreview
    ? buildCommunityRuleSubmissionPreview(userLearned.length > 0 ? userLearned : rules.filter((r) => r.source !== 'builtin'))
    : null;
  const hasHomeGpuReady = Boolean(gpuEnabled && gpuBaseUrl.trim());
  const hasByokKeyReady = Boolean(readByokAiSettingsSync()?.apiKey);
  const routingPlan = describeOcrRoutingPlan(routingMode, {
    hasHomeGpu: hasHomeGpuReady,
    hasByokKey: hasByokKeyReady,
    isIosNative,
    allowHomeGpuVision: gpuAllowVision,
    trustHomeGpuForSensitive: gpuTrustSensitive,
  });

  const activeSchemeMeta =
    OCR_ROUTING_SCHEMES.find((s) => s.value === routingMode) ?? OCR_ROUTING_SCHEMES[0]!;
  const simplePreset = mapRoutingModeToSimplePreset(routingMode);
  const isAdvancedSchemeActive =
    routingMode === 'home_gpu_first' || routingMode === 'cloud_vision_first';
  const showAdminQueue = shouldShowOcrAdminQueue({
    hasHomeGpuUrl: Boolean(gpuBaseUrl.trim()),
    adminModeUnlocked: isOcrAdminModeUnlocked(),
  });

  const SIMPLE_PRESETS: Array<{
    key: 'auto' | 'offline' | 'ai';
    title: string;
    desc: string;
    targetMode: OcrRoutingMode;
  }> = [
    {
      key: 'auto',
      title: '自動（推薦）',
      desc: '本機秒讀，複雜單自動交 AI 幫手',
      targetMode: 'smart_cascade',
    },
    {
      key: 'offline',
      title: '純離線',
      desc: '全程唔上網，資料留喺電話',
      targetMode: 'local_only',
    },
    {
      key: 'ai',
      title: '個人 AI',
      desc: '自動遮卡號後用免費 AI 讀單',
      targetMode: routingMode === 'cloud_vision_first' ? 'cloud_vision_first' : 'ai_text_first',
    },
  ];

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                收據讀單方式
              </h3>
              {isAdvancedSchemeActive && (
                <span className="rounded-full bg-[#007AFF]/14 px-2 py-0.5 text-[9.5px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]">
                  進階：{activeSchemeMeta.shortLabel}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#8E8E93]">
              免設定開 App 即用 · 系統自動記住常用收據版式{stats.communityPackVersion ? ` · ${stats.communityPackVersion}` : ''}{Object.keys(globalHints).length > 0 ? ' · 已同步' : ''}
            </p>
          </div>
        </div>
      </div>

      {/* 普通用戶 3 個直覺選項（零術語） */}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
        {SIMPLE_PRESETS.map((preset) => {
          const active = simplePreset === preset.key;
          return (
            <button
              key={preset.key}
              type="button"
              onClick={() => handleSelectMode(preset.targetMode)}
              className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                active
                  ? 'border-[#007AFF] bg-[#007AFF]/8 dark:border-[#0A84FF] dark:bg-[#0A84FF]/14'
                  : 'border-black/[0.06] bg-[#F2F2F7]/75 dark:border-white/[0.08] dark:bg-[#1C1C1E]'
              }`}
            >
              <p className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                {preset.title}
              </p>
              <p className="mt-0.5 text-[10px] leading-snug text-[#6E6E73] dark:text-[#AEAEB2]">
                {preset.desc}
              </p>
            </button>
          );
        })}
      </div>

      {/* 常用快捷操作（1 粒同步掣 + 睇已學版式清單） */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={upgrading}
          onClick={() => void handleUpgradeCommunity()}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#007AFF] px-3 py-2 text-[11.5px] font-semibold text-white transition-opacity active:opacity-85 disabled:opacity-50 dark:bg-[#0A84FF]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${upgrading ? 'animate-spin' : ''}`} />
          {upgrading ? '同步中...' : '同步最新收據規則'}
        </button>
        <button
          type="button"
          onClick={() => setExpandedRules((v) => !v)}
          className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#F2F2F7] px-3 py-2 text-[11.5px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
        >
          <span>已學版式（{rules.length}）</span>
          {expandedRules ? (
            <ChevronUp className="h-3.5 w-3.5 text-[#8E8E93]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-[#8E8E93]" />
          )}
        </button>
      </div>

      {statusMsg && (
        <div
          className={`flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-medium ${
            statusMsg.kind === 'ok'
              ? 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
              : 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{statusMsg.text}</span>
        </div>
      )}

      {expandedRules && (
        <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
          {rules.map((rule) => {
            const badge = SOURCE_BADGE[rule.source];
            return (
              <div
                key={rule.id}
                className="flex items-start justify-between gap-2 rounded-xl bg-[#F2F2F7]/70 px-2.5 py-2 dark:bg-[#1C1C1E]"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                      {rule.name}
                    </span>
                    <span className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${badge.cls}`}>
                      {badge.label}
                    </span>
                    {rule.hitCount > 0 && (
                      <span className="text-[9.5px] tabular-nums text-[#8E8E93]">
                        命中 {rule.hitCount} 次
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[10px] text-[#8E8E93]">
                    識別：{rule.brandKeywords.join('、')}
                    {rule.totalLabels.length > 0 ? ` · 總額：${rule.totalLabels.join('/')}` : ''}
                  </p>
                </div>
                {rule.source !== 'builtin' && (
                  <button
                    type="button"
                    aria-label={`刪除規則 ${rule.name}`}
                    onClick={() => handleDeleteRule(rule.id)}
                    className="shrink-0 rounded-lg p-1 text-[#FF3B30] hover:bg-[#FF3B30]/10 dark:text-[#FF453A]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 進階讀單與自架伺服器（預設收合，零干擾普通用戶） */}
      <button
        type="button"
        onClick={() => setAdvancedOcrExpanded((v) => !v)}
        aria-expanded={advancedOcrExpanded}
        className="flex w-full items-center justify-between gap-2 rounded-xl bg-[#F2F2F7]/85 px-3 py-2.5 text-left dark:bg-[#1C1C1E]"
      >
        <div className="min-w-0">
          <p className="text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
            進階讀單與自架伺服器
          </p>
          <p className="mt-0.5 truncate text-[10px] text-[#8E8E93]">
            5 大詳細分流 · 屋企電腦 GPU · 離線高精度模型 · 規則投稿與匯出
          </p>
        </div>
        {advancedOcrExpanded ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-[#8E8E93]" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-[#8E8E93]" />
        )}
      </button>

      {advancedOcrExpanded && (
        <div className="space-y-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          {/* 5 大可選 OCR 分流方案 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-white">
                細項辨識分流方案（5 選 1）
              </span>
              <span className="rounded-full bg-[#767680]/12 px-2 py-0.5 text-[9.5px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]">
                {routingPlan.ready ? '已就緒' : '需補設定'}
              </span>
            </div>
            <div className="space-y-1.5">
              {OCR_ROUTING_SCHEMES.map((opt) => {
                const active = routingMode === opt.value;
                const schemeReady =
                  (!opt.requiresHomeGpu || hasHomeGpuReady) &&
                  (!opt.requiresByokKey || hasByokKeyReady);
                const statusText = opt.value === 'local_only'
                  ? '離線可用'
                  : opt.requiresHomeGpu && !hasHomeGpuReady
                    ? '未設 GPU'
                    : opt.requiresByokKey && !hasByokKeyReady
                      ? '未設 AI Key'
                      : '就緒';
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleSelectMode(opt.value)}
                    className={`w-full rounded-xl border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-[#007AFF] bg-[#007AFF]/8 dark:border-[#0A84FF] dark:bg-[#0A84FF]/14'
                        : 'border-black/[0.06] bg-[#F2F2F7]/75 dark:border-white/[0.08] dark:bg-[#1C1C1E]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            active ? 'bg-[#007AFF] dark:bg-[#0A84FF]' : 'bg-[#C7C7CC] dark:bg-[#48484A]'
                          }`}
                        />
                        <span className="truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                          {opt.label}
                        </span>
                        <span className="shrink-0 rounded bg-[#767680]/14 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]">
                          {opt.badge}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold ${
                          schemeReady
                            ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                            : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                        }`}
                      >
                        {statusText}
                      </span>
                    </div>
                    <p className="mt-1 pl-3.5 text-[10.5px] leading-snug text-[#6E6E73] dark:text-[#AEAEB2]">
                      {opt.summary}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* 即時顯示目前實際分流順序 */}
            <div className="rounded-xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#1C1C1E]">
              <p className="text-[10px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                目前實際分流順序
              </p>
              <ol className="mt-1 space-y-0.5 text-[10.5px] text-[#1D1D1F] dark:text-[#EBEBF5]">
                {routingPlan.steps.map((step, idx) => (
                  <li key={`${routingMode}-${idx}`} className="flex items-start gap-1.5">
                    <span className="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-[#007AFF]/14 text-[9px] font-bold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]">
                      {idx + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
              {routingPlan.missingHint && (
                <p className="mt-1.5 rounded-lg bg-[#FF9500]/12 px-2 py-1 text-[10px] font-medium text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
                  {routingPlan.missingHint}
                </p>
              )}
            </div>
          </div>

          {/* 即時統計 */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-center dark:bg-[#1C1C1E]">
              <p className="text-[15px] font-bold tabular-nums text-[#248A3D] dark:text-[#30D158]">
                {stats.localHits}
              </p>
              <p className="text-[10px] text-[#8E8E93]">本機免 Token 命中</p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-center dark:bg-[#1C1C1E]">
              <p className="text-[15px] font-bold tabular-nums text-[#5856D6] dark:text-[#A5A4FF]">
                {stats.aiTextHits + stats.aiVisionHits}
              </p>
              <p className="text-[10px] text-[#8E8E93]">AI 去敏解析</p>
            </div>
            <div className="rounded-xl bg-[#F2F2F7] px-2.5 py-2 text-center dark:bg-[#1C1C1E]">
              <p className="text-[15px] font-bold tabular-nums text-[#007AFF] dark:text-[#64D2FF]">
                {rules.length}
              </p>
              <p className="text-[10px] text-[#8E8E93]">已學版式規則</p>
            </div>
          </div>

          {/* 社群投稿與規則包匯入／匯出 */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowSharePreview((v) => !v)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#5856D6]/14 px-3 py-2 text-[11.5px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
            >
              <Upload className="h-3.5 w-3.5" />
              上傳匿名規則俾社群{userLearned.length > 0 ? ` (${userLearned.length})` : ''}
            </button>
          </div>

          <div className="flex gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => void handleImportJsonFile(e)}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#767680]/12 py-1.5 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
            >
              <Upload className="h-3 w-3" />
              匯入規則包 (.json)
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#767680]/12 py-1.5 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
            >
              <Download className="h-3 w-3" />
              匯出規則包 (.json)
            </button>
          </div>

      {/* 上傳匿名規則預覽 */}
      {sharePreview && (
        <div className="space-y-2 rounded-xl border border-[#5856D6]/25 bg-[#F2F2F7]/80 p-3 dark:border-[#5E5CE6]/35 dark:bg-[#1C1C1E]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
              <ShieldCheck className="h-3 w-3" />
              {sharePreview.safe
                ? `PII 防火牆驗證：0 個人資料（${sharePreview.rules.length} 條）`
                : `攔截 ${sharePreview.violations.length} 項敏感提示`}
            </span>
          </div>
          {sharePreview.rules.length === 0 ? (
            <p className="text-[11px] text-[#8E8E93]">
              暫未有你新增或由 AI 蒸餾的規則；當你掃描新商戶或修正收據後，規則會自動出現在這裡供上傳分享。
            </p>
          ) : (
            <>
              <pre className="max-h-36 overflow-auto rounded-lg bg-white p-2 font-mono text-[10px] text-[#1D1D1F] select-text dark:bg-[#2C2C2E] dark:text-[#EBEBF5]">
                {sharePreview.json}
              </pre>
              <div className="space-y-1.5">
                <button
                  type="button"
                  disabled={submittingHub || !sharePreview.safe}
                  onClick={() => void handleSubmitToHub()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#5856D6] py-2 text-[11px] font-semibold text-white disabled:opacity-50 dark:bg-[#5E5CE6]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {submittingHub ? '提交中...' : '一鍵匿名投稿至 24/7 規則站（免 GitHub）'}
                </button>
                <div className="flex gap-2">
                  <a
                    href={buildGitHubCommunityRuleIssueUrl(sharePreview.rules)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#1D1D1F] py-2 text-[11px] font-semibold text-white dark:bg-white dark:text-[#1D1D1F]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    前往 GitHub 提交規則
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleCopySubmissionJson(sharePreview.json)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-white px-3 py-2 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                  >
                  <Copy className="h-3.5 w-3.5" />
                  複製匿名 JSON
                </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 24/7 規則站管理員審批（僅對已設屋企 GPU 或連按版本號 5 下開啟站長模式嘅用戶顯示） */}
      {showAdminQueue && (
        <>
          <button
            type="button"
            onClick={() => setAdminExpanded((v) => !v)}
            className="flex w-full items-center justify-between rounded-xl bg-[#F2F2F7] px-3 py-2 text-[11.5px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-[#34C759] dark:text-[#30D158]" />
              24/7 規則站管理員審批（僅限站長 Token）
            </span>
            {adminExpanded ? (
              <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
            ) : (
              <ChevronDown className="h-4 w-4 text-[#8E8E93]" />
            )}
          </button>

      {adminExpanded && (
        <div className="space-y-2.5 rounded-xl bg-[#F2F2F7]/80 p-3 dark:bg-[#1C1C1E]">
          <div className="flex gap-2">
            <input
              type="password"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="貼上管理員 OCR_API_TOKEN"
              className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-[11.5px] text-[#1D1D1F] outline-none select-text dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
            <button
              type="button"
              disabled={adminLoading || !adminToken.trim()}
              onClick={() => void handleLoadAdminQueue()}
              className="shrink-0 rounded-lg bg-[#007AFF] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50 dark:bg-[#0A84FF]"
            >
              {adminLoading ? '載入中...' : '載入待審核規則'}
            </button>
          </div>
          {adminMsg && (
            <p
              className={`rounded-lg px-2.5 py-1.5 text-[10.5px] font-medium ${
                adminMsg.kind === 'ok'
                  ? 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                  : 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
              }`}
            >
              {adminMsg.text}
            </p>
          )}
          {adminPending.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold text-[#8E8E93]">
                待審核（{adminPending.length} 條）
              </p>
              {adminPending.map((item) => (
                <div
                  key={item.id}
                  className="space-y-1.5 rounded-lg bg-white p-2.5 dark:bg-[#2C2C2E]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-semibold text-[#1D1D1F] dark:text-white">
                      {item.name}
                    </span>
                    <span className="shrink-0 rounded bg-[#FF9500]/14 px-1.5 py-0.5 text-[9.5px] font-bold text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                      {item.submitCount} 次投稿
                    </span>
                  </div>
                  <p className="text-[10px] text-[#8E8E93]">
                    識別：{item.rule.brandKeywords.join('、')}
                    {item.rule.totalLabels.length > 0 ? ` · 總額：${item.rule.totalLabels.join('/')}` : ''}
                    {item.rule.categoryHint ? ` · 分類：${item.rule.categoryHint}` : ''}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleApproveRule(item.id)}
                      className="flex-1 rounded-lg bg-[#34C759] py-1 text-[11px] font-semibold text-white dark:bg-[#30D158]"
                    >
                      批准上架
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRejectRule(item.id, false)}
                      className="flex-1 rounded-lg bg-[#FF3B30]/14 py-1 text-[11px] font-semibold text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]"
                    >
                      駁回
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {adminApproved.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold text-[#8E8E93]">
                已公開上架（{adminApproved.length} 條）
              </p>
              {adminApproved.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 dark:bg-[#2C2C2E]"
                >
                  <span className="truncate text-[11.5px] font-medium text-[#1D1D1F] dark:text-white">
                    {item.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRejectRule(item.id, true)}
                    className="shrink-0 rounded-md bg-[#FF3B30]/12 px-2 py-0.5 text-[10px] font-semibold text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                  >
                    下架
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
        </>
      )}

      {/* 屋企電腦 GPU 伺服器（C3 · 關機自動離線降級） */}
      <button
        type="button"
        onClick={() => setGpuExpanded((v) => !v)}
        className="flex w-full items-center justify-between rounded-xl bg-[#F2F2F7] px-3 py-2 text-[11.5px] font-semibold text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
      >
        <span className="inline-flex items-center gap-1.5">
          <Server className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#64D2FF]" />
          屋企電腦 GPU 伺服器（C3 · {gpuEnabled ? '已啟用' : '選用'}）
        </span>
        {gpuExpanded ? (
          <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
        ) : (
          <ChevronDown className="h-4 w-4 text-[#8E8E93]" />
        )}
      </button>

      {gpuExpanded && (
        <div className="space-y-2.5 rounded-xl bg-[#F2F2F7]/80 p-3 dark:bg-[#1C1C1E]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-white">
              優先使用屋企 GPU（關機自動降級本機）
            </span>
            <input
              type="checkbox"
              checked={gpuEnabled}
              onChange={(e) => setGpuEnabled(e.target.checked)}
              className="h-4 w-4 accent-[#007AFF]"
            />
          </div>
          <input
            type="url"
            value={gpuBaseUrl}
            onChange={(e) => {
              const next = e.target.value;
              if (!gpuBaseUrl.trim() && /^https?:\/\//i.test(next.trim()) && !savedGpu) {
                setGpuEnabled(true);
              }
              setGpuBaseUrl(next);
            }}
            placeholder="https://ocr.yourdomain.com 或 http://192.168.1.50:8787"
            className="w-full rounded-lg border border-black/[0.08] bg-white px-2.5 py-2 text-[11.5px] text-[#1D1D1F] outline-none select-text dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="password"
              value={gpuApiToken}
              onChange={(e) => setGpuApiToken(e.target.value)}
              placeholder="OCR_API_TOKEN"
              className="w-full rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-[11.5px] text-[#1D1D1F] outline-none select-text dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
            <input
              type="text"
              value={gpuModel}
              onChange={(e) => setGpuModel(e.target.value)}
              placeholder="qwen2.5vl:7b"
              className="w-full rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-[11.5px] text-[#1D1D1F] outline-none select-text dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <label className="flex items-center justify-between gap-2 text-[10.5px] text-[#6E6E73] dark:text-[#AEAEB2]">
            <span>允許非敏感紙本收據傳圖俾屋企 GPU（銀行截圖仍只傳去敏文字）</span>
            <input
              type="checkbox"
              checked={gpuAllowVision}
              onChange={(e) => setGpuAllowVision(e.target.checked)}
              className="h-3.5 w-3.5 shrink-0 accent-[#007AFF]"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-[10.5px] text-[#6E6E73] dark:text-[#AEAEB2]">
            <span>信任自己屋企電腦處理含八達通／帳號收據（第三方雲端仍 100% 封鎖）</span>
            <input
              type="checkbox"
              checked={gpuTrustSensitive}
              onChange={(e) => setGpuTrustSensitive(e.target.checked)}
              className="h-3.5 w-3.5 shrink-0 accent-[#007AFF]"
            />
          </label>
          <p className="text-[10px] text-[#8E8E93]">
            提示：想每次優先用屋企電腦直讀，請於上方分流方案選擇「屋企 GPU 優先」。
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleSaveHomeGpu}
              className="flex-1 rounded-lg bg-[#007AFF] py-1.5 text-[11px] font-semibold text-white dark:bg-[#0A84FF]"
            >
              儲存設定
            </button>
            <button
              type="button"
              disabled={gpuTesting || !gpuBaseUrl.trim()}
              onClick={() => void handleTestHomeGpu()}
              className="flex-1 rounded-lg bg-white py-1.5 text-[11px] font-semibold text-[#1D1D1F] disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-white"
            >
              {gpuTesting ? '探測中...' : '測試屋企 GPU 連線'}
            </button>
          </div>
          {gpuStatus && (
            <p
              className={`rounded-lg px-2.5 py-1.5 text-[10.5px] font-medium ${
                gpuStatus.kind === 'ok'
                  ? 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                  : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
              }`}
            >
              {gpuStatus.text}
            </p>
          )}
        </div>
      )}

      {/* 離線高精度 OCR 引擎 */}
      <div className="space-y-2 rounded-xl bg-[#F2F2F7]/80 p-3 dark:bg-[#1C1C1E]">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#1D1D1F] dark:text-white">
            <Cpu className="h-3.5 w-3.5 text-[#5856D6] dark:text-[#A5A4FF]" />
            離線高精度 OCR 引擎
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
              isIosNative || onnxCached
                ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                : 'bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]'
            }`}
          >
            {isIosNative ? 'Apple Vision' : onnxCached ? 'ONNX 已快取' : '按需載入'}
          </span>
        </div>
        {isIosNative ? (
          <p className="text-[10.5px] text-[#6E6E73] dark:text-[#AEAEB2]">
            iOS 原生 Apple Vision（自動偵測多國語言 · 0 MB 額外下載，離線約 0.3 秒）
          </p>
        ) : (
          <>
            <p className="text-[10.5px] text-[#6E6E73] dark:text-[#AEAEB2]">
              {onnxCached
                ? 'PaddleOCR ONNX v4（繁簡中英＋XY 座標排版）已儲存本機，離線斷網仍可高精度讀單。'
                : '網頁版首次讀單自動載入約 15.6 MB（PaddleOCR ONNX v4），亦可先在 Wi-Fi 預載；未載入時自動以 Tesseract 保底。'}
            </p>
            {onnxSupported && (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={onnxBusy}
                  onClick={() => void handlePreloadOnnx()}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#5856D6] py-1.5 text-[11px] font-semibold text-white disabled:opacity-50 dark:bg-[#5E5CE6]"
                >
                  <Download className="h-3 w-3" />
                  {onnxBusy ? '處理中...' : onnxCached ? '重新確認模型快取' : '預載離線高精度模型（Wi-Fi）'}
                </button>
                {onnxCached && (
                  <button
                    type="button"
                    disabled={onnxBusy}
                    onClick={() => void handleClearOnnxCache()}
                    className="rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#FF3B30] disabled:opacity-50 dark:bg-[#2C2C2E] dark:text-[#FF453A]"
                  >
                    清除快取
                  </button>
                )}
              </div>
            )}
            {onnxProgress && (
              <p className="text-[10.5px] font-medium text-[#5856D6] dark:text-[#A5A4FF]">
                {onnxProgress}
              </p>
            )}
          </>
        )}
      </div>

      {/* 結束進階摺疊區 */}
        </div>
      )}
    </section>
  );
}

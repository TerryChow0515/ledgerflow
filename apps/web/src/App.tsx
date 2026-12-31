import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  BarChart3,
  BookOpen,
  Camera,
  ChevronDown,
  ClipboardCheck,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  FileText,
  LayoutDashboard,
  MessageSquareText,
  Mic,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {
  isNonLiquidAssetSubType,
  type AccountDto,
  type AiTransactionDraftItemDto,
  type AnalyticsResponseDto,
  type DashboardSummaryDto,
  type JournalEntryDto,
  type LedgerResponseDto,
  type QuickTemplateDto,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import { AppLockOverlay } from './components/AppLockOverlay';
import { EntityIcon } from './components/EntityIcon';
import { GoogleSignInScreen } from './components/GoogleSignInScreen';
import { api, type RefreshScope } from './lib/api';
import { hydrateAppLock, readAppLockSync, type AppLockConfig } from './lib/app-lock';
import { hydrateLocalCryptConfig } from './lib/local-data-encryption';
import { autoSyncCommunityOcrRulesIfStale } from './lib/ocr-template-learning';
import {
  getDriveSyncSnapshot,
  initGoogleDriveSync,
  isGuestModeChosen,
  onCloudVaultPulled,
  subscribeDriveSync,
  syncWithGoogleDrive,
  type DriveSyncSnapshot,
} from './lib/google-drive';
import { localRestoreTrashedEntry } from './lib/local-engine/vault-core';
import {
  getActiveLedgerMeta,
  onActiveLedgerChanged,
  type LedgerBookMeta,
} from './lib/local-engine/vault-store';
import { subscribeNativeAppUrlOpen, subscribeNativeLifecycle, triggerHaptic } from './lib/native';
import { notifyPendingSummaryOnce, syncAppBadgeCount } from './lib/notifications';
import { displayHkd, maskAmountsInText, usePrivacyMode } from './lib/privacy';
import { formatFriendlyErrorMessage } from './lib/error-i18n';
import {
  applyPwaUpdate,
  dismissPwaUpdateBanner,
  subscribePwaUpdate,
} from './lib/pwa-update';
import {
  classifyIncomingFiles,
  consumePendingSharedFiles,
} from './lib/share-target-inbox';
import {
  applyAccentTheme,
  applyThemeMode,
  getSavedAccentTheme,
  getSavedThemeMode,
  hydrateThemePrefs,
} from './lib/theme';
import { DashboardPage } from './pages/DashboardPage';
import type { SettingsSubView } from './pages/SettingsPage';

const AnalyticsPage = lazy(() =>
  import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })),
);
const LedgerPage = lazy(() =>
  import('./pages/LedgerPage').then((m) => ({ default: m.LedgerPage })),
);
const ReviewPage = lazy(() =>
  import('./pages/ReviewPage').then((m) => ({ default: m.ReviewPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);

const QuickEntryModal = lazy(() =>
  import('./components/QuickEntryModal').then((m) => ({ default: m.QuickEntryModal })),
);
const PaydaySplitModal = lazy(() =>
  import('./components/PaydaySplitModal').then((m) => ({ default: m.PaydaySplitModal })),
);
const VoiceQuickEntryModal = lazy(() =>
  import('./components/VoiceQuickEntryModal').then((m) => ({ default: m.VoiceQuickEntryModal })),
);
const AiAssistantModal = lazy(() =>
  import('./components/AiAssistantModal').then((m) => ({ default: m.AiAssistantModal })),
);
const CsvImportModal = lazy(() =>
  import('./components/CsvImportModal').then((m) => ({ default: m.CsvImportModal })),
);
const PdfImportModal = lazy(() =>
  import('./components/PdfImportModal').then((m) => ({ default: m.PdfImportModal })),
);
const GmailImportModal = lazy(() =>
  import('./components/GmailImportModal').then((m) => ({ default: m.GmailImportModal })),
);
const SmsImportModal = lazy(() =>
  import('./components/SmsImportModal').then((m) => ({ default: m.SmsImportModal })),
);
const EditEntryModal = lazy(() =>
  import('./components/EditEntryModal').then((m) => ({ default: m.EditEntryModal })),
);
const ReconcileModal = lazy(() =>
  import('./components/ReconcileModal').then((m) => ({ default: m.ReconcileModal })),
);
const OnboardingModal = lazy(() =>
  import('./components/OnboardingModal').then((m) => ({ default: m.OnboardingModal })),
);

type TabKey = 'dashboard' | 'analytics' | 'ledger' | 'settings' | 'review';
type BottomNavTabKey = 'dashboard' | 'analytics' | 'ledger' | 'settings';

const TAB_TITLES: Record<TabKey, string> = {
  dashboard: '總覽',
  analytics: '報表',
  ledger: '帳本',
  settings: '設定',
  review: '待確認',
};

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [summary, setSummary] = useState<DashboardSummaryDto | null>(null);
  const [ledger, setLedger] = useState<LedgerResponseDto | null>(null);
  const [settings, setSettings] = useState<SettingsResponseDto | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsResponseDto | null>(null);
  const [analyticsOffset, setAnalyticsOffset] = useState<number>(0);
  const [templates, setTemplates] = useState<QuickTemplateDto[]>([]);

  const [hideAmounts, toggleHideAmounts] = usePrivacyMode();

  const [loading, setLoading] = useState(true);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickAutoReceipt, setQuickAutoReceipt] = useState(false);
  const [quickDraft, setQuickDraft] = useState<AiTransactionDraftItemDto | null>(null);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [aiAssistantOpen, setAiAssistantOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [pdfImportOpen, setPdfImportOpen] = useState(false);
  const [gmailImportOpen, setGmailImportOpen] = useState(false);
  const [smsImportOpen, setSmsImportOpen] = useState(false);
  const [sharedPdfFiles, setSharedPdfFiles] = useState<File[] | null>(null);
  const [sharedCsvFile, setSharedCsvFile] = useState<File | null>(null);
  const [sharedOcrFiles, setSharedOcrFiles] = useState<File[] | null>(null);
  const [windowDragActive, setWindowDragActive] = useState(false);
  const [scanMenuOpen, setScanMenuOpen] = useState(false);
  const [reconcileTarget, setReconcileTarget] = useState<AccountDto | null>(null);
  const [editTarget, setEditTarget] = useState<JournalEntryDto | null>(null);
  const [analyticsRefreshNonce, setAnalyticsRefreshNonce] = useState(0);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [pendingShortcutSearch, setPendingShortcutSearch] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const isAuto = params.get('auto') === '1' || params.get('action') === 'auto-entry';
    if (!isAuto) return null;
    const raw = window.location.search;
    window.history.replaceState({}, '', window.location.pathname);
    return raw;
  });

  // v3.1: 多帳本、捷徑自動入帳橫幅、設定子頁快捷跳轉
  const [activeLedgerMeta, setActiveLedgerMeta] = useState<LedgerBookMeta>(() =>
    getActiveLedgerMeta(),
  );
  const [settingsSubViewReq, setSettingsSubViewReq] = useState<SettingsSubView | undefined>(
    undefined,
  );
  const [ledgerSearchReq, setLedgerSearchReq] = useState<string | undefined>(undefined);
  const [shortcutToast, setShortcutToast] = useState<string | null>(null);
  const [paydaySplitAmountCents, setPaydaySplitAmountCents] = useState<number | null>(null);
  const [undoBanner, setUndoBanner] = useState<{
    message: string;
    onUndo: () => Promise<void>;
    extraAction?: { label: string; onClick: () => void };
  } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const undoTimerRef = useRef<number | null>(null);

  const showUndoBanner = useCallback(
    (
      message: string,
      onUndo: () => Promise<void>,
      extraAction?: { label: string; onClick: () => void },
    ) => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
      setUndoBanner({ message, onUndo, extraAction });
      undoTimerRef.current = window.setTimeout(() => {
        undoTimerRef.current = null;
        setUndoBanner(null);
      }, extraAction ? 7500 : 5500);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  // v3.0: 本機優先 + Google Drive 雲端同步與 Face ID / 安全密碼鎖
  const [bootReady, setBootReady] = useState<boolean>(false);
  const [driveSnap, setDriveSnap] = useState<DriveSyncSnapshot>(() => getDriveSyncSnapshot());
  const [guestDismissed, setGuestDismissed] = useState<boolean>(() => isGuestModeChosen());
  const [showSignInOverlay, setShowSignInOverlay] = useState<boolean>(false);
  const [appLockCfg, setAppLockCfg] = useState<AppLockConfig | null>(() => readAppLockSync());
  const [isAppLocked, setIsAppLocked] = useState<boolean>(() => Boolean(readAppLockSync()?.enabled));
  const [pwaUpdateReady, setPwaUpdateReady] = useState<boolean>(false);
  const [fabQuickMenuOpen, setFabQuickMenuOpen] = useState<boolean>(false);
  const [fabHintDismissed, setFabHintDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      return window.localStorage.getItem('ledgerflow-fab-hint-dismissed-v1') === '1';
    } catch {
      return true;
    }
  });
  const [pullDistance, setPullDistance] = useState<number>(0);

  const dismissFabHint = useCallback(() => {
    setFabHintDismissed(true);
    try {
      window.localStorage.setItem('ledgerflow-fab-hint-dismissed-v1', '1');
    } catch {
      // ignore
    }
  }, []);

  const fabLongPressTimerRef = useRef<number | null>(null);
  const fabDidLongPressRef = useRef<boolean>(false);
  const pullStartYRef = useRef<number | null>(null);
  const pullHapticFiredRef = useRef<boolean>(false);

  useEffect(() => subscribePwaUpdate(setPwaUpdateReady), []);

  const routeIncomingFiles = useCallback((files: FileList | File[]) => {
    const { pdfFiles, csvFile, imageFiles } = classifyIncomingFiles(files);
    if (pdfFiles.length > 0) {
      setSharedPdfFiles(pdfFiles);
      setPdfImportOpen(true);
      return true;
    }
    if (csvFile) {
      setSharedCsvFile(csvFile);
      setCsvImportOpen(true);
      return true;
    }
    if (imageFiles.length > 0) {
      setSharedOcrFiles(imageFiles);
      setQuickAutoReceipt(false);
      setQuickDraft(null);
      setQuickModalOpen(true);
      return true;
    }
    return false;
  }, []);

  // v8.0: 接收手機系統「分享 → 智帳通」（Web Share Target）傳入的檔案
  useEffect(() => {
    if (!bootReady || isAppLocked) return;

    const drainShareInbox = async () => {
      const shared = await consumePendingSharedFiles();
      if (shared && shared.files.length > 0) {
        routeIncomingFiles(shared.files);
      }
      if (typeof window !== 'undefined' && window.location.search.includes('shared=1')) {
        const url = new URL(window.location.href);
        url.searchParams.delete('shared');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    };

    void drainShareInbox();

    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'LEDGERFLOW_SHARED_FILES_READY') {
        void drainShareInbox();
      }
    };
    navigator.serviceWorker?.addEventListener?.('message', onSwMessage);
    return () => {
      navigator.serviceWorker?.removeEventListener?.('message', onSwMessage);
    };
  }, [bootReady, isAppLocked, routeIncomingFiles]);

  const backgroundedAtRef = useRef<number | null>(null);
  const settingsStaleRef = useRef(true);
  const analyticsStaleRef = useRef(true);
  const templatesLoadedRef = useRef(false);
  const materializeDoneRef = useRef(false);
  const onboardingCheckedRef = useRef(false);
  const activeTabRef = useRef<TabKey>(activeTab);
  const analyticsOffsetRef = useRef<number>(analyticsOffset);
  const summaryRef = useRef<DashboardSummaryDto | null>(summary);
  const ledgerRef = useRef<LedgerResponseDto | null>(ledger);
  const settingsRef = useRef<SettingsResponseDto | null>(settings);
  const settingsLoadingRef = useRef<boolean>(settingsLoading);
  activeTabRef.current = activeTab;
  analyticsOffsetRef.current = analyticsOffset;
  summaryRef.current = summary;
  ledgerRef.current = ledger;
  settingsRef.current = settings;
  settingsLoadingRef.current = settingsLoading;

  useEffect(() => {
    applyThemeMode(getSavedThemeMode());
    applyAccentTheme(getSavedAccentTheme());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (getSavedThemeMode() === 'system') {
        applyThemeMode('system');
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const handleToggleHideAmounts = useCallback(() => {
    toggleHideAmounts();
  }, [toggleHideAmounts]);

  // v8.6: 瀏覽器／手機返回鍵逐頁關閉彈窗與回退分頁（避免誤直接離開 PWA）
  const tabHistoryRef = useRef<TabKey[]>(['dashboard']);
  const suppressHistoryPushRef = useRef(false);
  const lastPushedTabRef = useRef<TabKey>('dashboard');
  const modalPushedRef = useRef(false);
  const anyBackModalOpen =
    quickModalOpen ||
    voiceModalOpen ||
    aiAssistantOpen ||
    csvImportOpen ||
    pdfImportOpen ||
    gmailImportOpen ||
    smsImportOpen ||
    onboardingOpen ||
    Boolean(editTarget) ||
    Boolean(reconcileTarget) ||
    fabQuickMenuOpen;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (anyBackModalOpen && !modalPushedRef.current) {
      modalPushedRef.current = true;
      window.history.pushState({ lfNav: true, modal: true }, '', window.location.href);
    } else if (!anyBackModalOpen) {
      modalPushedRef.current = false;
    }
  }, [anyBackModalOpen]);

  // 切換分頁時立即捲回頂部，並記錄歷史堆疊供返回鍵逐頁回退
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      if (lastPushedTabRef.current !== activeTab) {
        if (suppressHistoryPushRef.current) {
          suppressHistoryPushRef.current = false;
        } else {
          tabHistoryRef.current.push(activeTab);
          if (tabHistoryRef.current.length > 20) {
            tabHistoryRef.current = tabHistoryRef.current.slice(-20);
          }
          window.history.pushState({ lfNav: true, tab: activeTab }, '', window.location.href);
        }
        lastPushedTabRef.current = activeTab;
      }
    }
  }, [activeTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      if (fabQuickMenuOpen) {
        modalPushedRef.current = false;
        setFabQuickMenuOpen(false);
        return;
      }
      if (editTarget) {
        modalPushedRef.current = false;
        setEditTarget(null);
        return;
      }
      if (reconcileTarget) {
        modalPushedRef.current = false;
        setReconcileTarget(null);
        return;
      }
      if (quickModalOpen) {
        modalPushedRef.current = false;
        setQuickModalOpen(false);
        return;
      }
      if (voiceModalOpen) {
        modalPushedRef.current = false;
        setVoiceModalOpen(false);
        return;
      }
      if (aiAssistantOpen) {
        modalPushedRef.current = false;
        setAiAssistantOpen(false);
        return;
      }
      if (csvImportOpen) {
        modalPushedRef.current = false;
        setCsvImportOpen(false);
        return;
      }
      if (pdfImportOpen) {
        modalPushedRef.current = false;
        setPdfImportOpen(false);
        return;
      }
      if (gmailImportOpen) {
        modalPushedRef.current = false;
        setGmailImportOpen(false);
        return;
      }
      if (smsImportOpen) {
        modalPushedRef.current = false;
        setSmsImportOpen(false);
        return;
      }
      if (onboardingOpen) {
        modalPushedRef.current = false;
        setOnboardingOpen(false);
        return;
      }
      if (activeTab !== 'dashboard') {
        const hist = tabHistoryRef.current;
        if (hist.length > 0 && hist[hist.length - 1] === activeTab) {
          hist.pop();
        }
        const prevTab = hist.length > 0 ? hist[hist.length - 1]! : 'dashboard';
        suppressHistoryPushRef.current = true;
        setActiveTab(prevTab);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [
    activeTab,
    aiAssistantOpen,
    csvImportOpen,
    editTarget,
    fabQuickMenuOpen,
    gmailImportOpen,
    onboardingOpen,
    pdfImportOpen,
    quickModalOpen,
    reconcileTarget,
    smsImportOpen,
    voiceModalOpen,
  ]);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const setRes = await api.getSettings();
      setSettings(setRes);
      settingsStaleRef.current = false;
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '無法載入設定資料'));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await api.getTemplates();
      setTemplates(res.templates);
      templatesLoadedRef.current = true;
    } catch {
      // 非阻斷性載入
    }
  }, []);

  const loadAnalytics = useCallback(async (offset: number) => {
    setAnalyticsLoading(true);
    try {
      const res = await api.getDashboardAnalytics(offset);
      setAnalytics(res);
      analyticsStaleRef.current = false;
    } catch (err) {
      setError(formatFriendlyErrorMessage(err, '無法載入報表分析'));
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  const refreshCore = useCallback(
    async (scope: RefreshScope = 'all') => {
      setLoading(true);
      setError(null);

      if (scope === 'all') {
        settingsStaleRef.current = true;
        analyticsStaleRef.current = true;
        templatesLoadedRef.current = false;
      } else if (scope === 'transactions') {
        analyticsStaleRef.current = true;
      } else if (scope === 'accounts') {
        settingsStaleRef.current = true;
      } else if (scope === 'settings') {
        analyticsStaleRef.current = true;
      } else if (scope === 'sinking_funds') {
        if (activeTabRef.current !== 'settings') {
          settingsStaleRef.current = true;
        }
      }

      try {
        const tasks: Promise<unknown>[] = [];

        if (
          scope === 'all' ||
          scope === 'transactions' ||
          scope === 'accounts' ||
          scope === 'settings' ||
          scope === 'sinking_funds'
        ) {
          tasks.push(
            api.getDashboardSummary().then((sumRes) => {
              setSummary(sumRes);
              syncAppBadgeCount(
                (sumRes.pendingReviewCount ?? 0) + (sumRes.aaReceivablesSummary?.openCount ?? 0),
              );
              notifyPendingSummaryOnce(sumRes);
            }),
          );
        }

        if (scope === 'all' || scope === 'transactions' || scope === 'accounts' || scope === 'settings') {
          tasks.push(
            api.getLedger().then((ledRes) => {
              setLedger(ledRes);
            }),
          );
        }

        if (
          scope === 'settings' ||
          scope === 'all' ||
          ((scope === 'accounts' || scope === 'sinking_funds') &&
            (activeTabRef.current === 'settings' || settingsRef.current !== null))
        ) {
          tasks.push(loadSettings());
        }

        if (
          (scope === 'all' || scope === 'transactions' || scope === 'settings') &&
          activeTabRef.current === 'analytics'
        ) {
          tasks.push(loadAnalytics(analyticsOffsetRef.current));
        }

        if (scope === 'all') {
          tasks.push(loadTemplates());
        }

        await Promise.all(tasks);

        if (scope === 'all' || scope === 'transactions') {
          setAnalyticsRefreshNonce((n) => n + 1);
        }
      } catch (err) {
        setError(formatFriendlyErrorMessage(err, '無法讀取本機帳本資料'));
      } finally {
        setLoading(false);
      }
    },
    [loadAnalytics, loadSettings, loadTemplates],
  );

  const materializeRecurringIfNeeded = useCallback(
    async (refreshAfter = true) => {
      if (materializeDoneRef.current) return;
      materializeDoneRef.current = true;
      try {
        const res = await api.materializeRecurringEntries();
        if (res.generatedCount > 0 && refreshAfter) {
          await refreshCore('transactions');
        }
      } catch {
        materializeDoneRef.current = false;
      }
    },
    [refreshCore],
  );

  // v3.5 啟動：還原 Google Drive 同步狀態、BYOK AI 金鑰、App 安全鎖與原生主題偏好
  useEffect(() => {
    let active = true;
    const unsubDrive = subscribeDriveSync(setDriveSnap);
    const unsubPull = onCloudVaultPulled(() => {
      setActiveLedgerMeta(getActiveLedgerMeta());
      void refreshCore('all');
    });
    const unsubLedger = onActiveLedgerChanged(() => {
      materializeDoneRef.current = false;
      setActiveLedgerMeta(getActiveLedgerMeta());
      void refreshCore('all');
    });

    void hydrateLocalCryptConfig()
      .then(() =>
        Promise.all([
          initGoogleDriveSync(),
          import('./lib/byok-ai').then((m) => m.hydrateByokAiSettings()),
          hydrateAppLock(),
          hydrateThemePrefs(),
        ]),
      )
      .then(([snap, _ai, lock]) => {
        if (!active) return;
        setDriveSnap(snap);
        setGuestDismissed(isGuestModeChosen());
        if (lock?.enabled) {
          setAppLockCfg(lock);
          setIsAppLocked(true);
        }
        setBootReady(true);
      });

    return () => {
      active = false;
      unsubDrive();
      unsubPull();
      unsubLedger();
    };
  }, [refreshCore]);

  useEffect(() => {
    if (!bootReady || isAppLocked) return;
    // 解鎖本機 PIN／Face ID 後重新載入加密儲存的 Gemini / BYOK API Key，避免重開 App 後遺失
    void import('./lib/byok-ai').then((m) => m.hydrateByokAiSettings());
    void refreshCore('all');
    void loadTemplates();
    void materializeRecurringIfNeeded(true);
    void autoSyncCommunityOcrRulesIfStale(24);
  }, [bootReady, isAppLocked, loadTemplates, materializeRecurringIfNeeded, refreshCore]);

  // 監聽背景切換（逾 60 秒自動上鎖 + 返回前景同步）、網路恢復與原生 Deep Link
  useEffect(() => {
    const unsubNative = subscribeNativeLifecycle({
      onBackground() {
        backgroundedAtRef.current = Date.now();
      },
      onResume() {
        const leftAt = backgroundedAtRef.current;
        backgroundedAtRef.current = null;
        if (
          appLockCfg?.enabled &&
          leftAt &&
          Date.now() - leftAt >= (appLockCfg.autoLockAfterSec ?? 60) * 1000
        ) {
          setIsAppLocked(true);
        }
        void syncWithGoogleDrive({ interactive: false });
        void refreshCore('transactions');
      },
      onNetworkChange(connected) {
        setIsOffline(!connected);
        if (connected) {
          void syncWithGoogleDrive({ interactive: false });
          void materializeRecurringIfNeeded(true);
        }
      },
    });

    const unsubUrl = subscribeNativeAppUrlOpen((rawUrl) => {
      try {
        const u = new URL(rawUrl);
        if (u.search) {
          const params = new URLSearchParams(u.search);
          if (params.get('auto') === '1' || params.get('action') === 'auto-entry') {
            setPendingShortcutSearch(u.search);
          } else if (params.get('action') === 'quick-entry') {
            setQuickDraft(null);
            setQuickAutoReceipt(false);
            setQuickModalOpen(true);
          } else if (params.get('action') === 'voice-entry') {
            setVoiceModalOpen(true);
          } else if (params.get('action') === 'ai-assistant') {
            setAiAssistantOpen(true);
          }
        }
      } catch {
        // ignore malformed deep links
      }
    });

    const handleSwMessage = (ev: MessageEvent) => {
      if (ev.data && (ev.data as { type?: string }).type === 'LEDGERFLOW_TRIGGER_SYNC') {
        void syncWithGoogleDrive({ interactive: false });
      }
    };
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      unsubNative();
      unsubUrl();
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [appLockCfg, materializeRecurringIfNeeded, refreshCore]);

  // SEC-01: 捷徑自動入帳僅於啟動完成且 App 未鎖定時處理；未附帶有效 token 改開確認視窗
  useEffect(() => {
    if (!bootReady || isAppLocked || !pendingShortcutSearch) return;
    const searchToRun = pendingShortcutSearch;
    setPendingShortcutSearch(null);
    setGuestDismissed(true);
    void import('./lib/shortcut-auto-entry')
      .then((m) => m.resolveShortcutAutoEntryUrl(searchToRun))
      .then((res) => {
      if (!res) return;
      if (res.mode === 'committed') {
        setShortcutToast(res.result.summaryText);
        void refreshCore('transactions');
        window.setTimeout(() => setShortcutToast(null), 5000);
      } else {
        setQuickDraft(res.draft);
        setQuickAutoReceipt(false);
        setQuickModalOpen(true);
        if (!templatesLoadedRef.current) {
          void loadTemplates();
        }
      }
    });
  }, [bootReady, isAppLocked, loadTemplates, pendingShortcutSearch, refreshCore]);

  useEffect(() => {
    if (typeof window === 'undefined' || !bootReady || isAppLocked) return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    if (action === 'quick-entry') {
      setQuickDraft(null);
      setQuickAutoReceipt(false);
      setQuickModalOpen(true);
      if (!templatesLoadedRef.current) {
        void loadTemplates();
      }
      window.history.replaceState({}, '', window.location.pathname);
    } else if (action === 'voice-entry') {
      setVoiceModalOpen(true);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (action === 'ai-assistant') {
      setAiAssistantOpen(true);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [bootReady, isAppLocked, loadTemplates]);

  useEffect(() => {
    if (onboardingCheckedRef.current) return;
    if (loading || !ledger) return;
    if (!driveSnap.user && !guestDismissed) return;
    onboardingCheckedRef.current = true;
    let done = false;
    try {
      done = window.localStorage.getItem('ledgerflow-onboarding-done-v1') === '1';
    } catch {
      done = false;
    }
    if (ledger.totalCount === 0 && !done) {
      if (!settingsRef.current && !settingsLoadingRef.current) {
        void loadSettings();
      }
      setOnboardingOpen(true);
    }
  }, [driveSnap.user, guestDismissed, ledger, loadSettings, loading]);

  // v4.5: 桌面／iPad 快捷鍵（無彈窗且非輸入焦點時按 N 或 Cmd/Ctrl+K 開快速記帳，按 V 開粵語語音記帳）
  useEffect(() => {
    if (!bootReady || isAppLocked) return;
    const anyModalOpen =
      quickModalOpen ||
      voiceModalOpen ||
      aiAssistantOpen ||
      csvImportOpen ||
      pdfImportOpen ||
      onboardingOpen ||
      Boolean(editTarget) ||
      Boolean(reconcileTarget) ||
      showSignInOverlay;
    if (anyModalOpen) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickDraft(null);
        setQuickAutoReceipt(false);
        setQuickModalOpen(true);
        if (!templatesLoadedRef.current) void loadTemplates();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        setQuickDraft(null);
        setQuickAutoReceipt(false);
        setQuickModalOpen(true);
        if (!templatesLoadedRef.current) void loadTemplates();
      } else if (key === 'v') {
        e.preventDefault();
        setVoiceModalOpen(true);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
    aiAssistantOpen,
    bootReady,
    csvImportOpen,
    editTarget,
    isAppLocked,
    loadTemplates,
    onboardingOpen,
    pdfImportOpen,
    quickModalOpen,
    reconcileTarget,
    showSignInOverlay,
    voiceModalOpen,
  ]);

  // 網路連線狀態與重連同步已統一交由上方 subscribeNativeLifecycle({ onNetworkChange }) 處理（避免 Web 雙重 online 監聽）

  useEffect(() => {
    if (activeTab === 'settings') {
      if (settings === null || settingsStaleRef.current) {
        void loadSettings();
      }
      if (!templatesLoadedRef.current) {
        void loadTemplates();
      }
    } else if (activeTab === 'analytics' && (analytics === null || analyticsStaleRef.current)) {
      void loadAnalytics(analyticsOffset);
    }
  }, [activeTab, analytics, analyticsOffset, loadAnalytics, loadSettings, loadTemplates, settings]);

  const handleOpenQuickEntry = useCallback(() => {
    setQuickDraft(null);
    setQuickModalOpen(true);
    if (!templatesLoadedRef.current) {
      void loadTemplates();
    }
  }, [loadTemplates]);

  const handleOpenQuickDraft = useCallback(
    (draft: AiTransactionDraftItemDto | null) => {
      setQuickDraft(draft);
      setQuickAutoReceipt(false);
      setQuickModalOpen(true);
      if (!templatesLoadedRef.current) {
        void loadTemplates();
      }
    },
    [loadTemplates],
  );

  const handleInstantTemplateLog = useCallback(
    async (tpl: QuickTemplateDto) => {
      if (!tpl.amountCents || tpl.amountCents <= 0 || !tpl.accountId) return;
      const created = await api.createManualTransaction({
        txKind: tpl.txKind,
        merchantName: tpl.merchantName,
        amountCents: tpl.amountCents,
        originalCurrency: 'HKD',
        fxRate: 1,
        accountId: tpl.accountId,
        counterAccountId: tpl.counterAccountId ?? undefined,
        expenseAccountId: tpl.expenseAccountId ?? undefined,
        note: tpl.note ?? `一鍵捷徑：${tpl.title}`,
        excludeFromBudget: tpl.excludeFromBudget,
        isRecurring: false,
        occurredAt: new Date().toISOString(),
      });
      await refreshCore('transactions');
      showUndoBanner(
        `已一鍵入帳：${tpl.title} ${displayHkd(tpl.amountCents, hideAmounts, { hideZeroCents: true })}`,
        async () => {
          await api.deleteTransaction(created.entry.id);
        },
      );
    },
    [hideAmounts, refreshCore, showUndoBanner],
  );

  const handleEditAiDraft = useCallback(
    (draft: AiTransactionDraftItemDto) => {
      setQuickDraft(draft);
      setAiAssistantOpen(false);
      setQuickModalOpen(true);
      if (!templatesLoadedRef.current) {
        void loadTemplates();
      }
    },
    [loadTemplates],
  );

  const handleChangeAnalyticsOffset = useCallback(
    (nextOffset: number) => {
      const clamped = Math.max(-24, Math.min(0, Math.trunc(nextOffset)));
      setAnalyticsOffset(clamped);
      void loadAnalytics(clamped);
    },
    [loadAnalytics],
  );

  const handleOpenEditEntry = useCallback(
    (entry: JournalEntryDto) => {
      setEditTarget(entry);
      if (settings === null && !settingsLoading) {
        void loadSettings();
      }
    },
    [loadSettings, settings, settingsLoading],
  );

  const handleRepayCreditCard = useCallback(
    (cardAccountId: string, amountCents: number) => {
      const currentLedger = ledgerRef.current;
      const firstAsset =
        currentLedger?.assetAccounts.find((a) => !isNonLiquidAssetSubType(a.subType)) ??
        currentLedger?.assetAccounts[0];
      const cardAcc =
        currentLedger?.liabilityAccounts.find((a) => a.id === cardAccountId) ??
        currentLedger?.assetAccounts.find((a) => a.id === cardAccountId);
      const cardName = cardAcc?.name ?? '信用卡';

      setQuickDraft({
        txKind: 'transfer',
        merchantName: `還 ${cardName} 卡數`,
        amountCents,
        originalCurrency: 'HKD',
        originalAmountCents: amountCents,
        fxRate: 1,
        accountId: firstAsset?.id ?? '',
        accountName: firstAsset?.name ?? '',
        counterAccountId: cardAccountId,
        counterAccountName: cardName,
        expenseAccountId: null,
        expenseAccountName: null,
        revenueAccountId: null,
        excludeFromBudget: false,
        occurredAt: new Date().toISOString(),
        note: null,
      });
      setQuickModalOpen(true);
      if (!templatesLoadedRef.current) {
        void loadTemplates();
      }
    },
    [loadTemplates],
  );

  const pendingEntries =
    ledger?.entries.filter((e) => e.status === 'pending_review') ?? [];
  const pendingCount = summary?.pendingReviewCount ?? pendingEntries.length;

  const bottomNav: Array<{ key: BottomNavTabKey; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'dashboard', label: '總覽', icon: LayoutDashboard },
    { key: 'ledger', label: '帳本', icon: BookOpen },
    { key: 'analytics', label: '報表', icon: BarChart3 },
    { key: 'settings', label: '設定', icon: Settings },
  ];

  const isBusy = loading || settingsLoading || analyticsLoading;
  const showFloatingDock = activeTab === 'dashboard' || activeTab === 'ledger';

  const renderNavBtn = (item: {
    key: BottomNavTabKey;
    label: string;
    icon: typeof LayoutDashboard;
  }) => {
    const Icon = item.icon;
    const isActive = activeTab === item.key;
    return (
      <button
        key={item.key}
        type="button"
        onClick={() => setActiveTab(item.key)}
        className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-medium transition-colors active:opacity-60 ${
          isActive
            ? 'lf-accent-text'
            : 'text-[#8E8E93] hover:text-[#1D1D1F] dark:text-[#8E8E93] dark:hover:text-white'
        }`}
      >
        <Icon className="h-[22px] w-[22px]" strokeWidth={isActive ? 2.2 : 1.75} />
        <span className={isActive ? 'font-semibold' : ''}>{item.label}</span>
      </button>
    );
  };

  const handleCloudActionClick = useCallback(() => {
    if (!driveSnap.user) {
      setShowSignInOverlay(true);
      return;
    }
    void syncWithGoogleDrive({ interactive: true }).then((snap) => {
      if (snap.status === 'error' && snap.lastError) {
        setError(snap.lastError);
      } else {
        void refreshCore('all');
      }
    });
  }, [driveSnap.user, refreshCore]);

  if (!bootReady) {
    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-md items-center justify-center bg-[#F2F2F7] text-[13px] text-[#8E8E93] dark:bg-black">
        正在啟動智帳通...
      </div>
    );
  }

  if ((!driveSnap.user && !guestDismissed) || showSignInOverlay) {
    return (
      <GoogleSignInScreen
        dismissible={showSignInOverlay}
        onSignedIn={() => {
          setGuestDismissed(true);
          setShowSignInOverlay(false);
          void refreshCore('all');
        }}
        onContinueLocal={() => {
          setGuestDismissed(true);
          setShowSignInOverlay(false);
        }}
        onClose={() => setShowSignInOverlay(false)}
      />
    );
  }

  if (appLockCfg?.enabled && isAppLocked) {
    return (
      <AppLockOverlay config={appLockCfg} onUnlocked={() => setIsAppLocked(false)} />
    );
  }

  return (
    <div
      className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[#F2F2F7] text-[#1D1D1F] dark:bg-black dark:text-white"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          if (!pdfImportOpen && !csvImportOpen && !quickModalOpen) {
            setWindowDragActive(true);
          }
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setWindowDragActive(false);
        }
      }}
      onDrop={(e) => {
        setWindowDragActive(false);
        if (pdfImportOpen || csvImportOpen || quickModalOpen) return;
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          routeIncomingFiles(e.dataTransfer.files);
        }
      }}
    >
      {windowDragActive && (
        <div
          onDragLeave={() => setWindowDragActive(false)}
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6 backdrop-blur-xs animate-fade-in"
        >
          <div className="flex max-w-xs flex-col items-center gap-2 rounded-3xl border-2 border-dashed border-[#007AFF] bg-white/95 px-6 py-7 text-center shadow-2xl dark:border-[#0A84FF] dark:bg-[#1C1C1E]/95">
            <Upload className="h-8 w-8 text-[#007AFF] dark:text-[#0A84FF]" />
            <p className="text-[15px] font-bold text-[#1D1D1F] dark:text-white">
              放開即自動匯入帳本
            </p>
            <p className="text-[11.5px] text-[#6E6E73] dark:text-[#AEAEB2]">
              支援多份 PDF 月結單、CSV 帳單或多張收據／截圖相片
            </p>
          </div>
        </div>
      )}
      {/* iOS 毛玻璃頂部工具列 */}
      <header className="ios-vibrancy sticky top-0 z-30 px-4 pb-2 safe-top">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setSettingsSubViewReq('ledgers');
              setActiveTab('settings');
            }}
            className="inline-flex min-w-0 items-center gap-1 rounded-full bg-[#767680]/10 px-2.5 py-1 text-[12px] font-semibold tracking-tight text-[#1D1D1F] transition active:scale-95 dark:bg-[#767680]/24 dark:text-white"
            title="切換或建立多帳本"
          >
            <span className="lf-icon-squircle inline-flex h-5 w-5 items-center justify-center rounded-md">
              <EntityIcon icon={activeLedgerMeta.icon} size={12} />
            </span>
            <span className="max-w-[105px] truncate">{activeLedgerMeta.name}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8E8E93]" />
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAiAssistantOpen(true)}
              className="lf-accent-soft inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold transition active:scale-95"
              aria-label="開啟 AI 財務助手"
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI 助手
            </button>
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('review')}
                className={`inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold transition active:opacity-70 ${
                  activeTab === 'review'
                    ? 'bg-[#FF9500] text-white'
                    : 'bg-[#FF9500]/15 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                }`}
                aria-label="前往待確認收件匣"
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                {pendingCount}
              </button>
            )}
            <button
              type="button"
              onClick={handleCloudActionClick}
              disabled={driveSnap.status === 'syncing'}
              className={`flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95 ${
                driveSnap.status === 'synced'
                  ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                  : driveSnap.status === 'syncing'
                    ? 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
                    : driveSnap.status === 'needs_reauth' || driveSnap.status === 'error'
                      ? 'bg-[#FF9500]/16 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]'
                      : 'bg-[#767680]/12 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white'
              }`}
              aria-label={
                driveSnap.user
                  ? driveSnap.status === 'synced'
                    ? 'Google Drive 已同步（點擊立即同步）'
                    : '點擊同步 Google Drive'
                  : '登入 Google 同步雲端帳本'
              }
              title={
                driveSnap.user
                  ? driveSnap.status === 'synced'
                    ? `已同步（${driveSnap.user.email}）`
                    : driveSnap.status === 'needs_reauth'
                      ? '點擊重新授權並同步 Google Drive'
                      : '同步 Google Drive'
                  : '登入 Google 啟用雲端同步'
              }
            >
              {driveSnap.status === 'syncing' ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : isOffline ? (
                <CloudOff className="h-4 w-4" />
              ) : (
                <Cloud className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={handleToggleHideAmounts}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/12 text-[#1D1D1F] transition active:scale-95 dark:bg-[#767680]/28 dark:text-white"
              aria-label={hideAmounts ? '顯示金額' : '隱藏金額'}
              title={hideAmounts ? '顯示金額' : '隱藏金額'}
            >
              {hideAmounts ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* 主內容區域（含 Authentic iOS Large Title + 語音／掃單快捷鍵 + 下拉更新手勢） */}
      <main
        className="flex-1 px-4 pt-1 pb-28"
        onTouchStart={(e) => {
          if (e.touches.length !== 1 || window.scrollY > 2 || isBusy) {
            pullStartYRef.current = null;
            return;
          }
          pullStartYRef.current = e.touches[0]!.clientY;
          pullHapticFiredRef.current = false;
        }}
        onTouchMove={(e) => {
          const startY = pullStartYRef.current;
          if (startY === null || e.touches.length !== 1) return;
          if (window.scrollY > 2) {
            pullStartYRef.current = null;
            setPullDistance(0);
            return;
          }
          const dy = e.touches[0]!.clientY - startY;
          if (dy <= 0) {
            setPullDistance(0);
            return;
          }
          const damped = Math.min(88, Math.round(dy * 0.48));
          setPullDistance(damped);
          if (damped >= 62 && !pullHapticFiredRef.current) {
            pullHapticFiredRef.current = true;
            triggerHaptic('light');
          }
        }}
        onTouchEnd={() => {
          if (pullDistance >= 62) {
            void refreshCore('all');
            if (driveSnap.user && !isOffline) {
              void syncWithGoogleDrive({ interactive: false });
            }
          }
          pullStartYRef.current = null;
          pullHapticFiredRef.current = false;
          setPullDistance(0);
        }}
        onTouchCancel={() => {
          pullStartYRef.current = null;
          pullHapticFiredRef.current = false;
          setPullDistance(0);
        }}
      >
        {pullDistance > 12 && (
          <div
            className="mb-2 flex items-center justify-center overflow-hidden transition-opacity"
            style={{ height: `${Math.min(44, pullDistance * 0.65)}px` }}
          >
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 px-3 py-1 text-[11px] font-semibold text-[#6E6E73] shadow-xs dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
              <RefreshCw
                className={`h-3.5 w-3.5 lf-accent-text transition-transform ${
                  pullDistance >= 62 ? 'rotate-180' : ''
                }`}
              />
              {pullDistance >= 62 ? '放開立即更新' : '下拉重新整理'}
            </span>
          </div>
        )}
        <div className="mb-3 flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-baseline gap-2 min-w-0">
            <h1 className="text-[30px] font-bold leading-tight tracking-[-0.025em] text-[#1D1D1F] dark:text-white">
              {TAB_TITLES[activeTab]}
            </h1>
            {summary && (
              <span className="truncate text-[12px] font-medium tabular-nums text-[#8E8E93]">
                {summary.cycleLabel}
              </span>
            )}
          </div>

          {showFloatingDock && (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setVoiceModalOpen(true)}
                className="lf-glass-icon-btn flex h-9 w-9 items-center justify-center rounded-full text-[#1D1D1F] transition duration-150 active:scale-92 dark:text-white"
                aria-label="用講的記帳（免費本機粵語）"
                title="用講的記帳（免 AI）"
              >
                <Mic className="h-4 w-4 lf-accent-text" />
              </button>
              <div className="relative">
                {scanMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setScanMenuOpen(false)}
                      aria-hidden="true"
                    />
                    <div className="absolute top-11 right-0 z-30 w-52 space-y-1 rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-2xl animate-fade-in dark:border-white/[0.14] dark:bg-[#2C2C2E]">
                      <button
                        type="button"
                        onClick={() => {
                          setScanMenuOpen(false);
                          setPdfImportOpen(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold text-[#1D1D1F] transition active:bg-black/[0.06] dark:text-white dark:active:bg-white/[0.08]"
                      >
                        <FileText className="h-4 w-4 shrink-0 lf-accent-text" />
                        <span>讀取 PDF 月結單</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setScanMenuOpen(false);
                          setQuickAutoReceipt(true);
                          handleOpenQuickEntry();
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold text-[#1D1D1F] transition active:bg-black/[0.06] dark:text-white dark:active:bg-white/[0.08]"
                      >
                        <Camera className="h-4 w-4 shrink-0 lf-accent-text" />
                        <span>拍攝／上傳單張收據</span>
                      </button>
                    </div>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setScanMenuOpen((v) => !v)}
                  className="lf-glass-icon-btn flex h-9 w-9 items-center justify-center rounded-full text-[#1D1D1F] transition duration-150 active:scale-92 dark:text-white"
                  aria-label="讀取 PDF 月結單或拍攝收據"
                  title="讀取 PDF 月結單／拍攝收據"
                >
                  <Camera className="h-4 w-4 lf-accent-text" />
                </button>
              </div>
            </div>
          )}
        </div>

        {pwaUpdateReady && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-[#007AFF]/25 bg-[#007AFF]/10 px-3.5 py-2.5 text-xs shadow-sm animate-fade-in dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/16">
            <button
              type="button"
              onClick={() => void applyPwaUpdate()}
              className="flex min-w-0 flex-1 items-center gap-2 text-left font-semibold text-[#007AFF] active:opacity-70 dark:text-[#64D2FF]"
            >
              <ArrowUpCircle className="h-4 w-4 shrink-0" />
              <span className="truncate">已有新版本可用 · 點擊立即更新</span>
            </button>
            <button
              type="button"
              onClick={() => dismissPwaUpdateBanner()}
              aria-label="稍後更新"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#8E8E93] transition active:bg-black/5 dark:active:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {shortcutToast && (
          <div className="mb-4 rounded-2xl bg-[#34C759] px-4 py-2.5 text-xs font-bold text-white shadow-sm animate-fade-in dark:bg-[#30D158]">
            {maskAmountsInText(shortcutToast, hideAmounts)}
          </div>
        )}

        {isOffline && (
          <div className="mb-4 flex items-center gap-2 rounded-2xl bg-[#FF9500]/14 px-3.5 py-2.5 text-xs font-semibold text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              {driveSnap.user
                ? '離線模式：本機記帳與報表照常即時更新，恢復連線後自動同步至 Google Drive'
                : '離線模式：本機帳本與收據照常運作，無需網路連線'}
            </span>
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-2xl bg-[#FF3B30]/10 px-4 py-3 text-xs text-[#FF3B30] dark:bg-[#FF453A]/15 dark:text-[#FF453A]">
            <p className="font-semibold">連線錯誤</p>
            <p className="mt-0.5 opacity-90">{error}</p>
          </div>
        )}

        <div key={activeTab} className="animate-tab-enter">
          <Suspense
            fallback={
              <div className="space-y-4">
                <div className="h-32 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />
                <div className="h-52 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />
              </div>
            }
          >
            {activeTab === 'dashboard' && (
              <DashboardPage
                summary={summary}
                recentEntries={ledger?.entries ?? []}
                loading={loading}
                hideAmounts={hideAmounts}
                paymentAccounts={[
                  ...(ledger?.assetAccounts ?? []),
                  ...(ledger?.liabilityAccounts ?? []),
                ]}
                templates={templates}
                onAaReceivablesChanged={() => void refreshCore('transactions')}
                onRepayCreditCard={handleRepayCreditCard}
                onGoToReview={() => setActiveTab('review')}
                onGoToLedger={() => setActiveTab('ledger')}
                onEditEntry={handleOpenEditEntry}
                onOpenAiAssistant={() => setAiAssistantOpen(true)}
                onOpenQuickDraft={handleOpenQuickDraft}
                onInstantTemplateLog={handleInstantTemplateLog}
                onSinkingFundsChanged={() => void refreshCore('sinking_funds')}
                onOpenBudgetSettings={() => {
                  setSettingsSubViewReq('budget');
                  setActiveTab('settings');
                }}
              />
            )}

            {activeTab === 'analytics' && (
              <AnalyticsPage
                analytics={analytics}
                cycleOffset={analyticsOffset}
                loading={analyticsLoading}
                hideAmounts={hideAmounts}
                refreshNonce={analyticsRefreshNonce}
                onChangeCycleOffset={handleChangeAnalyticsOffset}
                onEditEntry={handleOpenEditEntry}
                onQuickAddDraft={handleOpenQuickDraft}
                onSelectMerchant={(merchantName) => {
                  setLedgerSearchReq(merchantName);
                  setActiveTab('ledger');
                }}
              />
            )}

            {activeTab === 'review' && (
              <ReviewPage
                pendingEntries={pendingEntries}
                expenseAccounts={ledger?.expenseAccounts ?? []}
                paymentAccounts={[
                  ...(ledger?.assetAccounts ?? []),
                  ...(ledger?.liabilityAccounts ?? []),
                ]}
                loading={loading}
                onConfirmed={() => void refreshCore('transactions')}
                onBackToDashboard={() => setActiveTab('dashboard')}
              />
            )}

            {activeTab === 'ledger' && (
              <LedgerPage
                ledger={ledger}
                summary={summary}
                loading={loading}
                hideAmounts={hideAmounts}
                onToggleHideAmounts={handleToggleHideAmounts}
                onReconcile={(acc) => setReconcileTarget(acc)}
                onEditEntry={handleOpenEditEntry}
                onDuplicateEntry={(entry) => {
                  if (entry.txKind === 'adjustment') return;
                  const payLine = entry.lines.find(
                    (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
                  );
                  const counterLine =
                    entry.txKind === 'transfer'
                      ? entry.lines.find(
                          (l) =>
                            (l.accountKind === 'asset' || l.accountKind === 'liability') &&
                            l.accountId !== payLine?.accountId,
                        )
                      : undefined;
                  const expLine = entry.lines.find((l) => l.accountKind === 'expense');
                  const revLine = entry.lines.find((l) => l.accountKind === 'revenue');
                  handleOpenQuickDraft({
                    txKind: entry.txKind,
                    merchantName: entry.merchantName,
                    amountCents: entry.amountCents,
                    originalCurrency: entry.originalCurrency,
                    originalAmountCents: entry.originalAmountCents ?? entry.amountCents,
                    fxRate: entry.fxRate ?? 1,
                    accountId: payLine?.accountId ?? '',
                    accountName: payLine?.accountName ?? '',
                    counterAccountId: counterLine?.accountId ?? null,
                    counterAccountName: counterLine?.accountName ?? null,
                    expenseAccountId: expLine?.accountId ?? null,
                    expenseAccountName: expLine?.accountName ?? null,
                    revenueAccountId: revLine?.accountId ?? null,
                    excludeFromBudget: entry.excludeFromBudget,
                    occurredAt: new Date().toISOString(),
                    note: entry.note,
                  });
                }}
                onOpenCsvImport={() => setCsvImportOpen(true)}
                onRepayCreditCard={handleRepayCreditCard}
                onShowUndoBanner={showUndoBanner}
                initialSearchQuery={ledgerSearchReq}
                onInitialSearchConsumed={() => setLedgerSearchReq(undefined)}
                onChanged={(scope = 'transactions') => void refreshCore(scope)}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsPage
                key={activeLedgerMeta.id}
                settings={settings}
                templates={templates}
                loading={settingsLoading}
                hideAmounts={hideAmounts}
                initialSubView={settingsSubViewReq}
                onSubViewConsumed={() => setSettingsSubViewReq(undefined)}
                onUpdated={(scope: RefreshScope = 'settings') => void refreshCore(scope)}
                onRestored={() => void refreshCore('all')}
                onTemplatesChanged={() => void loadTemplates()}
                onOpenCsvImport={() => setCsvImportOpen(true)}
                onOpenPdfImport={() => setPdfImportOpen(true)}
                onOpenGmailImport={() => setGmailImportOpen(true)}
                onOpenSmsImport={() => setSmsImportOpen(true)}
                onOpenOnboarding={() => {
                  if (!settings && !settingsLoading) {
                    void loadSettings();
                  }
                  setOnboardingOpen(true);
                }}
                onOpenVoiceEntry={() => setVoiceModalOpen(true)}
                onAppLockChanged={(cfg) => {
                  setAppLockCfg(cfg);
                  if (!cfg?.enabled) setIsAppLocked(false);
                }}
                onLockNow={() => setIsAppLocked(true)}
                onCloudPulled={() => void refreshCore('all')}
                onLedgerSwitched={() => {
                  if (undoTimerRef.current !== null) {
                    window.clearTimeout(undoTimerRef.current);
                    undoTimerRef.current = null;
                  }
                  setUndoBanner(null);
                  setActiveLedgerMeta(getActiveLedgerMeta());
                  void refreshCore('all');
                }}
              />
            )}
          </Suspense>
        </div>
      </main>

      {/* v3.3: 4.5 秒即時 Undo 復原膠囊條 */}
      {undoBanner && (
        <div className="fixed inset-x-0 bottom-[86px] z-40 mx-auto max-w-md px-4 safe-bottom animate-fade-in">
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#1D1D1F]/95 px-4 py-2.5 text-[12px] text-white shadow-xl backdrop-blur-xl dark:bg-[#2C2C2E]/96">
            <span className="truncate font-medium">
              {maskAmountsInText(undoBanner.message, hideAmounts)}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {undoBanner.extraAction && (
                <button
                  type="button"
                  onClick={() => {
                    const fn = undoBanner.extraAction?.onClick;
                    if (undoTimerRef.current !== null) {
                      window.clearTimeout(undoTimerRef.current);
                      undoTimerRef.current = null;
                    }
                    setUndoBanner(null);
                    fn?.();
                  }}
                  className="shrink-0 rounded-full bg-[#34C759] px-3 py-1 text-[12px] font-bold text-white transition active:scale-95 dark:bg-[#30D158] dark:text-[#1D1D1F]"
                >
                  {undoBanner.extraAction.label}
                </button>
              )}
              <button
                type="button"
                disabled={undoBusy}
                onClick={async () => {
                  if (undoBusy) return;
                  setUndoBusy(true);
                  if (undoTimerRef.current !== null) {
                    window.clearTimeout(undoTimerRef.current);
                    undoTimerRef.current = null;
                  }
                  try {
                    await undoBanner.onUndo();
                    setUndoBanner(null);
                    void refreshCore('transactions');
                  } finally {
                    setUndoBusy(false);
                  }
                }}
                className="lf-accent-text shrink-0 rounded-full bg-white/12 px-3 py-1 text-[12px] font-bold transition active:scale-95 disabled:opacity-50"
              >
                {undoBusy ? '復原中...' : '撤銷'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* v7.7: 長按中央「＋ 記帳」彈出單手快捷動作選單 */}
      {fabQuickMenuOpen && (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/25 backdrop-blur-[2px] animate-fade-in"
            onClick={() => setFabQuickMenuOpen(false)}
            aria-hidden="true"
          />
          <div
            role="menu"
            aria-label="長按快捷記帳選單"
            className="fixed inset-x-0 bottom-[88px] z-40 mx-auto max-w-xs px-4 safe-bottom animate-sheet-up"
          >
            <div className="lf-floating-island grid grid-cols-2 gap-2 rounded-[24px] p-2.5">
              <button
                type="button"
                onClick={() => {
                  setFabQuickMenuOpen(false);
                  setVoiceModalOpen(true);
                }}
                className="flex items-center gap-2 rounded-2xl bg-white/90 px-3 py-2.5 text-left text-[12px] font-bold text-[#1D1D1F] shadow-2xs transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
              >
                <Mic className="h-4 w-4 shrink-0 lf-accent-text" />
                <span>粵語語音</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFabQuickMenuOpen(false);
                  setQuickAutoReceipt(true);
                  handleOpenQuickEntry();
                }}
                className="flex items-center gap-2 rounded-2xl bg-white/90 px-3 py-2.5 text-left text-[12px] font-bold text-[#1D1D1F] shadow-2xs transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
              >
                <Camera className="h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                <span>掃描收據</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFabQuickMenuOpen(false);
                  setPdfImportOpen(true);
                }}
                className="flex items-center gap-2 rounded-2xl bg-white/90 px-3 py-2.5 text-left text-[12px] font-bold text-[#1D1D1F] shadow-2xs transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
              >
                <FileText className="h-4 w-4 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]" />
                <span>PDF 月結單</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFabQuickMenuOpen(false);
                  setAiAssistantOpen(true);
                }}
                className="flex items-center gap-2 rounded-2xl bg-white/90 px-3 py-2.5 text-left text-[12px] font-bold text-[#1D1D1F] shadow-2xs transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
              >
                <Sparkles className="h-4 w-4 shrink-0 text-[#5856D6] dark:text-[#A5A4FF]" />
                <span>問 AI 助手</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFabQuickMenuOpen(false);
                  setSmsImportOpen(true);
                }}
                className="col-span-2 flex items-center justify-center gap-2 rounded-2xl bg-white/90 px-3 py-2 text-center text-[12px] font-bold text-[#1D1D1F] shadow-2xs transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
              >
                <MessageSquareText className="h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                <span>貼上銀行 SMS</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* v7.8: 新手首次手勢微提示（長按 ＋記帳） */}
      {!fabHintDismissed && !fabQuickMenuOpen && !undoBanner && activeTab === 'dashboard' && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[74px] z-30 mx-auto flex max-w-md justify-center px-4 safe-bottom animate-fade-in">
          <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/95 py-1 pr-1.5 pl-3 text-[11px] font-semibold text-[#1D1D1F] shadow-md backdrop-blur-md dark:border-white/[0.14] dark:bg-[#2C2C2E]/95 dark:text-white">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 shrink-0 lf-accent-text" />
              長按「＋」可快速開語音／掃單／月結單
            </span>
            <button
              type="button"
              onClick={dismissFabHint}
              aria-label="關閉長按提示"
              className="flex h-5 w-5 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-white/12 dark:text-[#AEAEB2]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* v8.6: 底部漸層襯底，防止深色模式捲動文字從懸浮膠囊下方縫隙微露 */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-20 h-20 bg-gradient-to-t from-[#F2F2F7] via-[#F2F2F7]/90 to-transparent dark:from-[#000000] dark:via-[#000000]/92 dark:to-transparent"
      />

      {/* v7.0 + v7.7 單層懸浮毛玻璃導覽島（點擊記帳，長按彈出語音／掃單／PDF／AI 快捷選單） */}
      <nav
        aria-label="主導覽列"
        className="pointer-events-none fixed inset-x-0 bottom-2 z-30 mx-auto max-w-md px-3.5 safe-bottom"
      >
        <div className="lf-floating-island pointer-events-auto grid grid-cols-5 items-center gap-0.5 rounded-[28px] px-1.5 py-1.5">
          {renderNavBtn(bottomNav[0]!)}
          {renderNavBtn(bottomNav[1]!)}
          <div className="flex items-center justify-center px-0.5">
            <button
              type="button"
              onPointerDown={() => {
                if (fabLongPressTimerRef.current !== null) {
                  window.clearTimeout(fabLongPressTimerRef.current);
                }
                fabDidLongPressRef.current = false;
                fabLongPressTimerRef.current = window.setTimeout(() => {
                  fabLongPressTimerRef.current = null;
                  fabDidLongPressRef.current = true;
                  triggerHaptic('medium');
                  dismissFabHint();
                  setFabQuickMenuOpen((v) => !v);
                }, 420);
              }}
              onPointerUp={() => {
                if (fabLongPressTimerRef.current !== null) {
                  window.clearTimeout(fabLongPressTimerRef.current);
                  fabLongPressTimerRef.current = null;
                }
              }}
              onPointerLeave={() => {
                if (fabLongPressTimerRef.current !== null) {
                  window.clearTimeout(fabLongPressTimerRef.current);
                  fabLongPressTimerRef.current = null;
                }
              }}
              onPointerCancel={() => {
                if (fabLongPressTimerRef.current !== null) {
                  window.clearTimeout(fabLongPressTimerRef.current);
                  fabLongPressTimerRef.current = null;
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                dismissFabHint();
                setFabQuickMenuOpen((v) => !v);
              }}
              onClick={() => {
                if (fabDidLongPressRef.current) {
                  fabDidLongPressRef.current = false;
                  return;
                }
                setFabQuickMenuOpen(false);
                setQuickAutoReceipt(false);
                handleOpenQuickEntry();
              }}
              className="lf-fab-raised lf-cta-pulse -mt-4 flex h-12 w-12 items-center justify-center rounded-full transition duration-150 active:scale-[0.92]"
              aria-label="記一筆收入或支出（長按開啟語音與掃單選單）"
              title="點擊記帳 · 長按開啟語音／掃單／PDF 選單"
            >
              <Plus className="h-5.5 w-5.5 shrink-0" strokeWidth={2.6} />
              <span className="sr-only">記帳</span>
            </button>
          </div>
          {renderNavBtn(bottomNav[2]!)}
          {renderNavBtn(bottomNav[3]!)}
        </div>
      </nav>

      {/* Modals (lazy-loaded on demand) */}
      <Suspense fallback={null}>
        {quickModalOpen && (
          <QuickEntryModal
            open={quickModalOpen}
            initialDraft={quickDraft}
            autoTriggerReceipt={quickAutoReceipt}
            initialOcrFiles={sharedOcrFiles}
            onInitialOcrFilesConsumed={() => setSharedOcrFiles(null)}
            onClose={() => {
              setQuickModalOpen(false);
              setQuickAutoReceipt(false);
              setQuickDraft(null);
              setSharedOcrFiles(null);
            }}
            onSuccess={() => void refreshCore('transactions')}
            onCreated={(entry) =>
              showUndoBanner(
                `已記帳「${entry.merchantName}」${displayHkd(entry.amountCents, hideAmounts)}`,
                async () => {
                  await api.deleteTransaction(entry.id);
                },
                entry.txKind === 'income' && !entry.excludeFromBudget && entry.amountCents >= 100_000
                  ? {
                      label: '一鍵分帳',
                      onClick: () => setPaydaySplitAmountCents(entry.amountCents),
                    }
                  : undefined,
              )
            }
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            revenueAccounts={ledger?.revenueAccounts ?? []}
            envelopes={summary?.envelopes ?? []}
            templates={templates}
            availableTags={ledger?.availableTags ?? []}
            onTemplatesChanged={() => void loadTemplates()}
          />
        )}

        {paydaySplitAmountCents !== null && (
          <PaydaySplitModal
            open={paydaySplitAmountCents !== null}
            initialIncomeCents={paydaySplitAmountCents}
            hideAmounts={hideAmounts}
            onClose={() => setPaydaySplitAmountCents(null)}
            onApplied={() => void refreshCore('all')}
          />
        )}

        {voiceModalOpen && (
          <VoiceQuickEntryModal
            open={voiceModalOpen}
            onClose={() => setVoiceModalOpen(false)}
            onSuccess={() => void refreshCore('transactions')}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            revenueAccounts={ledger?.revenueAccounts ?? []}
          />
        )}

        {aiAssistantOpen && (
          <AiAssistantModal
            open={aiAssistantOpen}
            hideAmounts={hideAmounts}
            onClose={() => setAiAssistantOpen(false)}
            onPosted={() => void refreshCore('transactions')}
            onEditDraft={handleEditAiDraft}
          />
        )}

        {csvImportOpen && (
          <CsvImportModal
            open={csvImportOpen}
            initialFile={sharedCsvFile}
            onInitialFileConsumed={() => setSharedCsvFile(null)}
            onClose={() => {
              setCsvImportOpen(false);
              setSharedCsvFile(null);
            }}
            onSuccess={() => void refreshCore('all')}
            onAccountCreated={() => void refreshCore('accounts')}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
          />
        )}

        {pdfImportOpen && (
          <PdfImportModal
            open={pdfImportOpen}
            initialFiles={sharedPdfFiles}
            onInitialFilesConsumed={() => setSharedPdfFiles(null)}
            onClose={() => {
              setPdfImportOpen(false);
              setSharedPdfFiles(null);
            }}
            onSuccess={() => void refreshCore('all')}
            onAccountCreated={() => void refreshCore('accounts')}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            revenueAccounts={ledger?.revenueAccounts ?? []}
          />
        )}

        {gmailImportOpen && (
          <GmailImportModal
            open={gmailImportOpen}
            onClose={() => setGmailImportOpen(false)}
            onSuccess={() => void refreshCore('transactions')}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
          />
        )}

        {smsImportOpen && (
          <SmsImportModal
            open={smsImportOpen}
            onClose={() => setSmsImportOpen(false)}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            onImported={(count) => {
              setShortcutToast(`已由銀行 SMS 匯入 ${count} 筆交易`);
              window.setTimeout(() => setShortcutToast(null), 3500);
              void refreshCore('transactions');
            }}
          />
        )}

        {reconcileTarget && (
          <ReconcileModal
            account={reconcileTarget}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            onClose={() => setReconcileTarget(null)}
            onSuccess={() => void refreshCore('transactions')}
          />
        )}

        {editTarget && (
          <EditEntryModal
            entry={editTarget}
            hideAmounts={hideAmounts}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            archivedAccounts={ledger?.archivedAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            allExpenseAccounts={settings?.allExpenseAccounts ?? ledger?.expenseAccounts ?? []}
            revenueAccounts={ledger?.revenueAccounts ?? []}
            availableTags={ledger?.availableTags ?? []}
            onClose={() => setEditTarget(null)}
            onSuccess={() => void refreshCore('transactions')}
            onDeleted={(deletedEntry) =>
              showUndoBanner(
                `已移至最近刪除：${deletedEntry.merchantName}（30 天內可還原）`,
                async () => {
                  await localRestoreTrashedEntry(deletedEntry.id);
                },
              )
            }
          />
        )}

        {onboardingOpen && (
          <OnboardingModal
            open={onboardingOpen}
            settings={settings}
            settingsLoading={settingsLoading}
            accounts={[
              ...(ledger?.assetAccounts ?? []),
              ...(ledger?.liabilityAccounts ?? []),
            ]}
            onClose={() => setOnboardingOpen(false)}
            onCompleted={() => void refreshCore('all')}
            onAccountsChanged={() => void refreshCore('all')}
          />
        )}
      </Suspense>
    </div>
  );
}
export default App;

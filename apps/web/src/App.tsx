import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookOpen,
  Camera,
  ChevronDown,
  ClipboardCheck,
  Cloud,
  CloudOff,
  CloudUpload,
  Eye,
  EyeOff,
  FileText,
  LayoutDashboard,
  Mic,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
  WifiOff,
} from 'lucide-react';
import {
  formatHkd,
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
import { GoogleSignInScreen } from './components/GoogleSignInScreen';
import { api, type RefreshScope } from './lib/api';
import { hydrateAppLock, readAppLockSync, type AppLockConfig } from './lib/app-lock';
import { hydrateByokAiSettings } from './lib/byok-ai';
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
import { getActiveLedgerMeta, type LedgerBookMeta } from './lib/local-engine/vault-store';
import { subscribeNativeLifecycle } from './lib/native';
import { notifyPendingSummaryOnce, syncAppBadgeCount } from './lib/notifications';
import {
  clearOfflineQueueItemError,
  hydrateOfflineQueue,
  readOfflineQueue,
  removeOfflineQueueItems,
  syncOfflineQueue,
  type OfflineQueueItem,
} from './lib/offline-queue';
import { displayHkd, getSavedPrivacyMode, savePrivacyMode } from './lib/privacy';
import { processShortcutAutoEntryUrl } from './lib/shortcut-auto-entry';
import {
  applyAccentTheme,
  applyThemeMode,
  getSavedAccentTheme,
  getSavedThemeMode,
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

  const [hideAmounts, setHideAmounts] = useState<boolean>(() => getSavedPrivacyMode());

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
  const [scanMenuOpen, setScanMenuOpen] = useState(false);
  const [reconcileTarget, setReconcileTarget] = useState<AccountDto | null>(null);
  const [editTarget, setEditTarget] = useState<JournalEntryDto | null>(null);
  const [analyticsRefreshNonce, setAnalyticsRefreshNonce] = useState(0);
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueueItem[]>(() => readOfflineQueue());
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  // v3.1: 多帳本、捷徑自動入帳橫幅、設定子頁快捷跳轉
  const [activeLedgerMeta, setActiveLedgerMeta] = useState<LedgerBookMeta>(() =>
    getActiveLedgerMeta(),
  );
  const [settingsSubViewReq, setSettingsSubViewReq] = useState<SettingsSubView | undefined>(
    undefined,
  );
  const [shortcutToast, setShortcutToast] = useState<string | null>(null);
  const [undoBanner, setUndoBanner] = useState<{
    message: string;
    onUndo: () => Promise<void>;
  } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const undoTimerRef = useRef<number | null>(null);

  const showUndoBanner = useCallback(
    (message: string, onUndo: () => Promise<void>) => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
      setUndoBanner({ message, onUndo });
      undoTimerRef.current = window.setTimeout(() => {
        undoTimerRef.current = null;
        setUndoBanner(null);
      }, 4500);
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

  const backgroundedAtRef = useRef<number | null>(null);
  const settingsStaleRef = useRef(true);
  const analyticsStaleRef = useRef(true);
  const templatesLoadedRef = useRef(false);
  const syncLockRef = useRef(false);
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
    setHideAmounts((prev) => {
      const next = !prev;
      savePrivacyMode(next);
      return next;
    });
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const setRes = await api.getSettings();
      setSettings(setRes);
      settingsStaleRef.current = false;
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法載入設定資料');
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
      setError(err instanceof Error ? err.message : '無法載入報表分析');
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

        if (scope === 'all' || scope === 'transactions' || scope === 'accounts') {
          tasks.push(
            api.getLedger().then((ledRes) => {
              setLedger(ledRes);
            }),
          );
        }

        if (scope === 'settings') {
          tasks.push(loadSettings());
        } else if (
          (scope === 'all' || scope === 'accounts' || scope === 'sinking_funds') &&
          activeTabRef.current === 'settings'
        ) {
          tasks.push(loadSettings());
        }

        if ((scope === 'all' || scope === 'transactions') && activeTabRef.current === 'analytics') {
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
        setError(err instanceof Error ? err.message : '無法讀取本機帳本資料');
      } finally {
        setLoading(false);
      }
    },
    [loadAnalytics, loadSettings, loadTemplates],
  );

  const syncPendingQueue = useCallback(
    async (refreshAfter = true, retryFailed = false) => {
      if (syncLockRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const currentQueue = readOfflineQueue();
      const hasRetryable = retryFailed
        ? currentQueue.length > 0
        : currentQueue.some((item) => !item.lastError);
      if (!hasRetryable) {
        setOfflineQueue(currentQueue);
        return;
      }

      syncLockRef.current = true;
      setSyncingQueue(true);
      try {
        const result = await syncOfflineQueue({ retryFailed });
        setOfflineQueue(result.remaining);
        if (result.syncedCount > 0 && refreshAfter) {
          await refreshCore('transactions');
        }
      } finally {
        syncLockRef.current = false;
        setSyncingQueue(false);
      }
    },
    [refreshCore],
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

  // v3.0 啟動：還原 Google Drive 同步狀態、BYOK AI 金鑰、App 安全鎖與舊版離線佇列
  useEffect(() => {
    let active = true;
    const unsubDrive = subscribeDriveSync(setDriveSnap);
    const unsubPull = onCloudVaultPulled(() => {
      void refreshCore('all');
    });

    void Promise.all([
      initGoogleDriveSync(),
      hydrateByokAiSettings(),
      hydrateAppLock(),
      hydrateOfflineQueue(),
    ]).then(([snap, _ai, lock, queue]) => {
      if (!active) return;
      setDriveSnap(snap);
      setGuestDismissed(isGuestModeChosen());
      setOfflineQueue(queue);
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
    };
  }, [refreshCore]);

  useEffect(() => {
    if (!bootReady) return;
    void refreshCore('all');
    void syncPendingQueue(true);
    void materializeRecurringIfNeeded(true);
  }, [bootReady, materializeRecurringIfNeeded, refreshCore, syncPendingQueue]);

  // 監聽背景切換（逾 60 秒自動上鎖 + 返回前景同步）與網路恢復同步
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
        void syncPendingQueue(true);
        void syncWithGoogleDrive({ interactive: false });
        void refreshCore('transactions');
      },
      onNetworkChange(connected) {
        setIsOffline(!connected);
        if (connected) {
          void syncPendingQueue(true);
          void syncWithGoogleDrive({ interactive: false });
        }
      },
    });

    const handleSwMessage = (ev: MessageEvent) => {
      if (ev.data && (ev.data as { type?: string }).type === 'LEDGERFLOW_TRIGGER_SYNC') {
        void syncPendingQueue(true);
        void syncWithGoogleDrive({ interactive: false });
      }
    };
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      unsubNative();
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [appLockCfg, refreshCore, syncPendingQueue]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    const isAutoShortcut = params.get('auto') === '1' || action === 'auto-entry';
    if (isAutoShortcut) {
      setGuestDismissed(true);
      const currentSearch = window.location.search;
      window.history.replaceState({}, '', window.location.pathname);
      void processShortcutAutoEntryUrl(currentSearch).then((res) => {
        if (res) {
          setShortcutToast(res.summaryText);
          void refreshCore('transactions');
          window.setTimeout(() => setShortcutToast(null), 5000);
        }
      });
      return;
    }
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
  }, [loadTemplates, refreshCore]);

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

  useEffect(() => {
    const handleOffline = () => {
      setIsOffline(true);
    };
    const handleOnline = () => {
      setIsOffline(false);
      void syncPendingQueue(true);
      void syncWithGoogleDrive({ interactive: false });
      void materializeRecurringIfNeeded(true);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [materializeRecurringIfNeeded, syncPendingQueue]);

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
      const firstAsset = currentLedger?.assetAccounts[0];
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

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col bg-[#F2F2F7] text-[#1D1D1F] dark:bg-black dark:text-white">
      {appLockCfg?.enabled && isAppLocked && (
        <AppLockOverlay config={appLockCfg} onUnlocked={() => setIsAppLocked(false)} />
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
            <span>{activeLedgerMeta.icon}</span>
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
            <button
              type="button"
              onClick={() => void refreshCore('all')}
              disabled={isBusy}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/12 text-[#1D1D1F] transition active:scale-95 dark:bg-[#767680]/28 dark:text-white"
              aria-label="重新整理"
            >
              <RefreshCw className={`h-4 w-4 ${isBusy ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </header>

      {/* 主內容區域（含 Authentic iOS Large Title） */}
      <main className={`flex-1 px-4 pt-1 ${showFloatingDock ? 'pb-40' : 'pb-28'}`}>
        <div className="mb-3 flex items-baseline justify-between px-0.5">
          <h1 className="text-[30px] font-bold leading-tight tracking-[-0.025em] text-[#1D1D1F] dark:text-white">
            {TAB_TITLES[activeTab]}
          </h1>
          {summary && (
            <span className="text-[13px] font-medium tabular-nums text-[#8E8E93]">
              {summary.cycleLabel}
            </span>
          )}
        </div>

        {shortcutToast && (
          <div className="mb-4 rounded-2xl bg-[#34C759] px-4 py-2.5 text-xs font-bold text-white shadow-sm animate-fade-in dark:bg-[#30D158]">
            {shortcutToast}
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

        {offlineQueue.length > 0 && (
          <div className="mb-4 space-y-2 rounded-2xl border border-[#007AFF]/20 bg-[#007AFF]/10 px-3.5 py-3 text-xs dark:border-[#0A84FF]/25 dark:bg-[#0A84FF]/15">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                <CloudUpload className="h-4 w-4 shrink-0" />
                <span>
                  待同步離線記帳（{offlineQueue.length} 筆）
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {offlineQueue.some((i) => Boolean(i.lastError)) && (
                  <button
                    type="button"
                    disabled={syncingQueue || isOffline}
                    onClick={() => void syncPendingQueue(true, true)}
                    className="shrink-0 rounded-full bg-[#FF9500] px-3 py-1 text-[11px] font-semibold text-white transition active:scale-95 disabled:opacity-50 dark:bg-[#FF9F0A]"
                  >
                    {syncingQueue ? '重試中...' : '重試全部'}
                  </button>
                )}
                {offlineQueue.some((i) => !i.lastError) && (
                  <button
                    type="button"
                    disabled={syncingQueue || isOffline}
                    onClick={() => void syncPendingQueue(true)}
                    className="shrink-0 rounded-full bg-[#007AFF] px-3 py-1 text-[11px] font-semibold text-white transition active:scale-95 disabled:opacity-50 dark:bg-[#0A84FF]"
                  >
                    {syncingQueue ? '同步中...' : '立即同步'}
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              {offlineQueue.map((item) => (
                <div
                  key={item.clientDedupeKey}
                  className="flex items-start justify-between gap-2 rounded-xl bg-white/80 px-2.5 py-2 dark:bg-[#1C1C1E]/85"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-[#1D1D1F] dark:text-white">
                        {item.merchantName}
                        {item.pendingReceiptLocalId && (
                          <span className="ml-1 text-[10px] font-normal text-[#007AFF] dark:text-[#0A84FF]">
                            📎 含離線收據
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {hideAmounts ? displayHkd(item.amountCents, true) : formatHkd(item.amountCents)}
                      </span>
                    </div>
                    {item.accountName && (
                      <p className="text-[10px] text-[#8E8E93]">{item.accountName}</p>
                    )}
                    {item.lastError && (
                      <p className="mt-0.5 flex items-start gap-1 text-[11px] font-medium text-[#FF3B30] dark:text-[#FF453A]">
                        <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                        <span>同步失敗：{item.lastError}</span>
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {item.lastError && (
                      <button
                        type="button"
                        disabled={syncingQueue || isOffline}
                        onClick={() => {
                          setOfflineQueue(clearOfflineQueueItemError(item.clientDedupeKey));
                          void syncPendingQueue(true);
                        }}
                        className="inline-flex items-center gap-0.5 rounded-lg bg-[#007AFF]/12 px-2 py-1 text-[10px] font-semibold text-[#007AFF] transition active:opacity-75 disabled:opacity-40 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                      >
                        重試
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setOfflineQueue(removeOfflineQueueItems([item.clientDedupeKey]))
                      }
                      aria-label={`移除離線項目 ${item.merchantName}`}
                      className="inline-flex items-center gap-0.5 rounded-lg bg-[#FF3B30]/10 px-2 py-1 text-[10px] font-semibold text-[#FF3B30] transition active:opacity-75 dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
                    >
                      <Trash2 className="h-3 w-3" />
                      移除
                    </button>
                  </div>
                </div>
              ))}
            </div>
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
                onAaReceivablesChanged={() => void refreshCore('transactions')}
                onRepayCreditCard={handleRepayCreditCard}
                onGoToReview={() => setActiveTab('review')}
                onGoToLedger={() => setActiveTab('ledger')}
                onEditEntry={handleOpenEditEntry}
                onOpenAiAssistant={() => setAiAssistantOpen(true)}
                onSinkingFundsChanged={() => void refreshCore('sinking_funds')}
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
                onOpenCsvImport={() => setCsvImportOpen(true)}
                onRepayCreditCard={handleRepayCreditCard}
                onChanged={(scope = 'transactions') => void refreshCore(scope)}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsPage
                settings={settings}
                templates={templates}
                loading={settingsLoading}
                initialSubView={settingsSubViewReq}
                onSubViewConsumed={() => setSettingsSubViewReq(undefined)}
                onUpdated={(scope: RefreshScope = 'settings') => void refreshCore(scope)}
                onRestored={() => void refreshCore('all')}
                onTemplatesChanged={() => void loadTemplates()}
                onOpenCsvImport={() => setCsvImportOpen(true)}
                onOpenPdfImport={() => setPdfImportOpen(true)}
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
        <div
          className={`fixed inset-x-0 z-40 mx-auto max-w-md px-4 safe-bottom animate-fade-in ${
            showFloatingDock ? 'bottom-[130px]' : 'bottom-[74px]'
          }`}
        >
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#1D1D1F]/95 px-4 py-2.5 text-[12px] text-white shadow-xl backdrop-blur-xl dark:bg-[#2C2C2E]/96">
            <span className="truncate font-medium">{undoBanner.message}</span>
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
      )}

      {/* DinoWallet 風格底部三合一懸浮快捷條（+ 記一筆｜免 AI 粵語語音｜相機掃單） */}
      {showFloatingDock && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[70px] z-30 mx-auto max-w-md px-4 safe-bottom">
          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setQuickAutoReceipt(false);
                handleOpenQuickEntry();
              }}
              className="lf-accent-bg lf-accent-pill-shadow flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full px-4 text-[14px] font-bold tracking-tight transition active:scale-[0.97]"
              aria-label="記一筆收入或支出"
            >
              <Plus className="h-4.5 w-4.5" strokeWidth={2.5} />
              <span>記一筆收入或支出</span>
            </button>
            <button
              type="button"
              onClick={() => setVoiceModalOpen(true)}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-black/[0.06] bg-white/92 text-[#1D1D1F] shadow-md backdrop-blur-xl transition active:scale-92 dark:border-white/[0.1] dark:bg-[#2C2C2E]/92 dark:text-white"
              aria-label="用講的記帳（免費本機粵語）"
              title="用講的記帳（免 AI）"
            >
              <Mic className="h-5 w-5 lf-accent-text" />
            </button>
            <div className="relative shrink-0">
              {scanMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setScanMenuOpen(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute bottom-14 right-0 z-30 w-52 space-y-1 rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-2xl animate-fade-in dark:border-white/[0.14] dark:bg-[#2C2C2E]">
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
                className="flex h-12 w-12 items-center justify-center rounded-full border border-black/[0.06] bg-white/92 text-[#1D1D1F] shadow-md backdrop-blur-xl transition active:scale-92 dark:border-white/[0.1] dark:bg-[#2C2C2E]/92 dark:text-white"
                aria-label="讀取 PDF 月結單或拍攝收據"
                title="讀取 PDF 月結單／拍攝收據"
              >
                <Camera className="h-5 w-5 lf-accent-text" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* iOS 毛玻璃底部標籤列 */}
      <nav className="ios-tabbar fixed inset-x-0 bottom-0 z-30 mx-auto max-w-md px-2 pt-1.5 safe-bottom">
        <div className="grid grid-cols-4 items-center">{bottomNav.map(renderNavBtn)}</div>
      </nav>

      {/* Modals (lazy-loaded on demand) */}
      <Suspense fallback={null}>
        {quickModalOpen && (
          <QuickEntryModal
            open={quickModalOpen}
            initialDraft={quickDraft}
            autoTriggerReceipt={quickAutoReceipt}
            onClose={() => {
              setQuickModalOpen(false);
              setQuickAutoReceipt(false);
              setQuickDraft(null);
            }}
            onSuccess={() => void refreshCore('transactions')}
            onCreated={(entry) =>
              showUndoBanner(
                `已記帳「${entry.merchantName}」${formatHkd(entry.amountCents)}`,
                async () => {
                  await api.deleteTransaction(entry.id);
                },
              )
            }
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            revenueAccounts={ledger?.revenueAccounts ?? []}
            envelopes={summary?.envelopes ?? []}
            templates={templates}
            availableTags={ledger?.availableTags ?? []}
            onQueuedOffline={() => setOfflineQueue(readOfflineQueue())}
            onTemplatesChanged={() => void loadTemplates()}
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
            onClose={() => setAiAssistantOpen(false)}
            onPosted={() => void refreshCore('transactions')}
            onEditDraft={handleEditAiDraft}
          />
        )}

        {csvImportOpen && (
          <CsvImportModal
            open={csvImportOpen}
            onClose={() => setCsvImportOpen(false)}
            onSuccess={() => void refreshCore('transactions')}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
          />
        )}

        {pdfImportOpen && (
          <PdfImportModal
            open={pdfImportOpen}
            onClose={() => setPdfImportOpen(false)}
            onSuccess={() => void refreshCore('transactions')}
            assetAccounts={ledger?.assetAccounts ?? []}
            liabilityAccounts={ledger?.liabilityAccounts ?? []}
            expenseAccounts={ledger?.expenseAccounts ?? []}
            revenueAccounts={ledger?.revenueAccounts ?? []}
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
          />
        )}
      </Suspense>
    </div>
  );
}
export default App;

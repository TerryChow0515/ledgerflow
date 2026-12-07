import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  CloudUpload,
  Eye,
  EyeOff,
  LayoutDashboard,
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
import { NativePairingScreen } from './components/NativePairingScreen';
import { api, type RefreshScope } from './lib/api';
import { hydrateAppLock, readAppLockSync, type AppLockConfig } from './lib/app-lock';
import { readOfflineSnapshot, saveOfflineSnapshot } from './lib/cache';
import { isNativeApp, subscribeNativeLifecycle } from './lib/native';
import {
  hydrateNativeAuth,
  isNativePairingRequired,
  onNativeAuthInvalidated,
} from './lib/native-auth';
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
import { applyThemeMode, getSavedThemeMode } from './lib/theme';
import { DashboardPage } from './pages/DashboardPage';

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
const AiAssistantModal = lazy(() =>
  import('./components/AiAssistantModal').then((m) => ({ default: m.AiAssistantModal })),
);
const CsvImportModal = lazy(() =>
  import('./components/CsvImportModal').then((m) => ({ default: m.CsvImportModal })),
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
  const [usingCachedSnapshot, setUsingCachedSnapshot] = useState(false);

  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickDraft, setQuickDraft] = useState<AiTransactionDraftItemDto | null>(null);
  const [aiAssistantOpen, setAiAssistantOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [reconcileTarget, setReconcileTarget] = useState<AccountDto | null>(null);
  const [editTarget, setEditTarget] = useState<JournalEntryDto | null>(null);
  const [analyticsRefreshNonce, setAnalyticsRefreshNonce] = useState(0);
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueueItem[]>(() => readOfflineQueue());
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  // v2.0: 原生裝置配對與 Face ID / 安全密碼鎖狀態
  const [nativeBootReady, setNativeBootReady] = useState<boolean>(() => !isNativeApp());
  const [pairingNeeded, setPairingNeeded] = useState<boolean>(() => isNativePairingRequired());
  const [pairingNotice, setPairingNotice] = useState<string | null>(null);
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

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const snapshot = readOfflineSnapshot();
        if (snapshot) {
          setSummary(snapshot.summary);
          setLedger(snapshot.ledger);
          setUsingCachedSnapshot(true);
        } else {
          setError('目前處於離線狀態，且未有可用的離線快取資料');
        }
        setLoading(false);
        return;
      }

      try {
        let nextSummary: DashboardSummaryDto | null = null;
        let nextLedger: LedgerResponseDto | null = null;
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
              nextSummary = sumRes;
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
              nextLedger = ledRes;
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

        const snapSummary = nextSummary ?? summaryRef.current;
        const snapLedger = nextLedger ?? ledgerRef.current;
        if (snapSummary && snapLedger && (nextSummary || nextLedger)) {
          saveOfflineSnapshot(snapSummary, snapLedger);
          setUsingCachedSnapshot(false);
        }
      } catch (err) {
        const snapshot = readOfflineSnapshot();
        if (snapshot && (typeof navigator === 'undefined' || !navigator.onLine || !summaryRef.current)) {
          setSummary(snapshot.summary);
          setLedger(snapshot.ledger);
          setUsingCachedSnapshot(true);
          setError(null);
        } else {
          setError(err instanceof Error ? err.message : '無法連接 LedgerFlow API');
        }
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
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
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

  // 原生 App 啟動時還原耐久儲存（裝置配對權杖、安全鎖與離線佇列）
  useEffect(() => {
    let active = true;
    void Promise.all([hydrateNativeAuth(), hydrateAppLock(), hydrateOfflineQueue()]).then(
      ([creds, lock, queue]) => {
        if (!active) return;
        setOfflineQueue(queue);
        if (lock?.enabled) {
          setAppLockCfg(lock);
          setIsAppLocked(true);
        }
        if (isNativeApp()) {
          setPairingNeeded(!creds?.token);
        }
        setNativeBootReady(true);
      },
    );
    const unsubAuth = onNativeAuthInvalidated(() => {
      if (isNativeApp()) {
        setPairingNotice('此裝置權杖已失效或於網頁端被撤銷，請重新輸入配對碼。');
        setPairingNeeded(true);
      }
    });
    return () => {
      active = false;
      unsubAuth();
    };
  }, []);

  useEffect(() => {
    if (!nativeBootReady || pairingNeeded) return;
    void refreshCore('all');
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void syncPendingQueue(true);
      void materializeRecurringIfNeeded(true);
    }
  }, [materializeRecurringIfNeeded, nativeBootReady, pairingNeeded, refreshCore, syncPendingQueue]);

  // 監聽原生背景切換（逾 60 秒自動上鎖 + 返回前景同步）與 SW Background Sync 訊息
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
        if (!pairingNeeded) {
          void syncPendingQueue(true);
          void refreshCore('transactions');
        }
      },
      onNetworkChange(connected) {
        setIsOffline(!connected);
        if (connected && !pairingNeeded) {
          void syncPendingQueue(true);
          void refreshCore('all');
        }
      },
    });

    const handleSwMessage = (ev: MessageEvent) => {
      if (ev.data && (ev.data as { type?: string }).type === 'LEDGERFLOW_TRIGGER_SYNC') {
        void syncPendingQueue(true);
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
  }, [appLockCfg, pairingNeeded, refreshCore, syncPendingQueue]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    if (action === 'quick-entry') {
      setQuickDraft(null);
      setQuickModalOpen(true);
      if (!templatesLoadedRef.current) {
        void loadTemplates();
      }
      window.history.replaceState({}, '', window.location.pathname);
    } else if (action === 'ai-assistant') {
      setAiAssistantOpen(true);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [loadTemplates]);

  useEffect(() => {
    if (onboardingCheckedRef.current) return;
    if (loading || !ledger || isOffline) return;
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
  }, [isOffline, ledger, loadSettings, loading]);

  useEffect(() => {
    const handleOffline = () => {
      setIsOffline(true);
      const snapshot = readOfflineSnapshot();
      if (snapshot) {
        setSummary((prev) => prev ?? snapshot.summary);
        setLedger((prev) => prev ?? snapshot.ledger);
        setUsingCachedSnapshot(true);
        setError(null);
      }
    };
    const handleOnline = () => {
      setIsOffline(false);
      void refreshCore('all');
      void syncPendingQueue(true);
      void materializeRecurringIfNeeded(true);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [materializeRecurringIfNeeded, refreshCore, syncPendingQueue]);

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

  const leftNav: Array<{ key: BottomNavTabKey; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'dashboard', label: '總覽', icon: LayoutDashboard },
    { key: 'analytics', label: '報表', icon: BarChart3 },
  ];

  const rightNav: Array<{ key: BottomNavTabKey; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'ledger', label: '帳本', icon: BookOpen },
    { key: 'settings', label: '設定', icon: Settings },
  ];

  const isBusy = loading || settingsLoading || analyticsLoading;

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
            ? 'text-[#007AFF] dark:text-[#0A84FF]'
            : 'text-[#8E8E93] hover:text-[#1D1D1F] dark:text-[#8E8E93] dark:hover:text-white'
        }`}
      >
        <Icon className="h-[22px] w-[22px]" strokeWidth={isActive ? 2.2 : 1.75} />
        <span className={isActive ? 'font-semibold' : ''}>{item.label}</span>
      </button>
    );
  };

  if (!nativeBootReady) {
    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-md items-center justify-center bg-[#F2F2F7] text-[13px] text-[#8E8E93] dark:bg-black">
        正在啟動智帳通...
      </div>
    );
  }

  if (pairingNeeded) {
    return (
      <NativePairingScreen
        initialError={pairingNotice}
        onPaired={() => {
          setPairingNotice(null);
          setPairingNeeded(false);
        }}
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
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-semibold tracking-tight text-[#6E6E73] dark:text-[#8E8E93]">
            智帳通{summary ? ` · ${summary.cycleLabel}` : ''}
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAiAssistantOpen(true)}
              className="inline-flex h-9 items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 text-[12px] font-semibold text-[#007AFF] transition active:scale-95 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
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
      <main className="flex-1 px-4 pb-28 pt-1">
        <div className="mb-3 flex items-baseline justify-between px-0.5">
          <h1 className="text-[30px] font-bold leading-tight tracking-[-0.025em] text-[#1D1D1F] dark:text-white">
            {TAB_TITLES[activeTab]}
          </h1>
          {summary && (
            <span className="text-[13px] font-medium tabular-nums text-[#8E8E93]">
              {summary.asOfHkDate}
            </span>
          )}
        </div>

        {(isOffline || usingCachedSnapshot) && (
          <div className="mb-4 flex items-center gap-2 rounded-2xl bg-[#FF9500]/14 px-3.5 py-2.5 text-xs font-semibold text-[#C93400] dark:bg-[#FF9F0A]/18 dark:text-[#FF9F0A]">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>離線模式：顯示最近快取資料，仍可照常記帳並於連線後自動同步</span>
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
                onUpdated={(scope: RefreshScope = 'settings') => void refreshCore(scope)}
                onRestored={() => void refreshCore('all')}
                onTemplatesChanged={() => void loadTemplates()}
                onOpenCsvImport={() => setCsvImportOpen(true)}
                onOpenOnboarding={() => {
                  if (!settings && !settingsLoading) {
                    void loadSettings();
                  }
                  setOnboardingOpen(true);
                }}
                onAppLockChanged={(cfg) => {
                  setAppLockCfg(cfg);
                  if (!cfg?.enabled) setIsAppLocked(false);
                }}
                onLockNow={() => setIsAppLocked(true)}
                onNativeUnpaired={() => {
                  setPairingNotice(null);
                  setPairingNeeded(true);
                }}
              />
            )}
          </Suspense>
        </div>
      </main>

      {/* iOS 毛玻璃底部標籤列 + Apple 藍圓形記帳按鈕 */}
      <nav className="ios-tabbar fixed inset-x-0 bottom-0 z-30 mx-auto max-w-md px-2 pt-1.5 safe-bottom">
        <div className="grid grid-cols-5 items-center">
          {leftNav.map(renderNavBtn)}

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={handleOpenQuickEntry}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[#007AFF] text-white shadow-[0_4px_14px_rgba(0,122,255,0.38)] transition active:scale-90 dark:bg-[#0A84FF] dark:shadow-[0_4px_16px_rgba(10,132,255,0.42)]"
              aria-label="快速手動記帳"
            >
              <Plus className="h-6 w-6" strokeWidth={2.5} />
            </button>
          </div>

          {rightNav.map(renderNavBtn)}
        </div>
      </nav>

      {/* Modals (lazy-loaded on demand) */}
      <Suspense fallback={null}>
        {quickModalOpen && (
          <QuickEntryModal
            open={quickModalOpen}
            initialDraft={quickDraft}
            onClose={() => {
              setQuickModalOpen(false);
              setQuickDraft(null);
            }}
            onSuccess={() => void refreshCore('transactions')}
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

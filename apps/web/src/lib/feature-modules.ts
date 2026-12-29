import { useEffect, useState } from 'react';

export type FeatureModuleKey =
  | 'savingsPlanning'
  | 'creditCards'
  | 'travelFx'
  | 'aaCouple'
  | 'billingReconcile'
  | 'habitsInsights';

export type FeatureModulesConfig = Record<FeatureModuleKey, boolean>;

export interface FeatureModuleMeta {
  key: FeatureModuleKey;
  emoji: string;
  title: string;
  description: string;
}

export const FEATURE_MODULE_LIST: FeatureModuleMeta[] = [
  {
    key: 'savingsPlanning',
    emoji: 'target',
    title: '儲蓄與大額規劃',
    description: '目標儲蓄罐、出糧日儀式與分帳、大額購買能力評估、FIRE 備用金',
  },
  {
    key: 'creditCards',
    emoji: 'card',
    title: '信用卡玩家',
    description: '最佳回贈卡推薦、最長免息期、迎新簽帳進度與免息分期管理',
  },
  {
    key: 'travelFx',
    emoji: 'travel',
    title: '旅行與外幣',
    description: '多幣種旅行預算模式、外幣戶口匯率重估與外幣消費統計',
  },
  {
    key: 'aaCouple',
    emoji: 'couple',
    title: 'AA 拆帳與情侶對數',
    description: 'AA 待收款追蹤、快速收數與情侶共同帳本結算',
  },
  {
    key: 'billingReconcile',
    emoji: 'receipt',
    title: '帳單與對數效率',
    description: '30 秒一頁快速對數、14 日自動扣帳雷達與固定訂閱追蹤',
  },
  {
    key: 'habitsInsights',
    emoji: 'layers',
    title: '習慣與深度洞察',
    description: '7 日微打卡條、每週正向週報、零消費日與隱形小額拿鐵因子偵測',
  },
];

export const ALL_MODULES_ENABLED: FeatureModulesConfig = {
  savingsPlanning: true,
  creditCards: true,
  travelFx: true,
  aaCouple: true,
  billingReconcile: true,
  habitsInsights: true,
};

export const MINIMAL_MODULES_PRESET: FeatureModulesConfig = {
  savingsPlanning: false,
  creditCards: false,
  travelFx: false,
  aaCouple: false,
  billingReconcile: true,
  habitsInsights: true,
};

const STORAGE_KEY = 'ledgerflow-feature-modules-v1';
const EVENT_NAME = 'ledgerflow:feature-modules-changed';

export function getSavedFeatureModules(): FeatureModulesConfig {
  if (typeof window === 'undefined') return { ...ALL_MODULES_ENABLED };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...ALL_MODULES_ENABLED };
    const parsed = JSON.parse(raw) as Partial<FeatureModulesConfig>;
    return {
      savingsPlanning:
        typeof parsed.savingsPlanning === 'boolean'
          ? parsed.savingsPlanning
          : ALL_MODULES_ENABLED.savingsPlanning,
      creditCards:
        typeof parsed.creditCards === 'boolean'
          ? parsed.creditCards
          : ALL_MODULES_ENABLED.creditCards,
      travelFx:
        typeof parsed.travelFx === 'boolean' ? parsed.travelFx : ALL_MODULES_ENABLED.travelFx,
      aaCouple:
        typeof parsed.aaCouple === 'boolean' ? parsed.aaCouple : ALL_MODULES_ENABLED.aaCouple,
      billingReconcile:
        typeof parsed.billingReconcile === 'boolean'
          ? parsed.billingReconcile
          : ALL_MODULES_ENABLED.billingReconcile,
      habitsInsights:
        typeof parsed.habitsInsights === 'boolean'
          ? parsed.habitsInsights
          : ALL_MODULES_ENABLED.habitsInsights,
    };
  } catch {
    return { ...ALL_MODULES_ENABLED };
  }
}

export function saveFeatureModules(next: FeatureModulesConfig): FeatureModulesConfig {
  const sanitized: FeatureModulesConfig = {
    savingsPlanning: Boolean(next.savingsPlanning),
    creditCards: Boolean(next.creditCards),
    travelFx: Boolean(next.travelFx),
    aaCouple: Boolean(next.aaCouple),
    billingReconcile: Boolean(next.billingReconcile),
    habitsInsights: Boolean(next.habitsInsights),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
    } catch {
      // ignore storage quota errors
    }
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: sanitized }));
  }
  return sanitized;
}

export function useFeatureModules(): [
  FeatureModulesConfig,
  (updater: FeatureModulesConfig | ((prev: FeatureModulesConfig) => FeatureModulesConfig)) => void,
] {
  const [modules, setModulesState] = useState<FeatureModulesConfig>(() => getSavedFeatureModules());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent<FeatureModulesConfig>).detail;
      if (detail) {
        setModulesState(detail);
      } else {
        setModulesState(getSavedFeatureModules());
      }
    };
    window.addEventListener(EVENT_NAME, onChange);
    return () => window.removeEventListener(EVENT_NAME, onChange);
  }, []);

  const setModules = (
    updater: FeatureModulesConfig | ((prev: FeatureModulesConfig) => FeatureModulesConfig),
  ) => {
    setModulesState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      return saveFeatureModules(next);
    });
  };

  return [modules, setModules];
}

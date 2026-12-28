import {
  getHkBillingCycle,
  getHkDateKey,
  getHkDateParts,
  type AaReceivableDto,
  type AccountDto,
  type BudgetSettingsDto,
  type EnvelopeDto,
  type JournalEntryDto,
  type LocalLearningMemoryDto,
  type MerchantRuleDto,
  type QuickTemplateDto,
  type RecurringRuleDto,
  type SinkingFundDto,
  type SinkingFundEventDto,
} from '@ledgerflow/shared';
import {
  createEmptyLearningMemory,
  normalizeLearningMemory,
} from '../learning-memory';
import {
  isLocalEncodingActive,
  isLocalEnvelope,
  openLocalBlob,
  openLocalValue,
  sealLocalBlob,
  sealLocalValue,
} from '../local-crypto';

export interface StoredEnvelope {
  id: string;
  expenseAccountId: string;
  monthKey: string;
  icon: string;
  allocatedCents: number;
  isEssential: boolean;
}

export interface StoredSinkingFund {
  id: string;
  name: string;
  icon: string;
  color: string;
  targetAmountCents: number;
  currentAmountCents: number;
  targetDate: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredAaReceivable {
  id: string;
  sourceEntryId: string | null;
  counterpartyName: string;
  merchantName: string;
  totalCents: number;
  settledCents: number;
  expenseAccountId: string | null;
  status: 'open' | 'settled';
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TrashedEntryRecord {
  entry: JournalEntryDto;
  deletedAt: string;
}

export interface WarrantyRecord {
  months: number;
  expiresAt: string; // 'YYYY-MM-DD'
}

export interface CreditCardRewardConfig {
  presetId?: string;
  /** 基本回贈率（基點 bps：100 = 1.00%，40 = 0.40%，全整數運算零浮點誤差） */
  baseRateBps: number;
  /** 指定支出分類 ID 的額外／覆蓋回贈率（基點 bps：400 = 4.00%，500 = 5.00%） */
  categoryRatesBps: Record<string, number>;
  /** 每週期／每月回贈上限（港幣分），null 代表無上限 */
  monthlyRewardCapCents?: number | null;
  note?: string | null;
}

export interface AssetPortfolioMeta {
  /** 定期存款年利率（基點 bps：380 = 3.80% p.a.） */
  aprBps?: number | null;
  /** 定期存款起息日 'YYYY-MM-DD' */
  startDate?: string | null;
  /** 定期存款到期日 'YYYY-MM-DD' */
  maturityDate?: string | null;
  /** 投資／ETF／MPF 累計投入成本（港幣分） */
  costBasisCents?: number | null;
  /** v3.7: 外幣戶口原幣結餘（原幣整數分，如 US$1,000 = 100000） */
  foreignBalanceCents?: number | null;
  /** v3.7: 外幣買入平均成本匯率（1 單位外幣兌 HKD，如 7.82） */
  fxCostRateToHkd?: number | null;
}

export interface InstallmentPlanRecord {
  id: string;
  title: string;
  /** 分期總額（港幣分） */
  totalAmountCents: number;
  /** 總期數（例如 6 / 12 / 24） */
  totalInstallments: number;
  /** 已入帳期數（0..totalInstallments） */
  paidInstallments: number;
  /** 每月扣帳日（1..31） */
  billingDay: number;
  /** 綁定信用卡／付款帳戶 ID */
  accountId: string;
  /** 對應支出分類 ID */
  expenseAccountId: string | null;
  /** 開始日期 'YYYY-MM-DD' */
  startDate: string;
  /** 最近一次自動／手動入帳之週期鍵（如 '2026-12'） */
  lastPostedCycle?: string | null;
  isActive: boolean;
  note?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TripBudgetRecord {
  id: string;
  name: string;
  icon: string;
  /** 對應標籤（不含 #，例如「日本旅行」） */
  tag: string;
  /** 主要當地幣種（例：JPY、TWD、KRW、THB、EUR） */
  currency: string;
  /** 總港幣預算（整數港仙） */
  budgetHkdCents: number;
  startDateKey: string; // 'YYYY-MM-DD'
  endDateKey: string; // 'YYYY-MM-DD'
  createdAt: string;
}

export interface LedgerBookMeta {
  id: string;
  name: string;
  icon: string;
  color: string;
  createdAt: string;
}

export interface BalanceAnchorRecord {
  accountId: string;
  /** 用戶設定「現時實際餘額」的基準時間點（ISO UTC）；早於此時間的補錄交易會自動對沖，不改變現時餘額 */
  anchorAt: string;
  /** 該時間點鎖定之目標餘額（整數港仙，已扣除更未來預錄分錄） */
  targetBalanceCents: number;
  /** 對應的自動對沖期初／基準校準分錄 ID */
  anchorEntryId: string;
}

export interface LedgerVaultData {
  version: '3.0';
  revision: number;
  updatedAt: string;
  budgetSettings: BudgetSettingsDto;
  accounts: AccountDto[];
  envelopes: StoredEnvelope[];
  merchantRules: MerchantRuleDto[];
  recurringRules: RecurringRuleDto[];
  quickTemplates: QuickTemplateDto[];
  sinkingFunds: StoredSinkingFund[];
  sinkingFundEvents: SinkingFundEventDto[];
  aaReceivables: StoredAaReceivable[];
  entries: JournalEntryDto[];
  dedupeKeys: Record<string, string>;
  trashedEntries?: TrashedEntryRecord[];
  warranties?: Record<string, WarrantyRecord>;
  cardRewardRules?: Record<string, CreditCardRewardConfig>;
  assetMeta?: Record<string, AssetPortfolioMeta>;
  installmentPlans?: InstallmentPlanRecord[];
  learningMemory?: LocalLearningMemoryDto;
  tripBudgets?: TripBudgetRecord[];
  balanceAnchors?: Record<string, BalanceAnchorRecord>;
}

export interface StoredReceiptRecord {
  receiptKey: string;
  blob: Blob;
  contentType: string;
  size: number;
  createdAt: string;
  driveFileId?: string | null;
  /** 本機加密後為 true：blob 為密文，contentType／size 仍為原圖資訊 */
  encrypted?: boolean;
}

export const SYSTEM_UNCAT_NAME = '待分類';
export const SYSTEM_EQUITY_NAME = '開帳及校準';
export const SYSTEM_REVENUE_NAME = '薪金收入';
export const DEFAULT_REVENUE_CATEGORIES: ReadonlyArray<{
  name: string;
  icon: string;
  sortOrder: number;
}> = [
  { name: SYSTEM_REVENUE_NAME, icon: '💰', sortOrder: 10 },
  { name: '獎金／花紅', icon: '🎁', sortOrder: 20 },
  { name: '股息／利息', icon: '📈', sortOrder: 30 },
  { name: '兼職／副業', icon: '💼', sortOrder: 40 },
  { name: '其他收入', icon: '🏷️', sortOrder: 50 },
];
export const DEFAULT_PAYDAY = 7;

const IDB_NAME = 'ledgerflow-vault-v3';
const IDB_VERSION = 1;
const STORE_VAULT = 'vault';
const STORE_RECEIPTS = 'receipts';
const DEFAULT_LEDGER_ID = 'main';
const FALLBACK_LS_PREFIX = 'ledgerflow-vault-v3-fallback:';
const LEDGERS_REGISTRY_KEY = 'ledgerflow-ledgers-registry-v3';
const ACTIVE_LEDGER_KEY = 'ledgerflow-active-ledger-v3';

const DEFAULT_LEDGER_META: LedgerBookMeta = {
  id: DEFAULT_LEDGER_ID,
  name: '我的帳本',
  icon: '📘',
  color: '#007AFF',
  createdAt: '2026-01-01T00:00:00.000Z',
};

let activeLedgerIdMemory: string = DEFAULT_LEDGER_ID;
let ledgersMemory: LedgerBookMeta[] | null = null;
const memoryVaultByLedger = new Map<string, LedgerVaultData>();
let cachedVault: LedgerVaultData | null = null;
let cachedVaultLedgerId: string | null = null;
let sharedIdbPromise: Promise<IDBDatabase> | null = null;
let vaultWriteQueue: Promise<unknown> = Promise.resolve();
const vaultMutatedListeners = new Set<(vault: LedgerVaultData) => void>();
const ledgerChangedListeners = new Set<(ledgerId: string) => void>();
const ledgerDeletedListeners = new Set<(ledgerId: string) => void>();

export function onActiveLedgerChanged(cb: (ledgerId: string) => void): () => void {
  ledgerChangedListeners.add(cb);
  return () => {
    ledgerChangedListeners.delete(cb);
  };
}

export function onLedgerDeleted(cb: (ledgerId: string) => void): () => void {
  ledgerDeletedListeners.add(cb);
  return () => {
    ledgerDeletedListeners.delete(cb);
  };
}

export function mergeLedgerRegistryFromCloud(cloudLedgers: LedgerBookMeta[]): LedgerBookMeta[] {
  const local = listLedgers();
  const byId = new Map<string, LedgerBookMeta>();
  for (const item of local) byId.set(item.id, item);
  for (const item of cloudLedgers) {
    if (item && typeof item.id === 'string' && typeof item.name === 'string' && !byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const merged = Array.from(byId.values());
  saveLedgerRegistry(merged);
  return merged;
}

export function getDriveVaultFilenameForLedger(ledgerId: string): string {
  return ledgerId === DEFAULT_LEDGER_ID
    ? 'ledgerflow-vault-v3.json'
    : `ledgerflow-vault-v3-${ledgerId}.json`;
}

/**
 * 序列化所有帳本讀寫異動，避免併發 async 操作覆寫舊狀態（DE-09）。
 */
export function runVaultTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const next = vaultWriteQueue.then(fn, fn);
  vaultWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * 統一將任意 ISO 字串轉為 UTC 毫秒時間戳，避免 `+08:00` 與 `Z` 字串比較錯位（DE-06）。
 */
export function toEpochMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function canonicalizeIsoTimestamp(iso?: string | null): string {
  if (!iso) return new Date().toISOString();
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export function listLedgers(): LedgerBookMeta[] {
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(LEDGERS_REGISTRY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as LedgerBookMeta[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          ledgersMemory = parsed;
          return parsed;
        }
      }
    } catch {
      // ignore
    }
  }
  if (!ledgersMemory || ledgersMemory.length === 0) {
    ledgersMemory = [{ ...DEFAULT_LEDGER_META }];
  }
  return ledgersMemory;
}

function saveLedgerRegistry(list: LedgerBookMeta[]): void {
  ledgersMemory = list;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LEDGERS_REGISTRY_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
  }
}

export function getActiveLedgerId(): string {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(ACTIVE_LEDGER_KEY);
      if (saved && listLedgers().some((l) => l.id === saved)) {
        activeLedgerIdMemory = saved;
        return saved;
      }
    } catch {
      // ignore
    }
  }
  return activeLedgerIdMemory;
}

export function getActiveLedgerMeta(): LedgerBookMeta {
  const id = getActiveLedgerId();
  return listLedgers().find((l) => l.id === id) ?? listLedgers()[0]!;
}

export function getActiveDriveVaultFilename(): string {
  return getDriveVaultFilenameForLedger(getActiveLedgerId());
}

export function switchActiveLedger(ledgerId: string): LedgerBookMeta {
  const list = listLedgers();
  const target = list.find((l) => l.id === ledgerId);
  if (!target) {
    throw new Error('找不到指定的帳本');
  }
  activeLedgerIdMemory = target.id;
  cachedVault = null;
  cachedVaultLedgerId = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(ACTIVE_LEDGER_KEY, target.id);
    } catch {
      // ignore
    }
  }
  for (const cb of ledgerChangedListeners) {
    try {
      cb(target.id);
    } catch {
      // ignore
    }
  }
  return target;
}

export async function createLedger(
  name: string,
  icon = '📒',
  color = '#269A6B',
): Promise<LedgerBookMeta> {
  const cleanName = name.trim().slice(0, 40);
  if (!cleanName) throw new Error('請輸入帳本名稱');
  const list = listLedgers().slice();
  const meta: LedgerBookMeta = {
    id: `book_${nextUuid().slice(0, 8)}`,
    name: cleanName,
    icon: icon.trim() || '📒',
    color,
    createdAt: new Date().toISOString(),
  };
  list.push(meta);
  saveLedgerRegistry(list);
  switchActiveLedger(meta.id);
  const starter = createStarterVault(new Date(), { blank: true });
  await saveVault(starter, { silentSync: false, bumpRevision: false });
  return meta;
}

export function renameLedger(
  ledgerId: string,
  name: string,
  icon?: string,
  color?: string,
): LedgerBookMeta {
  const cleanName = name.trim().slice(0, 40);
  if (!cleanName) throw new Error('帳本名稱不可為空');
  const list = listLedgers().map((l) =>
    l.id === ledgerId
      ? {
          ...l,
          name: cleanName,
          icon: icon?.trim() || l.icon,
          color: color?.trim() || l.color,
        }
      : l,
  );
  saveLedgerRegistry(list);
  const updated = list.find((l) => l.id === ledgerId);
  if (!updated) throw new Error('找不到指定的帳本');
  return updated;
}

export async function deleteLedger(ledgerId: string): Promise<void> {
  if (ledgerId === DEFAULT_LEDGER_ID) {
    throw new Error('預設主帳本不可刪除');
  }
  const list = listLedgers();
  const next = list.filter((l) => l.id !== ledgerId);
  if (next.length === 0) throw new Error('最少須保留一本帳本');

  // 先讀取待刪帳本內引用到的收據鍵，稍後清理未被其他帳本引用的收據（DE-08）
  const deletingVault = await readVaultFromStorage(ledgerId);
  const candidateReceiptKeys = new Set<string>();
  if (deletingVault) {
    for (const e of deletingVault.entries) {
      if (e.receiptKey) candidateReceiptKeys.add(e.receiptKey);
    }
    for (const t of deletingVault.trashedEntries ?? []) {
      if (t.entry.receiptKey) candidateReceiptKeys.add(t.entry.receiptKey);
    }
  }

  saveLedgerRegistry(next);
  memoryVaultByLedger.delete(ledgerId);

  try {
    const db = await openVaultIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_VAULT, 'readwrite');
      tx.objectStore(STORE_VAULT).delete(ledgerId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(`${FALLBACK_LS_PREFIX}${ledgerId}`);
    } catch {
      // ignore
    }
  }

  if (candidateReceiptKeys.size > 0) {
    const remainingKeys = await collectAllReferencedReceiptKeysAcrossAllLedgers();
    for (const key of candidateReceiptKeys) {
      if (!remainingKeys.has(key)) {
        await deleteLocalReceipt(key);
      }
    }
  }

  for (const cb of ledgerDeletedListeners) {
    try {
      cb(ledgerId);
    } catch {
      // ignore
    }
  }

  if (getActiveLedgerId() === ledgerId) {
    switchActiveLedger(next[0]!.id);
  }
}

export function nextUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createStarterVault(
  now = new Date(),
  options?: { blank?: boolean },
): LedgerVaultData {
  const isBlank = Boolean(options?.blank);
  const iso = now.toISOString();
  const cycle = getHkBillingCycle(DEFAULT_PAYDAY, now);

  const mkAcc = (
    name: string,
    kind: AccountDto['kind'],
    subType: AccountDto['subType'],
    icon: string,
    sortOrder: number,
    institutionKey: string | null = null,
  ): AccountDto => ({
    id: nextUuid(),
    name,
    kind,
    subType,
    currency: 'HKD',
    icon,
    sortOrder,
    balanceCents: 0,
    isActive: true,
    institutionKey,
    statementDay: null,
    paymentDueDay: null,
    createdAt: iso,
  });

  const bank = mkAcc('銀行戶口', 'asset', 'bank', '🏦', 10);
  const payme = mkAcc('PayMe', 'asset', 'ewallet', '📱', 20, 'payme');
  const octopus = mkAcc('八達通', 'asset', 'octopus', '🚇', 30, 'octopus');
  const cash = mkAcc('現金', 'asset', 'cash', '💵', 40);
  const creditCard = mkAcc('信用卡', 'liability', 'credit_card', '💳', 50);

  const catFood = mkAcc('餐飲', 'expense', 'general', '🍜', 10);
  const catTransport = mkAcc('交通', 'expense', 'general', '🚇', 20);
  const catDaily = mkAcc('日常雜費', 'expense', 'general', '🛒', 30);
  const catFun = mkAcc('娛樂購物', 'expense', 'general', '🎬', 40);
  const catBills = mkAcc('固定訂閱', 'expense', 'general', '📱', 50);
  const catHealth = mkAcc('醫療保健', 'expense', 'general', '🏥', 60);
  const catOther = mkAcc('其他支出', 'expense', 'general', '📌', 70);
  const catUncat = mkAcc(SYSTEM_UNCAT_NAME, 'expense', 'general', '❓', 999);

  const revAccounts = DEFAULT_REVENUE_CATEGORIES.map((r) =>
    mkAcc(r.name, 'revenue', 'general', r.icon, r.sortOrder),
  );
  const eqOpening = mkAcc(SYSTEM_EQUITY_NAME, 'equity', 'adjustment', '⚖️', 10);

  const accounts: AccountDto[] = [
    bank,
    payme,
    octopus,
    cash,
    creditCard,
    catFood,
    catTransport,
    catDaily,
    catFun,
    catBills,
    catHealth,
    catOther,
    catUncat,
    ...revAccounts,
    eqOpening,
  ];

  const defaultEnvelopes: Array<[AccountDto, number, boolean]> = [
    [catFood, 450000, true],
    [catTransport, 120000, true],
    [catDaily, 150000, true],
    [catFun, 150000, false],
    [catBills, 50000, true],
    [catHealth, 50000, true],
  ];

  const envelopes: StoredEnvelope[] = isBlank
    ? []
    : defaultEnvelopes.map(([acc, allocatedCents, isEssential]) => ({
        id: nextUuid(),
        expenseAccountId: acc.id,
        monthKey: cycle.cycleKey,
        icon: acc.icon,
        allocatedCents,
        isEssential,
      }));

  return {
    version: '3.0',
    revision: 1,
    updatedAt: iso,
    budgetSettings: {
      paydayOfMonth: DEFAULT_PAYDAY,
      monthlySavingsGoalCents: 0,
      reservedFundCents: 0,
      updatedAt: iso,
    },
    accounts,
    envelopes,
    merchantRules: isBlank
      ? []
      : [
          {
            id: nextUuid(),
            keyword: '譚仔',
            expenseAccountId: catFood.id,
            expenseAccountName: catFood.name,
            priority: 10,
            isActive: true,
          },
          {
            id: nextUuid(),
            keyword: 'MTR',
            expenseAccountId: catTransport.id,
            expenseAccountName: catTransport.name,
            priority: 10,
            isActive: true,
          },
          {
            id: nextUuid(),
            keyword: '7-Eleven',
            expenseAccountId: catDaily.id,
            expenseAccountName: catDaily.name,
            priority: 10,
            isActive: true,
          },
        ],
    recurringRules: [],
    quickTemplates: [],
    sinkingFunds: [],
    sinkingFundEvents: [],
    aaReceivables: [],
    entries: [],
    dedupeKeys: {},
    trashedEntries: [],
    warranties: {},
    learningMemory: createEmptyLearningMemory(now),
  };
}

function openVaultIdb(): Promise<IDBDatabase> {
  if (sharedIdbPromise) return sharedIdbPromise;
  sharedIdbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      sharedIdbPromise = null;
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VAULT)) {
        db.createObjectStore(STORE_VAULT);
      }
      if (!db.objectStoreNames.contains(STORE_RECEIPTS)) {
        db.createObjectStore(STORE_RECEIPTS, { keyPath: 'receiptKey' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        sharedIdbPromise = null;
      };
      db.onclose = () => {
        sharedIdbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      sharedIdbPromise = null;
      reject(req.error ?? new Error('無法開啟本機帳本資料庫'));
    };
  });
  return sharedIdbPromise;
}

function readFallbackLocalStorageRaw(ledgerId: string): unknown {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      window.localStorage.getItem(`${FALLBACK_LS_PREFIX}${ledgerId}`) ??
      (ledgerId === DEFAULT_LEDGER_ID
        ? window.localStorage.getItem('ledgerflow-vault-v3-fallback')
        : null);
    if (!raw) return null;
    return JSON.parse(raw) as unknown;
  } catch {
    // ignore
  }
  return null;
}

/** 解碼儲存內容：密文需已解鎖，解碼失敗一律拋錯（絕不回傳 null，避免以空帳本覆寫無法解密的資料） */
async function decodeStoredVault(ledgerId: string, stored: unknown): Promise<LedgerVaultData | null> {
  if (isLocalEnvelope(stored)) {
    return openLocalValue<LedgerVaultData>(stored, `vault:${ledgerId}`);
  }
  if (stored && typeof stored === 'object' && Array.isArray((stored as LedgerVaultData).accounts)) {
    return stored as LedgerVaultData;
  }
  return null;
}

async function encodeVaultForStorage(ledgerId: string, vault: LedgerVaultData): Promise<unknown> {
  return isLocalEncodingActive() ? sealLocalValue(vault, `vault:${ledgerId}`) : vault;
}

async function readVaultFromStorage(ledgerId: string): Promise<LedgerVaultData | null> {
  let idbRaw: unknown = null;
  try {
    const db = await openVaultIdb();
    idbRaw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE_VAULT, 'readonly');
      const req = tx.objectStore(STORE_VAULT).get(ledgerId);
      req.onsuccess = () => resolve(req.result as unknown);
      req.onerror = () => reject(req.error);
    });
  } catch {
    if (memoryVaultByLedger.has(ledgerId)) {
      return memoryVaultByLedger.get(ledgerId) ?? null;
    }
  }

  const idbVault = await decodeStoredVault(ledgerId, idbRaw);

  // DE-09: 若 IDB 為空或版本落後於 localStorage 備援，自動復原較新版本，避免以空帳本覆寫資料
  const lsVault = await decodeStoredVault(ledgerId, readFallbackLocalStorageRaw(ledgerId));
  if (idbVault && lsVault) {
    const lsNewer =
      (lsVault.revision ?? 0) > (idbVault.revision ?? 0) ||
      toEpochMs(lsVault.updatedAt) > toEpochMs(idbVault.updatedAt);
    return lsNewer ? lsVault : idbVault;
  }
  return idbVault ?? lsVault ?? memoryVaultByLedger.get(ledgerId) ?? null;
}

async function writeVaultToStorage(ledgerId: string, vault: LedgerVaultData): Promise<void> {
  const stored = await encodeVaultForStorage(ledgerId, vault);
  memoryVaultByLedger.set(ledgerId, vault);
  try {
    const db = await openVaultIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_VAULT, 'readwrite');
      tx.objectStore(STORE_VAULT).put(stored, ledgerId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return;
  } catch (idbErr) {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(`${FALLBACK_LS_PREFIX}${ledgerId}`, JSON.stringify(stored));
        return;
      } catch (lsErr) {
        const isQuota =
          (lsErr instanceof DOMException && lsErr.name === 'QuotaExceededError') ||
          (idbErr instanceof DOMException && idbErr.name === 'QuotaExceededError');
        if (isQuota) {
          throw new Error(
            '裝置本機儲存空間已滿，無法寫入帳本。請先清理瀏覽器空間或於設定頁匯出 JSON 備份後再試。',
          );
        }
        throw lsErr;
      }
    }
  }
}

export async function collectAllReferencedReceiptKeysAcrossAllLedgers(): Promise<Set<string>> {
  const keys = new Set<string>();
  const ledgers = listLedgers();
  const activeId = getActiveLedgerId();
  for (const book of ledgers) {
    const v = book.id === activeId && cachedVault ? cachedVault : await readVaultFromStorage(book.id);
    if (!v) continue;
    for (const e of v.entries) {
      if (e.receiptKey) keys.add(e.receiptKey);
    }
    for (const t of v.trashedEntries ?? []) {
      if (t.entry.receiptKey) keys.add(t.entry.receiptKey);
    }
  }
  return keys;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (
      ev.key === ACTIVE_LEDGER_KEY ||
      ev.key === LEDGERS_REGISTRY_KEY ||
      (ev.key && ev.key.startsWith(FALLBACK_LS_PREFIX))
    ) {
      cachedVault = null;
      cachedVaultLedgerId = null;
      ledgersMemory = null;
    }
  });
}

export function onVaultMutated(cb: (vault: LedgerVaultData) => void): () => void {
  vaultMutatedListeners.add(cb);
  return () => {
    vaultMutatedListeners.delete(cb);
  };
}

function emitVaultMutated(vault: LedgerVaultData): void {
  for (const listener of vaultMutatedListeners) {
    try {
      listener(vault);
    } catch {
      // ignore listener errors
    }
  }
}

export function isEntryEffectiveForBalance(
  entry: JournalEntryDto,
  todayHkKey = getHkDateParts().dateKey,
): boolean {
  if (entry.status === 'pending_review') return false;
  if (entry.txKind !== 'adjustment' && getHkDateKey(entry.occurredAt) > todayHkKey) {
    return false;
  }
  return true;
}

function ensureDefaultRevenueAccounts(vault: LedgerVaultData): boolean {
  const existingNames = new Set(
    vault.accounts
      .filter((a) => a.kind === 'revenue')
      .map((a) => a.name.trim().toLowerCase()),
  );
  let changed = false;
  const nowIso = new Date().toISOString();
  for (const spec of DEFAULT_REVENUE_CATEGORIES) {
    if (existingNames.has(spec.name.toLowerCase())) continue;
    vault.accounts.push({
      id: nextUuid(),
      name: spec.name,
      kind: 'revenue',
      subType: 'general',
      currency: 'HKD',
      icon: spec.icon,
      sortOrder: spec.sortOrder,
      balanceCents: 0,
      isActive: true,
      statementDay: null,
      paymentDueDay: null,
      createdAt: nowIso,
    });
    existingNames.add(spec.name.toLowerCase());
    changed = true;
  }
  return changed;
}

export async function loadVault(): Promise<LedgerVaultData> {
  const ledgerId = getActiveLedgerId();
  if (cachedVault && cachedVaultLedgerId === ledgerId) return cachedVault;
  const stored = await readVaultFromStorage(ledgerId);
  if (stored) {
    if (!Array.isArray(stored.trashedEntries)) stored.trashedEntries = [];
    if (!stored.warranties || typeof stored.warranties !== 'object') stored.warranties = {};
    if (!Array.isArray(stored.tripBudgets)) stored.tripBudgets = [];
    stored.learningMemory = normalizeLearningMemory(stored.learningMemory);
    ensureDefaultRevenueAccounts(stored);
    recomputeAllAccountBalances(stored);
    if (getActiveLedgerId() === ledgerId) {
      cachedVault = stored;
      cachedVaultLedgerId = ledgerId;
    }
    return stored;
  }
  const starter = createStarterVault();
  if (getActiveLedgerId() === ledgerId) {
    cachedVault = starter;
    cachedVaultLedgerId = ledgerId;
  }
  await writeVaultToStorage(ledgerId, starter);
  return starter;
}

export async function saveVault(
  vault: LedgerVaultData,
  options?: { silentSync?: boolean; bumpRevision?: boolean },
): Promise<LedgerVaultData> {
  const ledgerId = getActiveLedgerId();
  const bump = options?.bumpRevision !== false;
  const next: LedgerVaultData = {
    ...vault,
    version: '3.0',
    revision: bump ? (vault.revision ?? 0) + 1 : vault.revision,
    updatedAt: bump ? new Date().toISOString() : vault.updatedAt,
    trashedEntries: vault.trashedEntries ?? [],
    warranties: vault.warranties ?? {},
    tripBudgets: vault.tripBudgets ?? [],
    learningMemory: vault.learningMemory
      ? normalizeLearningMemory(vault.learningMemory)
      : createEmptyLearningMemory(),
  };
  cachedVault = next;
  cachedVaultLedgerId = ledgerId;
  await writeVaultToStorage(ledgerId, next);
  if (!options?.silentSync) {
    emitVaultMutated(next);
  }
  return next;
}

export function resetVaultCacheForTesting(): void {
  cachedVault = null;
  cachedVaultLedgerId = null;
  activeLedgerIdMemory = DEFAULT_LEDGER_ID;
  ledgersMemory = [{ ...DEFAULT_LEDGER_META }];
  memoryVaultByLedger.clear();
}

let lastMonotonicMs = 0;

/**
 * 產生單調遞增的 ISO 時間戳，避免同一毫秒內「先校準餘額、後新增交易」出現時間戳重疊。
 */
export function nextMonotonicNowIso(minAfterMs = 0): string {
  const now = Math.max(Date.now(), minAfterMs);
  lastMonotonicMs = now > lastMonotonicMs ? now : lastMonotonicMs + 1;
  return new Date(lastMonotonicMs).toISOString();
}

function ensureOpeningEquityAccount(vault: LedgerVaultData): AccountDto {
  let eq = vault.accounts.find((a) => a.kind === 'equity' && a.name === SYSTEM_EQUITY_NAME);
  if (!eq) {
    eq = vault.accounts.find((a) => a.kind === 'equity');
  }
  if (!eq) {
    eq = {
      id: nextUuid(),
      name: SYSTEM_EQUITY_NAME,
      kind: 'equity',
      subType: 'adjustment',
      currency: 'HKD',
      icon: '⚖️',
      sortOrder: 10,
      balanceCents: 0,
      isActive: true,
      statementDay: null,
      paymentDueDay: null,
      createdAt: new Date().toISOString(),
    };
    vault.accounts.push(eq);
  }
  return eq;
}

/**
 * 在記憶體中為指定帳戶鎖定「現時餘額基準錨點」：
 * 任何 occurredAt < anchorAt 的補錄舊月結單／舊收據均由基準校準分錄自動吸收差額，保持現時餘額不變。
 */
export function lockAccountBalanceAnchorInMemory(
  vault: LedgerVaultData,
  accountId: string,
  desiredCurrentBalanceCents: number,
  anchorAtIso: string,
  preferredEntryId?: string,
): BalanceAnchorRecord | null {
  const acc = vault.accounts.find((a) => a.id === accountId);
  if (!acc || (acc.kind !== 'asset' && acc.kind !== 'liability')) return null;

  if (!vault.balanceAnchors) vault.balanceAnchors = {};
  const existingAnchor = vault.balanceAnchors[accountId];
  const canReuseExistingEntryId =
    existingAnchor &&
    (existingAnchor.anchorAt === anchorAtIso ||
      !vault.entries.some((e) => e.id === existingAnchor.anchorEntryId));
  const anchorEntryId =
    preferredEntryId ??
    (canReuseExistingEntryId ? existingAnchor.anchorEntryId : nextUuid());
  const anchorMs = toEpochMs(anchorAtIso);

  const todayHkKey = getHkDateParts().dateKey;
  let postAnchorDelta = 0;
  for (const e of vault.entries) {
    if (e.id === anchorEntryId) continue;
    if (!isEntryEffectiveForBalance(e, todayHkKey)) continue;
    if (toEpochMs(e.occurredAt) >= anchorMs) {
      for (const line of e.lines) {
        if (line.accountId === accountId) {
          postAnchorDelta += line.deltaCents;
        }
      }
    }
  }

  const record: BalanceAnchorRecord = {
    accountId,
    anchorAt: anchorAtIso,
    targetBalanceCents: desiredCurrentBalanceCents - postAnchorDelta,
    anchorEntryId,
  };
  vault.balanceAnchors[accountId] = record;
  return record;
}

export function recomputeAllAccountBalances(vault: LedgerVaultData, asOfNow?: Date): void {
  const todayHkKey = getHkDateParts(asOfNow).dateKey;
  // v7.8: 若帳戶設有「現時餘額基準錨點」，自動同步基準對沖分錄以吸收早於 anchorAt 的補錄舊帳
  const anchors = vault.balanceAnchors ? Object.values(vault.balanceAnchors) : [];
  if (anchors.length > 0) {
    const trashedIds = new Set((vault.trashedEntries ?? []).map((t) => t.entry.id));
    const eq = ensureOpeningEquityAccount(vault);

    for (const anchor of anchors) {
      if (!anchor || trashedIds.has(anchor.anchorEntryId)) continue;
      const acc = vault.accounts.find((a) => a.id === anchor.accountId);
      if (!acc || (acc.kind !== 'asset' && acc.kind !== 'liability')) continue;

      const anchorMs = toEpochMs(anchor.anchorAt);
      let preAnchorNonAnchorDelta = 0;
      for (const entry of vault.entries) {
        if (entry.id === anchor.anchorEntryId) continue;
        if (!isEntryEffectiveForBalance(entry, todayHkKey)) continue;
        if (toEpochMs(entry.occurredAt) < anchorMs) {
          for (const line of entry.lines) {
            if (line.accountId === acc.id) {
              preAnchorNonAnchorDelta += line.deltaCents;
            }
          }
        }
      }

      const requiredAdjDelta = anchor.targetBalanceCents - preAnchorNonAnchorDelta;
      const existingIdx = vault.entries.findIndex((e) => e.id === anchor.anchorEntryId);

      if (requiredAdjDelta === 0) {
        if (existingIdx >= 0) {
          vault.entries.splice(existingIdx, 1);
        }
        if (vault.dedupeKeys) {
          for (const [dk, entryId] of Object.entries(vault.dedupeKeys)) {
            if (entryId === anchor.anchorEntryId) {
              delete vault.dedupeKeys[dk];
            }
          }
        }
        continue;
      }

      const accSide =
        acc.kind === 'liability'
          ? requiredAdjDelta > 0
            ? 'credit'
            : 'debit'
          : requiredAdjDelta > 0
            ? 'debit'
            : 'credit';
      const counterSide = accSide === 'debit' ? 'credit' : 'debit';

      if (existingIdx >= 0) {
        const existing = vault.entries[existingIdx]!;
        existing.amountCents = Math.abs(requiredAdjDelta);
        const accLine = existing.lines.find((l) => l.accountId === acc.id);
        const eqLine = existing.lines.find((l) => l.accountKind === 'equity' && l.accountId !== acc.id);
        if (accLine && eqLine && existing.lines.length === 2) {
          accLine.side = accSide;
          accLine.deltaCents = requiredAdjDelta;
          accLine.accountName = acc.name;
          eqLine.side = counterSide;
          eqLine.deltaCents = -requiredAdjDelta;
          eqLine.accountId = eq.id;
          eqLine.accountName = eq.name;
        } else {
          existing.lines = [
            {
              id: nextUuid(),
              entryId: existing.id,
              accountId: acc.id,
              accountName: acc.name,
              accountKind: acc.kind,
              side: accSide,
              deltaCents: requiredAdjDelta,
              note: null,
            },
            {
              id: nextUuid(),
              entryId: existing.id,
              accountId: eq.id,
              accountName: eq.name,
              accountKind: 'equity',
              side: counterSide,
              deltaCents: -requiredAdjDelta,
              note: null,
            },
          ];
        }
      } else {
        vault.entries.push({
          id: anchor.anchorEntryId,
          txKind: 'adjustment',
          merchantName: `餘額基準保護 (${acc.name})`,
          amountCents: Math.abs(requiredAdjDelta),
          originalCurrency: 'HKD',
          originalAmountCents: null,
          fxRate: 1,
          receiptKey: null,
          note: '預設現時餘額保護（補錄舊月結單或舊收據自動對沖，不影響現時餘額）',
          source: 'reconcile',
          status: 'reconciled',
          isRecurring: false,
          excludeFromBudget: true,
          isUserLocked: true,
          isSplit: false,
          occurredAt: anchor.anchorAt,
          createdAt: anchor.anchorAt,
          tags: [],
          lines: [
            {
              id: nextUuid(),
              entryId: anchor.anchorEntryId,
              accountId: acc.id,
              accountName: acc.name,
              accountKind: acc.kind,
              side: accSide,
              deltaCents: requiredAdjDelta,
              note: null,
            },
            {
              id: nextUuid(),
              entryId: anchor.anchorEntryId,
              accountId: eq.id,
              accountName: eq.name,
              accountKind: 'equity',
              side: counterSide,
              deltaCents: -requiredAdjDelta,
              note: null,
            },
          ],
        });
      }
    }
  }

  const balanceMap = new Map<string, number>();
  for (const acc of vault.accounts) {
    balanceMap.set(acc.id, 0);
  }
  for (const entry of vault.entries) {
    if (!isEntryEffectiveForBalance(entry, todayHkKey)) continue;
    for (const line of entry.lines) {
      balanceMap.set(line.accountId, (balanceMap.get(line.accountId) ?? 0) + line.deltaCents);
    }
  }
  for (const acc of vault.accounts) {
    acc.balanceCents = balanceMap.get(acc.id) ?? 0;
  }
}

export function recomputeReservedFundFromSinkingFunds(vault: LedgerVaultData): void {
  if (vault.sinkingFunds.length > 0) {
    vault.budgetSettings.reservedFundCents = vault.sinkingFunds
      .filter((f) => f.isActive)
      .reduce((sum, f) => sum + f.currentAmountCents, 0);
  }
}

export function mapSinkingFundDto(
  fund: StoredSinkingFund,
  events: SinkingFundEventDto[],
): SinkingFundDto {
  const remaining = Math.max(0, fund.targetAmountCents - fund.currentAmountCents);
  const pct =
    fund.targetAmountCents > 0
      ? Math.min(100, Math.round((fund.currentAmountCents / fund.targetAmountCents) * 1000) / 10)
      : 0;
  const recentEvents = events
    .filter((e) => e.fundId === fund.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 10);
  return {
    ...fund,
    remainingAmountCents: remaining,
    completionPercent: pct,
    recentEvents,
  };
}

export function mapAaReceivableDto(
  item: StoredAaReceivable,
  accountsById: Map<string, AccountDto>,
): AaReceivableDto {
  const remainingCents =
    item.status === 'settled' ? 0 : Math.max(0, item.totalCents - item.settledCents);
  return {
    ...item,
    remainingCents,
    expenseAccountName: item.expenseAccountId
      ? (accountsById.get(item.expenseAccountId)?.name ?? null)
      : null,
  };
}

export function ensureEnvelopesForMonth(vault: LedgerVaultData, monthKey: string): StoredEnvelope[] {
  const existing = vault.envelopes.filter((e) => e.monthKey === monthKey);
  if (existing.length > 0) return existing;

  // 若新週期未建立信封，繼承上一個最近週期的信封預算設定
  const allMonths = Array.from(new Set(vault.envelopes.map((e) => e.monthKey))).sort();
  const prevMonth = allMonths[allMonths.length - 1];
  const template = prevMonth
    ? vault.envelopes.filter((e) => e.monthKey === prevMonth)
    : [];

  if (template.length > 0) {
    const cloned: StoredEnvelope[] = template.map((e) => ({
      ...e,
      id: nextUuid(),
      monthKey,
    }));
    vault.envelopes.push(...cloned);
    return cloned;
  }

  return [];
}

// --- Local Receipt Blob Store (IndexedDB) ---

async function encodeReceiptForStorage(record: StoredReceiptRecord): Promise<StoredReceiptRecord> {
  const { encrypted: _drop, ...plain } = record;
  if (!isLocalEncodingActive()) return plain;
  const blob = await sealLocalBlob(record.blob, record.contentType, `receipt:${record.receiptKey}`);
  return { ...plain, blob, encrypted: true };
}

async function decodeReceiptFromStorage(rec: StoredReceiptRecord): Promise<StoredReceiptRecord> {
  if (!rec.encrypted) return rec;
  const blob = await openLocalBlob(rec.blob, `receipt:${rec.receiptKey}`);
  const { encrypted: _drop, ...plain } = rec;
  return { ...plain, blob };
}

export async function putLocalReceipt(record: StoredReceiptRecord): Promise<void> {
  const stored = await encodeReceiptForStorage(record);
  const db = await openVaultIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RECEIPTS, 'readwrite');
    tx.objectStore(STORE_RECEIPTS).put(stored);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalReceipt(receiptKey: string): Promise<StoredReceiptRecord | null> {
  try {
    const db = await openVaultIdb();
    const rec = await new Promise<StoredReceiptRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_RECEIPTS, 'readonly');
      const req = tx.objectStore(STORE_RECEIPTS).get(receiptKey);
      req.onsuccess = () => resolve(req.result as StoredReceiptRecord | undefined);
      req.onerror = () => reject(req.error);
    });
    return rec ? await decodeReceiptFromStorage(rec) : null;
  } catch {
    return null;
  }
}

async function listRawLocalReceipts(): Promise<StoredReceiptRecord[]> {
  const db = await openVaultIdb();
  return new Promise<StoredReceiptRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_RECEIPTS, 'readonly');
    const req = tx.objectStore(STORE_RECEIPTS).getAll();
    req.onsuccess = () => resolve((req.result as StoredReceiptRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

export async function listAllLocalReceipts(): Promise<StoredReceiptRecord[]> {
  try {
    const out: StoredReceiptRecord[] = [];
    for (const raw of await listRawLocalReceipts()) {
      try {
        out.push(await decodeReceiptFromStorage(raw));
      } catch {
        // 無法解密的收據略過，不影響其他收據
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 依目前的加密狀態重寫所有帳本與收據（啟用／停用本機加密時使用，可重複執行）。
 * 回傳無法轉換的收據數，呼叫端據此決定是否可標記為完成。
 */
export function rewriteAllLocalData(): Promise<{ failedReceipts: number }> {
  return runVaultTransaction(async () => {
    for (const book of listLedgers()) {
      const vault = await readVaultFromStorage(book.id);
      if (!vault) continue;
      await writeVaultToStorage(book.id, vault);
      if (typeof window !== 'undefined') {
        try {
          const key = `${FALLBACK_LS_PREFIX}${book.id}`;
          if (window.localStorage.getItem(key) !== null) {
            window.localStorage.setItem(key, JSON.stringify(await encodeVaultForStorage(book.id, vault)));
          }
        } catch {
          // 備援副本更新失敗不影響主儲存
        }
      }
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem('ledgerflow-vault-v3-fallback');
      } catch {
        // ignore
      }
    }

    const wantEncrypted = isLocalEncodingActive();
    let failedReceipts = 0;
    for (const raw of await listRawLocalReceipts()) {
      if (Boolean(raw.encrypted) === wantEncrypted) continue;
      try {
        await putLocalReceipt(await decodeReceiptFromStorage(raw));
      } catch {
        failedReceipts += 1;
      }
    }
    return { failedReceipts };
  });
}

export async function deleteLocalReceipt(receiptKey: string): Promise<boolean> {
  try {
    const db = await openVaultIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_RECEIPTS, 'readwrite');
      tx.objectStore(STORE_RECEIPTS).delete(receiptKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

export function buildEnvelopeDtos(
  vault: LedgerVaultData,
  monthKey: string,
  cycleStartIso: string,
  cycleEndIso: string,
  todayHkKey = getHkDateParts().dateKey,
): EnvelopeDto[] {
  const stored = ensureEnvelopesForMonth(vault, monthKey);
  const envMap = new Map(stored.map((e) => [e.expenseAccountId, e]));
  const startMs = toEpochMs(cycleStartIso);
  const endMs = toEpochMs(cycleEndIso);

  const spentByCat = new Map<string, number>();
  for (const entry of vault.entries) {
    if (entry.excludeFromBudget) continue;
    if (!isEntryEffectiveForBalance(entry, todayHkKey)) continue;
    if (entry.txKind !== 'expense' && entry.txKind !== 'refund') continue;
    const occMs = toEpochMs(entry.occurredAt);
    if (occMs < startMs || occMs >= endMs) continue;
    for (const line of entry.lines) {
      if (line.accountKind === 'expense') {
        spentByCat.set(line.accountId, (spentByCat.get(line.accountId) ?? 0) + line.deltaCents);
      }
    }
  }

  const activeExpenses = vault.accounts
    .filter((a) => a.kind === 'expense' && a.isActive && a.name !== SYSTEM_UNCAT_NAME)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  return activeExpenses.map((cat) => {
    const env = envMap.get(cat.id);
    const allocatedCents = env?.allocatedCents ?? 0;
    const spentCents = spentByCat.get(cat.id) ?? 0;
    return {
      id: env?.id ?? `env_${cat.id}_${monthKey}`,
      expenseAccountId: cat.id,
      expenseAccountName: cat.name,
      monthKey,
      icon: env?.icon || cat.icon || '📌',
      allocatedCents,
      spentCents,
      remainingCents: allocatedCents - spentCents,
      isEssential: env?.isEssential ?? true,
    };
  });
}

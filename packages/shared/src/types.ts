export type AccountKind = 'asset' | 'liability' | 'expense' | 'revenue' | 'equity';

export type AccountSubType =
  | 'bank'
  | 'ewallet'
  | 'octopus'
  | 'cash'
  | 'time_deposit'
  | 'investment'
  | 'mpf'
  | 'credit_card'
  | 'adjustment'
  | 'general';

export const NON_LIQUID_ASSET_SUBTYPES: ReadonlySet<AccountSubType> = new Set<AccountSubType>([
  'time_deposit',
  'investment',
  'mpf',
]);

export function isNonLiquidAssetSubType(subType: AccountSubType | string | undefined): boolean {
  return Boolean(subType && NON_LIQUID_ASSET_SUBTYPES.has(subType as AccountSubType));
}

export type TransactionKind = 'expense' | 'income' | 'transfer' | 'refund' | 'adjustment';

export type TransactionSource =
  | 'ios_shortcut'
  | 'csv_import'
  | 'email_worker'
  | 'manual'
  | 'reconcile';

export type TransactionStatus = 'confirmed' | 'pending_review' | 'reconciled';

export type JournalSide = 'debit' | 'credit';

export interface AccountDto {
  id: string;
  name: string;
  kind: AccountKind;
  subType: AccountSubType;
  currency: string;
  icon: string;
  sortOrder: number;
  balanceCents: number;
  isActive: boolean;
  /** 穩定香港銀行／電子支付機構代碼（改名後仍自動對齊截圖／月結單） */
  institutionKey?: string | null;
  statementDay?: number | null;
  paymentDueDay?: number | null;
  creditLimitCents?: number | null;
  createdAt: string;
}

export interface EnvelopeDto {
  id: string;
  expenseAccountId: string;
  expenseAccountName: string;
  monthKey: string;
  icon: string;
  allocatedCents: number;
  spentCents: number;
  remainingCents: number;
  isEssential: boolean;
}

export interface MerchantRuleDto {
  id: string;
  keyword: string;
  expenseAccountId: string;
  expenseAccountName?: string;
  priority: number;
  isActive: boolean;
}

export interface RecurringRuleDto {
  id: string;
  title: string;
  merchantPattern: string | null;
  amountCents: number;
  lastAmountCents: number | null;
  dayOfMonth: number;
  expenseAccountId: string | null;
  expenseAccountName?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  lastGeneratedCycle?: string | null;
  isActive: boolean;
  isPaidThisMonth?: boolean;
}

export interface BudgetSettingsDto {
  paydayOfMonth: number;
  monthlySavingsGoalCents: number;
  reservedFundCents: number;
  updatedAt: string;
}

export interface JournalLineDto {
  id: string;
  entryId: string;
  accountId: string;
  accountName: string;
  accountKind: AccountKind;
  side: JournalSide;
  deltaCents: number;
  note: string | null;
}

export interface JournalEntryDto {
  id: string;
  txKind: TransactionKind;
  merchantName: string;
  amountCents: number;
  originalCurrency: string;
  originalAmountCents: number | null;
  fxRate: number;
  receiptKey: string | null;
  note: string | null;
  source: TransactionSource;
  status: TransactionStatus;
  isRecurring: boolean;
  excludeFromBudget: boolean;
  isUserLocked: boolean;
  isSplit: boolean;
  occurredAt: string;
  createdAt: string;
  tags?: string[];
  lines: JournalLineDto[];
}

export type AlertType =
  | 'POSSIBLE_DUPLICATE'
  | 'SUBSCRIPTION_HIKE'
  | 'CREDIT_CARD_DUE'
  | 'WARRANTY_EXPIRING'
  | 'TIME_DEPOSIT_MATURING';

export interface DashboardAlertDto {
  id: string;
  type: AlertType;
  severity: 'warning' | 'danger';
  title: string;
  message: string;
  entryId: string;
  merchantName: string;
  amountCents: number;
  previousAmountCents?: number;
  occurredAt: string;
  accountId?: string;
  daysUntilDue?: number;
  dueDateKey?: string;
}

export type AaReceivableStatus = 'open' | 'settled';

export interface AaReceivableDto {
  id: string;
  sourceEntryId: string | null;
  counterpartyName: string;
  merchantName: string;
  totalCents: number;
  settledCents: number;
  remainingCents: number;
  expenseAccountId: string | null;
  expenseAccountName?: string | null;
  status: AaReceivableStatus;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TagForeignTotalDto {
  currency: string;
  expenseOriginalCents: number;
  refundOriginalCents: number;
  netOriginalCents: number;
}

export interface TagBreakdownDto {
  tag: string;
  expenseCents: number;
  refundCents: number;
  netSpentCents: number;
  txCount: number;
  foreignTotals: TagForeignTotalDto[];
}

export interface ForeignCurrencySummaryItemDto {
  currency: string;
  expenseOriginalCents: number;
  refundOriginalCents: number;
  netOriginalCents: number;
  hkdEquivalentCents: number;
  txCount: number;
}

export type PacingStatus = 'healthy' | 'caution' | 'fast';

export type SafeToSpendAllowanceBasis = 'budget' | 'cash_limit' | 'cash_only';

export interface DashboardSummaryDto {
  monthKey: string;
  cycleLabel: string;
  cycleStartDate: string;
  cycleEndDate: string;
  cycleDates: string[];
  asOfHkDate: string;
  safeToSpend: {
    liquidAssetsCents: number;
    nonLiquidAssetsCents?: number;
    creditDebtCents: number;
    netLiquidAssetsCents: number;
    totalNetWorthCents?: number;
    remainingFixedBillsCents: number;
    monthlySavingsGoalCents: number;
    reservedFundCents: number;
    safeToSpendCents: number;
    remainingBudgetCents?: number | null;
    effectiveSpendableCents?: number;
    allowanceBasis?: SafeToSpendAllowanceBasis;
    daysUntilNextPayday: number;
    dailyAllowanceCents: number;
  };
  pacing: {
    netVariableSpendCents: number;
    variableBudgetTotalCents: number;
    elapsedDays: number;
    totalDaysInMonth: number;
    spendProgress: number;
    timeProgress: number;
    pacingIndex: number;
    status: PacingStatus;
  };
  pendingReviewCount: number;
  envelopes: EnvelopeDto[];
  upcomingBills: RecurringRuleDto[];
  alerts: DashboardAlertDto[];
  sinkingFunds?: SinkingFundDto[];
  aaReceivables?: AaReceivableDto[];
  aaReceivablesSummary?: {
    openCount: number;
    totalPendingCents: number;
  };
  /** 全帳本連續記帳天數（不受列表分頁 100 筆上限影響） */
  loggingStreakDays?: number;
  /** 本週期每日淨支出（港幣分），供熱力圖精準顯示 */
  cycleDailySpendCents?: Record<string, number>;
}

export interface LedgerResponseDto {
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  archivedAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  revenueAccounts: AccountDto[];
  liquidAssetsCents: number;
  nonLiquidAssetsCents?: number;
  creditDebtCents: number;
  netWorthCents: number;
  totalCount: number;
  availableTags?: string[];
  /** v3.7: 全部符合篩選條件交易之彙總統計（不受 100 筆分頁限制） */
  filteredSummary?: {
    expenseCents: number;
    incomeCents: number;
    refundCents: number;
    netCents: number;
  };
  entries: JournalEntryDto[];
}

export interface SettingsResponseDto {
  budgetSettings: BudgetSettingsDto;
  monthKey: string;
  cycleLabel: string;
  envelopes: EnvelopeDto[];
  merchantRules: MerchantRuleDto[];
  recurringRules: RecurringRuleDto[];
  expenseAccounts: AccountDto[];
  allExpenseAccounts: AccountDto[];
  paymentAccounts: AccountDto[];
  allPaymentAccounts: AccountDto[];
  sinkingFunds?: SinkingFundDto[];
}

export interface AnalyticsCategorySliceDto {
  expenseAccountId: string;
  expenseAccountName: string;
  icon: string;
  spentCents: number;
  allocatedCents: number;
  percentage: number;
  txCount: number;
}

export interface AnalyticsTrendPointDto {
  cycleOffset: number;
  cycleKey: string;
  cycleLabel: string;
  shortLabel: string;
  expenseCents: number;
  incomeCents: number;
  netCashflowCents: number;
}

export interface AnalyticsCategoryComparisonDto {
  expenseAccountId: string;
  expenseAccountName: string;
  icon: string;
  currentCents: number;
  previousCents: number;
  deltaCents: number;
  deltaPercent: number | null;
}

export interface AnalyticsTopMerchantDto {
  merchantName: string;
  totalCents: number;
  txCount: number;
  sharePct: number;
}

export interface AnalyticsDailySpendPointDto {
  dateKey: string;
  dayLabel: string;
  spentCents: number;
  txCount: number;
  entries?: JournalEntryDto[];
}

export interface AnalyticsResponseDto {
  cycleOffset: number;
  cycleKey: string;
  cycleLabel: string;
  cycleStartDate: string;
  cycleEndDate: string;
  totalExpenseCents: number;
  totalIncomeCents: number;
  netCashflowCents: number;
  prevCycleExpenseCents: number;
  expenseDeltaCents: number;
  expenseDeltaPercent: number | null;
  categoryBreakdown: AnalyticsCategorySliceDto[];
  categoryComparison?: AnalyticsCategoryComparisonDto[];
  topMerchants?: AnalyticsTopMerchantDto[];
  trend: AnalyticsTrendPointDto[];
  topExpenses: JournalEntryDto[];
  dailySpendSeries?: AnalyticsDailySpendPointDto[];
  dailyBudgetGuideCents?: number;
  categoryEntries?: Record<string, JournalEntryDto[]>;
  tagBreakdown?: TagBreakdownDto[];
  foreignCurrencySummary?: ForeignCurrencySummaryItemDto[];
}

export interface QuickTemplateDto {
  id: string;
  title: string;
  icon: string;
  txKind: Exclude<TransactionKind, 'adjustment'>;
  merchantName: string;
  amountCents: number | null;
  accountId: string | null;
  accountName?: string | null;
  counterAccountId: string | null;
  counterAccountName?: string | null;
  expenseAccountId: string | null;
  expenseAccountName?: string | null;
  note: string | null;
  excludeFromBudget: boolean;
  sortOrder: number;
  createdAt: string;
}

export interface FxRatesResponseDto {
  base: 'HKD';
  source: 'live' | 'fallback';
  updatedAt: string;
  /** 每 1 單位外幣兌換港幣 HKD 的匯率（例如 JPY: 0.051） */
  ratesToHkd: Record<string, number>;
}

export type StatementSemanticTag =
  | 'self_transfer'
  | 'paired_self_transfer'
  | 'topup'
  | 'atm'
  | 'card_payment'
  | 'payment_notice'
  | 'fps'
  | 'refund';

export interface CsvImportPreviewRowDto {
  rowIndex: number;
  occurredAt: string;
  merchantName: string;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  amountCents: number;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  counterAccountId?: string | null;
  counterAccountName?: string | null;
  revenueAccountId?: string | null;
  transferDirection?: 'out' | 'in';
  semanticTag?: StatementSemanticTag | null;
  unmatchedAccountHint?: string | null;
  confidence?: 'high' | 'medium' | 'low';
  isPaymentNotice?: boolean;
  matchedKeyword: string | null;
  isDuplicate: boolean;
  note: string | null;
}

export interface CsvColumnMappingDto {
  dateCol: number;
  descCol: number | null;
  amountCol: number | null;
  debitCol: number | null;
  creditCol: number | null;
  balanceCol: number | null;
}

export interface CsvImportPreviewResponseDto {
  totalParsed: number;
  duplicateCount: number;
  skippedCount: number;
  detectedFormat: string;
  rows: CsvImportPreviewRowDto[];
}

// --- R1: AI Receipt OCR ---
export interface ReceiptOcrSplitItemDto {
  name: string;
  amountCents: number;
  expenseAccountId: string;
  expenseAccountName: string;
  note: string | null;
}

export interface ReceiptOcrBatchItemDto {
  merchantName: string;
  occurredAt: string;
  amountCents: number;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  suggestedExpenseAccountId: string;
  suggestedExpenseAccountName: string;
  counterAccountId?: string | null;
  overrideAccountId?: string | null;
  isP2pTransfer?: boolean;
  isPaymentNotice?: boolean;
  receiptKey?: string | null;
  sourceLabel?: string | null;
  note?: string | null;
}

export type OcrTemplateRuleSource =
  | 'builtin'
  | 'community'
  | 'ai_distilled'
  | 'user_corrected';

export interface OcrTemplateRuleDto {
  id: string;
  name: string;
  brandKeywords: string[];
  totalLabels: string[];
  ignoreLabels: string[];
  headerSkipKeywords?: string[];
  canonicalMerchant?: string | null;
  categoryHint?: string | null;
  accountHint?: string | null;
  decimalMode?: '1-2' | '2' | 'any';
  isMultiRowList?: boolean;
  source: OcrTemplateRuleSource;
  hitCount: number;
  confirmCount: number;
  updatedAt: string;
}

export interface GlobalOcrCategoryHintDto {
  categoryToken: string;
  keywords: string[];
  receiptType?: 'restaurant' | 'supermarket' | 'travel' | 'general';
}

export interface GlobalOcrHintsDto {
  extraTotalLabels?: string[];
  extraIgnoreLabels?: string[];
  extraHeadcountKeywords?: string[];
  extraPaymentTenders?: string[];
  extraCategoryHints?: GlobalOcrCategoryHintDto[];
}

export interface CommunityOcrRulePackDto {
  schemaVersion: 1;
  packVersion: string;
  updatedAt: string;
  maintainer: string;
  rules: OcrTemplateRuleDto[];
  globalHints?: GlobalOcrHintsDto;
}

export interface ReceiptOcrDraftDto {
  receiptKey: string;
  receiptType: 'restaurant' | 'supermarket' | 'travel' | 'general';
  merchantName: string;
  occurredAt: string;
  originalCurrency: string;
  originalAmountCents: number;
  fxRate: number;
  amountCents: number;
  suggestedExpenseAccountId: string;
  suggestedExpenseAccountName: string;
  suggestedSplits: ReceiptOcrSplitItemDto[];
  batchItems?: ReceiptOcrBatchItemDto[];
  accountHint?: string | null;
  ocrEngine?: 'byok_ai' | 'local_ocr';
  ocrTier?:
    | 'local_template'
    | 'local_generic'
    | 'home_gpu_text'
    | 'home_gpu_vision'
    | 'ai_redacted_text'
    | 'ai_vision';
  ocrScore?: number;
  matchedTemplateRuleId?: string | null;
  matchedTemplateRuleName?: string | null;
  suggestedTemplateRule?: Omit<
    OcrTemplateRuleDto,
    'id' | 'source' | 'hitCount' | 'confirmCount' | 'updatedAt'
  > | null;
  redactedOcrText?: string | null;
  note: string | null;
  confidence: 'high' | 'medium' | 'low';
  warnings: string[];
}

// --- R2: Cantonese & Natural-Language AI Financial Assistant ---
export interface AiTransactionDraftItemDto {
  txKind: 'expense' | 'income' | 'transfer' | 'refund';
  merchantName: string;
  amountCents: number;
  originalCurrency: string;
  originalAmountCents: number | null;
  fxRate: number;
  accountId: string;
  accountName: string;
  counterAccountId: string | null;
  counterAccountName: string | null;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  revenueAccountId: string | null;
  excludeFromBudget: boolean;
  occurredAt: string;
  note: string | null;
  tags?: string[];
  splits?: Array<{
    expenseAccountId: string;
    expenseAccountName: string;
    amountCents: number;
    note: string | null;
  }>;
}

export interface AiAssistantResponseDto {
  intent: 'entry_draft' | 'qa_answer';
  answer: string;
  drafts: AiTransactionDraftItemDto[];
  requiresConfirmation: boolean;
  referencedCycleLabel?: string;
}

// --- R3: Sinking Funds ---
export interface SinkingFundEventDto {
  id: string;
  fundId: string;
  eventType: 'contribution' | 'withdrawal';
  amountCents: number;
  note: string | null;
  createdAt: string;
}

export interface SinkingFundDto {
  id: string;
  name: string;
  icon: string;
  color: string;
  targetAmountCents: number;
  currentAmountCents: number;
  remainingAmountCents: number;
  completionPercent: number;
  targetDate: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  recentEvents?: SinkingFundEventDto[];
}

// --- R4-A: Annual Financial Summary ---
export interface AnnualCyclePointDto {
  cycleOffset: number;
  cycleKey: string;
  cycleLabel: string;
  shortLabel: string;
  incomeCents: number;
  expenseCents: number;
  netSavingsCents: number;
  savingsRatePercent: number | null;
  netWorthCents?: number;
}

export interface AnnualCategoryRankDto {
  expenseAccountId: string;
  expenseAccountName: string;
  icon: string;
  spentCents: number;
  percentage: number;
  txCount: number;
  avgPerCycleCents: number;
}

export interface AnnualSummaryResponseDto {
  endOffset: number;
  cycleCount: 12;
  paydayOfMonth: number;
  startDate: string;
  endDate: string;
  totalIncomeCents: number;
  totalExpenseCents: number;
  netSavingsCents: number;
  savingsRatePercent: number | null;
  avgMonthlyIncomeCents: number;
  avgMonthlyExpenseCents: number;
  cycles: AnnualCyclePointDto[];
  categoryRankings: AnnualCategoryRankDto[];
  largestExpenses: JournalEntryDto[];
  currentNetWorthCents?: number;
  netWorthChangeCents?: number;
  foreignCurrencySummary?: ForeignCurrencySummaryItemDto[];
}

// --- R4-B: Atomic JSON Backup Restore ---
export interface BackupRestorePreviewDto {
  valid: true;
  version: string;
  exportedAt: string;
  scope: 'all';
  counts: {
    accounts: number;
    envelopes: number;
    merchantRules: number;
    recurringRules: number;
    quickTemplates: number;
    sinkingFunds: number;
    entries: number;
    aaReceivables?: number;
    entryTags?: number;
  };
  dateRange: {
    earliest: string | null;
    latest: string | null;
  };
  totalLiquidAssetsCents: number;
  totalCreditDebtCents: number;
  currentCounts: {
    accounts: number;
    entries: number;
    sinkingFunds: number;
  };
}

export interface BackupRestoreCommitResultDto {
  restored: true;
  counts: BackupRestorePreviewDto['counts'];
}

// --- R5: Orphan Receipt Cleanup ---
export interface OrphanReceiptCleanupResultDto {
  scannedCount: number;
  referencedCount: number;
  orphanCount: number;
  deletedCount: number;
  skippedRecentCount: number;
  deletedKeys: string[];
  dryRun: boolean;
}

// --- v2.0: Native Mobile Device Auth & Real Web Push ---
export type DevicePlatform = 'ios' | 'android' | 'web';

export interface DeviceTokenDto {
  id: string;
  name: string;
  platform: DevicePlatform;
  tokenPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PairDeviceResponseDto {
  device: DeviceTokenDto;
  /** 僅於配對建立當下回傳一次的完整裝置權杖，伺服器只保存 SHA-256 雜湊 */
  token: string;
  /** 可直接複製貼到原生 App 配對頁的編碼字串 */
  pairingCode: string;
  apiBaseUrl: string;
}

export interface PushStatusDto {
  configured: boolean;
  publicKey: string | null;
  subscriptionCount: number;
}

export interface PushTestResultDto {
  sent: number;
  failed: number;
  removed: number;
  message: string;
}

// --- R3: Local Continual Learning & De-Identified Optional Sync ---
export type LearningFeedbackSource =
  | 'quick_entry'
  | 'edit_entry'
  | 'review_queue'
  | 'pdf_import'
  | 'gmail_import'
  | 'csv_import'
  | 'ocr_draft';

export interface MerchantLearningRuleDto {
  id: string;
  normalizedPattern: string;
  displayPattern: string;
  canonicalMerchantName: string | null;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  preferredAccountId: string | null;
  preferredTxKind: 'expense' | 'income' | 'refund' | 'transfer' | null;
  counterAccountId: string | null;
  confidenceScore: number;
  confirmCount: number;
  correctionCount: number;
  isActive: boolean;
  lastSource: LearningFeedbackSource;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string;
}

export interface BankTemplateHintDto {
  id: string;
  bankHint: string;
  accountId: string;
  preferredFpsTargetAccountId: string | null;
  hitCount: number;
  updatedAt: string;
}

export interface LocalLearningMemoryDto {
  version: 1;
  merchantRules: MerchantLearningRuleDto[];
  bankHints: BankTemplateHintDto[];
  totalFeedbackEvents: number;
  updatedAt: string;
}

export interface LearningFeedbackInput {
  rawMerchantName: string;
  correctedMerchantName?: string | null;
  txKind: 'expense' | 'income' | 'refund' | 'transfer';
  accountId?: string | null;
  counterAccountId?: string | null;
  expenseAccountId?: string | null;
  bankHint?: string | null;
  wasCorrected: boolean;
  source: LearningFeedbackSource;
}

export interface DeidentifiedLearningRuleDto {
  normalizedPattern: string;
  canonicalMerchantName: string | null;
  expenseCategoryName: string | null;
  preferredAccountSubType: AccountSubType | null;
  preferredTxKind: 'expense' | 'income' | 'refund' | 'transfer' | null;
  counterAccountSubType: AccountSubType | null;
  confidenceScore: number;
  confirmCount: number;
  correctionCount: number;
  lastSource: LearningFeedbackSource;
  monthBucket: string; // 'YYYY-MM'
}

export interface DeidentifiedBankHintDto {
  bankHint: string;
  accountSubType: AccountSubType | null;
  preferredFpsTargetSubType: AccountSubType | null;
  hitCount: number;
  monthBucket: string; // 'YYYY-MM'
}

export interface DeidentifiedLearningBatchDto {
  schemaVersion: 1;
  exportedMonth: string; // 'YYYY-MM'
  rules: DeidentifiedLearningRuleDto[];
  bankHints: DeidentifiedBankHintDto[];
  filteredRuleCount: number;
}

export interface LearningSyncResult {
  status: 'offline' | 'disabled' | 'error' | 'synced';
  uploadedCount: number;
  lastSyncedAt?: string | null;
  message?: string;
}

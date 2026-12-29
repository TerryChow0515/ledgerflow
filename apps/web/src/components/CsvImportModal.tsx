import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  formatHkDateTime,
  type AccountDto,
  type CsvColumnMappingDto,
  type CsvImportPreviewResponseDto,
  type CsvImportPreviewRowDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd, privacyInputClass, usePrivacyMode } from '../lib/privacy';
import {
  inspectCsvColumns,
  saveCsvLayoutFingerprint,
} from '../lib/csv-column-fingerprint';
import { findFpsPassThroughMatches } from '../lib/fps-passthrough';
import { loadVault } from '../lib/local-engine/vault-store';
import {
  detectBankHint,
  findExactAccountForHint,
  getRecommendedAccountSpecForHint,
  resolveRevenueAccountForIncome,
} from '../lib/pdf-statement';
import { ModalSheet } from './ModalSheet';
import { StatementReconcileBar } from './StatementReconcileBar';

interface CsvImportModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  onAccountCreated?: () => void;
  assetAccounts: AccountDto[];
  liabilityAccounts: AccountDto[];
  expenseAccounts: AccountDto[];
  initialFile?: File | null;
  onInitialFileConsumed?: () => void;
}

interface EditableImportRow extends CsvImportPreviewRowDto {
  selected: boolean;
  matchedFpsUpgradeEntryId?: string | null;
  coveredByRealMerchant?: string | null;
}

export function CsvImportModal({
  open,
  onClose,
  onSuccess,
  onAccountCreated,
  assetAccounts,
  liabilityAccounts,
  expenseAccounts,
  initialFile = null,
  onInitialFileConsumed,
}: CsvImportModalProps) {
  const [createdAccounts, setCreatedAccounts] = useState<AccountDto[]>([]);
  const [hideAmounts] = usePrivacyMode();
  const paymentAccounts = useMemo(() => {
    const map = new Map<string, AccountDto>();
    for (const a of [...assetAccounts, ...liabilityAccounts]) map.set(a.id, a);
    for (const a of createdAccounts) map.set(a.id, a);
    return Array.from(map.values());
  }, [assetAccounts, liabilityAccounts, createdAccounts]);
  const visibleCategories = useMemo(
    () => expenseAccounts.filter((a) => a.name !== '待分類'),
    [expenseAccounts],
  );

  const [accountId, setAccountId] = useState('');
  const [revenueAccounts, setRevenueAccounts] = useState<AccountDto[]>([]);
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<CsvImportPreviewResponseDto | null>(null);
  const [rows, setRows] = useState<EditableImportRow[]>([]);
  const [missingFileHint, setMissingFileHint] = useState<string | null>(null);
  const [creatingHint, setCreatingHint] = useState<string | null>(null);
  const [missingPickByHint, setMissingPickByHint] = useState<Record<string, string>>({});
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [preserveCurrentBalance, setPreserveCurrentBalance] = useState(false);
  const [preserveManuallyToggled, setPreserveManuallyToggled] = useState(false);
  const [anchoredAccountIds, setAnchoredAccountIds] = useState<Set<string>>(() => new Set());
  const [autoPairFpsUpgrades, setAutoPairFpsUpgrades] = useState(true);
  const [columnMappingOverride, setColumnMappingOverride] = useState<CsvColumnMappingDto | null>(null);
  const [rememberFingerprint, setRememberFingerprint] = useState(true);
  const [showColumnMapper, setShowColumnMapper] = useState(false);
  const [blurCsvRaw, setBlurCsvRaw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const csvInspection = useMemo(() => inspectCsvColumns(csvText), [csvText]);
  const activeMapping = columnMappingOverride ?? csvInspection.autoMapping;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCreatedAccounts([]);
    setMissingFileHint(null);
    setCreatingHint(null);
    setMissingPickByHint({});
    setPreview(null);
    setRows([]);
    setCsvText('');
    setFileName(null);
    setPreserveCurrentBalance(false);
    setPreserveManuallyToggled(false);
    let active = true;
    void loadVault().then((v) => {
      if (!active) return;
      setAnchoredAccountIds(new Set(Object.keys(v.balanceAnchors ?? {})));
    });
    setAutoPairFpsUpgrades(true);
    setColumnMappingOverride(null);
    setRememberFingerprint(true);
    setShowColumnMapper(false);
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open || preserveManuallyToggled || !accountId) return;
    const acc = paymentAccounts.find((a) => a.id === accountId);
    setPreserveCurrentBalance(
      Boolean(acc && (acc.balanceCents !== 0 || anchoredAccountIds.has(acc.id))),
    );
  }, [open, accountId, paymentAccounts, anchoredAccountIds, preserveManuallyToggled]);

  useEffect(() => {
    if (!open || !initialFile) return;
    const f = initialFile;
    onInitialFileConsumed?.();
    void f
      .text()
      .then((text) => {
        setCsvText(text);
        setFileName(f.name);
      })
      .catch(() => setError('讀取分享的 CSV 檔案失敗'));
  }, [open, initialFile]);

  useEffect(() => {
    if (!open) return;
    const bank = assetAccounts.find(
      (a) =>
        a.kind === 'asset' &&
        (a.subType === 'bank' || /銀行|bank|儲蓄|往來|戶口/i.test(a.name)),
    );
    const preferred = bank?.id ?? assetAccounts[0]?.id ?? paymentAccounts[0]?.id ?? '';
    if ((!accountId || !paymentAccounts.some((a) => a.id === accountId)) && preferred) {
      setAccountId(preferred);
    }
  }, [open, accountId, assetAccounts, paymentAccounts]);

  const selectedRows = rows.filter((r) => r.selected);
  const missingRowHints = useMemo(() => {
    const hints = new Set<string>();
    for (const r of selectedRows) {
      if (r.unmatchedAccountHint && !r.counterAccountId) {
        hints.add(r.unmatchedAccountHint);
      }
    }
    return Array.from(hints);
  }, [selectedRows]);

  if (!open) return null;

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setCsvText(text);
      setFileName(file.name);
    } catch {
      setError('讀取 CSV 檔案失敗，請確認檔案編碼為 UTF-8');
    }
  }

  async function handlePreview(explicitMapping?: CsvColumnMappingDto) {
    if (!accountId) {
      setError('請先選擇要匯入的目標帳戶');
      return;
    }
    if (!csvText.trim()) {
      setError('請先上傳 CSV 檔案或貼上 CSV 內容');
      return;
    }
    setError(null);
    setLoadingPreview(true);
    try {
      const mappingToUse = explicitMapping ?? columnMappingOverride ?? undefined;
      if (explicitMapping && rememberFingerprint && csvInspection.headers.length > 0) {
        saveCsvLayoutFingerprint(csvInspection.headers, explicitMapping);
      }
      const [res, vault] = await Promise.all([
        api.previewCsvImport({ accountId, csvText, columnMapping: mappingToUse }),
        loadVault(),
      ]);
      setRevenueAccounts(vault.accounts.filter((a) => a.kind === 'revenue' && a.isActive));
      const fpsMatches = findFpsPassThroughMatches(
        vault.entries,
        res.rows.map((r) => ({
          id: String(r.rowIndex),
          occurredAt: r.occurredAt,
          merchantName: r.merchantName,
          amountCents: r.amountCents,
          txKind: r.txKind,
          expenseAccountId: r.expenseAccountId,
        })),
      );
      const detectedHint = detectBankHint(`${fileName ?? ''}\n${csvText.slice(0, 300)}`);
      if (
        detectedHint &&
        /alipay|wechat|payme|octopus/i.test(detectedHint) &&
        !findExactAccountForHint(detectedHint, paymentAccounts, vault.learningMemory)
      ) {
        setMissingFileHint(detectedHint);
      } else {
        setMissingFileHint(null);
      }
      setPreview(res);
      setRows(
        res.rows.map((r) => {
          const key = String(r.rowIndex);
          const upgradeTarget = fpsMatches.upgradeTargetsByIncomingId.get(key);
          const coveredReal = fpsMatches.alreadyCoveredByRealEntryId.get(key);
            return {
            ...r,
            matchedFpsUpgradeEntryId: upgradeTarget?.id ?? null,
            coveredByRealMerchant: coveredReal?.merchantName ?? null,
            selected: !r.isDuplicate && !r.isPaymentNotice && !coveredReal,
          };
        }),
      );
      if (res.rows.length === 0) {
        setError('找不到可辨識的交易列，請檢查 CSV 是否包含日期、商戶與金額欄');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析 CSV 失敗');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleQuickCreateMissingAccount(hint: string, scope: 'file' | 'rows') {
    setError(null);
    setCreatingHint(hint);
    try {
      const spec = getRecommendedAccountSpecForHint(hint);
      const { account } = await api.createAccount({
        name: spec.name,
        kind: spec.kind,
        subType: spec.subType,
        icon: spec.icon,
        currency: 'HKD',
        initialBalanceCents: 0,
        institutionKey: spec.institutionKey ?? null,
      });
      setCreatedAccounts((prev) => [...prev, account]);
      onAccountCreated?.();
      if (scope === 'file') {
        setMissingFileHint(null);
        setAccountId(account.id);
      } else {
        setRows((prev) =>
          prev.map((r) =>
            r.unmatchedAccountHint === hint
              ? {
                  ...r,
                  counterAccountId: account.id,
                  counterAccountName: account.name,
                  unmatchedAccountHint: null,
                }
              : r,
          ),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `建立「${hint}」帳戶失敗`);
    } finally {
      setCreatingHint(null);
    }
  }

  function handleBindExistingMissingAccount(hint: string, targetId: string, scope: 'file' | 'rows') {
    if (!targetId) return;
    const acc = paymentAccounts.find((a) => a.id === targetId);
    setError(null);
    if (scope === 'file') {
      setMissingFileHint(null);
      setAccountId(targetId);
    } else {
      setRows((prev) =>
        prev.map((r) =>
          r.unmatchedAccountHint === hint
            ? {
                ...r,
                counterAccountId: targetId,
                counterAccountName: acc?.name ?? null,
                unmatchedAccountHint: null,
              }
            : r,
        ),
      );
    }
  }

  async function handleCommit() {
    if (selectedRows.length === 0) {
      setError('請至少勾選 1 筆交易進行匯入');
      return;
    }
    const missingRow = selectedRows.find((r) => r.unmatchedAccountHint && !r.counterAccountId);
    if (missingRow) {
      setError(
        `尚未為「${missingRow.unmatchedAccountHint}」建立或指定帳戶，請先在上方提示卡處理，避免跌入錯誤帳戶`,
      );
      return;
    }
    const invalidTransfer = selectedRows.find(
      (r) => r.txKind === 'transfer' && (!r.counterAccountId || r.counterAccountId === accountId),
    );
    if (invalidTransfer) {
      setError(`轉帳項目「${invalidTransfer.merchantName}」必須先指定不同的目標帳戶`);
      return;
    }
    setError(null);
    setCommitting(true);
    try {
      const upgradeCandidates =
        autoPairFpsUpgrades
          ? selectedRows.filter((r) => Boolean(r.matchedFpsUpgradeEntryId) && r.txKind === 'expense')
          : [];
      const upgradeSet = new Set(upgradeCandidates.map((r) => r.rowIndex));
      const insertRows = selectedRows.filter((r) => !upgradeSet.has(r.rowIndex));

      if (upgradeCandidates.length > 0) {
        await api.applyFpsPassThroughUpgrades(
          upgradeCandidates.map((r) => ({
            targetEntryId: r.matchedFpsUpgradeEntryId!,
            merchantName: r.merchantName,
            expenseAccountId: r.expenseAccountId,
            noteSuffix: 'CSV 穿透配對',
          })),
        );
      }

      if (insertRows.length > 0) {
        await api.commitCsvImport(
          {
            accountId,
            rows: insertRows.map((r) => ({
              occurredAt: r.occurredAt,
              merchantName: r.merchantName,
              txKind: r.txKind,
              amountCents: r.amountCents,
              expenseAccountId:
                r.txKind === 'expense' || r.txKind === 'refund'
                  ? (r.expenseAccountId ?? null)
                  : null,
              counterAccountId:
                r.txKind === 'transfer' ? (r.counterAccountId ?? null) : null,
              revenueAccountId: r.txKind === 'income' ? (r.revenueAccountId ?? null) : null,
              transferDirection: r.txKind === 'transfer' ? r.transferDirection : undefined,
              excludeFromBudget: false,
              note: r.note,
            })),
          },
          { preserveCurrentBalance },
        );
      }
      for (const r of selectedRows) {
        try {
          await api.recordLearningFeedback({
            rawMerchantName: r.merchantName,
            txKind: r.txKind,
            accountId,
            expenseAccountId: r.txKind === 'income' ? null : (r.expenseAccountId ?? null),
            wasCorrected: false,
            source: 'csv_import',
          });
        } catch {
          // ignore non-fatal learning error
        }
      }
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '寫入匯入交易失敗');
    } finally {
      setCommitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="銀行 / 錢包 CSV 批次匯入"
      panelClassName="flex max-h-[94dvh] flex-col overflow-hidden"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-5 pb-3 pt-2.5 dark:border-white/[0.08] sm:pt-4">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
          <div>
            <h2 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
              銀行 / 錢包 CSV 批次匯入
            </h2>
            <p className="text-[11px] text-[#8E8E93]">自動套用商戶分類規則並偵測重複紀錄</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] transition active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto px-4 py-4 safe-bottom">
          {/* 步驟 1：選擇目標帳戶與 CSV 檔案 */}
          {!preview ? (
            <>
              <div className="ios-card space-y-3 p-4">
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                    匯入至哪個帳戶？
                  </label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="w-full rounded-xl bg-[#F2F2F7] px-3 py-2.5 text-[14px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                  >
                    {paymentAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.icon ? `${acc.icon} ` : ''}
                        {acc.name} {acc.kind === 'liability' ? '(信用卡)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                    上傳 CSV 帳單檔案
                  </label>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-[#007AFF]/40 bg-[#007AFF]/6 py-5 text-[13px] font-semibold text-[#007AFF] transition active:opacity-75 dark:border-[#0A84FF]/40 dark:bg-[#0A84FF]/12 dark:text-[#0A84FF]"
                  >
                    <Upload className="h-4 w-4" />
                    {fileName ? `已選取：${fileName}` : '選擇 .csv 檔案（銀行／PayMe／AlipayHK）'}
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".csv,text/csv,text/plain"
                    className="hidden"
                    onChange={(e) => void handleFileChange(e)}
                  />
                </div>

                <div>
                  <label className="mb-1 flex items-center justify-between text-[12px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                    <span>或直接貼上 CSV 文字</span>
                    {hideAmounts && (
                      <button
                        type="button"
                        onClick={() => setBlurCsvRaw((v) => !v)}
                        className="rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
                      >
                        {blurCsvRaw ? '顯示原文' : '模糊原文'}
                      </button>
                    )}
                  </label>
                  <textarea
                    rows={5}
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                    placeholder={`日期,商戶,金額,備註\n2026-12-05,譚仔三哥,64.00,午餐\n2026-12-06,MTR 港鐵,14.50,上班`}
                    className={`w-full rounded-xl bg-[#F2F2F7] p-3 font-mono text-[11px] text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white ${privacyInputClass(hideAmounts && blurCsvRaw)}`}
                  />
                </div>
              </div>

              {error && (
                <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
                  {error}
                </div>
              )}

              {csvInspection.headers.length > 0 && (
                <div className="rounded-2xl border border-black/[0.08] bg-[#F2F2F7]/75 px-3 py-2 text-[11px] dark:border-white/[0.1] dark:bg-[#2C2C2E]">
                  <button
                    type="button"
                    onClick={() => setShowColumnMapper((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 font-semibold text-[#1D1D1F] dark:text-white"
                  >
                    <span className="flex items-center gap-1.5">
                      <span>欄位對應與版式指紋</span>
                      {csvInspection.matchedSavedFingerprint && (
                        <span className="rounded-full bg-[#34C759]/16 px-1.5 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]">
                          ✓ 已自動套用已記憶版式
                        </span>
                      )}
                    </span>
                    <span className="text-[10px] text-[#007AFF] dark:text-[#64D2FF]">
                      {showColumnMapper ? '收起' : '自訂'}
                    </span>
                  </button>
                  {showColumnMapper && (
                    <div className="mt-2.5 space-y-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
                      <div className="grid grid-cols-2 gap-2">
                        {([
                          ['dateCol', '日期欄', false],
                          ['descCol', '商戶／描述欄', true],
                          ['amountCol', '單一金額欄', true],
                          ['balanceCol', '已排除結餘欄', true],
                          ['debitCol', '支出欄 (Debit)', true],
                          ['creditCol', '收入欄 (Credit)', true],
                        ] as const).map(([key, label, allowNone]) => (
                          <label key={key} className="block">
                            <span className="mb-0.5 block text-[10px] text-[#6E6E73] dark:text-[#AEAEB2]">
                              {label}
                            </span>
                            <select
                              value={activeMapping[key] ?? ''}
                              onChange={(e) => {
                                const val = e.target.value === '' ? null : Number(e.target.value);
                                setColumnMappingOverride({
                                  ...activeMapping,
                                  [key]: key === 'dateCol' ? (val ?? 0) : val,
                                });
                              }}
                              className="w-full rounded-lg bg-white px-2 py-1 text-[11px] text-[#1D1D1F] dark:bg-[#1C1C1E] dark:text-white"
                            >
                              {allowNone && <option value="">（無／不使用）</option>}
                              {csvInspection.headers.map((h, idx) => (
                                <option key={`${key}_${idx}`} value={idx}>
                                  {idx + 1}. {h || `欄 ${idx + 1}`}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                      <label className="flex items-center gap-1.5 text-[10.5px] text-[#6E6E73] dark:text-[#AEAEB2]">
                        <input
                          type="checkbox"
                          checked={rememberFingerprint}
                          onChange={(e) => setRememberFingerprint(e.target.checked)}
                        />
                        記住此銀行 CSV 版式指紋（僅存表頭，不含交易資料）
                      </label>
                      <button
                        type="button"
                        onClick={() => void handlePreview(activeMapping)}
                        className="w-full rounded-lg bg-[#007AFF]/14 py-1.5 text-[11px] font-bold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]"
                      >
                        套用欄位並重新預覽
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={loadingPreview || !csvText.trim()}
                onClick={() => void handlePreview()}
                className="w-full rounded-[14px] bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 disabled:opacity-45 dark:bg-[#0A84FF]"
              >
                {loadingPreview ? '解析與自動分類中...' : '預覽並自動配對分類'}
              </button>
            </>
          ) : (
            /* 步驟 2：預覽勾選與分類微調 */
            <>
              <StatementReconcileBar
                isCreditCard={paymentAccounts.find((a) => a.id === accountId)?.kind === 'liability'}
                rows={rows.map((r) => ({
                  id: String(r.rowIndex),
                  selected: r.selected,
                  txKind: r.txKind,
                  amountCents: r.amountCents,
                  transferDirection: r.transferDirection,
                  merchantName: r.merchantName,
                }))}
              />

              <div className="ios-card space-y-2 p-3.5 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#1D1D1F] dark:text-white">
                    {preview.detectedFormat}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPreview(null);
                      setRows([]);
                      setError(null);
                    }}
                    className="font-semibold text-[#007AFF] dark:text-[#0A84FF]"
                  >
                    重新選檔
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8E8E93]">
                  <span className="inline-flex items-center gap-1 text-[#34C759] dark:text-[#30D158]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    解析 {preview.totalParsed} 筆
                  </span>
                  <span>· 已勾選 {selectedRows.length} 筆</span>
                  {preview.duplicateCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-[#FF9500] dark:text-[#FF9F0A]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {preview.duplicateCount} 筆疑似重複（已自動取消勾選）
                    </span>
                  )}
                </div>
                {selectedRows.some((r) => r.matchedFpsUpgradeEntryId) && (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-[#007AFF]/10 px-3 py-2 text-[11px] dark:bg-[#0A84FF]/16">
                    <span className="font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                      🔗 自動將 {selectedRows.filter((r) => r.matchedFpsUpgradeEntryId).length} 筆銀行「FPS」升級為真實商戶（免重複扣數）
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoPairFpsUpgrades}
                      onClick={() => setAutoPairFpsUpgrades((v) => !v)}
                      className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors ${
                        autoPairFpsUpgrades
                          ? 'bg-[#007AFF] dark:bg-[#0A84FF]'
                          : 'bg-[#767680]/30 dark:bg-[#39393D]'
                      }`}
                    >
                      <span
                        className={`inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow-xs transition-transform ${
                          autoPairFpsUpgrades ? 'translate-x-[18px]' : 'translate-x-[2px]'
                        }`}
                      />
                    </button>
                  </div>
                )}
              </div>

              {(missingFileHint || missingRowHints.length > 0) && (
                <div className="space-y-2 rounded-2xl border border-[#FF9500]/40 bg-[#FF9500]/12 p-3 text-[11px] dark:border-[#FF9F0A]/35 dark:bg-[#FF9F0A]/16">
                  <p className="font-bold text-[#C93400] dark:text-[#FF9F0A]">
                    ⚠️ 帳本未找到對應帳戶（已停止自動歸帳，避免誤入 PayMe 等錯誤帳戶）
                  </p>
                  {missingFileHint && (
                    <div className="space-y-1.5 rounded-xl bg-white/85 p-2.5 dark:bg-[#1C1C1E]">
                      <p className="font-semibold text-[#1D1D1F] dark:text-white">
                        此 CSV 似為「{missingFileHint}」帳單：
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={creatingHint === missingFileHint}
                          onClick={() => void handleQuickCreateMissingAccount(missingFileHint, 'file')}
                          className="rounded-lg bg-[#007AFF] px-2.5 py-1 font-bold text-white disabled:opacity-50"
                        >
                          ＋ 一鍵建立「{getRecommendedAccountSpecForHint(missingFileHint).name}」
                        </button>
                        <select
                          value={missingPickByHint[`file:${missingFileHint}`] ?? ''}
                          onChange={(e) =>
                            setMissingPickByHint((prev) => ({
                              ...prev,
                              [`file:${missingFileHint}`]: e.target.value,
                            }))
                          }
                          className="rounded-lg bg-[#F2F2F7] px-2 py-1 font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                        >
                          <option value="">改揀現有帳戶...</option>
                          {paymentAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.icon} {acc.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            handleBindExistingMissingAccount(
                              missingFileHint,
                              missingPickByHint[`file:${missingFileHint}`] ?? '',
                              'file',
                            )
                          }
                          className="rounded-lg bg-[#767680]/16 px-2 py-1 font-semibold text-[#1D1D1F] dark:text-white"
                        >
                          套用
                        </button>
                      </div>
                    </div>
                  )}
                  {missingRowHints.map((hint) => (
                    <div
                      key={hint}
                      className="space-y-1.5 rounded-xl bg-white/85 p-2.5 dark:bg-[#1C1C1E]"
                    >
                      <p className="font-semibold text-[#1D1D1F] dark:text-white">
                        交易涉及「{hint}」轉帳／增值，請建立新帳戶或揀選現有帳戶：
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={creatingHint === hint}
                          onClick={() => void handleQuickCreateMissingAccount(hint, 'rows')}
                          className="rounded-lg bg-[#007AFF] px-2.5 py-1 font-bold text-white disabled:opacity-50"
                        >
                          ＋ 一鍵建立「{getRecommendedAccountSpecForHint(hint).name}」並套用
                        </button>
                        <select
                          value={missingPickByHint[`row:${hint}`] ?? ''}
                          onChange={(e) =>
                            setMissingPickByHint((prev) => ({
                              ...prev,
                              [`row:${hint}`]: e.target.value,
                            }))
                          }
                          className="rounded-lg bg-[#F2F2F7] px-2 py-1 font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                        >
                          <option value="">改揀現有帳戶...</option>
                          {paymentAccounts
                            .filter((a) => a.id !== accountId)
                            .map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.icon} {acc.name}
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            handleBindExistingMissingAccount(
                              hint,
                              missingPickByHint[`row:${hint}`] ?? '',
                              'rows',
                            )
                          }
                          className="rounded-lg bg-[#767680]/16 px-2 py-1 font-semibold text-[#1D1D1F] dark:text-white"
                        >
                          指定現有帳戶套用
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="ios-card max-h-[45dvh] divide-y divide-black/[0.06] overflow-y-auto dark:divide-white/[0.08]">
                {rows.map((row, idx) => (
                  <div
                    key={`${row.rowIndex}-${idx}`}
                    className={`flex items-start gap-2.5 px-3.5 py-2.5 ${
                      row.selected ? '' : 'opacity-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, selected: e.target.checked } : r,
                          ),
                        )
                      }
                      className="mt-1 h-4 w-4 rounded accent-[#007AFF]"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                          {row.merchantName}
                        </span>
                        <span
                          className={`shrink-0 text-[13px] font-semibold tabular-nums ${
                            row.txKind === 'transfer'
                              ? 'text-[#007AFF] dark:text-[#64D2FF]'
                              : row.txKind === 'income' || row.txKind === 'refund'
                                ? 'text-[#34C759] dark:text-[#30D158]'
                                : 'text-[#1D1D1F] dark:text-white'
                          }`}
                        >
                          {row.txKind === 'transfer'
                            ? row.transferDirection === 'in'
                              ? '⇄ +'
                              : '⇄ -'
                            : row.txKind === 'expense'
                              ? '-'
                              : '+'}
                          {displayHkd(row.amountCents, hideAmounts)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[11px] text-[#8E8E93]">
                          {formatHkDateTime(row.occurredAt)}
                          {row.isDuplicate && (
                            <span className="ml-1.5 rounded bg-[#FF9500]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF9500]">
                              疑似重複
                            </span>
                          )}
                          {row.semanticTag === 'paired_self_transfer' && (
                            <span className="ml-1.5 rounded bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                              🔄 同額互轉淨額化
                            </span>
                          )}
                          {row.semanticTag === 'topup' && (
                            <span className="ml-1.5 rounded bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                              🚇 錢包增值
                            </span>
                          )}
                          {row.semanticTag === 'atm' && (
                            <span className="ml-1.5 rounded bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                              💵 ATM 提款
                            </span>
                          )}
                          {row.semanticTag === 'card_payment' && (
                            <span className="ml-1.5 rounded bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:text-[#A5A4FF]">
                              💳 繳付卡數
                            </span>
                          )}
                          {row.semanticTag === 'refund' && (
                            <span className="ml-1.5 rounded bg-[#34C759]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                              ↩️ 退款沖銷
                            </span>
                          )}
                          {row.semanticTag === 'fps' && (
                            <span className="ml-1.5 rounded bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                              ⚡ FPS／錢包
                            </span>
                          )}
                          {row.coveredByRealMerchant && (
                            <span className="ml-1.5 rounded bg-[#007AFF]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                              🔗 已配對：{row.coveredByRealMerchant}
                            </span>
                          )}
                          {row.matchedFpsUpgradeEntryId && autoPairFpsUpgrades && (
                            <span className="ml-1.5 rounded bg-[#34C759]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                              🔗 升級原 FPS
                            </span>
                          )}
                        </span>

                        <div className="flex flex-wrap items-center gap-1">
                          <select
                            value={row.txKind}
                            onChange={(e) => {
                              const nextKind = e.target.value as EditableImportRow['txKind'];
                              const fallbackPeer =
                                paymentAccounts.find((a) => a.id !== accountId)?.id ?? null;
                              setRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        txKind: nextKind,
                                        counterAccountId:
                                          nextKind === 'transfer'
                                            ? (r.counterAccountId ?? fallbackPeer)
                                            : null,
                                      }
                                    : r,
                                ),
                              );
                            }}
                            className="rounded-lg bg-[#F2F2F7] px-1.5 py-0.5 text-[11px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                          >
                            <option value="expense">支出</option>
                            <option value="transfer">內部轉帳</option>
                            <option value="refund">退款沖銷</option>
                            <option value="income">收入</option>
                          </select>

                          {row.txKind === 'transfer' ? (
                            <select
                              value={row.counterAccountId ?? ''}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          counterAccountId: e.target.value || null,
                                          unmatchedAccountHint: e.target.value
                                            ? null
                                            : r.unmatchedAccountHint,
                                        }
                                      : r,
                                  ),
                                )
                              }
                              className="rounded-lg bg-[#007AFF]/12 px-2 py-0.5 text-[11px] font-semibold text-[#007AFF] outline-none dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]"
                            >
                              {!row.counterAccountId && (
                                <option value="">⚠️ 請選擇目標帳戶...</option>
                              )}
                              {paymentAccounts
                                .filter((a) => a.id !== accountId)
                                .map((acc) => (
                                  <option key={acc.id} value={acc.id}>
                                    {row.transferDirection === 'in' ? '← ' : '→ '}
                                    {acc.icon ? `${acc.icon} ` : ''}
                                    {acc.name}
                                  </option>
                                ))}
                            </select>
                          ) : row.txKind === 'income' ? (
                            <select
                              value={
                                row.revenueAccountId ??
                                resolveRevenueAccountForIncome(row.merchantName, revenueAccounts)?.id ??
                                revenueAccounts[0]?.id ??
                                ''
                              }
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, revenueAccountId: e.target.value || null }
                                      : r,
                                  ),
                                )
                              }
                              className="rounded-lg bg-[#34C759]/14 px-2 py-0.5 text-[11px] font-semibold text-[#248A3D] outline-none dark:bg-[#30D158]/20 dark:text-[#30D158]"
                            >
                              {revenueAccounts.length > 0 ? (
                                revenueAccounts.map((rev) => (
                                  <option key={rev.id} value={rev.id}>
                                    {rev.icon ? `${rev.icon} ` : ''}
                                    {rev.name}
                                  </option>
                                ))
                              ) : (
                                <option value="">💰 薪金／一般收入</option>
                              )}
                            </select>
                          ) : (
                            <select
                              value={row.expenseAccountId ?? ''}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, expenseAccountId: e.target.value || null }
                                      : r,
                                  ),
                                )
                              }
                              className="rounded-lg bg-[#F2F2F7] px-2 py-0.5 text-[11px] font-medium text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                            >
                              <option value="">待分類</option>
                              {visibleCategories.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.icon ? `${c.icon} ` : ''}
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {error && (
                <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#34C759]/30 bg-[#34C759]/8 px-3.5 py-2.5 dark:border-[#30D158]/28 dark:bg-[#30D158]/10">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                    <span>僅補齊歷史資料（保持現時戶口餘額不變）</span>
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-snug text-[#6E6E73] dark:text-[#AEAEB2]">
                    {preserveCurrentBalance
                      ? '只新增流水明細與分析圖表，自動保護並維持戶口現時結餘'
                      : '已關閉保護：每筆匯入交易將直接增減戶口現時結餘'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={preserveCurrentBalance}
                  aria-label="僅補齊歷史資料（保持現時戶口餘額不變）"
                  onClick={() => {
                    setPreserveManuallyToggled(true);
                    setPreserveCurrentBalance((v) => !v);
                  }}
                  className={`relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-full transition-colors ${
                    preserveCurrentBalance
                      ? 'bg-[#34C759] dark:bg-[#30D158]'
                      : 'bg-[#767680]/30 dark:bg-[#39393D]'
                  }`}
                >
                  <span
                    className={`inline-block h-[22px] w-[22px] transform rounded-full bg-white shadow-xs transition-transform ${
                      preserveCurrentBalance ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </div>

              <button
                type="button"
                disabled={committing || selectedRows.length === 0}
                onClick={() => void handleCommit()}
                className="w-full rounded-[14px] bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 disabled:opacity-45 dark:bg-[#0A84FF]"
              >
                {committing ? '批次寫入帳本中...' : `確認匯入 ${selectedRows.length} 筆交易`}
              </button>
            </>
          )}
        </div>
    </ModalSheet>
  );
}

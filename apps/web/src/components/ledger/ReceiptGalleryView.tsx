import { useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Image as ImageIcon,
  Pencil,
  Search,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import {
  formatHkDateTime,
  getHkDateParts,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { api } from '../../lib/api';
import {
  loadVault,
  toEpochMs,
  type WarrantyRecord,
} from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';

interface ReceiptGalleryViewProps {
  hideAmounts: boolean;
  onEditEntry: (entry: JournalEntryDto) => void;
}

type GalleryFilter = 'all' | 'warranty' | 'month';

interface GalleryItem {
  entry: JournalEntryDto;
  warranty: WarrantyRecord | null;
  warrantyDaysLeft: number | null;
  categoryName: string;
  paymentAccountName: string;
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  const safe = /^[\s\t\r]*[=+\-@]|^[\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function ReceiptThumb({
  receiptKey,
  alt,
  className,
}: {
  receiptKey: string | null;
  alt: string;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(
    receiptKey ? api.getReceiptUrl(receiptKey) || null : null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!receiptKey) {
      setSrc(null);
      return;
    }
    const cached = api.getReceiptUrl(receiptKey);
    if (cached) {
      setSrc(cached);
      return;
    }
    void api
      .resolveReceiptImageSrc(receiptKey)
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [receiptKey]);

  if (!receiptKey || failed || !src) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1 bg-[#F2F2F7] text-[#8E8E93] dark:bg-[#1C1C1E] ${className ?? ''}`}
      >
        <ImageIcon className="h-6 w-6 opacity-60" />
        <span className="text-[10px] font-medium">
          {receiptKey ? '收據載入中' : '保養憑證'}
        </span>
      </div>
    );
  }

  return <img src={src} alt={alt} className={`object-cover ${className ?? ''}`} />;
}

export function ReceiptGalleryView({ hideAmounts, onEditEntry }: ReceiptGalleryViewProps) {
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<GalleryFilter>('all');
  const [query, setQuery] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lightboxItem, setLightboxItem] = useState<GalleryItem | null>(null);
  const [revealLightboxImg, setRevealLightboxImg] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void loadVault()
      .then((vault) => {
        if (!active) return;
        const warranties = vault.warranties ?? {};
        const hk = getHkDateParts();
        const todayMs = Date.UTC(hk.year, hk.month - 1, hk.day);

        const matched: GalleryItem[] = vault.entries
          .filter((e) => Boolean(e.receiptKey) || Boolean(warranties[e.id]))
          .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt))
          .map((entry) => {
            const w = warranties[entry.id] ?? null;
            let daysLeft: number | null = null;
            if (w?.expiresAt) {
              const parts = w.expiresAt.split('-').map(Number);
              if (parts.length === 3) {
                const expMs = Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!);
                daysLeft = Math.round((expMs - todayMs) / 86_400_000);
              }
            }
            const expLine = entry.lines.find((l) => l.accountKind === 'expense');
            const payLine = entry.lines.find(
              (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
            );
            return {
              entry,
              warranty: w,
              warrantyDaysLeft: daysLeft,
              categoryName: expLine?.accountName ?? '一般',
              paymentAccountName: payLine?.accountName ?? '帳戶',
            };
          });

        setItems(matched);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredItems = useMemo(() => {
    const hk = getHkDateParts();
    const curMonthPrefix = `${hk.year}-${String(hk.month).padStart(2, '0')}`;
    const q = query.trim().toLowerCase();

    return items.filter((item) => {
      if (filter === 'warranty') {
        if (!item.warranty || (item.warrantyDaysLeft !== null && item.warrantyDaysLeft < 0)) {
          return false;
        }
      } else if (filter === 'month') {
        const entryHk = getHkDateParts(new Date(item.entry.occurredAt));
        const ym = `${entryHk.year}-${String(entryHk.month).padStart(2, '0')}`;
        if (ym !== curMonthPrefix) return false;
      }

      if (q) {
        const hay = [
          item.entry.merchantName,
          item.categoryName,
          item.paymentAccountName,
          item.entry.note ?? '',
          ...(item.entry.tags ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, filter, query]);

  const exportTargets = useMemo(() => {
    if (selectMode && selectedIds.length > 0) {
      const set = new Set(selectedIds);
      return filteredItems.filter((i) => set.has(i.entry.id));
    }
    return filteredItems;
  }, [selectMode, selectedIds, filteredItems]);

  const exportTotalCents = useMemo(
    () => exportTargets.reduce((sum, i) => sum + i.entry.amountCents, 0),
    [exportTargets],
  );

  function handleExportReimbursementCsv() {
    if (exportTargets.length === 0) return;
    const hk = getHkDateParts();
    const header = [
      '序號',
      '交易日期時間',
      '商戶/項目',
      '分類',
      '付款帳戶',
      '金額(HKD)',
      '收據編號',
      '保養到期日',
      '標籤',
      '備註',
    ];
    const rows = exportTargets.map((item, idx) => [
      escapeCsvCell(idx + 1),
      escapeCsvCell(formatHkDateTime(item.entry.occurredAt)),
      escapeCsvCell(item.entry.merchantName),
      escapeCsvCell(item.categoryName),
      escapeCsvCell(item.paymentAccountName),
      escapeCsvCell((item.entry.amountCents / 100).toFixed(2)),
      escapeCsvCell(item.entry.receiptKey ?? '（僅保養紀錄）'),
      escapeCsvCell(item.warranty?.expiresAt ?? ''),
      escapeCsvCell((item.entry.tags ?? []).map((t) => `#${t}`).join(' ')),
      escapeCsvCell(item.entry.note ?? ''),
    ]);
    rows.push([
      escapeCsvCell('合計'),
      escapeCsvCell(`共 ${exportTargets.length} 筆`),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell((exportTotalCents / 100).toFixed(2)),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
    ]);

    const csv = `\uFEFF${header.map(escapeCsvCell).join(',')}\n${rows.map((r) => r.join(',')).join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledgerflow-reimbursement-${hk.dateKey}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleDownloadOriginalImage(item: GalleryItem) {
    if (!item.entry.receiptKey) return;
    try {
      const src = await api.resolveReceiptImageSrc(item.entry.receiptKey);
      const a = document.createElement('a');
      a.href = src;
      a.download = `${item.entry.merchantName.replace(/[\\/:*?"<>|]/g, '_')}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      // ignore
    }
  }

  return (
    <section className="space-y-3">
      {/* 頂部篩選與一鍵報銷匯出 */}
      <div className="ios-card space-y-2.5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              收據相簿與保養憑證夾
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              共 {filteredItems.length} 張單據 · 合計{' '}
              <strong className="font-semibold text-[#1D1D1F] dark:text-white">
                {displayHkd(exportTotalCents, hideAmounts)}
              </strong>
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {filteredItems.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode((v) => !v);
                    setSelectedIds([]);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                    selectMode
                      ? 'bg-[#1D1D1F] text-white dark:bg-white dark:text-black'
                      : 'bg-[#767680]/12 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white'
                  }`}
                >
                  <CheckSquare className="h-3 w-3" />
                  {selectMode ? '取消勾選' : '挑選報銷'}
                </button>
                <button
                  type="button"
                  onClick={handleExportReimbursementCsv}
                  className="inline-flex items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:scale-95 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
                >
                  <FileSpreadsheet className="h-3 w-3" />
                  匯出報銷單 ({exportTargets.length})
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋單據商戶、分類或 #標籤..."
              className="w-full rounded-xl bg-[#F2F2F7] py-1.5 pr-3 pl-8 text-[12px] text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div className="ios-segmented inline-flex shrink-0 text-[11px] font-semibold">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'warranty', label: '保養內' },
                { id: 'month', label: '本月' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-2.5 py-1 transition ${
                  filter === tab.id
                    ? 'ios-segmented-item-active'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="h-44 animate-pulse rounded-2xl bg-black/5 dark:bg-white/10" />
          <div className="h-44 animate-pulse rounded-2xl bg-black/5 dark:bg-white/10" />
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="ios-card p-8 text-center">
          <ImageIcon className="mx-auto h-8 w-8 text-[#8E8E93] opacity-60" />
          <p className="mt-2 text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
            暫時未有符合條件的收據或保養憑證
          </p>
          <p className="mt-1 text-[11px] text-[#8E8E93]">
            記帳時點擊「收據」或「讀單」附上相片，即可在此集中翻查與匯出報銷單。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {filteredItems.map((item) => {
            const isSelected = selectedIds.includes(item.entry.id);
            return (
              <button
                key={item.entry.id}
                type="button"
                onClick={() => {
                  if (selectMode) {
                    setSelectedIds((prev) =>
                      prev.includes(item.entry.id)
                        ? prev.filter((id) => id !== item.entry.id)
                        : [...prev, item.entry.id],
                    );
                    return;
                  }
                  setRevealLightboxImg(false);
                  setLightboxItem(item);
                }}
                className={`ios-card group relative flex flex-col overflow-hidden text-left transition active:scale-[0.98] ${
                  isSelected ? 'ring-2 ring-[#007AFF] dark:ring-[#0A84FF]' : ''
                }`}
              >
                <div className="relative h-28 w-full overflow-hidden">
                  <ReceiptThumb
                    receiptKey={item.entry.receiptKey}
                    alt={item.entry.merchantName}
                    className={`h-full w-full transition duration-200 ${
                      hideAmounts ? 'blur-md scale-105' : 'group-hover:scale-[1.03]'
                    }`}
                  />
                  {selectMode && (
                    <span className="absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-[#007AFF] shadow-xs dark:bg-[#1C1C1E]/90 dark:text-[#64D2FF]">
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4" />
                      ) : (
                        <Square className="h-4 w-4 text-[#8E8E93]" />
                      )}
                    </span>
                  )}
                  {item.warranty && item.warrantyDaysLeft !== null && (
                    <span
                      className={`absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold shadow-xs ${
                        item.warrantyDaysLeft < 0
                          ? 'bg-black/65 text-white'
                          : item.warrantyDaysLeft <= 30
                            ? 'bg-[#FF9500] text-white'
                            : 'bg-[#34C759] text-white'
                      }`}
                    >
                      <ShieldCheck className="h-3 w-3" />
                      {item.warrantyDaysLeft < 0
                        ? '保養已滿'
                        : `保養剩 ${item.warrantyDaysLeft} 天`}
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between p-2.5">
                  <div>
                    <p className="truncate text-[12.5px] font-bold text-[#1D1D1F] dark:text-white">
                      {item.entry.merchantName}
                    </p>
                    <p className="mt-0.5 truncate text-[10.5px] text-[#8E8E93]">
                      {formatHkDateTime(item.entry.occurredAt).slice(0, 10)} · {item.categoryName}
                    </p>
                  </div>
                  <p className="mt-1.5 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(item.entry.amountCents, hideAmounts)}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* 單據放大檢視 Lightbox */}
      <ModalSheet
        open={Boolean(lightboxItem)}
        onClose={() => setLightboxItem(null)}
        ariaLabel="收據原圖與保養詳情"
        panelClassName="max-h-[90dvh] overflow-y-auto p-4 safe-bottom"
      >
        {lightboxItem && (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="truncate text-[16px] font-bold text-[#1D1D1F] dark:text-white">
                  {lightboxItem.entry.merchantName}
                </h3>
                <p className="text-[11px] text-[#8E8E93]">
                  {formatHkDateTime(lightboxItem.entry.occurredAt)} · {lightboxItem.categoryName} ·{' '}
                  {lightboxItem.paymentAccountName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxItem(null)}
                aria-label="關閉預覽"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {lightboxItem.entry.receiptKey && (
              <div className="relative overflow-hidden rounded-2xl bg-black/5 dark:bg-white/5">
                <ReceiptThumb
                  receiptKey={lightboxItem.entry.receiptKey}
                  alt={lightboxItem.entry.merchantName}
                  className={`max-h-[54dvh] w-full object-contain transition-[filter] duration-150 ${
                    hideAmounts && !revealLightboxImg ? 'blur-md scale-105' : ''
                  }`}
                />
                {hideAmounts && (
                  <button
                    type="button"
                    onClick={() => setRevealLightboxImg((v) => !v)}
                    className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-black/65 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-sm"
                  >
                    {revealLightboxImg ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {revealLightboxImg ? '重新模糊' : '暫時顯示原圖'}
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center justify-between rounded-2xl bg-[#F2F2F7] px-3.5 py-2.5 dark:bg-[#2C2C2E]">
              <span className="text-[12px] font-medium text-[#6E6E73] dark:text-[#AEAEB2]">
                入帳金額
              </span>
              <span className="text-[17px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(lightboxItem.entry.amountCents, hideAmounts)}
              </span>
            </div>

            {lightboxItem.warranty && (
              <div className="flex items-center justify-between rounded-2xl bg-[#34C759]/10 px-3.5 py-2 text-[12px] text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
                <span className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-4 w-4" />
                  保養期（{lightboxItem.warranty.months} 個月）
                </span>
                <span className="font-bold tabular-nums">
                  到期日：{lightboxItem.warranty.expiresAt}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {lightboxItem.entry.receiptKey ? (
                <button
                  type="button"
                  onClick={() => void handleDownloadOriginalImage(lightboxItem)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#767680]/14 py-2.5 text-[12.5px] font-semibold text-[#1D1D1F] transition active:scale-95 dark:bg-[#767680]/28 dark:text-white"
                >
                  <Download className="h-4 w-4" />
                  下載收據原圖
                </button>
              ) : (
                <div />
              )}
              <button
                type="button"
                onClick={() => {
                  const target = lightboxItem.entry;
                  setLightboxItem(null);
                  onEditEntry(target);
                }}
                className="lf-accent-bg inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-[12.5px] font-bold transition active:scale-95"
              >
                <Pencil className="h-4 w-4" />
                編輯此筆交易
              </button>
            </div>
          </div>
        )}
      </ModalSheet>
    </section>
  );
}

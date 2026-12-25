import { useEffect, useState } from 'react';
import { BookMarked, Check, Plus, RotateCcw, Shield, Trash2 } from 'lucide-react';
import { getHkDateKey, getHkDateParts } from '@ledgerflow/shared';
import {
  localEmptyTrash,
  localListActiveWarranties,
  localListTrashedEntries,
  localPermanentDeleteTrashedEntry,
  localRestoreTrashedEntry,
  localSetEntryWarranty,
} from '../../lib/local-engine/vault-core';
import {
  createLedger,
  deleteLedger,
  getActiveLedgerId,
  listLedgers,
  renameLedger,
  switchActiveLedger,
  type LedgerBookMeta,
  type TrashedEntryRecord,
  type WarrantyRecord,
} from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd } from '../../lib/privacy';

const BOOK_ICONS = ['📘', '✈️', '🏠', '💼', '🎉', '🐱', '🎓', '💳'];
const BOOK_COLORS = ['#007AFF', '#269A6B', '#6E56CF', '#D45B41', '#FF9500'];

export function SettingsLedgersPanel({
  showToast,
  setError,
  onLedgerSwitched,
}: {
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onLedgerSwitched: () => void;
}) {
  const [books, setBooks] = useState<LedgerBookMeta[]>(() => listLedgers());
  const [activeId, setActiveId] = useState<string>(() => getActiveLedgerId());
  const [newName, setNewName] = useState('');
  const [newIcon, setNewIcon] = useState('✈️');
  const [newColor, setNewColor] = useState('#269A6B');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editIcon, setEditIcon] = useState('📘');
  const [editColor, setEditColor] = useState('#007AFF');
  const [confirmDeleteBookId, setConfirmDeleteBookId] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!newName.trim()) {
      setError('請輸入新帳本名稱（例如：日本旅行、家庭帳本）');
      return;
    }
    try {
      const created = await createLedger(newName, newIcon, newColor);
      setBooks(listLedgers());
      setActiveId(created.id);
      setNewName('');
      triggerHaptic('success');
      showToast(`已建立並切換至「${created.icon} ${created.name}」`);
      onLedgerSwitched();
    } catch (err) {
      setError(err instanceof Error ? err.message : '建立帳本失敗');
    }
  }

  function handleSwitch(id: string) {
    if (id === activeId) return;
    const meta = switchActiveLedger(id);
    setActiveId(meta.id);
    triggerHaptic('light');
    showToast(`已切換至「${meta.icon} ${meta.name}」`);
    onLedgerSwitched();
  }

  function handleRenameSave(id: string) {
    setError(null);
    try {
      renameLedger(id, editName, editIcon, editColor);
      setBooks(listLedgers());
      setEditingId(null);
      showToast('已更新帳本名稱與外觀');
      onLedgerSwitched();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新帳本失敗');
    }
  }

  async function handleDeleteBook(book: LedgerBookMeta) {
    setError(null);
    try {
      await deleteLedger(book.id);
      setBooks(listLedgers());
      setActiveId(getActiveLedgerId());
      setConfirmDeleteBookId(null);
      showToast(`已刪除帳本「${book.name}」`);
      onLedgerSwitched();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除帳本失敗');
    }
  }

  return (
    <div className="space-y-4">
      <section className="ios-card space-y-2.5 p-4">
        <div className="flex items-center gap-2">
          <BookMarked className="h-4 w-4 lf-accent-text" />
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
            我的帳本（{books.length}）
          </h3>
        </div>
        <p className="text-[11px] text-[#8E8E93]">
          每本帳本皆擁有獨立帳戶、預算、流水與 Google Drive 同步檔案，適合分開管理個人、旅行或家庭帳務。
        </p>

        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {books.map((book) => {
            const isActive = book.id === activeId;
            return (
              <div key={book.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-1 last:pb-0">
                {editingId === book.id ? (
                  <div className="flex-1 space-y-2 py-1">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="min-w-0 flex-1 rounded-xl bg-[#F2F2F7] px-2.5 py-1.5 text-[13px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => handleRenameSave(book.id)}
                        className="lf-accent-bg rounded-xl px-3 py-1.5 text-[11px] font-semibold"
                      >
                        儲存
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-xl bg-[#767680]/14 px-2.5 py-1.5 text-[11px] font-semibold text-[#6E6E73]"
                      >
                        取消
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {BOOK_ICONS.map((ic) => (
                        <button
                          key={ic}
                          type="button"
                          onClick={() => setEditIcon(ic)}
                          className={`flex h-7 w-7 items-center justify-center rounded-lg text-[14px] ${
                            editIcon === ic ? 'lf-accent-soft ring-1 ring-current' : 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                          }`}
                        >
                          {ic}
                        </button>
                      ))}
                      <span className="mx-1 h-4 w-px bg-black/10 dark:bg-white/10" />
                      {BOOK_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setEditColor(c)}
                          className={`h-5 w-5 rounded-full ${editColor === c ? 'ring-2 ring-offset-1 ring-[#1D1D1F] dark:ring-white' : ''}`}
                          style={{ backgroundColor: c }}
                          aria-label={`選擇顏色 ${c}`}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSwitch(book.id)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <span
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[18px]"
                        style={{ backgroundColor: `${book.color}1F` }}
                      >
                        {book.icon}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                          {book.name}
                        </p>
                        <p className="text-[11px] text-[#8E8E93]">
                          {isActive ? '目前使用中' : '點擊切換'}
                        </p>
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isActive && (
                        <span className="lf-accent-soft inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold">
                          <Check className="h-3 w-3" />
                          使用中
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteBookId(null);
                          setEditingId(book.id);
                          setEditName(book.name);
                          setEditIcon(book.icon);
                          setEditColor(book.color);
                        }}
                        className="rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
                      >
                        編輯
                      </button>
                      {book.id !== 'main' &&
                        (confirmDeleteBookId === book.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteBook(book)}
                              className="rounded-full bg-[#FF3B30] px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              確認刪除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteBookId(null)}
                              className="rounded-full bg-[#767680]/14 px-2 py-1 text-[11px] text-[#6E6E73]"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBookId(book.id)}
                            aria-label={`刪除 ${book.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-full bg-[#FF3B30]/12 text-[#FF3B30]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ))}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <form onSubmit={(e) => void handleCreate(e)} className="ios-card space-y-3 p-4">
        <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">建立新帳本</p>
        <div className="flex flex-wrap gap-1.5">
          {BOOK_ICONS.map((ic) => (
            <button
              key={ic}
              type="button"
              onClick={() => setNewIcon(ic)}
              className={`flex h-8 w-8 items-center justify-center rounded-lg text-[16px] transition ${
                newIcon === ic ? 'lf-accent-soft ring-1.5 ring-current' : 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
              }`}
            >
              {ic}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {BOOK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setNewColor(c)}
              className={`h-6 w-6 rounded-full transition ${newColor === c ? 'scale-110 ring-2 ring-offset-2 ring-[#1D1D1F] dark:ring-white dark:ring-offset-[#1C1C1E]' : ''}`}
              style={{ backgroundColor: c }}
              aria-label={`選擇顏色 ${c}`}
            />
          ))}
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="例：日本旅行 / 家庭共用 / 副業帳本"
            className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-[#F2F2F7]/70 px-3 py-2 text-[13px] text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
          />
          <button
            type="submit"
            className="lf-accent-bg inline-flex shrink-0 items-center gap-1 rounded-xl px-3.5 py-2 text-[12px] font-semibold"
          >
            <Plus className="h-3.5 w-3.5" />
            建立
          </button>
        </div>
      </form>
    </div>
  );
}

export function SettingsTrashPanel({
  hideAmounts = false,
  showToast,
  setError,
  onChanged,
}: {
  hideAmounts?: boolean;
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onChanged: () => void;
}) {
  const [items, setItems] = useState<TrashedEntryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [confirmPermId, setConfirmPermId] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    try {
      setItems(await localListTrashedEntries());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  async function handleRestore(entryId: string, name: string) {
    setError(null);
    try {
      await localRestoreTrashedEntry(entryId);
      await reload();
      triggerHaptic('success');
      showToast(`已還原「${name}」並重新計算帳戶結餘`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '還原失敗');
    }
  }

  async function handlePermanentDelete(entryId: string) {
    await localPermanentDeleteTrashedEntry(entryId);
    setConfirmPermId(null);
    await reload();
    showToast('已永久刪除該筆紀錄');
  }

  async function handleEmpty() {
    const res = await localEmptyTrash();
    setConfirmEmpty(false);
    await reload();
    showToast(`已清空垃圾桶（共 ${res.deletedCount} 筆）`);
  }

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trash2 className="h-4 w-4 text-[#FF3B30] dark:text-[#FF453A]" />
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
            最近刪除（保留 30 日）
          </h3>
        </div>
        {items.length > 0 &&
          (confirmEmpty ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleEmpty()}
                className="rounded-full bg-[#FF3B30] px-3 py-1 text-[11px] font-semibold text-white"
              >
                確認永久清空
              </button>
              <button
                type="button"
                onClick={() => setConfirmEmpty(false)}
                className="rounded-full bg-[#767680]/14 px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73]"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmEmpty(true)}
              className="rounded-full bg-[#FF3B30]/12 px-3 py-1 text-[11px] font-semibold text-[#FF3B30]"
            >
              清空全部
            </button>
          ))}
      </div>

      {loading ? (
        <p className="py-6 text-center text-[12px] text-[#8E8E93]">載入中...</p>
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-[#8E8E93]">
          垃圾桶是空的。誤刪的交易紀錄會自動暫存於此 30 天，隨時可一鍵還原。
        </p>
      ) : (
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {items.map((rec) => {
            const daysAgo = Math.max(
              0,
              Math.floor((Date.now() - new Date(rec.deletedAt).getTime()) / 86400_000),
            );
            const daysLeft = Math.max(0, 30 - daysAgo);
            return (
              <div key={rec.entry.id} className="flex items-center justify-between gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                    {rec.entry.merchantName}
                    <span className="ml-1.5 font-bold tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                      {displayHkd(rec.entry.amountCents, hideAmounts)}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#8E8E93]">
                    交易日 {getHkDateKey(rec.entry.occurredAt)} ·{' '}
                    {daysLeft > 0 ? `尚餘 ${daysLeft} 天自動清理` : '即將自動清理'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleRestore(rec.entry.id, rec.entry.merchantName)}
                    className="lf-accent-soft inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                  >
                    <RotateCcw className="h-3 w-3" />
                    還原
                  </button>
                  {confirmPermId === rec.entry.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handlePermanentDelete(rec.entry.id)}
                        className="rounded-full bg-[#FF3B30] px-2 py-1 text-[10px] font-semibold text-white"
                      >
                        永久刪
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmPermId(null)}
                        className="rounded-full bg-[#767680]/14 px-2 py-1 text-[10px] text-[#6E6E73]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmPermId(rec.entry.id)}
                      aria-label="永久刪除"
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-[#FF3B30]/10 text-[#FF3B30]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function SettingsWarrantyPanel({
  hideAmounts = false,
  showToast,
  onChanged,
}: {
  hideAmounts?: boolean;
  showToast: (msg: string) => void;
  onChanged: () => void;
}) {
  const [items, setItems] = useState<
    Array<{
      entryId: string;
      merchantName: string;
      amountCents: number;
      occurredAt: string;
      warranty: WarrantyRecord;
    }>
  >([]);

  async function reload() {
    setItems(await localListActiveWarranties());
  }

  useEffect(() => {
    void reload();
  }, []);

  async function handleRemove(entryId: string) {
    await localSetEntryWarranty(entryId, null);
    await reload();
    showToast('已移除此項保養追蹤');
    onChanged();
  }

  const hkToday = getHkDateParts();
  const todayUtcMs = Date.UTC(hkToday.year, hkToday.month - 1, hkToday.day);

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center gap-2">
        <Shield className="h-4 w-4 lf-accent-text" />
        <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">
          保養期追蹤清單（{items.length}）
        </h3>
      </div>
      <p className="text-[11px] text-[#8E8E93]">
        記帳時選擇 1–3 年保養期，到期前 30 天會於主頁自動發出提醒（例如電子產品、家電）。
      </p>

      {items.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-[#8E8E93]">
          目前未有追蹤中的保養期項目。新增支出時點選「🛡️ 保養期提醒」即可自動記錄。
        </p>
      ) : (
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {items.map((item) => {
            const parts = item.warranty.expiresAt.split('-').map(Number);
            const expUtcMs =
              parts.length === 3
                ? Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!)
                : todayUtcMs;
            const daysLeft = Math.round((expUtcMs - todayUtcMs) / 86400_000);
            const expired = daysLeft < 0;
            const durationLabel =
              item.warranty.months % 12 === 0
                ? `${item.warranty.months / 12} 年`
                : `${item.warranty.months} 個月`;
            return (
              <div key={item.entryId} className="flex items-center justify-between gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                    {item.merchantName}{' '}
                    <span className="font-bold tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                      {displayHkd(item.amountCents, hideAmounts)}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#8E8E93]">
                    {durationLabel}保養 · 到期日 {item.warranty.expiresAt}（
                    <span
                      className={
                        expired
                          ? 'font-semibold text-[#FF3B30]'
                          : daysLeft <= 30
                            ? 'font-semibold text-[#FF9500]'
                            : 'font-semibold text-[#34C759]'
                      }
                    >
                      {expired ? '已過期' : daysLeft === 0 ? '今日到期' : `尚餘 ${daysLeft} 天`}
                    </span>
                    ）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRemove(item.entryId)}
                  className="rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#6E6E73]"
                >
                  移除
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

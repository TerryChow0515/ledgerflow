import { useEffect, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import {
  centsToDecimalString,
  parseHkdStringToCents,
  type SinkingFundDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd, usePrivacyMode } from '../lib/privacy';
import { ModalSheet } from './ModalSheet';
import { PrivacyAmountInput } from './PrivacyAmountInput';

export type SinkingFundModalState =
  | { mode: 'create' }
  | { mode: 'edit'; fund: SinkingFundDto }
  | { mode: 'event'; fund: SinkingFundDto; initialType: 'contribution' | 'withdrawal' };

interface SinkingFundModalProps {
  state: SinkingFundModalState | null;
  onClose: () => void;
  onSaved: () => void;
}

const ICON_PRESETS = ['🎯', '✈️', '🛡️', '🧾', '🏥', '🎁', '💻', '🏠'];
const FUND_QUICK_TEMPLATES = [
  { name: '日本旅遊', icon: '✈️', color: '#007AFF', target: '15000' },
  { name: '應急備用金', icon: '🛡️', color: '#34C759', target: '50000' },
  { name: '換新手機', icon: '💻', color: '#5856D6', target: '9500' },
  { name: '年度交稅', icon: '🧾', color: '#FF9500', target: '20000' },
  { name: '婚禮基金', icon: '🎁', color: '#FF2D55', target: '100000' },
];
const COLOR_PRESETS = [
  '#007AFF',
  '#34C759',
  '#FF9500',
  '#AF52DE',
  '#FF3B30',
  '#5AC8FA',
  '#FF2D55',
  '#5856D6',
];

export function SinkingFundModal({ state, onClose, onSaved }: SinkingFundModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('🎯');
  const [color, setColor] = useState('#007AFF');
  const [targetAmountStr, setTargetAmountStr] = useState('');
  const [targetManuallyEdited, setTargetManuallyEdited] = useState(false);
  const [initialAmountStr, setInitialAmountStr] = useState('0');
  const [targetDate, setTargetDate] = useState('');
  const [isActive, setIsActive] = useState(true);

  const [eventType, setEventType] = useState<'contribution' | 'withdrawal'>('contribution');
  const [eventAmountStr, setEventAmountStr] = useState('');
  const [eventNote, setEventNote] = useState('');

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!state) return;
    setError(null);
    setConfirmDelete(false);
    if (state.mode === 'create') {
      setName('');
      setIcon('🎯');
      setColor('#007AFF');
      setTargetAmountStr('');
      setTargetManuallyEdited(false);
      setInitialAmountStr('0');
      setTargetDate('');
      setIsActive(true);
    } else if (state.mode === 'edit') {
      setName(state.fund.name);
      setIcon(state.fund.icon);
      setColor(state.fund.color);
      setTargetAmountStr(centsToDecimalString(state.fund.targetAmountCents));
      setTargetDate(state.fund.targetDate ?? '');
      setIsActive(state.fund.isActive);
    } else {
      setEventType(state.initialType);
      setEventAmountStr('');
      setEventNote('');
    }
  }, [state]);

  if (!state) return null;

  async function handleSubmitMeta(e: React.FormEvent) {
    e.preventDefault();
    if (!state || state.mode === 'event') return;
    setError(null);

    if (!name.trim()) {
      setError('請輸入儲蓄目標名稱');
      return;
    }

    let targetAmountCents: number;
    try {
      targetAmountCents = parseHkdStringToCents(targetAmountStr);
      if (targetAmountCents <= 0) throw new Error('目標金額須大於 HK$0.00');
    } catch (err) {
      setError(err instanceof Error ? err.message : '無效的目標金額');
      return;
    }

    let currentAmountCents = 0;
    if (state.mode === 'create' && initialAmountStr.trim() !== '') {
      try {
        currentAmountCents = parseHkdStringToCents(initialAmountStr);
        if (currentAmountCents < 0) throw new Error('初始金額不可為負數');
      } catch (err) {
        setError(err instanceof Error ? err.message : '無效的初始金額');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (state.mode === 'create') {
        await api.createSinkingFund({
          name: name.trim(),
          icon: icon.trim() || '🎯',
          color,
          targetAmountCents,
          currentAmountCents,
          targetDate: targetDate.trim() || null,
        });
      } else {
        await api.updateSinkingFund(state.fund.id, {
          name: name.trim(),
          icon: icon.trim() || '🎯',
          color,
          targetAmountCents,
          targetDate: targetDate.trim() || null,
          isActive,
        });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存儲蓄罐失敗');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteFund() {
    if (!state || state.mode !== 'edit') return;
    setError(null);
    setSubmitting(true);
    try {
      await api.deleteSinkingFund(state.fund.id);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除儲蓄罐失敗');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!state || state.mode !== 'event') return;
    setError(null);

    let amountCents: number;
    try {
      amountCents = parseHkdStringToCents(eventAmountStr);
      if (amountCents <= 0) throw new Error('金額必須大於 HK$0.00');
    } catch (err) {
      setError(err instanceof Error ? err.message : '無效的金額格式');
      return;
    }

    if (eventType === 'withdrawal' && amountCents > state.fund.currentAmountCents) {
      setError('提取金額不可超過該儲蓄罐目前累積金額');
      return;
    }

    setSubmitting(true);
    try {
      await api.recordSinkingFundEvent(state.fund.id, {
        type: eventType,
        amountCents,
        note: eventNote.trim() ? eventNote.trim() : null,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '記錄儲蓄罐變動失敗');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalSheet
      open={Boolean(state)}
      onClose={onClose}
      ariaLabel={
        state.mode === 'create'
          ? '新增儲蓄罐目標'
          : state.mode === 'edit'
            ? '編輯儲蓄罐目標'
            : '存入或提取儲蓄罐'
      }
      panelClassName="p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-[17px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
          {state.mode === 'create'
            ? '新增儲蓄罐目標'
            : state.mode === 'edit'
              ? `編輯「${state.fund.name}」`
              : `${state.fund.icon} ${state.fund.name}`}
        </h3>
        <button
          type="button"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] active:scale-95 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
          aria-label="關閉"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <div className="mb-3 rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
          {error}
        </div>
      )}

      {state.mode === 'event' ? (
        <form onSubmit={handleSubmitEvent} className="space-y-3.5">
          <div className="flex items-center justify-between rounded-2xl bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
            <div>
              <p className="text-[11px] text-[#8E8E93]">目前累積金額</p>
              <p className="text-[18px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(state.fund.currentAmountCents, hideAmounts)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-[#8E8E93]">目標金額</p>
              <p className="text-[14px] font-semibold tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                {displayHkd(state.fund.targetAmountCents, hideAmounts)}
              </p>
            </div>
          </div>

          <div className="ios-segmented grid grid-cols-2">
            <button
              type="button"
              onClick={() => {
                setEventType('contribution');
                setError(null);
              }}
              className={`py-1.5 text-[12px] font-semibold transition ${
                eventType === 'contribution'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              + 存入鎖定資金
            </button>
            <button
              type="button"
              onClick={() => {
                setEventType('withdrawal');
                setError(null);
              }}
              className={`py-1.5 text-[12px] font-semibold transition ${
                eventType === 'withdrawal'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              - 提取釋放資金
            </button>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              金額 (HK$)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={eventAmountStr}
              onChange={(e) => setEventAmountStr(e.target.value)}
              placeholder="例如 1000"
              className="w-full rounded-xl bg-white px-3.5 py-2.5 text-[16px] font-bold tabular-nums text-[#1D1D1F] outline-none shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-white"
              autoFocus
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {eventType === 'contribution' ? (
                <>
                  {['500', '1000', '3000'].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setEventAmountStr(amt)}
                      className="rounded-full bg-[#007AFF]/10 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]"
                    >
                      +HK${amt}
                    </button>
                  ))}
                  {state.fund.remainingAmountCents > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setEventAmountStr(centsToDecimalString(state.fund.remainingAmountCents))
                      }
                      className="rounded-full bg-[#34C759]/12 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]"
                    >
                      補齊差額 ({displayHkd(state.fund.remainingAmountCents, hideAmounts)})
                    </button>
                  )}
                </>
              ) : (
                state.fund.currentAmountCents > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setEventAmountStr(centsToDecimalString(state.fund.currentAmountCents))
                    }
                    className="rounded-full bg-[#FF9500]/12 px-2.5 py-1 text-[11px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]"
                  >
                    全數提取 ({displayHkd(state.fund.currentAmountCents, hideAmounts)})
                  </button>
                )
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              備註（選填）
            </label>
            <input
              type="text"
              value={eventNote}
              onChange={(e) => setEventNote(e.target.value)}
              maxLength={160}
              placeholder={
                eventType === 'contribution' ? '例：出糧每月固定撥備' : '例：繳付稅款 / 買機票'
              }
              className="w-full rounded-xl bg-white px-3 py-2 text-[13px] text-[#1D1D1F] outline-none shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>

          <p className="text-[11px] text-[#8E8E93]">
            儲蓄罐屬虛擬預算鎖定，會自動同步調整主頁 Safe-to-Spend，不會改變銀行帳戶真實結餘。
          </p>

          <button
            type="submit"
            disabled={submitting}
            className={`w-full rounded-[14px] py-3 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 ${
              eventType === 'contribution'
                ? 'bg-[#34C759] dark:bg-[#30D158]'
                : 'bg-[#FF9500] dark:bg-[#FF9F0A]'
            }`}
          >
            {submitting
              ? '處理中...'
              : eventType === 'contribution'
                ? '確認存入儲蓄罐'
                : '確認提取並釋放額度'}
          </button>
        </form>
      ) : (
        <form onSubmit={handleSubmitMeta} className="space-y-3.5">
          {state.mode === 'create' && (
            <div>
              <p className="mb-1.5 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                由範本快速開始
              </p>
              <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
                {FUND_QUICK_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.name}
                    type="button"
                    onClick={() => {
                      setName(tpl.name);
                      setIcon(tpl.icon);
                      setColor(tpl.color);
                      if (!targetManuallyEdited || !targetAmountStr) {
                        setTargetAmountStr(tpl.target);
                        setTargetManuallyEdited(false);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] shadow-xs transition active:scale-95 dark:bg-[#2C2C2E] dark:text-white"
                  >
                    <span>{tpl.icon}</span>
                    <span>{tpl.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              maxLength={8}
              className="w-12 rounded-xl bg-white px-2 py-2.5 text-center text-[18px] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E]"
              aria-label="目標圖示"
            />
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              placeholder="目標名稱（例：日本旅行 / 交稅 / 備用金）"
              className="min-w-0 flex-1 rounded-xl bg-white px-3 py-2.5 text-[14px] font-semibold text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {ICON_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setIcon(preset)}
                className={`flex h-8 w-8 items-center justify-center rounded-lg text-[16px] transition ${
                  icon === preset
                    ? 'bg-[#007AFF]/15 ring-1.5 ring-[#007AFF] dark:bg-[#0A84FF]/25 dark:ring-[#0A84FF]'
                    : 'bg-white dark:bg-[#2C2C2E]'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              主題色
            </span>
            <div className="flex flex-wrap gap-2">
              {COLOR_PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`h-6 w-6 rounded-full transition ${
                    color === c ? 'scale-110 ring-2 ring-[#1D1D1F] ring-offset-2 dark:ring-white dark:ring-offset-[#1C1C1E]' : ''
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`選擇顏色 ${c}`}
                />
              ))}
            </div>
          </div>

          <div className={`grid gap-2.5 ${state.mode === 'create' ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                目標金額 (HK$)
              </label>
              <PrivacyAmountInput
                hideAmounts={hideAmounts}
                type="text"
                inputMode="decimal"
                value={targetAmountStr}
                onChange={(e) => {
                  setTargetAmountStr(e.target.value);
                  setTargetManuallyEdited(e.target.value.trim().length > 0);
                }}
                placeholder="例如 20000"
                className="w-full rounded-xl bg-white px-3 py-2 text-[14px] font-semibold tabular-nums text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E] dark:text-white"
              />
            </div>

            {state.mode === 'create' && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                  初始已鎖定 (HK$)
                </label>
                <PrivacyAmountInput
                  hideAmounts={hideAmounts}
                  type="text"
                  inputMode="decimal"
                  value={initialAmountStr}
                  onChange={(e) => setInitialAmountStr(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl bg-white px-3 py-2 text-[14px] font-semibold tabular-nums text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E] dark:text-white"
                />
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              預計達成日期（選填）
            </label>
            <input
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full rounded-xl bg-white px-3 py-2 text-[13px] text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] outline-none dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>

          {state.mode === 'edit' && (
            <label className="flex cursor-pointer items-center justify-between rounded-xl bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <div>
                <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                  啟用並鎖定 Safe-to-Spend
                </p>
                <p className="text-[11px] text-[#8E8E93]">
                  停用後將暫時釋放該儲蓄罐的鎖定金額
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isActive}
                onClick={() => setIsActive((v) => !v)}
                className={`relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full transition-colors ${
                  isActive ? 'bg-[#34C759] dark:bg-[#30D158]' : 'bg-[#767680]/30 dark:bg-[#39393D]'
                }`}
              >
                <span
                  className={`inline-block h-[20px] w-[20px] transform rounded-full bg-white shadow-xs transition-transform ${
                    isActive ? 'translate-x-[20px]' : 'translate-x-[2px]'
                  }`}
                />
              </button>
            </label>
          )}

          <div className="flex gap-2 pt-1">
            {state.mode === 'edit' && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    return;
                  }
                  void handleDeleteFund();
                }}
                className={`inline-flex items-center justify-center gap-1 rounded-[14px] px-3.5 py-3 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50 ${
                  confirmDelete
                    ? 'bg-[#FF3B30] text-white dark:bg-[#FF453A]'
                    : 'bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
                }`}
              >
                <Trash2 className="h-4 w-4" />
                {confirmDelete ? '確認刪除' : '刪除'}
              </button>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex-1 rounded-[14px] bg-[#007AFF] py-3 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
            >
              {submitting ? '儲存中...' : state.mode === 'create' ? '建立儲蓄罐' : '儲存變更'}
            </button>
          </div>
        </form>
      )}
    </ModalSheet>
  );
}

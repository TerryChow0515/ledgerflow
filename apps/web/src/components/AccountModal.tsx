import { useEffect, useState } from 'react';
import { Wallet, X } from 'lucide-react';
import {
  isNonLiquidAssetSubType,
  parseHkdStringToCents,
  type AccountDto,
  type AccountSubType,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { ModalSheet } from './ModalSheet';

interface AccountModalProps {
  open: boolean;
  account: AccountDto | null;
  onClose: () => void;
  onSuccess: () => void;
}

const SUBTYPE_OPTIONS: Array<{
  value: Exclude<AccountSubType, 'adjustment'>;
  label: string;
  defaultIcon: string;
}> = [
  { value: 'bank', label: '銀行戶口（流動）', defaultIcon: '🏦' },
  { value: 'ewallet', label: '電子錢包 (PayMe/AlipayHK)', defaultIcon: '📱' },
  { value: 'octopus', label: '八達通', defaultIcon: '🐙' },
  { value: 'cash', label: '現金', defaultIcon: '💵' },
  { value: 'time_deposit', label: '定期存款（非流動・不干擾安全餘額）', defaultIcon: '🏛️' },
  { value: 'investment', label: '股票 / ETF / 基金（非流動市值）', defaultIcon: '📈' },
  { value: 'mpf', label: '強積金 MPF / 退休儲蓄（非流動）', defaultIcon: '🛡️' },
  { value: 'credit_card', label: '信用卡', defaultIcon: '💳' },
  { value: 'general', label: '其他帳戶', defaultIcon: '💰' },
];

const ICON_PRESETS = ['🏦', '💳', '📱', '🐙', '💵', '🏛️', '📈', '🛡️', '💰', '💎'];
const CURRENCY_PRESETS = ['HKD', 'USD', 'CNY', 'JPY', 'GBP'];

export function AccountModal({ open, account, onClose, onSuccess }: AccountModalProps) {
  const isEdit = Boolean(account);

  const [kind, setKind] = useState<'asset' | 'liability'>('asset');
  const [name, setName] = useState('');
  const [subType, setSubType] = useState<Exclude<AccountSubType, 'adjustment'>>('bank');
  const [currency, setCurrency] = useState('HKD');
  const [icon, setIcon] = useState('🏦');
  const [initialBalanceText, setInitialBalanceText] = useState('0.00');
  const [statementDayText, setStatementDayText] = useState('');
  const [paymentDueDayText, setPaymentDueDayText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (account) {
      setKind(account.kind === 'liability' ? 'liability' : 'asset');
      setName(account.name);
      const validSubType =
        account.subType === 'adjustment' ? 'general' : account.subType;
      setSubType(validSubType);
      setCurrency(account.currency || 'HKD');
      setIcon(
        account.icon ||
          SUBTYPE_OPTIONS.find((o) => o.value === validSubType)?.defaultIcon ||
          '💰',
      );
      setInitialBalanceText('0.00');
      setStatementDayText(
        account.statementDay !== null && account.statementDay !== undefined
          ? String(account.statementDay)
          : '',
      );
      setPaymentDueDayText(
        account.paymentDueDay !== null && account.paymentDueDay !== undefined
          ? String(account.paymentDueDay)
          : '',
      );
    } else {
      setKind('asset');
      setName('');
      setSubType('bank');
      setCurrency('HKD');
      setIcon('🏦');
      setInitialBalanceText('0.00');
      setStatementDayText('');
      setPaymentDueDayText('');
    }
  }, [open, account]);

  function handleKindChange(nextKind: 'asset' | 'liability') {
    setKind(nextKind);
    if (nextKind === 'liability') {
      setSubType('credit_card');
      setIcon('💳');
    } else if (subType === 'credit_card') {
      setSubType('bank');
      setIcon('🏦');
    }
  }

  function handleSubTypeChange(nextSub: Exclude<AccountSubType, 'adjustment'>) {
    setSubType(nextSub);
    const matched = SUBTYPE_OPTIONS.find((o) => o.value === nextSub);
    if (matched && !isEdit) {
      setIcon(matched.defaultIcon);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('帳戶名稱不可為空');
      return;
    }

    const normalizedCurrency = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      setError('幣種須為 3 位大寫英文字母代碼 (如 HKD)');
      return;
    }

    const trimmedIcon = icon.trim() || '💰';

    let statementDay: number | null = null;
    let paymentDueDay: number | null = null;
    if (kind === 'liability') {
      const stRaw = statementDayText.trim();
      if (stRaw !== '') {
        const parsed = Number(stRaw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) {
          setError('截數日須為 1 至 31 之間的整數');
          return;
        }
        statementDay = parsed;
      }
      const dueRaw = paymentDueDayText.trim();
      if (dueRaw !== '') {
        const parsed = Number(dueRaw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) {
          setError('還款日須為 1 至 31 之間的整數');
          return;
        }
        paymentDueDay = parsed;
      }
    }

    let initialBalanceCents = 0;
    if (!isEdit) {
      const rawBal = initialBalanceText.trim();
      if (rawBal !== '') {
        try {
          initialBalanceCents = parseHkdStringToCents(rawBal);
        } catch (err) {
          setError(err instanceof Error ? err.message : '初始餘額格式無效');
          return;
        }
      }
      if (kind === 'liability' && initialBalanceCents < 0) {
        setError('信用卡／負債帳戶的初始未還欠款不可為負數');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (account) {
        await api.updateAccount(account.id, {
          name: trimmedName,
          subType,
          currency: normalizedCurrency,
          icon: trimmedIcon,
          statementDay,
          paymentDueDay,
        });
      } else {
        await api.createAccount({
          name: trimmedName,
          kind,
          subType,
          currency: normalizedCurrency,
          icon: trimmedIcon,
          initialBalanceCents,
          statementDay,
          paymentDueDay,
        });
      }
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存帳戶失敗');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel={isEdit ? '編輯帳戶屬性' : '新增付款帳戶'}
      panelClassName="max-h-[92dvh] overflow-y-auto px-5 pb-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Wallet className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
          <h2 className="text-[17px] font-bold text-[#1D1D1F] dark:text-white">
            {isEdit ? '編輯帳戶屬性' : '新增付款帳戶'}
          </h2>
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

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* 帳戶性質（建立時可選；編輯時顯示唯讀標籤） */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              帳戶性質
            </label>
            {isEdit ? (
              <div className="inline-flex items-center rounded-xl bg-[#767680]/12 px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white">
                {kind === 'liability'
                  ? '負債帳戶（信用卡 / 應付款）'
                  : isNonLiquidAssetSubType(subType)
                    ? '非流動資產（定期 / 投資 / MPF）'
                    : '流動資產（銀行 / 錢包 / 現金）'}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleKindChange('asset')}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    kind === 'asset'
                      ? 'border-[#34C759] bg-[#34C759]/12 text-[#248A3D] dark:border-[#30D158] dark:bg-[#30D158]/18 dark:text-[#30D158]'
                      : 'border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                  }`}
                >
                  <p className="font-bold">流動資產</p>
                  <p className="mt-0.5 text-[10px] opacity-80">銀行、PayMe、八達通、現金</p>
                </button>
                <button
                  type="button"
                  onClick={() => handleKindChange('liability')}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    kind === 'liability'
                      ? 'border-[#FF3B30] bg-[#FF3B30]/12 text-[#FF3B30] dark:border-[#FF453A] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
                      : 'border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                  }`}
                >
                  <p className="font-bold">信用卡 / 負債</p>
                  <p className="mt-0.5 text-[10px] opacity-80">記帳累計未還欠款</p>
                </button>
              </div>
            )}
          </div>

          {/* 圖示 + 名稱 */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              帳戶名稱與圖示
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                maxLength={8}
                aria-label="帳戶圖示"
                className="w-12 rounded-xl border border-black/[0.08] bg-white px-2 py-2 text-center text-lg text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                placeholder="例如：HSBC One / Mox 信用卡"
                className="min-w-0 flex-1 rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-sm text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ICON_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setIcon(preset)}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg text-base transition ${
                    icon === preset
                      ? 'bg-[#007AFF]/14 ring-2 ring-[#007AFF] dark:bg-[#0A84FF]/22 dark:ring-[#0A84FF]'
                      : 'bg-[#767680]/12 hover:bg-[#767680]/20 dark:bg-[#2C2C2E] dark:hover:bg-[#3A3A3C]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* 帳戶類型 & 幣種 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                帳戶類型
              </label>
              <select
                value={subType}
                onChange={(e) =>
                  handleSubTypeChange(e.target.value as Exclude<AccountSubType, 'adjustment'>)
                }
                className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs font-medium text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              >
                {SUBTYPE_OPTIONS.filter((opt) =>
                  kind === 'liability'
                    ? opt.value === 'credit_card' || opt.value === 'general'
                    : opt.value !== 'credit_card',
                ).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.defaultIcon} {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                幣種代碼
              </label>
              <input
                type="text"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                maxLength={3}
                placeholder="HKD"
                className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs font-semibold uppercase text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
              <div className="mt-1 flex flex-wrap gap-1">
                {CURRENCY_PRESETS.map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    onClick={() => setCurrency(cur)}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                      currency === cur
                        ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                        : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]'
                    }`}
                  >
                    {cur}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 信用卡截數日 & 還款日（僅負債帳戶） */}
          {kind === 'liability' && (
            <div className="rounded-2xl bg-[#F2F2F7] p-3 dark:bg-[#2C2C2E]">
              <p className="mb-2 text-xs font-semibold text-[#1D1D1F] dark:text-white">
                信用卡截數與還款提醒（選填）
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="account-statement-day"
                    className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]"
                  >
                    每月截數日 (1–31)
                  </label>
                  <input
                    id="account-statement-day"
                    type="number"
                    min={1}
                    max={31}
                    value={statementDayText}
                    onChange={(e) => setStatementDayText(e.target.value)}
                    placeholder="例如：15"
                    className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="account-payment-due-day"
                    className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]"
                  >
                    每月還款日 (1–31)
                  </label>
                  <input
                    id="account-payment-due-day"
                    type="number"
                    min={1}
                    max={31}
                    value={paymentDueDayText}
                    onChange={(e) => setPaymentDueDayText(e.target.value)}
                    placeholder="例如：28"
                    className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                  />
                </div>
              </div>
              <p className="mt-1.5 text-[10px] text-[#8E8E93]">
                設定還款日後，當未還卡數大於 HK$0 且距離到期不足 5 天，總覽會自動顯示「立即還卡數」提醒。
              </p>
            </div>
          )}

          {/* 初始餘額（僅建立時） */}
          {!isEdit && (
            <div>
              <label className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                {kind === 'liability' ? '初始未還欠款 (HKD)' : '初始結餘 (HKD)'}
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={initialBalanceText}
                onChange={(e) => setInitialBalanceText(e.target.value)}
                placeholder="0.00"
                className="w-full rounded-xl border border-black/[0.08] bg-white px-3.5 py-2 text-base font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
              />
              <p className="mt-1 text-[11px] text-[#8E8E93]">
                若非 0，系統會自動建立一筆期初「餘額校準」分錄，確保複式帳簿借貸平衡。
              </p>
            </div>
          )}

          {error && (
            <p className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-xs font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-[14px] bg-[#007AFF] py-3 text-[15px] font-semibold text-white transition active:opacity-80 disabled:opacity-50 dark:bg-[#0A84FF]"
          >
            {submitting ? '儲存中...' : isEdit ? '儲存帳戶設定' : '建立帳戶'}
          </button>
        </form>
    </ModalSheet>
  );
}

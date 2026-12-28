import { useEffect, useState } from 'react';
import { Wallet, X } from 'lucide-react';
import {
  HK_INSTITUTIONS,
  HK_INSTITUTION_GROUP_LABELS,
  centsToDecimalString,
  getCurrencyInfo,
  inferInstitutionKeyFromText,
  isNonLiquidAssetSubType,
  parseHkdStringToCents,
  type AccountDto,
  type AccountSubType,
  type HkInstitutionGroup,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { resolveLiveRateToHkd } from '../lib/fx-portfolio';
import { localGetAssetMetaMap, localSetAssetMeta } from '../lib/local-engine/vault-core';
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
const CURRENCY_PRESETS = ['HKD', 'USD', 'JPY', 'CNY', 'GBP', 'EUR', 'SGD', 'AUD'];

export function AccountModal({ open, account, onClose, onSuccess }: AccountModalProps) {
  const isEdit = Boolean(account);

  const [kind, setKind] = useState<'asset' | 'liability'>('asset');
  const [name, setName] = useState('');
  const [subType, setSubType] = useState<Exclude<AccountSubType, 'adjustment'>>('bank');
  const [institutionKey, setInstitutionKey] = useState('');
  const [institutionManuallySet, setInstitutionManuallySet] = useState(false);
  const [currency, setCurrency] = useState('HKD');
  const [icon, setIcon] = useState('🏦');
  const [initialBalanceText, setInitialBalanceText] = useState('0.00');
  const [statementDayText, setStatementDayText] = useState('');
  const [paymentDueDayText, setPaymentDueDayText] = useState('');
  const [creditLimitText, setCreditLimitText] = useState('');
  const [aprPctText, setAprPctText] = useState('');
  const [tdStartDate, setTdStartDate] = useState('');
  const [tdMaturityDate, setTdMaturityDate] = useState('');
  const [costBasisText, setCostBasisText] = useState('');
  const [foreignBalanceText, setForeignBalanceText] = useState('');
  const [fxCostRateText, setFxCostRateText] = useState('');
  const [liveRatesToHkd, setLiveRatesToHkd] = useState<Record<string, number> | null>(null);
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
      const inferredExisting =
        account.institutionKey ??
        inferInstitutionKeyFromText(account.name, {
          kind: account.kind,
          subType: account.subType,
        });
      setInstitutionKey(inferredExisting && inferredExisting !== 'fps' ? inferredExisting : '');
      setInstitutionManuallySet(Boolean(account.institutionKey));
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
      setCreditLimitText(
        account.creditLimitCents !== null && account.creditLimitCents !== undefined
          ? centsToDecimalString(account.creditLimitCents)
          : '',
      );
      setAprPctText('');
      setTdStartDate('');
      setTdMaturityDate('');
      setCostBasisText('');
      setForeignBalanceText('');
      setFxCostRateText('');
      let active = true;
      void api.getFxRates().then((r) => {
        if (active) setLiveRatesToHkd(r.ratesToHkd);
      });
      void localGetAssetMetaMap().then((map) => {
        if (!active) return;
        const m = map[account.id];
        if (!m) return;
        if (m.aprBps) setAprPctText(String(m.aprBps / 100));
        if (m.startDate) setTdStartDate(m.startDate);
        if (m.maturityDate) setTdMaturityDate(m.maturityDate);
        if (m.costBasisCents !== null && m.costBasisCents !== undefined) {
          setCostBasisText(centsToDecimalString(m.costBasisCents));
        }
        if (m.foreignBalanceCents !== null && m.foreignBalanceCents !== undefined) {
          setForeignBalanceText(centsToDecimalString(m.foreignBalanceCents));
        }
        if (m.fxCostRateToHkd !== null && m.fxCostRateToHkd !== undefined) {
          setFxCostRateText(String(m.fxCostRateToHkd));
        }
      });
      return () => {
        active = false;
      };
    } else {
      setKind('asset');
      setName('');
      setSubType('bank');
      setInstitutionKey('');
      setInstitutionManuallySet(false);
      setCurrency('HKD');
      setIcon('🏦');
      setInitialBalanceText('0.00');
      setStatementDayText('');
      setPaymentDueDayText('');
      setCreditLimitText('');
      setAprPctText('');
      setTdStartDate('');
      setTdMaturityDate('');
      setCostBasisText('');
      setForeignBalanceText('');
      setFxCostRateText('');
      let active = true;
      void api.getFxRates().then((r) => {
        if (active) setLiveRatesToHkd(r.ratesToHkd);
      });
      return () => {
        active = false;
      };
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
    let creditLimitCents: number | null = null;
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
      const limitRaw = creditLimitText.trim();
      if (limitRaw !== '') {
        try {
          const parsedLimit = parseHkdStringToCents(limitRaw);
          if (parsedLimit < 0) {
            setError('信用額度不可為負數');
            return;
          }
          creditLimitCents = parsedLimit;
        } catch (err) {
          setError(err instanceof Error ? err.message : '信用額度格式無效');
          return;
        }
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

    // v3.6: 驗證定期存款年利率／到期日，或投資投入成本
    let aprBps: number | null = null;
    let costBasisCents: number | null = null;
    if (kind === 'asset' && subType === 'time_deposit') {
      if (aprPctText.trim() !== '') {
        const aprNum = Number(aprPctText.trim());
        if (!Number.isFinite(aprNum) || aprNum < 0 || aprNum > 50) {
          setError('定期年利率須為 0% 至 50% 之間');
          return;
        }
        aprBps = Math.round(aprNum * 100);
      }
      if (tdStartDate && tdMaturityDate && tdMaturityDate < tdStartDate) {
        setError('定期到期日不可早於起息日');
        return;
      }
    }
    if (kind === 'asset' && (subType === 'investment' || subType === 'mpf')) {
      if (costBasisText.trim() !== '') {
        try {
          costBasisCents = parseHkdStringToCents(costBasisText.trim());
          if (costBasisCents < 0) throw new Error('投入成本不可為負數');
        } catch (err) {
          setError(err instanceof Error ? err.message : '累計投入成本格式無效');
          return;
        }
      }
    }

    // v3.7: 驗證外幣原幣結餘與平均買入匯率
    let foreignBalanceCents: number | null = null;
    let fxCostRateToHkd: number | null = null;
    if (normalizedCurrency !== 'HKD') {
      if (foreignBalanceText.trim() !== '') {
        try {
          foreignBalanceCents = parseHkdStringToCents(foreignBalanceText.trim());
        } catch (err) {
          setError(err instanceof Error ? err.message : '外幣原幣結餘格式無效');
          return;
        }
      }
      if (fxCostRateText.trim() !== '') {
        const rateNum = Number(fxCostRateText.trim());
        if (!Number.isFinite(rateNum) || rateNum <= 0 || rateNum > 1000) {
          setError('買入成本匯率須為大於 0 的有效數值');
          return;
        }
        fxCostRateToHkd = Number(rateNum.toFixed(6));
      }
    }

    setSubmitting(true);
    try {
      let targetAccountId: string;
      if (account) {
        await api.updateAccount(account.id, {
          name: trimmedName,
          subType,
          currency: normalizedCurrency,
          icon: trimmedIcon,
          statementDay,
          paymentDueDay,
          creditLimitCents,
          institutionKey: institutionKey || null,
        });
        targetAccountId = account.id;
      } else {
        const created = await api.createAccount({
          name: trimmedName,
          kind,
          subType,
          currency: normalizedCurrency,
          icon: trimmedIcon,
          initialBalanceCents,
          statementDay,
          paymentDueDay,
          creditLimitCents,
          institutionKey: institutionKey || null,
        });
        targetAccountId = created.account.id;
      }

      const hasMeta =
        (kind === 'asset' && subType === 'time_deposit' && (aprBps !== null || Boolean(tdStartDate) || Boolean(tdMaturityDate))) ||
        (kind === 'asset' && (subType === 'investment' || subType === 'mpf') && costBasisCents !== null) ||
        (normalizedCurrency !== 'HKD' && (foreignBalanceCents !== null || fxCostRateToHkd !== null));

      if (hasMeta) {
        await localSetAssetMeta(targetAccountId, {
          aprBps: kind === 'asset' && subType === 'time_deposit' ? aprBps : null,
          startDate: kind === 'asset' && subType === 'time_deposit' ? tdStartDate || null : null,
          maturityDate: kind === 'asset' && subType === 'time_deposit' ? tdMaturityDate || null : null,
          costBasisCents:
            kind === 'asset' && (subType === 'investment' || subType === 'mpf')
              ? costBasisCents
              : null,
          foreignBalanceCents: normalizedCurrency !== 'HKD' ? foreignBalanceCents : null,
          fxCostRateToHkd: normalizedCurrency !== 'HKD' ? fxCostRateToHkd : null,
        });
      } else if (account) {
        await localSetAssetMeta(targetAccountId, null);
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
                onChange={(e) => {
                  const nextName = e.target.value;
                  setName(nextName);
                  if (!isEdit && !institutionManuallySet) {
                    const inferred = inferInstitutionKeyFromText(nextName, { kind, subType });
                    setInstitutionKey(inferred && inferred !== 'fps' ? inferred : '');
                  }
                }}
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

          {/* v9.8: 所屬銀行／支付機構（改名仍自動對齊） */}
          <div>
            <label
              htmlFor="account-institution-select"
              className="mb-1 block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]"
            >
              所屬銀行／支付機構（改名仍自動對齊）
            </label>
            <select
              id="account-institution-select"
              value={institutionKey}
              onChange={(e) => {
                setInstitutionKey(e.target.value);
                setInstitutionManuallySet(true);
              }}
              className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs font-medium text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:focus:border-[#0A84FF]"
            >
              <option value="">無／自訂</option>
              {(
                ['ewallet', 'digital_bank', 'retail_bank', 'credit_card', 'broker'] as HkInstitutionGroup[]
              ).map((group) => (
                <optgroup key={group} label={HK_INSTITUTION_GROUP_LABELS[group]}>
                  {HK_INSTITUTIONS.filter((rule) => rule.group === group).map((rule) => (
                    <option key={rule.key} value={rule.key}>
                      {rule.icon} {rule.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <p className="mt-1 text-[10px] text-[#8E8E93]">
              綁定機構後，即使帳戶改名（例如「買餸錢包」、「出糧主戶口」），截圖與月結單匯入仍會自動對齊。
            </p>
          </div>

          {/* v3.7: 多幣別外幣原幣結餘與匯兌成本（任何非 HKD 帳戶） */}
          {currency.trim().toUpperCase() !== 'HKD' && /^[A-Z]{3}$/.test(currency.trim().toUpperCase()) && (() => {
            const curCode = currency.trim().toUpperCase();
            const curInfo = getCurrencyInfo(curCode);
            const liveRate = resolveLiveRateToHkd(curCode, liveRatesToHkd);
            return (
              <div className="space-y-2.5 rounded-2xl bg-[#007AFF]/8 p-3 dark:bg-[#0A84FF]/14">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                    {curInfo.flag} {curCode} 原幣持倉與匯兌損益（選填）
                  </p>
                  <button
                    type="button"
                    onClick={() => setFxCostRateText(String(liveRate))}
                    className="rounded-lg bg-[#007AFF]/14 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] transition active:opacity-70 dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]"
                  >
                    現價 {liveRate.toFixed(liveRate < 0.2 ? 4 : 3)} · 填入成本
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                      原幣結餘 ({curCode})
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={foreignBalanceText}
                      onChange={(e) => setForeignBalanceText(e.target.value)}
                      placeholder={curCode === 'JPY' ? '150000' : '1000.00'}
                      className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                      買入均價 (1 {curCode} = HK$)
                    </label>
                    <input
                      type="number"
                      step="0.0001"
                      min="0"
                      value={fxCostRateText}
                      onChange={(e) => setFxCostRateText(e.target.value)}
                      placeholder={String(liveRate)}
                      className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                    />
                  </div>
                </div>
                {!isEdit && foreignBalanceText.trim() !== '' && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        const fCents = parseHkdStringToCents(foreignBalanceText.trim());
                        const hkdCents = Math.round(fCents * liveRate);
                        setInitialBalanceText(centsToDecimalString(hkdCents));
                      } catch {
                        // ignore invalid partial input
                      }
                    }}
                    className="w-full rounded-xl bg-white/80 py-1.5 text-[11px] font-semibold text-[#007AFF] transition active:opacity-70 dark:bg-[#1C1C1E]/80 dark:text-[#64D2FF]"
                  >
                    依即時匯率換算並填入下方港幣期初結餘
                  </button>
                )}
                <p className="text-[10px] text-[#8E8E93]">
                  系統會按即時匯率自動計算港幣等值與未實現匯兌盈虧，並同步至「報表 → 標籤外幣」。
                </p>
              </div>
            );
          })()}

          {/* v3.6: 定期存款年利率與到期日（僅 time_deposit） */}
          {kind === 'asset' && subType === 'time_deposit' && (
            <div className="space-y-2.5 rounded-2xl bg-[#5856D6]/8 p-3 dark:bg-[#5E5CE6]/14">
              <p className="text-xs font-semibold text-[#5856D6] dark:text-[#A5A4FF]">
                🏛️ 定期存款利率與到期提醒（選填）
              </p>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    年利率 (% p.a.)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="50"
                    value={aprPctText}
                    onChange={(e) => setAprPctText(e.target.value)}
                    placeholder="3.80"
                    className="w-full rounded-xl border border-black/[0.08] bg-white px-2.5 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    起息日
                  </label>
                  <input
                    type="date"
                    value={tdStartDate}
                    onChange={(e) => setTdStartDate(e.target.value)}
                    className="w-full rounded-xl border border-black/[0.08] bg-white px-2 py-2 text-[11px] font-semibold text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    到期日
                  </label>
                  <input
                    type="date"
                    value={tdMaturityDate}
                    onChange={(e) => setTdMaturityDate(e.target.value)}
                    className="w-full rounded-xl border border-black/[0.08] bg-white px-2 py-2 text-[11px] font-semibold text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
                  />
                </div>
              </div>
              <p className="text-[10px] text-[#8E8E93]">
                設定到期日後，到期前 7 日主頁自動提醒，並估算到期利息及支援一鍵結算轉回流動銀行！
              </p>
            </div>
          )}

          {/* v3.6: 投資／MPF 累計投入成本（計算未實現盈虧） */}
          {kind === 'asset' && (subType === 'investment' || subType === 'mpf') && (
            <div className="space-y-2 rounded-2xl bg-[#5856D6]/8 p-3 dark:bg-[#5E5CE6]/14">
              <p className="text-xs font-semibold text-[#5856D6] dark:text-[#A5A4FF]">
                📈 累計投入成本（選填 · 自動計算盈虧）
              </p>
              <input
                type="text"
                inputMode="decimal"
                value={costBasisText}
                onChange={(e) => setCostBasisText(e.target.value)}
                placeholder="例如：50000（港幣）"
                className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white"
              />
              <p className="text-[10px] text-[#8E8E93]">
                填入累計本金後，帳本會比對最新市值自動顯示累計未實現盈虧（+$ / +%）。
              </p>
            </div>
          )}

          {/* 信用卡信用額度、截數日 & 還款日（僅負債帳戶） */}
          {kind === 'liability' && (
            <div className="space-y-2.5 rounded-2xl bg-[#F2F2F7] p-3 dark:bg-[#2C2C2E]">
              <p className="text-xs font-semibold text-[#1D1D1F] dark:text-white">
                信用卡額度與還款提醒（選填）
              </p>
              <div>
                <label
                  htmlFor="account-credit-limit"
                  className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]"
                >
                  總信用額度 (HK$)
                </label>
                <input
                  id="account-credit-limit"
                  type="text"
                  inputMode="decimal"
                  value={creditLimitText}
                  onChange={(e) => setCreditLimitText(e.target.value)}
                  placeholder="例如：50000"
                  className="w-full rounded-xl border border-black/[0.08] bg-white px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] dark:border-white/[0.1] dark:bg-[#1C1C1E] dark:text-white dark:focus:border-[#0A84FF]"
                />
              </div>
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
            className="lf-accent-bg w-full rounded-[14px] py-3 text-[15px] font-semibold transition active:opacity-80 disabled:opacity-50"
          >
            {submitting ? '儲存中...' : isEdit ? '儲存帳戶設定' : '建立帳戶'}
          </button>
        </form>
    </ModalSheet>
  );
}

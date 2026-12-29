import { useEffect, useMemo, useState } from 'react';
import { Calculator, PiggyBank, Receipt, Sparkles } from 'lucide-react';
import { centsToDecimalString, parseHkdStringToCents } from '@ledgerflow/shared';
import { api } from '../../lib/api';
import {
  calculateHkSalariesTax,
  extractTaxYearVaultSnapshot,
  formatHkTaxYearLabel,
  getCurrentHkTaxYearStart,
  HK_TAX_LIMITS,
  type HkTaxVaultAutoScan,
} from '../../lib/hk-tax-estimator';
import { loadVault } from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd } from '../../lib/privacy';
import { PrivacyAmountInput } from '../PrivacyAmountInput';

interface SettingsHkTaxPanelProps {
  hideAmounts: boolean;
  showToast: (msg: string) => void;
  setError: (msg: string | null) => void;
  onFundCreated: () => void;
}

function parseSafeCents(raw: string): number {
  const clean = raw.trim();
  if (!clean) return 0;
  try {
    return Math.max(0, parseHkdStringToCents(clean));
  } catch {
    return 0;
  }
}

export function SettingsHkTaxPanel({
  hideAmounts,
  showToast,
  setError,
  onFundCreated,
}: SettingsHkTaxPanelProps) {
  const defaultYear = getCurrentHkTaxYearStart();
  const [taxYearStart, setTaxYearStart] = useState(defaultYear);
  const [scan, setScan] = useState<HkTaxVaultAutoScan | null>(null);

  const [incomeText, setIncomeText] = useState('360000');
  const [maritalStatus, setMaritalStatus] = useState<'single' | 'married'>('single');
  const [parentsCount, setParentsCount] = useState('0');
  const [childrenCount, setChildrenCount] = useState('0');
  const [mpfText, setMpfText] = useState('18000');
  const [vhisText, setVhisText] = useState('0');
  const [tvcText, setTvcText] = useState('0');
  const [rentText, setRentText] = useState('0');
  const [donationText, setDonationText] = useState('0');
  const [reductionText, setReductionText] = useState('1500');
  const [creatingFund, setCreatingFund] = useState(false);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      const snap = extractTaxYearVaultSnapshot(vault, taxYearStart);
      setScan(snap);
      if (snap.detectedIncomeCents > 0) {
        setIncomeText(centsToDecimalString(snap.detectedIncomeCents));
      }
      if (snap.detectedVhisCents > 0) {
        setVhisText(centsToDecimalString(snap.detectedVhisCents));
      }
      if (snap.detectedTvcQdapCents > 0) {
        setTvcText(centsToDecimalString(snap.detectedTvcQdapCents));
      }
      if (snap.detectedRentCents > 0) {
        setRentText(centsToDecimalString(snap.detectedRentCents));
      }
      if (snap.detectedDonationCents > 0) {
        setDonationText(centsToDecimalString(snap.detectedDonationCents));
      }
    });
    return () => {
      active = false;
    };
  }, [taxYearStart]);

  const result = useMemo(
    () =>
      calculateHkSalariesTax({
        annualIncomeCents: parseSafeCents(incomeText),
        maritalStatus,
        dependentParentsCount: Number(parentsCount) || 0,
        childrenCount: Number(childrenCount) || 0,
        mpfMandatoryCents: parseSafeCents(mpfText),
        vhisCents: parseSafeCents(vhisText),
        tvcQdapCents: parseSafeCents(tvcText),
        rentOrMortgageCents: parseSafeCents(rentText),
        donationsCents: parseSafeCents(donationText),
        taxReductionCapCents: parseSafeCents(reductionText),
      }),
    [
      incomeText,
      maritalStatus,
      parentsCount,
      childrenCount,
      mpfText,
      vhisText,
      tvcText,
      rentText,
      donationText,
      reductionText,
    ],
  );

  async function handleCreateTaxSinkingFund() {
    if (creatingFund || result.finalTaxCents <= 0) return;
    setCreatingFund(true);
    setError(null);
    try {
      const label = formatHkTaxYearLabel(taxYearStart);
      await api.createSinkingFund({
        name: `交稅儲備 ${label}`,
        icon: 'receipt',
        color: '#FF9500',
        targetAmountCents: result.finalTaxCents,
        currentAmountCents: 0,
        targetDate: `${taxYearStart + 2}-01-15`,
      });
      triggerHaptic('success');
      showToast(
        `已建立「交稅儲備 ${label}」儲蓄池（目標 ${displayHkd(result.finalTaxCents, hideAmounts)}）`,
      );
      onFundCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '建立交稅儲蓄池失敗');
    } finally {
      setCreatingFund(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 1. 估算結果 Hero 卡 */}
      <section className="ios-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
              <Calculator className="h-4.5 w-4.5" />
            </span>
            <div>
              <h3 className="text-[15px] font-bold text-[#1D1D1F] dark:text-white">
                香港薪俸稅與扣稅估算
              </h3>
              <p className="text-[11px] text-[#8E8E93]">
                自動對比累進稅率與兩級標準稅率（取較低者）
              </p>
            </div>
          </div>
          <select
            aria-label="選擇課稅年度"
            value={taxYearStart}
            onChange={(e) => setTaxYearStart(Number(e.target.value))}
            className="shrink-0 whitespace-nowrap rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-bold text-[#1D1D1F] outline-none dark:bg-[#2C2C2E] dark:text-white"
          >
            {[defaultYear, defaultYear - 1, defaultYear - 2].map((y) => (
              <option key={y} value={y}>
                {formatHkTaxYearLabel(y)}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-3.5 grid grid-cols-2 gap-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <div>
            <p className="text-[11px] text-[#8E8E93]">
              預計應繳稅款（{result.usedMethod === 'progressive' ? '累進稅率' : '標準稅率'}）
            </p>
            <p className="mt-0.5 text-[22px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {displayHkd(result.finalTaxCents, hideAmounts)}
            </p>
            <p className="text-[10px] tabular-nums text-[#8E8E93]">
              實際稅率 {result.effectiveRatePct}% · 邊際稅階 {result.marginalRatePct}%
            </p>
          </div>
          <div className="border-l border-black/[0.06] pl-3 dark:border-white/[0.08]">
            <p className="text-[11px] text-[#8E8E93]">建議每月預留稅款</p>
            <p className="mt-0.5 text-[22px] font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
              {displayHkd(result.monthlyReserveCents, hideAmounts, { hideZeroCents: true })}
            </p>
            <p className="text-[10px] tabular-nums text-[#8E8E93]">
              應課稅入息 {displayHkd(result.netChargeableIncomeCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
            </p>
          </div>
        </div>

        {result.potentialExtraTaxSavingCents > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-2xl bg-[#34C759]/12 px-3 py-2.5 text-[11px] leading-relaxed text-[#248A3D] dark:bg-[#30D158]/18 dark:text-[#30D158]">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              扣稅三寶慳稅空間：尚餘 TVC／年金額度{' '}
              <strong>{displayHkd(result.unusedTvcQdapCents, hideAmounts, { hideZeroCents: true })}</strong>
              、自願醫保額度{' '}
              <strong>{displayHkd(result.unusedVhisCents, hideAmounts, { hideZeroCents: true })}</strong>
              ，用盡最高可即時再慳稅{' '}
              <strong>{displayHkd(result.potentialExtraTaxSavingCents, hideAmounts, { hideZeroCents: true })}</strong>！
            </span>
          </div>
        )}

        {result.finalTaxCents > 0 && (
          <button
            type="button"
            disabled={creatingFund}
            onClick={() => void handleCreateTaxSinkingFund()}
            className="lf-accent-bg mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-[13px] py-2.5 text-[12px] font-semibold transition active:opacity-80 disabled:opacity-50"
          >
            <PiggyBank className="h-4 w-4" />
            {creatingFund
              ? '建立中...'
              : `一鍵建立「交稅儲備 ${formatHkTaxYearLabel(taxYearStart)}」儲蓄池`}
          </button>
        )}
      </section>

      {/* 2. 帳本自動偵測提示 */}
      {scan && (
        <div className="flex items-center justify-between gap-2 rounded-2xl bg-[#007AFF]/8 px-3.5 py-2.5 text-[11px] text-[#007AFF] dark:bg-[#0A84FF]/14 dark:text-[#64D2FF]">
          <span className="inline-flex items-center gap-1.5">
            <Receipt className="h-3.5 w-3.5 shrink-0" />
            帳本掃描（{scan.startDate} 至 {scan.endDate}）：找到 {scan.matchedIncomeCount} 筆收入（
            {displayHkd(scan.detectedIncomeCents, hideAmounts, { hideZeroCents: true })}）
          </span>
        </div>
      )}

      {/* 3. 入息、免稅額與扣稅項目輸入 */}
      <section className="ios-card space-y-3 p-4">
        <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
          入息與免稅額設定
        </h3>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              全年總入息 (HK$)
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={incomeText}
              onChange={(e) => setIncomeText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-bold tabular-nums text-[#1D1D1F] outline-none focus:border-[#007AFF] focus:bg-white dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              婚姻狀況（免稅額）
            </label>
            <select
              value={maritalStatus}
              onChange={(e) => setMaritalStatus(e.target.value as 'single' | 'married')}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-2.5 py-2 text-xs font-semibold text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            >
              <option value="single">單身 ($132,000)</option>
              <option value="married">已婚合併 ($264,000)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              供養父母人數 ($50k/位)
            </label>
            <input
              type="number"
              min={0}
              max={4}
              value={parentsCount}
              onChange={(e) => setParentsCount(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              子女名額 ($130k/名)
            </label>
            <input
              type="number"
              min={0}
              max={9}
              value={childrenCount}
              onChange={(e) => setChildrenCount(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-2 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
        </div>

        <h4 className="pt-1 text-[12px] font-bold text-[#6E6E73] dark:text-[#AEAEB2]">
          法定扣稅項目（可於記帳加 #自願醫保 #年金 #租金 #捐款 自動彙總）
        </h4>
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-[10px] text-[#8E8E93]">
              強積金強制供款（上限 $18,000）
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={mpfText}
              onChange={(e) => setMpfText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-[#8E8E93]">
              自願醫保 VHIS（上限 $8,000）
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={vhisText}
              onChange={(e) => setVhisText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-[#8E8E93]">
              TVC／扣稅年金（上限 $60,000）
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={tvcText}
              onChange={(e) => setTvcText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-[#8E8E93]">
              住宅租金／居所貸款（上限 $100k）
            </label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={rentText}
              onChange={(e) => setRentText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-[#8E8E93]">認可慈善捐款</label>
            <PrivacyAmountInput
              hideAmounts={hideAmounts}
              type="text"
              inputMode="decimal"
              value={donationText}
              onChange={(e) => setDonationText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] text-[#8E8E93]">
              預算案退稅上限（參考 ${HK_TAX_LIMITS.DEFAULT_REDUCTION_CAP_CENTS / 100}）
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={reductionText}
              onChange={(e) => setReductionText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white"
            />
          </div>
        </div>

        <p className="text-[10px] leading-relaxed text-[#8E8E93]">
          免責聲明：本估算僅依據香港稅務局現行累進稅率及兩級標準稅率作個人財務預算參考，最終應繳稅額以香港稅務局評稅通知書為準。
        </p>
      </section>
    </div>
  );
}

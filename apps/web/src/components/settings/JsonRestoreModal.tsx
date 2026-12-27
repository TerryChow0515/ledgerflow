import { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileJson, Upload, X } from 'lucide-react';
import {
  formatHkDateTime,
  type BackupRestorePreviewDto,
} from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { displayHkd, usePrivacyMode } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';

interface JsonRestoreModalProps {
  open: boolean;
  onClose: () => void;
  onRestored?: () => void;
  onSuccessToast?: (message: string) => void;
}

export function JsonRestoreModal({
  open,
  onClose,
  onRestored,
  onSuccessToast,
}: JsonRestoreModalProps) {
  const [hideAmounts] = usePrivacyMode();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [parsedPayload, setParsedPayload] = useState<unknown>(null);
  const [preview, setPreview] = useState<BackupRestorePreviewDto | null>(null);
  const [confirmedOverwrite, setConfirmedOverwrite] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function resetState() {
    setFileName('');
    setParsedPayload(null);
    setPreview(null);
    setConfirmedOverwrite(false);
    setPreviewing(false);
    setCommitting(false);
    setError(null);
  }

  function handleClose() {
    if (committing) return;
    resetState();
    onClose();
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setPreview(null);
    setParsedPayload(null);
    setConfirmedOverwrite(false);
    setFileName(file.name);
    setPreviewing(true);

    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('JSON 檔案格式錯誤，無法解析內容');
      }

      const previewRes = await api.previewJsonRestore(parsed);
      setParsedPayload(parsed);
      setPreview(previewRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : '備份檔案驗證失敗');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCommitRestore() {
    if (!parsedPayload || !preview || !confirmedOverwrite || committing) return;
    setError(null);
    setCommitting(true);
    try {
      const res = await api.commitJsonRestore(parsedPayload);
      onRestored?.();
      onSuccessToast?.(`已成功還原完整備份（共 ${res.counts.entries} 筆分錄）`);
      resetState();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '還原失敗，所有資料已自動回復至原狀');
    } finally {
      setCommitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={handleClose}
      ariaLabel="從 JSON 備份還原資料"
      panelClassName="flex max-h-[90dvh] flex-col overflow-hidden p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-3 flex shrink-0 items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
            <FileJson className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-[16px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              JSON 備份一鍵還原
            </h3>
            <p className="text-[11px] text-[#8E8E93]">支援完整備份（scope=all）原子級覆蓋還原</p>
          </div>
        </div>
        <button
          type="button"
          disabled={committing}
          onClick={handleClose}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#767680]/12 text-[#6E6E73] active:scale-95 disabled:opacity-40 dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
          aria-label="關閉"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto pr-0.5">
        <div className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => void handleFileSelected(e)}
          />
          <button
            type="button"
            disabled={previewing || committing}
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#007AFF]/40 bg-[#007AFF]/[0.04] px-4 py-5 text-center transition active:scale-[0.99] disabled:opacity-50 dark:border-[#0A84FF]/45 dark:bg-[#0A84FF]/[0.08]"
          >
            <Upload className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
            <span className="text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
              {previewing
                ? '正在驗證備份檔案與複式帳簿平衡...'
                : fileName
                  ? `已選擇：${fileName}（點擊更換）`
                  : '選擇 LedgerFlow 完整 JSON 備份檔 (.json)'}
            </span>
            <span className="text-[11px] text-[#8E8E93]">
              系統會先驗證外鍵與複式平衡並顯示預覽，確認後才執行還原
            </span>
          </button>
        </div>

        {error && (
          <div className="rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
            {error}
          </div>
        )}

        {preview && (
          <div className="space-y-3 animate-fade-in">
            <div className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#34C759] dark:text-[#30D158]">
                  <CheckCircle2 className="h-4 w-4" />
                  檔案格式與複式平衡驗證通過
                </span>
                <span className="rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]">
                  v{preview.version}
                </span>
              </div>

              <div className="space-y-1.5 text-[12px] text-[#6E6E73] dark:text-[#98989D]">
                <div className="flex justify-between">
                  <span>備份匯出時間</span>
                  <span className="font-medium tabular-nums text-[#1D1D1F] dark:text-white">
                    {formatHkDateTime(preview.exportedAt)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>交易日期範圍</span>
                  <span className="font-medium tabular-nums text-[#1D1D1F] dark:text-white">
                    {preview.dateRange.earliest && preview.dateRange.latest
                      ? `${preview.dateRange.earliest.slice(0, 10)} 至 ${preview.dateRange.latest.slice(0, 10)}`
                      : '無交易紀錄'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>快照流動資產</span>
                  <span className="font-semibold tabular-nums text-[#34C759] dark:text-[#30D158]">
                    {displayHkd(preview.totalLiquidAssetsCents, hideAmounts)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>快照未還卡數</span>
                  <span className="font-semibold tabular-nums text-[#FF3B30] dark:text-[#FF453A]">
                    {displayHkd(preview.totalCreditDebtCents, hideAmounts)}
                  </span>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-4 gap-1.5 border-t border-black/[0.06] pt-3 text-center dark:border-white/[0.08]">
                {[
                  { label: '交易分錄', value: preview.counts.entries },
                  { label: '帳戶分類', value: preview.counts.accounts },
                  { label: '儲蓄罐', value: preview.counts.sinkingFunds },
                  { label: '商戶規則', value: preview.counts.merchantRules },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded-xl bg-[#F2F2F7] px-2 py-2 dark:bg-[#1C1C1E]"
                  >
                    <p className="text-[15px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                      {item.value}
                    </p>
                    <p className="text-[10px] text-[#8E8E93]">{item.label}</p>
                  </div>
                ))}
              </div>

              <p className="mt-2.5 text-[11px] text-[#8E8E93]">
                將取代目前現有資料：{preview.currentCounts.accounts} 個帳戶、
                {preview.currentCounts.entries} 筆分錄、{preview.currentCounts.sinkingFunds} 個儲蓄罐。
              </p>
            </div>

            <div className="rounded-2xl bg-[#FF3B30]/10 p-3.5 text-[12px] text-[#D70015] dark:bg-[#FF453A]/15 dark:text-[#FF453A]">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-bold">高風險操作警告：全量覆蓋還原</p>
                  <p className="mt-0.5 leading-relaxed opacity-90">
                    執行後會清空並原子性替換目前資料庫所有帳戶、交易分錄、預算、規則與儲蓄罐。若中途發生任何錯誤將自動全部回滾。
                  </p>
                </div>
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-2xl bg-white px-3.5 py-3 text-[12px] font-semibold text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E] dark:text-white">
              <input
                type="checkbox"
                checked={confirmedOverwrite}
                onChange={(e) => setConfirmedOverwrite(e.target.checked)}
                className="h-4 w-4 accent-[#FF3B30]"
              />
              <span>我已核對備份摘要，確認覆蓋並還原全部資料</span>
            </label>

            <button
              type="button"
              disabled={!confirmedOverwrite || committing}
              onClick={() => void handleCommitRestore()}
              className="w-full rounded-[14px] bg-[#FF3B30] py-3 text-[14px] font-semibold text-white transition active:opacity-80 disabled:opacity-40 dark:bg-[#FF453A]"
            >
              {committing ? '正在原子性寫入還原...' : '確認覆蓋並還原全部資料'}
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}

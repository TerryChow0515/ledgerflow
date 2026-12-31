import { Camera, ChevronRight, FileSpreadsheet, FileText, Mail, MessageSquareText, Upload, X } from 'lucide-react';
import { ModalSheet } from './ModalSheet';

export interface UnifiedImportHubModalProps {
  open: boolean;
  onClose: () => void;
  onOpenPdfImport?: () => void;
  onOpenCsvImport?: () => void;
  onOpenSmsImport?: () => void;
  onOpenGmailImport?: () => void;
  onOpenScreenshotSetup?: () => void;
}

export function UnifiedImportHubModal({
  open,
  onClose,
  onOpenPdfImport,
  onOpenCsvImport,
  onOpenSmsImport,
  onOpenGmailImport,
  onOpenScreenshotSetup,
}: UnifiedImportHubModalProps) {
  const options: Array<{
    key: string;
    title: string;
    desc: string;
    icon: typeof FileText;
    iconCls: string;
    action: () => void;
  }> = [];

  if (onOpenPdfImport) {
    options.push({
      key: 'pdf',
      title: 'PDF 銀行／信用卡月結單',
      desc: '本機免費解析整份月結單，自動分類與去重',
      icon: FileText,
      iconCls: 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]',
      action: () => {
        onClose();
        onOpenPdfImport();
      },
    });
  }
  if (onOpenCsvImport) {
    options.push({
      key: 'csv',
      title: '銀行 / 電子錢包 CSV 帳單',
      desc: '批次匯入滙豐、中銀、AlipayHK、PayMe 匯出檔',
      icon: FileSpreadsheet,
      iconCls: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/22 dark:text-[#30D158]',
      action: () => {
        onClose();
        onOpenCsvImport();
      },
    });
  }
  if (onOpenSmsImport) {
    options.push({
      key: 'sms',
      title: '銀行 SMS / 付款通知短訊',
      desc: '貼上或批次匯入短訊（OTP 驗證碼自動攔截略過）',
      icon: MessageSquareText,
      iconCls: 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]',
      action: () => {
        onClose();
        onOpenSmsImport();
      },
    });
  }
  if (onOpenGmailImport) {
    options.push({
      key: 'gmail',
      title: 'Gmail 交易通知電郵',
      desc: '自動掃描銀行／錢包交易電郵通知並匯入',
      icon: Mail,
      iconCls: 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]',
      action: () => {
        onClose();
        onOpenGmailImport();
      },
    });
  }
  if (onOpenScreenshotSetup) {
    options.push({
      key: 'screenshot',
      title: '截圖一鍵開戶／對齊餘額',
      desc: '拍銀行 App 餘額頁或貼上文字，快速開戶校準',
      icon: Camera,
      iconCls: 'bg-[#5AC8FA]/18 text-[#007AFF] dark:bg-[#64D2FF]/20 dark:text-[#64D2FF]',
      action: () => {
        onClose();
        onOpenScreenshotSetup();
      },
    });
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="統一匯入帳單與紀錄"
      panelClassName="max-h-[85dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="lf-accent-soft flex h-8 w-8 shrink-0 items-center justify-center rounded-xl">
            <Upload className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-[16px] font-bold text-[#1D1D1F] dark:text-white">
              匯入帳單與紀錄
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              揀選你手頭上的帳單來源，本機自動去重入帳
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉匯入選單"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-2">
        {options.map((opt) => {
          const Icon = opt.icon;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={opt.action}
              className="flex w-full items-center justify-between gap-3 rounded-2xl border border-black/[0.06] bg-[#F2F2F7]/75 px-3.5 py-3 text-left transition active:scale-[0.99] dark:border-white/[0.08] dark:bg-[#2C2C2E]"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${opt.iconCls}`}
                >
                  <Icon className="h-4.5 w-4.5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-semibold text-[#1D1D1F] dark:text-white">
                    {opt.title}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">{opt.desc}</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC] dark:text-[#636366]" />
            </button>
          );
        })}
      </div>
    </ModalSheet>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Camera, Eye, EyeOff, X } from 'lucide-react';
import { api } from '../../lib/api';
import { compressReceiptImage } from '../../lib/image';
import { captureReceiptNativeFile, isNativeApp } from '../../lib/native';
import { usePrivacyMode } from '../../lib/privacy';

interface EntryReceiptSectionProps {
  receiptKey: string | null;
  onChangeReceiptKey: (nextKey: string | null) => void;
  onOpenLightbox: () => void;
  onError: (msg: string | null) => void;
}

function useReceiptImageSrc(receiptKey: string | null): {
  src: string | null;
  loadError: boolean;
} {
  const [src, setSrc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!receiptKey) {
      setSrc(null);
      setLoadError(false);
      return;
    }
    let active = true;
    setLoadError(false);
    api
      .resolveReceiptImageSrc(receiptKey)
      .then((resolved) => {
        if (active) setSrc(resolved);
      })
      .catch(() => {
        if (active) setLoadError(true);
      });
    return () => {
      active = false;
    };
  }, [receiptKey]);

  return { src, loadError };
}

export function EntryReceiptSection({
  receiptKey,
  onChangeReceiptKey,
  onOpenLightbox,
  onError,
}: EntryReceiptSectionProps) {
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [revealImage, setRevealImage] = useState(false);
  const [hideAmounts] = usePrivacyMode();
  const receiptFileRef = useRef<HTMLInputElement | null>(null);
  const { src, loadError } = useReceiptImageSrc(receiptKey);
  const shouldBlur = hideAmounts && !revealImage;

  useEffect(() => {
    if (!hideAmounts) setRevealImage(false);
  }, [hideAmounts]);

  async function handleFileUpload(file: File) {
    onError(null);
    setUploadingReceipt(true);
    try {
      const compressed = await compressReceiptImage(file);
      const res = await api.uploadReceipt(compressed);
      onChangeReceiptKey(res.receiptKey);
    } catch (err) {
      onError(err instanceof Error ? err.message : '上傳收據圖片失敗');
    } finally {
      setUploadingReceipt(false);
    }
  }

  async function handleTriggerUpload() {
    if (isNativeApp()) {
      onError(null);
      try {
        const nativeFile = await captureReceiptNativeFile();
        if (nativeFile) {
          await handleFileUpload(nativeFile);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (!msg.toLowerCase().includes('cancel')) {
          onError(msg || '無法開啟原生相機');
        }
      }
      return;
    }
    receiptFileRef.current?.click();
  }

  return (
    <div className="rounded-2xl bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:bg-[#2C2C2E]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#1D1D1F] dark:text-white">
          <Camera className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
          <span>收據圖片</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={uploadingReceipt}
            onClick={() => void handleTriggerUpload()}
            className="rounded-full bg-[#007AFF]/10 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] active:opacity-70 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
          >
            {uploadingReceipt ? '上傳中...' : receiptKey ? '更換圖片' : '影相 / 上傳'}
          </button>
          {receiptKey && (
            <button
              type="button"
              onClick={() => onChangeReceiptKey(null)}
              className="rounded-full bg-[#FF3B30]/10 px-2.5 py-1 text-[11px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]"
            >
              移除
            </button>
          )}
        </div>
        <input
          ref={receiptFileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            await handleFileUpload(file);
          }}
        />
      </div>

      {receiptKey && (
        <button
          type="button"
          onClick={onOpenLightbox}
          className="mt-2.5 block w-full overflow-hidden rounded-xl bg-[#F2F2F7] dark:bg-black/40"
        >
          {loadError ? (
            <p className="py-6 text-center text-[12px] text-[#FF3B30] dark:text-[#FF453A]">
              收據圖片載入失敗，請檢查連線後重試
            </p>
          ) : src ? (
            <img
              src={src}
              alt="交易收據"
              className={`max-h-48 w-full object-contain transition-[filter] duration-150 ${shouldBlur ? 'blur-md' : ''}`}
            />
          ) : (
            <div className="h-32 animate-pulse bg-black/5 dark:bg-white/10" />
          )}
          <p className="py-1 text-center text-[10px] font-medium text-[#8E8E93]">
            {shouldBlur ? '隱藏模式已模糊 · 點擊放大檢視收據' : '點擊放大檢視收據'}
          </p>
        </button>
      )}
      {receiptKey && hideAmounts && (
        <button
          type="button"
          onClick={() => setRevealImage((v) => !v)}
          className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-[#007AFF]/10 px-2.5 py-1 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
        >
          {revealImage ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          {revealImage ? '重新模糊原圖' : '點擊暫時檢視原圖'}
        </button>
      )}
    </div>
  );
}

interface ReceiptLightboxProps {
  receiptKey: string;
  onClose: () => void;
}

export function ReceiptLightbox({ receiptKey, onClose }: ReceiptLightboxProps) {
  const { src, loadError } = useReceiptImageSrc(receiptKey);
  const [hideAmounts] = usePrivacyMode();
  const [revealLightbox, setRevealLightbox] = useState(false);
  const shouldBlur = hideAmounts && !revealLightbox;

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/90 p-4 animate-fade-in"
    >
      {hideAmounts && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setRevealLightbox((v) => !v);
          }}
          className="absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-xs font-semibold text-white"
        >
          {revealLightbox ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          {revealLightbox ? '重新模糊' : '暫時顯示原圖'}
        </button>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white"
        aria-label="關閉預覽"
      >
        <X className="h-5 w-5" />
      </button>
      {loadError ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className="rounded-2xl bg-[#1C1C1E] px-5 py-4 text-sm text-white"
        >
          無法載入收據圖片，請確認網路連線。
        </div>
      ) : src ? (
        <img
          src={src}
          alt="交易收據全螢幕預覽"
          onClick={(e) => e.stopPropagation()}
          className={`max-h-[88dvh] max-w-full rounded-2xl object-contain transition-[filter] duration-150 ${shouldBlur ? 'blur-md' : ''}`}
        />
      ) : (
        <div className="text-sm text-white/75">載入收據圖片中...</div>
      )}
    </div>
  );
}

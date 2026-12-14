import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModalSheetProps {
  open: boolean;
  onClose: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  align?: 'bottom-center' | 'center';
  panelClassName?: string;
  showHandle?: boolean;
  children: ReactNode;
  overlayChildren?: ReactNode;
}

export function ModalSheet({
  open,
  onClose,
  ariaLabel,
  ariaLabelledBy,
  closeOnEscape = true,
  closeOnBackdrop = true,
  align = 'bottom-center',
  panelClassName = '',
  showHandle = true,
  children,
  overlayChildren,
}: ModalSheetProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !closeOnEscape) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, closeOnEscape, onClose]);

  if (!open) return null;

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) {
          onClose();
        }
      }}
      className={`fixed inset-0 z-[80] flex justify-center bg-black/45 backdrop-blur-xs animate-fade-in ${
        align === 'center' ? 'items-center p-4' : 'items-end sm:items-center'
      }`}
    >
      <div
        className={`w-full max-w-md bg-[#F2F2F7] shadow-2xl animate-sheet-up dark:bg-[#1C1C1E] ${
          align === 'center' ? 'rounded-[28px]' : 'rounded-t-[28px] sm:rounded-[28px]'
        } ${panelClassName}`}
      >
        {showHandle && align !== 'center' && (
          <div className="mx-auto mt-2.5 h-[5px] w-9 shrink-0 rounded-full bg-[#3C3C43]/25 dark:bg-white/25 sm:hidden" />
        )}
        {children}
      </div>
      {overlayChildren}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}

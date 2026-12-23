import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { triggerHaptic } from '../lib/native';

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

const DISMISS_DISTANCE_PX = 90;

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
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ y: number; ts: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setDragOffsetY(0);
      setIsDragging(false);
      dragStartRef.current = null;
      return;
    }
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

  const canSwipeDismiss = showHandle && align !== 'center';

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!canSwipeDismiss || e.touches.length !== 1) return;
    dragStartRef.current = { y: e.touches[0]!.clientY, ts: Date.now() };
    setIsDragging(true);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const dy = Math.max(0, e.touches[0]!.clientY - start.y);
    setDragOffsetY(Math.min(280, dy));
  };

  const handleTouchEnd = () => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    setIsDragging(false);
    if (!start) return;
    const elapsed = Math.max(1, Date.now() - start.ts);
    const velocity = dragOffsetY / elapsed; // px/ms
    if (dragOffsetY >= DISMISS_DISTANCE_PX || (dragOffsetY >= 42 && velocity > 0.45)) {
      triggerHaptic('light');
      setDragOffsetY(0);
      onClose();
    } else {
      setDragOffsetY(0);
    }
  };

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
        style={
          dragOffsetY > 0
            ? {
                transform: `translateY(${dragOffsetY}px)`,
                transition: isDragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
              }
            : {
                transition: isDragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
              }
        }
        className={`w-full max-w-md bg-[#F2F2F7] shadow-2xl animate-sheet-up dark:bg-[#1C1C1E] ${
          align === 'center' ? 'rounded-[28px]' : 'rounded-t-[28px] sm:rounded-[28px]'
        } ${panelClassName}`}
      >
        {canSwipeDismiss && (
          <div
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            aria-label="向下拖動關閉視窗"
            className="flex w-full shrink-0 touch-none justify-center pb-1.5 pt-2.5 sm:hidden"
          >
            <div className="h-[5px] w-10 rounded-full bg-[#3C3C43]/28 dark:bg-white/28" />
          </div>
        )}
        {children}
      </div>
      {overlayChildren}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}

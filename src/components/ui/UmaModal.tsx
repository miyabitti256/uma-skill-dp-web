import { ReactNode, useEffect } from 'react';
import { UmaButton } from './UmaButton.tsx';
import { UmaWindow } from './UmaWindow.tsx';

interface UmaModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  titleId: string;
  maxWidthClass?: string;
  children: ReactNode;
}

/**
 * ウマ娘風ウィンドウ枠を用いた共通モーダルシェル。
 */
export function UmaModal({
  isOpen,
  onClose,
  title,
  titleId,
  maxWidthClass = 'max-w-lg',
  children,
}: UmaModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-3"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div className={`w-full ${maxWidthClass}`} onClick={(e) => e.stopPropagation()}>
        <UmaWindow
          barVariant="dialog"
          title={title}
          titleId={titleId}
          rightSlot={<UmaButton variant="close" onClick={onClose} aria-label="モーダルを閉じる" />}
          className="shadow-2xl"
          bodyClassName="p-3.5 space-y-2.5 text-xs text-[#794016] leading-relaxed"
        >
          {children}

          <div className="flex justify-center pt-1">
            <UmaButton variant="green" size="md" onClick={onClose}>
              閉じる
            </UmaButton>
          </div>
        </UmaWindow>
      </div>
    </div>
  );
}

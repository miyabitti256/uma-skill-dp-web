import { useEffect } from 'react';

interface UsageModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * index.html 内の静的 <dialog id="usage-dialog"> を制御するモーダルコントローラ。
 * Why native <dialog> in index.html: 3カラム一画面レイアウトを崩さずに、
 * 初期HTMLへ使い方・対応機能・FAQ・関連リンクを含めて検索エンジンからも読めるようにするため。
 */
export function UsageModal({ isOpen, onClose }: UsageModalProps) {
  useEffect(() => {
    const dialog = document.getElementById('usage-dialog') as HTMLDialogElement | null;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };

    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target === dialog || target?.closest('[data-close-usage-dialog]')) {
        onClose();
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('click', handleClick);

    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('click', handleClick);
    };
  }, [onClose]);

  useEffect(() => {
    const dialog = document.getElementById('usage-dialog') as HTMLDialogElement | null;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  return null;
}

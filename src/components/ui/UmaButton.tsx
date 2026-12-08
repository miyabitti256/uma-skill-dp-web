import { ButtonHTMLAttributes, useId } from 'react';
import { Plus } from 'lucide-react';

export type UmaButtonVariant = 'white' | 'green' | 'pink' | 'plus' | 'close';
export type UmaButtonSize = 'xs' | 'sm' | 'md';

const SIZE_CLASSES: Record<UmaButtonSize, string> = {
  xs: 'px-2 py-0.5 text-[10px]',
  sm: 'px-3 py-1 text-xs',
  md: 'px-7 py-1.5 text-xs',
};

const VARIANT_CLASSES: Record<'white' | 'green' | 'pink', string> = {
  white: 'uma-btn-white',
  green: 'uma-btn-green',
  pink: 'uma-btn-pink',
};

/**
 * 3D 光沢ボタンのクラス名を組み立てる（リンクカード等の流用向け）。
 */
export function umaButtonClassName(
  variant: 'white' | 'green' | 'pink' = 'white',
  size: UmaButtonSize = 'sm',
  extraClassName = ''
): string {
  return `uma-btn-3d ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${extraClassName}`.trim();
}

interface UmaButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: UmaButtonVariant;
  size?: UmaButtonSize;
}

/**
 * ウマ娘 UI の 3D 光沢ボタン・[+] ボタン・丸型クローズボタン。
 */
export function UmaButton({
  variant = 'white',
  size = 'sm',
  type = 'button',
  className = '',
  children,
  ...rest
}: UmaButtonProps) {
  const closeGradId = useId();

  if (variant === 'close') {
    return (
      <button
        type={type}
        className={`uma-btn-close ${className}`.trim()}
        {...rest}
      >
        <svg viewBox="0 0 100 100" className="w-[17px] h-[17px]" aria-hidden="true">
          <defs>
            <linearGradient id={closeGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f77942" />
              <stop offset="50%" stopColor="#ef5e4c" />
              <stop offset="100%" stopColor="#e32f52" />
            </linearGradient>
          </defs>
          <path
            d="M24 24 L76 76 M76 24 L24 76"
            stroke="#de244a"
            strokeWidth="23"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M24 24 L76 76 M76 24 L24 76"
            stroke={`url(#${closeGradId})`}
            strokeWidth="16.5"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      </button>
    );
  }

  if (variant === 'plus') {
    return (
      <button
        type={type}
        className={`uma-btn-plus shrink-0 ${className}`.trim()}
        {...rest}
      >
        {children ?? <Plus className="w-4 h-4 stroke-[3.5]" />}
      </button>
    );
  }

  return (
    <button
      type={type}
      className={umaButtonClassName(variant, size, className)}
      {...rest}
    >
      <span className="inline-flex items-center justify-center gap-1">{children}</span>
    </button>
  );
}

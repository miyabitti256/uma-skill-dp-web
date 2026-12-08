import { ReactNode } from 'react';

export interface UmaTabOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  testId?: string;
}

interface UmaTabsProps<T extends string> {
  options: ReadonlyArray<UmaTabOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  variant?: 'pill' | 'compact';
  role?: 'group' | 'tablist';
  ariaLabel?: string;
  fullWidth?: boolean;
  className?: string;
}

/**
 * 選択切替時に外枠寸法が 1px も変化しない立体タブストリップ。
 */
export function UmaTabs<T extends string>({
  options,
  value,
  onChange,
  size,
  variant = 'pill',
  role = 'group',
  ariaLabel,
  fullWidth = false,
  className = '',
}: UmaTabsProps<T>) {
  const effectiveSize = size ?? (variant === 'compact' ? 'sm' : 'md');
  const isTablist = role === 'tablist';

  const stripClass =
    variant === 'compact'
      ? `uma-tab-strip-compact ${fullWidth ? 'w-full' : 'shrink-0'} ${className}`.trim()
      : `uma-tab-strip grid-flow-col auto-cols-fr ${fullWidth ? 'w-full' : ''} ${className}`.trim();

  const btnBaseClass =
    variant === 'compact'
      ? `uma-tab-btn-compact ${effectiveSize === 'md' ? 'uma-tab-btn-md' : ''} flex items-center justify-center gap-0.5`
      : `uma-tab-btn ${effectiveSize === 'sm' ? 'uma-tab-btn-sm' : ''}`;

  return (
    <div role={role} aria-label={ariaLabel} className={stripClass}>
      {options.map((opt) => {
        const isActive = opt.value === value;
        const ariaState = isTablist
          ? { 'aria-selected': isActive }
          : { 'aria-pressed': isActive };

        return (
          <button
            key={opt.value}
            type="button"
            role={isTablist ? 'tab' : undefined}
            {...ariaState}
            data-testid={opt.testId}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={btnBaseClass.trim()}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

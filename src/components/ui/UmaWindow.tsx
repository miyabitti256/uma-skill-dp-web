import { ReactNode } from 'react';

export type UmaBarVariant = 'sub' | 'pinkSub' | 'dialog';

interface UmaSectionBarProps {
  title: ReactNode;
  variant?: 'sub' | 'pinkSub';
  rightSlot?: ReactNode;
  className?: string;
}

/**
 * 左揃えのセクション見出しバー（右端斜めカット + // ストライプ）。
 */
export function UmaSectionBar({
  title,
  variant = 'sub',
  rightSlot,
  className = '',
}: UmaSectionBarProps) {
  const barClasses =
    variant === 'pinkSub' ? 'uma-bar-sub uma-bar-pink-sub' : 'uma-bar-sub';

  return (
    <div className={`${barClasses} ${className}`.trim()}>
      <div className="flex items-center gap-1.5 min-w-0">{title}</div>
      {rightSlot && <div className="flex items-center gap-1.5 shrink-0">{rightSlot}</div>}
    </div>
  );
}

interface UmaWindowProps {
  barVariant?: UmaBarVariant;
  title?: ReactNode;
  titleId?: string;
  rightSlot?: ReactNode;
  className?: string;
  bodyClassName?: string;
  testId?: string;
  children: ReactNode;
}

/**
 * ウマ娘風ウィンドウ枠と専用ヘッダーバーの共通コンテナ。
 * dialog は中央揃え＋左格子バー、sub / pinkSub は左揃え＋右 // バーを適用する。
 */
export function UmaWindow({
  barVariant = 'sub',
  title,
  titleId,
  rightSlot,
  className = '',
  bodyClassName = '',
  testId,
  children,
}: UmaWindowProps) {
  if (barVariant === 'dialog') {
    return (
      <div data-testid={testId} className={`uma-window ${className}`.trim()}>
        {title !== undefined && (
          <div className="uma-dialog-bar">
            <h2 id={titleId} className="text-sm font-black text-center">
              {title}
            </h2>
            {rightSlot}
          </div>
        )}
        <div className={`uma-window-body ${bodyClassName}`.trim()}>{children}</div>
      </div>
    );
  }

  return (
    <section data-testid={testId} className={`uma-window ${className}`.trim()}>
      <div className={`uma-window-body ${bodyClassName}`.trim()}>
        {title !== undefined && (
          <UmaSectionBar title={title} variant={barVariant} rightSlot={rightSlot} />
        )}
        {children}
      </div>
    </section>
  );
}

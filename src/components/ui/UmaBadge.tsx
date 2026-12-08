import { ReactNode } from 'react';
import { AptitudeRank } from '../../types/recognition.ts';

export type UmaBadgeVariant = 'acquired' | 'evo' | 'evoReady' | 'status' | 'info' | 'kind';
export type UmaBadgeTone = 'green' | 'blue' | 'pink' | 'amber' | 'gray' | 'brown';

const TONE_CLASSES: Record<UmaBadgeTone, { box: string; dot: string }> = {
  green: {
    box: 'bg-[#f1fbe8] text-[#3c8604] border-[#76c30f]',
    dot: 'bg-[#64c112]',
  },
  blue: {
    box: 'bg-[#edf7ff] text-[#0369a1] border-[#60a5fa]',
    dot: 'bg-[#0ea5e9]',
  },
  pink: {
    box: 'bg-[#fdf2f8] text-[#be185d] border-[#f472b6]',
    dot: 'bg-[#ec4899]',
  },
  amber: {
    box: 'bg-[#fffbeb] text-[#b45309] border-[#f59e0b]',
    dot: 'bg-[#f59e0b]',
  },
  gray: {
    box: 'bg-[#f4f3f1] text-[#8b6a52] border-[#c6c3cc]',
    dot: 'bg-[#9ca3af]',
  },
  brown: {
    box: 'bg-white/95 text-[#794016] border-[#d6d3dc]',
    dot: 'bg-[#794016]',
  },
};

interface UmaBadgeProps {
  variant: UmaBadgeVariant;
  tone?: UmaBadgeTone;
  dot?: boolean;
  title?: string;
  className?: string;
  children: ReactNode;
}

/**
 * 獲得済・進化・ステータス・更新種別などの共通バッジ。
 */
export function UmaBadge({
  variant,
  tone = 'green',
  dot = false,
  title,
  className = '',
  children,
}: UmaBadgeProps) {
  if (variant === 'acquired') {
    return <span className={`uma-get-badge shrink-0 ${className}`.trim()}>{children}</span>;
  }
  if (variant === 'evo') {
    return <span className={`uma-evo-badge shrink-0 ${className}`.trim()}>{children}</span>;
  }
  if (variant === 'evoReady') {
    return <span className={`uma-evo-cond-badge shrink-0 ${className}`.trim()}>{children}</span>;
  }

  const toneStyle = TONE_CLASSES[tone];
  const baseClass =
    variant === 'status'
      ? 'px-2.5 py-0.5 rounded-lg border-2 font-bold inline-flex items-center gap-1.5 shadow-[0_2px_0_rgba(57,105,0,0.16)]'
      : variant === 'kind'
      ? 'px-1.5 py-0.5 rounded border text-[10px] font-extrabold leading-none inline-flex items-center'
      : 'px-1.5 py-0.5 rounded-full border text-[10px] font-extrabold leading-none inline-flex items-center';

  return (
    <span title={title} className={`${baseClass} ${toneStyle.box} ${className}`.trim()}>
      {dot && <span className={`w-2 h-2 rounded-full shrink-0 ${toneStyle.dot}`} />}
      {children}
    </span>
  );
}

interface UmaRankBadgeProps {
  rank: AptitudeRank;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * 2層メタリック描画による適性ランクバッジ (S〜G)。
 */
export function UmaRankBadge({ rank, size = 'sm', className = '' }: UmaRankBadgeProps) {
  return (
    <>
      <span
        className={`uma-rank-glyph ${size === 'sm' ? 'uma-rank-sm' : ''} uma-rank-${rank} ${className}`.trim()}
        data-r={rank}
        aria-hidden="true"
      />
      <span className="sr-only">{rank}</span>
    </>
  );
}

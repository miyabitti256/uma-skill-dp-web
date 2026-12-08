import { ReactNode } from 'react';

export type UmaSkillTier = 'white' | 'gold' | 'rainbow' | 'evolved' | 'debuff';

interface TierStyle {
  cardClass: string;
  iconClass: string;
  dividerClass: string;
  iconLabel: string;
}

const TIER_STYLES: Record<UmaSkillTier, TierStyle> = {
  white: {
    cardClass: 'uma-skill-white',
    iconClass: 'uma-icon-frame-white',
    dividerClass: 'uma-divider-white',
    iconLabel: '白',
  },
  gold: {
    cardClass: 'uma-skill-gold',
    iconClass: 'uma-icon-frame-gold',
    dividerClass: 'uma-divider-gold',
    iconLabel: '金',
  },
  rainbow: {
    cardClass: 'uma-skill-rainbow',
    iconClass: 'uma-icon-frame-rainbow',
    dividerClass: 'uma-divider-rainbow',
    iconLabel: '固',
  },
  evolved: {
    cardClass: 'uma-skill-evolved',
    iconClass: 'uma-icon-frame-evolved',
    dividerClass: 'uma-divider-evolved',
    iconLabel: '進',
  },
  debuff: {
    cardClass: 'uma-skill-debuff',
    iconClass: 'uma-icon-frame-debuff',
    dividerClass: 'uma-divider-debuff',
    iconLabel: '×',
  },
};

/**
 * スキルのレアリティ・デバフ分類からカードティアを導出する。
 */
export function getSkillCardTier(skill: { rarity: number; gradeValue: number }): UmaSkillTier {
  if (skill.gradeValue < 0) return 'debuff';
  if (skill.rarity === 6) return 'evolved';
  if (skill.rarity >= 3) return 'rainbow';
  if (skill.rarity === 2) return 'gold';
  return 'white';
}

interface UmaSkillCardProps {
  tier: UmaSkillTier;
  dimmed?: boolean;
  grayedOut?: boolean;
  iconLabel?: string;
  header: ReactNode;
  footer?: ReactNode;
  rightSlot?: ReactNode;
  className?: string;
  testId?: string;
}

/**
 * 5種レアリティ帯（白 / 金 / 固有虹 / 進化桃 / デバフ紫）に対応した共通スキルカード。
 */
export function UmaSkillCard({
  tier,
  dimmed = false,
  grayedOut = false,
  iconLabel,
  header,
  footer,
  rightSlot,
  className = '',
  testId,
}: UmaSkillCardProps) {
  const style = TIER_STYLES[tier];
  const cardClass = grayedOut ? 'uma-skill-white uma-skill-grayed' : style.cardClass;
  const iconClass = grayedOut ? 'uma-icon-frame-gray' : style.iconClass;
  const dividerClass = grayedOut ? 'uma-divider-white' : style.dividerClass;

  return (
    <div
      data-testid={testId}
      className={`uma-skill-card flex items-center justify-between gap-2 text-xs ${cardClass} ${
        dimmed ? 'uma-skill-dimmed' : ''
      } ${className}`.trim()}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className={`uma-icon-frame ${iconClass} ${dimmed ? 'brightness-85' : ''}`.trim()}>
          {iconLabel ?? style.iconLabel}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">{header}</div>
          {footer && (
            <>
              <div className={`uma-skill-divider ${dividerClass}`} />
              <div className="uma-skill-desc">{footer}</div>
            </>
          )}
        </div>
      </div>

      {rightSlot && <div className="flex items-center gap-1 shrink-0">{rightSlot}</div>}
    </div>
  );
}

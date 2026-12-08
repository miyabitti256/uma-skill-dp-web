import type { DetectedSkillItem } from '../types/recognition.ts';

/**
 * Worker からの認識済みスキル配列を既存の UI 状態（ロック・除外・より新しい更新）を保ちつつマージする。
 */
export function mergeRecognizedSkills(
  prev: DetectedSkillItem[],
  incomingSkills: DetectedSkillItem[]
): DetectedSkillItem[] {
  const prevMap = new Map<number, DetectedSkillItem>();
  for (const p of prev) {
    prevMap.set(p.id, p);
  }

  let hasChanged = prev.length !== incomingSkills.length;
  const nextList: DetectedSkillItem[] = [];

  for (const s of incomingSkills) {
    const existing = prevMap.get(s.id);
    if (existing) {
      const isRefreshed = s.lastSeenTimestamp >= existing.lastSeenTimestamp;
      // Why honor manual overrides: ユーザーがUI上で手動変更した状態・SPが後続フレームの旧OCR値へ即座に巻き戻るのを防ぐ
      const nextState = existing.manualStateOverride
        ? existing.state
        : isRefreshed
          ? s.state
          : existing.state;
      const nextCost = existing.manualCostOverride
        ? existing.recognizedCost
        : isRefreshed
          ? s.recognizedCost
          : existing.recognizedCost;
      const nextCanEvolve = isRefreshed ? Boolean(s.canEvolve) : existing.canEvolve;
      const incomingBadge = s.hasEvoBadge ?? s.canEvolve;
      const prevBadge = existing.hasEvoBadge ?? existing.canEvolve;
      const nextHasEvoBadge = isRefreshed ? Boolean(incomingBadge) : prevBadge;
      const nextTs = isRefreshed ? s.lastSeenTimestamp : existing.lastSeenTimestamp;

      if (
        nextState !== existing.state ||
        nextCost !== existing.recognizedCost ||
        nextCanEvolve !== existing.canEvolve ||
        nextHasEvoBadge !== existing.hasEvoBadge
      ) {
        hasChanged = true;
      }
      if (
        nextState === existing.state &&
        nextCost === existing.recognizedCost &&
        nextCanEvolve === existing.canEvolve &&
        nextHasEvoBadge === existing.hasEvoBadge &&
        nextTs === existing.lastSeenTimestamp
      ) {
        nextList.push(existing);
      } else {
        nextList.push({
          ...existing,
          state: nextState,
          recognizedCost: nextCost,
          canEvolve: nextCanEvolve,
          hasEvoBadge: nextHasEvoBadge,
          lastSeenTimestamp: nextTs,
        });
      }
    } else {
      hasChanged = true;
      nextList.push(s);
    }
  }

  return hasChanged ? nextList : prev;
}

/**
 * 指定スキルの除外フラグを反転し、未選択の ○ スキル操作時は同一グループの未選択 ◎ スキルにも連動させる。
 */
export function toggleSkillExclude(
  skills: DetectedSkillItem[],
  skillId: number
): DetectedSkillItem[] {
  const target = skills.find((s) => s.id === skillId);
  if (!target) return skills;

  const nextExcluded = !target.isExcluded;
  // Why link ○ -> ◎: 未選択 ○ を除外すると未選択 ◎ も取得不可になるため、UI上の除外状態と整合させる
  const linkUnselectedDoubleCircle =
    target.state === 'unselected' && target.rarity === 1 && target.groupRate === 1;

  return skills.map((s) => {
    if (s.id === skillId) {
      return { ...s, isExcluded: nextExcluded };
    }
    if (
      linkUnselectedDoubleCircle &&
      s.groupId === target.groupId &&
      s.state === 'unselected' &&
      s.rarity === 1 &&
      s.groupRate === 2 &&
      s.isExcluded !== nextExcluded
    ) {
      return { ...s, isExcluded: nextExcluded };
    }
    return s;
  });
}

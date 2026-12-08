import type { DetectedSkillItem, AptitudeState } from './recognition.ts';
import type { SkillMasterItem } from './master.ts';

export type SolverMode = 'grade' | 'skillTest';

export interface SkillTestScoreBreakdown {
  gradeValue: number;
  skillBonus: number;
  total: number;
}

export interface SolverOptions {
  availableSp: number;
  aptitudes: AptitudeState;
  selectedCardId?: number; // 育成ウマ娘
  selectedScenarioId?: number; // シナリオ
  awakeningLevel?: number; // 覚醒Lv (1..7, 省略時 7)
  lockedSkillIds: number[]; // 必須取得
  excludedSkillIds: number[]; // 除外
  mode?: SolverMode;
}

export interface RecommendedSkill {
  skill: DetectedSkillItem;
  effectiveCost: number; // 実際に追加で支払うSP（下位スキル所持時は差額）
  effectiveGrade: number; // 実際に追加で得られる評価点（下位スキル所持時は差分）
  costPerformance: number; // pt / SP
  reason?: string;
  bonusPoints?: number;
  scoreGain?: number;
}

export interface EvolutionRecommendation {
  slotType: 'chara_lv3' | 'chara_lv5' | 'chara_lv7' | 'scenario' | 'succession';
  slotName: string;
  baseSkillName: string;
  baseSkillId: number;
  evolvedSkill?: SkillMasterItem;
  canEvolve: boolean; // 進化条件達成
  recommendationNote: string; // どの分岐を選ぶべきか、または適性Gで見送るべきか
  scoreDelta?: number;
}

export interface SolverResult {
  maxGradeValue: number; // 最大到達評価点（現在獲得済＋推奨スキルの合計増加）
  totalAdditionalGrade: number; // 増加評価点 (+XXXX pt)
  spentSp: number; // 推奨スキル群の消費SP合計
  remainingSp: number; // 余りSP (所持SP - 消費SP)
  isOverBudget?: boolean; // ロック合計が所持SPを超過しているか
  shortageSp?: number; // 超過時の不足SP (spentSp - availableSp)
  hasUnverifiedEvoConditions?: boolean; // 白スキル未スキャンのためスキル所持数条件を仮達成扱いしたか
  recommendedSkills: RecommendedSkill[]; // 今すぐ [+] を押すべきスキル一覧
  evolutionRecommendations: EvolutionRecommendation[]; // 進化選択ガイド
  skillBonusTotal?: number;
  totalAdditionalScore?: number; // 技能試験モードの総増加スコア（推奨スキル + 既取得進化増分）
  scoreBreakdown?: SkillTestScoreBreakdown;
}

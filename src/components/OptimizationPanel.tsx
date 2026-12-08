import { useState, useMemo } from 'react';
import { SolverResult, SolverMode, RecommendedSkill, EvolutionRecommendation } from '../types/solver.ts';
import { Lock, Ban, ChevronRight, AlertCircle } from 'lucide-react';
import { AnimatedNumber } from './AnimatedNumber.tsx';
import {
  UmaBadge,
  UmaButton,
  UmaGauge,
  UmaSkillCard,
  UmaTabs,
  UmaTabOption,
  UmaWindow,
  getSkillCardTier,
} from './ui/index.ts';

interface OptimizationPanelProps {
  mode: SolverMode;
  solverResult: SolverResult | null;
  availableSp: number;
  onApplySkill: (skillId: number) => void;
  onToggleLock: (skillId: number) => void;
  onToggleExclude: (skillId: number) => void;
}

type SortKey = 'order' | 'costPerformance';

const SORT_OPTIONS: ReadonlyArray<UmaTabOption<SortKey>> = [
  { value: 'order', label: '認識順' },
  { value: 'costPerformance', label: 'コスパ順' },
];

interface RecommendedSkillRowProps {
  mode: SolverMode;
  item: RecommendedSkill;
  onApplySkill: (skillId: number) => void;
  onToggleLock: (skillId: number) => void;
  onToggleExclude: (skillId: number) => void;
}

function RecommendedSkillRow({
  mode,
  item,
  onApplySkill,
  onToggleLock,
  onToggleExclude,
}: RecommendedSkillRowProps) {
  const { skill, effectiveCost, effectiveGrade, costPerformance } = item;
  const isSkillTest = mode === 'skillTest';
  const scoreGain = item.scoreGain ?? effectiveGrade;
  const bonusPoints = item.bonusPoints ?? 0;
  const isDebuff = skill.gradeValue < 0;

  return (
    <UmaSkillCard
      tier={getSkillCardTier(skill)}
      className="uma-animate-card"
      header={
        <>
          <span className="uma-skill-name truncate">{skill.name}</span>
          {item.reason && (
            <UmaBadge variant="kind" tone="blue" className="bg-white/90 border-[#7dd3fc] shrink-0">
              {item.reason}
            </UmaBadge>
          )}
        </>
      }
      footer={
        <div className="font-mono">
          <div className="flex items-center gap-2">
            <span>
              効果{' '}
              <strong className={isDebuff ? 'text-[#7b2894] font-black' : 'text-[#3c8604] font-black'}>
                +{isSkillTest ? scoreGain : effectiveGrade}
              </strong>{' '}
              pt
            </span>
            <span className="text-[#9e9aa6]">|</span>
            <span>
              効率 <strong className="text-[#0369a1] font-bold">{costPerformance}</strong>{' '}
              {isSkillTest ? 'score/SP' : 'pt/SP'}
            </span>
          </div>
          {isSkillTest && (
            <div className="text-[10px] text-[#8b6a52] mt-0.5">
              評価点 +{effectiveGrade} / ボーナス +{bonusPoints}
            </div>
          )}
        </div>
      }
      rightSlot={
        <>
          <span className="uma-sp-pill font-mono tabular-nums" title={`必要SP: ${effectiveCost}`}>
            {effectiveCost}
          </span>

          <UmaButton
            variant="plus"
            onClick={() => onApplySkill(skill.id)}
            title="このスキルを獲得済にする"
          />

          <button
            type="button"
            onClick={() => onToggleLock(skill.id)}
            className={`p-1 rounded-md border transition cursor-pointer ${
              skill.isLocked
                ? 'bg-[#e0f2fe] text-[#0369a1] border-[#38bdf8]'
                : 'bg-white/85 text-[#8b6a52] border-[#c6c3cc] hover:text-[#794016]'
            }`}
            title={skill.isLocked ? 'ロック解除' : '必須取得にロック'}
          >
            <Lock className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={() => onToggleExclude(skill.id)}
            className={`p-1 rounded-md border transition cursor-pointer ${
              skill.isExcluded
                ? 'bg-[#ffe4e6] text-[#be123c] border-[#fb7185]'
                : 'bg-white/85 text-[#8b6a52] border-[#c6c3cc] hover:text-[#794016]'
            }`}
            title="このスキルを除外"
          >
            <Ban className="w-3 h-3" />
          </button>
        </>
      }
    />
  );
}

function EvolutionRow({ evo }: { evo: EvolutionRecommendation }) {
  const displayDelta = evo.scoreDelta;
  const isAvailable = evo.canEvolve;

  return (
    <UmaSkillCard
      tier={isAvailable ? 'evolved' : 'white'}
      grayedOut={!isAvailable}
      iconLabel="進"
      header={
        <>
          <span className="uma-skill-name truncate">{evo.slotName}</span>
          <ChevronRight
            className={`w-3 h-3 shrink-0 ${isAvailable ? 'text-[#c44d8a]' : 'text-[#8e8896]'}`}
          />
          <span
            className={`font-black truncate ${
              isAvailable ? 'text-[#8c1d58]' : 'text-[#6b6673]'
            }`}
          >
            {evo.evolvedSkill ? evo.evolvedSkill.name : evo.baseSkillName}
          </span>
          {isAvailable && <UmaBadge variant="evoReady">進化条件達成</UmaBadge>}
        </>
      }
      footer={
        evo.recommendationNote ? (
          <div className="text-[10px] truncate" title={evo.recommendationNote}>
            {evo.recommendationNote}
          </div>
        ) : undefined
      }
      rightSlot={
        isAvailable && evo.evolvedSkill && displayDelta !== undefined ? (
          <span className="uma-sp-pill font-mono text-[11px] text-[#be185d] border-[#ff8ec6] bg-white shrink-0 tabular-nums">
            +{displayDelta} pt
          </span>
        ) : (
          <AlertCircle className="w-3.5 h-3.5 text-[#8e8896] shrink-0" />
        )
      }
    />
  );
}

export function OptimizationPanel({
  mode,
  solverResult,
  availableSp,
  onApplySkill,
  onToggleLock,
  onToggleExclude,
}: OptimizationPanelProps) {
  const [sortBy, setSortBy] = useState<SortKey>('order');

  const sortedRecommendedSkills = useMemo(() => {
    if (!solverResult) return [];
    const list = [...solverResult.recommendedSkills];
    if (sortBy === 'order') {
      return list.sort((a, b) => (a.skill.firstSeenOrder ?? 999999) - (b.skill.firstSeenOrder ?? 999999));
    }
    return list.sort((a, b) => b.costPerformance - a.costPerformance);
  }, [solverResult, sortBy]);

  if (!solverResult) {
    return (
      <UmaWindow
        className="h-full min-h-[260px]"
        bodyClassName="p-6 h-full flex items-center justify-center text-[#8b6a52]"
      >
        <p className="text-xs font-bold">スキルまたはウィンドウを検出すると推奨が表示されます</p>
      </UmaWindow>
    );
  }

  const {
    maxGradeValue,
    totalAdditionalGrade,
    spentSp,
    remainingSp,
    recommendedSkills,
    evolutionRecommendations,
    scoreBreakdown,
  } = solverResult;

  const isSkillTest = mode === 'skillTest';
  const scoreTotal = scoreBreakdown ? scoreBreakdown.total : maxGradeValue;
  const recommendedScoreGain =
    solverResult.totalAdditionalScore ??
    recommendedSkills.reduce((acc, r) => acc + (r.scoreGain ?? 0), 0);
  const gaugePercent = availableSp > 0 ? (spentSp / availableSp) * 100 : 0;

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      {/* 1. 評価点・SP集計サマリー */}
      <UmaWindow
        barVariant="sub"
        title="最適化シミュレーション"
        className="shrink-0"
        bodyClassName="p-2.5 space-y-2"
      >
        <div className="p-2.5 bg-white rounded-lg border border-[#d6d3dc] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-[11px] font-bold text-[#8b6a52] block">
                {isSkillTest ? '到達想定スキル技能点' : '到達想定スキル評価点'}
              </span>
              <div className="flex items-baseline gap-2">
                <AnimatedNumber
                  value={isSkillTest ? scoreTotal : maxGradeValue}
                  className="text-2xl font-black text-[#794016] font-mono tracking-tight tabular-nums"
                />
                <span className="text-xs font-black text-[#3c8604] font-mono tabular-nums">
                  (+<AnimatedNumber value={isSkillTest ? recommendedScoreGain : totalAdditionalGrade} /> pt)
                </span>
              </div>
            </div>

            <div className="text-right font-mono tabular-nums">
              <span className="text-[10px] font-bold text-[#8b6a52] block">SP消費状況</span>
              <div className="text-sm font-black text-[#794016]">
                <span className={solverResult.isOverBudget ? 'text-[#be123c]' : 'text-[#ff911c]'}>
                  {spentSp}
                </span>
                <span className="text-[#9e9aa6] mx-0.5">/</span>
                <span>{availableSp}</span>
              </div>
              {solverResult.isOverBudget && solverResult.shortageSp ? (
                <span className="text-[10px] font-bold text-[#be123c] block">
                  不足 {solverResult.shortageSp} Pt (ロック超過)
                </span>
              ) : (
                <span className="text-[10px] font-bold text-[#3c8604] block">
                  余り {remainingSp} Pt
                </span>
              )}
            </div>
          </div>

          <UmaGauge percent={gaugePercent} />
        </div>
      </UmaWindow>

      {/* 2. 取得推奨スキル一覧 */}
      <UmaWindow
        barVariant="sub"
        title={
          <h3 className="text-xs font-black truncate">
            取得推奨スキル ({recommendedSkills.length}件)
          </h3>
        }
        rightSlot={
          <UmaTabs
            variant="compact"
            options={SORT_OPTIONS}
            value={sortBy}
            onChange={setSortBy}
            ariaLabel="推奨スキルの並び順"
          />
        }
        className="flex-1 flex flex-col min-h-0"
        bodyClassName="p-2.5 flex-1 flex flex-col gap-2 min-h-0"
      >
        <div className="overflow-y-auto flex-1 space-y-2 min-h-[160px] pr-0.5">
          {sortedRecommendedSkills.length === 0 ? (
            <div className="flex items-center justify-center h-28 text-xs font-bold text-[#8b6a52] bg-white rounded-lg border border-[#d6d3dc]">
              取得可能な推奨スキルはありません
            </div>
          ) : (
            sortedRecommendedSkills.map((item) => (
              <RecommendedSkillRow
                key={item.skill.id}
                mode={mode}
                item={item}
                onApplySkill={onApplySkill}
                onToggleLock={onToggleLock}
                onToggleExclude={onToggleExclude}
              />
            ))
          )}
        </div>
      </UmaWindow>

      {/* 3. 推奨進化スキル選択 */}
      <UmaWindow
        barVariant="pinkSub"
        title={<h3 className="text-xs font-black">推奨進化スキル選択</h3>}
        className="shrink-0"
        bodyClassName="p-2.5 space-y-2"
      >
        <div className="space-y-2">
          {solverResult.hasUnverifiedEvoConditions && (
            <div className="text-[10px] font-bold text-[#92400e] bg-[#fffbeb] border border-[#fcd34d] rounded px-2 py-1">
              白スキル未スキャンのため、一部の進化条件（スキル所持数）を仮達成として試算中です。
            </div>
          )}
          {evolutionRecommendations.length === 0 ? (
            <div className="text-xs font-bold text-[#8b6a52] bg-white rounded-lg border border-[#d6d3dc] px-2.5 py-2">
              育成ウマ娘またはシナリオを選択すると進化推奨が表示されます
            </div>
          ) : (
            evolutionRecommendations.map((evo, idx) => (
              <EvolutionRow key={`${evo.slotType}-${evo.baseSkillId}-${idx}`} evo={evo} />
            ))
          )}
        </div>
      </UmaWindow>
    </div>
  );
}

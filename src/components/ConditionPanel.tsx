import { useState, useMemo } from 'react';
import { AptitudeState, AptitudeRank } from '../types/recognition.ts';
import { PlayableCardItem, ScenarioItem } from '../types/master.ts';
import type { SolverMode } from '../types/solver.ts';
import {
  UmaBadge,
  UmaRankBadge,
  UmaSectionBar,
  UmaSpInput,
  UmaTabs,
  UmaTabOption,
  UmaWindow,
} from './ui/index.ts';

interface ConditionPanelProps {
  mode: SolverMode;
  onModeChange: (mode: SolverMode) => void;

  availableSp: number;
  onSpChange: (sp: number) => void;
  isSpAutoDetected?: boolean;

  aptitudes: AptitudeState;
  onAptitudeChange: (field: keyof AptitudeState, rank: AptitudeRank) => void;
  isAptitudeLocked?: boolean;

  cards: PlayableCardItem[];
  selectedCardId?: number;
  onCardSelect: (cardId: number) => void;
  isCardAutoDetected?: boolean;

  awakeningLevel: number;
  onAwakeningLevelChange: (level: number) => void;

  scenarios: ScenarioItem[];
  selectedScenarioId?: number;
  onScenarioSelect: (scenarioId: number) => void;
}

const MODE_OPTIONS: ReadonlyArray<UmaTabOption<SolverMode>> = [
  { value: 'grade', label: '評価点' },
  { value: 'skillTest', label: '技能試験' },
];

const APTITUDE_ROWS: {
  rowLabel: string;
  fields: { key: keyof AptitudeState; label: string }[];
}[] = [
  {
    rowLabel: 'バ場適性',
    fields: [
      { key: 'turf', label: '芝' },
      { key: 'dirt', label: 'ダート' },
    ],
  },
  {
    rowLabel: '距離適性',
    fields: [
      { key: 'short', label: '短距離' },
      { key: 'mile', label: 'マイル' },
      { key: 'middle', label: '中距離' },
      { key: 'long', label: '長距離' },
    ],
  },
  {
    rowLabel: '脚質適性',
    fields: [
      { key: 'nige', label: '逃げ' },
      { key: 'senkou', label: '先行' },
      { key: 'sashi', label: '差し' },
      { key: 'oikomi', label: '追込' },
    ],
  },
];

const RANKS: AptitudeRank[] = ['S', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];

export function ConditionPanel({
  mode,
  onModeChange,
  availableSp,
  onSpChange,
  isSpAutoDetected,
  aptitudes,
  onAptitudeChange,
  isAptitudeLocked,
  cards,
  selectedCardId,
  onCardSelect,
  isCardAutoDetected,
  awakeningLevel,
  onAwakeningLevelChange,
  scenarios,
  selectedScenarioId,
  onScenarioSelect,
}: ConditionPanelProps) {
  const [cardSearchQuery, setCardSearchQuery] = useState('');

  const filteredCards = useMemo(() => {
    if (!cardSearchQuery.trim()) return cards;
    const q = cardSearchQuery.toLowerCase();
    const matched = cards.filter(
      (c) =>
        c.charaName.toLowerCase().includes(q) ||
        (c.cardTitle && c.cardTitle.toLowerCase().includes(q))
    );
    // Why keep selectedCardId in options: 検索絞り込みで選択中カードが外れると <select> 表示だけが(未選択)に化けるため
    if (selectedCardId && !matched.some((c) => c.cardId === selectedCardId)) {
      const selected = cards.find((c) => c.cardId === selectedCardId);
      if (selected) return [selected, ...matched];
    }
    return matched;
  }, [cards, cardSearchQuery, selectedCardId]);

  const cycleRank = (field: keyof AptitudeState) => {
    const current = aptitudes[field];
    const currentIndex = RANKS.indexOf(current);
    const nextIndex = (currentIndex + 1) % RANKS.length;
    onAptitudeChange(field, RANKS[nextIndex]);
  };

  return (
    <UmaWindow className="shrink-0 text-xs" bodyClassName="p-2 space-y-2">
      {/* 0. 最適化モード切替 (評価点 / 技能試験) */}
      <div className="space-y-1">
        <UmaSectionBar title="最適化モード" />
        <UmaTabs
          options={MODE_OPTIONS}
          value={mode}
          onChange={onModeChange}
          ariaLabel="最適化モード"
          fullWidth
        />
      </div>

      {/* 1. 現在のスキルPt */}
      <UmaSpInput
        value={availableSp}
        onChange={onSpChange}
        isAutoDetected={isSpAutoDetected}
      />

      {/* 2. 育成ウマ娘 & 育成シナリオ */}
      <div className="space-y-1">
        <UmaSectionBar
          title="育成ウマ娘・シナリオ"
          rightSlot={
            isCardAutoDetected && (
              <UmaBadge variant="kind" tone="green" className="bg-white/95 border-transparent">
                特定済
              </UmaBadge>
            )
          }
        />

        <div className="p-1.5 bg-white rounded-lg border border-[#d6d3dc] space-y-1.5">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-bold text-[#794016]">育成ウマ娘</label>
              <input
                type="text"
                placeholder="絞り込み検索..."
                value={cardSearchQuery}
                onChange={(e) => setCardSearchQuery(e.target.value)}
                className="w-36 bg-[#f8f7fa] border border-[#c6c3cc] rounded px-2 py-0.5 text-[11px] text-[#794016] placeholder-[#8b6a52] focus:outline-none focus:border-[#76c30f]"
              />
            </div>
            <select
              value={selectedCardId || ''}
              onChange={(e) => onCardSelect(Number(e.target.value))}
              className="w-full bg-[#f8f7fa] border border-[#c6c3cc] rounded px-2 py-1 text-xs font-bold text-[#794016] focus:outline-none focus:border-[#76c30f] truncate"
            >
              <option value="">(未選択)</option>
              {filteredCards.map((c) => (
                <option key={c.cardId} value={c.cardId}>
                  {c.charaName} {c.cardTitle ? `(${c.cardTitle})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="awakening-level-select" className="text-[11px] font-bold text-[#794016]">
              覚醒Lv
            </label>
            <select
              id="awakening-level-select"
              aria-label="覚醒Lv"
              value={awakeningLevel}
              onChange={(e) => onAwakeningLevelChange(Number(e.target.value))}
              className="w-24 bg-[#f8f7fa] border border-[#c6c3cc] rounded px-2 py-0.5 text-xs font-bold text-[#794016] focus:outline-none focus:border-[#76c30f]"
            >
              {[7, 6, 5, 4, 3, 2, 1].map((lv) => (
                <option key={lv} value={lv}>
                  Lv{lv}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[11px] font-bold text-[#794016] block mb-1">育成シナリオ</label>
            <select
              value={selectedScenarioId || ''}
              onChange={(e) => onScenarioSelect(Number(e.target.value))}
              className="w-full bg-[#f8f7fa] border border-[#c6c3cc] rounded px-2 py-1 text-xs font-bold text-[#794016] focus:outline-none focus:border-[#76c30f] truncate"
            >
              <option value="">(未選択)</option>
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* 3. 適性条件 */}
      <div className="space-y-1">
        <UmaSectionBar
          title="適性条件 (クリックで変更)"
          rightSlot={
            isAptitudeLocked && (
              <UmaBadge variant="kind" tone="pink" className="bg-white/95 border-transparent">
                詳細画面ロック済
              </UmaBadge>
            )
          }
        />

        <div className="p-1.5 bg-white rounded-lg border border-[#d6d3dc] space-y-1">
          {APTITUDE_ROWS.map((row) => (
            <div
              key={row.rowLabel}
              className="border-b border-[#eceaef] pb-1 last:border-b-0 last:pb-0"
            >
              <div className="text-[10px] font-extrabold text-[#8b6a52] mb-0.5">
                {row.rowLabel}
              </div>
              <div className="grid grid-cols-4 gap-1">
                {row.fields.map(({ key, label }) => {
                  const rank = aptitudes[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => cycleRank(key)}
                      className="apt-chip"
                      title={`${label}: 現在 ${rank} (クリックで変更)`}
                    >
                      <span className="font-bold text-[10px] whitespace-nowrap">{label}</span>
                      <UmaRankBadge rank={rank} size="sm" />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </UmaWindow>
  );
}

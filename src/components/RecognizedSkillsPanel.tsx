import { useState, useMemo, useDeferredValue, useRef, useEffect } from 'react';
import { DetectedSkillItem, SkillState } from '../types/recognition.ts';
import { Trash2, Search, Lock, Ban, ArrowDownWideNarrow, ArrowUpNarrowWide } from 'lucide-react';
import {
  UmaBadge,
  UmaButton,
  UmaSkillCard,
  UmaTabs,
  UmaTabOption,
  UmaWindow,
  getSkillCardTier,
} from './ui/index.ts';

interface RecognizedSkillsPanelProps {
  skills: DetectedSkillItem[];
  onSkillStateChange: (skillId: number, state: SkillState) => void;
  onSkillCostChange: (skillId: number, newCost: number) => void;
  onToggleLock: (skillId: number) => void;
  onToggleExclude: (skillId: number) => void;
  onClearSkills: () => void;
}

type SortOrder = 'desc' | 'asc';
type StateFilter = 'all' | SkillState;

const SORT_OPTIONS: ReadonlyArray<UmaTabOption<SortOrder>> = [
  {
    value: 'desc',
    testId: 'sort-desc-btn',
    title: '新しく認識したスキルを上に追加（降順）',
    label: (
      <>
        <ArrowDownWideNarrow className="w-3 h-3" />
        降順
      </>
    ),
  },
  {
    value: 'asc',
    testId: 'sort-asc-btn',
    title: '認識順で並べて自動スクロール（昇順）',
    label: (
      <>
        <ArrowUpNarrowWide className="w-3 h-3" />
        昇順
      </>
    ),
  },
];

const FILTER_OPTIONS: ReadonlyArray<UmaTabOption<StateFilter>> = [
  { value: 'all', label: '全' },
  { value: 'unselected', label: '未選択' },
  { value: 'selected', label: '選択中' },
  { value: 'acquired', label: '獲得済' },
];

interface RecognizedSkillRowProps {
  skill: DetectedSkillItem;
  onSkillStateChange: (skillId: number, state: SkillState) => void;
  onSkillCostChange: (skillId: number, newCost: number) => void;
  onToggleLock: (skillId: number) => void;
  onToggleExclude: (skillId: number) => void;
}

function RecognizedSkillRow({
  skill,
  onSkillStateChange,
  onSkillCostChange,
  onToggleLock,
  onToggleExclude,
}: RecognizedSkillRowProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [tempCost, setTempCost] = useState('');

  const isDebuff = skill.gradeValue < 0;
  const isAcquired = skill.state === 'acquired';

  const startEditCost = () => {
    setTempCost(skill.recognizedCost.toString());
    setIsEditing(true);
  };

  const saveCost = () => {
    const cost = parseInt(tempCost, 10);
    if (!isNaN(cost) && cost >= 0) {
      onSkillCostChange(skill.id, cost);
    }
    setIsEditing(false);
  };

  return (
    <UmaSkillCard
      testId="recognized-skill-row"
      tier={getSkillCardTier(skill)}
      dimmed={isAcquired}
      className={`uma-animate-card ${skill.isExcluded ? 'opacity-45' : ''}`}
      header={
        <>
          <span data-testid="recognized-skill-name" className="uma-skill-name truncate">
            {skill.name}
          </span>
          {skill.canEvolve && <UmaBadge variant="evo">進化</UmaBadge>}
          {isAcquired && <UmaBadge variant="acquired">獲得済</UmaBadge>}
        </>
      }
      footer={
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span>
            評価:{' '}
            <strong className={isDebuff ? 'text-[#7b2894] font-black' : 'text-[#3c8604] font-black'}>
              {skill.gradeValue}
            </strong>{' '}
            pt
          </span>
          <span className="text-[#9e9aa6]">|</span>

          <div className="flex items-center gap-1">
            <span>SP:</span>
            {isEditing ? (
              <input
                type="number"
                value={tempCost}
                onChange={(e) => setTempCost(e.target.value)}
                onBlur={saveCost}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveCost();
                  if (e.key === 'Escape') setIsEditing(false);
                }}
                autoFocus
                className="w-12 bg-white border border-[#ff911c] rounded px-1 py-0 text-[#ff911c] font-black focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={startEditCost}
                className="uma-sp-pill min-w-0 px-1.5 py-0 text-[#ff911c] hover:underline font-black leading-tight cursor-pointer"
                title="クリックで認識SPを手動微調整"
              >
                {skill.recognizedCost}
              </button>
            )}
            {skill.recognizedCost !== skill.baseCost && (
              <span className="text-[10px] text-[#8b6a52]">(定価 {skill.baseCost})</span>
            )}
          </div>
        </div>
      }
      rightSlot={
        <>
          <div className="flex rounded-full border border-[#b4b0bc] bg-[#efedf3]/95 p-0.5 text-[10px] font-black shadow-xs">
            <button
              type="button"
              onClick={() => onSkillStateChange(skill.id, 'unselected')}
              aria-pressed={skill.state === 'unselected'}
              className={`px-1.5 py-0.5 rounded-full transition cursor-pointer ${
                skill.state === 'unselected'
                  ? 'bg-[#794016] text-white'
                  : 'text-[#8b6a52] hover:text-[#794016]'
              }`}
            >
              未選択
            </button>
            <button
              type="button"
              onClick={() => onSkillStateChange(skill.id, 'selected')}
              aria-pressed={skill.state === 'selected'}
              className={`px-1.5 py-0.5 rounded-full transition cursor-pointer ${
                skill.state === 'selected'
                  ? 'bg-[#ff5175] text-white'
                  : 'text-[#8b6a52] hover:text-[#794016]'
              }`}
            >
              選択中
            </button>
            <button
              type="button"
              onClick={() => onSkillStateChange(skill.id, 'acquired')}
              aria-pressed={skill.state === 'acquired'}
              className={`px-1.5 py-0.5 rounded-full transition cursor-pointer ${
                skill.state === 'acquired'
                  ? 'bg-[#56b308] text-white'
                  : 'text-[#8b6a52] hover:text-[#794016]'
              }`}
            >
              獲得済
            </button>
          </div>

          <button
            type="button"
            onClick={() => onToggleLock(skill.id)}
            className={`p-1 rounded-md border transition cursor-pointer ${
              skill.isLocked
                ? 'bg-[#e0f2fe] text-[#0369a1] border-[#38bdf8]'
                : 'bg-white/85 text-[#8b6a52] border-[#c6c3cc] hover:text-[#794016]'
            }`}
            title={skill.isLocked ? '必須取得ロック中' : '必須取得にロック'}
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
            title={skill.isExcluded ? '除外中' : '除外する'}
          >
            <Ban className="w-3 h-3" />
          </button>
        </>
      }
    />
  );
}

export function RecognizedSkillsPanel({
  skills,
  onSkillStateChange,
  onSkillCostChange,
  onToggleLock,
  onToggleExclude,
  onClearSkills,
}: RecognizedSkillsPanelProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const listRef = useRef<HTMLDivElement | null>(null);
  const prevSkillCountRef = useRef(0);

  const filteredSkills = useMemo(() => {
    const q = deferredSearchTerm.trim().toLowerCase();
    const list =
      stateFilter === 'all' && !q
        ? [...skills]
        : skills.filter((s) => {
            if (stateFilter !== 'all' && s.state !== stateFilter) return false;
            if (q && !s.name.toLowerCase().includes(q)) return false;
            return true;
          });

    list.sort((a, b) => {
      const orderA = a.firstSeenOrder ?? a.id;
      const orderB = b.firstSeenOrder ?? b.id;
      return sortOrder === 'desc' ? orderB - orderA : orderA - orderB;
    });
    return list;
  }, [skills, stateFilter, deferredSearchTerm, sortOrder]);

  useEffect(() => {
    const prevCount = prevSkillCountRef.current;
    prevSkillCountRef.current = skills.length;
    if (skills.length > prevCount && listRef.current) {
      if (sortOrder === 'asc') {
        listRef.current.scrollTop = listRef.current.scrollHeight;
      } else {
        listRef.current.scrollTop = 0;
      }
    }
  }, [skills.length, sortOrder]);

  return (
    <UmaWindow
      testId="recognized-skills-panel"
      barVariant="sub"
      title={<h3 className="text-xs font-black truncate">認識済みスキル ({skills.length}件)</h3>}
      rightSlot={
        <>
          <UmaTabs
            variant="compact"
            options={SORT_OPTIONS}
            value={sortOrder}
            onChange={setSortOrder}
            ariaLabel="認識済みスキルの並び順"
          />

          <UmaButton
            variant="white"
            size="xs"
            onClick={onClearSkills}
            className="hover:text-[#be123c]"
            title="認識済みスキル一覧をクリア"
          >
            <Trash2 className="w-3 h-3" />
            クリア
          </UmaButton>
        </>
      }
      className="flex flex-col h-full min-h-0"
      bodyClassName="p-2.5 flex-1 flex flex-col gap-2 min-h-0"
    >
      {/* 検索 & フィルターバー */}
      <div className="p-2 bg-white rounded-lg border border-[#d6d3dc] flex flex-wrap sm:flex-nowrap items-center gap-1.5">
        <div className="relative flex-1 min-w-[130px]">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1.5 text-[#8b6a52]" />
          <input
            type="text"
            placeholder="スキル名で絞り込み..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-[#f8f7fa] border border-[#c6c3cc] rounded pl-7 pr-2 py-1 text-xs font-bold text-[#794016] placeholder-[#8b6a52] focus:outline-none focus:border-[#76c30f]"
          />
        </div>

        <UmaTabs
          variant="compact"
          options={FILTER_OPTIONS}
          value={stateFilter}
          onChange={setStateFilter}
          ariaLabel="状態フィルター"
        />
      </div>

      {/* スキル一覧リスト */}
      <div
        ref={listRef}
        data-testid="recognized-skills-list"
        className="overflow-y-auto flex-1 space-y-2 min-h-[220px] pr-0.5"
      >
        {filteredSkills.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-32 text-xs font-bold text-[#8b6a52] bg-white rounded-lg border border-[#d6d3dc]">
            {skills.length === 0
              ? 'ウィンドウキャプチャまたは動画再生でスキルを認識します'
              : '条件に一致するスキルがありません'}
          </div>
        ) : (
          filteredSkills.map((skill) => (
            <RecognizedSkillRow
              key={skill.id}
              skill={skill}
              onSkillStateChange={onSkillStateChange}
              onSkillCostChange={onSkillCostChange}
              onToggleLock={onToggleLock}
              onToggleExclude={onToggleExclude}
            />
          ))
        )}
      </div>
    </UmaWindow>
  );
}

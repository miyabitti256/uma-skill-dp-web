import { useMemo, useState } from 'react';
import changelogData from '../data/changelog.json';
import {
  AppChangeItem,
  ChangelogCategory,
  ChangelogEntry,
  DataChangeDetails,
} from '../types/changelog.ts';
import { UmaModal } from './UmaModal.tsx';

interface ChangelogModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type FilterTab = 'all' | ChangelogCategory;

const FILTER_TABS: ReadonlyArray<{ id: FilterTab; label: string }> = [
  { id: 'all', label: 'すべて' },
  { id: 'data', label: 'ウマ娘・スキル' },
  { id: 'app', label: '機能・修正' },
];

const CATEGORY_BADGE: Record<ChangelogCategory, { label: string; classes: string }> = {
  data: {
    label: 'データ更新',
    classes: 'bg-[#f1fbe8] text-[#3c8604] border-[#76c30f]',
  },
  app: {
    label: 'アプリ更新',
    classes: 'bg-[#edf7ff] text-[#0369a1] border-[#60a5fa]',
  },
};

const ITEM_KIND_BADGE: Record<AppChangeItem['kind'], { label: string; classes: string }> = {
  feat: {
    label: '機能',
    classes: 'bg-[#f1fbe8] text-[#3c8604] border-[#76c30f]',
  },
  fix: {
    label: '修正',
    classes: 'bg-[#fdf2f8] text-[#be185d] border-[#f472b6]',
  },
  improve: {
    label: '改善',
    classes: 'bg-[#fffbeb] text-[#b45309] border-[#f59e0b]',
  },
};

const DATA_DETAIL_SECTIONS: ReadonlyArray<{
  key: keyof DataChangeDetails;
  label: string;
}> = [
  { key: 'addedCards', label: 'ウマ娘追加' },
  { key: 'addedScenarios', label: 'シナリオ追加' },
  { key: 'addedEvolutions', label: '進化スキル追加' },
  { key: 'addedSkills', label: 'スキル追加' },
];

const ENTRIES = changelogData as ChangelogEntry[];

/**
 * マスタデータ更新とアプリ機能・修正の履歴をフィルタ付きで表示するモーダル。
 */
export function ChangelogModal({ isOpen, onClose }: ChangelogModalProps) {
  const [filter, setFilter] = useState<FilterTab>('all');

  const filteredEntries = useMemo(() => {
    if (filter === 'all') return ENTRIES;
    return ENTRIES.filter((entry) => entry.category === filter);
  }, [filter]);

  const handleClose = () => {
    setFilter('all');
    onClose();
  };

  return (
    <UmaModal
      isOpen={isOpen}
      onClose={handleClose}
      title="更新履歴"
      titleId="changelog-modal-title"
      maxWidthClass="max-w-2xl"
    >
      <div
        role="tablist"
        aria-label="更新履歴の種別"
        className="grid grid-cols-3 gap-1 bg-white border border-[#d6d3dc] rounded-md p-0.5"
      >
        {FILTER_TABS.map((tab) => {
          const isActive = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setFilter(tab.id)}
              className={`px-2 py-1 rounded text-[11px] font-extrabold transition ${
                isActive
                  ? 'bg-[#56b308] text-white'
                  : 'text-[#5b4333] hover:bg-[#f4f3f1]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="max-h-[65vh] overflow-y-auto space-y-2 pr-0.5">
        {filteredEntries.map((entry) => {
          const catBadge = CATEGORY_BADGE[entry.category];
          return (
            <article
              key={entry.id}
              data-testid="changelog-entry"
              data-category={entry.category}
              className="bg-white rounded-lg border border-[#d6d3dc] p-2.5 space-y-1.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <time
                  dateTime={entry.date}
                  className="font-mono font-bold text-[11px] text-[#7a6858] tabular-nums"
                >
                  {entry.date}
                </time>
                <span
                  className={`px-1.5 py-0.5 rounded border text-[10px] font-extrabold leading-none ${catBadge.classes}`}
                >
                  {catBadge.label}
                </span>
              </div>

              <h3 className="font-extrabold text-[13px] text-[#5b4333] leading-snug">
                {entry.title}
              </h3>

              {entry.summary && (
                <p className="text-[11px] font-medium text-[#6b5342]">{entry.summary}</p>
              )}

              {entry.items && entry.items.length > 0 && (
                <ul className="space-y-1 pt-0.5">
                  {entry.items.map((item, idx) => {
                    const kindBadge = ITEM_KIND_BADGE[item.kind];
                    return (
                      <li key={idx} className="flex items-start gap-1.5 text-[11px] font-medium">
                        <span
                          className={`mt-0.5 shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-extrabold leading-none ${kindBadge.classes}`}
                        >
                          {kindBadge.label}
                        </span>
                        <span className="text-[#5b4333]">{item.text}</span>
                      </li>
                    );
                  })}
                </ul>
              )}

              {entry.dataDetails && (
                <div className="space-y-1.5 pt-0.5 border-t border-[#e8e5ee]">
                  {DATA_DETAIL_SECTIONS.map(({ key, label }) => {
                    const list = entry.dataDetails?.[key];
                    if (!list || list.length === 0) return null;
                    return (
                      <div key={key} className="space-y-1">
                        <div className="text-[11px] font-extrabold text-[#3c8604]">{label}</div>
                        <div className="flex flex-wrap gap-1">
                          {list.map((name) => (
                            <span
                              key={name}
                              className="inline-block bg-[#f8f7fa] border border-[#d6d3dc] rounded px-1.5 py-0.5 text-[11px] font-medium text-[#5b4333]"
                            >
                              {name}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </UmaModal>
  );
}

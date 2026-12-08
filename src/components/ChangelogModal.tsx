import { useMemo, useState } from 'react';
import changelogData from '../data/changelog.json';
import {
  AppChangeItem,
  ChangelogCategory,
  ChangelogEntry,
  DataChangeDetails,
} from '../types/changelog.ts';
import { UmaBadge, UmaBadgeTone, UmaModal, UmaTabs, UmaTabOption } from './ui/index.ts';

interface ChangelogModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type FilterTab = 'all' | ChangelogCategory;

const FILTER_TABS: ReadonlyArray<UmaTabOption<FilterTab>> = [
  { value: 'all', label: 'すべて' },
  { value: 'data', label: 'ウマ娘・スキル' },
  { value: 'app', label: '機能・修正' },
];

const CATEGORY_BADGE: Record<ChangelogCategory, { label: string; tone: UmaBadgeTone }> = {
  data: { label: 'データ更新', tone: 'green' },
  app: { label: 'アプリ更新', tone: 'blue' },
};

const ITEM_KIND_BADGE: Record<AppChangeItem['kind'], { label: string; tone: UmaBadgeTone }> = {
  feat: { label: '機能', tone: 'green' },
  fix: { label: '修正', tone: 'pink' },
  improve: { label: '改善', tone: 'amber' },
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
      <UmaTabs
        role="tablist"
        ariaLabel="更新履歴の種別"
        options={FILTER_TABS}
        value={filter}
        onChange={setFilter}
        fullWidth
      />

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
                  className="font-mono font-bold text-[11px] text-[#8b6a52] tabular-nums"
                >
                  {entry.date}
                </time>
                <UmaBadge variant="kind" tone={catBadge.tone}>
                  {catBadge.label}
                </UmaBadge>
              </div>

              <h3 className="font-extrabold text-[13px] text-[#794016] leading-snug">
                {entry.title}
              </h3>

              {entry.summary && (
                <p className="text-[11px] font-medium text-[#794016]">{entry.summary}</p>
              )}

              {entry.items && entry.items.length > 0 && (
                <ul className="space-y-1 pt-0.5">
                  {entry.items.map((item, idx) => {
                    const kindBadge = ITEM_KIND_BADGE[item.kind];
                    return (
                      <li key={idx} className="flex items-start gap-1.5 text-[11px] font-medium">
                        <UmaBadge variant="kind" tone={kindBadge.tone} className="mt-0.5 shrink-0">
                          {kindBadge.label}
                        </UmaBadge>
                        <span className="text-[#794016]">{item.text}</span>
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
                              className="inline-block bg-[#f8f7fa] border border-[#d6d3dc] rounded px-1.5 py-0.5 text-[11px] font-medium text-[#794016]"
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

export type ChangelogCategory = 'data' | 'app';

export interface AppChangeItem {
  kind: 'feat' | 'fix' | 'improve';
  text: string;
}

export interface DataChangeDetails {
  addedCards?: string[];
  addedEvolutions?: string[];
  addedSkills?: string[];
  addedScenarios?: string[];
}

export interface ChangelogEntry {
  id: string;
  date: string;
  category: ChangelogCategory;
  title: string;
  summary?: string;
  items?: AppChangeItem[];
  dataDetails?: DataChangeDetails;
}

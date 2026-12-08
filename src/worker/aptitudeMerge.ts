import type { AptitudeState } from '../types/recognition.ts';

export const APTITUDE_KEYS: (keyof AptitudeState)[] = [
  'turf',
  'dirt',
  'short',
  'mile',
  'middle',
  'long',
  'nige',
  'senkou',
  'sashi',
  'oikomi',
];

/**
 * 2つの適性オブジェクトが全10項目で同値かを判定する。
 */
export function areAptitudesEqual(
  a: Partial<AptitudeState> | undefined,
  b: Partial<AptitudeState> | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const key of APTITUDE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * 既存適性と異なる項目が含まれる場合のみイミュータブルにマージした適性オブジェクトを返す。
 */
export function mergeAptitudesIfChanged(
  prev: AptitudeState,
  incoming: Partial<AptitudeState>
): AptitudeState {
  let changed = false;
  for (const key of APTITUDE_KEYS) {
    const val = incoming[key];
    if (val !== undefined && val !== prev[key]) {
      changed = true;
      break;
    }
  }
  if (!changed) return prev;
  return { ...prev, ...incoming };
}

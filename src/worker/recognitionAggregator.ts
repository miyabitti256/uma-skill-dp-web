import { MasterStore } from '../data/masterStore.ts';
import type {
  AptitudeRank,
  AptitudeState,
  DetectedSkillItem,
  ScreenMode,
  SkillState,
} from '../types/recognition.ts';
import type { RecognitionOutput } from './imageRecognizer.ts';

// 実機の離散ヒント割引率（Lv0..5 + 切れ者 + 乗算複合）— tools/build_templates.py と整合
const DISCRETE_DISCOUNT_FACTORS = [
  1.0, 0.9, 0.8, 0.7, 0.65, 0.6, 0.55, 0.5,
  0.95, 0.85, 0.75, 0.45,
  0.81, 0.72, 0.63, 0.585, 0.54, 0.46,
];

/**
 * 観測された ○/◎ コストから離散ヒント割引率を逆推定し、端数切り捨てで相方スキルの想定コストを算出する。
 * Why not continuous Math.round: 100->110 の 35%/45% 割引等で Math.round が +1 SP 誤差を生むため。
 */
function estimateLinkedCircleCost(
  sourceBaseSp: number,
  sourceRecognizedCost: number,
  targetBaseSp: number
): number {
  if (sourceBaseSp <= 0 || sourceRecognizedCost <= 0) {
    return targetBaseSp;
  }
  for (const factor of DISCRETE_DISCOUNT_FACTORS) {
    if (Math.floor(sourceBaseSp * factor + 1e-9) === sourceRecognizedCost) {
      return Math.floor(targetBaseSp * factor + 1e-9);
    }
  }
  return Math.floor(targetBaseSp * (sourceRecognizedCost / sourceBaseSp) + 1e-9);
}

interface AggregatedFrameResult {
  screenMode: ScreenMode;
  detectedSkillPoint?: number;
  detectedAptitudes?: Partial<AptitudeState>;
  detectedCardId?: number;
  detectedAwakeningLevel?: number;
  detectedSkills: DetectedSkillItem[];
}

/**
 * 並列認識ワーカーからのフレーム出力を時系列順に集約し、
 * スキル蓄積・○◎連動・SP/適性2フレーム合意を一貫管理する。
 */
export class RecognitionAggregator {
  private masterStore: MasterStore;
  private accumulatedSkills = new Map<number, DetectedSkillItem>();
  private nextRecognitionOrder = 1;
  private frameCount = 0;

  private lastValidAptitudes: Partial<AptitudeState> | undefined = undefined;
  private candidateAptitudes: Partial<AptitudeState> | undefined = undefined;
  private lastValidCardId: number | undefined = undefined;
  private lastValidAwakeningLevel: number | undefined = undefined;

  private lastConfirmedSkillPoint: number | undefined = undefined;
  private candidateSkillPoint: { val: number; count: number; lastFrame: number } | undefined =
    undefined;

  private cachedSkillsArray: DetectedSkillItem[] = [];
  private skillsDirty = true;
  private skillMeta = new Map<
    number,
    {
      synthetic: boolean;
      stateCandidate?: { val: SkillState; count: number; lastFrame: number };
      evoBadgeCandidate?: { val: boolean; count: number; lastFrame: number };
      costCounts?: Map<number, number>;
    }
  >();

  constructor(masterStore: MasterStore) {
    this.masterStore = masterStore;
  }

  public resetSkillsOnly(): void {
    this.accumulatedSkills.clear();
    this.skillMeta.clear();
    this.cachedSkillsArray = [];
    this.skillsDirty = true;
    this.nextRecognitionOrder = 1;
  }

  public reset(): void {
    this.resetSkillsOnly();
    this.lastValidCardId = undefined;
    this.lastValidAwakeningLevel = undefined;
    this.lastValidAptitudes = undefined;
    this.candidateAptitudes = undefined;
    this.lastConfirmedSkillPoint = undefined;
    this.candidateSkillPoint = undefined;
    this.frameCount = 0;
  }

  private resolveSkillState(
    skillId: number,
    rawState: SkillState,
    existing: DetectedSkillItem | undefined,
    isStaticImage: boolean
  ): SkillState {
    if (!existing || isStaticImage || rawState === existing.state) {
      const meta = this.skillMeta.get(skillId);
      if (meta) meta.stateCandidate = undefined;
      return rawState;
    }

    const meta = this.skillMeta.get(skillId) ?? { synthetic: false };
    const cand = meta.stateCandidate;
    if (cand && cand.val === rawState && this.frameCount - cand.lastFrame <= 6) {
      cand.count++;
      cand.lastFrame = this.frameCount;
      if (cand.count >= 2) {
        meta.stateCandidate = undefined;
        this.skillMeta.set(skillId, meta);
        return rawState;
      }
      this.skillMeta.set(skillId, meta);
      return existing.state;
    }

    meta.stateCandidate = { val: rawState, count: 1, lastFrame: this.frameCount };
    this.skillMeta.set(skillId, meta);
    return existing.state;
  }

  /**
   * 進化バッジ有無を2フレーム連続合意で true/false 双方向に確定する（1フレームノイズ耐性＋解除可能）
   */
  private resolveEvoBadge(
    skillId: number,
    rawBadge: boolean,
    existing: DetectedSkillItem | undefined,
    isStaticImage: boolean
  ): boolean {
    const prevBadge = existing ? Boolean(existing.hasEvoBadge ?? existing.canEvolve) : undefined;
    if (prevBadge === undefined || isStaticImage || rawBadge === prevBadge) {
      const meta = this.skillMeta.get(skillId);
      if (meta) meta.evoBadgeCandidate = undefined;
      return rawBadge;
    }

    const meta = this.skillMeta.get(skillId) ?? { synthetic: false };
    const cand = meta.evoBadgeCandidate;
    if (cand && cand.val === rawBadge && this.frameCount - cand.lastFrame <= 6) {
      cand.count++;
      cand.lastFrame = this.frameCount;
      if (cand.count >= 2) {
        meta.evoBadgeCandidate = undefined;
        this.skillMeta.set(skillId, meta);
        return rawBadge;
      }
      this.skillMeta.set(skillId, meta);
      return prevBadge;
    }

    meta.evoBadgeCandidate = { val: rawBadge, count: 1, lastFrame: this.frameCount };
    this.skillMeta.set(skillId, meta);
    return prevBadge;
  }

  private unlockGoldCostsInGroup(groupId: number): void {
    for (const [id, skill] of this.accumulatedSkills) {
      if (skill.groupId === groupId && skill.rarity === 2) {
        const prev = this.skillMeta.get(id);
        // Why: 兄弟スキルの状態変化で割引率が変わり得るため、旧コストの観測カウントを破棄して次回実観測を初回扱いにする
        this.skillMeta.set(id, {
          synthetic: true,
          stateCandidate: prev?.stateCandidate,
        });
      }
    }
  }

  /**
   * 育成ウマ娘自身の固有スキルと同名の継承固有 (ID 900000 台) を蓄積マップから除去する。
   */
  private removeInheritableDuplicatesByName(skillName: string): void {
    for (const [accId, acc] of this.accumulatedSkills.entries()) {
      if (accId >= 900000 && accId < 1000000 && acc.name === skillName) {
        this.accumulatedSkills.delete(accId);
        this.skillMeta.delete(accId);
        this.skillsDirty = true;
      }
    }
  }

  public processOutput(
    output: RecognitionOutput,
    isStaticImage = false
  ): AggregatedFrameResult {
    this.frameCount++;
    const screenMode: ScreenMode = output.screenMode;

    // 適性変換（2フレーム連続安定一致で確定更新し、閉鎖時の遷移ノイズによる誤上書きを防止）
    let detectedAptitudes: Partial<AptitudeState> | undefined = undefined;
    if (output.aptitudes && output.screenType === 'ウマ娘詳細適性ポップアップ') {
      const currentApt: Partial<AptitudeState> = {
        turf: (output.aptitudes['芝'] as AptitudeRank) || 'A',
        dirt: (output.aptitudes['ダート'] as AptitudeRank) || 'G',
        short: (output.aptitudes['短距離'] as AptitudeRank) || 'A',
        mile: (output.aptitudes['マイル'] as AptitudeRank) || 'A',
        middle: (output.aptitudes['中距離'] as AptitudeRank) || 'A',
        long: (output.aptitudes['長距離'] as AptitudeRank) || 'A',
        nige: (output.aptitudes['逃げ'] as AptitudeRank) || 'A',
        senkou: (output.aptitudes['先行'] as AptitudeRank) || 'A',
        sashi: (output.aptitudes['差し'] as AptitudeRank) || 'A',
        oikomi: (output.aptitudes['追込'] as AptitudeRank) || 'A',
      };

      const isMatch =
        this.candidateAptitudes &&
        Object.keys(currentApt).every(
          (k) =>
            currentApt[k as keyof AptitudeState] ===
            this.candidateAptitudes![k as keyof AptitudeState]
        );

      if (!this.lastValidAptitudes || isMatch) {
        this.lastValidAptitudes = currentApt;
        detectedAptitudes = currentApt;
      } else {
        detectedAptitudes = this.lastValidAptitudes;
      }
      this.candidateAptitudes = currentApt;
    } else {
      this.candidateAptitudes = undefined;
      if (this.lastValidAptitudes) {
        detectedAptitudes = this.lastValidAptitudes;
      }
    }

    if (output.detectedCardId && output.screenType === 'ウマ娘詳細適性ポップアップ') {
      this.lastValidCardId = output.detectedCardId;
      const activeCard = this.masterStore.cardsById.get(this.lastValidCardId);
      const activeUniqueSkill = activeCard
        ? this.masterStore.skillsById.get(activeCard.uniqueSkillId)
        : undefined;
      if (activeUniqueSkill) {
        this.removeInheritableDuplicatesByName(activeUniqueSkill.name);
      }
    }

    if (output.detectedAwakeningLevel && output.screenType === 'ウマ娘詳細適性ポップアップ') {
      this.lastValidAwakeningLevel = output.detectedAwakeningLevel;
    }

    const isSkillPointValid = output.skillPointValid ?? output.skillPoint > 0;
    if (isStaticImage) {
      if (isSkillPointValid) {
        this.lastConfirmedSkillPoint = output.skillPoint;
      }
    } else {
      if (isSkillPointValid) {
        if (
          this.candidateSkillPoint &&
          this.candidateSkillPoint.val === output.skillPoint &&
          this.frameCount - this.candidateSkillPoint.lastFrame <= 3
        ) {
          this.candidateSkillPoint.count++;
          this.candidateSkillPoint.lastFrame = this.frameCount;
          if (this.candidateSkillPoint.count >= 2) {
            this.lastConfirmedSkillPoint = output.skillPoint;
          }
        } else {
          this.candidateSkillPoint = {
            val: output.skillPoint,
            count: 1,
            lastFrame: this.frameCount,
          };
        }
      }
    }
    const detectedSkillPoint = this.lastConfirmedSkillPoint;

    // 認識されたカード情報をマスタデータと結合して蓄積
    if (output.cards.length > 0) {
      for (const card of output.cards) {
        // Why not 2-frame consensus: ImageRecognizer already enforces height/cutoff/ink-density/worst-char/XOR/validCosts gates
        // with 0 Frame FP, whereas requiring 2 frames drops cards during normal drag-scroll (~118 skills in ~10.7s).
        const master = this.masterStore.skillsById.get(card.skillId);
        const rarity = master ? master.rarity : 1;

        // 本体固有スキルと継承固有スキルの混入・二重登録防止
        const isInheritableUnique = card.skillId >= 900000 && card.skillId < 1000000;
        if (isInheritableUnique) {
          const activeCard = this.lastValidCardId
            ? this.masterStore.cardsById.get(this.lastValidCardId)
            : undefined;
          const activeUniqueSkill = activeCard
            ? this.masterStore.skillsById.get(activeCard.uniqueSkillId)
            : undefined;
          if (activeUniqueSkill && activeUniqueSkill.name === card.name) {
            continue;
          }
          let hasInnateDuplicate = false;
          for (const acc of this.accumulatedSkills.values()) {
            if (acc.rarity >= 3 && acc.name === card.name) {
              hasInnateDuplicate = true;
              break;
            }
          }
          if (hasInnateDuplicate) {
            continue;
          }
        } else if (rarity >= 3) {
          this.removeInheritableDuplicatesByName(card.name);
        }

        const existing = this.accumulatedSkills.get(card.skillId);

        const baseCost = master ? master.needSkillPoint : card.needSp;
        const gradeValue = master ? master.gradeValue : 0;
        const groupId = master ? master.groupId : card.skillId;
        const groupRate = master ? master.groupRate : 1;

        // 固有スキル（最初から獲得済み）および未解除の紫スキル（現在所持中のマイナススキル）の獲得済化
        // Why preserve card.state === 'selected': ゲーム内で[+]を押して解除予約中の紫スキルを 'acquired' へ戻さないため
        let rawState = card.state;
        const isUniqueSkill = master && (master.rarity >= 3 || master.needSkillPoint === 0);
        const isPurpleDebuff = master && master.gradeValue < 0;
        if ((isUniqueSkill && card.needSp === 0) || (isPurpleDebuff && card.state !== 'selected')) {
          rawState = 'acquired';
        }
        const cardState = this.resolveSkillState(card.skillId, rawState, existing, isStaticImage);

        if (existing && existing.state !== cardState) {
          this.unlockGoldCostsInGroup(groupId);
        }

        // Why not 1st-frame lock: 出現時やトースト重畳時に 1〜2f だけ誤読されたSP値が永続ロックされる(Issue #6)ため、
        // 有効コスト(needSp > 0)の観測回数で最頻値更新し、多数決(newCount > currentCount)で自動訂正する。
        // Why not unconditional overwrite: 退出時の 1〜2f ブレで既存の多数観測コストが汚染されるのを防ぐため。
        const existingMeta = this.skillMeta.get(card.skillId);
        const isSynthetic = existingMeta?.synthetic ?? false;
        let nextCostCounts = existingMeta?.costCounts;
        let recognizedCost: number;
        if (card.needSp > 0) {
          if (!existing || isSynthetic || !nextCostCounts) {
            nextCostCounts = new Map([[card.needSp, 1]]);
            recognizedCost = card.needSp;
          } else {
            const newCount = (nextCostCounts.get(card.needSp) ?? 0) + 1;
            const currentCount =
              card.needSp === existing.recognizedCost
                ? newCount
                : (nextCostCounts.get(existing.recognizedCost) ?? 0);
            if (newCount > currentCount) {
              // Why reset defeated cost counts on winner switch: prevents an initial edge misread (e.g. 81 x2f)
              // from accumulating with a trailing exit misread (81 x2f) to overturn a 3f clean center read (108).
              nextCostCounts = new Map([[card.needSp, newCount]]);
              recognizedCost = card.needSp;
            } else {
              nextCostCounts.set(card.needSp, newCount);
              recognizedCost = existing.recognizedCost;
            }
          }
        } else {
          recognizedCost = existing ? existing.recognizedCost : baseCost;
        }

        // ○ と ◎ の連動認識 & 自動同期 (◎を削除せず常に共存・同期)
        if (rarity === 1 && (groupRate === 1 || groupRate === 2)) {
          const groupList = this.masterStore.skillsByGroupId.get(groupId);
          const circleSkill = groupList?.find((s) => s.groupRate === 1 && s.rarity === 1);
          const doubleSkill = groupList?.find((s) => s.groupRate === 2 && s.rarity === 1);

          if (circleSkill && doubleSkill) {
            if (groupRate === 1) {
              const doubleCost =
                cardState === 'unselected' && recognizedCost > 0
                  ? estimateLinkedCircleCost(
                      circleSkill.needSkillPoint,
                      recognizedCost,
                      doubleSkill.needSkillPoint
                    )
                  : doubleSkill.needSkillPoint;

              if (!this.accumulatedSkills.has(doubleSkill.id)) {
                this.accumulatedSkills.set(doubleSkill.id, {
                  id: doubleSkill.id,
                  name: doubleSkill.name,
                  recognizedCost: doubleCost,
                  baseCost: doubleSkill.needSkillPoint,
                  gradeValue: doubleSkill.gradeValue,
                  rarity: doubleSkill.rarity,
                  groupId: doubleSkill.groupId,
                  groupRate: doubleSkill.groupRate,
                  state: 'unselected',
                  isLocked: false,
                  isExcluded: false,
                  canEvolve: false,
                  hasEvoBadge: false,
                  lastSeenTimestamp: Date.now(),
                  firstSeenOrder: this.nextRecognitionOrder++,
                });
                this.skillMeta.set(doubleSkill.id, { synthetic: true });
                this.skillsDirty = true;
              } else {
                const existingDouble = this.accumulatedSkills.get(doubleSkill.id)!;
                const doubleMeta = this.skillMeta.get(doubleSkill.id);
                // Why not !== 'unselected': 本取得済(acquired)の上位◎を誤って未選択に戻さないよう selected のみリセットする
                if (cardState === 'unselected' && existingDouble.state === 'selected') {
                  existingDouble.state = 'unselected';
                  if (doubleMeta?.synthetic || existingDouble.recognizedCost === 0) {
                    existingDouble.recognizedCost = doubleCost;
                  }
                  if (doubleMeta) {
                    this.skillMeta.set(doubleSkill.id, { ...doubleMeta, stateCandidate: undefined });
                  }
                  existingDouble.lastSeenTimestamp = Date.now();
                  this.skillsDirty = true;
                } else if (
                  doubleMeta?.synthetic &&
                  cardState === 'unselected' &&
                  existingDouble.state === 'unselected' &&
                  existingDouble.recognizedCost !== doubleCost
                ) {
                  existingDouble.recognizedCost = doubleCost;
                  existingDouble.lastSeenTimestamp = Date.now();
                  this.skillsDirty = true;
                }
              }
            } else if (groupRate === 2) {
              const existingCircle = this.accumulatedSkills.get(circleSkill.id);
              if (existingCircle) {
                if (existingCircle.state === 'unselected') {
                  existingCircle.state = 'selected';
                  existingCircle.lastSeenTimestamp = Date.now();
                  this.skillsDirty = true;
                }
              } else {
                const circleCost =
                  cardState === 'unselected' && recognizedCost > 0
                    ? estimateLinkedCircleCost(
                        doubleSkill.needSkillPoint,
                        recognizedCost,
                        circleSkill.needSkillPoint
                      )
                    : circleSkill.needSkillPoint;
                this.accumulatedSkills.set(circleSkill.id, {
                  id: circleSkill.id,
                  name: circleSkill.name,
                  recognizedCost: circleCost,
                  baseCost: circleSkill.needSkillPoint,
                  gradeValue: circleSkill.gradeValue,
                  rarity: circleSkill.rarity,
                  groupId: circleSkill.groupId,
                  groupRate: circleSkill.groupRate,
                  state: 'selected',
                  isLocked: false,
                  isExcluded: false,
                  canEvolve: false,
                  hasEvoBadge: false,
                  lastSeenTimestamp: Date.now(),
                  firstSeenOrder: this.nextRecognitionOrder++,
                });
                this.skillMeta.set(circleSkill.id, { synthetic: true });
                this.skillsDirty = true;
              }
            }
          }
        }

        const resolvedBadge = this.resolveEvoBadge(
          card.skillId,
          Boolean(card.canEvolve),
          existing,
          isStaticImage
        );
        const canEvolve = resolvedBadge;
        const hasEvoBadge = resolvedBadge;
        const latestMeta = this.skillMeta.get(card.skillId);
        const nextMeta = latestMeta
          ? { ...latestMeta, synthetic: false, costCounts: nextCostCounts }
          : { synthetic: false, costCounts: nextCostCounts };
        this.skillMeta.set(card.skillId, nextMeta);

        if (
          !existing ||
          existing.state !== cardState ||
          existing.recognizedCost !== recognizedCost ||
          existing.canEvolve !== canEvolve ||
          existing.hasEvoBadge !== hasEvoBadge
        ) {
          this.skillsDirty = true;
          this.accumulatedSkills.set(card.skillId, {
            id: card.skillId,
            name: card.name,
            recognizedCost,
            baseCost,
            gradeValue,
            rarity,
            groupId,
            groupRate,
            state: cardState,
            isLocked: existing ? existing.isLocked : false,
            isExcluded: existing ? existing.isExcluded : false,
            canEvolve,
            hasEvoBadge,
            lastSeenTimestamp: Date.now(),
            firstSeenOrder: existing ? existing.firstSeenOrder : this.nextRecognitionOrder++,
          });
        }
      }
    }

    if (this.skillsDirty || this.cachedSkillsArray.length === 0) {
      this.cachedSkillsArray = Array.from(this.accumulatedSkills.values());
      this.skillsDirty = false;
    }

    return {
      screenMode,
      detectedSkillPoint,
      detectedAptitudes,
      detectedCardId: output.detectedCardId || this.lastValidCardId,
      detectedAwakeningLevel: output.detectedAwakeningLevel || this.lastValidAwakeningLevel,
      detectedSkills: this.cachedSkillsArray,
    };
  }
}

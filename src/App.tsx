import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { AlertTriangle } from 'lucide-react';
import { UmaButton } from './components/ui/index.ts';
import { HeaderBar } from './components/HeaderBar.tsx';
import { ConditionPanel } from './components/ConditionPanel.tsx';
import { OptimizationPanel } from './components/OptimizationPanel.tsx';
import { RecognizedSkillsPanel } from './components/RecognizedSkillsPanel.tsx';
import { CapturePreview } from './components/CapturePreview.tsx';
import { UsageModal } from './components/UsageModal.tsx';
import { ChangelogModal } from './components/ChangelogModal.tsx';
import { BugReportModal } from './components/BugReportModal.tsx';

import { MasterStore } from './data/masterStore.ts';
import {
  CaptureManager,
  CaptureSourceType,
  checkCaptureResolution,
} from './capture/captureManager.ts';
import { SkillSolverAdapter } from './solver/solverAdapter.ts';
import { RecognitionWorkerPool } from './worker/recognitionWorkerPool.ts';
import { mergeRecognizedSkills, toggleSkillExclude } from './worker/skillMerge.ts';
import { areAptitudesEqual, mergeAptitudesIfChanged } from './worker/aptitudeMerge.ts';
import {
  ScreenMode,
  AptitudeState,
  AptitudeRank,
  DetectedSkillItem,
  SkillState,
} from './types/recognition.ts';
import { PlayableCardItem, ScenarioItem } from './types/master.ts';
import { SolverResult, SolverMode } from './types/solver.ts';
import { MainToWorkerMessage, WorkerToMainMessage } from './types/worker.ts';

// デフォルト適性: すべて G
const DEFAULT_APTITUDES: AptitudeState = {
  turf: 'G',
  dirt: 'G',
  short: 'G',
  mile: 'G',
  middle: 'G',
  long: 'G',
  nige: 'G',
  senkou: 'G',
  sashi: 'G',
  oikomi: 'G',
};

function App() {
  // マスタデータ
  const [cards, setCards] = useState<PlayableCardItem[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioItem[]>([]);
  const [isDataLoaded, setIsDataLoaded] = useState(false);

  // キャプチャ & パフォーマンス
  const [captureSource, setCaptureSource] = useState<CaptureSourceType>('idle');
  const [captureSize, setCaptureSize] = useState<{ width: number; height: number } | null>(null);
  const [screenMode, setScreenMode] = useState<ScreenMode>('idle');
  const [fps, setFps] = useState(0);
  const [latencyMs, setLatencyMs] = useState(0);
  const [activeModal, setActiveModal] = useState<'usage' | 'changelog' | 'bugReport' | null>(null);

  // 育成条件（初期値: SP=0, 適性=すべてG）
  const [availableSp, setAvailableSp] = useState<number>(0);
  const [isSpAutoDetected, setIsSpAutoDetected] = useState(false);
  const [aptitudes, setAptitudes] = useState<AptitudeState>(DEFAULT_APTITUDES);
  const [isAptitudeLocked, setIsAptitudeLocked] = useState(false);
  const [selectedCardId, setSelectedCardId] = useState<number | undefined>(undefined);
  const [isCardAutoDetected, setIsCardAutoDetected] = useState(false);
  const [awakeningLevel, setAwakeningLevel] = useState<number>(7);
  const [selectedScenarioId, setSelectedScenarioId] = useState<number | undefined>(undefined);
  const [connectedWindowLabel, setConnectedWindowLabel] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // スキル & ソルバー
  const [solverMode, setSolverMode] = useState<SolverMode>('grade');
  const [skills, setSkills] = useState<DetectedSkillItem[]>([]);
  const [solverResult, setSolverResult] = useState<SolverResult | null>(null);

  // 参照オブジェクト（レンダー中の読み書き禁止）
  const workerRef = useRef<RecognitionWorkerPool | null>(null);
  const captureManagerRef = useRef<CaptureManager | null>(null);
  const solverAdapterRef = useRef<SkillSolverAdapter | null>(null);
  const frameCountRef = useRef(0);
  const latencySumRef = useRef(0);
  const lastFpsCalcRef = useRef(0);
  const frameSeqRef = useRef(0);
  const lastCaptureSizeRef = useRef<{ width: number; height: number } | null>(null);
  const lastDetectedSkillsRef = useRef<DetectedSkillItem[] | null>(null);
  const lastAutoSpRef = useRef<number | undefined>(undefined);
  const lastAutoAptitudesRef = useRef<Partial<AptitudeState> | undefined>(undefined);
  const lastAutoCardIdRef = useRef<number | undefined>(undefined);
  const lastAutoAwakeningRef = useRef<number | undefined>(undefined);

  const resetAutoDetectionRefs = useCallback(() => {
    lastAutoSpRef.current = undefined;
    lastAutoAptitudesRef.current = undefined;
    lastAutoCardIdRef.current = undefined;
    lastAutoAwakeningRef.current = undefined;
  }, []);

  // 1. 初期ロード (マスタデータ)
  useEffect(() => {
    const store = MasterStore.getInstance();
    store
      .load(`${import.meta.env.BASE_URL}data/skill_master.json`)
      .then((data) => {
        setCards(data.cards);
        setScenarios(data.scenarios);
        if (data.scenarios.length > 0) {
          setSelectedScenarioId(data.scenarios[data.scenarios.length - 1].id);
        }
        solverAdapterRef.current = new SkillSolverAdapter(store);
        setIsDataLoaded(true);
      })
      .catch((err) => {
        console.error('Failed to load master data:', err);
      });
  }, []);

  // 2. Web Worker Pool 初期化と PULL型フレーム供給接続
  useEffect(() => {
    if (!isDataLoaded) return;

    lastFpsCalcRef.current = performance.now();
    const worker = new RecognitionWorkerPool({
      masterStore: MasterStore.getInstance(),
    });
    workerRef.current = worker;

    worker.onmessage = (e: MessageEvent<WorkerToMainMessage>) => {
      const msg = e.data;
      switch (msg.type) {
        case 'ready':
          console.info(`[Main] Recognition Worker is ready (pool=${worker.getPoolSize()})`);
          break;

        case 'requestFrame':
          captureManagerRef.current?.onPullFrameRequest();
          break;

        case 'recognitionResult': {
          setScreenMode((prev) => (prev === msg.screenMode ? prev : msg.screenMode));

          frameCountRef.current++;
          latencySumRef.current += msg.latencyMs;
          const now = performance.now();
          if (lastFpsCalcRef.current === 0) {
            lastFpsCalcRef.current = now;
          } else if (now - lastFpsCalcRef.current >= 500) {
            setFps(Math.round((frameCountRef.current * 1000) / (now - lastFpsCalcRef.current)));
            setLatencyMs(Math.round(latencySumRef.current / frameCountRef.current));
            frameCountRef.current = 0;
            latencySumRef.current = 0;
            lastFpsCalcRef.current = now;
          }

          // Why compare against lastAuto*Ref: RecognitionAggregatorは確定済みの値を毎フレーム再送出するため、
          // 新たな自動検出値へ変化したフレームのみ反映し、ライブ共有・動画再生中の手動修正が次フレームで戻るのを防ぐ
          if (msg.detectedSkillPoint !== undefined && msg.detectedSkillPoint !== lastAutoSpRef.current) {
            lastAutoSpRef.current = msg.detectedSkillPoint;
            setAvailableSp((prev) => (prev === msg.detectedSkillPoint ? prev : msg.detectedSkillPoint!));
            setIsSpAutoDetected((prev) => (prev ? prev : true));
          }

          if (
            msg.screenMode === 'chara_detail' &&
            msg.detectedAptitudes &&
            !areAptitudesEqual(lastAutoAptitudesRef.current, msg.detectedAptitudes)
          ) {
            const incomingApt = msg.detectedAptitudes as Partial<AptitudeState>;
            lastAutoAptitudesRef.current = { ...incomingApt };
            setAptitudes((prev) => mergeAptitudesIfChanged(prev, incomingApt));
            setIsAptitudeLocked((prev) => (prev ? prev : true));
          }

          if (msg.detectedCardId && msg.detectedCardId !== lastAutoCardIdRef.current) {
            lastAutoCardIdRef.current = msg.detectedCardId;
            setSelectedCardId((prev) => (prev === msg.detectedCardId ? prev : msg.detectedCardId));
            setIsCardAutoDetected((prev) => (prev ? prev : true));
          }

          if (msg.detectedAwakeningLevel && msg.detectedAwakeningLevel !== lastAutoAwakeningRef.current) {
            lastAutoAwakeningRef.current = msg.detectedAwakeningLevel;
            setAwakeningLevel((prev) =>
              prev === msg.detectedAwakeningLevel ? prev : msg.detectedAwakeningLevel!
            );
          }

          // スキルリストの蓄積更新（参照同一フレームは O(1) スキップ・イミュータブル更新）
          if (
            (msg.detectedSkills.length > 0 || (lastDetectedSkillsRef.current?.length ?? 0) > 0) &&
            msg.detectedSkills !== lastDetectedSkillsRef.current
          ) {
            lastDetectedSkillsRef.current = msg.detectedSkills;
            const incomingSkills = msg.detectedSkills;
            setSkills((prev) => mergeRecognizedSkills(prev, incomingSkills));
          }
          break;
        }

        case 'log':
          console.log(`[Worker:${msg.level}]`, msg.message);
          break;
      }
    };

    const initMsg: MainToWorkerMessage = {
      type: 'init',
      masterDataUrl: new URL(`${import.meta.env.BASE_URL}data/skill_master.json`, window.location.origin).href,
    };
    worker.postMessage(initMsg);

    const capture = new CaptureManager({
      onFrameCaptured: (bitmap: ImageBitmap, timestamp: number) => {
        // postMessage の transfer 前にサイズを取得し、解像度変化時のみ state を更新して 60fps 毎の不要な再レンダーを防ぐ
        const w = bitmap.width;
        const h = bitmap.height;
        const prevSize = lastCaptureSizeRef.current;
        if (!prevSize || prevSize.width !== w || prevSize.height !== h) {
          const nextSize = { width: w, height: h };
          lastCaptureSizeRef.current = nextSize;
          setCaptureSize(nextSize);
        }
        const frameMsg: MainToWorkerMessage = {
          type: 'frame',
          seq: ++frameSeqRef.current,
          bitmap,
          timestamp,
          isStaticImage: captureManagerRef.current?.getCurrentSource() === 'image',
        };
        worker.postMessage(frameMsg, [bitmap]);
      },
      onSourceChanged: (source: CaptureSourceType) => {
        setCaptureSource(source);
        if (source === 'idle') {
          lastCaptureSizeRef.current = null;
          resetAutoDetectionRefs();
          setCaptureSize(null);
          setScreenMode('idle');
          setFps(0);
          setLatencyMs(0);
          frameCountRef.current = 0;
          latencySumRef.current = 0;
          lastFpsCalcRef.current = performance.now();
          setConnectedWindowLabel(null);
        }
      },
      onWindowValidated: (label: string) => {
        setConnectedWindowLabel(label);
        setErrorMessage(null);
      },
      onError: (err: Error) => {
        console.error('[Capture] Error:', err);
        setErrorMessage(err.message);
      },
    });
    captureManagerRef.current = capture;

    return () => {
      capture.stopCapture();
      worker.terminate();
      workerRef.current = null;
      captureManagerRef.current = null;
    };
  }, [isDataLoaded, resetAutoDetectionRefs]);

  // 進化可能フラグをマスタ・選択中ウマ娘・シナリオ・覚醒Lvから純粋導出
  const effectiveSkills = useMemo(() => {
    if (!isDataLoaded || skills.length === 0) return skills;
    const store = MasterStore.getInstance();
    let changed = false;
    const next = skills.map((s) => {
      const rawBadge = s.hasEvoBadge ?? s.canEvolve;
      const canEvolve = store.isSkillEvolvable(
        s.id,
        selectedCardId,
        selectedScenarioId,
        rawBadge,
        awakeningLevel
      );
      if (canEvolve !== s.canEvolve || s.hasEvoBadge !== rawBadge) {
        changed = true;
        return { ...s, hasEvoBadge: rawBadge, canEvolve };
      }
      return s;
    });
    return changed ? next : skills;
  }, [skills, selectedCardId, selectedScenarioId, awakeningLevel, isDataLoaded]);

  // 3. ソルバー計算の実行
  useEffect(() => {
    const timerId = window.setTimeout(() => {
      if (!solverAdapterRef.current) return;

      const lockedIds = effectiveSkills.filter((s) => s.isLocked).map((s) => s.id);
      const excludedIds = effectiveSkills.filter((s) => s.isExcluded).map((s) => s.id);

      solverAdapterRef.current
        .solve(effectiveSkills, {
          availableSp,
          aptitudes,
          selectedCardId,
          selectedScenarioId,
          awakeningLevel,
          lockedSkillIds: lockedIds,
          excludedSkillIds: excludedIds,
          mode: solverMode,
        })
        .then((res) => {
          setSolverResult(res);
        })
        .catch((err) => {
          console.error('[Solver] Solve error:', err);
        });
    }, 60);

    return () => window.clearTimeout(timerId);
  }, [
    effectiveSkills,
    availableSp,
    aptitudes,
    selectedCardId,
    selectedScenarioId,
    awakeningLevel,
    solverMode,
  ]);

  // 操作ハンドラ
  const handleStartLive = useCallback(async () => {
    resetAutoDetectionRefs();
    try {
      await captureManagerRef.current?.startLiveCapture();
    } catch (err) {
      console.warn('Live capture canceled or failed:', err);
    }
  }, [resetAutoDetectionRefs]);

  const handleStopCapture = useCallback(() => {
    captureManagerRef.current?.stopCapture();
  }, []);

  const handleImportFile = useCallback(
    async (file: File) => {
      const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/i.test(file.name);
      const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(file.name);
      if (isVideo || isImage) {
        resetAutoDetectionRefs();
      }
      try {
        if (isVideo) {
          await captureManagerRef.current?.loadVideoFile(file);
        } else if (isImage) {
          await captureManagerRef.current?.loadImageFile(file);
        }
      } catch (err) {
        console.warn('File import failed:', err);
        setErrorMessage(
          err instanceof Error ? err.message : 'ファイルの読み込みに失敗しました。'
        );
      }
    },
    [resetAutoDetectionRefs]
  );

  const getVideoElement = useCallback(() => {
    return captureManagerRef.current?.getVideoElement() ?? null;
  }, []);

  const getStaticImageBitmap = useCallback(() => {
    return captureManagerRef.current?.getStaticImageBitmap() ?? null;
  }, []);

  const handleTogglePlayPause = useCallback(() => {
    captureManagerRef.current?.togglePlayPause();
  }, []);

  const handleSeekVideo = useCallback((timeSec: number) => {
    captureManagerRef.current?.seekVideo(timeSec);
  }, []);

  const handleSpChange = useCallback((sp: number) => {
    const normalized = Number.isFinite(sp) ? Math.max(0, Math.min(99999, Math.trunc(sp))) : 0;
    setAvailableSp(normalized);
    setIsSpAutoDetected(false);
  }, []);

  const handleAptitudeChange = useCallback((field: keyof AptitudeState, rank: AptitudeRank) => {
    setAptitudes((prev) => ({ ...prev, [field]: rank }));
    setIsAptitudeLocked(false);
  }, []);

  const handleCardSelect = useCallback((id: number) => {
    setSelectedCardId(id || undefined);
    setIsCardAutoDetected(false);
  }, []);

  const handleScenarioSelect = useCallback((id: number) => {
    setSelectedScenarioId(id || undefined);
  }, []);

  const handleApplySkill = useCallback((skillId: number) => {
    setSkills((prev) =>
      prev.map((s) =>
        s.id === skillId
          ? {
              ...s,
              // Why 'selected' for negative gradeValue: 紫スキルは解除予約('selected')が除去済状態を意味するため
              state: (s.gradeValue < 0 ? 'selected' : 'acquired') as SkillState,
              manualStateOverride: true,
            }
          : s
      )
    );
  }, []);

  const handleToggleLock = useCallback((skillId: number) => {
    setSkills((prev) =>
      prev.map((s) => (s.id === skillId ? { ...s, isLocked: !s.isLocked } : s))
    );
  }, []);

  const handleToggleExclude = useCallback((skillId: number) => {
    setSkills((prev) => toggleSkillExclude(prev, skillId));
  }, []);

  const handleSkillStateChange = useCallback((skillId: number, state: SkillState) => {
    setSkills((prev) =>
      prev.map((s) => (s.id === skillId ? { ...s, state, manualStateOverride: true } : s))
    );
  }, []);

  const handleSkillCostChange = useCallback((skillId: number, newCost: number) => {
    setSkills((prev) =>
      prev.map((s) =>
        s.id === skillId ? { ...s, recognizedCost: newCost, manualCostOverride: true } : s
      )
    );
  }, []);

  const handleClearSkills = useCallback(() => {
    lastDetectedSkillsRef.current = null;
    setSkills([]);
    frameCountRef.current = 0;
    latencySumRef.current = 0;
    lastFpsCalcRef.current = performance.now();
    // Why scope='skills': UI側と同様にスキル蓄積のみをクリアし、確定済みSP・適性・育成ウマ娘の非対称消失を防ぐ
    workerRef.current?.postMessage({ type: 'reset', scope: 'skills' } as MainToWorkerMessage);
  }, []);

  const handleOpenUsage = useCallback(() => {
    setActiveModal('usage');
  }, []);

  const handleOpenChangelog = useCallback(() => {
    setActiveModal('changelog');
  }, []);

  const handleOpenBugReport = useCallback(() => {
    setActiveModal('bugReport');
  }, []);

  const handleCloseModal = useCallback(() => {
    setActiveModal(null);
  }, []);

  const resolutionCheck = useMemo(
    () => (captureSize ? checkCaptureResolution(captureSize.width, captureSize.height) : null),
    [captureSize]
  );

  // 1. ヘッダー操作バー (タイトルなし)
  return (
    <div className="flex flex-col min-h-screen lg:h-screen text-[#794016]">
      {/* 1. ヘッダー操作バー (タイトルなし) */}
      <HeaderBar
        captureSource={captureSource}
        screenMode={screenMode}
        fps={fps}
        latencyMs={latencyMs}
        connectedWindowLabel={connectedWindowLabel}
        onStartLive={handleStartLive}
        onStopCapture={handleStopCapture}
        onImportFile={handleImportFile}
        onOpenUsage={handleOpenUsage}
        onOpenChangelog={handleOpenChangelog}
        onOpenBugReport={handleOpenBugReport}
      />

      {errorMessage && (
        <div className="bg-[#fff1f2] border-b border-[#fda4af] px-3 py-1.5 text-xs text-[#9f1239] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-bold">
            <span>ウィンドウ共有エラー:</span>
            <span>{errorMessage}</span>
          </div>
          <UmaButton variant="white" size="xs" className="px-2.5 text-xs" onClick={() => setErrorMessage(null)}>
            閉じる
          </UmaButton>
        </div>
      )}

      {captureSource !== 'idle' && resolutionCheck?.isLowResolution && (
        <div className="bg-[#fffbeb] border-b border-[#fcd34d] px-3 py-1.5 text-xs text-[#92400e] flex items-center gap-2 font-bold">
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#d97706]" aria-hidden="true" />
          <span>
            {`ウィンドウが小さいため認識精度が低下する恐れがあります（現在: ${resolutionCheck.width}×${resolutionCheck.height}px / 推奨: ${resolutionCheck.recommendedWidth}×${resolutionCheck.recommendedHeight}px 以上）`}
          </span>
        </div>
      )}

      {/* メインワークスペース: 左サイドバー(条件・プレビュー) + 右2ペイン(推奨・認識済) */}
      <main className="flex-1 p-2.5 flex flex-col lg:flex-row gap-2.5 max-w-[1440px] mx-auto w-full min-h-0">
        {/* 左サイドバー: 育成条件 & ミニプレビュー */}
        <aside className="w-full lg:w-[330px] xl:w-[350px] shrink-0 flex flex-col gap-2.5 lg:overflow-y-auto">
          <ConditionPanel
            mode={solverMode}
            onModeChange={setSolverMode}
            availableSp={availableSp}
            onSpChange={handleSpChange}
            isSpAutoDetected={isSpAutoDetected}
            aptitudes={aptitudes}
            onAptitudeChange={handleAptitudeChange}
            isAptitudeLocked={isAptitudeLocked}
            cards={cards}
            selectedCardId={selectedCardId}
            onCardSelect={handleCardSelect}
            isCardAutoDetected={isCardAutoDetected}
            awakeningLevel={awakeningLevel}
            onAwakeningLevelChange={setAwakeningLevel}
            scenarios={scenarios}
            selectedScenarioId={selectedScenarioId}
            onScenarioSelect={handleScenarioSelect}
          />

          <CapturePreview
            captureSource={captureSource}
            getVideoElement={getVideoElement}
            getStaticImageBitmap={getStaticImageBitmap}
            onTogglePlayPause={handleTogglePlayPause}
            onSeekVideo={handleSeekVideo}
            onFileDrop={handleImportFile}
          />
        </aside>

        {/* 右メインエリア: 左=最適推奨 / 右=認識済みスキル一覧 */}
        <div className="flex-1 min-w-0 grid grid-cols-1 xl:grid-cols-2 gap-2.5 min-h-0">
          <OptimizationPanel
            mode={solverMode}
            solverResult={solverResult}
            availableSp={availableSp}
            onApplySkill={handleApplySkill}
            onToggleLock={handleToggleLock}
            onToggleExclude={handleToggleExclude}
          />

          <RecognizedSkillsPanel
            skills={effectiveSkills}
            onSkillStateChange={handleSkillStateChange}
            onSkillCostChange={handleSkillCostChange}
            onToggleLock={handleToggleLock}
            onToggleExclude={handleToggleExclude}
            onClearSkills={handleClearSkills}
          />
        </div>
      </main>

      <footer className="px-3 py-1 border-t border-[#d6d3dc] bg-white/85 text-[11px] text-[#7a6858] flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 shrink-0">
        <span>
          非公式ツールです。「ウマ娘 プリティーダービー」に関する著作権・商標権は株式会社Cygamesに帰属します。
        </span>
      </footer>

      <UsageModal isOpen={activeModal === 'usage'} onClose={handleCloseModal} />
      <ChangelogModal isOpen={activeModal === 'changelog'} onClose={handleCloseModal} />
      <BugReportModal isOpen={activeModal === 'bugReport'} onClose={handleCloseModal} />
    </div>
  );
}
export default App;

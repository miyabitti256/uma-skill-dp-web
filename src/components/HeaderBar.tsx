import { useRef } from 'react';
import { Bug, HelpCircle, History } from 'lucide-react';
import { ScreenMode } from '../types/recognition.ts';
import { CaptureSourceType } from '../capture/captureManager.ts';
import { UmaBadge, UmaBadgeTone, UmaButton } from './ui/index.ts';

interface HeaderBarProps {
  captureSource: CaptureSourceType;
  screenMode: ScreenMode;
  fps: number;
  latencyMs: number;
  connectedWindowLabel?: string | null;
  onStartLive: () => void;
  onStopCapture: () => void;
  onImportFile: (file: File) => void;
  onOpenUsage: () => void;
  onOpenChangelog: () => void;
  onOpenBugReport: () => void;
}

function getScreenModeBadge(
  mode: ScreenMode,
  source: CaptureSourceType
): { text: string; tone: UmaBadgeTone } {
  switch (mode) {
    case 'normal':
      return { text: '通常表示', tone: 'green' };
    case 'compact':
      return { text: '説明省略', tone: 'blue' };
    case 'chara_detail':
      return { text: '適性詳細', tone: 'pink' };
    default:
      return source !== 'idle'
        ? { text: '解析中 (ホーム/他)', tone: 'amber' }
        : { text: '待機中', tone: 'gray' };
  }
}

export function HeaderBar({
  captureSource,
  screenMode,
  fps,
  latencyMs,
  connectedWindowLabel,
  onStartLive,
  onStopCapture,
  onImportFile,
  onOpenUsage,
  onOpenChangelog,
  onOpenBugReport,
}: HeaderBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modeBadge = getScreenModeBadge(screenMode, captureSource);

  return (
    <header className="uma-header-bar px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 sticky top-0 z-50">
      {/* 左側: キャプチャ操作（タイトルなし） */}
      <div className="flex items-center gap-2 flex-wrap">
        {captureSource === 'idle' ? (
          <UmaButton
            variant="white"
            size="sm"
            onClick={onStartLive}
            title="ウマ娘ウィンドウを画面共有してリアルタイム認識"
          >
            ウィンドウ共有
          </UmaButton>
        ) : (
          <div className="flex items-center gap-2">
            <UmaButton variant="pink" size="sm" onClick={onStopCapture}>
              停止
            </UmaButton>
            {connectedWindowLabel && (
              <UmaBadge
                variant="status"
                tone="green"
                dot
                className="hidden md:inline-flex bg-white/95 border-[#4e9606] shadow-[0_2px_0_rgba(57,105,0,0.2)]"
              >
                <span className="truncate max-w-[200px]" title={connectedWindowLabel}>
                  {connectedWindowLabel}
                </span>
              </UmaBadge>
            )}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/webm,image/png,image/jpeg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onImportFile(file);
              e.target.value = '';
            }
          }}
        />

        <UmaButton
          variant="white"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          title="動画 (.mp4 / .webm) や画像 (.png / .jpg) を読み込み"
        >
          動画/画像読込
        </UmaButton>
      </div>

      {/* 右側: 計測ステータス & 画面モード */}
      <div className="flex items-center gap-1.5 text-xs flex-wrap">
        <div className="flex items-center gap-1.5 text-[#3c8604] bg-white/95 px-2.5 py-0.5 rounded-lg border-2 border-[#4e9606] shadow-[0_2px_0_rgba(57,105,0,0.2)] font-mono font-bold tabular-nums">
          <span>{fps} FPS</span>
          <span className="text-[#c6c3cc]">|</span>
          <span>{latencyMs}ms</span>
        </div>

        <UmaBadge variant="status" tone={modeBadge.tone} dot>
          {modeBadge.text}
        </UmaBadge>

        <UmaButton
          variant="white"
          size="sm"
          className="px-2.5"
          onClick={onOpenUsage}
          title="使い方を確認"
        >
          <HelpCircle className="w-3.5 h-3.5 text-[#56b308]" />
          使い方
        </UmaButton>

        <UmaButton
          variant="white"
          size="sm"
          className="px-2.5"
          onClick={onOpenChangelog}
          title="更新履歴を確認"
        >
          <History className="w-3.5 h-3.5 text-[#56b308]" />
          更新履歴
        </UmaButton>

        <UmaButton
          variant="white"
          size="sm"
          className="px-2.5"
          onClick={onOpenBugReport}
          title="バグ報告や要望を送信"
        >
          <Bug className="w-3.5 h-3.5 text-[#e43f8c]" />
          バグ報告はこちら
        </UmaButton>
      </div>
    </header>
  );
}

import { UmaBadge } from './UmaBadge.tsx';

interface UmaSpInputProps {
  value: number;
  onChange: (sp: number) => void;
  isAutoDetected?: boolean;
  label?: string;
  min?: number;
  max?: number;
}

/**
 * 斜めカット緑リボン＋オレンジ数値入力＋Pt単位の所持スキルPtカプセル。
 */
export function UmaSpInput({
  value,
  onChange,
  isAutoDetected = false,
  label = '現在のスキルPt',
  min = 0,
  max = 99999,
}: UmaSpInputProps) {
  return (
    <div className="uma-skillpt-bar">
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="uma-skillpt-ribbon shrink-0">{label}</span>
        {isAutoDetected && (
          <UmaBadge variant="info" tone="green" className="shrink-0">
            自動認識
          </UmaBadge>
        )}
      </div>
      <div className="flex items-baseline gap-1 shrink-0">
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => {
            const raw = Number(e.target.value);
            const normalized = Number.isFinite(raw)
              ? Math.max(min, Math.min(max, Math.trunc(raw)))
              : min;
            onChange(normalized);
          }}
          className="w-[88px] bg-transparent text-right text-xl font-black text-[#ff911c] focus:outline-none focus:ring-2 focus:ring-[#76c30f]/50 rounded px-1 font-mono tabular-nums leading-none"
        />
        <span className="text-xs font-extrabold text-[#8b6a52]">Pt</span>
      </div>
    </div>
  );
}

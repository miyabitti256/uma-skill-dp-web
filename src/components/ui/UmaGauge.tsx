interface UmaGaugeProps {
  percent: number;
  className?: string;
}

/**
 * チャコールトラック＋ライム斜め縞アニメーション付き進捗ゲージ。
 */
export function UmaGauge({ percent, className = '' }: UmaGaugeProps) {
  const clamped = Math.max(0, Math.min(100, percent));

  return (
    <div className={`uma-gauge-track ${className}`.trim()}>
      <div className="uma-gauge-fill" style={{ width: `${clamped}%` }} />
    </div>
  );
}

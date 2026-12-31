import { useEffect, useId, useRef, useState } from 'react';
import { ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { MIN_TARGET_KB, formatKB } from '../formats';

interface TargetSizeSliderProps {
  targetKB: number;
  maxKB: number;
  originalSizeBytes: number | null;
  onChange: (kb: number) => void;
}

const LOG_STEPS = 1000;

function kbToLogPos(kb: number, minKB: number, maxKB: number): number {
  const clamped = Math.max(minKB, Math.min(maxKB, kb));
  const ratio = Math.log(clamped / minKB) / Math.log(Math.max(1.01, maxKB / minKB));
  return Math.round(ratio * LOG_STEPS);
}

function logPosToKB(pos: number, minKB: number, maxKB: number): number {
  const ratio = Math.max(0, Math.min(1, pos / LOG_STEPS));
  const raw = minKB * Math.pow(maxKB / minKB, ratio);
  if (raw >= 1024 * 100) return Math.round(raw / 1024) * 1024; // 1 MB steps above 100 MB
  if (raw >= 1024 * 10) return Math.round(raw / 256) * 256;   // 256 KB steps above 10 MB
  if (raw >= 1024) return Math.round(raw / 64) * 64;          // 64 KB steps above 1 MB
  return Math.round(raw / 5) * 5;
}

export function TargetSizeSlider({
  targetKB,
  maxKB,
  originalSizeBytes,
  onChange,
}: TargetSizeSliderProps) {
  const sliderId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const safeMax = Math.max(MIN_TARGET_KB + 100, maxKB);
  const useLogScale = safeMax > 25000; // Logarithmic scale makes picking 5 MB / 10 MB effortless on 4 GB files!
  const clampedValue = Math.max(MIN_TARGET_KB, Math.min(safeMax, Math.round(targetKB)));
  const step = safeMax > 10000 ? 50 : safeMax > 2000 ? 10 : 5;

  const [unit, setUnit] = useState<'KB' | 'MB'>(clampedValue >= 2048 ? 'MB' : 'KB');
  const formatDraft = (kb: number, u: 'KB' | 'MB') =>
    u === 'MB' ? String(Number((kb / 1024).toFixed(2))) : String(Math.round(kb));
  const [draft, setDraft] = useState<string>(() => formatDraft(clampedValue, unit));

  useEffect(() => {
    setDraft(formatDraft(clampedValue, unit));
  }, [clampedValue, unit]);

  const sliderMin = useLogScale ? 0 : MIN_TARGET_KB;
  const sliderMax = useLogScale ? LOG_STEPS : safeMax;
  const sliderVal = useLogScale ? kbToLogPos(clampedValue, MIN_TARGET_KB, safeMax) : clampedValue;

  // Sync CSS custom properties on the native range input (fallback for Safari / older browsers)
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.setProperty('--attr-min', String(sliderMin));
    el.style.setProperty('--attr-max', String(sliderMax));
    el.style.setProperty('--control-value', String(sliderVal));
  }, [sliderMin, sliderMax, sliderVal]);

  const origKB = originalSizeBytes ? originalSizeBytes / 1024 : null;
  const estSavings =
    origKB && origKB > clampedValue
      ? Math.round(((origKB - clampedValue) / origKB) * 100)
      : null;

  const qualityNote =
    !origKB || clampedValue >= origKB * 0.7
      ? 'Virtually Lossless Fidelity'
      : clampedValue >= origKB * 0.35
      ? 'High Visual Preservation'
      : useLogScale
      ? 'Deep Optimization / Split Ready'
      : 'Smart Bitrate / Codec Optimization';

  const rawPresets = [100, 250, 500, 1024, 5120, 10240, 25600, 51200, 102400, 512000, 1048576];
  const presets = rawPresets.filter((p) => p <= safeMax);
  if (!presets.includes(100)) presets.unshift(100);

  const commitDraft = (raw: string, activeUnit: 'KB' | 'MB') => {
    const n = Number(raw);
    const kbVal = Number.isFinite(n) ? (activeUnit === 'MB' ? Math.round(n * 1024) : Math.round(n)) : MIN_TARGET_KB;
    const committed = Math.max(MIN_TARGET_KB, Math.min(safeMax, kbVal));
    setDraft(formatDraft(committed, activeUnit));
    onChange(committed);
  };

  return (
    <div className="panel-section">
      <div className="section-label-row">
        <label className="section-label" htmlFor={sliderId}>
          <SlidersHorizontal size={16} />
          Target Size After Compression
        </label>
        <span className="guard-badge" title="Slider cannot go below 100 KB to protect output quality">
          <ShieldCheck size={14} />
          Min 100 KB Locked
        </span>
      </div>

      <div className="slider-box">
        <div className="slider-readout-row">
          <div>
            <div className="target-size-value">{formatKB(clampedValue)}</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
              {qualityNote}
              {estSavings !== null ? ` • ~${estSavings}% smaller` : ''}
              {useLogScale ? ' • Log Scale' : ''}
            </div>
          </div>

          <div className="kb-input-group">
            <input
              type="number"
              className="kb-input"
              aria-label={`Target size in ${unit} (minimum 100 KB)`}
              min={unit === 'MB' ? 0.1 : MIN_TARGET_KB}
              max={unit === 'MB' ? Number((safeMax / 1024).toFixed(2)) : safeMax}
              step={unit === 'MB' ? 0.5 : 1}
              value={draft}
              onChange={(e) => {
                const raw = e.target.value;
                setDraft(raw);
                const n = Number(raw);
                const kb = unit === 'MB' ? Math.round(n * 1024) : Math.round(n);
                if (raw !== '' && Number.isFinite(n) && kb >= MIN_TARGET_KB) {
                  onChange(Math.min(safeMax, kb));
                }
              }}
              onBlur={() => commitDraft(draft, unit)}
            />
            <button
              type="button"
              onClick={() => {
                const nextUnit: 'KB' | 'MB' = unit === 'KB' ? 'MB' : 'KB';
                setUnit(nextUnit);
                setDraft(formatDraft(clampedValue, nextUnit));
              }}
              title="Toggle KB / MB input"
              style={{
                border: 0,
                background: 'var(--bg-surface-strong)',
                color: 'var(--text-primary)',
                borderRadius: '6px',
                padding: '0.2rem 0.45rem',
                fontFamily: 'var(--font-mono)',
                fontSize: '0.74rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {unit}
            </button>
          </div>
        </div>

        <input
          ref={inputRef}
          id={sliderId}
          type="range"
          className="flux-slider"
          min={sliderMin}
          max={sliderMax}
          step={useLogScale ? 1 : step}
          value={sliderVal}
          aria-valuetext={`${formatKB(clampedValue)} target output size`}
          onChange={(e) => {
            const rawVal = Number(e.target.value);
            const nextKB = useLogScale ? logPosToKB(rawVal, MIN_TARGET_KB, safeMax) : rawVal;
            onChange(Math.max(MIN_TARGET_KB, Math.min(safeMax, nextKB)));
          }}
        />

        <div className="slider-scale-labels">
          <span>100 KB (Floor)</span>
          <span>
            {useLogScale
              ? formatKB(logPosToKB(LOG_STEPS / 2, MIN_TARGET_KB, safeMax))
              : formatKB(Math.round((MIN_TARGET_KB + safeMax) / 2))}
          </span>
          <span>{formatKB(safeMax)}</span>
        </div>

        <div className="preset-row" role="group" aria-label="Quick target size presets">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              className={`preset-chip ${clampedValue === p ? 'is-active' : ''}`}
              onClick={() => onChange(p)}
            >
              {p === 100 ? '100 KB (Min)' : formatKB(p)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

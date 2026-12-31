import { useEffect, useId, useRef, useState } from 'react';
import { Clock, X } from 'lucide-react';
import { MediaCategory } from '../formats';

interface ProgressPanelProps {
  progress: number;
  stage: string;
  startedAt: number | null;
  fileSizeBytes: number;
  category: MediaCategory;
  isFinishing: boolean;
  onReached100?: () => void;
  onCancel?: () => void;
}

function formatDurationShort(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '< 1s';
  if (sec < 1) return '< 1s';
  if (sec < 60) return `${Math.ceil(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.ceil(sec % 60);
  return `${m}m ${s}s`;
}

function initialBaselineSeconds(bytes: number, category: MediaCategory): number {
  const mb = Math.max(0.2, bytes / (1024 * 1024));
  if (category === 'video') return Math.max(2, Math.round(mb * 1.4));
  if (category === 'archive') return Math.max(1, Math.round(mb * 0.12));
  if (category === 'image') return Math.max(1, Math.round(mb * 0.5));
  return Math.max(1, Math.round(mb * 0.3));
}

export function ProgressPanel({
  progress,
  stage,
  startedAt,
  fileSizeBytes,
  category,
  isFinishing,
  onReached100,
  onCancel,
}: ProgressPanelProps) {
  const ringRef = useRef<HTMLProgressElement>(null);
  const linearId = useId();

  const [displayPct, setDisplayPct] = useState<number>(1);
  const [elapsedSec, setElapsedSec] = useState<number>(0);

  const displayRef = useRef<number>(1);
  const targetRef = useRef<number>(Math.max(1, progress));
  const finishingRef = useRef<boolean>(isFinishing);
  const reachedCalledRef = useRef<boolean>(false);
  const onReachedRef = useRef(onReached100);
  onReachedRef.current = onReached100;

  // Enforce strict monotonicity on incoming target progress
  useEffect(() => {
    const next = Math.max(targetRef.current, Math.min(100, progress));
    targetRef.current = isFinishing ? 100 : Math.min(99, next);
    finishingRef.current = isFinishing;
  }, [progress, isFinishing]);

  // Reset only when a new job starts (startedAt changes)
  useEffect(() => {
    displayRef.current = 1;
    targetRef.current = Math.max(1, progress);
    finishingRef.current = false;
    reachedCalledRef.current = false;
    setDisplayPct(1);
    setElapsedSec(0);
  }, [startedAt]);

  // Smooth step-by-step animated counter via requestAnimationFrame
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;

      if (startedAt) {
        setElapsedSec(Math.max(0, (now - startedAt) / 1000));
      }

      const target = finishingRef.current ? 100 : targetRef.current;
      const cur = displayRef.current;

      if (cur < target) {
        // Move smoothly: faster catchup when gap is big, ~35%/sec minimum when finishing
        const gap = target - cur;
        const speed = finishingRef.current ? Math.max(55, gap * 5) : Math.max(18, gap * 3.5);
        const nextVal = Math.min(target, cur + speed * dt);
        displayRef.current = nextVal;
        setDisplayPct(Math.min(100, Math.floor(nextVal)));
      } else if (!finishingRef.current && cur < 93) {
        // Gentle creep between server milestones so UI feels alive without ever passing 93% prematurely
        const creepCeiling = Math.min(93, target + 5);
        if (cur < creepCeiling) {
          displayRef.current = Math.min(creepCeiling, cur + 3.5 * dt);
          setDisplayPct(Math.floor(displayRef.current));
        }
      }

      if (finishingRef.current && displayRef.current >= 99.6) {
        displayRef.current = 100;
        setDisplayPct(100);
        if (!reachedCalledRef.current) {
          reachedCalledRef.current = true;
          setTimeout(() => onReachedRef.current?.(), 180);
        }
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [startedAt]);

  useEffect(() => {
    const el = ringRef.current;
    if (!el) return;
    el.style.setProperty('--value', String(displayPct));
  }, [displayPct]);

  // Calculate live ETA from real measured throughput blended with baseline estimate
  const baselineSec = initialBaselineSeconds(fileSizeBytes, category);
  let etaLabel = 'Done!';
  if (displayPct < 100) {
    const serverPct = Math.max(0, Math.min(99, progress));
    // Prefer real server progress rate (avoids fake creep distorting ETA)
    const ratePct = serverPct >= 10 ? serverPct : displayPct;
    if (ratePct >= 10 && elapsedSec >= 0.05) {
      const rateEta = (elapsedSec / ratePct) * (100 - ratePct);
      // Fast jobs trust real speed immediately; slower jobs blend smoothly up to 35%
      const weight = ratePct >= 35 || serverPct >= 25 ? 1 : Math.min(1, ratePct / 30);
      const blended = rateEta * weight + Math.max(0, baselineSec - elapsedSec) * (1 - weight);
      etaLabel = `Est. ~${formatDurationShort(blended)} left`;
    } else {
      etaLabel = `Est. ~${formatDurationShort(Math.max(1, baselineSec - elapsedSec))} left`;
    }
  }

  return (
    <div className="processing-card" role="status" aria-live="polite">
      <div className="progress-header-row">
        <div className="progress-ring-wrapper">
          <progress
            ref={ringRef}
            value={displayPct}
            max={100}
            aria-label="Compression progress"
            aria-valuetext={`${displayPct}% — ${stage}`}
            className="progress-ring"
          />
          <div className="progress-ring-content" aria-hidden="true">
            {displayPct}%
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 600, fontSize: '0.98rem' }}>
            {displayPct === 100 ? 'Complete!' : stage}
          </div>
          <label
            htmlFor={linearId}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem',
              flexWrap: 'wrap',
              fontSize: '0.78rem',
              color: 'var(--text-muted)',
              marginTop: '0.25rem',
              fontFamily: 'var(--font-mono)',
            }}
          >
            <Clock size={13} color="var(--accent-secondary)" />
            <span style={{ color: 'var(--accent-secondary)', fontWeight: 600 }}>{etaLabel}</span>
            <span>•</span>
            <span>{elapsedSec.toFixed(1)}s elapsed</span>
          </label>
        </div>

        {onCancel && !isFinishing && (
          <button
            type="button"
            className="icon-pill-btn"
            onClick={onCancel}
            aria-label="Cancel processing"
          >
            <X size={14} />
            Cancel
          </button>
        )}
      </div>

      <progress
        id={linearId}
        className="linear-progress"
        max={100}
        value={displayPct}
        aria-label="Processing stage progress"
      />
    </div>
  );
}

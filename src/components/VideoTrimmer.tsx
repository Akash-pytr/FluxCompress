import { useEffect, useRef, useState } from 'react';
import { Scissors } from 'lucide-react';

interface VideoTrimmerProps {
  videoUrl: string;
  startSec: string;
  endSec: string;
  onChangeStart: (v: string) => void;
  onChangeEnd: (v: string) => void;
}

export function VideoTrimmer({
  videoUrl,
  startSec,
  endSec,
  onChangeStart,
  onChangeEnd,
}: VideoTrimmerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState<number>(0);

  useEffect(() => {
    setDuration(0);
  }, [videoUrl]);

  const startVal = Number(startSec || 0);
  const endVal = endSec ? Number(endSec) : duration;

  return (
    <div style={{ marginTop: '0.85rem', padding: '0.85rem', borderRadius: '16px', background: 'var(--bg-surface-strong)', border: '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem 0.75rem', marginBottom: '0.5rem', fontSize: '0.8rem' }}>
        <span style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <Scissors size={14} color="var(--accent-secondary)" />
          Timeline Scrubber
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
          {duration > 0
            ? `${startVal.toFixed(1)}s – ${endVal.toFixed(1)}s (Clip: ${Math.max(0.5, endVal - startVal).toFixed(1)}s)`
            : 'Loading duration...'}
        </span>
      </div>

      <video
        ref={videoRef}
        src={videoUrl}
        controls
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDuration(d);
            if (!endSec) onChangeEnd(d.toFixed(1));
          }
        }}
        style={{ width: '100%', maxHeight: '200px', borderRadius: '10px', background: '#000', marginBottom: '0.6rem' }}
      />

      {duration > 0 && (
        <div className="trim-grid">
          <div>
            <label style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              Start: {startVal.toFixed(1)}s
            </label>
            <input
              type="range"
              className="flux-slider"
              min={0}
              max={Math.max(0.5, endVal - 0.5)}
              step={0.1}
              value={startVal}
              onChange={(e) => {
                const v = Number(e.target.value);
                onChangeStart(v.toFixed(1));
                if (videoRef.current) videoRef.current.currentTime = v;
              }}
            />
          </div>
          <div>
            <label style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              End: {endVal.toFixed(1)}s
            </label>
            <input
              type="range"
              className="flux-slider"
              min={Math.min(duration, startVal + 0.5)}
              max={duration}
              step={0.1}
              value={endVal}
              onChange={(e) => {
                const v = Number(e.target.value);
                onChangeEnd(v.toFixed(1));
                if (videoRef.current) videoRef.current.currentTime = v;
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

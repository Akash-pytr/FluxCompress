import { useRef, useState } from 'react';
import { Crop, RotateCcw } from 'lucide-react';

export interface CropBox {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

interface VisualCropperProps {
  imageUrl: string;
  value: CropBox | null;
  onChange: (box: CropBox | null) => void;
}

const DEFAULT_BOX: CropBox = { xPct: 0.1, yPct: 0.1, wPct: 0.8, hPct: 0.8 };

export function VisualCropper({ imageUrl, value, onChange }: VisualCropperProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragMode, setDragMode] = useState<'move' | 'resize' | null>(null);
  const startRef = useRef<{ mx: number; my: number; box: CropBox }>({
    mx: 0,
    my: 0,
    box: DEFAULT_BOX,
  });

  const box = value ?? DEFAULT_BOX;

  const onPointerDown = (mode: 'move' | 'resize', e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragMode(mode);
    startRef.current = { mx: e.clientX, my: e.clientY, box: { ...box } };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragMode || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dx = (e.clientX - startRef.current.mx) / rect.width;
    const dy = (e.clientY - startRef.current.my) / rect.height;
    const base = startRef.current.box;

    if (dragMode === 'move') {
      const nextX = Math.max(0, Math.min(1 - base.wPct, base.xPct + dx));
      const nextY = Math.max(0, Math.min(1 - base.hPct, base.yPct + dy));
      onChange({ ...base, xPct: nextX, yPct: nextY });
    } else {
      const nextW = Math.max(0.12, Math.min(1 - base.xPct, base.wPct + dx));
      const nextH = Math.max(0.12, Math.min(1 - base.yPct, base.hPct + dy));
      onChange({ ...base, wPct: nextW, hPct: nextH });
    }
  };

  const onPointerUp = () => setDragMode(null);

  return (
    <div style={{ marginTop: '0.85rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
        <span style={{ fontSize: '0.8rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <Crop size={14} color="var(--accent-primary)" />
          Drag box to move or pull corner handle to crop ({Math.round(box.wPct * 100)}% × {Math.round(box.hPct * 100)}%)
        </span>
        {value && (
          <button
            type="button"
            className="preset-chip"
            onClick={() => onChange(null)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
          >
            <RotateCcw size={12} /> Reset
          </button>
        )}
      </div>

      <div
        ref={containerRef}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        style={{
          position: 'relative',
          width: '100%',
          maxHeight: '260px',
          borderRadius: '14px',
          overflow: 'hidden',
          border: '1px solid var(--border-subtle)',
          background: '#0b1020',
          userSelect: 'none',
          touchAction: 'none',
        }}
      >
        <img
          src={imageUrl}
          alt="Interactive crop preview"
          draggable={false}
          style={{ width: '100%', maxHeight: '260px', objectFit: 'contain', display: 'block', opacity: 0.65 }}
        />

        <div
          onPointerDown={(e) => onPointerDown('move', e)}
          style={{
            position: 'absolute',
            left: `${box.xPct * 100}%`,
            top: `${box.yPct * 100}%`,
            width: `${box.wPct * 100}%`,
            height: `${box.hPct * 100}%`,
            border: '2px solid #22d3ee',
            boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.45)',
            cursor: 'move',
          }}
        >
          <div
            onPointerDown={(e) => onPointerDown('resize', e)}
            title="Drag to resize crop"
            style={{
              position: 'absolute',
              right: '-7px',
              bottom: '-7px',
              width: '16px',
              height: '16px',
              borderRadius: '4px',
              background: '#4f46e5',
              border: '2px solid #fff',
              cursor: 'nwse-resize',
            }}
          />
        </div>
      </div>
    </div>
  );
}

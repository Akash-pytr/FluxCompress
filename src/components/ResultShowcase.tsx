import { useEffect, useState } from 'react';
import { CheckCircle2, Download, MoveHorizontal, Sparkles } from 'lucide-react';
import { MediaCategory, formatBytes } from '../formats';

export interface JobResultData {
  downloadUrl: string;
  previewUrl?: string;
  fileName: string;
  mimeType: string;
  originalSize: number;
  outputSize: number;
  targetKB: number;
  qualityScore: number;
  note: string;
  durationMs?: number;
  meta?: Record<string, string | number | boolean>;
}

interface ResultShowcaseProps {
  category: MediaCategory;
  originalPreviewUrl: string | null;
  result: JobResultData;
}

export function ResultShowcase({ category, originalPreviewUrl, result }: ResultShowcaseProps) {
  const [splitPct, setSplitPct] = useState(50);
  const [textPreview, setTextPreview] = useState<string | null>(null);

  const savedBytes = result.originalSize - result.outputSize;
  const savedPct =
    result.originalSize > 0
      ? Math.round((savedBytes / result.originalSize) * 100)
      : 0;

  const isPreviewableImage =
    category === 'image' &&
    originalPreviewUrl &&
    result.previewUrl &&
    !result.fileName.toLowerCase().endsWith('.tiff');

  const isPreviewableVideo =
    category === 'video' &&
    result.previewUrl &&
    (result.fileName.endsWith('.mp4') ||
      result.fileName.endsWith('.webm') ||
      result.fileName.endsWith('.mov'));

  const isGifFromVideo = category === 'video' && result.fileName.endsWith('.gif') && result.previewUrl;

  const isPreviewableAudio =
    Boolean(result.previewUrl) &&
    /\.(mp3|wav|aac|m4a|ogg|flac)$/i.test(result.fileName);

  const isPlainPreviewDoc =
    category === 'document' &&
    result.previewUrl &&
    /\.(txt|csv|md)$/i.test(result.fileName);

  useEffect(() => {
    setTextPreview(null);
    if (!isPlainPreviewDoc || !result.previewUrl) return;
    let active = true;
    fetch(result.previewUrl)
      .then((r) => r.text())
      .then((txt) => {
        if (active) setTextPreview(txt.slice(0, 3500));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isPlainPreviewDoc, result.previewUrl]);

  return (
    <section className="result-showcase" aria-label="Compression Result">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
          <CheckCircle2 size={24} color="var(--success)" />
          <div>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', margin: 0 }}>
              Conversion & Compression Complete
            </h2>
            <p style={{ margin: '0.18rem 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              {result.note}
            </p>
          </div>
        </div>

        <a
          href={result.downloadUrl}
          download={result.fileName}
          className="download-btn"
        >
          <Download size={17} />
          Download {result.fileName.split('.').pop()?.toUpperCase()}
        </a>
      </div>

      {result.meta?.targetImpossible && (
        <div
          role="status"
          style={{
            marginTop: '0.9rem',
            padding: '0.75rem 0.95rem',
            borderRadius: '14px',
            background: 'rgba(217, 119, 6, 0.14)',
            border: '1px solid rgba(217, 119, 6, 0.35)',
            color: 'var(--warning)',
            fontSize: '0.84rem',
          }}
        >
          Requested target was below the physical entropy/quality floor. Download the smallest achieved archive above, or use <strong>Split Archive by Part Size</strong> below to divide it into exact-size chunks with zero data loss.
        </div>
      )}

      <div className="result-metrics-grid">
        <div className="metric-tile">
          <div className="metric-label">Original Size</div>
          <div className="metric-value">{formatBytes(result.originalSize)}</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Output Size</div>
          <div className="metric-value" style={{ color: 'var(--success)' }}>
            {formatBytes(result.outputSize)}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Size Reduction</div>
          <div className="metric-value">
            {savedPct >= 0 ? `-${savedPct}%` : `+${Math.abs(savedPct)}%`}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">
            Quality Fidelity{result.durationMs ? ` • ${(result.durationMs / 1000).toFixed(2)}s` : ''}
          </div>
          <div className="metric-value" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <Sparkles size={16} color="var(--accent-primary)" />
            {result.qualityScore}%
          </div>
        </div>
      </div>

      {isPreviewableImage && (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '0.8rem',
              color: 'var(--text-muted)',
              marginBottom: '0.5rem',
            }}
          >
            <span>Drag slider to compare Original vs Compressed quality</span>
            <span style={{ fontFamily: 'var(--font-mono)' }}>{splitPct}% split</span>
          </div>

          <div className="compare-stage">
            <div className="compare-layer">
              <img src={result.previewUrl} alt="Compressed output preview" />
            </div>
            <div
              className="compare-layer"
              style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
            >
              <img src={originalPreviewUrl!} alt="Original input preview" />
            </div>
            <div className="compare-divider" style={{ left: `${splitPct}%` }}>
              <div className="compare-handle">
                <MoveHorizontal size={16} />
              </div>
            </div>
            <span className="compare-tag compare-tag--left">
              Original • {formatBytes(result.originalSize)}
            </span>
            <span className="compare-tag compare-tag--right">
              Compressed • {formatBytes(result.outputSize)}
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={splitPct}
              aria-label="Compare original and compressed image split position"
              className="compare-range-overlay"
              onChange={(e) => setSplitPct(Number(e.target.value))}
            />
          </div>
        </div>
      )}

      {isPreviewableVideo && (
        <div style={{ marginTop: '0.75rem' }}>
          <video
            src={result.previewUrl}
            controls
            style={{
              width: '100%',
              maxHeight: '360px',
              borderRadius: '16px',
              background: '#000',
              border: '1px solid var(--border-subtle)',
            }}
          />
        </div>
      )}

      {isGifFromVideo && (
        <div style={{ marginTop: '0.75rem', textAlign: 'center' }}>
          <img
            src={result.previewUrl}
            alt="Converted animated GIF"
            style={{
              maxWidth: '100%',
              maxHeight: '340px',
              borderRadius: '16px',
              border: '1px solid var(--border-subtle)',
            }}
          />
        </div>
      )}

      {isPreviewableAudio && (
        <div style={{ marginTop: '0.85rem' }}>
          <audio src={result.previewUrl} controls style={{ width: '100%' }} />
        </div>
      )}

      {textPreview !== null && (
        <pre
          style={{
            marginTop: '0.75rem',
            padding: '1rem',
            borderRadius: '14px',
            background: 'var(--bg-surface-strong)',
            border: '1px solid var(--border-subtle)',
            maxHeight: '240px',
            overflow: 'auto',
            fontSize: '0.8rem',
            fontFamily: 'var(--font-mono)',
            whiteSpace: 'pre-wrap',
            color: 'var(--text-secondary)',
          }}
        >
          {textPreview}
        </pre>
      )}
    </section>
  );
}

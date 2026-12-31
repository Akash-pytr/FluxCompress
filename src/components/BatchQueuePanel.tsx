import { Archive, CheckCircle2, Download, Loader2, XCircle } from 'lucide-react';
import { formatBytes } from '../formats';
import { JobResultData } from './ResultShowcase';

export interface BatchJobItem {
  clientId: string;
  jobId?: string;
  fileName: string;
  originalSize: number;
  status: 'queued' | 'processing' | 'done' | 'error';
  progress: number;
  stage: string;
  result?: JobResultData;
  error?: string;
}

interface BatchQueuePanelProps {
  items: BatchJobItem[];
  onDownloadAllZip: () => void;
  isZipping: boolean;
}

export function BatchQueuePanel({ items, onDownloadAllZip, isZipping }: BatchQueuePanelProps) {
  const completedIds = items.filter((i) => i.status === 'done' && i.jobId);

  return (
    <section className="result-showcase" aria-label="Batch Conversion Queue">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          flexWrap: 'wrap',
          marginBottom: '1rem',
        }}
      >
        <div>
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', margin: 0 }}>
            Parallel Worker Batch Queue ({completedIds.length}/{items.length} Done)
          </h2>
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Processing files concurrently across worker threads
          </p>
        </div>

        {completedIds.length >= 2 && (
          <button
            type="button"
            className="download-btn"
            disabled={isZipping}
            onClick={onDownloadAllZip}
          >
            <Archive size={16} />
            {isZipping ? 'Packing ZIP...' : `Download All (${completedIds.length}) .ZIP`}
          </button>
        )}
      </div>

      <div style={{ display: 'grid', gap: '0.7rem' }}>
        {items.map((item) => (
          <div key={item.clientId} className="history-item">
            <div style={{ flex: '1 1 200px', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                {item.status === 'done' && <CheckCircle2 size={16} color="var(--success)" style={{ flexShrink: 0 }} />}
                {item.status === 'error' && <XCircle size={16} color="var(--danger)" style={{ flexShrink: 0 }} />}
                {(item.status === 'queued' || item.status === 'processing') && (
                  <Loader2 size={16} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
                )}
                <span style={{ fontWeight: 600, fontSize: '0.9rem', overflowWrap: 'anywhere' }}>{item.fileName}</span>
              </div>

              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.2rem', fontFamily: 'var(--font-mono)' }}>
                {item.status === 'done' && item.result
                  ? `${formatBytes(item.originalSize)} → ${formatBytes(item.result.outputSize)} • Q ${item.result.qualityScore}%${
                      item.result.durationMs ? ` • ${(item.result.durationMs / 1000).toFixed(2)}s` : ''
                    }`
                  : item.status === 'error'
                  ? item.error
                  : `${item.stage} (${item.progress}%)`}
              </div>

              {(item.status === 'queued' || item.status === 'processing') && (
                <progress
                  className="linear-progress"
                  max={100}
                  value={item.progress}
                  style={{ marginTop: '0.45rem', height: '6px' }}
                />
              )}
            </div>

            {item.status === 'done' && item.result && (
              <a href={item.result.downloadUrl} download={item.result.fileName} className="download-btn">
                <Download size={15} />
                Download
              </a>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

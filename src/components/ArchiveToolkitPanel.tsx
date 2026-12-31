import { useState } from 'react';
import { Archive, Combine, Download, FileArchive, Scissors } from 'lucide-react';
import { formatBytes } from '../formats';

interface SplitPart {
  index: number;
  fileName: string;
  size: number;
  downloadUrl: string;
}

interface SplitSessionResult {
  splitId: string;
  originalName: string;
  originalSize: number;
  chunkSizeBytes: number;
  totalParts: number;
  sha256: string;
  readmeUrl: string;
  parts: SplitPart[];
}

interface MergeResult {
  jobId: string;
  fileName: string;
  outputSize: number;
  sha256: string;
  downloadUrl: string;
}

interface ArchiveToolkitPanelProps {
  primaryFile: File | null;
}

export function ArchiveToolkitPanel({ primaryFile }: ArchiveToolkitPanelProps) {
  const [splitFile, setSplitFile] = useState<File | null>(null);
  const [chunkMB, setChunkMB] = useState<string>('10');
  const [splitBusy, setSplitBusy] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [splitResult, setSplitResult] = useState<SplitSessionResult | null>(null);

  const [mergeParts, setMergeParts] = useState<File[]>([]);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergeResult, setMergeResult] = useState<MergeResult | null>(null);

  const activeSplitFile = splitFile ?? primaryFile;
  const parsedChunkKB = Math.max(100, Math.round(Number(chunkMB || 10) * 1024));
  const estParts =
    activeSplitFile && parsedChunkKB > 0
      ? Math.ceil(activeSplitFile.size / (parsedChunkKB * 1024))
      : null;

  const handleSplit = async () => {
    if (!activeSplitFile) return;
    setSplitError(null);
    setSplitResult(null);
    setSplitBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', activeSplitFile);
      fd.append('chunkSizeKB', String(parsedChunkKB));
      const res = await fetch('/api/archive/split', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Archive split failed');
      setSplitResult(data);
    } catch (e) {
      setSplitError(e instanceof Error ? e.message : 'Split failed');
    } finally {
      setSplitBusy(false);
    }
  };

  const handleMerge = async () => {
    if (mergeParts.length < 2) return;
    setMergeError(null);
    setMergeResult(null);
    setMergeBusy(true);
    try {
      const fd = new FormData();
      mergeParts.forEach((f) => fd.append('files', f));
      const res = await fetch('/api/archive/merge', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Merge failed');
      setMergeResult(data);
    } catch (e) {
      setMergeError(e instanceof Error ? e.message : 'Merge failed');
    } finally {
      setMergeBusy(false);
    }
  };

  return (
    <section className="glass-card" style={{ marginBlockStart: '1.4rem' }} aria-label="Split and Merge Archive Tools">
      <div style={{ marginBlockEnd: '1rem' }}>
        <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '1.12rem', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <FileArchive size={20} color="var(--accent-secondary)" />
          Exact-Size Split & Merge (Zero Data Loss for 4 GB+ ZIPs)
        </h2>
        <p style={{ margin: '0.25rem 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
          When a 4 GB ZIP cannot be shrunk to 5 MB / 10 MB due to file entropy, split it into exact 5 MB / 10 MB parts with SHA-256 verification and merge anytime.
        </p>
      </div>

      <div className="pdf-tools-grid">
        {/* Split Archive */}
        <div className="matrix-card">
          <h3><Scissors size={17} color="var(--accent-primary)" /> Split Archive by Part Size</h3>
          <p style={{ marginBottom: '0.6rem' }}>
            {activeSplitFile
              ? `Ready: ${activeSplitFile.name} (${formatBytes(activeSplitFile.size)})${estParts ? ` → ~${estParts} part(s)` : ''}`
              : 'Pick a .ZIP or any large file to stream-split into exact parts.'}
          </p>
          <input
            type="file"
            onChange={(e) => {
              setSplitFile(e.target.files?.[0] ?? null);
              setSplitResult(null);
            }}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.6rem' }}
          />
          <div className="preset-row" style={{ marginTop: 0, marginBottom: '0.6rem' }}>
            {['5', '10', '25', '50', '100', '500'].map((mb) => (
              <button
                key={mb}
                type="button"
                className={`preset-chip ${chunkMB === mb ? 'is-active' : ''}`}
                onClick={() => setChunkMB(mb)}
              >
                {mb} MB
              </button>
            ))}
          </div>
          <div className="inline-input-row">
            <input
              type="number"
              min={0.1}
              step={0.5}
              value={chunkMB}
              onChange={(e) => setChunkMB(e.target.value)}
              aria-label="Part size in MB"
              className="tool-input"
              placeholder="Part size (MB)"
            />
            <span style={{ display: 'flex', alignItems: 'center', fontSize: '0.8rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', flex: '0 0 auto' }}>
              MB / part
            </span>
          </div>
          <button
            type="button"
            className="primary-cta"
            disabled={!activeSplitFile || splitBusy}
            onClick={handleSplit}
            style={{ padding: '0.68rem 1rem', fontSize: '0.88rem' }}
          >
            <Archive size={16} />
            {splitBusy ? 'Splitting stream...' : `Split into ${chunkMB || '10'} MB Parts`}
          </button>
          {splitError && (
            <div role="alert" style={{ marginTop: '0.6rem', color: 'var(--danger)', fontSize: '0.82rem' }}>
              {splitError}
            </div>
          )}
        </div>

        {/* Merge Split Parts */}
        <div className="matrix-card">
          <h3><Combine size={17} color="var(--success)" /> Merge Split Parts Back</h3>
          <p style={{ marginBottom: '0.6rem' }}>
            Select all <code>.part001</code>, <code>.part002</code>... files in any order to reassemble the exact original file.
          </p>
          <input
            type="file"
            multiple
            onChange={(e) => {
              setMergeParts(Array.from(e.target.files ?? []));
              setMergeResult(null);
            }}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.7rem' }}
          />
          <button
            type="button"
            className="primary-cta"
            disabled={mergeParts.length < 2 || mergeBusy}
            onClick={handleMerge}
            style={{ padding: '0.68rem 1rem', fontSize: '0.88rem' }}
          >
            <Combine size={16} />
            {mergeBusy ? 'Merging parts...' : `Merge ${mergeParts.length} Parts`}
          </button>
          {mergeError && (
            <div role="alert" style={{ marginTop: '0.6rem', color: 'var(--danger)', fontSize: '0.82rem' }}>
              {mergeError}
            </div>
          )}
          {mergeResult && (
            <div style={{ marginTop: '0.75rem', padding: '0.75rem', borderRadius: '12px', background: 'var(--bg-surface-strong)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontWeight: 600, fontSize: '0.86rem', marginBottom: '0.25rem' }}>
                Restored: {mergeResult.fileName} ({formatBytes(mergeResult.outputSize)})
              </div>
              <div style={{ fontSize: '0.72rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginBottom: '0.5rem', overflowWrap: 'anywhere' }}>
                SHA-256: {mergeResult.sha256}
              </div>
              <a href={mergeResult.downloadUrl} download={mergeResult.fileName} className="download-btn">
                <Download size={14} /> Download Restored File
              </a>
            </div>
          )}
        </div>
      </div>

      {splitResult && (
        <div style={{ marginTop: '1.1rem', padding: '1rem', borderRadius: '16px', background: 'var(--bg-surface-strong)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.7rem' }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.94rem' }}>
                Created {splitResult.totalParts} parts from {splitResult.originalName} ({formatBytes(splitResult.originalSize)})
              </div>
              <div style={{ fontSize: '0.72rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                SHA-256: {splitResult.sha256}
              </div>
            </div>
            <a href={splitResult.readmeUrl} download="README_MERGE.txt" className="icon-pill-btn">
              <Download size={14} /> Merge Instructions (.TXT)
            </a>
          </div>

          <div style={{ display: 'grid', gap: '0.45rem', maxHeight: '260px', overflowY: 'auto' }}>
            {splitResult.parts.map((p) => (
              <div key={p.index} className="history-item" style={{ padding: '0.55rem 0.8rem' }}>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }}>
                  {p.fileName} <span style={{ color: 'var(--text-muted)' }}>({formatBytes(p.size)})</span>
                </div>
                <a href={p.downloadUrl} download={p.fileName} className="download-btn" style={{ padding: '0.4rem 0.8rem', fontSize: '0.8rem' }}>
                  <Download size={13} /> Part {p.index}
                </a>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

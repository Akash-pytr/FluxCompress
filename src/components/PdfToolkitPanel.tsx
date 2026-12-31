import { useState } from 'react';
import { Copy, Download, FilePlus2, Lock, RotateCw, ScanText, Scissors, Unlock } from 'lucide-react';

export function PdfToolkitPanel() {
  const [mergeFiles, setMergeFiles] = useState<File[]>([]);
  const [splitFile, setSplitFile] = useState<File | null>(null);
  const [splitMode, setSplitMode] = useState<'extract' | 'burst'>('extract');
  const [pageSpec, setPageSpec] = useState('1-2');

  const [editFile, setEditFile] = useState<File | null>(null);
  const [rotateDeg, setRotateDeg] = useState<number>(90);
  const [deletePages, setDeletePages] = useState<string>('');

  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrFormat, setOcrFormat] = useState<'txt' | 'docx' | 'md'>('txt');
  const [ocrResult, setOcrResult] = useState<{
    text: string;
    confidence: number;
    pagesScanned?: number;
    downloadUrl: string;
    fileName: string;
  } | null>(null);

  const [lockFile, setLockFile] = useState<File | null>(null);
  const [lockPassword, setLockPassword] = useState('');
  const [unlockFile, setUnlockFile] = useState<File | null>(null);
  const [unlockPassword, setUnlockPassword] = useState('');

  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleMerge = async () => {
    if (mergeFiles.length < 2) return;
    setErrorMsg(null);
    setBusyMsg('Merging PDFs...');
    try {
      const fd = new FormData();
      mergeFiles.forEach((f) => fd.append('files', f));
      const res = await fetch('/api/pdf/merge', { method: 'POST', body: fd });
      if (!res.ok) throw new Error((await res.json()).error || 'Merge failed');
      triggerBlobDownload(await res.blob(), 'FluxCompress_Merged.pdf');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Merge failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSplit = async () => {
    if (!splitFile) return;
    setErrorMsg(null);
    setBusyMsg('Splitting PDF pages...');
    try {
      const fd = new FormData();
      fd.append('file', splitFile);
      fd.append('mode', splitMode);
      fd.append('pageSpec', pageSpec);
      const res = await fetch('/api/pdf/split', { method: 'POST', body: fd });
      if (!res.ok) throw new Error((await res.json()).error || 'Split failed');
      triggerBlobDownload(await res.blob(), `FluxCompress_Pages.${splitMode === 'burst' ? 'zip' : 'pdf'}`);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Split failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleTransformPdf = async () => {
    if (!editFile) return;
    setErrorMsg(null);
    setBusyMsg('Transforming PDF pages...');
    try {
      const fd = new FormData();
      fd.append('file', editFile);
      fd.append('rotateDeg', String(rotateDeg));
      fd.append('deletePagesSpec', deletePages);
      const res = await fetch('/api/pdf/transform', { method: 'POST', body: fd });
      if (!res.ok) throw new Error((await res.json()).error || 'PDF transform failed');
      triggerBlobDownload(await res.blob(), 'FluxCompress_Edited.pdf');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'PDF edit failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleOcr = async () => {
    if (!ocrFile) return;
    setErrorMsg(null);
    setOcrResult(null);
    setBusyMsg('Running Tesseract OCR scan...');
    try {
      const fd = new FormData();
      fd.append('file', ocrFile);
      fd.append('outputFormat', ocrFormat);
      const res = await fetch('/api/ocr', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'OCR failed');
      setOcrResult(data);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'OCR failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleLockPdf = async () => {
    if (!lockFile || !lockPassword.trim()) return;
    setErrorMsg(null);
    setBusyMsg('Encrypting PDF with password...');
    try {
      const fd = new FormData();
      fd.append('file', lockFile);
      fd.append('password', lockPassword);
      const res = await fetch('/api/pdf/protect', { method: 'POST', body: fd });
      if (!res.ok) throw new Error((await res.json()).error || 'Lock failed');
      triggerBlobDownload(await res.blob(), 'FluxCompress_Protected.pdf');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'PDF lock failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleUnlockPdf = async () => {
    if (!unlockFile) return;
    setErrorMsg(null);
    setBusyMsg('Unlocking PDF...');
    try {
      const fd = new FormData();
      fd.append('file', unlockFile);
      fd.append('password', unlockPassword);
      const res = await fetch('/api/pdf/unlock', { method: 'POST', body: fd });
      if (!res.ok) throw new Error((await res.json()).error || 'Unlock failed');
      triggerBlobDownload(await res.blob(), 'FluxCompress_Unlocked.pdf');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'PDF unlock failed');
    } finally {
      setBusyMsg(null);
    }
  };

  return (
    <section className="glass-card" aria-label="PDF Power Suite and OCR">
      <div className="pdf-tools-grid">
        {/* Merge PDF */}
        <div className="matrix-card">
          <h3><FilePlus2 size={17} color="var(--accent-primary)" /> Merge PDFs</h3>
          <p style={{ marginBottom: '0.7rem' }}>Select 2 or more PDFs to combine into one file.</p>
          <input
            type="file"
            accept=".pdf,application/pdf"
            multiple
            onChange={(e) => setMergeFiles(Array.from(e.target.files ?? []))}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.65rem' }}
          />
          <button
            type="button"
            className="primary-cta"
            disabled={mergeFiles.length < 2 || Boolean(busyMsg)}
            onClick={handleMerge}
            style={{ padding: '0.65rem 1rem', fontSize: '0.88rem' }}
          >
            Merge {mergeFiles.length} PDFs
          </button>
        </div>

        {/* Split / Extract PDF */}
        <div className="matrix-card">
          <h3><Scissors size={17} color="var(--accent-secondary)" /> Split & Extract Pages</h3>
          <p style={{ marginBottom: '0.55rem' }}>Extract specific pages (e.g. <code>1-3, 5</code>) or burst to ZIP.</p>
          <input
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => setSplitFile(e.target.files?.[0] ?? null)}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.55rem' }}
          />
          <div className="inline-input-row">
            <input
              type="text"
              value={pageSpec}
              onChange={(e) => setPageSpec(e.target.value)}
              placeholder="1-3, 5 or all"
              aria-label="Page range"
              className="tool-input"
            />
            <select
              value={splitMode}
              onChange={(e) => setSplitMode(e.target.value as 'extract' | 'burst')}
              aria-label="Split mode"
              className="tool-select"
            >
              <option value="extract">Single PDF</option>
              <option value="burst">All Pages (.ZIP)</option>
            </select>
          </div>
          <button
            type="button"
            className="primary-cta"
            disabled={!splitFile || Boolean(busyMsg)}
            onClick={handleSplit}
            style={{ padding: '0.65rem 1rem', fontSize: '0.88rem' }}
          >
            Extract / Split
          </button>
        </div>

        {/* Rotate & Delete Pages */}
        <div className="matrix-card">
          <h3><RotateCw size={17} color="#ec4899" /> Rotate & Delete Pages</h3>
          <p style={{ marginBottom: '0.55rem' }}>Rotate all pages or drop unwanted pages cleanly.</p>
          <input
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => setEditFile(e.target.files?.[0] ?? null)}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.55rem' }}
          />
          <div className="inline-input-row">
            <select
              value={rotateDeg}
              onChange={(e) => setRotateDeg(Number(e.target.value))}
              aria-label="Rotate angle"
              className="tool-select"
            >
              <option value={0}>0° (No Rotate)</option>
              <option value={90}>Rotate 90°</option>
              <option value={180}>Rotate 180°</option>
              <option value={270}>Rotate 270°</option>
            </select>
            <input
              type="text"
              value={deletePages}
              onChange={(e) => setDeletePages(e.target.value)}
              placeholder="Delete e.g. 2,4"
              aria-label="Pages to delete"
              className="tool-input"
            />
          </div>
          <button
            type="button"
            className="primary-cta"
            disabled={!editFile || Boolean(busyMsg)}
            onClick={handleTransformPdf}
            style={{ padding: '0.65rem 1rem', fontSize: '0.88rem' }}
          >
            Apply PDF Edits
          </button>
        </div>

        {/* Image & Scanned PDF OCR Scanner */}
        <div className="matrix-card">
          <h3><ScanText size={17} color="var(--success)" /> Image & Scanned PDF OCR</h3>
          <p style={{ marginBottom: '0.55rem' }}>Extract editable text from images or multi-page scanned PDFs.</p>
          <input
            type="file"
            accept="image/*,.pdf,application/pdf"
            onChange={(e) => setOcrFile(e.target.files?.[0] ?? null)}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.55rem' }}
          />
          <div className="inline-input-row">
            <select
              value={ocrFormat}
              onChange={(e) => setOcrFormat(e.target.value as 'txt' | 'docx' | 'md')}
              aria-label="OCR output format"
              className="tool-select"
            >
              <option value="txt">Notepad (.TXT)</option>
              <option value="docx">Word (.DOCX)</option>
              <option value="md">Markdown (.MD)</option>
            </select>
          </div>
          <button
            type="button"
            className="primary-cta"
            disabled={!ocrFile || Boolean(busyMsg)}
            onClick={handleOcr}
            style={{ padding: '0.65rem 1rem', fontSize: '0.88rem' }}
          >
            Scan Text (OCR)
          </button>
        </div>

        {/* Password Protect PDF */}
        <div className="matrix-card">
          <h3><Lock size={17} color="var(--warning)" /> Password Protect PDF</h3>
          <p style={{ marginBottom: '0.55rem' }}>Encrypt a PDF so a password is required to open it.</p>
          <input
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => setLockFile(e.target.files?.[0] ?? null)}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.55rem' }}
          />
          <input
            type="password"
            value={lockPassword}
            onChange={(e) => setLockPassword(e.target.value)}
            placeholder="Enter password to lock"
            aria-label="Password to protect PDF"
            className="tool-input"
            style={{ marginBottom: '0.65rem' }}
          />
          <button
            type="button"
            className="primary-cta"
            disabled={!lockFile || !lockPassword.trim() || Boolean(busyMsg)}
            onClick={handleLockPdf}
            style={{ padding: '0.65rem 1rem', fontSize: '0.88rem' }}
          >
            Lock PDF
          </button>
        </div>

        {/* Unlock PDF */}
        <div className="matrix-card">
          <h3><Unlock size={17} color="var(--accent-secondary)" /> Unlock Protected PDF</h3>
          <p style={{ marginBottom: '0.55rem' }}>Remove password restriction from an encrypted PDF.</p>
          <input
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => setUnlockFile(e.target.files?.[0] ?? null)}
            style={{ width: '100%', fontSize: '0.8rem', marginBottom: '0.55rem' }}
          />
          <input
            type="password"
            value={unlockPassword}
            onChange={(e) => setUnlockPassword(e.target.value)}
            placeholder="Current PDF password"
            aria-label="Password to unlock PDF"
            className="tool-input"
            style={{ marginBottom: '0.65rem' }}
          />
          <button
            type="button"
            className="primary-cta"
            disabled={!unlockFile || Boolean(busyMsg)}
            onClick={handleUnlockPdf}
            style={{ padding: '0.65rem 1rem', fontSize: '0.88rem' }}
          >
            Unlock PDF
          </button>
        </div>
      </div>

      {busyMsg && (
        <div style={{ marginTop: '1rem', fontFamily: 'var(--font-mono)', fontSize: '0.86rem', color: 'var(--accent-primary)' }}>
          {busyMsg}
        </div>
      )}

      {errorMsg && (
        <div role="alert" style={{ marginTop: '1rem', color: 'var(--danger)', fontSize: '0.88rem' }}>
          {errorMsg}
        </div>
      )}

      {ocrResult && (
        <div style={{ marginTop: '1.1rem', padding: '1rem', borderRadius: '16px', background: 'var(--bg-surface-strong)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
            <strong style={{ fontSize: '0.92rem' }}>
              OCR Extracted ({ocrResult.confidence}% confidence)
            </strong>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="icon-pill-btn"
                onClick={() => navigator.clipboard?.writeText(ocrResult.text)}
              >
                <Copy size={14} /> Copy Text
              </button>
              <a href={ocrResult.downloadUrl} download={ocrResult.fileName} className="download-btn">
                <Download size={14} /> Download {ocrResult.fileName.split('.').pop()?.toUpperCase()}
              </a>
            </div>
          </div>
          <pre style={{ margin: 0, maxHeight: '200px', overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '0.8rem', fontFamily: 'var(--font-mono)' }}>
            {ocrResult.text}
          </pre>
        </div>
      )}
    </section>
  );
}

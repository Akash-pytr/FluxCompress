import { useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Info, ShieldAlert, Sparkles } from 'lucide-react';

interface ForensicSignal {
  label: string;
  kind: 'ai-indicator' | 'camera-indicator' | 'neutral';
  weight: number;
  detail: string;
}

interface ForensicsReport {
  aiLikelihoodPct: number;
  verdict: string;
  disclaimer: string;
  width: number;
  height: number;
  format: string;
  cameraMakeModel: string | null;
  softwareTag: string | null;
  hasC2paOrXmp: boolean;
  signals: ForensicSignal[];
}

export function AiInspectorPanel() {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ForensicsReport | null>(null);

  const handleAnalyze = async () => {
    if (!file) return;
    setError(null);
    setReport(null);
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/forensics/analyze', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analysis failed');
      setReport(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Analysis failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="glass-card" aria-label="AI Signal & Metadata Inspector">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '1.2rem', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Sparkles size={20} color="var(--accent-primary)" />
            AI Signal & Metadata Forensics Inspector
          </h2>
          <p style={{ margin: '0.25rem 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Inspects EXIF/XMP/C2PA provenance tags, Stable Diffusion/Midjourney parameters, grid dimensions, and pixel micro-noise.
          </p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          type="file"
          accept="image/*"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setReport(null);
          }}
          className="tool-input"
          style={{ flex: '1 1 200px', minWidth: 0 }}
        />
        <button
          type="button"
          className="primary-cta"
          disabled={!file || loading}
          onClick={handleAnalyze}
          style={{ width: 'auto', flex: '0 1 auto', padding: '0.75rem 1.3rem', fontSize: '0.92rem' }}
        >
          {loading ? 'Inspecting...' : 'Check AI % & Metadata'}
        </button>
      </div>

      {error && (
        <div role="alert" style={{ marginTop: '1rem', color: 'var(--danger)', fontSize: '0.88rem' }}>
          {error}
        </div>
      )}

      {report && (
        <div style={{ marginTop: '1.25rem', display: 'grid', gap: '1rem' }}>
          <div className="result-metrics-grid">
            <div className="metric-tile">
              <div className="metric-label">AI Signal Score</div>
              <div
                className="metric-value"
                style={{
                  color:
                    report.aiLikelihoodPct >= 75
                      ? 'var(--danger)'
                      : report.aiLikelihoodPct >= 45
                      ? 'var(--warning)'
                      : 'var(--success)',
                }}
              >
                {report.aiLikelihoodPct}%
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Dimensions & Format</div>
              <div className="metric-value" style={{ fontSize: '1.05rem' }}>
                {report.width}×{report.height} ({report.format})
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Camera Sensor EXIF</div>
              <div className="metric-value" style={{ fontSize: '1.05rem' }}>
                {report.cameraMakeModel || 'None Detected'}
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">C2PA / XMP Metadata</div>
              <div className="metric-value" style={{ fontSize: '1.05rem' }}>
                {report.hasC2paOrXmp ? 'Present' : 'Absent'}
              </div>
            </div>
          </div>

          <div style={{ padding: '0.9rem 1rem', borderRadius: '14px', background: 'var(--bg-surface-strong)', border: '1px solid var(--border-subtle)' }}>
            <div style={{ fontWeight: 700, fontSize: '0.96rem', marginBottom: '0.35rem' }}>
              Verdict: {report.verdict}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{report.disclaimer}</div>
          </div>

          <div style={{ display: 'grid', gap: '0.55rem' }}>
            {report.signals.map((sig, i) => (
              <div key={i} className="history-item" style={{ padding: '0.75rem 0.95rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  {sig.kind === 'ai-indicator' && <ShieldAlert size={16} color="var(--warning)" />}
                  {sig.kind === 'camera-indicator' && <Camera size={16} color="var(--success)" />}
                  {sig.kind === 'neutral' && <Info size={16} color="var(--accent-secondary)" />}
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{sig.label}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{sig.detail}</div>
                  </div>
                </div>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', fontWeight: 600 }}>
                  {sig.weight > 0 ? `+${sig.weight}` : sig.weight}
                </span>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            {report.aiLikelihoodPct >= 50 ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />}
            Forensics report reflects local metadata and statistical noise heuristics only.
          </div>
        </div>
      )}
    </section>
  );
}

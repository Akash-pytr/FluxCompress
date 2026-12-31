import { useEffect, useId, useRef, useState } from 'react';
import { Code2, Copy, KeyRound, X } from 'lucide-react';

interface ApiDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ApiDialog({ open, onClose }: ApiDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [apiKey, setApiKey] = useState<string>('flux_dev_local_2026');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for Safari / browsers lacking closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const generateNewKey = async () => {
    const res = await fetch('/api/keys/generate', { method: 'POST' });
    const data = await res.json();
    if (data.apiKey) setApiKey(data.apiKey);
  };

  const curlSnippet = `curl -X POST http://localhost:3001/api/v1/convert \\
  -H "x-api-key: ${apiKey}" \\
  -F "file=@photo.png" \\
  -F "targetFormat=webp" \\
  -F "targetKB=180" \\
  -F "webhookUrl=https://your-app.com/webhook" \\
  --output compressed.webp`;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      className="flux-dialog"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '0.85rem' }}>
        <h1 id={titleId} style={{ fontFamily: 'var(--font-display)', fontSize: '1.25rem', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Code2 size={20} color="var(--accent-primary)" />
          FluxCompress Developer REST API
        </h1>
        <form method="dialog">
          <button type="submit" className="icon-pill-btn" aria-label="Close API dialog">
            <X size={15} /> Close
          </button>
        </form>
      </div>

      <p style={{ margin: '0 0 1rem', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
        Automate image, video, audio, and document conversions programmatically via{' '}
        <code>POST /api/v1/convert</code> (minimum 100 KB target enforced).
      </p>

      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <code style={{ padding: '0.45rem 0.75rem', borderRadius: '10px', background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', fontSize: '0.82rem' }}>
          {apiKey}
        </code>
        <button type="button" className="icon-pill-btn" onClick={generateNewKey}>
          <KeyRound size={14} /> Generate New Key
        </button>
      </div>

      <pre style={{ padding: '0.9rem', borderRadius: '14px', background: '#0b1020', color: '#e2e8f0', fontSize: '0.78rem', overflow: 'auto', fontFamily: 'var(--font-mono)' }}>
        {curlSnippet}
      </pre>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.85rem' }}>
        <button
          type="button"
          className="download-btn"
          onClick={() => {
            navigator.clipboard?.writeText(curlSnippet);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
        >
          <Copy size={15} /> {copied ? 'Copied!' : 'Copy cURL Snippet'}
        </button>
      </div>
    </dialog>
  );
}

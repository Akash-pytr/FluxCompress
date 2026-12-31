import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRightLeft,
  Code2,
  Cpu,
  Download,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Link2,
  Moon,
  Music,
  Pause,
  Play,
  ScanSearch,
  Scissors,
  Sparkles,
  Sun,
  UploadCloud,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  FORMAT_OPTIONS,
  MIN_TARGET_KB,
  MediaCategory,
  SMART_USE_CASE_PRESETS,
  SmartUseCasePreset,
  detectFileCategory,
  formatBytes,
} from './formats';
import { TargetSizeSlider } from './components/TargetSizeSlider';
import { ProgressPanel } from './components/ProgressPanel';
import { JobResultData, ResultShowcase } from './components/ResultShowcase';
import { BatchJobItem, BatchQueuePanel } from './components/BatchQueuePanel';
import type { CropBox } from './components/VisualCropper';
import { createFastThumbnailUrl, precompressOversizedImage } from './utils/clientPreprocess';

const PdfToolkitPanel = lazy(() =>
  import('./components/PdfToolkitPanel').then((m) => ({ default: m.PdfToolkitPanel }))
);
const ApiDialog = lazy(() =>
  import('./components/ApiDialog').then((m) => ({ default: m.ApiDialog }))
);
const AiInspectorPanel = lazy(() =>
  import('./components/AiInspectorPanel').then((m) => ({ default: m.AiInspectorPanel }))
);
const ArchiveToolkitPanel = lazy(() =>
  import('./components/ArchiveToolkitPanel').then((m) => ({ default: m.ArchiveToolkitPanel }))
);
const VisualCropper = lazy(() =>
  import('./components/VisualCropper').then((m) => ({ default: m.VisualCropper }))
);
const VideoTrimmer = lazy(() =>
  import('./components/VideoTrimmer').then((m) => ({ default: m.VideoTrimmer }))
);

interface HistoryItem {
  id: string;
  originalName: string;
  outputName: string;
  originalSize: number;
  outputSize: number;
  downloadUrl: string;
  category: MediaCategory;
  durationMs?: number;
  qualityScore?: number;
}

interface ArchiveInspection {
  fileCount: number;
  totalUncompressedBytes: number;
  compressedBytes: number;
  encryptedCount: number;
  isZip64: boolean;
  breakdownBytes: Record<'image' | 'video' | 'audio' | 'document' | 'text' | 'binary', number>;
  breakdownCounts: Record<'image' | 'video' | 'audio' | 'document' | 'text' | 'binary', number>;
  estimatedLosslessBytes: number;
  estimatedDeepBytes: number;
}

type ActiveTab = MediaCategory | 'pdf-tools' | 'ai-check';
type ThemeOverride = 'system' | 'light' | 'dark';
type TwoPassMode = 'auto' | 'always' | 'off';

function getSystemScheme(): 'light' | 'dark' {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('image');
  const category: MediaCategory = activeTab === 'pdf-tools' || activeTab === 'ai-check' ? 'document' : activeTab;

  const [files, setFiles] = useState<File[]>([]);
  const [remoteUrl, setRemoteUrl] = useState<string>('');
  const [originalPreviewUrl, setOriginalPreviewUrl] = useState<string | null>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [targetFormat, setTargetFormat] = useState<string>('webp');
  const [targetKB, setTargetKB] = useState<number>(350);
  const [preserveResolution, setPreserveResolution] = useState<boolean>(false);
  const [turboPrePass, setTurboPrePass] = useState<boolean>(true);
  const [twoPassMode, setTwoPassMode] = useState<TwoPassMode>('auto');

  // Image studio controls
  const [imgRotate, setImgRotate] = useState<0 | 90 | 180 | 270>(0);
  const [imgFlipH, setImgFlipH] = useState<boolean>(false);
  const [imgFlipV, setImgFlipV] = useState<boolean>(false);
  const [imgCrop, setImgCrop] = useState<'original' | '1:1' | '16:9' | '4:3' | '3.5:4.5'>('original');
  const [customCrop, setCustomCrop] = useState<CropBox | null>(null);
  const [showVisualCrop, setShowVisualCrop] = useState<boolean>(false);
  const [bgMode, setBgMode] = useState<'off' | 'smart' | 'ai'>('off');

  // Video edit controls
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [vidTrimStart, setVidTrimStart] = useState<string>('');
  const [vidTrimEnd, setVidTrimEnd] = useState<string>('');
  const [vidMute, setVidMute] = useState<boolean>(false);
  const [vidPreset, setVidPreset] = useState<'original' | '1080p' | '720p' | '480p' | 'reel' | 'whatsapp'>('original');
  const [archiveMode, setArchiveMode] = useState<'deep' | 'lossless'>('deep');
  const [archiveInspect, setArchiveInspect] = useState<ArchiveInspection | null>(null);
  const [inspectBusy, setInspectBusy] = useState<boolean>(false);
  const [webhookUrl, setWebhookUrl] = useState<string>('');

  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [apiOpen, setApiOpen] = useState<boolean>(false);

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [isFinishing, setIsFinishing] = useState<boolean>(false);
  const [jobStartedAt, setJobStartedAt] = useState<number | null>(null);
  const [pendingResult, setPendingResult] = useState<{ jobId: string; data: JobResultData; origName: string } | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [stage, setStage] = useState<string>('Ready');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<JobResultData | null>(null);
  const [batchItems, setBatchItems] = useState<BatchJobItem[]>([]);
  const [isZipping, setIsZipping] = useState<boolean>(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const [themeOverride, setThemeOverride] = useState<ThemeOverride>(() => {
    try {
      const stored = localStorage.getItem('color-scheme');
      if (stored === 'light' || stored === 'dark') return stored;
    } catch {}
    return 'system';
  });
  const [systemScheme, setSystemScheme] = useState<'light' | 'dark'>(getSystemScheme);
  const [motionPaused, setMotionPaused] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch('/api/history')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.items)) setHistory(data.items);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemScheme(mq.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute('content', themeOverride === 'system' ? 'light dark' : themeOverride);
    }
  }, [themeOverride]);

  useEffect(() => {
    if (motionPaused) document.documentElement.setAttribute('data-motion', 'paused');
    else document.documentElement.removeAttribute('data-motion');
  }, [motionPaused]);

  const effectiveScheme = themeOverride === 'system' ? systemScheme : themeOverride;

  const toggleTheme = () => {
    const nextScheme: 'light' | 'dark' = effectiveScheme === 'dark' ? 'light' : 'dark';
    try {
      if (nextScheme === systemScheme) {
        localStorage.removeItem('color-scheme');
        setThemeOverride('system');
      } else {
        localStorage.setItem('color-scheme', nextScheme);
        setThemeOverride(nextScheme);
      }
    } catch {
      setThemeOverride(nextScheme);
    }
  };

  useEffect(() => {
    return () => {
      if (originalPreviewUrl) URL.revokeObjectURL(originalPreviewUrl);
      if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
      if (thumbUrl && thumbUrl.startsWith('blob:')) URL.revokeObjectURL(thumbUrl);
    };
  }, [originalPreviewUrl, videoPreviewUrl, thumbUrl]);

  const primaryFile = files[0] ?? null;

  const sliderMaxKB = useMemo(() => {
    if (files.length === 0) return 5500;
    const largestKB = Math.ceil(Math.max(...files.map((f) => f.size)) / 1024);
    return Math.max(1500, Math.ceil(largestKB * 1.1));
  }, [files]);

  const handleSelectFiles = useCallback(
    async (incomingList: FileList | File[]) => {
      const selected = Array.from(incomingList);
      if (selected.length === 0) return;

      setErrorMsg(null);
      setResult(null);
      setBatchItems([]);
      setRemoteUrl('');
      setFiles(selected);

      if (originalPreviewUrl) URL.revokeObjectURL(originalPreviewUrl);
      if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
      if (thumbUrl && thumbUrl.startsWith('blob:')) URL.revokeObjectURL(thumbUrl);
      setCustomCrop(null);
      setShowVisualCrop(false);
      setVidTrimStart('');
      setVidTrimEnd('');
      setArchiveInspect(null);

      const first = selected[0];
      const detected = detectFileCategory(first.name);
      if (detected) {
        setActiveTab(detected);
        const origExt = first.name.split('.').pop()?.toLowerCase() ?? '';
        const options = FORMAT_OPTIONS[detected];
        let nextFormat = options[0].ext;
        if (detected === 'image') {
          nextFormat = origExt === 'webp' ? 'png' : 'webp';
        } else if (detected === 'video') {
          nextFormat = origExt === 'mp4' ? 'webm' : 'mp4';
        } else if (detected === 'audio') {
          nextFormat = origExt === 'mp3' ? 'm4a' : 'mp3';
        } else if (detected === 'archive') {
          nextFormat = 'zip';
        } else {
          if (origExt === 'docx') nextFormat = 'xlsx';
          else if (origExt === 'xlsx' || origExt === 'xls') nextFormat = 'docx';
          else if (origExt === 'pptx' || origExt === 'ppt') nextFormat = 'pdf';
          else nextFormat = 'docx';
        }
        setTargetFormat(nextFormat);
      }

      if (selected.length === 1 && (detected === 'image' || first.type.startsWith('image/'))) {
        setOriginalPreviewUrl(URL.createObjectURL(first));
        setVideoPreviewUrl(null);
        const fastThumb = await createFastThumbnailUrl(first);
        setThumbUrl(fastThumb);
      } else if (selected.length === 1 && (detected === 'video' || first.type.startsWith('video/'))) {
        setVideoPreviewUrl(URL.createObjectURL(first));
        setOriginalPreviewUrl(null);
        setThumbUrl(null);
      } else {
        setOriginalPreviewUrl(null);
        setVideoPreviewUrl(null);
        setThumbUrl(null);
      }

      const avgKB = Math.round(selected.reduce((sum, f) => sum + f.size, 0) / selected.length / 1024);
      const suggested = Math.max(MIN_TARGET_KB, Math.min(avgKB > 250 ? Math.round(avgKB * 0.45) : 250, 15000));
      setTargetKB(Math.max(MIN_TARGET_KB, suggested));
    },
    [originalPreviewUrl, thumbUrl]
  );

  const handleCategorySwitch = (nextTab: ActiveTab) => {
    setActiveTab(nextTab);
    setErrorMsg(null);
    setResult(null);
    setBatchItems([]);
    if (nextTab === 'pdf-tools' || nextTab === 'ai-check') return;

    if (files.length > 0) {
      const detected = detectFileCategory(files[0].name);
      if (detected && detected !== nextTab) {
        setFiles([]);
        setOriginalPreviewUrl(null);
        setThumbUrl(null);
      }
    }
    setTargetFormat(FORMAT_OPTIONS[nextTab][0].ext);
  };

  const applyUseCasePreset = (preset: SmartUseCasePreset) => {
    setActiveTab(preset.category);
    setTargetFormat(preset.targetFormat);
    setTargetKB(Math.max(MIN_TARGET_KB, preset.targetKB));
    if (preset.id === 'wa') setVidPreset('whatsapp');
  };

  const subscribeJobEvents = (
    jobId: string,
    onUpdate: (job: { status: string; progress: number; stage: string; result?: JobResultData; error?: string }) => void
  ) =>
    new Promise<JobResultData>((resolve, reject) => {
      let settled = false;
      const es = new EventSource(`/api/jobs/${jobId}/events`);

      es.onmessage = (ev) => {
        try {
          const job = JSON.parse(ev.data);
          onUpdate(job);
          if (job.status === 'done' && job.result) {
            settled = true;
            es.close();
            resolve(job.result);
          } else if (job.status === 'error') {
            settled = true;
            es.close();
            reject(new Error(job.error || 'Conversion failed'));
          }
        } catch {}
      };

      es.onerror = async () => {
        es.close();
        if (settled) return;
        try {
          const poll = await fetch(`/api/jobs/${jobId}`);
          const job = await poll.json();
          onUpdate(job);
          if (job.status === 'done' && job.result) resolve(job.result);
          else reject(new Error(job.error || 'Connection lost while processing'));
        } catch (err) {
          reject(err);
        }
      };
    });

  const handleStartCompression = async () => {
    const usingUrl = files.length === 0 && remoteUrl.trim().length > 0;
    if (files.length === 0 && !usingUrl) return;

    const safeTarget = Math.max(MIN_TARGET_KB, targetKB);
    setErrorMsg(null);
    setResult(null);
    setPendingResult(null);
    setBatchItems([]);
    setIsProcessing(true);
    setIsFinishing(false);
    setJobStartedAt(performance.now());
    setProgress(2);
    setStage(usingUrl ? 'Fetching remote URL' : 'Uploading to worker pool');

    const transformsPayload =
      category === 'image' && (imgRotate !== 0 || imgFlipH || imgFlipV || imgCrop !== 'original' || customCrop || bgMode !== 'off')
        ? JSON.stringify({
            rotateDeg: imgRotate,
            flipH: imgFlipH,
            flipV: imgFlipV,
            cropAspect: imgCrop,
            customCrop: customCrop ?? undefined,
            bgMode,
          })
        : undefined;

    const editPayload =
      category === 'video' && (vidTrimStart || vidTrimEnd || vidMute || vidPreset !== 'original')
        ? JSON.stringify({
            trimStartSec: vidTrimStart ? Number(vidTrimStart) : undefined,
            trimEndSec: vidTrimEnd ? Number(vidTrimEnd) : undefined,
            removeAudio: vidMute,
            socialPreset: vidPreset,
          })
        : undefined;

    const archivePayload =
      category === 'archive'
        ? JSON.stringify({ mode: archiveMode, preserveResolution })
        : undefined;

    try {
      if (usingUrl) {
        const res = await fetch('/api/process-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: remoteUrl.trim(),
            category,
            targetFormat,
            targetKB: safeTarget,
            preserveResolution,
          }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'URL import failed');
        setActiveJobId(payload.jobId);
        const jobResult = await subscribeJobEvents(payload.jobId, (job) => {
          setProgress((prev) => Math.max(prev, job.progress ?? 0));
          setStage(job.stage ?? 'Processing');
        });
        setPendingResult({ jobId: payload.jobId, data: jobResult, origName: payload.fileName });
        setIsFinishing(true);
        setProgress(100);
        return;
      }

      const preparedFiles =
        category === 'image' && turboPrePass && !transformsPayload
          ? await Promise.all(files.map((f) => precompressOversizedImage(f, safeTarget)))
          : files;

      if (preparedFiles.length === 1) {
        const formData = new FormData();
        formData.append('file', preparedFiles[0]);
        formData.append('category', category);
        formData.append('targetFormat', targetFormat);
        formData.append('targetKB', String(safeTarget));
        formData.append('preserveResolution', String(preserveResolution));
        formData.append('twoPassMode', twoPassMode);
        if (transformsPayload) formData.append('transforms', transformsPayload);
        if (editPayload) formData.append('editOptions', editPayload);
        if (archivePayload) formData.append('archiveOptions', archivePayload);
        if (webhookUrl.trim()) formData.append('webhookUrl', webhookUrl.trim());

        const res = await fetch('/api/process', { method: 'POST', body: formData });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Failed to queue compression job');

        const { jobId } = payload as { jobId: string };
        setActiveJobId(jobId);

        const jobResult = await subscribeJobEvents(jobId, (job) => {
          setProgress((prev) => Math.max(prev, job.progress ?? 0));
          setStage(job.stage ?? 'Processing');
        });

        setPendingResult({ jobId, data: jobResult, origName: files[0].name });
        setIsFinishing(true);
        setProgress(100);
        return;
      }

      const formData = new FormData();
      preparedFiles.forEach((f) => formData.append('files', f));
      formData.append('category', category);
      formData.append('targetFormat', targetFormat);
      formData.append('targetKB', String(safeTarget));
      formData.append('preserveResolution', String(preserveResolution));
      formData.append('twoPassMode', twoPassMode);
      if (transformsPayload) formData.append('transforms', transformsPayload);
      if (editPayload) formData.append('editOptions', editPayload);
      if (archivePayload) formData.append('archiveOptions', archivePayload);

      const res = await fetch('/api/process-batch', { method: 'POST', body: formData });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Batch upload failed');

      const queuedJobs = payload.jobs as Array<{ jobId: string; originalName: string; size: number }>;
      const rejected = payload.rejected as Array<{ originalName: string; error: string }>;

      setBatchItems([
        ...queuedJobs.map((q) => ({
          clientId: q.jobId,
          jobId: q.jobId,
          fileName: q.originalName,
          originalSize: q.size,
          status: 'queued' as const,
          progress: 5,
          stage: 'Queued in worker pool',
        })),
        ...rejected.map((r, idx) => ({
          clientId: `rej-${idx}`,
          fileName: r.originalName,
          originalSize: 0,
          status: 'error' as const,
          progress: 0,
          stage: 'Rejected',
          error: r.error,
        })),
      ]);

      await Promise.allSettled(
        queuedJobs.map((q) =>
          subscribeJobEvents(q.jobId, (job) => {
            setBatchItems((prev) =>
              prev.map((item) =>
                item.jobId === q.jobId
                  ? {
                      ...item,
                      status: job.status as BatchJobItem['status'],
                      progress: Math.max(item.progress, job.progress ?? item.progress),
                      stage: job.stage ?? item.stage,
                      result: job.result ?? item.result,
                      error: job.error ?? item.error,
                    }
                  : item
              )
            );
          }).then((jobResult) => {
            setHistory((prev) => [
              {
                id: q.jobId,
                originalName: q.originalName,
                outputName: jobResult.fileName,
                originalSize: jobResult.originalSize,
                outputSize: jobResult.outputSize,
                downloadUrl: jobResult.downloadUrl,
                category,
                durationMs: jobResult.durationMs,
                qualityScore: jobResult.qualityScore,
              },
              ...prev.filter((p) => p.id !== q.jobId).slice(0, 14),
            ]);
          })
        )
      );
      setIsProcessing(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Something went wrong.');
      setIsProcessing(false);
      setIsFinishing(false);
    } finally {
      setActiveJobId(null);
    }
  };

  const handleReached100 = () => {
    if (pendingResult) {
      const { jobId, data, origName } = pendingResult;
      setResult(data);
      setHistory((prev) => [
        {
          id: jobId,
          originalName: origName,
          outputName: data.fileName,
          originalSize: data.originalSize,
          outputSize: data.outputSize,
          downloadUrl: data.downloadUrl,
          category,
          durationMs: data.durationMs,
          qualityScore: data.qualityScore,
        },
        ...prev.filter((p) => p.id !== jobId).slice(0, 14),
      ]);
      setPendingResult(null);
    }
    setIsFinishing(false);
    setIsProcessing(false);
  };

  const handleCancelJob = async () => {
    if (!activeJobId) return;
    await fetch(`/api/jobs/${activeJobId}/cancel`, { method: 'POST' }).catch(() => {});
    setIsProcessing(false);
    setIsFinishing(false);
    setPendingResult(null);
    setActiveJobId(null);
    setStage('Cancelled');
  };

  const handleDownloadAllZip = async () => {
    const jobIds = batchItems.filter((i) => i.status === 'done' && i.jobId).map((i) => i.jobId!);
    if (jobIds.length === 0) return;
    setIsZipping(true);
    try {
      const res = await fetch('/api/batch-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobIds }),
      });
      if (!res.ok) throw new Error('Failed to bundle ZIP');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'FluxCompress_Batch.zip';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ZIP download failed');
    } finally {
      setIsZipping(false);
    }
  };

  const handleInspectArchive = async () => {
    if (!primaryFile) return;
    setInspectBusy(true);
    setErrorMsg(null);
    setArchiveInspect(null);
    try {
      const fd = new FormData();
      fd.append('file', primaryFile);
      const res = await fetch('/api/archive/inspect', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Archive inspection failed');
      setArchiveInspect(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Archive inspection failed');
    } finally {
      setInspectBusy(false);
    }
  };

  const acceptAttr =
    'image/*,video/*,audio/*,.zip,.tar,.gz,.tgz,.zst,.xz,.bz2,.heic,.heif,.svg,.mp4,.mov,.webm,.mkv,.avi,.mp3,.wav,.aac,.m4a,.ogg,.flac,.docx,.xlsx,.pptx,.pdf,.txt,.csv,.md,.html,.htm';

  const currentFormats = FORMAT_OPTIONS[category];
  const totalSelectedBytes = files.reduce((sum, f) => sum + f.size, 0);

  return (
    <>
      <div className="ambient-backdrop" aria-hidden="true">
        <div className="ambient-grid" />
        <div className="ambient-orb ambient-orb--one" />
        <div className="ambient-orb ambient-orb--two" />
        <div className="ambient-orb ambient-orb--three" />
      </div>

      <main className="app-shell">
        <header className="topbar">
          <div className="brand">
            <div className="brand-mark">
              <Zap size={22} />
            </div>
            <div>
              <p className="brand-title">FluxCompress</p>
              <p className="brand-sub">All-in-One Media, Audio, PDF & Document Studio</p>
            </div>
          </div>

          <div className="topbar-controls">
            <button type="button" className="icon-pill-btn" onClick={() => setApiOpen(true)}>
              <Code2 size={14} />
              Dev API
            </button>

            <button
              type="button"
              className="icon-pill-btn"
              onClick={() => setMotionPaused((p) => !p)}
              aria-label={motionPaused ? 'Resume background animations' : 'Pause background animations'}
            >
              {motionPaused ? <Play size={14} /> : <Pause size={14} />}
              {motionPaused ? 'Resume' : 'Pause Motion'}
            </button>

            <button
              type="button"
              className="icon-pill-btn"
              onClick={toggleTheme}
              aria-label={effectiveScheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {effectiveScheme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
              {effectiveScheme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>
        </header>

        <section className="hero">
          <div className="hero-badge">
            <span className="hero-dot" />
            Zero Limits • No Watermarks • Min 100 KB Target Guard
          </div>
          <h1>
            Compress & Convert Anything{' '}
            <span className="gradient-text">Without Losing Quality</span>
          </h1>
          <p>
            Images, 2-Pass Videos, Audio Extraction, Cross-Documents, PDF Merge/Split, OCR & REST
            API — calibrated to your exact KB size slider.
          </p>
        </section>

        <div className="category-tabs" role="tablist" aria-label="Studio Mode">
          <button type="button" role="tab" aria-selected={activeTab === 'image'} className="cat-tab" onClick={() => handleCategorySwitch('image')}>
            <ImageIcon size={17} /> Images
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'video'} className="cat-tab" onClick={() => handleCategorySwitch('video')}>
            <Film size={17} /> Videos
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'audio'} className="cat-tab" onClick={() => handleCategorySwitch('audio')}>
            <Music size={17} /> Audio
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'document'} className="cat-tab" onClick={() => handleCategorySwitch('document')}>
            <FileSpreadsheet size={17} /> Docs
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'archive'} className="cat-tab" onClick={() => handleCategorySwitch('archive')}>
            <Archive size={17} /> Archives
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'pdf-tools'} className="cat-tab" onClick={() => handleCategorySwitch('pdf-tools')}>
            <Scissors size={17} /> PDF & OCR
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'ai-check'} className="cat-tab" onClick={() => handleCategorySwitch('ai-check')}>
            <ScanSearch size={17} /> AI Check
          </button>
        </div>

        {activeTab === 'pdf-tools' ? (
          <Suspense fallback={<div className="glass-card" style={{ padding: '1rem', fontSize: '0.86rem', color: 'var(--text-muted)' }}>Loading PDF tools…</div>}>
            <PdfToolkitPanel />
          </Suspense>
        ) : activeTab === 'ai-check' ? (
          <Suspense fallback={<div className="glass-card" style={{ padding: '1rem', fontSize: '0.86rem', color: 'var(--text-muted)' }}>Loading AI inspector…</div>}>
            <AiInspectorPanel />
          </Suspense>
        ) : (
          <section className="studio-grid">
            <div className="glass-card">
              <div
                className={`dropzone ${isDragOver ? 'is-dragover' : ''}`}
                role="button"
                tabIndex={0}
                aria-label="Drop single or multiple files here or click to browse"
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragOver(false);
                  if (e.dataTransfer.files?.length) handleSelectFiles(e.dataTransfer.files);
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={acceptAttr}
                  multiple
                  hidden
                  onChange={(e) => {
                    if (e.target.files?.length) handleSelectFiles(e.target.files);
                  }}
                />

                <div className="dropzone-orbit">
                  <UploadCloud size={32} />
                </div>

                <h2>
                  {category === 'image' && 'Drop Images, HEIC or SVG (1–20 files)'}
                  {category === 'video' && 'Drop Videos (MP4, MOV, WebM, MKV)'}
                  {category === 'audio' && 'Drop Audio or Video for MP3/WAV/AAC'}
                  {category === 'document' && 'Drop Word, Excel, PPT, PDF or Notepad'}
                  {category === 'archive' && 'Drop ZIP / TAR.GZ / TAR.ZST / TAR.XZ (up to 6 GB)'}
                </h2>
                <p>
                  {category === 'archive'
                    ? 'Streaming disk-safe ZIP64 deep compressor + exact-size splitter & merger'
                    : 'Auto-detects format • Batch .ZIP export • Interactive live preview'}
                </p>

                <div className="format-chips-preview">
                  {currentFormats.map((f) => (
                    <span key={f.ext} className="mini-chip">.{f.ext.toUpperCase()}</span>
                  ))}
                </div>
              </div>

              {/* Remote URL Import */}
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.9rem', alignItems: 'center', minWidth: 0 }}>
                <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                  <Link2 size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    type="url"
                    className="tool-input"
                    value={remoteUrl}
                    onChange={(e) => {
                      setRemoteUrl(e.target.value);
                      if (e.target.value) setFiles([]);
                    }}
                    placeholder="Or paste Google Drive / Dropbox / direct https:// URL..."
                    aria-label="Import file from URL"
                    style={{ paddingLeft: '30px' }}
                  />
                </div>
              </div>

              {category === 'image' && originalPreviewUrl && showVisualCrop && (
                <Suspense fallback={<div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '0.5rem 0' }}>Loading cropper…</div>}>
                  <VisualCropper imageUrl={originalPreviewUrl} value={customCrop} onChange={setCustomCrop} />
                </Suspense>
              )}

              {category === 'video' && videoPreviewUrl && (
                <Suspense fallback={<div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '0.5rem 0' }}>Loading trimmer…</div>}>
                  <VideoTrimmer
                    videoUrl={videoPreviewUrl}
                    startSec={vidTrimStart}
                    endSec={vidTrimEnd}
                    onChangeStart={setVidTrimStart}
                    onChangeEnd={setVidTrimEnd}
                  />
                </Suspense>
              )}

              {files.length > 0 && (
                <div className="file-summary-card">
                  {thumbUrl ? (
                    <img src={thumbUrl} alt={primaryFile?.name} className="file-thumb" />
                  ) : (
                    <div className="file-thumb">
                      {category === 'video' ? <Film size={24} /> : category === 'audio' ? <Music size={24} /> : category === 'archive' ? <Archive size={24} /> : <FileText size={24} />}
                    </div>
                  )}

                  <div className="file-meta">
                    <div className="file-name" title={primaryFile?.name}>
                      {files.length === 1
                        ? primaryFile?.name
                        : `${files.length} files selected (${primaryFile?.name} + ${files.length - 1} more)`}
                    </div>
                    <div className="file-stats">
                      <span>Total: {formatBytes(totalSelectedBytes)}</span>
                      <span>•</span>
                      <span>Target: .{targetFormat.toUpperCase()} ({targetKB >= 1024 ? `${(targetKB / 1024).toFixed(1)} MB` : `${targetKB} KB`})</span>
                    </div>
                  </div>
                </div>
              )}

              {category === 'archive' && primaryFile && (
                <div style={{ marginTop: '0.85rem', display: 'grid', gap: '0.65rem' }}>
                  <button
                    type="button"
                    className="icon-pill-btn"
                    disabled={inspectBusy}
                    onClick={handleInspectArchive}
                    style={{ width: 'fit-content' }}
                  >
                    <ScanSearch size={15} />
                    {inspectBusy ? 'Inspecting archive...' : 'Inspect ZIP Contents & Realistic Size'}
                  </button>

                  {archiveInspect && (
                    <div style={{ padding: '0.9rem', borderRadius: '14px', background: 'var(--bg-surface-strong)', border: '1px solid var(--border-subtle)', fontSize: '0.8rem', display: 'grid', gap: '0.45rem' }}>
                      <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>
                        {archiveInspect.fileCount} files • Uncompressed: {formatBytes(archiveInspect.totalUncompressedBytes)}
                        {archiveInspect.isZip64 ? ' • ZIP64' : ''}
                      </div>
                      <div style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                        {(['image', 'video', 'audio', 'document', 'text', 'binary'] as const)
                          .filter((k) => archiveInspect.breakdownCounts[k] > 0)
                          .map((k) => (
                            <span key={k} className="mini-chip">
                              {k}: {archiveInspect.breakdownCounts[k]} ({formatBytes(archiveInspect.breakdownBytes[k])})
                            </span>
                          ))}
                      </div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        Realistic est. — Lossless: <strong>{formatBytes(archiveInspect.estimatedLosslessBytes)}</strong> • Deep Smart: <strong>{formatBytes(archiveInspect.estimatedDeepBytes)}</strong>
                      </div>
                      {archiveInspect.encryptedCount > 0 && (
                        <div style={{ color: 'var(--warning)', fontWeight: 600 }}>
                          Warning: {archiveInspect.encryptedCount} password-encrypted entry(ies) detected (cannot deep-compress without unlocking).
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {isProcessing && files.length <= 1 && (
                <ProgressPanel
                  progress={progress}
                  stage={stage}
                  startedAt={jobStartedAt}
                  fileSizeBytes={totalSelectedBytes || 1024 * 1024}
                  category={category}
                  isFinishing={isFinishing}
                  onReached100={handleReached100}
                  onCancel={handleCancelJob}
                />
              )}

              {errorMsg && (
                <div
                  role="alert"
                  style={{
                    marginTop: '1rem',
                    padding: '0.9rem 1rem',
                    borderRadius: '14px',
                    background: 'rgba(220, 38, 38, 0.12)',
                    border: '1px solid rgba(220, 38, 38, 0.35)',
                    color: 'var(--danger)',
                    fontSize: '0.88rem',
                  }}
                >
                  {errorMsg}
                </div>
              )}
            </div>

            <div className="glass-card">
              {/* Real-Life Smart Use-Case Presets */}
              <div className="panel-section">
                <div className="section-label-row" style={{ marginBottom: '0.45rem' }}>
                  <span className="section-label" style={{ fontSize: '0.84rem' }}>
                    <Sparkles size={14} color="var(--accent-secondary)" />
                    1-Click Real-Life Presets
                  </span>
                </div>
                <div className="preset-row" style={{ marginTop: 0 }}>
                  {SMART_USE_CASE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`preset-chip ${category === p.category && targetFormat === p.targetFormat && targetKB === p.targetKB ? 'is-active' : ''}`}
                      title={p.hint}
                      onClick={() => applyUseCasePreset(p)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="panel-section">
                <div className="section-label-row">
                  <span className="section-label">
                    <ArrowRightLeft size={16} />
                    Output Format
                  </span>
                  <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>Choose target format</span>
                </div>

                <div className="format-grid">
                  {currentFormats.map((fmt) => (
                    <button
                      key={fmt.ext}
                      type="button"
                      className={`format-btn ${targetFormat === fmt.ext ? 'is-selected' : ''}`}
                      onClick={() => setTargetFormat(fmt.ext)}
                    >
                      <span className="format-ext">{fmt.label}</span>
                      <span className="format-desc">{fmt.desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              <TargetSizeSlider
                targetKB={targetKB}
                maxKB={sliderMaxKB}
                originalSizeBytes={primaryFile?.size ?? null}
                onChange={setTargetKB}
              />

              {/* Image Quick Studio Transforms */}
              {category === 'image' && (
                <div className="panel-section" style={{ display: 'grid', gap: '0.6rem' }}>
                  <div className="quality-toggle-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, fontSize: '0.86rem' }}>
                      <Wand2 size={15} color="var(--accent-primary)" />
                      Transform & Crop
                    </div>
                    <div className="tool-controls-group">
                      <select
                        aria-label="Rotate image"
                        className="tool-select"
                        value={imgRotate}
                        onChange={(e) => setImgRotate(Number(e.target.value) as 0 | 90 | 180 | 270)}
                      >
                        <option value={0}>0° Rotate</option>
                        <option value={90}>90° CW</option>
                        <option value={180}>180°</option>
                        <option value={270}>270° CCW</option>
                      </select>
                      <select
                        aria-label="Crop aspect ratio"
                        className="tool-select"
                        value={imgCrop}
                        onChange={(e) => setImgCrop(e.target.value as typeof imgCrop)}
                      >
                        <option value="original">Original Aspect</option>
                        <option value="1:1">1:1 Square</option>
                        <option value="16:9">16:9 Wide</option>
                        <option value="4:3">4:3 Standard</option>
                        <option value="3.5:4.5">Passport / ID</option>
                      </select>
                      <button
                        type="button"
                        className={`preset-chip ${imgFlipH ? 'is-active' : ''}`}
                        onClick={() => setImgFlipH((v) => !v)}
                      >
                        Flip H
                      </button>
                      <button
                        type="button"
                        className={`preset-chip ${imgFlipV ? 'is-active' : ''}`}
                        onClick={() => setImgFlipV((v) => !v)}
                      >
                        Flip V
                      </button>
                    </div>
                  </div>

                  <div className="quality-toggle-row">
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Background Removal</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Use AI Segmentation for complex photos or Fast for solid backdrops</div>
                    </div>
                    <select
                      aria-label="Background removal mode"
                      className="tool-select"
                      style={{ inlineSize: 'auto', maxInlineSize: '100%' }}
                      value={bgMode}
                      onChange={(e) => setBgMode(e.target.value as 'off' | 'smart' | 'ai')}
                    >
                      <option value="off">Off</option>
                      <option value="smart">Fast Studio Cutout</option>
                      <option value="ai">AI Segmentation</option>
                    </select>
                  </div>

                  {originalPreviewUrl && (
                    <div className="quality-toggle-row">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Interactive Drag-to-Crop</div>
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Draw exact crop area directly on image preview</div>
                      </div>
                      <button
                        type="button"
                        className={`preset-chip ${showVisualCrop ? 'is-active' : ''}`}
                        onClick={() => setShowVisualCrop((s) => !s)}
                      >
                        {showVisualCrop ? 'Hide Crop Box' : 'Open Cropper'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Video Trim, Mute & Social Presets */}
              {category === 'video' && (
                <div className="panel-section" style={{ display: 'grid', gap: '0.6rem' }}>
                  <div className="quality-toggle-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, fontSize: '0.86rem' }}>
                      <Scissors size={15} color="var(--accent-secondary)" />
                      Trim & Size Preset
                    </div>
                    <div className="tool-controls-group">
                      <input
                        type="number"
                        min={0}
                        placeholder="Start (s)"
                        aria-label="Trim start seconds"
                        value={vidTrimStart}
                        onChange={(e) => setVidTrimStart(e.target.value)}
                        className="tool-input"
                        style={{ inlineSize: '86px' }}
                      />
                      <input
                        type="number"
                        min={0}
                        placeholder="End (s)"
                        aria-label="Trim end seconds"
                        value={vidTrimEnd}
                        onChange={(e) => setVidTrimEnd(e.target.value)}
                        className="tool-input"
                        style={{ inlineSize: '86px' }}
                      />
                      <select
                        aria-label="Video resolution preset"
                        className="tool-select"
                        value={vidPreset}
                        onChange={(e) => setVidPreset(e.target.value as typeof vidPreset)}
                      >
                        <option value="original">Auto Resolution</option>
                        <option value="1080p">1080p Full HD</option>
                        <option value="720p">720p HD</option>
                        <option value="480p">480p Compact</option>
                        <option value="reel">Reel / Shorts (9:16)</option>
                        <option value="whatsapp">WhatsApp Share</option>
                      </select>
                      <button
                        type="button"
                        className={`preset-chip ${vidMute ? 'is-active' : ''}`}
                        onClick={() => setVidMute((m) => !m)}
                      >
                        {vidMute ? 'Muted' : 'Mute Audio'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {(category === 'image' || category === 'video' || category === 'archive') && (
                <div className="panel-section" style={{ display: 'grid', gap: '0.6rem' }}>
                  {category === 'archive' && (
                    <div className="quality-toggle-row">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <Archive size={15} color="var(--accent-secondary)" />
                          Archive Compression Mode
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                          Deep Smart optimizes inner images/videos/docs; Lossless keeps every byte identical
                        </div>
                      </div>
                      <select
                        aria-label="Archive compression mode"
                        value={archiveMode}
                        onChange={(e) => setArchiveMode(e.target.value as 'deep' | 'lossless')}
                        className="tool-select"
                        style={{ inlineSize: 'auto', maxInlineSize: '100%' }}
                      >
                        <option value="deep">Deep Smart (Max Shrink)</option>
                        <option value="lossless">Lossless Re-pack (Exact Bytes)</option>
                      </select>
                    </div>
                  )}

                  <div className="quality-toggle-row">
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <Layers size={15} color="var(--accent-primary)" />
                        Strict Resolution Lock
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                        Off (Recommended): hits exact target KB via smart auto-scaling if needed
                      </div>
                    </div>
                    <label className="toggle-switch">
                      <input type="checkbox" checked={preserveResolution} onChange={(e) => setPreserveResolution(e.target.checked)} aria-label="Strict resolution lock" />
                      <span className="toggle-slider" />
                    </label>
                  </div>

                  {category === 'image' && (
                    <div className="quality-toggle-row">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <Cpu size={15} color="var(--accent-secondary)" />
                          Turbo Client Pre-Pass (OffscreenCanvas)
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                          Pre-shrinks giant raw images (&gt;4 MB) in browser before upload
                        </div>
                      </div>
                      <label className="toggle-switch">
                        <input type="checkbox" checked={turboPrePass} onChange={(e) => setTurboPrePass(e.target.checked)} aria-label="Turbo client pre-pass" />
                        <span className="toggle-slider" />
                      </label>
                    </div>
                  )}

                  {category === 'video' && (
                    <div className="quality-toggle-row">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <Cpu size={15} color="var(--accent-secondary)" />
                          2-Pass Studio Bitrate
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                          Exact target KB with complex scene bitrate balancing
                        </div>
                      </div>
                      <select
                        aria-label="2-pass video encoding mode"
                        value={twoPassMode}
                        onChange={(e) => setTwoPassMode(e.target.value as TwoPassMode)}
                        className="tool-select"
                        style={{ inlineSize: 'auto', maxInlineSize: '100%' }}
                      >
                        <option value="auto">Auto 2-Pass</option>
                        <option value="always">Always 2-Pass</option>
                        <option value="off">Fast 1-Pass</option>
                      </select>
                    </div>
                  )}
                </div>
              )}

              <details style={{ marginBottom: '1rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Advanced: Optional Webhook Callback URL</summary>
                <input
                  type="url"
                  className="tool-input"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://your-server.com/webhook (notified on completion)"
                  aria-label="Webhook callback URL"
                  style={{ marginTop: '0.5rem' }}
                />
              </details>

              <button
                type="button"
                className="primary-cta"
                disabled={(files.length === 0 && !remoteUrl.trim()) || isProcessing}
                onClick={handleStartCompression}
              >
                <Sparkles size={19} />
                {isProcessing
                  ? files.length > 1
                    ? `Running Batch (${batchItems.filter((i) => i.status === 'done').length}/${files.length})...`
                    : `Processing (${progress}%)...`
                  : files.length > 1
                  ? `Batch Convert ${files.length} Files to ${targetFormat.toUpperCase()} (≥ ${Math.max(MIN_TARGET_KB, targetKB)} KB)`
                  : `Convert to ${targetFormat.toUpperCase()} & Compress (≥ ${Math.max(MIN_TARGET_KB, targetKB)} KB)`}
              </button>
            </div>
          </section>
        )}

        {batchItems.length > 0 && (
          <BatchQueuePanel items={batchItems} onDownloadAllZip={handleDownloadAllZip} isZipping={isZipping} />
        )}

        {result && (
          <ResultShowcase category={category} originalPreviewUrl={originalPreviewUrl} result={result} />
        )}

        {activeTab === 'archive' && (
          <Suspense fallback={<div className="glass-card" style={{ padding: '1rem', fontSize: '0.86rem', color: 'var(--text-muted)' }}>Loading archive tools…</div>}>
            <ArchiveToolkitPanel primaryFile={category === 'archive' ? primaryFile : null} />
          </Suspense>
        )}

        {history.length > 0 && (
          <section className="history-list" aria-label="Persistent conversion history">
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem', margin: '0.5rem 0 0.25rem' }}>
              Saved Conversion History (Survives Refresh & Restarts)
            </h2>
            {history.map((item) => (
              <div key={item.id} className="history-item">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>
                    {item.originalName} → {item.outputName}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    {formatBytes(item.originalSize)} → {formatBytes(item.outputSize)}
                    {item.qualityScore ? ` • Q ${item.qualityScore}%` : ''}
                    {item.durationMs ? ` • ${(item.durationMs / 1000).toFixed(2)}s` : ''}
                  </div>
                </div>
                <a href={item.downloadUrl} download={item.outputName} className="download-btn">
                  <Download size={15} /> Download
                </a>
              </div>
            ))}
          </section>
        )}

        {apiOpen && (
          <Suspense fallback={null}>
            <ApiDialog open={apiOpen} onClose={() => setApiOpen(false)} />
          </Suspense>
        )}
      </main>
    </>
  );
}

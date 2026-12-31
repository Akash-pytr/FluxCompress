import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import JSZip from 'jszip';
import {
  ARCHIVE_FORMATS,
  AUDIO_FORMATS,
  ArchiveCompressOptions,
  ArchiveFormat,
  AudioFormat,
  DOCUMENT_FORMATS,
  DocumentFormat,
  IMAGE_FORMATS,
  ImageFormat,
  ImageTransformOptions,
  JobProgress,
  MIN_TARGET_KB,
  MediaCategory,
  VIDEO_FORMATS,
  VideoEditOptions,
  VideoFormat,
  detectCategoryByExt,
} from './types.js';
import { convertAndCompressVideo } from './engines/videoEngine.js';
import { convertAndCompressAudio } from './engines/audioEngine.js';
import { convertAndCompressArchive, inspectArchiveFile, mergeSplitParts, splitFileIntoParts } from './engines/archiveEngine.js';
import { mergePdfBuffers, protectPdfWithPassword, rotateAndFilterPdf, splitOrExtractPdf, unlockPdfWithPassword } from './engines/pdfToolkit.js';
import { runImageOrPdfOcr } from './engines/ocrEngine.js';
import { analyzeImageForensics } from './engines/imageForensics.js';
import { mediaWorkerPool } from './workers/workerPool.js';
import {
  SPLITS_DIR,
  StoredJob,
  UPLOAD_DIR,
  WORK_DIR,
  cleanupExpiredJobs,
  getPersistentHistory,
  initJobStore,
  jobs,
  splitSessions,
  toPublicJob,
  updateJob,
} from './jobStore.js';

const PORT = Number(process.env.PORT || 3001);
await initJobStore();

const validApiKeys = new Set<string>(['flux_dev_local_2026']);

const upload = multer({
  dest: UPLOAD_DIR,
  limits: {
    fileSize: 6 * 1024 * 1024 * 1024, // 6 GB streaming disk upload limit for large ZIP archives
  },
});

setInterval(() => {
  cleanupExpiredJobs().catch(() => {});
}, 5 * 60 * 1000).unref();

const app = express();
app.use(cors());
app.use(express.json());

// Sliding-window per-IP rate limiter for mutation/API routes (120 req/min)
const rateBuckets = new Map<string, number[]>();
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') return next();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (rateBuckets.get(ip) ?? []).filter((t) => t > windowStart);
  if (timestamps.length >= 120) {
    res.status(429).json({ error: 'Rate limit exceeded (120 requests/minute). Please retry shortly.' });
    return;
  }
  timestamps.push(now);
  rateBuckets.set(ip, timestamps);
  res.setHeader('X-RateLimit-Remaining', String(120 - timestamps.length));
  next();
});

function resolveCloudShareUrl(rawUrl: string): string {
  const gdriveMatch = rawUrl.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (gdriveMatch) {
    return `https://drive.google.com/uc?export=download&id=${gdriveMatch[1]}`;
  }
  if (rawUrl.includes('dropbox.com/')) {
    const u = new URL(rawUrl);
    u.searchParams.set('dl', '1');
    return u.toString();
  }
  return rawUrl;
}

function isSafeRemoteUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return null;
    if (net.isIPv4(host)) {
      const [a, b] = host.split('.').map(Number);
      if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

function resolveCategoryAndFormat(
  originalName: string,
  requestedCategory: string | undefined,
  targetFormat: string
): { category: MediaCategory | null; valid: boolean; origExt: string; validFormats: readonly string[] } {
  const origExt = path.extname(originalName).toLowerCase().replace(/^\./, '');
  const detectedCategory = detectCategoryByExt(origExt) || (requestedCategory as MediaCategory | undefined) || null;

  let category: MediaCategory | null = detectedCategory;
  if ((IMAGE_FORMATS as readonly string[]).includes(targetFormat) && detectedCategory === 'image') {
    category = 'image';
  } else if ((VIDEO_FORMATS as readonly string[]).includes(targetFormat) && detectedCategory === 'video') {
    category = 'video';
  } else if ((AUDIO_FORMATS as readonly string[]).includes(targetFormat) && detectedCategory === 'audio') {
    category = 'audio';
  } else if ((DOCUMENT_FORMATS as readonly string[]).includes(targetFormat) && detectedCategory === 'document') {
    category = 'document';
  } else if ((ARCHIVE_FORMATS as readonly string[]).includes(targetFormat) && detectedCategory === 'archive') {
    category = 'archive';
  }

  if (!category) {
    return { category: null, valid: false, origExt, validFormats: [] };
  }

  const validFormats: readonly string[] =
    category === 'image'
      ? IMAGE_FORMATS
      : category === 'video'
      ? VIDEO_FORMATS
      : category === 'audio'
      ? AUDIO_FORMATS
      : category === 'archive'
      ? ARCHIVE_FORMATS
      : DOCUMENT_FORMATS;

  return {
    category,
    valid: validFormats.includes(targetFormat),
    origExt,
    validFormats,
  };
}

function parseJsonSafe<T>(raw: unknown): T | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function stripArchiveBaseName(fileName: string): string {
  return fileName.replace(/\.(tar\.gz|tar\.zst|tar\.xz|tar\.bz2|tgz|zip|tar|gz|zst|xz)$/i, '') || 'archive';
}

function enqueueJob(params: {
  uploaded: { path: string; originalname: string; size: number };
  category: MediaCategory;
  targetFormat: string;
  targetKB: number;
  preserveResolution: boolean;
  twoPassMode: 'auto' | 'always' | 'off';
  transforms?: ImageTransformOptions;
  editOptions?: VideoEditOptions;
  archiveOptions?: ArchiveCompressOptions;
  webhookUrl?: string;
}): string {
  const { uploaded, category, targetFormat, targetKB, preserveResolution, twoPassMode, transforms, editOptions, archiveOptions, webhookUrl } = params;
  const jobId = crypto.randomUUID();
  const baseName =
    category === 'archive'
      ? stripArchiveBaseName(uploaded.originalname)
      : path.basename(uploaded.originalname, path.extname(uploaded.originalname)) || 'output';
  const safeBase = baseName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const outputFileName = `${safeBase}_flux.${targetFormat}`;
  const outputPath = path.join(WORK_DIR, `${jobId}.${targetFormat}`);

  const job: StoredJob = {
    id: jobId,
    category,
    originalName: uploaded.originalname,
    status: 'queued',
    progress: 2,
    stage: 'Queued in worker pool',
    createdAt: Date.now(),
    abortController: new AbortController(),
    listeners: new Set(),
  };
  jobs.set(jobId, job);

  (async () => {
    const startedAt = performance.now();
    try {
      updateJob(jobId, { status: 'processing', progress: 6, stage: 'Preparing engine' });
      let result;

      if (category === 'image') {
        result = await mediaWorkerPool.run(
          {
            taskId: jobId,
            kind: 'image',
            inputPath: uploaded.path,
            outputPath,
            targetFormat: targetFormat as ImageFormat,
            targetKB,
            preserveResolution,
            transforms,
          },
          {
            signal: job.abortController.signal,
            onProgress: (progress, stage) => updateJob(jobId, { progress, stage }),
          }
        );
      } else if (category === 'document') {
        result = await mediaWorkerPool.run(
          {
            taskId: jobId,
            kind: 'document',
            inputPath: uploaded.path,
            outputPath,
            originalName: uploaded.originalname,
            targetFormat: targetFormat as DocumentFormat,
            targetKB,
          },
          {
            signal: job.abortController.signal,
            onProgress: (progress, stage) => updateJob(jobId, { progress, stage }),
          }
        );
      } else if (category === 'audio') {
        result = await convertAndCompressAudio({
          inputPath: uploaded.path,
          outputPath,
          originalSize: uploaded.size,
          targetFormat: targetFormat as AudioFormat,
          targetKB,
          signal: job.abortController.signal,
          onProgress: (progress, stage) => updateJob(jobId, { progress, stage }),
        });
      } else if (category === 'archive') {
        result = await convertAndCompressArchive({
          inputPath: uploaded.path,
          outputPath,
          originalName: uploaded.originalname,
          originalSize: uploaded.size,
          targetFormat: targetFormat as ArchiveFormat,
          targetKB,
          archiveOptions: {
            mode: archiveOptions?.mode ?? 'deep',
            preserveResolution,
          },
          signal: job.abortController.signal,
          onProgress: (progress, stage) => updateJob(jobId, { progress, stage }),
        });
      } else {
        result = await convertAndCompressVideo({
          inputPath: uploaded.path,
          outputPath,
          originalSize: uploaded.size,
          targetFormat: targetFormat as VideoFormat,
          targetKB,
          preserveResolution,
          twoPassMode,
          editOptions,
          signal: job.abortController.signal,
          onProgress: (progress, stage) => updateJob(jobId, { progress, stage }),
        });
      }

      const durationMs = Math.round(performance.now() - startedAt);
      const finalResult = {
        downloadUrl: `/api/jobs/${jobId}/download`,
        previewUrl: `/api/jobs/${jobId}/preview`,
        fileName: outputFileName,
        mimeType: result.mimeType,
        originalSize: result.originalSize,
        outputSize: result.outputSize,
        targetKB,
        qualityScore: result.qualityScore,
        note: result.note,
        durationMs,
        meta: result.meta,
      };
      updateJob(jobId, {
        status: 'done',
        progress: 100,
        stage: 'Ready for download',
        outputPath,
        outputFileName,
        mimeType: result.mimeType,
        result: finalResult,
      });

      if (webhookUrl) {
        const safeHook = isSafeRemoteUrl(webhookUrl);
        if (safeHook) {
          fetch(safeHook.toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jobId, status: 'done', ...finalResult }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => {});
        }
      }
      cleanupExpiredJobs().catch(() => {});
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Conversion failed unexpectedly.';
      updateJob(jobId, {
        status: 'error',
        progress: 0,
        stage: 'Failed',
        error: message,
      });
      if (webhookUrl) {
        const safeHook = isSafeRemoteUrl(webhookUrl);
        if (safeHook) {
          fetch(safeHook.toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jobId, status: 'error', error: message }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => {});
        }
      }
    } finally {
      await fs.unlink(uploaded.path).catch(() => {});
    }
  })();

  return jobId;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    minTargetKB: MIN_TARGET_KB,
    workers: mediaWorkerPool.getStats(),
    formats: {
      image: IMAGE_FORMATS,
      video: VIDEO_FORMATS,
      audio: AUDIO_FORMATS,
      document: DOCUMENT_FORMATS,
      archive: ARCHIVE_FORMATS,
    },
  });
});

app.get('/api/history', (_req, res) => {
  res.json({ items: getPersistentHistory(20) });
});

app.post('/api/keys/generate', (_req, res) => {
  const apiKey = `flux_${crypto.randomBytes(12).toString('hex')}`;
  validApiKeys.add(apiKey);
  res.json({ apiKey });
});

app.post('/api/process', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No file uploaded.' });
    return;
  }

  const rawTargetKB = Number(req.body.targetKB);
  if (!Number.isFinite(rawTargetKB) || rawTargetKB < MIN_TARGET_KB) {
    await fs.unlink(uploaded.path).catch(() => {});
    res.status(400).json({
      error: `Minimum selectable compression size is ${MIN_TARGET_KB} KB (received ${req.body.targetKB}).`,
    });
    return;
  }

  const targetFormat = String(req.body.targetFormat || '').toLowerCase().trim();
  const preserveResolution = String(req.body.preserveResolution ?? 'false') === 'true';
  const twoPassMode = (['auto', 'always', 'off'].includes(String(req.body.twoPassMode))
    ? String(req.body.twoPassMode)
    : 'auto') as 'auto' | 'always' | 'off';
  const transforms = parseJsonSafe<ImageTransformOptions>(req.body.transforms);
  const editOptions = parseJsonSafe<VideoEditOptions>(req.body.editOptions);
  const archiveOptions = parseJsonSafe<ArchiveCompressOptions>(req.body.archiveOptions);
  const webhookUrl = req.body.webhookUrl ? String(req.body.webhookUrl).trim() : undefined;

  const check = resolveCategoryAndFormat(uploaded.originalname, req.body.category, targetFormat);
  if (!check.category || !check.valid) {
    await fs.unlink(uploaded.path).catch(() => {});
    res.status(400).json({
      error: !check.category
        ? `Unsupported file type: .${check.origExt || 'unknown'}`
        : `Format "${targetFormat}" is not valid for ${check.category}. Supported: ${check.validFormats.join(', ')}`,
    });
    return;
  }

  const jobId = enqueueJob({
    uploaded,
    category: check.category,
    targetFormat,
    targetKB: rawTargetKB,
    preserveResolution,
    twoPassMode,
    transforms,
    editOptions,
    archiveOptions,
    webhookUrl,
  });

  res.status(202).json({ jobId });
});

app.post('/api/process-url', async (req, res) => {
  const rawUrl = resolveCloudShareUrl(String(req.body?.url || '').trim());
  const parsed = isSafeRemoteUrl(rawUrl);
  if (!parsed) {
    res.status(400).json({ error: 'Please provide a valid public http(s) file URL.' });
    return;
  }

  const rawTargetKB = Number(req.body?.targetKB);
  if (!Number.isFinite(rawTargetKB) || rawTargetKB < MIN_TARGET_KB) {
    res.status(400).json({ error: `Minimum target size is ${MIN_TARGET_KB} KB.` });
    return;
  }

  const targetFormat = String(req.body?.targetFormat || '').toLowerCase().trim();
  const preserveResolution = Boolean(req.body?.preserveResolution);

  try {
    const resp = await fetch(parsed.toString(), { signal: AbortSignal.timeout(20_000) });
    if (!resp.ok) {
      res.status(400).json({ error: `Failed to fetch URL (HTTP ${resp.status}).` });
      return;
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > 80 * 1024 * 1024) {
      res.status(400).json({ error: 'Remote file exceeds 80 MB URL import limit.' });
      return;
    }

    let fileName = path.basename(parsed.pathname) || `remote.${targetFormat || 'bin'}`;
    if (!path.extname(fileName)) fileName += `.${targetFormat || 'jpg'}`;
    const tempPath = path.join(UPLOAD_DIR, `url_${crypto.randomUUID()}`);
    await fs.writeFile(tempPath, buf);

    const check = resolveCategoryAndFormat(fileName, req.body?.category, targetFormat);
    if (!check.category || !check.valid) {
      await fs.unlink(tempPath).catch(() => {});
      res.status(400).json({ error: `Remote file (${fileName}) is not compatible with target format "${targetFormat}".` });
      return;
    }

    const jobId = enqueueJob({
      uploaded: { path: tempPath, originalname: fileName, size: buf.length },
      category: check.category,
      targetFormat,
      targetKB: rawTargetKB,
      preserveResolution,
      twoPassMode: 'auto',
    });

    res.status(202).json({ jobId, fileName, size: buf.length });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to import URL.' });
  }
});

app.post('/api/process-batch', upload.array('files', 20), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) {
    res.status(400).json({ error: 'No files uploaded for batch processing.' });
    return;
  }

  const rawTargetKB = Number(req.body.targetKB);
  if (!Number.isFinite(rawTargetKB) || rawTargetKB < MIN_TARGET_KB) {
    await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
    res.status(400).json({
      error: `Minimum selectable compression size is ${MIN_TARGET_KB} KB (received ${req.body.targetKB}).`,
    });
    return;
  }

  const targetFormat = String(req.body.targetFormat || '').toLowerCase().trim();
  const preserveResolution = String(req.body.preserveResolution ?? 'false') === 'true';
  const twoPassMode = (['auto', 'always', 'off'].includes(String(req.body.twoPassMode))
    ? String(req.body.twoPassMode)
    : 'auto') as 'auto' | 'always' | 'off';
  const transforms = parseJsonSafe<ImageTransformOptions>(req.body.transforms);
  const editOptions = parseJsonSafe<VideoEditOptions>(req.body.editOptions);

  const queued: Array<{ jobId: string; originalName: string; size: number }> = [];
  const rejected: Array<{ originalName: string; error: string }> = [];

  for (const uploaded of files) {
    const check = resolveCategoryAndFormat(uploaded.originalname, req.body.category, targetFormat);
    if (!check.category || !check.valid) {
      await fs.unlink(uploaded.path).catch(() => {});
      rejected.push({
        originalName: uploaded.originalname,
        error: `Unsupported for target "${targetFormat}"`,
      });
      continue;
    }

    const jobId = enqueueJob({
      uploaded,
      category: check.category,
      targetFormat,
      targetKB: rawTargetKB,
      preserveResolution,
      twoPassMode,
      transforms,
      editOptions,
    });
    queued.push({ jobId, originalName: uploaded.originalname, size: uploaded.size });
  }

  res.status(202).json({ jobs: queued, rejected });
});

// PDF Power Suite: Merge, Split/Extract, Rotate/Delete
app.post('/api/pdf/merge', upload.array('files', 20), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length < 2) {
    await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
    res.status(400).json({ error: 'Upload at least 2 PDF files to merge.' });
    return;
  }
  try {
    const buffers = await Promise.all(files.map((f) => fs.readFile(f.path)));
    const { buffer, pageCount } = await mergePdfBuffers(buffers);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="FluxCompress_Merged.pdf"');
    res.setHeader('X-Page-Count', String(pageCount));
    res.send(buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF merge failed.' });
  } finally {
    await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
  }
});

app.post('/api/pdf/split', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No PDF uploaded.' });
    return;
  }
  try {
    const mode = req.body.mode === 'burst' ? 'burst' : 'extract';
    const pageSpec = String(req.body.pageSpec || 'all');
    const buf = await fs.readFile(uploaded.path);
    const out = await splitOrExtractPdf(buf, mode, pageSpec);
    res.setHeader('Content-Type', out.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="FluxCompress_Pages.${out.ext}"`);
    res.setHeader('X-Page-Count', String(out.pageCount));
    res.send(out.buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF split failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

app.post('/api/pdf/transform', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No PDF uploaded.' });
    return;
  }
  try {
    const rotateDeg = Number(req.body.rotateDeg || 0) as 0 | 90 | 180 | 270;
    const deletePagesSpec = String(req.body.deletePagesSpec || '');
    const buf = await fs.readFile(uploaded.path);
    const out = await rotateAndFilterPdf(buf, { rotateDeg, deletePagesSpec });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="FluxCompress_Edited.pdf"');
    res.setHeader('X-Page-Count', String(out.pageCount));
    res.send(out.buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF edit failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

// PDF Password Protect & Unlock
app.post('/api/pdf/protect', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No PDF uploaded.' });
    return;
  }
  try {
    const userPassword = String(req.body.password || '');
    const buf = await fs.readFile(uploaded.path);
    const out = await protectPdfWithPassword(buf, userPassword);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="FluxCompress_Protected.pdf"');
    res.setHeader('X-Page-Count', String(out.pageCount));
    res.send(out.buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF protection failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

app.post('/api/pdf/unlock', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No PDF uploaded.' });
    return;
  }
  try {
    const password = String(req.body.password || '');
    const buf = await fs.readFile(uploaded.path);
    const out = await unlockPdfWithPassword(buf, password);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="FluxCompress_Unlocked.pdf"');
    res.setHeader('X-Page-Count', String(out.pageCount));
    res.send(out.buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Wrong password or unlock failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

// OCR Endpoint (Image or Scanned PDF -> Editable TXT / DOCX / MD)
app.post('/api/ocr', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No image or PDF uploaded for OCR.' });
    return;
  }
  try {
    const outputFormat = (['txt', 'docx', 'md'].includes(String(req.body.outputFormat))
      ? String(req.body.outputFormat)
      : 'txt') as 'txt' | 'docx' | 'md';
    const isPdf = uploaded.originalname.toLowerCase().endsWith('.pdf') || uploaded.mimetype === 'application/pdf';
    const baseTitle = path.basename(uploaded.originalname, path.extname(uploaded.originalname)) || 'OCR_Result';
    const buf = await fs.readFile(uploaded.path);
    const ocrRes = await runImageOrPdfOcr(buf, isPdf, outputFormat, baseTitle);

    const jobId = crypto.randomUUID();
    const outPath = path.join(WORK_DIR, `${jobId}.${ocrRes.outputExt}`);
    await fs.writeFile(outPath, ocrRes.buffer);
    const outName = `${baseTitle.replace(/[^a-zA-Z0-9._-]/g, '_')}_ocr.${ocrRes.outputExt}`;
    const mime =
      ocrRes.outputExt === 'docx'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'text/plain; charset=utf-8';

    jobs.set(jobId, {
      id: jobId,
      category: 'document',
      originalName: uploaded.originalname,
      status: 'done',
      progress: 100,
      stage: 'OCR complete',
      outputPath: outPath,
      outputFileName: outName,
      mimeType: mime,
      createdAt: Date.now(),
      abortController: new AbortController(),
      listeners: new Set(),
      result: {
        downloadUrl: `/api/jobs/${jobId}/download`,
        fileName: outName,
        mimeType: mime,
        originalSize: uploaded.size,
        outputSize: ocrRes.buffer.length,
        targetKB: Math.max(MIN_TARGET_KB, Math.round(ocrRes.buffer.length / 1024)),
        qualityScore: ocrRes.confidence,
        note: `Scanned ${ocrRes.pagesScanned} page(s): ${ocrRes.text.length} chars (${ocrRes.confidence}% confidence).`,
      },
    });

    res.json({
      jobId,
      text: ocrRes.text,
      confidence: ocrRes.confidence,
      pagesScanned: ocrRes.pagesScanned,
      fileName: outName,
      downloadUrl: `/api/jobs/${jobId}/download`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'OCR failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

app.post('/api/forensics/analyze', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No image uploaded for forensics inspection.' });
    return;
  }
  try {
    const buf = await fs.readFile(uploaded.path);
    const report = await analyzeImageForensics(buf);
    res.json(report);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Forensics analysis failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

// Archive Inspect, Split & Merge (streaming multi-GB support)
app.post('/api/archive/inspect', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No archive uploaded for inspection.' });
    return;
  }
  try {
    const info = await inspectArchiveFile(uploaded.path, uploaded.originalname);
    res.json(info);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Archive inspection failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

app.post('/api/archive/split', upload.single('file'), async (req, res) => {
  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No file uploaded to split.' });
    return;
  }
  const rawChunkKB = Number(req.body.chunkSizeKB);
  if (!Number.isFinite(rawChunkKB) || rawChunkKB < MIN_TARGET_KB) {
    await fs.unlink(uploaded.path).catch(() => {});
    res.status(400).json({ error: `Minimum split chunk size is ${MIN_TARGET_KB} KB.` });
    return;
  }

  const splitId = crypto.randomUUID();
  const splitDir = path.join(SPLITS_DIR, splitId);
  try {
    const chunkSizeBytes = Math.round(rawChunkKB * 1024);
    const { sha256, parts } = await splitFileIntoParts({
      inputPath: uploaded.path,
      originalName: uploaded.originalname,
      originalSize: uploaded.size,
      chunkSizeBytes,
      splitDir,
    });

    splitSessions.set(splitId, {
      splitId,
      dirPath: splitDir,
      originalName: uploaded.originalname,
      originalSize: uploaded.size,
      chunkSizeBytes,
      sha256,
      createdAt: Date.now(),
      parts,
    });

    res.json({
      splitId,
      originalName: uploaded.originalname,
      originalSize: uploaded.size,
      chunkSizeBytes,
      totalParts: parts.length,
      sha256,
      readmeUrl: `/api/archive/split/${splitId}/readme`,
      parts: parts.map((p) => ({
        index: p.index,
        fileName: p.fileName,
        size: p.size,
        downloadUrl: `/api/archive/split/${splitId}/parts/${p.index}`,
      })),
    });
  } catch (err) {
    await fs.rm(splitDir, { recursive: true, force: true }).catch(() => {});
    res.status(400).json({ error: err instanceof Error ? err.message : 'Archive split failed.' });
  } finally {
    await fs.unlink(uploaded.path).catch(() => {});
  }
});

app.get('/api/archive/split/:splitId/parts/:index', (req, res) => {
  const session = splitSessions.get(req.params.splitId);
  const idx = Number(req.params.index);
  const part = session?.parts.find((p) => p.index === idx);
  if (!session || !part || !existsSync(part.filePath)) {
    res.status(404).json({ error: 'Split part not found or expired.' });
    return;
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${part.fileName}"`);
  createReadStream(part.filePath).pipe(res);
});

app.get('/api/archive/split/:splitId/readme', (req, res) => {
  const session = splitSessions.get(req.params.splitId);
  const readmePath = session ? path.join(session.dirPath, 'README_MERGE.txt') : '';
  if (!session || !existsSync(readmePath)) {
    res.status(404).json({ error: 'Manifest not found.' });
    return;
  }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="README_MERGE.txt"');
  createReadStream(readmePath).pipe(res);
});

app.post('/api/archive/merge', upload.array('files', 500), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length < 2) {
    await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
    res.status(400).json({ error: 'Upload at least 2 split part files (.part001, .part002, ...) to merge.' });
    return;
  }

  const jobId = crypto.randomUUID();
  const tempOut = path.join(WORK_DIR, `${jobId}.merged`);
  try {
    const { outputSize, sha256, restoredName } = await mergeSplitParts({
      parts: files.map((f) => ({ path: f.path, originalName: f.originalname })),
      outputPath: tempOut,
    });
    const safeRestored = restoredName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'restored.zip';
    const ext = path.extname(safeRestored).toLowerCase().replace(/^\./, '');
    const finalPath = path.join(WORK_DIR, `${jobId}.${ext || 'bin'}`);
    await fs.rename(tempOut, finalPath);

    jobs.set(jobId, {
      id: jobId,
      category: 'archive',
      originalName: `${files.length} split parts`,
      status: 'done',
      progress: 100,
      stage: 'Merged successfully',
      outputPath: finalPath,
      outputFileName: safeRestored,
      mimeType: ext === 'zip' ? 'application/zip' : 'application/octet-stream',
      createdAt: Date.now(),
      abortController: new AbortController(),
      listeners: new Set(),
      result: {
        downloadUrl: `/api/jobs/${jobId}/download`,
        fileName: safeRestored,
        mimeType: ext === 'zip' ? 'application/zip' : 'application/octet-stream',
        originalSize: outputSize,
        outputSize,
        targetKB: Math.max(MIN_TARGET_KB, Math.round(outputSize / 1024)),
        qualityScore: 100,
        note: `Reassembled ${files.length} parts into ${safeRestored} (SHA-256 verified).`,
      },
    });

    res.json({
      jobId,
      fileName: safeRestored,
      outputSize,
      sha256,
      downloadUrl: `/api/jobs/${jobId}/download`,
    });
  } catch (err) {
    await fs.unlink(tempOut).catch(() => {});
    res.status(400).json({ error: err instanceof Error ? err.message : 'Merge failed.' });
  } finally {
    await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
  }
});

// Synchronous Developer REST API (/api/v1/convert)
app.post('/api/v1/convert', upload.single('file'), async (req, res) => {
  const apiKey = req.header('x-api-key') || '';
  if (!validApiKeys.has(apiKey)) {
    if (req.file) await fs.unlink(req.file.path).catch(() => {});
    res.status(401).json({ error: 'Invalid or missing x-api-key header.' });
    return;
  }

  const uploaded = req.file;
  if (!uploaded) {
    res.status(400).json({ error: 'No file uploaded in "file" field.' });
    return;
  }

  const targetKB = Math.max(MIN_TARGET_KB, Number(req.body.targetKB || 250));
  const targetFormat = String(req.body.targetFormat || '').toLowerCase().trim();
  const check = resolveCategoryAndFormat(uploaded.originalname, req.body.category, targetFormat);
  if (!check.category || !check.valid) {
    await fs.unlink(uploaded.path).catch(() => {});
    res.status(400).json({ error: `Unsupported conversion to "${targetFormat}".` });
    return;
  }

  const jobId = enqueueJob({
    uploaded,
    category: check.category,
    targetFormat,
    targetKB,
    preserveResolution: String(req.body.preserveResolution ?? 'false') === 'true',
    twoPassMode: 'auto',
  });

  // Await completion directly for synchronous REST API response
  const job = jobs.get(jobId)!;
  await new Promise<void>((resolve) => {
    const checkDone = (snapshot: JobProgress) => {
      if (snapshot.status === 'done' || snapshot.status === 'error') {
        job.listeners.delete(checkDone);
        resolve();
      }
    };
    if (job.status === 'done' || job.status === 'error') resolve();
    else job.listeners.add(checkDone);
  });

  if (job.status === 'error' || !job.outputPath || !existsSync(job.outputPath)) {
    res.status(500).json({ error: job.error || 'Conversion failed.' });
    return;
  }

  res.setHeader('Content-Type', job.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${job.outputFileName}"`);
  res.setHeader('X-Original-Size', String(job.result?.originalSize ?? 0));
  res.setHeader('X-Output-Size', String(job.result?.outputSize ?? 0));
  res.setHeader('X-Quality-Score', String(job.result?.qualityScore ?? 0));
  res.setHeader('X-Duration-Ms', String(job.result?.durationMs ?? 0));
  createReadStream(job.outputPath).pipe(res);
});

app.post('/api/batch-zip', async (req, res) => {
  const jobIds = Array.isArray(req.body?.jobIds) ? (req.body.jobIds as string[]) : [];
  if (jobIds.length === 0) {
    res.status(400).json({ error: 'No job IDs provided.' });
    return;
  }

  const zip = new JSZip();
  let added = 0;
  for (const id of jobIds) {
    const job = jobs.get(id);
    if (job?.status === 'done' && job.outputPath && existsSync(job.outputPath)) {
      zip.file(job.outputFileName || `${id}.bin`, createReadStream(job.outputPath));
      added++;
    }
  }

  if (added === 0) {
    res.status(404).json({ error: 'No completed output files available for ZIP.' });
    return;
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="FluxCompress_Batch.zip"');
  const stream = zip.generateNodeStream({
    type: 'nodebuffer',
    streamFiles: true,
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).json({ error: 'Failed to stream batch ZIP.' });
    else res.end();
  });
  stream.pipe(res);
});

app.post('/api/jobs/:id/cancel', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  job.abortController.abort();
  updateJob(job.id, {
    status: 'error',
    progress: 0,
    stage: 'Cancelled',
    error: 'Job cancelled by user',
  });
  res.json({ ok: true });
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json(toPublicJob(job));
});

app.get('/api/jobs/:id/events', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (payload: JobProgress) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    if (payload.status === 'done' || payload.status === 'error') {
      res.end();
    }
  };

  send(toPublicJob(job));
  if (job.status !== 'done' && job.status !== 'error') {
    job.listeners.add(send);
    req.on('close', () => {
      job.listeners.delete(send);
    });
  }
});

app.get('/api/jobs/:id/download', async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || !job.outputPath || !existsSync(job.outputPath)) {
    res.status(404).json({ error: 'Output file not available' });
    return;
  }
  res.setHeader('Content-Type', job.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${job.outputFileName || 'output'}"`);
  createReadStream(job.outputPath).pipe(res);
});

app.get('/api/jobs/:id/preview', async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || !job.outputPath || !existsSync(job.outputPath)) {
    res.status(404).json({ error: 'Preview not available' });
    return;
  }
  res.setHeader('Content-Type', job.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', 'inline');
  createReadStream(job.outputPath).pipe(res);
});

const distDir = path.resolve(process.cwd(), 'dist');
if (existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`FluxCompress API listening on http://localhost:${PORT}`);
});

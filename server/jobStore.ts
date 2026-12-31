import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobProgress, MediaCategory } from './types.js';

export const WORK_DIR = path.join(os.tmpdir(), 'fluxcompress-jobs');
export const UPLOAD_DIR = path.join(WORK_DIR, 'uploads');
export const SPLITS_DIR = path.join(WORK_DIR, 'splits');
const REGISTRY_PATH = path.join(WORK_DIR, 'jobs-registry.json');
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours persistent retention
const MAX_STORAGE_BYTES = 12 * 1024 * 1024 * 1024; // 12 GB temp disk quota guard for multi-GB archives

export interface StoredJob extends JobProgress {
  category: MediaCategory;
  originalName: string;
  outputPath?: string;
  outputFileName?: string;
  mimeType?: string;
  createdAt: number;
  abortController: AbortController;
  listeners: Set<(job: JobProgress) => void>;
}

interface PersistedJobRecord {
  id: string;
  category: MediaCategory;
  originalName: string;
  outputPath: string;
  outputFileName: string;
  mimeType: string;
  createdAt: number;
  result: NonNullable<JobProgress['result']>;
}

export interface SplitSessionRecord {
  splitId: string;
  dirPath: string;
  originalName: string;
  originalSize: number;
  chunkSizeBytes: number;
  sha256: string;
  createdAt: number;
  parts: Array<{ index: number; fileName: string; filePath: string; size: number }>;
}

export const jobs = new Map<string, StoredJob>();
export const splitSessions = new Map<string, SplitSessionRecord>();

let persistTimer: NodeJS.Timeout | null = null;

export async function initJobStore(): Promise<void> {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.mkdir(SPLITS_DIR, { recursive: true });
  if (!existsSync(REGISTRY_PATH)) return;

  try {
    const raw = await fs.readFile(REGISTRY_PATH, 'utf8');
    const records = JSON.parse(raw) as PersistedJobRecord[];
    const cutoff = Date.now() - MAX_AGE_MS;

    for (const rec of records) {
      if (rec.createdAt < cutoff || !existsSync(rec.outputPath)) {
        await fs.unlink(rec.outputPath).catch(() => {});
        continue;
      }
      jobs.set(rec.id, {
        id: rec.id,
        category: rec.category,
        originalName: rec.originalName,
        status: 'done',
        progress: 100,
        stage: 'Ready for download',
        outputPath: rec.outputPath,
        outputFileName: rec.outputFileName,
        mimeType: rec.mimeType,
        createdAt: rec.createdAt,
        result: rec.result,
        abortController: new AbortController(),
        listeners: new Set(),
      });
    }
  } catch {
    // Corrupted or unreadable registry: start clean
  }
}

export function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(async () => {
    const snapshot: PersistedJobRecord[] = [];
    for (const job of jobs.values()) {
      if (job.status === 'done' && job.outputPath && job.outputFileName && job.result) {
        snapshot.push({
          id: job.id,
          category: job.category,
          originalName: job.originalName,
          outputPath: job.outputPath,
          outputFileName: job.outputFileName,
          mimeType: job.mimeType || 'application/octet-stream',
          createdAt: job.createdAt,
          result: job.result,
        });
      }
    }
    try {
      const tmpPath = REGISTRY_PATH + '.tmp';
      await fs.writeFile(tmpPath, JSON.stringify(snapshot), 'utf8');
      await fs.rename(tmpPath, REGISTRY_PATH);
    } catch {
      // ignore disk write glitch
    }
  }, 150);
}

export function toPublicJob(job: StoredJob): JobProgress {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    result: job.result,
    error: job.error,
  };
}

export function updateJob(jobId: string, patch: Partial<StoredJob>): void {
  const job = jobs.get(jobId);
  if (!job) return;
  const nextPatch = { ...patch };
  if (typeof nextPatch.progress === 'number' && nextPatch.status !== 'error') {
    nextPatch.progress = Math.max(job.progress, Math.min(100, Math.round(nextPatch.progress)));
  }
  Object.assign(job, nextPatch);
  const snapshot = toPublicJob(job);
  for (const listener of job.listeners) {
    listener(snapshot);
  }
  if (nextPatch.status === 'done') {
    schedulePersist();
  }
}

export function getPersistentHistory(limit = 20) {
  return Array.from(jobs.values())
    .filter((j) => j.status === 'done' && j.result && j.outputPath && existsSync(j.outputPath))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .map((j) => ({
      id: j.id,
      originalName: j.originalName,
      outputName: j.result!.fileName,
      originalSize: j.result!.originalSize,
      outputSize: j.result!.outputSize,
      downloadUrl: j.result!.downloadUrl,
      category: j.category,
      durationMs: j.result!.durationMs,
      qualityScore: j.result!.qualityScore,
    }));
}

export async function cleanupExpiredJobs(): Promise<void> {
  const cutoff = Date.now() - MAX_AGE_MS;
  let removed = false;
  for (const [id, job] of jobs.entries()) {
    if (job.createdAt < cutoff) {
      if (job.outputPath) await fs.unlink(job.outputPath).catch(() => {});
      jobs.delete(id);
      removed = true;
    }
  }

  // Evict expired split archive sessions too
  for (const [sid, session] of splitSessions.entries()) {
    if (session.createdAt < cutoff) {
      await fs.rm(session.dirPath, { recursive: true, force: true }).catch(() => {});
      splitSessions.delete(sid);
    }
  }

  // Enforce disk quota guard by evicting oldest completed outputs when total exceeds 12 GB
  const completed = Array.from(jobs.values())
    .filter((j) => j.status === 'done' && j.outputPath && j.result)
    .sort((a, b) => b.createdAt - a.createdAt);

  let runningBytes = 0;
  for (const job of completed) {
    runningBytes += job.result?.outputSize ?? 0;
    if (runningBytes > MAX_STORAGE_BYTES) {
      if (job.outputPath) await fs.unlink(job.outputPath).catch(() => {});
      jobs.delete(job.id);
      removed = true;
    }
  }

  if (removed) schedulePersist();
}

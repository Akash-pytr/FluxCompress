import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARCHIVE_FORMATS,
  ArchiveCompressOptions,
  ArchiveFormat,
  AudioFormat,
  ConversionResult,
  DocumentFormat,
  IMAGE_FORMATS,
  ImageFormat,
  MIN_TARGET_KB,
  VIDEO_FORMATS,
  VideoFormat,
  getMimeType,
} from '../types.js';

const HELPER_PATH = fileURLToPath(new URL('./archive_helper.py', import.meta.url));
const MAX_EXTRACTED_BYTES = 16 * 1024 * 1024 * 1024; // 16 GB zip-bomb guard
const MAX_SPLIT_PARTS = 500;

export interface ArchiveInspection {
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

interface ExtractedFileEntry {
  fullPath: string;
  relPath: string;
  ext: string;
  size: number;
  kind: 'image' | 'video' | 'audio' | 'document' | 'text' | 'binary';
}

function classifyExt(ext: string): ExtractedFileEntry['kind'] {
  if (['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff', 'tif', 'bmp'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'flac'].includes(ext)) return 'audio';
  if (['docx', 'xlsx', 'pptx', 'pdf'].includes(ext)) return 'document';
  if (
    ['txt', 'log', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'css', 'js', 'ts', 'tsx', 'jsx', 'md', 'py', 'java', 'c', 'cpp', 'h', 'sql', 'yaml', 'yml', 'ini', 'conf', 'svg', 'rtf'].includes(ext)
  ) {
    return 'text';
  }
  return 'binary';
}

function runCommand(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; signal?: AbortSignal; onStdoutLine?: (line: string) => void }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (opts?.signal?.aborted) return reject(new Error('Job cancelled by user'));
    const proc = spawn(cmd, args, { cwd: opts?.cwd });
    let stdout = '';
    let stderr = '';
    let lineBuf = '';

    const onAbort = () => proc.kill('SIGTERM');
    opts?.signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      const str = chunk.toString();
      if (opts?.onStdoutLine) {
        lineBuf += str;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';
        for (const l of lines) {
          if (l) opts.onStdoutLine(l);
        }
      } else {
        stdout += str;
      }
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    proc.on('error', (err) => {
      opts?.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    proc.on('close', (code) => {
      opts?.signal?.removeEventListener('abort', onAbort);
      if (opts?.onStdoutLine && lineBuf) opts.onStdoutLine(lineBuf);
      if (opts?.signal?.aborted) reject(new Error('Job cancelled by user'));
      else if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${cmd} exited with code ${code}`));
    });
  });
}

function runPipedPack(
  tarArgs: string[],
  compressorCmd: string,
  compressorArgs: string[],
  outputPath: string,
  cwd: string,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Job cancelled by user'));
    const tarProc = spawn('tar', tarArgs, {
      cwd,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const compProc = spawn(compressorCmd, compressorArgs, { cwd });
    const outStream = createWriteStream(outputPath);
    let stderr = '';
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      tarProc.kill('SIGTERM');
      compProc.kill('SIGTERM');
      outStream.destroy();
      reject(err);
    };

    const onAbort = () => fail(new Error('Job cancelled by user'));
    signal?.addEventListener('abort', onAbort, { once: true });

    tarProc.stderr.on('data', (c) => (stderr = (stderr + c.toString()).slice(-2000)));
    compProc.stderr.on('data', (c) => (stderr = (stderr + c.toString()).slice(-2000)));
    tarProc.on('error', fail);
    compProc.on('error', fail);
    outStream.on('error', fail);

    tarProc.stdout.pipe(compProc.stdin);
    compProc.stdout.pipe(outStream);

    let tarCode: number | null = null;
    let compCode: number | null = null;
    let streamDone = outStream.writableFinished;

    outStream.once('finish', () => {
      streamDone = true;
      maybeFinish();
    });

    const maybeFinish = () => {
      if (settled || tarCode === null || compCode === null) return;
      if (tarCode !== 0 || compCode !== 0) {
        fail(new Error(stderr.trim() || `Archive pack failed (tar=${tarCode}, ${compressorCmd}=${compCode})`));
        return;
      }
      if (!streamDone) return;
      signal?.removeEventListener('abort', onAbort);
      settled = true;
      resolve();
    };

    tarProc.on('close', (c) => {
      tarCode = c ?? 1;
      maybeFinish();
    });
    compProc.on('close', (c) => {
      compCode = c ?? 1;
      maybeFinish();
    });
  });
}

async function extractTarZstSafely(inputPath: string, extractDir: string, signal?: AbortSignal): Promise<void> {
  // First list entries with zstd -dc | tar -tf - to block path traversal before extracting
  await new Promise<void>((resolve, reject) => {
    const zstdProc = spawn('zstd', ['-dc', inputPath]);
    const tarList = spawn('tar', ['-tf', '-']);
    let buf = '';
    let err = '';
    zstdProc.stdout.pipe(tarList.stdin);
    tarList.stdout.on('data', (c) => (buf += c.toString()));
    zstdProc.stderr.on('data', (c) => (err += c.toString()));
    tarList.stderr.on('data', (c) => (err += c.toString()));
    tarList.on('close', (code) => {
      if (code !== 0) return reject(new Error(err.trim() || 'Failed to inspect .tar.zst archive'));
      for (const entry of buf.split(/\r?\n/)) {
        const clean = entry.trim().replace(/\\/g, '/');
        if (!clean) continue;
        if (clean.startsWith('/') || clean.split('/').includes('..')) {
          return reject(new Error('Unsafe path detected inside .tar.zst archive.'));
        }
      }
      resolve();
    });
  });

  if (signal?.aborted) throw new Error('Job cancelled by user');
  await new Promise<void>((resolve, reject) => {
    const zstdProc = spawn('zstd', ['-dc', inputPath]);
    const tarExt = spawn('tar', ['-xf', '-', '-C', extractDir]);
    let err = '';
    const onAbort = () => {
      zstdProc.kill('SIGTERM');
      tarExt.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    zstdProc.stdout.pipe(tarExt.stdin);
    zstdProc.stderr.on('data', (c) => (err += c.toString()));
    tarExt.stderr.on('data', (c) => (err += c.toString()));
    tarExt.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(new Error('Job cancelled by user'));
      if (code === 0) resolve();
      else reject(new Error(err.trim() || 'Failed to extract .tar.zst archive'));
    });
  });
}

async function walkFiles(dir: string, rootDir = dir): Promise<ExtractedFileEntry[]> {
  const out: ExtractedFileEntry[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const ent of entries) {
    const fullPath = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...(await walkFiles(fullPath, rootDir)));
    } else if (ent.isFile()) {
      const stat = await fs.stat(fullPath);
      const relPath = path.relative(rootDir, fullPath);
      const ext = path.extname(ent.name).toLowerCase().replace(/^\./, '');
      out.push({
        fullPath,
        relPath,
        ext,
        size: stat.size,
        kind: classifyExt(ext),
      });
    }
  }
  return out;
}

export async function inspectArchiveFile(inputPath: string, originalName: string): Promise<ArchiveInspection> {
  if (originalName.toLowerCase().endsWith('.zst')) {
    const stat = await fs.stat(inputPath);
    return {
      fileCount: 0,
      totalUncompressedBytes: stat.size,
      compressedBytes: stat.size,
      encryptedCount: 0,
      isZip64: stat.size >= 0xffffffff,
      breakdownBytes: { image: 0, video: 0, audio: 0, document: 0, text: 0, binary: stat.size },
      breakdownCounts: { image: 0, video: 0, audio: 0, document: 0, text: 0, binary: 1 },
      estimatedLosslessBytes: stat.size,
      estimatedDeepBytes: stat.size,
    };
  }
  const { stdout } = await runCommand('python3', [HELPER_PATH, 'inspect', inputPath, originalName]);
  return JSON.parse(stdout.trim()) as ArchiveInspection;
}

export async function convertAndCompressArchive(opts: {
  inputPath: string;
  outputPath: string;
  originalName: string;
  originalSize: number;
  targetFormat: ArchiveFormat;
  targetKB: number;
  archiveOptions?: ArchiveCompressOptions;
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<ConversionResult> {
  const {
    inputPath,
    outputPath,
    originalName,
    originalSize,
    targetFormat,
    archiveOptions,
    signal,
    onProgress,
  } = opts;

  const safeTargetKB = Math.max(MIN_TARGET_KB, opts.targetKB);
  const targetBytes = safeTargetKB * 1024;
  const mode = archiveOptions?.mode ?? 'deep';
  const preserveResolution = Boolean(archiveOptions?.preserveResolution);

  const safeFormat: ArchiveFormat = (ARCHIVE_FORMATS as readonly string[]).includes(targetFormat)
    ? targetFormat
    : 'zip';

  const extractDir = `${outputPath}.extract`;
  await fs.mkdir(extractDir, { recursive: true });

  let filesTotal = 0;
  let filesOptimized = 0;
  let bytesSavedInner = 0;

  try {
    onProgress?.(4, 'Safely extracting archive to disk (streaming)');
    if (originalName.toLowerCase().endsWith('.zst')) {
      await extractTarZstSafely(inputPath, extractDir, signal);
      onProgress?.(22, 'Archive extracted');
    } else {
      await runCommand(
        'python3',
        [HELPER_PATH, 'extract', inputPath, originalName, extractDir, String(MAX_EXTRACTED_BYTES)],
        {
          signal,
          onStdoutLine: (line) => {
            if (line.startsWith('PROGRESS ')) {
              const parts = line.split(' ');
              const p = Number(parts[1] || 0);
              const countLabel = parts[2] || '';
              onProgress?.(Math.min(24, 4 + Math.round(p * 0.2)), `Extracting files (${countLabel})`);
            }
          },
        }
      );
    }

    const allFiles = await walkFiles(extractDir);
    filesTotal = allFiles.length;

    if (mode === 'deep' && allFiles.length > 0) {
      const compressible = allFiles.filter(
        (f) => f.kind !== 'text' && f.kind !== 'binary' && f.size >= 4096
      );
      const textBytes = allFiles
        .filter((f) => f.kind === 'text')
        .reduce((sum, f) => sum + f.size, 0);
      const binaryBytes = allFiles
        .filter((f) => f.kind === 'binary')
        .reduce((sum, f) => sum + f.size, 0);
      const smallMediaBytes = allFiles
        .filter((f) => f.kind !== 'text' && f.kind !== 'binary' && f.size < 4096)
        .reduce((sum, f) => sum + f.size, 0);

      const estNonMediaCompressed =
        textBytes * (safeFormat === 'tar.xz' ? 0.16 : safeFormat === 'tar.zst' ? 0.2 : 0.25) +
        binaryBytes * 0.96 +
        smallMediaBytes;

      const mediaBudgetBytes = Math.max(
        MIN_TARGET_KB * 1024 * 0.5,
        targetBytes - estNonMediaCompressed
      );
      const totalMediaBytes = compressible.reduce((sum, f) => sum + f.size, 0);

      if (compressible.length > 0 && totalMediaBytes > mediaBudgetBytes * 0.98) {
        let doneCount = 0;
        const fastItems = compressible.filter((f) => f.kind === 'image' || f.kind === 'document');
        const heavyItems = compressible.filter((f) => f.kind === 'video' || f.kind === 'audio');

        // Cache lazy engine imports once across all inner files
        const needImg = fastItems.some((f) => f.kind === 'image' && f.size <= 80 * 1024 * 1024);
        const needDoc = fastItems.some((f) => f.kind === 'document' && f.size <= 150 * 1024 * 1024);
        const needVid = heavyItems.some((f) => f.kind === 'video');
        const needAud = heavyItems.some((f) => f.kind === 'audio');

        const [imgMod, docMod, vidMod, audMod] = await Promise.all([
          needImg ? import('./imageEngine.js') : null,
          needDoc ? import('./documentEngine.js') : null,
          needVid ? import('./videoEngine.js') : null,
          needAud ? import('./audioEngine.js') : null,
        ]);

        const reportItemProgress = (item: ExtractedFileEntry) => {
          const pct = 25 + Math.round((doneCount / compressible.length) * 53);
          onProgress?.(
            pct,
            `Optimizing ${item.kind} (${Math.min(compressible.length, doneCount + 1)}/${compressible.length}): ${path.basename(item.relPath)}`
          );
        };

        const processItem = async (item: ExtractedFileEntry) => {
          if (signal?.aborted) throw new Error('Job cancelled by user');
          const shareRatio = item.size / Math.max(1, totalMediaBytes);
          const itemTargetBytes = Math.max(12 * 1024, Math.floor(mediaBudgetBytes * shareRatio));
          const itemTargetKB = Math.max(12, Math.round(itemTargetBytes / 1024));

          reportItemProgress(item);

          if (itemTargetBytes < item.size * 0.97) {
            try {
              if (item.kind === 'image' && imgMod && item.size <= 80 * 1024 * 1024) {
                const rawExt = item.ext === 'jpeg' ? 'jpg' : item.ext;
                const imgFmt =
                  (IMAGE_FORMATS as readonly string[]).includes(rawExt) && rawExt !== 'ico' && rawExt !== 'pdf'
                    ? (rawExt as ImageFormat)
                    : 'jpg';
                const inputBuf = await fs.readFile(item.fullPath);
                const res = await imgMod.convertAndCompressImage({
                  inputBuffer: inputBuf,
                  targetFormat: imgFmt,
                  targetKB: itemTargetKB,
                  preserveResolution,
                  internalMinKB: 12,
                });
                if (res.buffer && res.buffer.length < item.size) {
                  await fs.writeFile(item.fullPath, res.buffer);
                  bytesSavedInner += item.size - res.buffer.length;
                  filesOptimized++;
                }
              } else if (item.kind === 'document' && docMod && item.size <= 150 * 1024 * 1024) {
                const docFmt = item.ext as DocumentFormat;
                const inputBuf = await fs.readFile(item.fullPath);
                const res = await docMod.convertAndCompressDocument({
                  inputBuffer: inputBuf,
                  originalName: path.basename(item.fullPath),
                  targetFormat: docFmt,
                  targetKB: itemTargetKB,
                  internalMinKB: 16,
                });
                if (res.buffer && res.buffer.length < item.size) {
                  await fs.writeFile(item.fullPath, res.buffer);
                  bytesSavedInner += item.size - res.buffer.length;
                  filesOptimized++;
                }
              } else if (item.kind === 'video' && vidMod) {
                const vFmt =
                  (VIDEO_FORMATS as readonly string[]).includes(item.ext) &&
                  item.ext !== 'gif' &&
                  item.ext !== 'mp3' &&
                  item.ext !== 'wav'
                    ? (item.ext as VideoFormat)
                    : 'mp4';
                const tmpOut = `${item.fullPath}.fluxtmp.${vFmt}`;
                const res = await vidMod.convertAndCompressVideo({
                  inputPath: item.fullPath,
                  outputPath: tmpOut,
                  originalSize: item.size,
                  targetFormat: vFmt,
                  targetKB: itemTargetKB,
                  preserveResolution,
                  twoPassMode: 'off', // Fast single-pass inside multi-file ZIPs
                  internalMinKB: 32,
                  signal,
                });
                if (res.outputSize < item.size) {
                  await fs.rename(tmpOut, item.fullPath);
                  bytesSavedInner += item.size - res.outputSize;
                  filesOptimized++;
                } else {
                  await fs.unlink(tmpOut).catch(() => {});
                }
              } else if (item.kind === 'audio' && audMod) {
                const aFmt = (['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac'].includes(item.ext)
                  ? item.ext
                  : 'mp3') as AudioFormat;
                const tmpOut = `${item.fullPath}.fluxtmp.${aFmt}`;
                const res = await audMod.convertAndCompressAudio({
                  inputPath: item.fullPath,
                  outputPath: tmpOut,
                  originalSize: item.size,
                  targetFormat: aFmt,
                  targetKB: itemTargetKB,
                  internalMinKB: 16,
                  signal,
                });
                if (res.outputSize < item.size) {
                  await fs.rename(tmpOut, item.fullPath);
                  bytesSavedInner += item.size - res.outputSize;
                  filesOptimized++;
                } else {
                  await fs.unlink(tmpOut).catch(() => {});
                }
              }
            } catch {
              // Preserve original inner file if any single file cannot be re-encoded
            }
          }

          doneCount++;
        };

        // Run images/docs with bounded parallelism (2-4 workers) for 2x-4x speedup
        if (fastItems.length > 0) {
          const concurrency = Math.min(4, Math.max(2, os.cpus().length - 1));
          let cursor = 0;
          const workers = Array.from({ length: Math.min(concurrency, fastItems.length) }, async () => {
            while (cursor < fastItems.length) {
              if (signal?.aborted) throw new Error('Job cancelled by user');
              const idx = cursor++;
              await processItem(fastItems[idx]);
            }
          });
          await Promise.all(workers);
        }

        // Run video/audio sequentially since ffmpeg already saturates CPU threads
        for (const item of heavyItems) {
          await processItem(item);
        }
      }
    }

    onProgress?.(82, `Packing archive as .${safeFormat.toUpperCase()} (max compression)`);
    await fs.unlink(outputPath).catch(() => {});

    if (allFiles.length === 0 && safeFormat === 'zip') {
      await runCommand('python3', [HELPER_PATH, 'emptyzip', outputPath], { signal });
    } else if (safeFormat === 'zip') {
      await runCommand('zip', ['-r', '-9', '-q', outputPath, '.'], { cwd: extractDir, signal });
    } else if (safeFormat === 'tar.gz') {
      await runPipedPack(['-cf', '-', '.'], 'gzip', ['-9', '-c'], outputPath, extractDir, signal);
    } else if (safeFormat === 'tar.zst') {
      await runPipedPack(['-cf', '-', '.'], 'zstd', ['-T0', '-15', '-q', '-c'], outputPath, extractDir, signal);
    } else if (safeFormat === 'tar.xz') {
      await runPipedPack(['-cf', '-', '.'], 'xz', ['-T0', '-6', '-c'], outputPath, extractDir, signal);
    }

    const outStat = await fs.stat(outputPath);
    const outMB = outStat.size / (1024 * 1024);
    const origMB = originalSize / (1024 * 1024);
    const targetImpossible = outStat.size > targetBytes * 1.03;

    const note = targetImpossible
      ? `Achieved smallest ${mode === 'deep' ? 'deep-compressed' : 'lossless'} size: ${outMB >= 1 ? `${outMB.toFixed(2)} MB` : `${(outStat.size / 1024).toFixed(1)} KB`} (from ${origMB >= 1 ? `${origMB.toFixed(2)} MB` : `${(originalSize / 1024).toFixed(1)} KB`}). Target ${safeTargetKB >= 1024 ? `${(safeTargetKB / 1024).toFixed(2)} MB` : `${safeTargetKB} KB`} is below data entropy/quality floor — use Split Archive below to break into exact-size parts with zero data loss.`
      : `${mode === 'deep' ? `Deep-compressed ${filesOptimized}/${filesTotal} inner files` : `Losslessly repacked ${filesTotal} files`} → ${(outStat.size / 1024).toFixed(1)} KB (target ≤ ${safeTargetKB >= 1024 ? `${(safeTargetKB / 1024).toFixed(2)} MB` : `${safeTargetKB} KB`}).`;

    const qualityScore = mode === 'lossless' ? 100 : filesOptimized === 0 ? 99 : 88;
    onProgress?.(100, 'Complete');

    return {
      filePath: outputPath,
      mimeType: getMimeType(safeFormat),
      outputExt: safeFormat,
      originalSize,
      outputSize: outStat.size,
      qualityScore,
      note,
      meta: {
        archiveMode: mode,
        filesTotal,
        filesOptimized,
        innerBytesSaved: bytesSavedInner,
        targetImpossible,
        suggestSplit: targetImpossible,
      },
    };
  } finally {
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function splitFileIntoParts(params: {
  inputPath: string;
  originalName: string;
  originalSize: number;
  chunkSizeBytes: number;
  splitDir: string;
  onProgress?: (pct: number) => void;
}): Promise<{
  sha256: string;
  parts: Array<{ index: number; fileName: string; filePath: string; size: number }>;
}> {
  const { inputPath, originalName, originalSize, chunkSizeBytes, splitDir, onProgress } = params;
  const minChunkBytes = MIN_TARGET_KB * 1024;
  if (!Number.isFinite(chunkSizeBytes) || chunkSizeBytes < minChunkBytes) {
    throw new Error(`Minimum split chunk size is ${MIN_TARGET_KB} KB.`);
  }
  const expectedParts = Math.ceil(originalSize / chunkSizeBytes);
  if (expectedParts > MAX_SPLIT_PARTS) {
    throw new Error(
      `That chunk size would create ${expectedParts} parts (max ${MAX_SPLIT_PARTS}). Choose a larger part size.`
    );
  }

  await fs.mkdir(splitDir, { recursive: true });
  const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'archive.zip';
  const hash = crypto.createHash('sha256');
  const parts: Array<{ index: number; fileName: string; filePath: string; size: number }> = [];

  let partIndex = 1;
  let bytesInCurrentPart = 0;
  let totalRead = 0;
  let currentStream: ReturnType<typeof createWriteStream> | null = null;
  let currentFileName = '';
  let currentFilePath = '';

  const openNextPart = () => {
    const suffix = String(partIndex).padStart(3, '0');
    currentFileName = `${safeName}.part${suffix}`;
    currentFilePath = path.join(splitDir, currentFileName);
    currentStream = createWriteStream(currentFilePath);
    bytesInCurrentPart = 0;
  };

  const closeCurrentPart = async () => {
    if (!currentStream) return;
    const streamToClose = currentStream;
    currentStream = null;
    await new Promise<void>((resolve, reject) => {
      streamToClose.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    parts.push({
      index: partIndex,
      fileName: currentFileName,
      filePath: currentFilePath,
      size: bytesInCurrentPart,
    });
    partIndex++;
  };

  const reader = createReadStream(inputPath, { highWaterMark: 1024 * 1024 });
  for await (const rawChunk of reader) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    hash.update(chunk);
    let offset = 0;

    while (offset < chunk.length) {
      if (!currentStream) openNextPart();
      const remainingInPart = chunkSizeBytes - bytesInCurrentPart;
      const sliceEnd = Math.min(chunk.length, offset + remainingInPart);
      const slice = chunk.subarray(offset, sliceEnd);

      const writable = currentStream!;
      if (!writable.write(slice)) {
        await new Promise<void>((res) => writable.once('drain', res));
      }

      bytesInCurrentPart += slice.length;
      totalRead += slice.length;
      offset = sliceEnd;

      if (bytesInCurrentPart >= chunkSizeBytes) {
        await closeCurrentPart();
      }
    }

    onProgress?.(Math.min(99, Math.round((totalRead / Math.max(1, originalSize)) * 100)));
  }

  await closeCurrentPart();

  const sha256 = hash.digest('hex');
  const readme = [
    `FluxCompress Split Archive Manifest`,
    `Original File : ${originalName}`,
    `Original Size : ${originalSize} bytes`,
    `Total Parts   : ${parts.length}`,
    `SHA-256       : ${sha256}`,
    ``,
    `How to reassemble (Zero data loss):`,
    `1. Upload all .partXXX files in FluxCompress -> Archives -> Merge Split Parts.`,
    `2. macOS / Linux: cat "${safeName}.part"* > "${safeName}"`,
    `3. Windows (CMD): copy /b "${safeName}.part"* "${safeName}"`,
  ].join('\n');
  await fs.writeFile(path.join(splitDir, 'README_MERGE.txt'), readme, 'utf8');

  return { sha256, parts };
}

export async function mergeSplitParts(params: {
  parts: Array<{ path: string; originalName: string }>;
  outputPath: string;
}): Promise<{ outputSize: number; sha256: string; restoredName: string }> {
  const sorted = [...params.parts].sort((a, b) => {
    const na = Number(a.originalName.match(/\.part(\d+)$/i)?.[1] ?? a.originalName.match(/\.(\d+)$/)?.[1] ?? 0);
    const nb = Number(b.originalName.match(/\.part(\d+)$/i)?.[1] ?? b.originalName.match(/\.(\d+)$/)?.[1] ?? 0);
    if (na !== nb) return na - nb;
    return a.originalName.localeCompare(b.originalName);
  });

  const first = sorted[0]?.originalName || 'restored.zip';
  const restoredName = first.replace(/\.part\d+$|\.\d{3,}$/i, '') || 'restored.zip';
  const hash = crypto.createHash('sha256');
  const writer = createWriteStream(params.outputPath);
  let totalBytes = 0;

  for (const part of sorted) {
    const reader = createReadStream(part.path, { highWaterMark: 1024 * 1024 });
    for await (const rawChunk of reader) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      hash.update(chunk);
      totalBytes += chunk.length;
      if (!writer.write(chunk)) {
        await new Promise<void>((res) => writer.once('drain', res));
      }
    }
  }

  await new Promise<void>((resolve, reject) => {
    writer.end((err?: Error | null) => (err ? reject(err) : resolve()));
  });

  return { outputSize: totalBytes, sha256: hash.digest('hex'), restoredName };
}

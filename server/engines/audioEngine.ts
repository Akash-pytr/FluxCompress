import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { AudioFormat, ConversionResult, MIN_TARGET_KB, getMimeType } from '../types.js';

interface AudioCompressOptions {
  inputPath: string;
  outputPath: string;
  originalSize: number;
  targetFormat: AudioFormat;
  targetKB: number;
  internalMinKB?: number;
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}

async function probeDuration(inputPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      inputPath,
    ]);
    let out = '';
    proc.stdout.on('data', (c) => (out += c.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) return resolve(5);
      try {
        const d = Number(JSON.parse(out)?.format?.duration || 5);
        resolve(Number.isFinite(d) && d > 0 ? d : 5);
      } catch {
        resolve(5);
      }
    });
  });
}

function runFfmpegAudio(
  args: string[],
  durationSec: number,
  onProgress?: (pct: number, stage: string) => void,
  stage = 'Encoding audio',
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Job cancelled by user'));
    const proc = spawn('ffmpeg', ['-y', '-threads', '0', ...args, '-progress', 'pipe:1', '-nostats']);
    let stderr = '';
    const onAbort = () => proc.kill('SIGTERM');
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.startsWith('out_time_us=') || line.startsWith('out_time_ms=')) {
          const raw = Number(line.split('=')[1]);
          if (Number.isFinite(raw) && durationSec > 0) {
            const pct = Math.min(96, Math.max(10, Math.round((raw / 1_000_000 / durationSec) * 86) + 10));
            onProgress?.(pct, stage);
          }
        }
      }
    });
    proc.stderr.on('data', (c) => {
      stderr += c.toString();
      if (stderr.length > 3000) stderr = stderr.slice(-3000);
    });
    proc.on('error', (e) => {
      signal?.removeEventListener('abort', onAbort);
      reject(e);
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) reject(new Error('Job cancelled by user'));
      else if (code === 0) resolve();
      else reject(new Error(`Audio encoding failed (${code}): ${stderr.slice(-400)}`));
    });
  });
}

export async function convertAndCompressAudio(opts: AudioCompressOptions): Promise<ConversionResult> {
  const { inputPath, outputPath, originalSize, targetFormat, internalMinKB, signal, onProgress } = opts;
  const floorKB = internalMinKB && internalMinKB > 0 ? Math.min(MIN_TARGET_KB, internalMinKB) : MIN_TARGET_KB;
  const safeTargetKB = Math.max(floorKB, opts.targetKB);
  const targetBytes = safeTargetKB * 1024;

  onProgress?.(8, 'Inspecting audio stream');
  const duration = Math.max(0.5, await probeDuration(inputPath));
  const rawKbps = Math.floor((targetBytes * 8 * 0.94) / duration / 1000);
  const bitrateK = Math.max(32, Math.min(320, rawKbps));

  const args: string[] = ['-i', inputPath, '-vn'];

  switch (targetFormat) {
    case 'mp3':
      args.push('-c:a', 'libmp3lame', '-b:a', `${bitrateK}k`);
      break;
    case 'aac':
      args.push('-c:a', 'aac', '-b:a', `${bitrateK}k`);
      break;
    case 'm4a':
      args.push('-c:a', 'aac', '-b:a', `${bitrateK}k`, '-movflags', '+faststart');
      break;
    case 'ogg':
      args.push('-c:a', 'libopus', '-b:a', `${Math.max(24, Math.min(256, bitrateK))}k`);
      break;
    case 'flac':
      args.push('-c:a', 'flac', '-compression_level', '8');
      break;
    case 'wav':
      args.push('-c:a', 'pcm_s16le');
      break;
  }

  args.push(outputPath);

  await runFfmpegAudio(
    args,
    duration,
    onProgress,
    `Converting audio to ${targetFormat.toUpperCase()} (${targetFormat === 'wav' || targetFormat === 'flac' ? 'Lossless' : `${bitrateK} kbps`})`,
    signal
  );

  const stat = await fs.stat(outputPath);
  const qualityScore =
    targetFormat === 'wav' || targetFormat === 'flac'
      ? 100
      : Math.max(68, Math.min(99, Math.round(68 + (bitrateK / 320) * 31)));

  onProgress?.(100, 'Complete');
  return {
    filePath: outputPath,
    mimeType: getMimeType(targetFormat),
    outputExt: targetFormat,
    originalSize,
    outputSize: stat.size,
    qualityScore,
    note:
      targetFormat === 'wav' || targetFormat === 'flac'
        ? `Lossless ${targetFormat.toUpperCase()} audio ready (${(stat.size / 1024).toFixed(1)} KB).`
        : `Compressed audio to ${(stat.size / 1024).toFixed(1)} KB at ${bitrateK} kbps.`,
    meta: {
      durationSec: Number(duration.toFixed(2)),
      bitrateKbps: bitrateK,
    },
  };
}

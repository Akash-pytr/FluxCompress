import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AudioFormat, ConversionResult, MIN_TARGET_KB, VideoEditOptions, VideoFormat, getMimeType } from '../types.js';
import { convertAndCompressAudio } from './audioEngine.js';

interface VideoProbe {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

interface VideoCompressOptions {
  inputPath: string;
  outputPath: string;
  originalSize: number;
  targetFormat: VideoFormat;
  targetKB: number;
  preserveResolution: boolean;
  twoPassMode?: 'auto' | 'always' | 'off';
  editOptions?: VideoEditOptions;
  internalMinKB?: number;
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}

async function probeVideo(inputPath: string): Promise<VideoProbe> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      inputPath,
    ]);

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => (stdout += chunk.toString()));
    proc.stderr.on('data', (chunk) => (stderr += chunk.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe failed (${code}): ${stderr}`));
        return;
      }
      try {
        const data = JSON.parse(stdout);
        const streams: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }> =
          data.streams ?? [];
        const videoStream = streams.find((s) => s.codec_type === 'video');
        const audioStream = streams.find((s) => s.codec_type === 'audio');
        const duration = Number(data.format?.duration || videoStream?.duration || 5);
        resolve({
          duration: Number.isFinite(duration) && duration > 0 ? duration : 5,
          width: videoStream?.width ?? 1280,
          height: videoStream?.height ?? 720,
          hasAudio: Boolean(audioStream),
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function runFfmpeg(
  args: string[],
  durationSec: number,
  onProgress?: (pct: number, stage: string) => void,
  stageLabel = 'Encoding video',
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Job cancelled by user'));
      return;
    }

    const proc = spawn('ffmpeg', ['-y', '-threads', '0', ...args, '-progress', 'pipe:1', '-nostats']);
    let stderr = '';

    const onAbort = () => {
      proc.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith('out_time_us=') || line.startsWith('out_time_ms=')) {
          const raw = Number(line.split('=')[1]);
          if (Number.isFinite(raw) && durationSec > 0) {
            const seconds = raw / 1_000_000;
            const pct = Math.min(96, Math.max(8, Math.round((seconds / durationSec) * 90) + 6));
            onProgress?.(pct, stageLabel);
          }
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });

    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        reject(new Error('Job cancelled by user'));
      } else if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`));
      }
    });
  });
}

export async function convertAndCompressVideo(opts: VideoCompressOptions): Promise<ConversionResult> {
  const {
    inputPath,
    outputPath,
    originalSize,
    targetFormat,
    preserveResolution,
    twoPassMode = 'auto',
    editOptions,
    internalMinKB,
    signal,
    onProgress,
  } = opts;
  const floorKB = internalMinKB && internalMinKB > 0 ? Math.min(MIN_TARGET_KB, internalMinKB) : MIN_TARGET_KB;
  const safeTargetKB = Math.max(floorKB, opts.targetKB);
  const targetBytes = safeTargetKB * 1024;

  // Direct audio extraction (e.g. MP4 -> MP3 / WAV)
  if (targetFormat === 'mp3' || targetFormat === 'wav') {
    return convertAndCompressAudio({
      inputPath,
      outputPath,
      originalSize,
      targetFormat: targetFormat as AudioFormat,
      targetKB: safeTargetKB,
      internalMinKB,
      signal,
      onProgress,
    });
  }

  onProgress?.(5, 'Inspecting video streams');
  const probe = await probeVideo(inputPath);
  const trimStart = Math.max(0, editOptions?.trimStartSec ?? 0);
  const trimEnd =
    editOptions?.trimEndSec && editOptions.trimEndSec > trimStart
      ? Math.min(probe.duration, editOptions.trimEndSec)
      : probe.duration;
  const duration = Math.max(0.5, trimEnd - trimStart);
  const trimArgs: string[] =
    trimStart > 0 || trimEnd < probe.duration - 0.05
      ? ['-ss', trimStart.toFixed(2), '-t', duration.toFixed(2)]
      : [];
  const muteAudio = Boolean(editOptions?.removeAudio);
  const effectiveHasAudio = probe.hasAudio && !muteAudio;

  if (targetFormat === 'gif') {
    onProgress?.(15, 'Generating diff-optimized color palette');
    const attempts = [
      { maxW: preserveResolution ? Math.min(probe.width, 720) : Math.min(probe.width, 480), fps: targetBytes < 500 * 1024 ? 10 : 14, colors: 256 },
      { maxW: Math.min(probe.width, 360), fps: 8, colors: 128 },
      { maxW: Math.min(probe.width, 280), fps: 6, colors: 64 },
    ];

    let chosenW = attempts[0].maxW;
    let statSize = 0;

    for (let i = 0; i < attempts.length; i++) {
      const cfg = attempts[i];
      chosenW = cfg.maxW;
      const basePct = 15 + i * 25;
      const filter = `fps=${cfg.fps},scale=${cfg.maxW}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=${cfg.colors}:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3`;
      await runFfmpeg(
        [...trimArgs, '-i', inputPath, '-vf', filter, '-loop', '0', outputPath],
        duration,
        (pct, st) => onProgress?.(Math.min(96, basePct + Math.round(pct * 0.25)), st),
        i === 0 ? 'Rendering animated GIF' : `Optimizing GIF size (${cfg.maxW}px, ${cfg.fps}fps)`,
        signal
      );
      const stat = await fs.stat(outputPath);
      statSize = stat.size;
      if (statSize <= targetBytes || preserveResolution) break;
    }

    onProgress?.(100, 'Complete');
    return {
      filePath: outputPath,
      mimeType: getMimeType('gif'),
      outputExt: 'gif',
      originalSize,
      outputSize: statSize,
      qualityScore: 91,
      note: `Converted video (${duration.toFixed(1)}s) to animated GIF (${(statSize / 1024).toFixed(1)} KB).`,
      meta: {
        durationSec: Number(duration.toFixed(2)),
        width: chosenW,
        height: Math.round((probe.height * chosenW) / Math.max(1, probe.width)),
      },
    };
  }

  // Tighter overhead safety margin for short clips so output stays <= targetKB
  const safetyMargin = duration <= 15 ? 0.89 : 0.92;
  const targetTotalBits = targetBytes * 8 * safetyMargin;
  const targetTotalBps = Math.floor(targetTotalBits / duration);
  const originalBps = Math.floor((originalSize * 8) / duration);
  const useQualityPriority = originalSize <= targetBytes;

  let audioBitrate = 0;
  let audioMono = false;
  if (effectiveHasAudio) {
    if (useQualityPriority) {
      audioBitrate = 160_000;
    } else if (targetTotalBps < 160_000) {
      audioBitrate = Math.max(24_000, Math.floor(targetTotalBps * 0.2));
      audioMono = true;
    } else {
      audioBitrate = Math.min(128_000, Math.max(40_000, Math.floor(targetTotalBps * 0.14)));
    }
  }

  const videoBitrate = Math.max(32_000, targetTotalBps - audioBitrate);
  const videoBitrateK = Math.max(32, Math.round(videoBitrate / 1000));
  const audioBitrateK = Math.round(audioBitrate / 1000);

  let scaleFilter = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const preset = editOptions?.socialPreset ?? 'original';
  if (preset === 'reel') {
    scaleFilter = 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black';
  } else if (preset === '1080p' && probe.width > 1920) {
    scaleFilter = 'scale=1920:trunc(ow/a/2)*2';
  } else if ((preset === '720p' || preset === 'whatsapp') && probe.width > 1280) {
    scaleFilter = 'scale=1280:trunc(ow/a/2)*2';
  } else if (preset === '480p' && probe.width > 854) {
    scaleFilter = 'scale=854:trunc(ow/a/2)*2';
  } else if (!preserveResolution && !useQualityPriority) {
    if (videoBitrateK < 180 && probe.width > 480) {
      scaleFilter = 'scale=480:trunc(ow/a/2)*2';
    } else if (videoBitrateK < 450 && probe.width > 854) {
      scaleFilter = 'scale=854:trunc(ow/a/2)*2';
    } else if (videoBitrateK < 950 && probe.width > 1280) {
      scaleFilter = 'scale=1280:trunc(ow/a/2)*2';
    }
  }

  // Activate 2-pass automatically when compressing down (unless explicitly turned 'off') for pinpoint size accuracy
  const useTwoPass =
    !useQualityPriority &&
    (twoPassMode === 'always' || twoPassMode === 'auto');

  const buildArgs = (
    vRateK: number,
    outFile: string,
    passOpts?: { pass: 1 | 2; logPrefix: string }
  ) => {
    const args: string[] = [...trimArgs, '-i', inputPath, '-vf', scaleFilter];

    if (targetFormat === 'webm') {
      args.push('-c:v', 'libvpx-vp9', '-row-mt', '1', '-tile-columns', '2', '-deadline', 'good', '-cpu-used', '4');
      if (useQualityPriority) {
        args.push('-crf', '24', '-b:v', '0');
      } else {
        args.push('-b:v', `${vRateK}k`, '-maxrate', `${Math.round(vRateK * 1.1)}k`, '-bufsize', `${Math.round(vRateK * 1.8)}k`);
      }
      if (passOpts) {
        args.push('-pass', String(passOpts.pass), '-passlogfile', passOpts.logPrefix);
      }
      if (passOpts?.pass === 1 || !effectiveHasAudio) {
        args.push('-an');
      } else {
        args.push('-c:a', 'libopus', '-b:a', `${audioBitrateK}k`, ...(audioMono ? ['-ac', '1'] : []));
      }
    } else if (targetFormat === 'avi') {
      args.push('-c:v', 'libx264', '-preset', 'fast', '-bf', '2', '-g', '48', '-pix_fmt', 'yuv420p');
      if (useQualityPriority) {
        args.push('-crf', '18');
      } else {
        args.push('-b:v', `${vRateK}k`, '-maxrate', `${Math.round(vRateK * 1.1)}k`, '-bufsize', `${Math.round(vRateK * 1.8)}k`);
      }
      if (passOpts) {
        args.push('-pass', String(passOpts.pass), '-passlogfile', passOpts.logPrefix);
      }
      if (passOpts?.pass === 1 || !effectiveHasAudio) {
        args.push('-an');
      } else {
        args.push('-c:a', 'libmp3lame', '-b:a', `${audioBitrateK}k`, ...(audioMono ? ['-ac', '1'] : []));
      }
    } else {
      args.push('-c:v', 'libx264', '-preset', 'fast', '-bf', '2', '-g', '48', '-pix_fmt', 'yuv420p');
      if (useQualityPriority) {
        args.push('-crf', '18');
      } else {
        args.push('-b:v', `${vRateK}k`, '-maxrate', `${Math.round(vRateK * 1.08)}k`, '-bufsize', `${Math.round(vRateK * 1.6)}k`);
      }
      if (passOpts) {
        args.push('-pass', String(passOpts.pass), '-passlogfile', passOpts.logPrefix);
      }
      if (passOpts?.pass === 1 || !effectiveHasAudio) {
        args.push('-an');
      } else {
        args.push('-c:a', 'aac', '-b:a', `${audioBitrateK}k`, ...(audioMono ? ['-ac', '1'] : []));
      }
      if (passOpts?.pass !== 1 && (targetFormat === 'mp4' || targetFormat === 'mov')) {
        args.push('-movflags', '+faststart');
      }
    }

    if (passOpts?.pass === 1) {
      args.push('-f', targetFormat === 'webm' ? 'webm' : 'null', '/dev/null');
    } else {
      args.push(outFile);
    }
    return args;
  };

  if (useTwoPass) {
    const logPrefix = outputPath + '.passlog';
    try {
      await runFfmpeg(
        buildArgs(videoBitrateK, outputPath, { pass: 1, logPrefix }),
        duration,
        (pct, st) => onProgress?.(Math.min(48, Math.round(pct * 0.45) + 5), st),
        `2-Pass Analysis (Pass 1/2 • ${videoBitrateK} kbps)`,
        signal
      );
      await runFfmpeg(
        buildArgs(videoBitrateK, outputPath, { pass: 2, logPrefix }),
        duration,
        (pct, st) => onProgress?.(48 + Math.round(pct * 0.5), st),
        `2-Pass Studio Encode (Pass 2/2 • ${targetFormat.toUpperCase()})`,
        signal
      );
    } finally {
      const dir = path.dirname(logPrefix);
      const base = path.basename(logPrefix);
      const files = await fs.readdir(dir).catch(() => [] as string[]);
      await Promise.all(
        files
          .filter((f) => f.startsWith(base))
          .map((f) => fs.unlink(path.join(dir, f)).catch(() => {}))
      );
    }
  } else {
    await runFfmpeg(
      buildArgs(videoBitrateK, outputPath),
      duration,
      onProgress,
      `Transcoding to ${targetFormat.toUpperCase()} (${useQualityPriority ? 'CRF High-Quality' : `${videoBitrateK} kbps`})`,
      signal
    );
  }

  // Strict target check: retry once if output exceeded targetBytes by > 1.5%
  let stat = await fs.stat(outputPath);
  if (!useQualityPriority && stat.size > targetBytes * 1.015 && targetFormat !== 'webm') {
    const ratio = targetBytes / stat.size;
    const adjustedK = Math.max(70, Math.round(videoBitrateK * ratio * 0.92));
    const retryPath = outputPath + '.retry' + path.extname(outputPath);
    onProgress?.(82, `Fine-tuning bitrate to ${adjustedK} kbps`);
    await runFfmpeg(
      buildArgs(adjustedK, retryPath),
      duration,
      (pct, st) => onProgress?.(Math.min(98, 82 + Math.round(pct * 0.16)), st),
      'Fine-tuning video size',
      signal
    );
    const retryStat = await fs.stat(retryPath);
    if (retryStat.size < stat.size) {
      await fs.rename(retryPath, outputPath);
      stat = retryStat;
    } else {
      await fs.unlink(retryPath).catch(() => {});
    }
  }

  const qualityScore = useQualityPriority
    ? 97
    : Math.max(64, Math.min(96, Math.round(70 + Math.min(1, targetTotalBps / Math.max(1, originalBps)) * 26)));

  onProgress?.(100, 'Complete');
  return {
    filePath: outputPath,
    mimeType: getMimeType(targetFormat),
    outputExt: targetFormat,
    originalSize,
    outputSize: stat.size,
    qualityScore,
    note: useQualityPriority
      ? `Converted to ${targetFormat.toUpperCase()} with visually lossless CRF encoding.`
      : `${useTwoPass ? '2-Pass encoded' : 'Compressed'} ${duration.toFixed(1)}s video to ${(stat.size / 1024).toFixed(1)} KB (target ≤ ${safeTargetKB} KB).`,
    meta: {
      durationSec: Number(duration.toFixed(2)),
      width: probe.width,
      height: probe.height,
      targetBitrateKbps: videoBitrateK,
      twoPass: useTwoPass,
    },
  };
}

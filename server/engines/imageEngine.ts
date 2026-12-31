import sharp from 'sharp';
import toIco from 'to-ico';
import PDFDocument from 'pdfkit';
import { ConversionResult, ImageFormat, ImageTransformOptions, MIN_TARGET_KB, getMimeType } from '../types.js';

sharp.concurrency(0);
sharp.cache({ memory: 96, files: 0, items: 40 });

interface ImageCompressOptions {
  inputBuffer: Buffer;
  targetFormat: ImageFormat;
  targetKB: number;
  preserveResolution: boolean;
  transforms?: ImageTransformOptions;
  internalMinKB?: number;
  onProgress?: (pct: number, stage: string) => void;
}

interface RawFrame {
  data: Buffer;
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
}

function encodeBmp24(rgba: Buffer, width: number, height: number): Buffer {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelDataSize = rowStride * height;
  const fileSize = 54 + pixelDataSize;
  const out = Buffer.allocUnsafe(fileSize);
  out.fill(0, 0, 54);

  out.write('BM', 0);
  out.writeUInt32LE(fileSize, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(pixelDataSize, 34);
  out.writeInt32LE(2835, 38);
  out.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 4;
    const dstRow = 54 + y * rowStride;
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      out[di] = rgba[si + 2];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si];
    }
  }
  return out;
}

async function wrapImageInPdf(imgBuffer: Buffer, width: number, height: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const w = Math.max(200, Math.min(2000, width || 800));
    const h = Math.max(200, Math.min(2000, height || 600));
    const doc = new PDFDocument({ size: [w, h], margin: 0, compress: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.image(imgBuffer, 0, 0, { width: w, height: h });
    doc.end();
  });
}

async function encodeFromSource(
  rawSource: RawFrame | null,
  inputBuffer: Buffer,
  format: ImageFormat,
  quality: number,
  fastProbe: boolean,
  scaleFactor = 1
): Promise<{ buffer: Buffer; width: number; height: number }> {
  let pipe: sharp.Sharp;
  let srcW = 0;
  let srcH = 0;

  if (rawSource) {
    srcW = rawSource.width;
    srcH = rawSource.height;
    pipe = sharp(rawSource.data, {
      raw: {
        width: rawSource.width,
        height: rawSource.height,
        channels: rawSource.channels,
      },
    });
    if (scaleFactor < 0.999) {
      const w = Math.max(48, Math.round(rawSource.width * scaleFactor));
      const h = Math.max(48, Math.round(rawSource.height * scaleFactor));
      pipe = pipe.resize(w, h, { kernel: 'lanczos3', withoutEnlargement: true });
    }
  } else {
    pipe = sharp(inputBuffer, { animated: format === 'gif' || format === 'webp' }).rotate();
    const m = await sharp(inputBuffer).metadata();
    srcW = m.width ?? 0;
    srcH = m.height ?? 0;
    if (scaleFactor < 0.999 && srcW && srcH) {
      pipe = pipe.resize(
        Math.max(48, Math.round(srcW * scaleFactor)),
        Math.max(48, Math.round(srcH * scaleFactor)),
        { kernel: 'lanczos3', withoutEnlargement: true }
      );
    }
  }

  const outW = scaleFactor < 0.999 && srcW ? Math.max(48, Math.round(srcW * scaleFactor)) : srcW;
  const outH = scaleFactor < 0.999 && srcH ? Math.max(48, Math.round(srcH * scaleFactor)) : srcH;

  let buffer: Buffer;

  switch (format) {
    case 'jpg': {
      // Keep mozjpeg consistent across probe and final so file size matches target accurately
      buffer = await pipe
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .jpeg({
          quality,
          mozjpeg: true,
          progressive: true,
          chromaSubsampling: quality >= 85 ? '4:4:4' : '4:2:0',
        })
        .toBuffer();
      break;
    }
    case 'webp': {
      buffer = await pipe
        .webp({
          quality,
          effort: fastProbe ? 2 : 5,
          smartSubsample: true,
          nearLossless: quality >= 97,
        })
        .toBuffer();
      break;
    }
    case 'avif': {
      buffer = await pipe
        .avif({
          quality: Math.max(30, Math.min(95, quality)),
          effort: fastProbe ? 1 : 4,
          chromaSubsampling: quality >= 82 ? '4:4:4' : '4:2:0',
        })
        .toBuffer();
      break;
    }
    case 'png': {
      if (quality >= 96) {
        buffer = await pipe
          .png({
            compressionLevel: fastProbe ? 6 : 9,
            adaptiveFiltering: true,
            palette: false,
            effort: fastProbe ? 3 : 7,
          })
          .toBuffer();
      } else {
        buffer = await pipe
          .png({
            compressionLevel: fastProbe ? 6 : 9,
            adaptiveFiltering: true,
            palette: true,
            quality,
            colours: 256,
            dither: 1.0,
            effort: fastProbe ? 2 : 6,
          })
          .toBuffer();
      }
      break;
    }
    case 'gif': {
      const colours = Math.max(64, Math.min(256, Math.round((quality / 100) * 256)));
      buffer = await pipe
        .gif({
          colours,
          effort: fastProbe ? 2 : 6,
        })
        .toBuffer();
      break;
    }
    case 'tiff': {
      buffer = await pipe
        .tiff({
          compression: quality >= 94 ? 'lzw' : 'jpeg',
          quality,
        })
        .toBuffer();
      break;
    }
    case 'bmp': {
      const { data, info } = await pipe.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      buffer = encodeBmp24(data, info.width, info.height);
      return { buffer, width: info.width, height: info.height };
    }
    case 'ico': {
      const sizes = quality >= 80 ? [16, 32, 48, 64, 128, 256] : [16, 32, 48, 64];
      const baseImg = rawSource
        ? sharp(rawSource.data, {
            raw: { width: rawSource.width, height: rawSource.height, channels: rawSource.channels },
          })
        : sharp(inputBuffer).rotate();
      const base256 = await baseImg
        .resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .raw()
        .toBuffer({ resolveWithObject: true });

      const pngBuffers = await Promise.all(
        sizes.map((s) =>
          sharp(base256.data, {
            raw: { width: base256.info.width, height: base256.info.height, channels: base256.info.channels },
          })
            .resize(s, s, { kernel: 'lanczos3' })
            .png({ compressionLevel: 9 })
            .toBuffer()
        )
      );
      buffer = await toIco(pngBuffers);
      return { buffer, width: sizes[sizes.length - 1], height: sizes[sizes.length - 1] };
    }
    case 'pdf': {
      const jpgPayload = await pipe
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .jpeg({ quality, mozjpeg: true, progressive: true })
        .toBuffer();
      const pdfBuf = await wrapImageInPdf(jpgPayload, outW || 1000, outH || 750);
      return { buffer: pdfBuf, width: outW, height: outH };
    }
  }

  return { buffer, width: outW, height: outH };
}

async function measurePsnrDb(rawSource: RawFrame, outputBuffer: Buffer, format: ImageFormat): Promise<number | null> {
  if (format === 'pdf' || format === 'ico') return null;
  try {
    const outRaw = await sharp(outputBuffer)
      .resize(rawSource.width, rawSource.height)
      .ensureAlpha()
      .raw()
      .toBuffer();
    const srcRaw =
      rawSource.channels === 4
        ? rawSource.data
        : await sharp(rawSource.data, {
            raw: { width: rawSource.width, height: rawSource.height, channels: rawSource.channels },
          })
            .ensureAlpha()
            .raw()
            .toBuffer();

    const step = 16;
    let mse = 0;
    let count = 0;
    for (let i = 0; i < srcRaw.length; i += step) {
      for (let c = 0; c < 3; c++) {
        const d = srcRaw[i + c] - outRaw[i + c];
        mse += d * d;
        count++;
      }
    }
    if (count === 0) return null;
    mse /= count;
    if (mse === 0) return 99.9;
    return Number((10 * Math.log10((255 * 255) / mse)).toFixed(1));
  } catch {
    return null;
  }
}

/**
 * Applies smart border-seeded background cutout to remove uniform studio/backdrop colors.
 */
function applySmartBgCutout(rgba: Buffer, w: number, h: number): Buffer {
  const out = Buffer.from(rgba);
  // Sample 4 corner pixels to estimate backdrop color
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, (h * w - 1) * 4];
  let rSum = 0, gSum = 0, bSum = 0;
  for (const idx of corners) {
    rSum += out[idx];
    gSum += out[idx + 1];
    bSum += out[idx + 2];
  }
  const bgR = rSum / 4;
  const bgG = gSum / 4;
  const bgB = bSum / 4;

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const pushIfBg = (x: number, y: number) => {
    const pos = y * w + x;
    if (visited[pos]) return;
    visited[pos] = 1;
    const i = pos * 4;
    const dr = out[i] - bgR;
    const dg = out[i + 1] - bgG;
    const db = out[i + 2] - bgB;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist <= 48) {
      out[i + 3] = 0;
      queue[tail++] = pos;
    } else if (dist <= 72) {
      const feather = (dist - 48) / 24;
      out[i + 3] = Math.min(out[i + 3], Math.round(255 * feather));
    }
  };

  for (let x = 0; x < w; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushIfBg(0, y);
    pushIfBg(w - 1, y);
  }

  while (head < tail) {
    const pos = queue[head++];
    const x = pos % w;
    const y = (pos - x) / w;
    if (x > 0) pushIfBg(x - 1, y);
    if (x + 1 < w) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y + 1 < h) pushIfBg(x, y + 1);
  }

  return out;
}

export async function convertAndCompressImage(opts: ImageCompressOptions): Promise<ConversionResult> {
  const { inputBuffer, targetFormat, preserveResolution, transforms, internalMinKB, onProgress } = opts;
  const floorKB = internalMinKB && internalMinKB > 0 ? Math.min(MIN_TARGET_KB, internalMinKB) : MIN_TARGET_KB;
  const safeTargetKB = Math.max(floorKB, opts.targetKB);
  const targetBytes = safeTargetKB * 1024;

  onProgress?.(8, 'Decoding source image once');
  const meta = await sharp(inputBuffer).metadata();
  const isAnimated =
    (meta.pages ?? 1) > 1 &&
    (targetFormat === 'gif' || targetFormat === 'webp') &&
    !transforms?.cropAspect &&
    !transforms?.customCrop &&
    !transforms?.removeBg &&
    (!transforms?.bgMode || transforms.bgMode === 'off');

  let rawSource: RawFrame | null = null;
  let origWidth = meta.width ?? 0;
  let origHeight = meta.height ?? 0;

  if (!isAnimated) {
    let prepPipe = sharp(inputBuffer).rotate();
    if (transforms?.rotateDeg) prepPipe = prepPipe.rotate(transforms.rotateDeg);
    if (transforms?.flipH) prepPipe = prepPipe.flop();
    if (transforms?.flipV) prepPipe = prepPipe.flip();

    // Materialize rotation/flip into raw pixels first so crop & cutout operate on true oriented dimensions
    const oriented = await prepPipe.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let curData = oriented.data;
    let curW = oriented.info.width;
    let curH = oriented.info.height;
    let curChannels = oriented.info.channels;

    // Interactive drag-to-crop percentage box takes priority over aspect ratio preset
    if (transforms?.customCrop && curW > 16 && curH > 16) {
      const { xPct, yPct, wPct, hPct } = transforms.customCrop;
      const left = Math.max(0, Math.min(curW - 16, Math.round(curW * xPct)));
      const top = Math.max(0, Math.min(curH - 16, Math.round(curH * yPct)));
      const width = Math.max(16, Math.min(curW - left, Math.round(curW * wPct)));
      const height = Math.max(16, Math.min(curH - top, Math.round(curH * hPct)));
      if (width < curW || height < curH) {
        const cropped = await sharp(curData, {
          raw: { width: curW, height: curH, channels: curChannels },
        })
          .extract({ left, top, width, height })
          .raw()
          .toBuffer({ resolveWithObject: true });
        curData = cropped.data;
        curW = cropped.info.width;
        curH = cropped.info.height;
        curChannels = cropped.info.channels;
      }
    } else if (transforms?.cropAspect && transforms.cropAspect !== 'original' && curW > 0 && curH > 0) {
      const ratioMap: Record<string, number> = {
        '1:1': 1,
        '16:9': 16 / 9,
        '4:3': 4 / 3,
        '3.5:4.5': 3.5 / 4.5,
      };
      const targetRatio = ratioMap[transforms.cropAspect];
      if (targetRatio) {
        const currentRatio = curW / curH;
        let extractW = curW;
        let extractH = curH;
        if (currentRatio > targetRatio) {
          extractW = Math.round(curH * targetRatio);
        } else {
          extractH = Math.round(curW / targetRatio);
        }
        const left = Math.max(0, Math.floor((curW - extractW) / 2));
        const top = Math.max(0, Math.floor((curH - extractH) / 2));
        const cropped = await sharp(curData, {
          raw: { width: curW, height: curH, channels: curChannels },
        })
          .extract({ left, top, width: extractW, height: extractH })
          .raw()
          .toBuffer({ resolveWithObject: true });
        curData = cropped.data;
        curW = cropped.info.width;
        curH = cropped.info.height;
        curChannels = cropped.info.channels;
      }
    }

    const bgMode = transforms?.bgMode ?? (transforms?.removeBg ? 'smart' : 'off');
    if (bgMode === 'ai') {
      onProgress?.(14, 'Running AI subject segmentation');
      try {
        const { removeBackground } = await import('@imgly/background-removal-node');
        const pngForAi = await sharp(curData, {
          raw: { width: curW, height: curH, channels: curChannels },
        })
          .png()
          .toBuffer();
        const outBlob = await removeBackground(new Blob([new Uint8Array(pngForAi)], { type: 'image/png' }));
        const outBuf = Buffer.from(await outBlob.arrayBuffer());
        const decodedAi = await sharp(outBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        curData = decodedAi.data;
        curW = decodedAi.info.width;
        curH = decodedAi.info.height;
        curChannels = 4;
      } catch {
        // Offline / model fallback: fast studio border cutout
        curData = applySmartBgCutout(curData, curW, curH);
      }
    } else if (bgMode === 'smart') {
      curData = applySmartBgCutout(curData, curW, curH);
    }

    rawSource = {
      data: curData,
      width: curW,
      height: curH,
      channels: curChannels,
    };
    origWidth = curW;
    origHeight = curH;
  }

  onProgress?.(20, 'Testing maximum quality pass');
  const maxAttempt = await encodeFromSource(rawSource, inputBuffer, targetFormat, 98, false, 1);

  if (maxAttempt.buffer.length <= targetBytes) {
    const psnr = rawSource ? await measurePsnrDb(rawSource, maxAttempt.buffer, targetFormat) : null;
    onProgress?.(100, 'Complete');
    return {
      buffer: maxAttempt.buffer,
      mimeType: getMimeType(targetFormat),
      outputExt: targetFormat,
      originalSize: inputBuffer.length,
      outputSize: maxAttempt.buffer.length,
      qualityScore: 99,
      note: `Converted to ${targetFormat.toUpperCase()} at maximum visual fidelity (under ${safeTargetKB} KB target)${psnr ? ` • ${psnr} dB PSNR` : ''}.`,
      meta: {
        originalWidth: origWidth,
        originalHeight: origHeight,
        outputWidth: maxAttempt.width,
        outputHeight: maxAttempt.height,
        qualityUsed: 98,
        resolutionPreserved: true,
        ...(psnr ? { psnrDb: psnr } : {}),
      },
    };
  }

  if (targetFormat === 'bmp' || targetFormat === 'ico') {
    if (!preserveResolution && targetFormat === 'bmp' && origWidth > 0 && origHeight > 0) {
      let lo = 0.12;
      let hi = 0.95;
      let best = maxAttempt;
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) / 2;
        onProgress?.(35 + i * 10, `Optimizing BMP scale (${Math.round(mid * 100)}%)`);
        const attempt = await encodeFromSource(rawSource, inputBuffer, targetFormat, 95, true, mid);
        if (attempt.buffer.length <= targetBytes) {
          best = attempt;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      onProgress?.(100, 'Complete');
      return {
        buffer: best.buffer,
        mimeType: getMimeType(targetFormat),
        outputExt: targetFormat,
        originalSize: inputBuffer.length,
        outputSize: best.buffer.length,
        qualityScore: 95,
        note: `Compressed BMP to ${(best.buffer.length / 1024).toFixed(1)} KB (target ≤ ${safeTargetKB} KB).`,
        meta: {
          originalWidth: origWidth,
          originalHeight: origHeight,
          outputWidth: best.width,
          outputHeight: best.height,
          qualityUsed: 95,
          resolutionPreserved: false,
        },
      };
    }

    onProgress?.(100, 'Complete');
    return {
      buffer: maxAttempt.buffer,
      mimeType: getMimeType(targetFormat),
      outputExt: targetFormat,
      originalSize: inputBuffer.length,
      outputSize: maxAttempt.buffer.length,
      qualityScore: 98,
      note:
        targetFormat === 'bmp'
          ? 'Uncompressed BMP preserves 100% pixel fidelity; switch off Strict Resolution Lock or choose WebP/JPG for exact KB targeting.'
          : 'Multi-size ICO icon bundle generated cleanly.',
      meta: {
        originalWidth: origWidth,
        originalHeight: origHeight,
        outputWidth: maxAttempt.width,
        outputHeight: maxAttempt.height,
        qualityUsed: 98,
        resolutionPreserved: true,
      },
    };
  }

  // Step 2: Binary search quality (7 fast probes over [minQuality..96]) keeping 100% full resolution
  const minQuality = preserveResolution ? 42 : 65;
  let low = minQuality;
  let high = 96;
  let bestBuffer = maxAttempt.buffer;
  let bestWidth = maxAttempt.width;
  let bestHeight = maxAttempt.height;
  let bestQuality = 96;
  let foundUnderTarget = false;

  for (let step = 0; step < 7; step++) {
    const mid = Math.round((low + high) / 2);
    onProgress?.(25 + step * 7, `Optimizing ${targetFormat.toUpperCase()} quality (Q${mid})`);
    const attempt = await encodeFromSource(rawSource, inputBuffer, targetFormat, mid, true, 1);

    if (attempt.buffer.length <= targetBytes) {
      foundUnderTarget = true;
      bestBuffer = attempt.buffer;
      bestWidth = attempt.width;
      bestHeight = attempt.height;
      bestQuality = mid;
      low = mid + 1;
    } else {
      if (!foundUnderTarget && attempt.buffer.length < bestBuffer.length) {
        bestBuffer = attempt.buffer;
        bestWidth = attempt.width;
        bestHeight = attempt.height;
        bestQuality = mid;
      }
      high = mid - 1;
    }
    if (low > high) break;
  }

  let resolutionPreserved = true;

  if (foundUnderTarget) {
    // Polish with full-effort encode at winning quality (and bump quality up if higher effort made it smaller)
    onProgress?.(85, `Finalizing high-effort ${targetFormat.toUpperCase()} encode (Q${bestQuality})`);
    const polished = await encodeFromSource(rawSource, inputBuffer, targetFormat, bestQuality, false, 1);
    if (polished.buffer.length <= targetBytes) {
      bestBuffer = polished.buffer;
    }
  } else if (!preserveResolution && origWidth > 0 && origHeight > 0) {
    // Step 3: Smart Lanczos3 scale search down to 12% at crisp Q85 so output reliably hits targetKB!
    const highQualityForScale = targetFormat === 'png' ? 88 : 85;
    let sLow = 0.12;
    let sHigh = 0.96;
    for (let step = 0; step < 7; step++) {
      const sMid = (sLow + sHigh) / 2;
      onProgress?.(72 + step * 3, `Smart-fitting resolution (${Math.round(sMid * 100)}%) at Q${highQualityForScale}`);
      const attempt = await encodeFromSource(rawSource, inputBuffer, targetFormat, highQualityForScale, false, sMid);
      if (attempt.buffer.length <= targetBytes) {
        foundUnderTarget = true;
        bestBuffer = attempt.buffer;
        bestWidth = attempt.width;
        bestHeight = attempt.height;
        bestQuality = highQualityForScale;
        sLow = sMid;
        resolutionPreserved = false;
      } else {
        if (attempt.buffer.length < bestBuffer.length) {
          bestBuffer = attempt.buffer;
          bestWidth = attempt.width;
          bestHeight = attempt.height;
          bestQuality = highQualityForScale;
          resolutionPreserved = false;
        }
        sHigh = sMid;
      }
    }
  }

  const psnr = rawSource && resolutionPreserved ? await measurePsnrDb(rawSource, bestBuffer, targetFormat) : null;
  const computedScore = psnr ? Math.max(62, Math.min(99, Math.round(52 + psnr))) : bestQuality;

  onProgress?.(100, 'Complete');
  const note = foundUnderTarget
    ? `Compressed to ${(bestBuffer.length / 1024).toFixed(1)} KB (target ≤ ${safeTargetKB} KB) at Q${bestQuality}${
        !resolutionPreserved ? ` (${bestWidth}×${bestHeight})` : ''
      }${psnr ? ` • ${psnr} dB PSNR` : ''}.`
    : `Reached ${(bestBuffer.length / 1024).toFixed(1)} KB with Strict Resolution Lock (${origWidth}×${origHeight}); disable Strict Resolution Lock to hit ${safeTargetKB} KB exactly.`;

  return {
    buffer: bestBuffer,
    mimeType: getMimeType(targetFormat),
    outputExt: targetFormat,
    originalSize: inputBuffer.length,
    outputSize: bestBuffer.length,
    qualityScore: computedScore,
    note,
    meta: {
      originalWidth: origWidth,
      originalHeight: origHeight,
      outputWidth: bestWidth,
      outputHeight: bestHeight,
      qualityUsed: bestQuality,
      resolutionPreserved,
      ...(psnr ? { psnrDb: psnr } : {}),
    },
  };
}

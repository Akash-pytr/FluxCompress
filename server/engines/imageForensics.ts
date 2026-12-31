import sharp from 'sharp';

export interface ForensicSignal {
  label: string;
  kind: 'ai-indicator' | 'camera-indicator' | 'neutral';
  weight: number;
  detail: string;
}

export interface ForensicsReport {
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

const AI_KEYWORDS = [
  'midjourney',
  'dall-e',
  'dall·e',
  'openai',
  'stable diffusion',
  'automatic1111',
  'comfyui',
  'invokeai',
  'novelai',
  'adobe firefly',
  'generative fill',
  'imagen',
  'flux.1',
  'dreamstudio',
  'c2pa',
  'trainedalgorithmicmedia',
  'digitalcapture',
];

function extractPrintableAsciiChunks(buf: Buffer, maxScanBytes = 256 * 1024): string {
  // Inspect header + first 256KB + tail 64KB where EXIF/XMP/PNG tEXt chunks live
  const head = buf.subarray(0, Math.min(buf.length, maxScanBytes));
  const tail = buf.length > maxScanBytes ? buf.subarray(Math.max(0, buf.length - 64 * 1024)) : Buffer.alloc(0);
  const combined = Buffer.concat([head, tail]);
  return combined.toString('latin1').replace(/[^\x20-\x7E\n\r\t]/g, ' ');
}

function parsePngTextChunks(buf: Buffer): Array<{ keyword: string; text: string }> {
  const results: Array<{ keyword: string; text: string }> = [];
  if (buf.length < 16 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    return results;
  }
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === 'tEXt' || type === 'iTXt') {
      const chunkData = buf.subarray(dataStart, dataEnd);
      const nulIdx = chunkData.indexOf(0);
      if (nulIdx > 0) {
        const keyword = chunkData.subarray(0, nulIdx).toString('latin1').trim();
        const text = chunkData.subarray(nulIdx + 1, Math.min(chunkData.length, nulIdx + 600)).toString('utf8').replace(/\0/g, ' ').trim();
        results.push({ keyword, text });
      }
    }
    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }
  return results;
}

const COMMON_AI_RESOLUTIONS = new Set([
  '512x512',
  '768x768',
  '1024x1024',
  '1024x1792',
  '1792x1024',
  '896x1152',
  '1152x896',
  '832x1216',
  '1216x832',
  '1344x768',
  '768x1344',
  '1536x1024',
  '1024x1536',
  '1408x768',
  '768x1408',
]);

export async function analyzeImageForensics(inputBuffer: Buffer): Promise<ForensicsReport> {
  const meta = await sharp(inputBuffer).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const format = (meta.format ?? 'unknown').toUpperCase();

  const signals: ForensicSignal[] = [];
  let score = 25; // Neutral prior before evidence

  const asciiBlob = extractPrintableAsciiChunks(inputBuffer).toLowerCase();
  const xmpText = meta.xmp ? meta.xmp.toString('utf8').toLowerCase() : '';
  const exifText = meta.exif ? meta.exif.toString('latin1').toLowerCase() : '';
  const pngChunks = parsePngTextChunks(inputBuffer);
  const pngBlob = pngChunks.map((c) => `${c.keyword}:${c.text}`).join(' ').toLowerCase();

  const fullMetaText = `${asciiBlob} ${xmpText} ${exifText} ${pngBlob}`;

  // 1. Direct AI Generator / Prompt / C2PA provenance metadata detection
  const matchedKeywords = AI_KEYWORDS.filter((kw) => fullMetaText.includes(kw));
  const hasSdParams = pngChunks.some((c) =>
    ['parameters', 'prompt', 'workflow', 'software'].includes(c.keyword.toLowerCase()) &&
    (c.text.toLowerCase().includes('steps:') || c.text.toLowerCase().includes('sampler:') || c.text.toLowerCase().includes('cfg scale:'))
  );
  const hasC2paOrXmp = fullMetaText.includes('c2pa') || fullMetaText.includes('jumbf') || Boolean(meta.xmp);

  if (matchedKeywords.length > 0 || hasSdParams) {
    const foundList = Array.from(new Set([...matchedKeywords, ...(hasSdParams ? ['SD/ComfyUI generation params'] : [])]));
    score += 55;
    signals.push({
      label: 'AI Generator / Provenance Metadata Found',
      kind: 'ai-indicator',
      weight: 55,
      detail: `Detected tags: ${foundList.slice(0, 5).join(', ')}`,
    });
  }

  // 2. Real Camera Sensor EXIF check
  const knownCameras = ['apple', 'iphone', 'samsung', 'canon', 'nikon', 'sony', 'fujifilm', 'google', 'pixel', 'leica', 'panasonic', 'olympus', 'xiaomi', 'oneplus', 'vivo', 'oppo'];
  const matchedCamera = knownCameras.find((cam) => exifText.includes(cam) || xmpText.includes(cam));

  if (meta.exif && matchedCamera) {
    score -= 22;
    signals.push({
      label: 'Camera Hardware EXIF Present',
      kind: 'camera-indicator',
      weight: -22,
      detail: `Camera hardware metadata hints (${matchedCamera.toUpperCase()}) present in EXIF.`,
    });
  } else if (!meta.exif) {
    score += 12;
    signals.push({
      label: 'No Camera EXIF Metadata',
      kind: 'ai-indicator',
      weight: 12,
      detail: 'Missing camera make, lens, shutter, or ISO tags (common in AI exports and web-recompressed files).',
    });
  }

  // 3. Diffusion grid resolution heuristic
  const resKey = `${width}x${height}`;
  if (COMMON_AI_RESOLUTIONS.has(resKey)) {
    score += 18;
    signals.push({
      label: 'Standard AI Model Aspect/Grid Resolution',
      kind: 'ai-indicator',
      weight: 18,
      detail: `Exact ${resKey} dimensions match standard diffusion output grids.`,
    });
  } else if (width > 0 && height > 0 && width % 64 === 0 && height % 64 === 0 && !matchedCamera) {
    score += 8;
    signals.push({
      label: '64px-Multiple Canvas Dimensions',
      kind: 'neutral',
      weight: 8,
      detail: `${resKey} is divisible by 64, typical of latent diffusion canvases.`,
    });
  }

  // 4. Pixel-level high-frequency micro-noise / smoothness residual check
  try {
    const sampleW = Math.min(512, Math.max(64, width));
    const sampleH = Math.min(512, Math.max(64, height));
    const { data, info } = await sharp(inputBuffer)
      .resize(sampleW, sampleH, { fit: 'inside' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    let lapSum = 0;
    let flatCount = 0;
    let totalSamples = 0;

    for (let y = 1; y < h - 1; y += 2) {
      for (let x = 1; x < w - 1; x += 2) {
        const idx = (y * w + x) * 3;
        const left = ((y * w + (x - 1)) * 3);
        const right = ((y * w + (x + 1)) * 3);
        const up = (((y - 1) * w + x) * 3);
        const down = (((y + 1) * w + x) * 3);

        const lumCenter = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
        const lumNeighbors =
          (data[left] + data[left + 1] + data[left + 2] +
            data[right] + data[right + 1] + data[right + 2] +
            data[up] + data[up + 1] + data[up + 2] +
            data[down] + data[down + 1] + data[down + 2]) / 12;

        const residual = Math.abs(lumCenter - lumNeighbors);
        lapSum += residual;
        if (residual < 1.2) flatCount++;
        totalSamples++;
      }
    }

    const avgResidual = totalSamples > 0 ? lapSum / totalSamples : 0;
    const flatRatio = totalSamples > 0 ? flatCount / totalSamples : 0;

    if (flatRatio > 0.62 && avgResidual < 3.5) {
      score += 14;
      signals.push({
        label: 'Ultra-Smooth Low-Noise Texture Profile',
        kind: 'ai-indicator',
        weight: 14,
        detail: `${Math.round(flatRatio * 100)}% smooth pixels with low micro-grain (${avgResidual.toFixed(2)} avg residual).`,
      });
    } else if (avgResidual > 6.5 && flatRatio < 0.35) {
      score -= 10;
      signals.push({
        label: 'Natural High-Frequency Sensor Grain / Texture',
        kind: 'camera-indicator',
        weight: -10,
        detail: `High micro-detail residual (${avgResidual.toFixed(2)}) consistent with real optics or heavy detail.`,
      });
    } else {
      signals.push({
        label: 'Balanced Pixel Noise Profile',
        kind: 'neutral',
        weight: 0,
        detail: `Average local residual: ${avgResidual.toFixed(2)} (${Math.round(flatRatio * 100)}% smooth).`,
      });
    }
  } catch {
    // Skip pixel scan if unreadable
  }

  const clampedPct = Math.max(2, Math.min(98, Math.round(score)));
  const verdict =
    clampedPct >= 75
      ? 'High AI Signal Likelihood'
      : clampedPct >= 45
      ? 'Moderate / Ambiguous Signals'
      : 'Low AI Signal Likelihood (Likely Camera / Organic or Stripped)';

  return {
    aiLikelihoodPct: clampedPct,
    verdict,
    disclaimer:
      'Local forensic estimate based on metadata (EXIF/XMP/PNG chunks/C2PA), grid resolution, and micro-noise smoothness. Heuristic analysis is informational and not definitive proof.',
    width,
    height,
    format,
    cameraMakeModel: matchedCamera ? matchedCamera.toUpperCase() : null,
    softwareTag: pngChunks.find((c) => c.keyword.toLowerCase() === 'software')?.text ?? null,
    hasC2paOrXmp,
    signals,
  };
}

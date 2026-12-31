/**
 * Uses createImageBitmap + OffscreenCanvas to create fast non-blocking thumbnails
 * and optional high-quality pre-compression for oversized image uploads (> 4 MB).
 */
export async function createFastThumbnailUrl(file: File, maxDim = 140): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
        return URL.createObjectURL(blob);
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close();
      return canvas.toDataURL('image/webp', 0.85);
    }
    bitmap.close();
  } catch {
    // Fallback to raw object URL if format isn't browser-decodable (e.g. TIFF)
  }
  return URL.createObjectURL(file);
}

export async function precompressOversizedImage(
  file: File,
  targetKB: number
): Promise<File> {
  // Only pre-compress truly large (> 4 MB) non-animated browser-supported images
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.size < 4 * 1024 * 1024) {
    return file;
  }
  if (typeof OffscreenCanvas === 'undefined') return file;

  try {
    const bitmap = await createImageBitmap(file);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    // High-fidelity WebP pre-transport pass (Q 0.96) shrinks raw BMP/PNG uploads safely
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.96 });
    const minSafeBytes = Math.max(120, targetKB * 1.15) * 1024;
    if (blob.size < file.size * 0.8 && blob.size >= minSafeBytes) {
      const base = file.name.replace(/\.[^.]+$/, '');
      return new File([blob], `${base}.webp`, { type: 'image/webp' });
    }
  } catch {
    // Fall back silently to original file
  }
  return file;
}

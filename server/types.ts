export type MediaCategory = 'image' | 'video' | 'audio' | 'document' | 'archive';

export const MIN_TARGET_KB = 100;

export const IMAGE_FORMATS = [
  'png',
  'jpg',
  'webp',
  'avif',
  'gif',
  'tiff',
  'bmp',
  'ico',
  'pdf',
] as const;

export const VIDEO_FORMATS = [
  'mp4',
  'webm',
  'mov',
  'mkv',
  'avi',
  'gif',
  'mp3',
  'wav',
] as const;

export const AUDIO_FORMATS = [
  'mp3',
  'wav',
  'aac',
  'm4a',
  'ogg',
  'flac',
] as const;

export const DOCUMENT_FORMATS = [
  'docx',
  'xlsx',
  'pptx',
  'pdf',
  'txt',
  'csv',
  'md',
  'html',
] as const;

export const ARCHIVE_FORMATS = [
  'zip',
  'tar.zst',
  'tar.gz',
  'tar.xz',
] as const;

export type ImageFormat = (typeof IMAGE_FORMATS)[number];
export type VideoFormat = (typeof VIDEO_FORMATS)[number];
export type AudioFormat = (typeof AUDIO_FORMATS)[number];
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];
export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number];
export type AnyFormat = ImageFormat | VideoFormat | AudioFormat | DocumentFormat | ArchiveFormat;

export interface ArchiveCompressOptions {
  mode?: 'deep' | 'lossless';
  preserveResolution?: boolean;
}

export interface ImageTransformOptions {
  rotateDeg?: 0 | 90 | 180 | 270;
  flipH?: boolean;
  flipV?: boolean;
  cropAspect?: 'original' | '1:1' | '16:9' | '4:3' | '3.5:4.5';
  customCrop?: { xPct: number; yPct: number; wPct: number; hPct: number };
  removeBg?: boolean;
  bgMode?: 'off' | 'smart' | 'ai';
}

export interface VideoEditOptions {
  trimStartSec?: number;
  trimEndSec?: number;
  removeAudio?: boolean;
  socialPreset?: 'original' | '1080p' | '720p' | '480p' | 'reel' | 'whatsapp';
}

export interface ConversionResult {
  buffer?: Buffer;
  filePath?: string;
  mimeType: string;
  outputExt: string;
  originalSize: number;
  outputSize: number;
  qualityScore: number;
  note: string;
  meta?: Record<string, string | number | boolean>;
}

export interface JobProgress {
  id: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  progress: number;
  stage: string;
  result?: {
    downloadUrl: string;
    previewUrl?: string;
    fileName: string;
    mimeType: string;
    originalSize: number;
    outputSize: number;
    targetKB: number;
    qualityScore: number;
    note: string;
    durationMs?: number;
    meta?: Record<string, string | number | boolean>;
  };
  error?: string;
}

export function detectCategoryByExt(ext: string): MediaCategory | null {
  const clean = ext.toLowerCase().replace(/^\./, '');
  if (['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff', 'tif', 'bmp', 'ico', 'svg', 'svgz', 'heic', 'heif'].includes(clean)) {
    return 'image';
  }
  if (['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'flv', 'wmv', '3gp'].includes(clean)) {
    return 'video';
  }
  if (['mp3', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'flac', 'wma'].includes(clean)) {
    return 'audio';
  }
  if (['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'pdf', 'txt', 'csv', 'md', 'html', 'htm', 'rtf'].includes(clean)) {
    return 'document';
  }
  if (['zip', 'tar', 'gz', 'tgz', 'zst', 'xz', 'bz2'].includes(clean)) {
    return 'archive';
  }
  return null;
}

export function getMimeType(ext: string): string {
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    avif: 'image/avif',
    gif: 'image/gif',
    tiff: 'image/tiff',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    avi: 'video/x-msvideo',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    aac: 'audio/aac',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    pdf: 'application/pdf',
    txt: 'text/plain; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    html: 'text/html; charset=utf-8',
    zip: 'application/zip',
    'tar.gz': 'application/gzip',
    gz: 'application/gzip',
    'tar.zst': 'application/zstd',
    zst: 'application/zstd',
    'tar.xz': 'application/x-xz',
    xz: 'application/x-xz',
    tar: 'application/x-tar',
  };
  return map[ext.toLowerCase()] ?? 'application/octet-stream';
}

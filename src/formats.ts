export type MediaCategory = 'image' | 'video' | 'audio' | 'document' | 'archive';

export const MIN_TARGET_KB = 100;

export interface FormatOption {
  ext: string;
  label: string;
  desc: string;
}

export const FORMAT_OPTIONS: Record<MediaCategory, FormatOption[]> = {
  image: [
    { ext: 'webp', label: 'WEBP', desc: 'Modern Ultra-Crisp' },
    { ext: 'png', label: 'PNG', desc: 'Lossless / Alpha' },
    { ext: 'jpg', label: 'JPG', desc: 'MozJPEG High-Res' },
    { ext: 'avif', label: 'AVIF', desc: 'Next-Gen Compact' },
    { ext: 'gif', label: 'GIF', desc: '256-Color Palette' },
    { ext: 'tiff', label: 'TIFF', desc: 'Archival Print' },
    { ext: 'bmp', label: 'BMP', desc: 'Raw 24-bit Bitmap' },
    { ext: 'ico', label: 'ICO', desc: 'Multi-Size Icon' },
    { ext: 'pdf', label: 'PDF', desc: 'Print-Ready PDF' },
  ],
  video: [
    { ext: 'mp4', label: 'MP4', desc: 'H.264 Universal' },
    { ext: 'webm', label: 'WEBM', desc: 'VP9 + Opus Web' },
    { ext: 'mov', label: 'MOV', desc: 'QuickTime H.264' },
    { ext: 'mkv', label: 'MKV', desc: 'Matroska Container' },
    { ext: 'avi', label: 'AVI', desc: 'Classic Video' },
    { ext: 'gif', label: 'GIF', desc: 'Animated GIF' },
    { ext: 'mp3', label: 'MP3', desc: 'Extract Audio' },
    { ext: 'wav', label: 'WAV', desc: 'Lossless Audio' },
  ],
  audio: [
    { ext: 'mp3', label: 'MP3', desc: 'Universal 320k' },
    { ext: 'aac', label: 'AAC', desc: 'Apple / Mobile' },
    { ext: 'm4a', label: 'M4A', desc: 'Podcast / Music' },
    { ext: 'ogg', label: 'OGG', desc: 'Opus Web Audio' },
    { ext: 'wav', label: 'WAV', desc: 'Uncompressed PCM' },
    { ext: 'flac', label: 'FLAC', desc: 'Lossless Archive' },
  ],
  document: [
    { ext: 'docx', label: 'DOCX', desc: 'Microsoft Word' },
    { ext: 'xlsx', label: 'XLSX', desc: 'Microsoft Excel' },
    { ext: 'pptx', label: 'PPTX', desc: 'PowerPoint Deck' },
    { ext: 'pdf', label: 'PDF', desc: 'Portable Document' },
    { ext: 'txt', label: 'TXT', desc: 'Notepad Plain' },
    { ext: 'csv', label: 'CSV', desc: 'Spreadsheet CSV' },
    { ext: 'md', label: 'MD', desc: 'Markdown Notes' },
    { ext: 'html', label: 'HTML', desc: 'Web Document' },
  ],
  archive: [
    { ext: 'zip', label: 'ZIP', desc: 'ZIP64 Universal' },
    { ext: 'tar.zst', label: 'TAR.ZST', desc: 'Ultra Fast Zstd' },
    { ext: 'tar.gz', label: 'TAR.GZ', desc: 'Gzip Level 9' },
    { ext: 'tar.xz', label: 'TAR.XZ', desc: 'LZMA2 Max Ratio' },
  ],
};

export interface SmartUseCasePreset {
  id: string;
  label: string;
  category: MediaCategory;
  targetFormat: string;
  targetKB: number;
  hint: string;
}

export const SMART_USE_CASE_PRESETS: SmartUseCasePreset[] = [
  { id: 'govt', label: 'Govt Form / Exam (100 KB JPG)', category: 'image', targetFormat: 'jpg', targetKB: 100, hint: 'Exact 100 KB portal-ready JPEG' },
  { id: 'web', label: 'Web Fast Load (150 KB WebP)', category: 'image', targetFormat: 'webp', targetKB: 150, hint: 'Ultra-crisp CWV web image' },
  { id: 'wa', label: 'WhatsApp Video (2 MB MP4)', category: 'video', targetFormat: 'mp4', targetKB: 2048, hint: 'Fast mobile-friendly 720p H.264' },
  { id: 'email', label: 'Email Ready (5 MB PDF)', category: 'document', targetFormat: 'pdf', targetKB: 5120, hint: 'Optimized attachment size' },
  { id: 'zip10', label: 'ZIP Pack (10 MB ZIP)', category: 'archive', targetFormat: 'zip', targetKB: 10240, hint: 'Deep-compress inner media or split if larger' },
];

export function detectFileCategory(fileName: string): MediaCategory | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  if (['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff', 'tif', 'bmp', 'ico', 'svg', 'svgz', 'heic', 'heif'].includes(ext)) {
    return 'image';
  }
  if (['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'flv', 'wmv', '3gp'].includes(ext)) {
    return 'video';
  }
  if (['mp3', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'flac', 'wma'].includes(ext)) {
    return 'audio';
  }
  if (['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'pdf', 'txt', 'csv', 'md', 'html', 'htm', 'rtf'].includes(ext)) {
    return 'document';
  }
  if (['zip', 'tar', 'gz', 'tgz', 'zst', 'xz', 'bz2'].includes(ext)) {
    return 'archive';
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatKB(kb: number): string {
  if (kb >= 1024 * 1024) {
    return `${(kb / (1024 * 1024)).toFixed(2)} GB`;
  }
  if (kb >= 1024) {
    return `${(kb / 1024).toFixed(kb >= 10240 ? 1 : 2)} MB`;
  }
  return `${Math.round(kb)} KB`;
}

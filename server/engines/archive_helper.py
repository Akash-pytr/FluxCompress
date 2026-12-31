#!/usr/bin/env python3
"""
Safe streaming helper for ZIP (including ZIP64 > 4GB) and TAR/GZ/XZ archives.
Prevents zip-slip path traversal, symlink escapes, zip-bombs, and excessive RAM use.
"""
import json
import os
import shutil
import stat
import sys
import tarfile
import tempfile
import zipfile

IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif', '.tiff', '.tif', '.bmp'}
VIDEO_EXTS = {'.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v'}
AUDIO_EXTS = {'.mp3', '.wav', '.aac', '.m4a', '.ogg', '.opus', '.flac'}
DOC_EXTS = {'.docx', '.xlsx', '.pptx', '.pdf'}
TEXT_EXTS = {
    '.txt', '.log', '.csv', '.tsv', '.json', '.xml', '.html', '.htm', '.css',
    '.js', '.ts', '.tsx', '.jsx', '.md', '.py', '.java', '.c', '.cpp', '.h',
    '.sql', '.yaml', '.yml', '.ini', '.conf', '.svg', '.rtf',
}

RESERVE_FREE_BYTES = 512 * 1024 * 1024  # keep 512 MB free disk headroom
CHUNK_SIZE = 1024 * 1024  # 1 MB streaming copy


def classify_ext(name: str) -> str:
    ext = os.path.splitext(name)[1].lower()
    if ext in IMAGE_EXTS:
        return 'image'
    if ext in VIDEO_EXTS:
        return 'video'
    if ext in AUDIO_EXTS:
        return 'audio'
    if ext in DOC_EXTS:
        return 'document'
    if ext in TEXT_EXTS:
        return 'text'
    return 'binary'


def is_safe_member_path(base_real: str, member_name: str):
    if not member_name or '\x00' in member_name:
        return None
    norm = member_name.replace('\\', '/')
    if norm.startswith('/') or (len(norm) >= 2 and norm[1] == ':'):
        return None
    parts = [p for p in norm.split('/') if p not in ('', '.')]
    if not parts or any(p == '..' for p in parts):
        return None
    rel = os.path.join(*parts)
    dest = os.path.realpath(os.path.join(base_real, rel))
    if dest == base_real or not dest.startswith(base_real + os.sep):
        return None
    return dest


def inspect_archive(input_path: str, original_name: str):
    compressed_bytes = os.path.getsize(input_path)
    lower = original_name.lower()
    breakdown = {'image': 0, 'video': 0, 'audio': 0, 'document': 0, 'text': 0, 'binary': 0}
    counts = {'image': 0, 'video': 0, 'audio': 0, 'document': 0, 'text': 0, 'binary': 0}
    file_count = 0
    total_uncompressed = 0
    encrypted_count = 0
    is_zip64 = compressed_bytes >= 0xFFFFFFFF

    base_check = os.path.realpath(tempfile.gettempdir())
    if zipfile.is_zipfile(input_path):
        with zipfile.ZipFile(input_path, 'r') as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                if info.filename.startswith('__MACOSX/'):
                    continue
                if info.flag_bits & 0x1:
                    encrypted_count += 1
                mode = info.external_attr >> 16
                if stat.S_ISLNK(mode):
                    continue
                if is_safe_member_path(base_check, info.filename) is None:
                    continue
                cat = classify_ext(info.filename)
                breakdown[cat] += info.file_size
                counts[cat] += 1
                total_uncompressed += info.file_size
                file_count += 1
                if info.file_size >= 0xFFFFFFFF or info.header_offset >= 0xFFFFFFFF:
                    is_zip64 = True
    elif lower.endswith(('.tar', '.tar.gz', '.tgz', '.tar.xz', '.tar.bz2')):
        with tarfile.open(input_path, 'r:*') as tf:
            for m in tf.getmembers():
                if not m.isfile() or os.path.basename(m.name).startswith('._'):
                    continue
                if is_safe_member_path(base_check, m.name) is None:
                    continue
                cat = classify_ext(m.name)
                breakdown[cat] += m.size
                counts[cat] += 1
                total_uncompressed += m.size
                file_count += 1
    else:
        raise ValueError('Unsupported archive format for inspection. Use .zip, .tar, .tar.gz, or .tar.xz.')

    # Realistic estimates for user guidance
    est_lossless = int(
        breakdown['text'] * 0.25
        + breakdown['document'] * 0.88
        + breakdown['image'] * 0.96
        + breakdown['video'] * 0.99
        + breakdown['audio'] * 0.98
        + breakdown['binary'] * 0.95
    )
    est_deep = int(
        breakdown['text'] * 0.20
        + breakdown['document'] * 0.35
        + breakdown['image'] * 0.22
        + breakdown['video'] * 0.30
        + breakdown['audio'] * 0.40
        + breakdown['binary'] * 0.95
    )

    print(json.dumps({
        'fileCount': file_count,
        'totalUncompressedBytes': total_uncompressed,
        'compressedBytes': compressed_bytes,
        'encryptedCount': encrypted_count,
        'isZip64': is_zip64,
        'breakdownBytes': breakdown,
        'breakdownCounts': counts,
        'estimatedLosslessBytes': max(1024, est_lossless),
        'estimatedDeepBytes': max(1024, est_deep),
    }))


def extract_archive(input_path: str, original_name: str, extract_dir: str, max_bytes: int):
    os.makedirs(extract_dir, exist_ok=True)
    base_real = os.path.realpath(extract_dir)
    free_bytes = shutil.disk_usage(base_real).free
    lower = original_name.lower()

    extracted_bytes = 0
    extracted_files = 0

    if zipfile.is_zipfile(input_path):
        with zipfile.ZipFile(input_path, 'r') as zf:
            members = [i for i in zf.infolist() if not i.is_dir() and not i.filename.startswith('__MACOSX/')]
            for info in members:
                if info.flag_bits & 0x1:
                    raise ValueError('Password-protected ZIP archive detected. Unlock it first before compressing.')
            total_size = sum(max(0, i.file_size) for i in members)
            if total_size > max_bytes:
                raise ValueError(f'Archive expands to {total_size / (1024**3):.2f} GB, exceeding safety limit.')
            if total_size > max(0, free_bytes - RESERVE_FREE_BYTES):
                raise ValueError('Insufficient free disk space to safely extract this archive.')

            for info in members:
                mode = info.external_attr >> 16
                if stat.S_ISLNK(mode):
                    continue
                dest = is_safe_member_path(base_real, info.filename)
                if dest is None:
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with zf.open(info, 'r') as src, open(dest, 'wb') as dst:
                    while True:
                        buf = src.read(CHUNK_SIZE)
                        if not buf:
                            break
                        extracted_bytes += len(buf)
                        if extracted_bytes > max_bytes:
                            raise ValueError('Archive extraction exceeded safety size limit (possible zip bomb).')
                        dst.write(buf)
                extracted_files += 1
                pct = int((extracted_bytes / max(1, total_size)) * 100)
                print(f'PROGRESS {min(99, pct)} {extracted_files}/{len(members)}', flush=True)
    elif lower.endswith(('.tar', '.tar.gz', '.tgz', '.tar.xz', '.tar.bz2')):
        with tarfile.open(input_path, 'r:*') as tf:
            members = [m for m in tf.getmembers() if m.isfile() and not os.path.basename(m.name).startswith('._')]
            total_size = sum(max(0, m.size) for m in members)
            if total_size > max_bytes:
                raise ValueError(f'Archive expands to {total_size / (1024**3):.2f} GB, exceeding safety limit.')
            if total_size > max(0, free_bytes - RESERVE_FREE_BYTES):
                raise ValueError('Insufficient free disk space to safely extract this archive.')

            for m in members:
                dest = is_safe_member_path(base_real, m.name)
                if dest is None:
                    continue
                src = tf.extractfile(m)
                if src is None:
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with src, open(dest, 'wb') as dst:
                    while True:
                        buf = src.read(CHUNK_SIZE)
                        if not buf:
                            break
                        extracted_bytes += len(buf)
                        if extracted_bytes > max_bytes:
                            raise ValueError('Archive extraction exceeded safety size limit.')
                        dst.write(buf)
                extracted_files += 1
                pct = int((extracted_bytes / max(1, total_size)) * 100)
                print(f'PROGRESS {min(99, pct)} {extracted_files}/{len(members)}', flush=True)
    else:
        raise ValueError('Unsupported archive format for extraction.')

    print(f'DONE {extracted_files} {extracted_bytes}', flush=True)


def create_empty_zip(output_path: str):
    with zipfile.ZipFile(output_path, 'w', compression=zipfile.ZIP_DEFLATED, allowZip64=True):
        pass


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    try:
        if cmd == 'inspect':
            inspect_archive(sys.argv[2], sys.argv[3])
        elif cmd == 'extract':
            extract_archive(sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]))
        elif cmd == 'emptyzip':
            create_empty_zip(sys.argv[2])
        else:
            raise ValueError(f'Unknown command: {cmd}')
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)

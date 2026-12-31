import JSZip from 'jszip';
import { PDFDocument, degrees } from 'pdf-lib';
import { PDFDocument as CantooPDFDocument } from '@cantoo/pdf-lib';

/**
 * Parses page specification like "1-3, 5, 8" into 0-based page indices.
 */
export function parsePageSpec(spec: string, totalPages: number): number[] {
  const clean = spec.trim().toLowerCase();
  if (!clean || clean === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const indices = new Set<number>();
  for (const part of clean.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes('-')) {
      const [aStr, bStr] = trimmed.split('-');
      const a = Math.max(1, Number(aStr));
      const b = Math.min(totalPages, Number(bStr));
      if (Number.isFinite(a) && Number.isFinite(b) && a <= b) {
        for (let p = a; p <= b; p++) indices.add(p - 1);
      }
    } else {
      const p = Number(trimmed);
      if (Number.isFinite(p) && p >= 1 && p <= totalPages) {
        indices.add(p - 1);
      }
    }
  }
  return Array.from(indices).sort((x, y) => x - y);
}

export async function mergePdfBuffers(buffers: Buffer[]): Promise<{ buffer: Buffer; pageCount: number }> {
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const copied = await merged.copyPages(src, src.getPageIndices());
    copied.forEach((p) => merged.addPage(p));
  }
  const out = Buffer.from(await merged.save({ useObjectStreams: true }));
  return { buffer: out, pageCount: merged.getPageCount() };
}

export async function splitOrExtractPdf(
  buffer: Buffer,
  mode: 'extract' | 'burst',
  pageSpec: string
): Promise<{ buffer: Buffer; mimeType: string; ext: 'pdf' | 'zip'; pageCount: number }> {
  const src = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const total = src.getPageCount();
  const selected = parsePageSpec(pageSpec, total);
  if (selected.length === 0) {
    throw new Error(`No valid pages matched "${pageSpec}" (document has ${total} pages).`);
  }

  if (mode === 'extract') {
    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(src, selected);
    copied.forEach((p) => outDoc.addPage(p));
    return {
      buffer: Buffer.from(await outDoc.save({ useObjectStreams: true })),
      mimeType: 'application/pdf',
      ext: 'pdf',
      pageCount: outDoc.getPageCount(),
    };
  }

  // Burst selected pages into individual PDFs bundled inside a .zip
  const zip = new JSZip();
  for (const idx of selected) {
    const single = await PDFDocument.create();
    const [page] = await single.copyPages(src, [idx]);
    single.addPage(page);
    zip.file(`page_${idx + 1}.pdf`, Buffer.from(await single.save({ useObjectStreams: true })));
  }
  const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return {
    buffer: zipBuf,
    mimeType: 'application/zip',
    ext: 'zip',
    pageCount: selected.length,
  };
}

export async function rotateAndFilterPdf(
  buffer: Buffer,
  opts: { rotateDeg?: 0 | 90 | 180 | 270; deletePagesSpec?: string }
): Promise<{ buffer: Buffer; pageCount: number }> {
  const src = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const total = src.getPageCount();
  const toDelete = new Set(
    opts.deletePagesSpec?.trim() ? parsePageSpec(opts.deletePagesSpec, total) : []
  );

  const keepIndices = Array.from({ length: total }, (_, i) => i).filter((i) => !toDelete.has(i));
  if (keepIndices.length === 0) {
    throw new Error('Cannot delete every page in the PDF.');
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(src, keepIndices);
  for (const page of copied) {
    if (opts.rotateDeg) {
      const current = page.getRotation().angle;
      page.setRotation(degrees((current + opts.rotateDeg) % 360));
    }
    outDoc.addPage(page);
  }

  return {
    buffer: Buffer.from(await outDoc.save({ useObjectStreams: true })),
    pageCount: outDoc.getPageCount(),
  };
}

export async function protectPdfWithPassword(
  buffer: Buffer,
  userPassword: string,
  ownerPassword?: string
): Promise<{ buffer: Buffer; pageCount: number }> {
  if (!userPassword.trim()) {
    throw new Error('Password cannot be empty.');
  }
  const doc = await CantooPDFDocument.load(buffer, { ignoreEncryption: true });
  await doc.encrypt({
    userPassword: userPassword.trim(),
    ownerPassword: (ownerPassword || userPassword).trim(),
    permissions: {
      printing: 'highResolution',
      modifying: false,
      copying: false,
      annotating: true,
      fillingForms: true,
      contentAccessibility: true,
      documentAssembly: false,
    },
  });
  return {
    buffer: Buffer.from(await doc.save({ useObjectStreams: false })),
    pageCount: doc.getPageCount(),
  };
}

export async function unlockPdfWithPassword(
  buffer: Buffer,
  password: string
): Promise<{ buffer: Buffer; pageCount: number }> {
  const doc = await CantooPDFDocument.load(buffer, {
    password: password || undefined,
    ignoreEncryption: !password,
  });
  return {
    buffer: Buffer.from(await doc.save({ useObjectStreams: true })),
    pageCount: doc.getPageCount(),
  };
}

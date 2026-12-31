import { createWorker } from 'tesseract.js';
import { createCanvas } from '@napi-rs/canvas';
import sharp from 'sharp';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';

async function renderPdfPagesToPngs(pdfBuffer: Buffer, maxPages = 15): Promise<Buffer[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pdf = await loadingTask.promise;
  const pageLimit = Math.min(pdf.numPages, maxPages);
  const images: Buffer[] = [];

  for (let p = 1; p <= pageLimit; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    await page.render({
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
      canvas: canvas as unknown as HTMLCanvasElement,
    }).promise;
    images.push(canvas.toBuffer('image/png'));
  }

  return images;
}

export async function runImageOrPdfOcr(
  inputBuffer: Buffer,
  isPdf: boolean,
  outputFormat: 'txt' | 'docx' | 'md' = 'txt',
  baseTitle = 'OCR Extracted Text'
): Promise<{ buffer: Buffer; text: string; confidence: number; outputExt: string; pagesScanned: number }> {
  const rawPages = isPdf ? await renderPdfPagesToPngs(inputBuffer) : [inputBuffer];
  const worker = await createWorker('eng');

  const pageResults: string[] = [];
  let confSum = 0;

  try {
    for (let i = 0; i < rawPages.length; i++) {
      const normalizedPng = await sharp(rawPages[i])
        .rotate()
        .grayscale()
        .normalize()
        .png()
        .toBuffer();
      const { data } = await worker.recognize(normalizedPng);
      const txt = (data.text || '').trim();
      confSum += data.confidence ?? 0;
      pageResults.push(rawPages.length > 1 ? `--- Page ${i + 1} ---\n${txt}` : txt);
    }

    const text = pageResults.join('\n\n').trim();
    const confidence = rawPages.length > 0 ? Math.round(confSum / rawPages.length) : 0;

    if (outputFormat === 'docx') {
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const doc = new Document({
        sections: [
          {
            children: [
              new Paragraph({ text: baseTitle, heading: HeadingLevel.TITLE, spacing: { after: 200 } }),
              ...(lines.length > 0
                ? lines.map(
                    (l) =>
                      new Paragraph({
                        children: [new TextRun({ text: l, size: 22 })],
                        spacing: { after: 90 },
                      })
                  )
                : [new Paragraph('(No recognizable text found)')]),
            ],
          },
        ],
      });
      return {
        buffer: await Packer.toBuffer(doc),
        text,
        confidence,
        outputExt: 'docx',
        pagesScanned: rawPages.length,
      };
    }

    if (outputFormat === 'md') {
      return {
        buffer: Buffer.from(`# ${baseTitle}\n\n${text || '*(No recognizable text found)*'}\n`, 'utf8'),
        text,
        confidence,
        outputExt: 'md',
        pagesScanned: rawPages.length,
      };
    }

    return {
      buffer: Buffer.from(`${text || '(No recognizable text found)'}\n`, 'utf8'),
      text,
      confidence,
      outputExt: 'txt',
      pagesScanned: rawPages.length,
    };
  } finally {
    await worker.terminate();
  }
}

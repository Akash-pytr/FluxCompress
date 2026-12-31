import path from 'node:path';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  BorderStyle,
  ShadingType,
} from 'docx';
import PptxGenJS from 'pptxgenjs';
import PDFDocument from 'pdfkit';
import { PDFDocument as PDFLibDocument, PDFName, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import { ConversionResult, DocumentFormat, MIN_TARGET_KB, getMimeType } from '../types.js';

interface ParsedSection {
  heading?: string;
  paragraphs: string[];
}

interface ParsedTable {
  name: string;
  rows: string[][];
}

interface ParsedDocument {
  title: string;
  sections: ParsedSection[];
  tables: ParsedTable[];
  rawText: string;
}

interface DocumentCompressOptions {
  inputBuffer: Buffer;
  originalName: string;
  targetFormat: DocumentFormat;
  targetKB: number;
  internalMinKB?: number;
  onProgress?: (pct: number, stage: string) => void;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true,
});

function collectXmlText(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectXmlText).join(' ');
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if ('t' in obj) return collectXmlText(obj.t);
    return Object.values(obj).map(collectXmlText).join(' ');
  }
  return '';
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined) return [];
  return Array.isArray(val) ? val : [val];
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  for (const line of lines) {
    const row: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if ((ch === ',' || ch === '\t') && !inQuotes) {
        row.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    row.push(current.trim());
    rows.push(row);
  }
  return rows;
}

async function parseDocx(buffer: Buffer, baseTitle: string): Promise<ParsedDocument> {
  const zip = await JSZip.loadAsync(buffer);
  const docXmlFile = zip.file('word/document.xml');
  const tables: ParsedTable[] = [];
  const sections: ParsedSection[] = [];
  let currentSection: ParsedSection = { heading: baseTitle, paragraphs: [] };

  if (docXmlFile) {
    const xmlStr = await docXmlFile.async('string');
    const parsed = xmlParser.parse(xmlStr);
    const body = parsed?.document?.body ?? {};

    for (const p of asArray(body.p)) {
      const text = collectXmlText(p).replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const pStyle = String((p as Record<string, Record<string, Record<string, string>>>)?.pPr?.pStyle?.['@_val'] ?? '');
      if (pStyle.toLowerCase().includes('heading') && currentSection.paragraphs.length > 0) {
        sections.push(currentSection);
        currentSection = { heading: text, paragraphs: [] };
      } else if (pStyle.toLowerCase().includes('heading') && currentSection.paragraphs.length === 0) {
        currentSection.heading = text;
      } else {
        currentSection.paragraphs.push(text);
      }
    }

    const tblList = asArray(body.tbl);
    tblList.forEach((tbl, idx) => {
      const rows: string[][] = [];
      for (const tr of asArray((tbl as Record<string, unknown>).tr)) {
        const rowCells: string[] = [];
        for (const tc of asArray((tr as Record<string, unknown>).tc)) {
          const cellText = asArray((tc as Record<string, unknown>).p)
            .map((cp) => collectXmlText(cp).replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .join(' ');
          rowCells.push(cellText);
        }
        if (rowCells.some((c) => c.length > 0)) rows.push(rowCells);
      }
      if (rows.length > 0) {
        tables.push({ name: `Table ${idx + 1}`, rows });
      }
    });
  }

  if (currentSection.paragraphs.length > 0 || sections.length === 0) {
    sections.push(currentSection);
  }

  const mammothRes = await mammoth.extractRawText({ buffer }).catch(() => ({ value: '' }));
  const rawText = mammothRes.value?.trim() || sections.flatMap((s) => [s.heading ?? '', ...s.paragraphs]).join('\n');

  // Always preserve document headings & paragraphs in a dedicated sheet too so Word -> Excel loses nothing
  const outlineRows: string[][] = [['Section', 'Content']];
  for (const sec of sections) {
    for (const para of sec.paragraphs) {
      outlineRows.push([sec.heading ?? baseTitle, para]);
    }
  }
  if (outlineRows.length > 1) {
    tables.unshift({ name: 'Document Outline', rows: outlineRows });
  } else if (tables.length === 0 && rawText) {
    const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    tables.push({
      name: 'Document Content',
      rows: [['Row', 'Text'], ...lines.map((l, idx) => [String(idx + 1), l])],
    });
  }

  return { title: baseTitle, sections, tables, rawText };
}

async function parseXlsx(buffer: Buffer, baseTitle: string): Promise<ParsedDocument> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const tables: ParsedTable[] = [];
  const sections: ParsedSection[] = [];
  const rawChunks: string[] = [];

  wb.eachSheet((sheet) => {
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const vals = (row.values as unknown[]).slice(1).map((cell) => {
        if (cell == null) return '';
        if (typeof cell === 'object' && 'text' in (cell as Record<string, unknown>)) {
          return String((cell as { text: unknown }).text ?? '');
        }
        if (typeof cell === 'object' && 'result' in (cell as Record<string, unknown>)) {
          return String((cell as { result: unknown }).result ?? '');
        }
        return String(cell);
      });
      if (vals.some((v) => v.trim().length > 0)) {
        rows.push(vals);
      }
    });

    if (rows.length > 0) {
      tables.push({ name: sheet.name || `Sheet ${tables.length + 1}`, rows });
      sections.push({
        heading: sheet.name,
        paragraphs: rows.map((r) => r.join(' | ')),
      });
      rawChunks.push(`=== ${sheet.name} ===\n${rows.map((r) => r.join('\t')).join('\n')}`);
    }
  });

  return {
    title: baseTitle,
    sections: sections.length > 0 ? sections : [{ heading: baseTitle, paragraphs: ['(Empty workbook)'] }],
    tables,
    rawText: rawChunks.join('\n\n'),
  };
}

async function parsePptx(buffer: Buffer, baseTitle: string): Promise<ParsedDocument> {
  const zip = await JSZip.loadAsync(buffer);
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)\.xml/)?.[1] ?? 0);
      return na - nb;
    });

  const sections: ParsedSection[] = [];
  const slideSummaryRows: string[][] = [['Slide', 'Title', 'Details']];
  const tables: ParsedTable[] = [];
  const rawChunks: string[] = [];

  for (let i = 0; i < slideNames.length; i++) {
    const xmlStr = await zip.file(slideNames[i])!.async('string');
    const parsed = xmlParser.parse(xmlStr);
    const spTree = parsed?.sld?.cSld?.spTree ?? {};
    const shapes = asArray(spTree.sp);
    const paragraphs: string[] = [];

    for (const sp of shapes) {
      const txBody = (sp as Record<string, unknown>).txBody as Record<string, unknown> | undefined;
      if (!txBody) continue;
      for (const p of asArray(txBody.p)) {
        const text = collectXmlText(p).replace(/\s+/g, ' ').trim();
        if (text) paragraphs.push(text);
      }
    }

    // Also extract PowerPoint native tables (graphicFrame -> graphic -> graphicData -> tbl)
    for (const gf of asArray(spTree.graphicFrame)) {
      const tbl = (gf as Record<string, Record<string, Record<string, unknown>>>)?.graphic?.graphicData?.tbl as
        | Record<string, unknown>
        | undefined;
      if (!tbl) continue;
      const tblRows: string[][] = [];
      for (const tr of asArray(tbl.tr)) {
        const rowCells = asArray((tr as Record<string, unknown>).tc).map((tc) =>
          collectXmlText((tc as Record<string, unknown>).txBody).replace(/\s+/g, ' ').trim()
        );
        if (rowCells.some(Boolean)) tblRows.push(rowCells);
      }
      if (tblRows.length > 0) {
        tables.push({ name: `Slide ${i + 1} Table`, rows: tblRows });
      }
    }

    const slideTitle = paragraphs[0] ?? `Slide ${i + 1}`;
    const bodyParas = paragraphs.slice(1);
    sections.push({
      heading: `Slide ${i + 1}: ${slideTitle}`,
      paragraphs: bodyParas.length > 0 ? bodyParas : [slideTitle],
    });
    slideSummaryRows.push([`Slide ${i + 1}`, slideTitle, bodyParas.join(' • ') || slideTitle]);
    rawChunks.push(`Slide ${i + 1}: ${slideTitle}\n${bodyParas.map((b) => `  - ${b}`).join('\n')}`);
  }

  tables.unshift({ name: 'Slides Overview', rows: slideSummaryRows });

  return {
    title: baseTitle,
    sections: sections.length > 0 ? sections : [{ heading: baseTitle, paragraphs: ['(Empty presentation)'] }],
    tables,
    rawText: rawChunks.join('\n\n'),
  };
}

async function parsePdf(buffer: Buffer, baseTitle: string): Promise<ParsedDocument> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pdf = await loadingTask.promise;
  const pageTexts: string[] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const linesByY = new Map<number, Array<{ x: number; str: string }>>();
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5] / 4) * 4;
      const x = item.transform[4];
      const arr = linesByY.get(y) ?? [];
      arr.push({ x, str: item.str });
      linesByY.set(y, arr);
    }
    const sortedY = Array.from(linesByY.keys()).sort((a, b) => b - a);
    const pageLines = sortedY.map((y) =>
      linesByY
        .get(y)!
        .sort((a, b) => a.x - b.x)
        .map((i) => i.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    pageTexts.push(pageLines.join('\n'));
  }

  const rawText = pageTexts.join('\n\n').trim();
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const sections: ParsedSection[] = [];
  let current: ParsedSection = { heading: baseTitle, paragraphs: [] };
  for (const line of lines) {
    if (line.length < 60 && /^[A-Z0-9][A-Za-z0-9\s\-:&]+$/.test(line) && current.paragraphs.length >= 2) {
      sections.push(current);
      current = { heading: line, paragraphs: [] };
    } else {
      current.paragraphs.push(line);
    }
  }
  if (current.paragraphs.length > 0 || sections.length === 0) sections.push(current);

  const rows: string[][] = [['Line', 'Text']];
  lines.forEach((l, idx) => rows.push([String(idx + 1), l]));

  return {
    title: baseTitle,
    sections,
    tables: [{ name: 'PDF Extracted Text', rows }],
    rawText,
  };
}

function parsePlainText(buffer: Buffer, ext: string, baseTitle: string): ParsedDocument {
  let rawText = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (ext === 'html' || ext === 'htm') {
    rawText = rawText
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
      .replace(/<td[^>]*>/gi, '\t')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim();
  }

  if (ext === 'csv') {
    const rows = parseCsvLines(rawText);
    return {
      title: baseTitle,
      sections: [{ heading: baseTitle, paragraphs: rows.map((r) => r.join(' | ')) }],
      tables: [{ name: 'CSV Data', rows }],
      rawText,
    };
  }

  const lines = rawText.split(/\r?\n/);
  const sections: ParsedSection[] = [];
  let current: ParsedSection = { heading: baseTitle, paragraphs: [] };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (current.paragraphs.length > 0) sections.push(current);
      current = { heading: line.replace(/^#+\s*/, ''), paragraphs: [] };
    } else {
      current.paragraphs.push(line);
    }
  }
  if (current.paragraphs.length > 0 || sections.length === 0) sections.push(current);

  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  const looksDelimited = nonEmpty.length > 0 && nonEmpty.slice(0, 5).every((l) => l.includes(',') || l.includes('\t') || l.includes('|'));
  const tableRows = looksDelimited
    ? nonEmpty.map((l) => l.split(/[\t,|]/).map((c) => c.trim()))
    : [['Line #', 'Text'], ...nonEmpty.map((l, idx) => [String(idx + 1), l])];

  return {
    title: baseTitle,
    sections,
    tables: [{ name: 'Data', rows: tableRows }],
    rawText,
  };
}

async function buildDocx(docData: ParsedDocument): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];

  children.push(
    new Paragraph({
      text: docData.title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 240 },
    })
  );

  for (const sec of docData.sections) {
    if (sec.heading) {
      children.push(
        new Paragraph({
          text: sec.heading,
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 200, after: 120 },
        })
      );
    }
    for (const para of sec.paragraphs) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: para, size: 22 })],
          spacing: { after: 100 },
        })
      );
    }
  }

  for (const tbl of docData.tables) {
    if (tbl.rows.length === 0) continue;
    children.push(
      new Paragraph({
        text: tbl.name,
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 120 },
      })
    );

    const maxCols = Math.max(...tbl.rows.map((r) => r.length), 1);
    const tableRows = tbl.rows.slice(0, 500).map((row, rowIndex) => {
      const cells: TableCell[] = [];
      for (let c = 0; c < maxCols; c++) {
        const val = row[c] ?? '';
        cells.push(
          new TableCell({
            shading:
              rowIndex === 0
                ? { type: ShadingType.CLEAR, color: 'auto', fill: '1E293B' }
                : rowIndex % 2 === 1
                ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F8FAFC' }
                : undefined,
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: val,
                    bold: rowIndex === 0,
                    color: rowIndex === 0 ? 'FFFFFF' : '0F172A',
                    size: 20,
                  }),
                ],
              }),
            ],
          })
        );
      }
      return new TableRow({ children: cells });
    });

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
          insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
        },
        rows: tableRows,
      })
    );
  }

  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}

async function buildXlsx(docData: ParsedDocument): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FluxCompress';
  wb.created = new Date();

  const tablesToWrite =
    docData.tables.length > 0
      ? docData.tables
      : [
          {
            name: 'Content',
            rows: [
              ['Section', 'Text'],
              ...docData.sections.flatMap((s) => s.paragraphs.map((p) => [s.heading ?? docData.title, p])),
            ],
          },
        ];

  const usedNames = new Set<string>();
  tablesToWrite.forEach((tbl, idx) => {
    let sheetName = (tbl.name || `Sheet ${idx + 1}`).replace(/[\\/?*[\]:]/g, '').slice(0, 28) || `Sheet ${idx + 1}`;
    while (usedNames.has(sheetName)) {
      sheetName = `${sheetName.slice(0, 24)}_${idx + 1}`;
    }
    usedNames.add(sheetName);

    const sheet = wb.addWorksheet(sheetName);
    tbl.rows.forEach((r, rIdx) => {
      const row = sheet.addRow(r);
      if (rIdx === 0) {
        row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
      } else if (rIdx % 2 === 1) {
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      row.alignment = { vertical: 'top', wrapText: true };
    });

    sheet.columns.forEach((col) => {
      let maxLen = 14;
      col.eachCell?.({ includeEmpty: false }, (cell) => {
        const len = String(cell.value ?? '').length;
        if (len > maxLen) maxLen = Math.min(54, len + 4);
      });
      col.width = maxLen;
    });
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

async function buildPptx(docData: ParsedDocument): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.title = docData.title;

  const cover = pptx.addSlide();
  cover.background = { color: '0F172A' };
  cover.addText(docData.title, {
    x: 0.8,
    y: 2.0,
    w: 8.4,
    h: 1.4,
    fontSize: 34,
    bold: true,
    color: 'F8FAFC',
  });
  cover.addText('Converted & Compressed with FluxCompress', {
    x: 0.8,
    y: 3.5,
    w: 8.4,
    h: 0.6,
    fontSize: 16,
    color: '818CF8',
  });

  for (const sec of docData.sections) {
    const chunks: string[][] = [];
    for (let i = 0; i < sec.paragraphs.length; i += 6) {
      chunks.push(sec.paragraphs.slice(i, i + 6));
    }
    if (chunks.length === 0) chunks.push(['']);

    chunks.forEach((chunk, partIdx) => {
      const slide = pptx.addSlide();
      slide.background = { color: '0F172A' };
      const titleText =
        chunks.length > 1
          ? `${sec.heading ?? docData.title} (${partIdx + 1}/${chunks.length})`
          : sec.heading ?? docData.title;

      slide.addText(titleText, {
        x: 0.6,
        y: 0.4,
        w: 8.8,
        h: 0.7,
        fontSize: 22,
        bold: true,
        color: 'A5B4FC',
      });

      const bullets = chunk
        .filter(Boolean)
        .map((line) => ({ text: line.slice(0, 260), options: { bullet: true, color: 'E2E8F0', fontSize: 14, breakLine: true } }));

      if (bullets.length > 0) {
        slide.addText(bullets, { x: 0.6, y: 1.25, w: 8.8, h: 3.9, valign: 'top' });
      }
    });
  }

  for (const tbl of docData.tables) {
    if (tbl.rows.length <= 1) continue;
    const header = tbl.rows[0];
    const dataRows = tbl.rows.slice(1);
    for (let i = 0; i < dataRows.length; i += 8) {
      const slice = [header, ...dataRows.slice(i, i + 8)];
      const slide = pptx.addSlide();
      slide.background = { color: '0F172A' };
      slide.addText(`${tbl.name}${dataRows.length > 8 ? ` (Rows ${i + 1}-${Math.min(i + 8, dataRows.length)})` : ''}`, {
        x: 0.6,
        y: 0.35,
        w: 8.8,
        h: 0.6,
        fontSize: 20,
        bold: true,
        color: '38BDF8',
      });

      const pptxRows = slice.map((r, rIdx) =>
        r.slice(0, 10).map((cell) => ({
          text: String(cell ?? '').slice(0, 120),
          options: {
            fill: { color: rIdx === 0 ? '312E81' : rIdx % 2 === 1 ? '1E293B' : '0F172A' },
            color: rIdx === 0 ? 'FFFFFF' : 'E2E8F0',
            bold: rIdx === 0,
            fontSize: r.length > 7 ? 9 : 11,
          },
        }))
      );
      slide.addTable(pptxRows, { x: 0.5, y: 1.1, w: 9.0, border: { pt: 0.5, color: '334155' } });
    }
  }

  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}

async function buildPdf(docData: ParsedDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4', compress: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0F172A').text(docData.title);
    doc.moveDown(0.75);

    for (const sec of docData.sections) {
      if (sec.heading) {
        doc.font('Helvetica-Bold').fontSize(13).fillColor('#312E81').text(sec.heading);
        doc.moveDown(0.35);
      }
      doc.font('Helvetica').fontSize(10.5).fillColor('#1E293B');
      for (const p of sec.paragraphs) {
        doc.text(p, { lineGap: 3 });
        doc.moveDown(0.25);
      }
      doc.moveDown(0.4);
    }

    // Render structured tables cleanly into PDF pages
    for (const tbl of docData.tables) {
      if (tbl.rows.length === 0) continue;
      if (doc.y > 680) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#1E293B').text(tbl.name);
      doc.moveDown(0.35);

      const maxCols = Math.min(6, Math.max(...tbl.rows.map((r) => r.length), 1));
      const usableW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const colW = usableW / maxCols;

      for (let rIdx = 0; rIdx < Math.min(tbl.rows.length, 250); rIdx++) {
        const row = tbl.rows[rIdx];
        const rowHeight = 20;
        if (doc.y + rowHeight > doc.page.height - doc.page.margins.bottom) {
          doc.addPage();
        }
        const startY = doc.y;
        const startX = doc.page.margins.left;

        for (let c = 0; c < maxCols; c++) {
          const x = startX + c * colW;
          doc.save();
          if (rIdx === 0) {
            doc.rect(x, startY, colW, rowHeight).fill('#312E81');
          } else if (rIdx % 2 === 1) {
            doc.rect(x, startY, colW, rowHeight).fill('#F8FAFC');
          }
          doc.rect(x, startY, colW, rowHeight).stroke('#CBD5E1');
          doc.restore();

          const cellText = String(row[c] ?? '').slice(0, 42);
          doc
            .font(rIdx === 0 ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8.5)
            .fillColor(rIdx === 0 ? '#FFFFFF' : '#0F172A')
            .text(cellText, x + 4, startY + 5, { width: colW - 8, height: rowHeight - 6, ellipsis: true });
        }
        doc.y = startY + rowHeight;
      }
      doc.moveDown(0.6);
    }

    doc.end();
  });
}

function buildCsv(docData: ParsedDocument): Buffer {
  const table = docData.tables[0];
  const rows =
    table && table.rows.length > 0
      ? table.rows
      : [['Section', 'Content'], ...docData.sections.flatMap((s) => s.paragraphs.map((p) => [s.heading ?? docData.title, p]))];

  const csv = rows
    .map((r) =>
      r
        .map((cell) => {
          const s = String(cell ?? '');
          return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(',')
    )
    .join('\r\n');
  return Buffer.from(csv, 'utf8');
}

function buildTxt(docData: ParsedDocument): Buffer {
  const parts: string[] = [docData.title, '='.repeat(Math.min(60, docData.title.length)), ''];
  for (const sec of docData.sections) {
    if (sec.heading) {
      parts.push(sec.heading);
      parts.push('-'.repeat(Math.min(48, sec.heading.length)));
    }
    for (const p of sec.paragraphs) parts.push(p);
    parts.push('');
  }
  return Buffer.from(parts.join('\n').trim() + '\n', 'utf8');
}

function buildMarkdown(docData: ParsedDocument): Buffer {
  const parts: string[] = [`# ${docData.title}`, ''];
  for (const sec of docData.sections) {
    if (sec.heading) parts.push(`## ${sec.heading}`, '');
    for (const p of sec.paragraphs) parts.push(p, '');
  }
  for (const tbl of docData.tables) {
    if (tbl.rows.length === 0) continue;
    parts.push(`### ${tbl.name}`, '');
    const header = tbl.rows[0];
    parts.push(`| ${header.join(' | ')} |`);
    parts.push(`| ${header.map(() => '---').join(' | ')} |`);
    for (const row of tbl.rows.slice(1, 200)) {
      parts.push(`| ${row.join(' | ')} |`);
    }
    parts.push('');
  }
  return Buffer.from(parts.join('\n'), 'utf8');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildHtml(docData: ParsedDocument): Buffer {
  const sectionsHtml = docData.sections
    .map(
      (s) =>
        `<section>${s.heading ? `<h2>${escapeHtml(s.heading)}</h2>` : ''}${s.paragraphs
          .map((p) => `<p>${escapeHtml(p)}</p>`)
          .join('')}</section>`
    )
    .join('\n');

  const tablesHtml = docData.tables
    .filter((t) => t.rows.length > 0)
    .map((t) => {
      const [head, ...body] = t.rows.slice(0, 300);
      return `<h3>${escapeHtml(t.name)}</h3><table><thead><tr>${head
        .map((c) => `<th>${escapeHtml(c)}</th>`)
        .join('')}</tr></thead><tbody>${body
        .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(docData.title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#0f172a}table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid #cbd5e1;padding:0.5rem 0.75rem;text-align:left}th{background:#1e293b;color:#fff}</style>
</head>
<body><h1>${escapeHtml(docData.title)}</h1>${sectionsHtml}${tablesHtml}</body></html>`;
  return Buffer.from(html, 'utf8');
}

/**
 * Loads OOXML ZIP once, extracts embedded media buffers once, and optimizes media in parallel
 * across at most 3 fast quality passes while leaving all XML text & styling 100% lossless.
 */
async function compressOoxmlToTarget(
  ooxmlBuffer: Buffer,
  targetBytes: number,
  onProgress?: (pct: number, stage: string) => void
): Promise<{ buffer: Buffer; qualityScore: number }> {
  const zip = await JSZip.loadAsync(ooxmlBuffer);
  const mediaNames = Object.keys(zip.files).filter((f) =>
    /(^|\/)media\/.*\.(png|jpe?g|webp|tiff?)$/i.test(f)
  );

  const losslessRepack = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });

  if (losslessRepack.length <= targetBytes || mediaNames.length === 0) {
    return { buffer: losslessRepack, qualityScore: 99 };
  }

  // Extract media buffers once
  const originalMedia = await Promise.all(
    mediaNames.map(async (name) => ({
      name,
      ext: path.extname(name).toLowerCase(),
      buf: await zip.file(name)!.async('nodebuffer'),
    }))
  );

  const tryQualityAndScale = async (q: number, scale = 1): Promise<Buffer> => {
    await Promise.all(
      originalMedia.map(async (item) => {
        try {
          let pipe = sharp(item.buf);
          if (scale < 0.99) {
            const meta = await pipe.metadata();
            if (meta.width && meta.height) {
              pipe = pipe.resize(
                Math.max(48, Math.round(meta.width * scale)),
                Math.max(48, Math.round(meta.height * scale)),
                { kernel: 'lanczos3', withoutEnlargement: true }
              );
            }
          }
          const optimized =
            item.ext === '.png'
              ? await pipe.png({ compressionLevel: 9, palette: true, quality: q, colours: 256, effort: 3 }).toBuffer()
              : await pipe.jpeg({ quality: q, mozjpeg: true }).toBuffer();
          zip.file(item.name, optimized.length < item.buf.length ? optimized : item.buf);
        } catch {
          zip.file(item.name, item.buf);
        }
      })
    );
    return zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
  };

  let bestBuffer = losslessRepack;
  let bestQ = 99;
  let lo = 58;
  let hi = 92;

  for (let step = 0; step < 3; step++) {
    const mid = step === 0 ? 84 : Math.round((lo + hi) / 2);
    onProgress?.(52 + step * 10, `Compressing embedded media in parallel (Q${mid})`);
    const candidate = await tryQualityAndScale(mid, 1);
    if (candidate.length <= targetBytes) {
      bestBuffer = candidate;
      bestQ = mid;
      lo = mid + 1;
    } else {
      if (candidate.length < bestBuffer.length) {
        bestBuffer = candidate;
        bestQ = mid;
      }
      hi = mid - 1;
    }
    if (lo > hi) break;
  }

  // If quality compression alone couldn't reach targetBytes, smart-scale oversized embedded images
  if (bestBuffer.length > targetBytes) {
    for (const scale of [0.75, 0.55, 0.38, 0.25]) {
      onProgress?.(85, `Scaling embedded media (${Math.round(scale * 100)}%) to hit target size`);
      const candidate = await tryQualityAndScale(76, scale);
      if (candidate.length < bestBuffer.length) {
        bestBuffer = candidate;
        bestQ = 76;
      }
      if (candidate.length <= targetBytes) break;
    }
  }

  return { buffer: bestBuffer, qualityScore: bestQ };
}

async function compressPdfToTarget(
  inputBuffer: Buffer,
  targetBytes: number,
  onProgress?: (pct: number, stage: string) => void
): Promise<{ buffer: Buffer; pageCount: number; qualityScore: number }> {
  const pdfDoc = await PDFLibDocument.load(inputBuffer, { ignoreEncryption: true });
  const pageCount = pdfDoc.getPageCount();
  const baseBytes = Buffer.from(await pdfDoc.save({ useObjectStreams: true }));

  if (baseBytes.length <= targetBytes) {
    return { buffer: baseBytes, pageCount, qualityScore: 99 };
  }

  // Collect DCTDecode (JPEG) image streams so we can re-encode without losing vector text
  const jpegObjects: Array<{ stream: PDFRawStream; raw: Buffer; width: number; height: number }> = [];
  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = obj.dict.get(PDFName.of('Subtype'));
    const filter = obj.dict.get(PDFName.of('Filter'));
    if (subtype === PDFName.of('Image') && filter === PDFName.of('DCTDecode')) {
      const wNum = Number(obj.dict.get(PDFName.of('Width'))?.toString() || 0);
      const hNum = Number(obj.dict.get(PDFName.of('Height'))?.toString() || 0);
      jpegObjects.push({
        stream: obj,
        raw: Buffer.from(obj.contents),
        width: wNum,
        height: hNum,
      });
    }
  }

  if (jpegObjects.length === 0) {
    return { buffer: baseBytes, pageCount, qualityScore: 99 };
  }

  let bestBuf = baseBytes;
  let bestQ = 95;
  for (const [q, scale] of [
    [78, 1],
    [65, 0.8],
    [60, 0.55],
  ] as const) {
    onProgress?.(60, `Compressing PDF embedded images (Q${q})`);
    await Promise.all(
      jpegObjects.map(async (item) => {
        try {
          let pipe = sharp(item.raw);
          if (scale < 0.99 && item.width > 120 && item.height > 120) {
            const nw = Math.max(64, Math.round(item.width * scale));
            const nh = Math.max(64, Math.round(item.height * scale));
            pipe = pipe.resize(nw, nh, { kernel: 'lanczos3' });
            item.stream.dict.set(PDFName.of('Width'), pdfDoc.context.obj(nw));
            item.stream.dict.set(PDFName.of('Height'), pdfDoc.context.obj(nh));
          }
          const reencoded = await pipe.jpeg({ quality: q, mozjpeg: true }).toBuffer();
          if (reencoded.length < item.stream.contents.length) {
            (item.stream as unknown as { contents: Uint8Array }).contents = reencoded;
            item.stream.dict.set(PDFName.of('Length'), pdfDoc.context.obj(reencoded.length));
          }
        } catch {
          // Leave unreadable stream untouched
        }
      })
    );
    const candidate = Buffer.from(await pdfDoc.save({ useObjectStreams: true }));
    if (candidate.length < bestBuf.length) {
      bestBuf = candidate;
      bestQ = q;
    }
    if (candidate.length <= targetBytes) break;
  }

  return { buffer: bestBuf, pageCount, qualityScore: bestQ };
}

export async function convertAndCompressDocument(opts: DocumentCompressOptions): Promise<ConversionResult> {
  const { inputBuffer, originalName, targetFormat, internalMinKB, onProgress } = opts;
  const floorKB = internalMinKB && internalMinKB > 0 ? Math.min(MIN_TARGET_KB, internalMinKB) : MIN_TARGET_KB;
  const safeTargetKB = Math.max(floorKB, opts.targetKB);
  const targetBytes = safeTargetKB * 1024;
  const inputExt = path.extname(originalName).toLowerCase().replace(/^\./, '');
  const baseTitle = path.basename(originalName, path.extname(originalName)) || 'Document';

  onProgress?.(15, `Reading ${inputExt.toUpperCase()} structure`);

  if (
    inputExt === targetFormat &&
    (targetFormat === 'docx' || targetFormat === 'xlsx' || targetFormat === 'pptx')
  ) {
    onProgress?.(40, 'Compressing OOXML package losslessly');
    const compressed = await compressOoxmlToTarget(inputBuffer, targetBytes, onProgress);
    onProgress?.(100, 'Complete');
    return {
      buffer: compressed.buffer,
      mimeType: getMimeType(targetFormat),
      outputExt: targetFormat,
      originalSize: inputBuffer.length,
      outputSize: compressed.buffer.length,
      qualityScore: compressed.qualityScore,
      note: `Compressed ${targetFormat.toUpperCase()} while preserving 100% text, styles, and layout.`,
      meta: { losslessText: true },
    };
  }

  if (inputExt === 'pdf' && targetFormat === 'pdf') {
    onProgress?.(45, 'Optimizing PDF object streams & images');
    const pdfRes = await compressPdfToTarget(inputBuffer, targetBytes, onProgress);
    onProgress?.(100, 'Complete');
    return {
      buffer: pdfRes.buffer,
      mimeType: getMimeType('pdf'),
      outputExt: 'pdf',
      originalSize: inputBuffer.length,
      outputSize: pdfRes.buffer.length,
      qualityScore: pdfRes.qualityScore,
      note: `Optimized PDF (${(pdfRes.buffer.length / 1024).toFixed(1)} KB) while preserving crisp vector text.`,
      meta: { pageCount: pdfRes.pageCount },
    };
  }

  let parsed: ParsedDocument;
  if (inputExt === 'docx') {
    parsed = await parseDocx(inputBuffer, baseTitle);
  } else if (inputExt === 'xlsx' || inputExt === 'xls') {
    parsed = await parseXlsx(inputBuffer, baseTitle);
  } else if (inputExt === 'pptx') {
    parsed = await parsePptx(inputBuffer, baseTitle);
  } else if (inputExt === 'pdf') {
    parsed = await parsePdf(inputBuffer, baseTitle);
  } else {
    parsed = parsePlainText(inputBuffer, inputExt, baseTitle);
  }

  onProgress?.(55, `Converting to ${targetFormat.toUpperCase()}`);

  let outBuffer: Buffer;
  switch (targetFormat) {
    case 'docx':
      outBuffer = await buildDocx(parsed);
      break;
    case 'xlsx':
      outBuffer = await buildXlsx(parsed);
      break;
    case 'pptx':
      outBuffer = await buildPptx(parsed);
      break;
    case 'pdf':
      outBuffer = await buildPdf(parsed);
      break;
    case 'csv':
      outBuffer = buildCsv(parsed);
      break;
    case 'txt':
      outBuffer = buildTxt(parsed);
      break;
    case 'md':
      outBuffer = buildMarkdown(parsed);
      break;
    case 'html':
      outBuffer = buildHtml(parsed);
      break;
  }

  if ((targetFormat === 'docx' || targetFormat === 'xlsx' || targetFormat === 'pptx') && outBuffer.length > targetBytes) {
    const compressed = await compressOoxmlToTarget(outBuffer, targetBytes, onProgress);
    outBuffer = compressed.buffer;
  }

  onProgress?.(100, 'Complete');
  return {
    buffer: outBuffer,
    mimeType: getMimeType(targetFormat),
    outputExt: targetFormat,
    originalSize: inputBuffer.length,
    outputSize: outBuffer.length,
    qualityScore: 99,
    note: `Converted ${inputExt.toUpperCase()} → ${targetFormat.toUpperCase()} cleanly (${(outBuffer.length / 1024).toFixed(1)} KB).`,
    meta: {
      sections: parsed.sections.length,
      tables: parsed.tables.length,
    },
  };
}

export interface A5PdfLineItem {
  description: string;
  quantity?: number;
  unitPrice?: number;
  total: number;
}

export interface A5PdfRow {
  label: string;
  value: string;
}

export interface A5PdfDocument {
  kind: 'REÇU' | 'DEVIS' | 'FACTURE';
  title: string;
  reference: string;
  date: string;
  status?: string;
  issuerName?: string;
  issuerDetails?: string[];
  recipientName?: string;
  recipientDetails?: string[];
  rows?: A5PdfRow[];
  items?: A5PdfLineItem[];
  totalLabel?: string;
  totalValue?: string;
  footer?: string;
}

const PAGE_WIDTH = 419.53;
const PAGE_HEIGHT = 595.28;
const MARGIN = 34;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86,
  '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c,
  'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
  'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

function pdfHex(value: string): string {
  const bytes: number[] = [];
  for (const char of value) {
    const code = char.codePointAt(0) ?? 63;
    const byte = code <= 0xff ? code : WIN_ANSI[char] ?? 63;
    bytes.push(byte);
  }
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function safeFilename(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 72) || 'document';
}

function wrap(value: string, maxChars: number): string[] {
  const words = String(value ?? '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? line + ' ' + word : word;
    if (candidate.length > maxChars && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function text(x: number, y: number, value: string, size = 9, bold = false, color = '172A3A'): string {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  return `BT /F${bold ? 2 : 1} ${size} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm <${pdfHex(value)}> Tj ET\n`;
}

function line(x1: number, y1: number, x2: number, y2: number, color = 'E4E7EC', width = 0.7): string {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  return `${width} w ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S\n`;
}

function moneyRows(doc: A5PdfDocument): A5PdfRow[] {
  return doc.rows ?? [];
}

export function buildA5Pdf(document: A5PdfDocument): Uint8Array {
  const items = document.items ?? [];
  const rows = moneyRows(document);
  const itemChunks: A5PdfLineItem[][] = [];
  const chunkSize = 9;
  if (items.length) {
    for (let i = 0; i < items.length; i += chunkSize) itemChunks.push(items.slice(i, i + chunkSize));
  } else {
    itemChunks.push([]);
  }

  const pages: string[] = [];
  let currentRows = rows;
  for (let pageIndex = 0; pageIndex < itemChunks.length; pageIndex += 1) {
    const pageItems = itemChunks[pageIndex];
    let stream = '';
    stream += text(MARGIN, 558, 'NKA WARI', 15, true, '172A3A');
    stream += text(PAGE_WIDTH - MARGIN - 104, 560, 'DOCUMENT FINANCIER', 7, true, '208AAE');
    stream += line(MARGIN, 547, PAGE_WIDTH - MARGIN, 547, 'B9314F', 1.8);
    stream += text(MARGIN, 518, document.title.toUpperCase(), 16, true, '172A3A');
    stream += text(MARGIN, 500, `${document.kind}  ·  ${document.reference}`, 8, true, '208AAE');
    stream += text(MARGIN, 484, `Date : ${document.date}${document.status ? '  ·  Statut : ' + document.status : ''}`, 8, false, '667085');

    let y = 458;
    if (document.issuerName || document.recipientName) {
      stream += text(MARGIN, y, 'ÉMETTEUR', 7, true, '667085');
      stream += text(PAGE_WIDTH / 2 + 8, y, 'DESTINATAIRE', 7, true, '667085');
      y -= 15;
      if (document.issuerName) stream += text(MARGIN, y, document.issuerName, 9, true);
      if (document.recipientName) stream += text(PAGE_WIDTH / 2 + 8, y, document.recipientName, 9, true);
      y -= 13;
      const issuerLines = (document.issuerDetails ?? []).flatMap((v) => wrap(v, 36)).slice(0, 3);
      const recipientLines = (document.recipientDetails ?? []).flatMap((v) => wrap(v, 36)).slice(0, 3);
      for (let i = 0; i < Math.max(issuerLines.length, recipientLines.length); i += 1) {
        if (issuerLines[i]) stream += text(MARGIN, y, issuerLines[i], 7, false, '667085');
        if (recipientLines[i]) stream += text(PAGE_WIDTH / 2 + 8, y, recipientLines[i], 7, false, '667085');
        y -= 11;
      }
      y -= 8;
      stream += line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
      y -= 20;
    }

    if (currentRows.length && pageIndex === 0) {
      stream += text(MARGIN, y, 'DÉTAILS', 8, true, '667085');
      y -= 16;
      for (const row of currentRows) {
        const labelLines = wrap(row.label, 34);
        const valueLines = wrap(row.value, 24);
        const count = Math.max(labelLines.length, valueLines.length);
        for (let i = 0; i < count; i += 1) {
          if (labelLines[i]) stream += text(MARGIN, y, labelLines[i], 8, false, '667085');
          if (valueLines[i]) stream += text(PAGE_WIDTH - MARGIN - 125, y, valueLines[i], 8, true, '172A3A');
          y -= 12;
        }
        y -= 3;
      }
      y -= 7;
      stream += line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
      y -= 20;
    }

    if (pageItems.length) {
      stream += text(MARGIN, y, 'PRESTATIONS / ARTICLES', 8, true, '667085');
      y -= 17;
      stream += text(MARGIN, y, 'DÉSIGNATION', 7, true, '667085');
      stream += text(PAGE_WIDTH - MARGIN - 128, y, 'QTÉ', 7, true, '667085');
      stream += text(PAGE_WIDTH - MARGIN - 90, y, 'PRIX UNIT.', 7, true, '667085');
      stream += text(PAGE_WIDTH - MARGIN - 2, y, 'TOTAL', 7, true, '667085');
      y -= 9;
      stream += line(MARGIN, y, PAGE_WIDTH - MARGIN, y);
      y -= 16;
      for (const item of pageItems) {
        const desc = wrap(item.description, 34);
        stream += text(MARGIN, y, desc[0] ?? '', 8, true);
        if (item.quantity !== undefined) stream += text(PAGE_WIDTH - MARGIN - 128, y, String(item.quantity), 8);
        if (item.unitPrice !== undefined) stream += text(PAGE_WIDTH - MARGIN - 90, y, item.unitPrice.toLocaleString('fr-FR'), 7);
        stream += text(PAGE_WIDTH - MARGIN - 2, y, item.total.toLocaleString('fr-FR'), 7, true);
        y -= 12;
        for (const extra of desc.slice(1)) {
          stream += text(MARGIN, y, extra, 7, false, '667085');
          y -= 10;
        }
        stream += line(MARGIN, y + 4, PAGE_WIDTH - MARGIN, y + 4, 'EEF1F4', 0.4);
      }
      y -= 4;
    }

    if (document.totalValue && pageIndex === itemChunks.length - 1) {
      stream += line(PAGE_WIDTH - MARGIN - 150, y, PAGE_WIDTH - MARGIN, y, 'B9314F', 1);
      y -= 21;
      stream += text(PAGE_WIDTH - MARGIN - 150, y, document.totalLabel ?? 'TOTAL', 9, true);
      stream += text(PAGE_WIDTH - MARGIN - 2, y, document.totalValue, 11, true, 'B9314F');
      y -= 28;
    }

    if (pageIndex === itemChunks.length - 1) {
      stream += line(MARGIN, 54, PAGE_WIDTH - MARGIN, 54);
      stream += text(MARGIN, 39, document.footer ?? 'Document généré par Nka Wari.', 7, false, '667085');
      stream += text(PAGE_WIDTH - MARGIN - 78, 39, 'A5 · NKA WARI', 7, true, '208AAE');
    } else {
      stream += text(MARGIN, 39, 'NKA WARI · SUITE DU DOCUMENT', 7, false, '667085');
    }
    pages.push(stream);
    currentRows = [];
  }

  const objects: string[] = [];
  const pageObjectIds: number[] = [];
  const contentObjectIds: number[] = [];
  const firstPageObjectId = 5;
  for (let i = 0; i < pages.length; i += 1) {
    pageObjectIds.push(firstPageObjectId + i * 2);
    contentObjectIds.push(firstPageObjectId + i * 2 + 1);
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => id + ' 0 R').join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  for (let i = 0; i < pages.length; i += 1) {
    const pageId = pageObjectIds[i];
    const contentId = contentObjectIds[i];
    const stream = pages[i];
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}endstream`;
  }

  let pdf = '%PDF-1.4\n%NkaWariA5\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Uint8Array.from(pdf, (char) => char.charCodeAt(0));
}

export function downloadA5Pdf(document: A5PdfDocument, filename: string): void {
  const bytes = buildA5Pdf(document);
  const ownedBytes = new Uint8Array(bytes.length);
  ownedBytes.set(bytes);
  const blob = new Blob([ownedBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  link.href = url;
  link.download = safeFilename(filename) + '.pdf';
  link.click();
  URL.revokeObjectURL(url);
}

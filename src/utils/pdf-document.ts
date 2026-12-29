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
  totalColor?: 'income' | 'expense' | 'neutral';
  footer?: string;
}

const PAGE_WIDTH = 419.53;
const PAGE_HEIGHT = 595.28;
const MARGIN = 32;
const RIGHT = PAGE_WIDTH - MARGIN;
const CONTENT_WIDTH = RIGHT - MARGIN;
const CONTENT_FLOOR = 64;
const NAVY = '172A3A';
const DEEP_NAVY = '0D2149';
const MUTED = '667085';
const ACCENT = '208AAE';
const BURGUNDY = 'B9314F';
const INCOME = '16803C';
const EXPENSE = 'B9314F';
const PALE = 'F4F7FA';
const BORDER = 'E4E7EC';
const WHITE = 'FFFFFF';

const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86,
  '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c,
  'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
  'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

function normalizePdfText(value: string): string {
  return String(value ?? '')
    .replace(/[\u202F\u00A0]/g, ' ')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function pdfHex(value: string): string {
  const bytes: number[] = [];
  for (const char of normalizePdfText(value)) {
    const code = char.codePointAt(0) ?? 63;
    bytes.push(code <= 0xff ? code : WIN_ANSI[char] ?? 63);
  }
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function safeFilename(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 72) || 'document';
}

function wrap(value: string, maxChars: number): string[] {
  const words = normalizePdfText(value).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (word.length > maxChars) {
      if (current) { lines.push(current); current = ''; }
      for (let i = 0; i < word.length; i += maxChars) lines.push(word.slice(i, i + maxChars));
      continue;
    }
    const candidate = current ? current + ' ' + word : word;
    if (candidate.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else current = candidate;
  }
  if (current) lines.push(current);
  return lines;
}

function colorParts(color: string): [number, number, number] {
  return [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function text(x: number, y: number, value: string, size = 9, bold = false, color = NAVY): string {
  const [r, g, b] = colorParts(color);
  return `BT /F${bold ? 2 : 1} ${size} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm <${pdfHex(value)}> Tj ET\n`;
}

function estimatedWidth(value: string, size: number, bold: boolean): number {
  return normalizePdfText(value).length * size * (bold ? 0.56 : 0.52);
}

function rightText(right: number, y: number, value: string, size = 8, bold = false, color = NAVY): string {
  return text(Math.max(MARGIN, right - estimatedWidth(value, size, bold)), y, value, size, bold, color);
}

function line(x1: number, y1: number, x2: number, y2: number, color = BORDER, width = 0.7): string {
  const [r, g, b] = colorParts(color);
  return `${width} w ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S\n`;
}

function fillRect(x: number, y: number, width: number, height: number, color: string): string {
  const [r, g, b] = colorParts(color);
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f\n`;
}

function money(value: number): string {
  return Number.isFinite(value) ? Math.round(value).toLocaleString('fr-FR').replace(/[\u202F\u00A0]/g, ' ') : '—';
}

export function buildA5Pdf(document: A5PdfDocument): Uint8Array {
  const pages: string[] = [];
  let stream = '';
  let y = 0;

  const startPage = (continuation: boolean) => {
    stream = '';
    // Print-first header: white paper, colored typography and a restrained rule.
    stream += text(MARGIN, 565, 'NKA WARI', 16, true, DEEP_NAVY);
    stream += rightText(RIGHT, 565, 'DOCUMENT FINANCIER', 7, true, MUTED);
    stream += line(MARGIN, 548, RIGHT, 548, BURGUNDY, 1.6);

    if (continuation) {
      stream += text(MARGIN, 523, 'SUITE DU DOCUMENT', 10, true, NAVY);
      y = 486;
    } else {
      const titleLines = wrap(document.title.toUpperCase(), 42).slice(0, 2);
      stream += text(MARGIN, 525, titleLines[0] ?? document.kind, 14, true, NAVY);
      if (titleLines[1]) stream += text(MARGIN, 508, titleLines[1], 11, true, NAVY);
      const metaY = titleLines[1] ? 491 : 504;
      stream += text(MARGIN, metaY, `${document.kind}  ·  ${document.reference}`, 7.5, true, ACCENT);
      stream += rightText(RIGHT, metaY, document.date, 7.5, false, MUTED);
      y = metaY - 22;
      if (document.status) {
        const status = normalizePdfText(document.status).toUpperCase();
        stream += text(MARGIN, y + 1, `STATUT · ${status}`, 6.5, true, BURGUNDY);
        y -= 18;
      }
    }
  };

  const finishPage = (last: boolean) => {
    stream += line(MARGIN, 48, RIGHT, 48, BORDER, 0.7);
    const footerLines = wrap(last ? (document.footer ?? 'Document généré par Nka Wari.') : 'NKA WARI · SUITE DU DOCUMENT', 78).slice(0, 2);
    stream += text(MARGIN, 33, footerLines[0] ?? '', 6.2, false, MUTED);
    if (footerLines[1]) stream += text(MARGIN, 23, footerLines[1], 6.2, false, MUTED);
    stream += rightText(RIGHT, 33, `A5 · ${pages.length + 1}`, 6.2, true, ACCENT);
    pages.push(stream);
  };

  const ensure = (height: number) => {
    if (y - height < CONTENT_FLOOR) {
      finishPage(false);
      startPage(true);
    }
  };

  const sectionTitle = (label: string) => {
    ensure(24);
    stream += text(MARGIN, y, label.toUpperCase(), 7.2, true, ACCENT);
    stream += line(MARGIN, y - 5, RIGHT, y - 5, BORDER, 0.6);
    y -= 18;
  };

  startPage(false);

  if (document.issuerName || document.recipientName) {
    sectionTitle('Parties');
    const colGap = 18;
    const colWidth = (CONTENT_WIDTH - colGap) / 2;
    const leftX = MARGIN;
    const rightX = MARGIN + colWidth + colGap;
    const issuer = [document.issuerName, ...(document.issuerDetails ?? [])].filter(Boolean) as string[];
    const recipient = [document.recipientName, ...(document.recipientDetails ?? [])].filter(Boolean) as string[];
    const leftLines = issuer.flatMap((v, i) => wrap(v, i === 0 ? 25 : 29));
    const rightLines = recipient.flatMap((v, i) => wrap(v, i === 0 ? 25 : 29));
    const count = Math.max(leftLines.length, rightLines.length);
    const cardHeight = Math.max(34, count * 11 + 20);
    ensure(cardHeight + 8);
    stream += text(leftX, y - 10, 'ÉMETTEUR', 6.2, true, ACCENT);
    stream += text(rightX + 5, y - 10, 'DESTINATAIRE', 6.2, true, ACCENT);
    stream += line(MARGIN, y - cardHeight + 5, RIGHT, y - cardHeight + 5, BORDER, 0.6);
    stream += line(MARGIN + colWidth + colGap / 2, y - 14, MARGIN + colWidth + colGap / 2, y - cardHeight + 10, BORDER, 0.6);
    for (let i = 0; i < count; i++) {
      const baseline = y - 23 - i * 11;
      if (leftLines[i]) stream += text(leftX, baseline, leftLines[i], i === 0 ? 7.6 : 6.7, i === 0, i === 0 ? NAVY : MUTED);
      if (rightLines[i]) stream += text(rightX + 5, baseline, rightLines[i], i === 0 ? 7.6 : 6.7, i === 0, i === 0 ? NAVY : MUTED);
    }
    y -= cardHeight + 12;
  }

  const rows = document.rows ?? [];
  if (rows.length) {
    sectionTitle('Détails de l’opération');
    rows.forEach((row, index) => {
      const labelLines = wrap(row.label, 24);
      const valueLines = wrap(row.value, 25);
      const count = Math.max(labelLines.length, valueLines.length);
      const rowHeight = Math.max(15, count * 8 + 5);
      ensure(rowHeight);
      labelLines.forEach((value, i) => {
        stream += text(MARGIN + 7, y - 7 - i * 8, value, 6.8, false, MUTED);
      });
      valueLines.forEach((value, i) => {
        const baseline = y - 7 - i * 8;
        // Keep every value line on the same right edge, including wrapped UUIDs
        // and long references. A fixed left origin makes multi-line values ragged.
        stream += rightText(RIGHT - 7, baseline, value, 7.1, true, NAVY);
      });
      stream += line(MARGIN, y - rowHeight + 2, RIGHT, y - rowHeight + 2, BORDER, 0.35);
      y -= rowHeight;
    });
    y -= 7;
  }

  const items = document.items ?? [];
  if (items.length) {
    sectionTitle('Articles et prestations');
    const descX = MARGIN + 7;
    const qtyRight = MARGIN + 224;
    const unitRight = MARGIN + 302;
    const totalRight = RIGHT - 7;
    ensure(25);
    stream += text(descX, y - 7, 'DÉSIGNATION', 6, true, ACCENT);
    stream += rightText(qtyRight, y - 7, 'QTÉ', 6, true, MUTED);
    stream += rightText(unitRight, y - 7, 'PRIX UNIT.', 6, true, MUTED);
    stream += rightText(totalRight, y - 7, 'TOTAL', 6, true, ACCENT);
    stream += line(MARGIN, y - 13, RIGHT, y - 13, BORDER, 0.6);
    y -= 23;
    for (const item of items) {
      const desc = wrap(item.description, 29);
      const rowHeight = Math.max(19, desc.length * 10 + 8);
      ensure(rowHeight);
      desc.forEach((value, index) => {
        stream += text(descX, y - 8 - index * 10, value, index === 0 ? 7 : 6.5, index === 0, index === 0 ? NAVY : MUTED);
      });
      if (item.quantity !== undefined) stream += rightText(qtyRight, y - 8, String(item.quantity), 6.7, false);
      if (item.unitPrice !== undefined) stream += rightText(unitRight, y - 8, money(item.unitPrice), 6.7, false);
      stream += rightText(totalRight, y - 8, money(item.total), 7, true, NAVY);
      stream += line(MARGIN, y - rowHeight + 2, RIGHT, y - rowHeight + 2, BORDER, 0.4);
      y -= rowHeight;
    }
    y -= 7;
  }

  if (document.totalValue) {
    // Reserve the complete amount panel above the footer; if it cannot fit,
    // move the whole panel to a fresh page rather than clipping its baseline.
    ensure(66);
    const totalColor = document.totalColor === 'income' ? INCOME : document.totalColor === 'expense' ? EXPENSE : NAVY;
    const panelY = y - 56;
    // No tinted panel: the total remains prominent through scale, weight and
    // semantic text color, including on a monochrome printer.
    stream += line(MARGIN, y - 8, RIGHT, y - 8, totalColor, 1.1);
    stream += text(MARGIN, y - 25, (document.totalLabel ?? 'TOTAL').toUpperCase(), 7.2, true, MUTED);
    // Important: append the amount command to the page stream. Omitting this
    // append silently removes the amount from the generated PDF.
    stream += rightText(RIGHT, y - 47, document.totalValue, 14, true, totalColor);
    stream += line(MARGIN, panelY, RIGHT, panelY, BORDER, 0.6);
    y = panelY - 13;
  }

  finishPage(true);

  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  const contentIds = pages.map((_, i) => 6 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => id + ' 0 R').join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((page, i) => {
    const pageId = pageIds[i];
    const contentId = contentIds[i];
    const encoded = new TextEncoder().encode(page);
    const binary = Array.from(encoded, (byte) => String.fromCharCode(byte)).join('');
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${binary.length} >>\nstream\n${binary}endstream`;
  });

  let pdf = '%PDF-1.4\n%NkaWariA5\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Uint8Array.from(pdf, (char) => char.charCodeAt(0));
}

export function downloadA5Pdf(document: A5PdfDocument, filename: string): void {
  const bytes = buildA5Pdf(document);
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  link.href = url;
  link.download = safeFilename(filename) + '.pdf';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

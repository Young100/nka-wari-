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
  /** Accent color for the document's principal amount. */
  totalColor?: 'income' | 'expense' | 'neutral';
  footer?: string;
}

const PAGE_WIDTH = 419.53;
const PAGE_HEIGHT = 595.28;
const MARGIN = 36; // 12.7 mm safe margin on every edge
const RIGHT = PAGE_WIDTH - MARGIN;
const CONTENT_WIDTH = RIGHT - MARGIN;
const BOTTOM = 62;
const DEFAULT = '172A3A';
const MUTED = '667085';
const ACCENT = '208AAE';
const INCOME = '16803C';
const EXPENSE = 'B9314F';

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

function text(x: number, y: number, value: string, size = 9, bold = false, color = DEFAULT): string {
  const [r, g, b] = colorParts(color);
  return `BT /F${bold ? 2 : 1} ${size} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm <${pdfHex(value)}> Tj ET\n`;
}

function rightText(right: number, y: number, value: string, size = 8, bold = false, color = DEFAULT): string {
  const safe = normalizePdfText(value);
  const estimatedWidth = safe.length * size * (bold ? 0.56 : 0.52);
  return text(Math.max(MARGIN, right - estimatedWidth), y, safe, size, bold, color);
}

function line(x1: number, y1: number, x2: number, y2: number, color = 'E4E7EC', width = 0.7): string {
  const [r, g, b] = colorParts(color);
  return `${width} w ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S\n`;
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
    stream += text(MARGIN, 558, 'NKA WARI', 15, true, DEFAULT);
    stream += rightText(RIGHT, 560, 'DOCUMENT FINANCIER', 7, true, ACCENT);
    stream += line(MARGIN, 547, RIGHT, 547, 'B9314F', 1.6);
    if (continuation) {
      stream += text(MARGIN, 526, document.title.toUpperCase() + ' · SUITE', 9, true, DEFAULT);
    } else {
      stream += text(MARGIN, 520, document.title.toUpperCase(), 15, true, DEFAULT);
      stream += text(MARGIN, 501, `${document.kind}  ·  ${document.reference}`, 8, true, ACCENT);
      stream += text(MARGIN, 485, `Date : ${document.date}${document.status ? '  ·  Statut : ' + document.status : ''}`, 8, false, MUTED);
    }
    y = continuation ? 500 : 465;
  };

  const finishPage = (last: boolean) => {
    stream += line(MARGIN, 54, RIGHT, 54);
    stream += text(MARGIN, 39, last ? (document.footer ?? 'Document généré par Nka Wari.') : 'NKA WARI · SUITE DU DOCUMENT', 6.5, false, MUTED);
    rightText(RIGHT, 39, 'A5 · NKA WARI', 6.5, true, ACCENT);
    pages.push(stream);
  };

  const ensure = (height: number) => {
    if (y - height < BOTTOM) {
      finishPage(false);
      startPage(true);
    }
  };

  startPage(false);

  if (document.issuerName || document.recipientName) {
    const colGap = 16;
    const colWidth = (CONTENT_WIDTH - colGap) / 2;
    const leftX = MARGIN;
    const rightX = MARGIN + colWidth + colGap;
    stream += text(leftX, y, 'ÉMETTEUR', 7, true, MUTED);
    stream += text(rightX, y, 'DESTINATAIRE', 7, true, MUTED);
    y -= 14;
    const issuer = [document.issuerName, ...(document.issuerDetails ?? [])].filter(Boolean) as string[];
    const recipient = [document.recipientName, ...(document.recipientDetails ?? [])].filter(Boolean) as string[];
    const leftLines = issuer.flatMap((v, i) => wrap(v, i === 0 ? 27 : 30));
    const rightLines = recipient.flatMap((v, i) => wrap(v, i === 0 ? 27 : 30));
    const count = Math.max(leftLines.length, rightLines.length);
    for (let i = 0; i < count; i++) {
      ensure(12);
      if (leftLines[i]) stream += text(leftX, y, leftLines[i], i === 0 ? 8 : 7, i === 0, i === 0 ? DEFAULT : MUTED);
      if (rightLines[i]) stream += text(rightX, y, rightLines[i], i === 0 ? 8 : 7, i === 0, i === 0 ? DEFAULT : MUTED);
      y -= 11;
    }
    y -= 8;
    ensure(12);
    stream += line(MARGIN, y, RIGHT, y);
    y -= 17;
  }

  const rows = document.rows ?? [];
  if (rows.length) {
    ensure(25);
    stream += text(MARGIN, y, 'DÉTAILS', 8, true, MUTED);
    y -= 15;
    const labelWidth = 150;
    for (const row of rows) {
      const labelLines = wrap(row.label, 28);
      const valueLines = wrap(row.value, 27);
      const count = Math.max(labelLines.length, valueLines.length);
      for (let i = 0; i < count; i++) {
        ensure(13);
        if (labelLines[i]) stream += text(MARGIN, y, labelLines[i], 7.5, false, MUTED);
        if (valueLines[i]) stream += rightText(RIGHT, y, valueLines[i], 7.5, true, DEFAULT);
        y -= 11;
      }
      y -= 3;
    }
    y -= 5;
    ensure(10);
    stream += line(MARGIN, y, RIGHT, y);
    y -= 17;
  }

  const items = document.items ?? [];
  if (items.length) {
    ensure(32);
    stream += text(MARGIN, y, 'PRESTATIONS / ARTICLES', 8, true, MUTED);
    y -= 16;
    const descX = MARGIN;
    const qtyRight = MARGIN + 228;
    const unitRight = MARGIN + 304;
    const totalRight = RIGHT;
    stream += text(descX, y, 'DÉSIGNATION', 6.5, true, MUTED);
    rightText(qtyRight, y, 'QTÉ', 6.5, true, MUTED);
    rightText(unitRight, y, 'PRIX UNIT.', 6.5, true, MUTED);
    rightText(totalRight, y, 'TOTAL', 6.5, true, MUTED);
    y -= 8;
    stream += line(MARGIN, y, RIGHT, y);
    y -= 13;
    for (const item of items) {
      const desc = wrap(item.description, 30);
      const rowHeight = Math.max(1, desc.length) * 10 + 4;
      ensure(rowHeight);
      stream += text(descX, y, desc[0] ?? '', 7.2, true, DEFAULT);
      if (item.quantity !== undefined) rightText(qtyRight, y, String(item.quantity), 7, false);
      if (item.unitPrice !== undefined) rightText(unitRight, y, money(item.unitPrice), 7, false);
      rightText(totalRight, y, money(item.total), 7, true);
      y -= 10;
      for (const extra of desc.slice(1)) {
        stream += text(descX, y, extra, 6.8, false, MUTED);
        y -= 10;
      }
      stream += line(MARGIN, y + 3, RIGHT, y + 3, 'EEF1F4', 0.4);
      y -= 4;
    }
    y -= 2;
  }

  if (document.totalValue) {
    ensure(42);
    y -= 2;
    const totalColor = document.totalColor === 'income' ? INCOME : document.totalColor === 'expense' ? EXPENSE : DEFAULT;
    stream += line(RIGHT - 164, y, RIGHT, y, 'B9314F', 0.9);
    y -= 18;
    stream += text(RIGHT - 164, y, document.totalLabel ?? 'TOTAL', 8.5, true, MUTED);
    rightText(RIGHT, y, document.totalValue, 10.5, true, totalColor);
    y -= 18;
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

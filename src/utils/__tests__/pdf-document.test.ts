import test from 'node:test';
import assert from 'node:assert/strict';
import { buildA5Pdf } from '../pdf-document.ts';

test('buildA5Pdf emits a valid PDF with A5 portrait page dimensions', () => {
  const bytes = buildA5Pdf({
    kind: 'REÇU',
    title: 'Reçu de transfert',
    reference: 'TRF-TEST-0001',
    date: '29 déc. 2026',
    status: 'Validée',
    rows: [{ label: 'Compte débité', value: 'Orange Money' }],
    totalLabel: 'Montant transféré',
    totalValue: '25 000 FCFA',
  });
  const pdf = Buffer.from(bytes).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.match(pdf, /\/MediaBox \[0 0 419\.53 595\.28\]/);
  assert.match(pdf, /\/Type \/Catalog/);
  assert.match(pdf, /xref\n/);
  assert.match(pdf, /%%EOF$/);
});

test('buildA5Pdf paginates long item lists while preserving A5 format', () => {
  const bytes = buildA5Pdf({
    kind: 'DEVIS',
    title: 'Devis commercial',
    reference: 'DV-2026-001',
    date: '29 déc. 2026',
    items: Array.from({ length: 19 }, (_, index) => ({
      description: `Prestation graphique ${index + 1}`,
      quantity: 1,
      unitPrice: 10000,
      total: 10000,
    })),
    totalLabel: 'TOTAL DU DEVIS',
    totalValue: '190 000 FCFA',
  });
  const pdf = Buffer.from(bytes).toString('latin1');
  assert.equal((pdf.match(/\/Type \/Page /g) ?? []).length, 3);
  assert.match(pdf, /\/MediaBox \[0 0 419\.53 595\.28\]/);
});

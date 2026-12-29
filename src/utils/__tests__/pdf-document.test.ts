import test from 'node:test';
import assert from 'node:assert/strict';
import { buildA5Pdf } from '../pdf-document.ts';

function asPdf(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('latin1');
}

test('buildA5Pdf emits a valid PDF with A5 portrait dimensions and safe margins', () => {
  const pdf = asPdf(buildA5Pdf({
    kind: 'REÇU',
    title: 'Reçu de transfert',
    reference: 'TRF-TEST-0001',
    date: '29 déc. 2026',
    status: 'Validée',
    rows: [{ label: 'Compte débité', value: 'Orange Money' }],
    totalLabel: 'Montant transféré',
    totalValue: '25 000 FCFA',
    totalColor: 'expense',
  }));
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.match(pdf, /\/MediaBox \[0 0 419\.53 595\.28\]/);
  assert.match(pdf, /0\.051 0\.129 0\.286 rg 0\.00 425\.00 419\.53 170\.28 re f/); // brand header covers title, reference, date and status
  assert.match(pdf, /\/Type \/Catalog/);
  assert.match(pdf, /xref\n/);
  assert.match(pdf, /%%EOF$/);
  assert.match(pdf, /3235203030302046434641/); // "25 000 FCFA", with a normal space
  assert.match(pdf, /1 0 0 1 [0-9.]+ ([0-9.]+) Tm <3235203030302046434641> Tj/); // amount is actually drawn
  assert.doesNotMatch(pdf, /32353F303030/); // never encode the thousands separator as '?'
});

test('incoming and outgoing amounts use distinct semantic colors', () => {
  const income = asPdf(buildA5Pdf({
    kind: 'REÇU', title: 'Encaissement', reference: 'IN-1', date: '29 déc. 2026',
    totalLabel: 'MONTANT ENTRÉ', totalValue: '25 000 FCFA', totalColor: 'income',
  }));
  const expense = asPdf(buildA5Pdf({
    kind: 'REÇU', title: 'Décaissement', reference: 'OUT-1', date: '29 déc. 2026',
    totalLabel: 'MONTANT SORTI', totalValue: '25 000 FCFA', totalColor: 'expense',
  }));
  assert.match(income, /0\.086 0\.502 0\.235 rg/);
  assert.match(expense, /0\.725 0\.192 0\.310 rg/);
});

test('long item lists paginate dynamically without leaving the A5 page', () => {
  const pdf = asPdf(buildA5Pdf({
    kind: 'DEVIS',
    title: 'Devis commercial',
    reference: 'DV-2026-001',
    date: '29 déc. 2026',
    items: Array.from({ length: 50 }, (_, index) => ({
      description: `Prestation graphique détaillée numéro ${index + 1}`,
      quantity: 1,
      unitPrice: 10000,
      total: 10000,
    })),
    totalLabel: 'TOTAL DU DEVIS',
    totalValue: '500 000 FCFA',
  }));
  assert.ok((pdf.match(/\/Type \/Page /g) ?? []).length > 1);
  assert.match(pdf, /\/MediaBox \[0 0 419\.53 595\.28\]/);
  assert.match(pdf, /A5/);
  assert.match(pdf, /353030203030302046434641/); // total remains present after pagination
});

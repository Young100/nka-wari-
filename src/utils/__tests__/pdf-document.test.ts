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
  assert.equal(pdf.includes(' re f'), false); // no filled rectangles: all document backgrounds stay white
  assert.ok(pdf.includes('0.051 0.129 0.286 rg')); // brand identity remains in text, not a background
  assert.ok(pdf.includes('0.725 0.192 0.310 RG')); // restrained burgundy rule remains printable
  assert.match(pdf, /\/Type \/Catalog/);
  assert.match(pdf, /xref\n/);
  assert.match(pdf, /%%EOF$/);
  assert.match(pdf, /3235203030302046434641/); // "25 000 FCFA", with a normal space
  assert.match(pdf, /1 0 0 1 [0-9.]+ ([0-9.]+) Tm <3235203030302046434641> Tj/); // amount is actually drawn
  assert.equal(pdf.includes(' re f'), false); // no filled rectangles: all document backgrounds stay white
});

test('A5 documents use white backgrounds and preserve colored text hierarchy', () => {
  const pdf = asPdf(buildA5Pdf({
    kind: 'FACTURE',
    title: 'Facture de prestation',
    reference: 'FAC-2026-004',
    date: '29 déc. 2026',
    status: 'Payée',
    issuerName: 'Entreprise émettrice',
    recipientName: 'Client destinataire',
    rows: [{ label: 'Référence de paiement', value: 'PAY-2026-0004' }],
    totalLabel: 'NET À PAYER',
    totalValue: '75 000 FCFA',
    totalColor: 'neutral',
  }));

  assert.equal(pdf.includes(' re f'), false); // no filled rectangles: all document backgrounds stay white
  assert.ok(pdf.includes('0.051 0.129 0.286 rg')); // brand identity remains in text, not a background
  assert.ok(pdf.includes('0.725 0.192 0.310 rg')); // burgundy status/total accents
  assert.match(pdf, /1 0 0 1 [0-9.]+ ([0-9.]+) Tm <3735203030302046434641> Tj/); // total is drawn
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


test('a complete transfer receipt keeps its total on the first A5 page', () => {
  const pdf = asPdf(buildA5Pdf({
    kind: 'REÇU',
    title: 'Reçu de transfert interne',
    reference: 'TRF-D190FBFF025840AAAE828F139A9137B8',
    date: '29 déc. 2026, 17:54',
    status: 'Validée',
    issuerName: 'Nka Wari',
    issuerDetails: ['Votre argent. Votre maîtrise.'],
    recipientName: 'Titulaire des comptes',
    rows: [
      { label: 'Identifiant de l’opération', value: 'd190fbff-0258-40aa-ae82-8f139a9137b8' },
      { label: 'Référence transfert', value: 'TRF-D190FBFF025840AAAE828F139A9137B8' },
      { label: 'Écriture débit', value: 'ECR-8273114C34B245A8B30962F9C8F61172' },
      { label: 'Écriture crédit', value: 'ECR-32A4D601ED9445D8BF2088AF3F026E28' },
      { label: 'Compte débité', value: 'Orange Money' },
      { label: 'Compte crédité', value: 'Moov Money' },
      { label: 'Montant débité', value: '5 000 FCFA' },
      { label: 'Taux de change', value: '1 XOF = 1 XOF' },
      { label: 'Montant crédité', value: '5 000 FCFA' },
      { label: 'Frais', value: '0 FCFA' },
      { label: 'Motif', value: 'Transfert interne' },
      { label: 'Solde source après opération', value: '15 000 FCFA' },
      { label: 'Solde destination après opération', value: '25 000 FCFA' },
    ],
    totalLabel: 'Montant transféré',
    totalValue: '5 000 FCFA',
    totalColor: 'expense',
    footer: 'Document de suivi généré par Nka Wari. Conservez-le avec vos justificatifs.',
  }));
  assert.equal((pdf.match(/\/Type \/Page /g) ?? []).length, 1);
  assert.match(pdf, /35203030302046434641/); // 5 000 FCFA
  assert.match(pdf, /1 0 0 1 [0-9.]+ ([0-9.]+) Tm <35203030302046434641> Tj/);

  // Every line of wrapped transaction values shares the same right edge.
  const valueCommands = [...pdf.matchAll(/1 0 0 1 ([0-9.]+) ([0-9.]+) Tm <([0-9A-F]+)> Tj/g)];
  const expectedRight = 419.53 - 32 - 7;
  const transactionValueHex = new Set([
    '64313930666266662D303235382D343061612D616538322D38',
    '6631333961393133376238',
    '4F72616E6765204D6F6E6579',
    '4D6F6F76204D6F6E6579',
  ]);
  const matchedValues = valueCommands.filter(([, , , hex]) => transactionValueHex.has(hex));
  assert.equal(matchedValues.length, 4);
  for (const [, x, , hex] of matchedValues) {
    const characterCount = hex.length / 2;
    const rightEdge = Number(x) + characterCount * 7.1 * 0.56;
    assert.ok(Math.abs(rightEdge - expectedRight) < 0.02, `value ${hex} ends at ${rightEdge}, expected ${expectedRight}`);
  }
});

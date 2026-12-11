/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEMO_BUSINESS_SPACES,
  DEMO_INVOICES,
  DEMO_PAYMENTS,
  DEMO_PERSONAL_SPACE,
  DEMO_QUOTES,
  DEMO_TRANSACTIONS,
} from '../../shared/demoData.ts';
import {
  backfillDemoPaymentReferences,
  backfillDemoTransactionReferences,
  computeNextActivitySequenceNumber,
  computeNextSequenceNumber,
  createReferenceCounterRegistry,
  extractBusinessYear,
  formatActivityCode,
  formatCreditNoteReference,
  formatInvoiceReference,
  formatPaymentReference,
  formatQuoteReference,
  formatTransactionReference,
  formatTransferReference,
  hasDuplicateReference,
  isValidActivityCode,
  isValidBusinessReference,
  normalizeActivityCode,
  parseBusinessReference,
} from '../references.ts';

describe('Lot A2.2a — Tests unitaires de src/utils/references.ts', () => {
  it('U1: formatage pur (DEV/FAC/AVO/PAY 4 chiffres, NW/TRF 6 chiffres, ACT 2+ chiffres)', () => {
    assert.equal(formatQuoteReference(2026, 20), 'DEV-2026-0020');
    assert.equal(formatInvoiceReference(2026, 44), 'FAC-2026-0044');
    assert.equal(formatCreditNoteReference(2026, 1), 'AVO-2026-0001');
    assert.equal(formatPaymentReference(2026, 4), 'PAY-2026-0004');
    assert.equal(formatTransactionReference(2026, 1), 'NW-2026-000001');
    assert.equal(formatTransferReference(2027, 12), 'TRF-2027-000012');
    assert.equal(formatActivityCode(1), 'ACT-01');
    assert.equal(formatActivityCode(105), 'ACT-105');

    assert.throws(() => formatQuoteReference(2026, 0), /séquence invalide/i);
    assert.throws(() => formatInvoiceReference(1999, 1), /Année métier invalide/i);
  });

  it('U2: extractBusinessYear utilise la date métier sans jamais figer 2026', () => {
    assert.equal(extractBusinessYear('2026-12-09'), 2026);
    assert.equal(extractBusinessYear('2027-01-03T10:15:00Z'), 2027);
    assert.equal(extractBusinessYear(new Date('2028-04-20T00:00:00Z')), 2028);

    assert.throws(() => extractBusinessYear(''), /manquante ou vide/i);
    assert.throws(() => extractBusinessYear('2027-02-30'), /calendaire invalide/i);
    assert.throws(() => extractBusinessYear('not-a-date'), /non reconnu/i);
  });

  it('U3: parsing et validation conservent les références historiques 3 chiffres tout en validant les nouveaux formats', () => {
    const legacyQuote = parseBusinessReference('DEV-2026-018');
    assert.ok(legacyQuote && legacyQuote.kind !== 'ACT');
    assert.equal(legacyQuote.kind, 'DEV');
    assert.equal(legacyQuote.year, 2026);
    assert.equal(legacyQuote.sequence, 18);
    assert.equal(legacyQuote.isLegacyThreeDigits, true);

    assert.equal(isValidBusinessReference('DEV-2026-018', 'DEV'), true);
    assert.equal(
      isValidBusinessReference('DEV-2026-018', 'DEV', { allowLegacyThreeDigits: false }),
      false
    );
    assert.equal(
      isValidBusinessReference('DEV-2026-0020', 'DEV', { allowLegacyThreeDigits: false }),
      true
    );

    assert.equal(isValidBusinessReference('AVO-2026-0001', 'AVO'), true);
    assert.equal(isValidBusinessReference('NW-2026-000001', 'NW'), true);
    assert.equal(isValidBusinessReference('NW-2026-0001', 'NW'), false);
    assert.equal(isValidBusinessReference('TRF-2026-000001', 'TRF'), true);
    assert.equal(isValidBusinessReference('TX-OPEN-1234', 'NW'), false);

    assert.equal(normalizeActivityCode('  act-sol '), 'ACT-SOL');
    assert.equal(isValidActivityCode('ACT-SOL'), true);
    assert.equal(isValidActivityCode('ACT-01'), true);
    assert.equal(isValidActivityCode('-ACT-01'), false);
    assert.equal(isValidActivityCode('ACT 01'), false);
    assert.equal(isValidActivityCode('A'), false);
  });

  it('U4: calcul du prochain numéro de séquence et détection des doublons', () => {
    assert.equal(
      computeNextSequenceNumber(['DEV-2026-018', 'DEV-2026-019', 'DEV-2027-0005'], 'DEV', 2026),
      20
    );
    assert.equal(
      computeNextSequenceNumber(['DEV-2026-018', 'DEV-2026-019'], 'DEV', 2027),
      1
    );
    assert.equal(
      computeNextActivitySequenceNumber(['ACT-CER', 'ACT-01', 'ACT-03']),
      4
    );
    assert.equal(hasDuplicateReference(['act-01', 'ACT-CER'], 'ACT-01'), true);
    assert.equal(hasDuplicateReference(['act-01', 'ACT-CER'], 'ACT-02'), false);
  });

  it('U5: isolation par espace, année et non-réutilisation après suppression dans ReferenceCounterRegistry', () => {
    const registry = createReferenceCounterRegistry();
    const persScope = { kind: 'PERSONAL' as const, spaceId: 'pers-1' };
    const biz1Scope = { kind: 'BUSINESS' as const, spaceId: 'biz-1' };
    const biz2Scope = { kind: 'BUSINESS' as const, spaceId: 'biz-2' };

    assert.equal(registry.allocateNext(persScope, 'NW', '2026-12-01'), 'NW-2026-000001');
    assert.equal(registry.allocateNext(persScope, 'NW', '2026-12-02'), 'NW-2026-000002');
    // Changement d'espace -> compteur indépendant
    assert.equal(registry.allocateNext(biz1Scope, 'NW', '2026-12-02'), 'NW-2026-000001');
    assert.equal(registry.allocateNext(biz2Scope, 'NW', '2026-12-02'), 'NW-2026-000001');
    // Changement d'année métier -> compteur indépendant
    assert.equal(registry.allocateNext(persScope, 'NW', '2027-01-01'), 'NW-2027-000001');

    // Même si la liste passée en paramètre ne contient plus NW-2026-000002 (suppression simulée),
    // le compteur monotone en mémoire ne recule jamais.
    assert.equal(
      registry.allocateNext(persScope, 'NW', '2026-12-10', ['NW-2026-000001']),
      'NW-2026-000003'
    );

    // AVO et FAC restent totalement autonomes
    registry.seedDocumentReference(biz1Scope, 'FAC-2026-043');
    assert.equal(registry.allocateNext(biz1Scope, 'FAC', '2026-12-09'), 'FAC-2026-0044');
    assert.equal(registry.allocateNext(biz1Scope, 'AVO', '2026-12-09'), 'AVO-2026-0001');
  });

  it('U6 (T4): backfillDemoTransactionReferences et backfillDemoPaymentReferences sont déterministes, isolés et idempotents', () => {
    const reg1 = createReferenceCounterRegistry();
    const firstPass = backfillDemoTransactionReferences(
      DEMO_TRANSACTIONS,
      DEMO_PERSONAL_SPACE.id,
      reg1
    );
    const secondPass = backfillDemoTransactionReferences(
      firstPass,
      DEMO_PERSONAL_SPACE.id,
      reg1
    );

    assert.deepEqual(secondPass, firstPass);
    assert.equal(firstPass.length, DEMO_TRANSACTIONS.length);

    // Toutes les écritures ont un referenceCode NW-YYYY-NNNNNN
    for (let i = 0; i < firstPass.length; i += 1) {
      assert.match(firstPass[i].referenceCode ?? '', /^NW-\d{4}-\d{6}$/);
      assert.equal(firstPass[i].id, DEMO_TRANSACTIONS[i].id);
      assert.equal(firstPass[i].amount, DEMO_TRANSACTIONS[i].amount);
      assert.equal(firstPass[i].occurredAt, DEMO_TRANSACTIONS[i].occurredAt);
    }

    // Ordre déterministe par occurredAt ASC dans l'espace personnel
    const persTxs = firstPass
      .filter((t) => t.spaceType === 'PERSONAL')
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    assert.equal(persTxs[0].referenceCode, 'NW-2026-000001');
    assert.equal(persTxs.length, 10);
    assert.equal(persTxs[persTxs.length - 1].referenceCode, 'NW-2026-000010');

    // Compteurs isolés pour biz-demo-1 et biz-demo-2
    const biz1Txs = firstPass
      .filter((t) => t.businessSpaceId === 'biz-demo-1')
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    const biz2Txs = firstPass.filter((t) => t.businessSpaceId === 'biz-demo-2');
    assert.equal(biz1Txs.length, 5);
    assert.equal(biz2Txs.length, 1);
    assert.equal(biz1Txs[0].referenceCode, 'NW-2026-000001');
    assert.equal(biz1Txs[4].referenceCode, 'NW-2026-000005');
    assert.equal(biz2Txs[0].referenceCode, 'NW-2026-000001');
    assert.equal(
      new Set(biz1Txs.map((t) => t.referenceCode)).size,
      5
    );
    assert.equal(
      new Set(biz2Txs.map((t) => t.referenceCode)).size,
      1
    );

    // Préservation des références historiques DEMO quotes/invoices/activities
    assert.equal(DEMO_QUOTES[0].reference, 'DEV-2026-018');
    assert.equal(DEMO_QUOTES[1].reference, 'DEV-2026-019');
    assert.equal(DEMO_QUOTES[2].reference, 'DEV-2026-004');
    assert.equal(DEMO_INVOICES[0].reference, 'FAC-2026-041');
    assert.equal(DEMO_INVOICES[3].reference, 'FAC-2026-011');
    assert.equal(DEMO_BUSINESS_SPACES[0].activities[0].code, 'ACT-CER');
    assert.equal(DEMO_BUSINESS_SPACES[1].activities[0].code, 'ACT-AUD');

    // Backfill paiements idempotent et sans modification des données déjà numérotées
    const backfilledPayments = backfillDemoPaymentReferences(DEMO_PAYMENTS);
    assert.deepEqual(backfilledPayments, DEMO_PAYMENTS);

    const mixedPayments = [
      { ...DEMO_PAYMENTS[0], referenceCode: undefined },
      ...DEMO_PAYMENTS.slice(1),
    ];
    const repaired = backfillDemoPaymentReferences(mixedPayments);
    assert.equal(repaired[0].referenceCode, 'PAY-2026-0004');
  });
});

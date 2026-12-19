/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import {
  DEMO_BUSINESS_SPACES,
  DEMO_CLIENTS,
  DEMO_INVOICES,
  DEMO_PAYMENTS,
  DEMO_QUOTES,
} from '../../shared/demoData.ts';
import type {
  BusinessPayment,
  ClientProspect,
  FinancialAccount,
  InvoiceItem,
  QuoteItem,
  TransactionEntry,
} from '../../shared/types.ts';
import { createDemoWorkspaceStore } from '../../services/data-source.service.ts';
import { DemoSpacesRepository } from '../../repositories/spaces.repository.ts';
import { DemoAccountsRepository } from '../../repositories/accounts.repository.ts';
import {
  AuthenticatedLedgerRepository,
  DemoLedgerRepository,
} from '../../repositories/ledger.repository.ts';
import type { ApiService } from '../../services/api.service.ts';
import {
  buildBusinessPaymentRecord,
  executeTransferWithSync,
} from '../../hooks/useWorkspaceController.ts';
import { TransferWizardModal } from '../TransferWizardModal.tsx';
import {
  ContactDetailDrawer,
  InvoiceDetailDrawer,
  TransactionDetailDrawer,
} from '../DetailDrawers.tsx';
import { BusinessPaymentsSection } from '../business/BusinessPaymentsSection.tsx';
import { BusinessInvoicesSection } from '../business/BusinessInvoicesSection.tsx';
import { BusinessTransactionsSection } from '../business/BusinessTransactionsSection.tsx';
import { PersonalTransactionsSection } from '../personal/PersonalTransactionsSection.tsx';
import { buildBusinessTransactionsCsv } from '../business/businessMetrics.ts';
import { filterPersonalTransactions } from '../personal/PersonalMetrics.ts';
import { buildScopedQuickSearchResults } from '../../layouts/AppShellLayout.tsx';
import { SpaceModals } from '../SpaceModals.tsx';

function setReactInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  );
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function findButtonByText(rootEl: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(rootEl.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text)
  );
  if (!found) {
    throw new Error(`Bouton introuvable: "${text}"`);
  }
  return found;
}

describe('Lot A2.2a — Dépôts DEMO, mode AUTHENTICATED, recherche contextuelle & CSV', () => {
  it('T1 & T2 & T3 (Compteurs & isolation): DEV/FAC/AVO/PAY/NW maintiennent des compteurs isolés et autonomes', async () => {
    const store = createDemoWorkspaceStore();

    // Compteurs pré-initialisés depuis DEMO_QUOTES / DEMO_INVOICES / DEMO_PAYMENTS
    const biz1 = { kind: 'BUSINESS' as const, spaceId: 'biz-demo-1' };
    const biz2 = { kind: 'BUSINESS' as const, spaceId: 'biz-demo-2' };

    // DEV : historique 3 chiffres préservé (018, 019), nouveau à 4 chiffres -> 0020
    assert.equal(store.referenceCounters.allocateNext(biz1, 'DEV', '2026-12-09'), 'DEV-2026-0020');
    assert.equal(store.referenceCounters.allocateNext(biz2, 'DEV', '2026-12-09'), 'DEV-2026-0005');

    // FAC : historique 3 chiffres préservé (041..043), nouveau à 4 chiffres -> 0044
    assert.equal(store.referenceCounters.allocateNext(biz1, 'FAC', '2026-12-09'), 'FAC-2026-0044');

    // AVO : numérotation totalement autonome des factures (commence à 0001)
    assert.equal(store.referenceCounters.allocateNext(biz1, 'AVO', '2026-12-09'), 'AVO-2026-0001');
    assert.equal(store.referenceCounters.allocateNext(biz1, 'AVO', '2026-12-09'), 'AVO-2026-0002');
    assert.equal(store.referenceCounters.allocateNext(biz2, 'AVO', '2026-12-09'), 'AVO-2026-0001');

    // PAY : après pay-1..3 dans biz-demo-1 (0001..0003), suivant -> 0004 ; biz-demo-2 (0001) -> 0002
    assert.equal(store.referenceCounters.allocateNext(biz1, 'PAY', '2026-12-09'), 'PAY-2026-0004');
    assert.equal(store.referenceCounters.allocateNext(biz2, 'PAY', '2026-12-09'), 'PAY-2026-0002');
  });

  it('T4 & T5 (Dépôts DEMO): ouverture, transaction, compensation et transfert génèrent des NW-YYYY-NNNNNN et TRF-YYYY-NNNNNN unifiés', async () => {
    const store = createDemoWorkspaceStore();
    const accountsRepo = new DemoAccountsRepository(store);
    const ledgerRepo = new DemoLedgerRepository(store);

    // 1. Solde initial via createAccount -> NW-2026-000010 dans PERSONAL (après 9 txs)
    const createdAcc = await accountsRepo.createAccount({
      spaceType: 'PERSONAL',
      name: 'Caisse test A2.2a',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      openingBalance: 40000,
    });
    const openingTx = store.transactions.find((t) => t.accountId === createdAcc.id);
    assert.ok(openingTx);
    assert.match(openingTx.referenceCode ?? '', /^NW-\d{4}-000011$/);

    // 2. Transaction avec date métier 2027 -> compteur 2027 isolé
    const tx2027 = await ledgerRepo.createTransaction({
      accountId: createdAcc.id,
      direction: 'CREDIT',
      amount: 12000,
      category: 'Test',
      label: 'Recette 2027',
      channel: 'CASH',
      occurredAt: '2027-02-15T10:00:00.000Z',
    });
    assert.equal(tx2027.referenceCode, 'NW-2027-000001');

    // 3. Transfert -> TRF + débit NW + crédit NW distincts
    const secondAcc = store.accounts.find((a) => a.id === 'acc-p-1')!;
    const transferRes = await executeTransferWithSync({
      payload: {
        sourceAccountId: secondAcc.id,
        targetAccountId: createdAcc.id,
        amount: 5000,
        label: 'Alimentation caisse A2.2a',
        transferGroupId: '550e8400-e29b-41d4-a716-446655440010',
        occurredAt: '2026-12-09T10:00:00.000Z',
      },
      accounts: store.accounts,
      mode: 'DEMO',
      createTransfer: (input) => ledgerRepo.createTransfer(input),
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: store.accounts,
        transactions: store.transactions,
      }),
    });

    assert.match(transferRes.transferReference ?? '', /^TRF-\d{4}-\d{6}$/);
    assert.match(transferRes.debitReferenceCode ?? '', /^NW-\d{4}-\d{6}$/);
    assert.match(transferRes.creditReferenceCode ?? '', /^NW-\d{4}-\d{6}$/);
    assert.notEqual(transferRes.debitReferenceCode, transferRes.creditReferenceCode);
  });

  it('T6 (Activités DEMO): génère ACT-01/ACT-02 séquentiels, rejette les doublons dans un même espace, autorise dans un autre espace', async () => {
    const store = createDemoWorkspaceStore();
    const spacesRepo = new DemoSpacesRepository(store);

    // 1. Nouvel espace -> première activité créée automatiquement avec ACT-01
    const newBiz = await spacesRepo.createBusinessSpace({
      name: 'Sahel Tech SARL',
      legalForm: 'SARL',
      activityName: 'Développement logiciel',
      sector: 'Numérique',
    });
    assert.equal(newBiz.activities[0].code, 'ACT-01');

    // 2. Ajout activité sans code -> ACT-02
    const act2 = await spacesRepo.createActivity({
      businessSpaceId: newBiz.id,
      code: '',
      name: 'Infogérance',
      sector: 'IT',
    });
    assert.equal(act2.code, 'ACT-02');

    // 3. Ajout manuel ACT-04 puis auto-génération -> saute collision et passe à ACT-05
    const actManual = await spacesRepo.createActivity({
      businessSpaceId: newBiz.id,
      code: 'act-04',
      name: 'Conseil',
      sector: 'IT',
    });
    assert.equal(actManual.code, 'ACT-04');

    const act5 = await spacesRepo.createActivity({
      businessSpaceId: newBiz.id,
      code: '',
      name: 'Formation',
      sector: 'IT',
    });
    assert.equal(act5.code, 'ACT-05');

    // 4. Doublon dans le même espace rejeté
    await assert.rejects(
      () =>
        spacesRepo.createActivity({
          businessSpaceId: newBiz.id,
          code: 'ACT-02',
          name: 'Doublon',
          sector: 'IT',
        }),
      /existe déjà/i
    );

    // 5. Même code ACT-02 autorisé dans un autre espace professionnel
    const otherBizAct = await spacesRepo.createActivity({
      businessSpaceId: 'biz-demo-2',
      code: 'ACT-02',
      name: 'Audit fiscal',
      sector: 'Conseil',
    });
    assert.equal(otherBizAct.code, 'ACT-02');
  });

  it('T10 & T11 (Recherche contextuelle & Export CSV): indexe toutes les références et cloisonne strictement au contexte actif', () => {
    const csv = buildBusinessTransactionsCsv([
      {
        id: 'tx-1',
        accountId: 'acc-1',
        accountName: 'Compte "Pro", Principal',
        spaceType: 'BUSINESS',
        businessSpaceId: 'biz-demo-1',
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 150000,
        currency: 'XOF',
        category: 'Ventes',
        label: 'Paiement client, lot "A"',
        channel: 'BANK_TRANSFER',
        occurredAt: '2026-12-09T10:00:00Z',
        status: 'VALIDATED',
        referenceCode: 'NW-2026-000001',
      },
    ]);
    const [header, row] = csv.split('\n');
    assert.equal(header, 'Référence,Date,Libelle,Compte,Canal,Sens,Montant,Devise,Statut');
    assert.ok(row.startsWith('"NW-2026-000001",'));
    assert.ok(row.includes('"Paiement client, lot ""A"""'));
    assert.ok(row.includes('"Compte ""Pro"", Principal"'));

    // Recherche perso inclut NW-*
    const filteredPers = filterPersonalTransactions(
      [
        {
          id: 'tx-p',
          accountId: 'acc-p-1',
          accountName: 'Orange Money',
          spaceType: 'PERSONAL',
          direction: 'DEBIT',
          entryKind: 'EXPENSE',
          amount: 2000,
          currency: 'XOF',
          category: 'Transport',
          label: 'Carburant',
          channel: 'MOBILE_MONEY_MANUAL',
          occurredAt: '2026-12-05T08:00:00Z',
          status: 'VALIDATED',
          referenceCode: 'NW-2026-000007',
        },
      ],
      {
        searchQuery: 'NW-2026-000007',
        currencyFilter: 'ALL',
        accountFilter: 'ALL',
        categoryFilter: 'ALL',
        txTab: 'ALL',
      }
    );
    assert.equal(filteredPers.length, 1);

    // Recherche globale contextuelle : en route BUSINESS biz-demo-1, ne remonte jamais biz-demo-2 ni PERSONAL
    const store = createDemoWorkspaceStore();
    const resBiz1 = buildScopedQuickSearchResults({
      query: 'PAY-2026-0001',
      isBusinessRoute: true,
      isPersonalRoute: false,
      resolvedRouteBusiness: store.businessSpaces[0],
      activeRouteActivityId: 'ALL',
      businessSpaces: store.businessSpaces,
      accounts: store.accounts,
      transactions: store.transactions,
      clients: DEMO_CLIENTS,
      quotes: DEMO_QUOTES,
      invoices: DEMO_INVOICES,
      payments: DEMO_PAYMENTS,
    });
    assert.equal(resBiz1.length, 1);
    assert.equal(resBiz1[0].path, '/business/biz-demo-1/payments');

    // Recherche ACT-CER en route PERSONAL ne doit pas exposer les activités pro
    const resPersonal = buildScopedQuickSearchResults({
      query: 'ACT-CER',
      isBusinessRoute: false,
      isPersonalRoute: true,
      resolvedRouteBusiness: null,
      activeRouteActivityId: 'ALL',
      businessSpaces: store.businessSpaces,
      accounts: store.accounts,
      transactions: store.transactions,
      clients: DEMO_CLIENTS,
      quotes: DEMO_QUOTES,
      invoices: DEMO_INVOICES,
      payments: DEMO_PAYMENTS,
    });
    assert.equal(resPersonal.length, 0);

    // Recherche DEV-2026-018 en route biz-demo-1 fonctionne
    const resQuote = buildScopedQuickSearchResults({
      query: 'DEV-2026-018',
      isBusinessRoute: true,
      isPersonalRoute: false,
      resolvedRouteBusiness: store.businessSpaces[0],
      activeRouteActivityId: 'ALL',
      businessSpaces: store.businessSpaces,
      accounts: store.accounts,
      transactions: store.transactions,
      clients: DEMO_CLIENTS,
      quotes: DEMO_QUOTES,
      invoices: DEMO_INVOICES,
      payments: DEMO_PAYMENTS,
    });
    assert.equal(resQuote.length, 1);
    assert.equal(resQuote[0].path, '/business/biz-demo-1/quotes');
  });

  it('T12 (Mode AUTHENTICATED): aucune référence séquentielle fabriquée côté client si le serveur n’en fournit pas', async () => {
    const serverUuid = '8b1e3f2a-4c5d-4e6f-9a0b-1234567890ab';
    const fakeApi = {
      post: async <T,>() => ({ transferGroupId: serverUuid, entriesCount: 2 }) as T,
    } as unknown as ApiService;

    const repo = new AuthenticatedLedgerRepository(fakeApi);
    const authRes = await executeTransferWithSync({
      payload: {
        sourceAccountId: 'acc-1',
        targetAccountId: 'acc-2',
        amount: 10000,
        label: 'Transfert API sans refs serveur',
        transferGroupId: serverUuid,
        occurredAt: '2026-12-09T10:00:00.000Z',
      },
      accounts: [
        {
          id: 'acc-1',
          spaceType: 'PERSONAL',
          name: 'Compte A',
          accountKind: 'CASH',
          providerName: 'Espèces',
          currency: 'XOF',
          computedBalance: 50000,
          status: 'ACTIF',
        },
        {
          id: 'acc-2',
          spaceType: 'PERSONAL',
          name: 'Compte B',
          accountKind: 'BANK',
          providerName: 'Banque',
          currency: 'XOF',
          computedBalance: 10000,
          status: 'ACTIF',
        },
      ],
      mode: 'AUTHENTICATED',
      createTransfer: (input) => repo.createTransfer(input),
      syncAfterTransfer: async () => ({ ok: true, accounts: [] }),
    });

    assert.equal(authRes.transferGroupId, serverUuid);
    assert.equal(authRes.transferReference, null);
    assert.equal(authRes.debitReferenceCode, null);
    assert.equal(authRes.creditReferenceCode, null);

    // Helper buildBusinessPaymentRecord ne fabrique pas de PAY-2026-* sans referenceCode explicite
    const authPay = buildBusinessPaymentRecord({
      businessSpaces: DEMO_BUSINESS_SPACES,
      workspaceId: 'biz-demo-1',
      activityId: 'act-demo-1',
      invoiceRef: 'FAC-2026-041',
      amount: 10000,
      fees: 0,
      method: 'Virement',
      destinationAccount: 'BOA',
      status: 'Confirmé',
    });
    assert.equal(authPay.referenceCode, undefined);
  });
});

describe('Lot A2.2a — Tests DOM React/JSDOM (Reçu transfert, Drawers, Filtres & Modales)', () => {
  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let createRootFn: typeof import('react-dom/client').createRoot;
  let prevWindowDesc: PropertyDescriptor | undefined;
  let prevDocumentDesc: PropertyDescriptor | undefined;
  let prevNavigatorDesc: PropertyDescriptor | undefined;
  let prevActEnv: unknown;
  let prevCreateObjectURL: typeof URL.createObjectURL;
  let prevRevokeObjectURL: typeof URL.revokeObjectURL;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'http://localhost:3000/',
    });
    prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    prevDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;

    Object.defineProperty(globalThis, 'window', {
      value: dom.window,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'document', {
      value: dom.window.document,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true,
      writable: true,
    });
    Object.assign(globalThis, {
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      HTMLInputElement: dom.window.HTMLInputElement,
      HTMLSelectElement: dom.window.HTMLSelectElement,
      HTMLAnchorElement: dom.window.HTMLAnchorElement,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    ({ createRoot: createRootFn } = await import('react-dom/client'));
    prevCreateObjectURL = URL.createObjectURL;
    prevRevokeObjectURL = URL.revokeObjectURL;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  });

  after(() => {
    if (prevWindowDesc) Object.defineProperty(globalThis, 'window', prevWindowDesc);
    if (prevDocumentDesc) Object.defineProperty(globalThis, 'document', prevDocumentDesc);
    if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      prevActEnv as boolean | undefined;
    dom.window.close();
  });

  it('T5-DOM (TransferWizardModal): affiche et télécharge TRF-YYYY-NNNNNN, NW débit/crédit et transferGroupId UUID', async () => {
    const accounts: FinancialAccount[] = [
      {
        id: 'acc-1',
        spaceType: 'PERSONAL',
        name: 'Orange Money',
        accountKind: 'ORANGE_MONEY',
        providerName: 'Orange',
        currency: 'XOF',
        computedBalance: 100000,
        status: 'ACTIF',
      },
      {
        id: 'acc-2',
        spaceType: 'PERSONAL',
        name: 'Caisse',
        accountKind: 'CASH',
        providerName: 'Espèces',
        currency: 'XOF',
        computedBalance: 20000,
        status: 'ACTIF',
      },
    ];
    const realUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRootFn(container);

    await act(async () => {
      root!.render(
        React.createElement(TransferWizardModal, {
          open: true,
          onClose: () => {},
          accounts,
          onCreateTransfer: async () => ({
            transferGroupId: realUuid,
            entriesCount: 2,
            transferReference: 'TRF-2026-000002',
            debitReferenceCode: 'NW-2026-000010',
            creditReferenceCode: 'NW-2026-000011',
            balancesSynced: true,
            sourceBalanceAfter: 85000,
            targetBalanceAfter: 35000,
          }),
        })
      );
    });

    await act(async () => {
      findButtonByText(container, 'Continuer').click();
    });
    const numInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setReactInputValue(numInput, '15000');
    });
    await act(async () => {
      findButtonByText(container, 'Vérifier le transfert').click();
    });
    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    const text = container.textContent ?? '';
    assert.ok(text.includes(realUuid));
    assert.ok(text.includes('TRF-2026-000002'));
    assert.ok(text.includes('NW-2026-000010'));
    assert.ok(text.includes('NW-2026-000011'));

    let capturedBlob: Blob | null = null;
    let capturedFilename = '';
    URL.createObjectURL = (blob: Blob) => {
      capturedBlob = blob;
      return 'blob:test';
    };
    URL.revokeObjectURL = () => {};
    const origClick = dom.window.HTMLAnchorElement.prototype.click;
    dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      capturedFilename = this.download;
    };

    try {
      await act(async () => {
        findButtonByText(container, 'Télécharger le reçu').click();
      });
    } finally {
      dom.window.HTMLAnchorElement.prototype.click = origClick;
    }

    assert.equal(capturedFilename, `recu-${realUuid}.txt`);
    const downloaded = await (capturedBlob as unknown as Blob).text();
    assert.ok(downloaded.includes(`Référence : ${realUuid}`));
    assert.ok(downloaded.includes('Référence transfert : TRF-2026-000002'));
    assert.ok(downloaded.includes('Écriture débit : NW-2026-000010'));
    assert.ok(downloaded.includes('Écriture crédit : NW-2026-000011'));
  });

  it('T7 & T8 (Drawers): TransactionDetailDrawer ne fabrique aucun NW-2026-* factice et ContactDetailDrawer isole par espace', async () => {
    const txWithoutRef: TransactionEntry = {
      id: 'tx-auth-uuid-999999',
      accountId: 'acc-1',
      accountName: 'Banque',
      spaceType: 'PERSONAL',
      direction: 'CREDIT',
      entryKind: 'INCOME',
      amount: 50000,
      currency: 'XOF',
      category: 'Ventes',
      label: 'Encaissement API',
      channel: 'BANK_TRANSFER',
      occurredAt: '2026-12-09T10:00:00Z',
      status: 'VALIDATED',
    };

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRootFn(container);

    await act(async () => {
      root!.render(
        React.createElement(TransactionDetailDrawer, {
          transaction: txWithoutRef,
          allTransactions: [txWithoutRef],
          hideBalances: false,
          onClose: () => {},
          onRequestCompensate: () => {},
        })
      );
    });

    const txDrawerText = container.textContent ?? '';
    assert.doesNotMatch(txDrawerText, /NW-2026-/);
    assert.match(txDrawerText, /Référence comptable non attribuée/);

    // ContactDetailDrawer ne doit pas mélanger deux entreprises ayant un client homonyme
    const contact: ClientProspect = {
      id: 'cl-1',
      businessSpaceId: 'biz-demo-1',
      activityId: 'act-demo-1',
      name: 'Client Homonyme',
      type: 'CLIENT',
      pipelineStatus: 'Client',
      city: 'Ouagadougou',
      phone: '+22670000000',
      email: 'homonyme@example.com',
      totalBilled: 0,
      currency: 'XOF',
    };
    const crossInvoices: InvoiceItem[] = [
      {
        id: 'inv-biz1',
        businessSpaceId: 'biz-demo-1',
        activityId: 'act-demo-1',
        reference: 'FAC-2026-0044',
        invoiceType: 'Facture standard',
        clientName: 'Client Homonyme',
        amount: 100000,
        paidAmount: 50000,
        currency: 'XOF',
        status: 'PARTIELLE',
        locked: true,
        issuedAt: '2026-12-01',
        dueDate: '2026-12-31',
      },
      {
        id: 'inv-biz2',
        businessSpaceId: 'biz-demo-2',
        activityId: 'act-demo-2',
        reference: 'FAC-2026-0099',
        invoiceType: 'Facture standard',
        clientName: 'Client Homonyme',
        amount: 999000,
        paidAmount: 0,
        currency: 'XOF',
        status: 'ÉMISE',
        locked: true,
        issuedAt: '2026-12-01',
        dueDate: '2026-12-31',
      },
    ];
    const crossPayments: BusinessPayment[] = [
      {
        id: 'pay-b1',
        businessSpaceId: 'biz-demo-1',
        activityId: 'act-demo-1',
        invoiceId: 'inv-biz1',
        invoiceRef: 'FAC-2026-0044',
        referenceCode: 'PAY-2026-0004',
        method: 'Virement',
        destinationAccount: 'BOA',
        amount: 50000,
        fees: 0,
        currency: 'XOF',
        status: 'Confirmé',
        paidAt: '2026-12-05',
      },
      {
        id: 'pay-b2',
        businessSpaceId: 'biz-demo-2',
        activityId: 'act-demo-2',
        invoiceId: 'inv-biz2',
        invoiceRef: 'FAC-2026-0099',
        referenceCode: 'PAY-2026-0077',
        method: 'Espèces',
        destinationAccount: 'Caisse',
        amount: 25000,
        fees: 0,
        currency: 'XOF',
        status: 'Confirmé',
        paidAt: '2026-12-05',
      },
    ];

    await act(async () => {
      root!.render(
        React.createElement(ContactDetailDrawer, {
          contact,
          quotes: [] as QuoteItem[],
          invoices: crossInvoices,
          payments: crossPayments,
          hideBalances: false,
          onClose: () => {},
          onUpdatePipeline: () => {},
          onConvertProspect: () => {},
          onCreateQuoteForContact: () => {},
        })
      );
    });

    await act(async () => {
      findButtonByText(container, 'factures').click();
    });
    assert.ok(container.textContent?.includes('FAC-2026-0044'));
    assert.ok(!container.textContent?.includes('FAC-2026-0099'));

    await act(async () => {
      findButtonByText(container, 'paiements').click();
    });
    assert.ok(container.textContent?.includes('PAY-2026-0004'));
    assert.ok(!container.textContent?.includes('PAY-2026-0077'));

    // InvoiceDetailDrawer affiche la référence PAY-* du paiement rattaché et les liens quoteRef / creditNoteRef
    await act(async () => {
      root!.render(
        React.createElement(InvoiceDetailDrawer, {
          invoice: {
            ...crossInvoices[0],
            quoteRef: 'DEV-2026-0001',
            creditNoteRef: 'AVO-2026-0001',
          },
          payments: crossPayments,
          hideBalances: false,
          onClose: () => {},
          onRecordPayment: () => {},
          onCreateCreditNote: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('PAY-2026-0004'));
    assert.ok(container.textContent?.includes('DEV-2026-0001'));
    assert.ok(container.textContent?.includes('AVO-2026-0001'));
    assert.ok(!container.textContent?.includes('PAY-2026-0077'));
  });

  it('T3 & T9 & T10-UI: affiche PAY-* dans BusinessPaymentsSection, filtre ANNULÉE dans BusinessInvoicesSection, et délègue ACT vide dans SpaceModals', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRootFn(container);

    // 1. BusinessPaymentsSection affiche PAY-2026-0001
    await act(async () => {
      root!.render(
        React.createElement(BusinessPaymentsSection, {
          scopedPayments: [DEMO_PAYMENTS[0]],
          overdueInvoices: [],
          reminderLogs: [],
          hideBalances: false,
          paymentSubTab: 'payments',
          onPaymentSubTabChange: () => {},
          isActionLoading: false,
          busyActionId: null,
          onOpenPaymentModal: () => {},
          onApproveReminder: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('PAY-2026-0001'));

    // 2. BusinessInvoicesSection inclut le filtre ANNULÉE
    await act(async () => {
      root!.render(
        React.createElement(BusinessInvoicesSection, {
          scopedInvoices: [
            {
              ...DEMO_INVOICES[0],
              status: 'ANNULÉE',
              creditNoteRef: 'AVO-2026-0001',
            },
          ],
          billedTotalXof: 0,
          unpaidReceivablesXof: 0,
          overdueInvoices: [],
          hideBalances: false,
          invoiceFilter: 'ANNULÉE',
          onInvoiceFilterChange: () => {},
          onSelectInvoice: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('ANNULÉE'));
    assert.ok(container.textContent?.includes('AVO-2026-0001'));

    // 3. BusinessTransactionsSection filtre par referenceCode NW-*
    await act(async () => {
      root!.render(
        React.createElement(BusinessTransactionsSection, {
          scopedTransactions: [
            {
              id: 'tx-b-1',
              accountId: 'acc-1',
              accountName: 'BOA',
              spaceType: 'BUSINESS',
              businessSpaceId: 'biz-demo-1',
              direction: 'CREDIT',
              entryKind: 'INCOME',
              amount: 10000,
              currency: 'XOF',
              category: 'Ventes',
              label: 'Vente comptoir',
              channel: 'CASH',
              occurredAt: '2026-12-09',
              status: 'VALIDATED',
              referenceCode: 'NW-2026-000005',
            },
          ],
          hideBalances: false,
          searchQuery: 'NW-2026-000005',
          onSearchQueryChange: () => {},
          onOpenModal: () => {},
          onSelectTransaction: () => {},
          onRequestCompensate: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('NW-2026-000005'));
    assert.ok(container.textContent?.includes('Vente comptoir'));

    // 3b. PersonalTransactionsSection affiche NW-2026-000008
    await act(async () => {
      root!.render(
        React.createElement(PersonalTransactionsSection, {
          accounts: [],
          allTransactions: [
            {
              id: 'tx-p-1',
              accountId: 'acc-p-1',
              accountName: 'Coris Bank',
              spaceType: 'PERSONAL',
              direction: 'DEBIT',
              entryKind: 'EXPENSE',
              amount: 15000,
              currency: 'XOF',
              category: 'Transport',
              label: 'Carburant perso',
              channel: 'CASH',
              occurredAt: '2026-12-09T10:00:00Z',
              status: 'VALIDATED',
              referenceCode: 'NW-2026-000008',
            },
          ],
          groupedTransactions: [
            {
              dateLabel: '09 déc. 2026',
              items: [
                {
                  id: 'tx-p-1',
                  accountId: 'acc-p-1',
                  accountName: 'Coris Bank',
                  spaceType: 'PERSONAL',
                  direction: 'DEBIT',
                  entryKind: 'EXPENSE',
                  amount: 15000,
                  currency: 'XOF',
                  category: 'Transport',
                  label: 'Carburant perso',
                  channel: 'CASH',
                  occurredAt: '2026-12-09T10:00:00Z',
                  status: 'VALIDATED',
                  referenceCode: 'NW-2026-000008',
                },
              ],
            },
          ],
          categoriesList: ['Transport'],
          xofStats: { income: 0, expense: 15000, net: -15000 },
          hideBalances: false,
          searchQuery: '',
          onSearchQueryChange: () => {},
          currencyFilter: 'ALL',
          onCurrencyFilterChange: () => {},
          txTab: 'ALL',
          onTxTabChange: () => {},
          accountFilter: 'ALL',
          onAccountFilterChange: () => {},
          categoryFilter: 'ALL',
          onCategoryFilterChange: () => {},
          filtersOpen: false,
          onFiltersOpenChange: () => {},
          onOpenModal: () => {},
          onSelectTransaction: () => {},
          onRequestCompensate: () => {},
        })
      );
    });
    assert.ok(container.textContent?.includes('NW-2026-000008'));
    assert.ok(container.textContent?.includes('Carburant perso'));

    // 4. SpaceModals new_activity transmet code = '' quand vide (plus de ACT-Date.now())
    let capturedActivityPayload: { code: string; name: string; sector: string } | null = null;
    await act(async () => {
      root!.render(
        React.createElement(SpaceModals, {
          modal: 'new_activity',
          onClose: () => {},
          spaceType: 'BUSINESS',
          activeBusinessId: 'biz-demo-1',
          accounts: [],
          activities: [],
          activeActivityId: 'ALL',
          onCreateBusiness: async () => {},
          onCreateActivity: async (p) => {
            capturedActivityPayload = p;
          },
          onCreateAccount: async () => {},
          onCreateTransaction: async () => {},
          onCreateTransfer: async () => ({
            transferGroupId: 'trf-1',
            entriesCount: 2,
          }),
        })
      );
    });

    const inputs = Array.from(container.querySelectorAll('input')) as HTMLInputElement[];
    // inputs: [code, name, sector]
    await act(async () => {
      setReactInputValue(inputs[1], 'Logistique');
      setReactInputValue(inputs[2], 'Transport');
    });
    await act(async () => {
      findButtonByText(container, 'Valider et enregistrer').click();
    });
    assert.ok(capturedActivityPayload);
    assert.equal((capturedActivityPayload as { code: string }).code, '');
  });
});

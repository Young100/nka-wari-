/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { DemoSpacesRepository } from '../../repositories/spaces.repository.ts';
import { DemoAccountsRepository } from '../../repositories/accounts.repository.ts';
import { DemoLedgerRepository } from '../../repositories/ledger.repository.ts';
import { createDemoWorkspaceStore } from '../../services/data-source.service.ts';
import {
  buildBusinessExpenseRecord,
  buildBusinessPaymentRecord,
} from '../../hooks/useWorkspaceController.ts';
import {
  DEMO_ACCOUNTS,
  DEMO_BUSINESS_SPACES,
  DEMO_TRANSACTIONS,
} from '../../shared/demoData.ts';
import type {
  ClientProspect,
  QuoteItem,
  TransactionEntry,
} from '../../shared/types.ts';
import { QuoteWizardModal } from '../ModuleActionModals.tsx';
import { AssistantPanel } from '../AssistantPanel.tsx';

const UUID_SUFFIX_REGEX =
  /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('Lot A2.1 — Tests d’intégration repositories & contrôleur (identifiants techniques)', () => {
  it('I1: créations rapides d’espaces professionnels dans la même boucle produisent des IDs distincts et des relations intactes', async () => {
    const store = createDemoWorkspaceStore();
    const spacesRepo = new DemoSpacesRepository(store);
    const originalNow = Date.now;
    // Simule des appels strictement simultanés dans la même milliseconde
    Date.now = () => 1765300000000;

    try {
      const createdSpaces = [];
      for (let i = 0; i < 10; i += 1) {
        const space = await spacesRepo.createBusinessSpace({
          name: `Entreprise ${i}`,
          legalForm: 'SARL',
          activityName: `Activité ${i}`,
          sector: 'Commerce',
        });
        createdSpaces.push(space);
      }

      const spaceIds = new Set(createdSpaces.map((s) => s.id));
      const actIds = new Set(createdSpaces.flatMap((s) => s.activities.map((a) => a.id)));
      const localAccounts = store.accounts.filter((a) =>
        spaceIds.has(a.businessSpaceId ?? '')
      );
      const accIds = new Set(localAccounts.map((a) => a.id));

      assert.equal(spaceIds.size, 10);
      assert.equal(actIds.size, 10);
      assert.equal(accIds.size, 10);

      for (const space of createdSpaces) {
        assert.match(space.id, new RegExp(`^biz-${UUID_SUFFIX_REGEX.source}`));
        assert.equal(space.activities.length, 1);
        const act = space.activities[0];
        assert.match(act.id, new RegExp(`^act-${UUID_SUFFIX_REGEX.source}`));
        assert.equal(act.businessSpaceId, space.id);
        assert.equal(act.code, 'ACT-01', 'Le code métier ACT-01 doit être préservé');
        const linkedAcc = localAccounts.find((a) => a.businessSpaceId === space.id);
        assert.ok(linkedAcc);
        assert.match(linkedAcc.id, new RegExp(`^acc-${UUID_SUFFIX_REGEX.source}`));
        assert.equal(linkedAcc.activityId, act.id);
      }

      // Ajout rapide d'activités sur le premier espace créé
      const extraActs = [];
      for (let j = 0; j < 5; j += 1) {
        extraActs.push(
          await spacesRepo.createActivity({
            businessSpaceId: createdSpaces[0].id,
            name: `Branche ${j}`,
            sector: 'Services',
          })
        );
      }
      const extraActIds = new Set(extraActs.map((a) => a.id));
      assert.equal(extraActIds.size, 5);
      for (const act of extraActs) {
        assert.match(act.id, new RegExp(`^act-${UUID_SUFFIX_REGEX.source}`));
        assert.equal(act.businessSpaceId, createdSpaces[0].id);
      }
    } finally {
      Date.now = originalNow;
    }
  });

  it('I2: créations rapides de comptes avec solde initial produisent des IDs acc-* et tx-open-* distincts et liés', async () => {
    const store = createDemoWorkspaceStore();
    const accountsRepo = new DemoAccountsRepository(store);
    const originalNow = Date.now;
    Date.now = () => 1765300000000;

    try {
      const accounts = [];
      for (let i = 0; i < 8; i += 1) {
        accounts.push(
          await accountsRepo.createAccount({
            spaceType: 'PERSONAL',
            name: `Caisse rapide ${i}`,
            accountKind: 'CASH',
            providerName: 'Espèces',
            currency: 'XOF',
            openingBalance: 10000 + i * 100,
          })
        );
      }

      const accIds = new Set(accounts.map((a) => a.id));
      assert.equal(accIds.size, 8);

      const openingTxs = store.transactions.filter((t) => accIds.has(t.accountId));
      assert.equal(openingTxs.length, 8);
      const txIds = new Set(openingTxs.map((t) => t.id));
      assert.equal(txIds.size, 8);

      for (const acc of accounts) {
        assert.match(acc.id, new RegExp(`^acc-${UUID_SUFFIX_REGEX.source}`));
        const tx = openingTxs.find((t) => t.accountId === acc.id);
        assert.ok(tx);
        assert.match(tx.id, new RegExp(`^tx-open-${UUID_SUFFIX_REGEX.source}`));
        assert.match(tx.referenceCode ?? '', /^NW-\d{4}-\d{6}$/);
      }
    } finally {
      Date.now = originalNow;
    }
  });

  it('I3 & I4: transactions successives, compensations et transferts enchaînés dans la même milliseconde restent sans collision', async () => {
    const store = createDemoWorkspaceStore();
    const ledgerRepo = new DemoLedgerRepository(store);
    const originalNow = Date.now;
    Date.now = () => 1765300000000;

    try {
      const targetAcc = store.accounts.find((a) => a.id === 'acc-p-1')!;
      const secondaryAcc = store.accounts.find((a) => a.id === 'acc-p-3')!;

      const createdTxs: TransactionEntry[] = [];
      for (let i = 0; i < 6; i += 1) {
        createdTxs.push(
          await ledgerRepo.createTransaction({
            accountId: targetAcc.id,
            direction: 'CREDIT',
            amount: 5000,
            category: 'Test',
            label: `Recette rapide ${i}`,
            channel: 'CASH',
          })
        );
      }

      const txIds = new Set(createdTxs.map((t) => t.id));
      assert.equal(txIds.size, 6);
      for (const tx of createdTxs) {
        assert.match(tx.id, new RegExp(`^tx-${UUID_SUFFIX_REGEX.source}`));
        assert.match(tx.referenceCode ?? '', /^NW-\d{4}-\d{6}$/);
      }

      // Compensations rapides
      const comps = [];
      for (const tx of createdTxs) {
        comps.push(await ledgerRepo.createCompensation({ originalTransactionId: tx.id }));
      }
      const compIds = new Set(comps.map((c) => c.id));
      assert.equal(compIds.size, 6);
      comps.forEach((c, idx) => {
        assert.match(c.id, new RegExp(`^tx-comp-${UUID_SUFFIX_REGEX.source}`));
        assert.equal(c.reversalOfId, createdTxs[idx].id);
      });

      // Transferts enchaînés
      const transferGroups = [];
      for (let i = 0; i < 5; i += 1) {
        transferGroups.push(
          await ledgerRepo.createTransfer({
            sourceAccountId: targetAcc.id,
            targetAccountId: secondaryAcc.id,
            amount: 1000,
            label: `Transfert enchaîné ${i}`,
            transferGroupId: `550e8400-e29b-41d4-a716-44665544010${i}`,
            occurredAt: '2026-12-09T10:00:00.000Z',
          })
        );
      }
      const grpIds = new Set(transferGroups.map((g) => g.transferGroupId));
      assert.equal(grpIds.size, 5);
      for (const grpId of grpIds) {
        assert.match(grpId, new RegExp(`^trf-${UUID_SUFFIX_REGEX.source}`));
        const pair = store.transactions.filter((t) => t.transferGroupId === grpId);
        assert.equal(pair.length, 2);
        const debit = pair.find((p) => p.direction === 'DEBIT');
        const credit = pair.find((p) => p.direction === 'CREDIT');
        assert.ok(debit && credit);
        assert.match(debit.id, new RegExp(`^tx-d-${UUID_SUFFIX_REGEX.source}`));
        assert.match(credit.id, new RegExp(`^tx-c-${UUID_SUFFIX_REGEX.source}`));
        assert.notEqual(debit.id, credit.id);
      }
    } finally {
      Date.now = originalNow;
    }
  });

  it('I5: créations successives de paiements et dépenses via helpers du contrôleur gardent des IDs uniques et préservent les refs commerciales & DEMO', () => {
    const originalNow = Date.now;
    Date.now = () => 1765300000000;

    try {
      const payments = [];
      const expenses = [];
      for (let i = 0; i < 10; i += 1) {
        payments.push(
          buildBusinessPaymentRecord({
            businessSpaces: DEMO_BUSINESS_SPACES,
            workspaceId: 'biz-demo-1',
            activityId: 'act-demo-1',
            invoiceRef: 'FAC-2026-041',
            referenceCode: `PAY-2026-${String(i + 4).padStart(4, '0')}`,
            amount: 10000,
            fees: 0,
            method: 'Virement bancaire',
            destinationAccount: 'BOA Entreprise',
            status: 'Confirmé',
          })
        );
        expenses.push(
          buildBusinessExpenseRecord({
            businessSpaces: DEMO_BUSINESS_SPACES,
            workspaceId: 'biz-demo-1',
            activityId: 'act-demo-1',
            label: `Achat ${i}`,
            vendor: 'Fournisseur',
            category: 'Achats',
            amount: 5000,
            stage: 'Payée',
            channel: 'CASH',
          })
        );
      }

      assert.equal(new Set(payments.map((p) => p.id)).size, 10);
      assert.equal(new Set(expenses.map((e) => e.id)).size, 10);
      payments.forEach((p, idx) => {
        assert.match(p.id, new RegExp(`^pay-${UUID_SUFFIX_REGEX.source}`));
        assert.equal(
          p.referenceCode,
          `PAY-2026-${String(idx + 4).padStart(4, '0')}`,
          'La référence commerciale PAY fournie doit utiliser 4 chiffres en A2.2a'
        );
      });
      expenses.forEach((e) => {
        assert.match(e.id, new RegExp(`^exp-${UUID_SUFFIX_REGEX.source}`));
      });

      // Préservation stricte des IDs et relations de démonstration existants
      assert.equal(DEMO_BUSINESS_SPACES[0].id, 'biz-demo-1');
      assert.equal(DEMO_ACCOUNTS[0].id, 'acc-p-1');
      const reversalTx = DEMO_TRANSACTIONS.find((t) => t.id === 'tx-p-8');
      assert.equal(reversalTx?.reversalOfId, 'tx-p-7');
      const transferPair = DEMO_TRANSACTIONS.filter(
        (t) => t.transferGroupId === 'trf-demo-001'
      );
      assert.equal(transferPair.length, 2);
    } finally {
      Date.now = originalNow;
    }
  });
});

describe('Lot A2.1 — Tests d’intégration DOM React/JSDOM (QuoteWizardModal & AssistantPanel)', () => {
  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let createRootFn: typeof import('react-dom/client').createRoot;
  let prevWindowDesc: PropertyDescriptor | undefined;
  let prevDocumentDesc: PropertyDescriptor | undefined;
  let prevNavigatorDesc: PropertyDescriptor | undefined;
  let prevFetchDesc: PropertyDescriptor | undefined;
  let prevActEnv: unknown;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'http://localhost:3000/',
    });
    dom.window.HTMLElement.prototype.scrollIntoView = () => {};
    prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    prevDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    prevFetchDesc = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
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
      HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    ({ createRoot: createRootFn } = await import('react-dom/client'));
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    if (prevFetchDesc) {
      Object.defineProperty(globalThis, 'fetch', prevFetchDesc);
    }
  });

  after(() => {
    if (prevWindowDesc) {
      Object.defineProperty(globalThis, 'window', prevWindowDesc);
    }
    if (prevDocumentDesc) {
      Object.defineProperty(globalThis, 'document', prevDocumentDesc);
    }
    if (prevNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      prevActEnv as boolean | undefined;
    dom.window.close();
  });

  function setInputValue(input: HTMLInputElement, value: string) {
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

  it('I6 (QuoteWizardModal): création de plusieurs lignes successives dans la même milliseconde produit des IDs line-<UUID> distincts sans interférence', async () => {
    const originalNow = Date.now;
    Date.now = () => 1765300000000;
    let savedQuote: Omit<QuoteItem, 'id'> | null = null;

    const clients: ClientProspect[] = [
      {
        id: 'cli-1',
        businessSpaceId: 'biz-1',
        activityId: 'act-1',
        name: 'Client Test SARL',
        type: 'CLIENT',
        pipelineStatus: 'Gagné',
        city: 'Ouagadougou',
        phone: '+22670000001',
        email: 'client@example.com',
        totalBilled: 0,
        currency: 'XOF',
      },
    ];

    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRootFn(container);

      await act(async () => {
        root!.render(
          React.createElement(QuoteWizardModal, {
            open: true,
            onClose: () => {},
            businessSpaceId: 'biz-1',
            activityId: 'act-1',
            clients,
            onSave: (q) => {
              savedQuote = q;
            },
          })
        );
      });

      // Étape 1 -> Étape 2
      await act(async () => {
        findButtonByText(container, 'Suivant').click();
      });

      // Ajouter 3 nouvelles lignes dans la même milliseconde simulée
      for (let i = 0; i < 3; i += 1) {
        await act(async () => {
          findButtonByText(container, 'Ajouter une ligne').click();
        });
      }

      const descInputs = Array.from(
        container.querySelectorAll('input[placeholder="Désignation"]')
      ) as HTMLInputElement[];
      assert.equal(descInputs.length, 4);

      const priceInputs = Array.from(
        container.querySelectorAll('input[type="number"]')
      ) as HTMLInputElement[];

      await act(async () => {
        setInputValue(descInputs[1], 'Ligne B');
        setInputValue(priceInputs[3], '10000');
        setInputValue(descInputs[2], 'Ligne C');
        setInputValue(priceInputs[5], '20000');
        setInputValue(descInputs[3], 'Ligne D');
        setInputValue(priceInputs[7], '30000');
      });

      // Étape 2 -> 3 -> 4 -> Émettre
      await act(async () => {
        findButtonByText(container, 'Suivant').click();
      });
      await act(async () => {
        findButtonByText(container, 'Suivant').click();
      });
      await act(async () => {
        findButtonByText(container, 'Émettre le devis').click();
      });

      assert.ok(savedQuote);
      const q = savedQuote as Omit<QuoteItem, 'id'>;
      assert.equal(q.lines?.length, 4);
      const lineIds = new Set(q.lines?.map((l) => l.id));
      assert.equal(lineIds.size, 4);
      for (const line of q.lines ?? []) {
        assert.match(line.id, new RegExp(`^line-${UUID_SUFFIX_REGEX.source}`));
      }
      assert.deepEqual(
        q.lines?.map((l) => l.description),
        ['Prestation de service ou fourniture', 'Ligne B', 'Ligne C', 'Ligne D']
      );
      assert.equal(
        q.reference,
        undefined,
        'QuoteWizardModal ne doit plus fabriquer de référence DEV aléatoire'
      );
    } finally {
      Date.now = originalNow;
    }
  });

  it('I7 (AssistantPanel): envois rapides et réinitialisation produisent des clés React et messages sans collision Date.now()', async () => {
    const originalNow = Date.now;
    Date.now = () => 1765300000000;
    const consoleErrors: string[] = [];
    const origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      consoleErrors.push(args.map((a) => String(a)).join(' '));
      origConsoleError(...args);
    };

    let replyCount = 0;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async () => {
        replyCount += 1;
        return new Response(
          JSON.stringify({
            reply: `Réponse simulée #${replyCount}`,
            model: 'gemini-4-hydrogen',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      },
    });

    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRootFn(container);

      await act(async () => {
        root!.render(
          React.createElement(AssistantPanel, {
            contextSummary: 'Espace Personnel XOF',
          })
        );
      });

      for (const promptText of ['Question 1', 'Question 2']) {
        const textInput = container.querySelector(
          'input[type="text"]'
        ) as HTMLInputElement;
        await act(async () => {
          setInputValue(textInput, promptText);
        });
        await act(async () => {
          findButtonByText(container, 'Envoyer').click();
        });
      }

      const content = container.textContent ?? '';
      assert.match(content, /Question 1/);
      assert.match(content, /Réponse simulée #1/);
      assert.match(content, /Question 2/);
      assert.match(content, /Réponse simulée #2/);

      await act(async () => {
        findButtonByText(container, 'Réinitialiser').click();
      });
      assert.match(container.textContent ?? '', /Conversation réinitialisée/);

      const duplicateKeyWarnings = consoleErrors.filter((msg) =>
        /same key|duplicate key/i.test(msg)
      );
      assert.equal(
        duplicateKeyWarnings.length,
        0,
        `Avertissements de clés React dupliquées détectés : ${duplicateKeyWarnings.join('\n')}`
      );
    } finally {
      Date.now = originalNow;
      console.error = origConsoleError;
    }
  });
});

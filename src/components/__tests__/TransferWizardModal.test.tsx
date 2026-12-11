/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import type { FinancialAccount } from '../../shared/types.ts';
import type { CreateTransferDto, TransferExecutionResult } from '../../types/dto.ts';
import {
  AuthenticatedLedgerRepository,
  DemoLedgerRepository,
} from '../../repositories/ledger.repository.ts';
import { createDemoWorkspaceStore } from '../../services/data-source.service.ts';
import type { ApiService } from '../../services/api.service.ts';
import { executeTransferWithSync } from '../../hooks/useWorkspaceController.ts';
import { TransferWizardModal } from '../TransferWizardModal.tsx';

function makeAccounts(
  sourceBalance = 120000,
  targetBalance = 35000
): FinancialAccount[] {
  return [
    {
      id: 'acc-src',
      spaceType: 'PERSONAL',
      name: 'Orange Money Perso',
      accountKind: 'ORANGE_MONEY',
      providerName: 'Orange Money',
      currency: 'XOF',
      computedBalance: sourceBalance,
      status: 'ACTIF',
    },
    {
      id: 'acc-tgt',
      spaceType: 'PERSONAL',
      name: 'Caisse Espèces',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      computedBalance: targetBalance,
      status: 'ACTIF',
    },
  ];
}

function setReactInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  );
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const buttons = Array.from(container.querySelectorAll('button'));
  const found = buttons.find((btn) => btn.textContent?.includes(text));
  if (!found) {
    throw new Error(`Bouton introuvable avec le texte: "${text}"`);
  }
  return found;
}

describe('Lot A1.1 — Tests unitaires contrat transfert & repositories', () => {
  it('T4-unit (Demo): DemoLedgerRepository + executeTransferWithSync retournent le transferGroupId réel et les soldes persistés', async () => {
    const store = createDemoWorkspaceStore();
    const repo = new DemoLedgerRepository(store);
    const sameCurrencyAccounts = store.accounts.filter(
      (a) => a.spaceType === 'PERSONAL' && a.currency === 'XOF'
    );
    assert.ok(sameCurrencyAccounts.length >= 2);
    const src = sameCurrencyAccounts[0];
    const tgt = sameCurrencyAccounts[1];

    const result = await executeTransferWithSync({
      payload: {
        sourceAccountId: src.id,
        targetAccountId: tgt.id,
        amount: 5000,
        label: 'Test transfert démo',
      },
      accounts: store.accounts,
      mode: 'DEMO',
      createTransfer: (input) => repo.createTransfer(input),
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: store.accounts.map((a) => ({ ...a })),
      }),
    });

    assert.match(
      result.transferGroupId,
      /^trf-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    assert.equal(result.entriesCount, 2);
    assert.equal(result.balancesSynced, true);
    assert.equal(result.sourceBalanceAfter, src.computedBalance - 5000);
    assert.equal(result.targetBalanceAfter, tgt.computedBalance + 5000);
  });

  it('T4-unit (Auth): AuthenticatedLedgerRepository + executeTransferWithSync propagent le UUID serveur et gèrent un échec de post-sync sans throw', async () => {
    const serverUuid = '8b1e3f2a-4c5d-4e6f-9a0b-1234567890ab';
    const fakeApi = {
      post: async <T,>(_path: string, _body: unknown) =>
        ({ transferGroupId: serverUuid, entriesCount: 2 }) as T,
    } as unknown as ApiService;

    const repo = new AuthenticatedLedgerRepository(fakeApi);
    const initialAccounts = makeAccounts(100000, 20000);

    const syncedResult = await executeTransferWithSync({
      payload: {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 15000,
        label: 'Transfert API authentifié',
      },
      accounts: initialAccounts,
      mode: 'AUTHENTICATED',
      createTransfer: (input) => repo.createTransfer(input),
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: makeAccounts(85000, 35000),
      }),
    });

    assert.equal(syncedResult.transferGroupId, serverUuid);
    assert.equal(syncedResult.entriesCount, 2);
    assert.equal(syncedResult.balancesSynced, true);
    assert.equal(syncedResult.sourceBalanceAfter, 85000);
    assert.equal(syncedResult.targetBalanceAfter, 35000);

    const unsyncedResult = await executeTransferWithSync({
      payload: {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 15000,
        label: 'Transfert avec erreur post-sync',
      },
      accounts: initialAccounts,
      mode: 'AUTHENTICATED',
      createTransfer: (input) => repo.createTransfer(input),
      syncAfterTransfer: async () => {
        throw new Error('Timeout réseau post-sync');
      },
    });

    assert.equal(unsyncedResult.transferGroupId, serverUuid);
    assert.equal(unsyncedResult.balancesSynced, false);
    assert.equal(unsyncedResult.sourceBalanceAfter, null);
    assert.equal(unsyncedResult.targetBalanceAfter, null);
  });

  it('T4-unit (Validation DTO serveur): rejette une réponse API sans transferGroupId valide', async () => {
    const brokenApi = {
      post: async <T,>() => ({ transferGroupId: '   ', entriesCount: 2 }) as T,
    } as unknown as ApiService;
    const repo = new AuthenticatedLedgerRepository(brokenApi);

    await assert.rejects(
      () =>
        repo.createTransfer({
          sourceAccountId: 'acc-src',
          targetAccountId: 'acc-tgt',
          amount: 1000,
          label: 'Test',
        }),
      /référence de groupe valide/i
    );
  });
});

describe('Lot A1.1 — Tests d’intégration DOM React/JSDOM (TransferWizardModal)', () => {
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
    if (prevWindowDesc) {
      Object.defineProperty(globalThis, 'window', prevWindowDesc);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
    if (prevDocumentDesc) {
      Object.defineProperty(globalThis, 'document', prevDocumentDesc);
    } else {
      delete (globalThis as { document?: unknown }).document;
    }
    if (prevNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      prevActEnv as boolean | undefined;
    dom.window.close();
  });

  async function mountWizard(props: {
    open: boolean;
    accounts: FinancialAccount[];
    onClose?: () => void;
    onCreateTransfer: (payload: CreateTransferDto) => Promise<TransferExecutionResult>;
  }) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRootFn(container);
    const renderProps = {
      onClose: props.onClose ?? (() => {}),
      open: props.open,
      accounts: props.accounts,
      onCreateTransfer: props.onCreateTransfer,
    };
    await act(async () => {
      root!.render(React.createElement(TransferWizardModal, renderProps));
    });
    return async (next: Partial<typeof renderProps>) => {
      await act(async () => {
        root!.render(
          React.createElement(TransferWizardModal, {
            ...renderProps,
            ...next,
          })
        );
      });
    };
  }

  async function advanceToStep3AndConfirm(
    amount = '25000',
    label = 'Alimentation caisse test'
  ) {
    await act(async () => {
      findButtonByText(container, 'Continuer').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);

    const numberInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement | null;
    assert.ok(numberInput, 'Champ montant attendu à l’étape 2');
    const textInputs = Array.from(container.querySelectorAll('input')).filter(
      (i) => i.type !== 'number'
    );
    const labelInput = textInputs[textInputs.length - 1] as
      | HTMLInputElement
      | undefined;
    assert.ok(labelInput, 'Champ motif attendu à l’étape 2');

    await act(async () => {
      setReactInputValue(numberInput, amount);
      setReactInputValue(labelInput, label);
    });

    await act(async () => {
      findButtonByText(container, 'Vérifier le transfert').click();
    });
    assert.match(container.textContent ?? '', /Étape 3\/4/);

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });
  }

  it('T1: conserve étape 4, receiptData et transferGroupId réel après mise à jour de accounts suite à un transfert réussi', async () => {
    const realUuid = '11223344-5566-4778-99aa-bbccddeeff00';
    let rerenderFn!: (next: {
      open?: boolean;
      accounts?: FinancialAccount[];
    }) => Promise<void>;

    const rerender = await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async () => {
        const updatedAccounts = makeAccounts(95000, 60000);
        await rerenderFn({ accounts: updatedAccounts });
        return {
          transferGroupId: realUuid,
          entriesCount: 2,
          balancesSynced: true,
          sourceBalanceAfter: 95000,
          targetBalanceAfter: 60000,
        };
      },
    });
    rerenderFn = rerender;

    await advanceToStep3AndConfirm('25000', 'Transfert Perso');

    // Simuler une re-synchronisation supplémentaire qui crée une nouvelle référence de tableau accounts
    await rerender({ accounts: makeAccounts(95000, 60000) });
    // Même si accounts devenait temporairement vide (< 2), le reçu Step 4 reste visible
    await rerender({ accounts: [] });

    const text = container.textContent ?? '';
    assert.match(text, /Étape 4\/4/);
    assert.match(text, /Transfert enregistré/);
    assert.ok(text.includes(realUuid), 'La référence réelle du transfert doit être affichée');
    assert.doesNotMatch(text, /NW-TR-/);
    assert.match(text, /95[\s\u00a0\u202f]?000/);
    assert.match(text, /60[\s\u00a0\u202f]?000/);

    // Vérification du contenu du reçu téléchargé
    let capturedBlob: Blob | null = null;
    let capturedDownloadName = '';
    URL.createObjectURL = (blob: Blob) => {
      capturedBlob = blob;
      return 'blob:test-receipt';
    };
    URL.revokeObjectURL = () => {};
    const origClick = dom.window.HTMLAnchorElement.prototype.click;
    dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      capturedDownloadName = this.download;
    };

    try {
      await act(async () => {
        findButtonByText(container, 'Télécharger le reçu').click();
      });
    } finally {
      dom.window.HTMLAnchorElement.prototype.click = origClick;
    }

    assert.equal(capturedDownloadName, `recu-${realUuid}.txt`);
    assert.ok(capturedBlob);
    const downloadedText = await (capturedBlob as Blob).text();
    assert.ok(downloadedText.includes(`Référence : ${realUuid}`));
    assert.doesNotMatch(downloadedText, /NW-TR-/);
    assert.match(downloadedText, /95[\s\u00a0\u202f]?000/);
    assert.match(downloadedText, /60[\s\u00a0\u202f]?000/);
  });

  it('T1b: affiche un état explicite "En cours de synchronisation (non disponible)" sans estimation locale si post-sync échoue', async () => {
    const serverRef = '99887766-5544-4332-8110-001122334455';
    await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async () => ({
        transferGroupId: serverRef,
        entriesCount: 2,
        balancesSynced: false,
        sourceBalanceAfter: null,
        targetBalanceAfter: null,
      }),
    });

    await advanceToStep3AndConfirm('25000', 'Sans post-sync');

    const text = container.textContent ?? '';
    assert.match(text, /Étape 4\/4/);
    assert.ok(text.includes(serverRef));
    assert.match(text, /En cours de synchronisation \(non disponible\)/);
    // Vérifie qu'aucun solde calculé localement (120000 - 25000 = 95000 / 35000 + 25000 = 60000) n'est affiché
    assert.doesNotMatch(text, /95[\s\u00a0\u202f]?000/);
    assert.doesNotMatch(text, /60[\s\u00a0\u202f]?000/);
  });

  it('T2: préserve les champs saisis et l’étape active quand accounts change de référence pendant la saisie', async () => {
    const rerender = await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async () => ({
        transferGroupId: 'trf-local-1',
        entriesCount: 2,
        balancesSynced: true,
        sourceBalanceAfter: 105000,
        targetBalanceAfter: 50000,
      }),
    });

    await act(async () => {
      findButtonByText(container, 'Continuer').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);

    const numberInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement;
    const textInput = Array.from(container.querySelectorAll('input')).find(
      (i) => i.type !== 'number'
    ) as HTMLInputElement;

    await act(async () => {
      setReactInputValue(numberInput, '15000');
      setReactInputValue(textInput, 'Libellé en cours de saisie');
    });

    // Changement de référence de tableau accounts (simulation d'un refresh parent)
    await rerender({ accounts: makeAccounts(125000, 40000) });

    assert.match(container.textContent ?? '', /Étape 2\/4/);
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      '15000'
    );
    const preservedLabel = Array.from(container.querySelectorAll('input')).find(
      (i) => i.type !== 'number'
    ) as HTMLInputElement;
    assert.equal(preservedLabel.value, 'Libellé en cours de saisie');

    // Passage à l'étape 3 suivi d'un nouveau changement de référence
    await act(async () => {
      findButtonByText(container, 'Vérifier le transfert').click();
    });
    assert.match(container.textContent ?? '', /Étape 3\/4/);
    await rerender({ accounts: makeAccounts(126000, 41000) });
    assert.match(container.textContent ?? '', /Étape 3\/4/);
    assert.match(container.textContent ?? '', /Libellé en cours de saisie/);
  });

  it('T3: réinitialise le formulaire et efface l’ancien reçu à la fermeture puis réouverture', async () => {
    const firstRef = 'trf-local-90001';
    const rerender = await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async () => ({
        transferGroupId: firstRef,
        entriesCount: 2,
        balancesSynced: true,
        sourceBalanceAfter: 100000,
        targetBalanceAfter: 55000,
      }),
    });

    await advanceToStep3AndConfirm('20000', 'Premier transfert');
    assert.match(container.textContent ?? '', /Étape 4\/4/);
    assert.ok((container.textContent ?? '').includes(firstRef));

    // Fermeture (open: true -> false)
    await rerender({ open: false });
    assert.equal(container.textContent, '');

    // Réouverture (open: false -> true)
    await rerender({ open: true, accounts: makeAccounts(100000, 55000) });
    const reopenedText = container.textContent ?? '';
    assert.match(reopenedText, /Étape 1\/4/);
    assert.doesNotMatch(reopenedText, new RegExp(firstRef));
    assert.doesNotMatch(reopenedText, /Transfert enregistré/);

    await act(async () => {
      findButtonByText(container, 'Continuer').click();
    });
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      ''
    );
    const reopenedLabel = Array.from(container.querySelectorAll('input')).find(
      (i) => i.type !== 'number'
    ) as HTMLInputElement;
    assert.equal(reopenedLabel.value, 'Transfert interne de trésorerie');
  });

  it('T4-UI: accepte et affiche fidèlement les références Demo (trf-local-...) comme Auth (UUID)', async () => {
    const demoRef = 'trf-local-1765200000000';
    await mountWizard({
      open: true,
      accounts: makeAccounts(90000, 10000),
      onCreateTransfer: async () => ({
        transferGroupId: demoRef,
        entriesCount: 2,
        balancesSynced: true,
        sourceBalanceAfter: 80000,
        targetBalanceAfter: 20000,
      }),
    });

    await advanceToStep3AndConfirm('10000', 'Test format démo');
    assert.ok((container.textContent ?? '').includes(demoRef));
    assert.doesNotMatch(container.textContent ?? '', /NW-TR-/);
  });

  it('T5: en cas d’erreur lors du transfert, conserve les données saisies et permet de réessayer', async () => {
    let attempts = 0;
    const retryUuid = 'aaaa1111-2222-4333-8444-555566667777';

    await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('Erreur temporaire serveur ledger.');
        }
        return {
          transferGroupId: retryUuid,
          entriesCount: 2,
          balancesSynced: true,
          sourceBalanceAfter: 108000,
          targetBalanceAfter: 47000,
        };
      },
    });

    await advanceToStep3AndConfirm('12000', 'Tentative avec retry');

    const errorText = container.textContent ?? '';
    assert.match(errorText, /Étape 3\/4/);
    assert.match(errorText, /Erreur temporaire serveur ledger\./);
    assert.match(errorText, /Tentative avec retry/);

    // Deuxième tentative directe depuis l'étape 3 avec les données préservées
    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    const successText = container.textContent ?? '';
    assert.equal(attempts, 2);
    assert.match(successText, /Étape 4\/4/);
    assert.ok(successText.includes(retryUuid));
    assert.match(successText, /108[\s\u00a0\u202f]?000/);
    assert.match(successText, /47[\s\u00a0\u202f]?000/);
  });
});

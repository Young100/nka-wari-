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
import {
  createTransferAttemptRegistry,
  executeTransferWithSync,
} from '../../hooks/useWorkspaceController.ts';
import { TransferWizardModal } from '../TransferWizardModal.tsx';
import { clearTransferUi } from '../../utils/transfer-intent-storage.ts';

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

    const demoGroupId = '550e8400-e29b-41d4-a716-446655440001';
    const demoOccurredAt = '2026-12-09T10:00:00.000Z';

    const result = await executeTransferWithSync({
      payload: {
        sourceAccountId: src.id,
        targetAccountId: tgt.id,
        amount: 5000,
        label: 'Test transfert démo',
        transferGroupId: demoGroupId,
        occurredAt: demoOccurredAt,
      },
      accounts: store.accounts,
      mode: 'DEMO',
      createTransfer: (input) => repo.createTransfer(input),
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: store.accounts.map((a) => ({ ...a })),
      }),
    });

    assert.equal(result.transferGroupId, `trf-${demoGroupId}`);
    assert.equal(result.entriesCount, 2);
    assert.equal(result.balancesSynced, true);
    assert.equal(result.sourceBalanceAfter, src.computedBalance - 5000);
    assert.equal(result.targetBalanceAfter, tgt.computedBalance + 5000);
  });

  it('T4-unit (Auth): AuthenticatedLedgerRepository + executeTransferWithSync propagent la clé UUID + occurredAt et gèrent un échec de post-sync sans throw', async () => {
    const serverUuid = '8b1e3f2a-4c5d-4e6f-9a0b-1234567890ab';
    const sentBodies: unknown[] = [];
    const fakeApi = {
      post: async <T,>(_path: string, body: unknown) => {
        sentBodies.push(body);
        return { transferGroupId: serverUuid, entriesCount: 2 } as T;
      },
    } as unknown as ApiService;

    const repo = new AuthenticatedLedgerRepository(fakeApi);
    const initialAccounts = makeAccounts(100000, 20000);
    const fixedOccurredAt = '2026-12-09T11:30:00.000Z';

    const syncedResult = await executeTransferWithSync({
      payload: {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 15000,
        label: 'Transfert API authentifié',
        transferGroupId: serverUuid,
        occurredAt: fixedOccurredAt,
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
    assert.equal((sentBodies[0] as { transferGroupId?: string }).transferGroupId, serverUuid);
    assert.equal((sentBodies[0] as { occurredAt?: string }).occurredAt, fixedOccurredAt);

    const unsyncedResult = await executeTransferWithSync({
      payload: {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 15000,
        label: 'Transfert avec erreur post-sync',
        transferGroupId: serverUuid,
        occurredAt: fixedOccurredAt,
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

  it('T4-unit (Validation DTO client & serveur): rejette une clé transferGroupId / occurredAt absente ou invalide et une réponse API sans transferGroupId valide', async () => {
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
          label: 'Test sans clé',
          transferGroupId: '',
          occurredAt: '2026-12-09T10:00:00.000Z',
        }),
      /transferGroupId/i
    );

    await assert.rejects(
      () =>
        repo.createTransfer({
          sourceAccountId: 'acc-src',
          targetAccountId: 'acc-tgt',
          amount: 1000,
          label: 'Test date absente',
          transferGroupId: '550e8400-e29b-41d4-a716-446655440002',
          occurredAt: 'invalid-date',
        }),
      /occurredAt/i
    );

    await assert.rejects(
      () =>
        repo.createTransfer({
          sourceAccountId: 'acc-src',
          targetAccountId: 'acc-tgt',
          amount: 1000,
          label: 'Test réponse cassée',
          transferGroupId: '550e8400-e29b-41d4-a716-446655440002',
          occurredAt: '2026-12-09T10:00:00.000Z',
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
    clearTransferUi();
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    dom.window.sessionStorage.clear();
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

    assert.equal(capturedDownloadName, `recu-transfert-${realUuid}.pdf`);
    assert.ok(capturedBlob);
    assert.equal((capturedBlob as Blob).type, 'application/pdf');
    const downloadedPdf = Buffer.from(await (capturedBlob as Blob).arrayBuffer()).toString('latin1');
    assert.ok(downloadedPdf.startsWith('%PDF-1.4'));
    assert.ok(downloadedPdf.includes(Buffer.from(realUuid).toString('hex').toUpperCase()));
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

  it('T6-idempotence (Lot 2.3-C.1): génère UUID transferGroupId + occurredAt, les préserve après erreur réseau et sur retry même si le solde rafraîchi baisse', async () => {
    const capturedPayloads: CreateTransferDto[] = [];
    let rerenderFn!: (next: { accounts?: FinancialAccount[] }) => Promise<void>;

    const rerender = await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async (payload) => {
        capturedPayloads.push(payload);
        if (capturedPayloads.length === 1) {
          throw new Error('Réponse réseau perdue (timeout)');
        }
        return {
          transferGroupId: payload.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000001',
          debitReferenceCode: 'NW-2026-000003',
          creditReferenceCode: 'NW-2026-000004',
          balancesSynced: true,
          sourceBalanceAfter: 20000,
          targetBalanceAfter: 135000,
        };
      },
    });
    rerenderFn = rerender;

    await advanceToStep3AndConfirm('100000', 'Transfert idempotent');
    assert.equal(capturedPayloads.length, 1);

    const firstPayload = capturedPayloads[0];
    assert.match(
      firstPayload.transferGroupId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    assert.ok(!Number.isNaN(Date.parse(firstPayload.occurredAt)));
    assert.match(firstPayload.occurredAt, /^\d{4}-\d{2}-\d{2}T/);

    // Simule une synchro en arrière-plan qui abaisse le solde source sous le montant après réponse perdue
    await rerenderFn({ accounts: makeAccounts(20000, 135000) });

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    assert.equal(capturedPayloads.length, 2);
    const secondPayload = capturedPayloads[1];
    assert.equal(secondPayload.transferGroupId, firstPayload.transferGroupId);
    assert.equal(secondPayload.occurredAt, firstPayload.occurredAt);
    assert.match(container.textContent ?? '', /Étape 4\/4/);
  });

  it('T7-idempotence (Lot 2.3-C.1): génère une nouvelle clé UUID si les paramètres changent ou après un transfert déjà confirmé', async () => {
    const capturedPayloads: CreateTransferDto[] = [];
    let failFirst = true;

    const rerender = await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async (payload) => {
        capturedPayloads.push(payload);
        if (failFirst) {
          failFirst = false;
          throw new Error('Erreur réseau temporaire');
        }
        return {
          transferGroupId: payload.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000009',
          debitReferenceCode: 'NW-2026-000020',
          creditReferenceCode: 'NW-2026-000021',
          balancesSynced: true,
          sourceBalanceAfter: 100000,
          targetBalanceAfter: 55000,
        };
      },
    });

    // 1. Premier essai -> échoue
    await advanceToStep3AndConfirm('25000', 'Intention initiale');
    assert.equal(capturedPayloads.length, 1);
    const initialKey = capturedPayloads[0].transferGroupId;

    // 2. Retour étape 2 et modification du montant -> doit générer une NOUVELLE clé
    await act(async () => {
      findButtonByText(container, 'Modifier').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);
    const numInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setReactInputValue(numInput, '20000');
    });
    await act(async () => {
      findButtonByText(container, 'Vérifier le transfert').click();
    });
    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    assert.equal(capturedPayloads.length, 2);
    const modifiedKey = capturedPayloads[1].transferGroupId;
    assert.notEqual(modifiedKey, initialKey);
    assert.match(container.textContent ?? '', /Étape 4\/4/);

    // 3. Fermeture et réouverture pour un second transfert avec paramètres identiques -> nouvelle clé obligatoire
    await rerender({ open: false });
    await rerender({ open: true, accounts: makeAccounts(100000, 55000) });
    await advanceToStep3AndConfirm('20000', 'Intention initiale');

    assert.equal(capturedPayloads.length, 3);
    const secondTransferKey = capturedPayloads[2].transferGroupId;
    assert.notEqual(secondTransferKey, modifiedKey);
    assert.notEqual(secondTransferKey, initialKey);
  });

  it('T6b-idempotence (C.1-FIX-01): chaîne complète TransferWizardModal -> executeTransferWithSync -> AuthenticatedLedgerRepository sur perte réseau puis solde rafraîchi', async () => {
    const registry = createTransferAttemptRegistry();
    const serverRequests: CreateTransferDto[] = [];
    let currentAccounts = makeAccounts(120000, 35000);
    let failFirstResponse = true;

    const fakeApi = {
      post: async <T,>(_path: string, body: unknown) => {
        const dto = body as CreateTransferDto;
        serverRequests.push(dto);
        if (failFirstResponse) {
          failFirstResponse = false;
          // Simule un transfert bien enregistré côté serveur avant coupure réseau
          currentAccounts = makeAccounts(20000, 135000);
          throw new Error('Réponse réseau perdue');
        }
        return {
          transferGroupId: dto.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000101',
          debitReferenceCode: 'NW-2026-000301',
          creditReferenceCode: 'NW-2026-000302',
        } as T;
      },
    } as unknown as ApiService;

    const repo = new AuthenticatedLedgerRepository(fakeApi);

    const rerender = await mountWizard({
      open: true,
      accounts: currentAccounts,
      onCreateTransfer: (payload) =>
        executeTransferWithSync({
          payload,
          accounts: currentAccounts,
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: (input) => repo.createTransfer(input),
          syncAfterTransfer: async () => ({
            ok: true,
            accounts: currentAccounts,
          }),
        }),
    });

    await advanceToStep3AndConfirm('100000', 'Chaîne complète P1-01');
    assert.equal(serverRequests.length, 1);
    assert.match(container.textContent ?? '', /Étape 3\/4/);

    // Le solde local actualisé reflète désormais 20 000 (< 100 000)
    await rerender({ accounts: currentAccounts });

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    assert.equal(serverRequests.length, 2);
    assert.equal(serverRequests[1].transferGroupId, serverRequests[0].transferGroupId);
    assert.equal(serverRequests[1].occurredAt, serverRequests[0].occurredAt);
    assert.equal(serverRequests[1].amount, 100000);
    assert.match(container.textContent ?? '', /Étape 4\/4/);
    assert.ok((container.textContent ?? '').includes('TRF-2026-000101'));

    // Un nouveau transfert ultérieur de 50 000 alors que le solde est à 20 000 reste bloqué localement
    await rerender({ open: false });
    await rerender({ open: true, accounts: currentAccounts });
    await act(async () => {
      findButtonByText(container, 'Continuer').click();
    });
    const numInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const textInputs = Array.from(container.querySelectorAll('input')).filter(
      (i) => i.type !== 'number'
    );
    const labelInput = textInputs[textInputs.length - 1] as HTMLInputElement;
    assert.ok(numInput && labelInput);
    await act(async () => {
      setReactInputValue(numInput, '50000');
      setReactInputValue(labelInput, 'Nouveau transfert sans solde');
    });
    await act(async () => {
      findButtonByText(container, 'Vérifier le transfert').click();
    });
    assert.match(container.textContent ?? '', /Solde insuffisant/);
    assert.equal(serverRequests.length, 2);
  });

  it('T8-fix02 (C.1-FIX-02): fermeture puis réouverture de la modale restaure clé, date et payload après erreur réseau, puis réussit même si le solde a baissé', async () => {
    const sentPayloads: CreateTransferDto[] = [];
    let currentAccounts = makeAccounts(120000, 35000);
    let failFirst = true;

    const rerender = await mountWizard({
      open: true,
      accounts: currentAccounts,
      onCreateTransfer: async (payload) => {
        sentPayloads.push(payload);
        if (failFirst) {
          failFirst = false;
          currentAccounts = makeAccounts(20000, 135000);
          throw new Error('Coupure réseau après traitement serveur');
        }
        return {
          transferGroupId: payload.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000501',
          balancesSynced: true,
          sourceBalanceAfter: 20000,
          targetBalanceAfter: 135000,
        };
      },
    });

    await advanceToStep3AndConfirm('100000', 'Reprise après fermeture');
    assert.equal(sentPayloads.length, 1);

    // Fermeture puis réouverture avec solde rafraîchi abaissé à 20 000
    await rerender({ open: false, accounts: currentAccounts });
    await rerender({ open: true, accounts: currentAccounts });

    const reopenedText = container.textContent ?? '';
    assert.match(reopenedText, /Étape 3\/4/);
    assert.match(reopenedText, /Reprise sécurisée d’une tentative précédente/);
    assert.ok(reopenedText.includes(sentPayloads[0].transferGroupId));
    assert.match(reopenedText, /Reprise après fermeture/);

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    assert.equal(sentPayloads.length, 2);
    assert.equal(sentPayloads[1].transferGroupId, sentPayloads[0].transferGroupId);
    assert.equal(sentPayloads[1].occurredAt, sentPayloads[0].occurredAt);
    assert.equal(sentPayloads[1].amount, 100000);
    assert.match(container.textContent ?? '', /Étape 4\/4/);
    assert.ok((container.textContent ?? '').includes('TRF-2026-000501'));
  });

  it('T9-fix02 (C.1-FIX-02): démontage puis remontage complet du composant React restaure exactement la tentative dans sessionStorage', async () => {
    const sentPayloads: CreateTransferDto[] = [];
    let failFirst = true;

    await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async (payload) => {
        sentPayloads.push(payload);
        if (failFirst) {
          failFirst = false;
          throw new Error('503 Service Unavailable');
        }
        return {
          transferGroupId: payload.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000502',
          balancesSynced: true,
          sourceBalanceAfter: 40000,
          targetBalanceAfter: 115000,
        };
      },
    });

    await advanceToStep3AndConfirm('80000', 'Reprise après démontage');
    assert.equal(sentPayloads.length, 1);

    // Démontage total du composant React
    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    // Remontage d'une toute nouvelle instance React sur le même sessionStorage
    await mountWizard({
      open: true,
      accounts: makeAccounts(40000, 115000),
      onCreateTransfer: async (payload) => {
        sentPayloads.push(payload);
        return {
          transferGroupId: payload.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000502',
          balancesSynced: true,
          sourceBalanceAfter: 40000,
          targetBalanceAfter: 115000,
        };
      },
    });

    const remountedText = container.textContent ?? '';
    assert.match(remountedText, /Étape 3\/4/);
    assert.ok(remountedText.includes(sentPayloads[0].transferGroupId));
    assert.match(remountedText, /Reprise après démontage/);

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });

    assert.equal(sentPayloads.length, 2);
    assert.equal(sentPayloads[1].transferGroupId, sentPayloads[0].transferGroupId);
    assert.equal(sentPayloads[1].occurredAt, sentPayloads[0].occurredAt);
    assert.match(container.textContent ?? '', /Étape 4\/4/);
  });

  it('T10-fix02 (C.1-FIX-02): bloque proprement en UI si sessionStorage est indisponible ou en cas de CONFLICT / EXPIRED / CORRUPTED', async () => {
    const { createBrowserTransferIntentStorage } = await import(
      '../../utils/transfer-intent-storage.ts'
    );

    const blockedStorage = createBrowserTransferIntentStorage({
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    });

    let calls = 0;
    await act(async () => {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRootFn(container);
      root.render(
        React.createElement(TransferWizardModal, {
          open: true,
          onClose: () => {},
          accounts: makeAccounts(120000, 35000),
          persistenceContext: {
            storage: blockedStorage,
            mode: 'DEMO',
            ownerUid: 'standalone',
            spaceKind: 'PERSONAL',
            activeBusinessId: null,
            personalSpaceId: null,
          },
          onCreateTransfer: async () => {
            calls += 1;
            return {
              transferGroupId: '77777777-7777-4777-8777-777777777701',
              entriesCount: 2,
            };
          },
        })
      );
    });

    const blockedBanner = container.querySelector(
      '[data-testid="transfer-intent-blocking-banner"]'
    );
    assert.ok(blockedBanner);
    assert.match(blockedBanner.textContent ?? '', /sessionStorage bloqué/i);
    assert.equal(findButtonByText(container, 'Continuer').disabled, true);
    assert.equal(calls, 0);
  });

  it('T11-fix02 (C.1-FIX-02): reprend un CONFLICT avec la même clé et bloque les états EXPIRED / CORRUPTED', async () => {
    const { TRANSFER_INTENT_TTL_MS, buildTransferIntentStorageKey } = await import(
      '../../utils/transfer-intent-storage.ts'
    );
    const { AppError } = await import('../../utils/errors.ts');

    // 1. Un conflit 409 conserve la même intention et autorise uniquement son rejeu idempotent exact.
    const sentPayloads: CreateTransferDto[] = [];
    let calls = 0;
    const rerender = await mountWizard({
      open: true,
      accounts: makeAccounts(120000, 35000),
      onCreateTransfer: async (payload) => {
        sentPayloads.push(payload);
        calls += 1;
        if (calls === 1) {
          throw new AppError('Conflit d’idempotence serveur.', {
            code: 'CONFLICT',
            status: 409,
          });
        }
        return {
          transferGroupId: payload.transferGroupId,
          entriesCount: 2,
          balancesSynced: true,
          sourceBalanceAfter: 95000,
          targetBalanceAfter: 60000,
        };
      },
    });

    await advanceToStep3AndConfirm('25000', 'Conflit 409');
    assert.equal(sentPayloads.length, 1);
    assert.match(container.textContent ?? '', /Conflit d’idempotence serveur/);

    await rerender({ open: false });
    await rerender({ open: true });
    assert.match(container.textContent ?? '', /Étape 3\/4/);
    assert.equal(findButtonByText(container, 'Confirmer le transfert').disabled, false);

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
    });
    assert.equal(sentPayloads.length, 2);
    assert.equal(
      sentPayloads[1].transferGroupId,
      sentPayloads[0].transferGroupId,
      'Le rejeu doit réutiliser strictement la clé d’idempotence initiale'
    );
    assert.equal(sentPayloads[1].occurredAt, sentPayloads[0].occurredAt);
    assert.match(container.textContent ?? '', /Étape 4\/4/);

    // 2. Données corrompues dans sessionStorage -> bloque sans reconstruire ni régénérer de clé
    await rerender({ open: false });
    const standaloneKey = buildTransferIntentStorageKey('DEMO', 'standalone');
    dom.window.sessionStorage.setItem(standaloneKey, '{broken-json');
    await rerender({ open: true });
    assert.match(
      container.textContent ?? '',
      /Anomalie de persistance détectée/
    );
    assert.equal(findButtonByText(container, 'Continuer').disabled, true);

    await act(async () => {
      findButtonByText(container, 'réinitialiser la reprise').click();
    });
    assert.equal(dom.window.sessionStorage.getItem(standaloneKey), null);

    // 3. Tentative expirée (> 7 jours) -> bloque et signale sans auto-conversion
    await rerender({ open: false });
    const expiredDate = new Date(
      Date.now() - TRANSFER_INTENT_TTL_MS - 60_000
    ).toISOString();
    const {
      buildCanonicalTransferAttemptFingerprint,
      buildTransferIntentSpaceContext,
    } = await import('../../utils/transfer-intent-storage.ts');
    const expiredPayload: CreateTransferDto = {
      sourceAccountId: 'acc-src',
      targetAccountId: 'acc-tgt',
      amount: 15000,
      label: 'Transfert expiré',
      transferGroupId: '88888888-8888-4888-8888-888888888801',
      occurredAt: expiredDate,
    };
    dom.window.sessionStorage.setItem(
      standaloneKey,
      JSON.stringify({
        version: 1,
        intents: [
          {
            version: 1,
            ownerUid: 'standalone',
            spaceContext: buildTransferIntentSpaceContext({
              mode: 'DEMO',
              spaceKind: 'PERSONAL',
              activeBusinessId: null,
              personalSpaceId: null,
              accounts: makeAccounts(),
              sourceAccountId: expiredPayload.sourceAccountId,
              targetAccountId: expiredPayload.targetAccountId,
            }),
            transferGroupId: expiredPayload.transferGroupId,
            occurredAt: expiredPayload.occurredAt,
            payload: expiredPayload,
            fingerprint: buildCanonicalTransferAttemptFingerprint(expiredPayload),
            createdAt: expiredDate,
            updatedAt: expiredDate,
            state: 'UNCERTAIN',
            lastErrorMessage: 'Timeout',
          },
        ],
      })
    );
    await rerender({ open: true });
    assert.match(container.textContent ?? '', /Tentative de transfert expirée/);
    assert.ok(
      (container.textContent ?? '').includes(expiredPayload.transferGroupId)
    );
    assert.equal(findButtonByText(container, 'Continuer').disabled, true);
  });
});

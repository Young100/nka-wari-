/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React, { act, useState } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import type {
  ClientProspect,
  FinancialAccount,
  QuoteItem,
  SavingsGoal,
  TransactionEntry,
} from '../../shared/types.ts';
import { getActiveModalDialogCount } from '../../hooks/useModalDialogBehavior.ts';
import { ConfirmDialog } from '../ui/FinancialComponents.tsx';
import { GoalDetailDrawer } from '../personal/GoalDetailDrawer.tsx';
import {
  AccountDetailDrawer,
  ContactDetailDrawer,
  InvoiceDetailDrawer,
  TransactionDetailDrawer,
} from '../DetailDrawers.tsx';
import { SpaceModals, type ModalKind } from '../SpaceModals.tsx';
import { TransferWizardModal } from '../TransferWizardModal.tsx';
import {
  BudgetModal,
  QuoteWizardModal,
  SavingsModeSwitchDialog,
} from '../ModuleActionModals.tsx';

function makeGoal(): SavingsGoal {
  return {
    id: 'goal-1',
    title: 'Fonds d’urgence',
    mode: 'VIRTUAL_ENVELOPE',
    targetAmount: 500000,
    currentAmount: 120000,
    currency: 'XOF',
    targetDate: '2027-06-30',
    contributions: [],
  };
}

function makeTx(): TransactionEntry {
  return {
    id: 'tx-100',
    spaceType: 'PERSONAL',
    accountId: 'acc-1',
    accountName: 'Orange Money',
    direction: 'DEBIT',
    entryKind: 'EXPENSE',
    amount: 25000,
    currency: 'XOF',
    category: 'Alimentation',
    label: 'Achat matériel solaire',
    channel: 'MOBILE_MONEY_MANUAL',
    status: 'VALIDATED',
    occurredAt: '2026-12-01T10:00:00.000Z',
  };
}

function makeAccounts(): FinancialAccount[] {
  return [
    {
      id: 'acc-1',
      spaceType: 'PERSONAL',
      name: 'Orange Money',
      accountKind: 'ORANGE_MONEY',
      providerName: 'Orange Money BF',
      currency: 'XOF',
      computedBalance: 150000,
      status: 'ACTIF',
    },
    {
      id: 'acc-2',
      spaceType: 'PERSONAL',
      name: 'Caisse Maison',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      computedBalance: 75000,
      status: 'ACTIF',
    },
  ];
}

function makeClients(): ClientProspect[] {
  return [
    {
      id: 'cli-1',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Client Test SARL',
      contactKind: 'ENTREPRISE',
      companyName: 'Client Test SARL',
      type: 'CLIENT',
      pipelineStatus: 'Gagné',
      city: 'Ouagadougou',
      phone: '+22670000001',
      email: 'client@example.com',
      notes: '',
      totalBilled: 0,
      currency: 'XOF',
    },
  ];
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  );
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value'
  );
  descriptor?.set?.call(textarea, value);
  textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
  textarea.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function findButtonByText(container: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text)
  );
  if (!found) {
    throw new Error(`Bouton introuvable: "${text}"`);
  }
  return found;
}

function dispatchKeyDown(
  key: string,
  opts: { shiftKey?: boolean; target?: EventTarget } = {}
): KeyboardEvent {
  const ev = new window.KeyboardEvent('keydown', {
    key,
    shiftKey: Boolean(opts.shiftKey),
    bubbles: true,
    cancelable: true,
  });
  (opts.target ?? document).dispatchEvent(ev);
  return ev;
}

describe('Lot A1.3 — Erreurs, fermeture Escape, focus et accessibilité des modales et drawers (T1 à T7)', () => {
  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let createRootFn: typeof import('react-dom/client').createRoot;
  let prevWindowDesc: PropertyDescriptor | undefined;
  let prevDocumentDesc: PropertyDescriptor | undefined;
  let prevNavigatorDesc: PropertyDescriptor | undefined;
  let prevActEnv: unknown;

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
      HTMLButtonElement: dom.window.HTMLButtonElement,
      HTMLInputElement: dom.window.HTMLInputElement,
      HTMLSelectElement: dom.window.HTMLSelectElement,
      HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
      Event: dom.window.Event,
      KeyboardEvent: dom.window.KeyboardEvent,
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
    assert.equal(
      getActiveModalDialogCount(),
      0,
      'La pile des modales doit être vide après chaque test'
    );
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

  function mount(node: React.ReactElement) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRootFn(container);
    return act(async () => {
      root!.render(node);
    });
  }

  it('T1 (ConfirmDialog): affiche l’erreur visible au-dessus de l’overlay, reste ouvert après échec, évite la double soumission et réactive les boutons', async () => {
    let attempts = 0;
    let resolvePending: (() => void) | null = null;
    let cancelled = 0;

    const Harness: React.FC = () => {
      const [open, setOpen] = useState(true);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState<string | null>(null);

      return (
        <ConfirmDialog
          open={open}
          title="Supprimer l’élément"
          description="Action sensible à confirmer."
          confirmLabel="Confirmer la suppression"
          destructive
          loading={loading}
          error={error}
          onConfirm={async () => {
            attempts += 1;
            setLoading(true);
            setError(null);
            await new Promise<void>((resolve) => {
              resolvePending = resolve;
            });
            setLoading(false);
            setError('Suppression refusée par le serveur : solde non nul.');
          }}
          onCancel={() => {
            cancelled += 1;
            setOpen(false);
          }}
        />
      );
    };

    await mount(<Harness />);

    const confirmBtn = findButtonByText(container, 'Confirmer la suppression');
    const cancelBtn = findButtonByText(container, 'Annuler');

    // Déclenche un clic pendant que la promesse reste en attente, puis tente un second clic (double soumission)
    await act(async () => {
      confirmBtn.click();
    });
    assert.equal(confirmBtn.disabled, true);
    assert.equal(cancelBtn.disabled, true);

    await act(async () => {
      confirmBtn.click();
    });
    assert.equal(attempts, 1, 'Aucune double soumission ne doit être permise pendant le chargement');

    // Résolution avec erreur contrôlée
    await act(async () => {
      resolvePending?.();
    });

    const dialog = container.querySelector('[role="dialog"]');
    assert.ok(dialog, 'ConfirmDialog doit rester ouvert après un échec');
    const alertBox = dialog.querySelector('[role="alert"]');
    assert.ok(alertBox, 'Un bandeau role="alert" doit être visible dans ConfirmDialog');
    assert.match(alertBox.textContent ?? '', /Suppression refusée par le serveur/);
    assert.equal(confirmBtn.disabled, false, 'Le bouton de confirmation doit être réactivé');
    assert.equal(cancelBtn.disabled, false, 'Le bouton Annuler doit être réactivé');

    // Mode autonome (rejet de promesse sans error prop externe)
    await act(async () => {
      root!.render(
        <ConfirmDialog
          open={true}
          title="Action autonome"
          description="Test rejet promesse."
          confirmLabel="Valider"
          onConfirm={async () => {
            throw new Error('Échec réseau simulé');
          }}
          onCancel={() => {}}
        />
      );
    });

    await act(async () => {
      findButtonByText(container, 'Valider').click();
    });
    const standaloneAlert = container.querySelector('[role="dialog"] [role="alert"]');
    assert.ok(standaloneAlert, 'ConfirmDialog autonome doit afficher la rejection capturée');
    assert.match(standaloneAlert.textContent ?? '', /Échec réseau simulé/);
    assert.equal(cancelled, 0);
  });

  it('T2 (Compensation): en cas d’échec, ConfirmDialog reste ouvert avec le contexte, affiche l’erreur et permet un nouvel essai', async () => {
    const tx = makeTx();
    let failFirst = true;

    const CompensationHarness: React.FC = () => {
      const [drawerTx, setDrawerTx] = useState<TransactionEntry | null>(tx);
      const [pendingTx, setPendingTx] = useState<TransactionEntry | null>(null);
      const [compensating, setCompensating] = useState(false);
      const [compensationError, setCompensationError] = useState<string | null>(null);
      const [doneCount, setDoneCount] = useState(0);

      const handleConfirm = async () => {
        if (!pendingTx || compensating) return;
        setCompensating(true);
        setCompensationError(null);
        try {
          if (failFirst) {
            failFirst = false;
            throw new Error('Conflit de verrouillage sur le compte source.');
          }
          setDoneCount((c) => c + 1);
          setPendingTx(null);
        } catch (err) {
          setCompensationError(
            err instanceof Error ? err.message : 'Échec compensation'
          );
        } finally {
          setCompensating(false);
        }
      };

      return (
        <div>
          <span data-testid="done-count">{doneCount}</span>
          <TransactionDetailDrawer
            transaction={drawerTx}
            allTransactions={[tx]}
            hideBalances={false}
            onClose={() => setDrawerTx(null)}
            onRequestCompensate={(item) => {
              setCompensationError(null);
              setPendingTx(item);
            }}
          />
          <ConfirmDialog
            open={Boolean(pendingTx)}
            title="Confirmer l’écriture compensatoire"
            description={
              pendingTx
                ? `L’écriture d’origine « ${pendingTx.label} » reste immuable dans le journal.`
                : ''
            }
            confirmLabel="Créer l’écriture compensatoire"
            destructive
            loading={compensating}
            error={compensationError}
            onConfirm={handleConfirm}
            onCancel={() => {
              if (!compensating) {
                setCompensationError(null);
                setPendingTx(null);
              }
            }}
          />
        </div>
      );
    };

    await mount(<CompensationHarness />);

    await act(async () => {
      findButtonByText(container, 'Créer une écriture compensatoire').click();
    });

    const confirmDialog = container.querySelector('[role="dialog"]');
    assert.ok(confirmDialog, 'ConfirmDialog doit s’ouvrir pour la compensation');
    assert.match(confirmDialog.textContent ?? '', /Achat matériel solaire/);

    // 1er essai -> échec : le dialogue reste ouvert avec l'erreur visible et le contexte conservé
    await act(async () => {
      findButtonByText(container, 'Créer l’écriture compensatoire').click();
    });
    const alertBox = container.querySelector('[role="dialog"] [role="alert"]');
    assert.ok(alertBox, 'L’erreur de compensation doit apparaître dans ConfirmDialog');
    assert.match(alertBox.textContent ?? '', /Conflit de verrouillage/);
    assert.match(
      container.querySelector('[role="dialog"]')?.textContent ?? '',
      /Achat matériel solaire/
    );

    // 2e essai -> réussite : fermeture propre
    await act(async () => {
      findButtonByText(container, 'Créer l’écriture compensatoire').click();
    });
    assert.equal(container.querySelector('[role="dialog"]'), null);
    assert.equal(
      container.querySelector('[data-testid="done-count"]')?.textContent,
      '1'
    );
  });

  it('T3 (GoalDetailDrawer): affiche les erreurs de validation et d’API et préserve montant, note et ouverture', async () => {
    const goal = makeGoal();
    let closedCount = 0;

    await mount(
      <GoalDetailDrawer
        goal={goal}
        hideBalances={false}
        onClose={() => {
          closedCount += 1;
        }}
        onAddContribution={async () => {
          throw new Error('Plafond journalier du compte source atteint.');
        }}
      />
    );

    const amountInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement;
    const noteInput = container.querySelector(
      'input[placeholder="Note ou motif"]'
    ) as HTMLInputElement;

    // 1. Erreur de validation locale (montant vide + note saisie) -> préserve la note et affiche l'erreur de champ
    await act(async () => {
      setInputValue(amountInput, '');
      setInputValue(noteInput, 'Épargne mensuelle décembre');
    });
    await act(async () => {
      findButtonByText(container, 'Enregistrer la contribution').click();
    });

    assert.ok(container.querySelector('[role="dialog"]'), 'Le drawer reste ouvert');
    const validationAlert = container.querySelector('[role="alert"]');
    assert.ok(validationAlert);
    assert.equal(amountInput.getAttribute('aria-invalid'), 'true');
    assert.equal(noteInput.value, 'Épargne mensuelle décembre');

    // 2. Montant valide mais échec async de onAddContribution -> montant et note conservés, erreur visible
    await act(async () => {
      setInputValue(amountInput, '35000');
    });
    await act(async () => {
      findButtonByText(container, 'Enregistrer la contribution').click();
    });

    const apiAlert = container.querySelector('[role="alert"]');
    assert.ok(apiAlert);
    assert.match(apiAlert.textContent ?? '', /Plafond journalier/);
    assert.equal(amountInput.value, '35000', 'Le montant saisi doit être préservé');
    assert.equal(
      noteInput.value,
      'Épargne mensuelle décembre',
      'La note saisie doit être préservée'
    );
    assert.equal(closedCount, 0, 'Le drawer ne doit pas se fermer après échec');
  });

  it('T4 (QuoteWizardModal): affiche les erreurs de champ et d’émission, conserve l’étape et les saisies après échec', async () => {
    let closedCount = 0;
    const onSave = async (_q: Omit<QuoteItem, 'id'>) => {
      throw new Error('Service de numérotation des devis indisponible.');
    };

    await mount(
      <QuoteWizardModal
        open={true}
        onClose={() => {
          closedCount += 1;
        }}
        businessSpaceId="biz-1"
        activityId="act-1"
        clients={makeClients()}
        onSave={onSave}
      />
    );

    // Étape 1 : client vide -> erreur de champ affichée + étape 1 préservée
    const clientInput = container.querySelector(
      'input[list="nw-clients-list"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(clientInput, '   ');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 1\/4/);
    assert.equal(clientInput.getAttribute('aria-invalid'), 'true');
    assert.ok(container.querySelector('[role="alert"]'));

    // Corriger étape 1 -> passer à étape 2
    await act(async () => {
      setInputValue(clientInput, 'Client Test SARL');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);

    // Étape 2 : prix unitaire 0 (.superRefine) -> erreur lignes visible + reste à l'étape 2
    const priceInput = (
      container.querySelectorAll(
        'input[type="number"]'
      ) as NodeListOf<HTMLInputElement>
    )[1];
    await act(async () => {
      setInputValue(priceInput, '0');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);
    assert.match(
      container.textContent ?? '',
      /Le montant total du devis doit être strictement positif\./
    );

    // Corriger prix -> étape 3
    await act(async () => {
      setInputValue(
        (
          container.querySelectorAll(
            'input[type="number"]'
          ) as NodeListOf<HTMLInputElement>
        )[1],
        '120000'
      );
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 3\/4/);

    // Étape 3 : conditions > 400 caractères -> erreur de champ affichée à l'étape 3
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(textarea, 'A'.repeat(410));
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 3\/4/);
    assert.equal(textarea.getAttribute('aria-invalid'), 'true');
    assert.match(container.textContent ?? '', /400 caractères/);

    // Corriger conditions -> étape 4 et tenter émission qui échoue
    await act(async () => {
      setTextareaValue(textarea, 'Paiement comptant');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 4\/4/);

    await act(async () => {
      findButtonByText(container, 'Émettre le devis').click();
    });
    assert.match(container.textContent ?? '', /Étape 4\/4/, 'L’étape 4 doit être conservée après échec');
    const alert = container.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.match(alert.textContent ?? '', /Service de numérotation des devis indisponible/);
    assert.equal(closedCount, 0);
  });

  it('T5 (Escape): ferme la modale au repos, bloque pendant un traitement en cours, respecte l’imbrication et les drawers', async () => {
    let resolveBusySave: (() => void) | null = null;
    let parentCloses = 0;
    let childCloses = 0;

    // 1. Modale simple + blocage pendant isBusy
    await mount(
      <BudgetModal
        open={true}
        onClose={() => {
          parentCloses += 1;
        }}
        defaultScope="PERSONAL"
        onSave={async () => {
          await new Promise<void>((resolve) => {
            resolveBusySave = resolve;
          });
        }}
      />
    );

    const nameInput = container.querySelector(
      'input[placeholder*="Courses"]'
    ) as HTMLInputElement;
    const amountInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(nameInput, 'Budget Courses');
      setInputValue(amountInput, '50000');
    });

    // Démarre l'enregistrement (isBusy = true) -> Escape doit être ignoré
    await act(async () => {
      findButtonByText(container, 'Enregistrer le budget').click();
    });
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(parentCloses, 0, 'Escape ne doit pas fermer une modale pendant submitting=true');

    // Fin du traitement -> Escape redevient actif
    await act(async () => {
      resolveBusySave?.();
    });
    assert.equal(parentCloses, 1);

    // 2. Dialogues imbriqués : Escape ferme uniquement le plus récent puis le parent
    parentCloses = 0;
    childCloses = 0;

    const NestedHarness: React.FC = () => {
      const [parentOpen, setParentOpen] = useState(true);
      const [childOpen, setChildOpen] = useState(true);
      return (
        <>
          <SpaceModals
            modal={parentOpen ? 'new_account' : null}
            onClose={() => {
              parentCloses += 1;
              setParentOpen(false);
            }}
            spaceType="PERSONAL"
            activeBusinessId={null}
            activeActivityId={null}
            activities={[]}
            accounts={makeAccounts()}
            onCreateBusiness={async () => {}}
            onCreateActivity={async () => {}}
            onCreateAccount={async () => {}}
            onCreateTransaction={async () => {}}
            onCreateTransfer={async () => ({
              transferGroupId: 'trf-1',
              entriesCount: 2,
              balancesSynced: false,
              sourceBalanceAfter: null,
              targetBalanceAfter: null,
            })}
          />
          <ConfirmDialog
            open={childOpen}
            title="Confirmation imbriquée"
            description="Doit se fermer avant le parent."
            confirmLabel="OK"
            onConfirm={() => {}}
            onCancel={() => {
              childCloses += 1;
              setChildOpen(false);
            }}
          />
        </>
      );
    };

    await act(async () => {
      root!.render(<NestedHarness />);
    });

    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(childCloses, 1, 'Le 1er Escape ferme le dialogue enfant au sommet');
    assert.equal(parentCloses, 0, 'Le 1er Escape ne doit pas fermer le dialogue parent');

    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(parentCloses, 1, 'Le 2e Escape ferme le dialogue parent');

    // 3. Drawers (non-modaux) : Escape ferme sans bloquer Tab
    let drawerCloses = 0;
    await act(async () => {
      root!.render(
        <div>
          <AccountDetailDrawer
            account={makeAccounts()[0]}
            transactions={[]}
            hideBalances={false}
            onClose={() => {
              drawerCloses += 1;
            }}
            onQuickAddTransaction={() => {}}
            onQuickTransfer={() => {}}
            onToggleArchive={() => {}}
            onSelectTransaction={() => {}}
          />
          <button type="button" data-outside="true">
            Hors drawer
          </button>
        </div>
      );
    });
    const tabEv = dispatchKeyDown('Tab');
    assert.equal(
      tabEv.defaultPrevented,
      false,
      'Un drawer non-modal ne doit pas piéger Tab avec trapFocus=false'
    );
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(drawerCloses, 1);

    // Couverture rapide des autres drawers
    let contactDrawerClosed = 0;
    let invoiceDrawerClosed = 0;
    await act(async () => {
      root!.render(
        <ContactDetailDrawer
          contact={makeClients()[0]}
          quotes={[]}
          invoices={[]}
          payments={[]}
          hideBalances={false}
          onClose={() => {
            contactDrawerClosed += 1;
          }}
          onUpdatePipeline={() => {}}
          onConvertProspect={() => {}}
          onCreateQuoteForContact={() => {}}
        />
      );
    });
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(contactDrawerClosed, 1);

    await act(async () => {
      root!.render(
        <InvoiceDetailDrawer
          invoice={{
            id: 'inv-1',
            businessSpaceId: 'biz-1',
            activityId: 'act-1',
            reference: 'FAC-1',
            clientName: 'Client Test SARL',
            amount: 50000,
            paidAmount: 0,
            status: 'ÉMISE',
            invoiceType: 'Facture standard',
            locked: true,
            issuedAt: '2026-12-01',
            dueDate: '2026-12-30',
            currency: 'XOF',
          }}
          payments={[]}
          hideBalances={false}
          onClose={() => {
            invoiceDrawerClosed += 1;
          }}
          onRecordPayment={() => {}}
          onCreateCreditNote={() => {}}
        />
      );
    });
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(invoiceDrawerClosed, 1);
  });

  it('T6 (Focus): place le focus dans la modale (sûr sur dialogues destructifs), piège Tab/Shift+Tab et restaure le focus avec fallback', async () => {
    // 1. Focus initial sur Annuler pour ConfirmDialog destructif + piège Tab + restauration sur déclencheur
    const FocusHarness: React.FC = () => {
      const [confirmOpen, setConfirmOpen] = useState(false);
      const [switchOpen, setSwitchOpen] = useState(false);
      const [transferOpen, setTransferOpen] = useState<ModalKind>(null);
      const [showTrigger, setShowTrigger] = useState(true);

      return (
        <div>
          <main tabIndex={-1} data-nw-main-focus="true">
            Zone principale
          </main>
          {showTrigger && (
            <button
              type="button"
              data-testid="open-confirm"
              onClick={() => setConfirmOpen(true)}
            >
              Ouvrir confirmation
            </button>
          )}
          <button
            type="button"
            data-testid="open-switch"
            onClick={() => setSwitchOpen(true)}
          >
            Ouvrir switch
          </button>
          <button
            type="button"
            data-testid="open-transfer"
            onClick={() => setTransferOpen('new_transfer')}
          >
            Ouvrir transfert
          </button>
          <button
            type="button"
            data-testid="remove-trigger"
            onClick={() => setShowTrigger(false)}
          >
            Supprimer déclencheur
          </button>

          <ConfirmDialog
            open={confirmOpen}
            title="Action destructive"
            description="Confirmez avec prudence."
            confirmLabel="Supprimer définitivement"
            destructive
            onConfirm={() => {}}
            onCancel={() => setConfirmOpen(false)}
          />
          <SavingsModeSwitchDialog
            goal={switchOpen ? makeGoal() : null}
            accounts={makeAccounts()}
            onClose={() => setSwitchOpen(false)}
            onConfirmSwitch={() => {}}
          />
          <SpaceModals
            modal={transferOpen}
            onClose={() => setTransferOpen(null)}
            spaceType="PERSONAL"
            activeBusinessId={null}
            activeActivityId={null}
            activities={[]}
            accounts={makeAccounts()}
            onCreateBusiness={async () => {}}
            onCreateActivity={async () => {}}
            onCreateAccount={async () => {}}
            onCreateTransaction={async () => {}}
            onCreateTransfer={async () => ({
              transferGroupId: 'trf-1',
              entriesCount: 2,
              balancesSynced: false,
              sourceBalanceAfter: null,
              targetBalanceAfter: null,
            })}
          />
        </div>
      );
    };

    await mount(<FocusHarness />);

    const openConfirmBtn = container.querySelector(
      '[data-testid="open-confirm"]'
    ) as HTMLButtonElement;
    openConfirmBtn.focus();
    assert.equal(document.activeElement, openConfirmBtn);

    await act(async () => {
      openConfirmBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"]')!;
    const cancelBtn = findButtonByText(dialog, 'Annuler');
    const destructiveBtn = findButtonByText(dialog, 'Supprimer définitivement');
    assert.equal(
      document.activeElement,
      cancelBtn,
      'Sur un dialogue destructif, le focus initial doit aller sur Annuler'
    );

    // Tab -> passe au bouton destructif, Tab encore -> boucle sur Annuler
    await act(async () => {
      destructiveBtn.focus();
    });
    const tabForward = dispatchKeyDown('Tab');
    assert.equal(tabForward.defaultPrevented, true);
    assert.equal(document.activeElement, cancelBtn, 'Tab sur le dernier élément boucle vers le premier');

    // Shift+Tab sur le premier élément -> boucle vers le dernier
    const tabBack = dispatchKeyDown('Tab', { shiftKey: true });
    assert.equal(tabBack.defaultPrevented, true);
    assert.equal(document.activeElement, destructiveBtn, 'Shift+Tab sur le premier élément boucle vers le dernier');

    // Escape -> restaure le focus sur openConfirmBtn
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(container.querySelector('[role="dialog"]'), null);
    assert.equal(
      document.activeElement,
      openConfirmBtn,
      'Escape doit restaurer le focus sur le bouton déclencheur'
    );

    // Vérifier SavingsModeSwitchDialog focus sûr sur Annuler
    const openSwitchBtn = container.querySelector(
      '[data-testid="open-switch"]'
    ) as HTMLButtonElement;
    openSwitchBtn.focus();
    await act(async () => {
      openSwitchBtn.click();
    });
    const switchDialog = container.querySelector('[role="dialog"]')!;
    assert.equal(
      document.activeElement,
      findButtonByText(switchDialog, 'Annuler')
    );
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(document.activeElement, openSwitchBtn);

    // Vérifier TransferWizardModal (monté conditionnellement via SpaceModals) : démontage restaure le focus
    const openTransferBtn = container.querySelector(
      '[data-testid="open-transfer"]'
    ) as HTMLButtonElement;
    openTransferBtn.focus();
    await act(async () => {
      openTransferBtn.click();
    });
    const transferDialog = container.querySelector('[role="dialog"]')!;
    assert.ok(transferDialog.contains(document.activeElement));
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(document.activeElement, openTransferBtn);

    // Fallback si le déclencheur a disparu avant la fermeture -> focus sur <main>
    openConfirmBtn.focus();
    await act(async () => {
      openConfirmBtn.click();
    });
    const removeTriggerBtn = container.querySelector(
      '[data-testid="remove-trigger"]'
    ) as HTMLButtonElement;
    await act(async () => {
      removeTriggerBtn.click();
    });
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(
      document.activeElement,
      container.querySelector('main'),
      'Si le déclencheur est démonté, le focus doit retomber proprement sur <main>'
    );

    // Vérification directe de TransferWizardModal monté/démonté via prop open
    let wizardClosed = 0;
    await act(async () => {
      root!.render(
        <TransferWizardModal
          open={true}
          onClose={() => {
            wizardClosed += 1;
          }}
          accounts={makeAccounts()}
          onCreateTransfer={async () => ({
            transferGroupId: 'trf-2',
            entriesCount: 2,
            balancesSynced: false,
            sourceBalanceAfter: null,
            targetBalanceAfter: null,
          })}
        />
      );
    });
    await act(async () => {
      dispatchKeyDown('Escape');
    });
    assert.equal(wizardClosed, 1);
  });

  it('T7 (Nettoyage): aucune fuite d’écouteur Escape après ouvertures et fermetures multiples', async () => {
    let closeCalls = 0;

    const ToggleHarness: React.FC<{ open: boolean }> = ({ open }) => (
      <BudgetModal
        open={open}
        onClose={() => {
          closeCalls += 1;
        }}
        defaultScope="PERSONAL"
        onSave={async () => {}}
      />
    );

    await mount(<ToggleHarness open={false} />);

    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        root!.render(<ToggleHarness open={true} />);
      });
      assert.equal(getActiveModalDialogCount(), 1);
      await act(async () => {
        root!.render(<ToggleHarness open={false} />);
      });
      assert.equal(getActiveModalDialogCount(), 0);
    }

    // Escape après fermeture complète : zéro appel résiduel
    await act(async () => {
      dispatchKeyDown('Escape');
      dispatchKeyDown('Escape');
    });
    assert.equal(
      closeCalls,
      0,
      'Aucun callback onClose résiduel ne doit être appelé après démontage/fermeture'
    );
  });
});

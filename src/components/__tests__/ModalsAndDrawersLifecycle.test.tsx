/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import type {
  Activity,
  ClientProspect,
  FinancialAccount,
  InvoiceItem,
  SavingsGoal,
} from '../../shared/types.ts';
import { SpaceModals, type ModalKind } from '../SpaceModals.tsx';
import {
  BudgetModal,
  BusinessExpenseModal,
  BusinessPaymentModal,
  ContactModal,
  QuoteWizardModal,
  SavingsGoalModal,
  SavingsModeSwitchDialog,
} from '../ModuleActionModals.tsx';
import { ContactDetailDrawer } from '../DetailDrawers.tsx';
import { GoalDetailDrawer } from '../personal/GoalDetailDrawer.tsx';
import { clearTransferUi } from '../../utils/transfer-intent-storage.ts';

function makeAccounts(): FinancialAccount[] {
  return [
    {
      id: 'acc-1',
      spaceType: 'BUSINESS',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Caisse Principale',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      computedBalance: 150000,
      status: 'ACTIF',
    },
    {
      id: 'acc-2',
      spaceType: 'BUSINESS',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Orange Money Pro',
      accountKind: 'ORANGE_MONEY',
      providerName: 'Orange Money',
      currency: 'XOF',
      computedBalance: 280000,
      status: 'ACTIF',
    },
  ];
}

function makeActivities(): Activity[] {
  return [
    {
      id: 'act-1',
      businessSpaceId: 'biz-1',
      code: 'ACT-01',
      name: 'Vente Solaire',
      sector: 'Énergie',
      isActive: true,
    },
    {
      id: 'act-2',
      businessSpaceId: 'biz-1',
      code: 'ACT-02',
      name: 'Maintenance',
      sector: 'Services',
      isActive: true,
    },
  ];
}

function makeClients(): ClientProspect[] {
  return [
    {
      id: 'cli-1',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Alpha SARL',
      contactKind: 'ENTREPRISE',
      companyName: 'Alpha SARL',
      type: 'CLIENT',
      pipelineStatus: 'Gagné',
      city: 'Ouagadougou',
      phone: '+22670000001',
      email: 'alpha@example.com',
      notes: 'Note Alpha',
      totalBilled: 500000,
      currency: 'XOF',
    },
    {
      id: 'cli-2',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Beta Distribution',
      contactKind: 'ENTREPRISE',
      companyName: 'Beta Distribution',
      type: 'PROSPECT',
      pipelineStatus: 'Contacté',
      city: 'Bobo-Dioulasso',
      phone: '+22670000002',
      email: 'beta@example.com',
      notes: 'Note Beta',
      totalBilled: 0,
      currency: 'XOF',
    },
  ];
}

function makeInvoices(): InvoiceItem[] {
  return [
    {
      id: 'inv-1',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      reference: 'FAC-2026-001',
      invoiceType: 'Facture standard',
      clientName: 'Alpha SARL',
      amount: 100000,
      paidAmount: 20000,
      currency: 'XOF',
      status: 'PARTIELLE',
      locked: true,
      issuedAt: '2026-12-01',
      dueDate: '2026-12-30',
    },
    {
      id: 'inv-2',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      reference: 'FAC-2026-002',
      invoiceType: 'Facture standard',
      clientName: 'Beta Distribution',
      amount: 50000,
      paidAmount: 0,
      currency: 'XOF',
      status: 'ÉMISE',
      locked: true,
      issuedAt: '2026-12-02',
      dueDate: '2026-12-31',
    },
  ];
}

function makeGoals(): [SavingsGoal, SavingsGoal] {
  return [
    {
      id: 'goal-1',
      title: 'Fonds Urgence',
      mode: 'VIRTUAL_ENVELOPE',
      currentAmount: 100000,
      targetAmount: 500000,
      currency: 'XOF',
      targetDate: '2027-06-30',
      contributions: [],
    },
    {
      id: 'goal-2',
      title: 'Achat Véhicule',
      mode: 'LINKED_ACCOUNT',
      linkedAccountId: 'acc-2',
      linkedAccountName: 'Orange Money Pro',
      currentAmount: 280000,
      targetAmount: 2000000,
      currency: 'XOF',
      targetDate: '2027-12-31',
      contributions: [],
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

function setSelectValue(select: HTMLSelectElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    'value'
  );
  descriptor?.set?.call(select, value);
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text)
  );
  if (!found) {
    throw new Error(`Bouton introuvable: "${text}"`);
  }
  return found;
}

describe('Lot A1.2 — Cycle de vie des modales et drawers (Tests d’intégration DOM React/JSDOM)', () => {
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
      HTMLInputElement: dom.window.HTMLInputElement,
      HTMLSelectElement: dom.window.HTMLSelectElement,
      HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    ({ createRoot: createRootFn } = await import('react-dom/client'));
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

  async function mountElement(element: React.ReactElement) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRootFn(container);
    await act(async () => {
      root!.render(element);
    });
    return async (nextElement: React.ReactElement) => {
      await act(async () => {
        root!.render(nextElement);
      });
    };
  }

  it('T1c (SpaceModals): garde le transfert monté si la route réinitialise modal pendant la confirmation', async () => {
    let resolveTransfer!: (value: {
      transferGroupId: string;
      entriesCount: number;
      balancesSynced: boolean;
      sourceBalanceAfter: number;
      targetBalanceAfter: number;
    }) => void;
    const transferPromise = new Promise<{
      transferGroupId: string;
      entriesCount: number;
      balancesSynced: boolean;
      sourceBalanceAfter: number;
      targetBalanceAfter: number;
    }>((resolve) => {
      resolveTransfer = resolve;
    });

    const makeProps = (modal: ModalKind) => ({
      modal,
      onClose: () => {},
      spaceType: 'BUSINESS' as const,
      activeBusinessId: 'biz-1',
      activeActivityId: 'act-1',
      activities: makeActivities(),
      accounts: makeAccounts(),
      onCreateBusiness: async () => {},
      onCreateActivity: async () => {},
      onCreateAccount: async () => {},
      onCreateTransaction: async () => {},
      onCreateTransfer: () => transferPromise,
    });

    const rerender = await mountElement(
      React.createElement(SpaceModals, makeProps('new_transfer'))
    );

    await act(async () => {
      findButtonByText(container, 'Continuer').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);

    const amountInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    const textInputs = Array.from(container.querySelectorAll('input')).filter(
      (input) => input.type !== 'number'
    );
    const labelInput = textInputs[textInputs.length - 1] as HTMLInputElement;
    await act(async () => {
      setInputValue(amountInput, '25000');
      setInputValue(labelInput, 'Transfert test pendant changement de route');
      findButtonByText(container, 'Vérifier le transfert').click();
    });
    assert.match(container.textContent ?? '', /Étape 3\/4/);

    await act(async () => {
      findButtonByText(container, 'Confirmer le transfert').click();
      await Promise.resolve();
    });

    // Simule un véritable démontage/remontage de SpaceModals pendant la requête.
    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();
    await mountElement(React.createElement(SpaceModals, makeProps(null)));
    assert.ok(container.querySelector('[role="dialog"]'));

    await act(async () => {
      resolveTransfer({
        transferGroupId: '11223344-5566-4778-99aa-bbccddeeff00',
        entriesCount: 2,
        balancesSynced: true,
        sourceBalanceAfter: 125000,
        targetBalanceAfter: 305000,
      });
      await transferPromise;
    });

    assert.match(container.textContent ?? '', /Étape 4\/4/);
    assert.match(container.textContent ?? '', /Transfert enregistré/);
    assert.ok(container.textContent?.includes('11223344-5566-4778-99aa-bbccddeeff00'));

    // Un second remount après confirmation doit encore restituer le reçu validé.
    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();
    await mountElement(React.createElement(SpaceModals, makeProps(null)));
    assert.match(container.textContent ?? '', /Étape 4\/4/);
    assert.ok(container.textContent?.includes('11223344-5566-4778-99aa-bbccddeeff00'));
    await act(async () => {
      findButtonByText(container, 'Terminer').click();
    });
  });

  it('T1a (SpaceModals): préserve les saisies lors de nouvelles références de accounts et activities', async () => {
    const noop = async () => {};
    const makeProps = (
      modal: ModalKind,
      accounts: FinancialAccount[],
      activities: Activity[]
    ) => ({
      modal,
      onClose: () => {},
      spaceType: 'BUSINESS' as const,
      activeBusinessId: 'biz-1',
      activeActivityId: 'act-1',
      activities,
      accounts,
      onCreateBusiness: noop,
      onCreateActivity: noop,
      onCreateAccount: noop,
      onCreateTransaction: noop,
      onCreateTransfer: async () => ({
        transferGroupId: 'trf-local-1',
        entriesCount: 2,
      }),
    });

    const rerender = await mountElement(
      React.createElement(
        SpaceModals,
        makeProps('new_transaction', makeAccounts(), makeActivities())
      )
    );

    const amountInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement;
    const labelInput = container.querySelector(
      'input[placeholder*="SONABEL"]'
    ) as HTMLInputElement;
    const selects = Array.from(container.querySelectorAll('select'));

    await act(async () => {
      setInputValue(amountInput, '42500');
      setInputValue(labelInput, 'Achat matériel chantier');
      setSelectValue(selects[0], 'acc-2');
    });

    // Simulation de rafraîchissement avec nouvelles références de tableaux accounts & activities
    await rerender(
      React.createElement(
        SpaceModals,
        makeProps('new_transaction', makeAccounts(), makeActivities())
      )
    );

    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      '42500'
    );
    assert.equal(
      (container.querySelector('input[placeholder*="SONABEL"]') as HTMLInputElement)
        .value,
      'Achat matériel chantier'
    );
    assert.equal(container.querySelectorAll('select')[0].value, 'acc-2');
  });

  it('T1b (ModuleActionModals): préserve les saisies dans QuoteWizardModal, BusinessPaymentModal, SavingsGoalModal et SavingsModeSwitchDialog lors d’actualisations de accounts / clients / invoices', async () => {
    // 1. QuoteWizardModal avec nouvelle référence clients
    const rerenderQuote = await mountElement(
      React.createElement(QuoteWizardModal, {
        open: true,
        onClose: () => {},
        businessSpaceId: 'biz-1',
        activityId: 'act-1',
        clients: makeClients(),
        onSave: () => {},
      })
    );

    const clientInput = container.querySelector(
      'input[list="nw-clients-list"]'
    ) as HTMLInputElement;
    const validUntilInput = container.querySelector(
      'input[type="date"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(clientInput, 'Client Saisi Manuellement');
      setInputValue(validUntilInput, '2027-03-20');
    });

    await rerenderQuote(
      React.createElement(QuoteWizardModal, {
        open: true,
        onClose: () => {},
        businessSpaceId: 'biz-1',
        activityId: 'act-1',
        clients: [...makeClients()],
        onSave: () => {},
      })
    );
    assert.equal(
      (container.querySelector('input[list="nw-clients-list"]') as HTMLInputElement)
        .value,
      'Client Saisi Manuellement'
    );
    assert.equal(
      (container.querySelector('input[type="date"]') as HTMLInputElement).value,
      '2027-03-20'
    );

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    // 2. BusinessPaymentModal avec nouvelles références accounts & invoices
    const rerenderPayment = await mountElement(
      React.createElement(BusinessPaymentModal, {
        open: true,
        onClose: () => {},
        invoices: makeInvoices(),
        accounts: makeAccounts(),
        onSave: () => {},
      })
    );

    const numInputs = Array.from(
      container.querySelectorAll('input[type="number"]')
    ) as HTMLInputElement[];
    const paymentSelects = Array.from(container.querySelectorAll('select'));

    await act(async () => {
      setSelectValue(paymentSelects[0], 'FAC-2026-002');
      setInputValue(numInputs[0], '33000');
      setInputValue(numInputs[1], '500');
      setSelectValue(paymentSelects[3], 'Orange Money Pro');
    });

    await rerenderPayment(
      React.createElement(BusinessPaymentModal, {
        open: true,
        onClose: () => {},
        invoices: makeInvoices(),
        accounts: makeAccounts(),
        onSave: () => {},
      })
    );

    const updatedNums = Array.from(
      container.querySelectorAll('input[type="number"]')
    ) as HTMLInputElement[];
    const updatedSelects = Array.from(container.querySelectorAll('select'));
    assert.equal(updatedSelects[0].value, 'FAC-2026-002');
    assert.equal(updatedNums[0].value, '33000');
    assert.equal(updatedNums[1].value, '500');
    assert.equal(updatedSelects[3].value, 'Orange Money Pro');

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    // 3. SavingsGoalModal & SavingsModeSwitchDialog avec nouvelle référence accounts
    const rerenderSavings = await mountElement(
      React.createElement(SavingsGoalModal, {
        open: true,
        onClose: () => {},
        accounts: makeAccounts(),
        onSave: () => {},
      })
    );
    await act(async () => {
      findButtonByText(container, 'Compte réel associé').click();
    });
    const goalTitleInput = container.querySelector(
      'input[placeholder*="ordinateur"]'
    ) as HTMLInputElement;
    const goalTargetInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement;
    const goalAccountSelect = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      setInputValue(goalTitleInput, 'Réserve Atelier');
      setInputValue(goalTargetInput, '750000');
      setSelectValue(goalAccountSelect, 'acc-2');
    });

    await rerenderSavings(
      React.createElement(SavingsGoalModal, {
        open: true,
        onClose: () => {},
        accounts: makeAccounts(),
        onSave: () => {},
      })
    );

    assert.equal(
      (container.querySelector('input[placeholder*="ordinateur"]') as HTMLInputElement)
        .value,
      'Réserve Atelier'
    );
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      '750000'
    );
    assert.equal((container.querySelector('select') as HTMLSelectElement).value, 'acc-2');

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    const [goal1] = makeGoals();
    const rerenderSwitch = await mountElement(
      React.createElement(SavingsModeSwitchDialog, {
        goal: goal1,
        accounts: makeAccounts(),
        onClose: () => {},
        onConfirmSwitch: () => {},
      })
    );
    await act(async () => {
      setSelectValue(container.querySelector('select') as HTMLSelectElement, 'acc-2');
    });
    await rerenderSwitch(
      React.createElement(SavingsModeSwitchDialog, {
        goal: goal1,
        accounts: makeAccounts(),
        onClose: () => {},
        onConfirmSwitch: () => {},
      })
    );
    assert.equal((container.querySelector('select') as HTMLSelectElement).value, 'acc-2');
  });

  it('T2: réinitialise proprement les champs lors de la fermeture puis réouverture des modales', async () => {
    const noop = async () => {};
    const accounts = makeAccounts();
    const activities = makeActivities();
    const makeSpaceProps = (modal: ModalKind) => ({
      modal,
      onClose: () => {},
      spaceType: 'BUSINESS' as const,
      activeBusinessId: 'biz-1',
      activeActivityId: 'act-1',
      activities,
      accounts,
      onCreateBusiness: noop,
      onCreateActivity: noop,
      onCreateAccount: noop,
      onCreateTransaction: noop,
      onCreateTransfer: async () => ({
        transferGroupId: 'trf-local-1',
        entriesCount: 2,
      }),
    });

    const rerenderSpace = await mountElement(
      React.createElement(SpaceModals, makeSpaceProps('new_transaction'))
    );
    await act(async () => {
      setInputValue(
        container.querySelector('input[type="number"]') as HTMLInputElement,
        '18000'
      );
      setInputValue(
        container.querySelector('input[placeholder*="SONABEL"]') as HTMLInputElement,
        'Libellé temporaire'
      );
    });
    await rerenderSpace(React.createElement(SpaceModals, makeSpaceProps(null)));
    await rerenderSpace(
      React.createElement(SpaceModals, makeSpaceProps('new_transaction'))
    );
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      ''
    );
    assert.equal(
      (container.querySelector('input[placeholder*="SONABEL"]') as HTMLInputElement)
        .value,
      ''
    );

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    // BudgetModal réouverture
    const rerenderBudget = await mountElement(
      React.createElement(BudgetModal, {
        open: true,
        onClose: () => {},
        defaultScope: 'PERSONAL',
        onSave: () => {},
      })
    );
    await act(async () => {
      setInputValue(
        container.querySelector('input[placeholder*="Courses"]') as HTMLInputElement,
        'Budget Temporaire'
      );
      setInputValue(
        container.querySelector('input[type="number"]') as HTMLInputElement,
        '99000'
      );
      setSelectValue(container.querySelectorAll('select')[0], 'Transport');
    });
    await rerenderBudget(
      React.createElement(BudgetModal, {
        open: false,
        onClose: () => {},
        defaultScope: 'PERSONAL',
        onSave: () => {},
      })
    );
    await rerenderBudget(
      React.createElement(BudgetModal, {
        open: true,
        onClose: () => {},
        defaultScope: 'PERSONAL',
        onSave: () => {},
      })
    );
    assert.equal(
      (container.querySelector('input[placeholder*="Courses"]') as HTMLInputElement)
        .value,
      ''
    );
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      ''
    );
    assert.equal(
      container.querySelectorAll('select')[0].value,
      'Alimentation & foyer'
    );

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    // ContactModal réouverture
    const rerenderContact = await mountElement(
      React.createElement(ContactModal, {
        open: true,
        onClose: () => {},
        businessSpaceId: 'biz-1',
        activityId: 'act-1',
        onSave: () => {},
      })
    );
    await act(async () => {
      findButtonByText(container, 'Entreprise').click();
    });
    await act(async () => {
      setInputValue(
        container.querySelector('input[placeholder*="Faso"]') as HTMLInputElement,
        'Entreprise Temporaire'
      );
    });
    await rerenderContact(
      React.createElement(ContactModal, {
        open: false,
        onClose: () => {},
        businessSpaceId: 'biz-1',
        activityId: 'act-1',
        onSave: () => {},
      })
    );
    await rerenderContact(
      React.createElement(ContactModal, {
        open: true,
        onClose: () => {},
        businessSpaceId: 'biz-1',
        activityId: 'act-1',
        onSave: () => {},
      })
    );
    assert.equal(container.querySelector('input[placeholder*="Faso"]'), null);
    assert.equal(
      (container.querySelector('input[placeholder*="Koné"]') as HTMLInputElement)
        .value,
      ''
    );

    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();

    // BusinessExpenseModal réouverture
    const rerenderExpense = await mountElement(
      React.createElement(BusinessExpenseModal, {
        open: true,
        onClose: () => {},
        onSave: () => {},
      })
    );
    await act(async () => {
      setInputValue(
        container.querySelector('input[placeholder*="Fournitures"]') as HTMLInputElement,
        'Dépense Temporaire'
      );
      setSelectValue(
        container.querySelectorAll('select')[0],
        'Télécoms & Internet'
      );
    });
    await rerenderExpense(
      React.createElement(BusinessExpenseModal, {
        open: false,
        onClose: () => {},
        onSave: () => {},
      })
    );
    await rerenderExpense(
      React.createElement(BusinessExpenseModal, {
        open: true,
        onClose: () => {},
        onSave: () => {},
      })
    );
    assert.equal(
      (container.querySelector('input[placeholder*="Fournitures"]') as HTMLInputElement)
        .value,
      ''
    );
    assert.equal(
      container.querySelectorAll('select')[0].value,
      'Achats de marchandises'
    );
  });

  it('T3 & T4 (DetailDrawers — ContactDetailDrawer): réinitialise l’onglet au changement d’entité mais le conserve lors de l’actualisation de la même entité', async () => {
    const [contactA, contactB] = makeClients();
    const baseDrawerProps = (contact: ClientProspect | null) => ({
      contact,
      quotes: [],
      invoices: [],
      payments: [],
      hideBalances: false,
      onClose: () => {},
      onUpdatePipeline: () => {},
      onConvertProspect: () => {},
      onCreateQuoteForContact: () => {},
    });

    const rerender = await mountElement(
      React.createElement(ContactDetailDrawer, baseDrawerProps(contactA))
    );

    // Basculer sur l'onglet "notes" sur Contact A
    await act(async () => {
      findButtonByText(container, 'notes').click();
    });
    assert.match(container.textContent ?? '', /Note Alpha/);

    // T4: Actualiser Contact A avec nouvelle référence d'objet (même id)
    await rerender(
      React.createElement(
        ContactDetailDrawer,
        baseDrawerProps({ ...contactA, city: 'Koudougou' })
      )
    );
    assert.match(container.textContent ?? '', /Note Alpha/);
    assert.match(container.textContent ?? '', /Koudougou/);

    // T3: Changer vers Contact B -> doit revenir sur l'onglet "aperçu" et afficher les infos de Contact B
    await rerender(
      React.createElement(ContactDetailDrawer, baseDrawerProps(contactB))
    );
    const textB = container.textContent ?? '';
    assert.match(textB, /Beta Distribution/);
    assert.match(textB, /Étape pipeline/);
    assert.doesNotMatch(textB, /Note Beta/);
  });

  it('T5 (GoalDetailDrawer): gère contributionAmount et note au changement d’objectif, à la fermeture/réouverture et à l’actualisation du même objectif', async () => {
    const [goalA, goalB] = makeGoals();
    const makeGoalProps = (goal: SavingsGoal | null) => ({
      goal,
      hideBalances: false,
      onClose: () => {},
      onAddContribution: () => {},
    });

    const rerender = await mountElement(
      React.createElement(GoalDetailDrawer, makeGoalProps(goalA))
    );

    const amountInput = container.querySelector(
      'input[type="number"]'
    ) as HTMLInputElement;
    const noteInput = container.querySelector(
      'input[placeholder="Note ou motif"]'
    ) as HTMLInputElement;

    await act(async () => {
      setInputValue(amountInput, '35000');
      setInputValue(noteInput, 'Prime projet');
    });

    // 1. Actualisation du même objectif (nouvel objet goalA, même id) -> conserve les saisies
    await rerender(
      React.createElement(
        GoalDetailDrawer,
        makeGoalProps({ ...goalA, currentAmount: 145000 })
      )
    );
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      '35000'
    );
    assert.equal(
      (container.querySelector('input[placeholder="Note ou motif"]') as HTMLInputElement)
        .value,
      'Prime projet'
    );
    assert.match(container.textContent ?? '', /145[\s\u00a0\u202f]?000/);

    // 2. Changement d'objectif vers goalB -> réinitialisation complète
    await rerender(React.createElement(GoalDetailDrawer, makeGoalProps(goalB)));
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      ''
    );
    assert.equal(
      (container.querySelector('input[placeholder="Note ou motif"]') as HTMLInputElement)
        .value,
      'Versement manuel'
    );

    // 3. Saisie sur goalB puis fermeture (null) et réouverture sur goalB -> réinitialisation complète
    await act(async () => {
      setInputValue(
        container.querySelector('input[type="number"]') as HTMLInputElement,
        '12000'
      );
      setInputValue(
        container.querySelector(
          'input[placeholder="Note ou motif"]'
        ) as HTMLInputElement,
        'Note temporaire B'
      );
    });
    await rerender(React.createElement(GoalDetailDrawer, makeGoalProps(null)));
    await rerender(React.createElement(GoalDetailDrawer, makeGoalProps(goalB)));
    assert.equal(
      (container.querySelector('input[type="number"]') as HTMLInputElement).value,
      ''
    );
    assert.equal(
      (container.querySelector('input[placeholder="Note ou motif"]') as HTMLInputElement)
        .value,
      'Versement manuel'
    );
  });
});

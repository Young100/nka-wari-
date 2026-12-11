/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import type { ClientProspect, QuoteItem } from '../../shared/types.ts';
import { validateWithZod } from '../../schemas/common.schema.ts';
import {
  quoteFormSchema,
  quoteStep1FormSchema,
} from '../../schemas/business.schema.ts';
import { QuoteWizardModal } from '../ModuleActionModals.tsx';

function makeClients(): ClientProspect[] {
  return [
    {
      id: 'cli-1',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Client Initial SARL',
      contactKind: 'ENTREPRISE',
      companyName: 'Client Initial SARL',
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

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text)
  );
  if (!found) {
    throw new Error(`Bouton introuvable: "${text}"`);
  }
  return found;
}

describe('Correctif Zod v4 QuoteWizardModal — Tests unitaires schémas', () => {
  it('T4 & T5 (Schémas): quoteStep1FormSchema et quoteFormSchema préservent toutes les validations et .superRefine()', () => {
    const step1Valid = validateWithZod(quoteStep1FormSchema, {
      clientName: 'Faso Solaire',
      validUntil: '2027-05-15',
    });
    assert.equal(step1Valid.ok, true);

    const step1EmptyClient = validateWithZod(quoteStep1FormSchema, {
      clientName: '   ',
      validUntil: '2027-05-15',
    });
    assert.equal(step1EmptyClient.ok, false);
    if (!step1EmptyClient.ok) {
      assert.match(step1EmptyClient.message, /saisir ou sélectionner un client/i);
    }

    const step1BadDate = validateWithZod(quoteStep1FormSchema, {
      clientName: 'Faso Solaire',
      validUntil: '2027-02-30',
    });
    assert.equal(step1BadDate.ok, false);
    if (!step1BadDate.ok) {
      assert.match(step1BadDate.message, /date saisie est invalide/i);
    }

    const fullValid = validateWithZod(quoteFormSchema, {
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      clientName: 'Faso Solaire',
      validUntil: '2027-05-15',
      lines: [
        {
          id: 'l-1',
          description: 'Kit solaire 3kVA',
          quantity: 2,
          unitPrice: 450000,
        },
      ],
      paymentConditions: '50% commande',
    });
    assert.equal(fullValid.ok, true);

    // T5: Violation du .superRefine() -> montant total nul (0)
    const zeroTotal = validateWithZod(quoteFormSchema, {
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      clientName: 'Faso Solaire',
      validUntil: '2027-05-15',
      lines: [
        {
          id: 'l-1',
          description: 'Prestation offerte',
          quantity: 2,
          unitPrice: 0,
        },
      ],
      paymentConditions: '',
    });
    assert.equal(zeroTotal.ok, false);
    if (!zeroTotal.ok) {
      assert.match(zeroTotal.message, /montant total du devis doit être strictement positif/i);
      assert.match(
        zeroTotal.fieldErrors.lines ?? '',
        /montant total du devis doit être strictement positif/i
      );
    }

    // T5: Violation tableau vide et prix négatif
    const emptyLines = validateWithZod(quoteFormSchema, {
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      clientName: 'Faso Solaire',
      validUntil: '2027-05-15',
      lines: [],
      paymentConditions: '',
    });
    assert.equal(emptyLines.ok, false);
    if (!emptyLines.ok) {
      assert.match(emptyLines.message, /Ajoutez au moins une ligne/i);
    }

    const negativePrice = validateWithZod(quoteFormSchema, {
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      clientName: 'Faso Solaire',
      validUntil: '2027-05-15',
      lines: [
        {
          id: 'l-1',
          description: 'Installation',
          quantity: 1,
          unitPrice: -500,
        },
      ],
      paymentConditions: '',
    });
    assert.equal(negativePrice.ok, false);
    if (!negativePrice.ok) {
      assert.match(negativePrice.message, /prix unitaire ne peut pas être négatif/i);
    }
  });
});

describe('Correctif Zod v4 QuoteWizardModal — Tests d’intégration DOM React/JSDOM (T1 à T5)', () => {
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

  async function mountQuoteModal(onSave: (q: Omit<QuoteItem, 'id'>) => void = () => {}) {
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
          clients: makeClients(),
          onSave,
        })
      );
    });
  }

  it('T1: passe à l’étape 2 sans exception avec client et date de validité valides', async () => {
    await mountQuoteModal();

    const clientInput = container.querySelector(
      'input[list="nw-clients-list"]'
    ) as HTMLInputElement;
    const validUntilInput = container.querySelector(
      'input[type="date"]'
    ) as HTMLInputElement;

    await act(async () => {
      setInputValue(clientInput, 'Entreprise Faso Solaire');
      setInputValue(validUntilInput, '2027-02-28');
    });

    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });

    const text = container.textContent ?? '';
    assert.match(text, /Étape 2\/4/);
    assert.match(text, /2\. Lignes Prestations \/ Produits/);
  });

  it('T2: bloque à l’étape 1 avec erreur explicite lorsque le client est manquant', async () => {
    await mountQuoteModal();

    const clientInput = container.querySelector(
      'input[list="nw-clients-list"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(clientInput, '   ');
    });

    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });

    const text = container.textContent ?? '';
    assert.match(text, /Étape 1\/4/);
    assert.match(text, /Veuillez saisir ou sélectionner un client\./);
  });

  it('T3: bloque à l’étape 1 avec erreur explicite lorsque la date de validité est vide ou invalide', async () => {
    await mountQuoteModal();

    const validUntilInput = container.querySelector(
      'input[type="date"]'
    ) as HTMLInputElement;

    // 1. Date vide dans <input type="date"> -> bloqué à l'étape 1
    await act(async () => {
      setInputValue(validUntilInput, '');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });

    let text = container.textContent ?? '';
    assert.match(text, /Étape 1\/4/);
    assert.match(text, /Veuillez saisir une date valide\./);

    // 2. Date calendairement invalide ('2027-02-30') :
    // - Dans le DOM, <input type="date"> sanitise en '' -> bloqué par le message date requise
    // - Sur le schéma d'étape 1, dateInputSchema rejette explicitement '2027-02-30'
    await act(async () => {
      setInputValue(validUntilInput, '2027-02-30');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });

    text = container.textContent ?? '';
    assert.match(text, /Étape 1\/4/);
    assert.match(text, /Veuillez saisir une date valide\./);

    const schemaCheck = validateWithZod(quoteStep1FormSchema, {
      clientName: 'Client Initial SARL',
      validUntil: '2027-02-30',
    });
    assert.equal(schemaCheck.ok, false);
    if (!schemaCheck.ok) {
      assert.match(schemaCheck.message, /La date saisie est invalide\./);
    }
  });

  it('T4 & T5-UI: parcourt les 4 étapes, applique .superRefine() à l’étape 2 si total = 0, et émet un devis valide complet', async () => {
    let savedQuote: Omit<QuoteItem, 'id'> | null = null;
    await mountQuoteModal((q) => {
      savedQuote = q;
    });

    // Étape 1 valide
    const clientInput = container.querySelector(
      'input[list="nw-clients-list"]'
    ) as HTMLInputElement;
    const validUntilInput = container.querySelector(
      'input[type="date"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(clientInput, 'Bati Conseil SARL');
      setInputValue(validUntilInput, '2027-04-01');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 2\/4/);

    // T5-UI: mettre prix unitaire à 0 -> .superRefine() bloque passage étape 2 -> 3
    const numberInputs = Array.from(
      container.querySelectorAll('input[type="number"]')
    ) as HTMLInputElement[];
    const unitPriceInput = numberInputs[1];
    await act(async () => {
      setInputValue(unitPriceInput, '0');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });

    const errText = container.textContent ?? '';
    assert.match(errText, /Étape 2\/4/);
    assert.match(
      errText,
      /Le montant total du devis doit être strictement positif\./
    );

    // Corriger le prix unitaire et passer aux étapes 3 et 4
    await act(async () => {
      setInputValue(
        (
          container.querySelectorAll(
            'input[type="number"]'
          ) as NodeListOf<HTMLInputElement>
        )[1],
        '175000'
      );
      setInputValue(
        (
          container.querySelectorAll(
            'input[type="number"]'
          ) as NodeListOf<HTMLInputElement>
        )[0],
        '2'
      );
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 3\/4/);

    const condTextarea = container.querySelector(
      'textarea'
    ) as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(condTextarea, 'Paiement sous 15 jours');
    });
    await act(async () => {
      findButtonByText(container, 'Suivant').click();
    });
    assert.match(container.textContent ?? '', /Étape 4\/4/);

    await act(async () => {
      findButtonByText(container, 'Émettre le devis').click();
    });

    assert.ok(savedQuote, 'Le devis validé doit être transmis à onSave');
    const q = savedQuote as Omit<QuoteItem, 'id'>;
    assert.equal(q.businessSpaceId, 'biz-1');
    assert.equal(q.activityId, 'act-1');
    assert.equal(q.clientName, 'Bati Conseil SARL');
    assert.equal(q.validUntil, '2027-04-01');
    assert.equal(q.amount, 350000);
    assert.equal(q.paymentConditions, 'Paiement sous 15 jours');
  });
});

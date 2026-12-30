import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Plus, Trash2, X } from 'lucide-react';
import type {
  BudgetItem,
  CurrencyCode,
  ClientProspect,
  ContactKind,
  FinancialAccount,
  InvoiceItem,
  QuoteItem,
  QuoteLineItem,
  ProjectBudget,
  SavingsGoal,
  TransactionChannel,
} from '../shared/types.ts';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import { useModalDialogBehavior } from '../hooks/useModalDialogBehavior.ts';
import type { ValidationFieldErrors } from '../types/view-models.ts';
import {
  budgetFormSchema,
  businessExpenseFormSchema,
  businessPaymentFormSchema,
  contactFormSchema,
  quoteFormSchema,
  quoteStep1FormSchema,
  savingsGoalFormSchema,
} from '../schemas/business.schema.ts';
import { validateWithZod } from '../schemas/common.schema.ts';
import { formatMoney } from '../utils/format.ts';
import { createTechnicalId } from '../utils/ids.ts';

/* =========================================================
   1. + Créer un budget modal (PDF Page 17)
   ========================================================= */
export const BudgetModal: React.FC<{
  open: boolean;
  onClose: () => void;
  defaultScope: 'PERSONAL' | 'BUSINESS';
  onSave: (budget: Omit<BudgetItem, 'id' | 'spent'>) => Promise<void> | void;
}> = ({ open, onClose, defaultScope, onSave }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible d’enregistrer ce budget. Veuillez réessayer.',
  });

  const [name, setName] = useState('');
  const [category, setCategory] = useState('Alimentation & foyer');
  const [allocated, setAllocated] = useState('');
  const [periodKind, setPeriodKind] = useState<'Semaine' | 'Mois' | 'Année'>('Mois');
  const [rollover, setRollover] = useState(false);
  const [thresholds, setThresholds] = useState<Array<50 | 80 | 100 | 'OVER'>>([50, 80, 100, 'OVER']);
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    clearError();
    setFieldErrors({});
    setName('');
    setCategory('Alimentation & foyer');
    setAllocated('');
    setPeriodKind('Mois');
    setRollover(false);
    setThresholds([50, 80, 100, 'OVER']);
  }, [open, clearError]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const toggleThreshold = (t: 50 | 80 | 100 | 'OVER') => {
    setThresholds((prev) =>
      prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    clearError();
    setFieldErrors({});

    const validation = validateWithZod(budgetFormSchema, {
      name,
      category,
      allocated,
      periodKind,
      rollover,
      alertThresholds: thresholds,
    });
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message);
      return;
    }

    const result = await run(async () => {
      const numericThresholds = validation.data.alertThresholds.filter(
        (t): t is 50 | 80 | 100 => typeof t === 'number'
      );
      await onSave({
        name: validation.data.name,
        category: validation.data.category,
        allocated: validation.data.allocated,
        currency: 'XOF',
        period: (() => {
          const now = new Date();
          if (validation.data.periodKind === 'Mois') {
            const label = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' }).format(now);
            return label.charAt(0).toLocaleUpperCase('fr-FR') + label.slice(1);
          }
          if (validation.data.periodKind === 'Semaine') {
            const monday = new Date(now);
            monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
            const label = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }).format(monday);
            return `Semaine du ${label}`;
          }
          return `Année ${now.getFullYear()}`;
        })(),
        periodKind: validation.data.periodKind,
        spaceScope: defaultScope,
        rollover: validation.data.rollover,
        alertThreshold: numericThresholds[0] ?? 80,
        alertThresholds: validation.data.alertThresholds,
      });
    });

    if (result.ok) {
      onClose();
    }
  };

  const inputClass =
    'w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC]';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <h2
            id={titleId}
            className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            Créer un budget
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
              Nom du budget
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex. Courses & Alimentation foyer"
              className={inputClass}
            />
            {fieldErrors.name && (
              <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.name}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
                Catégorie
              </label>
              <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputClass}>
                <option>Alimentation & foyer</option>
                <option>Énergie & Eau</option>
                <option>Transport</option>
                <option>Santé & solidarité</option>
                <option>Loisirs & famille</option>
                <option>Charges professionnelles</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
                Période
              </label>
              <select
                value={periodKind}
                onChange={(e) => setPeriodKind(e.target.value as 'Semaine' | 'Mois' | 'Année')}
                className={inputClass}
              >
                <option value="Semaine">Semaine</option>
                <option value="Mois">Mois</option>
                <option value="Année">Année</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
              Montant maximal (FCFA)
            </label>
            <input
              required
              type="number"
              min="1"
              step="0.01"
              value={allocated}
              onChange={(e) => setAllocated(e.target.value)}
              placeholder="100000"
              className={inputClass}
            />
            {fieldErrors.allocated && (
              <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.allocated}</p>
            )}
          </div>
          <div>
            <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-2">
              Alertes configurables (non bloquantes)
            </p>
            <div className="flex flex-wrap gap-2">
              {([50, 80, 100, 'OVER'] as const).map((t) => (
                <button
                  key={String(t)}
                  type="button"
                  disabled={submitting}
                  onClick={() => toggleThreshold(t)}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 ${
                    thresholds.includes(t)
                      ? 'border-[#176C89] bg-[#176C89]/10 text-[#176C89] dark:text-[#48A9C9]'
                      : 'border-[#E4E7EC] dark:border-[#29384A] text-[#667085]'
                  }`}
                >
                  {t === 'OVER' ? 'En cas de dépassement' : `${t} %`}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]">
            <input
              type="checkbox"
              checked={rollover}
              onChange={(e) => setRollover(e.target.checked)}
              className="rounded border-[#E4E7EC]"
            />
            <span>Reporter le solde restant à la fin de la période</span>
          </label>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
            >
              {submitting && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {submitting ? 'Enregistrement...' : 'Enregistrer le budget'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   2. Savings Goal Modal (Enveloppe virtuelle vs Compte réel, Page 19-22)
   ========================================================= */
function getDefaultSavingsTargetDate(): string {
  const target = new Date();
  target.setMonth(target.getMonth() + 6);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const SavingsGoalModal: React.FC<{
  open: boolean;
  onClose: () => void;
  accounts?: FinancialAccount[];
  onSave: (goal: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>) => Promise<void> | void;
}> = ({ open, onClose, accounts = [], onSave }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible de créer cet objectif d’épargne. Veuillez réessayer.',
  });

  const [mode, setMode] = useState<'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT'>('VIRTUAL_ENVELOPE');
  const [title, setTitle] = useState('');
  const [targetAmount, setTargetAmount] = useState('');
  const [targetDate, setTargetDate] = useState(getDefaultSavingsTargetDate());
  const [linkedAccountId, setLinkedAccountId] = useState(accounts[0]?.id ?? '');
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const prevOpenRef = useRef(false);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    clearError();
    setFieldErrors({});
    setMode('VIRTUAL_ENVELOPE');
    setTitle('');
    setTargetAmount('');
    setTargetDate(getDefaultSavingsTargetDate());
    setLinkedAccountId(accountsRef.current[0]?.id ?? '');
  }, [open, clearError]);

  useEffect(() => {
    if (!open || accounts.length === 0) return;
    if (!linkedAccountId || !accounts.some((a) => a.id === linkedAccountId)) {
      setLinkedAccountId(accounts[0].id);
    }
  }, [open, accounts, linkedAccountId]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    clearError();
    setFieldErrors({});

    const validation = validateWithZod(savingsGoalFormSchema, {
      title,
      mode,
      targetAmount,
      targetDate,
      linkedAccountId: mode === 'LINKED_ACCOUNT' ? linkedAccountId : undefined,
    });
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message);
      return;
    }

    const acc = accounts.find((a) => a.id === validation.data.linkedAccountId);
    if (validation.data.mode === 'LINKED_ACCOUNT' && !acc) {
      const msg =
        'Aucun compte disponible à associer. Créez d’abord un compte ou utilisez une enveloppe virtuelle.';
      setFieldErrors({ linkedAccountId: msg });
      setError(msg);
      return;
    }

    const result = await run(async () => {
      await onSave({
        title: validation.data.title,
        mode: validation.data.mode,
        linkedAccountId: validation.data.mode === 'LINKED_ACCOUNT' ? acc?.id : undefined,
        linkedAccountName: validation.data.mode === 'LINKED_ACCOUNT' ? acc?.name : undefined,
        targetAmount: validation.data.targetAmount,
        currency: 'XOF',
        targetDate: validation.data.targetDate,
      });
    });

    if (result.ok) {
      onClose();
    }
  };

  const inputClass =
    'w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC]';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <h2
            id={titleId}
            className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            Nouvel objectif d’épargne
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]">
              {error}
            </div>
          )}

          <div>
            <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-2">
              1. Choisissez le mode de gestion (sans double comptage)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setMode('VIRTUAL_ENVELOPE')}
                className={`text-left rounded-xl border p-3.5 transition-colors disabled:opacity-50 ${
                  mode === 'VIRTUAL_ENVELOPE'
                    ? 'border-[#176C89] bg-[#176C89]/10'
                    : 'border-[#E4E7EC] dark:border-[#29384A]'
                }`}
              >
                <p className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                  Enveloppe virtuelle · Flexible
                </p>
                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1">
                  Affectation interne sur vos fonds disponibles, sans blocage bancaire réel.
                </p>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setMode('LINKED_ACCOUNT')}
                className={`text-left rounded-xl border p-3.5 transition-colors disabled:opacity-50 ${
                  mode === 'LINKED_ACCOUNT'
                    ? 'border-[#176C89] bg-[#176C89]/10'
                    : 'border-[#E4E7EC] dark:border-[#29384A]'
                }`}
              >
                <p className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                  Compte réel associé
                </p>
                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1">
                  Suit un compte dédié existant sans dupliquer son solde.
                </p>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
              Nom de l’objectif
            </label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex. Mon nouvel ordinateur ou Réserve familiale"
              className={inputClass}
            />
            {fieldErrors.title && (
              <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.title}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
                Montant cible (FCFA)
              </label>
              <input
                required
                type="number"
                min="1"
                step="0.01"
                value={targetAmount}
                onChange={(e) => setTargetAmount(e.target.value)}
                placeholder="500000"
                className={inputClass}
              />
              {fieldErrors.targetAmount && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">
                  {fieldErrors.targetAmount}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
                Date cible
              </label>
              <input
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                className={inputClass}
              />
              {fieldErrors.targetDate && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">
                  {fieldErrors.targetDate}
                </p>
              )}
            </div>
          </div>

          {mode === 'LINKED_ACCOUNT' && (
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
                Compte associé
              </label>
              {accounts.length === 0 ? (
                <p className="rounded-lg border border-[#B7791F]/30 bg-[#B7791F]/10 px-3 py-2 text-xs text-[#B7791F] dark:text-[#E8B75D]">
                  Aucun compte actif disponible. Créez un compte ou choisissez l’enveloppe virtuelle.
                </p>
              ) : (
                <select
                  value={linkedAccountId}
                  onChange={(e) => setLinkedAccountId(e.target.value)}
                  className={inputClass}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({formatMoney(a.computedBalance, a.currency)})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
            >
              {submitting && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {submitting ? 'Création...' : 'Créer l’objectif'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   3. Contact Modal (Adaptive Particulier | Entreprise, Page 25)
   ========================================================= */
export const ContactModal: React.FC<{
  open: boolean;
  onClose: () => void;
  businessSpaceId: string;
  activityId: string;
  onSave: (contact: Omit<ClientProspect, 'id'>) => Promise<void> | void;
}> = ({ open, onClose, businessSpaceId, activityId, onSave }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible d’enregistrer ce contact. Veuillez réessayer.',
  });

  const [contactKind, setContactKind] = useState<ContactKind>('PARTICULIER');
  const [type, setType] = useState<'CLIENT' | 'PROSPECT'>('PROSPECT');
  const [name, setName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [city, setCity] = useState('Ouagadougou');
  const [notes, setNotes] = useState('');
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    clearError();
    setFieldErrors({});
    setContactKind('PARTICULIER');
    setType('PROSPECT');
    setName('');
    setCompanyName('');
    setPhone('');
    setEmail('');
    setCity('Ouagadougou');
    setNotes('');
  }, [open, clearError]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    clearError();
    setFieldErrors({});

    const validation = validateWithZod(contactFormSchema, {
      businessSpaceId,
      activityId,
      contactKind,
      type,
      name,
      companyName,
      city,
      phone,
      email,
      notes,
    });
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message);
      return;
    }

    const result = await run(async () => {
      await onSave({
        businessSpaceId: validation.data.businessSpaceId,
        activityId: validation.data.activityId,
        name:
          validation.data.contactKind === 'ENTREPRISE'
            ? (validation.data.companyName ?? '')
            : (validation.data.name ?? ''),
        contactKind: validation.data.contactKind,
        companyName:
          validation.data.contactKind === 'ENTREPRISE'
            ? validation.data.companyName
            : undefined,
        type: validation.data.type,
        pipelineStatus: validation.data.type === 'CLIENT' ? 'Gagné' : 'Nouveau',
        city: validation.data.city || 'Ouagadougou',
        phone: validation.data.phone || 'Non renseigné',
        email: validation.data.email || 'Non renseigné',
        notes: validation.data.notes,
        totalBilled: 0,
        currency: 'XOF',
      });
    });

    if (result.ok) {
      onClose();
    }
  };

  const inputClass =
    'w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC]';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <h2
            id={titleId}
            className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            Nouveau contact
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A]">
            {(['PARTICULIER', 'ENTREPRISE'] as const).map((k) => (
              <button
                key={k}
                type="button"
                disabled={submitting}
                onClick={() => setContactKind(k)}
                className={`py-1.5 rounded-md text-xs font-semibold disabled:opacity-50 ${
                  contactKind === k ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]' : 'text-[#667085]'
                }`}
              >
                {k === 'PARTICULIER' ? 'Particulier' : 'Entreprise'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Statut</label>
              <select value={type} onChange={(e) => setType(e.target.value as 'CLIENT' | 'PROSPECT')} className={inputClass}>
                <option value="PROSPECT">Prospect</option>
                <option value="CLIENT">Client</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Ville</label>
              <input value={city} onChange={(e) => setCity(e.target.value)} className={inputClass} />
            </div>
          </div>

          {contactKind === 'ENTREPRISE' && (
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Raison sociale</label>
              <input required value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Ex. Faso Distribution SARL" className={inputClass} />
              {fieldErrors.companyName && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.companyName}</p>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
              {contactKind === 'ENTREPRISE' ? 'Nom de l’interlocuteur' : 'Nom complet'}
            </label>
            <input required={contactKind === 'PARTICULIER'} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Koné Drissa" className={inputClass} />
            {fieldErrors.name && (
              <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.name}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Téléphone (facultatif)</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+226 70 ..." className={inputClass} />
              {fieldErrors.phone && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.phone}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Email (facultatif)</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contact@..." className={inputClass} />
              {fieldErrors.email && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.email}</p>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
            >
              {submitting && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {submitting ? 'Enregistrement...' : 'Enregistrer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   4. Quote 4-Step Wizard Modal (PDF Page 28)
   ========================================================= */
export const QuoteWizardModal: React.FC<{
  open: boolean;
  onClose: () => void;
  businessSpaceId: string;
  activityId: string;
  clients: ClientProspect[];
  onSave: (quote: Omit<QuoteItem, 'id'>) => Promise<void> | void;
}> = ({ open, onClose, businessSpaceId, activityId, clients, onSave }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible d’émettre ce devis. Veuillez réessayer.',
  });

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [clientName, setClientName] = useState(clients[0]?.name ?? 'Client professionnel');
  const [validUntil, setValidUntil] = useState('2027-01-15');
  const [lines, setLines] = useState<QuoteLineItem[]>(() => [
    {
      id: createTechnicalId('line'),
      description: 'Prestation de service ou fourniture',
      quantity: 1,
      unitPrice: 250000,
    },
  ]);
  const [conditions, setConditions] = useState('50 % à la commande, solde à la livraison.');
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const prevOpenRef = useRef(false);
  const clientsRef = useRef(clients);
  clientsRef.current = clients;

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    clearError();
    setFieldErrors({});
    setStep(1);
    setClientName(clientsRef.current[0]?.name ?? 'Nouveau client');
    setValidUntil('2027-01-15');
    setLines([
      {
        id: createTechnicalId('line'),
        description: 'Prestation de service ou fourniture',
        quantity: 1,
        unitPrice: 250000,
      },
    ]);
    setConditions('50 % à la commande, solde à la livraison.');
  }, [open, clearError]);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const totalAmount = lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
  const linesError =
    fieldErrors.lines ??
    Object.entries(fieldErrors).find(([key]) => key.startsWith('lines.'))?.[1];

  const handleNextStep = () => {
    setError(null);
    setFieldErrors({});
    if (step === 1) {
      const stepCheck = validateWithZod(quoteStep1FormSchema, {
        clientName,
        validUntil,
      });
      if (!stepCheck.ok) {
        setFieldErrors(stepCheck.fieldErrors);
        setError(stepCheck.message);
        return;
      }
    }
    if (step === 2) {
      const stepCheck = validateWithZod(quoteFormSchema, {
        businessSpaceId,
        activityId,
        clientName: clientName || 'Client',
        validUntil: validUntil || '2027-01-15',
        lines,
        paymentConditions: conditions,
      });
      if (!stepCheck.ok) {
        setFieldErrors(stepCheck.fieldErrors);
        setError(stepCheck.message);
        return;
      }
    }
    if (step === 3) {
      const stepCheck = validateWithZod(quoteFormSchema, {
        businessSpaceId,
        activityId,
        clientName: clientName || 'Client',
        validUntil: validUntil || '2027-01-15',
        lines,
        paymentConditions: conditions,
      });
      if (!stepCheck.ok) {
        setFieldErrors(stepCheck.fieldErrors);
        setError(stepCheck.message);
        return;
      }
    }
    setStep((step + 1) as 2 | 3 | 4);
  };

  const handleEmit = async () => {
    if (submitting) return;
    clearError();
    setFieldErrors({});

    const validation = validateWithZod(quoteFormSchema, {
      businessSpaceId,
      activityId,
      clientName,
      validUntil,
      lines,
      paymentConditions: conditions,
    });
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message);
      return;
    }

    const total = validation.data.lines.reduce(
      (sum, l) => sum + l.quantity * l.unitPrice,
      0
    );
    const result = await run(async () => {
      await onSave({
        businessSpaceId: validation.data.businessSpaceId,
        activityId: validation.data.activityId,
        clientName: validation.data.clientName,
        amount: total,
        currency: 'XOF',
        status: 'Émis',
        issuedAt: new Date().toISOString().slice(0, 10),
        validUntil: validation.data.validUntil,
        lines: validation.data.lines,
        paymentConditions: validation.data.paymentConditions,
      });
    });

    if (result.ok) {
      onClose();
    }
  };

  const fieldErrClass = 'mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-xl rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between">
          <div>
            <p className="text-[11px] font-medium text-[#176C89] dark:text-[#48A9C9]">
              Étape {step}/4 · Créer un devis
            </p>
            <h2
              id={titleId}
              className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              {step === 1
                ? '1. Informations générales'
                : step === 2
                ? '2. Lignes Prestations / Produits'
                : step === 3
                ? '3. Conditions commerciales'
                : '4. Vérification et émission'}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
            >
              {error}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Client ou prospect</label>
                <input
                  list="nw-clients-list"
                  value={clientName}
                  onChange={(e) => {
                    setClientName(e.target.value);
                    clearFieldError('clientName');
                  }}
                  aria-invalid={Boolean(fieldErrors.clientName) || undefined}
                  className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm"
                />
                {fieldErrors.clientName && (
                  <p className={fieldErrClass}>{fieldErrors.clientName}</p>
                )}
                <datalist id="nw-clients-list">
                  {clients.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">Date de validité</label>
                <input
                  type="date"
                  value={validUntil}
                  onChange={(e) => {
                    setValidUntil(e.target.value);
                    clearFieldError('validUntil');
                  }}
                  aria-invalid={Boolean(fieldErrors.validUntil) || undefined}
                  className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm"
                />
                {fieldErrors.validUntil && (
                  <p className={fieldErrClass}>{fieldErrors.validUntil}</p>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              {lines.map((line, idx) => (
                <div key={line.id} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    value={line.description}
                    onChange={(e) => {
                      setLines((prev) =>
                        prev.map((l) => (l.id === line.id ? { ...l, description: e.target.value } : l))
                      );
                      setFieldErrors({});
                    }}
                    placeholder="Désignation"
                    className="col-span-6 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2.5 py-2 text-xs"
                  />
                  <input
                    type="number"
                    min="1"
                    value={line.quantity}
                    onChange={(e) => {
                      setLines((prev) =>
                        prev.map((l) => (l.id === line.id ? { ...l, quantity: Math.max(1, Number(e.target.value)) } : l))
                      );
                      setFieldErrors({});
                    }}
                    className="col-span-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2 py-2 text-xs text-center"
                  />
                  <input
                    type="number"
                    min="0"
                    value={line.unitPrice}
                    onChange={(e) => {
                      setLines((prev) =>
                        prev.map((l) => (l.id === line.id ? { ...l, unitPrice: Math.max(0, Number(e.target.value)) } : l))
                      );
                      setFieldErrors({});
                    }}
                    className="col-span-3 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2 py-2 text-xs text-right"
                  />
                  <button
                    type="button"
                    disabled={lines.length === 1 || submitting}
                    onClick={() => {
                      setLines((prev) => prev.filter((_, i) => i !== idx));
                      setFieldErrors({});
                    }}
                    className="col-span-1 p-1.5 text-[#B9314F] disabled:opacity-30"
                    aria-label="Supprimer la ligne"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {linesError && <p className={fieldErrClass}>{linesError}</p>}
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setLines((prev) => [
                    ...prev,
                    { id: createTechnicalId('line'), description: '', quantity: 1, unitPrice: 0 },
                  ]);
                  setFieldErrors({});
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Ajouter une ligne
              </button>
              <div className="pt-2 border-t border-[#E4E7EC] dark:border-[#29384A] flex justify-between text-sm font-display font-bold">
                <span>Total calculé</span>
                <span className="tabular-nums">{formatMoney(totalAmount, 'XOF')}</span>
              </div>
            </div>
          )}

          {step === 3 && (
            <div>
              <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1">
                Conditions de paiement et livraison
              </label>
              <textarea
                rows={3}
                value={conditions}
                onChange={(e) => {
                  setConditions(e.target.value);
                  clearFieldError('paymentConditions');
                }}
                aria-invalid={Boolean(fieldErrors.paymentConditions) || undefined}
                className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm"
              />
              {fieldErrors.paymentConditions && (
                <p className={fieldErrClass}>{fieldErrors.paymentConditions}</p>
              )}
            </div>
          )}

          {step === 4 && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#667085]">Client</span>
                <span className="font-semibold">{clientName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Nombre de lignes</span>
                <span>{lines.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Montant total</span>
                <span className="font-display font-bold text-sm">{formatMoney(totalAmount, 'XOF')}</span>
              </div>
              <p className="text-[11px] text-[#667085] pt-2 border-t border-[#E4E7EC] dark:border-[#29384A]">
                Rappel Nka Wari : l’émission d’un devis ne constitue ni une signature électronique certifiée ni un encaissement.
              </p>
            </div>
          )}

          <div className="flex justify-between pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setError(null);
                setFieldErrors({});
                if (step === 1) handleSafeClose();
                else setStep((step - 1) as 1 | 2 | 3);
              }}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
            >
              {step === 1 ? 'Annuler' : 'Précédent'}
            </button>
            {step < 4 ? (
              <button
                type="button"
                disabled={submitting}
                onClick={handleNextStep}
                className="px-5 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
              >
                Suivant
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={handleEmit}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
              >
                {submitting && (
                  <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                )}
                {submitting ? 'Émission...' : 'Émettre le devis'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   5. + Nouvel encaissement Modal (PDF Page 31)
   ========================================================= */
export const BusinessPaymentModal: React.FC<{
  open: boolean;
  onClose: () => void;
  invoices: InvoiceItem[];
  accounts: FinancialAccount[];
  onSave: (payload: {
    invoiceRef: string;
    amount: number;
    fees: number;
    method: string;
    destinationAccount: string;
    status: 'Confirmé' | 'En attente';
  }) => Promise<void> | void;
}> = ({ open, onClose, invoices, accounts, onSave }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible d’enregistrer cet encaissement. Veuillez réessayer.',
  });

  const unpaidInvoices = invoices.filter((i) => i.status !== 'PAYÉE' && i.status !== 'ANNULÉE');
  const [invoiceRef, setInvoiceRef] = useState(unpaidInvoices[0]?.reference ?? '');
  const [amount, setAmount] = useState('');
  const [fees, setFees] = useState('0');
  const [method, setMethod] = useState('Mobile Money (saisie manuelle)');
  const [destinationAccount, setDestinationAccount] = useState(accounts[0]?.name ?? '');
  const [status, setStatus] = useState<'Confirmé' | 'En attente'>('Confirmé');
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const prevOpenRef = useRef(false);
  const invoicesRef = useRef(invoices);
  invoicesRef.current = invoices;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    clearError();
    setFieldErrors({});
    const currentInvoices = invoicesRef.current;
    const firstInv =
      currentInvoices.find((i) => i.status !== 'PAYÉE' && i.status !== 'ANNULÉE') ??
      currentInvoices[0];
    setInvoiceRef(firstInv?.reference ?? '');
    setAmount(firstInv ? String(Math.max(0, firstInv.amount - firstInv.paidAmount)) : '');
    setFees('0');
    setMethod('Mobile Money (saisie manuelle)');
    setDestinationAccount(accountsRef.current[0]?.name ?? '');
    setStatus('Confirmé');
  }, [open, clearError]);

  useEffect(() => {
    if (!open) return;

    if (accounts.length > 0 && (!destinationAccount || !accounts.some((a) => a.name === destinationAccount))) {
      setDestinationAccount(accounts[0].name);
    }

    if (invoices.length > 0 && (!invoiceRef || !invoices.some((i) => i.reference === invoiceRef))) {
      const firstInv =
        invoices.find((i) => i.status !== 'PAYÉE' && i.status !== 'ANNULÉE') ??
        invoices[0];
      if (firstInv) {
        setInvoiceRef(firstInv.reference ?? '');
        if (!amount) {
          setAmount(String(Math.max(0, firstInv.amount - firstInv.paidAmount)));
        }
      }
    }
  }, [open, invoices, accounts, invoiceRef, destinationAccount, amount]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    clearError();
    setFieldErrors({});

    const validation = validateWithZod(businessPaymentFormSchema, {
      invoiceRef,
      amount,
      fees,
      method,
      destinationAccount,
      status,
    });
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message);
      return;
    }

    const result = await run(async () => {
      await onSave({
        invoiceRef: validation.data.invoiceRef,
        amount: validation.data.amount,
        fees: validation.data.fees,
        method: validation.data.method,
        destinationAccount: validation.data.destinationAccount,
        status: validation.data.status,
      });
    });

    if (result.ok) {
      onClose();
    }
  };

  const inputClass =
    'w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <h2
            id={titleId}
            className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            Enregistrer un encaissement
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#667085] mb-1">Facture concernée</label>
            <select
              value={invoiceRef}
              onChange={(e) => setInvoiceRef(e.target.value)}
              disabled={invoices.length === 0}
              className={inputClass}
            >
              {invoices.length === 0 ? (
                <option value="">Aucune facture émise</option>
              ) : (
                invoices.map((i) => (
                  <option key={i.id} value={i.reference ?? ''}>
                    {i.reference ?? 'Référence en attente'} — {i.clientName} (Reste : {formatMoney(Math.max(0, i.amount - i.paidAmount), i.currency)})
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Montant (FCFA)</label>
              <input required type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} />
              {fieldErrors.amount && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.amount}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Frais séparés (FCFA)</label>
              <input type="number" min="0" step="0.01" value={fees} onChange={(e) => setFees(e.target.value)} className={inputClass} />
              {fieldErrors.fees && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.fees}</p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Moyen de paiement</label>
              <select value={method} onChange={(e) => setMethod(e.target.value)} className={inputClass}>
                <option>Mobile Money (saisie manuelle)</option>
                <option>Virement bancaire</option>
                <option>Espèces</option>
                <option>Carte</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Confirmation</label>
              <select value={status} onChange={(e) => setStatus(e.target.value as 'Confirmé' | 'En attente')} className={inputClass}>
                <option value="Confirmé">Confirmé (encaissé)</option>
                <option value="En attente">En attente</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#667085] mb-1">Compte destinataire</label>
            <select
              value={destinationAccount}
              onChange={(e) => setDestinationAccount(e.target.value)}
              disabled={accounts.length === 0}
              className={inputClass}
            >
              {accounts.length === 0 ? (
                <option value="">Aucun compte professionnel disponible</option>
              ) : (
                accounts.map((a) => (
                  <option key={a.id} value={a.name}>
                    {a.name}
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
            >
              {submitting && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {submitting ? 'Enregistrement...' : 'Enregistrer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   6. + Nouvelle dépense pro Modal (PDF Page 35)
   ========================================================= */
export const BusinessExpenseModal: React.FC<{
  open: boolean;
  onClose: () => void;
  accounts?: FinancialAccount[];
  currency?: CurrencyCode;
  availableCurrencies?: CurrencyCode[];
  activityId?: string;
  projectBudgets?: ProjectBudget[];
  onSave: (payload: {
    label: string;
    vendor: string;
    category: string;
    amount: number;
    currency: CurrencyCode;
    stage: 'Payée' | 'Dette fournisseur' | 'Engagée';
    channel: TransactionChannel;
    accountId?: string | null;
    idempotencyKey: string;
    projectBudgetId?: string | null;
    projectBudgetLineId?: string | null;
  }) => Promise<void> | void;
}> = ({ open, onClose, accounts = [], currency = 'XOF', availableCurrencies = [currency], activityId, projectBudgets = [], onSave }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible d’enregistrer cette dépense professionnelle.',
  });

  const [label, setLabel] = useState('');
  const [vendor, setVendor] = useState('');
  const [category, setCategory] = useState('Achats de marchandises');
  const [amount, setAmount] = useState('');
  const [stage, setStage] = useState<'Payée' | 'Dette fournisseur' | 'Engagée'>('Payée');
  const [channel, setChannel] = useState<TransactionChannel>('BANK_TRANSFER');
  const [accountId, setAccountId] = useState('');
  const [expenseCurrency, setExpenseCurrency] = useState<CurrencyCode>(currency);
  const [projectBudgetId, setProjectBudgetId] = useState('');
  const [projectBudgetLineId, setProjectBudgetLineId] = useState('');
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  const prevOpenRef = useRef(false);
  const idempotencyAttemptRef = useRef<{ fingerprint: string; key: string }>({ fingerprint: '', key: '' });

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen === open) return;

    clearError();
    setFieldErrors({});
    setLabel('');
    setVendor('');
    setCategory('Achats de marchandises');
    setAmount('');
    setStage('Payée');
    setChannel('BANK_TRANSFER');
    setAccountId('');
    setExpenseCurrency(currency);
    setProjectBudgetId('');
    setProjectBudgetLineId('');
    idempotencyAttemptRef.current = { fingerprint: '', key: '' };
  }, [open, clearError, currency]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    clearError();
    setFieldErrors({});

    const validation = validateWithZod(businessExpenseFormSchema, {
      label,
      vendor,
      category,
      amount,
      stage,
      channel,
    });
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.message);
      return;
    }

    if (expenseCurrency === 'XOF' && !Number.isInteger(validation.data.amount)) {
      setError('Les montants en FCFA doivent être des nombres entiers.');
      return;
    }
    if (expenseCurrency !== 'XOF' && Math.abs(validation.data.amount * 100 - Math.round(validation.data.amount * 100)) > 0.000001) {
      setError('Les montants en EUR ou USD doivent être limités à deux décimales.');
      return;
    }
    if (stage !== 'Dette fournisseur' && !accounts.some((account) =>
      account.id === accountId && account.status !== 'ARCHIVÉ' && account.currency === expenseCurrency
    )) {
      setError('Sélectionnez un compte actif dans la devise de cette dépense.');
      return;
    }

    const payloadFingerprint = JSON.stringify({ ...validation.data, currency: expenseCurrency, accountId: stage === 'Dette fournisseur' ? null : accountId, projectBudgetId: projectBudgetId || null, projectBudgetLineId: projectBudgetLineId || null });
    if (idempotencyAttemptRef.current.fingerprint !== payloadFingerprint || !idempotencyAttemptRef.current.key) {
      idempotencyAttemptRef.current = { fingerprint: payloadFingerprint, key: crypto.randomUUID() };
    }
    const result = await run(async () => {
      await onSave({
        label: validation.data.label,
        vendor: validation.data.vendor || 'Fournisseur divers',
        category: validation.data.category,
        amount: validation.data.amount,
        currency: expenseCurrency,
        stage: validation.data.stage,
        channel: validation.data.channel,
        accountId: validation.data.stage === 'Dette fournisseur' ? null : accountId || null,
        idempotencyKey: idempotencyAttemptRef.current.key,
        projectBudgetId: projectBudgetId || null,
        projectBudgetLineId: projectBudgetId ? projectBudgetLineId || null : null,
      });
    });

    if (result.ok) {
      onClose();
    }
  };

  const inputClass =
    'w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <h2
            id={titleId}
            className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            Nouvelle dépense professionnelle
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]">
              {error}
            </div>
          )}

          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A]">
            {(['Payée', 'Dette fournisseur', 'Engagée'] as const).map((st) => (
              <button
                key={st}
                type="button"
                disabled={submitting}
                onClick={() => setStage(st)}
                className={`py-1.5 rounded-md text-[11px] font-semibold disabled:opacity-50 ${
                  stage === st ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]' : 'text-[#667085]'
                }`}
              >
                {st === 'Dette fournisseur' ? 'À payer' : st}
              </button>
            ))}
          </div>
          <div>
            <label className="block text-xs font-medium text-[#667085] mb-1">Libellé de la dépense</label>
            <input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ex. Fournitures de bureau" className={inputClass} />
            {fieldErrors.label && (
              <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.label}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Fournisseur</label>
              <input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="Ex. Papeterie Centrale" className={inputClass} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Catégorie</label>
              <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputClass}>
                <option>Achats de marchandises</option>
                <option>Carburant & logistique</option>
                <option>Loyers & charges</option>
                <option>Télécoms & Internet</option>
                <option>Conditionnement</option>
              </select>
            </div>
          </div>
          {availableCurrencies.length > 1 && (
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Devise de la dépense</label>
              <select value={expenseCurrency} disabled={submitting}
                onChange={(event) => {
                  setExpenseCurrency(event.target.value as CurrencyCode);
                  setAccountId('');
                  setProjectBudgetId('');
                  setProjectBudgetLineId('');
                }}
                className={inputClass}>
                {availableCurrencies.map((value) => <option key={value} value={value}>{value === 'XOF' ? 'FCFA (XOF)' : value}</option>)}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Montant ({expenseCurrency === "XOF" ? "FCFA" : expenseCurrency})</label>
              <input required type="number" min="1" step={expenseCurrency === "XOF" ? "1" : "0.01"} value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} />
              {fieldErrors.amount && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">{fieldErrors.amount}</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">Canal</label>
              <select value={channel} onChange={(e) => setChannel(e.target.value as TransactionChannel)} className={inputClass}>
                <option value="BANK_TRANSFER">Virement bancaire</option>
                <option value="MOBILE_MONEY_MANUAL">Mobile Money (manuel)</option>
                <option value="CASH">Espèces</option>
              </select>
            </div>
          </div>
          {stage !== 'Dette fournisseur' && (
            <div>
              <label className="block text-xs font-medium text-[#667085] mb-1">
                {stage === 'Engagée' ? 'Compte à réserver' : 'Compte ayant effectué le paiement'}
              </label>
              <select
                required
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className={inputClass}
                disabled={submitting}
              >
                <option value="">Sélectionner un compte financier</option>
                {accounts
                  .filter((account) => account.status !== 'ARCHIVÉ' && account.currency === expenseCurrency)
                  .map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} · {account.currency}
                    </option>
                  ))}
              </select>
              {accounts.filter((account) => account.status !== 'ARCHIVÉ' && account.currency === currency).length === 0 && (
                <p className="mt-1 text-[11px] text-[#B9314F]">Aucun compte actif disponible dans cette activité.</p>
              )}
            </div>
          )}
          {activityId && projectBudgets.some((budget) => budget.activityId === activityId && budget.currency === expenseCurrency && budget.status !== 'archived') && (
            <div className="space-y-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3">
              <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Rattacher à un projet (facultatif)</p>
              <select value={projectBudgetId} disabled={submitting}
                onChange={(event) => { setProjectBudgetId(event.target.value); setProjectBudgetLineId(''); }}
                className={inputClass}>
                <option value="">Aucun projet</option>
                {projectBudgets.filter((budget) => budget.activityId === activityId && budget.currency === expenseCurrency && budget.status !== 'archived')
                  .map((budget) => <option key={budget.id} value={budget.id}>{budget.title}</option>)}
              </select>
              {projectBudgetId && (
                <select value={projectBudgetLineId} disabled={submitting} onChange={(event) => setProjectBudgetLineId(event.target.value)} className={inputClass}>
                  <option value="">Choisir une ligne budgétaire</option>
                  {(projectBudgets.find((budget) => budget.id === projectBudgetId)?.lines ?? [])
                    .map((line) => <option key={line.id} value={line.id}>{line.label}</option>)}
                </select>
              )}
              <p className="text-[10px] text-[#667085]">Le rattachement ne crée aucune écriture supplémentaire. Le réalisé est calculé depuis le montant total de la dépense.</p>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting || (!!projectBudgetId && !projectBudgetLineId)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
            >
              {submitting && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {submitting ? 'Enregistrement...' : 'Enregistrer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   7. Savings Mode Switch Warning Modal (PDF Page 22)
   ========================================================= */
export const SavingsModeSwitchDialog: React.FC<{
  goal: SavingsGoal | null;
  accounts: FinancialAccount[];
  onClose: () => void;
  onConfirmSwitch: (
    goalId: string,
    nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT',
    accountId?: string
  ) => Promise<void> | void;
}> = ({ goal, accounts, onClose, onConfirmSwitch }) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Impossible de modifier le mode de cet objectif d’épargne.',
  });

  const [selectedAccountId, setSelectedAccountId] = useState(accounts[0]?.id ?? '');

  const prevGoalIdRef = useRef<string | null>(null);
  const goalRef = useRef(goal);
  goalRef.current = goal;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  useEffect(() => {
    const currentGoalId = goal?.id ?? null;
    if (currentGoalId === prevGoalIdRef.current) return;
    prevGoalIdRef.current = currentGoalId;

    clearError();
    if (!currentGoalId) {
      setSelectedAccountId('');
      return;
    }

    const currentAccounts = accountsRef.current;
    const currentGoal = goalRef.current;
    const preferredAccountId =
      currentGoal?.linkedAccountId &&
      currentAccounts.some((a) => a.id === currentGoal.linkedAccountId)
        ? currentGoal.linkedAccountId
        : currentAccounts[0]?.id ?? '';
    setSelectedAccountId(preferredAccountId);
  }, [goal?.id, clearError]);

  useEffect(() => {
    if (!goal || accounts.length === 0) return;
    if (!selectedAccountId || !accounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId(accounts[0].id);
    }
  }, [goal, accounts, selectedAccountId]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(goal),
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
    preferSafeInitialFocus: true,
  });

  if (!goal) return null;
  const nextMode = goal.mode === 'VIRTUAL_ENVELOPE' ? 'LINKED_ACCOUNT' : 'VIRTUAL_ENVELOPE';

  const handleConfirm = async () => {
    if (submitting) return;
    const result = await run(async () => {
      if (nextMode === 'LINKED_ACCOUNT' && !selectedAccountId) {
        throw new Error('Veuillez sélectionner un compte existant à associer.');
      }
      await onConfirmSwitch(
        goal.id,
        nextMode,
        nextMode === 'LINKED_ACCOUNT' ? selectedAccountId : undefined
      );
    });
    if (result.ok) {
      onClose();
    }
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/60 p-4 focus:outline-none"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 shadow-xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-[#B7791F]/15 text-[#B7791F] dark:text-[#E8B75D]">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h2
              id={titleId}
              className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              Avant de continuer...
            </h2>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1 leading-relaxed">
              Vous allez modifier le mode de gestion de « {goal.title} » vers{' '}
              <strong>
                {nextMode === 'LINKED_ACCOUNT' ? 'Compte réel associé' : 'Enveloppe virtuelle'}
              </strong>
              . Vos contributions historiques sont conservées, mais la lecture du solde s’alignera sur le nouveau mode.
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
          >
            {error}
          </div>
        )}

        {nextMode === 'LINKED_ACCOUNT' && (
          <div>
            <label className="block text-xs font-medium text-[#667085] mb-1">Compte à associer</label>
            {accounts.length === 0 ? (
              <p className="rounded-lg border border-[#B7791F]/30 bg-[#B7791F]/10 px-3 py-2 text-xs text-[#B7791F] dark:text-[#E8B75D]">
                Aucun compte disponible. Veuillez d’abord ajouter un compte financier.
              </p>
            ) : (
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            data-dialog-safe-initial="true"
            disabled={submitting}
            onClick={handleSafeClose}
            className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleConfirm}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
          >
            {submitting && (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
            )}
            {submitting ? 'Mise à jour...' : 'Confirmer le changement'}
          </button>
        </div>
      </div>
    </div>
  );
};

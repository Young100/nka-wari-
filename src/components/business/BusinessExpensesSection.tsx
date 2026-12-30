import React, { useState } from 'react';
import { Archive, Loader2, Pause, Play, Plus, Repeat } from 'lucide-react';
import type {
  Activity,
  ExpenseItem,
  FinancialAccount,
  ProjectBudget,
  RecurringExpenseTemplate,
} from '../../shared/types.ts';
import type { BusinessSupplier } from '../../repositories/business-suppliers.repository.ts';
import type { UpsertBusinessSupplierInput } from '../../repositories/business-suppliers.repository.ts';
import type { UpsertProjectBudgetInput } from '../../repositories/business-project-budgets.repository.ts';
import type { UpsertRecurringExpenseInput } from '../../repositories/business-recurring-expenses.repository.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import {
  formatChannelLabel,
  formatMoney,
  formatShortDate,
  maskAmount,
} from '../../utils/format.ts';
import {
  EmptyState,
  MetricCard,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export type BusinessExpenseSubTab = 'expenses' | 'suppliers' | 'recurring' | 'projects';

export interface BusinessExpensesSectionProps {
  scopedExpenses: ExpenseItem[];
  scopedAccounts: FinancialAccount[];
  scopedSuppliers: BusinessSupplier[];
  businessSpaceId: string;
  onUpsertSupplier: (input: UpsertBusinessSupplierInput) => Promise<BusinessSupplier> | BusinessSupplier;
  onArchiveSupplier: (supplierId: string) => Promise<void> | void;
  scopedRecurring: RecurringExpenseTemplate[];
  onUpsertRecurringExpense: (input: UpsertRecurringExpenseInput) => Promise<RecurringExpenseTemplate>;
  onRecordRecurringExpense: (templateId: string) => Promise<unknown> | void;
  scopedProjectBudgets: ProjectBudget[];
  activities: Activity[];
  selectedActivityId: string | 'ALL';
  defaultCurrency: 'XOF' | 'EUR' | 'USD';
  onUpsertProjectBudget: (input: UpsertProjectBudgetInput) => Promise<ProjectBudget>;
  onAssignExpenseToProjectBudget: (expenseId: string, budgetId: string | null, lineId: string | null) => Promise<void>;
  supplierDebtsXof: number;
  hideBalances: boolean;
  expenseSubTab: BusinessExpenseSubTab;
  onExpenseSubTabChange: (tab: BusinessExpenseSubTab) => void;
  isActionLoading: boolean;
  busyActionId: string | null;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenExpenseModal: () => void;
  onPayExpense: (expenseId: string, accountId: string, amount: number) => void;
  onCancelExpense: (expenseId: string) => void;
}

export const BusinessExpensesSection: React.FC<BusinessExpensesSectionProps> = ({
  scopedExpenses,
  scopedAccounts,
  scopedSuppliers,
  businessSpaceId,
  onUpsertSupplier,
  onArchiveSupplier,
  scopedRecurring,
  businessSpaceId,
  onUpsertRecurringExpense,
  onRecordRecurringExpense,
  scopedProjectBudgets,
  activities,
  selectedActivityId,
  defaultCurrency,
  onUpsertProjectBudget,
  onAssignExpenseToProjectBudget,
  supplierDebtsXof,
  hideBalances,
  expenseSubTab,
  onExpenseSubTabChange,
  isActionLoading,
  busyActionId,
  moduleStates,
  onRetryModule,
  onOpenExpenseModal,
  onPayExpense,
  onCancelExpense,
}) => {
  const activeAccounts = scopedAccounts.filter((account) => account.status !== 'ARCHIVÉ');
  const [paymentAccountIds, setPaymentAccountIds] = useState<Record<string, string>>({});
  const [paymentAmounts, setPaymentAmounts] = useState<Record<string, string>>({});
  const [supplierEditingId, setSupplierEditingId] = useState<string | null>(null);
  const [supplierDraft, setSupplierDraft] = useState({ name: '', category: '', phone: '', email: '', city: '', notes: '' });
  const [supplierFormOpen, setSupplierFormOpen] = useState(false);
  const [supplierSaving, setSupplierSaving] = useState(false);
  const [supplierError, setSupplierError] = useState<string | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectSaving, setProjectSaving] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [projectDraft, setProjectDraft] = useState<{ activityId: string; title: string; clientName: string; currency: 'XOF' | 'EUR' | 'USD'; status: 'active' | 'archived'; lines: Array<{ id?: string; label: string; allocatedAmount: string }> }>({ activityId: selectedActivityId === 'ALL' ? activities[0]?.id ?? '' : selectedActivityId, title: '', clientName: '', currency: defaultCurrency, status: 'active' as 'active' | 'archived', lines: [{ label: '', allocatedAmount: '' }] });
  const [expenseBudgetSelections, setExpenseBudgetSelections] = useState<Record<string, { budgetId: string; lineId: string }>>({});
  const [budgetActionId, setBudgetActionId] = useState<string | null>(null);
  const [recurringFormOpen, setRecurringFormOpen] = useState(false);
  const [recurringEditingId, setRecurringEditingId] = useState<string | null>(null);
  const [recurringSaving, setRecurringSaving] = useState(false);
  const [recurringError, setRecurringError] = useState<string | null>(null);
  const [recurringConfirmId, setRecurringConfirmId] = useState<string | null>(null);
  const [recurringDraft, setRecurringDraft] = useState({
    activityId: '', label: '', vendor: '', category: '', amount: '', currency: defaultCurrency,
    cadence: 'Mensuel' as RecurringExpenseTemplate['cadence'],
    status: 'active' as RecurringExpenseTemplate['status'],
    nextDueDate: new Date().toISOString().slice(0, 10),
  });

  const openRecurringForm = (template?: RecurringExpenseTemplate) => {
    setRecurringError(null);
    setRecurringEditingId(template?.id ?? null);
    setRecurringDraft({
      activityId: template?.activityId ?? (selectedActivityId === 'ALL' ? activities.find((activity) => activity.isActive)?.id ?? '' : selectedActivityId),
      label: template?.label ?? '', vendor: template?.vendor ?? '', category: template?.category ?? '',
      amount: template ? String(template.amount) : '',
      currency: template?.currency ?? defaultCurrency,
      cadence: template?.cadence ?? 'Mensuel',
      status: template?.status ?? 'active',
      nextDueDate: template?.nextDueDate ?? new Date().toISOString().slice(0, 10),
    });
    setRecurringFormOpen(true);
  };

  const saveRecurringExpense = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (recurringSaving) return;
    setRecurringSaving(true);
    setRecurringError(null);
    try {
      await onUpsertRecurringExpense({
        workspaceId: businessSpaceId, activityId: recurringDraft.activityId,
        templateId: recurringEditingId, label: recurringDraft.label,
        vendor: recurringDraft.vendor, category: recurringDraft.category,
        amount: Number(recurringDraft.amount), currency: recurringDraft.currency,
        cadence: recurringDraft.cadence, nextDueDate: recurringDraft.nextDueDate,
        status: recurringDraft.status ?? 'active', idempotencyKey: crypto.randomUUID(),
      });
      setRecurringFormOpen(false);
      setRecurringEditingId(null);
    } catch (error: unknown) {
      setRecurringError(error instanceof Error ? error.message : 'Impossible d’enregistrer cette charge récurrente.');
    } finally { setRecurringSaving(false); }
  };

  const changeRecurringStatus = async (template: RecurringExpenseTemplate, status: 'active' | 'paused' | 'archived') => {
    if (recurringSaving) return;
    if (status === 'archived' && !window.confirm(`Archiver le modèle « ${template.label} » ? Il ne générera plus d’échéances.`)) return;
    setRecurringSaving(true);
    setRecurringError(null);
    try {
      await onUpsertRecurringExpense({
        workspaceId: template.businessSpaceId, activityId: template.activityId,
        templateId: template.id, label: template.label, vendor: template.vendor,
        category: template.category, amount: template.amount, currency: template.currency,
        cadence: template.cadence, nextDueDate: template.nextDueDate, status,
        idempotencyKey: crypto.randomUUID(),
      });
    } catch (error: unknown) {
      setRecurringError(error instanceof Error ? error.message : 'Impossible de modifier ce modèle.');
    } finally { setRecurringSaving(false); }
  };

  const recordRecurringDue = async (template: RecurringExpenseTemplate) => {
    if (recurringSaving) return;
    setRecurringSaving(true);
    setRecurringError(null);
    try {
      await onRecordRecurringExpense(template.id);
      setRecurringConfirmId(null);
    } catch (error: unknown) {
      setRecurringError(error instanceof Error ? error.message : 'Impossible d’enregistrer cette échéance.');
    } finally { setRecurringSaving(false); }
  };


  const openProjectForm = (budget?: ProjectBudget) => {
    setProjectError(null);
    setEditingProjectId(budget?.id ?? null);
    setProjectDraft({
      activityId: budget?.activityId ?? (selectedActivityId === 'ALL' ? activities[0]?.id ?? '' : selectedActivityId),
      title: budget?.title ?? '', clientName: budget?.clientName ?? '',
      currency: budget?.currency ?? defaultCurrency,
      status: budget?.status ?? 'active',
      lines: budget?.lines.map((line) => ({ id: line.id, label: line.label, allocatedAmount: String(line.allocated) })) ?? [{ label: '', allocatedAmount: '' }],
    });
    setProjectFormOpen(true);
  };

  const saveProjectBudget = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (projectSaving) return;
    const lines = projectDraft.lines.map((line) => ({ ...line, label: line.label.trim(), allocatedAmount: Number(line.allocatedAmount) }));
    if (!projectDraft.activityId || !projectDraft.title.trim() || lines.length === 0
      || lines.some((line) => !line.label || !Number.isFinite(line.allocatedAmount) || line.allocatedAmount <= 0
        || (projectDraft.currency === 'XOF' && !Number.isInteger(line.allocatedAmount)))) {
      setProjectError('Vérifiez le projet, son activité et les montants de chaque ligne.');
      return;
    }
    setProjectSaving(true);
    setProjectError(null);
    try {
      await onUpsertProjectBudget({
        workspaceId: businessSpaceId, activityId: projectDraft.activityId,
        budgetId: editingProjectId, title: projectDraft.title.trim(),
        clientName: projectDraft.clientName.trim() || null,
        currency: projectDraft.currency, status: projectDraft.status, lines,
      });
      setProjectFormOpen(false);
      setEditingProjectId(null);
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Impossible d’enregistrer ce budget projet.');
    } finally { setProjectSaving(false); }
  };

  const assignExpense = async (expense: ExpenseItem) => {
    const selection = expenseBudgetSelections[expense.id] ?? {
      budgetId: expense.projectBudgetId ?? '', lineId: expense.projectBudgetLineId ?? '',
    };
    const budgetId = selection.budgetId || null;
    const lineId = budgetId ? selection.lineId || null : null;
    if (budgetId && !lineId) return;
    setBudgetActionId(expense.id);
    try { await onAssignExpenseToProjectBudget(expense.id, budgetId, lineId); }
    finally { setBudgetActionId(null); }
  };

  const openSupplierForm = (supplier?: BusinessSupplier) => {
    setSupplierError(null);
    setSupplierEditingId(supplier?.id ?? null);
    setSupplierDraft({
      name: supplier?.name ?? '', category: supplier?.category ?? '', phone: supplier?.phone ?? '',
      email: supplier?.email ?? '', city: supplier?.city ?? '', notes: supplier?.notes ?? '',
    });
    setSupplierFormOpen(true);
  };

  const saveSupplier = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (supplierSaving || !supplierDraft.name.trim()) return;
    setSupplierSaving(true);
    try {
      await onUpsertSupplier({ businessSpaceId, supplierId: supplierEditingId, ...supplierDraft });
      setSupplierFormOpen(false);
      setSupplierEditingId(null);
      setSupplierDraft({ name: '', category: '', phone: '', email: '', city: '', notes: '' });
    } catch (error: unknown) {
      setSupplierError(error instanceof Error ? error.message : 'Impossible d’enregistrer cette fiche fournisseur.');
    } finally {
      setSupplierSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Dépenses & fournisseurs
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Dépenses payées, dettes fournisseurs, règlements partiels et charges récurrentes.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenExpenseModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Nouvelle dépense
        </button>
      </div>

      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des dépenses et fournisseurs..." rows={3} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Dépenses et fournisseurs indisponibles"
          message={moduleStates.businessOps.error ?? 'Impossible de charger les dépenses.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard
              label="Dépenses payées"
              value={maskAmount(
                formatMoney(
                  scopedExpenses.filter((e) => e.stage === 'Payée').reduce((s, e) => s + e.amount, 0),
                  'XOF'
                ),
                hideBalances,
                'XOF'
              )}
              tone="success"
            />
            <MetricCard
              label="À payer (fournisseurs)"
              value={maskAmount(formatMoney(supplierDebtsXof, 'XOF'), hideBalances, 'XOF')}
              tone="danger"
            />
            <MetricCard
              label="Dépenses engagées"
              value={maskAmount(
                formatMoney(
                  scopedExpenses.filter((e) => e.stage === 'Engagée').reduce((s, e) => s + e.amount, 0),
                  'XOF'
                ),
                hideBalances,
                'XOF'
              )}
              tone="warning"
            />
            <MetricCard label="Opérations" value={String(scopedExpenses.length)} />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A] w-fit">
            {(
              [
                { id: 'expenses', label: 'Dépenses' },
                { id: 'suppliers', label: 'Fiches fournisseurs' },
                { id: 'recurring', label: 'Dépenses récurrentes' },
                { id: 'projects', label: 'Budgets projets' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onExpenseSubTabChange(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                  expenseSubTab === tab.id
                    ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {expenseSubTab === 'expenses' &&
            (scopedExpenses.length === 0 ? (
              <EmptyState
                title="Aucune dépense professionnelle"
                description="Enregistrez vos dépenses payées, engagées ou dettes fournisseurs."
                actionLabel="Nouvelle dépense"
                onAction={onOpenExpenseModal}
              />
            ) : (
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E7EC] dark:border-[#29384A] text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                        <th className="py-3 px-5">Date</th>
                        <th className="py-3 px-4">Dépense & fournisseur</th>
                        <th className="py-3 px-4">Catégorie</th>
                        <th className="py-3 px-4">Cycle</th>
                        <th className="py-3 px-5 text-right">Montant</th>
                        <th className="py-3 px-4">Budget projet</th>
                        <th className="py-3 px-4">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                      {scopedExpenses.map((e) => (
                        <tr key={e.id}>
                          <td className="py-3 px-5 text-xs text-[#667085] dark:text-[#AAB6C5] tabular-nums">
                            {formatShortDate(e.date)}
                          </td>
                          <td className="py-3 px-4">
                            <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                              {e.label}
                            </p>
                            <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                              {e.vendor} · {formatChannelLabel(e.channel)}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-xs text-[#667085] dark:text-[#AAB6C5]">
                            {e.category}
                          </td>
                          <td className="py-3 px-4">
                            <StatusBadge
                              tone={
                                e.stage === 'Payée'
                                  ? 'success'
                                  : e.stage === 'Dette fournisseur'
                                  ? 'danger'
                                  : 'warning'
                              }
                              label={e.stage}
                            />
                          </td>
                          <td className="py-3 px-5 text-right font-display text-xs font-bold tabular-nums text-[#B9314F] dark:text-[#F07891]">
                            {maskAmount(formatMoney(e.amount, e.currency), hideBalances, e.currency)}
                            {(e.paidAmount ?? 0) > 0 && e.stage !== 'Payée' && (
                              <p className="mt-1 text-[10px] font-normal text-[#667085]">
                                Réglé : {maskAmount(formatMoney(e.paidAmount ?? 0, e.currency), hideBalances, e.currency)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 min-w-[220px]">
                            {(() => {
                              const options = scopedProjectBudgets.filter((budget) => budget.activityId === e.activityId && budget.currency === e.currency && (budget.status !== 'archived' || budget.id === e.projectBudgetId));
                              const selection = expenseBudgetSelections[e.id] ?? { budgetId: e.projectBudgetId ?? '', lineId: e.projectBudgetLineId ?? '' };
                              const selectedBudget = options.find((budget) => budget.id === selection.budgetId);
                              const alreadySaved = (selection.budgetId || null) === (e.projectBudgetId ?? null) && (selection.lineId || null) === (e.projectBudgetLineId ?? null);
                              return (
                                <div className="space-y-1.5">
                                  <select aria-label={`Budget projet pour ${e.label}`} value={selection.budgetId} disabled={isActionLoading || budgetActionId === e.id}
                                    onChange={(event) => setExpenseBudgetSelections((current) => ({ ...current, [e.id]: { budgetId: event.target.value, lineId: '' } }))}
                                    className="w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2 py-1.5 text-[11px]">
                                    <option value="">Aucun projet</option>
                                    {options.map((budget) => <option key={budget.id} value={budget.id}>{budget.title}</option>)}
                                  </select>
                                  {selection.budgetId && (
                                    <select aria-label={`Ligne budgétaire pour ${e.label}`} value={selection.lineId} disabled={isActionLoading || budgetActionId === e.id || !selectedBudget || selectedBudget.status === 'archived'}
                                      onChange={(event) => setExpenseBudgetSelections((current) => ({ ...current, [e.id]: { ...selection, lineId: event.target.value } }))}
                                      className="w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2 py-1.5 text-[11px]">
                                      <option value="">Choisir une ligne</option>
                                      {(selectedBudget?.lines ?? []).map((line) => <option key={line.id} value={line.id}>{line.label}</option>)}
                                    </select>
                                  )}
                                  <button type="button" disabled={isActionLoading || budgetActionId === e.id || alreadySaved || (!!selection.budgetId && (!selection.lineId || selectedBudget?.status === 'archived'))}
                                    onClick={() => void assignExpense(e)} className="w-full rounded-md border border-[#208AAE]/40 px-2 py-1.5 text-[11px] font-semibold text-[#176C89] disabled:opacity-40">
                                    {budgetActionId === e.id ? 'Enregistrement...' : alreadySaved ? 'Affectation à jour' : 'Enregistrer le rattachement'}
                                  </button>
                                </div>
                              );
                            })()}
                          </td>
                          <td className="py-3 px-4 min-w-[240px]">
                            {e.stage === 'Payée' ? (
                              <span className="text-[11px] text-[#667085]">Soldée</span>
                            ) : (
                              <div className="space-y-2">
                                <select
                                  aria-label={`Compte de règlement pour ${e.label}`}
                                  value={paymentAccountIds[e.id] ?? activeAccounts.find((account) => account.id === e.reservationAccountId && account.currency === e.currency)?.id ?? activeAccounts.find((account) => account.currency === e.currency)?.id ?? ''}
                                  onChange={(event) => setPaymentAccountIds((prev) => ({ ...prev, [e.id]: event.target.value }))}
                                  className="w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2 py-1.5 text-[11px]"
                                  disabled={isActionLoading}
                                >
                                  <option value="">Choisir un compte</option>
                                  {activeAccounts.filter((account) => account.currency === e.currency).map((account) => (
                                    <option key={account.id} value={account.id}>{account.name}</option>
                                  ))}
                                </select>
                                <input
                                  aria-label={`Montant du règlement pour ${e.label}`}
                                  type="number"
                                  min="1"
                                  max={e.remainingAmount ?? e.amount - (e.paidAmount ?? 0)}
                                  step={e.currency === 'XOF' ? '1' : '0.01'}
                                  value={paymentAmounts[e.id] ?? String(e.remainingAmount ?? e.amount - (e.paidAmount ?? 0))}
                                  onChange={(event) => setPaymentAmounts((prev) => ({ ...prev, [e.id]: event.target.value }))}
                                  className="w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-2 py-1.5 text-[11px]"
                                  disabled={isActionLoading}
                                />
                                <button
                                  type="button"
                                  disabled={isActionLoading || !activeAccounts.some((account) => account.id === (paymentAccountIds[e.id] ?? activeAccounts.find((account) => account.id === e.reservationAccountId && account.currency === e.currency)?.id ?? activeAccounts.find((account) => account.currency === e.currency)?.id) && account.currency === e.currency) || !Number.isFinite(Number(paymentAmounts[e.id] ?? e.remainingAmount ?? e.amount - (e.paidAmount ?? 0))) || Number(paymentAmounts[e.id] ?? e.remainingAmount ?? e.amount - (e.paidAmount ?? 0)) <= 0 || Number(paymentAmounts[e.id] ?? e.remainingAmount ?? e.amount - (e.paidAmount ?? 0)) > (e.remainingAmount ?? e.amount - (e.paidAmount ?? 0))}
                                  onClick={() => {
                                    const selectedAccountId = paymentAccountIds[e.id] ?? activeAccounts.find((account) => account.id === e.reservationAccountId && account.currency === e.currency)?.id ?? activeAccounts.find((account) => account.currency === e.currency)?.id ?? '';
                                    const amountToPay = Number(paymentAmounts[e.id] ?? e.remainingAmount ?? e.amount - (e.paidAmount ?? 0));
                                    onPayExpense(e.id, selectedAccountId, amountToPay);
                                  }}
                                  className="w-full rounded-md bg-[#176C89] px-2 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                                >
                                  {busyActionId === `pay-exp-${e.id}` ? 'Règlement...' : 'Enregistrer le règlement'}
                                </button>
                                {(e.paidAmount ?? 0) === 0 && (
                                  <button
                                    type="button"
                                    disabled={isActionLoading}
                                    onClick={() => onCancelExpense(e.id)}
                                    className="w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] px-2 py-1.5 text-[11px] font-medium text-[#667085] disabled:opacity-50"
                                  >
                                    {busyActionId === `cancel-exp-${e.id}` ? 'Annulation...' : 'Annuler la dépense'}
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}


          {expenseSubTab === 'projects' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div><h2 className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Budgets projets</h2>
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">Le réalisé est calculé depuis les dépenses non annulées rattachées aux lignes. Les devises restent séparées.</p></div>
                <button type="button" onClick={() => openProjectForm()} disabled={projectSaving || activities.length === 0} className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Nouveau budget</button>
              </div>
              {projectError && <p role="alert" className="rounded-lg bg-[#B9314F]/10 px-3 py-2 text-xs text-[#B9314F]">{projectError}</p>}
              {projectFormOpen && (
                <form onSubmit={(event) => void saveProjectBudget(event)} className="rounded-xl border border-[#208AAE]/40 bg-white dark:bg-[#172A3A] p-4 space-y-3">
                  <h3 className="text-sm font-semibold">{editingProjectId ? 'Modifier le budget projet' : 'Créer un budget projet'}</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="text-xs font-medium">Activité *
                      <select required disabled={!!editingProjectId} value={projectDraft.activityId} onChange={(event) => setProjectDraft((current) => ({ ...current, activityId: event.target.value }))} className="mt-1 w-full rounded-md border border-[#E4E7EC] bg-transparent px-3 py-2">
                        {activities.map((activity) => <option key={activity.id} value={activity.id}>{activity.name}</option>)}
                      </select>
                    </label>
                    <label className="text-xs font-medium">Devise *
                      <select disabled={!!editingProjectId} value={projectDraft.currency} onChange={(event) => setProjectDraft((current) => ({ ...current, currency: event.target.value as 'XOF' | 'EUR' | 'USD' }))} className="mt-1 w-full rounded-md border border-[#E4E7EC] bg-transparent px-3 py-2">
                        <option value="XOF">FCFA (XOF)</option><option value="EUR">Euro (EUR)</option><option value="USD">Dollar (USD)</option>
                      </select>
                    </label>
                    <label className="text-xs font-medium sm:col-span-2">Nom du projet *
                      <input required maxLength={180} value={projectDraft.title} onChange={(event) => setProjectDraft((current) => ({ ...current, title: event.target.value }))} className="mt-1 w-full rounded-md border border-[#E4E7EC] bg-transparent px-3 py-2" />
                    </label>
                    <label className="text-xs font-medium sm:col-span-2">Client (facultatif)
                      <input maxLength={180} value={projectDraft.clientName} onChange={(event) => setProjectDraft((current) => ({ ...current, clientName: event.target.value }))} className="mt-1 w-full rounded-md border border-[#E4E7EC] bg-transparent px-3 py-2" />
                    </label>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between"><h4 className="text-xs font-semibold">Lignes budgétaires</h4>
                      <button type="button" onClick={() => setProjectDraft((current) => ({ ...current, lines: [...current.lines, { label: '', allocatedAmount: '' }] }))} className="text-xs font-semibold text-[#176C89]">Ajouter une ligne</button>
                    </div>
                    {projectDraft.lines.map((line, index) => (
                      <div key={line.id ?? index} className="grid grid-cols-1 sm:grid-cols-[1fr_180px_auto] gap-2">
                        <input required maxLength={160} aria-label="Libellé de la ligne" placeholder="Ex. Matières premières" value={line.label} onChange={(event) => setProjectDraft((current) => ({ ...current, lines: current.lines.map((item, i) => i === index ? { ...item, label: event.target.value } : item) }))} className="rounded-md border border-[#E4E7EC] bg-transparent px-3 py-2 text-xs" />
                        <input required type="number" min="0.01" step={projectDraft.currency === 'XOF' ? '1' : '0.01'} aria-label="Montant alloué" placeholder="Montant alloué" value={line.allocatedAmount} onChange={(event) => setProjectDraft((current) => ({ ...current, lines: current.lines.map((item, i) => i === index ? { ...item, allocatedAmount: event.target.value } : item) }))} className="rounded-md border border-[#E4E7EC] bg-transparent px-3 py-2 text-xs" />
                        <button type="button" disabled={projectDraft.lines.length <= 1 || (!!line.id && scopedExpenses.some((expense) => expense.projectBudgetLineId === line.id))} onClick={() => setProjectDraft((current) => ({ ...current, lines: current.lines.filter((_, i) => i !== index) }))} className="rounded-md border border-[#E4E7EC] px-2 text-xs disabled:opacity-30">Retirer</button>
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={projectDraft.status === 'archived'} onChange={(event) => setProjectDraft((current) => ({ ...current, status: event.target.checked ? 'archived' : 'active' }))} /> Archiver ce budget</label>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setProjectFormOpen(false)} disabled={projectSaving} className="rounded-md border border-[#E4E7EC] px-3 py-2 text-xs font-semibold">Annuler</button>
                    <button type="submit" disabled={projectSaving || activities.length === 0} className="rounded-md bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{projectSaving ? 'Enregistrement...' : 'Enregistrer le budget'}</button>
                  </div>
                </form>
              )}
              {scopedProjectBudgets.length === 0 ? (
                <EmptyState title="Aucun budget projet" description="Créez un budget et ses lignes pour suivre les dépenses engagées sur un projet." />
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {scopedProjectBudgets.map((budget) => {
                    const spent = budget.lines.reduce((sum, line) => sum + line.spent, 0);
                    const allocated = budget.lines.reduce((sum, line) => sum + line.allocated, 0);
                    const available = allocated - spent;
                    const activity = activities.find((item) => item.id === budget.activityId);
                    const pct = allocated > 0 ? Math.round(spent / allocated * 100) : 0;
                    return (
                      <article key={budget.id} className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div><h3 className="text-sm font-bold">{budget.title}</h3><p className="text-[11px] text-[#667085]">{activity?.name ?? 'Activité indisponible'} · {budget.clientName || 'Sans client'} · {budget.currency}</p></div>
                          <button type="button" onClick={() => openProjectForm(budget)} className="text-xs font-semibold text-[#176C89]">Modifier</button>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-xs">
                          <div><p className="text-[#667085]">Alloué</p><p className="font-semibold tabular-nums">{maskAmount(formatMoney(allocated, budget.currency), hideBalances, budget.currency)}</p></div>
                          <div><p className="text-[#667085]">Engagé / réalisé</p><p className="font-semibold tabular-nums">{maskAmount(formatMoney(spent, budget.currency), hideBalances, budget.currency)}</p></div>
                          <div><p className="text-[#667085]">Disponible</p><p className={'font-semibold tabular-nums ' + (available < 0 ? 'text-[#B9314F]' : 'text-[#21845B]')}>{maskAmount(formatMoney(available, budget.currency), hideBalances, budget.currency)}</p></div>
                        </div>
                        <div className="h-2 rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden"><div className="h-full bg-[#21845B]" style={{ width: String(Math.max(0, Math.min(100, pct))) + '%' }} /></div>
                        <div className="space-y-2 border-t border-[#E4E7EC] dark:border-[#29384A] pt-3">
                          {budget.lines.map((line) => {
                            const remaining = line.allocated - line.spent;
                            return <div key={line.id} className="flex items-center justify-between gap-3 text-xs"><div><p className="font-medium">{line.label}</p><p className="text-[10px] text-[#667085]">Alloué {maskAmount(formatMoney(line.allocated, budget.currency), hideBalances, budget.currency)} · Réalisé {maskAmount(formatMoney(line.spent, budget.currency), hideBalances, budget.currency)}</p></div><p className={'font-semibold tabular-nums ' + (remaining < 0 ? 'text-[#B9314F]' : 'text-[#21845B]')} >{maskAmount(formatMoney(remaining, budget.currency), hideBalances, budget.currency)}</p></div>;
                          })}
                        </div>
                        {budget.status === 'archived' && <p className="text-[10px] text-[#667085]">Budget archivé — les rattachements historiques sont conservés.</p>}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {expenseSubTab === 'suppliers' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Répertoire fournisseurs</h2>
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                    Fiches indépendantes des dépenses. Les montants dus sont calculés depuis les dépenses et règlements.
                  </p>
                </div>
                <button type="button" onClick={() => openSupplierForm()} disabled={supplierSaving}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                  <Plus className="h-3.5 w-3.5" /> Nouveau fournisseur
                </button>
              </div>

              {supplierError && <p role="alert" className="rounded-lg bg-[#B9314F]/10 px-3 py-2 text-xs text-[#B9314F]">{supplierError}</p>}

              {supplierFormOpen && (
                <form onSubmit={(event) => void saveSupplier(event)}
                  className="rounded-xl border border-[#208AAE]/40 bg-white dark:bg-[#172A3A] p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="text-xs font-medium sm:col-span-2">Nom du fournisseur *
                    <input required maxLength={180} value={supplierDraft.name}
                      onChange={(event) => setSupplierDraft((current) => ({ ...current, name: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Catégorie
                    <input maxLength={100} value={supplierDraft.category}
                      onChange={(event) => setSupplierDraft((current) => ({ ...current, category: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Téléphone
                    <input maxLength={40} value={supplierDraft.phone}
                      onChange={(event) => setSupplierDraft((current) => ({ ...current, phone: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">E-mail
                    <input type="email" maxLength={254} value={supplierDraft.email}
                      onChange={(event) => setSupplierDraft((current) => ({ ...current, email: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Ville
                    <input maxLength={120} value={supplierDraft.city}
                      onChange={(event) => setSupplierDraft((current) => ({ ...current, city: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium sm:col-span-2">Notes
                    <textarea maxLength={2000} rows={3} value={supplierDraft.notes}
                      onChange={(event) => setSupplierDraft((current) => ({ ...current, notes: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setSupplierFormOpen(false)} disabled={supplierSaving}
                      className="rounded-md border border-[#E4E7EC] px-3 py-2 text-xs font-semibold">Annuler</button>
                    <button type="submit" disabled={supplierSaving || !supplierDraft.name.trim()}
                      className="rounded-md bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      {supplierSaving ? 'Enregistrement...' : supplierEditingId ? 'Enregistrer les modifications' : 'Créer la fiche'}
                    </button>
                  </div>
                </form>
              )}

              {scopedSuppliers.length === 0 ? (
                <EmptyState title="Aucune fiche fournisseur" description="Ajoutez un fournisseur, même avant d’enregistrer une première dépense." />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {scopedSuppliers.map((supplier) => (
                    <article key={supplier.id} className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">{supplier.name}</h3>
                          <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">{supplier.category || 'Catégorie non renseignée'}</p>
                          <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                            {[supplier.phone, supplier.email, supplier.city].filter(Boolean).join(' · ') || 'Coordonnées non renseignées'}
                          </p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          <button type="button" onClick={() => openSupplierForm(supplier)} className="text-xs font-semibold text-[#176C89] hover:underline">Modifier</button>
                          <button type="button" onClick={() => {
                            if (window.confirm(`Archiver le fournisseur « ${supplier.name} » ?`)) void onArchiveSupplier(supplier.id);
                          }} className="text-xs font-semibold text-[#B9314F] hover:underline">Archiver</button>
                        </div>
                      </div>
                      {supplier.notes && <p className="text-xs text-[#667085] dark:text-[#AAB6C5] whitespace-pre-wrap">{supplier.notes}</p>}
                      <div className="space-y-2 border-t border-[#E4E7EC] dark:border-[#29384A] pt-3">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-[#667085]">Situation par devise</p>
                        {supplier.balances.length === 0 ? (
                          <p className="text-xs text-[#667085]">Aucune dépense rattachée à ce fournisseur.</p>
                        ) : supplier.balances.map((balance) => {
                          const pct = balance.totalAmount > 0 ? Math.min(100, Math.round(balance.paidAmount / balance.totalAmount * 100)) : 0;
                          return (
                            <div key={balance.currency} className="space-y-1.5">
                              <div className="flex justify-between gap-2 text-xs tabular-nums">
                                <span>Réglé : {maskAmount(formatMoney(balance.paidAmount, balance.currency), hideBalances, balance.currency)}</span>
                                <span className="font-semibold text-[#B9314F]">Reste : {maskAmount(formatMoney(balance.remainingAmount, balance.currency), hideBalances, balance.currency)}</span>
                              </div>
                              <div className="h-1.5 rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden">
                                <div className="h-full bg-[#21845B]" style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {expenseSubTab === 'recurring' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Planification des charges</h2>
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                    Les échéances sont enregistrées comme dettes uniquement après confirmation. Aucun compte n’est débité automatiquement.
                  </p>
                </div>
                <button type="button" onClick={() => openRecurringForm()} disabled={recurringSaving || !activities.some((activity) => activity.isActive)}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                  <Plus className="h-3.5 w-3.5" /> Nouveau modèle
                </button>
              </div>

              {recurringError && <p role="alert" className="rounded-lg bg-[#B9314F]/10 px-3 py-2 text-xs text-[#B9314F]">{recurringError}</p>}

              {recurringFormOpen && (
                <form onSubmit={(event) => void saveRecurringExpense(event)}
                  className="rounded-xl border border-[#208AAE]/40 bg-white dark:bg-[#172A3A] p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="text-xs font-medium sm:col-span-2">Activité *
                    <select required value={recurringDraft.activityId}
                      onChange={(event) => setRecurringDraft((current) => ({ ...current, activityId: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm">
                      <option value="">Sélectionner une activité</option>
                      {activities.filter((activity) => activity.isActive).map((activity) =>
                        <option key={activity.id} value={activity.id}>{activity.name}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-medium sm:col-span-2">Libellé de la charge *
                    <input required maxLength={180} value={recurringDraft.label}
                      onChange={(event) => setRecurringDraft((current) => ({ ...current, label: event.target.value }))}
                      placeholder="Ex. Loyer du bureau" className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Fournisseur *
                    <input required maxLength={180} value={recurringDraft.vendor}
                      onChange={(event) => setRecurringDraft((current) => ({ ...current, vendor: event.target.value }))}
                      placeholder="Nom du fournisseur" className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Catégorie *
                    <input required maxLength={100} value={recurringDraft.category}
                      onChange={(event) => setRecurringDraft((current) => ({ ...current, category: event.target.value }))}
                      placeholder="Loyers & charges" className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Montant *
                    <input required type="number" min="0.01" step={recurringDraft.currency === 'XOF' ? '1' : '0.01'} value={recurringDraft.amount}
                      onChange={(event) => setRecurringDraft((current) => ({ ...current, amount: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <label className="text-xs font-medium">Devise *
                    <select value={recurringDraft.currency} onChange={(event) => setRecurringDraft((current) => ({ ...current, currency: event.target.value as 'XOF' | 'EUR' | 'USD' }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm">
                      <option value="XOF">FCFA (XOF)</option><option value="EUR">EUR</option><option value="USD">USD</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium">Fréquence *
                    <select value={recurringDraft.cadence} onChange={(event) => setRecurringDraft((current) => ({ ...current, cadence: event.target.value as RecurringExpenseTemplate['cadence'] }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm">
                      <option value="Mensuel">Mensuelle</option><option value="Trimestriel">Trimestrielle</option><option value="Annuel">Annuelle</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium">Prochaine échéance *
                    <input required type="date" value={recurringDraft.nextDueDate}
                      onChange={(event) => setRecurringDraft((current) => ({ ...current, nextDueDate: event.target.value }))}
                      className="mt-1 w-full rounded-md border border-[#E4E7EC] dark:border-[#29384A] bg-transparent px-3 py-2 text-sm" />
                  </label>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" onClick={() => setRecurringFormOpen(false)} disabled={recurringSaving}
                      className="rounded-md border border-[#E4E7EC] px-3 py-2 text-xs font-semibold">Annuler</button>
                    <button type="submit" disabled={recurringSaving}
                      className="rounded-md bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      {recurringSaving ? 'Enregistrement…' : recurringEditingId ? 'Enregistrer les modifications' : 'Créer le modèle'}
                    </button>
                  </div>
                </form>
              )}

              {scopedRecurring.length === 0 ? (
                <EmptyState title="Aucune charge récurrente" description="Créez un modèle pour planifier un loyer, un abonnement ou une autre charge régulière." />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {scopedRecurring.map((rec) => {
                    const dueNow = rec.nextDueDate <= new Date().toISOString().slice(0, 10);
                    return (
                      <article key={rec.id} className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-[11px] text-[#667085]">
                              <Repeat className="h-3.5 w-3.5 text-[#208AAE]" />
                              <span>{rec.cadence} · Prochaine : {formatShortDate(rec.nextDueDate)}</span>
                            </div>
                            <h3 className="font-display text-sm font-bold mt-1">{rec.label}</h3>
                            <p className="text-[11px] text-[#667085]">{rec.vendor} · {rec.category}</p>
                            <p className="text-[10px] text-[#667085] mt-1">{activities.find((activity) => activity.id === rec.activityId)?.name ?? 'Activité'} · {rec.status === 'active' ? 'Active' : 'Suspendue'}</p>
                          </div>
                          <p className="font-display text-sm font-bold tabular-nums shrink-0">
                            {maskAmount(formatMoney(rec.amount, rec.currency), hideBalances, rec.currency)}
                          </p>
                        </div>
                        {rec.lastRecordedAt && <p className="text-[10px] text-[#667085]">Dernière échéance enregistrée : {formatShortDate(rec.lastRecordedAt.slice(0, 10))}</p>}
                        {rec.status === 'active' && dueNow ? (
                          recurringConfirmId === rec.id ? (
                            <div className="rounded-lg border border-[#208AAE]/30 bg-[#208AAE]/5 p-3 space-y-2">
                              <p className="text-xs font-medium">Confirmer l’enregistrement de {formatMoney(rec.amount, rec.currency)} comme dette fournisseur ? Aucun compte ne sera débité.</p>
                              <div className="flex justify-end gap-2">
                                <button type="button" onClick={() => setRecurringConfirmId(null)} disabled={recurringSaving} className="rounded-md border border-[#E4E7EC] px-3 py-1.5 text-xs">Annuler</button>
                                <button type="button" onClick={() => void recordRecurringDue(rec)} disabled={recurringSaving || (isActionLoading && busyActionId === `recurring-${rec.id}`)}
                                  className="rounded-md bg-[#176C89] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
                                  {recurringSaving || busyActionId === `recurring-${rec.id}` ? 'Enregistrement…' : 'Confirmer'}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button type="button" onClick={() => setRecurringConfirmId(rec.id)} disabled={recurringSaving || isActionLoading}
                              className="w-full rounded-lg bg-[#176C89] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                              Enregistrer l’échéance comme dette
                            </button>
                          )
                        ) : (
                          <p className="text-[11px] text-[#667085]">{rec.status === 'paused' ? 'Modèle suspendu : aucune échéance ne peut être enregistrée.' : `Échéance prévue le ${formatShortDate(rec.nextDueDate)}.`}</p>
                        )}
                        <div className="flex flex-wrap justify-end gap-3 border-t border-[#E4E7EC] dark:border-[#29384A] pt-3">
                          <button type="button" onClick={() => openRecurringForm(rec)} disabled={recurringSaving} className="text-xs font-semibold text-[#176C89] hover:underline">Modifier</button>
                          <button type="button" onClick={() => void changeRecurringStatus(rec, rec.status === 'active' ? 'paused' : 'active')} disabled={recurringSaving}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#176C89] hover:underline">
                            {rec.status === 'active' ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                            {rec.status === 'active' ? 'Suspendre' : 'Réactiver'}
                          </button>
                          <button type="button" onClick={() => void changeRecurringStatus(rec, 'archived')} disabled={recurringSaving}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#B9314F] hover:underline">
                            <Archive className="h-3 w-3" /> Archiver
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

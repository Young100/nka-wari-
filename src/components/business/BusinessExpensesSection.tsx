import React, { useState } from 'react';
import { Loader2, Plus, Repeat } from 'lucide-react';
import type {
  ExpenseItem,
  FinancialAccount,
  RecurringExpenseTemplate,
} from '../../shared/types.ts';
import type { BusinessSupplier } from '../../repositories/business-suppliers.repository.ts';
import type { UpsertBusinessSupplierInput } from '../../repositories/business-suppliers.repository.ts';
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

export type BusinessExpenseSubTab = 'expenses' | 'suppliers' | 'recurring';

export interface BusinessExpensesSectionProps {
  scopedExpenses: ExpenseItem[];
  scopedAccounts: FinancialAccount[];
  scopedSuppliers: BusinessSupplier[];
  businessSpaceId: string;
  onUpsertSupplier: (input: UpsertBusinessSupplierInput) => Promise<BusinessSupplier> | BusinessSupplier;
  onArchiveSupplier: (supplierId: string) => Promise<void> | void;
  scopedRecurring: RecurringExpenseTemplate[];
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

          {expenseSubTab === 'recurring' &&
            (scopedRecurring.length === 0 ? (
              <EmptyState
                title="Aucune dépense récurrente"
                description="Aucune charge récurrente n’est encore configurée pour cet espace."
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {scopedRecurring.map((rec) => (
                  <div key={rec.id} className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 flex items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-[11px] text-[#667085]">
                        <Repeat className="w-3.5 h-3.5 text-[#208AAE]" />
                        <span>{rec.cadence} · Prochaine : {formatShortDate(rec.nextDueDate)}</span>
                      </div>
                      <h3 className="font-display text-sm font-bold mt-1">{rec.label}</h3>
                      <p className="text-[11px] text-[#667085]">{rec.vendor} · {rec.category}</p>
                    </div>
                    <p className="font-display text-sm font-bold tabular-nums shrink-0">
                      {maskAmount(formatMoney(rec.amount, rec.currency), hideBalances, rec.currency)}
                    </p>
                  </div>
                ))}
              </div>
            ))}
        </>
      )}
    </div>
  );
};

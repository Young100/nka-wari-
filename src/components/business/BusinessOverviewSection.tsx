import React from 'react';
import { FileCheck, FileText, Plus, Receipt } from 'lucide-react';
import type {
  Activity,
  BusinessModuleKey,
  BusinessSpace,
  FinancialAccount,
  InvoiceItem,
  MonthlyEvolutionPoint,
  PeriodFilter,
  QuoteItem,
  SupplierProfile,
  TransactionEntry,
} from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, formatShortDate, maskAmount } from '../../utils/format.ts';
import type { ModalKind } from '../SpaceModals.tsx';
import {
  DualBarEvolutionChart,
  EmptyState,
  HeroBalanceCard,
  ModuleErrorState,
  ModuleLoadingState,
  PeriodFilterBar,
} from '../ui/FinancialComponents.tsx';
import { TransactionBadgeIcon } from '../shared/TransactionVisualHelpers.tsx';

export interface BusinessOverviewSectionProps {
  business: BusinessSpace;
  activities: Activity[];
  selectedActivityId: string | 'ALL';
  onSelectActivity: (activityId: string | 'ALL') => void;
  accounts: FinancialAccount[];
  scopedAccounts: FinancialAccount[];
  scopedTransactions: TransactionEntry[];
  scopedInvoices: InvoiceItem[];
  scopedQuotes: QuoteItem[];
  scopedSuppliers: SupplierProfile[];
  evolutionData: MonthlyEvolutionPoint[];
  treasuryXof: number;
  collectedCashXof: number;
  paidExpensesXof: number;
  billedTotalXof: number;
  unpaidReceivablesXof: number;
  overdueInvoices: InvoiceItem[];
  supplierDebtsXof: number;
  hideBalances: boolean;
  onToggleHideBalances: () => void;
  period: PeriodFilter;
  onPeriodChange: (period: PeriodFilter) => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenModal: (modal: ModalKind) => void;
  onNavigateModule: (module: BusinessModuleKey) => void;
  onNavigateToSuppliers: () => void;
  onSelectTransaction: (tx: TransactionEntry) => void;
  onOpenQuoteModal: () => void;
  onOpenExpenseModal: () => void;
  onOpenPaymentModal: () => void;
}

export const BusinessOverviewSection: React.FC<BusinessOverviewSectionProps> = ({
  business,
  activities,
  selectedActivityId,
  onSelectActivity,
  accounts,
  scopedAccounts,
  scopedTransactions,
  scopedInvoices,
  scopedQuotes,
  scopedSuppliers,
  evolutionData,
  treasuryXof,
  collectedCashXof,
  paidExpensesXof,
  billedTotalXof,
  unpaidReceivablesXof,
  overdueInvoices,
  supplierDebtsXof,
  hideBalances,
  onToggleHideBalances,
  period,
  onPeriodChange,
  moduleStates,
  onRetryModule,
  onOpenModal,
  onNavigateModule,
  onNavigateToSuppliers,
  onSelectTransaction,
  onOpenQuoteModal,
  onOpenExpenseModal,
  onOpenPaymentModal,
}) => {
  return (
    <>
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5]">
            {business.legalForm} · {business.ifuNumber || 'IFU non renseigné'} ·{' '}
            {business.rccmNumber || 'RCCM non renseigné'}
          </p>
          <h1 className="font-display text-2xl sm:text-[26px] font-extrabold tracking-tight text-[#172A3A] dark:text-[#F8FAFC] mt-0.5">
            {business.name}
          </h1>
        </div>
        <PeriodFilterBar value={period} onChange={onPeriodChange} />
      </div>

      {moduleStates?.accounts.status === 'loading' ? (
        <ModuleLoadingState label="Chargement de la trésorerie et des comptes..." rows={2} />
      ) : moduleStates?.accounts.status === 'error' ? (
        <ModuleErrorState
          title="Comptes professionnels indisponibles"
          message={moduleStates.accounts.error ?? 'Impossible de charger les soldes de trésorerie.'}
          onRetry={onRetryModule ? () => void onRetryModule('accounts') : undefined}
        />
      ) : (
        <HeroBalanceCard
          eyebrow="Trésorerie disponible (XOF · comptes actifs)"
          primaryBalance={maskAmount(formatMoney(treasuryXof, 'XOF'), hideBalances, 'XOF')}
          hideBalances={hideBalances}
          onToggleHide={onToggleHideBalances}
          rightBadge={`${scopedAccounts.length} compte(s) pro`}
          subMetrics={[
            {
              label: 'Encaissements confirmés',
              value: maskAmount(formatMoney(collectedCashXof, 'XOF'), hideBalances, 'XOF'),
              tone: 'positive',
            },
            {
              label: 'Dépenses validées',
              value: maskAmount(formatMoney(paidExpensesXof, 'XOF'), hideBalances, 'XOF'),
              tone: 'negative',
            },
            {
              label: 'À encaisser (clients)',
              value: maskAmount(formatMoney(unpaidReceivablesXof, 'XOF'), hideBalances, 'XOF'),
              tone: 'neutral',
            },
            {
              label: 'À payer (fournisseurs)',
              value: maskAmount(formatMoney(supplierDebtsXof, 'XOF'), hideBalances, 'XOF'),
              tone: 'neutral',
            },
          ]}
        />
      )}

      {/* 4 Actions rapides pro (PDF Page 23) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={onOpenQuoteModal}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#208AAE] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#208AAE]/10 text-[#176C89] dark:text-[#48A9C9] flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">Créer un devis</p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Assistant 4 étapes</p>
          </div>
        </button>
        <button
          type="button"
          onClick={() => onNavigateModule('invoices')}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#172A3A] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] flex items-center justify-center shrink-0">
            <FileCheck className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">Factures</p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">{scopedInvoices.length} document(s)</p>
          </div>
        </button>
        <button
          type="button"
          onClick={onOpenExpenseModal}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#B9314F] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#B9314F]/10 text-[#B9314F] dark:text-[#F07891] flex items-center justify-center shrink-0">
            <Receipt className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">Ajouter dépense</p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Payée ou dette</p>
          </div>
        </button>
        <button
          type="button"
          onClick={onOpenPaymentModal}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#21845B] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#21845B]/10 text-[#21845B] dark:text-[#55C99A] flex items-center justify-center shrink-0">
            <Plus className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">Encaissement</p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Paiement client</p>
          </div>
        </button>
      </div>

      {/* 6-month Bar Chart + À suivre */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <DualBarEvolutionChart
            title="Évolution financière sur 6 mois (XOF)"
            subtitle="Encaissements confirmés vs Dépenses décaissées (données indicatives)"
            data={evolutionData}
            incomeLabel="Encaissements"
            expenseLabel="Dépenses"
            hideBalances={hideBalances}
            formatValue={(n) => formatMoney(n, 'XOF')}
          />
        </div>

        <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 sm:p-6 space-y-3">
          <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            À suivre en priorité
          </h2>
          <button
            type="button"
            onClick={() => onNavigateModule('invoices')}
            className="w-full rounded-xl border border-[#B9314F]/30 bg-[#B9314F]/10 px-4 py-3 flex items-center justify-between text-xs transition-colors hover:bg-[#B9314F]/15"
          >
            <span className="font-medium text-[#B9314F] dark:text-[#F07891]">
              Factures en retard
            </span>
            <span className="font-display text-sm font-bold text-[#B9314F] dark:text-[#F07891]">
              {overdueInvoices.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateModule('quotes')}
            className="w-full rounded-xl border border-[#E4E7EC] dark:border-[#29384A] px-4 py-3 flex items-center justify-between text-xs hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50 transition-colors"
          >
            <span className="font-medium">Devis en attente de réponse</span>
            <span className="font-display text-sm font-bold">
              {scopedQuotes.filter((q) => ['Envoyé', 'Consulté'].includes(q.status)).length}
            </span>
          </button>
          <button
            type="button"
            onClick={onNavigateToSuppliers}
            className="w-full rounded-xl border border-[#E4E7EC] dark:border-[#29384A] px-4 py-3 flex items-center justify-between text-xs hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50 transition-colors"
          >
            <span className="font-medium">Factures fournisseurs à solder</span>
            <span className="font-display text-sm font-bold text-[#B7791F] dark:text-[#E8B75D]">
              {scopedSuppliers.filter((s) => s.totalAmount > s.paidAmount).length}
            </span>
          </button>
          <div className="pt-2 border-t border-[#E4E7EC] dark:border-[#29384A] text-xs text-[#667085] dark:text-[#AAB6C5]">
            Chiffre d’affaires facturé :{' '}
            <strong className="text-[#172A3A] dark:text-[#F8FAFC] tabular-nums">
              {maskAmount(formatMoney(billedTotalXof, 'XOF'), hideBalances, 'XOF')}
            </strong>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
          <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
            <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Mouvements récents de l’activité
            </h2>
            <button
              type="button"
              onClick={() => onNavigateModule('transactions')}
              className="text-xs font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline"
            >
              Ouvrir le journal
            </button>
          </div>
          {moduleStates?.transactions.status === 'loading' ? (
            <div className="p-5">
              <ModuleLoadingState label="Chargement des mouvements récents..." rows={3} />
            </div>
          ) : moduleStates?.transactions.status === 'error' ? (
            <div className="p-5">
              <ModuleErrorState
                title="Mouvements récents indisponibles"
                message={moduleStates.transactions.error ?? 'Impossible de charger les écritures récentes.'}
                onRetry={onRetryModule ? () => void onRetryModule('transactions') : undefined}
              />
            </div>
          ) : scopedTransactions.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="Aucune transaction pour le moment"
                description="Ajoutez votre première opération pour commencer."
                actionLabel="Enregistrer un flux"
                onAction={() => onOpenModal('new_transaction')}
              />
            </div>
          ) : (
            <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
              {scopedTransactions.slice(0, 5).map((tx) => (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => onSelectTransaction(tx)}
                  className="w-full text-left px-5 sm:px-6 py-3.5 hover:bg-slate-50/70 dark:hover:bg-[#1C2B3D]/50 flex items-center justify-between gap-3.5 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <TransactionBadgeIcon transaction={tx} />
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-[#172A3A] dark:text-[#F8FAFC] truncate">
                        {tx.label}
                      </p>
                      <p className="text-xs text-[#667085] dark:text-[#AAB6C5] truncate">
                        {tx.referenceCode ? (
                          <span className="font-mono-code text-[#176C89] dark:text-[#48A9C9] mr-1.5">
                            {tx.referenceCode}
                          </span>
                        ) : null}
                        {formatShortDate(tx.occurredAt)} · {tx.accountName} · {tx.category}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`font-display text-[13px] font-bold tabular-nums shrink-0 ${
                      tx.direction === 'CREDIT'
                        ? 'text-[#21845B] dark:text-[#55C99A]'
                        : 'text-[#172A3A] dark:text-[#F8FAFC]'
                    }`}
                  >
                    {tx.direction === 'CREDIT' ? '+' : '-'}{' '}
                    {maskAmount(formatMoney(tx.amount, tx.currency), hideBalances, tx.currency)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Activités cloisonnées
            </h2>
            <button
              type="button"
              onClick={() => onNavigateModule('activities')}
              className="text-xs font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline"
            >
              Gérer
            </button>
          </div>
          <div className="space-y-3">
            {activities.length === 0 ? (
              <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                Aucune activité créée pour le moment.
              </p>
            ) : (
              activities.map((act) => {
                const actBalance = accounts
                  .filter((a) => a.activityId === act.id)
                  .reduce((s, a) => s + a.computedBalance, 0);
                return (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => onSelectActivity(act.id)}
                    className={`w-full text-left rounded-xl border p-4 transition-colors ${
                      selectedActivityId === act.id
                        ? 'border-[#208AAE] bg-[#208AAE]/5 dark:bg-[#208AAE]/10'
                        : 'border-[#E4E7EC] dark:border-[#29384A] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                      <span>{act.code}</span>
                      <span>{act.sector}</span>
                    </div>
                    <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-1">
                      {act.name}
                    </p>
                    <p className="font-display text-sm font-bold text-[#176C89] dark:text-[#48A9C9] tabular-nums mt-1.5">
                      {maskAmount(formatMoney(actBalance, 'XOF'), hideBalances, 'XOF')}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </>
  );
};

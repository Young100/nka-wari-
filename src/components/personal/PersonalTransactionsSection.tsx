import React from 'react';
import { Lock, Plus, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import type { FinancialAccount, TransactionEntry } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import {
  formatChannelLabel,
  formatMoney,
  formatShortTime,
  maskAmount,
} from '../../utils/format.ts';
import type { ModalKind } from '../SpaceModals.tsx';
import {
  EmptyState,
  MetricCard,
  ModuleErrorState,
  ModuleLoadingState,
} from '../ui/FinancialComponents.tsx';
import { TransactionBadgeIcon } from '../shared/TransactionVisualHelpers.tsx';
import type {
  PersonalTxTab,
  PersonalXofStats,
  TransactionDateGroup,
} from './PersonalMetrics.ts';

export interface PersonalTransactionsSectionProps {
  accounts: FinancialAccount[];
  allTransactions: TransactionEntry[];
  groupedTransactions: TransactionDateGroup[];
  categoriesList: string[];
  xofStats: PersonalXofStats;
  hideBalances: boolean;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  currencyFilter: string;
  onCurrencyFilterChange: (value: string) => void;
  txTab: PersonalTxTab;
  onTxTabChange: (tab: PersonalTxTab) => void;
  accountFilter: string;
  onAccountFilterChange: (value: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (value: string) => void;
  filtersOpen: boolean;
  onFiltersOpenChange: (open: boolean) => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenModal: (modal: ModalKind) => void;
  onSelectTransaction: (tx: TransactionEntry) => void;
  onRequestCompensate: (tx: TransactionEntry) => void;
}

export const PersonalTransactionsSection: React.FC<PersonalTransactionsSectionProps> = ({
  accounts,
  allTransactions,
  groupedTransactions,
  categoriesList,
  xofStats,
  hideBalances,
  searchQuery,
  onSearchQueryChange,
  currencyFilter,
  onCurrencyFilterChange,
  txTab,
  onTxTabChange,
  accountFilter,
  onAccountFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  filtersOpen,
  onFiltersOpenChange,
  moduleStates,
  onRetryModule,
  onOpenModal,
  onSelectTransaction,
  onRequestCompensate,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Transactions personnelles
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Cliquez sur une ligne pour consulter sa fiche complète ou créer une écriture compensatoire.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenModal('new_transaction')}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Nouvelle transaction
        </button>
      </div>

      {moduleStates?.transactions.status === 'loading' ? (
        <ModuleLoadingState
          label="Chargement du journal des transactions..."
          rows={4}
        />
      ) : moduleStates?.transactions.status === 'error' ? (
        <ModuleErrorState
          title="Erreur de chargement des transactions"
          message={
            moduleStates.transactions.error ??
            'Impossible de récupérer votre journal de transactions.'
          }
          onRetry={
            onRetryModule ? () => void onRetryModule('transactions') : undefined
          }
        />
      ) : (
        <>
          {/* Total des revenus / Total des dépenses */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <MetricCard
              label="Total des revenus (hors transferts & soldes initiaux)"
              value={maskAmount(formatMoney(xofStats.income, 'XOF'), hideBalances, 'XOF')}
              tone="success"
            />
            <MetricCard
              label="Total des dépenses validées"
              value={maskAmount(formatMoney(xofStats.expense, 'XOF'), hideBalances, 'XOF')}
              tone="danger"
            />
          </div>

          {/* Onglets segmentés + Bouton Filtres */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A]">
              {(
                [
                  { id: 'ALL', label: 'Toutes' },
                  { id: 'INCOME', label: 'Revenus' },
                  { id: 'EXPENSE', label: 'Dépenses' },
                  { id: 'TRANSFER', label: 'Transferts' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onTxTabChange(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    txTab === tab.id
                      ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                      : 'text-[#667085] dark:text-[#AAB6C5]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 flex-1 max-w-md justify-end">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-4 h-4 text-[#667085] dark:text-[#AAB6C5] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchQueryChange(e.target.value)}
                  placeholder="Rechercher..."
                  className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] pl-9 pr-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]"
                />
              </div>
              <button
                type="button"
                onClick={() => onFiltersOpenChange(!filtersOpen)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
                  filtersOpen
                    ? 'border-[#176C89] bg-[#176C89]/10 text-[#176C89] dark:text-[#48A9C9]'
                    : 'border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Filtres
              </button>
            </div>
          </div>

          {filtersOpen && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#667085] mb-1">Compte</label>
                <select
                  value={accountFilter}
                  onChange={(e) => onAccountFilterChange(e.target.value)}
                  className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-1.5 text-xs"
                >
                  <option value="ALL">Tous les comptes</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#667085] mb-1">Catégorie</label>
                <select
                  value={categoryFilter}
                  onChange={(e) => onCategoryFilterChange(e.target.value)}
                  className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-1.5 text-xs"
                >
                  <option value="ALL">Toutes les catégories</option>
                  {categoriesList.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#667085] mb-1">Devise</label>
                <select
                  value={currencyFilter}
                  onChange={(e) => onCurrencyFilterChange(e.target.value)}
                  className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-1.5 text-xs"
                >
                  <option value="ALL">Toutes devises</option>
                  <option value="XOF">XOF (FCFA)</option>
                  <option value="EUR">EUR (€)</option>
                </select>
              </div>
            </div>
          )}

          {groupedTransactions.length === 0 ? (
            <EmptyState
              title="Aucune transaction pour le moment"
              description="Ajoutez votre première opération ou ajustez vos filtres de recherche."
              actionLabel="Ajouter une opération"
              onAction={() => onOpenModal('new_transaction')}
            />
          ) : (
            <div className="space-y-4">
              {groupedTransactions.map((group) => (
                <div
                  key={group.dateLabel}
                  className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden"
                >
                  <div className="px-5 py-2.5 bg-[#F8FAFC] dark:bg-[#101C2B] border-b border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold text-[#667085] dark:text-[#AAB6C5]">
                    {group.dateLabel}
                  </div>
                  <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                    {group.items.map((tx) => {
                      const isAlreadyReversed = allTransactions.some(
                        (other) => other.reversalOfId === tx.id
                      );
                      return (
                        <div
                          key={tx.id}
                          onClick={() => onSelectTransaction(tx)}
                          className="px-5 py-3.5 hover:bg-slate-50/70 dark:hover:bg-[#1C2B3D]/50 transition-colors flex flex-wrap sm:flex-nowrap items-center justify-between gap-3.5 cursor-pointer"
                        >
                          <div className="flex items-center gap-3.5 min-w-0 flex-1">
                            <TransactionBadgeIcon transaction={tx} />
                            <div className="min-w-0 flex-1">
                              <p className="text-[13px] font-medium text-[#172A3A] dark:text-[#F8FAFC] truncate">
                                {tx.label}
                              </p>
                              <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-0.5 truncate">
                                {tx.referenceCode ? (
                                  <span className="font-mono-code text-[#176C89] dark:text-[#48A9C9] mr-1.5">
                                    {tx.referenceCode}
                                  </span>
                                ) : null}
                                {formatShortTime(tx.occurredAt)} · {tx.accountName} · {tx.category} · {formatChannelLabel(tx.channel)}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-4 shrink-0">
                            <span
                              className={`font-display text-[13px] font-bold tabular-nums ${
                                tx.direction === 'CREDIT'
                                  ? 'text-[#21845B] dark:text-[#55C99A]'
                                  : 'text-[#172A3A] dark:text-[#F8FAFC]'
                              }`}
                            >
                              {tx.direction === 'CREDIT' ? '+' : '-'}{' '}
                              {maskAmount(formatMoney(tx.amount, tx.currency), hideBalances, tx.currency)}
                            </span>

                            {tx.entryKind !== 'COMPENSATION' &&
                            tx.entryKind !== 'OPENING_BALANCE' &&
                            !isAlreadyReversed ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRequestCompensate(tx);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#B7791F] dark:text-[#E8B75D] hover:underline"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Compenser
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                                <Lock className="w-3 h-3" />
                                {tx.entryKind === 'COMPENSATION'
                                  ? 'Compensatoire'
                                  : isAlreadyReversed
                                  ? 'Compensée'
                                  : 'Solde initial'}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

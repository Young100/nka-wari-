import React from 'react';
import { Lock, Plus, RotateCcw, Search } from 'lucide-react';
import type { TransactionEntry } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import {
  formatChannelLabel,
  formatMoney,
  formatShortDateTime,
  maskAmount,
} from '../../utils/format.ts';
import type { ModalKind } from '../SpaceModals.tsx';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
} from '../ui/FinancialComponents.tsx';

export interface BusinessTransactionsSectionProps {
  scopedTransactions: TransactionEntry[];
  hideBalances: boolean;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenModal: (modal: ModalKind) => void;
  onSelectTransaction: (tx: TransactionEntry) => void;
  onRequestCompensate: (tx: TransactionEntry) => void;
}

export const BusinessTransactionsSection: React.FC<BusinessTransactionsSectionProps> = ({
  scopedTransactions,
  hideBalances,
  searchQuery,
  onSearchQueryChange,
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
            Journal financier professionnel
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Écritures validées immuables — cliquez sur une ligne pour voir les détails ou créer une compensation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenModal('new_transaction')}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Nouvelle écriture
        </button>
      </div>

      <div className="relative max-w-sm">
        <Search className="w-4 h-4 text-[#667085] dark:text-[#AAB6C5] absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
          placeholder="Filtrer le journal..."
          className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] pl-9 pr-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]"
        />
      </div>

      {moduleStates?.transactions.status === 'loading' ? (
        <ModuleLoadingState label="Chargement du journal professionnel..." rows={4} />
      ) : moduleStates?.transactions.status === 'error' ? (
        <ModuleErrorState
          title="Journal financier indisponibles"
          message={moduleStates.transactions.error ?? 'Impossible de charger les écritures comptables.'}
          onRetry={onRetryModule ? () => void onRetryModule('transactions') : undefined}
        />
      ) : (() => {
        const normalizedQuery = searchQuery.trim().toLowerCase();
        const filteredBizTxs = scopedTransactions.filter((t) =>
          !normalizedQuery
            ? true
            : t.label.toLowerCase().includes(normalizedQuery) ||
              t.category.toLowerCase().includes(normalizedQuery) ||
              t.accountName.toLowerCase().includes(normalizedQuery) ||
              (t.referenceCode ?? '').toLowerCase().includes(normalizedQuery)
        );
        if (filteredBizTxs.length === 0) {
          return (
            <EmptyState
              title="Aucune écriture dans ce journal"
              description="Enregistrez une première opération ou ajustez votre recherche."
              actionLabel="Nouvelle écriture"
              onAction={() => onOpenModal('new_transaction')}
            />
          );
        }
        return (
          <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E4E7EC] dark:border-[#29384A] text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                    <th className="py-3 px-5">Date</th>
                    <th className="py-3 px-4">Libellé</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4 text-right">Montant</th>
                    <th className="py-3 px-5 text-right">Traçabilité</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                  {filteredBizTxs.map((tx) => {
                    const alreadyReversed = scopedTransactions.some(
                      (o) => o.reversalOfId === tx.id
                    );
                    return (
                      <tr
                        key={tx.id}
                        onClick={() => onSelectTransaction(tx)}
                        className="hover:bg-slate-50/70 dark:hover:bg-[#1C2B3D]/50 cursor-pointer"
                      >
                        <td className="py-3.5 px-5 text-xs text-[#667085] dark:text-[#AAB6C5] whitespace-nowrap tabular-nums">
                          {formatShortDateTime(tx.occurredAt)}
                        </td>
                        <td className="py-3.5 px-4">
                          <p className="text-[13px] font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                            {tx.label}
                          </p>
                          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                            {tx.referenceCode ? (
                              <span className="font-mono-code text-[#176C89] dark:text-[#48A9C9] mr-1.5">
                                {tx.referenceCode}
                              </span>
                            ) : null}
                            {tx.accountName} · {formatChannelLabel(tx.channel)}
                          </p>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap text-xs font-medium text-[#21845B] dark:text-[#55C99A]">
                          Validée
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-display text-xs font-bold tabular-nums whitespace-nowrap ${
                            tx.direction === 'CREDIT'
                              ? 'text-[#21845B] dark:text-[#55C99A]'
                              : 'text-[#172A3A] dark:text-[#F8FAFC]'
                          }`}
                        >
                          {tx.direction === 'CREDIT' ? '+' : '-'}{' '}
                          {maskAmount(formatMoney(tx.amount, tx.currency), hideBalances, tx.currency)}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          {tx.entryKind !== 'COMPENSATION' &&
                          tx.entryKind !== 'OPENING_BALANCE' &&
                          !alreadyReversed ? (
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
                              {tx.entryKind === 'COMPENSATION' ? 'Compensation' : 'Compensée'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

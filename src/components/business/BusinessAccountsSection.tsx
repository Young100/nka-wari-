import React from 'react';
import { ArrowLeftRight, ChevronRight, Plus, Smartphone } from 'lucide-react';
import type {
  AccountSyncProviderStatus,
  FinancialAccount,
} from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, maskAmount } from '../../utils/format.ts';
import type { ModalKind } from '../SpaceModals.tsx';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';
import { AccountKindIcon } from '../shared/TransactionVisualHelpers.tsx';

export interface BusinessAccountsSectionProps {
  scopedAccounts: FinancialAccount[];
  syncProviders: AccountSyncProviderStatus[];
  hideBalances: boolean;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenModal: (modal: ModalKind) => void;
  onSelectAccount: (account: FinancialAccount) => void;
}

export const BusinessAccountsSection: React.FC<BusinessAccountsSectionProps> = ({
  scopedAccounts,
  syncProviders,
  hideBalances,
  moduleStates,
  onRetryModule,
  onOpenModal,
  onSelectAccount,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Comptes de trésorerie professionnels
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Cliquez sur un compte pour consulter son historique et ses entrées/sorties du mois.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenModal('new_transfer')}
            className="inline-flex items-center gap-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] px-3.5 py-2 text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] whitespace-nowrap"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Transfert lié
          </button>
          <button
            type="button"
            onClick={() => onOpenModal('new_account')}
            className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Ouvrir un compte
          </button>
        </div>
      </div>

      {moduleStates?.accounts.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des comptes professionnels..." rows={3} />
      ) : moduleStates?.accounts.status === 'error' ? (
        <ModuleErrorState
          title="Comptes professionnels indisponibles"
          message={moduleStates.accounts.error ?? 'Impossible de charger les comptes professionnels.'}
          onRetry={onRetryModule ? () => void onRetryModule('accounts') : undefined}
        />
      ) : scopedAccounts.length === 0 ? (
        <EmptyState
          title="Aucun compte professionnel"
          description="Ouvrez votre premier compte caisse, banque ou Mobile Money manuel."
          actionLabel="Ouvrir un compte"
          onAction={() => onOpenModal('new_account')}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {scopedAccounts.map((acc) => (
            <button
              key={acc.id}
              type="button"
              onClick={() => onSelectAccount(acc)}
              className="text-left rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 flex items-center justify-between gap-4 hover:border-[#208AAE] transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <span className="w-10 h-10 rounded-xl bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] flex items-center justify-center shrink-0">
                  <AccountKindIcon accountKind={acc.accountKind} />
                </span>
                <div className="min-w-0">
                  <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC] truncate">
                    {acc.name}
                  </h3>
                  <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-0.5 truncate">
                    {acc.providerName || acc.accountKind} · {acc.currency} · {acc.status ?? 'ACTIF'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <p className="font-display text-base sm:text-lg font-bold tracking-tight text-[#172A3A] dark:text-[#F8FAFC] tabular-nums">
                  {maskAmount(formatMoney(acc.computedBalance, acc.currency), hideBalances, acc.currency)}
                </p>
                <ChevronRight className="w-4 h-4 text-[#667085] dark:text-[#AAB6C5]" />
              </div>
            </button>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[#208AAE]" />
            <span className="font-display text-sm font-bold">
              Connecteurs Mobile Money professionnels
            </span>
          </div>
          <StatusBadge tone="neutral" label="Non connecté · Saisie manuelle" />
        </div>
        {syncProviders.length === 0 ? (
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3">
            Aucun connecteur opérateur connecté automatiquement. Saisie manuelle active.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {syncProviders.map((sp) => (
              <div key={sp.id} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3 text-xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold">{sp.provider}</span>
                  <StatusBadge tone="neutral" label={sp.state} />
                </div>
                <p className="text-[11px] text-[#667085]">{sp.detail}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

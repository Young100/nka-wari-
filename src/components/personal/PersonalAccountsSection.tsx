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

export interface PersonalAccountsSectionProps {
  accounts: FinancialAccount[];
  syncProviders: AccountSyncProviderStatus[];
  hideBalances: boolean;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenModal: (modal: ModalKind) => void;
  onSelectAccount: (account: FinancialAccount) => void;
}

export const PersonalAccountsSection: React.FC<PersonalAccountsSectionProps> = ({
  accounts,
  syncProviders,
  hideBalances,
  moduleStates,
  onRetryModule,
  onOpenModal,
  onSelectAccount,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Comptes personnels
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Cliquez sur un compte pour consulter son détail, son solde initial et l’historique complet.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onOpenModal('new_transfer')}
            className="inline-flex items-center gap-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] px-3.5 py-2 text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] whitespace-nowrap"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Transfert
          </button>
          <button
            type="button"
            onClick={() => onOpenModal('new_account')}
            className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Ajouter un compte
          </button>
        </div>
      </div>

      {moduleStates?.accounts.status === 'loading' ? (
        <ModuleLoadingState
          label="Chargement de vos comptes personnels..."
          rows={3}
        />
      ) : moduleStates?.accounts.status === 'error' ? (
        <ModuleErrorState
          title="Erreur de synchronisation des comptes"
          message={
            moduleStates.accounts.error ??
            'Impossible de récupérer la liste de vos comptes.'
          }
          onRetry={
            onRetryModule ? () => void onRetryModule('accounts') : undefined
          }
        />
      ) : accounts.length === 0 ? (
        <EmptyState
          title="Ajoutez votre premier compte"
          description="Créez votre premier compte espèces, bancaire ou Mobile Money pour suivre vos soldes."
          actionLabel="Ajouter un compte"
          onAction={() => onOpenModal('new_account')}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {accounts.map((acc) => (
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

      {/* Synchronisation Mobile Money (PDF Page 10) */}
      <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-4 h-4 text-[#208AAE]" />
            <div>
              <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                Synchronisation Mobile Money & opérateurs Burkina Faso
              </h2>
              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                État réel des connecteurs externes (aucune connexion automatique active sans API officielle autorisée).
              </p>
            </div>
          </div>
          <StatusBadge tone="neutral" label="Saisie manuelle active" />
        </div>

        {syncProviders.length === 0 ? (
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-3.5">
            Aucun connecteur opérateur connecté automatiquement. Tous vos comptes Mobile Money fonctionnent en saisie manuelle.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {syncProviders.map((sp) => (
              <div
                key={sp.id}
                className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                    {sp.provider}
                  </span>
                  <StatusBadge tone="neutral" label={sp.state} />
                </div>
                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                  {sp.detail}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

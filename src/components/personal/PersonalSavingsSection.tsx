import React from 'react';
import { Plus } from 'lucide-react';
import type { SavingsGoal } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import {
  formatMoney,
  formatShortDate,
  maskAmount,
} from '../../utils/format.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface PersonalSavingsSectionProps {
  savingsGoals: SavingsGoal[];
  hideBalances: boolean;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenSavingsModal: () => void;
  onSelectGoal: (goal: SavingsGoal) => void;
  onRequestSwitchMode: (goal: SavingsGoal) => void;
}

export const PersonalSavingsSection: React.FC<PersonalSavingsSectionProps> = ({
  savingsGoals,
  hideBalances,
  moduleStates,
  onRetryModule,
  onOpenSavingsModal,
  onSelectGoal,
  onRequestSwitchMode,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Objectifs d’épargne
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Enveloppe virtuelle (affectation interne flexible, sans blocage bancaire) ou compte réel associé, sans double comptage.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSavingsModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Nouvel objectif
        </button>
      </div>

      {moduleStates?.savings.status === 'loading' ? (
        <ModuleLoadingState
          label="Chargement des objectifs d’épargne..."
          rows={3}
        />
      ) : moduleStates?.savings.status === 'error' ? (
        <ModuleErrorState
          title="Erreur de chargement de l’épargne"
          message={
            moduleStates.savings.error ??
            'Impossible de récupérer vos objectifs d’épargne.'
          }
          onRetry={
            onRetryModule ? () => void onRetryModule('savings') : undefined
          }
        />
      ) : savingsGoals.length === 0 ? (
        <EmptyState
          title="Aucun objectif d’épargne"
          description="Créez une enveloppe virtuelle flexible ou associez un compte réel sans double comptage."
          actionLabel="Nouvel objectif"
          onAction={onOpenSavingsModal}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {savingsGoals.map((goal) => {
            const pct = Math.min(
              100,
              Math.round((goal.currentAmount / Math.max(1, goal.targetAmount)) * 100)
            );
            return (
              <div
                key={goal.id}
                className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-[#667085] dark:text-[#AAB6C5]">
                  <span>Échéance : {formatShortDate(goal.targetDate)}</span>
                  <StatusBadge
                    tone={goal.mode === 'LINKED_ACCOUNT' ? 'info' : 'neutral'}
                    label={
                      goal.mode === 'LINKED_ACCOUNT'
                        ? 'Compte réel associé'
                        : 'Enveloppe virtuelle'
                    }
                  />
                </div>
                <h3 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                  {goal.title}
                </h3>
                {goal.linkedAccountName && (
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                    Compte suivi : {goal.linkedAccountName}
                  </p>
                )}
                <div className="h-2 w-full rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#21845B] dark:bg-[#55C99A]"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                    Affecté : {maskAmount(formatMoney(goal.currentAmount, goal.currency), hideBalances, goal.currency)} ({pct}%)
                  </span>
                  <span className="text-[#667085] dark:text-[#AAB6C5]">
                    Cible : {maskAmount(formatMoney(goal.targetAmount, goal.currency), hideBalances, goal.currency)}
                  </span>
                </div>

                <div className="pt-3 border-t border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between gap-2">
                  {goal.mode === 'VIRTUAL_ENVELOPE' ? (
                    <button
                      type="button"
                      onClick={() => onSelectGoal(goal)}
                      className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
                    >
                      Ajouter une contribution & historique
                    </button>
                  ) : (
                    <span className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                      Solde synchronisé depuis le compte associé
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onRequestSwitchMode(goal)}
                    className="text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5] hover:underline"
                  >
                    Modifier le mode
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

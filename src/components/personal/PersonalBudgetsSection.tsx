import React from 'react';
import { Plus } from 'lucide-react';
import type { BudgetItem } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, maskAmount } from '../../utils/format.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';
import type { PersonalBudgetSummary } from './PersonalMetrics.ts';

export interface PersonalBudgetsSectionProps {
  personalBudgets: BudgetItem[];
  budgetSummary: PersonalBudgetSummary;
  hideBalances: boolean;
  budgetPeriodTab: 'Semaine' | 'Mois' | 'Année';
  onBudgetPeriodTabChange: (tab: 'Semaine' | 'Mois' | 'Année') => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenBudgetModal: () => void;
}

export const PersonalBudgetsSection: React.FC<PersonalBudgetsSectionProps> = ({
  personalBudgets,
  budgetSummary,
  hideBalances,
  budgetPeriodTab,
  onBudgetPeriodTabChange,
  moduleStates,
  onRetryModule,
  onOpenBudgetModal,
}) => {
  const {
    totalBudgetAllocated,
    totalBudgetSpent,
    totalBudgetRemaining,
    totalBudgetPct,
  } = budgetSummary;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Budgets & enveloppes (XOF)
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Alertes configurables à 50 %, 80 %, 100 % et dépassement. Un dépassement informe sans jamais bloquer une dépense.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenBudgetModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Créer un budget
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A]">
          {(['Semaine', 'Mois', 'Année'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onBudgetPeriodTabChange(p)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                budgetPeriodTab === p
                  ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                  : 'text-[#667085] dark:text-[#AAB6C5]'
              }`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {moduleStates?.budgets.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des budgets..." rows={3} />
      ) : moduleStates?.budgets.status === 'error' ? (
        <ModuleErrorState
          title="Erreur de chargement des budgets"
          message={
            moduleStates.budgets.error ??
            'Impossible de charger vos budgets personnels.'
          }
          onRetry={
            onRetryModule ? () => void onRetryModule('budgets') : undefined
          }
        />
      ) : (
        <>
          {/* Hero Budget Summary Card */}
          <div className="rounded-2xl bg-[#0D2149] dark:bg-[#172A3A] text-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-300">
                  Budget total ({budgetPeriodTab})
                </p>
                <p className="font-display text-2xl font-bold tabular-nums mt-1">
                  {maskAmount(formatMoney(totalBudgetAllocated, 'XOF'), hideBalances, 'XOF')}
                </p>
              </div>
              <div className="flex items-center gap-6 text-xs">
                <div>
                  <p className="text-slate-300">Dépensé</p>
                  <p className="font-display font-bold text-[#F07891] tabular-nums">
                    {maskAmount(formatMoney(totalBudgetSpent, 'XOF'), hideBalances, 'XOF')}
                  </p>
                </div>
                <div>
                  <p className="text-slate-300">Restants</p>
                  <p className="font-display font-bold text-[#55C99A] tabular-nums">
                    {maskAmount(formatMoney(totalBudgetRemaining, 'XOF'), hideBalances, 'XOF')}
                  </p>
                </div>
              </div>
            </div>
            <div className="h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#48A9C9]"
                style={{ width: `${totalBudgetPct}%` }}
              />
            </div>
          </div>

          {personalBudgets.length === 0 ? (
            <EmptyState
              title="Aucun budget personnel"
              description="Créez votre premier budget avec seuils d’alerte non bloquants (50 %, 80 %, 100 %)."
              actionLabel="Créer un budget"
              onAction={onOpenBudgetModal}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {personalBudgets.map((b) => {
                const pct = Math.round((b.spent / Math.max(1, b.allocated)) * 100);
                const clamped = Math.min(100, pct);
                const remaining = Math.max(0, b.allocated - b.spent);
                const alertTone =
                  pct >= 100 ? 'danger' : pct >= b.alertThreshold ? 'warning' : 'success';
                const alertLabel =
                  pct >= 100
                    ? 'Dépassement / 100%'
                    : pct >= b.alertThreshold
                    ? `Seuil ${b.alertThreshold}% atteint`
                    : 'Dans l’enveloppe';
                return (
                  <div
                    key={b.id}
                    className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-[#667085] dark:text-[#AAB6C5]">
                      <span>{b.period}</span>
                      <StatusBadge tone={alertTone} label={alertLabel} />
                    </div>
                    <h3 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-2">
                      {b.name || b.category}
                    </h3>
                    <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                      Catégorie : {b.category} {b.rollover ? '· Report de solde activé' : ''}
                    </p>
                    <div className="h-2 w-full rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden mt-4">
                      <div
                        className={`h-full rounded-full ${
                          pct >= 100
                            ? 'bg-[#B9314F] dark:bg-[#F07891]'
                            : pct >= b.alertThreshold
                            ? 'bg-[#B7791F] dark:bg-[#E8B75D]'
                            : 'bg-[#176C89] dark:bg-[#208AAE]'
                        }`}
                        style={{ width: `${clamped}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs mt-3 tabular-nums">
                      <span className="text-[#667085] dark:text-[#AAB6C5]">
                        Consommé : {maskAmount(formatMoney(b.spent, b.currency), hideBalances, b.currency)} ({pct}%)
                      </span>
                      <span className="font-semibold text-[#21845B] dark:text-[#55C99A]">
                        Restant : {maskAmount(formatMoney(remaining, b.currency), hideBalances, b.currency)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};

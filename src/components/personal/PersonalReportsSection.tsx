import React from 'react';
import { Wallet } from 'lucide-react';
import type { MonthlyEvolutionPoint } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, maskAmount } from '../../utils/format.ts';
import {
  DualBarEvolutionChart,
  ExpenseDonutChart,
  ModuleErrorState,
  ModuleLoadingState,
} from '../ui/FinancialComponents.tsx';
import type {
  CurrencyTotalItem,
  ExpenseCategorySlice,
} from './PersonalMetrics.ts';

export interface PersonalReportsSectionProps {
  evolutionData: MonthlyEvolutionPoint[];
  expenseSlices: ExpenseCategorySlice[];
  currencyTotals: CurrencyTotalItem[];
  hideBalances: boolean;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const PersonalReportsSection: React.FC<PersonalReportsSectionProps> = ({
  evolutionData,
  expenseSlices,
  currencyTotals,
  hideBalances,
  moduleStates,
  onRetryModule,
}) => {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Rapports personnels par devise
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Synthèse claire respectant la non-addition des devises distinctes et l’exclusion des soldes initiaux des revenus.
        </p>
      </div>

      {moduleStates?.accounts.status === 'loading' ||
      moduleStates?.transactions.status === 'loading' ? (
        <ModuleLoadingState
          label="Préparation des rapports personnels..."
          rows={4}
        />
      ) : moduleStates?.accounts.status === 'error' ? (
        <ModuleErrorState
          title="Données de comptes indisponibles"
          message={
            moduleStates.accounts.error ??
            'Impossible de calculer les soldes consolidés par devise.'
          }
          onRetry={
            onRetryModule ? () => void onRetryModule('accounts') : undefined
          }
        />
      ) : moduleStates?.transactions.status === 'error' ? (
        <ModuleErrorState
          title="Données de transactions indisponibles"
          message={
            moduleStates.transactions.error ??
            'Impossible de calculer les graphiques de revenus et dépenses.'
          }
          onRetry={
            onRetryModule
              ? () => void onRetryModule('transactions')
              : undefined
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <DualBarEvolutionChart
              title="Revenus vs Dépenses (6 derniers mois · XOF)"
              data={evolutionData}
              hideBalances={hideBalances}
              formatValue={(n) => formatMoney(n, 'XOF')}
            />
            <ExpenseDonutChart
              title="Répartition des dépenses par catégorie (XOF)"
              slices={expenseSlices}
              hideBalances={hideBalances}
              formatValue={(n) => formatMoney(n, 'XOF')}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5">
              <div className="flex items-center gap-2 text-xs font-medium text-[#667085] dark:text-[#AAB6C5]">
                <Wallet className="w-4 h-4 text-[#208AAE]" />
                Soldes consolidés par devise
              </div>
              <div className="mt-4 divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                {currencyTotals.length === 0 ? (
                  <p className="py-3 text-xs text-[#667085] dark:text-[#AAB6C5]">
                    Aucun solde enregistré pour le moment.
                  </p>
                ) : (
                  currencyTotals.map((c) => (
                    <div key={c.currency} className="py-3 flex items-center justify-between text-sm">
                      <span className="font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                        Total comptes en {c.currency}
                      </span>
                      <span className="font-display font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                        {maskAmount(formatMoney(c.total, c.currency), hideBalances, c.currency)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5">
              <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                Règles de calcul appliquées
              </h3>
              <ul className="mt-3 space-y-2 text-xs text-[#667085] dark:text-[#AAB6C5]">
                <li>• Soldes calculés dynamiquement depuis les écritures validées.</li>
                <li>• Soldes initiaux tracés via « Solde initial », exclus des revenus.</li>
                <li>• Montants stockés en NUMERIC(18,2), jamais FLOAT.</li>
                <li>• Devises séparées (XOF / EUR) sans addition directe.</li>
              </ul>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

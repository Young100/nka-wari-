import React from 'react';
import { AlertCircle, Download } from 'lucide-react';
import type {
  InvoiceItem,
  MonthlyEvolutionPoint,
  ProjectBudget,
} from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, maskAmount } from '../../utils/format.ts';
import {
  DualBarEvolutionChart,
  ExpenseDonutChart,
  MetricCard,
  ModuleErrorState,
  ModuleLoadingState,
  TreasuryForecastChart,
} from '../ui/FinancialComponents.tsx';
import type { BusinessExpenseSlice } from './businessMetrics.ts';

export type BusinessReportSubTab =
  | 'overview'
  | 'cashflow'
  | 'results'
  | 'analysis'
  | 'forecast';

export type BusinessForecastScenario =
  | 'Certain'
  | 'Probable'
  | 'Prévisionnel';

export interface BusinessTreasurySectionProps {
  evolutionData: MonthlyEvolutionPoint[];
  treasuryXof: number;
  collectedCashXof: number;
  paidExpensesXof: number;
  billedTotalXof: number;
  unpaidReceivablesXof: number;
  pendingQuotesXof: number;
  supplierDebtsXof: number;
  overdueInvoices: InvoiceItem[];
  expenseCategorySlices: BusinessExpenseSlice[];
  scopedProjectBudgets: ProjectBudget[];
  hideBalances: boolean;
  reportSubTab: BusinessReportSubTab;
  onReportSubTabChange: (tab: BusinessReportSubTab) => void;
  forecastScenario: BusinessForecastScenario;
  onForecastScenarioChange: (scenario: BusinessForecastScenario) => void;
  delayTwoWeeks: boolean;
  onDelayTwoWeeksChange: (delay: boolean) => void;
  onExportCsv: () => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const BusinessTreasurySection: React.FC<BusinessTreasurySectionProps> = ({
  evolutionData,
  treasuryXof,
  collectedCashXof,
  paidExpensesXof,
  billedTotalXof,
  unpaidReceivablesXof,
  pendingQuotesXof,
  supplierDebtsXof,
  overdueInvoices,
  expenseCategorySlices,
  scopedProjectBudgets,
  hideBalances,
  reportSubTab,
  onReportSubTabChange,
  forecastScenario,
  onForecastScenarioChange,
  delayTwoWeeks,
  onDelayTwoWeeksChange,
  onExportCsv,
  moduleStates,
  onRetryModule,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Rapports et trésorerie
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Présentation de trésorerie (flux encaissés/décaissés) distincte de la présentation économique (facturation).
          </p>
        </div>
        <button
          type="button"
          onClick={onExportCsv}
          className="inline-flex items-center gap-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] px-3.5 py-2 text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          Exporter CSV
        </button>
      </div>

      {moduleStates?.accounts.status === 'loading' || moduleStates?.transactions.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des rapports et de la trésorerie..." rows={3} />
      ) : moduleStates?.accounts.status === 'error' || moduleStates?.transactions.status === 'error' ? (
        <ModuleErrorState
          title="Rapports et trésorerie indisponibles"
          message={
            moduleStates?.accounts.error ??
            moduleStates?.transactions.error ??
            'Impossible de consolider les rapports financiers.'
          }
          onRetry={
            onRetryModule
              ? () => {
                  if (moduleStates?.accounts.status === 'error') {
                    void onRetryModule('accounts');
                  }
                  if (moduleStates?.transactions.status === 'error') {
                    void onRetryModule('transactions');
                  }
                }
              : undefined
          }
        />
      ) : (
        <>
          <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A] overflow-x-auto">
            {(
              [
                { id: 'overview', label: 'Vue d’ensemble' },
                { id: 'cashflow', label: 'Trésorerie' },
                { id: 'results', label: 'Résultats activité' },
                { id: 'analysis', label: 'Dépenses & Projets' },
                { id: 'forecast', label: 'Prévisions' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onReportSubTabChange(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                  reportSubTab === tab.id
                    ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {reportSubTab === 'overview' && (
            <div className="space-y-4">
              <DualBarEvolutionChart
                title="Encaissements vs Décaissements (6 mois · XOF)"
                data={evolutionData}
                incomeLabel="Encaissements"
                expenseLabel="Décaissements"
                hideBalances={hideBalances}
                formatValue={(n) => formatMoney(n, 'XOF')}
              />
              {overdueInvoices.length > 0 || supplierDebtsXof > 0 ? (
                <div className="rounded-xl border border-[#B7791F]/30 bg-[#B7791F]/10 p-4 flex items-center gap-3 text-xs text-[#B7791F] dark:text-[#E8B75D]">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    À surveiller : {overdueInvoices.length} facture(s) en retard client et{' '}
                    {maskAmount(formatMoney(supplierDebtsXof, 'XOF'), hideBalances, 'XOF')} de dettes fournisseurs à honorer.
                  </span>
                </div>
              ) : (
                <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 text-xs text-[#667085] dark:text-[#AAB6C5]">
                  Aucune facture client en retard ni dette fournisseur en attente sur ce périmètre.
                </div>
              )}
            </div>
          )}

          {reportSubTab === 'cashflow' && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-4">
              <h2 className="font-display text-sm font-bold">
                Équation de trésorerie de la période (XOF)
              </h2>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <MetricCard
                  label="Solde initial estimé"
                  value={maskAmount(
                    formatMoney(treasuryXof - collectedCashXof + paidExpensesXof, 'XOF'),
                    hideBalances,
                    'XOF'
                  )}
                />
                <MetricCard
                  label="+ Entrées encaissées"
                  value={maskAmount(formatMoney(collectedCashXof, 'XOF'), hideBalances, 'XOF')}
                  tone="success"
                />
                <MetricCard
                  label="- Sorties décaissées"
                  value={maskAmount(formatMoney(paidExpensesXof, 'XOF'), hideBalances, 'XOF')}
                  tone="danger"
                />
                <MetricCard
                  label="= Solde final actuel"
                  value={maskAmount(formatMoney(treasuryXof, 'XOF'), hideBalances, 'XOF')}
                  tone="info"
                />
              </div>
            </div>
          )}

          {reportSubTab === 'results' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <MetricCard
                label="Chiffre d’affaires facturé"
                value={maskAmount(formatMoney(billedTotalXof, 'XOF'), hideBalances, 'XOF')}
                hint="Vue économique (facturation émise)"
              />
              <MetricCard
                label="Encaissements réels confirmés"
                value={maskAmount(formatMoney(collectedCashXof, 'XOF'), hideBalances, 'XOF')}
                hint="Vue trésorerie (argent effectivement reçu)"
                tone="success"
              />
              <MetricCard
                label="Résultat de trésorerie net"
                value={maskAmount(formatMoney(collectedCashXof - paidExpensesXof, 'XOF'), hideBalances, 'XOF')}
                tone={collectedCashXof >= paidExpensesXof ? 'success' : 'danger'}
              />
            </div>
          )}

          {reportSubTab === 'analysis' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <ExpenseDonutChart
                title="Analyse des dépenses par poste (XOF)"
                slices={expenseCategorySlices}
                hideBalances={hideBalances}
                formatValue={(n) => formatMoney(n, 'XOF')}
              />
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3">
                <h3 className="font-display text-sm font-bold">Rentabilité par projet</h3>
                {scopedProjectBudgets.length === 0 ? (
                  <p className="text-xs text-[#667085]">Aucun budget projet actif sur ce périmètre.</p>
                ) : (
                  scopedProjectBudgets.map((pb) => {
                    const spent = pb.lines.reduce((s, l) => s + l.spent, 0);
                    const margin = Math.max(0, pb.totalAllocated - spent);
                    return (
                      <div key={pb.id} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3.5 text-xs space-y-1">
                        <p className="font-semibold">{pb.title}</p>
                        <div className="flex justify-between text-[#667085] tabular-nums">
                          <span>Dépensé : {maskAmount(formatMoney(spent, pb.currency), hideBalances, pb.currency)}</span>
                          <span className="text-[#21845B] font-semibold">
                            Marge restante : {maskAmount(formatMoney(margin, pb.currency), hideBalances, pb.currency)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {reportSubTab === 'forecast' && (
            <div className="space-y-4">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A] w-fit">
                {(['Certain', 'Probable', 'Prévisionnel'] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => onForecastScenarioChange(sc)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      forecastScenario === sc
                        ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                        : 'text-[#667085] dark:text-[#AAB6C5]'
                    }`}
                  >
                    Scénario {sc.toLowerCase()}
                  </button>
                ))}
              </div>

              <TreasuryForecastChart
                baseTreasury={treasuryXof}
                receivables={
                  forecastScenario === 'Certain'
                    ? 0
                    : forecastScenario === 'Probable'
                    ? unpaidReceivablesXof
                    : unpaidReceivablesXof + pendingQuotesXof
                }
                supplierDebts={supplierDebtsXof}
                delayTwoWeeks={delayTwoWeeks}
                onToggleDelay={onDelayTwoWeeksChange}
                hideBalances={hideBalances}
                formatValue={(n) => formatMoney(n, 'XOF')}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
};

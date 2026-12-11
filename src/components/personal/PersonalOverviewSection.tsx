import React from 'react';
import { ArrowLeftRight, ArrowUpRight, Plus, Wallet } from 'lucide-react';
import type {
  BudgetItem,
  FinancialAccount,
  MonthlyEvolutionPoint,
  PeriodFilter,
  PersonalModuleKey,
  SavingsGoal,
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
import type {
  PersonalXofStats,
  SecondaryCurrencyItem,
} from './PersonalMetrics.ts';

export interface PersonalOverviewSectionProps {
  spaceLabel: string;
  accounts: FinancialAccount[];
  transactions: TransactionEntry[];
  personalBudgets: BudgetItem[];
  savingsGoals: SavingsGoal[];
  evolutionData: MonthlyEvolutionPoint[];
  primaryXofTotal: number;
  secondaryCurrencies: SecondaryCurrencyItem[];
  xofStats: PersonalXofStats;
  hideBalances: boolean;
  period: PeriodFilter;
  onPeriodChange: (period: PeriodFilter) => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onToggleHideBalances: () => void;
  onOpenModal: (modal: ModalKind) => void;
  onNavigateModule: (module: PersonalModuleKey) => void;
  onSelectTransaction: (tx: TransactionEntry) => void;
  onOpenBudgetModal: () => void;
}

export const PersonalOverviewSection: React.FC<PersonalOverviewSectionProps> = ({
  spaceLabel,
  accounts,
  transactions,
  personalBudgets,
  savingsGoals,
  evolutionData,
  primaryXofTotal,
  secondaryCurrencies,
  xofStats,
  hideBalances,
  period,
  onPeriodChange,
  moduleStates,
  onRetryModule,
  onToggleHideBalances,
  onOpenModal,
  onNavigateModule,
  onSelectTransaction,
  onOpenBudgetModal,
}) => {
  return (
    <>
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5]">
            Bonjour, bienvenue sur Nka Wari
          </p>
          <h1 className="font-display text-2xl sm:text-[26px] font-extrabold tracking-tight text-[#172A3A] dark:text-[#F8FAFC] mt-0.5">
            {spaceLabel}
          </h1>
        </div>
        <PeriodFilterBar value={period} onChange={onPeriodChange} />
      </div>

      {/* Hero Balance Card + Eye Mask Toggle */}
      {moduleStates?.accounts.status === 'loading' ? (
        <ModuleLoadingState
          label="Synchronisation de vos comptes personnels..."
          rows={2}
        />
      ) : moduleStates?.accounts.status === 'error' ? (
        <ModuleErrorState
          title="Erreur de chargement des comptes"
          message={
            moduleStates.accounts.error ??
            'Impossible de récupérer vos comptes personnels.'
          }
          onRetry={
            onRetryModule ? () => void onRetryModule('accounts') : undefined
          }
        />
      ) : (
        <HeroBalanceCard
          eyebrow="Solde disponible principal (XOF · devises séparées)"
          primaryBalance={maskAmount(formatMoney(primaryXofTotal, 'XOF'), hideBalances, 'XOF')}
          secondaryCurrencies={secondaryCurrencies}
          hideBalances={hideBalances}
          onToggleHide={onToggleHideBalances}
          rightBadge={`${accounts.filter((a) => a.status !== 'ARCHIVÉ').length} comptes actifs`}
          subMetrics={[
            {
              label: 'Revenus de la période',
              value: `+ ${maskAmount(formatMoney(xofStats.income, 'XOF'), hideBalances, 'XOF')}`,
              tone: 'positive',
            },
            {
              label: 'Dépenses de la période',
              value: `- ${maskAmount(formatMoney(xofStats.expense, 'XOF'), hideBalances, 'XOF')}`,
              tone: 'negative',
            },
            {
              label: 'Solde net mensuel',
              value: maskAmount(formatMoney(xofStats.net, 'XOF'), hideBalances, 'XOF'),
              tone: 'neutral',
            },
            {
              label: 'Épargne affectée',
              value: maskAmount(
                formatMoney(
                  savingsGoals.reduce((s, g) => s + g.currentAmount, 0),
                  'XOF'
                ),
                hideBalances,
                'XOF'
              ),
              tone: 'neutral',
            },
          ]}
        />
      )}

      {/* 4 Actions Rapides (PDF Page 8) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => onOpenModal('new_income')}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#21845B] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#21845B]/10 text-[#21845B] dark:text-[#55C99A] flex items-center justify-center shrink-0">
            <Plus className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              + Revenu
            </p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Encaissement</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('new_expense')}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#B9314F] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#B9314F]/10 text-[#B9314F] dark:text-[#F07891] flex items-center justify-center shrink-0">
            <ArrowUpRight className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Dépense
            </p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Sortie d’argent</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('new_transfer')}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#208AAE] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#208AAE]/10 text-[#176C89] dark:text-[#48A9C9] flex items-center justify-center shrink-0">
            <ArrowLeftRight className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Transfert
            </p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Entre comptes</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenModal('new_account')}
          className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 flex items-center gap-3.5 hover:border-[#172A3A] transition-colors text-left"
        >
          <span className="w-10 h-10 rounded-xl bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] flex items-center justify-center shrink-0">
            <Wallet className="w-4 h-4" />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Compte
            </p>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">Nouveau support</p>
          </div>
        </button>
      </div>

      <DualBarEvolutionChart
        title="Où va votre argent ? — Évolution sur 6 mois (XOF)"
        subtitle="Comparatif revenus encaissés vs dépenses validées (données indicatives)"
        data={evolutionData}
        hideBalances={hideBalances}
        formatValue={(n) => formatMoney(n, 'XOF')}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
          <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
            <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Transactions récentes
            </h2>
            <button
              type="button"
              onClick={() => onNavigateModule('transactions')}
              className="text-xs font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline"
            >
              Voir tout
            </button>
          </div>
          {moduleStates?.transactions.status === 'loading' ? (
            <div className="p-5">
              <ModuleLoadingState
                label="Synchronisation des transactions..."
                rows={3}
              />
            </div>
          ) : moduleStates?.transactions.status === 'error' ? (
            <div className="p-5">
              <ModuleErrorState
                title="Impossible de charger les transactions"
                message={
                  moduleStates.transactions.error ??
                  'Une erreur réseau est survenue lors du chargement du journal.'
                }
                onRetry={
                  onRetryModule
                    ? () => void onRetryModule('transactions')
                    : undefined
                }
              />
            </div>
          ) : transactions.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="Aucune transaction pour le moment"
                description="Ajoutez votre première opération pour commencer."
                actionLabel="Ajouter une opération"
                onAction={() => onOpenModal('new_transaction')}
              />
            </div>
          ) : (
            <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
              {transactions.slice(0, 6).map((tx) => (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => onSelectTransaction(tx)}
                  className="w-full text-left px-5 sm:px-6 py-3.5 hover:bg-slate-50/70 dark:hover:bg-[#1C2B3D]/50 transition-colors flex items-center justify-between gap-3.5"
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
                  <p
                    className={`font-display text-[13px] font-bold tabular-nums shrink-0 ${
                      tx.direction === 'CREDIT'
                        ? 'text-[#21845B] dark:text-[#55C99A]'
                        : 'text-[#172A3A] dark:text-[#F8FAFC]'
                    }`}
                  >
                    {tx.direction === 'CREDIT' ? '+' : '-'}{' '}
                    {maskAmount(formatMoney(tx.amount, tx.currency), hideBalances, tx.currency)}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-6">
          <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 sm:p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                Suivi des budgets
              </h2>
              <button
                type="button"
                onClick={() => onNavigateModule('budgets')}
                className="text-xs font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline"
              >
                Voir tout
              </button>
            </div>
            {personalBudgets.length === 0 ? (
              <div className="space-y-3">
                <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                  Aucun budget défini pour le moment.
                </p>
                <button
                  type="button"
                  onClick={onOpenBudgetModal}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Créer un budget
                </button>
              </div>
            ) : (
              <>
                {(() => {
                  const alertBudgets = personalBudgets.filter(
                    (b) =>
                      Math.round((b.spent / Math.max(1, b.allocated)) * 100) >=
                      b.alertThreshold
                  );
                  if (alertBudgets.length === 0) return null;
                  return (
                    <p className="text-xs text-[#B7791F] dark:text-[#E8B75D] mb-4">
                      Seuil d’alerte proche sur{' '}
                      {alertBudgets
                        .slice(0, 2)
                        .map((b) => b.name || b.category)
                        .join(' & ')}
                      .
                    </p>
                  );
                })()}
                <div className="space-y-4">
                  {personalBudgets.slice(0, 3).map((b) => {
                    const pct = Math.min(
                      100,
                      Math.round((b.spent / Math.max(1, b.allocated)) * 100)
                    );
                    return (
                      <div key={b.id}>
                        <div className="flex items-center justify-between text-xs mb-1.5">
                          <span className="font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                            {b.name || b.category}
                          </span>
                          <span className="tabular-nums text-[#667085] dark:text-[#AAB6C5]">
                            {pct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              pct >= b.alertThreshold
                                ? 'bg-[#B7791F] dark:bg-[#E8B75D]'
                                : 'bg-[#208AAE]'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1 tabular-nums">
                          {maskAmount(
                            formatMoney(b.spent, b.currency),
                            hideBalances,
                            b.currency
                          )}{' '}
                          sur{' '}
                          {maskAmount(
                            formatMoney(b.allocated, b.currency),
                            hideBalances,
                            b.currency
                          )}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F9EBE0] dark:bg-[#1C2B3D] p-5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                {savingsGoals[0]
                  ? 'Votre objectif d’épargne progresse'
                  : 'Objectif d’épargne'}
              </p>
              <button
                type="button"
                onClick={() => onNavigateModule('savings')}
                className="text-xs font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline"
              >
                Ouvrir
              </button>
            </div>
            {savingsGoals[0] ? (
              <>
                <p className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-1.5">
                  {savingsGoals[0].title}
                </p>
                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-0.5">
                  {savingsGoals[0].mode === 'VIRTUAL_ENVELOPE'
                    ? 'Enveloppe virtuelle (affectation interne)'
                    : `Compte réel : ${savingsGoals[0].linkedAccountName}`}
                </p>
                <p className="font-display text-lg font-bold text-[#176C89] dark:text-[#48A9C9] tabular-nums mt-2">
                  {maskAmount(
                    formatMoney(savingsGoals[0].currentAmount, savingsGoals[0].currency),
                    hideBalances,
                    savingsGoals[0].currency
                  )}
                </p>
                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-0.5 tabular-nums">
                  Cible :{' '}
                  {maskAmount(
                    formatMoney(savingsGoals[0].targetAmount, savingsGoals[0].currency),
                    hideBalances,
                    savingsGoals[0].currency
                  )}
                </p>
              </>
            ) : (
              <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-2">
                Aucun objectif d’épargne actif pour le moment.
              </p>
            )}
          </div>
        </div>
      </div>
    </>
  );
};

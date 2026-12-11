import React, { useMemo, useState } from 'react';
import type {
  AccountSyncProviderStatus,
  BudgetItem,
  FinancialAccount,
  MonthlyEvolutionPoint,
  PeriodFilter,
  PersonalModuleKey,
  PersonalSpace,
  ProjectBudget,
  SavingsGoal,
  TransactionEntry,
} from '../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../hooks/useWorkspaceController.ts';
import type { ModalKind } from './SpaceModals.tsx';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
} from './ui/FinancialComponents.tsx';
import {
  AccountDetailDrawer,
  TransactionDetailDrawer,
} from './DetailDrawers.tsx';
import {
  BudgetModal,
  SavingsGoalModal,
  SavingsModeSwitchDialog,
} from './ModuleActionModals.tsx';
import { GoalDetailDrawer } from './personal/GoalDetailDrawer.tsx';
import {
  computePersonalBudgetSummary,
  computePersonalCurrencySummary,
  computePersonalExpenseSlices,
  computePersonalXofStats,
  extractPersonalTransactionCategories,
  filterPersonalBudgets,
  filterPersonalTransactions,
  groupTransactionsByDate,
  type PersonalTxTab,
} from './personal/PersonalMetrics.ts';
import { PersonalAccountsSection } from './personal/PersonalAccountsSection.tsx';
import { PersonalBudgetsSection } from './personal/PersonalBudgetsSection.tsx';
import { PersonalOverviewSection } from './personal/PersonalOverviewSection.tsx';
import { PersonalReportsSection } from './personal/PersonalReportsSection.tsx';
import { PersonalSavingsSection } from './personal/PersonalSavingsSection.tsx';
import { PersonalTransactionsSection } from './personal/PersonalTransactionsSection.tsx';

interface PersonalViewsProps {
  activeModule: PersonalModuleKey;
  space: PersonalSpace | null;
  accounts: FinancialAccount[];
  transactions: TransactionEntry[];
  budgets: BudgetItem[];
  projectBudgets?: ProjectBudget[];
  savingsGoals: SavingsGoal[];
  syncProviders: AccountSyncProviderStatus[];
  evolutionData: MonthlyEvolutionPoint[];
  hideBalances: boolean;
  moduleStates?: ModuleLoadMap;
  creatingPersonalSpace?: boolean;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onToggleHideBalances: () => void;
  onCreatePersonalSpace: () => Promise<void>;
  onOpenModal: (modal: ModalKind) => void;
  onRequestCompensate: (tx: TransactionEntry) => void;
  onNavigateModule: (module: PersonalModuleKey) => void;
  onToggleArchiveAccount: (accountId: string) => Promise<void> | void;
  onAddBudget: (budget: Omit<BudgetItem, 'id' | 'spent'>) => Promise<void> | void;
  onAddSavingsGoal: (goal: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>) => Promise<void> | void;
  onAddSavingsContribution: (goalId: string, amount: number, note: string) => Promise<void> | void;
  onSwitchSavingsMode: (
    goalId: string,
    nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT',
    accountId?: string
  ) => Promise<void> | void;
}

export const PersonalViews: React.FC<PersonalViewsProps> = ({
  activeModule,
  space,
  accounts,
  transactions,
  budgets,
  savingsGoals,
  syncProviders,
  evolutionData,
  hideBalances,
  moduleStates,
  creatingPersonalSpace = false,
  onRetryModule,
  onToggleHideBalances,
  onCreatePersonalSpace,
  onOpenModal,
  onRequestCompensate,
  onNavigateModule,
  onToggleArchiveAccount,
  onAddBudget,
  onAddSavingsGoal,
  onAddSavingsContribution,
  onSwitchSavingsMode,
}) => {
  // Transaction filters retained in orchestrator for preserved parent useMemo filtering
  const [searchQuery, setSearchQuery] = useState('');
  const [currencyFilter, setCurrencyFilter] = useState<string>('ALL');
  const [txTab, setTxTab] = useState<PersonalTxTab>('ALL');
  const [accountFilter, setAccountFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [period, setPeriod] = useState<PeriodFilter>('MONTH');

  // Shared drawers & interactive modals
  const [selectedAccount, setSelectedAccount] = useState<FinancialAccount | null>(null);
  const [selectedTx, setSelectedTx] = useState<TransactionEntry | null>(null);
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [budgetPeriodTab, setBudgetPeriodTab] = useState<'Semaine' | 'Mois' | 'Année'>('Mois');
  const [savingsModalOpen, setSavingsModalOpen] = useState(false);
  const [selectedGoal, setSelectedGoal] = useState<SavingsGoal | null>(null);
  const [modeSwitchGoal, setModeSwitchGoal] = useState<SavingsGoal | null>(null);

  const { currencyTotals, primaryXofTotal, secondaryCurrencies } = useMemo(
    () => computePersonalCurrencySummary(accounts, hideBalances),
    [accounts, hideBalances]
  );

  const xofStats = useMemo(
    () => computePersonalXofStats(transactions),
    [transactions]
  );

  const categoriesList = useMemo(
    () => extractPersonalTransactionCategories(transactions),
    [transactions]
  );

  const filteredTransactions = useMemo(
    () =>
      filterPersonalTransactions(transactions, {
        searchQuery,
        currencyFilter,
        accountFilter,
        categoryFilter,
        txTab,
      }),
    [transactions, searchQuery, currencyFilter, accountFilter, categoryFilter, txTab]
  );

  const groupedTransactions = useMemo(
    () => groupTransactionsByDate(filteredTransactions),
    [filteredTransactions]
  );

  const expenseSlices = useMemo(
    () => computePersonalExpenseSlices(transactions),
    [transactions]
  );

  const personalBudgets = useMemo(
    () => filterPersonalBudgets(budgets),
    [budgets]
  );

  const budgetSummary = useMemo(
    () => computePersonalBudgetSummary(personalBudgets),
    [personalBudgets]
  );

  if (!space) {
    if (moduleStates?.spaces.status === 'loading') {
      return (
        <ModuleLoadingState
          label="Chargement de votre espace personnel..."
          rows={3}
        />
      );
    }
    if (moduleStates?.spaces.status === 'error') {
      return (
        <ModuleErrorState
          title="Impossible de charger votre espace personnel"
          message={
            moduleStates.spaces.error ??
            'Une erreur est survenue lors du chargement de votre espace personnel.'
          }
          onRetry={onRetryModule ? () => void onRetryModule('spaces') : undefined}
        />
      );
    }
    return (
      <EmptyState
        title="Activer votre espace personnel Nka Wari"
        description="Chaque utilisateur dispose d’un espace personnel unique pour centraliser ses comptes, budgets mensuels et objectifs d’épargne en XOF (FCFA)."
        actionLabel="Créer mon espace personnel"
        actionLoading={creatingPersonalSpace}
        onAction={() => void onCreatePersonalSpace()}
      />
    );
  }

  const liveSelectedAccount = selectedAccount
    ? accounts.find((a) => a.id === selectedAccount.id) ?? selectedAccount
    : null;
  const liveSelectedGoal = selectedGoal
    ? savingsGoals.find((g) => g.id === selectedGoal.id) ?? selectedGoal
    : null;

  return (
    <div className="space-y-6">
      {activeModule === 'overview' && (
        <PersonalOverviewSection
          spaceLabel={space.label}
          accounts={accounts}
          transactions={transactions}
          personalBudgets={personalBudgets}
          savingsGoals={savingsGoals}
          evolutionData={evolutionData}
          primaryXofTotal={primaryXofTotal}
          secondaryCurrencies={secondaryCurrencies}
          xofStats={xofStats}
          hideBalances={hideBalances}
          period={period}
          onPeriodChange={setPeriod}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onToggleHideBalances={onToggleHideBalances}
          onOpenModal={onOpenModal}
          onNavigateModule={onNavigateModule}
          onSelectTransaction={setSelectedTx}
          onOpenBudgetModal={() => setBudgetModalOpen(true)}
        />
      )}

      {activeModule === 'accounts' && (
        <PersonalAccountsSection
          accounts={accounts}
          syncProviders={syncProviders}
          hideBalances={hideBalances}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenModal={onOpenModal}
          onSelectAccount={setSelectedAccount}
        />
      )}

      {activeModule === 'transactions' && (
        <PersonalTransactionsSection
          accounts={accounts}
          allTransactions={transactions}
          groupedTransactions={groupedTransactions}
          categoriesList={categoriesList}
          xofStats={xofStats}
          hideBalances={hideBalances}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          currencyFilter={currencyFilter}
          onCurrencyFilterChange={setCurrencyFilter}
          txTab={txTab}
          onTxTabChange={setTxTab}
          accountFilter={accountFilter}
          onAccountFilterChange={setAccountFilter}
          categoryFilter={categoryFilter}
          onCategoryFilterChange={setCategoryFilter}
          filtersOpen={filtersOpen}
          onFiltersOpenChange={setFiltersOpen}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenModal={onOpenModal}
          onSelectTransaction={setSelectedTx}
          onRequestCompensate={onRequestCompensate}
        />
      )}

      {activeModule === 'budgets' && (
        <PersonalBudgetsSection
          personalBudgets={personalBudgets}
          budgetSummary={budgetSummary}
          hideBalances={hideBalances}
          budgetPeriodTab={budgetPeriodTab}
          onBudgetPeriodTabChange={setBudgetPeriodTab}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenBudgetModal={() => setBudgetModalOpen(true)}
        />
      )}

      {activeModule === 'savings' && (
        <PersonalSavingsSection
          savingsGoals={savingsGoals}
          hideBalances={hideBalances}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenSavingsModal={() => setSavingsModalOpen(true)}
          onSelectGoal={setSelectedGoal}
          onRequestSwitchMode={setModeSwitchGoal}
        />
      )}

      {activeModule === 'reports' && (
        <PersonalReportsSection
          evolutionData={evolutionData}
          expenseSlices={expenseSlices}
          currencyTotals={currencyTotals}
          hideBalances={hideBalances}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
        />
      )}

      {/* Goal Detail Drawer (Contributions & Historique, PDF Page 21) */}
      <GoalDetailDrawer
        goal={liveSelectedGoal}
        hideBalances={hideBalances}
        onClose={() => setSelectedGoal(null)}
        onAddContribution={onAddSavingsContribution}
      />

      {/* Drawers & Modals */}
      <AccountDetailDrawer
        account={liveSelectedAccount}
        transactions={transactions}
        hideBalances={hideBalances}
        onClose={() => setSelectedAccount(null)}
        onQuickAddTransaction={() => {
          setSelectedAccount(null);
          onOpenModal('new_transaction');
        }}
        onQuickTransfer={() => {
          setSelectedAccount(null);
          onOpenModal('new_transfer');
        }}
        onToggleArchive={onToggleArchiveAccount}
        onSelectTransaction={(tx) => {
          setSelectedAccount(null);
          setSelectedTx(tx);
        }}
      />

      <TransactionDetailDrawer
        transaction={selectedTx}
        allTransactions={transactions}
        hideBalances={hideBalances}
        onClose={() => setSelectedTx(null)}
        onRequestCompensate={onRequestCompensate}
      />

      <BudgetModal
        open={budgetModalOpen}
        onClose={() => setBudgetModalOpen(false)}
        defaultScope="PERSONAL"
        onSave={onAddBudget}
      />

      <SavingsGoalModal
        open={savingsModalOpen}
        onClose={() => setSavingsModalOpen(false)}
        accounts={accounts}
        onSave={onAddSavingsGoal}
      />

      <SavingsModeSwitchDialog
        goal={modeSwitchGoal}
        accounts={accounts}
        onClose={() => setModeSwitchGoal(null)}
        onConfirmSwitch={onSwitchSavingsMode}
      />
    </div>
  );
};

import React from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { PersonalModuleKey } from '../shared/types.ts';
import { PersonalViews } from '../components/PersonalViews.tsx';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import {
  getPersonalModulePath,
  isPersonalModuleKey,
  ROUTES,
} from '../routes/routes.config.ts';

export const PersonalSpaceLayout: React.FC = () => {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const {
    personalSpace,
    personalAccounts,
    personalTransactions,
    budgets,
    projectBudgets,
    savingsGoals,
    syncProviders,
    personalEvolutionData,
    hideBalances,
    toggleHideBalances,
    handleCreatePersonalSpace,
    creatingPersonalSpace,
    setModal,
    setPendingCompensationTx,
    handleToggleArchiveAccount,
    handleAddBudget,
    handleAddSavingsGoal,
    handleAddSavingsContribution,
    handleSwitchSavingsMode,
    moduleStates,
    retryModule,
  } = useWorkspaceContext();

  const segment = pathname.startsWith(ROUTES.PERSONAL.ROOT)
    ? pathname.slice(ROUTES.PERSONAL.ROOT.length).split('/').filter(Boolean)[0]
    : undefined;
  const activeModule: PersonalModuleKey = isPersonalModuleKey(segment)
    ? segment
    : 'overview';

  return (
    <>
      <PersonalViews
        activeModule={activeModule}
        space={personalSpace}
        accounts={personalAccounts}
        transactions={personalTransactions}
        budgets={budgets}
        projectBudgets={projectBudgets}
        savingsGoals={savingsGoals}
        syncProviders={syncProviders}
        evolutionData={personalEvolutionData}
        hideBalances={hideBalances}
        onToggleHideBalances={toggleHideBalances}
        onCreatePersonalSpace={async () => {
          await handleCreatePersonalSpace();
        }}
        creatingPersonalSpace={creatingPersonalSpace}
        onOpenModal={setModal}
        onRequestCompensate={setPendingCompensationTx}
        onNavigateModule={(mod) => navigate(getPersonalModulePath(mod))}
        onToggleArchiveAccount={handleToggleArchiveAccount}
        onAddBudget={handleAddBudget}
        onAddSavingsGoal={handleAddSavingsGoal}
        onAddSavingsContribution={handleAddSavingsContribution}
        onSwitchSavingsMode={handleSwitchSavingsMode}
        moduleStates={moduleStates}
        onRetryModule={retryModule}
      />
      <Outlet />
    </>
  );
};

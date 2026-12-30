import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import type { BusinessModuleKey, TransactionChannel } from '../shared/types.ts';
import { BusinessViews } from '../components/BusinessViews.tsx';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
} from '../components/ui/FinancialComponents.tsx';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import {
  computeBusinessEvolutionData,
  resolveBusinessWorkspaceById,
} from '../hooks/useWorkspaceController.ts';
import {
  getBusinessModulePath,
  isBusinessModuleKey,
  ROUTES,
} from '../routes/routes.config.ts';
import { AppError } from '../utils/errors.ts';

export const BusinessEntryRedirect: React.FC = () => {
  const {
    workspaceReady,
    moduleStates,
    retryModule,
    businessSpaces,
    selectedBusinessId,
    setModal,
  } = useWorkspaceContext();

  if (!workspaceReady || moduleStates.spaces.status === 'loading') {
    return (
      <ModuleLoadingState
        label="Chargement de vos espaces professionnels..."
        rows={3}
      />
    );
  }

  if (moduleStates.spaces.status === 'error') {
    return (
      <ModuleErrorState
        title="Impossible de charger vos espaces professionnels"
        message={
          moduleStates.spaces.error ?? 'Une erreur est survenue lors du chargement.'
        }
        onRetry={() => void retryModule('spaces')}
      />
    );
  }

  const targetBusiness =
    (selectedBusinessId
      ? businessSpaces.find((b) => b.id === selectedBusinessId)
      : undefined) ?? businessSpaces[0];

  if (targetBusiness) {
    return (
      <Navigate
        to={getBusinessModulePath(targetBusiness.id, 'overview')}
        replace
      />
    );
  }

  return (
    <EmptyState
      title="Aucun espace professionnel sélectionné"
      description="Créez votre premier espace professionnel pour gérer une ou plusieurs activités avec une séparation stricte des comptes, factures et écritures."
      actionLabel="Créer un espace professionnel"
      onAction={() => setModal('new_business')}
    />
  );
};

export const BusinessSpaceLayout: React.FC = () => {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const {
    workspaceReady,
    user,
    moduleStates,
    retryModule,
    businessSpaces,
    selectedBusinessId,
    setSelectedBusinessId,
    selectedActivityId,
    setSelectedActivityId,
    accounts,
    transactions,
    clients,
    quotes,
    invoices,
    payments,
    expenses,
    suppliers,
    recurringExpenses,
    projectBudgets,
    taxCalendar,
    reminderLogs,
    syncProviders,
    team,
    teamInvitations,
    teamErrorsByWorkspace,
    teamCapabilitiesByWorkspace,
    subscriptions,
    hideBalances,
    toggleHideBalances,
    setModal,
    setPendingCompensationTx,
    handleToggleArchiveAccount,
    handleAddContact,
    handleUpdateContactPipeline,
    handleConvertProspect,
    handleAddQuote,
    handleConvertQuoteToInvoice,
    handleCreateCreditNote,
    handleAddBusinessPayment,
    handleAddBusinessExpense,
    handleUpsertBusinessSupplier,
    handleArchiveBusinessSupplier,
    handleUpsertProjectBudget,
    handleAssignExpenseToProjectBudget,
    handleUpsertRecurringExpense,
    handleRecordRecurringExpense,
    handleCreateBusinessWorkspaceInvitation,
    handleRevokeBusinessWorkspaceInvitation,
    handleSetBusinessWorkspaceMemberStatus,
    handleSetBusinessWorkspaceMemberRole,
    handleSetBusinessActivityMemberRole,
    handleSetBusinessMemberPermissionOverrides,
    handlePayBusinessExpense,
    handleCancelBusinessExpense,
    handleApproveReminder,
  } = useWorkspaceContext();

  const resolvedBusiness = resolveBusinessWorkspaceById(businessSpaces, workspaceId);

  const rawActivityParam = searchParams.get('activity');
  const isActivityValidForBusiness = Boolean(
    resolvedBusiness &&
      rawActivityParam &&
      resolvedBusiness.activities.some((a) => a.id === rawActivityParam)
  );
  const effectiveActivityId: string | 'ALL' = isActivityValidForBusiness
    ? (rawActivityParam as string)
    : 'ALL';

  const latestActivityRef = useRef<string | 'ALL'>(effectiveActivityId);
  latestActivityRef.current = effectiveActivityId;

  // Ferme les modales/confirmations liées à l'ancien espace lors d'un changement de workspaceId
  useEffect(() => {
    setModal((prev) => (prev === 'new_business' ? prev : null));
    setPendingCompensationTx(null);
  }, [workspaceId, setModal, setPendingCompensationTx]);

  // Synchronise l'entreprise active avec le contrôleur sans jamais basculer sur un autre espace si introuvable
  useEffect(() => {
    if (resolvedBusiness && selectedBusinessId !== resolvedBusiness.id) {
      setSelectedBusinessId(resolvedBusiness.id);
    }
  }, [resolvedBusiness, selectedBusinessId, setSelectedBusinessId]);

  // Nettoie un paramètre ?activity= invalide ou issu d'une autre entreprise
  useEffect(() => {
    if (!resolvedBusiness) return;
    if (rawActivityParam !== null && !isActivityValidForBusiness) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('activity');
          return next;
        },
        { replace: true }
      );
    }
  }, [resolvedBusiness, rawActivityParam, isActivityValidForBusiness, setSearchParams]);

  // Synchronise le filtre d'activité du contrôleur avec l'URL
  useEffect(() => {
    if (!resolvedBusiness) return;
    if (selectedActivityId !== effectiveActivityId) {
      setSelectedActivityId(effectiveActivityId);
    }
  }, [resolvedBusiness, selectedActivityId, effectiveActivityId, setSelectedActivityId]);

  const handleSelectActivity = useCallback(
    (activityId: string | 'ALL') => {
      latestActivityRef.current = activityId;
      setSelectedActivityId(activityId);
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (activityId === 'ALL') {
          next.delete('activity');
        } else {
          next.set('activity', activityId);
        }
        return next;
      });
    },
    [setSearchParams, setSelectedActivityId]
  );

  const handleNavigateModule = useCallback(
    (mod: BusinessModuleKey) => {
      if (!resolvedBusiness) return;
      navigate(
        getBusinessModulePath(
          resolvedBusiness.id,
          mod,
          latestActivityRef.current
        )
      );
    },
    [navigate, resolvedBusiness]
  );

  const resolvedEvolutionData = useMemo(
    () =>
      computeBusinessEvolutionData(
        resolvedBusiness,
        transactions,
        effectiveActivityId
      ),
    [resolvedBusiness, transactions, effectiveActivityId]
  );

  const handleScopedAddBusinessPayment = useCallback(
    (payload: {
      invoiceRef: string;
      amount: number;
      fees: number;
      method: string;
      destinationAccount: string;
      status: 'Confirmé' | 'En attente';
    }) => {
      if (!resolvedBusiness) {
        throw new AppError('Espace professionnel introuvable ou inaccessible.', {
          code: 'VALIDATION',
        });
      }
      return handleAddBusinessPayment({
        ...payload,
        workspaceId: resolvedBusiness.id,
        activityId: effectiveActivityId,
      });
    },
    [effectiveActivityId, handleAddBusinessPayment, resolvedBusiness]
  );

  const handleScopedAddBusinessExpense = useCallback(
    (payload: {
      label: string;
      vendor: string;
      category: string;
      amount: number;
      currency?: 'XOF' | 'EUR' | 'USD';
      stage: 'Payée' | 'Dette fournisseur' | 'Engagée';
      channel: TransactionChannel;
      accountId?: string | null;
      idempotencyKey: string;
      projectBudgetId?: string | null;
      projectBudgetLineId?: string | null;
    }) => {
      if (!resolvedBusiness) {
        throw new AppError('Espace professionnel introuvable ou inaccessible.', {
          code: 'VALIDATION',
        });
      }
      return handleAddBusinessExpense({
        ...payload,
        workspaceId: resolvedBusiness.id,
        activityId: effectiveActivityId,
      });
    },
    [effectiveActivityId, handleAddBusinessExpense, resolvedBusiness]
  );

  if (!workspaceReady || moduleStates.spaces.status === 'loading') {
    return (
      <ModuleLoadingState
        label="Chargement de vos espaces professionnels..."
        rows={3}
      />
    );
  }

  if (moduleStates.spaces.status === 'error') {
    return (
      <ModuleErrorState
        title="Impossible de charger vos espaces professionnels"
        message={
          moduleStates.spaces.error ?? 'Une erreur est survenue lors du chargement.'
        }
        onRetry={() => void retryModule('spaces')}
      />
    );
  }

  // Sécurité stricte : un workspaceId inconnu ou inaccessible n'affiche jamais les données d'un autre espace
  if (!resolvedBusiness) {
    const fallbackBusiness = businessSpaces[0] ?? null;
    return (
      <div className="space-y-4">
        <EmptyState
          title="Espace professionnel introuvable ou inaccessible"
          description={`L’espace professionnel « ${workspaceId ?? ''} » n’existe pas ou n’est pas accessible avec la session actuelle.`}
          actionLabel={
            fallbackBusiness
              ? `Accéder à « ${fallbackBusiness.name} »`
              : 'Créer un espace professionnel'
          }
          onAction={() => {
            if (fallbackBusiness) {
              navigate(getBusinessModulePath(fallbackBusiness.id, 'overview'));
            } else {
              setModal('new_business');
            }
          }}
        />
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => navigate(ROUTES.PERSONAL.OVERVIEW)}
            className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
          >
            Revenir à l’espace personnel
          </button>
        </div>
      </div>
    );
  }

  const pathSegments = pathname
    .slice(ROUTES.BUSINESS.ROOT.length)
    .split('/')
    .filter(Boolean);
  const moduleSegment = pathSegments[1];
  const activeModule: BusinessModuleKey = isBusinessModuleKey(moduleSegment)
    ? moduleSegment
    : 'overview';

  return (
    <>
      <BusinessViews
        key={resolvedBusiness.id}
        activeModule={activeModule}
        business={resolvedBusiness}
        selectedActivityId={effectiveActivityId}
        onSelectActivity={handleSelectActivity}
        accounts={accounts}
        transactions={transactions}
        clients={clients}
        quotes={quotes}
        invoices={invoices}
        payments={payments}
        expenses={expenses}
        suppliers={suppliers}
        recurringExpenses={recurringExpenses}
        projectBudgets={projectBudgets}
        taxCalendar={taxCalendar}
        reminderLogs={reminderLogs}
        syncProviders={syncProviders}
        evolutionData={resolvedEvolutionData}
        team={team}
        teamInvitations={teamInvitations}
        teamError={teamErrorsByWorkspace[resolvedBusiness.id] ?? null}
        teamLoading={moduleStates.team.status === 'loading'}
        teamCapabilities={teamCapabilitiesByWorkspace[resolvedBusiness.id] ?? null}
        currentUserId={user?.uid ?? null}
        subscriptions={subscriptions}
        hideBalances={hideBalances}
        onToggleHideBalances={toggleHideBalances}
        onOpenModal={setModal}
        onRequestCompensate={setPendingCompensationTx}
        onToggleArchiveAccount={handleToggleArchiveAccount}
        onAddContact={handleAddContact}
        onUpdateContactPipeline={handleUpdateContactPipeline}
        onConvertProspect={handleConvertProspect}
        onAddQuote={handleAddQuote}
        onConvertQuoteToInvoice={handleConvertQuoteToInvoice}
        onCreateCreditNote={handleCreateCreditNote}
        onAddBusinessPayment={handleScopedAddBusinessPayment}
        onAddBusinessExpense={handleScopedAddBusinessExpense}
        onUpsertBusinessSupplier={handleUpsertBusinessSupplier}
        onArchiveBusinessSupplier={handleArchiveBusinessSupplier}
        onUpsertProjectBudget={handleUpsertProjectBudget}
        onAssignExpenseToProjectBudget={handleAssignExpenseToProjectBudget}
        onUpsertRecurringExpense={handleUpsertRecurringExpense}
        onRecordRecurringExpense={handleRecordRecurringExpense}
        onCreateBusinessWorkspaceInvitation={handleCreateBusinessWorkspaceInvitation}
        onRevokeBusinessWorkspaceInvitation={handleRevokeBusinessWorkspaceInvitation}
        onSetBusinessWorkspaceMemberStatus={handleSetBusinessWorkspaceMemberStatus}
        onSetBusinessWorkspaceMemberRole={handleSetBusinessWorkspaceMemberRole}
        onSetBusinessActivityMemberRole={handleSetBusinessActivityMemberRole}
        onSetBusinessMemberPermissionOverrides={handleSetBusinessMemberPermissionOverrides}
        onPayBusinessExpense={handlePayBusinessExpense}
        onCancelBusinessExpense={handleCancelBusinessExpense}
        onApproveReminder={handleApproveReminder}
        onNavigateModule={handleNavigateModule}
        moduleStates={moduleStates}
        onRetryModule={retryModule}
      />
      <Outlet />
    </>
  );
};

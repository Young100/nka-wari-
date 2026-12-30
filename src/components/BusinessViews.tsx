import React, { useEffect, useMemo, useState } from 'react';
import type {
  AccountSyncProviderStatus,
  Activity,
  BusinessModuleKey,
  BusinessPayment,
  BusinessSpace,
  ClientProspect,
  ExpenseItem,
  FinancialAccount,
  InvoiceItem,
  MonthlyEvolutionPoint,
  PeriodFilter,
  PipelineStatus,
  ProjectBudget,
  QuoteItem,
  RecurringExpenseTemplate,
  ReminderLogEntry,
  SubscriptionPlan,
  SupplierProfile,
  TaxCalendarItem,
  TeamMember,
  BusinessWorkspaceInvitation,
  BusinessTeamCapabilities,
  ActivityMemberRole,
  WorkspaceMemberRole,
  TransactionChannel,
  TransactionEntry,
} from '../shared/types.ts';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import type { ModuleLoadMap, WorkspaceModuleKey } from '../hooks/useWorkspaceController.ts';
import type { ModalKind } from './SpaceModals.tsx';
import type { BusinessSupplier, UpsertBusinessSupplierInput } from '../repositories/business-suppliers.repository.ts';
import type { UpsertProjectBudgetInput } from '../repositories/business-project-budgets.repository.ts';
import type { RecordRecurringExpenseResult, UpsertRecurringExpenseInput } from '../repositories/business-recurring-expenses.repository.ts';
import type { CreateBusinessWorkspaceInvitationInput, CreateBusinessWorkspaceInvitationResult } from '../repositories/business-team.repository.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
} from './ui/FinancialComponents.tsx';
import {
  AccountDetailDrawer,
  ContactDetailDrawer,
  InvoiceDetailDrawer,
  TransactionDetailDrawer,
} from './DetailDrawers.tsx';
import {
  BusinessExpenseModal,
  BusinessPaymentModal,
  ContactModal,
  QuoteWizardModal,
} from './ModuleActionModals.tsx';
import { ActivityScopeBanner } from './business/ActivityScopeBanner.tsx';
import { BusinessAccountingSection } from './business/BusinessAccountingSection.tsx';
import { BusinessAccountsSection } from './business/BusinessAccountsSection.tsx';
import { BusinessActivitiesSection } from './business/BusinessActivitiesSection.tsx';
import {
  BusinessClientsSection,
  type BusinessClientTab,
} from './business/BusinessClientsSection.tsx';
import {
  BusinessExpensesSection,
  type BusinessExpenseSubTab,
} from './business/BusinessExpensesSection.tsx';
import { BusinessInvoicesSection } from './business/BusinessInvoicesSection.tsx';
import { BusinessOverviewSection } from './business/BusinessOverviewSection.tsx';
import {
  BusinessPaymentsSection,
  type BusinessPaymentSubTab,
} from './business/BusinessPaymentsSection.tsx';
import { BusinessQuotesSection } from './business/BusinessQuotesSection.tsx';
import { BusinessSubscriptionsSection } from './business/BusinessSubscriptionsSection.tsx';
import { BusinessTeamSection } from './business/BusinessTeamSection.tsx';
import { BusinessTransactionsSection } from './business/BusinessTransactionsSection.tsx';
import {
  BusinessTreasurySection,
  type BusinessForecastScenario,
  type BusinessReportSubTab,
} from './business/BusinessTreasurySection.tsx';
import {
  buildBusinessTransactionsCsv,
  computeBilledTotalXof,
  computeBusinessCurrencySummary,
  computeBusinessExpenseCategorySlices,
  computeCollectedCashXof,
  computePaidExpensesXof,
  computePendingQuotesXof,
  computeSupplierDebtsXof,
  computeUnpaidReceivablesXof,
  filterOverdueInvoices,
  filterScopedAccounts,
  filterScopedClients,
  filterScopedExpenses,
  filterScopedInvoices,
  filterScopedPayments,
  filterScopedProjectBudgets,
  filterScopedQuotes,
  filterScopedTransactions,
} from './business/businessMetrics.ts';

interface BusinessViewsProps {
  activeModule: BusinessModuleKey;
  business: BusinessSpace | null;
  selectedActivityId: string | 'ALL';
  onSelectActivity: (activityId: string | 'ALL') => void;
  accounts: FinancialAccount[];
  transactions: TransactionEntry[];
  clients: ClientProspect[];
  quotes: QuoteItem[];
  invoices: InvoiceItem[];
  payments: BusinessPayment[];
  expenses: ExpenseItem[];
  suppliers: BusinessSupplier[];
  recurringExpenses: RecurringExpenseTemplate[];
  projectBudgets: ProjectBudget[];
  taxCalendar: TaxCalendarItem[];
  reminderLogs: ReminderLogEntry[];
  syncProviders: AccountSyncProviderStatus[];
  evolutionData: MonthlyEvolutionPoint[];
  team: TeamMember[];
  teamInvitations: BusinessWorkspaceInvitation[];
  teamError?: string | null;
  teamLoading?: boolean;
  teamCapabilities?: BusinessTeamCapabilities | null;
  currentUserId?: string | null;
  subscriptions: SubscriptionPlan[];
  hideBalances: boolean;
  onToggleHideBalances: () => void;
  onOpenModal: (modal: ModalKind) => void;
  onRequestCompensate: (tx: TransactionEntry) => void;
  onToggleArchiveAccount: (accountId: string) => Promise<void> | void;
  onAddContact: (contact: Omit<ClientProspect, 'id'>) => Promise<void> | void;
  onUpdateContactPipeline: (contactId: string, stage: PipelineStatus) => Promise<void> | void;
  onConvertProspect: (clientId: string) => Promise<void> | void;
  onAddQuote: (quote: Omit<QuoteItem, 'id'>) => Promise<void> | void;
  onConvertQuoteToInvoice: (quote: QuoteItem) => Promise<void> | void;
  onCreateCreditNote: (invoice: InvoiceItem) => Promise<void> | void;
  onAddBusinessPayment: (payload: {
    invoiceRef: string;
    amount: number;
    fees: number;
    method: string;
    destinationAccount: string;
    status: 'Confirmé' | 'En attente';
  }) => Promise<void> | void;
  onUpsertBusinessSupplier: (input: UpsertBusinessSupplierInput) => Promise<BusinessSupplier> | BusinessSupplier;
  onArchiveBusinessSupplier: (businessSpaceId: string, supplierId: string) => Promise<void> | void;
  onUpsertProjectBudget: (input: UpsertProjectBudgetInput) => Promise<ProjectBudget>;
  onAssignExpenseToProjectBudget: (expenseId: string, budgetId: string | null, lineId: string | null) => Promise<void>;
  onUpsertRecurringExpense: (input: UpsertRecurringExpenseInput) => Promise<RecurringExpenseTemplate>;
  onRecordRecurringExpense: (templateId: string) => Promise<RecordRecurringExpenseResult>;
  onCreateBusinessWorkspaceInvitation: (input: CreateBusinessWorkspaceInvitationInput) => Promise<CreateBusinessWorkspaceInvitationResult>;
  onRevokeBusinessWorkspaceInvitation: (workspaceId: string, invitationId: string) => Promise<void>;
  onSetBusinessWorkspaceMemberStatus: (workspaceId: string, userId: string, status: 'active' | 'suspended') => Promise<void>;
  onSetBusinessWorkspaceMemberRole: (workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>) => Promise<void>;
  onSetBusinessActivityMemberRole: (workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null) => Promise<void>;
  onSetBusinessMemberPermissionOverrides: (workspaceId: string, userId: string, activityId: string | null, overrides: Record<string, boolean>) => Promise<void>;
  onAddBusinessExpense: (payload: {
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
  }) => Promise<void> | void;
  onPayBusinessExpense: (expenseId: string, accountId: string, amount: number) => Promise<void> | void;
  onCancelBusinessExpense: (expenseId: string) => Promise<void> | void;
  onApproveReminder: (invoiceRef: string, stage: string) => Promise<void> | void;
  onNavigateModule: (module: BusinessModuleKey) => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const BusinessViews: React.FC<BusinessViewsProps> = ({
  activeModule,
  business,
  selectedActivityId,
  onSelectActivity,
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
  evolutionData,
  team,
  teamInvitations,
  teamError,
  teamLoading,
  teamCapabilities,
  currentUserId,
  subscriptions,
  hideBalances,
  onToggleHideBalances,
  onOpenModal,
  onRequestCompensate,
  onToggleArchiveAccount,
  onAddContact,
  onUpdateContactPipeline,
  onConvertProspect,
  onAddQuote,
  onConvertQuoteToInvoice,
  onCreateCreditNote,
  onAddBusinessPayment,
  onAddBusinessExpense,
  onUpsertBusinessSupplier,
  onArchiveBusinessSupplier,
  onUpsertProjectBudget,
  onAssignExpenseToProjectBudget,
  onUpsertRecurringExpense,
  onRecordRecurringExpense,
  onCreateBusinessWorkspaceInvitation,
  onRevokeBusinessWorkspaceInvitation,
  onSetBusinessWorkspaceMemberStatus,
  onSetBusinessWorkspaceMemberRole,
  onSetBusinessActivityMemberRole,
  onSetBusinessMemberPermissionOverrides,
  onPayBusinessExpense,
  onCancelBusinessExpense,
  onApproveReminder,
  onNavigateModule,
  moduleStates,
  onRetryModule,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [period, setPeriod] = useState<PeriodFilter>('MONTH');
  const [forecastScenario, setForecastScenario] = useState<BusinessForecastScenario>('Certain');
  const [delayTwoWeeks, setDelayTwoWeeks] = useState(false);

  // Sub-views & filters
  const [clientTab, setClientTab] = useState<BusinessClientTab>('ALL');
  const [quoteFilter, setQuoteFilter] = useState<string>('ALL');
  const [invoiceFilter, setInvoiceFilter] = useState<string>('ALL');
  const [paymentSubTab, setPaymentSubTab] = useState<BusinessPaymentSubTab>('payments');
  const [expenseSubTab, setExpenseSubTab] = useState<BusinessExpenseSubTab>('expenses');
  const [reportSubTab, setReportSubTab] = useState<BusinessReportSubTab>('overview');

  // Drawers & Modals
  const [selectedAccount, setSelectedAccount] = useState<FinancialAccount | null>(null);
  const [selectedTx, setSelectedTx] = useState<TransactionEntry | null>(null);
  const [selectedContact, setSelectedContact] = useState<ClientProspect | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceItem | null>(null);
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const [quoteModalOpen, setQuoteModalOpen] = useState(false);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const inlineAction = useAsyncAction({
    fallbackError: "Impossible d'effectuer cette opération.",
  });

  useEffect(() => {
    inlineAction.clearError();
  }, [activeModule, business?.id, inlineAction.clearError]);

  const runInlineAction = async (actionId: string, fn: () => Promise<void> | void) => {
    setBusyActionId(actionId);
    try {
      await inlineAction.run(async () => {
        await fn();
      });
    } finally {
      setBusyActionId((prev) => (prev === actionId ? null : prev));
    }
  };

  const activities: Activity[] = business?.activities ?? [];
  const defaultActivityId =
    selectedActivityId === 'ALL' ? activities[0]?.id ?? '' : selectedActivityId;

  const scopedAccounts = useMemo(
    () => filterScopedAccounts(accounts, business?.id, selectedActivityId),
    [accounts, business, selectedActivityId]
  );

  const scopedTransactions = useMemo(
    () => filterScopedTransactions(transactions, business?.id, selectedActivityId),
    [transactions, business, selectedActivityId]
  );

  const scopedClients = useMemo(
    () => filterScopedClients(clients, business?.id, selectedActivityId),
    [clients, business, selectedActivityId]
  );

  const scopedQuotes = useMemo(
    () => filterScopedQuotes(quotes, business?.id, selectedActivityId),
    [quotes, business, selectedActivityId]
  );

  const scopedInvoices = useMemo(
    () => filterScopedInvoices(invoices, business?.id, selectedActivityId),
    [invoices, business, selectedActivityId]
  );

  const scopedPayments = useMemo(
    () => filterScopedPayments(payments, business?.id, selectedActivityId),
    [payments, business, selectedActivityId]
  );

  const scopedExpenses = useMemo(
    () => filterScopedExpenses(expenses, business?.id, selectedActivityId),
    [expenses, business, selectedActivityId]
  );

  const workspaceExpenses = useMemo(
    () => filterScopedExpenses(expenses, business?.id, 'ALL'),
    [expenses, business]
  );

  const scopedSuppliers = useMemo(
    () => suppliers.filter((supplier) => supplier.businessSpaceId === business?.id && !supplier.archivedAt)
      .slice().sort((left, right) => left.name.localeCompare(right.name, 'fr')),
    [suppliers, business]
  );

  // L'aperçu conserve ses indicateurs historiques, calculés depuis les dépenses.
  const overviewSupplierProfiles = useMemo(() => {
    const grouped = new Map<string, SupplierProfile>();
    for (const expense of workspaceExpenses) {
      if (expense.stage === 'Engagée' || expense.stage === 'Prévue') continue;
      const identity = expense.supplierId || `legacy:${expense.businessSpaceId}:${expense.vendor.trim().toLowerCase()}`;
      const key = `${identity}:${expense.currency}`;
      const existing = grouped.get(key);
      const paid = expense.paidAmount ?? 0;
      if (existing) {
        existing.totalAmount += expense.amount;
        existing.paidAmount += paid;
        if (expense.dueDate && (!existing.dueDate || expense.dueDate < existing.dueDate)) existing.dueDate = expense.dueDate;
      } else {
        grouped.set(key, {
          id: key, businessSpaceId: expense.businessSpaceId, name: expense.vendor,
          category: expense.category, phone: '', city: '', invoiceRef: '',
          totalAmount: expense.amount, paidAmount: paid, dueDate: expense.dueDate ?? '',
          currency: expense.currency,
        });
      }
    }
    return [...grouped.values()].sort((left, right) =>
      (right.totalAmount - right.paidAmount) - (left.totalAmount - left.paidAmount));
  }, [workspaceExpenses]);

  const scopedRecurring = useMemo(
    () => recurringExpenses.filter((item) => item.businessSpaceId === business?.id
      && (selectedActivityId === 'ALL' || item.activityId === selectedActivityId)
      && item.status !== 'archived'),
    [recurringExpenses, business, selectedActivityId]
  );

  const scopedProjectBudgets = useMemo(
    () => filterScopedProjectBudgets(projectBudgets, business?.id, selectedActivityId),
    [projectBudgets, business, selectedActivityId]
  );

  const { currencyTotals, treasuryXof } = useMemo(
    () => computeBusinessCurrencySummary(scopedAccounts),
    [scopedAccounts]
  );

  const collectedCashXof = useMemo(
    () => computeCollectedCashXof(scopedTransactions),
    [scopedTransactions]
  );

  const paidExpensesXof = useMemo(
    () => computePaidExpensesXof(scopedTransactions),
    [scopedTransactions]
  );

  const billedTotalXof = useMemo(
    () => computeBilledTotalXof(scopedInvoices),
    [scopedInvoices]
  );

  const unpaidReceivablesXof = useMemo(
    () => computeUnpaidReceivablesXof(scopedInvoices),
    [scopedInvoices]
  );

  const overdueInvoices = useMemo(
    () => filterOverdueInvoices(scopedInvoices),
    [scopedInvoices]
  );

  const supplierDebtsXof = useMemo(
    () => computeSupplierDebtsXof(workspaceExpenses),
    [workspaceExpenses]
  );

  const pendingQuotesXof = useMemo(
    () => computePendingQuotesXof(scopedQuotes),
    [scopedQuotes]
  );

  const expenseCategorySlices = useMemo(
    () => computeBusinessExpenseCategorySlices(scopedExpenses),
    [scopedExpenses]
  );

  const handleExportCsv = () => {
    const csvContent = buildBusinessTransactionsCsv(scopedTransactions);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nka-wari-tresorerie-${business?.id ?? 'pro'}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (!business) {
    if (moduleStates?.spaces.status === 'loading') {
      return <ModuleLoadingState label="Chargement de vos espaces professionnels..." rows={3} />;
    }
    if (moduleStates?.spaces.status === 'error') {
      return (
        <ModuleErrorState
          title="Impossible de charger vos espaces professionnels"
          message={moduleStates.spaces.error ?? 'Une erreur est survenue lors du chargement.'}
          onRetry={onRetryModule ? () => void onRetryModule('spaces') : undefined}
        />
      );
    }
    return (
      <EmptyState
        title="Aucun espace professionnel sélectionné"
        description="Créez votre premier espace professionnel pour gérer une ou plusieurs activités avec une séparation stricte des comptes, factures et écritures."
        actionLabel="Créer un espace professionnel"
        onAction={() => onOpenModal('new_business')}
      />
    );
  }

  const liveSelectedAccount = selectedAccount
    ? accounts.find((a) => a.id === selectedAccount.id) ?? selectedAccount
    : null;
  const liveSelectedContact = selectedContact
    ? clients.find((c) => c.id === selectedContact.id) ?? selectedContact
    : null;
  const liveSelectedInvoice = selectedInvoice
    ? invoices.find((i) => i.id === selectedInvoice.id) ?? selectedInvoice
    : null;

  return (
    <div className="space-y-6">
      <ActivityScopeBanner
        activities={activities}
        selectedActivityId={selectedActivityId}
        onSelectActivity={onSelectActivity}
      />

      {inlineAction.error && (
        <div
          role="alert"
          className="rounded-xl border border-[#B9314F]/30 bg-[#B9314F]/10 px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-medium text-[#B9314F] dark:text-[#F07891]"
        >
          <span>{inlineAction.error}</span>
          <button
            type="button"
            onClick={inlineAction.clearError}
            className="text-[11px] font-semibold underline shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {/* 1. TABLEAU DE BORD PROFESSIONNEL (PDF Page 23) */}
      {activeModule === 'overview' && (
        <BusinessOverviewSection
          business={business}
          activities={activities}
          selectedActivityId={selectedActivityId}
          onSelectActivity={onSelectActivity}
          accounts={accounts}
          scopedAccounts={scopedAccounts}
          scopedTransactions={scopedTransactions}
          scopedInvoices={scopedInvoices}
          scopedQuotes={scopedQuotes}
          scopedSuppliers={overviewSupplierProfiles}
          evolutionData={evolutionData}
          treasuryXof={treasuryXof}
          collectedCashXof={collectedCashXof}
          paidExpensesXof={paidExpensesXof}
          billedTotalXof={billedTotalXof}
          unpaidReceivablesXof={unpaidReceivablesXof}
          overdueInvoices={overdueInvoices}
          supplierDebtsXof={supplierDebtsXof}
          hideBalances={hideBalances}
          onToggleHideBalances={onToggleHideBalances}
          period={period}
          onPeriodChange={setPeriod}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenModal={onOpenModal}
          onNavigateModule={onNavigateModule}
          onNavigateToSuppliers={() => {
            onNavigateModule('expenses');
            setExpenseSubTab('suppliers');
          }}
          onSelectTransaction={setSelectedTx}
          onOpenQuoteModal={() => setQuoteModalOpen(true)}
          onOpenExpenseModal={() => setExpenseModalOpen(true)}
          onOpenPaymentModal={() => setPaymentModalOpen(true)}
        />
      )}

      {/* 2. ACTIVITÉS */}
      {activeModule === 'activities' && (
        <BusinessActivitiesSection
          businessName={business.name}
          activities={activities}
          accounts={accounts}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenModal={onOpenModal}
          onSelectActivity={onSelectActivity}
          onNavigateModule={onNavigateModule}
        />
      )}

      {/* 3. COMPTES PRO + SYNC MOBILE MONEY */}
      {activeModule === 'accounts' && (
        <BusinessAccountsSection
          scopedAccounts={scopedAccounts}
          syncProviders={syncProviders}
          hideBalances={hideBalances}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenModal={onOpenModal}
          onSelectAccount={setSelectedAccount}
        />
      )}

      {/* 4. TRANSACTIONS PRO */}
      {activeModule === 'transactions' && (
        <BusinessTransactionsSection
          scopedTransactions={scopedTransactions}
          hideBalances={hideBalances}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenModal={onOpenModal}
          onSelectTransaction={setSelectedTx}
          onRequestCompensate={onRequestCompensate}
        />
      )}

      {/* 5. CLIENTS ET PROSPECTS + PIPELINE VISUEL 5 ÉTAPES (PDF Pages 24–27) */}
      {activeModule === 'clients' && (
        <BusinessClientsSection
          scopedClients={scopedClients}
          hideBalances={hideBalances}
          clientTab={clientTab}
          onClientTabChange={setClientTab}
          isActionLoading={inlineAction.loading}
          busyActionId={busyActionId}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenContactModal={() => setContactModalOpen(true)}
          onSelectContact={setSelectedContact}
          onConvertProspect={(clientId) =>
            void runInlineAction(`convert-client-${clientId}`, () =>
              onConvertProspect(clientId)
            )
          }
        />
      )}

      {/* 6. DEVIS 4 ÉTAPES (PDF Page 28) */}
      {activeModule === 'quotes' && (
        <BusinessQuotesSection
          business={business}
          scopedQuotes={scopedQuotes}
          pendingQuotesXof={pendingQuotesXof}
          hideBalances={hideBalances}
          quoteFilter={quoteFilter}
          onQuoteFilterChange={setQuoteFilter}
          isActionLoading={inlineAction.loading}
          busyActionId={busyActionId}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenQuoteModal={() => setQuoteModalOpen(true)}
          onConvertQuoteToInvoice={(quote) =>
            void runInlineAction(`convert-quote-${quote.id}`, () =>
              onConvertQuoteToInvoice(quote)
            )
          }
        />
      )}

      {/* 7. FACTURES + TIROIR MULTI-PAIEMENTS + AVOIRS (PDF Pages 29–30) */}
      {activeModule === 'invoices' && (
        <BusinessInvoicesSection
          scopedInvoices={scopedInvoices}
          billedTotalXof={billedTotalXof}
          unpaidReceivablesXof={unpaidReceivablesXof}
          overdueInvoices={overdueInvoices}
          hideBalances={hideBalances}
          invoiceFilter={invoiceFilter}
          onInvoiceFilterChange={setInvoiceFilter}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onSelectInvoice={setSelectedInvoice}
        />
      )}

      {/* 8. PAIEMENTS, MOYENS & RELANCES (PDF Pages 31–33) */}
      {activeModule === 'payments' && (
        <BusinessPaymentsSection
          business={business}
          scopedPayments={scopedPayments}
          overdueInvoices={overdueInvoices}
          reminderLogs={reminderLogs}
          hideBalances={hideBalances}
          paymentSubTab={paymentSubTab}
          onPaymentSubTabChange={setPaymentSubTab}
          isActionLoading={inlineAction.loading}
          busyActionId={busyActionId}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenPaymentModal={() => setPaymentModalOpen(true)}
          onApproveReminder={(actionId, invoiceRef, stage) =>
            void runInlineAction(actionId, () => onApproveReminder(invoiceRef, stage))
          }
        />
      )}

      {/* 9. DÉPENSES PRO, FOURNISSEURS & RÉCURRENTES (PDF Pages 34–36) */}
      {activeModule === 'expenses' && (
        <BusinessExpensesSection
          scopedExpenses={scopedExpenses}
          scopedAccounts={scopedAccounts}
          scopedSuppliers={scopedSuppliers}
          businessSpaceId={business.id}
          onUpsertSupplier={onUpsertBusinessSupplier}
          onArchiveSupplier={(supplierId) => onArchiveBusinessSupplier(business.id, supplierId)}
          scopedRecurring={scopedRecurring}
          onUpsertRecurringExpense={onUpsertRecurringExpense}
          onRecordRecurringExpense={onRecordRecurringExpense}
          scopedProjectBudgets={scopedProjectBudgets}
          activities={activities}
          selectedActivityId={selectedActivityId}
          defaultCurrency={business.primaryCurrency}
          onUpsertProjectBudget={onUpsertProjectBudget}
          onAssignExpenseToProjectBudget={(expenseId, budgetId, lineId) => runInlineAction(`budget-exp-${expenseId}`, () => onAssignExpenseToProjectBudget(expenseId, budgetId, lineId))}
          supplierDebtsXof={supplierDebtsXof}
          hideBalances={hideBalances}
          expenseSubTab={expenseSubTab}
          onExpenseSubTabChange={setExpenseSubTab}
          isActionLoading={inlineAction.loading}
          busyActionId={busyActionId}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
          onOpenExpenseModal={() => setExpenseModalOpen(true)}
          onPayExpense={(expenseId, accountId, amount) => void runInlineAction(`pay-exp-${expenseId}`, () => onPayBusinessExpense(expenseId, accountId, amount))}
          onCancelExpense={(expenseId) => void runInlineAction(`cancel-exp-${expenseId}`, () => onCancelBusinessExpense(expenseId))}
        />
      )}

      {/* 10. RAPPORTS ET TRÉSORERIE — 5 SOUS-VUES (PDF Pages 37–40) */}
      {activeModule === 'treasury' && (
        <BusinessTreasurySection
          evolutionData={evolutionData}
          treasuryXof={treasuryXof}
          collectedCashXof={collectedCashXof}
          paidExpensesXof={paidExpensesXof}
          billedTotalXof={billedTotalXof}
          unpaidReceivablesXof={unpaidReceivablesXof}
          pendingQuotesXof={pendingQuotesXof}
          supplierDebtsXof={supplierDebtsXof}
          overdueInvoices={overdueInvoices}
          expenseCategorySlices={expenseCategorySlices}
          scopedProjectBudgets={scopedProjectBudgets}
          hideBalances={hideBalances}
          reportSubTab={reportSubTab}
          onReportSubTabChange={setReportSubTab}
          forecastScenario={forecastScenario}
          onForecastScenarioChange={setForecastScenario}
          delayTwoWeeks={delayTwoWeeks}
          onDelayTwoWeeksChange={setDelayTwoWeeks}
          onExportCsv={handleExportCsv}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
        />
      )}

      {/* 11. COMPTABILITÉ ET FISCALITÉ BF (PDF Pages 41–42) */}
      {activeModule === 'accounting' && (
        <BusinessAccountingSection
          business={business}
          taxCalendar={taxCalendar}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
        />
      )}

      {/* 12. COLLABORATEURS ET PERMISSIONS (§7) */}
      {activeModule === 'team' && (
        <BusinessTeamSection
          businessId={business.id}
          activities={business.activities ?? []}
          team={team.filter((member) => member.businessSpaceId === business.id)}
          invitations={teamInvitations.filter((invitation) => invitation.businessSpaceId === business.id)}
          teamError={teamError ?? null}
          teamLoading={Boolean(teamLoading)}
          capabilities={teamCapabilities ?? null}
          currentUserId={currentUserId ?? null}
          onCreateInvitation={onCreateBusinessWorkspaceInvitation}
          onRevokeInvitation={onRevokeBusinessWorkspaceInvitation}
          onSetMemberStatus={onSetBusinessWorkspaceMemberStatus}
          onSetMemberRole={onSetBusinessWorkspaceMemberRole}
          onSetActivityRole={onSetBusinessActivityMemberRole}
          onSetPermissionOverrides={onSetBusinessMemberPermissionOverrides}
          onRetryModule={onRetryModule}
        />
      )}

      {/* 13. ABONNEMENTS (§8) */}
      {activeModule === 'subscriptions' && (
        <BusinessSubscriptionsSection
          businessId={business.id}
          subscriptions={subscriptions}
          hideBalances={hideBalances}
          moduleStates={moduleStates}
          onRetryModule={onRetryModule}
        />
      )}

      {/* Drawers & Action Modals */}
      <AccountDetailDrawer
        account={liveSelectedAccount}
        transactions={scopedTransactions}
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
        allTransactions={scopedTransactions}
        hideBalances={hideBalances}
        onClose={() => setSelectedTx(null)}
        onRequestCompensate={onRequestCompensate}
      />

      <ContactDetailDrawer
        contact={liveSelectedContact}
        quotes={scopedQuotes}
        invoices={scopedInvoices}
        payments={scopedPayments}
        hideBalances={hideBalances}
        onClose={() => setSelectedContact(null)}
        onUpdatePipeline={onUpdateContactPipeline}
        onConvertProspect={onConvertProspect}
        onCreateQuoteForContact={() => setQuoteModalOpen(true)}
      />

      <InvoiceDetailDrawer
        invoice={liveSelectedInvoice}
        business={business}
        payments={scopedPayments}
        hideBalances={hideBalances}
        onClose={() => setSelectedInvoice(null)}
        onRecordPayment={() => setPaymentModalOpen(true)}
        onCreateCreditNote={onCreateCreditNote}
      />

      <ContactModal
        open={contactModalOpen}
        onClose={() => setContactModalOpen(false)}
        businessSpaceId={business.id}
        activityId={defaultActivityId}
        onSave={onAddContact}
      />

      <QuoteWizardModal
        open={quoteModalOpen}
        onClose={() => setQuoteModalOpen(false)}
        businessSpaceId={business.id}
        activityId={defaultActivityId}
        clients={scopedClients}
        onSave={onAddQuote}
      />

      <BusinessPaymentModal
        open={paymentModalOpen}
        onClose={() => setPaymentModalOpen(false)}
        invoices={scopedInvoices}
        accounts={scopedAccounts}
        onSave={onAddBusinessPayment}
      />

      <BusinessExpenseModal
        open={expenseModalOpen}
        onClose={() => setExpenseModalOpen(false)}
        accounts={scopedAccounts}
        currency={business?.primaryCurrency ?? 'XOF'}
        availableCurrencies={Array.from(new Set([business?.primaryCurrency ?? 'XOF', ...scopedAccounts.map((account) => account.currency), ...scopedProjectBudgets.map((budget) => budget.currency)]))}
        activityId={defaultActivityId}
        projectBudgets={scopedProjectBudgets}
        onSave={onAddBusinessExpense}
      />
    </div>
  );
};


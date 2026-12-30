import type {
  Activity,
  BusinessSpace,
  FinancialAccount,
  PersonalSpace,
  TransactionEntry,
  WorkspaceOverviewDomain,
} from './domain.ts';
import type {
  CreateAccountDto,
  CreateActivityDto,
  CreateBusinessSpaceDto,
  CreateCompensationDto,
  CreatePersonalSpaceDto,
  CreateTransactionDto,
  CreateTransferDto,
  RawApiAccountDto,
  RawApiActivityDto,
  RawApiBusinessSpaceDto,
  RawApiCompensationResultDto,
  RawApiOverviewResponseDto,
  RawApiPersonalSpaceDto,
  RawApiTransactionDto,
  RawApiTransferResultDto,
  UpdateAccountDto,
} from './dto.ts';
import type {
  AccountDetailViewModel,
  TransactionDetailViewModel,
} from './view-models.ts';
import type { ReferenceCounterRegistry } from '../utils/references.ts';
import type { BusinessExpensesRepository } from '../repositories/business-expenses.repository.ts';
import type { BusinessSuppliersRepository } from '../repositories/business-suppliers.repository.ts';
import type { BusinessProjectBudgetsRepository } from '../repositories/business-project-budgets.repository.ts';
import type { BusinessRecurringExpensesRepository } from '../repositories/business-recurring-expenses.repository.ts';
import type { BusinessTeamRepository } from '../repositories/business-team.repository.ts';
import type {
  AppNotification,
  BudgetItem,
  BusinessPayment,
  ClientProspect,
  ExpenseItem,
  InvoiceItem,
  PipelineStatus,
  QuoteItem,
  ReminderLogEntry,
  SavingsContribution,
  SavingsGoal,
  SupplierProfile,
} from '../shared/types.ts';

export type DataSourceMode = 'DEMO' | 'AUTHENTICATED';

export type {
  RawApiAccountDto,
  RawApiActivityDto,
  RawApiBusinessSpaceDto,
  RawApiCompensationResultDto,
  RawApiOverviewResponseDto,
  RawApiPersonalSpaceDto,
  RawApiTransactionDto,
  RawApiTransferResultDto,
};

/* ---------- Contrats d'entrée des Repositories (alignés sur les DTO sortants) ---------- */

export type CreatePersonalSpaceInput = CreatePersonalSpaceDto;
export type CreateBusinessSpaceInput = CreateBusinessSpaceDto;
export type CreateActivityInput = CreateActivityDto;
export type CreateAccountInput = CreateAccountDto;
export type UpdateAccountInput = UpdateAccountDto;
export type CreateTransactionInput = CreateTransactionDto;
export type CreateTransferInput = CreateTransferDto;
export type CreateCompensationInput = CreateCompensationDto;

/* ---------- Contrats des Repositories ---------- */

export interface SpacesRepository {
  readonly mode: DataSourceMode;
  getOverview(): Promise<WorkspaceOverviewDomain>;
  getPersonalSpace(): Promise<PersonalSpace | null>;
  getBusinessSpaces(): Promise<BusinessSpace[]>;
  getActivities(businessSpaceId?: string): Promise<Activity[]>;
  createPersonalSpace(input?: CreatePersonalSpaceInput): Promise<PersonalSpace>;
  createBusinessSpace(input: CreateBusinessSpaceInput): Promise<BusinessSpace>;
  createActivity(input: CreateActivityInput): Promise<Activity>;
}

export interface AccountsRepositoryCapabilities {
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
  readonly canArchive: boolean;
  readonly limitationNote?: string;
}

export interface AccountsRepository {
  readonly mode: DataSourceMode;
  readonly capabilities: AccountsRepositoryCapabilities;
  getAccounts(): Promise<FinancialAccount[]>;
  getAccountDetail(accountId: string): Promise<AccountDetailViewModel | null>;
  createAccount(input: CreateAccountInput): Promise<FinancialAccount>;
  updateAccount(input: UpdateAccountInput): Promise<FinancialAccount>;
  toggleArchiveAccount(accountId: string): Promise<FinancialAccount>;
}

export interface LedgerRepositoryCapabilities {
  readonly canList: boolean;
  readonly canGetDetail: boolean;
  readonly canCreateTransaction: boolean;
  readonly canCreateTransfer: boolean;
  readonly canCreateCompensation: boolean;
  readonly limitationNote?: string;
}

export interface LedgerRepository {
  readonly mode: DataSourceMode;
  readonly capabilities: LedgerRepositoryCapabilities;
  getTransactions(): Promise<TransactionEntry[]>;
  getTransactionDetail(
    transactionId: string
  ): Promise<TransactionDetailViewModel | null>;
  createTransaction(input: CreateTransactionInput): Promise<TransactionEntry>;
  createTransfer(input: CreateTransferInput): Promise<RawApiTransferResultDto>;
  createCompensation(
    input: CreateCompensationInput
  ): Promise<RawApiCompensationResultDto>;
}

export interface OperationalSnapshot {
  budgets: BudgetItem[];
  savingsGoals: SavingsGoal[];
  clients: ClientProspect[];
  quotes: QuoteItem[];
  invoices: InvoiceItem[];
  payments: BusinessPayment[];
  expenses: ExpenseItem[];
  suppliers: SupplierProfile[];
  reminderLogs: ReminderLogEntry[];
  notifications: AppNotification[];
}

export interface OperationsRepository {
  loadOperationalSnapshot(): Promise<OperationalSnapshot>;
  addBudget(budget: Omit<BudgetItem, 'id' | 'spent'>): Promise<BudgetItem>;
  addSavingsGoal(
    goal: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>,
    initialCurrentAmount: number
  ): Promise<SavingsGoal>;
  addSavingsContribution(
    goalId: string,
    amount: number,
    note: string
  ): Promise<SavingsContribution>;
  switchSavingsMode(
    goalId: string,
    nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT',
    linkedAccountId?: string,
    linkedAccountName?: string
  ): Promise<void>;
  addContact(contact: Omit<ClientProspect, 'id'>): Promise<ClientProspect>;
  updateContactPipeline(
    contactId: string,
    stage: PipelineStatus,
    nextType: 'CLIENT' | 'PROSPECT'
  ): Promise<void>;
  addQuote(quote: Omit<QuoteItem, 'id'>): Promise<QuoteItem>;
  convertQuoteToInvoice(quote: QuoteItem): Promise<InvoiceItem>;
  createCreditNote(invoice: InvoiceItem): Promise<InvoiceItem>;
  addBusinessPayment(payment: BusinessPayment): Promise<BusinessPayment>;
  addBusinessExpense(expense: ExpenseItem): Promise<ExpenseItem>;
  paySupplierPartial(supplierId: string, nextPaidAmount: number): Promise<void>;
  approveReminder(params: {
    existingReminderId?: string;
    invoiceRef: string;
    clientName: string;
    stage: ReminderLogEntry['stage'];
    daysOverdue: number;
    channel?: ReminderLogEntry['channel'];
    loggedAt: string;
  }): Promise<ReminderLogEntry>;
  markNotificationsRead(notificationIds: string[]): Promise<void>;
}

export interface PersonalOperationsRepository {
  loadPersonalSnapshot(): Promise<{ budgets: BudgetItem[]; savingsGoals: SavingsGoal[] }>;
  addBudget(budget: Omit<BudgetItem, 'id' | 'spent'>): Promise<BudgetItem>;
  addSavingsGoal(goal: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>, initialCurrentAmount: number): Promise<SavingsGoal>;
  addSavingsContribution(goalId: string, amount: number, note: string): Promise<SavingsContribution>;
  switchSavingsMode(goalId: string, nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT', linkedAccountId?: string, linkedAccountName?: string): Promise<void>;
}

export interface WorkspaceRepositories {
  readonly mode: DataSourceMode;
  readonly spaces: SpacesRepository;
  readonly accounts: AccountsRepository;
  readonly ledger: LedgerRepository;
  readonly expenses: BusinessExpensesRepository;
  readonly suppliers: BusinessSuppliersRepository;
  readonly projectBudgets: BusinessProjectBudgetsRepository;
  readonly recurringExpenses: BusinessRecurringExpensesRepository;
  readonly team: BusinessTeamRepository;
  readonly operations?: OperationsRepository;
  readonly personalOperations?: PersonalOperationsRepository;
}

export interface DemoWorkspaceStore {
  personalSpace: PersonalSpace | null;
  businessSpaces: BusinessSpace[];
  accounts: FinancialAccount[];
  transactions: TransactionEntry[];
  expenses: ExpenseItem[];
  referenceCounters: ReferenceCounterRegistry;
  reset(): void;
}

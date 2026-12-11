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

export interface WorkspaceRepositories {
  readonly mode: DataSourceMode;
  readonly spaces: SpacesRepository;
  readonly accounts: AccountsRepository;
  readonly ledger: LedgerRepository;
}

export interface DemoWorkspaceStore {
  personalSpace: PersonalSpace | null;
  businessSpaces: BusinessSpace[];
  accounts: FinancialAccount[];
  transactions: TransactionEntry[];
  referenceCounters: ReferenceCounterRegistry;
  reset(): void;
}

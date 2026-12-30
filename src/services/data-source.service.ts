import { AuthenticatedPersonalOperationsRepository } from '../repositories/personal-operations.repository.ts';
import {
  AuthenticatedAccountsRepository,
  DemoAccountsRepository,
} from '../repositories/accounts.repository.ts';
import {
  AuthenticatedLedgerRepository,
  DemoLedgerRepository,
} from '../repositories/ledger.repository.ts';
import { AuthenticatedBusinessExpensesRepository, DemoBusinessExpensesRepository } from '../repositories/business-expenses.repository.ts';
import { AuthenticatedBusinessSuppliersRepository, DemoBusinessSuppliersRepository } from '../repositories/business-suppliers.repository.ts';
import { AuthenticatedBusinessProjectBudgetsRepository, DemoBusinessProjectBudgetsRepository } from '../repositories/business-project-budgets.repository.ts';
import { AuthenticatedBusinessRecurringExpensesRepository, DemoBusinessRecurringExpensesRepository } from '../repositories/business-recurring-expenses.repository.ts';
import { AuthenticatedBusinessTeamRepository, DemoBusinessTeamRepository } from '../repositories/business-team.repository.ts';
import {
  AuthenticatedSpacesRepository,
  DemoSpacesRepository,
} from '../repositories/spaces.repository.ts';
import {
  DEMO_ACCOUNTS,
  DEMO_EXPENSES,
  DEMO_BUSINESS_SPACES,
  DEMO_INVOICES,
  DEMO_PAYMENTS,
  DEMO_PERSONAL_SPACE,
  DEMO_QUOTES,
  DEMO_TRANSACTIONS,
  DEMO_SUPPLIERS,
  DEMO_PROJECT_BUDGETS,
  DEMO_RECURRING_EXPENSES,
  DEMO_TEAM,
} from '../shared/demoData.ts';
import type {
  DataSourceMode,
  DemoWorkspaceStore,
  WorkspaceRepositories,
} from '../types/repositories.ts';
import {
  backfillDemoTransactionReferences,
  createReferenceCounterRegistry,
} from '../utils/references.ts';
import { createApiService, type AuthTokenProvider } from './api.service.ts';

function cloneDemoBaseline(): Pick<
  DemoWorkspaceStore,
  | 'personalSpace'
  | 'businessSpaces'
  | 'accounts'
  | 'transactions'
  | 'expenses'
  | 'referenceCounters'
> {
  const referenceCounters = createReferenceCounterRegistry();
  const personalSpace = { ...DEMO_PERSONAL_SPACE };
  const businessSpaces = DEMO_BUSINESS_SPACES.map((b) => ({
    ...b,
    activities: b.activities.map((a) => ({ ...a })),
  }));
  const accounts = DEMO_ACCOUNTS.map((a) => ({ ...a }));
  const transactions = backfillDemoTransactionReferences(
    DEMO_TRANSACTIONS,
    personalSpace.id,
    referenceCounters
  );

  for (const biz of businessSpaces) {
    referenceCounters.seedActivityCodes(biz.id, biz.activities);
  }
  for (const quote of DEMO_QUOTES) {
    referenceCounters.seedDocumentReference(
      { kind: 'BUSINESS', spaceId: quote.businessSpaceId },
      quote.reference
    );
  }
  for (const inv of DEMO_INVOICES) {
    referenceCounters.seedDocumentReference(
      { kind: 'BUSINESS', spaceId: inv.businessSpaceId },
      inv.reference
    );
  }
  for (const pay of DEMO_PAYMENTS) {
    referenceCounters.seedDocumentReference(
      { kind: 'BUSINESS', spaceId: pay.businessSpaceId },
      pay.referenceCode
    );
  }

  return {
    personalSpace,
    businessSpaces,
    accounts,
    transactions,
    expenses: DEMO_EXPENSES.map((expense) => ({ ...expense })),
    referenceCounters,
  };
}

export function createDemoWorkspaceStore(): DemoWorkspaceStore {
  const initial = cloneDemoBaseline();
  const store: DemoWorkspaceStore = {
    personalSpace: initial.personalSpace,
    businessSpaces: initial.businessSpaces,
    accounts: initial.accounts,
    transactions: initial.transactions,
    expenses: initial.expenses,
    referenceCounters: initial.referenceCounters,
    reset() {
      const fresh = cloneDemoBaseline();
      store.personalSpace = fresh.personalSpace;
      store.businessSpaces = fresh.businessSpaces;
      store.accounts = fresh.accounts;
      store.transactions = fresh.transactions;
      store.expenses = fresh.expenses;
      store.referenceCounters = fresh.referenceCounters;
    },
  };
  return store;
}

export function resolveDataSourceMode(
  user: { uid?: string | null } | null | undefined
): DataSourceMode {
  return user || !import.meta.env.DEV ? 'AUTHENTICATED' : 'DEMO';
}

export interface CreateWorkspaceRepositoriesOptions {
  mode: DataSourceMode;
  getAuthToken: AuthTokenProvider;
  demoStore?: DemoWorkspaceStore;
  user?: {
    uid: string;
    email?: string | null;
    displayName?: string | null;
  } | null;
}

/**
 * Sélectionne strictement l'adaptateur DEMO ou AUTHENTICATED sans jamais mélanger les sources.
 */
export function createWorkspaceRepositories(
  options: CreateWorkspaceRepositoriesOptions
): WorkspaceRepositories {
  if (options.mode === 'DEMO') {
    const store = options.demoStore ?? createDemoWorkspaceStore();
    const expenses = new DemoBusinessExpensesRepository(store);
    return {
      mode: 'DEMO',
      spaces: new DemoSpacesRepository(store),
      accounts: new DemoAccountsRepository(store),
      ledger: new DemoLedgerRepository(store),
      expenses,
      suppliers: new DemoBusinessSuppliersRepository(DEMO_SUPPLIERS),
      projectBudgets: new DemoBusinessProjectBudgetsRepository(DEMO_PROJECT_BUDGETS),
      recurringExpenses: new DemoBusinessRecurringExpensesRepository(DEMO_RECURRING_EXPENSES, expenses),
      team: new DemoBusinessTeamRepository(DEMO_TEAM),
    };
  }

  const api = createApiService(options.getAuthToken);
  const spaces = new AuthenticatedSpacesRepository(api);
  return {
    mode: 'AUTHENTICATED',
    spaces,
    personalOperations: new AuthenticatedPersonalOperationsRepository(api, async () => (await spaces.getPersonalSpace())?.id ?? null),
    accounts: new AuthenticatedAccountsRepository(api),
    ledger: new AuthenticatedLedgerRepository(api),
    expenses: new AuthenticatedBusinessExpensesRepository(api),
    suppliers: new AuthenticatedBusinessSuppliersRepository(api),
    projectBudgets: new AuthenticatedBusinessProjectBudgetsRepository(api),
    recurringExpenses: new AuthenticatedBusinessRecurringExpensesRepository(api),
    team: new AuthenticatedBusinessTeamRepository(api),
  };
}

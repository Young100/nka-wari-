import {
  AuthenticatedAccountsRepository,
  DemoAccountsRepository,
} from '../repositories/accounts.repository.ts';
import {
  AuthenticatedLedgerRepository,
  DemoLedgerRepository,
} from '../repositories/ledger.repository.ts';
import {
  AuthenticatedSpacesRepository,
  DemoSpacesRepository,
} from '../repositories/spaces.repository.ts';
import {
  DEMO_ACCOUNTS,
  DEMO_BUSINESS_SPACES,
  DEMO_INVOICES,
  DEMO_PAYMENTS,
  DEMO_PERSONAL_SPACE,
  DEMO_QUOTES,
  DEMO_TRANSACTIONS,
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
import { db, isFirebaseConfigured } from '../lib/firebase.ts';
import { FirestoreAccountsRepository } from '../repositories/firestore/firestore-accounts.repository.ts';
import { FirestoreLedgerRepository } from '../repositories/firestore/firestore-ledger.repository.ts';
import { FirestoreOperationsRepository } from '../repositories/firestore/firestore-operations.repository.ts';
import { FirestoreSpacesRepository } from '../repositories/firestore/firestore-spaces.repository.ts';
import { createApiService, type AuthTokenProvider } from './api.service.ts';

function cloneDemoBaseline(): Pick<
  DemoWorkspaceStore,
  | 'personalSpace'
  | 'businessSpaces'
  | 'accounts'
  | 'transactions'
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
    referenceCounters: initial.referenceCounters,
    reset() {
      const fresh = cloneDemoBaseline();
      store.personalSpace = fresh.personalSpace;
      store.businessSpaces = fresh.businessSpaces;
      store.accounts = fresh.accounts;
      store.transactions = fresh.transactions;
      store.referenceCounters = fresh.referenceCounters;
    },
  };
  return store;
}

export function resolveDataSourceMode(
  user: { uid?: string | null } | null | undefined
): DataSourceMode {
  return user ? 'AUTHENTICATED' : 'DEMO';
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
    return {
      mode: 'DEMO',
      spaces: new DemoSpacesRepository(store),
      accounts: new DemoAccountsRepository(store),
      ledger: new DemoLedgerRepository(store),
    };
  }

  if (options.user?.uid && isFirebaseConfigured && db) {
    return {
      mode: 'AUTHENTICATED',
      spaces: new FirestoreSpacesRepository(options.user),
      accounts: new FirestoreAccountsRepository({ uid: options.user.uid }),
      ledger: new FirestoreLedgerRepository({ uid: options.user.uid }),
      operations: new FirestoreOperationsRepository({ uid: options.user.uid }),
    };
  }

  const api = createApiService(options.getAuthToken);
  return {
    mode: 'AUTHENTICATED',
    spaces: new AuthenticatedSpacesRepository(api),
    accounts: new AuthenticatedAccountsRepository(api),
    ledger: new AuthenticatedLedgerRepository(api),
  };
}

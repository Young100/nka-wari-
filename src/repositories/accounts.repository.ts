import {
  mapRawAccountsToDomain,
  mapRawAccountToDomain,
  recomputeAccountBalances,
  toAccountDetailView,
} from '../mappers/accounts.mapper.ts';
import type { ApiService } from '../services/api.service.ts';
import type { FinancialAccount, TransactionEntry } from '../types/domain.ts';
import type {
  AccountsRepository,
  AccountsRepositoryCapabilities,
  CreateAccountInput,
  DemoWorkspaceStore,
  RawApiAccountDto,
  RawApiOverviewResponseDto,
  UpdateAccountInput,
} from '../types/repositories.ts';
import type { AccountDetailViewModel } from '../types/view-models.ts';
import { AppError } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';
import {
  resolveSpaceScopeKey,
  resolveTransactionCounterScope,
} from '../utils/references.ts';

export class DemoAccountsRepository implements AccountsRepository {
  readonly mode = 'DEMO' as const;
  readonly capabilities: AccountsRepositoryCapabilities = {
    canCreate: true,
    canUpdate: true,
    canArchive: true,
  };

  private readonly store: DemoWorkspaceStore;

  constructor(store: DemoWorkspaceStore) {
    this.store = store;
  }

  async getAccounts(): Promise<FinancialAccount[]> {
    return this.store.accounts.map((a) => ({ ...a }));
  }

  async getAccountDetail(
    accountId: string
  ): Promise<AccountDetailViewModel | null> {
    const found = this.store.accounts.find((a) => a.id === accountId);
    return found ? toAccountDetailView({ ...found }) : null;
  }

  async createAccount(input: CreateAccountInput): Promise<FinancialAccount> {
    const accId = createTechnicalId('acc');
    const newAcc: FinancialAccount = {
      id: accId,
      spaceType: input.spaceType,
      businessSpaceId:
        input.spaceType === 'BUSINESS' ? input.businessSpaceId ?? null : null,
      activityId: input.spaceType === 'BUSINESS' ? input.activityId ?? null : null,
      name: input.name.trim(),
      accountKind: input.accountKind,
      providerName: input.providerName?.trim() || null,
      currency: input.currency,
      computedBalance: input.openingBalance,
      status: 'ACTIF',
    };

    let nextTxs = this.store.transactions;
    if (input.openingBalance > 0) {
      const occurredAt = new Date().toISOString();
      const txScope = resolveTransactionCounterScope(
        {
          spaceType: input.spaceType,
          businessSpaceId:
            input.spaceType === 'BUSINESS' ? input.businessSpaceId ?? null : null,
        },
        this.store.personalSpace?.id
      );
      const scopeKey = resolveSpaceScopeKey(txScope);
      const existingRefs = this.store.transactions
        .filter(
          (t) =>
            resolveSpaceScopeKey(
              resolveTransactionCounterScope(t, this.store.personalSpace?.id)
            ) === scopeKey
        )
        .map((t) => t.referenceCode);
      const nwReference = this.store.referenceCounters.allocateNext(
        txScope,
        'NW',
        occurredAt,
        existingRefs
      );

      const openingTx: TransactionEntry = {
        id: createTechnicalId('tx-open'),
        referenceCode: nwReference,
        accountId: accId,
        accountName: newAcc.name,
        spaceType: input.spaceType,
        businessSpaceId:
          input.spaceType === 'BUSINESS' ? input.businessSpaceId ?? null : null,
        activityId: input.spaceType === 'BUSINESS' ? input.activityId ?? null : null,
        direction: 'CREDIT',
        entryKind: 'OPENING_BALANCE',
        amount: input.openingBalance,
        currency: input.currency,
        category: 'Solde initial',
        label: `Solde initial — ${newAcc.name}`,
        channel: 'MANUAL',
        status: 'VALIDATED',
        origin: 'Ouverture de compte',
        reconciled: true,
        occurredAt,
      };
      nextTxs = [openingTx, ...this.store.transactions];
      this.store.transactions = nextTxs;
    }

    const updatedAccounts = recomputeAccountBalances(
      [...this.store.accounts, newAcc],
      nextTxs
    );
    this.store.accounts = updatedAccounts;
    const created = updatedAccounts.find((a) => a.id === accId) ?? newAcc;
    return { ...created };
  }

  async updateAccount(input: UpdateAccountInput): Promise<FinancialAccount> {
    const target = this.store.accounts.find((a) => a.id === input.accountId);
    if (!target) {
      throw new AppError('Compte introuvable.', { code: 'NOT_FOUND' });
    }
    const updated: FinancialAccount = {
      ...target,
      name:
        input.name && input.name.trim().length > 0 ? input.name.trim() : target.name,
      providerName:
        input.providerName !== undefined
          ? input.providerName?.trim() || null
          : target.providerName,
    };
    this.store.accounts = this.store.accounts.map((a) =>
      a.id === input.accountId ? updated : a
    );
    return { ...updated };
  }

  async toggleArchiveAccount(accountId: string): Promise<FinancialAccount> {
    const target = this.store.accounts.find((a) => a.id === accountId);
    if (!target) {
      throw new AppError('Compte introuvable.', { code: 'NOT_FOUND' });
    }
    const nextStatus = target.status === 'ARCHIVÉ' ? 'ACTIF' : 'ARCHIVÉ';
    const updated: FinancialAccount = { ...target, status: nextStatus };
    this.store.accounts = this.store.accounts.map((a) =>
      a.id === accountId ? updated : a
    );
    return { ...updated };
  }
}

export class AuthenticatedAccountsRepository implements AccountsRepository {
  readonly mode = 'AUTHENTICATED' as const;
  readonly capabilities: AccountsRepositoryCapabilities = {
    canCreate: true,
    canUpdate: false,
    canArchive: false,
    limitationNote:
      'Le backend Express expose GET /api/spaces/overview et POST /api/ledger/accounts ; la modification et l’archivage persistants de compte côté serveur ne sont pas encore pris en charge.',
  };

  private readonly api: ApiService;

  constructor(api: ApiService) {
    this.api = api;
  }

  async getAccounts(): Promise<FinancialAccount[]> {
    const overview = await this.api.get<RawApiOverviewResponseDto>(
      '/api/spaces/overview',
      'Impossible de charger vos comptes financiers.'
    );
    return mapRawAccountsToDomain(overview.accounts ?? []);
  }

  async getAccountDetail(
    accountId: string
  ): Promise<AccountDetailViewModel | null> {
    // Limite documentée : aucun endpoint unitaire GET /api/ledger/accounts/:id n'existe dans le backend actuel.
    const accounts = await this.getAccounts();
    const found = accounts.find((a) => a.id === accountId);
    return found ? toAccountDetailView(found) : null;
  }

  async createAccount(input: CreateAccountInput): Promise<FinancialAccount> {
    const raw = await this.api.post<RawApiAccountDto>(
      '/api/ledger/accounts',
      {
        name: input.name,
        accountKind: input.accountKind,
        providerName: input.providerName,
        currency: input.currency,
        openingBalance: input.openingBalance,
        spaceType: input.spaceType,
        personalSpaceId: input.spaceType === 'PERSONAL' ? input.personalSpaceId ?? null : null,
        businessSpaceId: input.spaceType === 'BUSINESS' ? input.businessSpaceId ?? null : null,
        activityId: input.spaceType === 'BUSINESS' ? input.activityId ?? null : null,
      },
      'Erreur lors de l’ouverture du compte.'
    );
    return mapRawAccountToDomain(raw);
  }

  async updateAccount(_input: UpdateAccountInput): Promise<FinancialAccount> {
    throw new AppError(
      'La modification d’un compte côté serveur n’est pas encore prise en charge par l’API actuelle.',
      { code: 'VALIDATION', retryable: false }
    );
  }

  async toggleArchiveAccount(_accountId: string): Promise<FinancialAccount> {
    throw new AppError(
      'L’archivage persistant d’un compte côté serveur n’est pas encore pris en charge par l’API actuelle.',
      { code: 'VALIDATION', retryable: false }
    );
  }
}

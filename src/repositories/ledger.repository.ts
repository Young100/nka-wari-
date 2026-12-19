import { recomputeAccountBalances } from '../mappers/accounts.mapper.ts';
import {
  mapRawTransactionsToDomain,
  mapRawTransactionToDomain,
  toTransactionDetailView,
} from '../mappers/ledger.mapper.ts';
import type { ApiService } from '../services/api.service.ts';
import type { TransactionEntry } from '../types/domain.ts';
import type {
  CreateCompensationInput,
  CreateTransactionInput,
  CreateTransferInput,
  DemoWorkspaceStore,
  LedgerRepository,
  LedgerRepositoryCapabilities,
  RawApiTransactionDto,
  RawApiTransferResultDto,
} from '../types/repositories.ts';
import type { TransactionDetailViewModel } from '../types/view-models.ts';
import { AppError } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';
import {
  resolveSpaceScopeKey,
  resolveTransactionCounterScope,
} from '../utils/references.ts';

export class DemoLedgerRepository implements LedgerRepository {
  readonly mode = 'DEMO' as const;
  readonly capabilities: LedgerRepositoryCapabilities = {
    canList: true,
    canGetDetail: true,
    canCreateTransaction: true,
    canCreateTransfer: true,
    canCreateCompensation: true,
  };

  private readonly store: DemoWorkspaceStore;

  constructor(store: DemoWorkspaceStore) {
    this.store = store;
  }

  async getTransactions(): Promise<TransactionEntry[]> {
    return this.store.transactions.map((t) => ({ ...t }));
  }

  async getTransactionDetail(
    transactionId: string
  ): Promise<TransactionDetailViewModel | null> {
    const found = this.store.transactions.find((t) => t.id === transactionId);
    return found ? toTransactionDetailView({ ...found }) : null;
  }

  async createTransaction(input: CreateTransactionInput): Promise<TransactionEntry> {
    const acc = this.store.accounts.find((a) => a.id === input.accountId);
    if (!acc) {
      throw new AppError('Compte introuvable.', { code: 'VALIDATION' });
    }

    const isoDate = input.occurredAt
      ? new Date(
          input.occurredAt.includes('T')
            ? input.occurredAt
            : `${input.occurredAt}T12:00:00Z`
        ).toISOString()
      : new Date().toISOString();

    const txScope = resolveTransactionCounterScope(
      { spaceType: acc.spaceType, businessSpaceId: acc.businessSpaceId ?? null },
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
      isoDate,
      existingRefs
    );

    const newTx: TransactionEntry = {
      id: createTechnicalId('tx'),
      referenceCode: nwReference,
      accountId: acc.id,
      accountName: acc.name,
      spaceType: acc.spaceType,
      businessSpaceId: acc.businessSpaceId ?? null,
      activityId: acc.activityId ?? null,
      direction: input.direction,
      entryKind: input.direction === 'CREDIT' ? 'INCOME' : 'EXPENSE',
      amount: input.amount,
      currency: acc.currency,
      category: input.category,
      label: input.label,
      channel: input.channel,
      status: 'VALIDATED',
      origin: 'Saisie manuelle',
      reconciled: false,
      attachmentName: input.attachmentName,
      occurredAt: isoDate,
    };

    const updatedTxs = [newTx, ...this.store.transactions];
    this.store.transactions = updatedTxs;
    this.store.accounts = recomputeAccountBalances(this.store.accounts, updatedTxs);
    return { ...newTx };
  }

  async createTransfer(
    input: CreateTransferInput
  ): Promise<RawApiTransferResultDto> {
    const src = this.store.accounts.find((a) => a.id === input.sourceAccountId);
    const tgt = this.store.accounts.find((a) => a.id === input.targetAccountId);
    if (!src || !tgt) {
      throw new AppError('Comptes introuvables.', { code: 'VALIDATION' });
    }
    if (src.currency !== tgt.currency) {
      throw new AppError(
        `Les devises différentes (${src.currency} et ${tgt.currency}) ne peuvent pas être transférées directement.`,
        { code: 'VALIDATION' }
      );
    }

    const rawGroup =
      typeof input.transferGroupId === 'string' ? input.transferGroupId.trim().toLowerCase() : '';
    const grp = rawGroup
      ? rawGroup.startsWith('trf-')
        ? rawGroup
        : `trf-${rawGroup}`
      : createTechnicalId('trf');
    const nowIso =
      typeof input.occurredAt === 'string' && input.occurredAt.trim()
        ? new Date(input.occurredAt).toISOString()
        : new Date().toISOString();

    const existingPair = this.store.transactions.filter(
      (t) => t.entryKind === 'TRANSFER' && t.transferGroupId === grp
    );
    if (existingPair.length > 0) {
      const existingDebit = existingPair.find((t) => t.direction === 'DEBIT');
      const existingCredit = existingPair.find((t) => t.direction === 'CREDIT');
      const expectedDebitLabel = `${input.label} (Sortie vers ${tgt.name})`;
      const sameOperation =
        existingPair.length === 2 &&
        existingDebit &&
        existingCredit &&
        existingDebit.accountId === src.id &&
        existingCredit.accountId === tgt.id &&
        existingDebit.amount === input.amount &&
        existingCredit.amount === input.amount &&
        existingDebit.occurredAt === nowIso &&
        existingDebit.label === expectedDebitLabel;

      if (!sameOperation) {
        throw new AppError(
          'Conflit d’idempotence : cette clé de transfert est déjà utilisée pour une autre opération.',
          { code: 'CONFLICT', status: 409, retryable: false }
        );
      }

      const originMatch = /Transfert lié \((TRF-\d{4}-\d{6})\)/.exec(
        existingDebit.origin ?? ''
      );
      return {
        transferGroupId: grp,
        entriesCount: 2,
        transferReference: originMatch?.[1] ?? null,
        debitReferenceCode: existingDebit.referenceCode ?? null,
        creditReferenceCode: existingCredit.referenceCode ?? null,
      };
    }

    const srcScope = resolveTransactionCounterScope(
      { spaceType: src.spaceType, businessSpaceId: src.businessSpaceId ?? null },
      this.store.personalSpace?.id
    );
    const tgtScope = resolveTransactionCounterScope(
      { spaceType: tgt.spaceType, businessSpaceId: tgt.businessSpaceId ?? null },
      this.store.personalSpace?.id
    );

    const srcScopeKey = resolveSpaceScopeKey(srcScope);
    const tgtScopeKey = resolveSpaceScopeKey(tgtScope);

    const existingSrcRefs = this.store.transactions
      .filter(
        (t) =>
          resolveSpaceScopeKey(
            resolveTransactionCounterScope(t, this.store.personalSpace?.id)
          ) === srcScopeKey
      )
      .map((t) => t.referenceCode);

    const transferReference = this.store.referenceCounters.allocateNext(
      srcScope,
      'TRF',
      nowIso
    );
    const debitReferenceCode = this.store.referenceCounters.allocateNext(
      srcScope,
      'NW',
      nowIso,
      existingSrcRefs
    );

    const existingTgtRefs = this.store.transactions
      .filter(
        (t) =>
          resolveSpaceScopeKey(
            resolveTransactionCounterScope(t, this.store.personalSpace?.id)
          ) === tgtScopeKey
      )
      .map((t) => t.referenceCode);
    if (srcScopeKey === tgtScopeKey) {
      existingTgtRefs.push(debitReferenceCode);
    }

    const creditReferenceCode = this.store.referenceCounters.allocateNext(
      tgtScope,
      'NW',
      nowIso,
      existingTgtRefs
    );

    const debitTx: TransactionEntry = {
      id: createTechnicalId('tx-d'),
      referenceCode: debitReferenceCode,
      accountId: src.id,
      accountName: src.name,
      spaceType: src.spaceType,
      businessSpaceId: src.businessSpaceId ?? null,
      activityId: src.activityId ?? null,
      direction: 'DEBIT',
      entryKind: 'TRANSFER',
      amount: input.amount,
      currency: src.currency,
      category: 'Transfert interne',
      label: `${input.label} (Sortie vers ${tgt.name})`,
      channel: 'MANUAL',
      status: 'VALIDATED',
      origin: `Transfert lié (${transferReference})`,
      reconciled: true,
      transferGroupId: grp,
      occurredAt: nowIso,
    };

    const creditTx: TransactionEntry = {
      id: createTechnicalId('tx-c'),
      referenceCode: creditReferenceCode,
      accountId: tgt.id,
      accountName: tgt.name,
      spaceType: tgt.spaceType,
      businessSpaceId: tgt.businessSpaceId ?? null,
      activityId: tgt.activityId ?? null,
      direction: 'CREDIT',
      entryKind: 'TRANSFER',
      amount: input.amount,
      currency: tgt.currency,
      category: 'Transfert interne',
      label: `${input.label} (Entrée depuis ${src.name})`,
      channel: 'MANUAL',
      status: 'VALIDATED',
      origin: `Transfert lié (${transferReference})`,
      reconciled: true,
      transferGroupId: grp,
      occurredAt: nowIso,
    };

    const updatedTxs = [creditTx, debitTx, ...this.store.transactions];
    this.store.transactions = updatedTxs;
    this.store.accounts = recomputeAccountBalances(this.store.accounts, updatedTxs);
    return {
      transferGroupId: grp,
      entriesCount: 2,
      transferReference,
      debitReferenceCode,
      creditReferenceCode,
    };
  }

  async createCompensation(
    input: CreateCompensationInput
  ): Promise<{ id: string; reversalOfId: string }> {
    const orig = this.store.transactions.find(
      (t) => t.id === input.originalTransactionId
    );
    if (!orig) {
      throw new AppError('Écriture d’origine introuvable.', { code: 'NOT_FOUND' });
    }

    const compId = createTechnicalId('tx-comp');
    const nowIso = new Date().toISOString();
    const txScope = resolveTransactionCounterScope(
      orig,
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
      nowIso,
      existingRefs
    );

    const comp: TransactionEntry = {
      id: compId,
      referenceCode: nwReference,
      accountId: orig.accountId,
      accountName: orig.accountName,
      spaceType: orig.spaceType,
      businessSpaceId: orig.businessSpaceId ?? null,
      activityId: orig.activityId ?? null,
      direction: orig.direction === 'CREDIT' ? 'DEBIT' : 'CREDIT',
      entryKind: 'COMPENSATION',
      amount: orig.amount,
      currency: orig.currency,
      category: 'Ajustement / Correction',
      label: `Écriture compensatoire — ${orig.label}`,
      channel: 'MANUAL',
      status: 'VALIDATED',
      origin: `Compensation de ${orig.referenceCode ?? orig.id}`,
      reconciled: true,
      reversalOfId: orig.id,
      occurredAt: nowIso,
    };

    const updatedTxs = [comp, ...this.store.transactions];
    this.store.transactions = updatedTxs;
    this.store.accounts = recomputeAccountBalances(this.store.accounts, updatedTxs);
    return { id: compId, reversalOfId: orig.id };
  }
}

export class AuthenticatedLedgerRepository implements LedgerRepository {
  readonly mode = 'AUTHENTICATED' as const;
  readonly capabilities: LedgerRepositoryCapabilities = {
    canList: true,
    canGetDetail: false,
    canCreateTransaction: true,
    canCreateTransfer: true,
    canCreateCompensation: true,
    limitationNote:
      'Le backend Express expose GET/POST /api/ledger/transactions, POST /api/ledger/transfers et POST /api/ledger/compensations ; aucun endpoint unitaire GET /api/ledger/transactions/:id n’existe encore.',
  };

  private readonly api: ApiService;

  constructor(api: ApiService) {
    this.api = api;
  }

  async getTransactions(): Promise<TransactionEntry[]> {
    const rawList = await this.api.get<RawApiTransactionDto[]>(
      '/api/ledger/transactions',
      'Impossible de charger le journal des transactions.'
    );
    return mapRawTransactionsToDomain(rawList);
  }

  async getTransactionDetail(
    transactionId: string
  ): Promise<TransactionDetailViewModel | null> {
    // Limite documentée : dérivé de GET /api/ledger/transactions en l'absence d'endpoint unitaire.
    const txs = await this.getTransactions();
    const found = txs.find((t) => t.id === transactionId);
    return found ? toTransactionDetailView(found) : null;
  }

  async createTransaction(input: CreateTransactionInput): Promise<TransactionEntry> {
    const raw = await this.api.post<RawApiTransactionDto>(
      '/api/ledger/transactions',
      input,
      'Erreur lors de l’enregistrement de l’opération.'
    );
    return mapRawTransactionToDomain(raw);
  }

  async createTransfer(
    input: CreateTransferInput
  ): Promise<RawApiTransferResultDto> {
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const rawGroupId =
      typeof input.transferGroupId === 'string'
        ? input.transferGroupId.trim().toLowerCase()
        : '';
    if (
      !rawGroupId ||
      !uuidRegex.test(rawGroupId) ||
      rawGroupId === '00000000-0000-0000-0000-000000000000'
    ) {
      throw new AppError(
        'La clé d’idempotence transferGroupId doit être un UUID valide.',
        { code: 'VALIDATION', retryable: false }
      );
    }

    const rawOccurredAt =
      typeof input.occurredAt === 'string' ? input.occurredAt.trim() : '';
    const parsedTime = rawOccurredAt ? Date.parse(rawOccurredAt) : Number.NaN;
    if (
      !rawOccurredAt ||
      !rawOccurredAt.includes('T') ||
      Number.isNaN(parsedTime) ||
      !Number.isFinite(parsedTime)
    ) {
      throw new AppError(
        'La date d’opération occurredAt est obligatoire et doit être au format ISO valide.',
        { code: 'VALIDATION', retryable: false }
      );
    }
    const normalizedOccurredAt = new Date(parsedTime).toISOString();

    const raw = await this.api.post<RawApiTransferResultDto>(
      '/api/ledger/transfers',
      {
        ...input,
        transferGroupId: rawGroupId,
        occurredAt: normalizedOccurredAt,
      },
      'Erreur lors de l’enregistrement du transfert.'
    );
    const transferGroupId =
      typeof raw?.transferGroupId === 'string' ? raw.transferGroupId.trim() : '';
    const entriesCount =
      typeof raw?.entriesCount === 'number' && Number.isFinite(raw.entriesCount)
        ? raw.entriesCount
        : 2;
    if (!transferGroupId) {
      throw new AppError(
        'Le transfert a été traité sans référence de groupe valide.',
        { code: 'SERVER', retryable: false }
      );
    }
    return {
      transferGroupId,
      entriesCount,
      transferReference:
        typeof raw?.transferReference === 'string' && raw.transferReference.trim()
          ? raw.transferReference.trim()
          : null,
      debitReferenceCode:
        typeof raw?.debitReferenceCode === 'string' && raw.debitReferenceCode.trim()
          ? raw.debitReferenceCode.trim()
          : null,
      creditReferenceCode:
        typeof raw?.creditReferenceCode === 'string' && raw.creditReferenceCode.trim()
          ? raw.creditReferenceCode.trim()
          : null,
    };
  }

  async createCompensation(
    input: CreateCompensationInput
  ): Promise<{ id: string; reversalOfId: string }> {
    return this.api.post<{ id: string; reversalOfId: string }>(
      '/api/ledger/compensations',
      { originalTransactionId: input.originalTransactionId },
      'Impossible d’enregistrer cette écriture compensatoire.'
    );
  }
}

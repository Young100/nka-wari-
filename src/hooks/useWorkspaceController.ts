import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import {
  DEMO_BUDGETS,
  DEMO_CLIENTS,
  DEMO_EXPENSES,
  DEMO_INVOICES,
  DEMO_NOTIFICATIONS,
  DEMO_PAYMENTS,
  DEMO_PERSONAL_EVOLUTION,
  DEMO_PROJECT_BUDGETS,
  DEMO_QUOTES,
  DEMO_RECURRING_EXPENSES,
  DEMO_REMINDER_LOGS,
  DEMO_SAVINGS_GOALS,
  DEMO_SUBSCRIPTIONS,
  DEMO_SUPPLIERS,
  DEMO_SYNC_PROVIDERS,
  DEMO_TAX_CALENDAR,
  DEMO_TEAM,
} from '../shared/demoData.ts';
import type {
  AccountKind,
  Activity,
  AppNotification,
  BudgetItem,
  BusinessPayment,
  BusinessSpace,
  ClientProspect,
  CurrencyCode,
  ExpenseItem,
  FinancialAccount,
  InvoiceItem,
  MonthlyEvolutionPoint,
  PersonalSpace,
  PipelineStatus,
  ProjectBudget,
  QuoteItem,
  RecurringExpenseTemplate,
  ReminderLogEntry,
  SavingsGoal,
  SpaceKind,
  TransactionChannel,
  TransactionDirection,
  TransactionEntry,
  TeamMember,
  BusinessWorkspaceInvitation,
  BusinessTeamCapabilities,
  WorkspaceMemberRole,
  ActivityMemberRole,
} from '../shared/types.ts';
import {
  createDemoWorkspaceStore,
  createWorkspaceRepositories,
  resolveDataSourceMode,
} from '../services/data-source.service.ts';
import type { DemoWorkspaceStore } from '../types/repositories.ts';
import type { CreateTransferDto, TransferExecutionResult } from '../types/dto.ts';
import { createAccountSchema } from '../schemas/accounts.schema.ts';
import { validateWithZod } from '../schemas/common.schema.ts';
import {
  createActivitySchema,
  createBusinessSpaceSchema,
  createPersonalSpaceSchema,
} from '../schemas/spaces.schema.ts';
import {
  createCompensationSchema,
  createTransactionSchema,
  transferGroupIdSchema,
  transferOccurredAtSchema,
  validateTransferWithAccounts,
} from '../schemas/transactions.schema.ts';
import { AppError, normalizeAppError } from '../utils/errors.ts';
import type { BusinessSupplier, UpsertBusinessSupplierInput } from '../repositories/business-suppliers.repository.ts';
import type { UpsertProjectBudgetInput } from '../repositories/business-project-budgets.repository.ts';
import type { UpsertRecurringExpenseInput } from '../repositories/business-recurring-expenses.repository.ts';
import type { CreateBusinessWorkspaceInvitationInput, CreateBusinessWorkspaceInvitationResult } from '../repositories/business-team.repository.ts';
import { buildMonthlyEvolutionFromTransactions, formatMoney } from '../utils/format.ts';
import { createTechnicalId } from '../utils/ids.ts';
import { isValidBusinessReference } from '../utils/references.ts';
import {
  buildCanonicalTransferAttemptFingerprint,
  buildTransferIntentSpaceContext,
  classifyTransferFailure,
  createBrowserTransferIntentStorage,
  type PersistedTransferIntent,
  type TransferIntentStorageAdapter,
} from '../utils/transfer-intent-storage.ts';

export { buildCanonicalTransferAttemptFingerprint };

export type WorkspaceModuleKey =
  | 'spaces'
  | 'accounts'
  | 'transactions'
  | 'budgets'
  | 'savings'
  | 'businessOps'
  | 'team';

export type AsyncModuleStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ModuleLoadState {
  status: AsyncModuleStatus;
  error: string | null;
  retryable: boolean;
  updatedAt: number | null;
}

export type ModuleLoadMap = Record<WorkspaceModuleKey, ModuleLoadState>;

export interface FeedbackState {
  kind: 'success' | 'error' | 'warning';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

const createDefaultModuleMap = (status: AsyncModuleStatus = 'idle'): ModuleLoadMap => ({
  spaces: { status, error: null, retryable: true, updatedAt: null },
  accounts: { status, error: null, retryable: true, updatedAt: null },
  transactions: { status, error: null, retryable: true, updatedAt: null },
  budgets: { status, error: null, retryable: true, updatedAt: null },
  savings: { status, error: null, retryable: true, updatedAt: null },
  businessOps: { status, error: null, retryable: true, updatedAt: null },
  team: { status, error: null, retryable: true, updatedAt: null },
});

export function resolveBusinessWorkspaceById(
  businessSpaces: BusinessSpace[],
  workspaceId: string | null | undefined
): BusinessSpace | null {
  const normalized = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!normalized || normalized === 'undefined' || normalized === 'null') {
    return null;
  }
  return businessSpaces.find((b) => b.id === normalized) ?? null;
}

export function assertAccessibleBusinessWorkspace(
  businessSpaces: BusinessSpace[],
  workspaceId: string | null | undefined
): BusinessSpace {
  const found = resolveBusinessWorkspaceById(businessSpaces, workspaceId);
  if (!found) {
    throw new AppError('Espace professionnel introuvable ou inaccessible.', {
      code: 'VALIDATION',
    });
  }
  return found;
}

export function resolveValidActivityForWorkspace(
  business: BusinessSpace,
  activityId: string | 'ALL' | null | undefined
): Activity | null {
  if (!activityId || activityId === 'ALL') return null;
  const normalized = typeof activityId === 'string' ? activityId.trim() : '';
  if (!normalized || normalized === 'undefined' || normalized === 'null') {
    return null;
  }
  return business.activities.find((a) => a.id === normalized) ?? null;
}

export function assertValidActivityIdForWorkspace(
  business: BusinessSpace,
  activityId: string | 'ALL' | null | undefined,
  options: { allowNull?: boolean } = {}
): string | null {
  if (
    activityId === null ||
    activityId === undefined ||
    activityId === '' ||
    activityId === 'ALL'
  ) {
    if (options.allowNull) return null;
    const fallback = business.activities[0]?.id ?? null;
    if (!fallback) {
      throw new AppError(
        'Aucune activité disponible dans cet espace professionnel.',
        { code: 'VALIDATION' }
      );
    }
    return fallback;
  }
  const matched = resolveValidActivityForWorkspace(business, activityId);
  if (!matched) {
    throw new AppError(
      'L’activité sélectionnée n’appartient pas à cet espace professionnel.',
      { code: 'VALIDATION' }
    );
  }
  return matched.id;
}

export function computeBusinessEvolutionData(
  resolvedBusiness: BusinessSpace | null,
  transactions: TransactionEntry[],
  effectiveActivityId: string | 'ALL'
): MonthlyEvolutionPoint[] {
  if (!resolvedBusiness) return [];
  if (
    effectiveActivityId !== 'ALL' &&
    !resolveValidActivityForWorkspace(resolvedBusiness, effectiveActivityId)
  ) {
    return [];
  }
  const scoped = transactions.filter(
    (t) =>
      t.spaceType === 'BUSINESS' &&
      t.businessSpaceId === resolvedBusiness.id &&
      (effectiveActivityId === 'ALL' || t.activityId === effectiveActivityId)
  );
  return buildMonthlyEvolutionFromTransactions(scoped, 'XOF', 6);
}

export function prepareScopedActivityInput(params: {
  businessSpaces: BusinessSpace[];
  workspaceId: string | null | undefined;
  code: string;
  name: string;
  sector: string;
}) {
  const targetBusiness = assertAccessibleBusinessWorkspace(
    params.businessSpaces,
    params.workspaceId
  );
  const validation = validateWithZod(createActivitySchema, {
    businessSpaceId: targetBusiness.id,
    code: params.code,
    name: params.name,
    sector: params.sector,
  });
  if (!validation.ok) {
    throw new AppError(validation.message, { code: 'VALIDATION' });
  }
  return { targetBusiness, data: validation.data };
}

export function validateCreatedActivityForWorkspace(
  created: Activity | null | undefined,
  expectedWorkspaceId: string
): Activity {
  const validId = typeof created?.id === 'string' ? created.id.trim() : '';
  if (!created || !validId || validId === 'undefined' || validId === 'null') {
    throw new AppError(
      'La création de l’activité n’a pas retourné d’identifiant valide.',
      { code: 'SERVER', retryable: true }
    );
  }
  if (created.businessSpaceId !== expectedWorkspaceId) {
    throw new AppError(
      'L’activité retournée n’appartient pas à l’espace professionnel ciblé.',
      { code: 'SERVER', retryable: true }
    );
  }
  return validId === created.id ? created : { ...created, id: validId };
}

export function prepareScopedAccountInput(params: {
  businessSpaces: BusinessSpace[];
  personalSpaceId: string | null;
  payload: {
    spaceType: SpaceKind;
    workspaceId?: string | null;
    name: string;
    accountKind: AccountKind;
    providerName: string;
    currency: CurrencyCode;
    openingBalance: number;
    activityId?: string | null;
  };
}) {
  const { businessSpaces, personalSpaceId, payload } = params;
  if (payload.spaceType === 'BUSINESS') {
    const targetBusiness = assertAccessibleBusinessWorkspace(
      businessSpaces,
      payload.workspaceId
    );
    const validActivityId = assertValidActivityIdForWorkspace(
      targetBusiness,
      payload.activityId ?? null,
      { allowNull: true }
    );
    const validation = validateWithZod(createAccountSchema, {
      name: payload.name,
      accountKind: payload.accountKind,
      providerName: payload.providerName,
      currency: payload.currency,
      openingBalance: payload.openingBalance,
      spaceType: 'BUSINESS',
      personalSpaceId: null,
      businessSpaceId: targetBusiness.id,
      activityId: validActivityId,
    });
    if (!validation.ok) {
      throw new AppError(validation.message, { code: 'VALIDATION' });
    }
    return validation.data;
  }

  const validation = validateWithZod(createAccountSchema, {
    name: payload.name,
    accountKind: payload.accountKind,
    providerName: payload.providerName,
    currency: payload.currency,
    openingBalance: payload.openingBalance,
    spaceType: 'PERSONAL',
    personalSpaceId,
    businessSpaceId: null,
    activityId: null,
  });
  if (!validation.ok) {
    throw new AppError(validation.message, { code: 'VALIDATION' });
  }
  return validation.data;
}

export function buildBusinessPaymentRecord(params: {
  businessSpaces: BusinessSpace[];
  workspaceId: string | null | undefined;
  activityId?: string | 'ALL' | null;
  invoiceId?: string;
  invoiceRef: string;
  referenceCode?: string;
  amount: number;
  fees: number;
  method: string;
  destinationAccount: string;
  status: 'Confirmé' | 'En attente';
  paidAt?: string;
  existingCount?: number;
}): BusinessPayment {
  const targetBusiness = assertAccessibleBusinessWorkspace(
    params.businessSpaces,
    params.workspaceId
  );
  const actId = assertValidActivityIdForWorkspace(
    targetBusiness,
    params.activityId
  ) as string;
  const paidAt = params.paidAt ?? new Date().toISOString().slice(0, 10);
  return {
    id: createTechnicalId('pay'),
    businessSpaceId: targetBusiness.id,
    activityId: actId,
    invoiceId: params.invoiceId,
    invoiceRef: params.invoiceRef,
    referenceCode: params.referenceCode,
    method: params.method,
    destinationAccount: params.destinationAccount,
    amount: params.amount,
    fees: params.fees,
    currency: targetBusiness.primaryCurrency,
    status: params.status,
    paidAt,
  };
}

export function buildBusinessExpenseRecord(params: {
  businessSpaces: BusinessSpace[];
  workspaceId: string | null | undefined;
  activityId?: string | 'ALL' | null;
  label: string;
  vendor: string;
  category: string;
  amount: number;
  currency?: ExpenseItem['currency'];
  stage: 'Payée' | 'Dette fournisseur' | 'Engagée';
  channel: TransactionChannel;
}): ExpenseItem {
  const targetBusiness = assertAccessibleBusinessWorkspace(
    params.businessSpaces,
    params.workspaceId
  );
  const actId = assertValidActivityIdForWorkspace(
    targetBusiness,
    params.activityId
  ) as string;
  const today = new Date().toISOString().slice(0, 10);
  return {
    id: createTechnicalId('exp'),
    businessSpaceId: targetBusiness.id,
    activityId: actId,
    label: params.label,
    vendor: params.vendor,
    category: params.category,
    stage: params.stage,
    amount: params.amount,
    currency: params.currency ?? targetBusiness.primaryCurrency,
    channel: params.channel,
    date: today,
    status: params.stage === 'Payée' ? 'VALIDÉE' : 'EN_ATTENTE',
  };
}

export interface InitiatedTransferAttempt {
  transferGroupId: string;
  fingerprint: string;
}

export type TransferAttemptRegistry = Map<string, InitiatedTransferAttempt>;

export function createTransferAttemptRegistry(): TransferAttemptRegistry {
  return new Map();
}

export type TransferRecoveryStatus =
  | 'NONE'
  | 'RESTORED'
  | 'CONFLICT'
  | 'EXPIRED'
  | 'CORRUPTED'
  | 'UNAVAILABLE';

export interface TransferIntentUiState {
  status: TransferRecoveryStatus;
  intent: PersistedTransferIntent | null;
  message: string | null;
  storageAvailable: boolean;
}

export interface TransferIntentPersistenceContext {
  storage?: TransferIntentStorageAdapter;
  mode: 'DEMO' | 'AUTHENTICATED';
  ownerUid: string;
  spaceKind: SpaceKind;
  activeBusinessId: string | null;
  personalSpaceId: string | null;
  nowMs?: number;
}

export function hydrateTransferAttemptRegistryFromStorage(params: {
  storage: TransferIntentStorageAdapter;
  registry: TransferAttemptRegistry;
  mode: 'DEMO' | 'AUTHENTICATED';
  ownerUid: string;
  spaceKind: SpaceKind;
  activeBusinessId: string | null;
  accounts?: FinancialAccount[];
  nowMs?: number;
}): TransferIntentUiState {
  const loaded = params.storage.loadActive({
    mode: params.mode,
    ownerUid: params.ownerUid,
    spaceKind: params.spaceKind,
    activeBusinessId: params.activeBusinessId,
    accounts: params.accounts,
    nowMs: params.nowMs,
  });

  if (loaded.status === 'UNAVAILABLE') {
    return {
      status: 'UNAVAILABLE',
      intent: null,
      message: loaded.message,
      storageAvailable: false,
    };
  }
  if (loaded.status === 'CORRUPTED') {
    return {
      status: 'CORRUPTED',
      intent: null,
      message: loaded.message,
      storageAvailable: true,
    };
  }
  if (loaded.status === 'EXPIRED') {
    return {
      status: 'EXPIRED',
      intent: loaded.intent,
      message: loaded.message,
      storageAvailable: true,
    };
  }
  if (loaded.status === 'CONFLICT') {
    params.registry.set(loaded.intent.transferGroupId, {
      transferGroupId: loaded.intent.transferGroupId,
      fingerprint: loaded.intent.fingerprint,
    });
    return {
      status: 'CONFLICT',
      intent: loaded.intent,
      message: loaded.message,
      storageAvailable: true,
    };
  }
  if (loaded.status === 'RESTORED') {
    params.registry.set(loaded.intent.transferGroupId, {
      transferGroupId: loaded.intent.transferGroupId,
      fingerprint: loaded.intent.fingerprint,
    });
    return {
      status: 'RESTORED',
      intent: loaded.intent,
      message: loaded.message,
      storageAvailable: true,
    };
  }

  return {
    status: 'NONE',
    intent: null,
    message: null,
    storageAvailable: true,
  };
}

export async function executeTransferWithSync(params: {
  payload: CreateTransferDto;
  accounts: FinancialAccount[];
  mode: 'DEMO' | 'AUTHENTICATED';
  initiatedAttempts?: TransferAttemptRegistry;
  intentPersistence?: TransferIntentPersistenceContext;
  createTransfer: (
    input: CreateTransferDto
  ) => Promise<{
    transferGroupId: string;
    entriesCount: number;
    transferReference?: string | null;
    debitReferenceCode?: string | null;
    creditReferenceCode?: string | null;
  }>;
  syncAfterTransfer: () => Promise<{
    ok: boolean;
    accounts: FinancialAccount[];
    transactions?: TransactionEntry[];
  }>;
}): Promise<TransferExecutionResult> {
  const persistence = params.intentPersistence;
  const persistenceStorage = persistence
    ? persistence.storage ?? createBrowserTransferIntentStorage()
    : null;

  if (persistence && persistenceStorage) {
    const probe = persistenceStorage.probe();
    if (!probe.available) {
      throw new AppError(probe.reason, { code: 'VALIDATION', retryable: false });
    }

    const loaded = persistenceStorage.loadActive({
      mode: persistence.mode,
      ownerUid: persistence.ownerUid,
      spaceKind: persistence.spaceKind,
      activeBusinessId: persistence.activeBusinessId,
      accounts: params.accounts,
      nowMs: persistence.nowMs,
    });

    if (loaded.status === 'CORRUPTED') {
      throw new AppError(loaded.message, { code: 'CONFLICT', retryable: false });
    }
    if (loaded.status === 'EXPIRED') {
      throw new AppError(loaded.message, { code: 'CONFLICT', retryable: false });
    }
    if (
      (loaded.status === 'RESTORED' || loaded.status === 'CONFLICT') &&
      params.initiatedAttempts
    ) {
      params.initiatedAttempts.set(loaded.intent.transferGroupId, {
        transferGroupId: loaded.intent.transferGroupId,
        fingerprint: loaded.intent.fingerprint,
      });
    }
  }

  const parsedGroupId = transferGroupIdSchema.safeParse(params.payload.transferGroupId);
  if (!parsedGroupId.success) {
    throw new AppError(
      parsedGroupId.error.issues[0]?.message ??
        'La clé d’idempotence transferGroupId doit être un UUID valide.',
      { code: 'VALIDATION', retryable: false }
    );
  }

  const parsedOccurredAt = transferOccurredAtSchema.safeParse(params.payload.occurredAt);
  if (!parsedOccurredAt.success) {
    throw new AppError(
      parsedOccurredAt.error.issues[0]?.message ??
        'La date d’opération occurredAt est obligatoire et doit être au format ISO valide.',
      { code: 'VALIDATION', retryable: false }
    );
  }

  const payloadWithRequiredKeys: CreateTransferDto = {
    ...params.payload,
    transferGroupId: parsedGroupId.data,
    occurredAt: parsedOccurredAt.data,
  };

  const structuralValidation = validateTransferWithAccounts(
    payloadWithRequiredKeys,
    params.accounts,
    { checkClientBalance: false }
  );
  if (!structuralValidation.ok) {
    throw new AppError(structuralValidation.message, { code: 'VALIDATION' });
  }

  const normalizedPayload = structuralValidation.data;
  const attemptFingerprint = buildCanonicalTransferAttemptFingerprint(
    normalizedPayload,
    params.payload
  );
  const existingAttempt = params.initiatedAttempts?.get(parsedGroupId.data);
  const isMatchingReplay =
    existingAttempt !== undefined &&
    existingAttempt.fingerprint === attemptFingerprint;

  // Cas A (nouveau transfert) et Cas C (clé réutilisée avec payload différent) :
  // on maintient le contrôle local de solde avant tout appel.
  // Cas B (rejeu strictement identique d'une tentative déjà initiée) :
  // on laisse le backend trancher idempotemment même si le solde local a diminué.
  if (!isMatchingReplay) {
    const balanceValidation = validateTransferWithAccounts(
      payloadWithRequiredKeys,
      params.accounts,
      { checkClientBalance: true }
    );
    if (!balanceValidation.ok) {
      throw new AppError(balanceValidation.message, { code: 'VALIDATION' });
    }
    if (!existingAttempt && params.initiatedAttempts) {
      params.initiatedAttempts.set(parsedGroupId.data, {
        transferGroupId: parsedGroupId.data,
        fingerprint: attemptFingerprint,
      });
    }
  }

  if (persistence && persistenceStorage) {
    const spaceContext = buildTransferIntentSpaceContext({
      mode: persistence.mode,
      spaceKind: persistence.spaceKind,
      activeBusinessId: persistence.activeBusinessId,
      personalSpaceId: persistence.personalSpaceId,
      accounts: params.accounts,
      sourceAccountId: normalizedPayload.sourceAccountId,
      targetAccountId: normalizedPayload.targetAccountId,
    });
    const saveRes = persistenceStorage.saveInitiated({
      mode: persistence.mode,
      ownerUid: persistence.ownerUid,
      spaceContext,
      payload: normalizedPayload,
      fingerprint: attemptFingerprint,
      nowMs: persistence.nowMs,
    });
    if (!saveRes.ok) {
      throw new AppError(saveRes.message, {
        code: saveRes.status === 'CONFLICT' ? 'CONFLICT' : 'VALIDATION',
        status: saveRes.status === 'CONFLICT' ? 409 : undefined,
        retryable: false,
      });
    }
  }

  let transferResult: Awaited<ReturnType<typeof params.createTransfer>>;
  try {
    transferResult = await params.createTransfer(normalizedPayload);
  } catch (err: unknown) {
    if (persistence && persistenceStorage) {
      const failure = classifyTransferFailure(err);
      if (failure.disposition === 'CONFLICT') {
        persistenceStorage.markConflict({
          mode: persistence.mode,
          ownerUid: persistence.ownerUid,
          transferGroupId: parsedGroupId.data,
          errorMessage: failure.message,
          nowMs: persistence.nowMs,
        });
      } else if (failure.disposition === 'DEFINITIVE_REJECTION') {
        persistenceStorage.removeIntent({
          mode: persistence.mode,
          ownerUid: persistence.ownerUid,
          transferGroupId: parsedGroupId.data,
        });
        params.initiatedAttempts?.delete(parsedGroupId.data);
      } else {
        persistenceStorage.markUncertain({
          mode: persistence.mode,
          ownerUid: persistence.ownerUid,
          transferGroupId: parsedGroupId.data,
          errorMessage: failure.message,
          nowMs: persistence.nowMs,
        });
      }
    }
    throw err;
  }

  const transferGroupId =
    typeof transferResult?.transferGroupId === 'string'
      ? transferResult.transferGroupId.trim()
      : '';
  if (!transferGroupId) {
    if (persistence && persistenceStorage) {
      persistenceStorage.markUncertain({
        mode: persistence.mode,
        ownerUid: persistence.ownerUid,
        transferGroupId: parsedGroupId.data,
        errorMessage:
          'Le transfert a répondu sans référence de groupe valide : état incertain conservé.',
        nowMs: persistence.nowMs,
      });
    }
    throw new AppError(
      'Le transfert a été traité sans référence de groupe valide.',
      { code: 'SERVER', retryable: false }
    );
  }

  // Confirmation effective côté serveur : suppression propre de l'intention persistée.
  if (persistence && persistenceStorage) {
    persistenceStorage.removeIntent({
      mode: persistence.mode,
      ownerUid: persistence.ownerUid,
      transferGroupId: parsedGroupId.data,
    });
  }
  params.initiatedAttempts?.delete(parsedGroupId.data);

  const entriesCount =
    typeof transferResult?.entriesCount === 'number' &&
    Number.isFinite(transferResult.entriesCount)
      ? transferResult.entriesCount
      : 2;

  let syncedAccounts: FinancialAccount[] = [];
  let syncedTransactions: TransactionEntry[] = [];
  let syncOk = false;
  try {
    const syncResult = await params.syncAfterTransfer();
    syncOk = Boolean(syncResult?.ok);
    syncedAccounts = Array.isArray(syncResult?.accounts) ? syncResult.accounts : [];
    syncedTransactions = Array.isArray(syncResult?.transactions)
      ? syncResult.transactions
      : [];
  } catch {
    syncOk = false;
    syncedAccounts = [];
    syncedTransactions = [];
  }

  const syncedSource = syncOk
    ? syncedAccounts.find((a) => a.id === normalizedPayload.sourceAccountId)
    : undefined;
  const syncedTarget = syncOk
    ? syncedAccounts.find((a) => a.id === normalizedPayload.targetAccountId)
    : undefined;
  const hasPersistedBalances = Boolean(
    syncOk &&
      syncedSource &&
      syncedTarget &&
      Number.isFinite(syncedSource.computedBalance) &&
      Number.isFinite(syncedTarget.computedBalance)
  );

  const syncedDebitTx = syncedTransactions.find(
    (t) => t.transferGroupId === transferGroupId && t.direction === 'DEBIT'
  );
  const syncedCreditTx = syncedTransactions.find(
    (t) => t.transferGroupId === transferGroupId && t.direction === 'CREDIT'
  );

  return {
    transferGroupId,
    entriesCount,
    transferReference:
      typeof transferResult?.transferReference === 'string' &&
      transferResult.transferReference.trim()
        ? transferResult.transferReference.trim()
        : null,
    debitReferenceCode:
      typeof transferResult?.debitReferenceCode === 'string' &&
      transferResult.debitReferenceCode.trim()
        ? transferResult.debitReferenceCode.trim()
        : syncedDebitTx?.referenceCode ?? null,
    creditReferenceCode:
      typeof transferResult?.creditReferenceCode === 'string' &&
      transferResult.creditReferenceCode.trim()
        ? transferResult.creditReferenceCode.trim()
        : syncedCreditTx?.referenceCode ?? null,
    balancesSynced: hasPersistedBalances,
    sourceBalanceAfter: hasPersistedBalances ? syncedSource!.computedBalance : null,
    targetBalanceAfter: hasPersistedBalances ? syncedTarget!.computedBalance : null,
  };
}

export function useWorkspaceController(
  spaceKind: SpaceKind,
  routeBusinessId?: string | null
) {
  const {
    user,
    loading: authLoading,
    authReady,
    authError: rawAuthError,
    signInWithGoogle,
    logout,
    getIdToken,
  } = useAuth();

  const [isDemoMode, setIsDemoMode] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [globalSyncing, setGlobalSyncing] = useState(false);
  const [moduleStates, setModuleStates] = useState<ModuleLoadMap>(() =>
    createDefaultModuleMap('idle')
  );

  const [personalSpace, setPersonalSpace] = useState<PersonalSpace | null>(null);
  const [businessSpaces, setBusinessSpaces] = useState<BusinessSpace[]>([]);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string | null>(null);
  const [selectedActivityId, setSelectedActivityId] = useState<string | 'ALL'>('ALL');
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [transactions, setTransactions] = useState<TransactionEntry[]>([]);
  const [budgets, setBudgets] = useState<BudgetItem[]>([]);
  const [projectBudgets, setProjectBudgets] = useState<ProjectBudget[]>([]);
  const [savingsGoals, setSavingsGoals] = useState<SavingsGoal[]>([]);
  const [clients, setClients] = useState<ClientProspect[]>([]);
  const [quotes, setQuotes] = useState<QuoteItem[]>([]);
  const [invoices, setInvoices] = useState<InvoiceItem[]>([]);
  const [payments, setPayments] = useState<BusinessPayment[]>([]);
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [suppliers, setSuppliers] = useState<BusinessSupplier[]>([]);
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringExpenseTemplate[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [teamInvitations, setTeamInvitations] = useState<BusinessWorkspaceInvitation[]>([]);
  const [teamErrorsByWorkspace, setTeamErrorsByWorkspace] = useState<Record<string, string>>({});
  const [teamCapabilitiesByWorkspace, setTeamCapabilitiesByWorkspace] = useState<Record<string, BusinessTeamCapabilities>>({});
  const [reminderLogs, setReminderLogs] = useState<ReminderLogEntry[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  const [syncError, setSyncError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [pendingCompensationTx, setPendingCompensationTx] =
    useState<TransactionEntry | null>(null);

  const [creatingPersonalSpace, setCreatingPersonalSpace] = useState(false);
  const [compensating, setCompensating] = useState(false);
  const [compensationError, setCompensationError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [authActionPending, setAuthActionPending] = useState(false);
  const [transferIntentState, setTransferIntentState] =
    useState<TransferIntentUiState>({
      status: 'NONE',
      intent: null,
      message: null,
      storageAvailable: true,
    });

  // Protège contre les réponses obsolètes (race conditions lors de changements d'utilisateur/déconnexion)
  const sessionEpochRef = useRef(0);
  const prevUserUidRef = useRef<string | null>(null);
  const moduleStatesRef = useRef<ModuleLoadMap>(moduleStates);
  moduleStatesRef.current = moduleStates;
  const creatingPersonalRef = useRef(false);
  const compensatingRef = useRef(false);
  const logoutRef = useRef(false);
  const signInRef = useRef(false);
  const convertingQuoteIdsRef = useRef<Set<string>>(new Set());
  const creditNotePendingIdsRef = useRef<Set<string>>(new Set());
  const initiatedTransferAttemptsRef = useRef<TransferAttemptRegistry>(
    createTransferAttemptRegistry()
  );
  const transferIntentStorage = useMemo(
    () => createBrowserTransferIntentStorage(),
    []
  );

  const demoStoreRef = useRef<DemoWorkspaceStore | null>(null);
  if (import.meta.env.DEV && !demoStoreRef.current) {
    demoStoreRef.current = createDemoWorkspaceStore();
  }

  const dataSourceMode = resolveDataSourceMode(user);
  const repositories = useMemo(
    () =>
      createWorkspaceRepositories({
        mode: dataSourceMode,
        getAuthToken: getIdToken,
        demoStore: demoStoreRef.current ?? undefined,
        user: user
          ? {
              uid: user.uid,
              email: user.email,
              displayName: user.displayName,
            }
          : null,
      }),
    [dataSourceMode, getIdToken, user?.uid, user?.email, user?.displayName]
  );

  const authError = useMemo(
    () => (rawAuthError ? normalizeAppError(rawAuthError).message : null),
    [rawAuthError]
  );

  const resetToEmptyWorkspaceState = useCallback(() => {
    initiatedTransferAttemptsRef.current.clear();
    setPersonalSpace(null);
    setBusinessSpaces([]);
    setSelectedBusinessId(null);
    setSelectedActivityId('ALL');
    setAccounts([]);
    setTransactions([]);
    setBudgets([]);
    setProjectBudgets([]);
    setSavingsGoals([]);
    setClients([]);
    setQuotes([]);
    setInvoices([]);
    setPayments([]);
    setExpenses([]);
    setSuppliers([]);
    setRecurringExpenses([]);
    setTeamMembers([]);
    setTeamInvitations([]);
    setTeamErrorsByWorkspace({});
    setTeamCapabilitiesByWorkspace({});
    setReminderLogs([]);
    setNotifications([]);
  }, []);

  const syncDemoRepositoriesToState = useCallback(async () => {
    const [overview, txList] = await Promise.all([
      repositories.spaces.getOverview(),
      repositories.ledger.getTransactions(),
    ]);
    setPersonalSpace(overview.personalSpace);
    setBusinessSpaces(overview.businessSpaces);
    setAccounts(overview.accounts);
    setTransactions(txList);
    return { ...overview, transactions: txList };
  }, [repositories]);

  const applyDemoWorkspaceState = useCallback(() => {
    const now = Date.now();
    initiatedTransferAttemptsRef.current.clear();
    demoStoreRef.current?.reset();
    const store = demoStoreRef.current!;

    setIsDemoMode(true);
    setPersonalSpace(store.personalSpace ? { ...store.personalSpace } : null);
    setBusinessSpaces(
      store.businessSpaces.map((b) => ({
        ...b,
        activities: b.activities.map((a) => ({ ...a })),
      }))
    );
    setSelectedBusinessId(null);
    setSelectedActivityId('ALL');
    setAccounts(store.accounts.map((a) => ({ ...a })));
    setTransactions(store.transactions.map((t) => ({ ...t })));
    setBudgets(DEMO_BUDGETS);
    setProjectBudgets(DEMO_PROJECT_BUDGETS);
    setSavingsGoals(DEMO_SAVINGS_GOALS);
    setClients(DEMO_CLIENTS);
    setQuotes(DEMO_QUOTES);
    setInvoices(DEMO_INVOICES);
    setPayments(DEMO_PAYMENTS);
    setExpenses(DEMO_EXPENSES);
    setSuppliers([]);
    setRecurringExpenses(DEMO_RECURRING_EXPENSES);
    setTeamMembers(DEMO_TEAM);
    setTeamInvitations([]);
    setTeamErrorsByWorkspace({});
    setTeamCapabilitiesByWorkspace(Object.fromEntries(businessSpaces.map((space) => [space.id, { invite: true, suspend: true, managePermissions: true, manageAdministrators: true }])));
    setReminderLogs(DEMO_REMINDER_LOGS);
    setNotifications(DEMO_NOTIFICATIONS);
    setModuleStates({
      spaces: { status: 'ready', error: null, retryable: true, updatedAt: now },
      accounts: { status: 'ready', error: null, retryable: true, updatedAt: now },
      transactions: { status: 'ready', error: null, retryable: true, updatedAt: now },
      budgets: { status: 'ready', error: null, retryable: true, updatedAt: now },
      savings: { status: 'ready', error: null, retryable: true, updatedAt: now },
      businessOps: { status: 'ready', error: null, retryable: true, updatedAt: now },
      team: { status: 'ready', error: null, retryable: true, updatedAt: now },
    });
  }, []);

  const setModuleLoading = useCallback((keys: WorkspaceModuleKey[]) => {
    setModuleStates((prev) => {
      const next = { ...prev };
      for (const k of keys) {
        next[k] = {
          ...prev[k],
          status: 'loading',
          error: null,
        };
      }
      return next;
    });
  }, []);

  const loadOverviewModule = useCallback(
    async (
      epoch: number
    ): Promise<{ ok: boolean; error: string | null; accounts?: FinancialAccount[] }> => {
      setModuleLoading(['spaces', 'accounts']);
      try {
        const overview = await repositories.spaces.getOverview();

        if (epoch !== sessionEpochRef.current) {
          return { ok: false, error: null };
        }

        const nextBusinesses = overview.businessSpaces;
        const nextAccounts = overview.accounts;
        const now = Date.now();

        setIsDemoMode(false);
        setPersonalSpace(overview.personalSpace);
        setBusinessSpaces(nextBusinesses);
        setAccounts(nextAccounts);
        setSelectedBusinessId((prev) =>
          prev && nextBusinesses.some((b) => b.id === prev) ? prev : null
        );
        setSelectedActivityId((prev) => {
          if (prev === 'ALL') return 'ALL';
          const activeExists = nextBusinesses.some((b) =>
            b.activities.some((a) => a.id === prev)
          );
          return activeExists ? prev : 'ALL';
        });

        setModuleStates((prev) => ({
          ...prev,
          spaces: { status: 'ready', error: null, retryable: true, updatedAt: now },
          accounts: { status: 'ready', error: null, retryable: true, updatedAt: now },
        }));

        return { ok: true, error: null, accounts: nextAccounts };
      } catch (err: unknown) {
        if (epoch !== sessionEpochRef.current) {
          return { ok: false, error: null };
        }
        const appErr = normalizeAppError(
          err,
          'Impossible de charger vos espaces et comptes financiers.'
        );
        // En mode authentifié, ne jamais substituer par DEMO_* en cas d'erreur
        setIsDemoMode(false);
        setModuleStates((prev) => ({
          ...prev,
          spaces: {
            status: 'error',
            error: appErr.message,
            retryable: appErr.retryable,
            updatedAt: prev.spaces.updatedAt,
          },
          accounts: {
            status: 'error',
            error: appErr.message,
            retryable: appErr.retryable,
            updatedAt: prev.accounts.updatedAt,
          },
        }));
        return { ok: false, error: appErr.message };
      }
    },
    [repositories, setModuleLoading]
  );

  const loadAccountsModule = useCallback(
    async (epoch: number): Promise<{ ok: boolean; error: string | null }> => {
      setModuleLoading(['accounts']);
      try {
        const nextAccounts = await repositories.accounts.getAccounts();
        if (epoch !== sessionEpochRef.current) {
          return { ok: false, error: null };
        }
        const now = Date.now();
        setIsDemoMode(false);
        setAccounts(nextAccounts);
        setModuleStates((prev) => ({
          ...prev,
          accounts: { status: 'ready', error: null, retryable: true, updatedAt: now },
        }));
        return { ok: true, error: null };
      } catch (err: unknown) {
        if (epoch !== sessionEpochRef.current) {
          return { ok: false, error: null };
        }
        const appErr = normalizeAppError(
          err,
          'Impossible de charger vos comptes financiers.'
        );
        setIsDemoMode(false);
        setModuleStates((prev) => ({
          ...prev,
          accounts: {
            status: 'error',
            error: appErr.message,
            retryable: appErr.retryable,
            updatedAt: prev.accounts.updatedAt,
          },
        }));
        return { ok: false, error: appErr.message };
      }
    },
    [repositories, setModuleLoading]
  );

  const loadTransactionsModule = useCallback(
    async (
      epoch: number
    ): Promise<{
      ok: boolean;
      error: string | null;
      transactions?: TransactionEntry[];
    }> => {
      setModuleLoading(['transactions']);
      try {
        const txList = await repositories.ledger.getTransactions();

        if (epoch !== sessionEpochRef.current) {
          return { ok: false, error: null };
        }

        const now = Date.now();
        setIsDemoMode(false);
        setTransactions(txList);
        setModuleStates((prev) => ({
          ...prev,
          transactions: { status: 'ready', error: null, retryable: true, updatedAt: now },
        }));
        return { ok: true, error: null, transactions: txList };
      } catch (err: unknown) {
        if (epoch !== sessionEpochRef.current) {
          return { ok: false, error: null };
        }
        const appErr = normalizeAppError(
          err,
          'Impossible de charger le journal des transactions.'
        );
        setIsDemoMode(false);
        setModuleStates((prev) => ({
          ...prev,
          transactions: {
            status: 'error',
            error: appErr.message,
            retryable: appErr.retryable,
            updatedAt: prev.transactions.updatedAt,
          },
        }));
        return { ok: false, error: appErr.message };
      }
    },
    [repositories, setModuleLoading]
  );

  const loadTeamModule = useCallback(
    async (epoch: number, suppliedSpaces?: BusinessSpace[]): Promise<{ ok: boolean; error: string | null }> => {
      setModuleLoading(['team']);
      try {
        const spaces = suppliedSpaces ?? await repositories.spaces.getBusinessSpaces();
        const results = await Promise.allSettled(spaces.map((space) => repositories.team.load(space.id)));
        if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
        const members: TeamMember[] = [];
        const invitations: BusinessWorkspaceInvitation[] = [];
        const capabilities: Record<string, BusinessTeamCapabilities> = {};
        const errors: Record<string, string> = {};
        results.forEach((result, index) => {
          const workspaceId = spaces[index]?.id;
          if (result.status === 'fulfilled') {
            members.push(...result.value.members);
            invitations.push(...result.value.invitations);
            if (workspaceId) capabilities[workspaceId] = result.value.capabilities;
          } else if (workspaceId) {
            errors[workspaceId] = normalizeAppError(
              result.reason,
              'Impossible de charger les collaborateurs de cet espace.'
            ).message;
          }
        });
        const firstError = Object.values(errors)[0] ?? null;
        const now = Date.now();
        setTeamMembers(members);
        setTeamInvitations(invitations);
        setTeamErrorsByWorkspace(errors);
        setTeamCapabilitiesByWorkspace(capabilities);
        setModuleStates((prev) => ({
          ...prev,
          team: {
            status: firstError ? 'error' : 'ready',
            error: firstError,
            retryable: true,
            updatedAt: now,
          },
        }));
        return { ok: !firstError, error: firstError };
      } catch (error: unknown) {
        if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
        const appErr = normalizeAppError(error, 'Impossible de charger les collaborateurs.');
        setTeamMembers([]);
        setTeamInvitations([]);
        setTeamErrorsByWorkspace({});
        setTeamCapabilitiesByWorkspace({});
        setModuleStates((prev) => ({
          ...prev,
          team: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.team.updatedAt },
        }));
        return { ok: false, error: appErr.message };
      }
    },
    [loadTeamModule, repositories, setModuleLoading]
  );

  const loadOperationsModule = useCallback(
    async (epoch: number): Promise<{ ok: boolean; error: string | null }> => {
      let projectBudgetError: string | null = null;
      let recurringExpenseError: string | null = null;
      let businessSpaceList: BusinessSpace[] = [];
      try {
        businessSpaceList = await repositories.spaces.getBusinessSpaces();
      } catch (error: unknown) {
        if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
        projectBudgetError = normalizeAppError(error, 'Impossible de charger les espaces professionnels.').message;
      }
      await loadTeamModule(epoch, businessSpaceList);
      if (businessSpaceList.length > 0) {
        try {
          const projectBudgetPages = await Promise.all(
            businessSpaceList.map((space) => repositories.projectBudgets.load(space.id))
          );
          if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
          setProjectBudgets(projectBudgetPages.flat());
        } catch (error: unknown) {
          if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
          projectBudgetError = normalizeAppError(error, 'Impossible de charger les budgets projets professionnels.').message;
        }
        try {
          const recurringPages = await Promise.all(
            businessSpaceList.map((space) => repositories.recurringExpenses.load(space.id))
          );
          if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
          setRecurringExpenses(recurringPages.flat());
        } catch (error: unknown) {
          if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
          recurringExpenseError = normalizeAppError(error, 'Impossible de charger les charges récurrentes professionnelles.').message;
          setRecurringExpenses([]);
        }
      } else if (repositories.mode === 'AUTHENTICATED') {
        setRecurringExpenses([]);
      }

      if (repositories.personalOperations) {
        setModuleLoading(['budgets', 'savings']);
        const [personalResult, expensesResult] = await Promise.allSettled([
          repositories.personalOperations.loadPersonalSnapshot(),
          repositories.expenses.loadBusinessExpenses(),
        ]);
        if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
        const now = Date.now();
        let firstError: string | null = recurringExpenseError;
        if (personalResult.status === 'fulfilled') {
          setBudgets(personalResult.value.budgets);
          setSavingsGoals(personalResult.value.savingsGoals);
          setModuleStates((prev) => ({
            ...prev,
            budgets: { status: 'ready', error: null, retryable: true, updatedAt: now },
            savings: { status: 'ready', error: null, retryable: true, updatedAt: now },
          }));
        } else {
          const appErr = normalizeAppError(personalResult.reason, 'Impossible de charger les budgets et objectifs d’épargne.');
          firstError = firstError ?? appErr.message;
          setModuleStates((prev) => ({
            ...prev,
            budgets: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.budgets.updatedAt },
            savings: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.savings.updatedAt },
          }));
        }
        if (expensesResult.status === 'fulfilled') {
          setExpenses(expensesResult.value);
          setModuleStates((prev) => ({
            ...prev,
            businessOps: recurringExpenseError
              ? { status: 'error', error: recurringExpenseError, retryable: true, updatedAt: prev.businessOps.updatedAt }
              : { status: 'ready', error: null, retryable: true, updatedAt: now },
          }));
        } else {
          const appErr = normalizeAppError(expensesResult.reason, 'Impossible de charger les dépenses professionnelles.');
          firstError = firstError ?? appErr.message;
          setModuleStates((prev) => ({
            ...prev,
            businessOps: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.businessOps.updatedAt },
          }));
        }
        return {
          ok: personalResult.status === 'fulfilled' && expensesResult.status === 'fulfilled' && !projectBudgetError && !recurringExpenseError,
          error: firstError ?? projectBudgetError,
        };
      }
      if (!repositories.operations) {
        try {
          const loadedExpenses = await repositories.expenses.loadBusinessExpenses();
          if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
          setExpenses(loadedExpenses);
          const now = Date.now();
          setModuleStates((prev) => ({
            ...prev,
            budgets: { status: 'ready', error: null, retryable: true, updatedAt: now },
            savings: { status: 'ready', error: null, retryable: true, updatedAt: now },
            businessOps: recurringExpenseError
              ? { status: 'error', error: recurringExpenseError, retryable: true, updatedAt: prev.businessOps.updatedAt }
              : { status: 'ready', error: null, retryable: true, updatedAt: now },
          }));
          return { ok: !recurringExpenseError && !projectBudgetError, error: recurringExpenseError ?? projectBudgetError };
        } catch (err: unknown) {
          if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
          const appErr = normalizeAppError(err, 'Impossible de charger les dépenses professionnelles.');
          setModuleStates((prev) => ({
            ...prev,
            budgets: { status: 'ready', error: null, retryable: true, updatedAt: Date.now() },
            savings: { status: 'ready', error: null, retryable: true, updatedAt: Date.now() },
            businessOps: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.businessOps.updatedAt },
          }));
          return { ok: false, error: appErr.message };
        }
      }

      setModuleLoading(['budgets', 'savings', 'businessOps']);
      try {
        const snapshot = await repositories.operations.loadOperationalSnapshot();
        if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
        const now = Date.now();
        setBudgets(snapshot.budgets);
        setSavingsGoals(snapshot.savingsGoals);
        setClients(snapshot.clients);
        setQuotes(snapshot.quotes);
        setInvoices(snapshot.invoices);
        setPayments(snapshot.payments);
        setExpenses(snapshot.expenses);
        setReminderLogs(snapshot.reminderLogs);
        setNotifications(snapshot.notifications);
        setModuleStates((prev) => ({
          ...prev,
          budgets: { status: 'ready', error: null, retryable: true, updatedAt: now },
          savings: { status: 'ready', error: null, retryable: true, updatedAt: now },
          businessOps: recurringExpenseError
            ? { status: 'error', error: recurringExpenseError, retryable: true, updatedAt: prev.businessOps.updatedAt }
            : { status: 'ready', error: null, retryable: true, updatedAt: now },
        }));
        return { ok: !recurringExpenseError && !projectBudgetError, error: recurringExpenseError ?? projectBudgetError };
      } catch (err: unknown) {
        if (epoch !== sessionEpochRef.current) return { ok: false, error: null };
        const appErr = normalizeAppError(err, 'Impossible de charger vos budgets, épargnes et opérations commerciales.');
        setModuleStates((prev) => ({
          ...prev,
          budgets: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.budgets.updatedAt },
          savings: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.savings.updatedAt },
          businessOps: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.businessOps.updatedAt },
        }));
        return { ok: false, error: appErr.message };
      }
    },
    [loadTeamModule, repositories, setModuleLoading]
  );

  const loadCloudData = useCallback(
    async (options?: {
      clearStaleFirst?: boolean;
    }): Promise<{
      overviewOk: boolean;
      accounts: FinancialAccount[];
      transactions: TransactionEntry[];
    }> => {
      const epoch = sessionEpochRef.current;
      if (options?.clearStaleFirst) {
        resetToEmptyWorkspaceState();
      }
      setGlobalSyncing(true);
      setIsDemoMode(false);
      setSyncError(null);

      try {
        const [overviewResult, txResult, opsResult] = await Promise.all([
          loadOverviewModule(epoch),
          loadTransactionsModule(epoch),
          loadOperationsModule(epoch),
        ]);

        if (epoch !== sessionEpochRef.current) {
          return { overviewOk: false, accounts: [], transactions: [] };
        }

        const errors = [
          overviewResult.error,
          txResult.error,
          opsResult.error,
        ].filter((msg): msg is string => Boolean(msg));
        if (errors.length > 0) {
          setSyncError(errors[0]);
        } else {
          setSyncError(null);
        }

        return {
          overviewOk: overviewResult.ok,
          accounts: overviewResult.accounts ?? [],
          transactions: txResult.transactions ?? [],
        };
      } catch (err: unknown) {
        if (epoch !== sessionEpochRef.current) {
          return { overviewOk: false, accounts: [], transactions: [] };
        }
        const appErr = normalizeAppError(
          err,
          'Erreur lors de la synchronisation de votre espace.'
        );
        setSyncError(appErr.message);
        setModuleStates((prev) => ({
          ...prev,
          spaces: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.spaces.updatedAt },
          accounts: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.accounts.updatedAt },
          transactions: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.transactions.updatedAt },
          budgets: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.budgets.updatedAt },
          savings: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.savings.updatedAt },
          businessOps: { status: 'error', error: appErr.message, retryable: appErr.retryable, updatedAt: prev.businessOps.updatedAt },
        }));
        return { overviewOk: false, accounts: [], transactions: [] };
      } finally {
        if (epoch === sessionEpochRef.current) {
          setGlobalSyncing(false);
          setWorkspaceReady(true);
        }
      }
    },
    [
      loadOperationsModule,
      loadOverviewModule,
      loadTransactionsModule,
      resetToEmptyWorkspaceState,
    ]
  );

  const retryModule = useCallback(
    async (moduleKey: WorkspaceModuleKey) => {
      if (isDemoMode || !user) return;
      const epoch = sessionEpochRef.current;

      if (moduleKey === 'spaces') {
        const res = await loadOverviewModule(epoch);
        if (epoch !== sessionEpochRef.current) return;
        if (res.ok) {
          setSyncError((prev) =>
            moduleStatesRef.current.transactions.status === 'error' ? prev : null
          );
        } else if (res.error) {
          setSyncError(res.error);
        }
        return;
      }

      if (moduleKey === 'accounts') {
        const res =
          moduleStatesRef.current.spaces.status === 'error'
            ? await loadOverviewModule(epoch)
            : await loadAccountsModule(epoch);
        if (epoch !== sessionEpochRef.current) return;
        if (res.ok) {
          setSyncError((prev) =>
            moduleStatesRef.current.transactions.status === 'error' ||
            moduleStatesRef.current.spaces.status === 'error'
              ? prev
              : null
          );
        } else if (res.error) {
          setSyncError(res.error);
        }
        return;
      }

      if (moduleKey === 'transactions') {
        const res = await loadTransactionsModule(epoch);
        if (epoch !== sessionEpochRef.current) return;
        if (res.ok) {
          setSyncError((prev) =>
            moduleStatesRef.current.accounts.status === 'error' ||
            moduleStatesRef.current.spaces.status === 'error'
              ? prev
              : null
          );
        } else if (res.error) {
          setSyncError(res.error);
        }
        return;
      }
      
      if (moduleKey === 'team') {
        await loadTeamModule(epoch);
        return;
      }

      const opsRes = await loadOperationsModule(epoch);
      if (epoch !== sessionEpochRef.current) return;
      if (opsRes.ok) {
        setSyncError((prev) =>
          moduleStatesRef.current.accounts.status === 'error' ||
          moduleStatesRef.current.spaces.status === 'error' ||
          moduleStatesRef.current.transactions.status === 'error'
            ? prev
            : null
        );
      } else if (opsRes.error) {
        setSyncError(opsRes.error);
      }
    },
    [
      isDemoMode,
      loadAccountsModule,
      loadOperationsModule,
      loadOverviewModule,
      loadTransactionsModule,
      loadTeamModule,
      user,
    ]
  );

  useEffect(() => {
    if (!authReady || authLoading) return;
    sessionEpochRef.current += 1;
    const prevUid = prevUserUidRef.current;
    const nextUid = user?.uid ?? null;
    prevUserUidRef.current = nextUid;

    if (prevUid && prevUid !== nextUid) {
      // Changement d'utilisateur ou déconnexion : nettoyage strict des intentions de l'ancien utilisateur
      transferIntentStorage.clearOwner('AUTHENTICATED', prevUid);
      initiatedTransferAttemptsRef.current.clear();
    }

    if (user) {
      transferIntentStorage.clearAuthenticatedExcept(user.uid);
      setIsDemoMode(false);
      setWorkspaceReady(false);
      setFeedback(null);
      setSyncError(null);
      setModuleStates(createDefaultModuleMap('loading'));
      resetToEmptyWorkspaceState();
      void loadCloudData({ clearStaleFirst: false });
    } else {
      transferIntentStorage.clearAuthenticatedExcept('');
      setSyncError(null);
      if (!prevUid) {
        setFeedback(null);
      }
      setGlobalSyncing(false);
      if (import.meta.env.DEV) {
        applyDemoWorkspaceState();
      } else {
        setIsDemoMode(false);
        resetToEmptyWorkspaceState();
        setModuleStates(createDefaultModuleMap('idle'));
      }
      setWorkspaceReady(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid, authReady, authLoading]);

  const activeBusiness = useMemo(
    () =>
      selectedBusinessId
        ? businessSpaces.find((b) => b.id === selectedBusinessId) ?? null
        : null,
    [businessSpaces, selectedBusinessId]
  );

  useEffect(() => {
    let current = true;
    if (!selectedBusinessId || !businessSpaces.some((space) => space.id === selectedBusinessId)) {
      setSuppliers([]);
      return () => { current = false; };
    }
    setSuppliers([]);
    void repositories.suppliers.load(selectedBusinessId).then((rows) => {
      if (current) setSuppliers(rows);
    }).catch((error: unknown) => {
      if (!current) return;
      const appError = normalizeAppError(error, 'Impossible de charger le répertoire fournisseurs.');
      setFeedback({ kind: 'error', message: appError.message });
    });
    return () => { current = false; };
  }, [businessSpaces, repositories.suppliers, selectedBusinessId]);

  const personalAccounts = useMemo(
    () => accounts.filter((a) => a.spaceType === 'PERSONAL'),
    [accounts]
  );

  const personalTransactions = useMemo(
    () => transactions.filter((t) => t.spaceType === 'PERSONAL'),
    [transactions]
  );

  const personalEvolutionData = useMemo(
    () =>
      isDemoMode
        ? DEMO_PERSONAL_EVOLUTION
        : buildMonthlyEvolutionFromTransactions(personalTransactions, 'XOF', 6),
    [isDemoMode, personalTransactions]
  );

  const businessEvolutionData = useMemo(
    () =>
      computeBusinessEvolutionData(
        activeBusiness,
        transactions,
        selectedActivityId
      ),
    [activeBusiness, transactions, selectedActivityId]
  );

  const unreadNotifCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const handleSignInWithGoogle = useCallback(async () => {
    if (signInRef.current) return;
    signInRef.current = true;
    setAuthActionPending(true);
    try {
      await signInWithGoogle();
    } finally {
      signInRef.current = false;
      setAuthActionPending(false);
    }
  }, [signInWithGoogle]);

  const clearLogoutError = useCallback(() => {
    setLogoutError(null);
  }, []);

  const handleLogoutConfirm = useCallback(async (): Promise<boolean> => {
    if (logoutRef.current) return false;
    logoutRef.current = true;
    setLoggingOut(true);
    setLogoutError(null);
    const currentUid = user?.uid ?? null;
    try {
      await logout();
      if (currentUid) {
        transferIntentStorage.clearOwner('AUTHENTICATED', currentUid);
      }
      transferIntentStorage.clearAuthenticatedExcept('');
      initiatedTransferAttemptsRef.current.clear();
      setTransferIntentState({
        status: 'NONE',
        intent: null,
        message: null,
        storageAvailable: transferIntentStorage.probe().available,
      });
      setLogoutError(null);
      setFeedback({
        kind: 'success',
        message: 'Vous êtes déconnecté. Le mode démonstration local reste accessible.',
      });
      return true;
    } catch (err: unknown) {
      const appErr = normalizeAppError(err, 'Impossible de fermer la session.');
      setLogoutError(appErr.message);
      return false;
    } finally {
      logoutRef.current = false;
      setLoggingOut(false);
    }
  }, [logout, transferIntentStorage, user?.uid]);

  const handleCreatePersonalSpace = useCallback(
    async (input?: { label?: string }): Promise<{ ok: boolean; error?: string }> => {
      if (creatingPersonalRef.current) {
        return { ok: false, error: 'Création déjà en cours.' };
      }
      creatingPersonalRef.current = true;
      setCreatingPersonalSpace(true);
      try {
        const validation = validateWithZod(createPersonalSpaceSchema, {
          label: input?.label ?? 'Mon Espace Personnel',
        });
        if (!validation.ok) {
          throw new AppError(validation.message, { code: 'VALIDATION' });
        }
        await repositories.spaces.createPersonalSpace({
          label: validation.data.label ?? 'Mon Espace Personnel',
        });
        if (repositories.mode === 'DEMO') {
          await syncDemoRepositoriesToState();
          setFeedback({
            kind: 'success',
            message: 'Votre espace personnel a bien été activé.',
          });
        } else {
          await loadCloudData();
          setFeedback({
            kind: 'success',
            message: 'Votre espace personnel a bien été créé.',
          });
        }
        return { ok: true };
      } catch (err: unknown) {
        const appErr = normalizeAppError(err, 'Impossible de créer votre espace personnel.');
        setFeedback({
          kind: 'error',
          message: appErr.message,
          actionLabel: appErr.retryable ? 'Réessayer' : undefined,
          onAction: appErr.retryable ? () => void handleCreatePersonalSpace(input) : undefined,
        });
        return { ok: false, error: appErr.message };
      } finally {
        creatingPersonalRef.current = false;
        setCreatingPersonalSpace(false);
      }
    },
    [loadCloudData, repositories, syncDemoRepositoriesToState]
  );

  const handleCreateBusiness = useCallback(
    async (payload: {
      name: string;
      legalForm: string;
      ifuNumber: string;
      rccmNumber: string;
      activityName: string;
      sector: string;
      requestId?: string;
    }) => {
      const validation = validateWithZod(createBusinessSpaceSchema, payload);
      if (!validation.ok) {
        throw new AppError(validation.message, { code: 'VALIDATION' });
      }
      const created = await repositories.spaces.createBusinessSpace(validation.data);
      const validId = typeof created?.id === 'string' ? created.id.trim() : '';
      if (!created || !validId || validId === 'undefined' || validId === 'null') {
        throw new AppError(
          'La création de l’espace professionnel n’a pas retourné d’identifiant valide.',
          { code: 'SERVER', retryable: true }
        );
      }
      const normalizedCreated = validId === created.id ? created : { ...created, id: validId };
      if (repositories.mode === 'DEMO') {
        await syncDemoRepositoriesToState();
        setSelectedBusinessId(normalizedCreated.id);
      } else {
        await loadCloudData();
        setSelectedBusinessId(normalizedCreated.id);
      }
      setFeedback({
        kind: 'success',
        message: 'Votre espace professionnel a bien été créé.',
      });
      return normalizedCreated;
    },
    [loadCloudData, repositories, syncDemoRepositoriesToState]
  );

  const handleCreateActivity = useCallback(
    async (payload: {
      workspaceId: string;
      code: string;
      name: string;
      sector: string;
    }): Promise<Activity> => {
      const { targetBusiness, data } = prepareScopedActivityInput({
        businessSpaces,
        workspaceId: payload.workspaceId,
        code: payload.code,
        name: payload.name,
        sector: payload.sector,
      });
      const created = await repositories.spaces.createActivity(data);
      const normalizedCreated = validateCreatedActivityForWorkspace(
        created,
        targetBusiness.id
      );
      if (repositories.mode === 'DEMO') {
        await syncDemoRepositoriesToState();
      } else {
        await loadCloudData();
      }
      setBusinessSpaces((prev) =>
        prev.map((b) => {
          if (b.id !== targetBusiness.id) return b;
          if (b.activities.some((a) => a.id === normalizedCreated.id)) return b;
          return { ...b, activities: [...b.activities, normalizedCreated] };
        })
      );
      setFeedback({
        kind: 'success',
        message: 'Votre activité a bien été ajoutée.',
      });
      return normalizedCreated;
    },
    [businessSpaces, loadCloudData, repositories, syncDemoRepositoriesToState]
  );

  const handleCreateAccount = useCallback(
    async (payload: {
      spaceType: SpaceKind;
      workspaceId?: string | null;
      name: string;
      accountKind: AccountKind;
      providerName: string;
      currency: CurrencyCode;
      openingBalance: number;
      activityId?: string | null;
    }) => {
      const validatedData = prepareScopedAccountInput({
        businessSpaces,
        personalSpaceId: personalSpace?.id ?? null,
        payload,
      });
      await repositories.accounts.createAccount(validatedData);
      if (repositories.mode === 'DEMO') {
        await syncDemoRepositoriesToState();
      } else {
        await loadCloudData();
      }
      setFeedback({
        kind: 'success',
        message: 'Votre compte a bien été enregistré.',
      });
    },
    [
      businessSpaces,
      loadCloudData,
      personalSpace?.id,
      repositories,
      syncDemoRepositoriesToState,
    ]
  );

  const handleCreateTransaction = useCallback(
    async (payload: {
      accountId: string;
      direction: TransactionDirection;
      amount: number;
      category: string;
      label: string;
      channel: TransactionChannel;
      occurredAt?: string;
      attachmentName?: string;
      idempotencyKey?: string;
    }) => {
      const validation = validateWithZod(createTransactionSchema, payload);
      if (!validation.ok) {
        throw new AppError(validation.message, { code: 'VALIDATION' });
      }
      await repositories.ledger.createTransaction(validation.data);
      if (repositories.mode === 'DEMO') {
        await syncDemoRepositoriesToState();
      } else {
        await loadCloudData();
      }
      setFeedback({
        kind: 'success',
        message: 'Votre opération a bien été enregistrée.',
      });
    },
    [loadCloudData, repositories, syncDemoRepositoriesToState]
  );

  const effectiveBusinessId =
    spaceKind === 'BUSINESS' ? routeBusinessId ?? selectedBusinessId : null;
  const activeTransferOwnerUid =
    repositories.mode === 'AUTHENTICATED' ? user?.uid ?? '' : 'demo';

  const syncTransferIntentFromStorage = useCallback(() => {
    if (!authReady || authLoading) return;
    if (repositories.mode === 'AUTHENTICATED' && !activeTransferOwnerUid) {
      setTransferIntentState({
        status: 'NONE',
        intent: null,
        message: null,
        storageAvailable: transferIntentStorage.probe().available,
      });
      return;
    }
    const nextState = hydrateTransferAttemptRegistryFromStorage({
      storage: transferIntentStorage,
      registry: initiatedTransferAttemptsRef.current,
      mode: repositories.mode,
      ownerUid: activeTransferOwnerUid,
      spaceKind,
      activeBusinessId: effectiveBusinessId,
      accounts,
    });
    setTransferIntentState(nextState);
  }, [
    accounts,
    activeTransferOwnerUid,
    authLoading,
    authReady,
    effectiveBusinessId,
    repositories.mode,
    spaceKind,
    transferIntentStorage,
  ]);

  useEffect(() => {
    syncTransferIntentFromStorage();
  }, [syncTransferIntentFromStorage]);

  const reconcileTransferIntent = useCallback(() => {
    if (repositories.mode === 'AUTHENTICATED' && !activeTransferOwnerUid) {
      return;
    }
    if (transferIntentState.status === 'CORRUPTED') {
      transferIntentStorage.clearCorruptedKey(
        repositories.mode,
        activeTransferOwnerUid
      );
    } else if (transferIntentState.intent) {
      transferIntentStorage.removeIntent({
        mode: repositories.mode,
        ownerUid: activeTransferOwnerUid,
        transferGroupId: transferIntentState.intent.transferGroupId,
      });
      initiatedTransferAttemptsRef.current.delete(
        transferIntentState.intent.transferGroupId
      );
    }
    syncTransferIntentFromStorage();
  }, [
    activeTransferOwnerUid,
    repositories.mode,
    syncTransferIntentFromStorage,
    transferIntentState.intent,
    transferIntentState.status,
    transferIntentStorage,
  ]);

  const handleCreateTransfer = useCallback(
    async (payload: CreateTransferDto): Promise<TransferExecutionResult> => {
      try {
        const result = await executeTransferWithSync({
          payload,
          accounts,
          mode: repositories.mode,
          initiatedAttempts: initiatedTransferAttemptsRef.current,
          intentPersistence: {
            storage: transferIntentStorage,
            mode: repositories.mode,
            ownerUid: activeTransferOwnerUid,
            spaceKind,
            activeBusinessId: effectiveBusinessId,
            personalSpaceId: personalSpace?.id ?? null,
          },
          createTransfer: (input) => repositories.ledger.createTransfer(input),
          syncAfterTransfer: async () => {
            if (repositories.mode === 'DEMO') {
              const overview = await syncDemoRepositoriesToState();
              return {
                ok: true,
                accounts: overview.accounts,
                transactions: overview.transactions,
              };
            }
            const cloudSync = await loadCloudData();
            return {
              ok: cloudSync.overviewOk,
              accounts: cloudSync.accounts,
              transactions: cloudSync.transactions,
            };
          },
        });

        setFeedback({
          kind: result.balancesSynced ? 'success' : 'warning',
          message: result.balancesSynced
            ? 'Le transfert lié a bien été enregistré.'
            : 'Le transfert lié a bien été enregistré. La mise à jour des soldes est en cours de synchronisation.',
        });

        return result;
      } finally {
        syncTransferIntentFromStorage();
      }
    },
    [
      accounts,
      activeTransferOwnerUid,
      effectiveBusinessId,
      loadCloudData,
      personalSpace?.id,
      repositories,
      spaceKind,
      syncDemoRepositoriesToState,
      syncTransferIntentFromStorage,
      transferIntentStorage,
    ]
  );

  useEffect(() => {
    setCompensationError(null);
  }, [pendingCompensationTx?.id]);

  const clearCompensationError = useCallback(() => {
    setCompensationError(null);
  }, []);

  const executeCompensation = useCallback(async () => {
    const orig = pendingCompensationTx;
    if (!orig || compensatingRef.current) return;

    compensatingRef.current = true;
    setCompensating(true);
    setCompensationError(null);
    try {
      const validation = validateWithZod(createCompensationSchema, {
        originalTransactionId: orig.id,
      });
      if (!validation.ok) {
        throw new AppError(validation.message, { code: 'VALIDATION' });
      }
      await repositories.ledger.createCompensation(validation.data);
      if (repositories.mode === 'DEMO') {
        await syncDemoRepositoriesToState();
      } else {
        await loadCloudData();
      }
      setCompensationError(null);
      setPendingCompensationTx(null);
      setFeedback({
        kind: 'success',
        message: 'L’écriture compensatoire a bien été enregistrée.',
      });
    } catch (err: unknown) {
      const appErr = normalizeAppError(
        err,
        'Nous n’avons pas pu enregistrer cette écriture compensatoire.'
      );
      setCompensationError(appErr.message);
    } finally {
      compensatingRef.current = false;
      setCompensating(false);
    }
  }, [
    loadCloudData,
    pendingCompensationTx,
    repositories,
    syncDemoRepositoriesToState,
  ]);

  /* ---------- Handlers interactifs UI Kit (Budgets, Épargne, CRM, Facturation, Fournisseurs) ---------- */
  const handleToggleArchiveAccount = useCallback(
    async (accountId: string) => {
      if (repositories.accounts.capabilities.canArchive) {
        const updated = await repositories.accounts.toggleArchiveAccount(accountId);
        setAccounts((prev) =>
          prev.map((a) => (a.id === accountId ? { ...a, status: updated.status } : a))
        );
        setFeedback({
          kind: 'success',
          message:
            updated.status === 'ARCHIVÉ'
              ? 'Le compte a été archivé. Son historique immuable reste consultable.'
              : 'Le compte a été réactivé.',
        });
        return;
      }

      let nextLabel = 'ARCHIVÉ';
      setAccounts((prev) =>
        prev.map((a) => {
          if (a.id !== accountId) return a;
          const nextStatus = a.status === 'ARCHIVÉ' ? 'ACTIF' : 'ARCHIVÉ';
          nextLabel = nextStatus;
          return { ...a, status: nextStatus };
        })
      );
      setFeedback({
        kind: 'success',
        message:
          nextLabel === 'ARCHIVÉ'
            ? 'Le compte a été archivé. Son historique immuable reste consultable.'
            : 'Le compte a été réactivé.',
      });
    },
    [repositories]
  );

  const handleAddBudget = useCallback(
    async (budget: Omit<BudgetItem, 'id' | 'spent'>) => {
      const created: BudgetItem = repositories.personalOperations
        ? await repositories.personalOperations.addBudget(budget)
        : {
            ...budget,
            id: createTechnicalId('bud'),
            spent: 0,
          };
      setBudgets((prev) => [created, ...prev]);
      setFeedback({
        kind: 'success',
        message: `Le budget « ${created.name || created.category} » a bien été créé.`,
      });
    },
    [repositories]
  );

  const handleAddSavingsGoal = useCallback(
    async (goal: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>) => {
      const linkedAcc = goal.linkedAccountId
        ? accounts.find((a) => a.id === goal.linkedAccountId)
        : undefined;
      const initialAmount =
        goal.mode === 'LINKED_ACCOUNT' && linkedAcc
          ? Math.max(0, linkedAcc.computedBalance)
          : 0;
      const goalWithLinked: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'> = {
        ...goal,
        linkedAccountName: linkedAcc?.name ?? goal.linkedAccountName,
      };
      const created: SavingsGoal = repositories.personalOperations
        ? await repositories.personalOperations.addSavingsGoal(goalWithLinked, initialAmount)
        : {
            ...goalWithLinked,
            id: createTechnicalId('sav'),
            currentAmount: initialAmount,
            contributions: [],
          };
      setSavingsGoals((prev) => [created, ...prev]);
      setFeedback({
        kind: 'success',
        message: `L’objectif d’épargne « ${created.title} » a bien été créé.`,
      });
    },
    [accounts, repositories]
  );

  const handleAddSavingsContribution = useCallback(
    async (goalId: string, amount: number, note: string) => {
      if (repositories.personalOperations) {
        const contrib = await repositories.personalOperations.addSavingsContribution(
          goalId,
          amount,
          note
        );
        setSavingsGoals((prev) =>
          prev.map((g) => {
            if (g.id !== goalId) return g;
            return {
              ...g,
              currentAmount: g.currentAmount + contrib.amount,
              contributions: [contrib, ...(g.contributions ?? [])],
            };
          })
        );
      } else {
        const today = new Date().toISOString().slice(0, 10);
        setSavingsGoals((prev) =>
          prev.map((g) => {
            if (g.id !== goalId) return g;
            const contrib = {
              id: createTechnicalId('contrib'),
              goalId,
              amount,
              currency: g.currency,
              date: today,
              note,
            };
            return {
              ...g,
              currentAmount: g.currentAmount + amount,
              contributions: [contrib, ...(g.contributions ?? [])],
            };
          })
        );
      }
      setFeedback({
        kind: 'success',
        message: 'Votre versement d’épargne a bien été enregistré.',
      });
    },
    [repositories]
  );

  const handleSwitchSavingsMode = useCallback(
    async (
      goalId: string,
      nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT',
      accountId?: string
    ) => {
      const linkedAcc = accountId
        ? accounts.find((a) => a.id === accountId)
        : undefined;
      if (repositories.personalOperations) {
        await repositories.personalOperations.switchSavingsMode(
          goalId,
          nextMode,
          linkedAcc?.id,
          linkedAcc?.name
        );
      }
      setSavingsGoals((prev) =>
        prev.map((g) => {
          if (g.id !== goalId) return g;
          return {
            ...g,
            mode: nextMode,
            linkedAccountId:
              nextMode === 'LINKED_ACCOUNT' ? linkedAcc?.id : undefined,
            linkedAccountName:
              nextMode === 'LINKED_ACCOUNT' ? linkedAcc?.name : undefined,
            currentAmount: nextMode === 'LINKED_ACCOUNT'
              ? Math.max(0, linkedAcc?.computedBalance ?? 0)
              : (g.contributions ?? []).reduce((total, contribution) => total + contribution.amount, 0),
          };
        })
      );
      setFeedback({
        kind: 'success',
        message:
          nextMode === 'LINKED_ACCOUNT'
            ? 'L’objectif est désormais associé à un compte réel sans double comptage.'
            : 'L’objectif est repassé en enveloppe virtuelle flexible.',
      });
    },
    [accounts, repositories]
  );

  const handleAddContact = useCallback(
    async (contact: Omit<ClientProspect, 'id'>) => {
      const created: ClientProspect = repositories.operations
        ? await repositories.operations.addContact(contact)
        : {
            ...contact,
            id: createTechnicalId('cl'),
          };
      setClients((prev) => [created, ...prev]);
      setFeedback({
        kind: 'success',
        message: `Le contact « ${created.name} » a bien été ajouté.`,
      });
    },
    [repositories]
  );

  const handleUpdateContactPipeline = useCallback(
    async (contactId: string, stage: PipelineStatus) => {
      const existing = clients.find((c) => c.id === contactId);
      const nextType: 'CLIENT' | 'PROSPECT' =
        stage === 'Gagné' || stage === 'Client'
          ? 'CLIENT'
          : existing?.type ?? 'PROSPECT';
      if (repositories.operations) {
        await repositories.operations.updateContactPipeline(
          contactId,
          stage,
          nextType
        );
      }
      setClients((prev) =>
        prev.map((c) =>
          c.id === contactId
            ? {
                ...c,
                pipelineStatus: stage,
                type: stage === 'Gagné' || stage === 'Client' ? 'CLIENT' : c.type,
              }
            : c
        )
      );
      setFeedback({
        kind: 'success',
        message: `Le statut du pipeline a été mis à jour vers « ${stage} ».`,
      });
    },
    [clients, repositories]
  );

  const handleConvertProspect = useCallback(
    async (clientId: string) => {
      if (repositories.operations) {
        await repositories.operations.updateContactPipeline(
          clientId,
          'Client',
          'CLIENT'
        );
      }
      setClients((prev) =>
        prev.map((c) =>
          c.id === clientId
            ? { ...c, type: 'CLIENT', pipelineStatus: 'Client' }
            : c
        )
      );
      setFeedback({
        kind: 'success',
        message:
          'Le prospect a été converti en client en conservant tout son historique.',
      });
    },
    [repositories]
  );

  const handleAddQuote = useCallback(
    async (quote: Omit<QuoteItem, 'id'>) => {
      if (repositories.operations) {
        const created = await repositories.operations.addQuote(quote);
        setQuotes((prev) => [created, ...prev]);
        setFeedback({
          kind: 'success',
          message: created.reference
            ? `Le devis ${created.reference} a bien été enregistré.`
            : 'Le devis a bien été enregistré.',
        });
        return;
      }

      let nextReference = quote.reference;
      if (repositories.mode === 'DEMO') {
        const counterRegistry = demoStoreRef.current!.referenceCounters;
        const scope = { kind: 'BUSINESS' as const, spaceId: quote.businessSpaceId };
        const existingSpaceQuoteRefs = quotes
          .filter((q) => q.businessSpaceId === quote.businessSpaceId)
          .map((q) => q.reference);
        if (
          nextReference &&
          isValidBusinessReference(nextReference, 'DEV') &&
          !existingSpaceQuoteRefs.some(
            (r) => r?.trim().toUpperCase() === nextReference!.trim().toUpperCase()
          )
        ) {
          counterRegistry.seedDocumentReference(scope, nextReference);
        } else {
          nextReference = counterRegistry.allocateNext(
            scope,
            'DEV',
            quote.issuedAt,
            existingSpaceQuoteRefs
          );
        }
      } else {
        // En mode AUTHENTICATED sans Firestore, la référence séquentielle ne doit jamais être fabriquée côté client
        nextReference =
          quote.reference && isValidBusinessReference(quote.reference, 'DEV')
            ? quote.reference
            : undefined;
      }

      const created: QuoteItem = {
        ...quote,
        id: createTechnicalId('qt'),
        reference: nextReference,
      };
      setQuotes((prev) => [created, ...prev]);
      setFeedback({
        kind: 'success',
        message: created.reference
          ? `Le devis ${created.reference} a bien été enregistré.`
          : 'Le devis a bien été enregistré.',
      });
    },
    [quotes, repositories]
  );

  const handleConvertQuoteToInvoice = useCallback(
    async (quote: QuoteItem) => {
      const liveQuote = quotes.find((q) => q.id === quote.id) ?? quote;
      if (liveQuote.status === 'Converti') {
        throw new AppError('Ce devis a déjà été converti en facture.', {
          code: 'VALIDATION',
        });
      }
      if (
        invoices.some(
          (inv) =>
            inv.businessSpaceId === liveQuote.businessSpaceId &&
            inv.sourceQuoteId === liveQuote.id
        )
      ) {
        throw new AppError('Une facture existe déjà pour ce devis.', {
          code: 'VALIDATION',
        });
      }
      if (convertingQuoteIdsRef.current.has(liveQuote.id)) {
        throw new AppError('Une conversion est déjà en cours pour ce devis.', {
          code: 'VALIDATION',
        });
      }

      convertingQuoteIdsRef.current.add(liveQuote.id);
      try {
        if (repositories.operations) {
          const newInv = await repositories.operations.convertQuoteToInvoice(liveQuote);
          setInvoices((prev) => [newInv, ...prev]);
          setQuotes((prev) =>
            prev.map((q) => (q.id === liveQuote.id ? { ...q, status: 'Converti' } : q))
          );
          setFeedback({
            kind: 'success',
            message: newInv.reference
              ? `Le devis ${liveQuote.reference ?? ''} a été converti en facture verrouillée ${newInv.reference}.`.replace(/\s+/g, ' ').trim()
              : 'Le devis a été converti en facture verrouillée.',
          });
          return;
        }

        const today = new Date().toISOString().slice(0, 10);
        const due = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
        const invRef =
          repositories.mode === 'DEMO'
            ? demoStoreRef.current!.referenceCounters.allocateNext(
                { kind: 'BUSINESS', spaceId: liveQuote.businessSpaceId },
                'FAC',
                today,
                invoices
                  .filter((i) => i.businessSpaceId === liveQuote.businessSpaceId)
                  .map((i) => i.reference)
              )
            : undefined;

        const newInv: InvoiceItem = {
          id: createTechnicalId('inv'),
          businessSpaceId: liveQuote.businessSpaceId,
          activityId: liveQuote.activityId,
          reference: invRef,
          sourceQuoteId: liveQuote.id,
          quoteRef: liveQuote.reference,
          invoiceType: 'Facture standard',
          clientName: liveQuote.clientName,
          amount: liveQuote.amount,
          paidAmount: 0,
          currency: liveQuote.currency,
          status: 'ÉMISE',
          locked: true,
          issuedAt: today,
          dueDate: due,
        };
        setInvoices((prev) => [newInv, ...prev]);
        setQuotes((prev) =>
          prev.map((q) => (q.id === liveQuote.id ? { ...q, status: 'Converti' } : q))
        );
        setFeedback({
          kind: 'success',
          message: invRef
            ? `Le devis ${liveQuote.reference ?? ''} a été converti en facture verrouillée ${invRef}.`.replace(/\s+/g, ' ').trim()
            : 'Le devis a été converti en facture verrouillée.',
        });
      } finally {
        convertingQuoteIdsRef.current.delete(liveQuote.id);
      }
    },
    [invoices, quotes, repositories]
  );

  const handleCreateCreditNote = useCallback(
    async (invoice: InvoiceItem) => {
      const liveInvoice = invoices.find((inv) => inv.id === invoice.id) ?? invoice;
      if (liveInvoice.invoiceType === 'Avoir') {
        throw new AppError(
          'Impossible d’émettre un avoir sur un avoir existant.',
          { code: 'VALIDATION' }
        );
      }
      if (liveInvoice.status === 'ANNULÉE') {
        throw new AppError('Cette facture est déjà annulée.', {
          code: 'VALIDATION',
        });
      }
      if (
        Boolean(liveInvoice.creditNoteRef) ||
        invoices.some(
          (inv) =>
            inv.businessSpaceId === liveInvoice.businessSpaceId &&
            inv.linkedInvoiceId === liveInvoice.id
        )
      ) {
        throw new AppError(
          'Un avoir d’annulation existe déjà pour cette facture.',
          { code: 'VALIDATION' }
        );
      }
      if (creditNotePendingIdsRef.current.has(liveInvoice.id)) {
        throw new AppError(
          'L’émission d’un avoir est déjà en cours pour cette facture.',
          { code: 'VALIDATION' }
        );
      }

      creditNotePendingIdsRef.current.add(liveInvoice.id);
      try {
        if (repositories.operations) {
          const creditNote = await repositories.operations.createCreditNote(liveInvoice);
          setInvoices((prev) => [
            creditNote,
            ...prev.map((inv) =>
              inv.id === liveInvoice.id
                ? {
                    ...inv,
                    status: 'ANNULÉE' as const,
                    creditNoteRef: creditNote.reference,
                  }
                : inv
            ),
          ]);
          setFeedback({
            kind: 'success',
            message: creditNote.reference
              ? `L’avoir d’annulation ${creditNote.reference} a bien été émis pour ${liveInvoice.reference ?? 'la facture'}.`
              : 'L’avoir d’annulation a bien été émis.',
          });
          return;
        }

        const today = new Date().toISOString().slice(0, 10);
        const creditRef =
          repositories.mode === 'DEMO'
            ? demoStoreRef.current!.referenceCounters.allocateNext(
                { kind: 'BUSINESS', spaceId: liveInvoice.businessSpaceId },
                'AVO',
                today,
                invoices
                  .filter((i) => i.businessSpaceId === liveInvoice.businessSpaceId)
                  .map((i) => i.reference)
              )
            : undefined;

        const creditNote: InvoiceItem = {
          id: createTechnicalId('avo'),
          businessSpaceId: liveInvoice.businessSpaceId,
          activityId: liveInvoice.activityId,
          reference: creditRef,
          invoiceType: 'Avoir',
          clientName: liveInvoice.clientName,
          amount: liveInvoice.amount,
          paidAmount: liveInvoice.amount,
          currency: liveInvoice.currency,
          status: 'PAYÉE',
          locked: true,
          issuedAt: today,
          dueDate: today,
          linkedInvoiceId: liveInvoice.id,
          linkedInvoiceRef: liveInvoice.reference,
          creditNoteRef: liveInvoice.reference,
        };
        setInvoices((prev) => [
          creditNote,
          ...prev.map((inv) =>
            inv.id === liveInvoice.id
              ? { ...inv, status: 'ANNULÉE' as const, creditNoteRef: creditRef }
              : inv
          ),
        ]);
        setFeedback({
          kind: 'success',
          message: creditRef
            ? `L’avoir d’annulation ${creditRef} a bien été émis pour ${liveInvoice.reference ?? 'la facture'}.`
            : 'L’avoir d’annulation a bien été émis.',
        });
      } finally {
        creditNotePendingIdsRef.current.delete(liveInvoice.id);
      }
    },
    [invoices, repositories]
  );

  const handleAddBusinessPayment = useCallback(
    async (payload: {
      workspaceId: string;
      activityId?: string | 'ALL' | null;
      invoiceRef: string;
      amount: number;
      fees: number;
      method: string;
      destinationAccount: string;
      status: 'Confirmé' | 'En attente';
    }) => {
      const targetBusiness = assertAccessibleBusinessWorkspace(
        businessSpaces,
        payload.workspaceId
      );
      const matchedInvoice = invoices.find(
        (inv) =>
          inv.businessSpaceId === targetBusiness.id &&
          inv.reference === payload.invoiceRef
      );
      const paidAt = new Date().toISOString().slice(0, 10);
      const paymentRefCode =
        repositories.mode === 'DEMO'
          ? demoStoreRef.current!.referenceCounters.allocateNext(
              { kind: 'BUSINESS', spaceId: targetBusiness.id },
              'PAY',
              paidAt,
              payments
                .filter((p) => p.businessSpaceId === targetBusiness.id)
                .map((p) => p.referenceCode)
            )
          : undefined;

      const draftPay = buildBusinessPaymentRecord({
        businessSpaces,
        workspaceId: payload.workspaceId,
        activityId: payload.activityId,
        invoiceId: matchedInvoice?.id,
        invoiceRef: payload.invoiceRef,
        referenceCode: paymentRefCode,
        amount: payload.amount,
        fees: payload.fees,
        method: payload.method,
        destinationAccount: payload.destinationAccount,
        status: payload.status,
        paidAt,
      });

      const newPay = repositories.operations
        ? await repositories.operations.addBusinessPayment(draftPay)
        : draftPay;

      setPayments((prev) => [newPay, ...prev]);

      if (payload.status === 'Confirmé') {
        setInvoices((prev) =>
          prev.map((inv) => {
            if (
              inv.businessSpaceId !== newPay.businessSpaceId ||
              (newPay.invoiceId
                ? inv.id !== newPay.invoiceId
                : inv.reference !== payload.invoiceRef)
            ) {
              return inv;
            }
            const nextPaid = Math.min(inv.amount, inv.paidAmount + payload.amount);
            return {
              ...inv,
              paidAmount: nextPaid,
              status: nextPaid >= inv.amount ? 'PAYÉE' : 'PARTIELLE',
            };
          })
        );
        setFeedback({
          kind: 'success',
          message: newPay.referenceCode
            ? `Encaissement confirmé ${newPay.referenceCode} enregistré pour la facture ${payload.invoiceRef}.`
            : `Encaissement confirmé enregistré pour la facture ${payload.invoiceRef}.`,
        });
      } else {
        setFeedback({
          kind: 'warning',
          message: `Paiement en attente enregistré : les créances sur ${payload.invoiceRef} restent inchangées jusqu’à confirmation.`,
        });
      }
    },
    [businessSpaces, invoices, payments, repositories]
  );


  const handleUpsertBusinessSupplier = useCallback(async (input: UpsertBusinessSupplierInput) => {
    try {
      assertAccessibleBusinessWorkspace(businessSpaces, input.businessSpaceId);
      const saved = await repositories.suppliers.upsert(input);
      setSuppliers((current) => {
        const withoutCurrent = current.filter((supplier) => supplier.id !== saved.id);
        return [...withoutCurrent, saved].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      });
      setFeedback({ kind: 'success', message: 'Fiche fournisseur enregistrée.' });
      return saved;
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible d’enregistrer la fiche fournisseur.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, repositories.suppliers]);

  const handleArchiveBusinessSupplier = useCallback(async (businessSpaceId: string, supplierId: string) => {
    try {
      assertAccessibleBusinessWorkspace(businessSpaces, businessSpaceId);
      await repositories.suppliers.archive(businessSpaceId, supplierId);
      setSuppliers((current) => current.filter((supplier) => supplier.id !== supplierId));
      setFeedback({ kind: 'success', message: 'Fournisseur archivé.' });
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible d’archiver ce fournisseur.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, repositories.suppliers]);

  const handleUpsertProjectBudget = useCallback(async (input: UpsertProjectBudgetInput) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, input.workspaceId);
      const activityId = assertValidActivityIdForWorkspace(business, input.activityId);
      if (!activityId) throw new AppError('Sélectionnez une activité valide pour ce budget.', { code: 'VALIDATION' });
      const saved = await repositories.projectBudgets.upsert({ ...input, activityId });
      setProjectBudgets((current) => [
        saved,
        ...current.filter((budget) => budget.id !== saved.id),
      ]);
      setFeedback({ kind: 'success', message: 'Budget projet enregistré.' });
      return saved;
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible d’enregistrer le budget projet.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, repositories.projectBudgets]);

  const handleAssignExpenseToProjectBudget = useCallback(async (
    expenseId: string, budgetId: string | null, lineId: string | null
  ) => {
    const expense = expenses.find((item) => item.id === expenseId);
    if (!expense) throw new AppError('Dépense introuvable.', { code: 'NOT_FOUND' });
    if (!businessSpaces.some((space) => space.id === expense.businessSpaceId)) {
      throw new AppError('Espace professionnel inaccessible.', { code: 'VALIDATION' });
    }
    await repositories.projectBudgets.assignExpense({
      expenseId, budgetId, lineId, idempotencyKey: crypto.randomUUID(),
      workspaceId: expense.businessSpaceId, activityId: expense.activityId,
      currency: expense.currency, amount: expense.amount,
      previousBudgetId: expense.projectBudgetId, previousLineId: expense.projectBudgetLineId,
    });
    if (isDemoMode) {
      setExpenses((current) => current.map((item) => item.id === expenseId
        ? { ...item, projectBudgetId: budgetId, projectBudgetLineId: lineId } : item));
      const refreshedBudgets = await repositories.projectBudgets.load(expense.businessSpaceId);
      setProjectBudgets((current) => [
        ...current.filter((budget) => budget.businessSpaceId !== expense.businessSpaceId),
        ...refreshedBudgets,
      ]);
    } else {
      const [refreshedExpenses, refreshedBudgets] = await Promise.all([
        repositories.expenses.loadBusinessExpenses(),
        repositories.projectBudgets.load(expense.businessSpaceId),
      ]);
      setExpenses(refreshedExpenses);
      setProjectBudgets((current) => [
        ...current.filter((budget) => budget.businessSpaceId !== expense.businessSpaceId),
        ...refreshedBudgets,
      ]);
    }
    setFeedback({ kind: 'success', message: 'Rattachement budgétaire enregistré.' });
  }, [businessSpaces, expenses, isDemoMode, repositories]);

  const handleUpsertRecurringExpense = useCallback(async (input: UpsertRecurringExpenseInput) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, input.workspaceId);
      const activityId = assertValidActivityIdForWorkspace(business, input.activityId);
      if (!activityId) throw new AppError('Sélectionnez une activité valide pour cette charge récurrente.', { code: 'VALIDATION' });
      const saved = await repositories.recurringExpenses.upsert({ ...input, activityId });
      setRecurringExpenses((current) => [
        ...(saved.status === 'archived' ? [] : [saved]),
        ...current.filter((item) => item.id !== saved.id),
      ]);
      setFeedback({
        kind: 'success',
        message: saved.status === 'archived' ? 'Charge récurrente archivée.' : 'Modèle de charge récurrente enregistré.',
      });
      return saved;
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible d’enregistrer ce modèle de charge récurrente.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, repositories.recurringExpenses]);

  const handleRecordRecurringExpense = useCallback(async (templateId: string) => {
    const template = recurringExpenses.find((item) => item.id === templateId);
    if (!template) throw new AppError('Modèle de charge récurrente introuvable.', { code: 'NOT_FOUND' });
    const business = assertAccessibleBusinessWorkspace(businessSpaces, template.businessSpaceId);
    const activityId = assertValidActivityIdForWorkspace(business, template.activityId);
    if (activityId !== template.activityId) {
      throw new AppError('Cette charge récurrente ne correspond plus à une activité accessible.', { code: 'VALIDATION' });
    }
    if (template.status !== 'active') {
      throw new AppError('Cette charge récurrente est suspendue ou archivée.', { code: 'VALIDATION' });
    }

    const result = await repositories.recurringExpenses.recordDue(template, crypto.randomUUID());
    const [templateRefresh, expenseRefresh] = await Promise.allSettled([
      repositories.recurringExpenses.load(template.businessSpaceId),
      repositories.expenses.loadBusinessExpenses(),
    ]);
    if (templateRefresh.status === 'fulfilled') {
      setRecurringExpenses((current) => [
        ...current.filter((item) => item.businessSpaceId !== template.businessSpaceId),
        ...templateRefresh.value,
      ]);
    } else {
      setRecurringExpenses((current) => current.map((item) => item.id === template.id
        ? { ...item, nextDueDate: result.nextDueDate, lastExpenseId: result.expenseId, lastRecordedAt: new Date().toISOString() }
        : item));
    }
    if (expenseRefresh.status === 'fulfilled') setExpenses(expenseRefresh.value);

    const refreshWarning = expenseRefresh.status === 'rejected' || templateRefresh.status === 'rejected';
    setFeedback({
      kind: refreshWarning ? 'error' : 'success',
      message: refreshWarning
        ? 'L’échéance a bien été enregistrée comme dette fournisseur, sans débit automatique. L’actualisation des données a échoué ; rechargez le module avant une nouvelle action.'
        : `Échéance du ${result.dueDate} enregistrée comme dette fournisseur. Aucun compte n’a été débité.`,
    });
    return result;
  }, [businessSpaces, recurringExpenses, repositories]);

  const refreshTeamForWorkspace = useCallback(async (workspaceId: string): Promise<string | null> => {
    try {
      const data = await repositories.team.load(workspaceId);
      setTeamMembers((current) => [
        ...current.filter((member) => member.businessSpaceId !== workspaceId),
        ...data.members,
      ]);
      setTeamInvitations((current) => [
        ...current.filter((invitation) => invitation.businessSpaceId !== workspaceId),
        ...data.invitations,
      ]);
      setTeamCapabilitiesByWorkspace((current) => ({ ...current, [workspaceId]: data.capabilities }));
      setTeamErrorsByWorkspace((current) => {
        const next = { ...current };
        delete next[workspaceId];
        return next;
      });
      return null;
    } catch (error: unknown) {
      const message = normalizeAppError(error, 'L’action a été enregistrée, mais le répertoire des collaborateurs n’a pas pu être actualisé.').message;
      setTeamErrorsByWorkspace((current) => ({ ...current, [workspaceId]: message }));
      return message;
    }
  }, [repositories.team]);

  const findTeamMember = useCallback((workspaceId: string, userId: string) => {
    const member = teamMembers.find((item) =>
      item.businessSpaceId === workspaceId && (item.userId ?? item.id) === userId
    );
    if (!member) throw new AppError('Collaborateur introuvable dans cet espace.', { code: 'NOT_FOUND' });
    return member;
  }, [teamMembers]);

  const handleCreateBusinessWorkspaceInvitation = useCallback(async (
    input: CreateBusinessWorkspaceInvitationInput
  ): Promise<CreateBusinessWorkspaceInvitationResult> => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, input.workspaceId);
      const activityAssignments = input.activityAssignments.map((assignment) => {
        const activityId = assertValidActivityIdForWorkspace(business, assignment.activityId);
        if (!activityId) throw new AppError('Sélectionnez une activité valide pour chaque accès.', { code: 'VALIDATION' });
        return { activityId, role: assignment.role };
      });
      const result = await repositories.team.createInvitation({
        ...input,
        workspaceId: business.id,
        email: input.email.trim().toLowerCase(),
        activityAssignments,
      });
      const refreshWarning = await refreshTeamForWorkspace(business.id);
      setFeedback({
        kind: refreshWarning || !result.emailSent ? 'error' : 'success',
        message: refreshWarning
          ? 'Invitation créée. Le lien reste disponible, mais la liste des invitations n’a pas pu être actualisée.'
          : result.emailSent
            ? 'Invitation créée et envoyée par e-mail.'
            : 'Invitation créée, mais aucun e-mail n’a été envoyé. Copiez le lien d’invitation pour le transmettre au collaborateur.',
      });
      return result;
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible de créer cette invitation.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, refreshTeamForWorkspace, repositories.team]);

  const handleRevokeBusinessWorkspaceInvitation = useCallback(async (workspaceId: string, invitationId: string) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, workspaceId);
      if (!teamInvitations.some((item) => item.businessSpaceId === business.id && item.id === invitationId && item.status === 'pending')) {
        throw new AppError('Cette invitation n’est plus en attente.', { code: 'NOT_FOUND' });
      }
      await repositories.team.revokeInvitation(business.id, invitationId);
      const refreshWarning = await refreshTeamForWorkspace(business.id);
      setFeedback({
        kind: refreshWarning ? 'error' : 'success',
        message: refreshWarning ? 'Invitation révoquée. Rechargez la liste pour actualiser son état.' : 'Invitation révoquée.',
      });
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible de révoquer cette invitation.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, refreshTeamForWorkspace, repositories.team, teamInvitations]);

  const handleSetBusinessWorkspaceMemberStatus = useCallback(async (
    workspaceId: string, userId: string, status: 'active' | 'suspended'
  ) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, workspaceId);
      findTeamMember(business.id, userId);
      await repositories.team.setMemberStatus(business.id, userId, status);
      const refreshWarning = await refreshTeamForWorkspace(business.id);
      setFeedback({
        kind: refreshWarning ? 'error' : 'success',
        message: refreshWarning ? 'Statut du collaborateur modifié. Actualisez le répertoire pour vérifier.' : status === 'suspended' ? 'Accès du collaborateur suspendu.' : 'Accès du collaborateur réactivé.',
      });
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible de modifier le statut de ce collaborateur.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, findTeamMember, refreshTeamForWorkspace, repositories.team]);

  const handleSetBusinessWorkspaceMemberRole = useCallback(async (
    workspaceId: string, userId: string, role: Exclude<WorkspaceMemberRole, 'owner'>
  ) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, workspaceId);
      findTeamMember(business.id, userId);
      await repositories.team.setMemberRole(business.id, userId, role);
      const refreshWarning = await refreshTeamForWorkspace(business.id);
      setFeedback({
        kind: refreshWarning ? 'error' : 'success',
        message: refreshWarning ? 'Rôle modifié. Actualisez le répertoire pour vérifier.' : 'Rôle du collaborateur modifié.',
      });
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible de modifier le rôle de ce collaborateur.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, findTeamMember, refreshTeamForWorkspace, repositories.team]);

  const handleSetBusinessActivityMemberRole = useCallback(async (
    workspaceId: string, userId: string, activityId: string, role: ActivityMemberRole | null
  ) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, workspaceId);
      findTeamMember(business.id, userId);
      const validActivityId = assertValidActivityIdForWorkspace(business, activityId);
      if (!validActivityId) throw new AppError('Cette activité n’appartient pas à cet espace professionnel.', { code: 'VALIDATION' });
      await repositories.team.setActivityRole(business.id, userId, validActivityId, role);
      const refreshWarning = await refreshTeamForWorkspace(business.id);
      setFeedback({
        kind: refreshWarning ? 'error' : 'success',
        message: refreshWarning ? 'Accès à l’activité modifié. Actualisez le répertoire pour vérifier.' : 'Accès à l’activité mis à jour.',
      });
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible de modifier cet accès à une activité.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, findTeamMember, refreshTeamForWorkspace, repositories.team]);

  const handleSetBusinessMemberPermissionOverrides = useCallback(async (
    workspaceId: string, userId: string, activityId: string | null, overrides: Record<string, boolean>
  ) => {
    try {
      const business = assertAccessibleBusinessWorkspace(businessSpaces, workspaceId);
      findTeamMember(business.id, userId);
      const validActivityId = activityId === null ? null : assertValidActivityIdForWorkspace(business, activityId);
      if (activityId !== null && !validActivityId) {
        throw new AppError('Cette activité n’appartient pas à cet espace professionnel.', { code: 'VALIDATION' });
      }
      await repositories.team.setPermissionOverrides(business.id, userId, validActivityId, overrides);
      const refreshWarning = await refreshTeamForWorkspace(business.id);
      setFeedback({
        kind: refreshWarning ? 'error' : 'success',
        message: refreshWarning ? 'Permissions modifiées. Actualisez le répertoire pour vérifier.' : 'Permissions personnalisées enregistrées.',
      });
    } catch (error: unknown) {
      const appError = normalizeAppError(error, 'Impossible d’enregistrer ces permissions personnalisées.');
      setFeedback({ kind: 'error', message: appError.message });
      throw appError;
    }
  }, [businessSpaces, findTeamMember, refreshTeamForWorkspace, repositories.team]);

  const handleAddBusinessExpense = useCallback(
    async (payload: {
      workspaceId: string;
      activityId?: string | 'ALL' | null;
      label: string;
      vendor: string;
      category: string;
      amount: number;
      currency?: ExpenseItem['currency'];
      stage: 'Payée' | 'Dette fournisseur' | 'Engagée';
      channel: TransactionChannel;
      accountId?: string | null;
      dueDate?: string | null;
      idempotencyKey?: string;
      projectBudgetId?: string | null;
      projectBudgetLineId?: string | null;
    }) => {
      if (Boolean(payload.projectBudgetId) !== Boolean(payload.projectBudgetLineId)) {
        throw new AppError('Sélectionnez un budget projet et une ligne budgétaire compatibles.', { code: 'VALIDATION' });
      }
      const draftExp = buildBusinessExpenseRecord({
        businessSpaces,
        workspaceId: payload.workspaceId,
        activityId: payload.activityId,
        label: payload.label,
        vendor: payload.vendor,
        category: payload.category,
        amount: payload.amount,
        currency: payload.currency,
        stage: payload.stage,
        channel: payload.channel,
      });
      if (payload.projectBudgetId && payload.projectBudgetLineId) {
        const selectedBudget = projectBudgets.find((budget) =>
          budget.id === payload.projectBudgetId && budget.businessSpaceId === draftExp.businessSpaceId
          && budget.activityId === draftExp.activityId && budget.currency === draftExp.currency
          && budget.status !== 'archived'
        );
        if (!selectedBudget || !selectedBudget.lines.some((line) => line.id === payload.projectBudgetLineId)) {
          throw new AppError('Le budget ou la ligne sélectionnée n’est plus compatible avec cette dépense. Actualisez les budgets puis réessayez.', { code: 'VALIDATION' });
        }
      }
      const newExp = await repositories.expenses.addBusinessExpense({
        workspaceId: draftExp.businessSpaceId,
        activityId: draftExp.activityId,
        label: draftExp.label,
        vendor: draftExp.vendor,
        category: draftExp.category,
        amount: draftExp.amount,
        currency: draftExp.currency,
        stage: draftExp.stage as 'Payée' | 'Dette fournisseur' | 'Engagée',
        channel: draftExp.channel,
        accountId: payload.accountId ?? null,
        dueDate: payload.dueDate ?? null,
        idempotencyKey: payload.idempotencyKey,
      });
      setExpenses((prev) => [newExp, ...prev]);
      if (payload.projectBudgetId && payload.projectBudgetLineId) {
        try {
          await repositories.projectBudgets.assignExpense({
            expenseId: newExp.id, budgetId: payload.projectBudgetId, lineId: payload.projectBudgetLineId,
            idempotencyKey: crypto.randomUUID(), workspaceId: newExp.businessSpaceId,
            activityId: newExp.activityId, currency: newExp.currency, amount: newExp.amount,
            previousBudgetId: null, previousLineId: null,
          });
          if (isDemoMode) {
            setExpenses((current) => current.map((item) => item.id === newExp.id
              ? { ...item, projectBudgetId: payload.projectBudgetId ?? null, projectBudgetLineId: payload.projectBudgetLineId ?? null } : item));
            const refreshedBudgets = await repositories.projectBudgets.load(newExp.businessSpaceId);
            setProjectBudgets((current) => [
              ...current.filter((budget) => budget.businessSpaceId !== newExp.businessSpaceId),
              ...refreshedBudgets,
            ]);
          } else {
            const [refreshedExpenses, refreshedBudgets] = await Promise.all([
              repositories.expenses.loadBusinessExpenses(),
              repositories.projectBudgets.load(newExp.businessSpaceId),
            ]);
            setExpenses(refreshedExpenses);
            setProjectBudgets((current) => [
              ...current.filter((budget) => budget.businessSpaceId !== newExp.businessSpaceId),
              ...refreshedBudgets,
            ]);
          }
          setFeedback({ kind: 'success', message: `La dépense « ${payload.label} » a été enregistrée et rattachée au projet.` });
          return;
        } catch {
          setFeedback({ kind: 'error', message: `La dépense « ${payload.label} » est enregistrée, mais son rattachement au budget n’a pas été confirmé. Vous pouvez le reprendre depuis le tableau des dépenses.` });
          return;
        }
      }
      setFeedback({
        kind: 'success',
        message: `La dépense « ${payload.label} » (${payload.stage}) a bien été enregistrée.`,
      });
    },
    [businessSpaces, isDemoMode, projectBudgets, repositories]
  );

  const handlePayBusinessExpense = useCallback(
    async (expenseId: string, accountId: string, amount: number) => {
      const updated = await repositories.expenses.payBusinessExpense(expenseId, accountId, amount);
      setExpenses((prev) => prev.map((expense) => expense.id === updated.id ? updated : expense));
      setFeedback({ kind: 'success', message: `Règlement de ${formatMoney(amount, updated.currency)} enregistré pour « ${updated.label} ».` });
    },
    [repositories]
  );

  const handleCancelBusinessExpense = useCallback(
    async (expenseId: string) => {
      await repositories.expenses.cancelBusinessExpense(expenseId);
      const refreshed = await repositories.expenses.loadBusinessExpenses();
      setExpenses(refreshed);
      setFeedback({ kind: 'success', message: 'La dépense a été annulée et sa réservation éventuelle a été libérée.' });
    },
    [repositories]
  );

  const handleApproveReminder = useCallback(
    async (invoiceRef: string, stage: string) => {
      const today = new Date().toISOString().slice(0, 10);
      const validStages: Array<ReminderLogEntry['stage']> = [
        'J-3',
        'J',
        'J+3',
        'J+7',
        'J+15',
      ];
      const safeStage: ReminderLogEntry['stage'] = validStages.includes(
        stage as ReminderLogEntry['stage']
      )
        ? (stage as ReminderLogEntry['stage'])
        : 'J+7';

      const existing = reminderLogs.find(
        (r) => r.invoiceRef === invoiceRef && r.stage === safeStage
      );

      if (repositories.operations) {
        const matchedInv = invoices.find(
          (inv) => (inv.reference ?? inv.id) === invoiceRef
        );
        const saved = await repositories.operations.approveReminder({
          existingReminderId: existing?.id,
          invoiceRef,
          clientName: existing?.clientName ?? matchedInv?.clientName ?? 'Client',
          stage: safeStage,
          daysOverdue: existing?.daysOverdue ?? 7,
          channel: existing?.channel ?? 'Email',
          loggedAt: today,
        });
        setReminderLogs((prev) =>
          existing
            ? prev.map((r) => (r.id === existing.id ? saved : r))
            : [saved, ...prev]
        );
      } else {
        setReminderLogs((prev) =>
          prev.map((r) =>
            r.invoiceRef === invoiceRef && r.stage === safeStage
              ? { ...r, status: 'Journalisé (manuel)', loggedAt: today }
              : r
          )
        );
      }

      setFeedback({
        kind: 'success',
        message: `Relance ${stage} pour la facture ${invoiceRef} validée manuellement.`,
      });
    },
    [invoices, reminderLogs, repositories]
  );

  const markAllNotificationsRead = useCallback(() => {
    const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    if (repositories.operations && unreadIds.length > 0) {
      void repositories.operations.markNotificationsRead(unreadIds).catch(() => {});
    }
  }, [notifications, repositories]);

  const markNotificationRead = useCallback(
    (id: string) => {
      setNotifications((prev) =>
        prev.map((item) => (item.id === id ? { ...item, read: true } : item))
      );
      if (repositories.operations) {
        void repositories.operations.markNotificationsRead([id]).catch(() => {});
      }
    },
    [repositories]
  );

  const initialBootstrapLoading =
    !authReady ||
    authLoading ||
    !workspaceReady ||
    (Boolean(user) &&
      globalSyncing &&
      moduleStates.spaces.status === 'loading' &&
      accounts.length === 0 &&
      !personalSpace &&
      businessSpaces.length === 0);

  return {
    // Auth & Session
    user,
    authReady,
    authLoading,
    authError,
    authActionPending,
    loggingOut,
    handleSignInWithGoogle,
    handleLogoutConfirm,

    // Sync & Loading States
    isDemoMode,
    workspaceReady,
    globalSyncing,
    initialBootstrapLoading,
    moduleStates,
    syncError,
    feedback,
    setFeedback,
    loadCloudData,
    retryModule,

    // Space Data
    personalSpace,
    businessSpaces,
    activeBusiness,
    selectedBusinessId,
    setSelectedBusinessId,
    selectedActivityId,
    setSelectedActivityId,
    accounts,
    personalAccounts,
    transactions,
    personalTransactions,
    personalEvolutionData,
    businessEvolutionData,
    budgets,
    projectBudgets,
    savingsGoals,
    clients,
    quotes,
    invoices,
    payments,
    expenses,
    suppliers,
    recurringExpenses,
    reminderLogs,
    notifications,
    unreadNotifCount,
    markAllNotificationsRead,
    markNotificationRead,
    syncProviders: isDemoMode ? DEMO_SYNC_PROVIDERS : [],
    taxCalendar: isDemoMode ? DEMO_TAX_CALENDAR : [],
    team: teamMembers,
    teamInvitations,
    teamErrorsByWorkspace,
    teamCapabilitiesByWorkspace,
    subscriptions: isDemoMode ? DEMO_SUBSCRIPTIONS : [],

    // Mutations & Action states
    creatingPersonalSpace,
    compensating,
    compensationError,
    clearCompensationError,
    logoutError,
    clearLogoutError,
    pendingCompensationTx,
    setPendingCompensationTx,
    transferIntentState,
    reconcileTransferIntent,
    handleCreatePersonalSpace,
    handleCreateBusiness,
    handleCreateActivity,
    handleCreateAccount,
    handleCreateTransaction,
    handleCreateTransfer,
    executeCompensation,
    handleToggleArchiveAccount,
    handleAddBudget,
    handleAddSavingsGoal,
    handleAddSavingsContribution,
    handleSwitchSavingsMode,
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
  };
}

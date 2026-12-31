import type { ExpenseItem, TransactionChannel } from '../shared/types.ts';
import type { ApiService } from '../services/api.service.ts';
import type { DemoWorkspaceStore } from '../types/repositories.ts';
import { AppError } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';

export interface CreateBusinessExpenseInput {
  workspaceId: string;
  activityId: string;
  label: string;
  vendor: string;
  category: string;
  amount: number;
  currency: ExpenseItem['currency'];
  stage: 'Payée' | 'Dette fournisseur' | 'Engagée';
  channel: TransactionChannel;
  accountId?: string | null;
  dueDate?: string | null;
  idempotencyKey?: string;
}

export interface BusinessExpensesRepository {
  loadBusinessExpenses(): Promise<ExpenseItem[]>;
  addBusinessExpense(input: CreateBusinessExpenseInput): Promise<ExpenseItem>;
  payBusinessExpense(expenseId: string, accountId: string, amount: number): Promise<ExpenseItem>;
  cancelBusinessExpense(expenseId: string): Promise<void>;
}

interface DurableIdempotencyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveDurableStorage(): DurableIdempotencyStorage {
  try {
    const storage = globalThis.localStorage;
    if (!storage) throw new Error('localStorage unavailable');
    const probe = 'nkawari:expense-idempotency:probe';
    storage.setItem(probe, 'ok');
    if (storage.getItem(probe) !== 'ok') throw new Error('localStorage read-back failed');
    storage.removeItem(probe);
    return storage;
  } catch {
    throw new AppError(
      'Le stockage sécurisé des tentatives est indisponible. Aucune opération financière n’a été envoyée. Autorisez le stockage du navigateur puis réessayez.',
      { code: 'SERVER', retryable: true }
    );
  }
}

function durableAttemptKey(
  storage: DurableIdempotencyStorage,
  storageKey: string,
  fingerprint: string,
  preferredKey?: string
): string {
  let existing: { key: string; fingerprint: string } | null = null;
  try {
    const raw = storage.getItem(storageKey);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed && typeof parsed === 'object'
        && 'key' in parsed && typeof parsed.key === 'string'
        && /^[0-9a-f-]{36}$/i.test(parsed.key)
        && 'fingerprint' in parsed && typeof parsed.fingerprint === 'string'
      ) {
        existing = { key: parsed.key, fingerprint: parsed.fingerprint };
      } else {
        throw new Error('invalid durable idempotency record');
      }
    }
  } catch {
    throw new AppError(
      'Impossible de lire la tentative financière en attente. Aucune nouvelle opération n’a été envoyée.',
      { code: 'SERVER', retryable: true }
    );
  }

  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      throw new AppError(
        'Une tentative de cette opération attend encore sa confirmation. Reprenez-la avec exactement les mêmes informations avant de modifier le montant ou le compte.',
        { code: 'VALIDATION', retryable: false }
      );
    }
    return existing.key;
  }

  const key = preferredKey && /^[0-9a-f-]{36}$/i.test(preferredKey)
    ? preferredKey
    : crypto.randomUUID();
  const record = JSON.stringify({ key, fingerprint });
  try {
    storage.setItem(storageKey, record);
    if (storage.getItem(storageKey) !== record) throw new Error('idempotency record read-back failed');
    return key;
  } catch {
    throw new AppError(
      'Impossible de conserver la clé de reprise de cette opération. Aucune opération financière n’a été envoyée.',
      { code: 'SERVER', retryable: true }
    );
  }
}

function clearDurableAttempt(storage: DurableIdempotencyStorage, storageKey: string): void {
  try {
    storage.removeItem(storageKey);
  } catch {
    // A confirmed operation must not be retried with a fresh key just because cleanup failed.
    // The next attempt will reuse the stored key and the server will return its idempotent replay.
  }
}

async function buildHashedExpenseStorageKey(kind: 'create' | 'pay', scope: string): Promise<string> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `nkawari:expense-idempotency:v2:${kind}:${hash}`;
  } catch {
    throw new AppError(
      'Impossible de préparer la clé de reprise sécurisée. Aucune opération financière n’a été envoyée.',
      { code: 'SERVER', retryable: true }
    );
  }
}

function buildExpenseCreationFingerprint(input: CreateBusinessExpenseInput): string {
  return JSON.stringify({
    workspaceId: input.workspaceId,
    activityId: input.activityId,
    label: input.label.trim(),
    vendor: input.vendor.trim() || 'Fournisseur divers',
    category: input.category,
    amount: input.amount,
    currency: input.currency,
    stage: input.stage,
    channel: input.channel,
    accountId: input.stage === 'Dette fournisseur' ? null : input.accountId ?? null,
    dueDate: input.dueDate ?? null,
  });
}

function buildExpensePaymentFingerprint(expenseId: string, accountId: string, amount: number): string {
  return JSON.stringify({ expenseId, accountId, amount });
}

interface RawBusinessExpense {
  id: string;
  workspace_id: string;
  activity_id: string;
  label: string;
  supplier_name: string;
  supplier_id: string;
  category: string;
  channel: TransactionChannel;
  amount: string | number;
  currency: ExpenseItem['currency'];
  status: 'committed' | 'payable' | 'paid' | 'cancelled';
  reservation_account_id: string | null;
  due_date: string | null;
  created_at: string;
  payments?: Array<{ amount: string | number }>;
}

function mapExpense(row: RawBusinessExpense): ExpenseItem | null {
  if (row.status === 'cancelled') return null;
  const paidAmount = (row.payments ?? []).reduce((sum, payment) => {
    const amount = Number(payment.amount);
    return sum + (Number.isFinite(amount) && amount > 0 ? amount : 0);
  }, 0);
  const amount = Number(row.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const stage =
    row.status === 'paid' ? 'Payée'
      : row.status === 'committed' ? 'Engagée'
        : 'Dette fournisseur';
  return {
    id: row.id,
    businessSpaceId: row.workspace_id,
    activityId: row.activity_id,
    label: row.label,
    vendor: row.supplier_name,
    supplierId: row.supplier_id,
    category: row.category,
    stage,
    amount,
    currency: row.currency,
    channel: row.channel ?? 'MANUAL',
    date: row.created_at.slice(0, 10),
    status: row.status === 'paid' ? 'VALIDÉE' : 'EN_ATTENTE',
    reservationAccountId: row.reservation_account_id,
    dueDate: row.due_date,
    paidAmount,
    remainingAmount: Math.max(0, amount - paidAmount),
  };
}

export class DemoBusinessExpensesRepository implements BusinessExpensesRepository {
  constructor(private readonly store: DemoWorkspaceStore) {}

  async loadBusinessExpenses(): Promise<ExpenseItem[]> {
    return this.store.expenses.map((expense) => ({ ...expense }));
  }

  async addBusinessExpense(input: CreateBusinessExpenseInput): Promise<ExpenseItem> {
    const created: ExpenseItem = {
      id: createTechnicalId('exp'),
      businessSpaceId: input.workspaceId,
      activityId: input.activityId,
      label: input.label.trim(),
      vendor: input.vendor.trim() || 'Fournisseur divers',
      category: input.category,
      amount: input.amount,
      currency: input.currency,
      stage: input.stage,
      channel: input.channel,
      date: new Date().toISOString().slice(0, 10),
      status: input.stage === 'Payée' ? 'VALIDÉE' : 'EN_ATTENTE',
      reservationAccountId: input.stage === 'Engagée' ? input.accountId ?? null : null,
      dueDate: input.dueDate ?? null,
      paidAmount: input.stage === 'Payée' ? input.amount : 0,
      remainingAmount: input.stage === 'Payée' ? 0 : input.amount,
    };
    this.store.expenses = [created, ...this.store.expenses];
    return created;
  }

  async payBusinessExpense(expenseId: string, _accountId: string, amount: number): Promise<ExpenseItem> {
    const current = this.store.expenses.find((expense) => expense.id === expenseId);
    if (!current) throw new AppError('Dépense introuvable.', { code: 'NOT_FOUND' });
    const paidAmount = (current.paidAmount ?? 0) + amount;
    if (amount <= 0 || paidAmount > current.amount) throw new AppError('Montant de règlement invalide.', { code: 'VALIDATION' });
    const updated: ExpenseItem = {
      ...current,
      stage: paidAmount >= current.amount ? 'Payée' : current.stage === 'Engagée' ? 'Engagée' : 'Dette fournisseur',
      status: paidAmount >= current.amount ? 'VALIDÉE' : 'EN_ATTENTE',
      paidAmount,
      remainingAmount: Math.max(0, current.amount - paidAmount),
      reservationAccountId: paidAmount >= current.amount ? null : current.reservationAccountId ?? null,
    };
    this.store.expenses = this.store.expenses.map((expense) => expense.id === expenseId ? updated : expense);
    return updated;
  }

  async cancelBusinessExpense(expenseId: string): Promise<void> {
    const current = this.store.expenses.find((expense) => expense.id === expenseId);
    if (!current) throw new AppError('Dépense introuvable.', { code: 'NOT_FOUND' });
    if ((current.paidAmount ?? 0) > 0) {
      throw new AppError('Une dépense déjà partiellement réglée ne peut pas être annulée.', { code: 'VALIDATION' });
    }
    this.store.expenses = this.store.expenses.filter((expense) => expense.id !== expenseId);
  }
}

export class AuthenticatedBusinessExpensesRepository implements BusinessExpensesRepository {
  constructor(
    private readonly api: ApiService,
    private readonly storage?: DurableIdempotencyStorage
  ) {}

  async loadBusinessExpenses(): Promise<ExpenseItem[]> {
    const pageSize = 200;
    const rows: RawBusinessExpense[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const page = await this.api.get<RawBusinessExpense[]>(
        `/api/business/expenses?limit=${pageSize}&offset=${offset}`,
        'Impossible de charger les dépenses professionnelles.'
      );
      if (!Array.isArray(page)) {
        throw new AppError('Le serveur a renvoyé une liste de dépenses invalide.', {
          code: 'SERVER',
          retryable: true,
        });
      }
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows.map(mapExpense).filter((expense): expense is ExpenseItem => expense !== null);
  }

  async addBusinessExpense(input: CreateBusinessExpenseInput): Promise<ExpenseItem> {
    if (input.stage === 'Engagée' && !input.accountId) {
      throw new AppError('Sélectionnez le compte à réserver pour cette dépense engagée.', {
        code: 'VALIDATION',
        retryable: false,
      });
    }
    if (input.stage === 'Payée' && !input.accountId) {
      throw new AppError('Sélectionnez le compte ayant réglé cette dépense.', {
        code: 'VALIDATION',
        retryable: false,
      });
    }
    const storage = this.storage ?? resolveDurableStorage();
    const fingerprint = buildExpenseCreationFingerprint(input);
    const storageKey = await buildHashedExpenseStorageKey('create', JSON.stringify({
      workspaceId: input.workspaceId,
      activityId: input.activityId,
    }));
    const idempotencyKey = durableAttemptKey(storage, storageKey, fingerprint, input.idempotencyKey);
    const response = await this.api.post<{ expense_id: string }>(
      '/api/business/expenses',
      {
        workspaceId: input.workspaceId,
        activityId: input.activityId,
        label: input.label,
        supplierName: input.vendor || 'Fournisseur divers',
        category: input.category,
        amount: input.amount,
        currency: input.currency,
        stage: input.stage,
        channel: input.channel,
        reservationAccountId: input.stage === 'Engagée' ? input.accountId : null,
        paymentAccountId: input.stage === 'Payée' ? input.accountId : null,
        dueDate: input.dueDate ?? null,
        idempotencyKey,
      },
      'Impossible d’enregistrer la dépense professionnelle.'
    );
    const refreshed = await this.loadBusinessExpenses();
    const created = refreshed.find((expense) => expense.id === response.expense_id);
    if (!created) {
      throw new AppError('La dépense a été enregistrée, mais sa confirmation de lecture a échoué. Actualisez le module avant toute nouvelle saisie.', {
        code: 'SERVER',
        retryable: true,
      });
    }
    clearDurableAttempt(storage, storageKey);
    return created;
  }

  async payBusinessExpense(expenseId: string, accountId: string, amount: number): Promise<ExpenseItem> {
    const storage = this.storage ?? resolveDurableStorage();
    const fingerprint = buildExpensePaymentFingerprint(expenseId, accountId, amount);
    const storageKey = await buildHashedExpenseStorageKey('pay', expenseId);
    const key = durableAttemptKey(storage, storageKey, fingerprint);
    await this.api.post(
      `/api/business/expenses/${expenseId}/pay`,
      { accountId, amount, idempotencyKey: key },
      'Impossible d’enregistrer le règlement de cette dépense.'
    );
    const refreshed = await this.loadBusinessExpenses();
    const updated = refreshed.find((expense) => expense.id === expenseId);
    if (!updated) throw new AppError('Le règlement a été traité, mais la dépense est introuvable après actualisation.', { code: 'SERVER', retryable: true });
    clearDurableAttempt(storage, storageKey);
    return updated;
  }

  async cancelBusinessExpense(expenseId: string): Promise<void> {
    await this.api.post(
      `/api/business/expenses/${expenseId}/cancel`,
      {},
      'Impossible d’annuler cette dépense.'
    );
  }
}

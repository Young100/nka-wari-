import type { ApiService } from '../services/api.service.ts';
import { AppError } from '../utils/errors.ts';
import type { BudgetItem, SavingsContribution, SavingsGoal } from '../shared/types.ts';

interface DurableSavingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveSavingsStorage(): DurableSavingsStorage {
  try {
    const storage = globalThis.localStorage;
    if (!storage) throw new Error('localStorage unavailable');
    const probe = 'nkawari:personal-savings:probe';
    storage.setItem(probe, 'ok');
    if (storage.getItem(probe) !== 'ok') throw new Error('storage read-back failed');
    storage.removeItem(probe);
    return storage;
  } catch {
    throw new AppError(
      'Le stockage de reprise est indisponible. Aucun versement n’a été envoyé. Autorisez le stockage du navigateur puis réessayez.',
      { code: 'SERVER', retryable: true }
    );
  }
}

async function hashSavingsKey(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function durableSavingsAttempt(
  storage: DurableSavingsStorage,
  storageKey: string,
  fingerprint: string
): Promise<string> {
  let existing: { key: string; fingerprint: string } | null = null;
  try {
    const raw = storage.getItem(storageKey);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object'
        && 'key' in parsed && typeof parsed.key === 'string'
        && /^[0-9a-f-]{36}$/i.test(parsed.key)
        && 'fingerprint' in parsed && typeof parsed.fingerprint === 'string') {
        existing = { key: parsed.key, fingerprint: parsed.fingerprint };
      } else throw new Error('invalid savings idempotency record');
    }
  } catch {
    throw new AppError('Impossible de lire le versement en attente. Aucune nouvelle opération n’a été envoyée.', {
      code: 'SERVER', retryable: true,
    });
  }
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      throw new AppError(
        'Un versement précédent attend encore sa confirmation. Reprenez-le avec le même montant et la même note avant de commencer un autre versement.',
        { code: 'VALIDATION', retryable: false }
      );
    }
    return existing.key;
  }
  const key = crypto.randomUUID();
  const record = JSON.stringify({ key, fingerprint });
  try {
    storage.setItem(storageKey, record);
    if (storage.getItem(storageKey) !== record) throw new Error('savings idempotency read-back failed');
    return key;
  } catch {
    throw new AppError('Impossible de conserver la clé de reprise du versement. Aucun versement n’a été envoyé.', {
      code: 'SERVER', retryable: true,
    });
  }
}

function clearSavingsAttempt(storage: DurableSavingsStorage, storageKey: string): void {
  try { storage.removeItem(storageKey); } catch { /* The confirmed operation must not be repeated. */ }
}

interface PersonalSnapshotDto {
  budgets: Array<Record<string, unknown>>;
  savingsGoals: Array<Record<string, unknown>>;
  contributions: Array<Record<string, unknown>>;
}

function toBudget(row: Record<string, unknown>): BudgetItem {
  return {
    id: String(row.id),
    name: typeof row.name === 'string' ? row.name : undefined,
    category: String(row.category),
    allocated: Number(row.allocated),
    spent: Number(row.spent ?? 0),
    currency: row.currency === 'EUR' || row.currency === 'USD' ? row.currency : 'XOF',
    period: String(row.period),
    periodKind: row.period_kind === 'Semaine' || row.period_kind === 'Année' ? row.period_kind : 'Mois',
    spaceScope: 'PERSONAL',
    rollover: Boolean(row.rollover),
    alertThreshold: row.alert_threshold === 50 || row.alert_threshold === 100 ? row.alert_threshold : 80,
    alertThresholds: Array.isArray(row.alert_thresholds) ? row.alert_thresholds.map((value) => String(value) === 'OVER' ? 'OVER' as const : Number(value) as 50 | 80 | 100).filter((value) => value === 'OVER' || [50,80,100].includes(value)) : undefined,
  };
}

function toContribution(row: Record<string, unknown>): SavingsContribution {
  return {
    id: String(row.id),
    goalId: String(row.goal_id),
    amount: Number(row.amount),
    currency: row.currency === 'EUR' || row.currency === 'USD' ? row.currency : 'XOF',
    date: String(row.contribution_date ?? row.date),
    note: String(row.note ?? ''),
  };
}

function toGoal(row: Record<string, unknown>, contributions: SavingsContribution[]): SavingsGoal {
  const mode = row.mode === 'LINKED_ACCOUNT' ? 'LINKED_ACCOUNT' : 'VIRTUAL_ENVELOPE';
  return {
    id: String(row.id),
    title: String(row.title),
    mode,
    linkedAccountId: typeof row.linked_account_id === 'string' ? row.linked_account_id : undefined,
    linkedAccountName: typeof row.linked_account_name === 'string' ? row.linked_account_name : undefined,
    targetAmount: Number(row.target_amount),
    currentAmount: Number(row.current_amount ?? 0),
    currency: row.currency === 'EUR' || row.currency === 'USD' ? row.currency : 'XOF',
    targetDate: String(row.target_date),
    contributions: contributions.filter((item) => item.goalId === String(row.id)),
  };
}

export class AuthenticatedPersonalOperationsRepository {
  readonly mode = 'AUTHENTICATED' as const;
  private readonly api: ApiService;
  private readonly getPersonalWorkspaceId: () => Promise<string | null>;
  private readonly storage?: DurableSavingsStorage;

  constructor(api: ApiService, getPersonalWorkspaceId: () => Promise<string | null>, storage?: DurableSavingsStorage) {
    this.api = api;
    this.getPersonalWorkspaceId = getPersonalWorkspaceId;
    this.storage = storage;
  }

  private async workspaceId(): Promise<string> {
    const id = await this.getPersonalWorkspaceId();
    if (!id) throw new Error('Votre espace personnel est introuvable. Rechargez votre espace.');
    return id;
  }

  async loadPersonalSnapshot(): Promise<{ budgets: BudgetItem[]; savingsGoals: SavingsGoal[] }> {
    const workspaceId = encodeURIComponent(await this.workspaceId());
    const snapshot = await this.api.get<PersonalSnapshotDto>(
      `/api/personal/operations?workspaceId=${workspaceId}`,
      'Impossible de charger vos budgets et objectifs d’épargne.'
    );
    const contributions = (snapshot.contributions ?? []).map(toContribution);
    return {
      budgets: (snapshot.budgets ?? []).map(toBudget),
      savingsGoals: (snapshot.savingsGoals ?? []).map((row) => toGoal(row, contributions)),
    };
  }

  async addBudget(input: Omit<BudgetItem, 'id' | 'spent'>): Promise<BudgetItem> {
    const row = await this.api.post<Record<string, unknown>>('/api/personal/budgets', {
      workspaceId: await this.workspaceId(),
      name: input.name ?? null,
      category: input.category,
      allocated: input.allocated,
      currency: input.currency,
      period: input.period,
      periodKind: input.periodKind ?? 'Mois',
      rollover: Boolean(input.rollover),
      alertThreshold: input.alertThreshold,
      alertThresholds: input.alertThresholds ?? [50, 80, 100, 'OVER'],
    }, 'Impossible d’enregistrer ce budget.');
    return toBudget(row);
  }

  async addSavingsGoal(
    input: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>,
    initialCurrentAmount: number
  ): Promise<SavingsGoal> {
    const row = await this.api.post<Record<string, unknown>>('/api/personal/savings-goals', {
      workspaceId: await this.workspaceId(),
      title: input.title,
      mode: input.mode,
      linkedAccountId: input.linkedAccountId ?? null,
      linkedAccountName: input.linkedAccountName ?? null,
      targetAmount: input.targetAmount,
      initialCurrentAmount,
      currency: input.currency,
      targetDate: input.targetDate,
    }, 'Impossible de créer cet objectif d’épargne.');
    return toGoal(row, []);
  }

  async addSavingsContribution(goalId: string, amount: number, note: string): Promise<SavingsContribution> {
    const storage = this.storage ?? resolveSavingsStorage();
    const fingerprint = await hashSavingsKey(JSON.stringify({
      goalId, amount, note: note.trim() || 'Versement d’épargne',
    }));
    const storageKey = 'nkawari:personal-savings:contribution:' + await hashSavingsKey(goalId);
    const requestId = await durableSavingsAttempt(storage, storageKey, fingerprint);
    const row = await this.api.post<Record<string, unknown>>(
      `/api/personal/savings-goals/${encodeURIComponent(goalId)}/contributions`,
      { amount, note, requestId },
      'Impossible d’enregistrer ce versement d’épargne.'
    );
    clearSavingsAttempt(storage, storageKey);
    return toContribution(row);
  }

  async switchSavingsMode(
    goalId: string,
    nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT',
    linkedAccountId?: string,
    linkedAccountName?: string
  ): Promise<void> {
    await this.api.request(
      `/api/personal/savings-goals/${encodeURIComponent(goalId)}/mode`,
      {
        method: 'PATCH',
        body: {
          mode: nextMode,
          linkedAccountId: linkedAccountId ?? null,
          linkedAccountName: linkedAccountName ?? null,
        },
        fallbackErrorMessage: 'Impossible de modifier le mode de cet objectif.',
      }
    );
  }
}

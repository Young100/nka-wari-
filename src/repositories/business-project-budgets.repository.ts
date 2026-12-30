import type { ApiService } from '../services/api.service.ts';
import type { CurrencyCode, ProjectBudget } from '../shared/types.ts';
import { AppError } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';

export interface ProjectBudgetLineInput {
  id?: string;
  label: string;
  allocatedAmount: number;
}
export interface UpsertProjectBudgetInput {
  workspaceId: string;
  activityId: string;
  budgetId?: string | null;
  title: string;
  clientName?: string | null;
  currency: CurrencyCode;
  status?: 'active' | 'archived';
  lines: ProjectBudgetLineInput[];
  idempotencyKey?: string;
}
export interface ProjectBudgetAssignmentInput {
  expenseId: string;
  budgetId: string | null;
  lineId: string | null;
  idempotencyKey: string;
  workspaceId: string;
  activityId: string;
  currency: CurrencyCode;
  amount: number;
  previousBudgetId?: string | null;
  previousLineId?: string | null;
}
export interface BusinessProjectBudgetsRepository {
  load(workspaceId: string): Promise<ProjectBudget[]>;
  upsert(input: UpsertProjectBudgetInput): Promise<ProjectBudget>;
  assignExpense(input: ProjectBudgetAssignmentInput): Promise<void>;
}

interface ProjectBudgetIdempotencyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
function resolveProjectBudgetStorage(): ProjectBudgetIdempotencyStorage {
  try {
    const storage = globalThis.localStorage;
    if (!storage) throw new Error('localStorage unavailable');
    const probe = 'nkawari:project-budget-idempotency:probe';
    storage.setItem(probe, 'ok');
    if (storage.getItem(probe) !== 'ok') throw new Error('storage read-back failed');
    storage.removeItem(probe);
    return storage;
  } catch {
    throw new AppError('Le stockage de reprise des budgets est indisponible. Aucune opération n’a été envoyée.', { code: 'SERVER', retryable: true });
  }
}
async function digestProjectBudgetValue(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function durableProjectBudgetAttempt(
  storage: ProjectBudgetIdempotencyStorage,
  scope: string,
  fingerprint: string,
  preferredKey?: string
): Promise<{ storageKey: string; key: string }> {
  const storageKey = 'nkawari:project-budget-idempotency:' + await digestProjectBudgetValue(scope);
  let existing: { key: string; fingerprint: string } | null = null;
  try {
    const raw = storage.getItem(storageKey);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && 'key' in parsed && typeof parsed.key === 'string'
        && 'fingerprint' in parsed && typeof parsed.fingerprint === 'string') {
        existing = { key: parsed.key, fingerprint: parsed.fingerprint };
      } else throw new Error('invalid idempotency record');
    }
  } catch {
    throw new AppError('Impossible de lire la tentative de budget en attente. Aucune nouvelle opération n’a été envoyée.', { code: 'SERVER', retryable: true });
  }
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      throw new AppError('Une tentative de budget attend encore sa confirmation. Reprenez-la avec exactement les mêmes informations avant de la modifier.', { code: 'VALIDATION', retryable: false });
    }
    return { storageKey, key: existing.key };
  }
  const key = preferredKey && /^[0-9a-f-]{36}$/i.test(preferredKey) ? preferredKey : crypto.randomUUID();
  const record = JSON.stringify({ key, fingerprint });
  try {
    storage.setItem(storageKey, record);
    if (storage.getItem(storageKey) !== record) throw new Error('idempotency record read-back failed');
  } catch {
    throw new AppError('Impossible de conserver la clé de reprise du budget. Aucune opération n’a été envoyée.', { code: 'SERVER', retryable: true });
  }
  return { storageKey, key };
}
interface RawLine {
  id: string;
  label: string;
  allocated_amount: string | number;
  spent: string | number;
  available: string | number;
}
interface RawBudget {
  id: string;
  workspace_id: string;
  activity_id: string;
  title: string;
  client_name: string | null;
  currency: CurrencyCode;
  status: 'active' | 'archived';
  lines: RawLine[];
}
const money = (value: string | number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AppError('Les montants du budget projet reçus sont invalides.', { code: 'SERVER', retryable: true });
  }
  return parsed;
};
function mapBudget(row: RawBudget): ProjectBudget {
  if (!row || typeof row.id !== 'string' || typeof row.workspace_id !== 'string'
    || typeof row.activity_id !== 'string' || typeof row.title !== 'string'
    || !['XOF', 'EUR', 'USD'].includes(row.currency) || !Array.isArray(row.lines)) {
    throw new AppError('La réponse des budgets projets est invalide.', { code: 'SERVER', retryable: true });
  }
  const lines = row.lines.map((line) => ({
    id: line.id,
    label: line.label,
    allocated: money(line.allocated_amount),
    spent: money(line.spent),
  }));
  return {
    id: row.id,
    businessSpaceId: row.workspace_id,
    activityId: row.activity_id,
    title: row.title,
    clientName: row.client_name ?? '',
    totalAllocated: lines.reduce((sum, line) => sum + line.allocated, 0),
    currency: row.currency,
    status: row.status,
    lines,
  };
}
export class AuthenticatedBusinessProjectBudgetsRepository implements BusinessProjectBudgetsRepository {
  constructor(private readonly api: ApiService, private readonly storage?: ProjectBudgetIdempotencyStorage) {}
  async load(workspaceId: string): Promise<ProjectBudget[]> {
    const rows = await this.api.get<RawBudget[]>(
      `/api/business/project-budgets?workspaceId=${encodeURIComponent(workspaceId)}`,
      'Impossible de charger les budgets projets professionnels.'
    );
    if (!Array.isArray(rows)) throw new AppError('Réponse budgets projets invalide.', { code: 'SERVER' });
    return rows.map(mapBudget);
  }
  async upsert(input: UpsertProjectBudgetInput): Promise<ProjectBudget> {
    const storage = this.storage ?? resolveProjectBudgetStorage();
    const fingerprint = await digestProjectBudgetValue(JSON.stringify({
      workspaceId: input.workspaceId, activityId: input.activityId, budgetId: input.budgetId ?? null,
      title: input.title, clientName: input.clientName ?? null, currency: input.currency,
      status: input.status ?? 'active', lines: input.lines,
    }));
    const attempt = await durableProjectBudgetAttempt(
      storage, 'upsert:' + input.workspaceId + ':' + (input.budgetId ?? 'new'), fingerprint, input.idempotencyKey
    );
    const result = await this.api.request<{ id: string }> (
      input.budgetId ? `/api/business/project-budgets/${encodeURIComponent(input.budgetId)}` : '/api/business/project-budgets',
      { method: input.budgetId ? 'PATCH' : 'POST', body: {
        workspaceId: input.workspaceId, activityId: input.activityId, title: input.title,
        clientName: input.clientName ?? null, currency: input.currency,
        status: input.status ?? 'active', lines: input.lines, idempotencyKey: attempt.key,
      }, fallbackErrorMessage: 'Impossible d’enregistrer le budget projet.' }
    );
    if (!result || typeof result.id !== 'string') throw new AppError('Confirmation du budget projet invalide.', { code: 'SERVER' });
    const budgets = await this.load(input.workspaceId);
    const saved = budgets.find((budget) => budget.id === result.id);
    if (!saved) throw new AppError('Le budget a été enregistré mais sa relecture a échoué. Actualisez les données avant de réessayer.', { code: 'SERVER', retryable: true });
    storage.removeItem(attempt.storageKey);
    return saved;
  }
  async assignExpense(input: ProjectBudgetAssignmentInput): Promise<void> {
    const storage = this.storage ?? resolveProjectBudgetStorage();
    const fingerprint = await digestProjectBudgetValue(JSON.stringify({
      expenseId: input.expenseId, budgetId: input.budgetId, lineId: input.lineId,
    }));
    const attempt = await durableProjectBudgetAttempt(
      storage, 'assignment:' + input.expenseId, fingerprint, input.idempotencyKey
    );
    await this.api.post(
      `/api/business/expenses/${encodeURIComponent(input.expenseId)}/project-budget`,
      { budgetId: input.budgetId, lineId: input.lineId, idempotencyKey: attempt.key },
      'Impossible de rattacher cette dépense au budget projet.'
    );
    storage.removeItem(attempt.storageKey);
  }
}

export class DemoBusinessProjectBudgetsRepository implements BusinessProjectBudgetsRepository {
  private budgets: ProjectBudget[];
  constructor(initial: ProjectBudget[]) {
    this.budgets = initial.map((budget) => ({ ...budget, lines: budget.lines.map((line) => ({ ...line })) }));
  }
  async load(workspaceId: string): Promise<ProjectBudget[]> {
    return this.budgets.filter((budget) => budget.businessSpaceId === workspaceId)
      .map((budget) => ({ ...budget, lines: budget.lines.map((line) => ({ ...line })) }));
  }
  async upsert(input: UpsertProjectBudgetInput): Promise<ProjectBudget> {
    const current = input.budgetId ? this.budgets.find((budget) => budget.id === input.budgetId && budget.businessSpaceId === input.workspaceId) : undefined;
    if (input.budgetId && !current) throw new AppError('Budget projet introuvable dans cet espace.', { code: 'NOT_FOUND' });
    const lines = input.lines.map((line) => {
      const existing = line.id ? current?.lines.find((item) => item.id === line.id) : undefined;
      if (line.id && !existing) throw new AppError('Ligne budgétaire introuvable dans ce projet.', { code: 'NOT_FOUND' });
      return { id: existing?.id ?? createTechnicalId('line'), label: line.label.trim(), allocated: line.allocatedAmount, spent: existing?.spent ?? 0 };
    });
    const saved: ProjectBudget = {
      id: current?.id ?? createTechnicalId('bud'), businessSpaceId: input.workspaceId,
      activityId: input.activityId, title: input.title.trim(), clientName: input.clientName ?? '',
      totalAllocated: lines.reduce((sum, line) => sum + line.allocated, 0), currency: input.currency, lines,
    };
    this.budgets = current ? this.budgets.map((budget) => budget.id === current.id ? saved : budget) : [saved, ...this.budgets];
    return saved;
  }
  async assignExpense(input: ProjectBudgetAssignmentInput): Promise<void> {
    const changeSpent = (budgetId: string | null | undefined, lineId: string | null | undefined, delta: number) => {
      if (!budgetId || !lineId) return;
      const budget = this.budgets.find((item) => item.id === budgetId && item.businessSpaceId === input.workspaceId
        && item.activityId === input.activityId && item.currency === input.currency);
      const line = budget?.lines.find((item) => item.id === lineId);
      if (!budget || !line) throw new AppError('Ligne budgétaire introuvable dans cet espace.', { code: 'NOT_FOUND' });
      line.spent = Math.max(0, line.spent + delta);
    };
    if (input.budgetId && input.lineId) {
      const target = this.budgets.find((item) => item.id === input.budgetId && item.businessSpaceId === input.workspaceId
        && item.activityId === input.activityId && item.currency === input.currency && item.status !== 'archived');
      if (!target || !target.lines.some((line) => line.id === input.lineId)) {
        throw new AppError('Budget projet ou ligne incompatible avec cette dépense.', { code: 'VALIDATION' });
      }
    } else if (input.budgetId || input.lineId) {
      throw new AppError('Le budget et sa ligne doivent être sélectionnés ensemble.', { code: 'VALIDATION' });
    }
    if (input.previousBudgetId === input.budgetId && input.previousLineId === input.lineId) return;
    changeSpent(input.previousBudgetId, input.previousLineId, -input.amount);
    changeSpent(input.budgetId, input.lineId, input.amount);
  }
}

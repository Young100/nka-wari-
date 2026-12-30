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
}
export interface BusinessProjectBudgetsRepository {
  load(workspaceId: string): Promise<ProjectBudget[]>;
  upsert(input: UpsertProjectBudgetInput): Promise<ProjectBudget>;
  assignExpense(input: ProjectBudgetAssignmentInput): Promise<void>;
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
  constructor(private readonly api: ApiService) {}
  async load(workspaceId: string): Promise<ProjectBudget[]> {
    const rows = await this.api.get<RawBudget[]>(
      `/api/business/project-budgets?workspaceId=${encodeURIComponent(workspaceId)}`,
      'Impossible de charger les budgets projets professionnels.'
    );
    if (!Array.isArray(rows)) throw new AppError('Réponse budgets projets invalide.', { code: 'SERVER' });
    return rows.map(mapBudget);
  }
  async upsert(input: UpsertProjectBudgetInput): Promise<ProjectBudget> {
    const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
    const result = await this.api.request<{ id: string }> (
      input.budgetId ? `/api/business/project-budgets/${encodeURIComponent(input.budgetId)}` : '/api/business/project-budgets',
      { method: input.budgetId ? 'PATCH' : 'POST', body: {
        workspaceId: input.workspaceId, activityId: input.activityId, title: input.title,
        clientName: input.clientName ?? null, currency: input.currency,
        status: input.status ?? 'active', lines: input.lines, idempotencyKey,
      }, fallbackErrorMessage: 'Impossible d’enregistrer le budget projet.' }
    );
    if (!result || typeof result.id !== 'string') throw new AppError('Confirmation du budget projet invalide.', { code: 'SERVER' });
    const budgets = await this.load(input.workspaceId);
    const saved = budgets.find((budget) => budget.id === result.id);
    if (!saved) throw new AppError('Le budget a été enregistré mais sa relecture a échoué. Actualisez les données avant de réessayer.', { code: 'SERVER', retryable: true });
    return saved;
  }
  async assignExpense(input: ProjectBudgetAssignmentInput): Promise<void> {
    await this.api.post(
      `/api/business/expenses/${encodeURIComponent(input.expenseId)}/project-budget`,
      { budgetId: input.budgetId, lineId: input.lineId, idempotencyKey: input.idempotencyKey },
      'Impossible de rattacher cette dépense au budget projet.'
    );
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
  async assignExpense(_input: ProjectBudgetAssignmentInput): Promise<void> {
    throw new AppError('Le rattachement des dépenses est disponible dans le mode authentifié uniquement.', { code: 'VALIDATION', retryable: false });
  }
}

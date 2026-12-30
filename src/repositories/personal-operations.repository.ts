import type { ApiService } from '../services/api.service.ts';
import type { BudgetItem, SavingsContribution, SavingsGoal } from '../shared/types.ts';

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

  constructor(api: ApiService, getPersonalWorkspaceId: () => Promise<string | null>) {
    this.api = api;
    this.getPersonalWorkspaceId = getPersonalWorkspaceId;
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
    const row = await this.api.post<Record<string, unknown>>(
      `/api/personal/savings-goals/${encodeURIComponent(goalId)}/contributions`,
      { amount, note, requestId: crypto.randomUUID() },
      'Impossible d’enregistrer ce versement d’épargne.'
    );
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

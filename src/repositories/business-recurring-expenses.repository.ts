import type { ApiService } from '../services/api.service.ts';
import type { CurrencyCode, RecurringExpenseTemplate } from '../shared/types.ts';
import type { BusinessExpensesRepository } from './business-expenses.repository.ts';
import { AppError } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';

export type RecurringExpenseCadence = RecurringExpenseTemplate['cadence'];
export type RecurringExpenseStatus = NonNullable<RecurringExpenseTemplate['status']>;

export interface UpsertRecurringExpenseInput {
  workspaceId: string;
  activityId: string;
  templateId?: string | null;
  label: string;
  vendor: string;
  category: string;
  amount: number;
  currency: CurrencyCode;
  cadence: RecurringExpenseCadence;
  nextDueDate: string;
  status?: RecurringExpenseStatus;
  idempotencyKey?: string;
}

export interface RecordRecurringExpenseResult {
  templateId: string;
  expenseId: string;
  dueDate: string;
  nextDueDate: string;
  idempotentReplay: boolean;
}

export interface BusinessRecurringExpensesRepository {
  load(workspaceId: string): Promise<RecurringExpenseTemplate[]>;
  upsert(input: UpsertRecurringExpenseInput): Promise<RecurringExpenseTemplate>;
  recordDue(template: RecurringExpenseTemplate, idempotencyKey?: string): Promise<RecordRecurringExpenseResult>;
}

interface IdempotencyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveStorage(): IdempotencyStorage {
  try {
    const storage = globalThis.localStorage;
    if (!storage) throw new Error('localStorage unavailable');
    const probe = 'nkawari:recurring-expense-idempotency:probe';
    storage.setItem(probe, 'ok');
    if (storage.getItem(probe) !== 'ok') throw new Error('storage read-back failed');
    storage.removeItem(probe);
    return storage;
  } catch {
    throw new AppError('Le stockage sécurisé des tentatives de charges récurrentes est indisponible. Aucune opération n’a été envoyée.', {
      code: 'SERVER', retryable: true,
    });
  }
}

async function digest(value: string): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function beginAttempt(
  storage: IdempotencyStorage,
  scope: string,
  fingerprint: string,
  preferredKey?: string
): Promise<{ storageKey: string; key: string }> {
  const storageKey = 'nkawari:recurring-expense-idempotency:' + await digest(scope);
  let current: { key: string; fingerprint: string } | null = null;
  try {
    const raw = storage.getItem(storageKey);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !('key' in parsed) || typeof parsed.key !== 'string'
        || !('fingerprint' in parsed) || typeof parsed.fingerprint !== 'string') throw new Error('invalid attempt');
      current = { key: parsed.key, fingerprint: parsed.fingerprint };
    }
  } catch {
    throw new AppError('Impossible de lire la tentative de charge récurrente en attente. Aucune nouvelle opération n’a été envoyée.', {
      code: 'SERVER', retryable: true,
    });
  }
  if (current) {
    if (current.fingerprint !== fingerprint) {
      throw new AppError('Une tentative de cette échéance attend encore sa confirmation. Reprenez-la avant de modifier le modèle.', {
        code: 'VALIDATION', retryable: false,
      });
    }
    return { storageKey, key: current.key };
  }
  const key = preferredKey && /^[0-9a-f-]{36}$/i.test(preferredKey) ? preferredKey : crypto.randomUUID();
  const record = JSON.stringify({ key, fingerprint });
  try {
    storage.setItem(storageKey, record);
    if (storage.getItem(storageKey) !== record) throw new Error('write verification failed');
  } catch {
    throw new AppError('Impossible de conserver la clé de reprise de cette échéance. Aucune dépense n’a été créée.', {
      code: 'SERVER', retryable: true,
    });
  }
  return { storageKey, key };
}

function amount(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new AppError('Le montant de la charge récurrente reçu du serveur est invalide.', { code: 'SERVER', retryable: true });
  }
  return parsed;
}

interface RawRecurringExpense {
  id: string;
  workspace_id: string;
  activity_id: string;
  label: string;
  supplier_name: string;
  category: string;
  amount: string | number;
  currency: CurrencyCode;
  cadence: RecurringExpenseCadence;
  next_due_date: string;
  status: RecurringExpenseStatus;
  schedule_day?: number;
  schedule_month?: number;
  is_month_end?: boolean;
  last_recorded_at?: string | null;
  last_expense_id?: string | null;
}

function mapRecurring(row: RawRecurringExpense): RecurringExpenseTemplate {
  if (!row || typeof row.id !== 'string' || typeof row.workspace_id !== 'string'
    || typeof row.activity_id !== 'string' || typeof row.label !== 'string'
    || typeof row.supplier_name !== 'string' || typeof row.category !== 'string'
    || !['XOF', 'EUR', 'USD'].includes(row.currency)
    || !['Mensuel', 'Trimestriel', 'Annuel'].includes(row.cadence)
    || !['active', 'paused', 'archived'].includes(row.status)
    || typeof row.next_due_date !== 'string' || Number.isNaN(Date.parse(row.next_due_date + 'T00:00:00Z'))) {
    throw new AppError('La réponse des charges récurrentes est invalide.', { code: 'SERVER', retryable: true });
  }
  return {
    id: row.id,
    businessSpaceId: row.workspace_id,
    activityId: row.activity_id,
    label: row.label,
    vendor: row.supplier_name,
    category: row.category,
    amount: amount(row.amount),
    currency: row.currency,
    cadence: row.cadence,
    nextDueDate: row.next_due_date,
    status: row.status,
    isActive: row.status === 'active',
    scheduleDay: row.schedule_day,
    scheduleMonth: row.schedule_month,
    isMonthEnd: row.is_month_end,
    lastRecordedAt: row.last_recorded_at ?? null,
    lastExpenseId: row.last_expense_id ?? null,
  };
}

function advanceDate(template: RecurringExpenseTemplate): string {
  const [year, month, day] = template.nextDueDate.split('-').map(Number);
  const currentMonthLast = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const scheduleDay = template.scheduleDay ?? day;
  const scheduleMonth = template.scheduleMonth ?? month;
  const monthEnd = template.isMonthEnd ?? day === currentMonthLast;
  let targetYear = year;
  let targetMonth = month;
  if (template.cadence === 'Mensuel') targetMonth += 1;
  else if (template.cadence === 'Trimestriel') targetMonth += 3;
  else { targetYear += 1; targetMonth = scheduleMonth; }
  while (targetMonth > 12) { targetMonth -= 12; targetYear += 1; }
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = monthEnd ? lastDay : Math.min(scheduleDay, lastDay);
  return new Date(Date.UTC(targetYear, targetMonth - 1, targetDay)).toISOString().slice(0, 10);
}

function validateInput(input: UpsertRecurringExpenseInput): void {
  if (!input.workspaceId || !input.activityId || !input.label.trim() || input.label.trim().length > 180
    || !input.vendor.trim() || input.vendor.trim().length > 180
    || !input.category.trim() || input.category.trim().length > 100
    || !Number.isFinite(input.amount) || input.amount <= 0
    || (input.currency === 'XOF' && !Number.isInteger(input.amount))
    || (input.currency !== 'XOF' && Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 0.000001)
    || !['Mensuel', 'Trimestriel', 'Annuel'].includes(input.cadence)
    || !/^\d{4}-\d{2}-\d{2}$/.test(input.nextDueDate)
    || Number.isNaN(Date.parse(input.nextDueDate + 'T00:00:00Z'))
    || new Date(input.nextDueDate + 'T00:00:00Z').toISOString().slice(0, 10) !== input.nextDueDate) {
    throw new AppError('Vérifiez le libellé, le fournisseur, la catégorie, le montant, la devise et la prochaine échéance.', {
      code: 'VALIDATION', retryable: false,
    });
  }
}

export class AuthenticatedBusinessRecurringExpensesRepository implements BusinessRecurringExpensesRepository {
  constructor(private readonly api: ApiService, private readonly storage?: IdempotencyStorage) {}

  async load(workspaceId: string): Promise<RecurringExpenseTemplate[]> {
    const rows = await this.api.get<RawRecurringExpense[]>(
      `/api/business/recurring-expenses?workspaceId=${encodeURIComponent(workspaceId)}`,
      'Impossible de charger les charges récurrentes.'
    );
    if (!Array.isArray(rows)) throw new AppError('Réponse des charges récurrentes invalide.', { code: 'SERVER' });
    return rows.map(mapRecurring);
  }

  async upsert(input: UpsertRecurringExpenseInput): Promise<RecurringExpenseTemplate> {
    validateInput(input);
    const storage = this.storage ?? resolveStorage();
    const fingerprint = await digest(JSON.stringify({
      workspaceId: input.workspaceId, activityId: input.activityId, templateId: input.templateId ?? null,
      label: input.label.trim(), vendor: input.vendor.trim(), category: input.category.trim(),
      amount: input.amount, currency: input.currency, cadence: input.cadence,
      nextDueDate: input.nextDueDate, status: input.status ?? 'active',
    }));
    const attempt = await beginAttempt(
      storage,
      `upsert:${input.workspaceId}:${input.templateId ?? 'new'}`,
      fingerprint,
      input.idempotencyKey
    );
    const result = await this.api.request<{ id: string }>(
      input.templateId
        ? `/api/business/recurring-expenses/${encodeURIComponent(input.templateId)}`
        : '/api/business/recurring-expenses',
      {
        method: input.templateId ? 'PATCH' : 'POST',
        body: {
          workspaceId: input.workspaceId, activityId: input.activityId,
          templateId: input.templateId ?? null, label: input.label.trim(),
          supplierName: input.vendor.trim(), category: input.category.trim(),
          amount: input.amount, currency: input.currency, cadence: input.cadence,
          nextDueDate: input.nextDueDate, status: input.status ?? 'active',
          idempotencyKey: attempt.key,
        },
        fallbackErrorMessage: 'Impossible d’enregistrer le modèle de charge récurrente.',
      }
    );
    if (!result || typeof result.id !== 'string') throw new AppError('La confirmation du modèle de charge récurrente est invalide.', { code: 'SERVER' });
    const refreshed = await this.load(input.workspaceId);
    const saved = refreshed.find((item) => item.id === result.id);
    try { storage.removeItem(attempt.storageKey); } catch { /* A confirmed write remains safe to replay with the same key. */ }
    return saved ?? {
      id: result.id, businessSpaceId: input.workspaceId, activityId: input.activityId,
      label: input.label.trim(), vendor: input.vendor.trim(), category: input.category.trim(),
      amount: input.amount, currency: input.currency, cadence: input.cadence,
      nextDueDate: input.nextDueDate, status: input.status ?? 'active',
      isActive: (input.status ?? 'active') === 'active',
    };
  }

  async recordDue(template: RecurringExpenseTemplate, idempotencyKey?: string): Promise<RecordRecurringExpenseResult> {
    const storage = this.storage ?? resolveStorage();
    const fingerprint = await digest(JSON.stringify({
      templateId: template.id, workspaceId: template.businessSpaceId, dueDate: template.nextDueDate,
    }));
    const attempt = await beginAttempt(
      storage,
      `record:${template.businessSpaceId}:${template.id}:${template.nextDueDate}`,
      fingerprint,
      idempotencyKey
    );
    const result = await this.api.post<{
      template_id: string; expense_id: string; due_date: string; next_due_date: string; idempotent_replay?: boolean;
    }>(
      `/api/business/recurring-expenses/${encodeURIComponent(template.id)}/record`,
      { dueDate: template.nextDueDate, idempotencyKey: attempt.key },
      'Impossible d’enregistrer l’échéance de cette charge récurrente.'
    );
    if (!result || result.template_id !== template.id || typeof result.expense_id !== 'string'
      || typeof result.due_date !== 'string' || typeof result.next_due_date !== 'string') {
      throw new AppError('La confirmation de l’échéance récurrente est invalide.', { code: 'SERVER', retryable: true });
    }
    try { storage.removeItem(attempt.storageKey); } catch { /* A confirmed occurrence remains safe to replay with the same key. */ }
    return {
      templateId: result.template_id, expenseId: result.expense_id,
      dueDate: result.due_date, nextDueDate: result.next_due_date,
      idempotentReplay: result.idempotent_replay === true,
    };
  }
}

export class DemoBusinessRecurringExpensesRepository implements BusinessRecurringExpensesRepository {
  private templates: RecurringExpenseTemplate[];
  private readonly recordedByKey = new Map<string, RecordRecurringExpenseResult>();
  private readonly recordedByPeriod = new Map<string, RecordRecurringExpenseResult>();

  constructor(initial: RecurringExpenseTemplate[], private readonly expenses: BusinessExpensesRepository) {
    this.templates = initial.map((item) => ({ ...item }));
  }

  async load(workspaceId: string): Promise<RecurringExpenseTemplate[]> {
    return this.templates.filter((item) => item.businessSpaceId === workspaceId && item.status !== 'archived')
      .map((item) => ({ ...item }));
  }

  async upsert(input: UpsertRecurringExpenseInput): Promise<RecurringExpenseTemplate> {
    validateInput(input);
    const current = input.templateId
      ? this.templates.find((item) => item.id === input.templateId && item.businessSpaceId === input.workspaceId)
      : undefined;
    if (input.templateId && !current) throw new AppError('Modèle de charge récurrente introuvable dans cet espace.', { code: 'NOT_FOUND' });
    const next: RecurringExpenseTemplate = {
      id: current?.id ?? createTechnicalId('exp'),
      businessSpaceId: input.workspaceId, activityId: input.activityId,
      label: input.label.trim(), vendor: input.vendor.trim(), category: input.category.trim(),
      amount: input.amount, currency: input.currency, cadence: input.cadence,
      nextDueDate: input.nextDueDate, status: input.status ?? 'active',
      isActive: (input.status ?? 'active') === 'active',
      scheduleDay: current && current.nextDueDate === input.nextDueDate
        ? current.scheduleDay ?? Number(input.nextDueDate.slice(8, 10))
        : Number(input.nextDueDate.slice(8, 10)),
      scheduleMonth: current && current.nextDueDate === input.nextDueDate
        ? current.scheduleMonth ?? Number(input.nextDueDate.slice(5, 7))
        : Number(input.nextDueDate.slice(5, 7)),
      isMonthEnd: current && current.nextDueDate === input.nextDueDate
        ? current.isMonthEnd ?? (() => {
          const date = new Date(input.nextDueDate + 'T00:00:00Z');
          return date.getUTCDate() === new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        })()
        : (() => {
          const date = new Date(input.nextDueDate + 'T00:00:00Z');
          return date.getUTCDate() === new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        })(),
      lastRecordedAt: current?.lastRecordedAt ?? null,
      lastExpenseId: current?.lastExpenseId ?? null,
    };
    this.templates = current
      ? this.templates.map((item) => item.id === current.id ? next : item)
      : [next, ...this.templates];
    return { ...next };
  }

  async recordDue(template: RecurringExpenseTemplate, idempotencyKey = crypto.randomUUID()): Promise<RecordRecurringExpenseResult> {
    const current = this.templates.find((item) => item.id === template.id && item.businessSpaceId === template.businessSpaceId);
    if (!current) throw new AppError('Modèle de charge récurrente introuvable.', { code: 'NOT_FOUND' });
    const prior = this.recordedByKey.get(idempotencyKey);
    if (prior) return { ...prior, idempotentReplay: true };
    const periodKey = `${template.id}:${template.nextDueDate}`;
    const periodPrior = this.recordedByPeriod.get(periodKey);
    if (periodPrior) return { ...periodPrior, idempotentReplay: true };
    if (current.status !== 'active') throw new AppError('Cette charge récurrente est suspendue ou archivée.', { code: 'VALIDATION' });
    if (current.nextDueDate !== template.nextDueDate) throw new AppError('L’échéance a changé. Actualisez la liste avant de réessayer.', { code: 'CONFLICT' });
    if (current.nextDueDate > new Date().toISOString().slice(0, 10)) {
      throw new AppError('Cette échéance n’est pas encore arrivée.', { code: 'VALIDATION' });
    }
    const expense = await this.expenses.addBusinessExpense({
      workspaceId: current.businessSpaceId, activityId: current.activityId,
      label: current.label, vendor: current.vendor, category: current.category,
      amount: current.amount, currency: current.currency, stage: 'Dette fournisseur',
      channel: 'MANUAL', dueDate: current.nextDueDate, idempotencyKey,
    });
    const dueDate = current.nextDueDate;
    const nextDueDate = advanceDate(current);
    const result: RecordRecurringExpenseResult = {
      templateId: current.id, expenseId: expense.id, dueDate, nextDueDate, idempotentReplay: false,
    };
    this.templates = this.templates.map((item) => item.id === current.id
      ? { ...item, nextDueDate, lastRecordedAt: new Date().toISOString(), lastExpenseId: expense.id }
      : item);
    this.recordedByKey.set(idempotencyKey, result);
    this.recordedByPeriod.set(periodKey, result);
    return result;
  }
}

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AuthenticatedBusinessRecurringExpensesRepository,
  DemoBusinessRecurringExpensesRepository,
} from '../business-recurring-expenses.repository.ts';
import type { ApiService } from '../../services/api.service.ts';
import type { BusinessExpensesRepository } from '../business-expenses.repository.ts';
import type { RecurringExpenseTemplate } from '../../shared/types.ts';

function makeStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

const rawTemplate = {
  id: 'rec-1',
  workspace_id: 'business-1',
  activity_id: 'activity-1',
  label: 'Loyer du bureau',
  supplier_name: 'SCI Test',
  category: 'Loyers & charges',
  amount: '125000',
  currency: 'XOF' as const,
  cadence: 'Mensuel' as const,
  next_due_date: '2026-12-01',
  status: 'active' as const,
  schedule_day: 1,
  schedule_month: 12,
  is_month_end: false,
  last_recorded_at: null,
  last_expense_id: null,
};

const template: RecurringExpenseTemplate = {
  id: rawTemplate.id,
  businessSpaceId: rawTemplate.workspace_id,
  activityId: rawTemplate.activity_id,
  label: rawTemplate.label,
  vendor: rawTemplate.supplier_name,
  category: rawTemplate.category,
  amount: 125000,
  currency: 'XOF',
  cadence: 'Mensuel',
  nextDueDate: '2020-01-31',
  status: 'active',
  isActive: true,
  scheduleDay: 31,
  scheduleMonth: 1,
  isMonthEnd: true,
};

test('authenticated recurring expenses map workspace, activity, cadence and status', async () => {
  const api = { get: async () => [rawTemplate] } as unknown as ApiService;
  const rows = await new AuthenticatedBusinessRecurringExpensesRepository(api).load('business-1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].businessSpaceId, 'business-1');
  assert.equal(rows[0].activityId, 'activity-1');
  assert.equal(rows[0].amount, 125000);
  assert.equal(rows[0].isActive, true);
  assert.equal(rows[0].status, 'active');
});

test('authenticated recurring expense upsert re-reads its persisted row', async () => {
  const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
  const api = {
    request: async (path: string, options: { method?: string; body?: unknown }) => {
      calls.push({ path, ...options });
      return { id: 'rec-1' };
    },
    get: async () => [rawTemplate],
  } as unknown as ApiService;
  const saved = await new AuthenticatedBusinessRecurringExpensesRepository(api, makeStorage()).upsert({
    workspaceId: 'business-1', activityId: 'activity-1', label: 'Loyer du bureau',
    vendor: 'SCI Test', category: 'Loyers & charges', amount: 125000, currency: 'XOF',
    cadence: 'Mensuel', nextDueDate: '2026-12-01', idempotencyKey: '71000000-0000-4000-8000-000000000001',
  });
  assert.equal(saved.id, 'rec-1');
  assert.equal(calls[0].path, '/api/business/recurring-expenses');
  assert.equal(calls[0].method, 'POST');
  assert.equal((calls[0].body as { activityId: string }).activityId, 'activity-1');
});

test('recording an occurrence reuses its durable key after a lost response', async () => {
  const storage = makeStorage();
  const receivedKeys: string[] = [];
  let firstAttempt = true;
  const api = {
    post: async (_path: string, body: { idempotencyKey: string; dueDate: string }) => {
      receivedKeys.push(body.idempotencyKey);
      if (firstAttempt) { firstAttempt = false; throw new Error('network response lost'); }
      return {
        template_id: 'rec-1', expense_id: 'expense-1', due_date: '2020-01-31',
        next_due_date: '2020-02-29', idempotent_replay: true,
      };
    },
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessRecurringExpensesRepository(api, storage);
  await assert.rejects(repository.recordDue(template), /network response lost/);
  assert.equal(storage.values.size, 1);
  const result = await repository.recordDue(template);
  assert.equal(receivedKeys[0], receivedKeys[1]);
  assert.equal(result.expenseId, 'expense-1');
  assert.equal(result.nextDueDate, '2020-02-29');
  assert.equal(result.idempotentReplay, true);
  assert.equal(storage.values.size, 0);
});

test('demo recurring occurrence creates a payable without a payment account and advances month-end', async () => {
  const createdInputs: Array<Record<string, unknown>> = [];
  const expenses = {
    addBusinessExpense: async (input: Record<string, unknown>) => {
      createdInputs.push(input);
      return { id: 'expense-demo-1' };
    },
  } as unknown as BusinessExpensesRepository;
  const repository = new DemoBusinessRecurringExpensesRepository([template], expenses);
  const first = await repository.recordDue(template, '71000000-0000-4000-8000-000000000002');
  const replay = await repository.recordDue(template, '71000000-0000-4000-8000-000000000003');
  assert.equal(first.expenseId, 'expense-demo-1');
  assert.equal(first.nextDueDate, '2020-02-29');
  assert.equal(replay.expenseId, first.expenseId);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(createdInputs.length, 1);
  assert.equal(createdInputs[0].stage, 'Dette fournisseur');
  assert.equal(createdInputs[0].accountId, undefined);
  const refreshed = await repository.load('business-1');
  assert.equal(refreshed[0].nextDueDate, '2020-02-29');
});

test('demo pause and resume preserve the original day-of-month anchor', async () => {
  const createdInputs: Array<Record<string, unknown>> = [];
  const expenses = {
    addBusinessExpense: async (input: Record<string, unknown>) => {
      createdInputs.push(input);
      return { id: 'expense-demo-anchor' };
    },
  } as unknown as BusinessExpensesRepository;
  const anchored = {
    ...template, nextDueDate: '2024-01-30', scheduleDay: 30, scheduleMonth: 1, isMonthEnd: false,
  };
  const repository = new DemoBusinessRecurringExpensesRepository([anchored], expenses);
  const common = {
    workspaceId: anchored.businessSpaceId, activityId: anchored.activityId, templateId: anchored.id,
    label: anchored.label, vendor: anchored.vendor, category: anchored.category,
    amount: anchored.amount, currency: anchored.currency, cadence: anchored.cadence,
    nextDueDate: anchored.nextDueDate,
  };
  await repository.upsert({ ...common, status: 'paused' });
  await repository.upsert({ ...common, status: 'active' });
  const active = (await repository.load(anchored.businessSpaceId))[0];
  assert.equal(active.scheduleDay, 30);
  assert.equal(active.isMonthEnd, false);
  const result = await repository.recordDue(active, '71000000-0000-4000-8000-000000000004');
  assert.equal(result.nextDueDate, '2024-02-29');
  assert.equal(createdInputs.length, 1);
});

test('demo recurring templates enforce workspace scope and paused status', async () => {
  const expenses = { addBusinessExpense: async () => ({ id: 'expense-demo-1' }) } as unknown as BusinessExpensesRepository;
  const repository = new DemoBusinessRecurringExpensesRepository([{ ...template, status: 'paused', isActive: false }], expenses);
  assert.equal((await repository.load('business-2')).length, 0);
  await assert.rejects(repository.recordDue({ ...template, status: 'paused', isActive: false }), /suspendue/);
});

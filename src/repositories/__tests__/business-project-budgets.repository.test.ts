import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AuthenticatedBusinessProjectBudgetsRepository,
  DemoBusinessProjectBudgetsRepository,
} from '../business-project-budgets.repository.ts';
import type { ApiService } from '../../services/api.service.ts';
import type { ProjectBudget } from '../../shared/types.ts';

function makeStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

const rawBudget = {
  id: 'budget-1',
  workspace_id: 'business-1',
  activity_id: 'activity-1',
  title: 'Projet Alpha',
  client_name: 'Client test',
  currency: 'XOF' as const,
  status: 'active' as const,
  lines: [{ id: 'line-1', label: 'Matières premières', allocated_amount: '100000', spent: '30000', available: '70000' }],
};

test('authenticated project budgets map server-derived totals and archive status', async () => {
  const api = { get: async () => [rawBudget] } as unknown as ApiService;
  const budgets = await new AuthenticatedBusinessProjectBudgetsRepository(api).load('business-1');
  assert.equal(budgets.length, 1);
  assert.equal(budgets[0].totalAllocated, 100000);
  assert.equal(budgets[0].lines[0].spent, 30000);
  assert.equal(budgets[0].status, 'active');
  assert.equal(budgets[0].activityId, 'activity-1');
});

test('authenticated project budget upsert re-reads the saved record before reporting success', async () => {
  const calls: Array<{ path: string; options: { method?: string; body?: unknown } }> = [];
  const api = {
    request: async (path: string, options: { method?: string; body?: unknown }) => {
      calls.push({ path, options });
      return { id: 'budget-1' };
    },
    get: async () => [rawBudget],
  } as unknown as ApiService;
  const saved = await new AuthenticatedBusinessProjectBudgetsRepository(api, makeStorage()).upsert({
    workspaceId: 'business-1', activityId: 'activity-1', title: 'Projet Alpha',
    currency: 'XOF', lines: [{ id: 'line-1', label: 'Matières premières', allocatedAmount: 100000 }],
    idempotencyKey: '71000000-0000-4000-8000-000000000001',
  });
  assert.equal(saved.id, 'budget-1');
  assert.equal(calls[0].path, '/api/business/project-budgets');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal((calls[0].options.body as { idempotencyKey: string }).idempotencyKey, '71000000-0000-4000-8000-000000000001');
});

test('project budget creation reuses its hashed durable idempotency key after a lost response', async () => {
  const storage = makeStorage();
  const receivedKeys: string[] = [];
  let firstAttempt = true;
  const api = {
    request: async (_path: string, options: { body?: { idempotencyKey: string } }) => {
      receivedKeys.push(options.body!.idempotencyKey);
      if (firstAttempt) {
        firstAttempt = false;
        throw new Error('network response lost');
      }
      return { id: 'budget-1' };
    },
    get: async () => [rawBudget],
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessProjectBudgetsRepository(api, storage);
  const input = {
    workspaceId: 'business-1', activityId: 'activity-1', title: 'Projet Alpha',
    currency: 'XOF' as const, lines: [{ id: 'line-1', label: 'Matières premières', allocatedAmount: 100000 }],
  };
  await assert.rejects(repository.upsert(input), /network response lost/);
  assert.equal(storage.values.size, 1);
  await repository.upsert(input);
  assert.equal(receivedKeys.length, 2);
  assert.equal(receivedKeys[0], receivedKeys[1]);
  assert.equal(storage.values.size, 0);
});

test('expense assignment uses the dedicated authenticated endpoint', async () => {
  const received: Array<{ path: string; body: unknown }> = [];
  const api = {
    post: async (path: string, body: unknown) => { received.push({ path, body }); return {}; },
  } as unknown as ApiService;
  await new AuthenticatedBusinessProjectBudgetsRepository(api, makeStorage()).assignExpense({
    expenseId: 'expense-1', budgetId: 'budget-1', lineId: 'line-1', idempotencyKey: '71000000-0000-4000-8000-000000000002',
    workspaceId: 'business-1', activityId: 'activity-1', currency: 'XOF', amount: 30000,
  });
  assert.equal(received[0].path, '/api/business/expenses/expense-1/project-budget');
  assert.deepEqual(received[0].body, { budgetId: 'budget-1', lineId: 'line-1', idempotencyKey: '71000000-0000-4000-8000-000000000002' });
});

test('demo project budget updates cannot edit another workspace or reuse another budget line', async () => {
  const initial: ProjectBudget[] = [{
    id: 'budget-1', businessSpaceId: 'business-1', activityId: 'activity-1',
    title: 'Projet Alpha', clientName: '', totalAllocated: 100000, currency: 'XOF',
    lines: [{ id: 'line-1', label: 'Matières premières', allocated: 100000, spent: 0 }],
  }];
  const repository = new DemoBusinessProjectBudgetsRepository(initial);
  await assert.rejects(repository.upsert({
    workspaceId: 'business-2', activityId: 'activity-2', budgetId: 'budget-1',
    title: 'Intrusion', currency: 'XOF', lines: [{ label: 'Test', allocatedAmount: 1 }],
  }), /introuvable/);
  await assert.rejects(repository.upsert({
    workspaceId: 'business-1', activityId: 'activity-1', budgetId: 'budget-1',
    title: 'Projet Alpha', currency: 'XOF', lines: [{ id: 'foreign-line', label: 'Test', allocatedAmount: 1 }],
  }), /Ligne budgétaire introuvable/);
});

test('demo expense allocation updates the derived project budget amount and detaches cleanly', async () => {
  const initial: ProjectBudget[] = [{
    id: 'budget-1', businessSpaceId: 'business-1', activityId: 'activity-1',
    title: 'Projet Alpha', clientName: '', totalAllocated: 100000, currency: 'XOF',
    lines: [{ id: 'line-1', label: 'Matières premières', allocated: 100000, spent: 0 }],
  }];
  const repository = new DemoBusinessProjectBudgetsRepository(initial);
  const base = {
    expenseId: 'expense-1', workspaceId: 'business-1', activityId: 'activity-1',
    currency: 'XOF' as const, amount: 30000, idempotencyKey: '71000000-0000-4000-8000-000000000003',
    previousBudgetId: null, previousLineId: null,
  };
  await repository.assignExpense({ ...base, budgetId: 'budget-1', lineId: 'line-1' });
  let budgets = await repository.load('business-1');
  assert.equal(budgets[0].lines[0].spent, 30000);
  await repository.assignExpense({
    ...base, budgetId: null, lineId: null,
    previousBudgetId: 'budget-1', previousLineId: 'line-1',
  });
  budgets = await repository.load('business-1');
  assert.equal(budgets[0].lines[0].spent, 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AuthenticatedBusinessExpensesRepository,
  DemoBusinessExpensesRepository,
  type CreateBusinessExpenseInput,
} from '../business-expenses.repository.ts';
import type { DemoWorkspaceStore } from '../../types/repositories.ts';
import type { ApiService } from '../../services/api.service.ts';
import { AppError } from '../../utils/errors.ts';

function makeRepository() {
  const store = {
    businessSpaces: [{ id: 'business-1', primaryCurrency: 'XOF' }],
    expenses: [],
  } as unknown as DemoWorkspaceStore;
  return {
    store,
    repository: new DemoBusinessExpensesRepository(store),
  };
}

const baseInput: CreateBusinessExpenseInput = {
  workspaceId: 'business-1',
  activityId: 'activity-1',
  label: 'Achat de fournitures',
  vendor: 'Fournisseur test',
  category: 'Achats de marchandises',
  amount: 100_000,
  currency: 'XOF',
  stage: 'Engagée',
  channel: 'BANK_TRANSFER',
  accountId: 'account-1',
};

test('an engaged expense retains its reservation after a partial payment', async () => {
  const { repository } = makeRepository();
  const expense = await repository.addBusinessExpense(baseInput);

  const updated = await repository.payBusinessExpense(expense.id, 'account-1', 25_000);

  assert.equal(updated.stage, 'Engagée');
  assert.equal(updated.reservationAccountId, 'account-1');
  assert.equal(updated.paidAmount, 25_000);
  assert.equal(updated.remainingAmount, 75_000);
});

test('an engaged expense is released only when fully paid', async () => {
  const { repository } = makeRepository();
  const expense = await repository.addBusinessExpense(baseInput);

  const updated = await repository.payBusinessExpense(expense.id, 'account-1', 100_000);

  assert.equal(updated.stage, 'Payée');
  assert.equal(updated.reservationAccountId, null);
  assert.equal(updated.paidAmount, 100_000);
  assert.equal(updated.remainingAmount, 0);
});

test('a partially paid expense cannot be cancelled', async () => {
  const { repository, store } = makeRepository();
  const expense = await repository.addBusinessExpense(baseInput);
  await repository.payBusinessExpense(expense.id, 'account-1', 10_000);

  await assert.rejects(
    repository.cancelBusinessExpense(expense.id),
    /partiellement réglée ne peut pas être annulée/
  );
  assert.equal(store.expenses.length, 1);
});

test('an unpaid expense can be cancelled and removed from the demo snapshot', async () => {
  const { repository, store } = makeRepository();
  const expense = await repository.addBusinessExpense({
    ...baseInput,
    stage: 'Dette fournisseur',
    accountId: null,
  });

  await repository.cancelBusinessExpense(expense.id);

  assert.equal(store.expenses.length, 0);
});


function makeDurableStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

const rawExpense = {
  id: 'expense-1',
  workspace_id: 'business-1',
  activity_id: 'activity-1',
  label: 'Achat de fournitures',
  supplier_name: 'Fournisseur test',
  supplier_id: 'supplier-1',
  category: 'Achats de marchandises',
  channel: 'BANK_TRANSFER' as const,
  amount: 100000,
  currency: 'XOF' as const,
  status: 'payable' as const,
  reservation_account_id: null,
  due_date: null,
  created_at: '2026-12-29T10:00:00.000Z',
  payments: [{ amount: 25000 }],
};

test('authenticated expense loading follows pagination beyond the first 200 rows', async () => {
  const requestedOffsets: number[] = [];
  const api = {
    get: async (path: string) => {
      const url = new URL(path, 'https://nka-wari.test');
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      requestedOffsets.push(offset);
      return Array.from({ length: Math.max(0, Math.min(limit, 201 - offset)) }, (_, index) => ({
        ...rawExpense,
        id: `expense-${offset + index + 1}`,
        created_at: new Date(Date.parse(rawExpense.created_at) - (offset + index) * 1000).toISOString(),
      }));
    },
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessExpensesRepository(api, makeDurableStorage());

  const expenses = await repository.loadBusinessExpenses();

  assert.equal(expenses.length, 201);
  assert.deepEqual(requestedOffsets, [0, 200]);
  assert.equal(expenses[0].id, 'expense-1');
  assert.equal(expenses[200].id, 'expense-201');
});

test('authenticated expense loading rejects a malformed page instead of silently returning partial data', async () => {
  const api = {
    get: async () => ({ items: [rawExpense] }),
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessExpensesRepository(api, makeDurableStorage());

  await assert.rejects(repository.loadBusinessExpenses(), /liste de dépenses invalide/);
});

test('authenticated payment reuses its durable idempotency key after repository recreation', async () => {
  const storage = makeDurableStorage();
  const receivedKeys: string[] = [];
  let firstAttempt = true;
  const api = {
    post: async (_path: string, body: { idempotencyKey: string }) => {
      receivedKeys.push(body.idempotencyKey);
      if (firstAttempt) {
        firstAttempt = false;
        // Simulate the server committing the payment while the response is lost.
        throw new AppError('Réponse réseau interrompue', { code: 'NETWORK', retryable: true });
      }
      return {};
    },
    get: async () => [rawExpense],
  } as unknown as ApiService;

  const firstRepository = new AuthenticatedBusinessExpensesRepository(api, storage);
  await assert.rejects(
    firstRepository.payBusinessExpense('expense-1', 'account-1', 25000),
    /Réponse réseau interrompue/
  );
  assert.equal(storage.values.size, 1);

  const reloadedRepository = new AuthenticatedBusinessExpensesRepository(api, storage);
  await reloadedRepository.payBusinessExpense('expense-1', 'account-1', 25000);

  assert.equal(receivedKeys.length, 2);
  assert.equal(receivedKeys[0], receivedKeys[1], 'the retry must send the exact original key');
  assert.equal(storage.values.size, 0, 'confirmed payment attempt is cleaned up');
});

test('an unresolved payment cannot be retried with a changed amount or account', async () => {
  const storage = makeDurableStorage();
  const receivedKeys: string[] = [];
  const api = {
    post: async (_path: string, body: { idempotencyKey: string }) => {
      receivedKeys.push(body.idempotencyKey);
      throw new AppError('Réponse réseau interrompue', { code: 'NETWORK', retryable: true });
    },
    get: async () => [rawExpense],
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessExpensesRepository(api, storage);

  await assert.rejects(
    repository.payBusinessExpense('expense-1', 'account-1', 25000),
    /Réponse réseau interrompue/
  );
  await assert.rejects(
    repository.payBusinessExpense('expense-1', 'account-2', 30000),
    /exactement les mêmes informations/
  );

  assert.equal(receivedKeys.length, 1, 'changed retry must not reach the API');
  assert.equal(storage.values.size, 1, 'the unresolved attempt must remain recoverable');
});

test('a confirmed payment clears its key so a later intentional payment gets a new key', async () => {
  const storage = makeDurableStorage();
  const receivedKeys: string[] = [];
  const api = {
    post: async (_path: string, body: { idempotencyKey: string }) => {
      receivedKeys.push(body.idempotencyKey);
      return {};
    },
    get: async () => [rawExpense],
  } as unknown as ApiService;
  const repository = new AuthenticatedBusinessExpensesRepository(api, storage);

  await repository.payBusinessExpense('expense-1', 'account-1', 25000);
  await repository.payBusinessExpense('expense-1', 'account-1', 25000);

  assert.equal(receivedKeys.length, 2);
  assert.notEqual(receivedKeys[0], receivedKeys[1]);
  assert.equal(storage.values.size, 0);
});

test('an unresolved expense creation cannot be retried with altered financial details', async () => {
  const storage = makeDurableStorage();
  const receivedKeys: string[] = [];
  const api = {
    post: async (_path: string, body: { idempotencyKey: string }) => {
      receivedKeys.push(body.idempotencyKey);
      throw new AppError('Réponse réseau interrompue', { code: 'NETWORK', retryable: true });
    },
    get: async () => [rawExpense],
  } as unknown as ApiService;
  const input: CreateBusinessExpenseInput = {
    ...baseInput,
    stage: 'Dette fournisseur',
    accountId: null,
  };
  const repository = new AuthenticatedBusinessExpensesRepository(api, storage);

  await assert.rejects(repository.addBusinessExpense(input), /Réponse réseau interrompue/);
  await assert.rejects(
    repository.addBusinessExpense({ ...input, amount: input.amount + 1000 }),
    /exactement les mêmes informations/
  );

  assert.equal(receivedKeys.length, 1, 'changed retry must not reach the API');
  assert.equal(storage.values.size, 1, 'the unresolved attempt must remain recoverable');
});

test('expense creation retains its idempotency key when the response is lost and reuses it after reload', async () => {
  const storage = makeDurableStorage();
  const receivedKeys: string[] = [];
  let firstAttempt = true;
  const api = {
    post: async (_path: string, body: { idempotencyKey: string }) => {
      receivedKeys.push(body.idempotencyKey);
      if (firstAttempt) {
        firstAttempt = false;
        throw new AppError('Réponse réseau interrompue', { code: 'NETWORK', retryable: true });
      }
      return { expense_id: 'expense-1' };
    },
    get: async () => [rawExpense],
  } as unknown as ApiService;
  const input: CreateBusinessExpenseInput = {
    ...baseInput,
    stage: 'Dette fournisseur',
    accountId: null,
    idempotencyKey: '11111111-1111-4111-8111-111111111111',
  };

  await assert.rejects(
    new AuthenticatedBusinessExpensesRepository(api, storage).addBusinessExpense(input),
    /Réponse réseau interrompue/
  );
  assert.equal(storage.values.size, 1);

  await new AuthenticatedBusinessExpensesRepository(api, storage).addBusinessExpense(input);
  assert.equal(receivedKeys[0], receivedKeys[1]);
  assert.equal(storage.values.size, 0);
});

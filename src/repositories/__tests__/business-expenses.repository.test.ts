import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DemoBusinessExpensesRepository,
  type CreateBusinessExpenseInput,
} from '../business-expenses.repository.ts';
import type { DemoWorkspaceStore } from '../../types/repositories.ts';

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

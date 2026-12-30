import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiService } from '../../services/api.service.ts';
import { AppError } from '../../utils/errors.ts';
import { AuthenticatedPersonalOperationsRepository } from '../personal-operations.repository.ts';

test('personal snapshot maps budgets and contributions without business scope', async () => {
  const api = {
    get: async () => ({
      budgets: [{
        id: 'budget-1', name: 'Courses', category: 'Alimentation & foyer',
        allocated: '50000', spent: '12000', currency: 'XOF',
        period: 'Décembre 2026', period_kind: 'Mois', rollover: false, alert_threshold: 80,
      }],
      savingsGoals: [{
        id: 'goal-1', title: 'Urgence', mode: 'VIRTUAL_ENVELOPE',
        target_amount: '100000', current_amount: '15000', currency: 'XOF',
        target_date: '2027-06-30',
      }],
      contributions: [{
        id: 'contrib-1', goal_id: 'goal-1', amount: '15000',
        currency: 'XOF', contribution_date: '2026-12-30', note: 'Premier versement',
      }],
    }),
  } as unknown as ApiService;
  const repository = new AuthenticatedPersonalOperationsRepository(api, async () => 'personal-workspace');
  const snapshot = await repository.loadPersonalSnapshot();

  assert.equal(snapshot.budgets[0].spaceScope, 'PERSONAL');
  assert.equal(snapshot.budgets[0].spent, 12000);
  assert.equal(snapshot.savingsGoals[0].currentAmount, 15000);
  assert.equal(snapshot.savingsGoals[0].contributions?.[0].goalId, 'goal-1');
});

test('budget creation always sends the personal workspace identifier', async () => {
  const captured: { value?: { path: string; body: Record<string, unknown> } } = {};
  const api = {
    post: async (path: string, body: Record<string, unknown>) => {
      captured.value = { path, body };
      return {
        id: 'budget-2', category: body.category, allocated: body.allocated,
        currency: body.currency, period: body.period, period_kind: body.periodKind,
        alert_threshold: body.alertThreshold, spent: 0,
      };
    },
  } as unknown as ApiService;
  const repository = new AuthenticatedPersonalOperationsRepository(api, async () => 'personal-only-id');
  await repository.addBudget({
    category: 'Transport', allocated: 10000, currency: 'XOF', period: 'Décembre 2026',
    periodKind: 'Mois', spaceScope: 'PERSONAL', alertThreshold: 80,
  });
  assert.equal(captured.value?.path, '/api/personal/budgets');
  assert.equal(captured.value?.body.workspaceId, 'personal-only-id');
});

function makeSavingsStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('savings contribution reuses its durable idempotency key after a lost response', async () => {
  const storage = makeSavingsStorage();
  const requestIds: string[] = [];
  let firstAttempt = true;
  const api = {
    post: async (_path: string, body: Record<string, unknown>) => {
      requestIds.push(String(body.requestId));
      if (firstAttempt) {
        firstAttempt = false;
        throw new AppError('Réponse réseau interrompue', { code: 'NETWORK', retryable: true });
      }
      return {
        id: 'contrib-2', goal_id: 'goal-1', amount: 5000,
        currency: 'XOF', contribution_date: '2026-12-30', note: 'Versement',
      };
    },
  } as unknown as ApiService;
  const firstRepository = new AuthenticatedPersonalOperationsRepository(api, async () => 'personal-only-id', storage);
  await assert.rejects(firstRepository.addSavingsContribution('goal-1', 5000, 'Versement'), /Réponse réseau interrompue/);
  assert.equal(storage.values.size, 1);

  const retryRepository = new AuthenticatedPersonalOperationsRepository(api, async () => 'personal-only-id', storage);
  const contribution = await retryRepository.addSavingsContribution('goal-1', 5000, 'Versement');
  assert.equal(contribution.amount, 5000);
  assert.equal(requestIds.length, 2);
  assert.equal(requestIds[0], requestIds[1]);
  assert.match(requestIds[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(storage.values.size, 0);
});

test('a pending savings contribution blocks a different payload', async () => {
  const storage = makeSavingsStorage();
  const api = { post: async () => ({}) } as unknown as ApiService;
  const repository = new AuthenticatedPersonalOperationsRepository(api, async () => 'personal-only-id', storage);
  await assert.rejects(repository.addSavingsContribution('goal-1', 5000, 'Versement'), /Impossible de conserver la clé de reprise/);
  // Simulate a persisted attempt after a response was lost.
  const key = 'nkawari:personal-savings:contribution:' + 'goal-1';
  storage.setItem(key, JSON.stringify({ key: crypto.randomUUID(), fingerprint: 'another-payload' }));
  await assert.rejects(repository.addSavingsContribution('goal-1', 6000, 'Autre versement'), /Un versement précédent attend encore sa confirmation/);
});

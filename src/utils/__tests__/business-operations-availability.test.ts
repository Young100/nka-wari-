import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError } from '../../utils/errors.ts';
import { ensurePersistentBusinessOperations } from '../../utils/business-operations-availability.ts';

test('authenticated business writes fail closed with a non-retryable persistence error', () => {
  assert.throws(
    () => ensurePersistentBusinessOperations('AUTHENTICATED', false),
    (error: unknown) =>
      error instanceof AppError &&
      error.code === 'SERVER' &&
      error.retryable === false &&
      error.message.includes('Aucune donnée n’a été enregistrée')
  );
});

test('authenticated business writes are allowed when a persistent repository exists', () => {
  assert.doesNotThrow(() => ensurePersistentBusinessOperations('AUTHENTICATED', true));
});

test('demo business operations keep their local behavior without a cloud repository', () => {
  assert.doesNotThrow(() => ensurePersistentBusinessOperations('DEMO', false));
});

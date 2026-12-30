import assert from 'node:assert/strict';
import test from 'node:test';
import { ensurePersistentBusinessOperations } from '../../utils/business-operations-availability.ts';

test('authenticated business writes fail closed when no persistent operations repository exists', () => {
  assert.throws(
    () => ensurePersistentBusinessOperations('AUTHENTICATED', false),
    /Aucune donnée n’a été enregistrée/
  );
});

test('authenticated business writes are allowed when a persistent repository exists', () => {
  assert.doesNotThrow(() => ensurePersistentBusinessOperations('AUTHENTICATED', true));
});

test('demo business operations keep their local behavior without a cloud repository', () => {
  assert.doesNotThrow(() => ensurePersistentBusinessOperations('DEMO', false));
});

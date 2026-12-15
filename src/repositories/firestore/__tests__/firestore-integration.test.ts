/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  BLUEPRINT_LIMITS,
  buildCounterId,
  formatCounterReference,
  sanitizeId,
  userPath,
} from '../firestore-helpers.ts';
import { handleFirestoreError, OperationType } from '../firestore-errors.ts';
import {
  createWorkspaceRepositories,
  resolveDataSourceMode,
} from '../../../services/data-source.service.ts';

describe('Intégration Firebase & Firestore — Règles, Blueprint et Repositories', () => {
  it('resolveDataSourceMode et createWorkspaceRepositories aiguillent strictement DEMO vs Firestore', () => {
    assert.equal(resolveDataSourceMode(null), 'DEMO');
    assert.equal(resolveDataSourceMode({ uid: 'firebase-uid-1' }), 'AUTHENTICATED');

    const demoRepos = createWorkspaceRepositories({
      mode: 'DEMO',
      getAuthToken: async () => null,
    });
    assert.equal(demoRepos.mode, 'DEMO');
    assert.equal(demoRepos.operations, undefined);
    assert.equal(demoRepos.accounts.capabilities.canArchive, true);

    const firestoreRepos = createWorkspaceRepositories({
      mode: 'AUTHENTICATED',
      getAuthToken: async () => 'token',
      user: {
        uid: 'uid_nkawari_01',
        email: 'fondateur@nkawari.bf',
        displayName: 'Fondateur Test',
      },
    });
    assert.equal(firestoreRepos.mode, 'AUTHENTICATED');
    assert.ok(firestoreRepos.operations, 'operations repository Firestore attendu');
    assert.equal(firestoreRepos.accounts.capabilities.canCreate, true);
    assert.equal(firestoreRepos.accounts.capabilities.canUpdate, true);
    assert.equal(firestoreRepos.accounts.capabilities.canArchive, true);
    assert.equal(firestoreRepos.ledger.capabilities.canCreateTransaction, true);
    assert.equal(firestoreRepos.ledger.capabilities.canCreateTransfer, true);
    assert.equal(firestoreRepos.ledger.capabilities.canCreateCompensation, true);

    const apiFallbackRepos = createWorkspaceRepositories({
      mode: 'AUTHENTICATED',
      getAuthToken: async () => 'token',
    });
    assert.equal(apiFallbackRepos.mode, 'AUTHENTICATED');
    assert.equal(apiFallbackRepos.operations, undefined);
  });

  it('Helpers Firestore: sanitizeId rejette les traversées et caractères invalides', () => {
    assert.equal(sanitizeId('acc-123_OK', 'accountId'), 'acc-123_OK');
    assert.throws(() => sanitizeId('   ', 'accountId'), /Identifiant invalide/);
    assert.throws(() => sanitizeId('../users/other', 'accountId'), /Identifiant invalide/);
    assert.throws(() => sanitizeId('id/slash', 'accountId'), /Identifiant invalide/);

    assert.equal(
      buildCounterId('BUSINESS', 'biz-1', 'FAC', 2026),
      'BUSINESS__biz-1__FAC__2026'
    );
    assert.equal(formatCounterReference('ACT', 0, 1), 'ACT-01');
    assert.equal(formatCounterReference('NW', 2026, 7), 'NW-2026-000007');
    assert.equal(formatCounterReference('FAC', 2026, 12), 'FAC-2026-0012');
    assert.equal(userPath('u1', 'accounts', 'a1'), 'users/u1/accounts/a1');
  });

  it('handleFirestoreError lève une erreur JSON structurée avec contexte Firestore', () => {
    assert.throws(
      () =>
        handleFirestoreError(
          new Error('Missing or insufficient permissions.'),
          OperationType.LIST,
          'users/u1/accounts'
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        const parsed = JSON.parse(err.message) as {
          error?: string;
          operationType?: string;
          path?: string | null;
        };
        assert.equal(parsed.error, 'Missing or insufficient permissions.');
        assert.equal(parsed.operationType, 'list');
        assert.equal(parsed.path, 'users/u1/accounts');
        return true;
      }
    );
  });

  it('firebase-blueprint.json, firebase-applet-config.json et firestore.rules sont cohérents et durcis', () => {
    const root = process.cwd();
    const configRaw = fs.readFileSync(
      path.join(root, 'firebase-applet-config.json'),
      'utf8'
    );
    const config = JSON.parse(configRaw) as {
      projectId?: string;
      firestoreDatabaseId?: string;
      apiKey?: string;
      appId?: string;
    };
    assert.ok(config.projectId);
    assert.ok(config.firestoreDatabaseId);
    assert.ok(config.apiKey);
    assert.ok(config.appId);

    const blueprintRaw = fs.readFileSync(
      path.join(root, 'firebase-blueprint.json'),
      'utf8'
    );
    const blueprint = JSON.parse(blueprintRaw) as {
      entities: Record<string, unknown>;
      firestore: Record<string, { schema: string }>;
    };

    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');

    // Aucun bypass global
    assert.doesNotMatch(rules, /allow\s+(read|write)\s*:\s*if\s+true/);
    // Filet de sécurité par défaut actif
    assert.match(rules, /match \/\{document=\*\*\}[\s\S]*allow read, write: if false;/);
    // Vérifie l'immuabilité du journal et des transferts
    assert.match(rules, /match \/transactions\/\{transactionId\}[\s\S]*allow update, delete: if false;/);
    assert.match(rules, /match \/transfers\/\{transferId\}[\s\S]*allow update, delete: if false;/);
    // Vérifie que tous les chemins du blueprint existent dans firestore.rules
    const subcollections = [
      'personalSpaces',
      'businessSpaces',
      'activities',
      'accounts',
      'transactions',
      'transfers',
      'referenceCounters',
      'budgets',
      'savingsGoals',
      'savingsContributions',
      'clients',
      'quotes',
      'invoices',
      'payments',
      'expenses',
      'suppliers',
      'reminderLogs',
      'notifications',
    ];
    for (const sub of subcollections) {
      assert.ok(
        Object.keys(blueprint.firestore).some((k) => k.includes(`/${sub}/`)),
        `Sous-collection manquante dans blueprint: ${sub}`
      );
      assert.ok(
        rules.includes(`match /${sub}/`),
        `Sous-collection manquante dans firestore.rules: ${sub}`
      );
    }

    assert.equal(BLUEPRINT_LIMITS.LABEL_MAX, 120);
    assert.equal(BLUEPRINT_LIMITS.TX_LABEL_MAX, 180);
  });
});

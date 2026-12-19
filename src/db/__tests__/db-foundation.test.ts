/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthRequest } from '../../middleware/auth.ts';
import {
  assertValidDbUserId,
  type DatabaseTransaction,
  InvalidAuthenticatedUserIdError,
  isRetryablePostgresTransactionError,
  MAX_PG_INT32,
  MAX_TX_RETRY_LIMIT,
  runAuthenticatedTransaction,
  runAuthenticatedTransactionWithRetry,
  type TransactionCapableDatabase,
} from '../index.ts';
import {
  extractPostgresErrorDetails,
  logPostgresError,
  mapPostgresError,
  mapRaiseException,
  toClientErrorPayload,
} from '../pg-errors.ts';
import {
  documentCounters,
  financialAccounts,
  transactions,
  transfers,
} from '../schema.ts';
import {
  getUserWorkspaceOverview,
  MissingAuthenticatedEmailError,
  MissingAuthenticatedRequestUserError,
  resolveDbUserFromRequest,
} from '../users.ts';

const pgDialect = new PgDialect();

interface SimulatedConnection {
  connectionId: number;
  sessionSettings: Map<string, string>;
  txLocalSettings: Map<string, string> | null;
  inTransaction: boolean;
  committedLog: string[];
}

/**
 * Simulateur léger de pool PostgreSQL (strictement en mémoire, sans base réelle)
 * modélisant :
 * - réutilisation d'une connexion unique du pool (max = 1)
 * - portée locale `set_config(name, val, true)` effacée au COMMIT/ROLLBACK
 * - rejet si une erreur survient dans le callback (ROLLBACK complet)
 */
function createSimulatedPoolDatabase() {
  const conn: SimulatedConnection = {
    connectionId: 1,
    sessionSettings: new Map<string, string>(),
    txLocalSettings: null,
    inTransaction: false,
    committedLog: [],
  };

  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];
  let transactionCount = 0;
  let rollbackCount = 0;
  let commitCount = 0;

  function applySimulatedQuery(sqlText: string, params: unknown[]) {
    executedQueries.push({ sql: sqlText, params });

    if (/^\s*SET\b/i.test(sqlText)) {
      throw new Error('Interdit : SET persistant détecté dans une transaction poolée.');
    }

    const setConfigMatch =
      /pg_catalog\.set_config\(\s*'([^']+)'\s*,\s*\$1\s*,\s*(true|false)\s*\)/i.exec(
        sqlText
      );
    if (setConfigMatch) {
      const key = setConfigMatch[1];
      const value = String(params[0] ?? '');
      const isLocal = setConfigMatch[2].toLowerCase() === 'true';

      if (isLocal) {
        if (!conn.txLocalSettings) {
          throw new Error('Transaction locale absente');
        }
        conn.txLocalSettings.set(key, value);
      } else {
        conn.sessionSettings.set(key, value);
      }
      return { rows: [{ set_config: value }] };
    }

    if (/current_setting\(\s*'([^']+)'/i.test(sqlText)) {
      const m = /current_setting\(\s*'([^']+)'/i.exec(sqlText)!;
      const key = m[1];
      const val =
        conn.txLocalSettings?.get(key) ?? conn.sessionSettings.get(key) ?? null;
      return { rows: [{ current_setting: val }] };
    }

    if (/WRITE_ITEM/i.test(sqlText)) {
      conn.committedLog.push(`pending:${String(params[0] ?? '')}`);
      return { rows: [] };
    }

    return { rows: [] };
  }

  const database: TransactionCapableDatabase = {
    async transaction<T>(
      callback: (tx: DatabaseTransaction) => Promise<T>
    ): Promise<T> {
      if (conn.inTransaction) {
        throw new Error('Connexion du pool déjà occupée par une transaction');
      }
      transactionCount += 1;
      conn.inTransaction = true;
      conn.txLocalSettings = new Map<string, string>();
      const snapshotLog = [...conn.committedLog];

      const txMock = {
        async execute(query: SQL) {
          const compiled = pgDialect.sqlToQuery(query);
          return applySimulatedQuery(compiled.sql, compiled.params);
        },
        readLocalGuc(name: string): string | null {
          return (
            conn.txLocalSettings?.get(name) ??
            conn.sessionSettings.get(name) ??
            null
          );
        },
      } as unknown as DatabaseTransaction & {
        readLocalGuc: (name: string) => string | null;
      };

      try {
        const result = await callback(txMock);
        commitCount += 1;
        return result;
      } catch (err) {
        conn.committedLog = snapshotLog;
        rollbackCount += 1;
        throw err;
      } finally {
        // Fin de transaction PostgreSQL : tous les paramètres is_local=true sont purgés
        conn.txLocalSettings = null;
        conn.inTransaction = false;
      }
    },
  };

  return {
    database,
    conn,
    executedQueries,
    getStats: () => ({ transactionCount, commitCount, rollbackCount }),
  };
}

describe('A2.2b-2.2 — Socle transactionnel authentifié, schéma Drizzle et erreurs PostgreSQL', () => {
  describe('1. Validation stricte de dbUserId (assertValidDbUserId & runAuthenticatedTransaction)', () => {
    it('refuse dbUserId = 0 avant toute ouverture de transaction', async () => {
      const sim = createSimulatedPoolDatabase();
      assert.throws(() => assertValidDbUserId(0), InvalidAuthenticatedUserIdError);
      await assert.rejects(
        () => runAuthenticatedTransaction(0, async () => 'ok', sim.database),
        InvalidAuthenticatedUserIdError
      );
      assert.equal(sim.getStats().transactionCount, 0);
    });

    it('refuse les identifiants négatifs', async () => {
      const sim = createSimulatedPoolDatabase();
      for (const badId of [-1, -42, -2_147_483_647]) {
        assert.throws(
          () => assertValidDbUserId(badId),
          InvalidAuthenticatedUserIdError
        );
        await assert.rejects(
          () => runAuthenticatedTransaction(badId, async () => 'ok', sim.database),
          InvalidAuthenticatedUserIdError
        );
      }
      assert.equal(sim.getStats().transactionCount, 0);
    });

    it('refuse les valeurs décimales', async () => {
      const sim = createSimulatedPoolDatabase();
      for (const badId of [1.5, 0.25, 42.0001]) {
        assert.throws(
          () => assertValidDbUserId(badId),
          InvalidAuthenticatedUserIdError
        );
        await assert.rejects(
          () => runAuthenticatedTransaction(badId, async () => 'ok', sim.database),
          InvalidAuthenticatedUserIdError
        );
      }
      assert.equal(sim.getStats().transactionCount, 0);
    });

    it('refuse NaN, Infinity et -Infinity', async () => {
      const sim = createSimulatedPoolDatabase();
      for (const badId of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        assert.throws(
          () => assertValidDbUserId(badId),
          InvalidAuthenticatedUserIdError
        );
        await assert.rejects(
          () => runAuthenticatedTransaction(badId, async () => 'ok', sim.database),
          InvalidAuthenticatedUserIdError
        );
      }
      assert.equal(sim.getStats().transactionCount, 0);
    });

    it('refuse les identifiants supérieurs à 2147483647 (INT32 PostgreSQL)', async () => {
      const sim = createSimulatedPoolDatabase();
      for (const badId of [MAX_PG_INT32 + 1, 9_999_999_999, Number.MAX_SAFE_INTEGER]) {
        assert.throws(
          () => assertValidDbUserId(badId),
          InvalidAuthenticatedUserIdError
        );
        await assert.rejects(
          () => runAuthenticatedTransaction(badId, async () => 'ok', sim.database),
          InvalidAuthenticatedUserIdError
        );
      }
      assert.equal(sim.getStats().transactionCount, 0);
    });

    it('refuse également les types non numériques (Firebase UID string, null, undefined)', () => {
      for (const badInput of ['firebase-uid-abc', '42', null, undefined, {}]) {
        assert.throws(
          () => assertValidDbUserId(badInput),
          InvalidAuthenticatedUserIdError
        );
      }
    });

    it('accepte les identifiants entiers sûrs dans [1..2147483647]', () => {
      assert.equal(assertValidDbUserId(1), 1);
      assert.equal(assertValidDbUserId(42), 42);
      assert.equal(assertValidDbUserId(MAX_PG_INT32), MAX_PG_INT32);
    });
  });

  describe('2. Exécution de set_config local, rollback et isolation du pool (simulation Drizzle en mémoire)', () => {
    it('exécute SELECT pg_catalog.set_config(..., true) avant le callback et retourne son résultat', async () => {
      const sim = createSimulatedPoolDatabase();
      let gucSeenInsideCallback: string | null = null;

      const output = await runAuthenticatedTransaction(
        42,
        async (tx) => {
          gucSeenInsideCallback = (
            tx as unknown as { readLocalGuc: (name: string) => string | null }
          ).readLocalGuc('nkawari.auth_user_id');
          return { allocatedBy: 42 };
        },
        sim.database
      );

      assert.deepEqual(output, { allocatedBy: 42 });
      assert.equal(gucSeenInsideCallback, '42');
      assert.equal(sim.executedQueries.length, 1);
      assert.equal(
        sim.executedQueries[0].sql,
        "SELECT pg_catalog.set_config('nkawari.auth_user_id', $1, true)"
      );
      assert.deepEqual(sim.executedQueries[0].params, ['42']);
      assert.equal(sim.getStats().commitCount, 1);
      assert.equal(sim.conn.sessionSettings.has('nkawari.auth_user_id'), false);
    });

    it('laisse annuler la transaction (rollback) en cas d’erreur et purge le GUC local', async () => {
      const sim = createSimulatedPoolDatabase();

      await assert.rejects(
        () =>
          runAuthenticatedTransaction(
            77,
            async (tx) => {
              await tx.execute(sql`SELECT WRITE_ITEM(${'should-rollback'})`);
              throw new Error('Échec métier simulé');
            },
            sim.database
          ),
        /Échec métier simulé/
      );

      assert.equal(sim.getStats().rollbackCount, 1);
      assert.equal(sim.getStats().commitCount, 0);
      assert.deepEqual(sim.conn.committedLog, []);
      assert.equal(sim.conn.txLocalSettings, null);
      assert.equal(sim.conn.sessionSettings.get('nkawari.auth_user_id'), undefined);
    });

    it('garantit l’absence de fuite de contexte entre deux transactions réutilisant le même client du pool', async () => {
      const sim = createSimulatedPoolDatabase();

      // Transaction 1 échoue après avoir positionné nkawari.auth_user_id = '101'
      await assert.rejects(
        () =>
          runAuthenticatedTransaction(
            101,
            async () => {
              throw new Error('Rollback tx1');
            },
            sim.database
          ),
        /Rollback tx1/
      );

      // Requête brute suivante sur la même connexion du pool (hors runAuthenticatedTransaction)
      let leakedValueOutsideAuth: string | null = 'sentinel';
      await sim.database.transaction(async (tx) => {
        leakedValueOutsideAuth = (
          tx as unknown as { readLocalGuc: (name: string) => string | null }
        ).readLocalGuc('nkawari.auth_user_id');
      });
      assert.equal(leakedValueOutsideAuth, null);

      // Transaction 2 authentifiée pour l'utilisateur 202 sur la même connexion
      let user2Context: string | null = null;
      await runAuthenticatedTransaction(
        202,
        async (tx) => {
          user2Context = (
            tx as unknown as { readLocalGuc: (name: string) => string | null }
          ).readLocalGuc('nkawari.auth_user_id');
        },
        sim.database
      );
      assert.equal(user2Context, '202');

      // Après commit de tx2, la session du pool ne conserve aucune trace de 202
      assert.equal(sim.conn.sessionSettings.size, 0);
      assert.equal(sim.conn.txLocalSettings, null);
    });
  });

  describe('3. Alignement du schéma Drizzle sur A2.2b-1 (sans NOT NULL prématuré)', () => {
    it('expose scope_id nullable sur financial_accounts en phase de transition', () => {
      const cols = getTableColumns(financialAccounts);
      assert.ok(cols.scopeId);
      assert.equal(cols.scopeId.name, 'scope_id');
      assert.equal(cols.scopeId.notNull, false);
    });

    it('expose scope_id, personal_space_id, reference_code et transfer_id en nullable sur transactions', () => {
      const cols = getTableColumns(transactions);
      assert.equal(cols.scopeId.name, 'scope_id');
      assert.equal(cols.scopeId.notNull, false);

      assert.equal(cols.personalSpaceId.name, 'personal_space_id');
      assert.equal(cols.personalSpaceId.notNull, false);

      assert.equal(cols.referenceCode.name, 'reference_code');
      assert.equal(cols.referenceCode.notNull, false);

      assert.equal(cols.transferId.name, 'transfer_id');
      assert.equal(cols.transferId.notNull, false);
    });

    it('définit les tables document_counters et transfers avec toutes les colonnes A2.2b-1 attendues', () => {
      const dcCols = getTableColumns(documentCounters);
      assert.deepEqual(
        Object.values(dcCols).map((c) => c.name),
        [
          'id',
          'user_id',
          'space_type',
          'scope_id',
          'personal_space_id',
          'business_space_id',
          'doc_type',
          'year',
          'last_value',
          'created_at',
          'updated_at',
        ]
      );
      assert.equal(dcCols.personalSpaceId.notNull, false);
      assert.equal(dcCols.businessSpaceId.notNull, false);
      assert.equal(dcCols.lastValue.notNull, true);

      const trCols = getTableColumns(transfers);
      assert.deepEqual(
        Object.values(trCols).map((c) => c.name),
        [
          'id',
          'user_id',
          'source_space_type',
          'source_scope_id',
          'source_personal_space_id',
          'source_business_space_id',
          'source_account_id',
          'target_account_id',
          'transfer_group_id',
          'reference_code',
          'amount',
          'currency',
          'label',
          'occurred_at',
          'created_at',
        ]
      );
      assert.equal(trCols.sourcePersonalSpaceId.notNull, false);
      assert.equal(trCols.sourceBusinessSpaceId.notNull, false);
      assert.equal(trCols.referenceCode.notNull, true);
    });
  });

  describe('4. Mapping centralisé des erreurs PostgreSQL & non-exposition SQL', () => {
    it('extrait le SQLSTATE même lorsque Drizzle encapsule l’erreur dans cause', () => {
      const wrapped = new Error('Failed query: INSERT INTO public.transactions ...', {
        cause: {
          code: '23505',
          constraint: 'uq_transactions_reversal_of_id',
          table: 'transactions',
          detail: 'Key (reversal_of_id)=(99) already exists.',
        },
      });
      const details = extractPostgresErrorDetails(wrapped);
      assert.ok(details);
      assert.equal(details.code, '23505');
      assert.equal(details.constraint, 'uq_transactions_reversal_of_id');
      assert.equal(details.table, 'transactions');
    });

    it('distingue erreur utilisateur (400), conflit métier (409), autorisation (403/401) et anomalie interne (500)', () => {
      // 23505 -> 409 CONFLICT
      const uniqueErr = mapPostgresError({
        code: '23505',
        constraint: 'uq_activities_business_space_code_norm',
        table: 'activities',
        detail: 'Key (business_space_id, upper(btrim(code)))=(1, ACT-01) already exists.',
      });
      assert.equal(uniqueErr.statusCode, 409);
      assert.equal(uniqueErr.category, 'CONFLICT');

      // 23514 format ACT -> 400 USER_INPUT
      const checkActErr = mapPostgresError({
        code: '23514',
        constraint: 'chk_activities_code_normalized_format',
        table: 'activities',
      });
      assert.equal(checkActErr.statusCode, 400);
      assert.equal(checkActErr.category, 'USER_INPUT');

      // 23514 capacité compteur -> 409 CONFLICT
      const checkCapErr = mapPostgresError({
        code: '23514',
        constraint: 'chk_document_counters_last_value',
        table: 'document_counters',
      });
      assert.equal(checkCapErr.statusCode, 409);
      assert.equal(checkCapErr.category, 'CONFLICT');

      // 23514 invariant serveur -> 500 INTERNAL_ANOMALY
      const checkInternalErr = mapPostgresError({
        code: '23514',
        constraint: 'chk_transactions_space_scope',
        table: 'transactions',
      });
      assert.equal(checkInternalErr.statusCode, 500);
      assert.equal(checkInternalErr.category, 'INTERNAL_ANOMALY');

      // 23502 colonne structurelle -> 500 INTERNAL_ANOMALY (pas 400 aveugle !)
      const notNullScopeErr = mapPostgresError({
        code: '23502',
        column: 'scope_id',
        table: 'transactions',
      });
      assert.equal(notNullScopeErr.statusCode, 500);
      assert.equal(notNullScopeErr.category, 'INTERNAL_ANOMALY');

      // 23502 colonne saisie utilisateur -> 400 USER_INPUT
      const notNullLabelErr = mapPostgresError({
        code: '23502',
        column: 'label',
        table: 'transactions',
      });
      assert.equal(notNullLabelErr.statusCode, 400);
      assert.equal(notNullLabelErr.category, 'USER_INPUT');

      // 23503 FK ressource -> 400 USER_INPUT ; FK restrict inconnue/composite -> 500 INTERNAL_ANOMALY ; FK suppression bloquée explicite -> 409 CONFLICT
      const fkErr = mapPostgresError({
        code: '23503',
        constraint: 'transactions_activity_id_activities_id_fk',
      });
      assert.equal(fkErr.statusCode, 400);
      assert.equal(fkErr.category, 'USER_INPUT');

      const fkRestrictErr = mapPostgresError({
        code: '23503',
        constraint: 'fk_tx_account_composite_restrict',
      });
      assert.equal(fkRestrictErr.statusCode, 500);
      assert.equal(fkRestrictErr.category, 'INTERNAL_ANOMALY');

      const fkDeleteConflictErr = mapPostgresError({
        code: '23503',
        constraint: 'transactions_activity_id_activities_id_fk',
        message: 'update or delete on table "activities" violates foreign key constraint "transactions_activity_id_activities_id_fk"',
        detail: 'Key (id)=(12) is still referenced from table "transactions".',
      });
      assert.equal(fkDeleteConflictErr.statusCode, 409);
      assert.equal(fkDeleteConflictErr.category, 'CONFLICT');

      // 22003 & 22007 -> 400 USER_INPUT
      assert.equal(mapPostgresError({ code: '22003' }).statusCode, 400);
      assert.equal(mapPostgresError({ code: '22007' }).statusCode, 400);

      // 42501 -> 403 AUTHORIZATION
      const privErr = mapPostgresError({
        code: '42501',
        message: 'Contexte d’identité applicatif nkawari.auth_user_id manquant ou invalide',
      });
      assert.equal(privErr.statusCode, 403);
      assert.equal(privErr.category, 'AUTHORIZATION');

      // 23001 -> 409 CONFLICT
      const restrictErr = mapPostgresError({
        code: '23001',
        constraint: 'fk_tx_transfer_composite',
      });
      assert.equal(restrictErr.statusCode, 409);
      assert.equal(restrictErr.category, 'CONFLICT');

      // P0001 -> classé sans exposer le message brut trigger
      const triggerBalanceErr = mapPostgresError({
        code: 'P0001',
        message: 'Solde disponible insuffisant sur public.financial_accounts id=99',
      });
      assert.equal(triggerBalanceErr.statusCode, 409);
      assert.equal(triggerBalanceErr.category, 'CONFLICT');

      const triggerAuthErr = mapPostgresError({
        code: 'P0001',
        message: 'Accès non autorisé nkawari.auth_user_id',
      });
      assert.equal(triggerAuthErr.statusCode, 403);
      assert.equal(triggerAuthErr.category, 'AUTHORIZATION');
    });

    it('n’expose jamais de détails SQL sensibles côté client mais les conserve pour les logs serveur', () => {
      const sensitiveRaw = {
        code: '42501',
        constraint: 'trg_transfers_protect_direct_write',
        table: 'public.transfers',
        column: 'reference_code',
        detail: 'Key (user_id)=(7) violates nkawari.auth_user_id on SELECT * FROM public.transfers',
        message: 'permission denied for table public.transfers (nkawari.auth_user_id = 7)',
      };

      const mapped = mapPostgresError(sensitiveRaw);
      const clientPayload = toClientErrorPayload(mapped);

      // Côté serveur : métadonnées conservées
      assert.equal(mapped.sqlState, '42501');
      assert.equal(mapped.constraintName, 'trg_transfers_protect_direct_write');
      assert.equal(mapped.tableName, 'public.transfers');
      assert.equal(mapped.columnName, 'reference_code');

      // Côté client : aucune fuite SQL
      const forbiddenFragments = [
        '42501',
        'trg_transfers_protect_direct_write',
        'public.transfers',
        'nkawari.auth_user_id',
        'reference_code',
        'SELECT',
        'permission denied',
        'user_id',
      ];
      for (const fragment of forbiddenFragments) {
        assert.equal(
          clientPayload.error.includes(fragment),
          false,
          `Fuite SQL détectée côté client : ${fragment}`
        );
      }

      // Vérifie que logPostgresError journalise bien sqlState et constraintName
      const loggedCalls: unknown[][] = [];
      const originalConsoleError = console.error;
      console.error = (...args: unknown[]) => {
        loggedCalls.push(args);
      };
      try {
        logPostgresError('POST /api/ledger/transfers', mapped, sensitiveRaw);
      } finally {
        console.error = originalConsoleError;
      }
      assert.equal(loggedCalls.length, 1);
      const meta = loggedCalls[0][1] as Record<string, unknown>;
      assert.equal(meta.sqlState, '42501');
      assert.equal(meta.constraintName, 'trg_transfers_protect_direct_write');
    });

    it('préserve les erreurs HTTP applicatives existantes (ex. InvalidAuthenticatedUserIdError ou LedgerHttpError)', () => {
      const authErr = new InvalidAuthenticatedUserIdError();
      const mappedAuth = mapPostgresError(authErr);
      assert.equal(mappedAuth.statusCode, 401);
      assert.equal(mappedAuth.category, 'AUTHORIZATION');
      assert.equal(mappedAuth.clientMessage, authErr.message);

      const simulatedLedgerConflict = Object.assign(
        new Error('Ce compte est archivé et ne peut plus recevoir de nouvelles écritures.'),
        { statusCode: 409 as const }
      );
      const mappedLedger = mapPostgresError(simulatedLedgerConflict);
      assert.equal(mappedLedger.statusCode, 409);
      assert.equal(mappedLedger.clientMessage, simulatedLedgerConflict.message);
    });
  });

  describe('5. Lot 2.3-A — SQLSTATE 40001, 40P01, 22004 et extraction multi-niveaux', () => {
    it('mappe 40001 (serialization_failure) et 40P01 (deadlock_detected) vers HTTP 409 CONFLICT sans fuite SQL', () => {
      for (const sqlState of ['40001', '40P01'] as const) {
        const raw = {
          code: sqlState,
          table: 'public.document_counters',
          constraint: 'uq_document_counters_scope',
          detail: `Process 1234 waits for ShareLock on transaction 999 (${sqlState})`,
          message: `could not serialize access due to concurrent update (${sqlState})`,
        };

        const mapped = mapPostgresError(raw);
        assert.equal(mapped.statusCode, 409);
        assert.equal(mapped.category, 'CONFLICT');
        assert.equal(
          mapped.clientMessage,
          'Conflit d’accès simultané détecté. Veuillez réessayer l’opération.'
        );
        assert.equal(mapped.sqlState, sqlState);
        assert.equal(mapped.tableName, 'public.document_counters');
        assert.equal(mapped.constraintName, 'uq_document_counters_scope');

        const payload = toClientErrorPayload(mapped);
        for (const forbidden of [
          sqlState,
          'document_counters',
          'uq_document_counters_scope',
          'ShareLock',
          'serialize access',
        ]) {
          assert.equal(
            payload.error.includes(forbidden),
            false,
            `Fuite SQL détectée pour ${sqlState} : ${forbidden}`
          );
        }
      }
    });

    it('distingue 22004 (null_value_not_allowed) saisie utilisateur (400) vs anomalie structurelle/interne (500)', () => {
      // Colonne de saisie utilisateur -> 400 USER_INPUT
      const userColErr = mapPostgresError({
        code: '22004',
        column: 'label',
        table: 'public.transactions',
        message: 'null value in column "label" not allowed',
      });
      assert.equal(userColErr.statusCode, 400);
      assert.equal(userColErr.category, 'USER_INPUT');
      assert.equal(toClientErrorPayload(userColErr).error.includes('label'), false);
      assert.equal(toClientErrorPayload(userColErr).error.includes('22004'), false);

      // Paramètre PL/pgSQL utilisateur explicite -> 400 USER_INPUT
      const userParamErr = mapPostgresError({
        code: '22004',
        message: 'null value not allowed in parameter p_amount of function fn_create_transfer',
      });
      assert.equal(userParamErr.statusCode, 400);
      assert.equal(userParamErr.category, 'USER_INPUT');

      // Colonne structurelle interne -> 500 INTERNAL_ANOMALY (jamais 400)
      const internalColErr = mapPostgresError({
        code: '22004',
        column: 'scope_id',
        table: 'public.financial_accounts',
        message: 'null value not allowed for column "scope_id"',
      });
      assert.equal(internalColErr.statusCode, 500);
      assert.equal(internalColErr.category, 'INTERNAL_ANOMALY');

      // Contexte GUC / interne -> 500 INTERNAL_ANOMALY
      const internalGucErr = mapPostgresError({
        code: '22004',
        message: 'null value not allowed for nkawari.auth_user_id in fn_require_auth_user_id',
      });
      assert.equal(internalGucErr.statusCode, 500);
      assert.equal(internalGucErr.category, 'INTERNAL_ANOMALY');

      // 22004 générique sans précision utilisateur -> conservé en 500 INTERNAL_ANOMALY
      const genericNullErr = mapPostgresError({
        code: '22004',
        message: 'null value not allowed',
      });
      assert.equal(genericNullErr.statusCode, 500);
      assert.equal(genericNullErr.category, 'INTERNAL_ANOMALY');
    });

    it('extrait une erreur PostgreSQL encapsulée dans plusieurs niveaux de cause et résiste aux cycles', () => {
      const pgRoot = {
        code: '40001',
        constraint: 'uq_document_counters_scope',
        table: 'document_counters',
        column: 'last_value',
        message: 'could not serialize access due to concurrent update',
      };
      const level1 = new Error('DrizzleQueryError', { cause: pgRoot });
      const level2 = new Error('RepositoryFailure', { cause: level1 });
      const level3 = new Error('ServiceFailure', { cause: level2 });
      const level4 = new Error('UserSyncFailure', { cause: level3 });
      const level5 = new Error('RouteFailure', { cause: level4 });

      const extracted = extractPostgresErrorDetails(level5);
      assert.ok(extracted);
      assert.equal(extracted.code, '40001');
      assert.equal(extracted.constraint, 'uq_document_counters_scope');

      const mapped = mapPostgresError(level5);
      assert.equal(mapped.statusCode, 409);
      assert.equal(mapped.category, 'CONFLICT');
      assert.equal(mapped.sqlState, '40001');

      // Vérifie la journalisation serveur sans fuite client
      const loggedCalls: unknown[][] = [];
      const originalConsoleError = console.error;
      console.error = (...args: unknown[]) => {
        loggedCalls.push(args);
      };
      try {
        logPostgresError('POST /api/ledger/transfers', mapped, level5);
      } finally {
        console.error = originalConsoleError;
      }
      assert.equal(loggedCalls.length, 1);
      const logMeta = loggedCalls[0][1] as Record<string, unknown>;
      assert.equal(logMeta.sqlState, '40001');
      assert.equal(logMeta.constraintName, 'uq_document_counters_scope');

      // Protection contre un graphe cyclique de `cause`
      const cyclicA: Record<string, unknown> = { message: 'cycle A' };
      const cyclicB: Record<string, unknown> = { message: 'cycle B', cause: cyclicA };
      cyclicA.cause = cyclicB;
      assert.equal(extractPostgresErrorDetails(cyclicA), null);
    });
  });

  describe('6. Lot 2.3-A — Reprise bornée runAuthenticatedTransactionWithRetry', () => {
    it('reprend après un échec transitoire 40001 puis réussit à la 2e tentative avec rollback complet entre tentatives', async () => {
      const sim = createSimulatedPoolDatabase();
      let attempts = 0;

      const result = await runAuthenticatedTransactionWithRetry(
        42,
        async (tx) => {
          attempts += 1;
          await tx.execute(sql`SELECT WRITE_ITEM(${`attempt-${attempts}`})`);

          const guc = (
            tx as unknown as { readLocalGuc: (name: string) => string | null }
          ).readLocalGuc('nkawari.auth_user_id');
          assert.equal(guc, '42');

          if (attempts === 1) {
            throw new Error('Failed query: UPDATE document_counters', {
              cause: {
                code: '40001',
                table: 'document_counters',
                message: 'could not serialize access due to concurrent update',
              },
            });
          }

          return { ok: true, attempts };
        },
        { database: sim.database, baseDelayMs: 0 }
      );

      assert.deepEqual(result, { ok: true, attempts: 2 });
      assert.equal(attempts, 2);
      assert.deepEqual(sim.getStats(), {
        transactionCount: 2,
        commitCount: 1,
        rollbackCount: 1,
      });
      // L'écriture de la tentative 1 annulée a bien été purgée avant la tentative 2
      assert.deepEqual(sim.conn.committedLog, ['pending:attempt-2']);
      assert.equal(sim.conn.sessionSettings.size, 0);
      assert.equal(sim.conn.txLocalSettings, null);
    });

    it('reprend après un deadlock 40P01 puis réussit à la 2e tentative', async () => {
      const sim = createSimulatedPoolDatabase();
      let attempts = 0;

      const result = await runAuthenticatedTransactionWithRetry(
        88,
        async (tx) => {
          attempts += 1;
          await tx.execute(sql`SELECT WRITE_ITEM(${`deadlock-${attempts}`})`);
          if (attempts === 1) {
            throw {
              code: '40P01',
              message: 'deadlock detected',
            };
          }
          return 'recovered';
        },
        { database: sim.database, baseDelayMs: 0 }
      );

      assert.equal(result, 'recovered');
      assert.equal(attempts, 2);
      assert.deepEqual(sim.getStats(), {
        transactionCount: 2,
        commitCount: 1,
        rollbackCount: 1,
      });
      assert.deepEqual(sim.conn.committedLog, ['pending:deadlock-2']);
      assert.equal(sim.conn.sessionSettings.size, 0);
    });

    it('borne strictement à 2 reprises (3 tentatives max) sur 40001 persistant et préserve l’erreur PostgreSQL pour mapping 409', async () => {
      const sim = createSimulatedPoolDatabase();
      let attempts = 0;
      const persistentErr = new Error('Drizzle wrapper', {
        cause: {
          code: '40001',
          table: 'document_counters',
          constraint: 'uq_document_counters_scope',
          message: 'could not serialize access due to concurrent update',
        },
      });

      let caught: unknown = null;
      try {
        await runAuthenticatedTransactionWithRetry(
          55,
          async (tx) => {
            attempts += 1;
            await tx.execute(sql`SELECT WRITE_ITEM(${`fail-${attempts}`})`);
            throw persistentErr;
          },
          {
            database: sim.database,
            maxRetries: 10, // doit rester borné à MAX_TX_RETRY_LIMIT (2 -> 3 tentatives)
            baseDelayMs: 0,
          }
        );
      } catch (err) {
        caught = err;
      }

      assert.equal(MAX_TX_RETRY_LIMIT, 2);
      assert.equal(caught, persistentErr);
      assert.equal(attempts, 3);
      assert.deepEqual(sim.getStats(), {
        transactionCount: 3,
        commitCount: 0,
        rollbackCount: 3,
      });
      assert.deepEqual(sim.conn.committedLog, []);
      assert.equal(sim.conn.sessionSettings.size, 0);

      const mapped = mapPostgresError(caught);
      assert.equal(mapped.statusCode, 409);
      assert.equal(mapped.category, 'CONFLICT');
      assert.equal(
        mapped.clientMessage,
        'Conflit d’accès simultané détecté. Veuillez réessayer l’opération.'
      );
    });

    it('n’effectue aucune reprise sur les erreurs non transitoires (23505, 23514, 22004, 42501, erreur métier)', async () => {
      const nonTransientErrors = [
        { code: '23505', constraint: 'uq_transfers_transfer_group_id' },
        { code: '23514', constraint: 'chk_transfers_amount_positive' },
        { code: '22004', column: 'label' },
        { code: '42501', message: 'permission denied' },
        new Error('Solde insuffisant'),
      ];

      for (const nonTransient of nonTransientErrors) {
        assert.equal(isRetryablePostgresTransactionError(nonTransient), false);
        const sim = createSimulatedPoolDatabase();
        let attempts = 0;

        await assert.rejects(
          () =>
            runAuthenticatedTransactionWithRetry(
              19,
              async () => {
                attempts += 1;
                throw nonTransient;
              },
              { database: sim.database, baseDelayMs: 0 }
            ),
          (err) => err === nonTransient
        );

        assert.equal(attempts, 1);
        assert.deepEqual(sim.getStats(), {
          transactionCount: 1,
          commitCount: 0,
          rollbackCount: 1,
        });
      }
    });

    it('valide dbUserId et le callback avant toute ouverture de transaction en mode retry', async () => {
      const sim = createSimulatedPoolDatabase();

      await assert.rejects(
        () =>
          runAuthenticatedTransactionWithRetry(0, async () => 'ok', {
            database: sim.database,
            baseDelayMs: 0,
          }),
        InvalidAuthenticatedUserIdError
      );
      await assert.rejects(
        () =>
          runAuthenticatedTransactionWithRetry(
            -5,
            async () => 'ok',
            { database: sim.database, baseDelayMs: 0 }
          ),
        InvalidAuthenticatedUserIdError
      );
      await assert.rejects(
        () =>
          runAuthenticatedTransactionWithRetry(
            42,
            null as unknown as (tx: DatabaseTransaction) => Promise<unknown>,
            { database: sim.database, baseDelayMs: 0 }
          ),
        TypeError
      );

      assert.equal(sim.getStats().transactionCount, 0);
    });
  });

  describe('7. Lot 2.3-A — Résolution utilisateur DB (resolveDbUserFromRequest & getUserWorkspaceOverview)', () => {
    it('refuse une requête sans req.user ou sans uid en 401 AUTHORIZATION', async () => {
      const reqWithoutUser = {
        body: { userId: 1 },
        params: { userId: '1' },
        query: { userId: '1' },
      } as unknown as AuthRequest;

      await assert.rejects(
        () => resolveDbUserFromRequest(reqWithoutUser),
        MissingAuthenticatedRequestUserError
      );

      const mapped = mapPostgresError(new MissingAuthenticatedRequestUserError());
      assert.equal(mapped.statusCode, 401);
      assert.equal(mapped.category, 'AUTHORIZATION');
    });

    it('refuse une identité authentifiée sans e-mail plutôt que de fabriquer une adresse locale', async () => {
      const req = {
        user: {
          uid: '123e4567-e89b-42d3-a456-426614174000',
          id: '123e4567-e89b-42d3-a456-426614174000',
          email: null,
        },
      } as unknown as AuthRequest;
      let syncCalls = 0;

      await assert.rejects(
        () =>
          resolveDbUserFromRequest(req, {
            syncUser: async () => {
              syncCalls += 1;
              return undefined;
            },
          }),
        MissingAuthenticatedEmailError
      );

      assert.equal(syncCalls, 0);
      assert.equal(new MissingAuthenticatedEmailError().statusCode, 422);
    });

    it('résout strictement depuis req.user en ignorant body/params/query et valide dbUser.id', async () => {
      const syncedCalls: Array<{ uid: string; email: string; fullName?: string }> = [];
      const req = {
        user: {
          uid: 'firebase-uid-123',
          email: 'aminata@nkawari.bf',
          name: 'Aminata Ouédraogo',
        },
        body: { userId: 999, uid: 'attacker-uid' },
        params: { userId: '888' },
        query: { userId: '777' },
      } as unknown as AuthRequest;

      const resolved = await resolveDbUserFromRequest(req, {
        syncUser: async (uid, email, fullName) => {
          syncedCalls.push({ uid, email, fullName });
          return {
            id: 42,
            uid,
            email,
            fullName: fullName ?? null,
            defaultCurrency: 'XOF',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            updatedAt: new Date('2026-01-01T00:00:00Z'),
          };
        },
      });

      assert.equal(resolved.id, 42);
      assert.deepEqual(syncedCalls, [
        {
          uid: 'firebase-uid-123',
          email: 'aminata@nkawari.bf',
          fullName: 'Aminata Ouédraogo',
        },
      ]);

      // Refuse un identifiant DB retourné invalide (ex: 0 ou négatif)
      await assert.rejects(
        () =>
          resolveDbUserFromRequest(req, {
            syncUser: async (uid, email) => ({
              id: 0,
              uid,
              email,
              fullName: null,
              defaultCurrency: 'XOF',
              createdAt: new Date(),
              updatedAt: new Date(),
            }),
          }),
        InvalidAuthenticatedUserIdError
      );
    });

    it('préserve les erreurs PostgreSQL lors de resolveDbUserFromRequest sans les masquer', async () => {
      const req = {
        user: {
          uid: 'firebase-uid-456',
          email: 'moussa@nkawari.bf',
        },
      } as unknown as AuthRequest;

      const drizzlePgErr = new Error('Failed query: INSERT INTO users ...', {
        cause: {
          code: '23505',
          constraint: 'users_uid_unique',
          table: 'users',
          detail: 'Key (uid)=(firebase-uid-456) already exists.',
        },
      });

      let caught: unknown = null;
      try {
        await resolveDbUserFromRequest(req, {
          syncUser: async () => {
            throw drizzlePgErr;
          },
        });
      } catch (err) {
        caught = err;
      }

      assert.equal(caught, drizzlePgErr);
      const mapped = mapPostgresError(caught);
      assert.equal(mapped.statusCode, 409);
      assert.equal(mapped.category, 'CONFLICT');
      assert.equal(mapped.sqlState, '23505');
    });

    it('rejette un userId invalide dans getUserWorkspaceOverview avant toute requête DB', async () => {
      await assert.rejects(
        () => getUserWorkspaceOverview(0),
        InvalidAuthenticatedUserIdError
      );
      await assert.rejects(
        () => getUserWorkspaceOverview(-10),
        InvalidAuthenticatedUserIdError
      );
    });
  });

  describe('8. C-FIX-2 — Classification fail-closed des erreurs 23514, saturation 409 et préservation métadonnées SQL', () => {
    it('classe en 500 INTERNAL_ANOMALY les contraintes 23514 de références générées et d’invariants internes', () => {
      const internal23514Constraints = [
        { constraint: 'chk_transactions_reference_strict', table: 'transactions' },
        { constraint: 'chk_transactions_reference_format_nullable', table: 'transactions' },
        { constraint: 'chk_transfers_reference_strict', table: 'transfers' },
        { constraint: 'chk_financial_accounts_space_scope', table: 'financial_accounts' },
        { constraint: 'chk_transactions_space_scope', table: 'transactions' },
        { constraint: 'chk_transactions_status', table: 'transactions' },
        { constraint: 'chk_transactions_space_type', table: 'transactions' },
        { constraint: 'chk_transfers_source_space', table: 'transfers' },
        { constraint: 'chk_document_counters_space', table: 'document_counters' },
        { constraint: 'chk_document_counters_domain', table: 'document_counters' },
      ];

      for (const tc of internal23514Constraints) {
        const mapped = mapPostgresError({
          code: '23514',
          constraint: tc.constraint,
          table: tc.table,
        });
        assert.equal(
          mapped.statusCode,
          500,
          `Attendu HTTP 500 pour ${tc.constraint}, reçu ${mapped.statusCode}`
        );
        assert.equal(mapped.category, 'INTERNAL_ANOMALY');
        assert.equal(mapped.sqlState, '23514');
        assert.equal(mapped.constraintName, tc.constraint);
        assert.equal(mapped.tableName, tc.table);

        const payload = toClientErrorPayload(mapped);
        assert.equal(payload.error.includes('23514'), false);
        assert.equal(payload.error.includes(tc.constraint), false);
      }
    });

    it('classe en 500 INTERNAL_ANOMALY toute erreur 23514 sans contrainte ou à contrainte inconnue (jamais 400)', () => {
      const failClosedCases = [
        {
          code: '23514',
          message: 'Périmètre scope_id introuvable sur compte source ou destination',
        },
        {
          code: '23514',
          constraint: 'chk_unknown_future_invariant',
          table: 'transfers',
        },
        {
          code: '23514',
          constraint: null,
          message: 'check constraint violation without name',
        },
        {
          code: '23514',
          message: 'Transfert 42 : devise incohérente (Modèle A mono-devise)',
        },
      ];

      for (const raw of failClosedCases) {
        const mapped = mapPostgresError(raw);
        assert.equal(mapped.statusCode, 500);
        assert.equal(mapped.category, 'INTERNAL_ANOMALY');
        assert.equal(mapped.sqlState, '23514');
        const payload = toClientErrorPayload(mapped);
        assert.equal(payload.error.includes('scope_id'), false);
        assert.equal(payload.error.includes('23514'), false);
      }
    });

    it('classe explicitement la saturation compteur 999999 en 409 CONFLICT (avec ou sans nom de contrainte) sans classer les autres 23514 en 409', () => {
      const withConstraint = mapPostgresError({
        code: '23514',
        constraint: 'chk_document_counters_last_value',
        table: 'document_counters',
      });
      assert.equal(withConstraint.statusCode, 409);
      assert.equal(withConstraint.category, 'CONFLICT');
      assert.equal(withConstraint.constraintName, 'chk_document_counters_last_value');

      const fromFnAllocateSql = mapPostgresError({
        code: '23514',
        message: 'Plafond compteur 999999 atteint (user=10, space=PERSONAL, scope=1, doc=NW, year=2026)',
      });
      assert.equal(fromFnAllocateSql.statusCode, 409);
      assert.equal(fromFnAllocateSql.category, 'CONFLICT');
      assert.equal(fromFnAllocateSql.sqlState, '23514');
      assert.equal(toClientErrorPayload(fromFnAllocateSql).error.includes('999999'), false);
    });

    it('classe en 400 USER_INPUT uniquement les contraintes 23514 explicitement imputables à une saisie utilisateur', () => {
      const userConstraints = [
        'chk_activities_code_normalized_format',
        'chk_transfers_distinct_accounts',
        'chk_transfers_amount_positive',
        'chk_transactions_amount_positive',
        'chk_transactions_direction',
        'chk_accounts_space_type',
      ];

      for (const constraint of userConstraints) {
        const mapped = mapPostgresError({
          code: '23514',
          constraint,
        });
        assert.equal(
          mapped.statusCode,
          400,
          `Attendu HTTP 400 pour ${constraint}, reçu ${mapped.statusCode}`
        );
        assert.equal(mapped.category, 'USER_INPUT');
        assert.equal(mapped.sqlState, '23514');
        assert.equal(mapped.constraintName, constraint);
      }
    });

    it('préserve sqlState, constraintName, tableName et columnName sur une erreur HTTP applicative encapsulant une erreur PostgreSQL', () => {
      const pgRoot = {
        code: '23505',
        constraint: 'uq_transfers_transfer_group_id',
        table: 'transfers',
        column: 'transfer_group_id',
        detail: 'Key (transfer_group_id)=(abc) already exists.',
      };
      const drizzleErr = new Error('Failed query', { cause: pgRoot });
      const appHttpErr = Object.assign(
        new Error('Conflit d’idempotence : cette clé de transfert est déjà utilisée.'),
        {
          statusCode: 409 as const,
          cause: drizzleErr,
        }
      );

      const mapped = mapPostgresError(appHttpErr);
      assert.equal(mapped.statusCode, 409);
      assert.equal(mapped.category, 'CONFLICT');
      assert.equal(mapped.sqlState, '23505');
      assert.equal(mapped.constraintName, 'uq_transfers_transfer_group_id');
      assert.equal(mapped.tableName, 'transfers');
      assert.equal(mapped.columnName, 'transfer_group_id');

      const clientPayload = toClientErrorPayload(mapped);
      assert.equal(clientPayload.error.includes('23505'), false);
      assert.equal(clientPayload.error.includes('uq_transfers_transfer_group_id'), false);
    });
  });

  describe('9. C-FIX-3 — Durcissement P0001, 23503, 22004, inspection statique migration 005 et non-régression', () => {
    it('P1-01 & P2-01 (P0001): autorise uniquement les règles ancrées, renvoie 403 pour les triggers Phase 2 et 500 pour tout P0001 inconnu ou contenant un mot générique', () => {
      const allowedCases: Array<{
        message: string;
        expectedStatus: 400 | 403 | 409;
        expectedCategory: 'USER_INPUT' | 'AUTHORIZATION' | 'CONFLICT';
      }> = [
        {
          message: 'Solde disponible insuffisant (0.00 < 5000.00)',
          expectedStatus: 409,
          expectedCategory: 'CONFLICT',
        },
        {
          message: 'Un compte archivé ne peut pas participer à un transfert',
          expectedStatus: 409,
          expectedCategory: 'CONFLICT',
        },
        {
          message: 'Plafond compteur 999999 atteint (user=10, space=PERSONAL, scope=1, doc=TRF, year=2026)',
          expectedStatus: 409,
          expectedCategory: 'CONFLICT',
        },
        {
          message: 'Devises différentes (XOF vs EUR) interdites (Modèle A mono-devise)',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: 'Le compte source et le compte destination doivent être distincts',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: 'Le montant du transfert doit être strictement positif',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: 'Horodatage de transfert hors plage autorisée',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: 'Année UTC (1999) hors plage autorisée [2000..9999]',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: 'Paramètres de transfert manquants ou nuls',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: 'Identifiants de comptes de transfert invalides',
          expectedStatus: 400,
          expectedCategory: 'USER_INPUT',
        },
        {
          message: "Modification ou suppression directe d'un transfert (42) interdite",
          expectedStatus: 403,
          expectedCategory: 'AUTHORIZATION',
        },
        {
          message: "Modification ou suppression directe d'une écriture de transfert (99) interdite",
          expectedStatus: 403,
          expectedCategory: 'AUTHORIZATION',
        },
        {
          message: "Refus d'autorisation : nkawari.auth_user_id (10) <> p_user_id (20)",
          expectedStatus: 403,
          expectedCategory: 'AUTHORIZATION',
        },
      ];

      for (const tc of allowedCases) {
        const mapped = mapPostgresError({ code: 'P0001', message: tc.message });
        const direct = mapRaiseException({
          code: 'P0001',
          constraint: null,
          table: null,
          column: null,
          schema: null,
          detail: null,
          message: tc.message,
        });
        assert.deepEqual(direct, mapped);
        assert.equal(mapped.statusCode, tc.expectedStatus, `P0001 attendu ${tc.expectedStatus} pour "${tc.message}"`);
        assert.equal(mapped.category, tc.expectedCategory);
        assert.equal(mapped.sqlState, 'P0001');
      }

      const failClosedUnknownOrInternalMessages = [
        'Erreur PL/pgSQL inattendue dans fn_future_hook',
        '',
        'Anomalie interne : divergence de montant entre jambes (DEBIT vs CREDIT)',
        'Somme montant invariant rompu lors de la clôture',
        'Incohérence interne sur la devise du grand livre',
        'Erreur devise système dans table technique',
        'Contrainte distinct interne violée sur agrégat',
        'Anomalie libellé technique non initialisé',
        'Valeur name ou code manquante dans configuration interne',
        'Exception générique : solde disponible insuffisant détecté ailleurs (préfixe différent)',
      ];

      for (const msg of failClosedUnknownOrInternalMessages) {
        const mapped = mapPostgresError({ code: 'P0001', message: msg });
        assert.equal(
          mapped.statusCode,
          500,
          `P0001 interne/inconnu doit retourner 500 (jamais 400/409) pour "${msg}"`
        );
        assert.equal(mapped.category, 'INTERNAL_ANOMALY');
        assert.equal(mapped.sqlState, 'P0001');
        assert.doesNotMatch(
          toClientErrorPayload(mapped).error,
          /P0001|fn_future|DEBIT|CREDIT|agrégat|invariant/i
        );
      }
    });

    it('P1-02 (23503): classe FK utilisateur explicites en 400, conflit suppression documenté en 409, et FK composites/internes/inconnues en 500 sans heuristique substring', () => {
      for (const userFk of [
        'activities_business_space_id_business_spaces_id_fk',
        'financial_accounts_activity_id_activities_id_fk',
        'transactions_activity_id_activities_id_fk',
      ]) {
        const mapped = mapPostgresError({ code: '23503', constraint: userFk });
        assert.equal(mapped.statusCode, 400, `FK utilisateur ${userFk} -> 400`);
        assert.equal(mapped.category, 'USER_INPUT');
        assert.equal(mapped.constraintName, userFk);
      }

      const deleteConflict = mapPostgresError({
        code: '23503',
        constraint: 'transactions_activity_id_activities_id_fk',
        table: 'activities',
        message: 'update or delete on table "activities" violates foreign key constraint "transactions_activity_id_activities_id_fk" on table "transactions"',
        detail: 'Key (id)=(5) is still referenced from table "transactions".',
      });
      assert.equal(deleteConflict.statusCode, 409);
      assert.equal(deleteConflict.category, 'CONFLICT');

      const internalAndCompositeFks = [
        'fk_tx_account_composite',
        'fk_tx_transfer_composite',
        'fk_transfers_src_personal',
        'fk_transfers_src_business',
        'fk_transfers_src_account',
        'fk_transfers_dst_account',
        'fk_dc_personal',
        'fk_dc_business',
        'fk_tx_personal_restrict',
        'fk_tx_business_restrict',
        'fk_fa_personal_restrict',
        'fk_fa_business_restrict',
        'fk_transfers_user',
        'fk_dc_user',
        'personal_spaces_user_id_users_id_fk',
        'transactions_user_id_users_id_fk',
        'transactions_account_id_financial_accounts_id_fk',
        'transactions_transfer_id_transfers_id_fk',
      ];

      for (const internalFk of internalAndCompositeFks) {
        const onInsert = mapPostgresError({ code: '23503', constraint: internalFk });
        assert.equal(onInsert.statusCode, 500, `FK interne ${internalFk} -> 500`);
        assert.equal(onInsert.category, 'INTERNAL_ANOMALY');

        const evenWithDeleteMessage = mapPostgresError({
          code: '23503',
          constraint: internalFk,
          message: `update or delete on table "transfers" violates foreign key constraint "${internalFk}"`,
          detail: 'Key (id)=(1) is still referenced from table "transactions".',
        });
        assert.equal(
          evenWithDeleteMessage.statusCode,
          500,
          `FK interne ${internalFk} même en DELETE -> 500`
        );
        assert.equal(evenWithDeleteMessage.category, 'INTERNAL_ANOMALY');
      }

      // Pièges d'heuristiques sous-chaînes ("restrict", "user_id") et FK inconnue / null -> 500
      for (const unknownOrHeuristicTrap of [
        'fk_custom_restrict',
        'fk_audit_user_id_log',
        'fk_future_unknown_constraint',
        null,
      ]) {
        const mapped = mapPostgresError({
          code: '23503',
          constraint: unknownOrHeuristicTrap,
        });
        assert.equal(
          mapped.statusCode,
          500,
          `FK inconnue ou piège heuristique (${String(unknownOrHeuristicTrap)}) -> 500`
        );
        assert.equal(mapped.category, 'INTERNAL_ANOMALY');
      }
    });

    it('P2-03 (22004): exige un nom de colonne ou un paramètre p_* explicite pour 400 et rejette les mots génériques (name, code, amount, currency) en 500', () => {
      for (const param of ['p_label', 'p_amount', 'p_name', 'p_occurred_at']) {
        const mapped = mapPostgresError({
          code: '22004',
          message: `null value not allowed in parameter ${param} of fn_operation`,
        });
        assert.equal(mapped.statusCode, 400, `Paramètre explicite ${param} -> 400`);
        assert.equal(mapped.category, 'USER_INPUT');
      }

      for (const internalCol of ['scope_id', 'currency', 'user_id', 'transfer_group_id']) {
        const mapped = mapPostgresError({
          code: '22004',
          column: internalCol,
        });
        assert.equal(mapped.statusCode, 500, `Colonne interne ${internalCol} -> 500`);
        assert.equal(mapped.category, 'INTERNAL_ANOMALY');
      }

      const ambiguousOrInternal22004 = [
        'null value not allowed for internal currency setting',
        'null value not allowed for name in system catalog',
        'null value not allowed for code in pg_class',
        'null value not allowed for amount in internal cache',
        'null value not allowed',
      ];
      for (const msg of ambiguousOrInternal22004) {
        const mapped = mapPostgresError({ code: '22004', message: msg });
        assert.equal(
          mapped.statusCode,
          500,
          `22004 ambigu/générique sans colonne ni p_* doit retourner 500 ("${msg}")`
        );
        assert.equal(mapped.category, 'INTERNAL_ANOMALY');
      }
    });

    it('P1-03 & P2-02 (Inspection statique SQL / offline, hors PostgreSQL 18.7 réel): vérifie les gardes NULL 22004, les précontrôles de 005 et l’ordre dans README.md', () => {
      const sql005Path = path.resolve(
        process.cwd(),
        'src/db/sql/a2_2b_1/005_transfer_error_codes_alignment.sql'
      );
      const readmePath = path.resolve(
        process.cwd(),
        'src/db/sql/a2_2b_1/README.md'
      );
      const sql005 = fs.readFileSync(sql005Path, 'utf8');
      const readme = fs.readFileSync(readmePath, 'utf8');

      const allocFnStart = sql005.indexOf('CREATE OR REPLACE FUNCTION public.fn_allocate_document_reference');
      const trfFnStart = sql005.indexOf('CREATE OR REPLACE FUNCTION public.fn_create_transfer_atomic');
      assert.ok(allocFnStart > 0 && trfFnStart > allocFnStart);
      const allocBody = sql005.slice(allocFnStart, trfFnStart);

      // P1-03 : garde NULL 22004 restaurée avant la comparaison v_ctx_uid_big <> p_user_id::BIGINT
      const nullGuardIdx = allocBody.indexOf(
        'IF p_user_id IS NULL OR p_space_type IS NULL OR p_scope_id IS NULL OR p_doc_type IS NULL THEN'
      );
      const uidCompareIdx = allocBody.indexOf('IF v_ctx_uid_big <> p_user_id::BIGINT THEN');
      assert.ok(nullGuardIdx > 0, 'Garde NULL 001 manquante dans fn_allocate_document_reference');
      assert.ok(uidCompareIdx > nullGuardIdx, 'Garde NULL doit précéder v_ctx_uid_big <> p_user_id::BIGINT');
      assert.match(allocBody, /Paramètres NULL interdits dans fn_allocate_document_reference[\s\S]*ERRCODE = '22004'/);

      // Défense contre la logique trivaluée SQL (IS NULL explicite avant NOT IN)
      assert.match(allocBody, /IF p_space_type IS NULL OR p_space_type NOT IN \('PERSONAL', 'BUSINESS'\) THEN/);
      assert.match(allocBody, /IF p_doc_type IS NULL OR p_doc_type NOT IN \('NW', 'TRF', 'ACT'\) THEN/);

      // Alignement documenté : année hors [2000..9999] -> P0001 et saturation compteur -> 23514 + contrainte explicite
      assert.match(allocBody, /IF v_year < 2000 OR v_year > 9999 THEN[\s\S]*ERRCODE = 'P0001'/);
      assert.match(allocBody, /CONSTRAINT = 'chk_document_counters_last_value'/);

      // P2-02 : précontrôles complets dans le bloc 0 de 005
      const precheckBlock = sql005.slice(0, allocFnStart);
      for (const requiredToken of [
        "'users'",
        "'personal_spaces'",
        "'business_spaces'",
        "'activities'",
        "'financial_accounts'",
        "'transactions'",
        "'document_counters'",
        "'transfers'",
        'uq_transfers_transfer_group_id',
        'trg_transfers_block_direct_mutation',
        'fk_tx_account_composite',
        'fk_tx_transfer_composite',
        'pg_advisory_xact_lock',
        '23514',
        'P0001',
        'XX001',
      ]) {
        assert.ok(
          precheckBlock.includes(requiredToken),
          `Précontrôle ou documentation manquant dans 005 : ${requiredToken}`
        );
      }

      // P2-02 : ordre strict 000 → 001 → 002 → 004 → 005 dans README.md
      assert.match(readme, /000\s*→\s*001\s*→\s*002\s*→\s*004\s*→\s*005/);
      assert.ok(readme.includes('004_transfer_idempotency.sql'));
      assert.ok(readme.includes('005_transfer_error_codes_alignment.sql'));
      assert.match(readme, /Ne jamais ré-exécuter `004` après `005`/i);
    });

    it('Non-régression SQLSTATE : préserve 23514, 23505, 40001, 40P01, 42501 et XX001', () => {
      assert.equal(
        mapPostgresError({ code: '23514', constraint: 'chk_transfers_amount_positive' }).statusCode,
        400
      );
      assert.equal(
        mapPostgresError({ code: '23514', constraint: 'chk_transfers_reference_strict' }).statusCode,
        500
      );
      assert.equal(
        mapPostgresError({ code: '23505', constraint: 'uq_transfers_transfer_group_id' }).statusCode,
        409
      );
      assert.equal(mapPostgresError({ code: '40001' }).statusCode, 409);
      assert.equal(mapPostgresError({ code: '40P01' }).statusCode, 409);
      assert.equal(mapPostgresError({ code: '42501' }).statusCode, 403);
      assert.equal(mapPostgresError({ code: 'XX001' }).statusCode, 500);
    });
  });
});

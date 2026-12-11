/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  assertValidDbUserId,
  type DatabaseTransaction,
  InvalidAuthenticatedUserIdError,
  MAX_PG_INT32,
  runAuthenticatedTransaction,
  type TransactionCapableDatabase,
} from '../index.ts';
import {
  extractPostgresErrorDetails,
  logPostgresError,
  mapPostgresError,
  toClientErrorPayload,
} from '../pg-errors.ts';
import {
  documentCounters,
  financialAccounts,
  transactions,
  transfers,
} from '../schema.ts';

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

      // 23503 FK ressource -> 400 USER_INPUT ; FK restrict -> 409 CONFLICT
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
      assert.equal(fkRestrictErr.statusCode, 409);
      assert.equal(fkRestrictErr.category, 'CONFLICT');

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
});

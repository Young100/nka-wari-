/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertLivePostgreSqlTestDatabaseIdentity,
  assertSafeDisposableTestDatabaseName,
  assertSafeTestEnvironment,
  generateDisposableTestDatabaseName,
  prepareDisposableTestDatabase,
  REQUIRED_FINANCIAL_TRIGGERS,
  REQUIRED_RESTRICT_FOREIGN_KEYS,
  teardownDisposableTestDatabase,
  UnsafeTestDatabaseError,
  type DisposableTestDbClientConfig,
  type ManagedSqlClient,
  type SqlClientFactory,
} from './disposable-test-db.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

interface RecordedQuery {
  database: string;
  user: string | undefined;
  sqlText: string;
  params: unknown[] | undefined;
}

interface MockClusterState {
  databases: Map<string, { comment: string | null }>;
  serverVersionNum: number;
  activeSessionsByDb: Map<string, number>;
  triggers: Array<{ table_name: string; trigger_name: string; tgenabled: string }>;
  foreignKeys: Array<{
    child_table: string;
    parent_table: string;
    confdeltype: string;
    convalidated: boolean;
  }>;
  procs: Array<{ proname: string; prosecdef: boolean; owner_name: string }>;
  reportedCurrentDbOverride?: string;
  simulateResidueAfterDrop?: boolean;
  recordedQueries: RecordedQuery[];
  closedDatabases: string[];
}

function createHealthyMockCluster(
  overrides: Partial<MockClusterState> = {}
): MockClusterState {
  const databases = new Map<string, { comment: string | null }>([
    ['postgres', { comment: null }],
    ['nkawari_test_template', { comment: 'DO_NOT_DROP template' }],
    ['nkawari_test_pg18_run1', { comment: 'disposable test db' }],
  ]);

  return {
    databases,
    serverVersionNum: 180007, // PostgreSQL 18.7
    activeSessionsByDb: new Map(),
    triggers: REQUIRED_FINANCIAL_TRIGGERS.map((t) => ({
      table_name: t.table,
      trigger_name: t.name,
      tgenabled: 'O',
    })),
    foreignKeys: REQUIRED_RESTRICT_FOREIGN_KEYS.map((fk) => ({
      child_table: fk.child,
      parent_table: fk.parent,
      confdeltype: 'r',
      convalidated: true,
    })),
    procs: [
      {
        proname: 'fn_create_transfer_atomic',
        prosecdef: true,
        owner_name: 'ai_studio_admin',
      },
      {
        proname: 'fn_allocate_document_reference',
        prosecdef: true,
        owner_name: 'ai_studio_admin',
      },
    ],
    recordedQueries: [],
    closedDatabases: [],
    ...overrides,
  };
}

function createMockSqlClientFactory(state: MockClusterState): SqlClientFactory {
  return async (config: DisposableTestDbClientConfig): Promise<ManagedSqlClient> => {
    if (!state.databases.has(config.database)) {
      throw new Error(`database "${config.database}" does not exist`);
    }

    return {
      async query(sqlText: string, params?: unknown[]) {
        state.recordedQueries.push({
          database: config.database,
          user: config.user,
          sqlText,
          params,
        });

        if (sqlText.includes('pg_catalog.current_database()')) {
          const reportedDb =
            state.reportedCurrentDbOverride ?? config.database;
          const meta = state.databases.get(reportedDb);
          return {
            rows: [
              {
                current_db: reportedDb,
                current_usr: config.user ?? 'ai_studio_app_user',
                server_version_num: state.serverVersionNum,
                db_comment: meta?.comment ?? null,
              },
            ] as never[],
          };
        }

        if (sqlText.includes('FROM pg_catalog.pg_trigger')) {
          return { rows: state.triggers as never[] };
        }

        if (sqlText.includes('FROM pg_catalog.pg_constraint')) {
          return { rows: state.foreignKeys as never[] };
        }

        if (sqlText.includes('FROM pg_catalog.pg_proc')) {
          return { rows: state.procs as never[] };
        }

        if (
          sqlText.includes('SELECT datname FROM pg_catalog.pg_database WHERE datname = $1')
        ) {
          const dbName = String(params?.[0] ?? '');
          return {
            rows: state.databases.has(dbName) ? ([{ datname: dbName }] as never[]) : [],
          };
        }

        if (sqlText.includes('shobj_description(d.oid')) {
          const dbName = String(params?.[0] ?? '');
          const meta = state.databases.get(dbName);
          return {
            rows: meta ? ([{ db_comment: meta.comment }] as never[]) : [],
          };
        }

        if (sqlText.includes('FROM pg_catalog.pg_stat_activity')) {
          const dbName = String(params?.[0] ?? '');
          return {
            rows: [
              { active_count: state.activeSessionsByDb.get(dbName) ?? 0 },
            ] as never[],
          };
        }

        const createMatch = /^CREATE DATABASE "([^"]+)" TEMPLATE "([^"]+)"$/i.exec(
          sqlText.trim()
        );
        if (createMatch) {
          const newDb = createMatch[1];
          const tplDb = createMatch[2];
          if (!state.databases.has(tplDb)) {
            throw new Error(`template "${tplDb}" does not exist`);
          }
          state.databases.set(newDb, { comment: null });
          return { rows: [] };
        }

        const dropMatch = /^DROP DATABASE IF EXISTS "([^"]+)"$/i.exec(
          sqlText.trim()
        );
        if (dropMatch) {
          const targetDb = dropMatch[1];
          if (!state.simulateResidueAfterDrop) {
            state.databases.delete(targetDb);
          }
          return { rows: [] };
        }

        if (
          sqlText.includes('COUNT(*)::INTEGER AS cnt') &&
          sqlText.includes('FROM pg_catalog.pg_database')
        ) {
          const dbName = String(params?.[0] ?? '');
          return {
            rows: [{ cnt: state.databases.has(dbName) ? 1 : 0 }] as never[],
          };
        }

        throw new Error(`Requête mock non gérée : ${sqlText}`);
      },
      async end() {
        state.closedDatabases.push(config.database);
      },
    };
  };
}

describe('Nka Wari — C-FIX-1 : Isolation & Teardown sur base PostgreSQL jetable (Option A)', () => {
  it('1 & 4 & 5. Provisionne une base jetable depuis le modèle, ferme le pool puis détruit la base sans aucun résidu', async () => {
    const state = createHealthyMockCluster();
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_PASSWORD: 'app-test-password',
      SQL_ADMIN_USER: 'ai_studio_admin',
      SQL_ADMIN_PASSWORD: 'admin-test-password',
      SQL_TEST_TEMPLATE_DB: 'nkawari_test_template',
    };

    const handle = await prepareDisposableTestDatabase({
      env,
      createClient: createMockSqlClientFactory(state),
      nowMs: () => 1765800000000,
      randomHex: () => 'abcd1234',
    });

    assert.equal(handle.mode, 'TEMPLATE_CLONE');
    assert.equal(handle.databaseName, 'nkawari_test_ledger_1765800000000_abcd1234');
    assert.equal(env.SQL_DB_NAME, handle.databaseName);
    assert.equal(handle.createdByHarness, true);
    assert.equal(handle.shouldDropOnTeardown, true);
    assert.equal(handle.serverVersionNum, 180007);
    assert.equal(state.databases.has(handle.databaseName), true);

    const events: string[] = [];
    const teardownRes = await teardownDisposableTestDatabase(handle, {
      env,
      closeAppPool: async () => {
        events.push('pool_closed');
      },
      createClient: async (cfg) => {
        events.push(`admin_connect_${cfg.database}`);
        return createMockSqlClientFactory(state)(cfg);
      },
    });

    assert.equal(events[0], 'pool_closed');
    assert.equal(events[1], 'admin_connect_postgres');
    assert.equal(teardownRes.dropped, true);
    assert.equal(teardownRes.residualDatabaseCount, 0);
    assert.equal(state.databases.has(handle.databaseName), false);
    // La base modèle reste intacte
    assert.equal(state.databases.has('nkawari_test_template'), true);
  });

  it('1 & 4 & 5. Nettoie automatiquement une base clonée si le précontrôle post-création échoue et gère le mode pré-provisionné (avec/sans drop)', async () => {
    // 1) Échec post-création (ex: version PG 18.6) -> la base fraîchement clonée est immédiatement détruite
    const badVerState = createHealthyMockCluster({ serverVersionNum: 180006 });
    const cloneEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_PASSWORD: 'pw',
      SQL_ADMIN_USER: 'ai_studio_admin',
      SQL_ADMIN_PASSWORD: 'pw',
      SQL_TEST_TEMPLATE_DB: 'nkawari_test_template',
    };

    await assert.rejects(
      () =>
        prepareDisposableTestDatabase({
          env: cloneEnv,
          createClient: createMockSqlClientFactory(badVerState),
          nowMs: () => 1765800000111,
          randomHex: () => 'cafe9999',
        }),
      UnsafeTestDatabaseError
    );
    assert.equal(
      badVerState.databases.has('nkawari_test_ledger_1765800000111_cafe9999'),
      false
    );

    // 2) Mode pré-provisionné sans NKAWARI_DISPOSABLE_TEST_DB_DROP -> ferme le pool sans DELETE interdit
    const preState = createHealthyMockCluster();
    const preEnvNoDrop: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_PASSWORD: 'pw',
      SQL_DB_NAME: 'nkawari_test_pg18_run1',
    };
    const handleNoDrop = await prepareDisposableTestDatabase({
      env: preEnvNoDrop,
      createClient: createMockSqlClientFactory(preState),
    });
    assert.equal(handleNoDrop.mode, 'PRE_PROVISIONED_DISPOSABLE');
    assert.equal(handleNoDrop.shouldDropOnTeardown, false);
    const resNoDrop = await teardownDisposableTestDatabase(handleNoDrop, {
      env: preEnvNoDrop,
      closeAppPool: async () => undefined,
      createClient: createMockSqlClientFactory(preState),
    });
    assert.deepEqual(resNoDrop, { dropped: false, residualDatabaseCount: null });

    // 3) Mode pré-provisionné avec NKAWARI_DISPOSABLE_TEST_DB_DROP=1 -> détruit proprement
    const preEnvDrop: NodeJS.ProcessEnv = {
      ...preEnvNoDrop,
      SQL_ADMIN_USER: 'ai_studio_admin',
      SQL_ADMIN_PASSWORD: 'pw',
      NKAWARI_DISPOSABLE_TEST_DB_DROP: '1',
    };
    const handleDrop = await prepareDisposableTestDatabase({
      env: preEnvDrop,
      createClient: createMockSqlClientFactory(preState),
    });
    const resDrop = await teardownDisposableTestDatabase(handleDrop, {
      env: preEnvDrop,
      closeAppPool: async () => undefined,
      createClient: createMockSqlClientFactory(preState),
    });
    assert.deepEqual(resDrop, { dropped: true, residualDatabaseCount: 0 });
    assert.equal(preState.databases.has('nkawari_test_pg18_run1'), false);
  });

  it('4 & 5. Détecte tout résidu post-DROP DATABASE dans pg_database', async () => {
    const state = createHealthyMockCluster({ simulateResidueAfterDrop: true });
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_PASSWORD: 'app-test-password',
      SQL_ADMIN_USER: 'ai_studio_admin',
      SQL_ADMIN_PASSWORD: 'admin-test-password',
      SQL_DB_NAME: 'nkawari_test_pg18_run1',
      NKAWARI_DISPOSABLE_TEST_DB_DROP: '1',
    };

    const handle = await prepareDisposableTestDatabase({
      env,
      createClient: createMockSqlClientFactory(state),
    });

    await assert.rejects(
      () =>
        teardownDisposableTestDatabase(handle, {
          env,
          closeAppPool: async () => undefined,
          createClient: createMockSqlClientFactory(state),
        }),
      (err: unknown) =>
        err instanceof UnsafeTestDatabaseError &&
        /Résidu détecté/i.test(err.message)
    );
  });

  it('2 & 3. Vérifie que ledger.security.test.ts utilise Option A, charge db/index.ts dynamiquement après guard et ne contient aucune suppression directe interdite', () => {
    const secTestPath = path.join(__dirname, 'ledger.security.test.ts');
    const helperPath = path.join(__dirname, 'disposable-test-db.ts');
    const secSource = fs.readFileSync(secTestPath, 'utf8');
    const helperSource = fs.readFileSync(helperPath, 'utf8');

    // Aucune importation statique de db/index.ts ou ledger.router.ts avant prepareDisposableTestDatabase()
    assert.equal(
      /^import\s+\{[^}]*\bdb\b[^}]*\}\s+from\s+['"]\.\.\/\.\.\/\.\.\/\.\.\/db\/index\.ts['"]/m.test(
        secSource
      ),
      false
    );
    assert.equal(
      /^import\s+\{[^}]*ledgerRouter[^}]*\}\s+from\s+['"]\.\.\/ledger\.router\.ts['"]/m.test(
        secSource
      ),
      false
    );

    // Utilisation explicite du cycle de vie jetable dans before() / after()
    assert.match(secSource, /prepareDisposableTestDatabase\s*\(/);
    assert.match(secSource, /teardownDisposableTestDatabase\s*\(/);

    // Toutes les suites de sécurité 0..7 restent présentes
    for (const suiteTitle of [
      '0. Contrôle d’accès HTTP',
      '1. Tests Ownership & Cohérence des espaces',
      '2. Précision décimale exacte et bornes NUMERIC(18,2)',
      '3. Tests Transferts, Atomicité SQL et Concurrence',
      '4. Tests Compensations unitaires & Règles métier',
      '5. Concurrence croisée sur PostgreSQL réel',
      '6. Vérification de l’index unique partiel',
      '7. Idempotence réelle des transferts sur PostgreSQL 18.7',
    ]) {
      assert.ok(
        secSource.includes(suiteTitle),
        `Suite manquante dans ledger.security.test.ts : ${suiteTitle}`
      );
    }

    // Interdiction absolue de suppressions directes ou affaiblissement de protections
    const combined = `${secSource}\n${helperSource}`;
    for (const forbidden of [
      /db\.delete\(\s*transactions\s*\)/,
      /db\.delete\(\s*transfers\s*\)/,
      /db\.delete\(\s*documentCounters\s*\)/,
      /db\.delete\(\s*financialAccounts\s*\)/,
      /db\.delete\(\s*users\s*\)/,
      /TRUNCATE\s+/i,
      /DISABLE\s+TRIGGER/i,
      /DROP\s+TRIGGER/i,
      /DROP\s+POLICY/i,
      /ALTER\s+TABLE[^;]*DROP\s+CONSTRAINT/i,
      /DELETE\s+FROM\s+public\.(transactions|transfers|document_counters|users)/i,
    ]) {
      assert.equal(
        forbidden.test(combined),
        false,
        `Motif interdit détecté : ${forbidden}`
      );
    }
  });

  it('6. Refuse catégoriquement toute base non autorisée, staging, production, Cloud SQL ou partagée (à la préparation et au nettoyage)', async () => {
    const validBaseEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_PASSWORD: 'pw',
      SQL_ADMIN_USER: 'ai_studio_admin',
      SQL_ADMIN_PASSWORD: 'pw',
      SQL_DB_NAME: 'nkawari_test_pg18_run1',
    };

    // Environnements interdits
    for (const badEnv of ['production', 'prod', 'staging', 'stage', 'preprod', 'live']) {
      assert.throws(
        () => assertSafeTestEnvironment({ ...validBaseEnv, NODE_ENV: badEnv }),
        UnsafeTestDatabaseError
      );
    }

    // Hôtes et URLs Cloud SQL / production / staging interdits
    for (const badHost of [
      '/cloudsql/proj:eu:prod',
      'nkawari-prod-db.internal',
      'staging-postgres.internal',
      'shared-db.local',
    ]) {
      assert.throws(
        () => assertSafeTestEnvironment({ ...validBaseEnv, SQL_HOST: badHost }),
        UnsafeTestDatabaseError
      );
    }

    assert.throws(
      () =>
        assertSafeTestEnvironment({
          ...validBaseEnv,
          CLOUD_SQL_CONNECTION_NAME: 'proj:europe-west3:nkawari-prod',
        }),
      UnsafeTestDatabaseError
    );

    for (const badUrl of [
      'postgres://user:pass@prod.db.local:5432/nkawari',
      'postgres://user:pass@localhost:5432/nkawari_staging',
      'postgres://user:pass@my-instance.rds.amazonaws.com:5432/test_db',
      'postgres://user:pass@localhost/test_db?host=/cloudsql/proj:reg:inst',
    ]) {
      assert.throws(
        () => assertSafeTestEnvironment({ ...validBaseEnv, DATABASE_URL: badUrl }),
        UnsafeTestDatabaseError
      );
    }

    assert.throws(
      () =>
        assertSafeTestEnvironment({
          ...validBaseEnv,
          APP_URL: 'https://ais-pre-example.run.app',
        }),
      UnsafeTestDatabaseError
    );

    // Noms de bases système / production / staging / partagées / modèles interdits
    for (const badDb of [
      undefined,
      '',
      'postgres',
      'template0',
      'template1',
      'nkawari',
      'nka_wari',
      'nkawari_prod',
      'nkawari_staging',
      'nkawari_shared',
      'nkawari_test_template',
      'main',
      'dev',
      'app_database',
      'test_prod_like',
      'nkawari_test_staging',
    ]) {
      assert.throws(
        () => assertSafeDisposableTestDatabaseName(badDb),
        UnsafeTestDatabaseError
      );
    }

    // Refus même en appel direct à teardownDisposableTestDatabase sur base non autorisée
    await assert.rejects(
      () =>
        teardownDisposableTestDatabase(
          {
            mode: 'PRE_PROVISIONED_DISPOSABLE',
            databaseName: 'nkawari_prod',
            createdByHarness: false,
            shouldDropOnTeardown: true,
            host: '127.0.0.1',
            maintenanceDatabase: 'postgres',
            serverVersionNum: 180007,
          },
          {
            env: validBaseEnv,
            closeAppPool: async () => undefined,
            createClient: createMockSqlClientFactory(createHealthyMockCluster()),
          }
        ),
      UnsafeTestDatabaseError
    );

    // Refus si d'autres sessions actives existent (base partagée)
    const sharedState = createHealthyMockCluster({
      activeSessionsByDb: new Map([['nkawari_test_pg18_run1', 2]]),
    });
    await assert.rejects(
      () =>
        teardownDisposableTestDatabase(
          {
            mode: 'PRE_PROVISIONED_DISPOSABLE',
            databaseName: 'nkawari_test_pg18_run1',
            createdByHarness: false,
            shouldDropOnTeardown: true,
            host: '127.0.0.1',
            maintenanceDatabase: 'postgres',
            serverVersionNum: 180007,
          },
          {
            env: { ...validBaseEnv, NKAWARI_DISPOSABLE_TEST_DB_DROP: '1' },
            closeAppPool: async () => undefined,
            createClient: createMockSqlClientFactory(sharedState),
          }
        ),
      (err: unknown) =>
        err instanceof UnsafeTestDatabaseError &&
        /partagée/i.test(err.message)
    );
    assert.equal(sharedState.databases.has('nkawari_test_pg18_run1'), true);

    // Refus si commentaire DO_NOT_DROP présent sur pg_database
    const protectedCommentState = createHealthyMockCluster();
    protectedCommentState.databases.set('nkawari_test_pg18_run1', {
      comment: 'DO_NOT_DROP manual staging snapshot',
    });
    await assert.rejects(
      () =>
        assertLivePostgreSqlTestDatabaseIdentity(
          {
            query: async (sqlText, params) =>
              (await createMockSqlClientFactory(protectedCommentState)({
                host: '127.0.0.1',
                user: 'ai_studio_app_user',
                password: 'pw',
                database: 'nkawari_test_pg18_run1',
              })).query(sqlText, params),
          },
          'nkawari_test_pg18_run1'
        ),
      UnsafeTestDatabaseError
    );

    // Refus si current_database() diverge
    const mismatchState = createHealthyMockCluster({
      reportedCurrentDbOverride: 'nkawari_prod',
    });
    await assert.rejects(
      () =>
        prepareDisposableTestDatabase({
          env: validBaseEnv,
          createClient: createMockSqlClientFactory(mismatchState),
        }),
      UnsafeTestDatabaseError
    );
  });

  it('7. Vérifie l’intégrité intacte des triggers Phase 2, des FK ON DELETE RESTRICT et des migrations SQL 001/002/004', async () => {
    // Trigger désactivé -> refus immédiat
    const disabledTrigState = createHealthyMockCluster();
    disabledTrigState.triggers[0] = {
      ...disabledTrigState.triggers[0],
      tgenabled: 'D',
    };
    await assert.rejects(
      () =>
        prepareDisposableTestDatabase({
          env: {
            NODE_ENV: 'test',
            SQL_HOST: '127.0.0.1',
            SQL_USER: 'ai_studio_app_user',
            SQL_PASSWORD: 'pw',
            SQL_DB_NAME: 'nkawari_test_pg18_run1',
          },
          createClient: createMockSqlClientFactory(disabledTrigState),
        }),
      (err: unknown) =>
        err instanceof UnsafeTestDatabaseError &&
        /trg_transfers_block_direct_mutation/.test(err.message)
    );

    // FK passée en CASCADE ('c') -> refus immédiat
    const cascadeFkState = createHealthyMockCluster();
    cascadeFkState.foreignKeys[0] = {
      ...cascadeFkState.foreignKeys[0],
      confdeltype: 'c',
    };
    await assert.rejects(
      () =>
        prepareDisposableTestDatabase({
          env: {
            NODE_ENV: 'test',
            SQL_HOST: '127.0.0.1',
            SQL_USER: 'ai_studio_app_user',
            SQL_PASSWORD: 'pw',
            SQL_DB_NAME: 'nkawari_test_pg18_run1',
          },
          createClient: createMockSqlClientFactory(cascadeFkState),
        }),
      (err: unknown) =>
        err instanceof UnsafeTestDatabaseError &&
        /ON DELETE RESTRICT/.test(err.message)
    );

    // Vérification statique que les scripts SQL 001, 002, 004 n'ont pas été affaiblis
    const sql001 = fs.readFileSync(
      path.join(REPO_ROOT, 'src/db/sql/a2_2b_1/001_phase1_foundation.sql'),
      'utf8'
    );
    const sql002 = fs.readFileSync(
      path.join(
        REPO_ROOT,
        'src/db/sql/a2_2b_1/002_phase2_backfill_and_constraints.sql'
      ),
      'utf8'
    );
    const sql004 = fs.readFileSync(
      path.join(REPO_ROOT, 'src/db/sql/a2_2b_1/004_transfer_idempotency.sql'),
      'utf8'
    );

    assert.match(sql001, /ON DELETE RESTRICT/);
    assert.match(sql002, /CREATE TRIGGER trg_transfers_block_direct_mutation/);
    assert.match(sql002, /CREATE TRIGGER trg_transactions_block_transfer_leg_del/);
    assert.match(sql002, /CREATE OR REPLACE FUNCTION public\.fn_verify_transfer_two_legs\(\)/);
    assert.match(sql004, /CREATE OR REPLACE FUNCTION public\.fn_create_transfer_atomic\(/);
  });

  it('8. Vérifie la compatibilité PostgreSQL 18.7..18.x (accepte 180007, rejette 180006 et 190000)', async () => {
    const baseEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'ai_studio_app_user',
      SQL_PASSWORD: 'pw',
      SQL_DB_NAME: 'nkawari_test_pg18_run1',
    };

    const ok187 = await prepareDisposableTestDatabase({
      env: { ...baseEnv },
      createClient: createMockSqlClientFactory(
        createHealthyMockCluster({ serverVersionNum: 180007 })
      ),
    });
    assert.equal(ok187.serverVersionNum, 180007);

    await assert.rejects(
      () =>
        prepareDisposableTestDatabase({
          env: { ...baseEnv },
          createClient: createMockSqlClientFactory(
            createHealthyMockCluster({ serverVersionNum: 180006 })
          ),
        }),
      UnsafeTestDatabaseError
    );

    await assert.rejects(
      () =>
        prepareDisposableTestDatabase({
          env: { ...baseEnv },
          createClient: createMockSqlClientFactory(
            createHealthyMockCluster({ serverVersionNum: 190000 })
          ),
        }),
      UnsafeTestDatabaseError
    );

    const generated = generateDisposableTestDatabaseName(
      () => 1765800000000,
      () => 'deadbeef'
    );
    assert.equal(generated, 'nkawari_test_ledger_1765800000000_deadbeef');
  });
});

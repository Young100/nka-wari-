import crypto from 'node:crypto';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';

export const MIN_PG_VERSION_NUM = 180007; // PostgreSQL 18.7
export const MAX_PG_VERSION_EXCLUSIVE = 190000; // Branche 18.x uniquement

const FORBIDDEN_ENV_VALUES = new Set([
  'production',
  'prod',
  'staging',
  'stage',
  'preprod',
  'uat',
  'live',
]);

const FORBIDDEN_EXACT_DB_NAMES = new Set([
  'postgres',
  'template0',
  'template1',
  'nkawari',
  'nka_wari',
  'nkawari_dev',
  'nkawari_prod',
  'nkawari_production',
  'nkawari_staging',
  'nkawari_stage',
  'nkawari_main',
  'nkawari_shared',
  'defaultdb',
  'main',
  'app',
  'production',
  'prod',
  'staging',
  'stage',
  'development',
  'dev',
  'shared',
]);

const FORBIDDEN_SUBSTRINGS = [
  'prod',
  'prd',
  'staging',
  'stg',
  'preprod',
  'live',
  'shared',
  'commun',
  'template',
];

const DISPOSABLE_TEST_DB_PATTERN =
  /^(?:(?:nkawari|nka_wari)(?:_pg[0-9]+)?_test_[a-z0-9_]+|test_[a-z0-9_]+|[a-z0-9_]+_disposable_test_[a-z0-9_]+)$/;

const SAFE_TEMPLATE_DB_PATTERN =
  /^(?:(?:nkawari|nka_wari)(?:_pg[0-9]+)?_test_template(?:_[a-z0-9_]+)?|test_template(?:_[a-z0-9_]+)?)$/;

export const REQUIRED_FINANCIAL_TRIGGERS = [
  { table: 'transfers', name: 'trg_transfers_block_direct_mutation' },
  { table: 'transfers', name: 'trg_transfers_verify_two_legs' },
  { table: 'transactions', name: 'trg_transactions_block_transfer_leg_upd' },
  { table: 'transactions', name: 'trg_transactions_block_transfer_leg_del' },
  { table: 'transactions', name: 'trg_transactions_verify_transfer_legs_ins' },
  { table: 'transactions', name: 'trg_transactions_verify_transfer_legs_upd' },
  { table: 'transactions', name: 'trg_transactions_verify_transfer_legs_del' },
] as const;

export const REQUIRED_RESTRICT_FOREIGN_KEYS = [
  { child: 'personal_spaces', parent: 'users' },
  { child: 'business_spaces', parent: 'users' },
  { child: 'financial_accounts', parent: 'users' },
  { child: 'transactions', parent: 'users' },
  { child: 'transactions', parent: 'financial_accounts' },
  { child: 'transactions', parent: 'transfers' },
] as const;

export class UnsafeTestDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeTestDatabaseError';
  }
}

export interface SqlQueryable {
  query<R extends QueryResultRow = Record<string, unknown>>(
    sqlText: string,
    params?: unknown[]
  ): Promise<{ rows: R[] }>;
}

export interface ManagedSqlClient extends SqlQueryable {
  end(): Promise<void>;
}

export interface DisposableTestDbClientConfig {
  host: string | undefined;
  user: string | undefined;
  password: string | undefined;
  database: string;
}

export type SqlClientFactory = (
  config: DisposableTestDbClientConfig
) => Promise<ManagedSqlClient>;

export interface DisposableTestDatabaseHandle {
  mode: 'TEMPLATE_CLONE' | 'PRE_PROVISIONED_DISPOSABLE';
  databaseName: string;
  createdByHarness: boolean;
  shouldDropOnTeardown: boolean;
  host: string;
  maintenanceDatabase: string;
  serverVersionNum: number;
}

export interface PrepareDisposableTestDatabaseOptions {
  env?: NodeJS.ProcessEnv;
  createClient?: SqlClientFactory;
  nowMs?: () => number;
  randomHex?: () => string;
}

export interface TeardownDisposableTestDatabaseOptions {
  env?: NodeJS.ProcessEnv;
  closeAppPool: () => Promise<void>;
  createClient?: SqlClientFactory;
}

function defaultSqlClientFactory(): SqlClientFactory {
  return async (config) => {
    const pool = new Pool({
      host: config.host,
      port: 5432,
      user: config.user,
      password: config.password,
      database: config.database,
      max: 1,
      connectionTimeoutMillis: 15000,
    });
    const client: PoolClient = await pool.connect();
    return {
      query: async <R extends QueryResultRow = Record<string, unknown>>(
        sqlText: string,
        params?: unknown[]
      ) => {
        const result = await client.query<R>(sqlText, params);
        return { rows: result.rows };
      },
      end: async () => {
        try {
          client.release();
        } finally {
          await pool.end();
        }
      },
    };
  };
}

export function quotePostgresIdentifier(identifier: string): string {
  if (!/^[a-z0-9_]{1,63}$/.test(identifier)) {
    throw new UnsafeTestDatabaseError(
      `Identifiant PostgreSQL invalide : "${identifier}".`
    );
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

function containsForbiddenEnvironmentKeyword(value: string): string | null {
  const lower = value.toLowerCase();
  for (const token of FORBIDDEN_SUBSTRINGS) {
    if (lower.includes(token)) {
      return token;
    }
  }
  return null;
}

export function assertSafeTestEnvironment(
  env: NodeJS.ProcessEnv = process.env
): void {
  const envFlags = [
    ['NODE_ENV', env.NODE_ENV],
    ['APP_ENV', env.APP_ENV],
    ['ENVIRONMENT', env.ENVIRONMENT],
    ['VERCEL_ENV', env.VERCEL_ENV],
    ['RAILWAY_ENVIRONMENT', env.RAILWAY_ENVIRONMENT],
  ] as const;

  for (const [key, rawVal] of envFlags) {
    if (typeof rawVal === 'string' && rawVal.trim() !== '') {
      const normalized = rawVal.trim().toLowerCase();
      if (FORBIDDEN_ENV_VALUES.has(normalized)) {
        throw new UnsafeTestDatabaseError(
          `Exécution refusée : ${key}="${rawVal}" correspond à un environnement protégé non-test.`
        );
      }
    }
  }

  const host = env.SQL_HOST?.trim() ?? '';
  if (!host) {
    throw new UnsafeTestDatabaseError(
      'SQL_HOST est obligatoire pour exécuter les tests d’intégration PostgreSQL.'
    );
  }
  const lowerHost = host.toLowerCase();
  if (lowerHost.startsWith('/cloudsql/') || lowerHost.includes('cloudsql')) {
    throw new UnsafeTestDatabaseError(
      `Exécution refusée : SQL_HOST ("${host}") pointe vers un socket/hôte Cloud SQL interdit en test.`
    );
  }
  for (const forbidden of ['prod', 'prd', 'staging', 'stg', 'preprod', 'live', 'shared']) {
    if (lowerHost.includes(forbidden)) {
      throw new UnsafeTestDatabaseError(
        `Exécution refusée : SQL_HOST ("${host}") contient le marqueur interdit "${forbidden}".`
      );
    }
  }
  if (!new Set(['127.0.0.1', 'localhost', '::1']).has(lowerHost)) {
    throw new UnsafeTestDatabaseError(
      `Exécution refusée : SQL_HOST ("${host}") doit être strictement local (127.0.0.1, localhost ou ::1).`
    );
  }

  const sqlPort = env.SQL_PORT?.trim();
  if (sqlPort && sqlPort !== '5432') {
    throw new UnsafeTestDatabaseError(
      `Exécution refusée : SQL_PORT ("${sqlPort}") doit être 5432 pour la campagne PostgreSQL 18.7 isolée.`
    );
  }

  for (const pgVar of [
    'PGHOST',
    'PGHOSTADDR',
    'PGPORT',
    'PGDATABASE',
    'PGUSER',
    'PGPASSWORD',
    'PGPASSFILE',
    'PGSERVICE',
    'PGSERVICEFILE',
    'PGSYSCONFDIR',
    'PGOPTIONS',
    'PGSSLMODE',
  ] as const) {
    const rawPgVal = env[pgVar];
    if (typeof rawPgVal === 'string' && rawPgVal.trim() !== '') {
      throw new UnsafeTestDatabaseError(
        `Exécution refusée : la variable ambiante ${pgVar} est définie et risque de détourner la connexion libpq/pg.`
      );
    }
  }

  for (const urlVar of ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRESQL_URL'] as const) {
    const rawUrl = env[urlVar]?.trim();
    if (!rawUrl) continue;
    const lowerUrl = rawUrl.toLowerCase();
    if (
      lowerUrl.includes('/cloudsql/') ||
      lowerUrl.includes('amazonaws.com') ||
      lowerUrl.includes('neon.tech') ||
      lowerUrl.includes('supabase')
    ) {
      throw new UnsafeTestDatabaseError(
        `Exécution refusée : ${urlVar} cible un hébergement distant/Cloud SQL non autorisé pour les tests jetables.`
      );
    }
    for (const forbidden of [
      'prod',
      'prd',
      'staging',
      'stg',
      'preprod',
      'live',
      'shared',
    ]) {
      if (lowerUrl.includes(forbidden)) {
        throw new UnsafeTestDatabaseError(
          `Exécution refusée : ${urlVar} contient le marqueur interdit "${forbidden}".`
        );
      }
    }
  }

  const cloudSqlConn = env.CLOUD_SQL_CONNECTION_NAME?.trim();
  if (cloudSqlConn) {
    throw new UnsafeTestDatabaseError(
      'Exécution refusée : CLOUD_SQL_CONNECTION_NAME est défini (environnement Cloud SQL protégé).'
    );
  }

  const appUrl = env.APP_URL?.trim();
  if (appUrl) {
    const lowerAppUrl = appUrl.toLowerCase();
    for (const forbidden of ['prod', 'staging', 'preprod', 'ais-pre-']) {
      if (lowerAppUrl.includes(forbidden)) {
        throw new UnsafeTestDatabaseError(
          `Exécution refusée : APP_URL ("${appUrl}") ressemble à une URL staging/production.`
        );
      }
    }
  }
}

export function assertSafeDisposableTestDatabaseName(
  rawDbName: string | undefined
): string {
  const dbName = rawDbName?.trim() ?? '';
  if (!dbName) {
    throw new UnsafeTestDatabaseError(
      'Nom de base PostgreSQL de test absent (SQL_DB_NAME requis).'
    );
  }

  if (dbName.length > 63 || !/^[a-z0-9_]+$/.test(dbName)) {
    throw new UnsafeTestDatabaseError(
      `Nom de base non conforme pour une base de test jetable : "${dbName}".`
    );
  }

  const lower = dbName.toLowerCase();
  if (FORBIDDEN_EXACT_DB_NAMES.has(lower)) {
    throw new UnsafeTestDatabaseError(
      `Exécution refusée : "${dbName}" est une base système ou protégée interdite.`
    );
  }

  const forbiddenToken = containsForbiddenEnvironmentKeyword(lower);
  if (forbiddenToken) {
    throw new UnsafeTestDatabaseError(
      `Exécution refusée : "${dbName}" contient le mot-clé interdit "${forbiddenToken}".`
    );
  }

  if (!DISPOSABLE_TEST_DB_PATTERN.test(lower)) {
    throw new UnsafeTestDatabaseError(
      `Exécution refusée : "${dbName}" ne respecte pas le préfixe explicite de base de test jetable (ex: nkawari_test_... ou test_...).`
    );
  }

  return lower;
}

export function assertSafeTemplateDatabaseName(
  rawTemplateName: string | undefined
): string {
  const templateName = rawTemplateName?.trim().toLowerCase() ?? '';
  if (!templateName || templateName.length > 63 || !/^[a-z0-9_]+$/.test(templateName)) {
    throw new UnsafeTestDatabaseError(
      `Nom de base modèle (SQL_TEST_TEMPLATE_DB) invalide : "${rawTemplateName ?? ''}".`
    );
  }
  for (const forbidden of ['prod', 'prd', 'staging', 'stg', 'preprod', 'live', 'shared']) {
    if (templateName.includes(forbidden)) {
      throw new UnsafeTestDatabaseError(
        `SQL_TEST_TEMPLATE_DB refusé : "${templateName}" contient "${forbidden}".`
      );
    }
  }
  if (!SAFE_TEMPLATE_DB_PATTERN.test(templateName)) {
    throw new UnsafeTestDatabaseError(
      `SQL_TEST_TEMPLATE_DB doit être explicitement nommé comme modèle de test (ex: nkawari_test_template), reçu "${templateName}".`
    );
  }
  return templateName;
}

export function generateDisposableTestDatabaseName(
  nowMs: () => number = () => Date.now(),
  randomHex: () => string = () => crypto.randomBytes(4).toString('hex')
): string {
  const candidate = `nkawari_test_ledger_${nowMs()}_${randomHex()}`.toLowerCase();
  return assertSafeDisposableTestDatabaseName(candidate);
}

export async function assertLivePostgreSqlTestDatabaseIdentity(
  client: SqlQueryable,
  expectedDbName: string
): Promise<{ serverVersionNum: number; currentDatabase: string; currentUser: string }> {
  const safeExpected = assertSafeDisposableTestDatabaseName(expectedDbName);

  const identityRes = await client.query<{
    current_db: string;
    current_usr: string;
    server_version_num: number | string;
    db_comment: string | null;
  }>(
    `SELECT
       pg_catalog.current_database() AS current_db,
       CURRENT_USER AS current_usr,
       pg_catalog.current_setting('server_version_num')::INTEGER AS server_version_num,
       pg_catalog.shobj_description(d.oid, 'pg_database') AS db_comment
     FROM pg_catalog.pg_database d
     WHERE d.datname = pg_catalog.current_database()`
  );

  const identity = identityRes.rows[0];
  if (!identity) {
    throw new UnsafeTestDatabaseError(
      'Impossible de vérifier l’identité de la base PostgreSQL courante.'
    );
  }

  if (identity.current_db !== safeExpected) {
    throw new UnsafeTestDatabaseError(
      `Identité de base divergente : attendue "${safeExpected}", connectée sur "${identity.current_db}".`
    );
  }

  const versionNum = Number(identity.server_version_num);
  if (
    !Number.isInteger(versionNum) ||
    versionNum < MIN_PG_VERSION_NUM ||
    versionNum >= MAX_PG_VERSION_EXCLUSIVE
  ) {
    throw new UnsafeTestDatabaseError(
      `Version PostgreSQL non supportée (${versionNum}) : PostgreSQL 18.7..18.x (${MIN_PG_VERSION_NUM}..${MAX_PG_VERSION_EXCLUSIVE - 1}) requis.`
    );
  }

  const commentLower = (identity.db_comment ?? '').toLowerCase();
  for (const marker of ['do_not_drop', 'production', 'staging', 'shared', 'protégée']) {
    if (commentLower.includes(marker)) {
      throw new UnsafeTestDatabaseError(
        `Base marquée non jetable dans pg_database ("${identity.db_comment}") : opération refusée.`
      );
    }
  }

  // Vérifier que les triggers financiers de protection Phase 2 sont actifs et non désactivés
  const triggerRes = await client.query<{
    table_name: string;
    trigger_name: string;
    tgenabled: string;
  }>(
    `SELECT c.relname AS table_name, t.tgname AS trigger_name, t.tgenabled::TEXT AS tgenabled
     FROM pg_catalog.pg_trigger t
     JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND NOT t.tgisinternal
       AND c.relname IN ('transfers', 'transactions')`
  );

  const enabledTriggers = new Map<string, string>();
  for (const row of triggerRes.rows) {
    enabledTriggers.set(`${row.table_name}.${row.trigger_name}`, row.tgenabled);
  }

  for (const req of REQUIRED_FINANCIAL_TRIGGERS) {
    const key = `${req.table}.${req.name}`;
    const state = enabledTriggers.get(key);
    if (!state || state === 'D') {
      throw new UnsafeTestDatabaseError(
        `Protection financière manquante ou désactivée sur la base de test : trigger ${key} (état=${state ?? 'ABSENT'}).`
      );
    }
  }

  // Vérifier que toutes les clés étrangères critiques conservent ON DELETE RESTRICT ('r')
  const fkRes = await client.query<{
    child_table: string;
    parent_table: string;
    confdeltype: string;
    convalidated: boolean;
  }>(
    `SELECT
       c.relname AS child_table,
       cp.relname AS parent_table,
       con.confdeltype::TEXT AS confdeltype,
       con.convalidated AS convalidated
     FROM pg_catalog.pg_constraint con
     JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
     JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
     WHERE n.nspname = 'public'
       AND np.nspname = 'public'
       AND con.contype = 'f'`
  );

  for (const reqFk of REQUIRED_RESTRICT_FOREIGN_KEYS) {
    const matches = fkRes.rows.filter(
      (r) => r.child_table === reqFk.child && r.parent_table === reqFk.parent
    );
    if (
      matches.length === 0 ||
      matches.some((m) => m.confdeltype !== 'r' || m.convalidated !== true)
    ) {
      throw new UnsafeTestDatabaseError(
        `Protection ON DELETE RESTRICT absente ou affaiblie sur ${reqFk.child} -> ${reqFk.parent}.`
      );
    }
  }

  // Vérifier les fonctions SECURITY DEFINER critiques (owner ai_studio_admin)
  const procRes = await client.query<{
    proname: string;
    prosecdef: boolean;
    owner_name: string;
  }>(
    `SELECT
       p.proname AS proname,
       p.prosecdef AS prosecdef,
       pg_catalog.pg_get_userbyid(p.proowner)::TEXT AS owner_name
     FROM pg_catalog.pg_proc p
     JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('fn_create_transfer_atomic', 'fn_allocate_document_reference')`
  );

  for (const fnName of ['fn_create_transfer_atomic', 'fn_allocate_document_reference']) {
    const fnRow = procRes.rows.find((r) => r.proname === fnName);
    if (!fnRow || !fnRow.prosecdef || fnRow.owner_name !== 'ai_studio_admin') {
      throw new UnsafeTestDatabaseError(
        `Fonction protégée ${fnName} absente ou non conforme (prosecdef/owner ai_studio_admin).`
      );
    }
  }

  return {
    serverVersionNum: versionNum,
    currentDatabase: identity.current_db,
    currentUser: identity.current_usr,
  };
}

export async function prepareDisposableTestDatabase(
  options: PrepareDisposableTestDatabaseOptions = {}
): Promise<DisposableTestDatabaseHandle> {
  const env = options.env ?? process.env;
  assertSafeTestEnvironment(env);

  const createClient = options.createClient ?? defaultSqlClientFactory();
  const host = env.SQL_HOST!.trim();
  const maintenanceDatabase = env.SQL_MAINTENANCE_DB?.trim() || 'postgres';
  const rawTemplateDb = env.SQL_TEST_TEMPLATE_DB?.trim();

  if (rawTemplateDb) {
    const templateDb = assertSafeTemplateDatabaseName(rawTemplateDb);
    const adminUser = env.SQL_ADMIN_USER?.trim();
    const adminPassword = env.SQL_ADMIN_PASSWORD;
    if (!adminUser || !adminPassword) {
      throw new UnsafeTestDatabaseError(
        'SQL_ADMIN_USER et SQL_ADMIN_PASSWORD sont requis pour cloner SQL_TEST_TEMPLATE_DB vers une base de test jetable.'
      );
    }

    const disposableDbName = generateDisposableTestDatabaseName(
      options.nowMs,
      options.randomHex
    );
    const adminClient = await createClient({
      host,
      user: adminUser,
      password: adminPassword,
      database: maintenanceDatabase,
    });

    try {
      const tplRes = await adminClient.query<{ datname: string }>(
        `SELECT datname FROM pg_catalog.pg_database WHERE datname = $1`,
        [templateDb]
      );
      if (tplRes.rows.length !== 1) {
        throw new UnsafeTestDatabaseError(
          `Base modèle SQL_TEST_TEMPLATE_DB="${templateDb}" introuvable.`
        );
      }
      await adminClient.query(
        `CREATE DATABASE ${quotePostgresIdentifier(disposableDbName)} TEMPLATE ${quotePostgresIdentifier(templateDb)}`
      );
    } finally {
      await adminClient.end();
    }

    env.SQL_DB_NAME = disposableDbName;

    const appClient = await createClient({
      host,
      user: env.SQL_USER,
      password: env.SQL_PASSWORD,
      database: disposableDbName,
    });
    try {
      const liveInfo = await assertLivePostgreSqlTestDatabaseIdentity(
        appClient,
        disposableDbName
      );
      return {
        mode: 'TEMPLATE_CLONE',
        databaseName: disposableDbName,
        createdByHarness: true,
        shouldDropOnTeardown: true,
        host,
        maintenanceDatabase,
        serverVersionNum: liveInfo.serverVersionNum,
      };
    } catch (error) {
      // Si la validation post-création échoue, tenter de détruire la base éphémère fraîchement créée
      try {
        await appClient.end();
      } catch {
        // ignore close error
      }
      const cleanupAdmin = await createClient({
        host,
        user: adminUser,
        password: adminPassword,
        database: maintenanceDatabase,
      });
      try {
        await cleanupAdmin.query(
          `DROP DATABASE IF EXISTS ${quotePostgresIdentifier(disposableDbName)}`
        );
      } finally {
        await cleanupAdmin.end();
      }
      throw error;
    } finally {
      await appClient.end().catch(() => undefined);
    }
  }

  // Mode pré-provisionné : une base jetable dédiée a déjà été créée par l'orchestrateur de campagne
  const targetDbName = assertSafeDisposableTestDatabaseName(env.SQL_DB_NAME);
  env.SQL_DB_NAME = targetDbName;

  const appClient = await createClient({
    host,
    user: env.SQL_USER,
    password: env.SQL_PASSWORD,
    database: targetDbName,
  });
  let liveInfo: { serverVersionNum: number };
  try {
    liveInfo = await assertLivePostgreSqlTestDatabaseIdentity(
      appClient,
      targetDbName
    );
  } finally {
    await appClient.end();
  }

  const dropRequested = env.NKAWARI_DISPOSABLE_TEST_DB_DROP === '1';
  if (dropRequested && (!env.SQL_ADMIN_USER?.trim() || !env.SQL_ADMIN_PASSWORD)) {
    throw new UnsafeTestDatabaseError(
      'NKAWARI_DISPOSABLE_TEST_DB_DROP=1 exige SQL_ADMIN_USER et SQL_ADMIN_PASSWORD.'
    );
  }

  return {
    mode: 'PRE_PROVISIONED_DISPOSABLE',
    databaseName: targetDbName,
    createdByHarness: false,
    shouldDropOnTeardown: dropRequested,
    host,
    maintenanceDatabase,
    serverVersionNum: liveInfo.serverVersionNum,
  };
}

export async function teardownDisposableTestDatabase(
  handle: DisposableTestDatabaseHandle | null | undefined,
  options: TeardownDisposableTestDatabaseOptions
): Promise<{ dropped: boolean; residualDatabaseCount: number | null }> {
  const env = options.env ?? process.env;
  const createClient = options.createClient ?? defaultSqlClientFactory();

  try {
    await options.closeAppPool();
  } finally {
    // Nettoyer le singleton global si présent afin d'éviter toute réutilisation d'un pool fermé
    if ('_postgresPool' in globalThis) {
      (globalThis as { _postgresPool?: unknown })._postgresPool = undefined;
    }
  }

  if (!handle) {
    return { dropped: false, residualDatabaseCount: null };
  }

  assertSafeTestEnvironment(env);
  const safeDbName = assertSafeDisposableTestDatabaseName(handle.databaseName);

  if (!handle.shouldDropOnTeardown) {
    return { dropped: false, residualDatabaseCount: null };
  }

  const adminUser = env.SQL_ADMIN_USER?.trim();
  const adminPassword = env.SQL_ADMIN_PASSWORD;
  if (!adminUser || !adminPassword) {
    throw new UnsafeTestDatabaseError(
      'Nettoyage refusé : SQL_ADMIN_USER et SQL_ADMIN_PASSWORD sont requis pour détruire la base de test jetable.'
    );
  }

  const adminClient = await createClient({
    host: handle.host,
    user: adminUser,
    password: adminPassword,
    database: handle.maintenanceDatabase,
  });

  try {
    // Vérifier une seconde fois sur le serveur cible que la base n'est pas marquée protégée
    const metaRes = await adminClient.query<{ db_comment: string | null }>(
      `SELECT pg_catalog.shobj_description(d.oid, 'pg_database') AS db_comment
       FROM pg_catalog.pg_database d
       WHERE d.datname = $1`,
      [safeDbName]
    );
    const commentLower = (metaRes.rows[0]?.db_comment ?? '').toLowerCase();
    for (const marker of ['do_not_drop', 'production', 'staging', 'shared', 'protégée']) {
      if (commentLower.includes(marker)) {
        throw new UnsafeTestDatabaseError(
          `Destruction refusée : "${safeDbName}" porte un commentaire protégé ("${metaRes.rows[0]?.db_comment}").`
        );
      }
    }

    // Ne jamais supprimer une base partagée : refuser si d'autres connexions actives sont ouvertes
    const activityRes = await adminClient.query<{ active_count: number | string }>(
      `SELECT COUNT(*)::INTEGER AS active_count
       FROM pg_catalog.pg_stat_activity
       WHERE datname = $1
         AND pid <> pg_catalog.pg_backend_pid()`,
      [safeDbName]
    );
    const activeConnections = Number(activityRes.rows[0]?.active_count ?? 0);
    if (activeConnections > 0) {
      throw new UnsafeTestDatabaseError(
        `Destruction refusée : ${activeConnections} autre(s) session(s) active(s) détectée(s) sur "${safeDbName}" (base potentiellement partagée ou connexion non fermée).`
      );
    }

    await adminClient.query(
      `DROP DATABASE IF EXISTS ${quotePostgresIdentifier(safeDbName)}`
    );

    const residueRes = await adminClient.query<{ cnt: number | string }>(
      `SELECT COUNT(*)::INTEGER AS cnt
       FROM pg_catalog.pg_database
       WHERE datname = $1`,
      [safeDbName]
    );
    const residualCount = Number(residueRes.rows[0]?.cnt ?? 0);
    if (residualCount !== 0) {
      throw new UnsafeTestDatabaseError(
        `Résidu détecté après nettoyage : la base "${safeDbName}" existe encore dans pg_database.`
      );
    }

    return { dropped: true, residualDatabaseCount: residualCount };
  } finally {
    await adminClient.end();
  }
}

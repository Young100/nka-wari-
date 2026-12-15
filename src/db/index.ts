import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { extractPostgresErrorDetails } from './pg-errors.ts';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const MAX_PG_INT32 = 2_147_483_647;

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

export type DatabaseClient = typeof db;
export type DatabaseTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

export interface TransactionCapableDatabase {
  transaction<T>(callback: (tx: DatabaseTransaction) => Promise<T>): Promise<T>;
}

export class InvalidAuthenticatedUserIdError extends Error {
  readonly statusCode = 401 as const;

  constructor(
    message = 'Contexte d’identité utilisateur interne invalide.'
  ) {
    super(message);
    this.name = 'InvalidAuthenticatedUserIdError';
  }
}

export function assertValidDbUserId(dbUserId: unknown): number {
  if (
    typeof dbUserId !== 'number' ||
    !Number.isFinite(dbUserId) ||
    !Number.isSafeInteger(dbUserId) ||
    dbUserId < 1 ||
    dbUserId > MAX_PG_INT32
  ) {
    throw new InvalidAuthenticatedUserIdError();
  }
  return dbUserId;
}

/**
 * Exécute un callback dans une transaction Drizzle après avoir positionné
 * `nkawari.auth_user_id` en portée locale (`is_local = true`).
 * Ne jamais utiliser un `SET` persistant sur une connexion du pool.
 */
export async function runAuthenticatedTransaction<T>(
  dbUserId: number,
  callback: (tx: DatabaseTransaction) => Promise<T>,
  database: TransactionCapableDatabase = db
): Promise<T> {
  const validUserId = assertValidDbUserId(dbUserId);
  if (typeof callback !== 'function') {
    throw new TypeError('Le callback transactionnel doit être une fonction.');
  }

  return database.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_catalog.set_config('nkawari.auth_user_id', ${String(validUserId)}, true)`
    );
    return callback(tx);
  });
}

export const MAX_TX_RETRY_LIMIT = 2;
export const DEFAULT_TX_BASE_DELAY_MS = 25;
export const DEFAULT_TX_MAX_DELAY_MS = 150;

const RETRYABLE_PG_SQLSTATES = new Set(['40001', '40P01']);

export interface AuthenticatedTransactionRetryOptions {
  /** Nombre maximal de nouvelles tentatives après échec (borné entre 0 et 2, soit 3 tentatives max au total). */
  maxRetries?: number;
  /** Délai initial court (ms) avant backoff exponentiel borné. Mettre à 0 pour désactiver l'attente en test. */
  baseDelayMs?: number;
  /** Plafond du délai d'attente entre deux tentatives (ms). */
  maxDelayMs?: number;
  /** Client DB injectable (utile pour les tests unitaires sans base réelle). */
  database?: TransactionCapableDatabase;
}

export function isRetryablePostgresTransactionError(error: unknown): boolean {
  const details = extractPostgresErrorDetails(error);
  return details !== null && RETRYABLE_PG_SQLSTATES.has(details.code);
}

function clampRetryCount(value: number | undefined): number {
  if (value === undefined) {
    return MAX_TX_RETRY_LIMIT;
  }
  if (!Number.isFinite(value)) {
    return MAX_TX_RETRY_LIMIT;
  }
  const normalized = Math.trunc(value);
  if (normalized < 0) return 0;
  if (normalized > MAX_TX_RETRY_LIMIT) return MAX_TX_RETRY_LIMIT;
  return normalized;
}

function computeRetryDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number
): number {
  if (baseDelayMs <= 0 || maxDelayMs <= 0) {
    return 0;
  }
  const exponential = baseDelayMs * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * Math.min(10, baseDelayMs));
  return Math.min(maxDelayMs, exponential + jitter);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Exécute une transaction complète et authentifiée avec reprise bornée
 * (au maximum 2 nouvelles tentatives, soit 3 exécutions au total) uniquement
 * sur conflits transitoires PostgreSQL `40001` (`serialization_failure`)
 * et `40P01` (`deadlock_detected`).
 *
 * Règles strictes d'utilisation :
 * - Réservé aux callbacks purement transactionnels, atomiques et rejouables (idempotents),
 *   sans aucun effet de bord externe (aucun envoi d'e-mail, webhook, notification ou appel API tiers).
 * - Chaque tentative ré-exécute l'intégralité du callback dans une nouvelle transaction
 *   (`pg_catalog.set_config('nkawari.auth_user_id', ..., true)`) après rollback complet de la précédente.
 * - Ne jamais ouvrir de transaction imbriquée sur le pool depuis un callback recevant `tx` :
 *   toutes les fonctions appelées dans la transaction doivent recevoir et propager ce paramètre `tx`.
 * - En cas d'erreur non transitoire ou d'épuisement des tentatives, l'erreur PostgreSQL
 *   d'origine (et sa chaîne `cause`) est relancée telle quelle pour mapping HTTP 409.
 */
export async function runAuthenticatedTransactionWithRetry<T>(
  dbUserId: number,
  callback: (tx: DatabaseTransaction) => Promise<T>,
  options: AuthenticatedTransactionRetryOptions = {}
): Promise<T> {
  const validUserId = assertValidDbUserId(dbUserId);
  if (typeof callback !== 'function') {
    throw new TypeError('Le callback transactionnel doit être une fonction.');
  }

  const maxRetries = clampRetryCount(options.maxRetries);
  const baseDelayMs =
    typeof options.baseDelayMs === 'number' && Number.isFinite(options.baseDelayMs)
      ? Math.max(0, options.baseDelayMs)
      : DEFAULT_TX_BASE_DELAY_MS;
  const maxDelayMs =
    typeof options.maxDelayMs === 'number' && Number.isFinite(options.maxDelayMs)
      ? Math.max(0, options.maxDelayMs)
      : DEFAULT_TX_MAX_DELAY_MS;
  const targetDatabase = options.database ?? db;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await runAuthenticatedTransaction(
        validUserId,
        callback,
        targetDatabase
      );
    } catch (error) {
      const canRetry =
        attempt < maxRetries && isRetryablePostgresTransactionError(error);
      if (!canRetry) {
        throw error;
      }
      const delayMs = computeRetryDelayMs(attempt, baseDelayMs, maxDelayMs);
      await sleep(delayMs);
    }
  }

  // Inaccessible en pratique car la boucle relance ou retourne sur attempt === maxRetries.
  throw new Error('Échec inattendu de la boucle de reprise transactionnelle.');
}

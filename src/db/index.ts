import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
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

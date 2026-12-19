import { eq, inArray } from 'drizzle-orm';
import type { AuthRequest } from '../middleware/auth.ts';
import { assertValidDbUserId, db } from './index.ts';
import { extractPostgresErrorDetails } from './pg-errors.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  users,
} from './schema.ts';

export type DbUserRecord = typeof users.$inferSelect;

export class MissingAuthenticatedRequestUserError extends Error {
  readonly statusCode = 401 as const;

  constructor(
    message = 'Authentification requise : identité utilisateur absente de la requête.'
  ) {
    super(message);
    this.name = 'MissingAuthenticatedRequestUserError';
  }
}

export class MissingAuthenticatedEmailError extends Error {
  readonly statusCode = 422 as const;

  constructor(
    message = 'Adresse e-mail vérifiée requise pour le profil du backend historique.'
  ) {
    super(message);
    this.name = 'MissingAuthenticatedEmailError';
  }
}

export interface ResolveDbUserOptions {
  syncUser?: (
    uid: string,
    email: string,
    fullName?: string
  ) => Promise<DbUserRecord | undefined>;
}

function hasHttpStatusCode(error: unknown): error is { statusCode: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number'
  );
}

function rethrowDbError(
  context: string,
  fallbackMessage: string,
  error: unknown
): never {
  console.error(`Database query failed in ${context}:`, error);

  if (hasHttpStatusCode(error) || extractPostgresErrorDetails(error) !== null) {
    throw error;
  }

  if (error instanceof Error) {
    throw new Error(fallbackMessage, { cause: error });
  }

  throw new Error(fallbackMessage, { cause: error });
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  fullName?: string
): Promise<DbUserRecord> {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        fullName: fullName ?? null,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          updatedAt: new Date(),
        },
      })
      .returning();

    const record = result[0];
    if (!record) {
      throw new Error('Synchronisation utilisateur sans enregistrement retourné.');
    }
    return record;
  } catch (error) {
    return rethrowDbError(
      'getOrCreateUser',
      'Impossible de synchroniser le profil utilisateur.',
      error
    );
  }
}

export async function getUserByUid(uid: string): Promise<DbUserRecord | null> {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    return rethrowDbError(
      'getUserByUid',
      'Impossible de récupérer le profil utilisateur.',
      error
    );
  }
}

/**
 * Résout et synchronise l'utilisateur DB interne à partir uniquement de `req.user`
 * (positionné par `requireAuth`). N'accepte jamais d'identifiant depuis `req.body`,
 * `req.params` ou `req.query`, valide l'identifiant DB numérique retourné et
 * préserve les erreurs PostgreSQL / HTTP sans les masquer.
 */
export async function resolveDbUserFromRequest(
  req: AuthRequest,
  options: ResolveDbUserOptions = {}
): Promise<DbUserRecord> {
  const tokenUser = req?.user;
  const uid = typeof tokenUser?.uid === 'string' ? tokenUser.uid.trim() : '';
  if (!uid) {
    throw new MissingAuthenticatedRequestUserError();
  }

  const email =
    typeof tokenUser?.email === 'string' && tokenUser.email.trim().length > 0
      ? tokenUser.email.trim()
      : null;
  if (!email) {
    // The legacy Drizzle users.email column is NOT NULL. Never synthesize an
    // address from an auth UID; reject clearly until the legacy schema is retired.
    throw new MissingAuthenticatedEmailError();
  }
  const fullName =
    typeof tokenUser?.name === 'string' && tokenUser.name.trim().length > 0
      ? tokenUser.name.trim()
      : undefined;

  const syncUser = options.syncUser ?? getOrCreateUser;
  const dbUser = await syncUser(uid, email, fullName);
  if (!dbUser) {
    throw new Error('Impossible de résoudre le profil utilisateur interne.');
  }

  assertValidDbUserId(dbUser.id);
  return dbUser;
}

export async function getUserWorkspaceOverview(userId: number) {
  const validUserId = assertValidDbUserId(userId);

  try {
    const [personal] = await db
      .select()
      .from(personalSpaces)
      .where(eq(personalSpaces.userId, validUserId));

    const businesses = await db
      .select()
      .from(businessSpaces)
      .where(eq(businessSpaces.userId, validUserId));

    const businessIds = businesses.map((b) => b.id);
    const filteredActivities =
      businessIds.length > 0
        ? await db
            .select()
            .from(activities)
            .where(inArray(activities.businessSpaceId, businessIds))
        : [];

    const accounts = await db
      .select({
        id: financialAccounts.id,
        userId: financialAccounts.userId,
        spaceType: financialAccounts.spaceType,
        scopeId: financialAccounts.scopeId,
        personalSpaceId: financialAccounts.personalSpaceId,
        businessSpaceId: financialAccounts.businessSpaceId,
        activityId: financialAccounts.activityId,
        name: financialAccounts.name,
        accountKind: financialAccounts.accountKind,
        providerName: financialAccounts.providerName,
        currency: financialAccounts.currency,
        isArchived: financialAccounts.isArchived,
        createdAt: financialAccounts.createdAt,
      })
      .from(financialAccounts)
      .where(eq(financialAccounts.userId, validUserId));

    return {
      personalSpace: personal ?? null,
      businessSpaces: businesses.map((b) => ({
        ...b,
        activities: filteredActivities.filter((a) => a.businessSpaceId === b.id),
      })),
      accounts,
    };
  } catch (error) {
    return rethrowDbError(
      'getUserWorkspaceOverview',
      'Impossible de charger les espaces financiers.',
      error
    );
  }
}

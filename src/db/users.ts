import { eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  PRE_PHASE1_FINANCIAL_ACCOUNT_COLUMNS,
  users,
} from './schema.ts';

export async function getOrCreateUser(uid: string, email: string, fullName?: string) {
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

    return result[0];
  } catch (error) {
    console.error('Database query failed in getOrCreateUser:', error);
    throw new Error('Impossible de synchroniser le profil utilisateur.', { cause: error });
  }
}

export async function getUserByUid(uid: string) {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database query failed in getUserByUid:', error);
    throw new Error('Impossible de récupérer le profil utilisateur.', { cause: error });
  }
}

export async function getUserWorkspaceOverview(userId: number) {
  try {
    const [personal] = await db
      .select()
      .from(personalSpaces)
      .where(eq(personalSpaces.userId, userId));

    const businesses = await db
      .select()
      .from(businessSpaces)
      .where(eq(businessSpaces.userId, userId));

    const businessIds = businesses.map((b) => b.id);
    const filteredActivities =
      businessIds.length > 0
        ? await db
            .select()
            .from(activities)
            .where(inArray(activities.businessSpaceId, businessIds))
        : [];

    const accounts = await db
      .select(PRE_PHASE1_FINANCIAL_ACCOUNT_COLUMNS)
      .from(financialAccounts)
      .where(eq(financialAccounts.userId, userId));

    return {
      personalSpace: personal ?? null,
      businessSpaces: businesses.map((b) => ({
        ...b,
        activities: filteredActivities.filter((a) => a.businessSpaceId === b.id),
      })),
      accounts,
    };
  } catch (error) {
    console.error('Database query failed in getUserWorkspaceOverview:', error);
    throw new Error('Impossible de charger les espaces financiers.', { cause: error });
  }
}

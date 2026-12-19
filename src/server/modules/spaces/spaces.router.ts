import { NextFunction, Response, Router } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import {
  type DatabaseClient,
  db,
  MAX_PG_INT32,
  runAuthenticatedTransaction,
} from '../../../db/index.ts';
import {
  logPostgresError,
  mapPostgresError,
  toClientErrorPayload,
} from '../../../db/pg-errors.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  transactions,
} from '../../../db/schema.ts';
import {
  getUserWorkspaceOverview,
  resolveDbUserFromRequest,
} from '../../../db/users.ts';
import { AuthRequest, requireAuth } from '../../../middleware/auth.ts';
import {
  ACTIVITY_CODE_VALIDATION_MESSAGE,
  createActivityRequestSchema,
  createBusinessSpaceRequestSchema,
  createPersonalSpaceSchema,
} from '../../../schemas/spaces.schema.ts';
import {
  isValidActivityCode,
  normalizeActivityCode,
} from '../../../utils/references.ts';
import {
  centsToNumber,
  decimalStringToCents,
} from '../ledger/ledger.service.ts';

type SpacesAuthMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => unknown;

export interface SpacesWorkspaceOverviewData {
  personalSpace: {
    id: number;
    label: string;
    primaryCurrency: string;
  } | null;
  businessSpaces: Array<{
    id: number;
    name: string;
    legalForm: string;
    ifuNumber: string | null;
    rccmNumber: string | null;
    primaryCurrency: string;
    countryCode: string;
    activities: Array<{
      id: number;
      businessSpaceId: number;
      code: string;
      name: string;
      sector: string;
      isActive: boolean;
    }>;
  }>;
  accounts: Array<{
    id: number;
    spaceType: string;
    businessSpaceId: number | null;
    activityId: number | null;
    name: string;
    accountKind: string;
    providerName: string | null;
    currency: string;
    isArchived: boolean;
  }>;
}

export interface SpacesRouterDependencies {
  authMiddleware?: SpacesAuthMiddleware;
  database?: DatabaseClient;
  resolveUser?: typeof resolveDbUserFromRequest;
  getWorkspaceOverview?: (userId: number) => Promise<SpacesWorkspaceOverviewData>;
  runAuthTransaction?: typeof runAuthenticatedTransaction;
}

export interface SpacesHttpErrorMetadata {
  cause?: unknown;
  sqlState?: string | null;
  constraintName?: string | null;
  tableName?: string | null;
  columnName?: string | null;
}

export class SpacesHttpError extends Error {
  readonly statusCode: 400 | 401 | 403 | 404 | 409 | 500;
  readonly sqlState: string | null;
  readonly constraintName: string | null;
  readonly tableName: string | null;
  readonly columnName: string | null;

  constructor(
    statusCode: 400 | 401 | 403 | 404 | 409 | 500,
    message: string,
    metadata?: SpacesHttpErrorMetadata
  ) {
    super(
      message,
      metadata?.cause !== undefined ? { cause: metadata.cause } : undefined
    );
    this.name = 'SpacesHttpError';
    this.statusCode = statusCode;
    this.sqlState = metadata?.sqlState ?? null;
    this.constraintName = metadata?.constraintName ?? null;
    this.tableName = metadata?.tableName ?? null;
    this.columnName = metadata?.columnName ?? null;
  }
}

function handleSpacesError(
  res: Response,
  context: string,
  fallbackMessage: string,
  error: unknown
) {
  const mapped = mapPostgresError(error, { fallbackMessage });
  logPostgresError(context, mapped, error);
  return res.status(mapped.statusCode).json(toClientErrorPayload(mapped));
}

function parsePositiveIntIdParam(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 1 || num > MAX_PG_INT32) {
    return null;
  }
  return num;
}

function extractAllocatedActivityCode(execResult: unknown): string {
  const rows =
    execResult &&
    typeof execResult === 'object' &&
    'rows' in execResult &&
    Array.isArray((execResult as { rows?: unknown[] }).rows)
      ? (execResult as { rows: unknown[] }).rows
      : Array.isArray(execResult)
        ? execResult
        : [];

  const firstRow = rows[0];
  let rawCode: unknown;

  if (firstRow && typeof firstRow === 'object') {
    const record = firstRow as Record<string, unknown>;
    rawCode =
      record.reference ??
      record.fn_allocate_document_reference ??
      Object.values(record)[0];
  } else {
    rawCode = firstRow;
  }

  if (typeof rawCode !== 'string' || rawCode.trim().length === 0) {
    throw new Error(
      'Réponse invalide de fn_allocate_document_reference pour la référence ACT.'
    );
  }

  const normalized = normalizeActivityCode(rawCode);
  if (!isValidActivityCode(normalized)) {
    throw new Error(
      'Référence ACT retournée par PostgreSQL non conforme aux règles métier.'
    );
  }
  return normalized;
}

export function createSpacesRouter(
  deps: SpacesRouterDependencies = {}
): Router {
  const router = Router();
  const authMiddleware = deps.authMiddleware ?? requireAuth;
  const database = deps.database ?? db;
  const resolveUser = deps.resolveUser ?? resolveDbUserFromRequest;
  const fetchWorkspaceOverview =
    deps.getWorkspaceOverview ?? getUserWorkspaceOverview;
  const executeAuthTx = deps.runAuthTransaction ?? runAuthenticatedTransaction;

  router.use(authMiddleware);

  router.get('/overview', async (req: AuthRequest, res) => {
    try {
      const dbUser = await resolveUser(req);
      const overview = await fetchWorkspaceOverview(dbUser.id);

      const balanceRows = await database
        .select({
          accountId: transactions.accountId,
          currency: transactions.currency,
          balance: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'CREDIT' THEN ${transactions.amount} WHEN ${transactions.direction} = 'DEBIT' THEN -${transactions.amount} ELSE 0 END), 0)::text`,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, dbUser.id),
            eq(transactions.status, 'VALIDATED')
          )
        )
        .groupBy(transactions.accountId, transactions.currency);

      const balanceCentsByAccountAndCurrency = new Map<string, bigint>();
      for (const row of balanceRows) {
        const key = `${row.accountId}:${row.currency}`;
        const prev = balanceCentsByAccountAndCurrency.get(key) ?? 0n;
        balanceCentsByAccountAndCurrency.set(
          key,
          prev + decimalStringToCents(row.balance)
        );
      }

      const enrichedAccounts = overview.accounts.map((acc) => {
        const key = `${acc.id}:${acc.currency}`;
        const balanceCents = balanceCentsByAccountAndCurrency.get(key) ?? 0n;
        return {
          id: String(acc.id),
          spaceType: acc.spaceType,
          businessSpaceId: acc.businessSpaceId
            ? String(acc.businessSpaceId)
            : null,
          activityId: acc.activityId ? String(acc.activityId) : null,
          name: acc.name,
          accountKind: acc.accountKind,
          providerName: acc.providerName,
          currency: acc.currency,
          computedBalance: centsToNumber(balanceCents),
          status: (acc.isArchived ? 'ARCHIVÉ' : 'ACTIF') as 'ACTIF' | 'ARCHIVÉ',
        };
      });

      return res.json({
        user: {
          id: String(dbUser.id),
          email: dbUser.email,
          fullName: dbUser.fullName,
          defaultCurrency: dbUser.defaultCurrency,
        },
        personalSpace: overview.personalSpace
          ? {
              id: String(overview.personalSpace.id),
              label: overview.personalSpace.label,
              primaryCurrency: overview.personalSpace.primaryCurrency,
            }
          : null,
        businessSpaces: overview.businessSpaces.map((b) => ({
          id: String(b.id),
          name: b.name,
          legalForm: b.legalForm,
          ifuNumber: b.ifuNumber,
          rccmNumber: b.rccmNumber,
          primaryCurrency: b.primaryCurrency,
          countryCode: b.countryCode,
          activities: b.activities.map((a) => ({
            id: String(a.id),
            businessSpaceId: String(a.businessSpaceId),
            code: a.code,
            name: a.name,
            sector: a.sector,
            isActive: a.isActive,
          })),
        })),
        accounts: enrichedAccounts,
      });
    } catch (error) {
      return handleSpacesError(
        res,
        'GET /api/spaces/overview',
        'Impossible de charger vos espaces financiers.',
        error
      );
    }
  });

  router.post('/personal', async (req: AuthRequest, res) => {
    try {
      const dbUser = await resolveUser(req);

      const parsed = createPersonalSpaceSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const message =
          parsed.error.issues[0]?.message ??
          'Paramètres de création de l’espace personnel invalides.';
        throw new SpacesHttpError(400, message);
      }

      const label = parsed.data.label ?? 'Mon Espace Personnel';

      const created = await executeAuthTx(
        dbUser.id,
        async (tx) => {
          const existing = await tx
            .select({ id: personalSpaces.id })
            .from(personalSpaces)
            .where(eq(personalSpaces.userId, dbUser.id))
            .limit(1);

          if (existing.length > 0) {
            throw new SpacesHttpError(
              409,
              'Un utilisateur ne peut posséder qu’un seul espace personnel.'
            );
          }

          const [createdSpace] = await tx
            .insert(personalSpaces)
            .values({
              userId: dbUser.id,
              label,
              primaryCurrency: 'XOF',
            })
            .returning();

          if (!createdSpace) {
            throw new Error(
              'Création de l’espace personnel sans enregistrement retourné.'
            );
          }

          await tx.insert(financialAccounts).values({
            userId: dbUser.id,
            spaceType: 'PERSONAL',
            scopeId: createdSpace.id,
            personalSpaceId: createdSpace.id,
            businessSpaceId: null,
            activityId: null,
            name: 'Caisse Principale XOF',
            accountKind: 'CASH',
            providerName: 'Espèces',
            currency: 'XOF',
          });

          return createdSpace;
        },
        database
      );

      return res.status(201).json({
        id: String(created.id),
        label: created.label,
        primaryCurrency: created.primaryCurrency,
      });
    } catch (error) {
      return handleSpacesError(
        res,
        'POST /api/spaces/personal',
        'Impossible de créer l’espace personnel.',
        error
      );
    }
  });

  router.post('/business', async (req: AuthRequest, res) => {
    try {
      const dbUser = await resolveUser(req);

      const parsed = createBusinessSpaceRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const message =
          parsed.error.issues[0]?.message ??
          'Paramètres de création de l’espace professionnel invalides.';
        throw new SpacesHttpError(400, message);
      }

      const payload = parsed.data;

      const { space, firstActivity } = await executeAuthTx(
        dbUser.id,
        async (tx) => {
          const [createdSpace] = await tx
            .insert(businessSpaces)
            .values({
              userId: dbUser.id,
              name: payload.name,
              legalForm: payload.legalForm,
              ifuNumber: payload.ifuNumber,
              rccmNumber: payload.rccmNumber,
              primaryCurrency: 'XOF',
              countryCode: 'BF',
            })
            .returning();

          if (!createdSpace) {
            throw new Error(
              'Création de l’espace professionnel sans enregistrement retourné.'
            );
          }

          const allocatedResult = await tx.execute(
            sql`SELECT public.fn_allocate_document_reference(${dbUser.id}, 'BUSINESS', ${createdSpace.id}, 'ACT', NULL) AS reference`
          );
          const allocatedCode = extractAllocatedActivityCode(allocatedResult);

          const [createdActivity] = await tx
            .insert(activities)
            .values({
              businessSpaceId: createdSpace.id,
              code: allocatedCode,
              name: payload.activityName,
              sector: payload.sector,
              isActive: true,
            })
            .returning();

          if (!createdActivity) {
            throw new Error(
              'Création de l’activité initiale sans enregistrement retourné.'
            );
          }

          await tx.insert(financialAccounts).values({
            userId: dbUser.id,
            spaceType: 'BUSINESS',
            scopeId: createdSpace.id,
            personalSpaceId: null,
            businessSpaceId: createdSpace.id,
            activityId: createdActivity.id,
            name: `Caisse ${createdActivity.name}`,
            accountKind: 'CASH',
            providerName: 'Caisse interne',
            currency: 'XOF',
          });

          return { space: createdSpace, firstActivity: createdActivity };
        },
        database
      );

      return res.status(201).json({
        id: String(space.id),
        name: space.name,
        legalForm: space.legalForm,
        ifuNumber: space.ifuNumber,
        rccmNumber: space.rccmNumber,
        primaryCurrency: space.primaryCurrency,
        countryCode: space.countryCode,
        activities: [
          {
            id: String(firstActivity.id),
            businessSpaceId: String(firstActivity.businessSpaceId),
            code: firstActivity.code,
            name: firstActivity.name,
            sector: firstActivity.sector,
            isActive: firstActivity.isActive,
          },
        ],
      });
    } catch (error) {
      return handleSpacesError(
        res,
        'POST /api/spaces/business',
        'Impossible de créer l’espace professionnel.',
        error
      );
    }
  });

  router.post('/business/:businessId/activities', async (req: AuthRequest, res) => {
    try {
      const dbUser = await resolveUser(req);

      const businessId = parsePositiveIntIdParam(req.params.businessId);
      if (businessId === null) {
        throw new SpacesHttpError(
          400,
          'Identifiant d’espace professionnel invalide.'
        );
      }

      const parsed = createActivityRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const message =
          parsed.error.issues[0]?.message ??
          'Paramètres de création de l’activité invalides.';
        throw new SpacesHttpError(400, message);
      }

      const payload = parsed.data;
      let providedCode: string | undefined;

      if (payload.code !== undefined) {
        providedCode = normalizeActivityCode(payload.code);
        if (!isValidActivityCode(providedCode)) {
          throw new SpacesHttpError(400, ACTIVITY_CODE_VALIDATION_MESSAGE);
        }
      }

      const created = await executeAuthTx(
        dbUser.id,
        async (tx) => {
          const [ownedSpace] = await tx
            .select({ id: businessSpaces.id })
            .from(businessSpaces)
            .where(
              and(
                eq(businessSpaces.id, businessId),
                eq(businessSpaces.userId, dbUser.id)
              )
            )
            .limit(1);

          if (!ownedSpace) {
            throw new SpacesHttpError(404, 'Espace professionnel introuvable.');
          }

          let resolvedCode = providedCode;
          if (resolvedCode === undefined) {
            const allocatedResult = await tx.execute(
              sql`SELECT public.fn_allocate_document_reference(${dbUser.id}, 'BUSINESS', ${ownedSpace.id}, 'ACT', NULL) AS reference`
            );
            resolvedCode = extractAllocatedActivityCode(allocatedResult);
          }

          const [createdActivity] = await tx
            .insert(activities)
            .values({
              businessSpaceId: ownedSpace.id,
              code: resolvedCode,
              name: payload.name,
              sector: payload.sector,
              isActive: true,
            })
            .returning();

          if (!createdActivity) {
            throw new Error(
              'Création de l’activité sans enregistrement retourné.'
            );
          }

          return createdActivity;
        },
        database
      );

      return res.status(201).json({
        id: String(created.id),
        businessSpaceId: String(created.businessSpaceId),
        code: created.code,
        name: created.name,
        sector: created.sector,
        isActive: created.isActive,
      });
    } catch (error) {
      return handleSpacesError(
        res,
        'POST /api/spaces/business/:id/activities',
        'Impossible de créer l’activité.',
        error
      );
    }
  });

  return router;
}

export const spacesRouter = createSpacesRouter();

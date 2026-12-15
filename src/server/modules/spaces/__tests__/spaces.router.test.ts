/// <reference types="node" />
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type {
  DatabaseClient,
  DatabaseTransaction,
} from '../../../../db/index.ts';
import { runAuthenticatedTransaction } from '../../../../db/index.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
} from '../../../../db/schema.ts';
import { resolveDbUserFromRequest } from '../../../../db/users.ts';
import type { AuthRequest } from '../../../../middleware/auth.ts';
import { createActivityRequestSchema } from '../../../../schemas/spaces.schema.ts';
import { isValidActivityCode } from '../../../../utils/references.ts';
import { createSpacesRouter } from '../spaces.router.ts';

const pgDialect = new PgDialect();

interface SimPersonalSpace {
  id: number;
  userId: number;
  label: string;
  primaryCurrency: string;
  createdAt: Date;
}

interface SimBusinessSpace {
  id: number;
  userId: number;
  name: string;
  legalForm: string;
  ifuNumber: string | null;
  rccmNumber: string | null;
  primaryCurrency: string;
  countryCode: string;
  createdAt: Date;
}

interface SimActivity {
  id: number;
  businessSpaceId: number;
  code: string;
  name: string;
  sector: string;
  isActive: boolean;
  createdAt: Date;
}

interface SimFinancialAccount {
  id: number;
  userId: number;
  spaceType: string;
  scopeId: number | null;
  personalSpaceId: number | null;
  businessSpaceId: number | null;
  activityId: number | null;
  name: string;
  accountKind: string;
  providerName: string | null;
  currency: string;
  isArchived: boolean;
  createdAt: Date;
}

interface SimDocumentCounter {
  userId: number;
  spaceType: 'PERSONAL' | 'BUSINESS';
  scopeId: number;
  docType: string;
  year: number;
  lastValue: number;
}

interface SimTransactionRow {
  accountId: number;
  userId: number;
  currency: string;
  amount: string;
  direction: 'CREDIT' | 'DEBIT';
  status: 'VALIDATED' | 'DRAFT' | 'CANCELLED';
}

interface SimHooks {
  onBeforePersonalAccountInsert?: () => void;
  onBeforePersonalSpaceInsert?: () => void;
  onBeforeAllocateAct?: () => void;
  onBeforeActivityInsert?: (code: string) => void;
  onBeforeBusinessAccountInsert?: () => void;
}

function createSimulatedSpacesDatabase(hooks: SimHooks = {}) {
  let state = {
    nextPersonalId: 1,
    nextBusinessId: 10,
    nextActivityId: 100,
    nextAccountId: 1000,
    personalSpaces: [] as SimPersonalSpace[],
    businessSpaces: [] as SimBusinessSpace[],
    activities: [] as SimActivity[],
    financialAccounts: [] as SimFinancialAccount[],
    documentCounters: [] as SimDocumentCounter[],
    transactions: [] as SimTransactionRow[],
  };

  let inTransaction = false;
  let activeAuthUserId: string | null = null;
  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];
  const fnAllocateCalls: Array<{
    userId: number;
    spaceType: string;
    scopeId: number;
    docType: string;
    authGuc: string | null;
  }> = [];
  let transactionCount = 0;
  let commitCount = 0;
  let rollbackCount = 0;

  function cloneState() {
    return {
      nextPersonalId: state.nextPersonalId,
      nextBusinessId: state.nextBusinessId,
      nextActivityId: state.nextActivityId,
      nextAccountId: state.nextAccountId,
      personalSpaces: state.personalSpaces.map((r) => ({ ...r })),
      businessSpaces: state.businessSpaces.map((r) => ({ ...r })),
      activities: state.activities.map((r) => ({ ...r })),
      financialAccounts: state.financialAccounts.map((r) => ({ ...r })),
      documentCounters: state.documentCounters.map((r) => ({ ...r })),
      transactions: state.transactions.map((r) => ({ ...r })),
    };
  }

  function allocateActCodeSimulated(
    pUserId: number,
    pSpaceType: string,
    pScopeId: number,
    pDocType: string
  ): string {
    if (hooks.onBeforeAllocateAct) {
      hooks.onBeforeAllocateAct();
    }

    if (!activeAuthUserId || Number(activeAuthUserId) !== pUserId) {
      throw Object.assign(new Error('permission denied'), {
        code: '42501',
        message: 'Contexte applicatif nkawari.auth_user_id manquant ou invalide',
      });
    }

    if (pSpaceType !== 'BUSINESS' || pDocType !== 'ACT') {
      throw new Error(`Appel inattendu à fn_allocate_document_reference: ${pSpaceType}/${pDocType}`);
    }

    const ownedBusiness = state.businessSpaces.find(
      (b) => b.id === pScopeId && b.userId === pUserId
    );
    if (!ownedBusiness) {
      throw Object.assign(new Error('Espace professionnel introuvable'), {
        code: 'P0001',
        message: 'Espace professionnel introuvable pour allocation ACT',
      });
    }

    let counter = state.documentCounters.find(
      (c) =>
        c.userId === pUserId &&
        c.spaceType === 'BUSINESS' &&
        c.scopeId === pScopeId &&
        c.docType === 'ACT' &&
        c.year === 0
    );
    if (!counter) {
      counter = {
        userId: pUserId,
        spaceType: 'BUSINESS',
        scopeId: pScopeId,
        docType: 'ACT',
        year: 0,
        lastValue: 0,
      };
      state.documentCounters.push(counter);
    }

    const existingNormCodes = new Set(
      state.activities
        .filter((a) => a.businessSpaceId === pScopeId)
        .map((a) => a.code.trim().toUpperCase())
    );

    let seq = counter.lastValue;
    let candidate = '';
    do {
      seq += 1;
      candidate = `ACT-${String(seq).padStart(2, '0')}`;
    } while (existingNormCodes.has(candidate));

    counter.lastValue = seq;
    fnAllocateCalls.push({
      userId: pUserId,
      spaceType: pSpaceType,
      scopeId: pScopeId,
      docType: pDocType,
      authGuc: activeAuthUserId,
    });
    return candidate;
  }

  function makeSelectChain(isTx: boolean, fields?: Record<string, unknown>) {
    let targetTable: unknown = null;
    let compiledWhere: { sql: string; params: unknown[] } | null = null;
    let hasGroupBy = false;

    const chain = {
      from(table: unknown) {
        targetTable = table;
        return chain;
      },
      where(condition: SQL | undefined) {
        if (condition) {
          compiledWhere = pgDialect.sqlToQuery(condition);
        }
        return chain;
      },
      groupBy(...cols: unknown[]) {
        hasGroupBy = cols.length > 0;
        return executeQuery();
      },
      limit(n: number) {
        return executeQuery(n);
      },
      then<TResult1 = unknown[], TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ) {
        return executeQuery().then(onfulfilled, onrejected);
      },
    };

    async function executeQuery(limitCount?: number): Promise<unknown[]> {
      if (!isTx && hasGroupBy && fields && 'balance' in fields && 'accountId' in fields) {
        const balanceField = fields.balance as SQL;
        const compiledBalance = pgDialect.sqlToQuery(balanceField);
        executedQueries.push({
          sql: `SELECT account_id, currency, ${compiledBalance.sql} FROM transactions WHERE ${compiledWhere?.sql ?? ''} GROUP BY account_id, currency`,
          params: [...(compiledWhere?.params ?? [])],
        });

        const userIdParam = compiledWhere?.params[0];
        const statusParam = compiledWhere?.params[1] ?? 'VALIDATED';
        const filtered = state.transactions.filter(
          (t) => t.userId === Number(userIdParam) && t.status === statusParam
        );

        const grouped = new Map<string, { accountId: number; currency: string; cents: bigint }>();
        for (const row of filtered) {
          const key = `${row.accountId}:${row.currency}`;
          const prev = grouped.get(key) ?? {
            accountId: row.accountId,
            currency: row.currency,
            cents: 0n,
          };
          const [whole, frac = ''] = row.amount.split('.');
          const absCents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
          prev.cents += row.direction === 'CREDIT' ? absCents : -absCents;
          grouped.set(key, prev);
        }

        return Array.from(grouped.values()).map((g) => {
          const sign = g.cents < 0n ? '-' : '';
          const abs = g.cents < 0n ? -g.cents : g.cents;
          const whole = abs / 100n;
          const frac = String(abs % 100n).padStart(2, '0');
          return {
            accountId: g.accountId,
            currency: g.currency,
            balance: `${sign}${whole}.${frac}`,
          };
        });
      }

      if (targetTable === personalSpaces) {
        const userId = Number(compiledWhere?.params[0]);
        const rows = state.personalSpaces
          .filter((p) => p.userId === userId)
          .map((p) => ({ id: p.id }));
        return limitCount !== undefined ? rows.slice(0, limitCount) : rows;
      }

      if (targetTable === businessSpaces) {
        const businessId = Number(compiledWhere?.params[0]);
        const userId = Number(compiledWhere?.params[1]);
        const rows = state.businessSpaces
          .filter((b) => b.id === businessId && b.userId === userId)
          .map((b) => ({ id: b.id }));
        return limitCount !== undefined ? rows.slice(0, limitCount) : rows;
      }

      return [];
    }

    return chain;
  }

  function makeInsertChain(table: unknown) {
    return {
      values(payload: Record<string, unknown>) {
        let shouldReturn = false;

        async function runInsert() {
          if (table === personalSpaces) {
            if (hooks.onBeforePersonalSpaceInsert) {
              hooks.onBeforePersonalSpaceInsert();
            }
            const userId = Number(payload.userId);
            if (state.personalSpaces.some((p) => p.userId === userId)) {
              throw new Error('Failed query: INSERT INTO personal_spaces', {
                cause: {
                  code: '23505',
                  constraint: 'personal_spaces_user_id_unique',
                  table: 'personal_spaces',
                  detail: `Key (user_id)=(${userId}) already exists.`,
                },
              });
            }
            const row: SimPersonalSpace = {
              id: state.nextPersonalId++,
              userId,
              label: String(payload.label ?? 'Mon Espace Personnel'),
              primaryCurrency: String(payload.primaryCurrency ?? 'XOF'),
              createdAt: new Date('2026-06-01T10:00:00Z'),
            };
            state.personalSpaces.push(row);
            return shouldReturn ? [row] : [];
          }

          if (table === businessSpaces) {
            const row: SimBusinessSpace = {
              id: state.nextBusinessId++,
              userId: Number(payload.userId),
              name: String(payload.name),
              legalForm: String(payload.legalForm ?? 'Entreprise Individuelle'),
              ifuNumber: (payload.ifuNumber as string | null) ?? null,
              rccmNumber: (payload.rccmNumber as string | null) ?? null,
              primaryCurrency: String(payload.primaryCurrency ?? 'XOF'),
              countryCode: String(payload.countryCode ?? 'BF'),
              createdAt: new Date('2026-06-01T10:00:00Z'),
            };
            state.businessSpaces.push(row);
            return shouldReturn ? [row] : [];
          }

          if (table === activities) {
            const businessSpaceId = Number(payload.businessSpaceId);
            const code = String(payload.code);
            if (hooks.onBeforeActivityInsert) {
              hooks.onBeforeActivityInsert(code);
            }
            const normCode = code.trim().toUpperCase();
            if (
              state.activities.some(
                (a) =>
                  a.businessSpaceId === businessSpaceId &&
                  a.code.trim().toUpperCase() === normCode
              )
            ) {
              throw new Error('Failed query: INSERT INTO activities', {
                cause: {
                  code: '23505',
                  constraint: 'uq_activities_business_space_code_norm',
                  table: 'activities',
                  detail: `Key (business_space_id, upper(btrim(code)))=(${businessSpaceId}, ${normCode}) already exists.`,
                },
              });
            }
            const row: SimActivity = {
              id: state.nextActivityId++,
              businessSpaceId,
              code,
              name: String(payload.name),
              sector: String(payload.sector),
              isActive: Boolean(payload.isActive ?? true),
              createdAt: new Date('2026-06-01T10:00:00Z'),
            };
            state.activities.push(row);
            return shouldReturn ? [row] : [];
          }

          if (table === financialAccounts) {
            const spaceType = String(payload.spaceType);
            if (spaceType === 'PERSONAL' && hooks.onBeforePersonalAccountInsert) {
              hooks.onBeforePersonalAccountInsert();
            }
            if (spaceType === 'BUSINESS' && hooks.onBeforeBusinessAccountInsert) {
              hooks.onBeforeBusinessAccountInsert();
            }
            const scopeId =
              payload.scopeId === null || payload.scopeId === undefined
                ? null
                : Number(payload.scopeId);
            const personalSpaceId =
              payload.personalSpaceId === null || payload.personalSpaceId === undefined
                ? null
                : Number(payload.personalSpaceId);
            const businessSpaceId =
              payload.businessSpaceId === null || payload.businessSpaceId === undefined
                ? null
                : Number(payload.businessSpaceId);

            // Reproduit la contrainte chk_financial_accounts_space_scope
            const validPersonal =
              spaceType === 'PERSONAL' &&
              personalSpaceId !== null &&
              scopeId === personalSpaceId &&
              businessSpaceId === null;
            const validBusiness =
              spaceType === 'BUSINESS' &&
              businessSpaceId !== null &&
              scopeId === businessSpaceId &&
              personalSpaceId === null;
            if (!validPersonal && !validBusiness) {
              throw new Error('Failed query: INSERT INTO financial_accounts', {
                cause: {
                  code: '23514',
                  constraint: 'chk_financial_accounts_space_scope',
                  table: 'financial_accounts',
                },
              });
            }

            const row: SimFinancialAccount = {
              id: state.nextAccountId++,
              userId: Number(payload.userId),
              spaceType,
              scopeId,
              personalSpaceId,
              businessSpaceId,
              activityId:
                payload.activityId === null || payload.activityId === undefined
                  ? null
                  : Number(payload.activityId),
              name: String(payload.name),
              accountKind: String(payload.accountKind),
              providerName:
                payload.providerName === null || payload.providerName === undefined
                  ? null
                  : String(payload.providerName),
              currency: String(payload.currency ?? 'XOF'),
              isArchived: Boolean(payload.isArchived ?? false),
              createdAt: new Date('2026-06-01T10:00:00Z'),
            };
            state.financialAccounts.push(row);
            return shouldReturn ? [row] : [];
          }

          return [];
        }

        const builder = {
          returning() {
            shouldReturn = true;
            return runInsert();
          },
          then<TResult1 = unknown[], TResult2 = never>(
            onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
            onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
          ) {
            return runInsert().then(onfulfilled, onrejected);
          },
        };
        return builder;
      },
    };
  }

  const database = {
    select(fields?: Record<string, unknown>) {
      return makeSelectChain(false, fields);
    },
    async transaction<T>(
      callback: (tx: DatabaseTransaction) => Promise<T>
    ): Promise<T> {
      if (inTransaction) {
        throw new Error('Transaction imbriquée interdite');
      }
      inTransaction = true;
      transactionCount += 1;
      const snapshot = cloneState();
      activeAuthUserId = null;

      const txMock = {
        async execute(query: SQL) {
          const compiled = pgDialect.sqlToQuery(query);
          executedQueries.push({ sql: compiled.sql, params: compiled.params });

          const setConfigMatch =
            /pg_catalog\.set_config\(\s*'([^']+)'\s*,\s*\$1\s*,\s*true\s*\)/i.exec(
              compiled.sql
            );
          if (setConfigMatch) {
            if (setConfigMatch[1] === 'nkawari.auth_user_id') {
              activeAuthUserId = String(compiled.params[0] ?? '');
            }
            return { rows: [{ set_config: activeAuthUserId }] };
          }

          if (/public\.fn_allocate_document_reference/i.test(compiled.sql)) {
            const pUserId = Number(compiled.params[0]);
            const pScopeId = Number(compiled.params[1]);
            const reference = allocateActCodeSimulated(
              pUserId,
              'BUSINESS',
              pScopeId,
              'ACT'
            );
            return { rows: [{ reference }] };
          }

          return { rows: [] };
        },
        select(fields?: Record<string, unknown>) {
          return makeSelectChain(true, fields);
        },
        insert(table: unknown) {
          return makeInsertChain(table);
        },
      } as unknown as DatabaseTransaction;

      try {
        const result = await callback(txMock);
        commitCount += 1;
        return result;
      } catch (err) {
        state = snapshot;
        rollbackCount += 1;
        throw err;
      } finally {
        activeAuthUserId = null;
        inTransaction = false;
      }
    },
  } as unknown as DatabaseClient;

  function buildWorkspaceOverview(userId: number) {
    const personal = state.personalSpaces.find((p) => p.userId === userId) ?? null;
    const businesses = state.businessSpaces
      .filter((b) => b.userId === userId)
      .map((b) => ({
        ...b,
        activities: state.activities.filter((a) => a.businessSpaceId === b.id),
      }));
    const accounts = state.financialAccounts.filter((a) => a.userId === userId);
    return { personalSpace: personal, businessSpaces: businesses, accounts };
  }

  return {
    database,
    getState: () => state,
    executedQueries,
    fnAllocateCalls,
    getTxStats: () => ({ transactionCount, commitCount, rollbackCount }),
    buildWorkspaceOverview,
  };
}

async function withRouterServer<T>(
  router: express.Router,
  run: (baseUrl: string) => Promise<T>
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use('/api/spaces', router);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Impossible de résoudre le port éphémère du serveur de test.');
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

function makeFakeUserResolver(defaultDbUserId = 42) {
  const seenHeaderUsers: Array<{ uid: string; email: string }> = [];
  const resolver: typeof resolveDbUserFromRequest = async (req) => {
    if (!req.user?.uid) {
      return resolveDbUserFromRequest(req);
    }
    seenHeaderUsers.push({
      uid: req.user.uid,
      email: req.user.email ?? `${req.user.uid}@nkawari.bf`,
    });
    const numericId =
      req.user.uid === 'user-other' ? 99 : defaultDbUserId;
    return {
      id: numericId,
      uid: req.user.uid,
      email: req.user.email ?? 'aminata@nkawari.bf',
      fullName: req.user.name ?? 'Aminata Ouédraogo',
      defaultCurrency: 'XOF',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
  };
  return { resolver, seenHeaderUsers };
}

function makeTestRouter(
  sim: ReturnType<typeof createSimulatedSpacesDatabase>,
  options: { omitAuthUser?: boolean; defaultDbUserId?: number } = {}
) {
  const { resolver, seenHeaderUsers } = makeFakeUserResolver(
    options.defaultDbUserId ?? 42
  );
  const router = createSpacesRouter({
    authMiddleware: (req: AuthRequest, _res, next) => {
      if (!options.omitAuthUser) {
        const uidHeader = req.headers['x-test-uid'];
        const uid =
          typeof uidHeader === 'string' && uidHeader.length > 0
            ? uidHeader
            : 'user-main';
        req.user = {
          uid,
          email: `${uid}@nkawari.bf`,
          name: 'Test User',
        } as unknown as AuthRequest['user'];
      }
      next();
    },
    database: sim.database,
    resolveUser: resolver,
    getWorkspaceOverview: async (userId: number) =>
      sim.buildWorkspaceOverview(userId),
    runAuthTransaction: runAuthenticatedTransaction,
  });

  return { router, seenHeaderUsers };
}

describe('Lot 2.3-B — Module Spaces & Allocation atomique des références ACT', () => {
  describe('1. Validation stricte du format ACT (references.ts & spaces.schema.ts)', () => {
    it('rejette ACT-0, ACT-00, ACT-000, ACT-1..ACT-9 et formats invalides', () => {
      const invalidCodes = [
        'ACT-0',
        'ACT-00',
        'ACT-000',
        'act-00',
        'ACT-1',
        'ACT-2',
        'ACT-9',
        'act-5',
        '-ACT-01',
        'ACT-01-',
        'ACT 01',
        'A',
        'ACT-ABCDEFGHIJKLMNOP',
      ];
      for (const bad of invalidCodes) {
        assert.equal(isValidActivityCode(bad), false, `Attendu invalide : ${bad}`);
        const parsed = createActivityRequestSchema.safeParse({
          name: 'Boutique Test',
          code: bad,
        });
        assert.equal(parsed.success, false, `Schéma doit rejeter : ${bad}`);
      }
    });

    it('accepte ACT-01, ACT-10, ACT-100, ACT-SOL et normalise trim/uppercase', () => {
      for (const good of ['ACT-01', 'ACT-10', 'ACT-100', 'ACT-SOL', '  act-cer  ']) {
        assert.equal(isValidActivityCode(good), true, `Attendu valide : ${good}`);
      }
      const parsed = createActivityRequestSchema.safeParse({
        name: 'Céréales',
        code: '  act-sol  ',
      });
      assert.equal(parsed.success, true);
      if (parsed.success) {
        assert.equal(parsed.data.code, 'ACT-SOL');
      }
    });
  });

  describe('2. GET /api/spaces/overview — statuts, agrégation SQL SUM, centimes et devises', () => {
    it('retourne status ACTIF/ARCHIVÉ, calcule les soldes en centimes via SQL SUM et sépare strictement les devises', async () => {
      const sim = createSimulatedSpacesDatabase();
      const state = sim.getState();

      state.personalSpaces.push({
        id: 1,
        userId: 42,
        label: 'Mon Espace Personnel',
        primaryCurrency: 'XOF',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      state.financialAccounts.push(
        {
          id: 101,
          userId: 42,
          spaceType: 'PERSONAL',
          scopeId: 1,
          personalSpaceId: 1,
          businessSpaceId: null,
          activityId: null,
          name: 'Compte Actif XOF',
          accountKind: 'CASH',
          providerName: 'Espèces',
          currency: 'XOF',
          isArchived: false,
          createdAt: new Date(),
        },
        {
          id: 102,
          userId: 42,
          spaceType: 'PERSONAL',
          scopeId: 1,
          personalSpaceId: 1,
          businessSpaceId: null,
          activityId: null,
          name: 'Compte Archivé EUR',
          accountKind: 'BANK',
          providerName: 'Coris',
          currency: 'EUR',
          isArchived: true,
          createdAt: new Date(),
        },
        {
          id: 999,
          userId: 99,
          spaceType: 'PERSONAL',
          scopeId: 2,
          personalSpaceId: 2,
          businessSpaceId: null,
          activityId: null,
          name: 'Compte Autre Utilisateur',
          accountKind: 'CASH',
          providerName: 'Espèces',
          currency: 'XOF',
          isArchived: false,
          createdAt: new Date(),
        }
      );

      state.transactions.push(
        // Compte 101 XOF : +100000 - 25000 = 75000 ; mais une écriture EUR sur 101 ne doit JAMAIS être additionnée au compte XOF !
        {
          accountId: 101,
          userId: 42,
          currency: 'XOF',
          amount: '100000.00',
          direction: 'CREDIT',
          status: 'VALIDATED',
        },
        {
          accountId: 101,
          userId: 42,
          currency: 'XOF',
          amount: '25000.00',
          direction: 'DEBIT',
          status: 'VALIDATED',
        },
        {
          accountId: 101,
          userId: 42,
          currency: 'EUR',
          amount: '500.00',
          direction: 'CREDIT',
          status: 'VALIDATED',
        },
        // Transaction CANCELLED ignorée
        {
          accountId: 101,
          userId: 42,
          currency: 'XOF',
          amount: '999999.00',
          direction: 'CREDIT',
          status: 'CANCELLED',
        },
        // Compte 102 EUR : test précision flottants 0.10 + 0.20 = 0.30 (0.3 exact)
        {
          accountId: 102,
          userId: 42,
          currency: 'EUR',
          amount: '0.10',
          direction: 'CREDIT',
          status: 'VALIDATED',
        },
        {
          accountId: 102,
          userId: 42,
          currency: 'EUR',
          amount: '0.20',
          direction: 'CREDIT',
          status: 'VALIDATED',
        },
        // Autre utilisateur : ne doit jamais fuiter
        {
          accountId: 101,
          userId: 99,
          currency: 'XOF',
          amount: '88888.00',
          direction: 'CREDIT',
          status: 'VALIDATED',
        }
      );

      const { router } = makeTestRouter(sim);
      await withRouterServer(router, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/spaces/overview`);
        assert.equal(response.status, 200);
        const body = (await response.json()) as {
          accounts: Array<{
            id: string;
            currency: string;
            computedBalance: number;
            status: string;
          }>;
        };

        assert.equal(body.accounts.length, 2);
        const acc101 = body.accounts.find((a) => a.id === '101');
        const acc102 = body.accounts.find((a) => a.id === '102');
        assert.ok(acc101 && acc102);
        assert.equal(acc101.status, 'ACTIF');
        assert.equal(acc101.computedBalance, 75000);
        assert.equal(acc102.status, 'ARCHIVÉ');
        assert.equal(acc102.computedBalance, 0.3);

        // Vérifie que la requête SQL exécutée utilise bien SUM() et GROUP BY
        const aggQuery = sim.executedQueries.find((q) => /SUM\(/i.test(q.sql));
        assert.ok(aggQuery, 'Requête SQL SUM attendue sur GET /overview');
        assert.match(aggQuery.sql, /GROUP BY account_id, currency/i);
        assert.deepEqual(aggQuery.params, [42, 'VALIDATED']);
      });
    });
  });

  describe('3. POST /api/spaces/personal — scope_id, atomicité et conflit 409', () => {
    it('crée l’espace personnel et le compte initial avec scope_id === personalSpace.id sous transaction authentifiée', async () => {
      const sim = createSimulatedSpacesDatabase();
      const { router } = makeTestRouter(sim);

      await withRouterServer(router, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/personal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: 'Budget Famille', userId: 999 }),
        });

        assert.equal(res.status, 201);
        const body = (await res.json()) as {
          id: string;
          label: string;
          primaryCurrency: string;
        };
        assert.equal(body.label, 'Budget Famille');
        assert.equal(body.primaryCurrency, 'XOF');

        const state = sim.getState();
        assert.equal(state.personalSpaces.length, 1);
        assert.equal(state.personalSpaces[0].userId, 42); // req.body.userId=999 ignoré
        assert.equal(state.financialAccounts.length, 1);
        assert.equal(state.financialAccounts[0].spaceType, 'PERSONAL');
        assert.equal(state.financialAccounts[0].scopeId, state.personalSpaces[0].id);
        assert.equal(
          state.financialAccounts[0].personalSpaceId,
          state.personalSpaces[0].id
        );
        assert.equal(state.financialAccounts[0].businessSpaceId, null);
        assert.equal(state.financialAccounts[0].activityId, null);

        // Vérifie la propagation GUC local nkawari.auth_user_id
        assert.equal(
          sim.executedQueries[0].sql,
          "SELECT pg_catalog.set_config('nkawari.auth_user_id', $1, true)"
        );
        assert.deepEqual(sim.executedQueries[0].params, ['42']);
      });
    });

    it('refuse la création d’un 2e espace personnel avec HTTP 409', async () => {
      const sim = createSimulatedSpacesDatabase();
      const { router } = makeTestRouter(sim);

      await withRouterServer(router, async (baseUrl) => {
        const first = await fetch(`${baseUrl}/api/spaces/personal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: 'Premier' }),
        });
        assert.equal(first.status, 201);

        const second = await fetch(`${baseUrl}/api/spaces/personal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: 'Deuxième' }),
        });
        assert.equal(second.status, 409);
        assert.equal(sim.getState().personalSpaces.length, 1);
        assert.equal(sim.getState().financialAccounts.length, 1);
      });
    });

    it('annule complètement la transaction (rollback) si la création du compte initial échoue', async () => {
      const sim = createSimulatedSpacesDatabase({
        onBeforePersonalAccountInsert: () => {
          throw new Error('Échec insertion compte personnel simulé');
        },
      });
      const { router } = makeTestRouter(sim);

      await withRouterServer(router, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/personal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: 'Rollback Test' }),
        });
        assert.equal(res.status, 500);
        assert.equal(sim.getState().personalSpaces.length, 0);
        assert.equal(sim.getState().financialAccounts.length, 0);
        assert.equal(sim.getTxStats().rollbackCount, 1);
      });
    });

    it('mappe un conflit concurrent 23505 sur personal_spaces vers HTTP 409 avec rollback', async () => {
      const sim = createSimulatedSpacesDatabase({
        onBeforePersonalSpaceInsert: () => {
          throw new Error('Failed query: INSERT INTO personal_spaces', {
            cause: {
              code: '23505',
              constraint: 'personal_spaces_user_id_unique',
              table: 'personal_spaces',
            },
          });
        },
      });
      const { router } = makeTestRouter(sim);

      await withRouterServer(router, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/personal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: 'Concurrent' }),
        });
        assert.equal(res.status, 409);
        assert.equal(sim.getTxStats().rollbackCount, 1);
        assert.equal(sim.getState().personalSpaces.length, 0);
      });
    });
  });

  describe('4. POST /api/spaces/business — allocation atomique ACT via SQL et scope_id', () => {
    it('crée espace pro, alloue ACT-01 via fn_allocate_document_reference, crée activité et compte avec scope_id', async () => {
      const sim = createSimulatedSpacesDatabase();
      const { router } = makeTestRouter(sim);

      await withRouterServer(router, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/business`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Faso Agro SARL',
            legalForm: 'SARL',
            activityName: 'Vente Céréales',
            sector: 'Agroalimentaire',
          }),
        });

        assert.equal(res.status, 201);
        const body = (await res.json()) as {
          id: string;
          name: string;
          activities: Array<{ code: string; name: string; businessSpaceId: string }>;
        };
        assert.equal(body.name, 'Faso Agro SARL');
        assert.equal(body.activities.length, 1);
        assert.equal(body.activities[0].code, 'ACT-01');
        assert.equal(body.activities[0].businessSpaceId, body.id);

        const state = sim.getState();
        assert.equal(state.businessSpaces.length, 1);
        assert.equal(state.activities.length, 1);
        assert.equal(state.financialAccounts.length, 1);

        const acc = state.financialAccounts[0];
        assert.equal(acc.spaceType, 'BUSINESS');
        assert.equal(acc.scopeId, state.businessSpaces[0].id);
        assert.equal(acc.businessSpaceId, state.businessSpaces[0].id);
        assert.equal(acc.personalSpaceId, null);
        assert.equal(acc.activityId, state.activities[0].id);

        assert.equal(sim.fnAllocateCalls.length, 1);
        assert.deepEqual(sim.fnAllocateCalls[0], {
          userId: 42,
          spaceType: 'BUSINESS',
          scopeId: state.businessSpaces[0].id,
          docType: 'ACT',
          authGuc: '42',
        });

        // Création d'un 2e espace pro -> compteur indépendant, obtient aussi ACT-01
        const res2 = await fetch(`${baseUrl}/api/spaces/business`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Ouaga Logistique' }),
        });
        assert.equal(res2.status, 201);
        const body2 = (await res2.json()) as { activities: Array<{ code: string }> };
        assert.equal(body2.activities[0].code, 'ACT-01');
      });
    });

    it('annule intégralement la transaction si fn_allocate_document_reference ou une insertion ultérieure échoue', async () => {
      for (const mode of ['allocate', 'activity', 'account'] as const) {
        const sim = createSimulatedSpacesDatabase({
          onBeforeAllocateAct:
            mode === 'allocate'
              ? () => {
                  throw new Error('Échec allocation ACT');
                }
              : undefined,
          onBeforeActivityInsert:
            mode === 'activity'
              ? () => {
                  throw new Error('Échec insertion activité');
                }
              : undefined,
          onBeforeBusinessAccountInsert:
            mode === 'account'
              ? () => {
                  throw new Error('Échec insertion compte pro');
                }
              : undefined,
        });
        const { router } = makeTestRouter(sim);

        await withRouterServer(router, async (baseUrl) => {
          const res = await fetch(`${baseUrl}/api/spaces/business`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: `Entreprise Rollback ${mode}` }),
          });
          assert.equal(res.status, 500);
          assert.equal(sim.getState().businessSpaces.length, 0);
          assert.equal(sim.getState().activities.length, 0);
          assert.equal(sim.getState().financialAccounts.length, 0);
          assert.equal(sim.getState().documentCounters.length, 0);
          assert.equal(sim.getTxStats().rollbackCount, 1);
        });
      }
    });
  });

  describe('5. POST /api/spaces/business/:businessId/activities — Cas A, Cas B, sécurité et erreurs PG', () => {
    it('gère Cas A (code fourni normalisé), Cas B (allocation séquentielle ACT-01, ACT-02 en évitant les codes existants) et rejets 400', async () => {
      const sim = createSimulatedSpacesDatabase();
      sim.getState().businessSpaces.push({
        id: 10,
        userId: 42,
        name: 'Faso Tech',
        legalForm: 'SARL',
        ifuNumber: null,
        rccmNumber: null,
        primaryCurrency: 'XOF',
        countryCode: 'BF',
        createdAt: new Date(),
      });

      const { router } = makeTestRouter(sim);
      await withRouterServer(router, async (baseUrl) => {
        // Cas A : code personnalisé avec espaces et minuscules -> normalisé ACT-SOL sans appeler fn_allocate
        const casA = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Panneaux Solaires',
            sector: 'Énergie',
            code: '  act-sol  ',
          }),
        });
        assert.equal(casA.status, 201);
        const bodyA = (await casA.json()) as { code: string };
        assert.equal(bodyA.code, 'ACT-SOL');
        assert.equal(sim.fnAllocateCalls.length, 0);

        // Cas A bis : code ACT-02 déjà saisi manuellement -> le prochain auto doit sauter ACT-02 !
        const casA2 = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Prestation Manuelle 2',
            code: 'ACT-02',
          }),
        });
        assert.equal(casA2.status, 201);

        // Cas B : code absent -> fn_allocate_document_reference retourne ACT-01
        const casB1 = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Activité Auto 1' }),
        });
        assert.equal(casB1.status, 201);
        const bodyB1 = (await casB1.json()) as { code: string };
        assert.equal(bodyB1.code, 'ACT-01');

        // Cas B bis : code vide/espaces -> fn_allocate_document_reference saute ACT-02 déjà pris -> ACT-03
        const casB2 = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Activité Auto 2', code: '   ' }),
        });
        assert.equal(casB2.status, 201);
        const bodyB2 = (await casB2.json()) as { code: string };
        assert.equal(bodyB2.code, 'ACT-03');
        assert.equal(sim.fnAllocateCalls.length, 2);

        // Cas A invalides : ACT-0, ACT-00, ACT-1, etc. -> HTTP 400 sans aucune écriture ni TX
        const txBefore = sim.getTxStats().transactionCount;
        for (const badCode of ['ACT-0', 'ACT-00', 'ACT-000', 'ACT-1', 'ACT-9', '-ACT', 'ACT 01']) {
          const badRes = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Invalide', code: badCode }),
          });
          assert.equal(badRes.status, 400, `Doit retourner 400 pour ${badCode}`);
        }
        assert.equal(sim.getTxStats().transactionCount, txBefore);

        // businessId invalide -> HTTP 400 sans TX
        const badIdRes = await fetch(`${baseUrl}/api/spaces/business/abc/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Test' }),
        });
        assert.equal(badIdRes.status, 400);
        assert.equal(sim.getTxStats().transactionCount, txBefore);
      });
    });

    it('renvoie 404 si l’espace appartient à un autre utilisateur et 409 sur doublon 23505', async () => {
      const sim = createSimulatedSpacesDatabase();
      sim.getState().businessSpaces.push(
        {
          id: 10,
          userId: 42,
          name: 'Mon Entreprise',
          legalForm: 'SARL',
          ifuNumber: null,
          rccmNumber: null,
          primaryCurrency: 'XOF',
          countryCode: 'BF',
          createdAt: new Date(),
        },
        {
          id: 20,
          userId: 99,
          name: 'Entreprise Autre User',
          legalForm: 'SARL',
          ifuNumber: null,
          rccmNumber: null,
          primaryCurrency: 'XOF',
          countryCode: 'BF',
          createdAt: new Date(),
        }
      );

      const { router } = makeTestRouter(sim);
      await withRouterServer(router, async (baseUrl) => {
        // Espace d'un autre utilisateur -> 404 et aucun appel fn_allocate_document_reference
        const foreign = await fetch(`${baseUrl}/api/spaces/business/20/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Intrusion' }),
        });
        assert.equal(foreign.status, 404);
        assert.equal(sim.fnAllocateCalls.length, 0);

        // Création ACT-SOL puis tentative doublon act-sol -> 409 CONFLICT
        const ok = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Solaire 1', code: 'ACT-SOL' }),
        });
        assert.equal(ok.status, 201);

        const dup = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Solaire 2', code: 'act-sol' }),
        });
        assert.equal(dup.status, 409);
      });
    });

    it('mappe 23514 vers 400 et 42501 vers 403 sans fuite SQL, et 401 si req.user absent', async () => {
      // 23514
      const sim23514 = createSimulatedSpacesDatabase({
        onBeforeActivityInsert: () => {
          throw new Error('Failed query: INSERT INTO activities', {
            cause: {
              code: '23514',
              constraint: 'chk_activities_code_normalized_format',
              table: 'activities',
            },
          });
        },
      });
      sim23514.getState().businessSpaces.push({
        id: 10,
        userId: 42,
        name: 'Test PG',
        legalForm: 'SARL',
        ifuNumber: null,
        rccmNumber: null,
        primaryCurrency: 'XOF',
        countryCode: 'BF',
        createdAt: new Date(),
      });
      const r23514 = makeTestRouter(sim23514).router;
      await withRouterServer(r23514, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Check Violation', code: 'ACT-TEST' }),
        });
        assert.equal(res.status, 400);
        const payload = (await res.json()) as { error: string };
        assert.equal(payload.error.includes('23514'), false);
        assert.equal(payload.error.includes('chk_activities'), false);
      });

      // 42501
      const sim42501 = createSimulatedSpacesDatabase({
        onBeforeActivityInsert: () => {
          throw new Error('Failed query: INSERT INTO activities', {
            cause: {
              code: '42501',
              table: 'public.activities',
              message: 'permission denied for nkawari.auth_user_id',
            },
          });
        },
      });
      sim42501.getState().businessSpaces.push({
        id: 10,
        userId: 42,
        name: 'Test RLS',
        legalForm: 'SARL',
        ifuNumber: null,
        rccmNumber: null,
        primaryCurrency: 'XOF',
        countryCode: 'BF',
        createdAt: new Date(),
      });
      const r42501 = makeTestRouter(sim42501).router;
      await withRouterServer(r42501, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/business/10/activities`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'RLS Violation', code: 'ACT-TEST' }),
        });
        assert.equal(res.status, 403);
        const payload = (await res.json()) as { error: string };
        assert.equal(payload.error.includes('42501'), false);
        assert.equal(payload.error.includes('nkawari.auth_user_id'), false);
      });

      // 401 quand req.user est absent
      const sim401 = createSimulatedSpacesDatabase();
      const r401 = makeTestRouter(sim401, { omitAuthUser: true }).router;
      await withRouterServer(r401, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/spaces/overview`);
        assert.equal(res.status, 401);
      });
    });
  });
});

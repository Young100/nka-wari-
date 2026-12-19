/// <reference types="node" />
import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import express from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  activities,
  businessSpaces,
  documentCounters,
  financialAccounts,
  personalSpaces,
  transactions,
  transfers,
  users,
} from '../../../../db/schema.ts';
import type { AuthRequest } from '../../../../middleware/auth.ts';
import {
  prepareDisposableTestDatabase,
  teardownDisposableTestDatabase,
  type DisposableTestDatabaseHandle,
} from './disposable-test-db.ts';

interface SeedContext {
  userA: {
    id: number;
    uid: string;
    personalSpaceId: number;
    biz1Id: number;
    biz2Id: number;
    biz1ActivityId: number;
    biz2ActivityId: number;
  };
  userB: {
    id: number;
    uid: string;
    personalSpaceId: number;
    bizId: number;
    bizActivityId: number;
    personalAccId: number;
  };
}

let ctx: SeedContext;
let testDbHandle: DisposableTestDatabaseHandle | null = null;
let createPool: typeof import('../../../../db/index.ts').createPool;
let db: typeof import('../../../../db/index.ts').db;
let createLedgerRouter: typeof import('../ledger.router.ts').createLedgerRouter;
let ledgerRouter: typeof import('../ledger.router.ts').ledgerRouter;
let createLedgerAccount: typeof import('../ledger.service.ts').createLedgerAccount;
let createLedgerCompensation: typeof import('../ledger.service.ts').createLedgerCompensation;
let createLedgerTransaction: typeof import('../ledger.service.ts').createLedgerTransaction;
let createLedgerTransfer: typeof import('../ledger.service.ts').createLedgerTransfer;
let decimalStringToCents: typeof import('../ledger.service.ts').decimalStringToCents;
let LedgerHttpError: typeof import('../ledger.service.ts').LedgerHttpError;
let parseAmountToCents: typeof import('../ledger.service.ts').parseAmountToCents;

async function getAccountBalanceCents(accountId: number): Promise<bigint> {
  const rows = await db
    .select({
      direction: transactions.direction,
      amount: transactions.amount,
      status: transactions.status,
    })
    .from(transactions)
    .where(eq(transactions.accountId, accountId));

  return rows.reduce((sum, row) => {
    if (row.status !== 'VALIDATED') return sum;
    const cents = decimalStringToCents(row.amount);
    return sum + (row.direction === 'CREDIT' ? cents : -cents);
  }, 0n);
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Nka Wari — Sécurité Ledger API (P0-5 & Durcissement Complémentaire)', () => {
  before(async () => {
    testDbHandle = await prepareDisposableTestDatabase();

    const [dbMod, routerMod, serviceMod] = await Promise.all([
      import('../../../../db/index.ts'),
      import('../ledger.router.ts'),
      import('../ledger.service.ts'),
    ]);

    createPool = dbMod.createPool;
    db = dbMod.db;
    createLedgerRouter = routerMod.createLedgerRouter;
    ledgerRouter = routerMod.ledgerRouter;
    createLedgerAccount = serviceMod.createLedgerAccount;
    createLedgerCompensation = serviceMod.createLedgerCompensation;
    createLedgerTransaction = serviceMod.createLedgerTransaction;
    createLedgerTransfer = serviceMod.createLedgerTransfer;
    decimalStringToCents = serviceMod.decimalStringToCents;
    LedgerHttpError = serviceMod.LedgerHttpError;
    parseAmountToCents = serviceMod.parseAmountToCents;

    const suffix = crypto.randomUUID().slice(0, 8);

    const [uA] = await db
      .insert(users)
      .values({
        uid: `test-sec-a-${suffix}`,
        email: `sec-a-${suffix}@test.local`,
        fullName: 'Test User A',
      })
      .returning();

    const [uB] = await db
      .insert(users)
      .values({
        uid: `test-sec-b-${suffix}`,
        email: `sec-b-${suffix}@test.local`,
        fullName: 'Test User B',
      })
      .returning();

    const [psA] = await db
      .insert(personalSpaces)
      .values({ userId: uA.id, label: 'Perso A', primaryCurrency: 'XOF' })
      .returning();

    const [psB] = await db
      .insert(personalSpaces)
      .values({ userId: uB.id, label: 'Perso B', primaryCurrency: 'XOF' })
      .returning();

    const [bizA1] = await db
      .insert(businessSpaces)
      .values({ userId: uA.id, name: 'Biz A1', primaryCurrency: 'XOF' })
      .returning();

    const [bizA2] = await db
      .insert(businessSpaces)
      .values({ userId: uA.id, name: 'Biz A2', primaryCurrency: 'XOF' })
      .returning();

    const [bizB1] = await db
      .insert(businessSpaces)
      .values({ userId: uB.id, name: 'Biz B1', primaryCurrency: 'XOF' })
      .returning();

    const [actA1] = await db
      .insert(activities)
      .values({
        businessSpaceId: bizA1.id,
        code: 'ACT-A1',
        name: 'Activité A1',
        sector: 'Commerce',
      })
      .returning();

    const [actA2] = await db
      .insert(activities)
      .values({
        businessSpaceId: bizA2.id,
        code: 'ACT-A2',
        name: 'Activité A2',
        sector: 'Services',
      })
      .returning();

    const [actB1] = await db
      .insert(activities)
      .values({
        businessSpaceId: bizB1.id,
        code: 'ACT-B1',
        name: 'Activité B1',
        sector: 'Négoce',
      })
      .returning();

    const accB = await createLedgerAccount(db, uB.id, {
      spaceType: 'PERSONAL',
      personalSpaceId: psB.id,
      name: 'Caisse B',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 50000,
    });

    ctx = {
      userA: {
        id: uA.id,
        uid: uA.uid,
        personalSpaceId: psA.id,
        biz1Id: bizA1.id,
        biz2Id: bizA2.id,
        biz1ActivityId: actA1.id,
        biz2ActivityId: actA2.id,
      },
      userB: {
        id: uB.id,
        uid: uB.uid,
        personalSpaceId: psB.id,
        bizId: bizB1.id,
        bizActivityId: actB1.id,
        personalAccId: Number(accB.id),
      },
    };
  });

  after(async () => {
    await teardownDisposableTestDatabase(testDbHandle, {
      closeAppPool: async () => {
        if (createPool) {
          await createPool().end();
        }
      },
    });
    testDbHandle = null;
  });

  describe('0. Contrôle d’accès HTTP (routeur Express)', () => {
    it('refuse toute requête non authentifiée vers /api/ledger/* avec 401', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/ledger', ledgerRouter);

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      try {
        const resAccounts = await fetch(`${baseUrl}/api/ledger/accounts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Pirate', accountKind: 'CASH' }),
        });
        assert.equal(resAccounts.status, 401);

        const resTransfers = await fetch(`${baseUrl}/api/ledger/transfers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceAccountId: 1,
            targetAccountId: 2,
            amount: 1000,
          }),
        });
        assert.equal(resTransfers.status, 401);

        const resComp = await fetch(`${baseUrl}/api/ledger/compensations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ originalTransactionId: 1 }),
        });
        assert.equal(resComp.status, 401);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
      }
    });
  });

  describe('1. Tests Ownership & Cohérence des espaces (P0-5.1 + P2)', () => {
    it('autorise User A à créer un compte personnel et professionnel dans ses propres espaces', async () => {
      const personalAcc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        personalSpaceId: ctx.userA.personalSpaceId,
        name: 'Caisse Perso A',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 15000,
      });
      assert.equal(personalAcc.spaceType, 'PERSONAL');
      assert.equal(personalAcc.computedBalance, 15000);

      const bizAcc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'BUSINESS',
        businessSpaceId: ctx.userA.biz1Id,
        activityId: ctx.userA.biz1ActivityId,
        name: 'Banque Biz A1',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 25000,
      });
      assert.equal(bizAcc.spaceType, 'BUSINESS');
      assert.equal(bizAcc.businessSpaceId, String(ctx.userA.biz1Id));
      assert.equal(bizAcc.activityId, String(ctx.userA.biz1ActivityId));
    });

    it('refuse à User A la création d’un compte dans le personalSpaceId de User B (404)', async () => {
      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'PERSONAL',
            personalSpaceId: ctx.userB.personalSpaceId,
            name: 'Compte détourné perso',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );
    });

    it('refuse à User A la création d’un compte avec le businessSpaceId de User B (404)', async () => {
      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'BUSINESS',
            businessSpaceId: ctx.userB.bizId,
            name: 'Compte détourné biz',
            accountKind: 'BANK',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );
    });

    it('refuse une activityId d’un autre utilisateur (404) ou d’une autre entreprise de User A (400)', async () => {
      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'BUSINESS',
            businessSpaceId: ctx.userA.biz1Id,
            activityId: ctx.userB.bizActivityId,
            name: 'Activité User B',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );

      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'BUSINESS',
            businessSpaceId: ctx.userA.biz1Id,
            activityId: ctx.userA.biz2ActivityId,
            name: 'Activité croisée Biz A2',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );
    });

    it('refuse une activityId inexistante (404)', async () => {
      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'BUSINESS',
            businessSpaceId: ctx.userA.biz1Id,
            activityId: 999999999,
            name: 'Activité fantôme',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );
    });

    it('refuse la création d’un compte PERSONAL si l’utilisateur ne possède pas encore d’espace personnel (404)', async () => {
      const suffix = crypto.randomUUID().slice(0, 8);
      const [uNoPersonal] = await db
        .insert(users)
        .values({
          uid: `test-nopers-${suffix}`,
          email: `nopers-${suffix}@test.local`,
          fullName: 'Sans Espace Perso',
        })
        .returning();

      await assert.rejects(
        () =>
          createLedgerAccount(db, uNoPersonal.id, {
            spaceType: 'PERSONAL',
            name: 'Compte orphelin interdit',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );
    });

    it('refuse les combinaisons d’espaces incohérentes et les montants négatifs (400)', async () => {
      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'PERSONAL',
            businessSpaceId: ctx.userA.biz1Id,
            name: 'Perso + Biz',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );

      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'PERSONAL',
            activityId: ctx.userA.biz1ActivityId,
            name: 'Perso + Activité',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );

      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'BUSINESS',
            personalSpaceId: ctx.userA.personalSpaceId,
            businessSpaceId: ctx.userA.biz1Id,
            name: 'Biz + Perso',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );

      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'BUSINESS',
            name: 'Biz sans ID',
            accountKind: 'CASH',
            currency: 'XOF',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );

      await assert.rejects(
        () =>
          createLedgerAccount(db, ctx.userA.id, {
            spaceType: 'PERSONAL',
            name: 'Solde négatif',
            accountKind: 'CASH',
            currency: 'XOF',
            openingBalance: -500,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );
    });
  });

  describe('2. Précision décimale exacte et bornes NUMERIC(18,2)', () => {
    it('accepte les montants décimaux exacts sans erreur binaire et rejette les dépassements/valeurs non finies (400)', async () => {
      // 0.1 + 0.2 = 0.30000000000000004 en JS -> doit produire exactement 30 centimes
      assert.equal(
        parseAmountToCents(0.1 + 0.2, 'Montant test', { allowZero: false }),
        30n
      );

      // Borne exacte maximale de NUMERIC(18, 2) sous forme de chaîne décimale
      assert.equal(
        parseAmountToCents('9999999999999999.99', 'Montant max', { allowZero: false }),
        999_999_999_999_999_999n
      );

      // Dépassements NUMERIC(18,2), non finis, > 2 décimales et notation scientifique -> 400 (jamais 500 PG)
      for (const bad of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1e20,
        '10000000000000000.00',
        '10.123',
        10.123,
        '1e5',
        0,
        '0.00',
        -1,
      ]) {
        assert.throws(
          () => parseAmountToCents(bad, 'Montant invalide', { allowZero: false }),
          (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
        );
      }

      // Vérifie l'insertion réelle en base au maximum exact de NUMERIC(18,2) + comparaison BigInt lors d'un transfert
      const accMaxSrc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Source Max NUMERIC',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: '9999999999999999.99',
      });
      const accMaxDst = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Cible Max NUMERIC',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: accMaxSrc.id,
        targetAccountId: accMaxDst.id,
        amount: '0.99',
        label: 'Test précision extrême',
        transferGroupId: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
      });

      assert.equal(
        await getAccountBalanceCents(Number(accMaxSrc.id)),
        999_999_999_999_999_900n
      );
      assert.equal(await getAccountBalanceCents(Number(accMaxDst.id)), 99n);
    });
  });

  describe('3. Tests Transferts, Atomicité SQL et Concurrence (P0-5.2)', () => {
    it('exécute un transfert valide avec solde persistant suffisant', async () => {
      const source = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Source Transfert Valide',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const target = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Cible Transfert Valide',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 2000,
      });

      const res = await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: source.id,
        targetAccountId: target.id,
        amount: 3500,
        label: 'Approvisionnement banque',
        transferGroupId: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
      });
      assert.equal(res.entriesCount, 2);
      assert.ok(res.transferGroupId);
      assert.match(res.transferReference, /^TRF-\d{4}-\d{6}$/);
      assert.match(res.debitReferenceCode, /^NW-\d{4}-\d{6}$/);
      assert.match(res.creditReferenceCode, /^NW-\d{4}-\d{6}$/);

      assert.equal(await getAccountBalanceCents(Number(source.id)), 650000n);
      assert.equal(await getAccountBalanceCents(Number(target.id)), 550000n);
    });

    it('refuse un transfert lorsque le solde disponible est insuffisant (409)', async () => {
      const source = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Source Pauvre',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 4000,
      });
      const target = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Cible Solde Insuffisant',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      await assert.rejects(
        () =>
          createLedgerTransfer(db, ctx.userA.id, {
            sourceAccountId: source.id,
            targetAccountId: target.id,
            amount: 5000,
            transferGroupId: crypto.randomUUID(),
            occurredAt: new Date().toISOString(),
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      assert.equal(await getAccountBalanceCents(Number(source.id)), 400000n);
      assert.equal(await getAccountBalanceCents(Number(target.id)), 0n);
    });

    it('refuse un transfert impliquant un compte source ou destination appartenant à User B (404)', async () => {
      const accA = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Compte A Isolation',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 20000,
      });

      await assert.rejects(
        () =>
          createLedgerTransfer(db, ctx.userA.id, {
            sourceAccountId: ctx.userB.personalAccId,
            targetAccountId: accA.id,
            amount: 1000,
            transferGroupId: crypto.randomUUID(),
            occurredAt: new Date().toISOString(),
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );

      await assert.rejects(
        () =>
          createLedgerTransfer(db, ctx.userA.id, {
            sourceAccountId: accA.id,
            targetAccountId: ctx.userB.personalAccId,
            amount: 1000,
            transferGroupId: crypto.randomUUID(),
            occurredAt: new Date().toISOString(),
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );

      assert.equal(await getAccountBalanceCents(ctx.userB.personalAccId), 5000000n);
      assert.equal(await getAccountBalanceCents(Number(accA.id)), 2000000n);
    });

    it('effectue un rollback complet si la transaction échoue avant l’appel atomique fn_create_transfer_atomic', async () => {
      const source = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Source Rollback',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 12000,
      });
      const target = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Cible Rollback',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 1000,
      });

      await assert.rejects(
        () =>
          createLedgerTransfer(
            db,
            ctx.userA.id,
            {
              sourceAccountId: source.id,
              targetAccountId: target.id,
              amount: 7000,
              label: 'Transfert interrompu',
              transferGroupId: crypto.randomUUID(),
              occurredAt: new Date().toISOString(),
            },
            {
              afterAccountLock: () => {
                throw new Error('Panne simulée après verrouillage des comptes');
              },
            }
          ),
        /Panne simulée après verrouillage des comptes/
      );

      const transferRows = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, Number(source.id)),
            eq(transactions.entryKind, 'TRANSFER')
          )
        );
      assert.equal(transferRows.length, 0);
      assert.equal(await getAccountBalanceCents(Number(source.id)), 1200000n);
      assert.equal(await getAccountBalanceCents(Number(target.id)), 100000n);
    });

    it('sérialise deux transferts concurrents sur le même compte : un seul réussit, aucun solde négatif', async () => {
      const source = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Source Concurrence',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const target = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Cible Concurrence',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const results = await Promise.allSettled([
        createLedgerTransfer(db, ctx.userA.id, {
          sourceAccountId: source.id,
          targetAccountId: target.id,
          amount: 8000,
          label: 'Concurrence #1',
          transferGroupId: crypto.randomUUID(),
          occurredAt: new Date().toISOString(),
        }),
        createLedgerTransfer(db, ctx.userA.id, {
          sourceAccountId: source.id,
          targetAccountId: target.id,
          amount: 8000,
          label: 'Concurrence #2',
          transferGroupId: crypto.randomUUID(),
          occurredAt: new Date().toISOString(),
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(
        rejected[0].reason instanceof LedgerHttpError &&
          rejected[0].reason.statusCode === 409
      );

      assert.equal(await getAccountBalanceCents(Number(source.id)), 200000n);
      assert.equal(await getAccountBalanceCents(Number(target.id)), 800000n);
    });
  });

  describe('4. Tests Compensations unitaires & Règles métier (P0-5.3 + P1/P2)', () => {
    it('autorise la compensation d’une transaction normale (INCOME/EXPENSE) et neutralise le solde', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Compte Compensation Normale',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const expense = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 2500,
        label: 'Achat à annuler',
      });

      assert.equal(await getAccountBalanceCents(Number(acc.id)), 750000n);

      const comp = await createLedgerCompensation(db, ctx.userA.id, {
        originalTransactionId: expense.id,
      });
      assert.equal(comp.reversalOfId, expense.id);
      assert.equal(await getAccountBalanceCents(Number(acc.id)), 1000000n);
    });

    it('refuse la compensation d’une écriture OPENING_BALANCE (409)', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Compte Opening Balance',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 5000,
      });

      const [openingTx] = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, Number(acc.id)),
            eq(transactions.entryKind, 'OPENING_BALANCE')
          )
        );
      assert.ok(openingTx);

      await assert.rejects(
        () =>
          createLedgerCompensation(db, ctx.userA.id, {
            originalTransactionId: openingTx.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('refuse la compensation d’une écriture COMPENSATION (409)', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Compte Compensation Chaînée',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const income = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 3000,
        label: 'Recette erronée',
      });

      const comp = await createLedgerCompensation(db, ctx.userA.id, {
        originalTransactionId: income.id,
      });

      await assert.rejects(
        () =>
          createLedgerCompensation(db, ctx.userA.id, {
            originalTransactionId: comp.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('refuse la compensation individuelle d’une jambe de TRANSFER en SQL/service et HTTP (409)', async () => {
      const src = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Src Rejet Comp Transfer',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const dst = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Dst Rejet Comp Transfer',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const transfer = await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 4000,
        label: 'Transfert protégé',
        transferGroupId: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
      });

      const legs = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.transferGroupId, transfer.transferGroupId));
      assert.equal(legs.length, 2);

      // Vérification SQL / service
      for (const leg of legs) {
        await assert.rejects(
          () =>
            createLedgerCompensation(db, ctx.userA.id, {
              originalTransactionId: leg.id,
            }),
          (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
        );
      }

      // Vérification HTTP Express via createLedgerRouter (auth injectée de test pour User A uniquement dans le serveur éphémère)
      const app = express();
      app.use(express.json());
      app.use(
        '/api/ledger',
        createLedgerRouter((req: AuthRequest, _res, next) => {
          req.user = {
            uid: ctx.userA.uid,
            email: `sec-a@test.local`,
          } as DecodedIdToken;
          next();
        })
      );

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      try {
        for (const leg of legs) {
          const res = await fetch(`${baseUrl}/api/ledger/compensations`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ originalTransactionId: leg.id }),
          });
          assert.equal(res.status, 409);
          const json = (await res.json()) as { error?: string };
          assert.match(json.error ?? '', /transfert/i);
        }

        // Vérifie aussi que 1e20 est rejeté en HTTP 400 sans erreur 500 SQL
        const resOverflow = await fetch(`${baseUrl}/api/ledger/transactions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accountId: src.id,
            direction: 'CREDIT',
            entryKind: 'INCOME',
            amount: 1e20,
            label: 'Test overflow',
          }),
        });
        assert.equal(resOverflow.status, 400);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
      }

      const compensationsInDb = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            inArray(transactions.accountId, [Number(src.id), Number(dst.id)]),
            eq(transactions.entryKind, 'COMPENSATION')
          )
        );
      assert.equal(compensationsInDb.length, 0);
      assert.equal(await getAccountBalanceCents(Number(src.id)), 600000n);
      assert.equal(await getAccountBalanceCents(Number(dst.id)), 400000n);
    });

    it('refuse la compensation sur un compte archivé (409)', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Compte à archiver',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const tx = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 2000,
        label: 'Dépense avant archivage',
      });

      await db
        .update(financialAccounts)
        .set({ isArchived: true })
        .where(eq(financialAccounts.id, Number(acc.id)));

      await assert.rejects(
        () =>
          createLedgerCompensation(db, ctx.userA.id, {
            originalTransactionId: tx.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      assert.equal(await getAccountBalanceCents(Number(acc.id)), 800000n);
    });

    it('refuse la compensation en cas d’incohérence d’activityId entre le compte et l’écriture (409)', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'BUSINESS',
        businessSpaceId: ctx.userA.biz1Id,
        activityId: ctx.userA.biz1ActivityId,
        name: 'Compte Activité Biz1',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const tx = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 1000,
        label: 'Dépense rattachée activité',
      });

      // Simule une désynchronisation d'activityId sur le compte (ex: détachement d'activité)
      await db
        .update(financialAccounts)
        .set({ activityId: null })
        .where(eq(financialAccounts.id, Number(acc.id)));

      await assert.rejects(
        () =>
          createLedgerCompensation(db, ctx.userA.id, {
            originalTransactionId: tx.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('refuse une double compensation séquentielle (409) et concurrente (1 seule ligne créée)', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Compte Double Concurrence',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const expenseSeq = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 1500,
        label: 'Dépense séquentielle',
      });

      await createLedgerCompensation(db, ctx.userA.id, {
        originalTransactionId: expenseSeq.id,
      });
      await assert.rejects(
        () =>
          createLedgerCompensation(db, ctx.userA.id, {
            originalTransactionId: expenseSeq.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      const expenseConc = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 4000,
        label: 'Dépense concurrente',
      });

      const results = await Promise.allSettled([
        createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: expenseConc.id,
        }),
        createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: expenseConc.id,
        }),
      ]);

      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(rejected.length, 1);
      assert.ok(
        rejected[0].reason instanceof LedgerHttpError &&
          rejected[0].reason.statusCode === 409
      );

      const reversals = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.reversalOfId, Number(expenseConc.id)));
      assert.equal(reversals.length, 1);
      assert.equal(await getAccountBalanceCents(Number(acc.id)), 1000000n);
    });

    it('refuse la compensation d’une écriture appartenant à User B (404)', async () => {
      const [userBTx] = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.userId, ctx.userB.id))
        .limit(1);
      assert.ok(userBTx);

      await assert.rejects(
        () =>
          createLedgerCompensation(db, ctx.userA.id, {
            originalTransactionId: userBTx.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );
    });
  });

  describe('5. Concurrence croisée sur PostgreSQL réel (P0 : Compensation / Transfert / Transactions)', () => {
    it('Scénario 1a : Compensation d’un CREDIT concurrente avec un Transfert sortant (Promise.allSettled, aucun solde négatif)', async () => {
      const source = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Src Comp vs Transfer',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 0,
      });
      const target = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Dst Comp vs Transfer',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const credit = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: source.id,
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 10000,
        label: 'Recette unique 10000',
      });

      const results = await Promise.allSettled([
        createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: credit.id,
        }),
        createLedgerTransfer(db, ctx.userA.id, {
          sourceAccountId: source.id,
          targetAccountId: target.id,
          amount: 8000,
          label: 'Transfert concurrent 8000',
          transferGroupId: crypto.randomUUID(),
          occurredAt: new Date().toISOString(),
        }),
      ]);

      const compOk = results[0].status === 'fulfilled';
      const transferOk = results[1].status === 'fulfilled';

      // Exactement l'une des deux opérations doit réussir et l'autre être rejetée en 409
      assert.notEqual(compOk, transferOk);

      const rejected = results.find((r) => r.status === 'rejected');
      assert.ok(
        rejected &&
          rejected.status === 'rejected' &&
          rejected.reason instanceof LedgerHttpError &&
          rejected.reason.statusCode === 409
      );

      const srcBal = await getAccountBalanceCents(Number(source.id));
      const dstBal = await getAccountBalanceCents(Number(target.id));
      assert.ok(srcBal >= 0n, `Solde négatif détecté : ${srcBal}`);

      if (compOk) {
        assert.equal(srcBal, 0n);
        assert.equal(dstBal, 0n);
      } else {
        assert.equal(srcBal, 200000n);
        assert.equal(dstBal, 800000n);
      }
    });

    it('Scénario 1b : Verrouillage FOR UPDATE prouvé dans les deux ordres déterministes (Transfert bloque Compensation et inversement)', async () => {
      // Ordre A : Transfert verrouille le compte -> Compensation attend sur le verrou PG -> échoue en 409
      {
        const src = await createLedgerAccount(db, ctx.userA.id, {
          spaceType: 'PERSONAL',
          name: 'Ordre A Src',
          accountKind: 'CASH',
          currency: 'XOF',
          openingBalance: 0,
        });
        const dst = await createLedgerAccount(db, ctx.userA.id, {
          spaceType: 'PERSONAL',
          name: 'Ordre A Dst',
          accountKind: 'BANK',
          currency: 'XOF',
          openingBalance: 0,
        });
        const credit = await createLedgerTransaction(db, ctx.userA.id, {
          accountId: src.id,
          direction: 'CREDIT',
          entryKind: 'INCOME',
          amount: 10000,
          label: 'Recette Ordre A',
        });

        const lockAcquired = createDeferred();
        const releaseTx1 = createDeferred();
        let compFinishedBeforeUnlock = false;

        const txTransfer = createLedgerTransfer(
          db,
          ctx.userA.id,
          {
            sourceAccountId: src.id,
            targetAccountId: dst.id,
            amount: 8000,
            transferGroupId: crypto.randomUUID(),
            occurredAt: new Date().toISOString(),
          },
          {
            afterAccountLock: async () => {
              lockAcquired.resolve();
              await releaseTx1.promise;
            },
          }
        );

        await lockAcquired.promise;

        const txComp = createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: credit.id,
        }).finally(() => {
          compFinishedBeforeUnlock = true;
        });

        await new Promise((r) => setTimeout(r, 80));
        assert.equal(
          compFinishedBeforeUnlock,
          false,
          'La compensation aurait dû rester bloquée par PostgreSQL FOR UPDATE'
        );

        releaseTx1.resolve();
        await txTransfer;

        await assert.rejects(
          () => txComp,
          (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
        );
        assert.equal(await getAccountBalanceCents(Number(src.id)), 200000n);
        assert.equal(await getAccountBalanceCents(Number(dst.id)), 800000n);
      }

      // Ordre B : Compensation verrouille le compte -> Transfert attend sur le verrou PG -> échoue en 409
      {
        const src = await createLedgerAccount(db, ctx.userA.id, {
          spaceType: 'PERSONAL',
          name: 'Ordre B Src',
          accountKind: 'CASH',
          currency: 'XOF',
          openingBalance: 0,
        });
        const dst = await createLedgerAccount(db, ctx.userA.id, {
          spaceType: 'PERSONAL',
          name: 'Ordre B Dst',
          accountKind: 'BANK',
          currency: 'XOF',
          openingBalance: 0,
        });
        const credit = await createLedgerTransaction(db, ctx.userA.id, {
          accountId: src.id,
          direction: 'CREDIT',
          entryKind: 'INCOME',
          amount: 10000,
          label: 'Recette Ordre B',
        });

        const lockAcquired = createDeferred();
        const releaseTx1 = createDeferred();
        let transferFinishedBeforeUnlock = false;

        const txComp = createLedgerCompensation(
          db,
          ctx.userA.id,
          { originalTransactionId: credit.id },
          {
            afterAccountLock: async () => {
              lockAcquired.resolve();
              await releaseTx1.promise;
            },
          }
        );

        await lockAcquired.promise;

        const txTransfer = createLedgerTransfer(db, ctx.userA.id, {
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 8000,
          transferGroupId: crypto.randomUUID(),
          occurredAt: new Date().toISOString(),
        }).finally(() => {
          transferFinishedBeforeUnlock = true;
        });

        await new Promise((r) => setTimeout(r, 80));
        assert.equal(
          transferFinishedBeforeUnlock,
          false,
          'Le transfert aurait dû rester bloqué par PostgreSQL FOR UPDATE'
        );

        releaseTx1.resolve();
        await txComp;

        await assert.rejects(
          () => txTransfer,
          (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
        );
        assert.equal(await getAccountBalanceCents(Number(src.id)), 0n);
        assert.equal(await getAccountBalanceCents(Number(dst.id)), 0n);
      }
    });

    it('Scénario 2 : Compensation d’un CREDIT concurrente avec une dépense EXPENSE (sérialisation et cohérence exacte en base)', async () => {
      // Cas 2a : solde initial 5000 + INCOME 10000 = 15000 -> EXPENSE 4000 + COMPENSATION(10000) -> toujours 1000 quel que soit l'ordre
      const accEnough = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Comp vs Expense Suffisant',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 5000,
      });
      const creditA = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: accEnough.id,
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 10000,
        label: 'Recette 10000',
      });

      const [rCompA, rExpA] = await Promise.allSettled([
        createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: creditA.id,
        }),
        createLedgerTransaction(db, ctx.userA.id, {
          accountId: accEnough.id,
          direction: 'DEBIT',
          entryKind: 'EXPENSE',
          amount: 4000,
          label: 'Dépense concurrente 4000',
        }),
      ]);
      assert.equal(rCompA.status, 'fulfilled');
      assert.equal(rExpA.status, 'fulfilled');
      assert.equal(await getAccountBalanceCents(Number(accEnough.id)), 100000n);

      // Cas 2b : solde 0 + INCOME 10000 -> si EXPENSE 4000 passe en premier, la COMPENSATION doit être bloquée en 409
      const accTight = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Comp vs Expense Limite',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 0,
      });
      const creditB = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: accTight.id,
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 10000,
        label: 'Recette unique 10000',
      });

      const [rCompB, rExpB] = await Promise.allSettled([
        createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: creditB.id,
        }),
        createLedgerTransaction(db, ctx.userA.id, {
          accountId: accTight.id,
          direction: 'DEBIT',
          entryKind: 'EXPENSE',
          amount: 4000,
          label: 'Dépense concurrente 4000',
        }),
      ]);
      assert.equal(rExpB.status, 'fulfilled');
      const balTight = await getAccountBalanceCents(Number(accTight.id));
      if (rCompB.status === 'rejected') {
        assert.ok(
          rCompB.reason instanceof LedgerHttpError && rCompB.reason.statusCode === 409
        );
        assert.equal(balTight, 600000n);
      } else {
        // Si la compensation a obtenu le verrou avant EXPENSE (EXPENSE manuel autorise le découvert par conception actuelle)
        assert.equal(balTight, -400000n);
      }
    });

    it('Scénario 3 : Compensation d’un CREDIT concurrente avec une transaction entrante INCOME', async () => {
      const acc = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'Comp vs Income',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 0,
      });
      const credit1 = await createLedgerTransaction(db, ctx.userA.id, {
        accountId: acc.id,
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 10000,
        label: 'Recette à annuler',
      });

      const [rComp, rInc] = await Promise.allSettled([
        createLedgerCompensation(db, ctx.userA.id, {
          originalTransactionId: credit1.id,
        }),
        createLedgerTransaction(db, ctx.userA.id, {
          accountId: acc.id,
          direction: 'CREDIT',
          entryKind: 'INCOME',
          amount: 5000,
          label: 'Nouvelle recette concurrente',
        }),
      ]);

      assert.equal(rComp.status, 'fulfilled');
      assert.equal(rInc.status, 'fulfilled');
      assert.equal(await getAccountBalanceCents(Number(acc.id)), 500000n);
    });
  });

  describe('6. Vérification de l’index unique partiel uq_transactions_reversal_of_id sur public.transactions', () => {
    it('vérifie la présence, l’unicité, le prédicat et le rejet 23505 (dans une transaction ROLLBACK)', async () => {
      const pool = createPool();
      const client = await pool.connect();

      try {
        const activeIdx = await client.query(
          "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'transactions' AND indexname = 'uq_transactions_reversal_of_id'"
        );
        assert.equal(activeIdx.rows.length, 1);

        const idxMeta = await client.query(
          "SELECT ix.indisunique, ix.indisvalid, pg_get_expr(ix.indpred, ix.indrelid) AS predicate FROM pg_class t JOIN pg_index ix ON t.oid = ix.indrelid JOIN pg_class i ON i.oid = ix.indexrelid WHERE t.relname = 'transactions' AND i.relname = 'uq_transactions_reversal_of_id'"
        );
        assert.equal(idxMeta.rows.length, 1);
        assert.equal(idxMeta.rows[0].indisunique, true);
        assert.equal(idxMeta.rows[0].indisvalid, true);
        assert.equal(idxMeta.rows[0].predicate, '(reversal_of_id IS NOT NULL)');

        await client.query('BEGIN');
        try {
          const u = await client.query(
            "INSERT INTO public.users (uid, email, full_name) VALUES ('test-idx-uid', 'idx@test.local', 'Test Idx') RETURNING id"
          );
          const testUserId = Number(u.rows[0].id);

          // Contexte applicatif transactionnel local requis par fn_allocate_document_reference
          await client.query(
            "SELECT pg_catalog.set_config('nkawari.auth_user_id', $1, true)",
            [String(testUserId)]
          );

          const ps = await client.query(
            "INSERT INTO public.personal_spaces (user_id, label, primary_currency) VALUES ($1, 'Idx Perso', 'XOF') RETURNING id",
            [testUserId]
          );
          const personalSpaceId = Number(ps.rows[0].id);

          const acc = await client.query(
            "INSERT INTO public.financial_accounts (user_id, space_type, scope_id, personal_space_id, name, account_kind, currency) VALUES ($1, 'PERSONAL', $2, $2, 'Idx Acc', 'CASH', 'XOF') RETURNING id",
            [testUserId, personalSpaceId]
          );
          const accountId = Number(acc.rows[0].id);

          const nowRes = await client.query('SELECT now() AS tx_now');
          const txNow = nowRes.rows[0].tx_now;

          const allocRef = async (): Promise<string> => {
            const refRes = await client.query(
              "SELECT public.fn_allocate_document_reference($1::integer, 'PERSONAL'::text, $2::integer, 'NW'::text, $3::timestamptz) AS reference",
              [testUserId, personalSpaceId, txNow]
            );
            return String(refRes.rows[0].reference);
          };

          const refNull1 = await allocRef();
          const refNull2 = await allocRef();
          const refOrig = await allocRef();
          const refComp1 = await allocRef();
          const refComp2 = await allocRef();

          // Plusieurs NULL sont autorisés sur reversal_of_id (écritures normales conformes POST_PHASE2)
          await client.query(
            "INSERT INTO public.transactions (user_id, account_id, space_type, scope_id, personal_space_id, direction, entry_kind, amount, currency, category, label, reference_code, reversal_of_id, occurred_at) VALUES ($1, $2, 'PERSONAL', $3, $3, 'CREDIT', 'INCOME', 100.00, 'XOF', 'Test', 'Null 1', $4, NULL, $6), ($1, $2, 'PERSONAL', $3, $3, 'CREDIT', 'INCOME', 200.00, 'XOF', 'Test', 'Null 2', $5, NULL, $6)",
            [testUserId, accountId, personalSpaceId, refNull1, refNull2, txNow]
          );

          const orig = await client.query(
            "INSERT INTO public.transactions (user_id, account_id, space_type, scope_id, personal_space_id, direction, entry_kind, amount, currency, category, label, reference_code, reversal_of_id, occurred_at) VALUES ($1, $2, 'PERSONAL', $3, $3, 'DEBIT', 'EXPENSE', 50.00, 'XOF', 'Test', 'Orig', $4, NULL, $5) RETURNING id",
            [testUserId, accountId, personalSpaceId, refOrig, txNow]
          );

          await client.query(
            "INSERT INTO public.transactions (user_id, account_id, space_type, scope_id, personal_space_id, direction, entry_kind, amount, currency, category, label, reference_code, reversal_of_id, occurred_at) VALUES ($1, $2, 'PERSONAL', $3, $3, 'CREDIT', 'COMPENSATION', 50.00, 'XOF', 'Correction', 'Comp 1', $4, $5, $6)",
            [testUserId, accountId, personalSpaceId, refComp1, orig.rows[0].id, txNow]
          );

          await client.query('SAVEPOINT sp_dup');
          await assert.rejects(
            () =>
              client.query(
                "INSERT INTO public.transactions (user_id, account_id, space_type, scope_id, personal_space_id, direction, entry_kind, amount, currency, category, label, reference_code, reversal_of_id, occurred_at) VALUES ($1, $2, 'PERSONAL', $3, $3, 'CREDIT', 'COMPENSATION', 50.00, 'XOF', 'Correction', 'Comp 2', $4, $5, $6)",
                [testUserId, accountId, personalSpaceId, refComp2, orig.rows[0].id, txNow]
              ),
            (err: unknown) =>
              typeof err === 'object' &&
              err !== null &&
              'code' in err &&
              (err as { code?: unknown }).code === '23505' &&
              'constraint' in err &&
              (err as { constraint?: unknown }).constraint ===
                'uq_transactions_reversal_of_id'
          );
          await client.query('ROLLBACK TO SAVEPOINT sp_dup');
        } finally {
          await client.query('ROLLBACK');
        }
      } finally {
        client.release();
      }
    });
  });

  describe('7. Idempotence réelle des transferts sur PostgreSQL 18.7 (Lot 2.3-C.1)', () => {
    it('rejoue idempotemment après réponse perdue sans consommer document_counters ni dupliquer transfers/transactions', async () => {
      const src = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Idem Source',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 50000,
      });
      const dst = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Idem Target',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const stableGroupId = crypto.randomUUID();
      const stableOccurredAt = new Date().toISOString();

      const first = await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 35000,
        label: 'Rejeu PG réel',
        transferGroupId: stableGroupId,
        occurredAt: stableOccurredAt,
      });

      const countersAfterFirst = await db
        .select({
          docType: documentCounters.docType,
          lastValue: documentCounters.lastValue,
        })
        .from(documentCounters)
        .where(
          and(
            eq(documentCounters.userId, ctx.userA.id),
            eq(documentCounters.spaceType, 'PERSONAL'),
            eq(documentCounters.scopeId, ctx.userA.personalSpaceId)
          )
        );

      // Rejeu exact même alors que le solde disponible restant (15 000) < montant initial (35 000)
      const replay = await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 35000,
        label: 'Rejeu PG réel',
        transferGroupId: stableGroupId,
        occurredAt: stableOccurredAt,
      });

      assert.deepEqual(replay, first);

      const countersAfterReplay = await db
        .select({
          docType: documentCounters.docType,
          lastValue: documentCounters.lastValue,
        })
        .from(documentCounters)
        .where(
          and(
            eq(documentCounters.userId, ctx.userA.id),
            eq(documentCounters.spaceType, 'PERSONAL'),
            eq(documentCounters.scopeId, ctx.userA.personalSpaceId)
          )
        );
      assert.deepEqual(countersAfterReplay, countersAfterFirst);

      const parentRows = await db
        .select({ id: transfers.id })
        .from(transfers)
        .where(eq(transfers.transferGroupId, stableGroupId));
      assert.equal(parentRows.length, 1);

      const legRows = await db
        .select({ id: transactions.id, direction: transactions.direction })
        .from(transactions)
        .where(eq(transactions.transferGroupId, stableGroupId));
      assert.equal(legRows.length, 2);
      assert.equal(await getAccountBalanceCents(Number(src.id)), 1500000n);
      assert.equal(await getAccountBalanceCents(Number(dst.id)), 4500000n);
    });

    it('sérialise deux appels strictement concurrents portant la même clé transferGroupId via pg_advisory_xact_lock', async () => {
      const src = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Conc Idem Src',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 40000,
      });
      const dst = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Conc Idem Dst',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const sharedKey = crypto.randomUUID();
      const sharedOccurredAt = new Date().toISOString();

      const results = await Promise.allSettled([
        createLedgerTransfer(db, ctx.userA.id, {
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 12000,
          label: 'Concurrence même clé',
          transferGroupId: sharedKey,
          occurredAt: sharedOccurredAt,
        }),
        createLedgerTransfer(db, ctx.userA.id, {
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 12000,
          label: 'Concurrence même clé',
          transferGroupId: sharedKey,
          occurredAt: sharedOccurredAt,
        }),
      ]);

      assert.equal(results[0].status, 'fulfilled');
      assert.equal(results[1].status, 'fulfilled');
      if (results[0].status === 'fulfilled' && results[1].status === 'fulfilled') {
        assert.deepEqual(results[0].value, results[1].value);
      }

      const parentRows = await db
        .select({ id: transfers.id })
        .from(transfers)
        .where(eq(transfers.transferGroupId, sharedKey));
      assert.equal(parentRows.length, 1);

      const legRows = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.transferGroupId, sharedKey));
      assert.equal(legRows.length, 2);
      assert.equal(await getAccountBalanceCents(Number(src.id)), 2800000n);
      assert.equal(await getAccountBalanceCents(Number(dst.id)), 1200000n);
    });

    it('rejette en 409 sans divulgation : même clé + montant/comptes différents, ou clé d’un autre utilisateur', async () => {
      const acc1 = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Conflict Acc1',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 60000,
      });
      const acc2 = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Conflict Acc2',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });
      const acc3 = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Conflict Acc3',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const userAKey = crypto.randomUUID();
      const userAOccurredAt = new Date().toISOString();
      await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: acc1.id,
        targetAccountId: acc2.id,
        amount: 10000,
        label: 'Initial A',
        transferGroupId: userAKey,
        occurredAt: userAOccurredAt,
      });

      // Même clé, montant différent -> 409
      await assert.rejects(
        () =>
          createLedgerTransfer(db, ctx.userA.id, {
            sourceAccountId: acc1.id,
            targetAccountId: acc2.id,
            amount: 15000,
            label: 'Initial A',
            transferGroupId: userAKey,
            occurredAt: userAOccurredAt,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      // Même clé, comptes différents -> 409
      await assert.rejects(
        () =>
          createLedgerTransfer(db, ctx.userA.id, {
            sourceAccountId: acc1.id,
            targetAccountId: acc3.id,
            amount: 10000,
            label: 'Initial A',
            transferGroupId: userAKey,
            occurredAt: userAOccurredAt,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      // Même clé utilisée par User B -> 409 sans fuite sur le transfert de User A
      const accB2 = await createLedgerAccount(db, ctx.userB.id, {
        spaceType: 'PERSONAL',
        personalSpaceId: ctx.userB.personalSpaceId,
        name: 'PG Conflict B2',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      await assert.rejects(
        () =>
          createLedgerTransfer(db, ctx.userB.id, {
            sourceAccountId: ctx.userB.personalAccId,
            targetAccountId: accB2.id,
            amount: 10000,
            label: 'Initial A',
            transferGroupId: userAKey,
            occurredAt: userAOccurredAt,
          }),
        (err: unknown) =>
          err instanceof LedgerHttpError &&
          err.statusCode === 409 &&
          !/Initial A|acc1|acc2/i.test(err.message)
      );
    });

    it('libère la clé si la transaction rollback avant commit et respecte le trigger DEFERRABLE fn_verify_transfer_two_legs', async () => {
      const src = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Rollback Idem Src',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 25000,
      });
      const dst = await createLedgerAccount(db, ctx.userA.id, {
        spaceType: 'PERSONAL',
        name: 'PG Rollback Idem Dst',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const key = crypto.randomUUID();
      const occurredAt = new Date().toISOString();

      await assert.rejects(
        () =>
          createLedgerTransfer(
            db,
            ctx.userA.id,
            {
              sourceAccountId: src.id,
              targetAccountId: dst.id,
              amount: 5000,
              label: 'Rollback avant commit',
              transferGroupId: key,
              occurredAt,
            },
            {
              afterAccountLock: () => {
                throw new Error('Panne simulée avant commit');
              },
            }
          ),
        /Panne simulée avant commit/
      );

      // Aucun transfert ni jambe persisté ; le trigger DEFERRABLE n'a pas été violé ; la clé peut réussir ensuite
      const committed = await createLedgerTransfer(db, ctx.userA.id, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 5000,
        label: 'Rollback avant commit',
        transferGroupId: key,
        occurredAt,
      });
      assert.equal(committed.transferGroupId, key);

      const anomalyCount = await db.execute(
        sql`SELECT COUNT(*)::int AS cnt FROM public.transfers t WHERE t.transfer_group_id = ${key}::uuid AND (SELECT COUNT(*) FROM public.transactions tx WHERE tx.transfer_id = t.id) <> 2`
      );
      const cnt = Number(
        (anomalyCount as { rows?: Array<{ cnt?: number }> }).rows?.[0]?.cnt ?? 0
      );
      assert.equal(cnt, 0);
    });
  });
});

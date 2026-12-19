/// <reference types="node" />
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import express from 'express';
import { type DatabaseTransaction } from '../../../../db/index.ts';
import type { AuthRequest } from '../../../../middleware/auth.ts';
import { AuthenticatedLedgerRepository } from '../../../../repositories/ledger.repository.ts';
import { ApiService } from '../../../../services/api.service.ts';
import { createLedgerRouter } from '../ledger.router.ts';
import {
  createLedgerAccount,
  createLedgerTransaction,
  createLedgerTransfer,
  decimalStringToCents,
  LedgerHttpError,
  type LedgerDatabase,
} from '../ledger.service.ts';

interface SimAccount {
  id: number;
  userId: number;
  spaceType: 'PERSONAL' | 'BUSINESS';
  scopeId: number;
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

interface SimTransfer {
  id: number;
  userId: number;
  sourceSpaceType: 'PERSONAL' | 'BUSINESS';
  sourceScopeId: number;
  sourcePersonalSpaceId: number | null;
  sourceBusinessSpaceId: number | null;
  sourceAccountId: number;
  targetAccountId: number;
  transferGroupId: string;
  referenceCode: string;
  amount: string;
  currency: string;
  label: string;
  occurredAt: Date;
  createdAt: Date;
}

interface SimTransaction {
  id: number;
  userId: number;
  accountId: number;
  spaceType: 'PERSONAL' | 'BUSINESS';
  scopeId: number;
  personalSpaceId: number | null;
  businessSpaceId: number | null;
  activityId: number | null;
  direction: string;
  entryKind: string;
  amount: string;
  currency: string;
  category: string;
  label: string;
  channel: string;
  status: string;
  referenceCode: string | null;
  transferId: number | null;
  transferGroupId: string | null;
  reversalOfId: number | null;
  occurredAt: Date;
  createdAt: Date;
}

interface SimDocumentCounter {
  userId: number;
  spaceType: string;
  scopeId: number;
  docType: string;
  year: number;
  lastValue: number;
}

function createIdempotencyTestDb(options?: {
  corruptReplayOnKey?: string;
  onAdvisoryLockAcquired?: (key: string) => Promise<void> | void;
  onTransferRpcError?: () => unknown;
}) {
  const pgDialect = new PgDialect();
  const state = {
    nextAccountId: 1,
    nextTransferId: 1,
    nextTransactionId: 1,
    personalSpaces: [
      { id: 1, userId: 10, label: 'Perso A', primaryCurrency: 'XOF' },
      { id: 2, userId: 20, label: 'Perso B', primaryCurrency: 'XOF' },
    ],
    businessSpaces: [
      { id: 11, userId: 10, name: 'Biz A1', primaryCurrency: 'XOF' },
    ],
    activities: [{ id: 101, businessSpaceId: 11, code: 'ACT-01', name: 'Act A1' }],
    financialAccounts: [] as SimAccount[],
    documentCounters: [] as SimDocumentCounter[],
    transfers: [] as SimTransfer[],
    transactions: [] as SimTransaction[],
  };

  let counterIncrements = 0;
  let balanceChecks = 0;
  const accountLocks = new Map<number, Promise<void>>();
  const advisoryLocks = new Map<string, Promise<void>>();

  async function acquireAdvisoryLock(
    txHeld: Map<string, () => void>,
    key: string
  ) {
    if (txHeld.has(key)) return;
    while (advisoryLocks.has(key)) {
      await advisoryLocks.get(key);
    }
    let release!: () => void;
    const p = new Promise<void>((res) => {
      release = res;
    });
    advisoryLocks.set(key, p);
    txHeld.set(key, () => {
      if (advisoryLocks.get(key) === p) advisoryLocks.delete(key);
      release();
    });
    if (options?.onAdvisoryLockAcquired) {
      await options.onAdvisoryLockAcquired(key);
    }
  }

  async function acquireAccountLocks(
    txHeld: Map<number, () => void>,
    accountIds: number[]
  ) {
    for (const accId of [...new Set(accountIds)].sort((a, b) => a - b)) {
      if (txHeld.has(accId)) continue;
      while (accountLocks.has(accId)) {
        await accountLocks.get(accId);
      }
      let release!: () => void;
      const p = new Promise<void>((res) => {
        release = res;
      });
      accountLocks.set(accId, p);
      txHeld.set(accId, () => {
        if (accountLocks.get(accId) === p) accountLocks.delete(accId);
        release();
      });
    }
  }

  function allocateRef(
    userId: number,
    spaceType: string,
    scopeId: number,
    docType: 'NW' | 'TRF',
    occurredAtIso: string
  ): string {
    const year = new Date(occurredAtIso).getUTCFullYear();
    let counter = state.documentCounters.find(
      (c) =>
        c.userId === userId &&
        c.spaceType === spaceType &&
        c.scopeId === scopeId &&
        c.docType === docType &&
        c.year === year
    );
    if (!counter) {
      counter = { userId, spaceType, scopeId, docType, year, lastValue: 0 };
      state.documentCounters.push(counter);
    }
    counter.lastValue += 1;
    counterIncrements += 1;
    return `${docType}-${year}-${String(counter.lastValue).padStart(6, '0')}`;
  }

  function makeSelectChain(
    fields: Record<string, unknown> | undefined,
    txHeld: Map<number, () => void> | null
  ) {
    let targetTable = '';
    let compiledWhere: { sql: string; params: unknown[] } | null = null;
    let hasForUpdate = false;
    let limitNum: number | undefined;

    const chain = {
      from(table: unknown) {
        const sym = Object.getOwnPropertySymbols(table as object).find((s) =>
          String(s).includes('Name')
        );
        targetTable = sym ? String((table as Record<symbol, unknown>)[sym]) : '';
        return chain;
      },
      innerJoin() {
        return chain;
      },
      where(cond: SQL | undefined) {
        if (cond) compiledWhere = pgDialect.sqlToQuery(cond);
        return chain;
      },
      orderBy() {
        return chain;
      },
      for(mode: string) {
        if (mode === 'update') hasForUpdate = true;
        return chain;
      },
      limit(n: number) {
        limitNum = n;
        return chain;
      },
      async execute(): Promise<unknown[]> {
        if (targetTable === 'personal_spaces') {
          const uid = Number(compiledWhere?.params[0]);
          const rows = state.personalSpaces.filter((p) => p.userId === uid);
          return limitNum ? rows.slice(0, limitNum) : rows;
        }
        if (targetTable === 'financial_accounts') {
          const params = compiledWhere?.params ?? [];
          let rows = [...state.financialAccounts];
          if (params.length >= 2) {
            const ids = params.slice(0, -1).map(Number);
            const uid = Number(params[params.length - 1]);
            rows = rows.filter((a) => ids.includes(a.id) && a.userId === uid);
          } else if (params.length === 1) {
            rows = rows.filter((a) => a.userId === Number(params[0]));
          }
          if (hasForUpdate && txHeld) {
            await acquireAccountLocks(
              txHeld,
              rows.map((r) => r.id)
            );
          }
          return limitNum ? rows.slice(0, limitNum) : rows;
        }
        if (targetTable === 'transactions') {
          if (fields && 'balance' in fields) {
            const params = compiledWhere?.params ?? [];
            const accId = Number(params[0]);
            const uid = Number(params[1]);
            let sum = 0n;
            for (const tx of state.transactions) {
              if (tx.accountId === accId && tx.userId === uid && tx.status === 'VALIDATED') {
                const c = decimalStringToCents(tx.amount);
                sum += tx.direction === 'CREDIT' ? c : -c;
              }
            }
            const abs = sum < 0n ? -sum : sum;
            return [
              {
                balance: `${sum < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`,
              },
            ];
          }
          return [...state.transactions];
        }
        return [];
      },
      then<TResult1 = unknown[], TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ) {
        return chain.execute().then(onfulfilled, onrejected);
      },
    };
    return chain;
  }

  function makeInsertChain(
    table: unknown,
    txJournal: {
      addedAccountIds: number[];
      addedTransactionIds: number[];
      addedTransferIds: number[];
    }
  ) {
    const sym = Object.getOwnPropertySymbols(table as object).find((s) =>
      String(s).includes('Name')
    );
    const tableName = sym ? String((table as Record<symbol, unknown>)[sym]) : '';
    return {
      values(vals: Record<string, unknown>) {
        async function run() {
          if (tableName === 'financial_accounts') {
            const acc: SimAccount = {
              id: state.nextAccountId++,
              userId: Number(vals.userId),
              spaceType: vals.spaceType as 'PERSONAL' | 'BUSINESS',
              scopeId: Number(vals.scopeId),
              personalSpaceId:
                vals.personalSpaceId === null ? null : Number(vals.personalSpaceId),
              businessSpaceId:
                vals.businessSpaceId === null ? null : Number(vals.businessSpaceId),
              activityId: vals.activityId === null ? null : Number(vals.activityId),
              name: String(vals.name),
              accountKind: String(vals.accountKind),
              providerName: (vals.providerName as string | null) ?? null,
              currency: String(vals.currency),
              isArchived: false,
              createdAt: new Date(),
            };
            state.financialAccounts.push(acc);
            txJournal.addedAccountIds.push(acc.id);
            return [{ ...acc }];
          }
          if (tableName === 'transactions') {
            const row: SimTransaction = {
              id: state.nextTransactionId++,
              userId: Number(vals.userId),
              accountId: Number(vals.accountId),
              spaceType: vals.spaceType as 'PERSONAL' | 'BUSINESS',
              scopeId: Number(vals.scopeId),
              personalSpaceId:
                vals.personalSpaceId === null ? null : Number(vals.personalSpaceId),
              businessSpaceId:
                vals.businessSpaceId === null ? null : Number(vals.businessSpaceId),
              activityId: vals.activityId === null ? null : Number(vals.activityId),
              direction: String(vals.direction),
              entryKind: String(vals.entryKind),
              amount: String(vals.amount),
              currency: String(vals.currency),
              category: String(vals.category),
              label: String(vals.label),
              channel: String(vals.channel ?? 'MANUAL'),
              status: String(vals.status ?? 'VALIDATED'),
              referenceCode: (vals.referenceCode as string | null) ?? null,
              transferId: null,
              transferGroupId: null,
              reversalOfId: null,
              occurredAt:
                vals.occurredAt instanceof Date ? vals.occurredAt : new Date(),
              createdAt: new Date(),
            };
            state.transactions.push(row);
            txJournal.addedTransactionIds.push(row.id);
            return [{ ...row }];
          }
          return [];
        }
        return {
          returning() {
            return run();
          },
          then<T1 = unknown[], T2 = never>(
            onfulfilled?: ((v: unknown[]) => T1 | PromiseLike<T1>) | null,
            onrejected?: ((r: unknown) => T2 | PromiseLike<T2>) | null
          ) {
            return run().then(onfulfilled, onrejected);
          },
        };
      },
    };
  }

  const database = {
    select(fields?: Record<string, unknown>) {
      return makeSelectChain(fields, null);
    },
    async transaction<T>(
      callback: (tx: DatabaseTransaction) => Promise<T>
    ): Promise<T> {
      const heldAccountLocks = new Map<number, () => void>();
      const heldAdvisoryLocks = new Map<string, () => void>();
      const countersSnapshot = state.documentCounters.map((c) => ({
        ref: c,
        lastValue: c.lastValue,
      }));
      const txJournal = {
        addedAccountIds: [] as number[],
        addedTransactionIds: [] as number[],
        addedTransferIds: [] as number[],
      };
      let activeAuthUserId: string | null = null;

      const txMock = {
        async execute(query: SQL) {
          const compiled = pgDialect.sqlToQuery(query);
          if (/pg_catalog\.set_config/i.test(compiled.sql)) {
            activeAuthUserId = String(compiled.params[0] ?? '');
            return { rows: [{ set_config: activeAuthUserId }] };
          }
          if (/public\.fn_allocate_document_reference/i.test(compiled.sql)) {
            const ref = allocateRef(
              Number(compiled.params[0]),
              String(compiled.params[1]),
              Number(compiled.params[2]),
              'NW',
              String(compiled.params[3])
            );
            return { rows: [{ reference: ref }] };
          }
          if (/public\.fn_create_transfer_atomic/i.test(compiled.sql)) {
            if (options?.onTransferRpcError) {
              const injected = options.onTransferRpcError();
              if (injected) {
                throw injected;
              }
            }
            const pUserId = Number(compiled.params[0]);
            const pSourceId = Number(compiled.params[1]);
            const pTargetId = Number(compiled.params[2]);
            const pAmount = String(compiled.params[3]);
            const pLabel = String(compiled.params[4] ?? '');
            const pGroupId = String(compiled.params[5] ?? '').toLowerCase();
            const pOccurredAt = String(compiled.params[6] ?? '');
            const occurredDate = new Date(pOccurredAt);
            const cleanLabel = pLabel.trim() || 'Transfert interne entre comptes';

            if (!activeAuthUserId || Number(activeAuthUserId) !== pUserId) {
              throw new Error('Failed query: fn_create_transfer_atomic', {
                cause: { code: '42501', message: 'Contexte auth discordant' },
              });
            }

            await acquireAdvisoryLock(heldAdvisoryLocks, pGroupId);

            const existing = state.transfers.find(
              (tr) => tr.transferGroupId.toLowerCase() === pGroupId
            );
            if (existing) {
              if (existing.userId !== pUserId) {
                throw new Error('Failed query: fn_create_transfer_atomic', {
                  cause: {
                    code: '23505',
                    constraint: 'uq_transfers_transfer_group_id',
                    table: 'transfers',
                    message: 'Conflit idempotence',
                  },
                });
              }
              if (
                existing.sourceAccountId !== pSourceId ||
                existing.targetAccountId !== pTargetId ||
                existing.amount !== pAmount ||
                existing.label !== cleanLabel ||
                existing.occurredAt.getTime() !== occurredDate.getTime()
              ) {
                throw new Error('Failed query: fn_create_transfer_atomic', {
                  cause: {
                    code: '23505',
                    constraint: 'uq_transfers_transfer_group_id',
                    table: 'transfers',
                    message: 'Paramètres incompatibles avec le transfert existant',
                  },
                });
              }

              if (options?.corruptReplayOnKey === pGroupId) {
                throw new Error('Failed query: fn_create_transfer_atomic', {
                  cause: {
                    code: 'XX001',
                    table: 'transactions',
                    constraint: 'chk_transactions_reference_strict',
                    message:
                      'Anomalie interne lors du rejeu du transfert : écritures manquantes dans public.transactions',
                  },
                });
              }

              const legs = state.transactions.filter(
                (t) => t.transferGroupId?.toLowerCase() === pGroupId
              );
              const debitLeg = legs.find((t) => t.direction === 'DEBIT');
              const creditLeg = legs.find((t) => t.direction === 'CREDIT');
              if (
                legs.length !== 2 ||
                !debitLeg ||
                !creditLeg ||
                !debitLeg.referenceCode ||
                !creditLeg.referenceCode
              ) {
                throw new Error('Failed query: fn_create_transfer_atomic', {
                  cause: {
                    code: 'XX001',
                    table: 'transactions',
                    message: 'Anomalie interne lors du rejeu du transfert',
                  },
                });
              }

              return {
                rows: [
                  {
                    transfer_id: existing.id,
                    transfer_group_id: existing.transferGroupId,
                    transfer_reference: existing.referenceCode,
                    debit_reference_code: debitLeg.referenceCode,
                    credit_reference_code: creditLeg.referenceCode,
                    occurred_at: existing.occurredAt,
                  },
                ],
              };
            }

            await acquireAccountLocks(heldAccountLocks, [pSourceId, pTargetId]);

            const src = state.financialAccounts.find(
              (a) => a.id === pSourceId && a.userId === pUserId
            );
            const dst = state.financialAccounts.find(
              (a) => a.id === pTargetId && a.userId === pUserId
            );
            if (!src || !dst) {
              throw new Error('Failed query: fn_create_transfer_atomic', {
                cause: { code: 'P0002', message: 'Compte introuvable' },
              });
            }
            if (src.isArchived || dst.isArchived) {
              throw new Error('Failed query: fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Un compte archivé ne peut pas participer à un transfert' },
              });
            }
            if (src.currency !== dst.currency) {
              throw new Error('Failed query: fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Devises différentes (XOF vs EUR) interdites (Modèle A mono-devise)' },
              });
            }

            balanceChecks += 1;
            let bal = 0n;
            for (const tx of state.transactions) {
              if (tx.accountId === src.id && tx.userId === pUserId && tx.status === 'VALIDATED') {
                const c = decimalStringToCents(tx.amount);
                bal += tx.direction === 'CREDIT' ? c : -c;
              }
            }
            if (bal < decimalStringToCents(pAmount)) {
              throw new Error('Failed query: fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Solde disponible insuffisant' },
              });
            }

            const trfRef = allocateRef(pUserId, src.spaceType, src.scopeId, 'TRF', pOccurredAt);
            const debitRef = allocateRef(pUserId, src.spaceType, src.scopeId, 'NW', pOccurredAt);
            const creditRef = allocateRef(pUserId, dst.spaceType, dst.scopeId, 'NW', pOccurredAt);

            const trf: SimTransfer = {
              id: state.nextTransferId++,
              userId: pUserId,
              sourceSpaceType: src.spaceType,
              sourceScopeId: src.scopeId,
              sourcePersonalSpaceId: src.personalSpaceId,
              sourceBusinessSpaceId: src.businessSpaceId,
              sourceAccountId: src.id,
              targetAccountId: dst.id,
              transferGroupId: pGroupId,
              referenceCode: trfRef,
              amount: pAmount,
              currency: src.currency,
              label: cleanLabel,
              occurredAt: occurredDate,
              createdAt: new Date(),
            };
            state.transfers.push(trf);
            txJournal.addedTransferIds.push(trf.id);

            const debitTx: SimTransaction = {
              id: state.nextTransactionId++,
              userId: pUserId,
              accountId: src.id,
              spaceType: src.spaceType,
              scopeId: src.scopeId,
              personalSpaceId: src.personalSpaceId,
              businessSpaceId: src.businessSpaceId,
              activityId: src.activityId,
              direction: 'DEBIT',
              entryKind: 'TRANSFER',
              amount: pAmount,
              currency: src.currency,
              category: 'Transfert interne',
              label: `${cleanLabel} (Sortie vers ${dst.name})`,
              channel: 'MANUAL',
              status: 'VALIDATED',
              referenceCode: debitRef,
              transferId: trf.id,
              transferGroupId: pGroupId,
              reversalOfId: null,
              occurredAt: occurredDate,
              createdAt: new Date(),
            };
            const creditTx: SimTransaction = {
              id: state.nextTransactionId++,
              userId: pUserId,
              accountId: dst.id,
              spaceType: dst.spaceType,
              scopeId: dst.scopeId,
              personalSpaceId: dst.personalSpaceId,
              businessSpaceId: dst.businessSpaceId,
              activityId: dst.activityId,
              direction: 'CREDIT',
              entryKind: 'TRANSFER',
              amount: pAmount,
              currency: dst.currency,
              category: 'Transfert interne',
              label: `${cleanLabel} (Entrée depuis ${src.name})`,
              channel: 'MANUAL',
              status: 'VALIDATED',
              referenceCode: creditRef,
              transferId: trf.id,
              transferGroupId: pGroupId,
              reversalOfId: null,
              occurredAt: occurredDate,
              createdAt: new Date(),
            };
            state.transactions.push(debitTx, creditTx);
            txJournal.addedTransactionIds.push(debitTx.id, creditTx.id);

            return {
              rows: [
                {
                  transfer_id: trf.id,
                  transfer_group_id: trf.transferGroupId,
                  transfer_reference: trfRef,
                  debit_reference_code: debitRef,
                  credit_reference_code: creditRef,
                  occurred_at: trf.occurredAt,
                },
              ],
            };
          }
          return { rows: [] };
        },
        select(fields?: Record<string, unknown>) {
          return makeSelectChain(fields, heldAccountLocks);
        },
        insert(table: unknown) {
          return makeInsertChain(table, txJournal);
        },
      } as unknown as DatabaseTransaction;

      try {
        return await callback(txMock);
      } catch (err) {
        state.transactions = state.transactions.filter(
          (t) => !txJournal.addedTransactionIds.includes(t.id)
        );
        state.transfers = state.transfers.filter(
          (t) => !txJournal.addedTransferIds.includes(t.id)
        );
        state.financialAccounts = state.financialAccounts.filter(
          (a) => !txJournal.addedAccountIds.includes(a.id)
        );
        for (const snap of countersSnapshot) {
          snap.ref.lastValue = snap.lastValue;
        }
        state.documentCounters = state.documentCounters.filter(
          (c) => c.lastValue > 0
        );
        throw err;
      } finally {
        for (const unlock of heldAccountLocks.values()) unlock();
        for (const unlock of heldAdvisoryLocks.values()) unlock();
      }
    },
  };

  return {
    db: database as unknown as LedgerDatabase,
    state,
    getMetrics: () => ({ counterIncrements, balanceChecks }),
  };
}

describe('Nka Wari — Lot 2.3-C.1 : Idempotence et sécurisation des transferts (Service & Routeur HTTP)', () => {
  it('B1-B3: rejette HTTP 400 si transferGroupId ou occurredAt est absent, invalide ou UUID nul', async () => {
    const sim = createIdempotencyTestDb();
    const src = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'Src Validation',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 50000,
    });
    const dst = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'Dst Validation',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const invalidCases: Array<Record<string, unknown>> = [
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, occurredAt: '2026-12-09T10:00:00.000Z' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: '', occurredAt: '2026-12-09T10:00:00.000Z' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: 'not-a-uuid', occurredAt: '2026-12-09T10:00:00.000Z' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: '00000000-0000-0000-0000-000000000000', occurredAt: '2026-12-09T10:00:00.000Z' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: '550e8400-e29b-41d4-a716-446655440000' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: '550e8400-e29b-41d4-a716-446655440000', occurredAt: '2026-12-09' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: '550e8400-e29b-41d4-a716-446655440000', occurredAt: '2026-02-30T10:00:00.000Z' },
      { sourceAccountId: src.id, targetAccountId: dst.id, amount: 1000, transferGroupId: '550e8400-e29b-41d4-a716-446655440000', occurredAt: '1999-12-31T23:59:59.000Z' },
    ];

    for (const payload of invalidCases) {
      await assert.rejects(
        () => createLedgerTransfer(sim.db, 10, payload),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );
    }
    assert.equal(sim.state.transfers.length, 0);
  });

  it('B4: même transferGroupId et mêmes paramètres retournent le résultat initial sans recréation ni incrément de compteur (même si solde ultérieur baisse)', async () => {
    const sim = createIdempotencyTestDb();
    const src = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'Src Replay',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const dst = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'Dst Replay',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const key = '550e8400-e29b-41d4-a716-446655440111';
    const occurredAt = '2026-12-09T10:15:30.000Z';

    const first = await createLedgerTransfer(sim.db, 10, {
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      amount: 70000,
      label: 'Loyer boutique',
      transferGroupId: key,
      occurredAt,
    });

    // Dépense ultérieure réduisant le solde disponible à 10 000 (< 70 000)
    await createLedgerTransaction(sim.db, 10, {
      accountId: src.id,
      direction: 'DEBIT',
      entryKind: 'EXPENSE',
      amount: 20000,
      label: 'Achat ultérieur',
    });

    const metricsBeforeReplay = sim.getMetrics();
    const txCountBeforeReplay = sim.state.transactions.length;
    const transferCountBeforeReplay = sim.state.transfers.length;

    // Rejeu après réponse perdue avec même clé (majuscules acceptées -> normalisées)
    const replay = await createLedgerTransfer(sim.db, 10, {
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      amount: 70000,
      label: '  Loyer boutique  ',
      transferGroupId: key.toUpperCase(),
      occurredAt: '2026-12-09T11:15:30.000+01:00',
    });

    assert.deepEqual(replay, first);
    assert.equal(sim.state.transfers.length, transferCountBeforeReplay);
    assert.equal(sim.state.transactions.length, txCountBeforeReplay);
    assert.equal(sim.getMetrics().counterIncrements, metricsBeforeReplay.counterIncrements);
    assert.equal(sim.getMetrics().balanceChecks, metricsBeforeReplay.balanceChecks);
  });

  it('B5 & B6: rejette HTTP 409 si même clé avec paramètres modifiés ou clé détenue par un autre utilisateur (sans divulgation)', async () => {
    const sim = createIdempotencyTestDb();
    const accA1 = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'A1',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const accA2 = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'A2',
      accountKind: 'BANK',
      currency: 'XOF',
    });
    const accA3 = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'A3',
      accountKind: 'BANK',
      currency: 'XOF',
    });
    const accB1 = await createLedgerAccount(sim.db, 20, {
      spaceType: 'PERSONAL',
      name: 'B1',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const accB2 = await createLedgerAccount(sim.db, 20, {
      spaceType: 'PERSONAL',
      name: 'B2',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const key = '550e8400-e29b-41d4-a716-446655440222';
    const occurredAt = '2026-12-09T12:00:00.000Z';

    await createLedgerTransfer(sim.db, 10, {
      sourceAccountId: accA1.id,
      targetAccountId: accA2.id,
      amount: 15000,
      label: 'Motif confidentiel A',
      transferGroupId: key,
      occurredAt,
    });

    const metricsBefore = sim.getMetrics();
    const mutations: Array<Record<string, unknown>> = [
      { sourceAccountId: accA1.id, targetAccountId: accA2.id, amount: 16000, label: 'Motif confidentiel A', occurredAt },
      { sourceAccountId: accA1.id, targetAccountId: accA3.id, amount: 15000, label: 'Motif confidentiel A', occurredAt },
      { sourceAccountId: accA2.id, targetAccountId: accA1.id, amount: 15000, label: 'Motif confidentiel A', occurredAt },
      { sourceAccountId: accA1.id, targetAccountId: accA2.id, amount: 15000, label: 'Motif modifié', occurredAt },
      { sourceAccountId: accA1.id, targetAccountId: accA2.id, amount: 15000, label: 'Motif confidentiel A', occurredAt: '2026-12-09T12:00:01.000Z' },
    ];

    for (const mut of mutations) {
      await assert.rejects(
        () => createLedgerTransfer(sim.db, 10, { ...mut, transferGroupId: key }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    }

    // Autre utilisateur (20) utilisant la même clé -> 409 sans divulgation de Motif confidentiel A
    await assert.rejects(
      () =>
        createLedgerTransfer(sim.db, 20, {
          sourceAccountId: accB1.id,
          targetAccountId: accB2.id,
          amount: 15000,
          label: 'Transfert B',
          transferGroupId: key,
          occurredAt,
        }),
      (err: unknown) =>
        err instanceof LedgerHttpError &&
        err.statusCode === 409 &&
        !/confidentiel|A1|A2|15000/i.test(err.message)
    );

    assert.equal(sim.state.transfers.length, 1);
    assert.equal(sim.getMetrics().counterIncrements, metricsBefore.counterIncrements);
  });

  it('B7 & B8: sérialise les requêtes concurrentes avec même clé et distingue deux clés différentes', async () => {
    let pauseFirst = true;
    let lockEnteredResolve!: () => void;
    const lockEntered = new Promise<void>((res) => {
      lockEnteredResolve = res;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((res) => {
      releaseFirst = res;
    });

    const sim = createIdempotencyTestDb({
      onAdvisoryLockAcquired: async () => {
        if (pauseFirst) {
          pauseFirst = false;
          lockEnteredResolve();
          await firstGate;
        }
      },
    });

    const src = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'Conc Src',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const dst = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'Conc Dst',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const sameKey = '550e8400-e29b-41d4-a716-446655440333';
    const occurredAt = '2026-12-09T14:00:00.000Z';

    const p1 = createLedgerTransfer(sim.db, 10, {
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      amount: 25000,
      label: 'Double clic concurrent',
      transferGroupId: sameKey,
      occurredAt,
    });

    await lockEntered;

    const p2 = createLedgerTransfer(sim.db, 10, {
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      amount: 25000,
      label: 'Double clic concurrent',
      transferGroupId: sameKey,
      occurredAt,
    });

    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, r2);
    assert.equal(sim.state.transfers.length, 1);
    assert.equal(sim.state.transactions.filter((t) => t.entryKind === 'TRANSFER').length, 2);

    // Deuxième clé distincte -> deuxième transfert distinct
    const otherKey = '550e8400-e29b-41d4-a716-446655440444';
    const r3 = await createLedgerTransfer(sim.db, 10, {
      sourceAccountId: src.id,
      targetAccountId: dst.id,
      amount: 25000,
      label: 'Double clic concurrent',
      transferGroupId: otherKey,
      occurredAt,
    });
    assert.notEqual(r3.transferGroupId, r1.transferGroupId);
    assert.notEqual(r3.transferReference, r1.transferReference);
    assert.equal(sim.state.transfers.length, 2);
  });

  it('B9 & Intégration HTTP Express (POST /api/ledger/transfers + AuthenticatedLedgerRepository): gère rejeu, 400, 409 et XX001 -> 500 sans fuite SQL', async () => {
    const corruptKey = '550e8400-e29b-41d4-a716-446655440999';
    const sim = createIdempotencyTestDb({ corruptReplayOnKey: corruptKey });
    const src = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'HTTP Src',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const dst = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'HTTP Dst',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/ledger',
      createLedgerRouter({
        authMiddleware: (req: AuthRequest, _res, next) => {
          req.user = { uid: 'uid-a', email: 'a@nkawari.local' } as AuthRequest['user'];
          next();
        },
        database: sim.db,
        resolveUser: async () => ({
          id: 10,
          uid: 'uid-a',
          email: 'a@nkawari.local',
          fullName: 'User A',
          defaultCurrency: 'XOF',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Appel via AuthenticatedLedgerRepository réel -> rejeu HTTP idempotent
      const origFetch = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        const target = urlStr.startsWith('/') ? `${baseUrl}${urlStr}` : urlStr;
        return origFetch(target, init);
      }) as typeof globalThis.fetch;

      const api = new ApiService(async () => 'test-token');
      const repo = new AuthenticatedLedgerRepository(api);
      const stableKey = '550e8400-e29b-41d4-a716-446655440555';
      const occurredAt = '2026-12-09T15:00:00.000Z';

      try {
        const res1 = await repo.createTransfer({
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 20000,
          label: 'HTTP E2E Idempotent',
          transferGroupId: stableKey,
          occurredAt,
        });
        const res2 = await repo.createTransfer({
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 20000,
          label: 'HTTP E2E Idempotent',
          transferGroupId: stableKey,
          occurredAt,
        });
        assert.deepEqual(res2, res1);
        assert.equal(sim.state.transfers.length, 1);
      } finally {
        globalThis.fetch = origFetch;
      }

      // 2. Même clé mais montant différent via HTTP -> 409
      const conflictHttp = await fetch(`${baseUrl}/api/ledger/transfers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 21000,
          label: 'HTTP E2E Idempotent',
          transferGroupId: stableKey,
          occurredAt,
        }),
      });
      assert.equal(conflictHttp.status, 409);

      // 3. Requête HTTP sans transferGroupId -> 400
      const badHttp = await fetch(`${baseUrl}/api/ledger/transfers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 1000,
          label: 'Sans clé',
          occurredAt,
        }),
      });
      assert.equal(badHttp.status, 400);

      // 4. Rejeu corrompu XX001 -> 500 contrôlé sans fuite SQL (ni table, ni contrainte, ni SQLSTATE)
      await createLedgerTransfer(sim.db, 10, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 5000,
        label: 'Transfert à corrompre',
        transferGroupId: corruptKey,
        occurredAt,
      });

      const origConsoleError = console.error;
      const loggedErrors: unknown[] = [];
      console.error = (...args: unknown[]) => {
        loggedErrors.push(args);
      };
      try {
        const corruptHttp = await fetch(`${baseUrl}/api/ledger/transfers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceAccountId: src.id,
            targetAccountId: dst.id,
            amount: 5000,
            label: 'Transfert à corrompre',
            transferGroupId: corruptKey,
            occurredAt,
          }),
        });
        assert.equal(corruptHttp.status, 500);
        const body = (await corruptHttp.json()) as { error?: string };
        assert.ok(typeof body.error === 'string' && body.error.length > 0);
        assert.doesNotMatch(
          body.error,
          /XX001|public\.transactions|chk_transactions|fn_create_transfer_atomic/i
        );
        assert.ok(loggedErrors.length >= 1);
      } finally {
        console.error = origConsoleError;
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('C-FIX-2: mapTransferRpcError + routeur HTTP classent 23514 interne/scope_id en 500, saturation en 409, et préservent sqlState/constraintName jusqu’à logPostgresError sans fuite client', async () => {
    let nextInjectedError: unknown = null;
    const sim = createIdempotencyTestDb({
      onTransferRpcError: () => {
        const err = nextInjectedError;
        nextInjectedError = null;
        return err;
      },
    });
    const src = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'CFIX2 Src',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const dst = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'CFIX2 Dst',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/ledger',
      createLedgerRouter({
        authMiddleware: (req: AuthRequest, _res, next) => {
          req.user = { uid: 'uid-cfix2', email: 'cfix2@nkawari.local' } as AuthRequest['user'];
          next();
        },
        database: sim.db,
        resolveUser: async () => ({
          id: 10,
          uid: 'uid-cfix2',
          email: 'cfix2@nkawari.local',
          fullName: 'User CFIX2',
          defaultCurrency: 'XOF',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const cases: Array<{
      name: string;
      pgError: Error;
      expectedStatus: number;
      expectedSqlState: string;
      expectedConstraint: string | null;
      expectedTable: string | null;
      forbiddenPattern: RegExp;
    }> = [
      {
        name: 'scope_id introuvable (23514 sans contrainte)',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: {
            code: '23514',
            message: 'Périmètre scope_id introuvable sur compte source ou destination',
          },
        }),
        expectedStatus: 500,
        expectedSqlState: '23514',
        expectedConstraint: null,
        expectedTable: null,
        forbiddenPattern: /23514|scope_id|fn_create_transfer_atomic|introuvable sur compte/i,
      },
      {
        name: 'fn_verify_transfer_two_legs devise incohérente (23514)',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: {
            code: '23514',
            message: 'Transfert 12 : devise incohérente (Modèle A mono-devise)',
          },
        }),
        expectedStatus: 500,
        expectedSqlState: '23514',
        expectedConstraint: null,
        expectedTable: null,
        forbiddenPattern: /23514|Modèle A|Transfert 12|devise incohérente/i,
      },
      {
        name: 'chk_transfers_reference_strict (23514)',
        pgError: new Error('Failed query: INSERT INTO transfers', {
          cause: {
            code: '23514',
            constraint: 'chk_transfers_reference_strict',
            table: 'transfers',
          },
        }),
        expectedStatus: 500,
        expectedSqlState: '23514',
        expectedConstraint: 'chk_transfers_reference_strict',
        expectedTable: 'transfers',
        forbiddenPattern: /23514|chk_transfers_reference_strict|transfers/i,
      },
      {
        name: 'saturation compteur 999999 (23514)',
        pgError: new Error('Failed query: SELECT fn_allocate_document_reference', {
          cause: {
            code: '23514',
            message: 'Plafond compteur 999999 atteint (user=10, space=PERSONAL, scope=1, doc=TRF, year=2026)',
          },
        }),
        expectedStatus: 409,
        expectedSqlState: '23514',
        expectedConstraint: null,
        expectedTable: null,
        forbiddenPattern: /23514|999999|scope=1/i,
      },
      {
        name: 'conflit idempotence 23505 (uq_transfers_transfer_group_id)',
        pgError: new Error('Failed query: fn_create_transfer_atomic', {
          cause: {
            code: '23505',
            constraint: 'uq_transfers_transfer_group_id',
            table: 'transfers',
            column: 'transfer_group_id',
          },
        }),
        expectedStatus: 409,
        expectedSqlState: '23505',
        expectedConstraint: 'uq_transfers_transfer_group_id',
        expectedTable: 'transfers',
        forbiddenPattern: /23505|uq_transfers_transfer_group_id|transfer_group_id/i,
      },
    ];

    try {
      for (const tc of cases) {
        nextInjectedError = tc.pgError;
        const loggedCalls: unknown[][] = [];
        const origConsoleError = console.error;
        console.error = (...args: unknown[]) => {
          loggedCalls.push(args);
        };

        try {
          const res = await fetch(`${baseUrl}/api/ledger/transfers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sourceAccountId: src.id,
              targetAccountId: dst.id,
              amount: 5000,
              label: `Test ${tc.name}`,
              transferGroupId: '550e8400-e29b-41d4-a716-446655440888',
              occurredAt: '2026-12-09T15:00:00.000Z',
            }),
          });

          assert.equal(res.status, tc.expectedStatus, `Échec statut HTTP pour ${tc.name}`);
          const payload = (await res.json()) as { error?: string };
          assert.ok(typeof payload.error === 'string' && payload.error.length > 0);
          assert.doesNotMatch(
            payload.error,
            tc.forbiddenPattern,
            `Fuite SQL détectée côté client pour ${tc.name}`
          );

          const centralLog = loggedCalls.find(
            (call) =>
              typeof call[0] === 'string' &&
              call[0].includes('Erreur PostgreSQL [POST /api/ledger/transfers]')
          );
          assert.ok(centralLog, `Log central manquant pour ${tc.name}`);
          const meta = centralLog[1] as Record<string, unknown>;
          assert.equal(meta.sqlState, tc.expectedSqlState);
          assert.equal(meta.constraintName, tc.expectedConstraint);
          assert.equal(meta.tableName, tc.expectedTable);
        } finally {
          console.error = origConsoleError;
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('C-FIX-3: cohérence mapRaiseException / mapTransferRpcError / routeur HTTP sur P0001 autorisés, P0001 inconnus/internes -> 500, triggers Phase 2 -> 403 et FK composite 23503 -> 500', async () => {
    let nextInjectedError: unknown = null;
    const sim = createIdempotencyTestDb({
      onTransferRpcError: () => {
        const err = nextInjectedError;
        nextInjectedError = null;
        return err;
      },
    });
    const src = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'CFIX3 Src',
      accountKind: 'CASH',
      currency: 'XOF',
      openingBalance: 100000,
    });
    const dst = await createLedgerAccount(sim.db, 10, {
      spaceType: 'PERSONAL',
      name: 'CFIX3 Dst',
      accountKind: 'BANK',
      currency: 'XOF',
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/ledger',
      createLedgerRouter({
        authMiddleware: (req: AuthRequest, _res, next) => {
          req.user = { uid: 'uid-cfix3', email: 'cfix3@nkawari.local' } as AuthRequest['user'];
          next();
        },
        database: sim.db,
        resolveUser: async () => ({
          id: 10,
          uid: 'uid-cfix3',
          email: 'cfix3@nkawari.local',
          fullName: 'User CFIX3',
          defaultCurrency: 'XOF',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const cases: Array<{
      name: string;
      pgError: Error;
      expectedStatus: number;
      expectedSqlState: string;
      expectedConstraint: string | null;
      forbiddenPattern: RegExp;
    }> = [
      {
        name: 'P0001 autorisé : solde insuffisant -> 409',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: { code: 'P0001', message: 'Solde disponible insuffisant (0.00 < 5000.00)' },
        }),
        expectedStatus: 409,
        expectedSqlState: 'P0001',
        expectedConstraint: null,
        forbiddenPattern: /P0001|0\.00 < 5000/i,
      },
      {
        name: 'P0001 autorisé : devises différentes -> 400',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: { code: 'P0001', message: 'Devises différentes (XOF vs EUR) interdites (Modèle A mono-devise)' },
        }),
        expectedStatus: 400,
        expectedSqlState: 'P0001',
        expectedConstraint: null,
        forbiddenPattern: /P0001|XOF vs EUR/i,
      },
      {
        name: 'P0001 inconnu -> 500 (jamais 409)',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: { code: 'P0001', message: 'Erreur PL/pgSQL interne non répertoriée' },
        }),
        expectedStatus: 500,
        expectedSqlState: 'P0001',
        expectedConstraint: null,
        forbiddenPattern: /P0001|PL\/pgSQL|non répertoriée/i,
      },
      {
        name: 'P0001 interne contenant montant -> 500',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: { code: 'P0001', message: 'Anomalie interne : somme montant désynchronisée' },
        }),
        expectedStatus: 500,
        expectedSqlState: 'P0001',
        expectedConstraint: null,
        forbiddenPattern: /P0001|désynchronisée/i,
      },
      {
        name: 'P0001 interne contenant devise -> 500',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: { code: 'P0001', message: 'Incohérence interne sur la devise du référentiel' },
        }),
        expectedStatus: 500,
        expectedSqlState: 'P0001',
        expectedConstraint: null,
        forbiddenPattern: /P0001|référentiel/i,
      },
      {
        name: 'P0001 trigger protection Phase 2 -> 403',
        pgError: new Error('Failed query: SELECT fn_create_transfer_atomic', {
          cause: { code: 'P0001', message: "Modification ou suppression directe d'un transfert (42) interdite" },
        }),
        expectedStatus: 403,
        expectedSqlState: 'P0001',
        expectedConstraint: null,
        forbiddenPattern: /P0001|\(42\)/i,
      },
      {
        name: '23503 FK composite fk_tx_account_composite -> 500',
        pgError: new Error('Failed query: INSERT INTO transactions', {
          cause: {
            code: '23503',
            constraint: 'fk_tx_account_composite',
            table: 'transactions',
          },
        }),
        expectedStatus: 500,
        expectedSqlState: '23503',
        expectedConstraint: 'fk_tx_account_composite',
        forbiddenPattern: /23503|fk_tx_account_composite|transactions/i,
      },
    ];

    try {
      for (const tc of cases) {
        nextInjectedError = tc.pgError;
        const loggedCalls: unknown[][] = [];
        const origConsoleError = console.error;
        console.error = (...args: unknown[]) => {
          loggedCalls.push(args);
        };

        try {
          const res = await fetch(`${baseUrl}/api/ledger/transfers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sourceAccountId: src.id,
              targetAccountId: dst.id,
              amount: 5000,
              label: `Test ${tc.name}`,
              transferGroupId: '550e8400-e29b-41d4-a716-446655440777',
              occurredAt: '2026-12-09T15:00:00.000Z',
            }),
          });

          assert.equal(res.status, tc.expectedStatus, `Échec statut HTTP pour ${tc.name}`);
          const payload = (await res.json()) as { error?: string };
          assert.ok(typeof payload.error === 'string' && payload.error.length > 0);
          assert.doesNotMatch(payload.error, tc.forbiddenPattern);

          const centralLog = loggedCalls.find(
            (call) =>
              typeof call[0] === 'string' &&
              call[0].includes('Erreur PostgreSQL [POST /api/ledger/transfers]')
          );
          assert.ok(centralLog, `Log central manquant pour ${tc.name}`);
          const meta = centralLog[1] as Record<string, unknown>;
          assert.equal(meta.sqlState, tc.expectedSqlState);
          assert.equal(meta.constraintName, tc.expectedConstraint);
        } finally {
          console.error = origConsoleError;
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

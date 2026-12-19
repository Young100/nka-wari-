/// <reference types="node" />
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { DatabaseTransaction } from '../../../../db/index.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  transactions,
} from '../../../../db/schema.ts';
import type { AuthRequest } from '../../../../middleware/auth.ts';
import { createLedgerRouter } from '../ledger.router.ts';
import {
  createLedgerAccount,
  createLedgerCompensation,
  createLedgerTransaction,
  createLedgerTransfer,
  decimalStringToCents,
  LedgerHttpError,
  type LedgerDatabase,
  listUserTransactions,
} from '../ledger.service.ts';

const pgDialect = new PgDialect();

interface SimPersonalSpace {
  id: number;
  userId: number;
  label: string;
  primaryCurrency: string;
}

interface SimBusinessSpace {
  id: number;
  userId: number;
  name: string;
}

interface SimActivity {
  id: number;
  businessSpaceId: number;
  code: string;
  name: string;
}

interface SimAccount {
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
  docType: 'NW' | 'TRF' | 'ACT';
  year: number;
  lastValue: number;
}

interface SimTransfer {
  id: number;
  userId: number;
  sourceSpaceType: string;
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
  spaceType: string;
  scopeId: number | null;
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

interface SimHooks {
  onBeforeAllocateRef?: (docType: string) => void;
  onBeforeTransferRpc?: () => void;
  onAfterSelectThrow?: (error: unknown) => void;
  onBeforeTransactionInsert?: () => void;
}

function createSimulatedLedgerDatabase(hooks: SimHooks = {}) {
  const state = {
    nextAccountId: 100,
    nextTransferId: 500,
    nextTransactionId: 1000,
    personalSpaces: [
      { id: 1, userId: 10, label: 'Perso A', primaryCurrency: 'XOF' },
      { id: 2, userId: 20, label: 'Perso B', primaryCurrency: 'XOF' },
    ] as SimPersonalSpace[],
    businessSpaces: [
      { id: 11, userId: 10, name: 'Biz A1' },
      { id: 12, userId: 10, name: 'Biz A2' },
      { id: 21, userId: 20, name: 'Biz B1' },
    ] as SimBusinessSpace[],
    activities: [
      { id: 101, businessSpaceId: 11, code: 'ACT-01', name: 'Boutique A1' },
      { id: 102, businessSpaceId: 12, code: 'ACT-01', name: 'Atelier A2' },
      { id: 201, businessSpaceId: 21, code: 'ACT-01', name: 'Boutique B1' },
    ] as SimActivity[],
    financialAccounts: [] as SimAccount[],
    documentCounters: [] as SimDocumentCounter[],
    transfers: [] as SimTransfer[],
    transactions: [] as SimTransaction[],
  };

  const setConfigCalls: Array<{ key: string; value: string; isLocal: boolean }> = [];
  const allocateCalls: Array<{
    userId: number;
    spaceType: string;
    scopeId: number;
    docType: string;
    occurredAtIso: string;
    authUserId: string | null;
  }> = [];
  const transferRpcCalls: Array<{
    userId: number;
    sourceAccountId: number;
    targetAccountId: number;
    amount: string;
    label: string;
    transferGroupId: string;
    occurredAtIso: string;
    authUserId: string | null;
  }> = [];
  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];
  let transactionCount = 0;
  let commitCount = 0;
  let rollbackCount = 0;

  // Verrouillage coopératif par ID de compte (simule PostgreSQL FOR UPDATE en READ COMMITTED)
  const accountLocks = new Map<number, Promise<void>>();
  // Verrouillage coopératif transactionnel par clé d'idempotence (simule pg_advisory_xact_lock)
  const advisoryLocks = new Map<string, Promise<void>>();

  async function acquireAdvisoryLockForTx(
    txHeldAdvisoryLocks: Map<string, () => void>,
    lockKey: string
  ) {
    if (txHeldAdvisoryLocks.has(lockKey)) return;
    while (advisoryLocks.has(lockKey)) {
      await advisoryLocks.get(lockKey);
    }
    let release!: () => void;
    const promise = new Promise<void>((res) => {
      release = res;
    });
    advisoryLocks.set(lockKey, promise);
    txHeldAdvisoryLocks.set(lockKey, () => {
      if (advisoryLocks.get(lockKey) === promise) {
        advisoryLocks.delete(lockKey);
      }
      release();
    });
  }

  async function acquireAccountLocksForTx(
    txHeldLocks: Map<number, () => void>,
    accountIds: number[]
  ) {
    const sorted = [...new Set(accountIds)].sort((a, b) => a - b);
    for (const accId of sorted) {
      if (txHeldLocks.has(accId)) continue;
      while (accountLocks.has(accId)) {
        await accountLocks.get(accId);
      }
      let release!: () => void;
      const promise = new Promise<void>((res) => {
        release = res;
      });
      accountLocks.set(accId, promise);
      txHeldLocks.set(accId, () => {
        if (accountLocks.get(accId) === promise) {
          accountLocks.delete(accId);
        }
        release();
      });
    }
  }

  function allocateDocRefInState(
    authUserId: string | null,
    pUserId: number,
    pSpaceType: string,
    pScopeId: number,
    pDocType: string,
    pOccurredAtRaw: unknown
  ): string {
    if (hooks.onBeforeAllocateRef) {
      hooks.onBeforeAllocateRef(pDocType);
    }

    if (!authUserId || !/^[1-9]\d{0,9}$/.test(authUserId) || Number(authUserId) !== pUserId) {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: {
          code: '42501',
          message: `Contexte d'identité applicatif nkawari.auth_user_id manquant ou discordant (${authUserId} vs ${pUserId})`,
        },
      });
    }

    if (pSpaceType !== 'PERSONAL' && pSpaceType !== 'BUSINESS') {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: { code: '23514', message: `space_type invalide (${pSpaceType})` },
      });
    }

    if (pDocType !== 'NW' && pDocType !== 'TRF') {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: { code: '23514', message: `doc_type inattendu (${pDocType})` },
      });
    }

    if (typeof pOccurredAtRaw !== 'string' || !pOccurredAtRaw.trim()) {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: { code: '22004', message: `p_occurred_at obligatoire pour doc_type=${pDocType}` },
      });
    }

    const occurredDate = new Date(pOccurredAtRaw);
    if (Number.isNaN(occurredDate.getTime())) {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: { code: '22007', message: 'p_occurred_at invalide' },
      });
    }

    const utcYear = occurredDate.getUTCFullYear();
    if (utcYear < 2000 || utcYear > 9999) {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: { code: '23514', message: `Année UTC (${utcYear}) hors plage [2000..9999]` },
      });
    }

    if (pSpaceType === 'PERSONAL') {
      const ok = state.personalSpaces.some(
        (p) => p.id === pScopeId && p.userId === pUserId
      );
      if (!ok) {
        throw new Error('Failed query: SELECT fn_allocate_document_reference', {
          cause: { code: '42501', message: 'Espace personnel non détenu' },
        });
      }
    } else {
      const ok = state.businessSpaces.some(
        (b) => b.id === pScopeId && b.userId === pUserId
      );
      if (!ok) {
        throw new Error('Failed query: SELECT fn_allocate_document_reference', {
          cause: { code: '42501', message: 'Espace professionnel non détenu' },
        });
      }
    }

    let counter = state.documentCounters.find(
      (c) =>
        c.userId === pUserId &&
        c.spaceType === pSpaceType &&
        c.scopeId === pScopeId &&
        c.docType === pDocType &&
        c.year === utcYear
    );
    if (!counter) {
      counter = {
        userId: pUserId,
        spaceType: pSpaceType,
        scopeId: pScopeId,
        docType: pDocType,
        year: utcYear,
        lastValue: 0,
      };
      state.documentCounters.push(counter);
    }

    if (counter.lastValue >= 999_999) {
      throw new Error('Failed query: SELECT fn_allocate_document_reference', {
        cause: { code: '23514', message: 'Plafond compteur 999999 atteint' },
      });
    }

    counter.lastValue += 1;
    allocateCalls.push({
      userId: pUserId,
      spaceType: pSpaceType,
      scopeId: pScopeId,
      docType: pDocType,
      occurredAtIso: occurredDate.toISOString(),
      authUserId,
    });

    return `${pDocType}-${utcYear}-${String(counter.lastValue).padStart(6, '0')}`;
  }

  function formatBalanceCents(cents: bigint): string {
    const neg = cents < 0n;
    const abs = neg ? -cents : cents;
    return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  }

  function makeSelectChain(
    fields: Record<string, unknown> | undefined,
    txContext: {
      heldLocks: Map<number, () => void>;
      authUserId: string | null;
    } | null
  ) {
    let targetTable: unknown = null;
    let joinTable: unknown = null;
    let compiledWhere: { sql: string; params: unknown[] } | null = null;
    let orderBySql = '';
    let hasForUpdate = false;
    let limitNum: number | undefined;

    const chain = {
      from(table: unknown) {
        targetTable = table;
        return chain;
      },
      innerJoin(table: unknown, _on: unknown) {
        joinTable = table;
        return chain;
      },
      where(condition: SQL | undefined) {
        if (condition) {
          compiledWhere = pgDialect.sqlToQuery(condition);
        }
        return chain;
      },
      orderBy(...cols: unknown[]) {
        orderBySql = cols
          .map((c) => {
            try {
              return pgDialect.sqlToQuery(c as SQL).sql;
            } catch {
              return '';
            }
          })
          .join(',');
        return chain;
      },
      for(mode: string) {
        hasForUpdate = mode.toLowerCase() === 'update';
        return chain;
      },
      limit(n: number) {
        limitNum = n;
        return executeSelect();
      },
      then<TResult1 = unknown[], TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ) {
        return executeSelect().then(onfulfilled, onrejected);
      },
    };

    async function executeSelect(): Promise<unknown[]> {
      if (hooks.onAfterSelectThrow) {
        hooks.onAfterSelectThrow(null);
      }

      const whereSql = compiledWhere?.sql ?? '';
      const params = compiledWhere?.params ?? [];

      if (targetTable === personalSpaces) {
        let rows = state.personalSpaces;
        if (params.length === 2) {
          rows = rows.filter(
            (p) => p.id === Number(params[0]) && p.userId === Number(params[1])
          );
        } else if (params.length === 1) {
          rows = rows.filter((p) => p.userId === Number(params[0]));
        }
        const mapped = rows.map((p) => ({ id: p.id, userId: p.userId, label: p.label }));
        return limitNum !== undefined ? mapped.slice(0, limitNum) : mapped;
      }

      if (targetTable === businessSpaces) {
        const bId = Number(params[0]);
        const uId = Number(params[1]);
        const rows = state.businessSpaces
          .filter((b) => b.id === bId && b.userId === uId)
          .map((b) => ({ id: b.id, userId: b.userId, name: b.name }));
        return limitNum !== undefined ? rows.slice(0, limitNum) : rows;
      }

      if (targetTable === activities && joinTable === businessSpaces) {
        const actId = Number(params[0]);
        const uId = Number(params[1]);
        const rows = state.activities
          .filter((a) => {
            const biz = state.businessSpaces.find((b) => b.id === a.businessSpaceId);
            return a.id === actId && biz?.userId === uId;
          })
          .map((a) => ({ id: a.id, businessSpaceId: a.businessSpaceId }));
        return limitNum !== undefined ? rows.slice(0, limitNum) : rows;
      }

      if (targetTable === financialAccounts) {
        let rows = [...state.financialAccounts];
        if (whereSql.includes('in (')) {
          const userId = Number(params[params.length - 1]);
          const idParams = params.slice(0, -1).map(Number);
          if (hasForUpdate && txContext) {
            await acquireAccountLocksForTx(txContext.heldLocks, idParams);
          }
          rows = state.financialAccounts.filter(
            (a) => idParams.includes(a.id) && a.userId === userId
          );
        } else if (whereSql.includes('"user_id"')) {
          const userId = Number(params[0]);
          rows = state.financialAccounts.filter((a) => a.userId === userId);
        }

        rows.sort((a, b) => a.id - b.id);
        const sliced = limitNum !== undefined ? rows.slice(0, limitNum) : rows;
        return sliced.map((a) => ({ ...a }));
      }

      if (targetTable === transactions) {
        // Requête SUM balance
        if (fields && 'balance' in fields) {
          const accId = Number(params[0]);
          const userId = Number(params[1]);
          const status = String(params[2] ?? 'VALIDATED');
          let sumCents = 0n;
          for (const t of state.transactions) {
            if (t.accountId === accId && t.userId === userId && t.status === status) {
              const c = decimalStringToCents(t.amount);
              sumCents += t.direction === 'CREDIT' ? c : -c;
            }
          }
          return [{ balance: formatBalanceCents(sumCents) }];
        }

        let rows = [...state.transactions];
        if (whereSql.includes('"reversal_of_id"')) {
          const origId = Number(params[0]);
          rows = rows.filter((t) => t.reversalOfId === origId);
        } else if (whereSql.includes('"id"') && whereSql.includes('"user_id"')) {
          const id = Number(params[0]);
          const userId = Number(params[1]);
          rows = rows.filter((t) => t.id === id && t.userId === userId);
        } else if (whereSql.includes('"user_id"')) {
          const userId = Number(params[0]);
          rows = rows.filter((t) => t.userId === userId);
        }

        if (orderBySql.toLowerCase().includes('desc')) {
          rows.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
        } else {
          rows.sort((a, b) => a.id - b.id);
        }

        const sliced = limitNum !== undefined ? rows.slice(0, limitNum) : rows;
        return sliced.map((t) => ({ ...t }));
      }

      return [];
    }

    return chain;
  }

  function makeInsertChain(
    table: unknown,
    txJournal: {
      addedAccountIds: number[];
      addedTransactionIds: number[];
      addedTransferIds: number[];
      counterRollback: Map<SimDocumentCounter, number>;
    }
  ) {
    return {
      values(payload: Record<string, unknown>) {
        let shouldReturn = false;

        async function runInsert() {
          if (table === financialAccounts) {
            const spaceType = String(payload.spaceType);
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

            const row: SimAccount = {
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
            txJournal.addedAccountIds.push(row.id);
            return shouldReturn ? [{ ...row }] : [];
          }

          if (table === transactions) {
            if (hooks.onBeforeTransactionInsert) {
              hooks.onBeforeTransactionInsert();
            }

            const spaceType = String(payload.spaceType);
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
            const referenceCode =
              typeof payload.referenceCode === 'string'
                ? payload.referenceCode
                : null;
            const occurredAt =
              payload.occurredAt instanceof Date
                ? payload.occurredAt
                : new Date();
            const reversalOfId =
              payload.reversalOfId === null || payload.reversalOfId === undefined
                ? null
                : Number(payload.reversalOfId);

            // Contrôle strict Phase 2 : chk_transactions_space_scope
            const validScope =
              (spaceType === 'PERSONAL' &&
                personalSpaceId !== null &&
                scopeId === personalSpaceId &&
                businessSpaceId === null) ||
              (spaceType === 'BUSINESS' &&
                businessSpaceId !== null &&
                scopeId === businessSpaceId &&
                personalSpaceId === null);
            if (!validScope) {
              throw new Error('Failed query: INSERT INTO transactions', {
                cause: {
                  code: '23514',
                  constraint: 'chk_transactions_space_scope',
                  table: 'transactions',
                },
              });
            }

            // Contrôle strict Phase 2 : chk_transactions_reference_strict
            const refMatch = referenceCode
              ? /^NW-(\d{4})-(\d{6})$/.exec(referenceCode)
              : null;
            if (
              !refMatch ||
              Number(refMatch[1]) !== occurredAt.getUTCFullYear() ||
              Number(refMatch[2]) < 1
            ) {
              throw new Error('Failed query: INSERT INTO transactions', {
                cause: {
                  code: '23514',
                  constraint: 'chk_transactions_reference_strict',
                  table: 'transactions',
                },
              });
            }

            // Contrôle unicité référence NW dans le scope
            const userId = Number(payload.userId);
            if (
              state.transactions.some(
                (t) =>
                  t.userId === userId &&
                  t.spaceType === spaceType &&
                  t.scopeId === scopeId &&
                  t.referenceCode === referenceCode
              )
            ) {
              throw new Error('Failed query: INSERT INTO transactions', {
                cause: {
                  code: '23505',
                  constraint: 'uq_transactions_scope_reference_code',
                  table: 'transactions',
                },
              });
            }

            // Contrôle unicité compensation
            if (
              reversalOfId !== null &&
              state.transactions.some((t) => t.reversalOfId === reversalOfId)
            ) {
              throw new Error('Failed query: INSERT INTO transactions', {
                cause: {
                  code: '23505',
                  constraint: 'uq_transactions_reversal_of_id',
                  table: 'transactions',
                },
              });
            }

            const row: SimTransaction = {
              id: state.nextTransactionId++,
              userId,
              accountId: Number(payload.accountId),
              spaceType,
              scopeId,
              personalSpaceId,
              businessSpaceId,
              activityId:
                payload.activityId === null || payload.activityId === undefined
                  ? null
                  : Number(payload.activityId),
              direction: String(payload.direction),
              entryKind: String(payload.entryKind),
              amount: String(payload.amount),
              currency: String(payload.currency ?? 'XOF'),
              category: String(payload.category),
              label: String(payload.label),
              channel: String(payload.channel ?? 'MANUAL'),
              status: String(payload.status ?? 'VALIDATED'),
              referenceCode,
              transferId:
                payload.transferId === null || payload.transferId === undefined
                  ? null
                  : Number(payload.transferId),
              transferGroupId:
                typeof payload.transferGroupId === 'string'
                  ? payload.transferGroupId
                  : null,
              reversalOfId,
              occurredAt,
              createdAt: new Date(),
            };
            state.transactions.push(row);
            txJournal.addedTransactionIds.push(row.id);
            return shouldReturn ? [{ ...row }] : [];
          }

          return [];
        }

        return {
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
      transactionCount += 1;
      const heldLocks = new Map<number, () => void>();
      const heldAdvisoryLocks = new Map<string, () => void>();
      const countersSnapshot = state.documentCounters.map((c) => ({
        ref: c,
        lastValue: c.lastValue,
      }));
      const txJournal = {
        addedAccountIds: [] as number[],
        addedTransactionIds: [] as number[],
        addedTransferIds: [] as number[],
        counterRollback: new Map<SimDocumentCounter, number>(),
      };
      let activeAuthUserId: string | null = null;

      const txMock = {
        async execute(query: SQL) {
          const compiled = pgDialect.sqlToQuery(query);
          executedQueries.push({ sql: compiled.sql, params: compiled.params });

          const setCfg =
            /pg_catalog\.set_config\(\s*'([^']+)'\s*,\s*\$1\s*,\s*true\s*\)/i.exec(
              compiled.sql
            );
          if (setCfg) {
            const val = String(compiled.params[0] ?? '');
            if (setCfg[1] === 'nkawari.auth_user_id') {
              activeAuthUserId = val;
            }
            setConfigCalls.push({ key: setCfg[1], value: val, isLocal: true });
            return { rows: [{ set_config: val }] };
          }

          if (/public\.fn_allocate_document_reference/i.test(compiled.sql)) {
            const pUserId = Number(compiled.params[0]);
            const pSpaceType = String(compiled.params[1]);
            const pScopeId = Number(compiled.params[2]);
            const pOccurredAt = compiled.params[3];

            const ref = allocateDocRefInState(
              activeAuthUserId,
              pUserId,
              pSpaceType,
              pScopeId,
              'NW',
              pOccurredAt
            );
            return { rows: [{ reference: ref }] };
          }

          if (/public\.fn_create_transfer_atomic/i.test(compiled.sql)) {
            if (hooks.onBeforeTransferRpc) {
              hooks.onBeforeTransferRpc();
            }
            const pUserId = Number(compiled.params[0]);
            const pSourceId = Number(compiled.params[1]);
            const pTargetId = Number(compiled.params[2]);
            const pAmount = String(compiled.params[3]);
            const pLabel = String(compiled.params[4] ?? '');
            const pTransferGroupId = String(compiled.params[5] ?? '').toLowerCase();
            const pOccurredAt = String(compiled.params[6] ?? '');
            const occurredDate = new Date(pOccurredAt);
            const cleanLabel = pLabel.trim() || 'Transfert interne entre comptes';

            if (
              !activeAuthUserId ||
              !/^[1-9]\d{0,9}$/.test(activeAuthUserId) ||
              Number(activeAuthUserId) !== pUserId
            ) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: {
                  code: '42501',
                  message: 'Contexte d\'identité nkawari.auth_user_id absent ou discordant',
                },
              });
            }

            if (pSourceId <= 0 || pTargetId <= 0 || !pTransferGroupId) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: '23514', message: 'Paramètres de transfert manquants ou invalides' },
              });
            }

            if (pSourceId === pTargetId) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Le compte source et le compte destination doivent être distincts' },
              });
            }

            const amountCentsCheck = decimalStringToCents(pAmount);
            if (amountCentsCheck <= 0n) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Le montant du transfert doit être strictement positif' },
              });
            }

            if (
              Number.isNaN(occurredDate.getTime()) ||
              occurredDate.getUTCFullYear() < 2000 ||
              occurredDate.getUTCFullYear() > 9999
            ) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Année UTC hors plage autorisée [2000..9999]' },
              });
            }

            // NIVEAU 0 : pg_advisory_xact_lock AVANT tout verrou de compte
            await acquireAdvisoryLockForTx(
              heldAdvisoryLocks,
              `nkawari:fn_create_transfer_atomic:${pTransferGroupId}`
            );

            const existingTr = state.transfers.find(
              (tr) => tr.transferGroupId.toLowerCase() === pTransferGroupId
            );
            if (existingTr) {
              if (existingTr.userId !== pUserId) {
                throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                  cause: {
                    code: '23505',
                    constraint: 'uq_transfers_transfer_group_id',
                    table: 'transfers',
                    message: 'Conflit idempotence : clé déjà utilisée',
                  },
                });
              }

              if (
                existingTr.sourceAccountId !== pSourceId ||
                existingTr.targetAccountId !== pTargetId ||
                existingTr.amount !== pAmount ||
                existingTr.label !== cleanLabel ||
                existingTr.occurredAt.getTime() !== occurredDate.getTime()
              ) {
                throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                  cause: {
                    code: '23505',
                    constraint: 'uq_transfers_transfer_group_id',
                    table: 'transfers',
                    message: 'Conflit idempotence : paramètres incompatibles',
                  },
                });
              }

              const legs = state.transactions.filter(
                (tx) => tx.transferGroupId?.toLowerCase() === pTransferGroupId
              );
              const debitLeg = legs.find((tx) => tx.direction === 'DEBIT');
              const creditLeg = legs.find((tx) => tx.direction === 'CREDIT');
              if (
                legs.length !== 2 ||
                !debitLeg ||
                !creditLeg ||
                debitLeg.transferId !== existingTr.id ||
                creditLeg.transferId !== existingTr.id ||
                debitLeg.accountId !== existingTr.sourceAccountId ||
                creditLeg.accountId !== existingTr.targetAccountId ||
                !existingTr.referenceCode ||
                !debitLeg.referenceCode ||
                !creditLeg.referenceCode
              ) {
                throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                  cause: {
                    code: 'XX001',
                    message: 'Anomalie interne lors du rejeu du transfert',
                  },
                });
              }

              return {
                rows: [
                  {
                    transfer_id: existingTr.id,
                    transfer_group_id: existingTr.transferGroupId,
                    transfer_reference: existingTr.referenceCode,
                    debit_reference_code: debitLeg.referenceCode,
                    credit_reference_code: creditLeg.referenceCode,
                    occurred_at: existingTr.occurredAt,
                  },
                ],
              };
            }

            // NIVEAU 1 : Verrouillage déterministe des comptes (ORDER BY id ASC FOR UPDATE)
            await acquireAccountLocksForTx(heldLocks, [pSourceId, pTargetId]);

            const src = state.financialAccounts.find(
              (a) => a.id === pSourceId && a.userId === pUserId
            );
            const dst = state.financialAccounts.find(
              (a) => a.id === pTargetId && a.userId === pUserId
            );
            if (!src || !dst) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0002', message: 'Compte source ou destination introuvable ou inaccessible' },
              });
            }
            if (src.isArchived || dst.isArchived) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Un compte archivé ne peut pas participer à un transfert' },
              });
            }
            if (src.currency !== dst.currency) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Devises différentes interdites (Modèle A mono-devise)' },
              });
            }

            const srcScopeId =
              src.scopeId ??
              (src.spaceType === 'PERSONAL' ? src.personalSpaceId : src.businessSpaceId);
            const dstScopeId =
              dst.scopeId ??
              (dst.spaceType === 'PERSONAL' ? dst.personalSpaceId : dst.businessSpaceId);
            if (!srcScopeId || !dstScopeId) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: '23514', message: 'scope_id introuvable' },
              });
            }

            let balanceCents = 0n;
            for (const txRow of state.transactions) {
              if (
                txRow.accountId === src.id &&
                txRow.userId === pUserId &&
                txRow.status === 'VALIDATED'
              ) {
                const c = decimalStringToCents(txRow.amount);
                balanceCents += txRow.direction === 'CREDIT' ? c : -c;
              }
            }
            const amountCents = decimalStringToCents(pAmount);
            if (balanceCents < amountCents) {
              throw new Error('Failed query: SELECT fn_create_transfer_atomic', {
                cause: { code: 'P0001', message: 'Solde disponible insuffisant' },
              });
            }

            // Ordre canonique des 3 allocations : space_type ASC, scope_id ASC, doc_type ASC
            const allocItems = [
              {
                role: 'SRC_NW' as const,
                spaceType: src.spaceType,
                scopeId: srcScopeId,
                docType: 'NW',
              },
              {
                role: 'SRC_TRF' as const,
                spaceType: src.spaceType,
                scopeId: srcScopeId,
                docType: 'TRF',
              },
              {
                role: 'DST_NW' as const,
                spaceType: dst.spaceType,
                scopeId: dstScopeId,
                docType: 'NW',
              },
            ].sort((a, b) =>
              a.spaceType.localeCompare(b.spaceType) ||
              a.scopeId - b.scopeId ||
              a.docType.localeCompare(b.docType) ||
              a.role.localeCompare(b.role)
            );

            let trfRef = '';
            let debitRef = '';
            let creditRef = '';
            for (const item of allocItems) {
              const ref = allocateDocRefInState(
                activeAuthUserId,
                pUserId,
                item.spaceType,
                item.scopeId,
                item.docType,
                pOccurredAt
              );
              if (item.role === 'SRC_TRF') trfRef = ref;
              else if (item.role === 'SRC_NW') debitRef = ref;
              else creditRef = ref;
            }

            const trfRow: SimTransfer = {
              id: state.nextTransferId++,
              userId: pUserId,
              sourceSpaceType: src.spaceType,
              sourceScopeId: srcScopeId,
              sourcePersonalSpaceId: src.personalSpaceId,
              sourceBusinessSpaceId: src.businessSpaceId,
              sourceAccountId: src.id,
              targetAccountId: dst.id,
              transferGroupId: pTransferGroupId,
              referenceCode: trfRef,
              amount: pAmount,
              currency: src.currency,
              label: cleanLabel,
              occurredAt: occurredDate,
              createdAt: new Date(),
            };
            state.transfers.push(trfRow);
            txJournal.addedTransferIds.push(trfRow.id);

            const debitTx: SimTransaction = {
              id: state.nextTransactionId++,
              userId: pUserId,
              accountId: src.id,
              spaceType: src.spaceType,
              scopeId: srcScopeId,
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
              transferId: trfRow.id,
              transferGroupId: pTransferGroupId,
              reversalOfId: null,
              occurredAt: occurredDate,
              createdAt: new Date(),
            };
            const creditTx: SimTransaction = {
              id: state.nextTransactionId++,
              userId: pUserId,
              accountId: dst.id,
              spaceType: dst.spaceType,
              scopeId: dstScopeId,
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
              transferId: trfRow.id,
              transferGroupId: pTransferGroupId,
              reversalOfId: null,
              occurredAt: occurredDate,
              createdAt: new Date(),
            };
            state.transactions.push(debitTx, creditTx);
            txJournal.addedTransactionIds.push(debitTx.id, creditTx.id);

            transferRpcCalls.push({
              userId: pUserId,
              sourceAccountId: src.id,
              targetAccountId: dst.id,
              amount: pAmount,
              label: cleanLabel,
              transferGroupId: pTransferGroupId,
              occurredAtIso: occurredDate.toISOString(),
              authUserId: activeAuthUserId,
            });

            return {
              rows: [
                {
                  transfer_id: trfRow.id,
                  transfer_group_id: pTransferGroupId,
                  transfer_reference: trfRef,
                  debit_reference_code: debitRef,
                  credit_reference_code: creditRef,
                  occurred_at: occurredDate,
                },
              ],
            };
          }

          return { rows: [] };
        },
        select(fields?: Record<string, unknown>) {
          return makeSelectChain(fields, { heldLocks, authUserId: activeAuthUserId });
        },
        insert(table: unknown) {
          return makeInsertChain(table, txJournal);
        },
      } as unknown as DatabaseTransaction;

      try {
        const result = await callback(txMock);
        commitCount += 1;
        return result;
      } catch (err) {
        rollbackCount += 1;
        // Annulation des mutations créées par cette transaction
        if (txJournal.addedTransactionIds.length > 0) {
          state.transactions = state.transactions.filter(
            (t) => !txJournal.addedTransactionIds.includes(t.id)
          );
        }
        if (txJournal.addedTransferIds.length > 0) {
          state.transfers = state.transfers.filter(
            (tr) => !txJournal.addedTransferIds.includes(tr.id)
          );
        }
        if (txJournal.addedAccountIds.length > 0) {
          state.financialAccounts = state.financialAccounts.filter(
            (a) => !txJournal.addedAccountIds.includes(a.id)
          );
        }
        for (const snap of countersSnapshot) {
          snap.ref.lastValue = snap.lastValue;
        }
        state.documentCounters = state.documentCounters.filter(
          (c) => c.lastValue > 0
        );
        throw err;
      } finally {
        for (const unlock of heldLocks.values()) {
          unlock();
        }
        heldLocks.clear();
        for (const unlockAdv of heldAdvisoryLocks.values()) {
          unlockAdv();
        }
        heldAdvisoryLocks.clear();
      }
    },
  };

  return {
    db: database as unknown as LedgerDatabase,
    state,
    getStats: () => ({
      transactionCount,
      commitCount,
      rollbackCount,
      setConfigCalls: [...setConfigCalls],
      allocateCalls: [...allocateCalls],
      transferRpcCalls: [...transferRpcCalls],
      executedQueries: [...executedQueries],
    }),
  };
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Nka Wari — Lot 2.3-C : Module Ledger (NW, TRF, scope_id, fn_create_transfer_atomic)', () => {
  describe('A. Comptes & solde initial (createLedgerAccount)', () => {
    it('crée un compte PERSONAL avec scope_id, sans transaction quand openingBalance=0, sous nkawari.auth_user_id local', async () => {
      const sim = createSimulatedLedgerDatabase();

      const acc = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Caisse Principale',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 0,
      });

      assert.equal(acc.spaceType, 'PERSONAL');
      assert.equal(acc.scopeId, '1');
      assert.equal(acc.personalSpaceId, '1');
      assert.equal(acc.businessSpaceId, null);
      assert.equal(acc.computedBalance, 0);
      assert.equal(acc.openingReferenceCode, null);
      assert.equal(acc.status, 'ACTIF');

      assert.equal(sim.state.financialAccounts.length, 1);
      assert.equal(sim.state.financialAccounts[0].scopeId, 1);
      assert.equal(sim.state.financialAccounts[0].personalSpaceId, 1);
      assert.equal(sim.state.transactions.length, 0);

      const stats = sim.getStats();
      assert.equal(stats.commitCount, 1);
      assert.equal(stats.setConfigCalls.length, 1);
      assert.deepEqual(stats.setConfigCalls[0], {
        key: 'nkawari.auth_user_id',
        value: '10',
        isLocal: true,
      });
      assert.equal(stats.allocateCalls.length, 0);
    });

    it('crée un compte PERSONAL et BUSINESS avec openingBalance > 0 et alloue NW via fn_allocate_document_reference', async () => {
      const sim = createSimulatedLedgerDatabase();

      const accPerso = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Banque Perso',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 25000,
      });

      assert.equal(accPerso.scopeId, '1');
      assert.equal(accPerso.computedBalance, 25000);
      assert.match(accPerso.openingReferenceCode ?? '', /^NW-\d{4}-000001$/);

      const accBiz = await createLedgerAccount(sim.db, 10, {
        spaceType: 'BUSINESS',
        businessSpaceId: 11,
        activityId: 101,
        name: 'Caisse Boutique A1',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 50000,
      });

      assert.equal(accBiz.scopeId, '11');
      assert.equal(accBiz.personalSpaceId, null);
      assert.equal(accBiz.businessSpaceId, '11');
      assert.equal(accBiz.activityId, '101');
      assert.match(accBiz.openingReferenceCode ?? '', /^NW-\d{4}-000001$/);

      assert.equal(sim.state.transactions.length, 2);
      assert.equal(sim.state.transactions[0].entryKind, 'OPENING_BALANCE');
      assert.equal(sim.state.transactions[0].scopeId, 1);
      assert.equal(sim.state.transactions[0].personalSpaceId, 1);
      assert.equal(sim.state.transactions[1].entryKind, 'OPENING_BALANCE');
      assert.equal(sim.state.transactions[1].scopeId, 11);
      assert.equal(sim.state.transactions[1].personalSpaceId, null);
      assert.equal(sim.state.transactions[1].businessSpaceId, 11);
    });

    it('annule toute la création du compte (rollback) si l’allocation NW du solde initial échoue', async () => {
      const sim = createSimulatedLedgerDatabase({
        onBeforeAllocateRef: () => {
          throw new Error('Panne allocation NW');
        },
      });

      await assert.rejects(
        () =>
          createLedgerAccount(sim.db, 10, {
            spaceType: 'PERSONAL',
            name: 'Compte Rollback',
            accountKind: 'CASH',
            currency: 'XOF',
            openingBalance: 1000,
          }),
        /Panne allocation NW/
      );

      assert.equal(sim.state.financialAccounts.length, 0);
      assert.equal(sim.state.transactions.length, 0);
      assert.equal(sim.getStats().rollbackCount, 1);
    });
  });

  describe('B. Transactions simples (createLedgerTransaction)', () => {
    it('enregistre INCOME/EXPENSE en PERSONAL et BUSINESS avec scope_id, NW-YYYY-NNNNNN et validation timezone UTC', async () => {
      const sim = createSimulatedLedgerDatabase();

      const accPerso = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Perso TX',
        accountKind: 'CASH',
        currency: 'XOF',
      });
      const accBiz = await createLedgerAccount(sim.db, 10, {
        spaceType: 'BUSINESS',
        businessSpaceId: 11,
        activityId: 101,
        name: 'Biz TX',
        accountKind: 'BANK',
        currency: 'XOF',
      });

      // Date à cheval sur le 31 déc. 23h30 UTC-2 = 1er janv. 2026 01h30 UTC -> année UTC 2026 obligatoire
      const txUtcRollover = await createLedgerTransaction(sim.db, 10, {
        accountId: accPerso.id,
        direction: 'CREDIT',
        entryKind: 'INCOME',
        amount: 12500.5,
        label: 'Recette passage UTC 2026',
        occurredAt: '2025-12-31T23:30:00-02:00',
      });

      assert.equal(txUtcRollover.referenceCode, 'NW-2026-000001');
      assert.equal(txUtcRollover.scopeId, '1');
      assert.equal(txUtcRollover.personalSpaceId, '1');
      assert.equal(txUtcRollover.occurredAt, '2026-01-01T01:30:00.000Z');

      const txBiz = await createLedgerTransaction(sim.db, 10, {
        accountId: accBiz.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 3000,
        label: 'Achat stock',
        occurredAt: '2026-05-10T10:00:00Z',
      });

      assert.equal(txBiz.referenceCode, 'NW-2026-000001');
      assert.equal(txBiz.scopeId, '11');
      assert.equal(txBiz.personalSpaceId, null);
      assert.equal(txBiz.businessSpaceId, '11');
      assert.equal(txBiz.activityId, '101');
    });

    it('rejette les dates hors plage [2000..9999] ou invalides (400) et les comptes archivés (409)', async () => {
      const sim = createSimulatedLedgerDatabase();

      const acc = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Compte Validation Date',
        accountKind: 'CASH',
        currency: 'XOF',
      });

      for (const badDate of ['1999-12-31T23:59:59Z', 'not-a-date', 12345]) {
        await assert.rejects(
          () =>
            createLedgerTransaction(sim.db, 10, {
              accountId: acc.id,
              direction: 'CREDIT',
              amount: 500,
              label: 'Date invalide',
              occurredAt: badDate,
            }),
          (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
        );
      }

      sim.state.financialAccounts[0].isArchived = true;
      await assert.rejects(
        () =>
          createLedgerTransaction(sim.db, 10, {
            accountId: acc.id,
            direction: 'CREDIT',
            amount: 500,
            label: 'Compte archivé',
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });
  });

  describe('C. Transferts atomiques (createLedgerTransfer -> fn_create_transfer_atomic)', () => {
    it('exécute un transfert inter-espace (PERSONAL -> BUSINESS) via fn_create_transfer_atomic avec TRF et 2 NW', async () => {
      const sim = createSimulatedLedgerDatabase();

      const src = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Caisse Perso',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 15000,
      });
      const dst = await createLedgerAccount(sim.db, 10, {
        spaceType: 'BUSINESS',
        businessSpaceId: 11,
        activityId: 101,
        name: 'Banque Biz A1',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 5000,
      });

      const expectedDebitNw = `NW-${new Date().getUTCFullYear()}-000002`;
      const expectedCreditNw = `NW-${new Date().getUTCFullYear()}-000002`;
      const customGroupId = '11111111-1111-4111-8111-111111111111';
      const transfer = await createLedgerTransfer(sim.db, 10, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 6000,
        label: 'Apport trésorerie',
        transferGroupId: customGroupId,
        occurredAt: `${new Date().getUTCFullYear()}-07-01T12:00:00Z`,
      });

      assert.equal(transfer.entriesCount, 2);
      assert.equal(transfer.transferGroupId, customGroupId);
      assert.equal(
        transfer.transferReference,
        `TRF-${new Date().getUTCFullYear()}-000001`
      );
      assert.equal(transfer.debitReferenceCode, expectedDebitNw);
      assert.equal(transfer.creditReferenceCode, expectedCreditNw);

      assert.equal(sim.state.transfers.length, 1);
      const trf = sim.state.transfers[0];
      assert.equal(trf.sourceSpaceType, 'PERSONAL');
      assert.equal(trf.sourceScopeId, 1);
      assert.equal(
        trf.referenceCode,
        `TRF-${new Date().getUTCFullYear()}-000001`
      );

      const legs = sim.state.transactions.filter(
        (t) => t.transferGroupId === customGroupId
      );
      assert.equal(legs.length, 2);
      const debitLeg = legs.find((l) => l.direction === 'DEBIT');
      const creditLeg = legs.find((l) => l.direction === 'CREDIT');
      assert.ok(debitLeg && creditLeg);
      assert.equal(debitLeg.transferId, trf.id);
      assert.equal(creditLeg.transferId, trf.id);
      assert.equal(debitLeg.scopeId, 1);
      assert.equal(creditLeg.scopeId, 11);
      assert.equal(debitLeg.referenceCode, expectedDebitNw);
      assert.equal(creditLeg.referenceCode, expectedCreditNw);

      // Vérifie que la fonction SQL a bien été appelée
      assert.equal(sim.getStats().transferRpcCalls.length, 1);
    });

    it('annule la transaction si fn_create_transfer_atomic échoue (0 parent transfers, 0 jambe créée)', async () => {
      let failRpc = false;
      const sim = createSimulatedLedgerDatabase({
        onBeforeTransferRpc: () => {
          if (failRpc) {
            throw new Error('Failed query: fn_create_transfer_atomic', {
              cause: { code: '40001', message: 'could not serialize access' },
            });
          }
        },
      });

      const src = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Src Rollback RPC',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const dst = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Dst Rollback RPC',
        accountKind: 'BANK',
        currency: 'XOF',
      });

      failRpc = true;
      await assert.rejects(() =>
        createLedgerTransfer(sim.db, 10, {
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 4000,
          label: 'Transfert avorté',
          transferGroupId: '33333333-3333-4333-8333-333333333333',
          occurredAt: '2026-12-09T10:00:00.000Z',
        })
      );

      assert.equal(sim.state.transfers.length, 0);
      assert.equal(
        sim.state.transactions.filter((t) => t.entryKind === 'TRANSFER').length,
        0
      );
      assert.equal(sim.getStats().rollbackCount, 1);
    });

    it('rejette un transferGroupId non UUID (400), solde insuffisant (409), rejoue idempotemment si identique et rejette en 409 si différent', async () => {
      const sim = createSimulatedLedgerDatabase();

      const src = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Source',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const dst = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Cible',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const validOccurredAt = '2026-12-09T10:00:00.000Z';

      await assert.rejects(
        () =>
          createLedgerTransfer(sim.db, 10, {
            sourceAccountId: src.id,
            targetAccountId: dst.id,
            amount: 1000,
            transferGroupId: 'not-a-uuid',
            occurredAt: validOccurredAt,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 400
      );

      await assert.rejects(
        () =>
          createLedgerTransfer(sim.db, 10, {
            sourceAccountId: src.id,
            targetAccountId: dst.id,
            amount: 20000,
            transferGroupId: '44444444-4444-4444-8444-444444444444',
            occurredAt: validOccurredAt,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      const dupUuid = '22222222-2222-4222-8222-222222222222';
      const firstResult = await createLedgerTransfer(sim.db, 10, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 2000,
        label: 'Transfert idempotent test',
        transferGroupId: dupUuid,
        occurredAt: validOccurredAt,
      });

      // Rejeu exact -> renvoie exactement le résultat initial sans recréer ni incrémenter de compteur
      const replayResult = await createLedgerTransfer(sim.db, 10, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 2000,
        label: 'Transfert idempotent test',
        transferGroupId: dupUuid,
        occurredAt: validOccurredAt,
      });
      assert.deepEqual(replayResult, firstResult);
      assert.equal(sim.state.transfers.length, 1);

      // Rejeu avec même UUID mais montant différent -> 409 Conflict
      await assert.rejects(
        () =>
          createLedgerTransfer(sim.db, 10, {
            sourceAccountId: src.id,
            targetAccountId: dst.id,
            amount: 2500,
            label: 'Transfert idempotent test',
            transferGroupId: dupUuid,
            occurredAt: validOccurredAt,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('sérialise deux transferts concurrents via verrouillage FOR UPDATE : un seul réussit, aucun découvert', async () => {
      const sim = createSimulatedLedgerDatabase();

      const src = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Src Concurrence',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const dst = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Dst Concurrence',
        accountKind: 'BANK',
        currency: 'XOF',
        openingBalance: 0,
      });

      const lockAcquired = createDeferred();
      const releaseFirst = createDeferred();
      const fixedOccurredAt = '2026-12-09T10:00:00.000Z';

      const p1 = createLedgerTransfer(
        sim.db,
        10,
        {
          sourceAccountId: src.id,
          targetAccountId: dst.id,
          amount: 8000,
          label: 'Transfert 1',
          transferGroupId: '55555555-5555-4555-8555-555555555551',
          occurredAt: fixedOccurredAt,
        },
        {
          afterAccountLock: async () => {
            lockAcquired.resolve();
            await releaseFirst.promise;
          },
        }
      );

      await lockAcquired.promise;

      const p2 = createLedgerTransfer(sim.db, 10, {
        sourceAccountId: src.id,
        targetAccountId: dst.id,
        amount: 8000,
        label: 'Transfert 2',
        transferGroupId: '55555555-5555-4555-8555-555555555552',
        occurredAt: fixedOccurredAt,
      });

      releaseFirst.resolve();

      const results = await Promise.allSettled([p1, p2]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(rejected.length, 1);
      assert.ok(
        rejected[0].reason instanceof LedgerHttpError &&
          rejected[0].reason.statusCode === 409
      );
      assert.equal(sim.state.transfers.length, 1);
    });
  });

  describe('D. Compensations (createLedgerCompensation)', () => {
    it('compense une dépense avec NW-YYYY-NNNNNN, scope_id et refuse transfert, double compensation ou incohérence scope', async () => {
      const sim = createSimulatedLedgerDatabase();

      const acc = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Compte Compensation',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });
      const accDst = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Compte Cible',
        accountKind: 'BANK',
        currency: 'XOF',
      });

      const expense = await createLedgerTransaction(sim.db, 10, {
        accountId: acc.id,
        direction: 'DEBIT',
        entryKind: 'EXPENSE',
        amount: 3000,
        label: 'Dépense erronée',
      });

      const comp = await createLedgerCompensation(sim.db, 10, {
        originalTransactionId: expense.id,
      });

      assert.equal(comp.reversalOfId, expense.id);
      assert.match(comp.referenceCode, /^NW-\d{4}-\d{6}$/);

      const compRow = sim.state.transactions.find(
        (t) => t.id === Number(comp.id)
      );
      assert.ok(compRow);
      assert.equal(compRow.scopeId, 1);
      assert.equal(compRow.personalSpaceId, 1);
      assert.equal(compRow.referenceCode, comp.referenceCode);

      // Refus double compensation
      await assert.rejects(
        () =>
          createLedgerCompensation(sim.db, 10, {
            originalTransactionId: expense.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      // Refus compensation d'une jambe de transfert
      await createLedgerTransfer(sim.db, 10, {
        sourceAccountId: acc.id,
        targetAccountId: accDst.id,
        amount: 2000,
        transferGroupId: '66666666-6666-4666-8666-666666666666',
        occurredAt: '2026-12-09T10:00:00.000Z',
      });
      const transferLeg = sim.state.transactions.find(
        (t) => t.entryKind === 'TRANSFER'
      );
      assert.ok(transferLeg);
      await assert.rejects(
        () =>
          createLedgerCompensation(sim.db, 10, {
            originalTransactionId: transferLeg.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('rejette une incohérence de scope_id sur l’écriture d’origine (409) et sérialise deux compensations concurrentes', async () => {
      const sim = createSimulatedLedgerDatabase();

      const acc = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Compte Concurrence Comp',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 10000,
      });

      const txCorrupted = await createLedgerTransaction(sim.db, 10, {
        accountId: acc.id,
        direction: 'DEBIT',
        amount: 1000,
        label: 'TX désynchronisée',
      });
      // Corrompt scopeId sur la ligne en base
      const rawCorrupted = sim.state.transactions.find(
        (t) => t.id === Number(txCorrupted.id)
      )!;
      rawCorrupted.scopeId = 999;

      await assert.rejects(
        () =>
          createLedgerCompensation(sim.db, 10, {
            originalTransactionId: txCorrupted.id,
          }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );

      const txConcurrent = await createLedgerTransaction(sim.db, 10, {
        accountId: acc.id,
        direction: 'DEBIT',
        amount: 2000,
        label: 'TX double comp concurrente',
      });

      const results = await Promise.allSettled([
        createLedgerCompensation(sim.db, 10, {
          originalTransactionId: txConcurrent.id,
        }),
        createLedgerCompensation(sim.db, 10, {
          originalTransactionId: txConcurrent.id,
        }),
      ]);

      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(rejected.length, 1);
      assert.ok(
        rejected[0].reason instanceof LedgerHttpError &&
          rejected[0].reason.statusCode === 409
      );
    });
  });

  describe('E & F. Lecture (listUserTransactions) et Routeur Express + Mapping pg-errors.ts', () => {
    it('retourne referenceCode, scopeId, personalSpaceId et transferId via GET /api/ledger/transactions et filtre par utilisateur', async () => {
      const sim = createSimulatedLedgerDatabase();

      const accA = await createLedgerAccount(sim.db, 10, {
        spaceType: 'PERSONAL',
        name: 'Compte A',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 5000,
      });
      await createLedgerAccount(sim.db, 20, {
        spaceType: 'PERSONAL',
        name: 'Compte B',
        accountKind: 'CASH',
        currency: 'XOF',
        openingBalance: 9000,
      });
      await createLedgerTransaction(sim.db, 10, {
        accountId: accA.id,
        direction: 'CREDIT',
        amount: 1200,
        label: 'Recette A',
      });

      const directList = await listUserTransactions(sim.db, 10);
      assert.equal(directList.length, 2);
      for (const item of directList) {
        assert.match(item.referenceCode ?? '', /^NW-\d{4}-\d{6}$/);
        assert.equal(item.scopeId, '1');
        assert.equal(item.personalSpaceId, '1');
      }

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
        const resGet = await fetch(`${baseUrl}/api/ledger/transactions`);
        assert.equal(resGet.status, 200);
        const items = (await resGet.json()) as Array<{ referenceCode?: string }>;
        assert.equal(items.length, 2);
        assert.ok(items.every((i) => /^NW-\d{4}-\d{6}$/.test(i.referenceCode ?? '')));

        const resPostAcc = await fetch(`${baseUrl}/api/ledger/accounts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            spaceType: 'PERSONAL',
            name: 'Compte HTTP',
            accountKind: 'BANK',
            currency: 'XOF',
            openingBalance: 10000,
          }),
        });
        assert.equal(resPostAcc.status, 201);
        const createdAcc = (await resPostAcc.json()) as {
          id: string;
          scopeId: string;
          openingReferenceCode: string;
        };
        assert.equal(createdAcc.scopeId, '1');
        assert.match(createdAcc.openingReferenceCode, /^NW-\d{4}-\d{6}$/);

        const resPostTx = await fetch(`${baseUrl}/api/ledger/transactions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accountId: createdAcc.id,
            direction: 'DEBIT',
            amount: 2000,
            label: 'Dépense HTTP',
          }),
        });
        assert.equal(resPostTx.status, 201);
        const createdTx = (await resPostTx.json()) as {
          id: string;
          referenceCode: string;
        };
        assert.match(createdTx.referenceCode, /^NW-\d{4}-\d{6}$/);

        const resPostTrf = await fetch(`${baseUrl}/api/ledger/transfers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceAccountId: createdAcc.id,
            targetAccountId: accA.id,
            amount: 3000,
            label: 'Transfert HTTP',
            transferGroupId: '77777777-7777-4777-8777-777777777777',
            occurredAt: `${new Date().getUTCFullYear()}-12-09T10:00:00.000Z`,
          }),
        });
        assert.equal(resPostTrf.status, 201);
        const createdTrf = (await resPostTrf.json()) as {
          transferGroupId: string;
          entriesCount: number;
          transferReference: string;
          debitReferenceCode: string;
          creditReferenceCode: string;
        };
        assert.equal(createdTrf.entriesCount, 2);
        assert.match(createdTrf.transferReference, /^TRF-\d{4}-\d{6}$/);
        assert.match(createdTrf.debitReferenceCode, /^NW-\d{4}-\d{6}$/);
        assert.match(createdTrf.creditReferenceCode, /^NW-\d{4}-\d{6}$/);

        const resPostComp = await fetch(`${baseUrl}/api/ledger/compensations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            originalTransactionId: createdTx.id,
          }),
        });
        assert.equal(resPostComp.status, 201);
        const createdComp = (await resPostComp.json()) as {
          id: string;
          reversalOfId: string;
          referenceCode: string;
        };
        assert.equal(createdComp.reversalOfId, createdTx.id);
        assert.match(createdComp.referenceCode, /^NW-\d{4}-\d{6}$/);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
      }
    });

    it('mappe proprement 401 (req.user absent) et les SQLSTATE PostgreSQL (23505, 23514 interne/utilisateur/saturation, 42501, 40001, 40P01, 22004) sans fuite SQL et journalise sqlState + constraintName', async () => {
      const errorCases: Array<{
        pgError: Error;
        expectedStatus: number;
        expectedSqlState: string;
        expectedConstraint: string | null;
      }> = [
        {
          pgError: new Error('pg err', {
            cause: {
              code: '23505',
              constraint: 'uq_transfers_transfer_group_id',
              table: 'transfers',
              detail: 'Key (transfer_group_id)=(abc) already exists.',
            },
          }),
          expectedStatus: 409,
          expectedSqlState: '23505',
          expectedConstraint: 'uq_transfers_transfer_group_id',
        },
        {
          pgError: new Error('pg err', {
            cause: {
              code: '23514',
              constraint: 'chk_transactions_reference_strict',
              table: 'transactions',
            },
          }),
          expectedStatus: 500,
          expectedSqlState: '23514',
          expectedConstraint: 'chk_transactions_reference_strict',
        },
        {
          pgError: new Error('pg err', {
            cause: {
              code: '23514',
              constraint: 'chk_transactions_amount_positive',
              table: 'transactions',
            },
          }),
          expectedStatus: 400,
          expectedSqlState: '23514',
          expectedConstraint: 'chk_transactions_amount_positive',
        },
        {
          pgError: new Error('pg err', {
            cause: {
              code: '23514',
              message: 'Plafond compteur 999999 atteint (user=10, space=PERSONAL, scope=1, doc=NW, year=2026)',
            },
          }),
          expectedStatus: 409,
          expectedSqlState: '23514',
          expectedConstraint: null,
        },
        {
          pgError: new Error('pg err', {
            cause: {
              code: '42501',
              message: 'Contexte nkawari.auth_user_id discordant',
            },
          }),
          expectedStatus: 403,
          expectedSqlState: '42501',
          expectedConstraint: null,
        },
        {
          pgError: new Error('pg err', {
            cause: { code: '40001', message: 'could not serialize access' },
          }),
          expectedStatus: 409,
          expectedSqlState: '40001',
          expectedConstraint: null,
        },
        {
          pgError: new Error('pg err', {
            cause: { code: '40P01', message: 'deadlock detected' },
          }),
          expectedStatus: 409,
          expectedSqlState: '40P01',
          expectedConstraint: null,
        },
        {
          pgError: new Error('pg err', {
            cause: {
              code: '22004',
              message: 'null value not allowed in scope_id',
            },
          }),
          expectedStatus: 500,
          expectedSqlState: '22004',
          expectedConstraint: null,
        },
      ];

      for (const tc of errorCases) {
        const sim = createSimulatedLedgerDatabase({
          onAfterSelectThrow: () => {
            throw tc.pgError;
          },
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

        const loggedCalls: unknown[][] = [];
        const origConsoleError = console.error;
        console.error = (...args: unknown[]) => {
          loggedCalls.push(args);
        };

        try {
          const res = await fetch(`http://127.0.0.1:${addr.port}/api/ledger/transactions`);
          assert.equal(res.status, tc.expectedStatus);
          const body = (await res.json()) as { error?: string };
          assert.ok(typeof body.error === 'string' && body.error.length > 0);
          // Aucune fuite de nom de contrainte, GUC, SQLSTATE ou table SQL
          assert.doesNotMatch(
            body.error,
            /uq_|chk_|nkawari\.auth_user_id|scope_id|transfers|42501|23505|23514|40001|40P01|22004|999999/i
          );
          assert.ok(loggedCalls.length >= 1);
          const logMeta = loggedCalls[0][1] as Record<string, unknown>;
          assert.equal(logMeta.sqlState, tc.expectedSqlState);
          assert.equal(logMeta.constraintName, tc.expectedConstraint);
        } finally {
          console.error = origConsoleError;
          await new Promise<void>((resolve, reject) =>
            server.close((err) => (err ? reject(err) : resolve()))
          );
        }
      }

      // Vérifie également 401 si req.user est absent malgré passage du middleware
      const simClean = createSimulatedLedgerDatabase();
      const app401 = express();
      app401.use(express.json());
      app401.use(
        '/api/ledger',
        createLedgerRouter({
          authMiddleware: (_req, _res, next) => next(),
          database: simClean.db,
        })
      );

      const srv401 = http.createServer(app401);
      await new Promise<void>((resolve) => srv401.listen(0, '127.0.0.1', resolve));
      const addr401 = srv401.address();
      assert.ok(addr401 && typeof addr401 !== 'string');
      try {
        const res401 = await fetch(
          `http://127.0.0.1:${addr401.port}/api/ledger/transactions`
        );
        assert.equal(res401.status, 401);
      } finally {
        await new Promise<void>((resolve, reject) =>
          srv401.close((err) => (err ? reject(err) : resolve()))
        );
      }
    });
  });
});

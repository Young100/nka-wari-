/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { mapPostgresError } from '../../../../db/pg-errors.ts';
import {
  InvalidAuthenticatedUserIdError,
  type DatabaseTransaction,
  type TransactionCapableDatabase,
} from '../../../../db/index.ts';
import { resolveDbUserFromRequest } from '../../../../db/users.ts';
import type { AuthRequest } from '../../../../middleware/auth.ts';
import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  createLedgerCompensation,
  LedgerHttpError,
  type LedgerDatabase,
} from '../ledger.service.ts';

const pgDialect = new PgDialect();

function extractDrizzleSql(query: unknown): { text: string; params: unknown[] } {
  const compiled = pgDialect.sqlToQuery(query as SQL);
  return { text: compiled.sql, params: compiled.params };
}

interface SimTxOptions {
  origLookupRow?: { id: number; accountId: number } | null;
  accountRow?: {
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
  } | null;
  lockError?: unknown;
  lockRow?: Record<string, unknown> | null;
  existingReversalRow?: { id: number } | null;
  balanceCentsStr?: string;
  allocatedRef?: string;
  insertError?: unknown;
  insertedRow?: { id: number; referenceCode: string | null } | null;
}

function createSimulatedLedgerDb(opts: SimTxOptions) {
  const calls: Array<{ kind: string; detail: string; params?: unknown[] }> = [];
  let selectStep = 0;

  const makeSelectChain = () => {
    const chain: Record<string, unknown> = {};
    const step = selectStep++;
    const resolveRows = () => {
      if (step === 0) {
        calls.push({ kind: 'select', detail: 'origLookup' });
        return opts.origLookupRow ? [opts.origLookupRow] : [];
      }
      if (step === 1) {
        calls.push({ kind: 'select', detail: 'account_for_update' });
        return opts.accountRow ? [opts.accountRow] : [];
      }
      if (step === 2) {
        calls.push({ kind: 'select', detail: 'existingReversal' });
        return opts.existingReversalRow ? [opts.existingReversalRow] : [];
      }
      calls.push({ kind: 'select', detail: 'balance' });
      return [{ total: opts.balanceCentsStr ?? '1000.00' }];
    };
    chain.from = () => chain;
    chain.where = () => chain;
    chain.orderBy = () => chain;
    chain.for = () => {
      calls.push({ kind: 'for_update', detail: `select_step_${step}` });
      return chain;
    };
    chain.limit = () => Promise.resolve(resolveRows());
    chain.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(resolveRows()).then(res, rej);
    return chain;
  };

  const tx = {
    execute: async (query: unknown) => {
      const { text, params } = extractDrizzleSql(query);
      calls.push({ kind: 'execute', detail: text, params });
      if (text.includes('set_config')) {
        return { rows: [{ set_config: params[0] }] };
      }
      if (text.includes('fn_lock_transaction_for_compensation')) {
        if (opts.lockError) throw opts.lockError;
        return { rows: opts.lockRow ? [opts.lockRow] : [] };
      }
      if (text.includes('fn_allocate_document_reference')) {
        return { rows: [{ reference: opts.allocatedRef ?? 'NW-2026-000042' }] };
      }
      throw new Error(`Requête SQL inattendue dans la simulation: ${text}`);
    },
    select: () => makeSelectChain(),
    insert: () => ({
      values: (vals: unknown) => ({
        returning: async () => {
          calls.push({ kind: 'insert', detail: 'transactions', params: [vals] });
          if (opts.insertError) throw opts.insertError;
          return opts.insertedRow ? [opts.insertedRow] : [];
        },
      }),
    }),
  } as unknown as DatabaseTransaction;

  const database = {
    select: () => makeSelectChain(),
    transaction: async <T>(cb: (t: DatabaseTransaction) => Promise<T>) => cb(tx),
  } as unknown as LedgerDatabase & TransactionCapableDatabase;

  return { database, calls };
}

function makeBaseAccount() {
  return {
    id: 10,
    userId: 7,
    spaceType: 'PERSONAL',
    scopeId: 3,
    personalSpaceId: 3,
    businessSpaceId: null,
    activityId: null,
    name: 'Caisse Principale',
    accountKind: 'CASH',
    providerName: null,
    currency: 'XOF',
    isArchived: false,
    createdAt: new Date('2026-12-01T00:00:00Z'),
  };
}

function makeMinimalLockedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 99,
    account_id: 10,
    space_type: 'PERSONAL',
    scope_id: 3,
    personal_space_id: 3,
    business_space_id: null,
    activity_id: null,
    direction: 'DEBIT',
    entry_kind: 'EXPENSE',
    amount: '50.00',
    currency: 'XOF',
    label: 'Achat bureau',
    status: 'VALIDATED',
    transfer_id: null,
    transfer_group_id: null,
    reversal_of_id: null,
    ...overrides,
  };
}

describe('LOT-A-REVIEW & LOT-B-FIX — Vérifications hors ligne (statiques + simulation, SANS PostgreSQL réel)', () => {
  describe('Lot A — Audit statique de src/db/sql/a2_2b_1/006_compensation_lock_security_definer.sql', () => {
    const sql006Path = path.resolve(
      process.cwd(),
      'src/db/sql/a2_2b_1/006_compensation_lock_security_definer.sql'
    );
    const sql006 = fs.readFileSync(sql006Path, 'utf8');
    const sql006Code = sql006
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');

    it('impose le contexte nkawari.auth_user_id de façon inconditionnelle (sans bypass SESSION_USER ni NULL)', () => {
      assert.doesNotMatch(sql006Code, /IF\s+SESSION_USER\s*=/i);
      assert.doesNotMatch(sql006Code, /v_ctx_user\s+IS\s+NOT\s+NULL\s+AND/i);
      assert.match(
        sql006Code,
        /COALESCE\(pg_catalog\.current_setting\('nkawari\.auth_user_id',\s*true\),\s*''\)/
      );
      assert.match(sql006Code, /!\~\s*'\^\[1-9\]\[0-9\]\{0,9\}\$'/);
      assert.match(sql006Code, /v_ctx_uid_big\s*<\s*1\s+OR\s+v_ctx_uid_big\s*>\s*2147483647/);
      assert.match(sql006Code, /USING\s+ERRCODE\s*=\s*'42501'/);

      // Garde NULL 22004 avant comparaison numérique
      const nullGuardIdx = sql006Code.indexOf('IF p_user_id IS NULL OR p_tx_id IS NULL THEN');
      const cmpIdx = sql006Code.indexOf('IF v_ctx_uid_big <> p_user_id::BIGINT THEN');
      assert.ok(nullGuardIdx > 0 && cmpIdx > nullGuardIdx);
      assert.match(sql006Code, /ERRCODE\s*=\s*'22004'/);
      assert.match(sql006Code, /ERRCODE\s*=\s*'23514'/);
    });

    it('conserve SECURITY DEFINER, search_path sûr, moindre privilège et projection minimale de 16 colonnes', () => {
      assert.match(sql006Code, /SECURITY\s+DEFINER/);
      assert.match(sql006Code, /SET\s+search_path\s*=\s*pg_catalog,\s*pg_temp/);
      assert.match(sql006Code, /OWNER\s+TO\s+ai_studio_admin/);
      assert.match(
        sql006Code,
        /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_lock_transaction_for_compensation\(INTEGER,\s*INTEGER\)\s+FROM\s+PUBLIC/i
      );
      assert.match(
        sql006Code,
        /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_lock_transaction_for_compensation\(INTEGER,\s*INTEGER\)\s+TO\s+ai_studio_app_user/i
      );
      assert.match(sql006Code, /FROM\s+public\.transactions\s+AS\s+t/);
      assert.match(sql006Code, /AND\s+t\.user_id\s*=\s*v_ctx_uid_big::INTEGER/);
      assert.match(sql006Code, /\bFOR\s+UPDATE\b/);

      // Aucun privilège ni opération d'écriture sur public.transactions
      assert.doesNotMatch(sql006Code, /GRANT\s+[^;]*\b(UPDATE|DELETE|TRUNCATE)\b/i);
      assert.doesNotMatch(sql006Code, /\bUPDATE\s+public\.transactions\b/i);
      assert.doesNotMatch(sql006Code, /\bDELETE\s+FROM\s+public\.transactions\b/i);

      // Colonnes non utilisées exclues de RETURNS TABLE
      const rtMatch = /RETURNS\s+TABLE\s*\(([\s\S]*?)\)\s*LANGUAGE/i.exec(sql006Code);
      assert.ok(rtMatch, 'RETURNS TABLE introuvable');
      const rtBody = rtMatch[1];
      for (const excludedCol of [
        'user_id',
        'category',
        'channel',
        'reference_code',
        'occurred_at',
        'created_at',
      ]) {
        assert.equal(
          new RegExp(`\\b${excludedCol}\\b`).test(rtBody),
          false,
          `Colonne superflue présente dans RETURNS TABLE : ${excludedCol}`
        );
      }

      // Post-contrôle privilèges table + colonne présent
      assert.match(sql006Code, /has_any_column_privilege\('ai_studio_app_user',\s*'public\.transactions',\s*'UPDATE'\)/);
    });
  });

  describe('Lot A — Simulation hors ligne de createLedgerCompensation() et chaîne d’identité', () => {
    it('n’accepte jamais d’identifiant utilisateur depuis req.body/query/params (resolveDbUserFromRequest)', async () => {
      const req = {
        user: { uid: 'firebase-uid-7', email: 'u7@nkawari.bf' },
        body: { userId: 999, dbUserId: 999 },
        query: { userId: '999' },
        params: { userId: '999' },
      } as unknown as AuthRequest;

      let resolvedUid = '';
      const dbUser = await resolveDbUserFromRequest(req, {
        syncUser: async (uid, email) => {
          resolvedUid = uid;
          return {
            id: 7,
            uid,
            email,
            fullName: null,
            defaultCurrency: 'XOF',
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        },
      });
      assert.equal(resolvedUid, 'firebase-uid-7');
      assert.equal(dbUser.id, 7);
    });

    it('exécute set_config local puis fn_lock_transaction_for_compensation sans FOR UPDATE direct sur transactions', async () => {
      const sim = createSimulatedLedgerDb({
        origLookupRow: { id: 99, accountId: 10 },
        accountRow: makeBaseAccount(),
        lockRow: makeMinimalLockedRow(),
        existingReversalRow: null,
        allocatedRef: 'NW-2026-000123',
        insertedRow: { id: 100, referenceCode: 'NW-2026-000123' },
      });

      const result = await createLedgerCompensation(sim.database, 7, {
        originalTransactionId: 99,
      });

      assert.deepEqual(result, {
        id: '100',
        reversalOfId: '99',
        referenceCode: 'NW-2026-000123',
      });

      const setCfgCall = sim.calls.find(
        (c) => c.kind === 'execute' && c.detail.includes('set_config')
      );
      assert.ok(setCfgCall, 'set_config doit être exécuté dans la même transaction');
      assert.deepEqual(setCfgCall.params, ['7']);

      const lockCall = sim.calls.find(
        (c) => c.kind === 'execute' && c.detail.includes('fn_lock_transaction_for_compensation')
      );
      assert.ok(lockCall, 'fn_lock_transaction_for_compensation doit être appelée');
      assert.deepEqual(lockCall.params, [7, 99]);

      // Vérifie l'ordre : set_config -> lock compte (step 1) -> fn_lock_transaction_for_compensation
      const setCfgIdx = sim.calls.indexOf(setCfgCall);
      const accountLockIdx = sim.calls.findIndex(
        (c) => c.kind === 'for_update' && c.detail === 'select_step_1'
      );
      const txLockIdx = sim.calls.indexOf(lockCall);
      assert.ok(setCfgIdx < accountLockIdx && accountLockIdx < txLockIdx);

      // Aucun FOR UPDATE sur step 0 (origLookup) ou step 2/3
      assert.deepEqual(
        sim.calls.filter((c) => c.kind === 'for_update').map((c) => c.detail),
        ['select_step_1']
      );
    });

    it('rejette un dbUserId invalide (401) avant toute transaction DB', async () => {
      const sim = createSimulatedLedgerDb({});
      await assert.rejects(
        () => createLedgerCompensation(sim.database, 0, { originalTransactionId: 99 }),
        InvalidAuthenticatedUserIdError
      );
      assert.equal(sim.calls.length, 0);
    });

    it('mappe les refus 42501 (contexte absent/vide/malformé/discordant) en HTTP 403 AUTHORIZATION', () => {
      for (const message of [
        "Contexte d'identité applicatif nkawari.auth_user_id manquant ou invalide",
        "Contexte d'identité applicatif nkawari.auth_user_id hors plage",
        "Refus d'autorisation : nkawari.auth_user_id (10) <> p_user_id (20)",
      ]) {
        const mapped = mapPostgresError({ code: '42501', message });
        assert.equal(mapped.statusCode, 403);
        assert.equal(mapped.category, 'AUTHORIZATION');
      }
    });

    it('retourne 404 si fn_lock_transaction_for_compensation ne renvoie aucune ligne (autre utilisateur)', async () => {
      const sim = createSimulatedLedgerDb({
        origLookupRow: { id: 99, accountId: 10 },
        accountRow: makeBaseAccount(),
        lockRow: null,
      });

      await assert.rejects(
        () => createLedgerCompensation(sim.database, 7, { originalTransactionId: 99 }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 404
      );
    });

    it('retourne 409 si le compte retourné par fn_lock_transaction_for_compensation diverge du compte verrouillé', async () => {
      const sim = createSimulatedLedgerDb({
        origLookupRow: { id: 99, accountId: 10 },
        accountRow: makeBaseAccount(),
        lockRow: makeMinimalLockedRow({ account_id: 999 }),
      });

      await assert.rejects(
        () => createLedgerCompensation(sim.database, 7, { originalTransactionId: 99 }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('convertit un conflit concurrent 23505 sur uq_transactions_reversal_of_id en HTTP 409', async () => {
      const sim = createSimulatedLedgerDb({
        origLookupRow: { id: 99, accountId: 10 },
        accountRow: makeBaseAccount(),
        lockRow: makeMinimalLockedRow(),
        existingReversalRow: null,
        allocatedRef: 'NW-2026-000124',
        insertError: {
          code: '23505',
          constraint: 'uq_transactions_reversal_of_id',
          table: 'transactions',
        },
      });

      await assert.rejects(
        () => createLedgerCompensation(sim.database, 7, { originalTransactionId: 99 }),
        (err: unknown) => err instanceof LedgerHttpError && err.statusCode === 409
      );
    });

    it('échoue en fail-closed si la ligne retournée par la fonction est corrompue', async () => {
      const sim = createSimulatedLedgerDb({
        origLookupRow: { id: 99, accountId: 10 },
        accountRow: makeBaseAccount(),
        lockRow: makeMinimalLockedRow({ amount: null }),
      });

      await assert.rejects(
        () => createLedgerCompensation(sim.database, 7, { originalTransactionId: 99 }),
        /invalide/i
      );
    });
  });

  describe('Lot B — Audit statique de ledger.security.test.ts Section 6 (conformité POST_PHASE2)', () => {
    const secTestPath = path.resolve(
      process.cwd(),
      'src/server/modules/ledger/__tests__/ledger.security.test.ts'
    );
    const secTest = fs.readFileSync(secTestPath, 'utf8');
    const sec6Start = secTest.indexOf("describe('6. Vérification de l’index unique partiel");
    const sec7Start = secTest.indexOf("describe('7. Idempotence réelle des transferts");
    assert.ok(sec6Start > 0 && sec7Start > sec6Start);
    const sec6 = secTest.slice(sec6Start, sec7Start);

    it('crée personal_spaces, positionne nkawari.auth_user_id et utilise fn_allocate_document_reference sans contourner les contraintes', () => {
      assert.match(sec6, /pg_catalog\.set_config\('nkawari\.auth_user_id',\s*\$1,\s*true\)/);
      assert.match(sec6, /INSERT INTO public\.personal_spaces/);
      assert.match(
        sec6,
        /public\.fn_allocate_document_reference\(\$1::integer,\s*'PERSONAL'::text,\s*\$2::integer,\s*'NW'::text,\s*\$3::timestamptz\)/
      );
      assert.match(sec6, /scope_id,\s*personal_space_id/);
      assert.match(sec6, /reference_code,\s*reversal_of_id,\s*occurred_at/);
      assert.match(sec6, /SAVEPOINT sp_dup/);
      assert.match(sec6, /ROLLBACK TO SAVEPOINT sp_dup/);
      assert.match(sec6, /'23505'/);
      assert.match(sec6, /'uq_transactions_reversal_of_id'/);
      assert.doesNotMatch(sec6, /DISABLE\s+TRIGGER|DROP\s+CONSTRAINT|session_replication_role/i);
    });
  });
});

/// <reference types="node" />
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import type { FinancialAccount } from '../../shared/types.ts';
import type { CreateTransferDto, RawApiTransferResultDto } from '../../types/dto.ts';
import {
  createTransferAttemptRegistry,
  executeTransferWithSync,
} from '../useWorkspaceController.ts';
import {
  AuthenticatedLedgerRepository,
  DemoLedgerRepository,
} from '../../repositories/ledger.repository.ts';
import { createDemoWorkspaceStore } from '../../services/data-source.service.ts';
import { createApiService } from '../../services/api.service.ts';
import { AppError } from '../../utils/errors.ts';

function makeAccounts(
  sourceBalance = 120000,
  targetBalance = 35000,
  sourceCurrency: 'XOF' | 'EUR' = 'XOF',
  targetCurrency: 'XOF' | 'EUR' = 'XOF'
): FinancialAccount[] {
  return [
    {
      id: 'acc-src',
      spaceType: 'PERSONAL',
      name: 'Orange Money Perso',
      accountKind: 'ORANGE_MONEY',
      providerName: 'Orange Money',
      currency: sourceCurrency,
      computedBalance: sourceBalance,
      status: 'ACTIF',
    },
    {
      id: 'acc-tgt',
      spaceType: 'PERSONAL',
      name: 'Caisse Espèces',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: targetCurrency,
      computedBalance: targetBalance,
      status: 'ACTIF',
    },
    {
      id: 'acc-alt',
      spaceType: 'PERSONAL',
      name: 'Banque Secondaire',
      accountKind: 'BANK',
      providerName: 'Banque',
      currency: 'XOF',
      computedBalance: 500000,
      status: 'ACTIF',
    },
  ];
}

describe('C.1-FIX-01 — Idempotence contrôleur executeTransferWithSync (P1-01)', () => {
  it('1. Un nouveau transfert avec solde insuffisant est bloqué localement sans appeler le repository', async () => {
    const registry = createTransferAttemptRegistry();
    let repoCalls = 0;

    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: {
            sourceAccountId: 'acc-src',
            targetAccountId: 'acc-tgt',
            amount: 100000,
            label: 'Nouveau transfert sans provision',
            transferGroupId: '11111111-1111-4111-8111-111111111101',
            occurredAt: '2026-12-15T10:00:00.000Z',
          },
          accounts: makeAccounts(45000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async () => {
            repoCalls += 1;
            throw new Error('Ne doit pas être appelé');
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: [] }),
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === 'VALIDATION' &&
        /Solde insuffisant/i.test(err.message)
    );

    assert.equal(repoCalls, 0);
    assert.equal(registry.size, 0);

    // Une seconde tentative avec la même clé reste également bloquée localement
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: {
            sourceAccountId: 'acc-src',
            targetAccountId: 'acc-tgt',
            amount: 100000,
            label: 'Nouveau transfert sans provision',
            transferGroupId: '11111111-1111-4111-8111-111111111101',
            occurredAt: '2026-12-15T10:00:00.000Z',
          },
          accounts: makeAccounts(45000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async () => {
            repoCalls += 1;
            throw new Error('Ne doit pas être appelé');
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: [] }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'VALIDATION'
    );
    assert.equal(repoCalls, 0);
  });

  it('2. Un nouveau transfert avec solde suffisant atteint le repository avec transferGroupId et payload intacts', async () => {
    const registry = createTransferAttemptRegistry();
    const sentPayloads: CreateTransferDto[] = [];
    const groupId = '11111111-1111-4111-8111-111111111102';
    const occurredAt = '2026-12-15T10:05:00.000Z';

    const result = await executeTransferWithSync({
      payload: {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 25000,
        label: 'Approvisionnement caisse',
        transferGroupId: groupId,
        occurredAt,
      },
      accounts: makeAccounts(120000, 35000),
      mode: 'AUTHENTICATED',
      initiatedAttempts: registry,
      createTransfer: async (input) => {
        sentPayloads.push(input);
        return {
          transferGroupId: input.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000010',
          debitReferenceCode: 'NW-2026-000021',
          creditReferenceCode: 'NW-2026-000022',
        };
      },
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: makeAccounts(95000, 60000),
      }),
    });

    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].transferGroupId, groupId);
    assert.equal(sentPayloads[0].occurredAt, occurredAt);
    assert.equal(sentPayloads[0].sourceAccountId, 'acc-src');
    assert.equal(sentPayloads[0].targetAccountId, 'acc-tgt');
    assert.equal(sentPayloads[0].amount, 25000);
    assert.equal(sentPayloads[0].label, 'Approvisionnement caisse');
    assert.equal(result.transferGroupId, groupId);
    assert.equal(result.sourceBalanceAfter, 95000);
    assert.equal(result.targetBalanceAfter, 60000);
  });

  it('3, 4 & 5. Une tentative existante atteint le repository au rejeu même si le solde local actualisé est insuffisant, en conservant clé et payload exacts', async () => {
    const registry = createTransferAttemptRegistry();
    const receivedCalls: CreateTransferDto[] = [];
    const groupId = '11111111-1111-4111-8111-111111111103';
    const occurredAt = '2026-12-15T10:10:00.000Z';

    const originalPayload: CreateTransferDto = {
      sourceAccountId: 'acc-src',
      targetAccountId: 'acc-tgt',
      amount: 100000,
      label: 'Loyer bureau',
      transferGroupId: groupId,
      occurredAt,
      transferScope: 'INTERNAL',
      sourceAmount: 100000,
      targetAmount: 100000,
      sourceCurrency: 'XOF',
      targetCurrency: 'XOF',
      exchangeRate: 1,
      fees: 0,
    };

    // 1re tentative : le serveur enregistre l'opération mais la réponse réseau est perdue
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: originalPayload,
          accounts: makeAccounts(120000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async (input) => {
            receivedCalls.push(input);
            throw new AppError(
              'Impossible de joindre le serveur. Vérifiez votre connexion internet et réessayez.',
              { code: 'NETWORK', retryable: true }
            );
          },
          syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'NETWORK'
    );

    assert.equal(receivedCalls.length, 1);

    // 2e tentative : le solde local a été actualisé et ne couvre plus 100 000 (20 000 restant)
    const replayResult = await executeTransferWithSync({
      payload: originalPayload,
      accounts: makeAccounts(20000, 135000),
      mode: 'AUTHENTICATED',
      initiatedAttempts: registry,
      createTransfer: async (input) => {
        receivedCalls.push(input);
        return {
          transferGroupId: input.transferGroupId,
          entriesCount: 2,
          transferReference: 'TRF-2026-000011',
          debitReferenceCode: 'NW-2026-000023',
          creditReferenceCode: 'NW-2026-000024',
        };
      },
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: makeAccounts(20000, 135000),
      }),
    });

    assert.equal(receivedCalls.length, 2);
    assert.deepEqual(receivedCalls[1], receivedCalls[0]);
    assert.equal(receivedCalls[1].transferGroupId, groupId);
    assert.equal(receivedCalls[1].occurredAt, occurredAt);
    assert.equal(replayResult.transferGroupId, groupId);
    assert.equal(replayResult.transferReference, 'TRF-2026-000011');
    assert.equal(replayResult.sourceBalanceAfter, 20000);
    assert.equal(replayResult.targetBalanceAfter, 135000);
  });

  it('6. Un changement de compte, de montant ou de devise avec la même clé n’est pas considéré comme un rejeu valide', async () => {
    const registry = createTransferAttemptRegistry();
    const sentToBackend: CreateTransferDto[] = [];
    const groupId = '11111111-1111-4111-8111-111111111104';
    const occurredAt = '2026-12-15T10:15:00.000Z';

    const initialPayload: CreateTransferDto = {
      sourceAccountId: 'acc-src',
      targetAccountId: 'acc-tgt',
      amount: 100000,
      label: 'Transfert initial',
      transferGroupId: groupId,
      occurredAt,
    };

    // Enregistrement initial dont la réponse a été perdue
    await assert.rejects(() =>
      executeTransferWithSync({
        payload: initialPayload,
        accounts: makeAccounts(120000, 35000),
        mode: 'AUTHENTICATED',
        initiatedAttempts: registry,
        createTransfer: async (input) => {
          sentToBackend.push(input);
          throw new AppError('Timeout réseau', { code: 'NETWORK', retryable: true });
        },
        syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
      })
    );
    assert.equal(sentToBackend.length, 1);

    const lowBalanceAccounts = makeAccounts(20000, 135000);

    // 6a. Changement de montant (90 000 > 20 000) -> refusé (pas de contournement de solde)
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: { ...initialPayload, amount: 90000 },
          accounts: lowBalanceAccounts,
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async (input) => {
            sentToBackend.push(input);
            throw new Error('Ne doit pas passer comme rejeu valide');
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: lowBalanceAccounts }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'VALIDATION'
    );

    // 6b. Changement de compte destination avec solde bas -> refusé
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: { ...initialPayload, targetAccountId: 'acc-alt' },
          accounts: lowBalanceAccounts,
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async (input) => {
            sentToBackend.push(input);
            throw new Error('Ne doit pas passer comme rejeu valide');
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: lowBalanceAccounts }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'VALIDATION'
    );

    // 6c. Changement de compte source (acc-alt -> acc-src, montant 100 000 <= 500 000) ->
    // conserve la même clé et laisse le backend rejeter en 409 CONFLICT
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: { ...initialPayload, sourceAccountId: 'acc-alt' },
          accounts: lowBalanceAccounts,
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async (input) => {
            sentToBackend.push(input);
            assert.equal(input.transferGroupId, groupId);
            throw new AppError(
              'Conflit d’idempotence : cette clé de transfert est déjà utilisée pour une autre opération.',
              { code: 'CONFLICT', status: 409, retryable: false }
            );
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: lowBalanceAccounts }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'CONFLICT' && err.status === 409
    );
    assert.equal(sentToBackend.length, 2);

    // 6d. Changement de devise sur les comptes -> pas considéré comme rejeu valide -> bloqué si solde bas
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: initialPayload,
          accounts: makeAccounts(20000, 135000, 'EUR', 'EUR'),
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async (input) => {
            sentToBackend.push(input);
            throw new Error('Ne doit pas passer comme rejeu valide');
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: lowBalanceAccounts }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'VALIDATION'
    );
    assert.equal(sentToBackend.length, 2);

    // 6e. Changement de montant couvert par le solde local (15 000 <= 20 000) ->
    // le contrôleur ne génère PAS une nouvelle clé et laisse le backend rejeter en 409
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: { ...initialPayload, amount: 15000 },
          accounts: lowBalanceAccounts,
          mode: 'AUTHENTICATED',
          initiatedAttempts: registry,
          createTransfer: async (input) => {
            sentToBackend.push(input);
            assert.equal(input.transferGroupId, groupId);
            throw new AppError(
              'Conflit d’idempotence : cette clé de transfert est déjà utilisée pour une autre opération.',
              { code: 'CONFLICT', status: 409, retryable: false }
            );
          },
          syncAfterTransfer: async () => ({ ok: true, accounts: lowBalanceAccounts }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'CONFLICT' && err.status === 409
    );
    assert.equal(sentToBackend.length, 3);
  });

  it('7. Une erreur du backend (409, 500, 401, réseau) reste propagée et n’est jamais convertie en succès', async () => {
    const registry = createTransferAttemptRegistry();
    const statuses: Array<{ status: number; code: AppError['code']; message: string }> = [
      { status: 409, code: 'CONFLICT', message: 'Conflit d’idempotence serveur' },
      { status: 500, code: 'SERVER', message: 'Erreur interne temporaire' },
      { status: 401, code: 'UNAUTHORIZED', message: 'Session expirée' },
    ];

    for (let i = 0; i < statuses.length; i++) {
      const tc = statuses[i];
      await assert.rejects(
        () =>
          executeTransferWithSync({
            payload: {
              sourceAccountId: 'acc-src',
              targetAccountId: 'acc-tgt',
              amount: 10000,
              label: `Erreur backend ${tc.status}`,
              transferGroupId: `22222222-2222-4222-8222-22222222220${i}`,
              occurredAt: '2026-12-15T10:20:00.000Z',
            },
            accounts: makeAccounts(120000, 35000),
            mode: 'AUTHENTICATED',
            initiatedAttempts: registry,
            createTransfer: async () => {
              throw new AppError(tc.message, {
                code: tc.code,
                status: tc.status,
                retryable: tc.status >= 500,
              });
            },
            syncAfterTransfer: async () => ({ ok: true, accounts: [] }),
          }),
        (err: unknown) =>
          err instanceof AppError && err.code === tc.code && err.status === tc.status
      );
    }
  });

  it('8. Aucun deuxième transfert créé en DemoLedgerRepository ni sur chaîne HTTP AuthenticatedLedgerRepository lors d’un rejeu après baisse de solde', async () => {
    // 8a. Chemin DemoLedgerRepository
    const store = createDemoWorkspaceStore();
    const demoRepo = new DemoLedgerRepository(store);
    const demoRegistry = createTransferAttemptRegistry();
    const xofAccounts = store.accounts.filter(
      (a) => a.spaceType === 'PERSONAL' && a.currency === 'XOF'
    );
    assert.ok(xofAccounts.length >= 2);
    const src = xofAccounts[0];
    const tgt = xofAccounts[1];
    const largeAmount = Math.max(1000, src.computedBalance - 100);
    const demoKey = '33333333-3333-4333-8333-333333333301';
    const demoOccurredAt = '2026-12-15T10:30:00.000Z';
    const demoPayload: CreateTransferDto = {
      sourceAccountId: src.id,
      targetAccountId: tgt.id,
      amount: largeAmount,
      label: 'Transfert démo quasi-total',
      transferGroupId: demoKey,
      occurredAt: demoOccurredAt,
    };

    let simulateLostResponse = true;
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: demoPayload,
          accounts: store.accounts.map((a) => ({ ...a })),
          mode: 'DEMO',
          initiatedAttempts: demoRegistry,
          createTransfer: async (input) => {
            const persisted = await demoRepo.createTransfer(input);
            if (simulateLostResponse) {
              simulateLostResponse = false;
              throw new AppError('Réponse interrompue', { code: 'NETWORK', retryable: true });
            }
            return persisted;
          },
          syncAfterTransfer: async () => ({
            ok: true,
            accounts: store.accounts.map((a) => ({ ...a })),
            transactions: [...store.transactions],
          }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'NETWORK'
    );

    const updatedDemoSrc = store.accounts.find((a) => a.id === src.id)!;
    assert.equal(updatedDemoSrc.computedBalance, 100);

    const demoReplay = await executeTransferWithSync({
      payload: demoPayload,
      accounts: store.accounts.map((a) => ({ ...a })),
      mode: 'DEMO',
      initiatedAttempts: demoRegistry,
      createTransfer: (input) => demoRepo.createTransfer(input),
      syncAfterTransfer: async () => ({
        ok: true,
        accounts: store.accounts.map((a) => ({ ...a })),
        transactions: [...store.transactions],
      }),
    });

    const createdDemoLegs = store.transactions.filter(
      (t) => t.transferGroupId === `trf-${demoKey}`
    );
    assert.equal(createdDemoLegs.length, 2);
    assert.equal(demoReplay.transferGroupId, `trf-${demoKey}`);
    assert.equal(demoReplay.sourceBalanceAfter, 100);

    // 8b. Chemin AuthenticatedLedgerRepository + Express HTTP local
    const serverTransfers = new Map<
      string,
      {
        payload: CreateTransferDto;
        result: RawApiTransferResultDto;
      }
    >();
    let currentServerSrcBalance = 120000;
    let currentServerTgtBalance = 35000;
    let dropFirstHttpResponse = true;

    const app = express();
    app.use(express.json());
    app.post('/api/ledger/transfers', (req, res) => {
      const body = req.body as CreateTransferDto;
      const existing = serverTransfers.get(body.transferGroupId);
      if (existing) {
        if (
          existing.payload.sourceAccountId !== body.sourceAccountId ||
          existing.payload.targetAccountId !== body.targetAccountId ||
          existing.payload.amount !== body.amount ||
          existing.payload.occurredAt !== body.occurredAt ||
          existing.payload.label !== body.label
        ) {
          res.status(409).json({
            error:
              'Conflit d’idempotence : cette clé de transfert est déjà utilisée pour une autre opération.',
          });
          return;
        }
        res.status(201).json(existing.result);
        return;
      }

      if (currentServerSrcBalance < body.amount) {
        res.status(409).json({ error: 'Solde insuffisant côté serveur.' });
        return;
      }

      currentServerSrcBalance -= body.amount;
      currentServerTgtBalance += body.amount;
      const result: RawApiTransferResultDto = {
        transferGroupId: body.transferGroupId,
        entriesCount: 2,
        transferReference: 'TRF-2026-000088',
        debitReferenceCode: 'NW-2026-000150',
        creditReferenceCode: 'NW-2026-000151',
      };
      serverTransfers.set(body.transferGroupId, { payload: body, result });

      if (dropFirstHttpResponse) {
        dropFirstHttpResponse = false;
        req.socket.destroy();
        return;
      }
      res.status(201).json(result);
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const origFetch = globalThis.fetch;
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      return origFetch(url.startsWith('/') ? `${baseUrl}${url}` : url, init);
    };

    try {
      const api = createApiService(async () => 'fake-token');
      const authRepo = new AuthenticatedLedgerRepository(api);
      const authRegistry = createTransferAttemptRegistry();
      const authKey = '44444444-4444-4444-8444-444444444401';
      const authPayload: CreateTransferDto = {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 100000,
        label: 'Transfert HTTP avec perte réponse',
        transferGroupId: authKey,
        occurredAt: '2026-12-15T10:35:00.000Z',
      };

      await assert.rejects(() =>
        executeTransferWithSync({
          payload: authPayload,
          accounts: makeAccounts(120000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: authRegistry,
          createTransfer: (input) => authRepo.createTransfer(input),
          syncAfterTransfer: async () => ({
            ok: true,
            accounts: makeAccounts(currentServerSrcBalance, currentServerTgtBalance),
          }),
        })
      );

      assert.equal(serverTransfers.size, 1);
      assert.equal(currentServerSrcBalance, 20000);

      // Rejeu alors que le solde local actualisé reflète déjà 20 000 (< 100 000)
      const replayed = await executeTransferWithSync({
        payload: authPayload,
        accounts: makeAccounts(currentServerSrcBalance, currentServerTgtBalance),
        mode: 'AUTHENTICATED',
        initiatedAttempts: authRegistry,
        createTransfer: (input) => authRepo.createTransfer(input),
        syncAfterTransfer: async () => ({
          ok: true,
          accounts: makeAccounts(currentServerSrcBalance, currentServerTgtBalance),
        }),
      });

      assert.equal(serverTransfers.size, 1);
      assert.equal(currentServerSrcBalance, 20000);
      assert.equal(currentServerTgtBalance, 135000);
      assert.equal(replayed.transferGroupId, authKey);
      assert.equal(replayed.transferReference, 'TRF-2026-000088');
    } finally {
      globalThis.fetch = origFetch;
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

describe('C.1-FIX-02 — Persistance sessionStorage et interaction C.1-FIX-01 + C.1-FIX-02', () => {
  it('7 & 8. Simule un rechargement complet après perte réseau + solde rafraîchi insuffisant : restaure depuis sessionStorage et permet le rejeu idempotent sans doublon', async () => {
    const { createBrowserTransferIntentStorage } = await import(
      '../../utils/transfer-intent-storage.ts'
    );
    const { hydrateTransferAttemptRegistryFromStorage } = await import(
      '../useWorkspaceController.ts'
    );

    const backingMap = new Map<string, string>();
    const fakeSessionStorage = {
      get length() {
        return backingMap.size;
      },
      key(i: number) {
        return Array.from(backingMap.keys())[i] ?? null;
      },
      getItem: (k: string) => backingMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backingMap.set(k, v);
      },
      removeItem: (k: string) => {
        backingMap.delete(k);
      },
    };
    const storage = createBrowserTransferIntentStorage(fakeSessionStorage);

    const serverTransfers = new Map<
      string,
      { payload: CreateTransferDto; result: RawApiTransferResultDto }
    >();
    let serverSrcBalance = 120000;
    let serverTgtBalance = 35000;
    let dropFirstResponse = true;

    const app = express();
    app.use(express.json());
    app.post('/api/ledger/transfers', (req, res) => {
      const body = req.body as CreateTransferDto;
      const existing = serverTransfers.get(body.transferGroupId);
      if (existing) {
        res.status(201).json(existing.result);
        return;
      }
      serverSrcBalance -= body.amount;
      serverTgtBalance += body.amount;
      const result: RawApiTransferResultDto = {
        transferGroupId: body.transferGroupId,
        entriesCount: 2,
        transferReference: 'TRF-2026-000202',
        debitReferenceCode: 'NW-2026-000401',
        creditReferenceCode: 'NW-2026-000402',
      };
      serverTransfers.set(body.transferGroupId, { payload: body, result });
      if (dropFirstResponse) {
        dropFirstResponse = false;
        req.socket.destroy();
        return;
      }
      res.status(201).json(result);
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      return origFetch(url.startsWith('/') ? `${baseUrl}${url}` : url, init);
    };

    try {
      const api = createApiService(async () => 'fake-token');
      const authRepo = new AuthenticatedLedgerRepository(api);
      const groupId = '55555555-5555-4555-8555-555555555501';
      const occurredAt = '2026-12-15T11:00:00.000Z';
      const payload: CreateTransferDto = {
        sourceAccountId: 'acc-src',
        targetAccountId: 'acc-tgt',
        amount: 100000,
        label: 'Transfert perdu avant reload',
        transferGroupId: groupId,
        occurredAt,
      };

      const session1Registry = createTransferAttemptRegistry();
      await assert.rejects(() =>
        executeTransferWithSync({
          payload,
          accounts: makeAccounts(120000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: session1Registry,
          intentPersistence: {
            storage,
            mode: 'AUTHENTICATED',
            ownerUid: 'uid-alice',
            spaceKind: 'PERSONAL',
            activeBusinessId: null,
            personalSpaceId: 'pers-alice',
          },
          createTransfer: (input) => authRepo.createTransfer(input),
          syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
        })
      );

      assert.equal(serverTransfers.size, 1);
      assert.equal(serverSrcBalance, 20000);
      assert.equal(backingMap.size, 1, 'L’intention UNCERTAIN reste en sessionStorage');

      // Simulation complète d'un rechargement de page : nouveau registre React vide + comptes rafraîchis à 20 000
      const reloadedRegistry = createTransferAttemptRegistry();
      const reloadedAccounts = makeAccounts(serverSrcBalance, serverTgtBalance);
      const restoredState = hydrateTransferAttemptRegistryFromStorage({
        storage,
        registry: reloadedRegistry,
        mode: 'AUTHENTICATED',
        ownerUid: 'uid-alice',
        spaceKind: 'PERSONAL',
        activeBusinessId: null,
        accounts: reloadedAccounts,
      });

      assert.equal(restoredState.status, 'RESTORED');
      assert.equal(restoredState.intent?.transferGroupId, groupId);
      assert.equal(restoredState.intent?.occurredAt, occurredAt);

      // Rejeu après rechargement avec solde local déjà abaissé à 20 000 (< 100 000)
      const replayResult = await executeTransferWithSync({
        payload,
        accounts: reloadedAccounts,
        mode: 'AUTHENTICATED',
        initiatedAttempts: reloadedRegistry,
        intentPersistence: {
          storage,
          mode: 'AUTHENTICATED',
          ownerUid: 'uid-alice',
          spaceKind: 'PERSONAL',
          activeBusinessId: null,
          personalSpaceId: 'pers-alice',
        },
        createTransfer: (input) => authRepo.createTransfer(input),
        syncAfterTransfer: async () => ({
          ok: true,
          accounts: reloadedAccounts,
        }),
      });

      assert.equal(serverTransfers.size, 1, 'Aucun doublon créé après reload');
      assert.equal(replayResult.transferGroupId, groupId);
      assert.equal(replayResult.transferReference, 'TRF-2026-000202');
      assert.equal(backingMap.size, 0, 'Suppression propre après confirmation');
    } finally {
      globalThis.fetch = origFetch;
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('9, 12 & 15. Bloque payload modifié après restauration, bloque CONFLICT sans régénérer de clé, nettoie sur rejet définitif et refuse si sessionStorage bloqué', async () => {
    const { createBrowserTransferIntentStorage } = await import(
      '../../utils/transfer-intent-storage.ts'
    );
    const { hydrateTransferAttemptRegistryFromStorage } = await import(
      '../useWorkspaceController.ts'
    );

    const backingMap = new Map<string, string>();
    const fakeSessionStorage = {
      getItem: (k: string) => backingMap.get(k) ?? null,
      setItem: (k: string, v: string) => backingMap.set(k, v),
      removeItem: (k: string) => backingMap.delete(k),
    };
    const storage = createBrowserTransferIntentStorage(fakeSessionStorage);

    const groupId = '66666666-6666-4666-8666-666666666601';
    const occurredAt = '2026-12-15T11:15:00.000Z';
    const basePayload: CreateTransferDto = {
      sourceAccountId: 'acc-src',
      targetAccountId: 'acc-tgt',
      amount: 100000,
      label: 'Test blocage post-reload',
      transferGroupId: groupId,
      occurredAt,
    };

    // 1. Rejet métier définitif (400 VALIDATION) -> nettoie proprement sessionStorage
    const rejRegistry = createTransferAttemptRegistry();
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: basePayload,
          accounts: makeAccounts(120000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: rejRegistry,
          intentPersistence: {
            storage,
            mode: 'AUTHENTICATED',
            ownerUid: 'uid-bob',
            spaceKind: 'PERSONAL',
            activeBusinessId: null,
            personalSpaceId: null,
          },
          createTransfer: async () => {
            throw new AppError('Devise refusée', { code: 'VALIDATION', status: 400 });
          },
          syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
        }),
      (err: unknown) => err instanceof AppError && err.status === 400
    );
    assert.equal(backingMap.size, 0, 'Un rejet 400 doit nettoyer l’intention');

    // 2. Erreur réseau -> conservé, puis rechargement simulé avec payload modifié -> bloqué (pas de contournement)
    await assert.rejects(() =>
      executeTransferWithSync({
        payload: basePayload,
        accounts: makeAccounts(120000, 35000),
        mode: 'AUTHENTICATED',
        initiatedAttempts: createTransferAttemptRegistry(),
        intentPersistence: {
          storage,
          mode: 'AUTHENTICATED',
          ownerUid: 'uid-bob',
          spaceKind: 'PERSONAL',
          activeBusinessId: null,
          personalSpaceId: null,
        },
        createTransfer: async () => {
          throw new AppError('Timeout', { code: 'NETWORK', retryable: true });
        },
        syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
      })
    );
    assert.equal(backingMap.size, 1);

    const reloadedRegistry = createTransferAttemptRegistry();
    hydrateTransferAttemptRegistryFromStorage({
      storage,
      registry: reloadedRegistry,
      mode: 'AUTHENTICATED',
      ownerUid: 'uid-bob',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts: makeAccounts(20000, 135000),
    });

    // Montant modifié 90 000 (> 20 000) -> refusé localement (pas de contournement de solde)
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: { ...basePayload, amount: 90000 },
          accounts: makeAccounts(20000, 135000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: reloadedRegistry,
          intentPersistence: {
            storage,
            mode: 'AUTHENTICATED',
            ownerUid: 'uid-bob',
            spaceKind: 'PERSONAL',
            activeBusinessId: null,
            personalSpaceId: null,
          },
          createTransfer: async () => {
            throw new Error('Ne doit pas appeler le backend');
          },
          syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'VALIDATION'
    );

    // Montant modifié couvert par le solde (10 000 <= 20 000) avec même clé -> bloqué CONFLICT (ne régénère jamais de clé)
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: { ...basePayload, amount: 10000 },
          accounts: makeAccounts(20000, 135000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: reloadedRegistry,
          intentPersistence: {
            storage,
            mode: 'AUTHENTICATED',
            ownerUid: 'uid-bob',
            spaceKind: 'PERSONAL',
            activeBusinessId: null,
            personalSpaceId: null,
          },
          createTransfer: async () => {
            throw new Error('Ne doit pas appeler le backend');
          },
          syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
        }),
      (err: unknown) => err instanceof AppError && err.code === 'CONFLICT'
    );

    // Une tentative ultérieure tant que CONFLICT n'est pas réconcilié reste bloquée
    const afterConflict = hydrateTransferAttemptRegistryFromStorage({
      storage,
      registry: createTransferAttemptRegistry(),
      mode: 'AUTHENTICATED',
      ownerUid: 'uid-bob',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts: makeAccounts(20000, 135000),
    });
    assert.equal(afterConflict.status, 'CONFLICT');

    // 3. sessionStorage indisponible / bloqué -> refus propre
    const blockedStorage = createBrowserTransferIntentStorage({
      getItem: () => {
        throw new Error('Blocked');
      },
      setItem: () => {
        throw new Error('Blocked');
      },
      removeItem: () => {
        throw new Error('Blocked');
      },
    });
    await assert.rejects(
      () =>
        executeTransferWithSync({
          payload: basePayload,
          accounts: makeAccounts(120000, 35000),
          mode: 'AUTHENTICATED',
          initiatedAttempts: createTransferAttemptRegistry(),
          intentPersistence: {
            storage: blockedStorage,
            mode: 'AUTHENTICATED',
            ownerUid: 'uid-bob',
            spaceKind: 'PERSONAL',
            activeBusinessId: null,
            personalSpaceId: null,
          },
          createTransfer: async () => {
            throw new Error('Ne doit pas être appelé si sessionStorage bloqué');
          },
          syncAfterTransfer: async () => ({ ok: false, accounts: [] }),
        }),
      /sessionStorage/i
    );
  });
});


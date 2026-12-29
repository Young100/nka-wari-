/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FinancialAccount } from '../../shared/types.ts';
import type { CreateTransferDto } from '../../types/dto.ts';
import { AppError } from '../errors.ts';
import {
  TRANSFER_INTENT_TTL_MS,
  buildCanonicalTransferAttemptFingerprint,
  buildTransferIntentSpaceContext,
  buildTransferIntentStorageKey,
  classifyTransferFailure,
  createBrowserTransferIntentStorage,
  type StorageLike,
} from '../transfer-intent-storage.ts';

function createMemoryStorage(): StorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeAccounts(): FinancialAccount[] {
  return [
    {
      id: 'acc-p1',
      spaceType: 'PERSONAL',
      name: 'Orange Money Perso',
      accountKind: 'ORANGE_MONEY',
      providerName: 'Orange Money',
      currency: 'XOF',
      computedBalance: 150000,
      status: 'ACTIF',
    },
    {
      id: 'acc-p2',
      spaceType: 'PERSONAL',
      name: 'Caisse Perso',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      computedBalance: 50000,
      status: 'ACTIF',
    },
    {
      id: 'acc-b1-a',
      spaceType: 'BUSINESS',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Caisse Biz 1',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      computedBalance: 200000,
      status: 'ACTIF',
    },
    {
      id: 'acc-b1-b',
      spaceType: 'BUSINESS',
      businessSpaceId: 'biz-1',
      activityId: 'act-1',
      name: 'Banque Biz 1',
      accountKind: 'BANK',
      providerName: 'Coris',
      currency: 'XOF',
      computedBalance: 300000,
      status: 'ACTIF',
    },
    {
      id: 'acc-b2-a',
      spaceType: 'BUSINESS',
      businessSpaceId: 'biz-2',
      activityId: 'act-2',
      name: 'Caisse Biz 2',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
      computedBalance: 100000,
      status: 'ACTIF',
    },
    {
      id: 'acc-b2-b',
      spaceType: 'BUSINESS',
      businessSpaceId: 'biz-2',
      activityId: 'act-2',
      name: 'Banque Biz 2',
      accountKind: 'BANK',
      providerName: 'BOA',
      currency: 'XOF',
      computedBalance: 120000,
      status: 'ACTIF',
    },
  ];
}

function makePayload(
  overrides: Partial<CreateTransferDto> = {}
): CreateTransferDto {
  return {
    sourceAccountId: 'acc-p1',
    targetAccountId: 'acc-p2',
    amount: 75000,
    label: 'Approvisionnement caisse',
    transferGroupId: 'aaaaaaaa-1111-4111-8111-111111111111',
    occurredAt: '2026-12-15T09:00:00.000Z',
    transferScope: 'INTERNAL',
    sourceAmount: 75000,
    targetAmount: 75000,
    sourceCurrency: 'XOF',
    targetCurrency: 'XOF',
    exchangeRate: 1,
    fees: 0,
    ...overrides,
  };
}

describe('C.1-FIX-02 — Module sessionStorage transfer-intent-storage', () => {
  it('1, 2 & 3. Persiste INITIATED sans données sensibles, maintient UNCERTAIN après échec réseau, et supprime proprement après confirmation', () => {
    const mem = createMemoryStorage();
    const storage = createBrowserTransferIntentStorage(mem);
    const accounts = makeAccounts();
    const payload = makePayload();
    const fingerprint = buildCanonicalTransferAttemptFingerprint(payload, payload);

    const saveRes = storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceContext: buildTransferIntentSpaceContext({
        mode: 'AUTHENTICATED',
        spaceKind: 'PERSONAL',
        activeBusinessId: null,
        personalSpaceId: 'pers-1',
        accounts,
        sourceAccountId: payload.sourceAccountId,
        targetAccountId: payload.targetAccountId,
      }),
      payload,
      fingerprint,
      nowMs: Date.parse('2026-12-15T09:00:01.000Z'),
    });

    assert.equal(saveRes.ok, true);
    const key = buildTransferIntentStorageKey('AUTHENTICATED', 'user-1');
    const raw = mem.getItem(key);
    assert.ok(raw, 'La clé sessionStorage doit exister dès INITIATED');
    assert.equal(raw.includes('computedBalance'), false);
    assert.equal(raw.includes('token'), false);
    assert.equal(raw.includes('password'), false);

    const uncertainRes = storage.markUncertain({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      transferGroupId: payload.transferGroupId,
      errorMessage: 'Timeout réseau',
      nowMs: Date.parse('2026-12-15T09:00:05.000Z'),
    });
    assert.equal(uncertainRes.ok, true);
    if (uncertainRes.ok) {
      assert.equal(uncertainRes.intent.state, 'UNCERTAIN');
      assert.equal(uncertainRes.intent.transferGroupId, payload.transferGroupId);
      assert.equal(uncertainRes.intent.occurredAt, payload.occurredAt);
    }

    const loaded = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts,
      nowMs: Date.parse('2026-12-15T09:05:00.000Z'),
    });
    assert.equal(loaded.status, 'RESTORED');
    if (loaded.status === 'RESTORED') {
      assert.equal(loaded.intent.transferGroupId, payload.transferGroupId);
      assert.equal(loaded.intent.occurredAt, payload.occurredAt);
      assert.equal(loaded.intent.payload.amount, 75000);
    }

    // Confirmation serveur -> suppression propre
    storage.removeIntent({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      transferGroupId: payload.transferGroupId,
    });
    assert.equal(mem.getItem(key), null);
    const afterClean = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts,
    });
    assert.equal(afterClean.status, 'EMPTY');
  });

  it('3b. Autorise la reprise d’un conflit serveur uniquement avec la même empreinte canonique', () => {
    const mem = createMemoryStorage();
    const storage = createBrowserTransferIntentStorage(mem);
    const accounts = makeAccounts();
    const payload = makePayload();
    const fingerprint = buildCanonicalTransferAttemptFingerprint(payload, payload);
    const context = buildTransferIntentSpaceContext({
      mode: 'AUTHENTICATED',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      personalSpaceId: 'pers-1',
      accounts,
      sourceAccountId: payload.sourceAccountId,
      targetAccountId: payload.targetAccountId,
    });

    assert.equal(storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceContext: context,
      payload,
      fingerprint,
    }).ok, true);

    assert.equal(storage.markConflict({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      transferGroupId: payload.transferGroupId,
      errorMessage: 'HTTP 409 unique index conflict',
    }).ok, true);

    const samePayloadRetry = storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceContext: context,
      payload,
      fingerprint,
    });
    assert.equal(samePayloadRetry.ok, true);
    if (samePayloadRetry.ok) assert.equal(samePayloadRetry.intent.state, 'INITIATED');

    storage.markConflict({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      transferGroupId: payload.transferGroupId,
      errorMessage: 'Conflit à nouveau',
    });

    const changedPayload = makePayload({ amount: 76000 });
    const changedFingerprint = buildCanonicalTransferAttemptFingerprint(changedPayload);
    const changedRetry = storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceContext: context,
      payload: changedPayload,
      fingerprint: changedFingerprint,
    });
    assert.equal(changedRetry.ok, false);
    if (!changedRetry.ok) assert.equal(changedRetry.status, 'CONFLICT');
  });

  it('4. Classe correctement rejet définitif (400/403/404) vs erreur incertaine (réseau/timeout/5xx) vs conflit (409)', () => {
    assert.equal(
      classifyTransferFailure(
        new AppError('Validation échouée', { code: 'VALIDATION', status: 400 })
      ).disposition,
      'DEFINITIVE_REJECTION'
    );
    assert.equal(
      classifyTransferFailure(
        new AppError('Accès refusé', { code: 'FORBIDDEN', status: 403 })
      ).disposition,
      'DEFINITIVE_REJECTION'
    );
    assert.equal(
      classifyTransferFailure(
        new AppError('Compte introuvable', { code: 'NOT_FOUND', status: 404 })
      ).disposition,
      'DEFINITIVE_REJECTION'
    );
    assert.equal(
      classifyTransferFailure(
        new AppError('Conflit', { code: 'CONFLICT', status: 409 })
      ).disposition,
      'CONFLICT'
    );
    assert.equal(
      classifyTransferFailure(
        new AppError('Erreur 503', { code: 'SERVER', status: 503, retryable: true })
      ).disposition,
      'UNCERTAIN'
    );
    assert.equal(
      classifyTransferFailure(
        new AppError('Réseau coupé', { code: 'NETWORK', retryable: true })
      ).disposition,
      'UNCERTAIN'
    );
    assert.equal(
      classifyTransferFailure(new Error('ETIMEDOUT socket hang up')).disposition,
      'UNCERTAIN'
    );
  });

  it('10 & 11. Isole strictement par utilisateur et par espace professionnel (aucun mélange)', () => {
    const mem = createMemoryStorage();
    const storage = createBrowserTransferIntentStorage(mem);
    const accounts = makeAccounts();
    const biz1Payload = makePayload({
      sourceAccountId: 'acc-b1-a',
      targetAccountId: 'acc-b1-b',
      transferGroupId: 'bbbbbbbb-1111-4111-8111-111111111111',
    });

    storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-A',
      spaceContext: buildTransferIntentSpaceContext({
        mode: 'AUTHENTICATED',
        spaceKind: 'BUSINESS',
        activeBusinessId: 'biz-1',
        personalSpaceId: null,
        accounts,
        sourceAccountId: biz1Payload.sourceAccountId,
        targetAccountId: biz1Payload.targetAccountId,
      }),
      payload: biz1Payload,
      fingerprint: buildCanonicalTransferAttemptFingerprint(biz1Payload),
    });

    // User B ne voit jamais l'intention de User A
    const userBLoaded = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-B',
      spaceKind: 'BUSINESS',
      activeBusinessId: 'biz-1',
      accounts,
    });
    assert.equal(userBLoaded.status, 'EMPTY');

    // User A sur biz-2 ne restaure pas l'intention de biz-1
    const biz2Loaded = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-A',
      spaceKind: 'BUSINESS',
      activeBusinessId: 'biz-2',
      accounts,
    });
    assert.equal(biz2Loaded.status, 'EMPTY');

    // User A sur PERSONAL ne restaure pas l'intention de biz-1
    const personalLoaded = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-A',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts,
    });
    assert.equal(personalLoaded.status, 'EMPTY');

    // User A sur biz-1 restaure bien son intention intacte
    const biz1Loaded = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-A',
      spaceKind: 'BUSINESS',
      activeBusinessId: 'biz-1',
      accounts,
    });
    assert.equal(biz1Loaded.status, 'RESTORED');
    if (biz1Loaded.status === 'RESTORED') {
      assert.equal(biz1Loaded.intent.transferGroupId, biz1Payload.transferGroupId);
    }
  });

  it('13. Détecte l’expiration (TTL 7 jours) sans supprimer ni régénérer une nouvelle clé', () => {
    const mem = createMemoryStorage();
    const storage = createBrowserTransferIntentStorage(mem);
    const accounts = makeAccounts();
    const payload = makePayload();
    const t0 = Date.parse('2026-12-01T10:00:00.000Z');

    storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceContext: buildTransferIntentSpaceContext({
        mode: 'AUTHENTICATED',
        spaceKind: 'PERSONAL',
        activeBusinessId: null,
        personalSpaceId: 'pers-1',
        accounts,
        sourceAccountId: payload.sourceAccountId,
        targetAccountId: payload.targetAccountId,
      }),
      payload,
      fingerprint: buildCanonicalTransferAttemptFingerprint(payload),
      nowMs: t0,
    });

    const expiredLoad = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts,
      nowMs: t0 + TRANSFER_INTENT_TTL_MS + 1000,
    });
    assert.equal(expiredLoad.status, 'EXPIRED');
    if (expiredLoad.status === 'EXPIRED') {
      assert.equal(expiredLoad.intent.transferGroupId, payload.transferGroupId);
    }
    // Ne doit pas avoir été effacée automatiquement ni convertie
    assert.ok(mem.getItem(buildTransferIntentStorageKey('AUTHENTICATED', 'user-1')));
  });

  it('14. Détecte la corruption JSON, version invalide ou divergence d’empreinte sans reconstruire de payload ni régénérer de clé', () => {
    const mem = createMemoryStorage();
    const storage = createBrowserTransferIntentStorage(mem);
    const accounts = makeAccounts();
    const key = buildTransferIntentStorageKey('AUTHENTICATED', 'user-1');

    // 14a. JSON corrompu
    mem.setItem(key, '{corrupted_json');
    const jsonCorrupt = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts,
    });
    assert.equal(jsonCorrupt.status, 'CORRUPTED');

    // 14b. Champ sensible injecté / schéma strict violé
    const payload = makePayload();
    mem.setItem(
      key,
      JSON.stringify({
        version: 1,
        intents: [
          {
            version: 1,
            ownerUid: 'user-1',
            spaceContext: buildTransferIntentSpaceContext({
              mode: 'AUTHENTICATED',
              spaceKind: 'PERSONAL',
              activeBusinessId: null,
              personalSpaceId: 'pers-1',
              accounts,
              sourceAccountId: payload.sourceAccountId,
              targetAccountId: payload.targetAccountId,
            }),
            transferGroupId: payload.transferGroupId,
            occurredAt: payload.occurredAt,
            payload: { ...payload, amount: 999999 }, // Altéré par rapport à l'empreinte !
            fingerprint: buildCanonicalTransferAttemptFingerprint(payload),
            createdAt: '2026-12-15T09:00:00.000Z',
            updatedAt: '2026-12-15T09:00:00.000Z',
            state: 'UNCERTAIN',
          },
        ],
      })
    );
    const fpCorrupt = storage.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
      accounts,
    });
    assert.equal(fpCorrupt.status, 'CORRUPTED');
  });

  it('15. Signale proprement sessionStorage indisponible ou bloqué sans prétendre que la persistance est active', () => {
    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error('SecurityError: sessionStorage is disabled');
      },
      setItem() {
        throw new Error('SecurityError: sessionStorage is disabled');
      },
      removeItem() {
        throw new Error('SecurityError: sessionStorage is disabled');
      },
    };
    const blocked = createBrowserTransferIntentStorage(throwingStorage);
    assert.equal(blocked.probe().available, false);

    const loadRes = blocked.loadActive({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-1',
      spaceKind: 'PERSONAL',
      activeBusinessId: null,
    });
    assert.equal(loadRes.status, 'UNAVAILABLE');
    assert.equal(loadRes.storageAvailable, false);

    const nullStorage = createBrowserTransferIntentStorage(null);
    assert.equal(nullStorage.probe().available, false);
  });

  it('10b. Nettoie strictement les intentions sur déconnexion (clearOwner) ou changement d’utilisateur (clearAuthenticatedExcept)', () => {
    const mem = createMemoryStorage();
    const storage = createBrowserTransferIntentStorage(mem);
    const accounts = makeAccounts();
    const payloadA = makePayload({
      transferGroupId: 'cccccccc-1111-4111-8111-111111111111',
    });
    const payloadB = makePayload({
      transferGroupId: 'dddddddd-1111-4111-8111-111111111111',
    });

    storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-A',
      spaceContext: buildTransferIntentSpaceContext({
        mode: 'AUTHENTICATED',
        spaceKind: 'PERSONAL',
        activeBusinessId: null,
        personalSpaceId: 'pers-A',
        accounts,
        sourceAccountId: payloadA.sourceAccountId,
        targetAccountId: payloadA.targetAccountId,
      }),
      payload: payloadA,
      fingerprint: buildCanonicalTransferAttemptFingerprint(payloadA),
    });
    storage.saveInitiated({
      mode: 'AUTHENTICATED',
      ownerUid: 'user-B',
      spaceContext: buildTransferIntentSpaceContext({
        mode: 'AUTHENTICATED',
        spaceKind: 'PERSONAL',
        activeBusinessId: null,
        personalSpaceId: 'pers-B',
        accounts,
        sourceAccountId: payloadB.sourceAccountId,
        targetAccountId: payloadB.targetAccountId,
      }),
      payload: payloadB,
      fingerprint: buildCanonicalTransferAttemptFingerprint(payloadB),
    });

    // Changement vers user-B : supprime les clés des autres utilisateurs authentifiés
    storage.clearAuthenticatedExcept('user-B');
    assert.equal(
      mem.getItem(buildTransferIntentStorageKey('AUTHENTICATED', 'user-A')),
      null
    );
    assert.ok(
      mem.getItem(buildTransferIntentStorageKey('AUTHENTICATED', 'user-B'))
    );

    // Déconnexion de user-B : supprime sa clé
    storage.clearOwner('AUTHENTICATED', 'user-B');
    assert.equal(
      mem.getItem(buildTransferIntentStorageKey('AUTHENTICATED', 'user-B')),
      null
    );
  });
});

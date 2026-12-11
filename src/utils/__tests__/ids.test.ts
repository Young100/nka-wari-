/// <reference types="node" />
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createTechnicalId, type TechnicalIdPrefix } from '../ids.ts';

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SAMPLE_PREFIXES: TechnicalIdPrefix[] = [
  'biz',
  'act',
  'acc',
  'tx',
  'tx-open',
  'tx-d',
  'tx-c',
  'tx-comp',
  'trf',
  'pay',
  'exp',
  'bud',
  'sav',
  'contrib',
  'cl',
  'qt',
  'inv',
  'avo',
  'line',
  'msg-u',
  'msg-m',
  'msg-w',
];

describe('Lot A2.1 — Tests unitaires createTechnicalId (src/utils/ids.ts)', () => {
  const realCrypto = globalThis.crypto;
  const originalCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const originalMathRandom = Math.random;
  const originalDateNow = Date.now;

  afterEach(() => {
    if (originalCryptoDesc) {
      Object.defineProperty(globalThis, 'crypto', originalCryptoDesc);
    } else {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        writable: true,
        value: realCrypto,
      });
    }
    Math.random = originalMathRandom;
    Date.now = originalDateNow;
  });

  it('T1 & T2 & T3: génère 1 000 identifiants successifs sans aucune collision, avec préfixe respecté et UUID v4 valide', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      const id = createTechnicalId('tx');
      assert.ok(id.startsWith('tx-'), `Préfixe manquant sur ${id}`);
      const uuidPart = id.slice('tx-'.length);
      assert.match(uuidPart, UUID_V4_REGEX, `UUID v4 invalide : ${uuidPart}`);
      generated.add(id);
    }
    assert.equal(generated.size, 1000);

    for (const prefix of SAMPLE_PREFIXES) {
      const id = createTechnicalId(prefix);
      assert.ok(id.startsWith(`${prefix}-`), `Préfixe ${prefix} non respecté`);
      const uuidPart = id.slice(prefix.length + 1);
      assert.match(uuidPart, UUID_V4_REGEX);
    }
  });

  it('T4: utilise crypto.randomUUID() en priorité lorsque disponible', () => {
    let randomUuidCalls = 0;
    let getRandomValuesCalls = 0;

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        randomUUID: () => {
          randomUuidCalls += 1;
          return 'A1B2C3D4-E5F6-4789-ABCD-0123456789AB';
        },
        getRandomValues: () => {
          getRandomValuesCalls += 1;
          throw new Error('getRandomValues ne devrait pas être appelé');
        },
      },
    });

    const id = createTechnicalId('acc');
    assert.equal(randomUuidCalls, 1);
    assert.equal(getRandomValuesCalls, 0);
    assert.equal(id, 'acc-a1b2c3d4-e5f6-4789-abcd-0123456789ab');
  });

  it('T5: bascule sur crypto.getRandomValues() pour produire un UUID v4 RFC 4122 conforme si randomUUID() est absent', () => {
    let getRandomValuesCalls = 0;

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        randomUUID: undefined,
        getRandomValues: <T extends ArrayBufferView<ArrayBuffer>>(arr: T): T => {
          getRandomValuesCalls += 1;
          return realCrypto.getRandomValues(arr) as T;
        },
      },
    });

    const seen = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const id = createTechnicalId('inv');
      assert.ok(id.startsWith('inv-'));
      const uuidPart = id.slice('inv-'.length);
      assert.match(uuidPart, UUID_V4_REGEX);
      seen.add(id);
    }
    assert.equal(getRandomValuesCalls, 100);
    assert.equal(seen.size, 100);
  });

  it('T6: échoue explicitement avec une erreur claire si randomUUID() et getRandomValues() sont indisponibles', () => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });

    assert.throws(
      () => createTechnicalId('line'),
      /source cryptographique fiable/i
    );

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {},
    });

    assert.throws(
      () => createTechnicalId('msg-u'),
      /source cryptographique fiable/i
    );
  });

  it('T7: ne recourt jamais à Math.random() ni à Date.now() (ni en mode randomUUID, ni en mode getRandomValues)', () => {
    Math.random = () => {
      throw new Error('Math.random ne doit jamais être appelé');
    };
    Date.now = () => {
      throw new Error('Date.now ne doit jamais être appelé');
    };

    const id1 = createTechnicalId('msg-u');
    assert.match(id1.slice('msg-u-'.length), UUID_V4_REGEX);

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        getRandomValues: <T extends ArrayBufferView<ArrayBuffer>>(arr: T): T =>
          realCrypto.getRandomValues(arr) as T,
      },
    });

    const id2 = createTechnicalId('line');
    assert.match(id2.slice('line-'.length), UUID_V4_REGEX);
  });

  it('Rejette un préfixe vide ou invalide avec une erreur explicite', () => {
    assert.throws(
      () => createTechnicalId('' as TechnicalIdPrefix),
      /Préfixe d’identifiant technique invalide/i
    );
  });
});

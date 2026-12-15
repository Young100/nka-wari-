/**
 * Générateur centralisé d’identifiants techniques pour Nka Wari (Lot A2.1).
 *
 * Ce module est strictement réservé aux identifiants techniques internes
 * (clés primaires locales, clés React, identifiants de liaison).
 * Il ne doit jamais être utilisé pour générer des références commerciales
 * (DEV, FAC, AVO, PAY, NW, ACT).
 *
 * Indépendant de React et du DOM.
 */

export type TechnicalIdPrefix =
  | 'pers'
  | 'biz'
  | 'act'
  | 'acc'
  | 'tx'
  | 'tx-open'
  | 'tx-d'
  | 'tx-c'
  | 'tx-comp'
  | 'trf'
  | 'pay'
  | 'exp'
  | 'bud'
  | 'sav'
  | 'contrib'
  | 'cl'
  | 'qt'
  | 'inv'
  | 'avo'
  | 'rem'
  | 'line'
  | 'msg-u'
  | 'msg-m'
  | 'msg-w';

const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, idx) =>
  idx.toString(16).padStart(2, '0')
);

function formatUuidV4FromBytes(bytes: Uint8Array): string {
  // Positionnement des bits RFC 4122 : version 4 (0100) et variant (10xx)
  const b6 = (bytes[6] & 0x0f) | 0x40;
  const b8 = (bytes[8] & 0x3f) | 0x80;

  return (
    `${HEX_TABLE[bytes[0]]}${HEX_TABLE[bytes[1]]}${HEX_TABLE[bytes[2]]}${HEX_TABLE[bytes[3]]}-` +
    `${HEX_TABLE[bytes[4]]}${HEX_TABLE[bytes[5]]}-` +
    `${HEX_TABLE[b6]}${HEX_TABLE[bytes[7]]}-` +
    `${HEX_TABLE[b8]}${HEX_TABLE[bytes[9]]}-` +
    `${HEX_TABLE[bytes[10]]}${HEX_TABLE[bytes[11]]}${HEX_TABLE[bytes[12]]}${HEX_TABLE[bytes[13]]}${HEX_TABLE[bytes[14]]}${HEX_TABLE[bytes[15]]}`
  );
}

function generateSecureUuidV4(): string {
  const cryptoApi = globalThis.crypto;

  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    const uuid = cryptoApi.randomUUID();
    if (typeof uuid === 'string' && uuid.length > 0) {
      return uuid.toLowerCase();
    }
  }

  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    return formatUuidV4FromBytes(bytes);
  }

  throw new Error(
    'Impossible de générer un identifiant technique sécurisé : aucune source cryptographique fiable (crypto.randomUUID ou crypto.getRandomValues) n’est disponible.'
  );
}

export function createTechnicalId(prefix: TechnicalIdPrefix): string {
  if (typeof prefix !== 'string' || prefix.trim().length === 0) {
    throw new Error(
      'Préfixe d’identifiant technique invalide ou manquant.'
    );
  }
  return `${prefix}-${generateSecureUuidV4()}`;
}

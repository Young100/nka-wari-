import { z } from 'zod';
import type { FinancialAccount, SpaceKind } from '../shared/types.ts';
import type { CreateTransferDto } from '../types/dto.ts';
import {
  transferGroupIdSchema,
  transferOccurredAtSchema,
} from '../schemas/transactions.schema.ts';
import { normalizeAppError } from './errors.ts';

export const TRANSFER_INTENT_STORAGE_VERSION = 1 as const;
export const TRANSFER_INTENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TRANSFER_INTENT_STORAGE_KEY_PREFIX = 'nkawari:transfer_intent:v1:';
const TRANSFER_INTENT_PROBE_KEY = 'nkawari:transfer_intent:probe';

export type TransferIntentState =
  | 'INITIATED'
  | 'UNCERTAIN'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'CONFLICT';

export type TransferErrorDisposition =
  | 'CONFLICT'
  | 'DEFINITIVE_REJECTION'
  | 'UNCERTAIN';

const spaceKindSchema = z.enum(['PERSONAL', 'BUSINESS']);
const modeSchema = z.enum(['DEMO', 'AUTHENTICATED']);
const currencySchema = z.enum(['XOF', 'EUR', 'USD']);

export const transferIntentSpaceContextSchema = z
  .object({
    mode: modeSchema,
    spaceKind: spaceKindSchema,
    activeBusinessId: z.string().min(1).nullable(),
    personalSpaceId: z.string().min(1).nullable(),
    sourceSpaceType: spaceKindSchema,
    sourceBusinessSpaceId: z.string().min(1).nullable(),
    targetSpaceType: spaceKindSchema,
    targetBusinessSpaceId: z.string().min(1).nullable(),
  })
  .strict();

export type TransferIntentSpaceContext = z.infer<typeof transferIntentSpaceContextSchema>;

export const transferIntentPayloadSchema = z
  .object({
    sourceAccountId: z.string().trim().min(1),
    targetAccountId: z.string().trim().min(1),
    amount: z.number().finite().positive(),
    label: z.string().trim().min(1),
    transferGroupId: transferGroupIdSchema,
    occurredAt: transferOccurredAtSchema,
    transferScope: z.enum(['INTERNAL', 'INTER_SPACE']).optional(),
    sourceAmount: z.number().finite().positive().optional(),
    targetAmount: z.number().finite().positive().optional(),
    sourceCurrency: currencySchema.optional(),
    targetCurrency: currencySchema.optional(),
    exchangeRate: z.number().finite().positive().optional(),
    fees: z.number().finite().min(0).optional(),
  })
  .strict();

export const persistedTransferIntentSchema = z
  .object({
    version: z.literal(TRANSFER_INTENT_STORAGE_VERSION),
    ownerUid: z.string().trim().min(1),
    spaceContext: transferIntentSpaceContextSchema,
    transferGroupId: transferGroupIdSchema,
    occurredAt: transferOccurredAtSchema,
    payload: transferIntentPayloadSchema,
    fingerprint: z.string().min(1),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    state: z.enum(['INITIATED', 'UNCERTAIN', 'CONFIRMED', 'REJECTED', 'CONFLICT']),
    lastErrorMessage: z.string().max(400).nullable().optional(),
  })
  .strict();

export type PersistedTransferIntent = z.infer<typeof persistedTransferIntentSchema>;

const persistedTransferIntentEnvelopeSchema = z
  .object({
    version: z.literal(TRANSFER_INTENT_STORAGE_VERSION),
    intents: z.array(persistedTransferIntentSchema).max(20),
  })
  .strict();

export interface StorageLike {
  readonly length?: number;
  key?: (index: number) => string | null;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export type SessionStorageProbeResult =
  | { available: true; storage: StorageLike }
  | { available: false; reason: string };

export interface TransferIntentStorageAdapter {
  probe: () => SessionStorageProbeResult;
  loadActive: (params: {
    mode: 'DEMO' | 'AUTHENTICATED';
    ownerUid: string;
    spaceKind: SpaceKind;
    activeBusinessId: string | null;
    accounts?: FinancialAccount[];
    nowMs?: number;
  }) => LoadTransferIntentResult;
  saveInitiated: (params: {
    mode: 'DEMO' | 'AUTHENTICATED';
    ownerUid: string;
    spaceContext: TransferIntentSpaceContext;
    payload: CreateTransferDto;
    fingerprint: string;
    nowMs?: number;
  }) => SaveTransferIntentResult;
  markUncertain: (params: {
    mode: 'DEMO' | 'AUTHENTICATED';
    ownerUid: string;
    transferGroupId: string;
    errorMessage?: string | null;
    nowMs?: number;
  }) => SaveTransferIntentResult;
  markConflict: (params: {
    mode: 'DEMO' | 'AUTHENTICATED';
    ownerUid: string;
    transferGroupId: string;
    errorMessage?: string | null;
    nowMs?: number;
  }) => SaveTransferIntentResult;
  removeIntent: (params: {
    mode: 'DEMO' | 'AUTHENTICATED';
    ownerUid: string;
    transferGroupId: string;
  }) => void;
  clearOwner: (mode: 'DEMO' | 'AUTHENTICATED', ownerUid: string) => void;
  clearAuthenticatedExcept: (keepOwnerUid: string) => void;
  clearCorruptedKey: (mode: 'DEMO' | 'AUTHENTICATED', ownerUid: string) => void;
}

export type LoadTransferIntentResult =
  | {
      status: 'EMPTY';
      storageAvailable: true;
      intent: null;
      message: null;
    }
  | {
      status: 'RESTORED';
      storageAvailable: true;
      intent: PersistedTransferIntent;
      message: string | null;
    }
  | {
      status: 'CONFLICT';
      storageAvailable: true;
      intent: PersistedTransferIntent;
      message: string;
    }
  | {
      status: 'EXPIRED';
      storageAvailable: true;
      intent: PersistedTransferIntent;
      message: string;
    }
  | {
      status: 'CORRUPTED';
      storageAvailable: true;
      intent: null;
      message: string;
    }
  | {
      status: 'UNAVAILABLE';
      storageAvailable: false;
      intent: null;
      message: string;
    };

export type SaveTransferIntentResult =
  | { ok: true; intent: PersistedTransferIntent }
  | {
      ok: false;
      status: 'UNAVAILABLE' | 'CORRUPTED' | 'CONFLICT';
      message: string;
    };

export function buildCanonicalTransferAttemptFingerprint(
  normalized: CreateTransferDto,
  rawPayload?: CreateTransferDto
): string {
  const raw = rawPayload ?? normalized;
  return JSON.stringify({
    sourceAccountId: normalized.sourceAccountId,
    targetAccountId: normalized.targetAccountId,
    amount: normalized.amount,
    label: normalized.label.trim(),
    occurredAt: normalized.occurredAt,
    transferScope: normalized.transferScope ?? null,
    sourceAmount: normalized.sourceAmount ?? normalized.amount,
    targetAmount: normalized.targetAmount ?? normalized.amount,
    sourceCurrency: normalized.sourceCurrency ?? null,
    targetCurrency: normalized.targetCurrency ?? null,
    rawSourceCurrency: raw.sourceCurrency ?? normalized.sourceCurrency ?? null,
    rawTargetCurrency: raw.targetCurrency ?? normalized.targetCurrency ?? null,
    exchangeRate: normalized.exchangeRate ?? 1,
    fees: normalized.fees ?? 0,
  });
}

export function buildTransferIntentStorageKey(
  mode: 'DEMO' | 'AUTHENTICATED',
  ownerUid: string
): string {
  return `${TRANSFER_INTENT_STORAGE_KEY_PREFIX}${mode}:${encodeURIComponent(
    ownerUid.trim()
  )}`;
}

export function buildTransferIntentSpaceContext(params: {
  mode: 'DEMO' | 'AUTHENTICATED';
  spaceKind: SpaceKind;
  activeBusinessId: string | null;
  personalSpaceId: string | null;
  accounts: FinancialAccount[];
  sourceAccountId: string;
  targetAccountId: string;
}): TransferIntentSpaceContext {
  const src = params.accounts.find((a) => a.id === params.sourceAccountId);
  const tgt = params.accounts.find((a) => a.id === params.targetAccountId);
  return {
    mode: params.mode,
    spaceKind: params.spaceKind,
    activeBusinessId:
      params.spaceKind === 'BUSINESS' ? params.activeBusinessId ?? null : null,
    personalSpaceId: params.personalSpaceId ?? null,
    sourceSpaceType: src?.spaceType ?? params.spaceKind,
    sourceBusinessSpaceId: src?.businessSpaceId ?? null,
    targetSpaceType: tgt?.spaceType ?? params.spaceKind,
    targetBusinessSpaceId: tgt?.businessSpaceId ?? null,
  };
}

export function sanitizeTransferPayloadForPersistence(
  payload: CreateTransferDto
): CreateTransferDto {
  const sanitized: CreateTransferDto = {
    sourceAccountId: payload.sourceAccountId.trim(),
    targetAccountId: payload.targetAccountId.trim(),
    amount: payload.amount,
    label: payload.label.trim(),
    transferGroupId: payload.transferGroupId.trim().toLowerCase(),
    occurredAt: new Date(Date.parse(payload.occurredAt)).toISOString(),
  };

  if (payload.transferScope !== undefined) {
    sanitized.transferScope = payload.transferScope;
  }
  if (payload.sourceAmount !== undefined) {
    sanitized.sourceAmount = payload.sourceAmount;
  }
  if (payload.targetAmount !== undefined) {
    sanitized.targetAmount = payload.targetAmount;
  }
  if (payload.sourceCurrency !== undefined) {
    sanitized.sourceCurrency = payload.sourceCurrency;
  }
  if (payload.targetCurrency !== undefined) {
    sanitized.targetCurrency = payload.targetCurrency;
  }
  if (payload.exchangeRate !== undefined) {
    sanitized.exchangeRate = payload.exchangeRate;
  }
  if (payload.fees !== undefined) {
    sanitized.fees = payload.fees;
  }

  return sanitized;
}

export function classifyTransferFailure(error: unknown): {
  disposition: TransferErrorDisposition;
  message: string;
} {
  const appErr = normalizeAppError(
    error,
    'Impossible de confirmer la réponse du serveur pour ce transfert.'
  );

  if (appErr.code === 'CONFLICT' || appErr.status === 409) {
    return {
      disposition: 'CONFLICT',
      message: appErr.message,
    };
  }

  if (
    appErr.code === 'VALIDATION' ||
    appErr.code === 'FORBIDDEN' ||
    appErr.code === 'NOT_FOUND' ||
    appErr.status === 400 ||
    appErr.status === 403 ||
    appErr.status === 404 ||
    appErr.status === 422
  ) {
    return {
      disposition: 'DEFINITIVE_REJECTION',
      message: appErr.message,
    };
  }

  return {
    disposition: 'UNCERTAIN',
    message: appErr.message,
  };
}

export function isTransferIntentExpired(
  intent: Pick<PersistedTransferIntent, 'createdAt'>,
  nowMs: number = Date.now(),
  ttlMs: number = TRANSFER_INTENT_TTL_MS
): boolean {
  const createdMs = Date.parse(intent.createdAt);
  if (!Number.isFinite(createdMs)) return true;
  return nowMs - createdMs > ttlMs;
}

export function isTransferIntentSpaceCompatible(
  intent: PersistedTransferIntent,
  current: {
    mode: 'DEMO' | 'AUTHENTICATED';
    spaceKind: SpaceKind;
    activeBusinessId: string | null;
    accounts?: FinancialAccount[];
  }
): boolean {
  if (intent.spaceContext.mode !== current.mode) return false;
  if (intent.spaceContext.spaceKind !== current.spaceKind) return false;
  if (
    current.spaceKind === 'BUSINESS' &&
    intent.spaceContext.activeBusinessId !== (current.activeBusinessId ?? null)
  ) {
    return false;
  }

  if (current.accounts && current.accounts.length > 0) {
    const src = current.accounts.find(
      (a) => a.id === intent.payload.sourceAccountId
    );
    const tgt = current.accounts.find(
      (a) => a.id === intent.payload.targetAccountId
    );
    if (!src || !tgt) {
      return false;
    }
    if (
      src.spaceType !== intent.spaceContext.sourceSpaceType ||
      (src.businessSpaceId ?? null) !==
        (intent.spaceContext.sourceBusinessSpaceId ?? null)
    ) {
      return false;
    }
    if (
      tgt.spaceType !== intent.spaceContext.targetSpaceType ||
      (tgt.businessSpaceId ?? null) !==
        (intent.spaceContext.targetBusinessSpaceId ?? null)
    ) {
      return false;
    }
  }

  return true;
}

function resolveDefaultSessionStorage(): StorageLike | null {
  try {
    const g = globalThis as {
      window?: { sessionStorage?: StorageLike };
      sessionStorage?: StorageLike;
    };
    if (g.window && g.window.sessionStorage) {
      return g.window.sessionStorage;
    }
    if (g.sessionStorage) {
      return g.sessionStorage;
    }
    return null;
  } catch {
    return null;
  }
}

export function probeSessionStorage(
  customStorage?: StorageLike | null | (() => StorageLike | null)
): SessionStorageProbeResult {
  try {
    const storage =
      typeof customStorage === 'function'
        ? customStorage()
        : customStorage !== undefined
        ? customStorage
        : resolveDefaultSessionStorage();

    if (
      !storage ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function' ||
      typeof storage.removeItem !== 'function'
    ) {
      return {
        available: false,
        reason:
          'Le stockage temporaire de session (sessionStorage) est indisponible dans ce navigateur.',
      };
    }

    storage.setItem(TRANSFER_INTENT_PROBE_KEY, 'ok');
    const readBack = storage.getItem(TRANSFER_INTENT_PROBE_KEY);
    storage.removeItem(TRANSFER_INTENT_PROBE_KEY);

    if (readBack !== 'ok') {
      return {
        available: false,
        reason:
          'Le stockage temporaire de session (sessionStorage) n’a pas pu confirmer la lecture/écriture.',
      };
    }

    return { available: true, storage };
  } catch {
    return {
      available: false,
      reason:
        'Le stockage temporaire de session (sessionStorage) est bloqué ou saturé. Impossible de garantir la conservation de la clé d’idempotence.',
    };
  }
}

function readAndValidateEnvelope(params: {
  storage: StorageLike;
  mode: 'DEMO' | 'AUTHENTICATED';
  ownerUid: string;
}):
  | { ok: true; intents: PersistedTransferIntent[]; rawPresent: boolean }
  | { ok: false; status: 'UNAVAILABLE' | 'CORRUPTED'; message: string } {
  const key = buildTransferIntentStorageKey(params.mode, params.ownerUid);
  let raw: string | null = null;
  try {
    raw = params.storage.getItem(key);
  } catch {
    return {
      ok: false,
      status: 'UNAVAILABLE',
      message:
        'Lecture impossible dans sessionStorage. La persistance temporaire est bloquée.',
    };
  }

  if (raw === null || raw.trim() === '') {
    return { ok: true, intents: [], rawPresent: false };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      status: 'CORRUPTED',
      message:
        'Les données de reprise du transfert dans sessionStorage sont corrompues (JSON invalide). Vérifiez votre historique avant toute nouvelle opération.',
    };
  }

  const parsedEnvelope = persistedTransferIntentEnvelopeSchema.safeParse(parsedJson);
  if (!parsedEnvelope.success) {
    return {
      ok: false,
      status: 'CORRUPTED',
      message:
        'Le format ou la version des données de reprise du transfert est invalide ou incompatible. Vérifiez votre historique avant toute nouvelle opération.',
    };
  }

  for (const intent of parsedEnvelope.data.intents) {
    if (
      intent.ownerUid !== params.ownerUid ||
      intent.spaceContext.mode !== params.mode
    ) {
      return {
        ok: false,
        status: 'CORRUPTED',
        message:
          'Incohérence d’identité ou de mode détectée dans les données de reprise du transfert.',
      };
    }
    if (
      intent.payload.transferGroupId !== intent.transferGroupId ||
      intent.payload.occurredAt !== intent.occurredAt
    ) {
      return {
        ok: false,
        status: 'CORRUPTED',
        message:
          'Incohérence entre la clé d’idempotence et le payload de reprise restauré.',
      };
    }
    const recomputed = buildCanonicalTransferAttemptFingerprint(
      intent.payload,
      intent.payload
    );
    if (recomputed !== intent.fingerprint) {
      return {
        ok: false,
        status: 'CORRUPTED',
        message:
          'L’empreinte canonique de l’intention de transfert restaurée ne correspond pas aux données enregistrées.',
      };
    }
  }

  return {
    ok: true,
    intents: parsedEnvelope.data.intents,
    rawPresent: true,
  };
}

function writeEnvelope(
  storage: StorageLike,
  mode: 'DEMO' | 'AUTHENTICATED',
  ownerUid: string,
  intents: PersistedTransferIntent[]
): { ok: true } | { ok: false; message: string } {
  const key = buildTransferIntentStorageKey(mode, ownerUid);
  try {
    if (intents.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(
        key,
        JSON.stringify({
          version: TRANSFER_INTENT_STORAGE_VERSION,
          intents,
        })
      );
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      message:
        'Écriture impossible dans sessionStorage (bloqué ou quota dépassé). Impossible de sécuriser la clé d’idempotence.',
    };
  }
}

export function createBrowserTransferIntentStorage(
  customStorage?: StorageLike | null | (() => StorageLike | null)
): TransferIntentStorageAdapter {
  const probe = () => probeSessionStorage(customStorage);

  return {
    probe,

    loadActive(params): LoadTransferIntentResult {
      const probeRes = probe();
      if (!probeRes.available) {
        return {
          status: 'UNAVAILABLE',
          storageAvailable: false,
          intent: null,
          message: probeRes.reason,
        };
      }

      const ownerUid = params.ownerUid.trim();
      if (!ownerUid) {
        return {
          status: 'EMPTY',
          storageAvailable: true,
          intent: null,
          message: null,
        };
      }

      const envelope = readAndValidateEnvelope({
        storage: probeRes.storage,
        mode: params.mode,
        ownerUid,
      });
      if (!envelope.ok) {
        if (envelope.status === 'UNAVAILABLE') {
          return {
            status: 'UNAVAILABLE',
            storageAvailable: false,
            intent: null,
            message: envelope.message,
          };
        }
        return {
          status: 'CORRUPTED',
          storageAvailable: true,
          intent: null,
          message: envelope.message,
        };
      }

      const activeCandidates = envelope.intents
        .filter(
          (item) =>
            item.state === 'INITIATED' ||
            item.state === 'UNCERTAIN' ||
            item.state === 'CONFLICT'
        )
        .filter((item) =>
          isTransferIntentSpaceCompatible(item, {
            mode: params.mode,
            spaceKind: params.spaceKind,
            activeBusinessId: params.activeBusinessId,
            accounts: params.accounts,
          })
        )
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

      const active = activeCandidates[0] ?? null;
      if (!active) {
        return {
          status: 'EMPTY',
          storageAvailable: true,
          intent: null,
          message: null,
        };
      }

      const nowMs = params.nowMs ?? Date.now();
      if (isTransferIntentExpired(active, nowMs)) {
        return {
          status: 'EXPIRED',
          storageAvailable: true,
          intent: active,
          message:
            'Une tentative de transfert non confirmée a dépassé la durée de conservation de 7 jours. Vérifiez votre journal des transactions avant toute nouvelle opération.',
        };
      }

      if (active.state === 'CONFLICT') {
        return {
          status: 'CONFLICT',
          storageAvailable: true,
          intent: active,
          message:
            active.lastErrorMessage ||
            'Conflit d’idempotence bloquant détecté sur cette clé de transfert. Vérifiez votre historique avant toute nouvelle action.',
        };
      }

      return {
        status: 'RESTORED',
        storageAvailable: true,
        intent: active,
        message:
          active.lastErrorMessage ??
          'Une tentative de transfert initiée précédemment n’a pas encore été confirmée. Vous pouvez la relancer avec la même clé d’idempotence.',
      };
    },

    saveInitiated(params): SaveTransferIntentResult {
      const probeRes = probe();
      if (!probeRes.available) {
        return {
          ok: false,
          status: 'UNAVAILABLE',
          message: probeRes.reason,
        };
      }

      const ownerUid = params.ownerUid.trim();
      const envelope = readAndValidateEnvelope({
        storage: probeRes.storage,
        mode: params.mode,
        ownerUid,
      });
      if (!envelope.ok) {
        return {
          ok: false,
          status: envelope.status,
          message: envelope.message,
        };
      }

      const sanitizedPayload = sanitizeTransferPayloadForPersistence(params.payload);
      const nowMs = params.nowMs ?? Date.now();
      const nowIso = new Date(nowMs).toISOString();

      const existing = envelope.intents.find(
        (i) => i.transferGroupId === sanitizedPayload.transferGroupId
      );

      if (existing) {
        // A prior HTTP 409 may have been caused by a server-side unique-index
        // race, not by a changed request. Permit retry only when the immutable
        // canonical fingerprint is identical; changed payloads remain blocked.
        if (
          existing.state === 'CONFLICT' &&
          existing.fingerprint !== params.fingerprint
        ) {
          return {
            ok: false,
            status: 'CONFLICT',
            message:
              existing.lastErrorMessage ||
              'Conflit d’idempotence bloquant : cette clé est déjà associée à une autre opération.',
          };
        }
        if (existing.fingerprint !== params.fingerprint) {
          const conflicted: PersistedTransferIntent = {
            ...existing,
            state: 'CONFLICT',
            updatedAt: nowIso,
            lastErrorMessage:
              'Conflit d’idempotence : tentative de réutilisation de cette clé avec un payload différent.',
          };
          const nextIntents = envelope.intents.map((i) =>
            i.transferGroupId === existing.transferGroupId ? conflicted : i
          );
          writeEnvelope(probeRes.storage, params.mode, ownerUid, nextIntents);
          return {
            ok: false,
            status: 'CONFLICT',
            message: conflicted.lastErrorMessage!,
          };
        }
      }

      const nextIntent: PersistedTransferIntent = {
        version: TRANSFER_INTENT_STORAGE_VERSION,
        ownerUid,
        spaceContext: params.spaceContext,
        transferGroupId: sanitizedPayload.transferGroupId,
        occurredAt: sanitizedPayload.occurredAt,
        payload: sanitizedPayload,
        fingerprint: params.fingerprint,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
        state: 'INITIATED',
        lastErrorMessage: null,
      };

      const validation = persistedTransferIntentSchema.safeParse(nextIntent);
      if (!validation.success) {
        return {
          ok: false,
          status: 'CORRUPTED',
          message: 'Impossible de sérialiser l’intention de transfert de manière valide.',
        };
      }

      const remaining = envelope.intents.filter(
        (i) => i.transferGroupId !== sanitizedPayload.transferGroupId
      );
      const writeRes = writeEnvelope(probeRes.storage, params.mode, ownerUid, [
        validation.data,
        ...remaining,
      ].slice(0, 20));
      if (!writeRes.ok) {
        return {
          ok: false,
          status: 'UNAVAILABLE',
          message: writeRes.message,
        };
      }

      return { ok: true, intent: validation.data };
    },

    markUncertain(params): SaveTransferIntentResult {
      const probeRes = probe();
      if (!probeRes.available) {
        return {
          ok: false,
          status: 'UNAVAILABLE',
          message: probeRes.reason,
        };
      }

      const ownerUid = params.ownerUid.trim();
      const envelope = readAndValidateEnvelope({
        storage: probeRes.storage,
        mode: params.mode,
        ownerUid,
      });
      if (!envelope.ok) {
        return {
          ok: false,
          status: envelope.status,
          message: envelope.message,
        };
      }

      const normalizedGroupId = params.transferGroupId.trim().toLowerCase();
      const target = envelope.intents.find(
        (i) => i.transferGroupId === normalizedGroupId
      );
      if (!target) {
        return {
          ok: false,
          status: 'CORRUPTED',
          message: 'Intention de transfert introuvable lors du passage en état incertain.',
        };
      }
      if (target.state === 'CONFLICT') {
        return {
          ok: false,
          status: 'CONFLICT',
          message:
            target.lastErrorMessage ||
            'Cette clé est déjà bloquée en conflit d’idempotence.',
        };
      }

      const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
      const updated: PersistedTransferIntent = {
        ...target,
        state: 'UNCERTAIN',
        updatedAt: nowIso,
        lastErrorMessage:
          params.errorMessage?.slice(0, 380) ||
          'Réponse serveur incertaine : tentative conservée pour reprise idempotente.',
      };

      const nextIntents = envelope.intents.map((i) =>
        i.transferGroupId === normalizedGroupId ? updated : i
      );
      const writeRes = writeEnvelope(
        probeRes.storage,
        params.mode,
        ownerUid,
        nextIntents
      );
      if (!writeRes.ok) {
        return {
          ok: false,
          status: 'UNAVAILABLE',
          message: writeRes.message,
        };
      }
      return { ok: true, intent: updated };
    },

    markConflict(params): SaveTransferIntentResult {
      const probeRes = probe();
      if (!probeRes.available) {
        return {
          ok: false,
          status: 'UNAVAILABLE',
          message: probeRes.reason,
        };
      }

      const ownerUid = params.ownerUid.trim();
      const envelope = readAndValidateEnvelope({
        storage: probeRes.storage,
        mode: params.mode,
        ownerUid,
      });
      if (!envelope.ok) {
        return {
          ok: false,
          status: envelope.status,
          message: envelope.message,
        };
      }

      const normalizedGroupId = params.transferGroupId.trim().toLowerCase();
      const target = envelope.intents.find(
        (i) => i.transferGroupId === normalizedGroupId
      );
      if (!target) {
        return {
          ok: false,
          status: 'CONFLICT',
          message:
            params.errorMessage ||
            'Conflit d’idempotence signalé par le serveur.',
        };
      }

      const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
      const updated: PersistedTransferIntent = {
        ...target,
        state: 'CONFLICT',
        updatedAt: nowIso,
        lastErrorMessage:
          params.errorMessage?.slice(0, 380) ||
          'Conflit d’idempotence détecté : cette clé est déjà utilisée pour une autre opération.',
      };

      const nextIntents = envelope.intents.map((i) =>
        i.transferGroupId === normalizedGroupId ? updated : i
      );
      const writeRes = writeEnvelope(
        probeRes.storage,
        params.mode,
        ownerUid,
        nextIntents
      );
      if (!writeRes.ok) {
        return {
          ok: false,
          status: 'UNAVAILABLE',
          message: writeRes.message,
        };
      }
      return { ok: true, intent: updated };
    },

    removeIntent(params): void {
      const probeRes = probe();
      if (!probeRes.available) return;
      const ownerUid = params.ownerUid.trim();
      const envelope = readAndValidateEnvelope({
        storage: probeRes.storage,
        mode: params.mode,
        ownerUid,
      });
      if (!envelope.ok) return;

      const normalizedGroupId = params.transferGroupId.trim().toLowerCase();
      const remaining = envelope.intents.filter(
        (i) => i.transferGroupId !== normalizedGroupId
      );
      writeEnvelope(probeRes.storage, params.mode, ownerUid, remaining);
    },

    clearOwner(mode, ownerUid): void {
      const probeRes = probe();
      if (!probeRes.available) return;
      try {
        probeRes.storage.removeItem(buildTransferIntentStorageKey(mode, ownerUid));
      } catch {
        // Ignore cleanup errors when storage is blocked
      }
    },

    clearAuthenticatedExcept(keepOwnerUid): void {
      const probeRes = probe();
      if (!probeRes.available) return;
      const storage = probeRes.storage;
      try {
        if (typeof storage.length !== 'number' || typeof storage.key !== 'function') {
          return;
        }
        const authPrefix = `${TRANSFER_INTENT_STORAGE_KEY_PREFIX}AUTHENTICATED:`;
        const keepKey = keepOwnerUid
          ? buildTransferIntentStorageKey('AUTHENTICATED', keepOwnerUid)
          : '';
        const keysToRemove: string[] = [];
        for (let idx = 0; idx < storage.length; idx += 1) {
          const k = storage.key(idx);
          if (k && k.startsWith(authPrefix) && k !== keepKey) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          storage.removeItem(k);
        }
      } catch {
        // Ignore enumeration errors
      }
    },

    clearCorruptedKey(mode, ownerUid): void {
      const probeRes = probe();
      if (!probeRes.available) return;
      try {
        probeRes.storage.removeItem(buildTransferIntentStorageKey(mode, ownerUid));
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}

/**
 * Ephemeral UI state for a confirmed transfer. It intentionally lives only in
 * this JS runtime (not localStorage/sessionStorage): it survives React tree
 * remounts without leaving financial receipt data behind after a tab reload.
 */
export interface TransferReceiptUiData {
  reference: string;
  transferReference: string | null;
  debitReferenceCode: string | null;
  creditReferenceCode: string | null;
  date: string;
  sourceName: string;
  targetName: string;
  sourceAmount: number;
  targetAmount: number;
  sourceCurrency: string;
  targetCurrency: string;
  exchangeRate: number;
  fees: number;
  isInterSpace: boolean;
  sourceAfter: number | null;
  targetAfter: number | null;
  balancesSynced: boolean;
  label: string;
}

interface TransferUiSnapshot {
  ownerUid: string;
  pinned: boolean;
  receipt: TransferReceiptUiData | null;
}

const EMPTY_TRANSFER_UI: TransferUiSnapshot = { ownerUid: '', pinned: false, receipt: null };
let transferUiSnapshot: TransferUiSnapshot = EMPTY_TRANSFER_UI;
const transferUiListeners = new Set<() => void>();

function notifyTransferUiListeners(): void {
  transferUiListeners.forEach((listener) => listener());
}

export function getTransferUiSnapshot(ownerUid = 'anonymous'): TransferUiSnapshot {
  return transferUiSnapshot.ownerUid === ownerUid ? transferUiSnapshot : EMPTY_TRANSFER_UI;
}

export function subscribeTransferUi(listener: () => void): () => void {
  transferUiListeners.add(listener);
  return () => transferUiListeners.delete(listener);
}

export function pinTransferUi(ownerUid = 'anonymous'): void {
  if (transferUiSnapshot.ownerUid === ownerUid && transferUiSnapshot.pinned) return;
  transferUiSnapshot = { ownerUid, pinned: true, receipt: null };
  notifyTransferUiListeners();
}

export function saveTransferReceiptUi(receipt: TransferReceiptUiData, ownerUid = 'anonymous'): void {
  transferUiSnapshot = { ownerUid, pinned: true, receipt };
  notifyTransferUiListeners();
}

export function clearTransferUi(ownerUid?: string): void {
  if (ownerUid !== undefined && transferUiSnapshot.ownerUid !== ownerUid) return;
  if (!transferUiSnapshot.pinned && transferUiSnapshot.receipt === null) return;
  transferUiSnapshot = EMPTY_TRANSFER_UI;
  notifyTransferUiListeners();
}

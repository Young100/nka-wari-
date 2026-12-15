import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Firestore,
  type Transaction,
} from 'firebase/firestore';
import { db } from '../../lib/firebase.ts';
import type { CurrencyCode, SpaceKind } from '../../types/domain.ts';
import { AppError } from '../../utils/errors.ts';
import {
  extractBusinessYear,
  formatActivityCode,
  formatScopedReference,
  type ScopedDocumentKind,
} from '../../utils/references.ts';
import { handleFirestoreError, OperationType } from './firestore-errors.ts';

/**
 * Constantes synchronisées verbatim avec firebase-blueprint.json & firestore.rules.
 */
export const BLUEPRINT_LIMITS = {
  ID_MAX: 128,
  ID_PATTERN: /^[a-zA-Z0-9_\-]+$/,
  LABEL_MAX: 120,
  LEGAL_FORM_MAX: 80,
  TAX_ID_MAX: 60,
  SECTOR_MAX: 120,
  CATEGORY_MAX: 100,
  TX_LABEL_MAX: 180,
  ATTACHMENT_MAX: 160,
  NOTES_MAX: 1000,
  PAYMENT_CONDITIONS_MAX: 400,
  QUOTE_LINES_MAX: 50,
  ACTIVITY_CODE_PATTERN: /^[A-Z0-9][A-Z0-9-]{0,14}[A-Z0-9]$/,
} as const;

export const FIRESTORE_QUERY_LIMIT = 500;

export function requireFirestoreDb(): Firestore {
  if (!db) {
    throw new AppError(
      'Base de données Firestore non initialisée. Vérifiez la configuration Firebase.',
      { code: 'SERVER', retryable: false }
    );
  }
  return db;
}

export function sanitizeId(raw: string, fieldName: string): string {
  const clean = raw.trim().slice(0, BLUEPRINT_LIMITS.ID_MAX);
  if (!clean || !BLUEPRINT_LIMITS.ID_PATTERN.test(clean)) {
    throw new AppError(`Identifiant invalide (${fieldName}).`, {
      code: 'VALIDATION',
      retryable: false,
    });
  }
  return clean;
}

export function clampText(raw: string, maxLen: number): string {
  return raw.trim().slice(0, maxLen);
}

export function clampOptionalText(
  raw: string | null | undefined,
  maxLen: number
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : null;
}

export function userPath(uid: string, subcollection?: string, docId?: string): string {
  if (!subcollection) return `users/${uid}`;
  if (!docId) return `users/${uid}/${subcollection}`;
  return `users/${uid}/${subcollection}/${docId}`;
}

export async function ensureUserProfile(params: {
  uid: string;
  email?: string | null;
  displayName?: string | null;
}): Promise<void> {
  const firestore = requireFirestoreDb();
  const uid = sanitizeId(params.uid, 'uid');
  const path = userPath(uid);
  const ref = doc(firestore, 'users', uid);

  try {
    const snap = await getDoc(ref);
    const email = clampOptionalText(params.email ?? null, 320);
    const fullName = clampOptionalText(params.displayName ?? null, BLUEPRINT_LIMITS.LABEL_MAX);

    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email,
        fullName,
        defaultCurrency: 'XOF' as CurrencyCode,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() as {
        email?: string | null;
        fullName?: string | null;
        defaultCurrency?: CurrencyCode;
      };
      if (existing.email !== email || existing.fullName !== fullName) {
        await setDoc(
          ref,
          {
            uid,
            email,
            fullName,
            defaultCurrency: existing.defaultCurrency ?? 'XOF',
            createdAt: snap.data().createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export interface CounterReadState {
  counterId: string;
  ref: ReturnType<typeof doc>;
  exists: boolean;
  currentSequence: number;
  scopeKind: SpaceKind;
  spaceId: string;
  prefix: ScopedDocumentKind | 'ACT';
  year: number;
}

export function buildCounterId(
  scopeKind: SpaceKind,
  spaceId: string,
  prefix: ScopedDocumentKind | 'ACT',
  year: number
): string {
  const safeSpace = sanitizeId(spaceId, 'spaceId');
  return `${scopeKind}__${safeSpace}__${prefix}__${year}`.slice(0, BLUEPRINT_LIMITS.ID_MAX);
}

export async function readCounterInTransaction(
  tx: Transaction,
  firestore: Firestore,
  uid: string,
  scopeKind: SpaceKind,
  spaceId: string,
  prefix: ScopedDocumentKind | 'ACT',
  businessDate?: string | Date
): Promise<CounterReadState> {
  const year = prefix === 'ACT' ? 0 : extractBusinessYear(businessDate ?? new Date());
  const counterId = buildCounterId(scopeKind, spaceId, prefix, year);
  const ref = doc(firestore, 'users', uid, 'referenceCounters', counterId);
  const snap = await tx.get(ref);
  const currentSequence =
    snap.exists() && typeof snap.data().lastSequence === 'number'
      ? snap.data().lastSequence
      : 0;

  return {
    counterId,
    ref,
    exists: snap.exists(),
    currentSequence,
    scopeKind,
    spaceId: sanitizeId(spaceId, 'spaceId'),
    prefix,
    year,
  };
}

export function writeCounterSequenceInTransaction(
  tx: Transaction,
  uid: string,
  state: CounterReadState,
  nextSequence: number
): void {
  if (state.exists) {
    tx.update(state.ref, {
      lastSequence: nextSequence,
      updatedAt: serverTimestamp(),
    });
  } else {
    tx.set(state.ref, {
      id: state.counterId,
      userId: uid,
      scopeKind: state.scopeKind,
      spaceId: state.spaceId,
      prefix: state.prefix,
      year: state.year,
      lastSequence: nextSequence,
      updatedAt: serverTimestamp(),
    });
  }
}

export function formatCounterReference(
  prefix: ScopedDocumentKind | 'ACT',
  year: number,
  sequence: number
): string {
  if (prefix === 'ACT') {
    return formatActivityCode(sequence);
  }
  return formatScopedReference(prefix, year, sequence);
}

export async function listUserSubcollection<T>(
  uid: string,
  subcollection: string
): Promise<T[]> {
  const firestore = requireFirestoreDb();
  const safeUid = sanitizeId(uid, 'uid');
  const path = userPath(safeUid, subcollection);
  try {
    const q = query(
      collection(firestore, 'users', safeUid, subcollection),
      where('userId', '==', safeUid),
      limit(FIRESTORE_QUERY_LIMIT)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ ...(d.data() as T), id: d.id }));
  } catch (err) {
    if (err instanceof AppError) throw err;
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function roundMoney(value: number): number {
  return Number(value.toFixed(2));
}

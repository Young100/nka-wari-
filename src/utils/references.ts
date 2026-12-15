/**
 * Module centralisé de formatage, parsing, validation et comptage
 * des références commerciales et codes métier pour Nka Wari (Lot A2.2a).
 *
 * Ce module est strictement séparé de src/utils/ids.ts (identifiants techniques UUID v4)
 * et reste indépendant de React, du DOM, du réseau et de la base de données.
 */

import type {
  Activity,
  BusinessPayment,
  TransactionEntry,
} from '../shared/types.ts';

export type DocumentReferenceKind =
  | 'DEV'
  | 'FAC'
  | 'AVO'
  | 'PAY'
  | 'NW'
  | 'ACT'
  | 'TRF';

export type ScopedDocumentKind = Exclude<DocumentReferenceKind, 'ACT'>;

export type SpaceCounterScope =
  | { kind: 'PERSONAL'; spaceId: string }
  | { kind: 'BUSINESS'; spaceId: string };

export interface ParsedScopedReference {
  kind: ScopedDocumentKind;
  prefix: ScopedDocumentKind;
  year: number;
  sequence: number;
  digits: number;
  raw: string;
  isLegacyThreeDigits: boolean;
}

export interface ParsedActivityCode {
  kind: 'ACT';
  prefix: 'ACT';
  sequence: number | null;
  suffix: string;
  isNumericSequential: boolean;
  raw: string;
}

export type ParsedBusinessReference = ParsedScopedReference | ParsedActivityCode;

const FOUR_DIGIT_KINDS: ReadonlySet<ScopedDocumentKind> = new Set([
  'DEV',
  'FAC',
  'AVO',
  'PAY',
]);

const SIX_DIGIT_KINDS: ReadonlySet<ScopedDocumentKind> = new Set(['NW', 'TRF']);

const ACTIVITY_CODE_STRICT_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,14}[A-Z0-9]$/;
const ACTIVITY_FORBIDDEN_ZERO_PATTERN = /^ACT-0+$/;
const ACTIVITY_FORBIDDEN_SINGLE_DIGIT_PATTERN = /^ACT-[0-9]$/;

function assertValidYear(year: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new Error(
      `Année métier invalide pour référence commerciale : ${String(year)}`
    );
  }
  return year;
}

function assertPositiveSequence(sequence: number, context: string): number {
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new Error(
      `Numéro de séquence invalide (${String(sequence)}) pour ${context}. Un entier >= 1 est requis.`
    );
  }
  return sequence;
}

/**
 * Extrait l'année métier (YYYY) à partir d'une date métier ISO (`YYYY-MM-DD` ou ISO datetime)
 * ou d'un objet `Date`. Ne recourt jamais à une année codée en dur ni à un fallback silencieux.
 */
export function extractBusinessYear(businessDate: string | Date): number {
  if (businessDate instanceof Date) {
    if (Number.isNaN(businessDate.getTime())) {
      throw new Error('Date métier invalide (objet Date NaN).');
    }
    return assertValidYear(businessDate.getUTCFullYear());
  }

  if (typeof businessDate !== 'string' || businessDate.trim().length === 0) {
    throw new Error(
      'Date métier manquante ou vide : impossible de déterminer l’année de numérotation.'
    );
  }

  const trimmed = businessDate.trim();
  const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  if (isoDateMatch) {
    const year = Number(isoDateMatch[1]);
    const month = Number(isoDateMatch[2]);
    const day = Number(isoDateMatch[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() + 1 !== month ||
      probe.getUTCDate() !== day
    ) {
      throw new Error(`Date métier calendaire invalide : "${trimmed}".`);
    }
    if (trimmed.length > 10) {
      const fullProbe = new Date(trimmed);
      if (Number.isNaN(fullProbe.getTime())) {
        throw new Error(`Horodatage métier invalide : "${trimmed}".`);
      }
    }
    return assertValidYear(year);
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Format de date métier non reconnu : "${trimmed}".`);
  }
  return assertValidYear(parsed.getUTCFullYear());
}

export function resolveSpaceScopeKey(scope: SpaceCounterScope): string {
  const normalizedId =
    typeof scope.spaceId === 'string' ? scope.spaceId.trim() : '';
  if (!normalizedId) {
    throw new Error(
      `Identifiant d’espace manquant pour le compteur ${scope.kind}.`
    );
  }
  return `${scope.kind}:${normalizedId}`;
}

export function resolveTransactionCounterScope(
  tx: Pick<TransactionEntry, 'spaceType' | 'businessSpaceId'>,
  personalSpaceId: string | null | undefined
): SpaceCounterScope {
  if (tx.spaceType === 'BUSINESS') {
    const bizId =
      typeof tx.businessSpaceId === 'string' ? tx.businessSpaceId.trim() : '';
    if (!bizId) {
      throw new Error(
        'Transaction professionnelle sans businessSpaceId : impossible d’isoler le compteur NW.'
      );
    }
    return { kind: 'BUSINESS', spaceId: bizId };
  }

  const persId =
    typeof personalSpaceId === 'string' && personalSpaceId.trim().length > 0
      ? personalSpaceId.trim()
      : 'pers-default';
  return { kind: 'PERSONAL', spaceId: persId };
}

/* =========================================================
   A. Fonctions pures de formatage
   ========================================================= */

export function formatQuoteReference(year: number, sequence: number): string {
  const validYear = assertValidYear(year);
  const validSeq = assertPositiveSequence(sequence, 'DEV');
  return `DEV-${validYear}-${String(validSeq).padStart(4, '0')}`;
}

export function formatInvoiceReference(year: number, sequence: number): string {
  const validYear = assertValidYear(year);
  const validSeq = assertPositiveSequence(sequence, 'FAC');
  return `FAC-${validYear}-${String(validSeq).padStart(4, '0')}`;
}

export function formatCreditNoteReference(
  year: number,
  sequence: number
): string {
  const validYear = assertValidYear(year);
  const validSeq = assertPositiveSequence(sequence, 'AVO');
  return `AVO-${validYear}-${String(validSeq).padStart(4, '0')}`;
}

export function formatPaymentReference(year: number, sequence: number): string {
  const validYear = assertValidYear(year);
  const validSeq = assertPositiveSequence(sequence, 'PAY');
  return `PAY-${validYear}-${String(validSeq).padStart(4, '0')}`;
}

export function formatTransactionReference(
  year: number,
  sequence: number
): string {
  const validYear = assertValidYear(year);
  const validSeq = assertPositiveSequence(sequence, 'NW');
  return `NW-${validYear}-${String(validSeq).padStart(6, '0')}`;
}

export function formatTransferReference(
  year: number,
  sequence: number
): string {
  const validYear = assertValidYear(year);
  const validSeq = assertPositiveSequence(sequence, 'TRF');
  return `TRF-${validYear}-${String(validSeq).padStart(6, '0')}`;
}

export function formatActivityCode(sequence: number): string {
  const validSeq = assertPositiveSequence(sequence, 'ACT');
  return `ACT-${String(validSeq).padStart(2, '0')}`;
}

export function formatScopedReference(
  kind: ScopedDocumentKind,
  year: number,
  sequence: number
): string {
  switch (kind) {
    case 'DEV':
      return formatQuoteReference(year, sequence);
    case 'FAC':
      return formatInvoiceReference(year, sequence);
    case 'AVO':
      return formatCreditNoteReference(year, sequence);
    case 'PAY':
      return formatPaymentReference(year, sequence);
    case 'NW':
      return formatTransactionReference(year, sequence);
    case 'TRF':
      return formatTransferReference(year, sequence);
  }
}

/* =========================================================
   B. Parsing & Extraction
   ========================================================= */

export function normalizeActivityCode(rawCode: string): string {
  return rawCode.trim().toUpperCase();
}

export function isValidActivityCode(rawCode: string): boolean {
  if (typeof rawCode !== 'string') return false;
  const normalized = normalizeActivityCode(rawCode);
  if (!ACTIVITY_CODE_STRICT_PATTERN.test(normalized)) return false;
  if (ACTIVITY_FORBIDDEN_ZERO_PATTERN.test(normalized)) return false;
  if (ACTIVITY_FORBIDDEN_SINGLE_DIGIT_PATTERN.test(normalized)) return false;
  return true;
}

export function parseBusinessReference(
  reference: string | null | undefined
): ParsedBusinessReference | null {
  if (typeof reference !== 'string') return null;
  const trimmed = reference.trim().toUpperCase();
  if (!trimmed) return null;

  const scopedMatch = /^(DEV|FAC|AVO|PAY|NW|TRF)-(\d{4})-(\d+)$/.exec(trimmed);
  if (scopedMatch) {
    const kind = scopedMatch[1] as ScopedDocumentKind;
    const year = Number(scopedMatch[2]);
    const seqDigits = scopedMatch[3];
    const sequence = Number(seqDigits);

    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 9999 ||
      !Number.isInteger(sequence) ||
      sequence < 1
    ) {
      return null;
    }

    if (FOUR_DIGIT_KINDS.has(kind)) {
      // Accepte le format historique à 3 chiffres (ex. DEV-2026-018) et le nouveau format >= 4 chiffres
      if (seqDigits.length < 3) return null;
      return {
        kind,
        prefix: kind,
        year,
        sequence,
        digits: seqDigits.length,
        raw: trimmed,
        isLegacyThreeDigits: seqDigits.length === 3,
      };
    }

    if (SIX_DIGIT_KINDS.has(kind)) {
      if (seqDigits.length < 6) return null;
      return {
        kind,
        prefix: kind,
        year,
        sequence,
        digits: seqDigits.length,
        raw: trimmed,
        isLegacyThreeDigits: false,
      };
    }
  }

  if (trimmed.startsWith('ACT-') && isValidActivityCode(trimmed)) {
    const suffix = trimmed.slice(4);
    const numMatch = /^(\d{2,})$/.exec(suffix);
    return {
      kind: 'ACT',
      prefix: 'ACT',
      sequence: numMatch ? Number(numMatch[1]) : null,
      suffix,
      isNumericSequential: Boolean(numMatch),
      raw: trimmed,
    };
  }

  return null;
}

export function isValidBusinessReference(
  reference: string | null | undefined,
  expectedKind?: DocumentReferenceKind,
  options: { allowLegacyThreeDigits?: boolean } = {}
): boolean {
  const parsed = parseBusinessReference(reference);
  if (!parsed) return false;
  if (expectedKind && parsed.kind !== expectedKind) return false;
  if (
    parsed.kind !== 'ACT' &&
    options.allowLegacyThreeDigits === false &&
    parsed.isLegacyThreeDigits
  ) {
    return false;
  }
  return true;
}

/* =========================================================
   C. Calculs & Validations
   ========================================================= */

export function hasDuplicateReference(
  references: Iterable<string | null | undefined>,
  candidate: string
): boolean {
  const normalizedCandidate = candidate.trim().toUpperCase();
  if (!normalizedCandidate) return false;
  for (const ref of references) {
    if (typeof ref === 'string' && ref.trim().toUpperCase() === normalizedCandidate) {
      return true;
    }
  }
  return false;
}

export function computeNextSequenceNumber(
  existingReferences: Iterable<string | null | undefined>,
  kind: ScopedDocumentKind,
  year: number
): number {
  const validYear = assertValidYear(year);
  let maxSequence = 0;

  for (const ref of existingReferences) {
    const parsed = parseBusinessReference(ref);
    if (
      parsed &&
      parsed.kind === kind &&
      parsed.year === validYear &&
      parsed.sequence > maxSequence
    ) {
      maxSequence = parsed.sequence;
    }
  }

  return maxSequence + 1;
}

export function computeNextActivitySequenceNumber(
  existingCodes: Iterable<string | null | undefined>
): number {
  let maxSeq = 0;
  for (const code of existingCodes) {
    const parsed = parseBusinessReference(code);
    if (
      parsed &&
      parsed.kind === 'ACT' &&
      parsed.isNumericSequential &&
      parsed.sequence !== null &&
      parsed.sequence > maxSeq
    ) {
      maxSeq = parsed.sequence;
    }
  }
  return maxSeq + 1;
}

/* =========================================================
   D. Registre de compteurs isolés (Mode DEMO uniquement)
   ========================================================= */

export class ReferenceCounterRegistry {
  private readonly scopedCounters = new Map<string, number>();
  private readonly activityCounters = new Map<string, number>();

  private scopedKey(
    scope: SpaceCounterScope,
    kind: ScopedDocumentKind,
    year: number
  ): string {
    return `${resolveSpaceScopeKey(scope)}::${kind}::${assertValidYear(year)}`;
  }

  seedDocumentReference(
    scope: SpaceCounterScope,
    reference: string | null | undefined
  ): void {
    const parsed = parseBusinessReference(reference);
    if (!parsed || parsed.kind === 'ACT') return;
    const key = this.scopedKey(scope, parsed.kind, parsed.year);
    const prev = this.scopedCounters.get(key) ?? 0;
    if (parsed.sequence > prev) {
      this.scopedCounters.set(key, parsed.sequence);
    }
  }

  seedDocumentSequence(
    scope: SpaceCounterScope,
    kind: ScopedDocumentKind,
    year: number,
    sequence: number
  ): void {
    if (!Number.isInteger(sequence) || sequence < 0) return;
    const key = this.scopedKey(scope, kind, year);
    const prev = this.scopedCounters.get(key) ?? 0;
    if (sequence > prev) {
      this.scopedCounters.set(key, sequence);
    }
  }

  getCurrentSequence(
    scope: SpaceCounterScope,
    kind: ScopedDocumentKind,
    year: number
  ): number {
    return this.scopedCounters.get(this.scopedKey(scope, kind, year)) ?? 0;
  }

  allocateNext(
    scope: SpaceCounterScope,
    kind: ScopedDocumentKind,
    businessDate: string | Date,
    existingReferences?: Iterable<string | null | undefined>
  ): string {
    const year = extractBusinessYear(businessDate);
    const key = this.scopedKey(scope, kind, year);

    let maxObserved = this.scopedCounters.get(key) ?? 0;
    const existingSet = new Set<string>();

    if (existingReferences) {
      for (const ref of existingReferences) {
        if (typeof ref !== 'string') continue;
        const normalized = ref.trim().toUpperCase();
        if (normalized) existingSet.add(normalized);
        const parsed = parseBusinessReference(normalized);
        if (
          parsed &&
          parsed.kind === kind &&
          parsed.year === year &&
          parsed.sequence > maxObserved
        ) {
          maxObserved = parsed.sequence;
        }
      }
    }

    let candidateSeq = maxObserved + 1;
    let formatted = formatScopedReference(kind, year, candidateSeq);
    while (existingSet.has(formatted.toUpperCase())) {
      candidateSeq += 1;
      formatted = formatScopedReference(kind, year, candidateSeq);
    }

    this.scopedCounters.set(key, candidateSeq);
    return formatted;
  }

  seedActivityCodes(
    businessSpaceId: string,
    activities: Iterable<Pick<Activity, 'code'>>
  ): void {
    const bizId = businessSpaceId.trim();
    if (!bizId) return;
    let maxSeq = this.activityCounters.get(bizId) ?? 0;
    for (const act of activities) {
      const parsed = parseBusinessReference(act.code);
      if (
        parsed &&
        parsed.kind === 'ACT' &&
        parsed.isNumericSequential &&
        parsed.sequence !== null &&
        parsed.sequence > maxSeq
      ) {
        maxSeq = parsed.sequence;
      }
    }
    this.activityCounters.set(bizId, maxSeq);
  }

  allocateNextActivityCode(
    businessSpaceId: string,
    existingActivities: Iterable<Pick<Activity, 'code'>>
  ): string {
    const bizId = businessSpaceId.trim();
    if (!bizId) {
      throw new Error('Identifiant d’espace professionnel manquant pour le code ACT.');
    }

    let maxSeq = this.activityCounters.get(bizId) ?? 0;
    const existingCodes = new Set<string>();

    for (const act of existingActivities) {
      const normalized = normalizeActivityCode(act.code);
      if (normalized) existingCodes.add(normalized);
      const parsed = parseBusinessReference(normalized);
      if (
        parsed &&
        parsed.kind === 'ACT' &&
        parsed.isNumericSequential &&
        parsed.sequence !== null &&
        parsed.sequence > maxSeq
      ) {
        maxSeq = parsed.sequence;
      }
    }

    let nextSeq = maxSeq + 1;
    let candidate = formatActivityCode(nextSeq);
    while (existingCodes.has(candidate)) {
      nextSeq += 1;
      candidate = formatActivityCode(nextSeq);
    }

    this.activityCounters.set(bizId, nextSeq);
    return candidate;
  }
}

export function createReferenceCounterRegistry(): ReferenceCounterRegistry {
  return new ReferenceCounterRegistry();
}

/* =========================================================
   E. Backfill déterministe & idempotent des données DEMO
   ========================================================= */

function compareChronologicalIds(
  dateA: string,
  idA: string,
  dateB: string,
  idB: string
): number {
  const timeA = Date.parse(dateA);
  const timeB = Date.parse(dateB);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  const isoCmp = dateA.localeCompare(dateB);
  if (isoCmp !== 0) return isoCmp;
  return idA.localeCompare(idB);
}

/**
 * Alimente de manière déterministe et idempotente les écritures de démonstration
 * sans `referenceCode` valide (`NW-YYYY-NNNNNN`), triées par `occurredAt ASC`,
 * puis départagées par `id ASC`, en isolant le compteur par espace et par année.
 */
export function backfillDemoTransactionReferences(
  transactions: readonly TransactionEntry[],
  personalSpaceId: string | null | undefined,
  registry: ReferenceCounterRegistry = createReferenceCounterRegistry()
): TransactionEntry[] {
  const existingRefsByBucket = new Map<string, Set<string>>();

  const getBucketKey = (tx: TransactionEntry): string => {
    const scope = resolveTransactionCounterScope(tx, personalSpaceId);
    const year = extractBusinessYear(tx.occurredAt);
    return `${resolveSpaceScopeKey(scope)}::${year}`;
  };

  for (const tx of transactions) {
    const scope = resolveTransactionCounterScope(tx, personalSpaceId);
    if (isValidBusinessReference(tx.referenceCode, 'NW')) {
      registry.seedDocumentReference(scope, tx.referenceCode);
      const bucket = getBucketKey(tx);
      const set = existingRefsByBucket.get(bucket) ?? new Set<string>();
      set.add(tx.referenceCode!.trim().toUpperCase());
      existingRefsByBucket.set(bucket, set);
    }
  }

  const missingIndices = transactions
    .map((tx, index) => ({ tx, index }))
    .filter(({ tx }) => !isValidBusinessReference(tx.referenceCode, 'NW'));

  if (missingIndices.length === 0) {
    return transactions.map((tx) => ({ ...tx }));
  }

  missingIndices.sort((a, b) =>
    compareChronologicalIds(
      a.tx.occurredAt,
      a.tx.id,
      b.tx.occurredAt,
      b.tx.id
    )
  );

  const assignedRefs = new Map<number, string>();
  for (const { tx, index } of missingIndices) {
    const scope = resolveTransactionCounterScope(tx, personalSpaceId);
    const bucket = getBucketKey(tx);
    const existingSet = existingRefsByBucket.get(bucket) ?? new Set<string>();
    const ref = registry.allocateNext(scope, 'NW', tx.occurredAt, existingSet);
    existingSet.add(ref);
    existingRefsByBucket.set(bucket, existingSet);
    assignedRefs.set(index, ref);
  }

  return transactions.map((tx, index) => {
    const assigned = assignedRefs.get(index);
    return assigned ? { ...tx, referenceCode: assigned } : { ...tx };
  });
}

/**
 * Alimente de manière déterministe et idempotente les paiements de démonstration
 * sans `referenceCode` valide (`PAY-YYYY-NNNN`), triés par `paidAt ASC` puis `id ASC`,
 * isolés par `businessSpaceId` et année métier.
 */
export function backfillDemoPaymentReferences(
  payments: readonly BusinessPayment[],
  registry: ReferenceCounterRegistry = createReferenceCounterRegistry()
): BusinessPayment[] {
  const existingRefsByBucket = new Map<string, Set<string>>();

  const getBucketKey = (p: BusinessPayment): string => {
    const scope: SpaceCounterScope = { kind: 'BUSINESS', spaceId: p.businessSpaceId };
    const year = extractBusinessYear(p.paidAt);
    return `${resolveSpaceScopeKey(scope)}::${year}`;
  };

  for (const pay of payments) {
    const scope: SpaceCounterScope = { kind: 'BUSINESS', spaceId: pay.businessSpaceId };
    if (isValidBusinessReference(pay.referenceCode, 'PAY')) {
      registry.seedDocumentReference(scope, pay.referenceCode);
      const bucket = getBucketKey(pay);
      const set = existingRefsByBucket.get(bucket) ?? new Set<string>();
      set.add(pay.referenceCode!.trim().toUpperCase());
      existingRefsByBucket.set(bucket, set);
    }
  }

  const missingIndices = payments
    .map((pay, index) => ({ pay, index }))
    .filter(({ pay }) => !isValidBusinessReference(pay.referenceCode, 'PAY'));

  if (missingIndices.length === 0) {
    return payments.map((p) => ({ ...p }));
  }

  missingIndices.sort((a, b) =>
    compareChronologicalIds(a.pay.paidAt, a.pay.id, b.pay.paidAt, b.pay.id)
  );

  const assignedRefs = new Map<number, string>();
  for (const { pay, index } of missingIndices) {
    const scope: SpaceCounterScope = { kind: 'BUSINESS', spaceId: pay.businessSpaceId };
    const bucket = getBucketKey(pay);
    const existingSet = existingRefsByBucket.get(bucket) ?? new Set<string>();
    const ref = registry.allocateNext(scope, 'PAY', pay.paidAt, existingSet);
    existingSet.add(ref);
    existingRefsByBucket.set(bucket, existingSet);
    assignedRefs.set(index, ref);
  }

  return payments.map((pay, index) => {
    const assigned = assignedRefs.get(index);
    return assigned ? { ...pay, referenceCode: assigned } : { ...pay };
  });
}

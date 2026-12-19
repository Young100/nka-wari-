import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  assertValidDbUserId,
  type DatabaseClient,
  type DatabaseTransaction,
  runAuthenticatedTransaction,
} from '../../../db/index.ts';
import {
  extractPostgresErrorDetails,
  mapPostgresError,
  type PgErrorDetails,
} from '../../../db/pg-errors.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  transactions,
} from '../../../db/schema.ts';

export type LedgerDatabase = Pick<DatabaseClient, 'select' | 'transaction'>;
export type LedgerTransaction = DatabaseTransaction;

const LEDGER_ACCOUNT_COLUMNS = {
  id: financialAccounts.id,
  userId: financialAccounts.userId,
  spaceType: financialAccounts.spaceType,
  scopeId: financialAccounts.scopeId,
  personalSpaceId: financialAccounts.personalSpaceId,
  businessSpaceId: financialAccounts.businessSpaceId,
  activityId: financialAccounts.activityId,
  name: financialAccounts.name,
  accountKind: financialAccounts.accountKind,
  providerName: financialAccounts.providerName,
  currency: financialAccounts.currency,
  isArchived: financialAccounts.isArchived,
  createdAt: financialAccounts.createdAt,
};

const LEDGER_TRANSACTION_COLUMNS = {
  id: transactions.id,
  userId: transactions.userId,
  accountId: transactions.accountId,
  spaceType: transactions.spaceType,
  scopeId: transactions.scopeId,
  personalSpaceId: transactions.personalSpaceId,
  businessSpaceId: transactions.businessSpaceId,
  activityId: transactions.activityId,
  direction: transactions.direction,
  entryKind: transactions.entryKind,
  amount: transactions.amount,
  currency: transactions.currency,
  category: transactions.category,
  label: transactions.label,
  channel: transactions.channel,
  status: transactions.status,
  referenceCode: transactions.referenceCode,
  transferId: transactions.transferId,
  transferGroupId: transactions.transferGroupId,
  reversalOfId: transactions.reversalOfId,
  occurredAt: transactions.occurredAt,
  createdAt: transactions.createdAt,
};

const NW_REFERENCE_REGEX = /^NW-(\d{4})-(\d{6})$/;
const TRF_REFERENCE_REGEX = /^TRF-(\d{4})-(\d{6})$/;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const MIN_LEDGER_UTC_YEAR = 2000;
const MAX_LEDGER_UTC_YEAR = 9999;

export interface LedgerHttpErrorMetadata {
  cause?: unknown;
  sqlState?: string | null;
  constraintName?: string | null;
  tableName?: string | null;
  columnName?: string | null;
}

export class LedgerHttpError extends Error {
  readonly statusCode: 400 | 401 | 403 | 404 | 409 | 500;
  readonly sqlState: string | null;
  readonly constraintName: string | null;
  readonly tableName: string | null;
  readonly columnName: string | null;

  constructor(
    statusCode: 400 | 401 | 403 | 404 | 409 | 500,
    message: string,
    metadata?: LedgerHttpErrorMetadata
  ) {
    super(
      message,
      metadata?.cause !== undefined ? { cause: metadata.cause } : undefined
    );
    this.name = 'LedgerHttpError';
    this.statusCode = statusCode;
    this.sqlState = metadata?.sqlState ?? null;
    this.constraintName = metadata?.constraintName ?? null;
    this.tableName = metadata?.tableName ?? null;
    this.columnName = metadata?.columnName ?? null;
  }
}

const VALID_ACCOUNT_KINDS = new Set([
  'CASH',
  'BANK',
  'ORANGE_MONEY',
  'MOOV_MONEY',
  'TELECEL_MONEY',
  'WAVE',
  'MOBILE_MONEY_MANUAL',
  'SAVINGS',
]);

const VALID_CURRENCIES = new Set(['XOF', 'EUR', 'USD']);
const VALID_CHANNELS = new Set([
  'CASH',
  'BANK_TRANSFER',
  'MOBILE_MONEY_MANUAL',
  'CARD',
  'MANUAL',
]);

// NUMERIC(18, 2) => maximum exact = 9 999 999 999 999 999.99 (16 chiffres entiers + 2 décimales)
export const MAX_NUMERIC_18_2_CENTS = 999_999_999_999_999_999n;
// Limite exacte sans perte de précision pour un flottant IEEE-754 converti en centimes (Number.MAX_SAFE_INTEGER / 100)
const MAX_SAFE_JS_AMOUNT = 90_071_992_547_409.91;

export function parseRequiredPositiveInt(raw: unknown, label: string): number {
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw > 0) return raw;
    throw new LedgerHttpError(400, `${label} invalide.`);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  throw new LedgerHttpError(400, `${label} invalide.`);
}

export function parseOptionalPositiveInt(
  raw: unknown,
  label: string
): number | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  return parseRequiredPositiveInt(raw, label);
}

export function decimalStringToCents(raw: string | null | undefined): bigint {
  if (raw === undefined || raw === null) return 0n;
  const trimmed = raw.trim();
  if (!trimmed) return 0n;

  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(trimmed);
  if (!match) {
    throw new LedgerHttpError(500, 'Format numérique interne invalide.');
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2] ?? '0';
  const fracRaw = match[3] ?? match[4] ?? '';
  const fracPart = fracRaw.padEnd(2, '0').slice(0, 2);
  return sign * BigInt(`${intPart}${fracPart}`);
}

export function centsToDecimalString(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const intPart = abs / 100n;
  const fracPart = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function centsToNumber(cents: bigint): number {
  return Number(centsToDecimalString(cents));
}

export function parseAmountToCents(
  raw: unknown,
  label: string,
  options: { allowZero: boolean }
): bigint {
  if (options.allowZero && (raw === undefined || raw === null || raw === '')) {
    return 0n;
  }

  let cents: bigint;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new LedgerHttpError(400, `${label} doit être un nombre fini.`);
    }
    if (raw < 0) {
      throw new LedgerHttpError(400, `${label} ne peut pas être négatif.`);
    }
    if (!options.allowZero && raw === 0) {
      throw new LedgerHttpError(400, `${label} doit être strictement positif.`);
    }
    if (raw > MAX_SAFE_JS_AMOUNT) {
      if (raw > 9_999_999_999_999_999.99) {
        throw new LedgerHttpError(
          400,
          `${label} dépasse la capacité maximale autorisée (9 999 999 999 999 999,99).`
        );
      }
      throw new LedgerHttpError(
        400,
        `${label} dépasse la précision exacte d’un nombre JavaScript ; transmettez-le en chaîne décimale.`
      );
    }

    const roundedStr = raw.toFixed(2);
    const roundedNum = Number(roundedStr);
    // Tolère l'erreur binaire IEEE-754 (< 1e-9, ex. 0.1 + 0.2) mais rejette > 2 décimales (ex. 10.123 ou 0.001)
    if (Math.abs(raw - roundedNum) > 1e-9) {
      throw new LedgerHttpError(
        400,
        `${label} est limité à 2 décimales maximum.`
      );
    }
    cents = decimalStringToCents(roundedStr);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new LedgerHttpError(400, `${label} est invalide.`);
    }
    const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(trimmed);
    if (!match) {
      throw new LedgerHttpError(
        400,
        `${label} doit être un montant décimal valide (notation scientifique interdite).`
      );
    }
    if (match[1] === '-') {
      throw new LedgerHttpError(400, `${label} ne peut pas être négatif.`);
    }
    const intPart = match[2] ?? '0';
    const fracRaw = match[3] ?? match[4] ?? '';
    if (fracRaw.length > 2) {
      throw new LedgerHttpError(
        400,
        `${label} est limité à 2 décimales maximum.`
      );
    }
    const normalizedInt = intPart.replace(/^0+(?=\d)/, '');
    if (normalizedInt.length > 16) {
      throw new LedgerHttpError(
        400,
        `${label} dépasse la capacité maximale autorisée (9 999 999 999 999 999,99).`
      );
    }
    cents = BigInt(`${normalizedInt}${fracRaw.padEnd(2, '0')}`);
  } else {
    throw new LedgerHttpError(400, `${label} est invalide.`);
  }

  if (cents < 0n) {
    throw new LedgerHttpError(400, `${label} ne peut pas être négatif.`);
  }
  if (!options.allowZero && cents === 0n) {
    throw new LedgerHttpError(400, `${label} doit être strictement positif.`);
  }
  if (cents > MAX_NUMERIC_18_2_CENTS) {
    throw new LedgerHttpError(
      400,
      `${label} dépasse la capacité maximale autorisée (9 999 999 999 999 999,99).`
    );
  }

  return cents;
}

export function parsePositiveAmount(raw: unknown, label: string): number {
  return centsToNumber(parseAmountToCents(raw, label, { allowZero: false }));
}

export function parseNonNegativeAmount(raw: unknown, label: string): number {
  return centsToNumber(parseAmountToCents(raw, label, { allowZero: true }));
}

export function parseSpaceType(raw: unknown): 'PERSONAL' | 'BUSINESS' {
  if (raw === undefined || raw === null) return 'PERSONAL';
  if (raw === 'PERSONAL' || raw === 'BUSINESS') return raw;
  throw new LedgerHttpError(400, 'Type d’espace financier invalide.');
}

function parseLedgerOccurredAt(raw: unknown): Date {
  if (raw === undefined || raw === null || raw === '') {
    const now = new Date();
    const utcYear = now.getUTCFullYear();
    if (utcYear < MIN_LEDGER_UTC_YEAR || utcYear > MAX_LEDGER_UTC_YEAR) {
      throw new LedgerHttpError(
        400,
        'Année UTC de transaction hors plage autorisée [2000..9999].'
      );
    }
    return now;
  }

  if (typeof raw !== 'string') {
    throw new LedgerHttpError(400, 'Date de transaction invalide.');
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new LedgerHttpError(400, 'Date de transaction invalide.');
  }

  const parsedDate = new Date(trimmed);
  const timeMs = parsedDate.getTime();
  if (Number.isNaN(timeMs) || !Number.isFinite(timeMs)) {
    throw new LedgerHttpError(400, 'Date de transaction invalide.');
  }

  const utcYear = parsedDate.getUTCFullYear();
  if (
    !Number.isInteger(utcYear) ||
    utcYear < MIN_LEDGER_UTC_YEAR ||
    utcYear > MAX_LEDGER_UTC_YEAR
  ) {
    throw new LedgerHttpError(
      400,
      'La date de transaction doit correspondre à une année UTC comprise entre 2000 et 9999.'
    );
  }

  return parsedDate;
}

function parseRequiredTransferGroupId(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') {
    throw new LedgerHttpError(
      400,
      'La clé d’idempotence transferGroupId est obligatoire.'
    );
  }
  if (typeof raw !== 'string') {
    throw new LedgerHttpError(400, 'Identifiant transferGroupId invalide.');
  }
  const normalized = raw.trim().toLowerCase();
  if (!UUID_REGEX.test(normalized) || normalized === NIL_UUID) {
    throw new LedgerHttpError(
      400,
      'Identifiant transferGroupId invalide : format UUID valide attendu.'
    );
  }
  return normalized;
}

function parseRequiredTransferOccurredAt(raw: unknown): Date {
  if (raw === undefined || raw === null || raw === '') {
    throw new LedgerHttpError(
      400,
      'La date d’opération occurredAt est obligatoire.'
    );
  }
  if (typeof raw !== 'string') {
    throw new LedgerHttpError(400, 'La date d’opération occurredAt est invalide.');
  }

  const trimmed = raw.trim();
  if (!trimmed || !trimmed.includes('T')) {
    throw new LedgerHttpError(
      400,
      'La date d’opération occurredAt doit être un horodatage ISO-8601 valide.'
    );
  }

  const ymd = trimmed.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    throw new LedgerHttpError(
      400,
      'La date d’opération occurredAt doit être un horodatage ISO-8601 valide.'
    );
  }

  const [inY, inM, inD] = ymd.split('-').map(Number);
  const calendarCheck = new Date(Date.UTC(inY, inM - 1, inD));
  const validCalendarYmd =
    calendarCheck.getUTCFullYear() === inY &&
    calendarCheck.getUTCMonth() === inM - 1 &&
    calendarCheck.getUTCDate() === inD;
  if (!validCalendarYmd) {
    throw new LedgerHttpError(
      400,
      'La date d’opération occurredAt ne correspond pas à une date calendaire valide.'
    );
  }

  const parsedDate = new Date(trimmed);
  const timeMs = parsedDate.getTime();
  if (Number.isNaN(timeMs) || !Number.isFinite(timeMs)) {
    throw new LedgerHttpError(
      400,
      'La date d’opération occurredAt doit être un horodatage ISO-8601 valide.'
    );
  }

  const utcYear = parsedDate.getUTCFullYear();
  if (
    !Number.isInteger(utcYear) ||
    utcYear < MIN_LEDGER_UTC_YEAR ||
    utcYear > MAX_LEDGER_UTC_YEAR
  ) {
    throw new LedgerHttpError(
      400,
      'La date d’opération occurredAt doit correspondre à une année UTC comprise entre 2000 et 9999.'
    );
  }

  return parsedDate;
}

interface ResolvedAccountScope {
  spaceType: 'PERSONAL' | 'BUSINESS';
  scopeId: number;
  personalSpaceId: number | null;
  businessSpaceId: number | null;
}

function resolveAccountScopeInfo(account: {
  spaceType: string;
  scopeId: number | null;
  personalSpaceId: number | null;
  businessSpaceId: number | null;
}): ResolvedAccountScope {
  if (account.spaceType === 'PERSONAL') {
    if (account.personalSpaceId === null || account.businessSpaceId !== null) {
      throw new LedgerHttpError(
        409,
        'Périmètre d’espace personnel incohérent ou non initialisé sur le compte.'
      );
    }
    const resolvedScopeId = account.scopeId ?? account.personalSpaceId;
    if (resolvedScopeId !== account.personalSpaceId || resolvedScopeId <= 0) {
      throw new LedgerHttpError(
        409,
        'Périmètre scope_id incohérent pour ce compte personnel.'
      );
    }
    return {
      spaceType: 'PERSONAL',
      scopeId: resolvedScopeId,
      personalSpaceId: account.personalSpaceId,
      businessSpaceId: null,
    };
  }

  if (account.spaceType === 'BUSINESS') {
    if (account.businessSpaceId === null || account.personalSpaceId !== null) {
      throw new LedgerHttpError(
        409,
        'Périmètre d’espace professionnel incohérent ou non initialisé sur le compte.'
      );
    }
    const resolvedScopeId = account.scopeId ?? account.businessSpaceId;
    if (resolvedScopeId !== account.businessSpaceId || resolvedScopeId <= 0) {
      throw new LedgerHttpError(
        409,
        'Périmètre scope_id incohérent pour ce compte professionnel.'
      );
    }
    return {
      spaceType: 'BUSINESS',
      scopeId: resolvedScopeId,
      personalSpaceId: null,
      businessSpaceId: account.businessSpaceId,
    };
  }

  throw new LedgerHttpError(
    409,
    'Type d’espace financier du compte invalide.'
  );
}

function extractSqlRows(execResult: unknown): Array<Record<string, unknown>> {
  if (
    execResult &&
    typeof execResult === 'object' &&
    'rows' in execResult &&
    Array.isArray((execResult as { rows?: unknown[] }).rows)
  ) {
    return (execResult as { rows: unknown[] }).rows.filter(
      (r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object'
    );
  }
  if (Array.isArray(execResult)) {
    return execResult.filter(
      (r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object'
    );
  }
  return [];
}

function assertValidAllocatedReference(
  rawRef: unknown,
  prefix: 'NW' | 'TRF',
  expectedUtcYear: number
): string {
  if (typeof rawRef !== 'string') {
    throw new Error(
      `Référence ${prefix} retournée par PostgreSQL absente ou invalide.`
    );
  }
  const normalized = rawRef.trim();
  const pattern = prefix === 'NW' ? NW_REFERENCE_REGEX : TRF_REFERENCE_REGEX;
  const match = pattern.exec(normalized);
  if (!match) {
    throw new Error(
      `Référence ${prefix} retournée par PostgreSQL non conforme au format attendu.`
    );
  }
  const refYear = Number(match[1]);
  const refSeq = Number(match[2]);
  if (
    !Number.isInteger(refYear) ||
    refYear < MIN_LEDGER_UTC_YEAR ||
    refYear > MAX_LEDGER_UTC_YEAR ||
    refYear !== expectedUtcYear ||
    !Number.isInteger(refSeq) ||
    refSeq < 1
  ) {
    throw new Error(
      `Référence ${prefix} retournée par PostgreSQL incohérente avec l’année UTC attendue.`
    );
  }
  return normalized;
}

async function allocateNwReference(
  tx: LedgerTransaction,
  params: {
    dbUserId: number;
    spaceType: 'PERSONAL' | 'BUSINESS';
    scopeId: number;
    occurredAt: Date;
  }
): Promise<string> {
  const occurredAtIso = params.occurredAt.toISOString();
  const execResult = await tx.execute(
    sql`SELECT public.fn_allocate_document_reference(${params.dbUserId}::integer, ${params.spaceType}::text, ${params.scopeId}::integer, 'NW'::text, ${occurredAtIso}::timestamptz) AS reference`
  );

  const firstRow = extractSqlRows(execResult)[0];
  let rawRef: unknown;
  if (firstRow) {
    rawRef =
      firstRow.reference ??
      firstRow.fn_allocate_document_reference ??
      Object.values(firstRow)[0];
  }

  return assertValidAllocatedReference(
    rawRef,
    'NW',
    params.occurredAt.getUTCFullYear()
  );
}

interface LockedTransactionForCompensation {
  id: number;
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
  label: string;
  status: string;
  transferId: number | null;
  transferGroupId: string | null;
  reversalOfId: number | null;
}

function parseStrictPositiveIntField(value: unknown, fieldName: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  throw new Error(
    `Donnée retournée par fn_lock_transaction_for_compensation invalide (${fieldName}).`
  );
}

function parseNullablePositiveIntField(
  value: unknown,
  fieldName: string
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return parseStrictPositiveIntField(value, fieldName);
}

function parseStrictTextField(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new Error(
      `Donnée retournée par fn_lock_transaction_for_compensation invalide (${fieldName}).`
    );
  }
  return value;
}

function parseNullableTextField(
  value: unknown,
  fieldName: string
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return parseStrictTextField(value, fieldName);
}

function mapLockedTransactionRow(
  row: Record<string, unknown>
): LockedTransactionForCompensation {
  return {
    id: parseStrictPositiveIntField(row.id, 'id'),
    accountId: parseStrictPositiveIntField(row.account_id, 'account_id'),
    spaceType: parseStrictTextField(row.space_type, 'space_type'),
    scopeId: parseNullablePositiveIntField(row.scope_id, 'scope_id'),
    personalSpaceId: parseNullablePositiveIntField(
      row.personal_space_id,
      'personal_space_id'
    ),
    businessSpaceId: parseNullablePositiveIntField(
      row.business_space_id,
      'business_space_id'
    ),
    activityId: parseNullablePositiveIntField(row.activity_id, 'activity_id'),
    direction: parseStrictTextField(row.direction, 'direction'),
    entryKind: parseStrictTextField(row.entry_kind, 'entry_kind'),
    amount: parseStrictTextField(row.amount, 'amount'),
    currency: parseStrictTextField(row.currency, 'currency'),
    label: parseStrictTextField(row.label, 'label'),
    status: parseStrictTextField(row.status, 'status'),
    transferId: parseNullablePositiveIntField(row.transfer_id, 'transfer_id'),
    transferGroupId: parseNullableTextField(
      row.transfer_group_id,
      'transfer_group_id'
    ),
    reversalOfId: parseNullablePositiveIntField(
      row.reversal_of_id,
      'reversal_of_id'
    ),
  };
}

/**
 * Verrouille de manière déterministe (ordre croissant d'identifiant) une ou plusieurs lignes
 * de financial_accounts appartenant à dbUserId avant toute lecture de solde ou insertion d'écriture.
 */
async function lockOwnedAccountsForUpdate(
  tx: LedgerTransaction,
  accountIds: number[],
  dbUserId: number
) {
  const sortedIds = [...new Set(accountIds)].sort((a, b) => a - b);
  return tx
    .select(LEDGER_ACCOUNT_COLUMNS)
    .from(financialAccounts)
    .where(
      and(
        inArray(financialAccounts.id, sortedIds),
        eq(financialAccounts.userId, dbUserId)
      )
    )
    .orderBy(asc(financialAccounts.id))
    .for('update');
}

/**
 * Calcule le solde VALIDATED d'un compte directement en base sous forme de chaîne décimale
 * convertie en BigInt centimes sans perte de précision.
 */
async function computeAccountBalanceCents(
  tx: LedgerTransaction,
  accountId: number,
  dbUserId: number
): Promise<bigint> {
  const [balanceRow] = await tx
    .select({
      balance: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'CREDIT' THEN ${transactions.amount} WHEN ${transactions.direction} = 'DEBIT' THEN -${transactions.amount} ELSE 0 END), 0)::text`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, accountId),
        eq(transactions.userId, dbUserId),
        eq(transactions.status, 'VALIDATED')
      )
    );

  return decimalStringToCents(balanceRow?.balance ?? '0');
}

export async function listUserTransactions(
  database: LedgerDatabase,
  dbUserId: number
) {
  const validUserId = assertValidDbUserId(dbUserId);

  const rows = await database
    .select(LEDGER_TRANSACTION_COLUMNS)
    .from(transactions)
    .where(eq(transactions.userId, validUserId))
    .orderBy(desc(transactions.occurredAt));

  const accounts = await database
    .select({
      id: financialAccounts.id,
      name: financialAccounts.name,
    })
    .from(financialAccounts)
    .where(eq(financialAccounts.userId, validUserId));

  const accountMap = new Map(accounts.map((a) => [a.id, a.name]));

  return rows.map((tx) => ({
    id: String(tx.id),
    referenceCode: tx.referenceCode ?? null,
    accountId: String(tx.accountId),
    accountName: accountMap.get(tx.accountId) ?? 'Compte',
    spaceType: tx.spaceType,
    scopeId: tx.scopeId ? String(tx.scopeId) : null,
    personalSpaceId: tx.personalSpaceId ? String(tx.personalSpaceId) : null,
    businessSpaceId: tx.businessSpaceId ? String(tx.businessSpaceId) : null,
    activityId: tx.activityId ? String(tx.activityId) : null,
    direction: tx.direction,
    entryKind: tx.entryKind,
    amount: Number(tx.amount),
    currency: tx.currency,
    category: tx.category,
    label: tx.label,
    channel: tx.channel,
    status: tx.status,
    transferId: tx.transferId ? String(tx.transferId) : null,
    transferGroupId: tx.transferGroupId,
    reversalOfId: tx.reversalOfId ? String(tx.reversalOfId) : null,
    occurredAt: tx.occurredAt.toISOString(),
  }));
}

export interface CreateAccountPayload {
  spaceType?: unknown;
  name?: unknown;
  accountKind?: unknown;
  currency?: unknown;
  providerName?: unknown;
  openingBalance?: unknown;
  personalSpaceId?: unknown;
  businessSpaceId?: unknown;
  activityId?: unknown;
}

export async function createLedgerAccount(
  database: LedgerDatabase,
  dbUserId: number,
  body: CreateAccountPayload
) {
  const validUserId = assertValidDbUserId(dbUserId);
  const spaceType = parseSpaceType(body?.spaceType);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) {
    throw new LedgerHttpError(
      400,
      'Le nom du compte est requis (120 caractères maximum).'
    );
  }

  const rawAccountKind =
    body?.accountKind === undefined || body?.accountKind === null
      ? 'CASH'
      : body.accountKind;
  if (
    typeof rawAccountKind !== 'string' ||
    !VALID_ACCOUNT_KINDS.has(rawAccountKind)
  ) {
    throw new LedgerHttpError(400, 'Type de compte invalide.');
  }
  const accountKind = rawAccountKind;

  const rawCurrency =
    body?.currency === undefined || body?.currency === null
      ? 'XOF'
      : body.currency;
  if (typeof rawCurrency !== 'string' || !VALID_CURRENCIES.has(rawCurrency)) {
    throw new LedgerHttpError(400, 'Devise de compte invalide.');
  }
  const currency = rawCurrency;

  const providerName =
    typeof body?.providerName === 'string'
      ? body.providerName.trim().slice(0, 120) || null
      : null;

  const openingBalanceCents = parseAmountToCents(
    body?.openingBalance,
    'Le solde initial',
    { allowZero: true }
  );

  const personalSpaceIdInput = parseOptionalPositiveInt(
    body?.personalSpaceId,
    'Identifiant d’espace personnel'
  );
  const businessSpaceIdInput = parseOptionalPositiveInt(
    body?.businessSpaceId,
    'Identifiant d’espace professionnel'
  );
  const activityIdInput = parseOptionalPositiveInt(
    body?.activityId,
    'Identifiant d’activité'
  );

  if (spaceType === 'PERSONAL') {
    if (businessSpaceIdInput !== null || activityIdInput !== null) {
      throw new LedgerHttpError(
        400,
        'Un compte personnel ne peut pas être rattaché à un espace professionnel ou une activité.'
      );
    }
  } else {
    if (personalSpaceIdInput !== null) {
      throw new LedgerHttpError(
        400,
        'Un compte professionnel ne peut pas être rattaché à un espace personnel.'
      );
    }
    if (businessSpaceIdInput === null) {
      throw new LedgerHttpError(
        400,
        'Un compte professionnel doit être rattaché à un espace professionnel valide.'
      );
    }
  }

  return runAuthenticatedTransaction(
    validUserId,
    async (tx) => {
      let resolvedPersonalSpaceId: number | null = null;
      let resolvedBusinessSpaceId: number | null = null;
      let resolvedActivityId: number | null = null;

      if (spaceType === 'PERSONAL') {
        const [ownedPersonal] = await tx
          .select({ id: personalSpaces.id })
          .from(personalSpaces)
          .where(
            personalSpaceIdInput !== null
              ? and(
                  eq(personalSpaces.id, personalSpaceIdInput),
                  eq(personalSpaces.userId, validUserId)
                )
              : eq(personalSpaces.userId, validUserId)
          )
          .limit(1);

        if (!ownedPersonal) {
          throw new LedgerHttpError(
            404,
            'Espace personnel introuvable ou non initialisé pour cet utilisateur.'
          );
        }
        resolvedPersonalSpaceId = ownedPersonal.id;
      } else {
        const [ownedBusiness] = await tx
          .select({ id: businessSpaces.id })
          .from(businessSpaces)
          .where(
            and(
              eq(businessSpaces.id, businessSpaceIdInput!),
              eq(businessSpaces.userId, validUserId)
            )
          )
          .limit(1);

        if (!ownedBusiness) {
          throw new LedgerHttpError(
            404,
            'Espace professionnel introuvable ou inaccessible.'
          );
        }
        resolvedBusinessSpaceId = ownedBusiness.id;

        if (activityIdInput !== null) {
          const [ownedActivity] = await tx
            .select({
              id: activities.id,
              businessSpaceId: activities.businessSpaceId,
            })
            .from(activities)
            .innerJoin(
              businessSpaces,
              eq(activities.businessSpaceId, businessSpaces.id)
            )
            .where(
              and(
                eq(activities.id, activityIdInput),
                eq(businessSpaces.userId, validUserId)
              )
            )
            .limit(1);

          if (!ownedActivity) {
            throw new LedgerHttpError(
              404,
              'Activité introuvable ou inaccessible.'
            );
          }
          if (ownedActivity.businessSpaceId !== ownedBusiness.id) {
            throw new LedgerHttpError(
              400,
              'L’activité sélectionnée n’appartient pas à cet espace professionnel.'
            );
          }
          resolvedActivityId = ownedActivity.id;
        }
      }

      const resolvedScopeId =
        spaceType === 'PERSONAL'
          ? resolvedPersonalSpaceId!
          : resolvedBusinessSpaceId!;

      const [created] = await tx
        .insert(financialAccounts)
        .values({
          userId: validUserId,
          spaceType,
          scopeId: resolvedScopeId,
          personalSpaceId: resolvedPersonalSpaceId,
          businessSpaceId: resolvedBusinessSpaceId,
          activityId: resolvedActivityId,
          name,
          accountKind,
          providerName,
          currency,
        })
        .returning(LEDGER_ACCOUNT_COLUMNS);

      if (!created) {
        throw new Error(
          'Création du compte financier sans enregistrement retourné.'
        );
      }

      let computedBalance = 0;
      let openingReferenceCode: string | null = null;
      if (openingBalanceCents > 0n) {
        const openingOccurredAt = new Date();
        openingReferenceCode = await allocateNwReference(tx, {
          dbUserId: validUserId,
          spaceType,
          scopeId: resolvedScopeId,
          occurredAt: openingOccurredAt,
        });

        await tx.insert(transactions).values({
          userId: validUserId,
          accountId: created.id,
          spaceType: created.spaceType,
          scopeId: resolvedScopeId,
          personalSpaceId: created.personalSpaceId,
          businessSpaceId: created.businessSpaceId,
          activityId: created.activityId,
          direction: 'CREDIT',
          entryKind: 'OPENING_BALANCE',
          amount: centsToDecimalString(openingBalanceCents),
          currency: created.currency,
          category: 'Solde initial',
          label: `Solde initial — ${created.name}`,
          channel:
            accountKind === 'BANK'
              ? 'BANK_TRANSFER'
              : accountKind === 'CASH'
              ? 'CASH'
              : 'MOBILE_MONEY_MANUAL',
          status: 'VALIDATED',
          referenceCode: openingReferenceCode,
          occurredAt: openingOccurredAt,
        });
        computedBalance = centsToNumber(openingBalanceCents);
      }

      return {
        id: String(created.id),
        spaceType: created.spaceType,
        scopeId: String(resolvedScopeId),
        personalSpaceId: created.personalSpaceId
          ? String(created.personalSpaceId)
          : null,
        businessSpaceId: created.businessSpaceId
          ? String(created.businessSpaceId)
          : null,
        activityId: created.activityId ? String(created.activityId) : null,
        name: created.name,
        accountKind: created.accountKind,
        providerName: created.providerName,
        currency: created.currency,
        computedBalance,
        openingReferenceCode,
        status: created.isArchived ? ('ARCHIVÉ' as const) : ('ACTIF' as const),
      };
    },
    database
  );
}

export interface CreateTransactionPayload {
  accountId?: unknown;
  amount?: unknown;
  direction?: unknown;
  entryKind?: unknown;
  label?: unknown;
  category?: unknown;
  channel?: unknown;
  occurredAt?: unknown;
}

export async function createLedgerTransaction(
  database: LedgerDatabase,
  dbUserId: number,
  body: CreateTransactionPayload
) {
  const validUserId = assertValidDbUserId(dbUserId);
  const accountId = parseRequiredPositiveInt(
    body?.accountId,
    'Identifiant de compte'
  );
  const amountCents = parseAmountToCents(body?.amount, 'Le montant', {
    allowZero: false,
  });

  if (body?.direction !== 'CREDIT' && body?.direction !== 'DEBIT') {
    throw new LedgerHttpError(400, 'Sens de transaction invalide.');
  }
  const direction = body.direction;

  let entryKind: 'INCOME' | 'EXPENSE';
  if (body?.entryKind === undefined || body?.entryKind === null) {
    entryKind = direction === 'CREDIT' ? 'INCOME' : 'EXPENSE';
  } else if (body.entryKind === 'INCOME' || body.entryKind === 'EXPENSE') {
    if (
      (direction === 'CREDIT' && body.entryKind !== 'INCOME') ||
      (direction === 'DEBIT' && body.entryKind !== 'EXPENSE')
    ) {
      throw new LedgerHttpError(
        400,
        'Incohérence entre le sens et la nature de l’écriture.'
      );
    }
    entryKind = body.entryKind;
  } else {
    throw new LedgerHttpError(400, 'Nature d’écriture non autorisée sur cette route.');
  }

  const label = typeof body?.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > 180) {
    throw new LedgerHttpError(
      400,
      'Le libellé de la transaction est requis (180 caractères maximum).'
    );
  }

  const category =
    typeof body?.category === 'string' && body.category.trim()
      ? body.category.trim().slice(0, 100)
      : 'Opération courante';

  const rawChannel =
    body?.channel === undefined || body?.channel === null
      ? 'MANUAL'
      : body.channel;
  if (typeof rawChannel !== 'string' || !VALID_CHANNELS.has(rawChannel)) {
    throw new LedgerHttpError(400, 'Canal de paiement invalide.');
  }

  const occurredAtDate = parseLedgerOccurredAt(body?.occurredAt);

  return runAuthenticatedTransaction(
    validUserId,
    async (tx) => {
      const [account] = await lockOwnedAccountsForUpdate(
        tx,
        [accountId],
        validUserId
      );

      if (!account) {
        throw new LedgerHttpError(404, 'Compte introuvable ou inaccessible.');
      }

      if (account.isArchived) {
        throw new LedgerHttpError(
          409,
          'Ce compte est archivé et ne peut plus recevoir de nouvelles écritures.'
        );
      }

      const scope = resolveAccountScopeInfo(account);
      const referenceCode = await allocateNwReference(tx, {
        dbUserId: validUserId,
        spaceType: scope.spaceType,
        scopeId: scope.scopeId,
        occurredAt: occurredAtDate,
      });

      // Règle métier actuelle conservée : aucune validation de solde bloquant un EXPENSE manuel (voir audit).
      const [created] = await tx
        .insert(transactions)
        .values({
          userId: validUserId,
          accountId: account.id,
          spaceType: scope.spaceType,
          scopeId: scope.scopeId,
          personalSpaceId: scope.personalSpaceId,
          businessSpaceId: scope.businessSpaceId,
          activityId: account.activityId,
          direction,
          entryKind,
          amount: centsToDecimalString(amountCents),
          currency: account.currency,
          category,
          label,
          channel: rawChannel,
          status: 'VALIDATED',
          referenceCode,
          occurredAt: occurredAtDate,
        })
        .returning(LEDGER_TRANSACTION_COLUMNS);

      if (!created) {
        throw new Error(
          'Enregistrement de la transaction sans ligne retournée.'
        );
      }

      return {
        id: String(created.id),
        referenceCode: created.referenceCode ?? referenceCode,
        accountId: String(created.accountId),
        accountName: account.name,
        spaceType: created.spaceType,
        scopeId: String(created.scopeId ?? scope.scopeId),
        personalSpaceId: created.personalSpaceId
          ? String(created.personalSpaceId)
          : null,
        businessSpaceId: created.businessSpaceId
          ? String(created.businessSpaceId)
          : null,
        activityId: created.activityId ? String(created.activityId) : null,
        direction: created.direction,
        entryKind: created.entryKind,
        amount: Number(created.amount),
        currency: created.currency,
        category: created.category,
        label: created.label,
        channel: created.channel,
        status: created.status,
        occurredAt: created.occurredAt.toISOString(),
      };
    },
    database
  );
}

export interface CreateTransferPayload {
  sourceAccountId?: unknown;
  targetAccountId?: unknown;
  amount?: unknown;
  label?: unknown;
  fees?: unknown;
  exchangeRate?: unknown;
  transferGroupId?: unknown;
  occurredAt?: unknown;
}

export interface TransferTransactionHooks {
  afterAccountLock?: (tx: LedgerTransaction) => Promise<void> | void;
}

function createLedgerHttpErrorFromPg(
  statusCode: 400 | 401 | 403 | 404 | 409 | 500,
  message: string,
  cause: unknown,
  pgDetails: PgErrorDetails | null
): LedgerHttpError {
  return new LedgerHttpError(statusCode, message, {
    cause,
    sqlState: pgDetails?.code ?? null,
    constraintName: pgDetails?.constraint ?? null,
    tableName: pgDetails?.table ?? null,
    columnName: pgDetails?.column ?? null,
  });
}

function mapTransferRpcError(error: unknown): Error {
  if (error instanceof LedgerHttpError) {
    return error;
  }

  const pgDetails = extractPostgresErrorDetails(error);
  if (!pgDetails) {
    return error instanceof Error
      ? error
      : new LedgerHttpError(
          500,
          'Erreur interne lors de l’exécution du transfert.',
          { cause: error }
        );
  }

  if (pgDetails.code === 'P0002') {
    return createLedgerHttpErrorFromPg(
      404,
      'Compte source ou destination introuvable ou inaccessible.',
      error,
      pgDetails
    );
  }

  if (pgDetails.code === 'XX001') {
    console.error('Anomalie interne détectée dans fn_create_transfer_atomic [XX001]', {
      sqlState: pgDetails.code,
      constraintName: pgDetails.constraint,
      tableName: pgDetails.table,
      columnName: pgDetails.column,
    });
    return createLedgerHttpErrorFromPg(
      500,
      'Anomalie interne détectée lors de la vérification du transfert.',
      error,
      pgDetails
    );
  }

  if (
    pgDetails.code === '23505' &&
    (pgDetails.constraint === 'uq_transfers_transfer_group_id' ||
      pgDetails.constraint === 'uq_transactions_transfer_group_direction' ||
      pgDetails.constraint === null)
  ) {
    return createLedgerHttpErrorFromPg(
      409,
      'Conflit d’idempotence : cette clé de transfert est déjà utilisée pour une autre opération.',
      error,
      pgDetails
    );
  }

  const mapped = mapPostgresError(error, {
    fallbackMessage: 'Erreur interne lors de l’exécution du transfert.',
  });
  return new LedgerHttpError(mapped.statusCode, mapped.clientMessage, {
    cause: error,
    sqlState: mapped.sqlState,
    constraintName: mapped.constraintName,
    tableName: mapped.tableName,
    columnName: mapped.columnName,
  });
}

export async function createLedgerTransfer(
  database: LedgerDatabase,
  dbUserId: number,
  body: CreateTransferPayload,
  hooks?: TransferTransactionHooks
) {
  const validUserId = assertValidDbUserId(dbUserId);
  const sourceId = parseRequiredPositiveInt(
    body?.sourceAccountId,
    'Compte source'
  );
  const targetId = parseRequiredPositiveInt(
    body?.targetAccountId,
    'Compte destination'
  );
  if (sourceId === targetId) {
    throw new LedgerHttpError(
      400,
      'Le compte source et le compte destination doivent être distincts.'
    );
  }

  const amountCents = parseAmountToCents(
    body?.amount,
    'Le montant du transfert',
    { allowZero: false }
  );
  const label =
    typeof body?.label === 'string' && body.label.trim()
      ? body.label.trim().slice(0, 180)
      : 'Transfert interne entre comptes';

  if (body?.fees !== undefined && body?.fees !== null && body?.fees !== '') {
    const feesCents = parseAmountToCents(body.fees, 'Les frais', {
      allowZero: true,
    });
    if (feesCents > 0n) {
      throw new LedgerHttpError(
        400,
        'Les frais de change ne sont pas pris en charge sur les transferts internes.'
      );
    }
  }

  if (
    body?.exchangeRate !== undefined &&
    body?.exchangeRate !== null &&
    body?.exchangeRate !== ''
  ) {
    const rateNum = Number(body.exchangeRate);
    if (!Number.isFinite(rateNum) || rateNum <= 0) {
      throw new LedgerHttpError(400, 'Taux de change invalide.');
    }
    if (rateNum !== 1) {
      throw new LedgerHttpError(
        400,
        'Les transferts avec conversion de devise ne sont pas pris en charge sur cet endpoint.'
      );
    }
  }

  const resolvedTransferGroupId = parseRequiredTransferGroupId(
    body?.transferGroupId
  );
  const occurredAtDate = parseRequiredTransferOccurredAt(body?.occurredAt);
  const formattedAmount = centsToDecimalString(amountCents);
  const occurredAtIso = occurredAtDate.toISOString();

  return runAuthenticatedTransaction(
    validUserId,
    async (tx) => {
      // L'acquisition du verrou d'idempotence (pg_advisory_xact_lock), la détection de rejeu,
      // le verrouillage déterministe des comptes (ORDER BY id ASC FOR UPDATE), la vérification
      // du solde et l'allocation des références TRF/NW sont entièrement délégués à
      // public.fn_create_transfer_atomic().
      let execResult: unknown;
      try {
        execResult = await tx.execute(
          sql`SELECT transfer_id, transfer_group_id, transfer_reference, debit_reference_code, credit_reference_code, occurred_at
              FROM public.fn_create_transfer_atomic(
                ${validUserId}::integer,
                ${sourceId}::integer,
                ${targetId}::integer,
                ${formattedAmount}::numeric(18, 2),
                ${label}::text,
                ${resolvedTransferGroupId}::uuid,
                ${occurredAtIso}::timestamptz
              )`
        );
      } catch (error) {
        throw mapTransferRpcError(error);
      }

      if (hooks?.afterAccountLock) {
        await hooks.afterAccountLock(tx);
      }

      const row = extractSqlRows(execResult)[0];
      if (!row) {
        console.error('fn_create_transfer_atomic exécutée sans ligne retournée.');
        throw new LedgerHttpError(
          500,
          'Anomalie interne détectée lors de la vérification du transfert.'
        );
      }

      const rawGroupId = row.transfer_group_id ?? row.transferGroupId;
      if (
        typeof rawGroupId !== 'string' ||
        rawGroupId.trim().toLowerCase() !== resolvedTransferGroupId
      ) {
        console.error('transfer_group_id discordant retourné par fn_create_transfer_atomic.');
        throw new LedgerHttpError(
          500,
          'Anomalie interne détectée lors de la vérification du transfert.'
        );
      }

      const rawReturnedOccurredAt = row.occurred_at ?? row.occurredAt;
      if (rawReturnedOccurredAt !== undefined && rawReturnedOccurredAt !== null) {
        const returnedDate =
          rawReturnedOccurredAt instanceof Date
            ? rawReturnedOccurredAt
            : new Date(String(rawReturnedOccurredAt));
        if (
          Number.isNaN(returnedDate.getTime()) ||
          returnedDate.getTime() !== occurredAtDate.getTime()
        ) {
          console.error('occurred_at discordant retourné par fn_create_transfer_atomic.');
          throw new LedgerHttpError(
            500,
            'Anomalie interne détectée lors de la vérification du transfert.'
          );
        }
      }

      const expectedYear = occurredAtDate.getUTCFullYear();
      let transferReference: string;
      let debitReferenceCode: string;
      let creditReferenceCode: string;
      try {
        transferReference = assertValidAllocatedReference(
          row.transfer_reference ?? row.transferReference,
          'TRF',
          expectedYear
        );
        debitReferenceCode = assertValidAllocatedReference(
          row.debit_reference_code ?? row.debitReferenceCode,
          'NW',
          expectedYear
        );
        creditReferenceCode = assertValidAllocatedReference(
          row.credit_reference_code ?? row.creditReferenceCode,
          'NW',
          expectedYear
        );
      } catch (refError) {
        console.error('Référence invalide retournée par fn_create_transfer_atomic.', refError);
        throw new LedgerHttpError(
          500,
          'Anomalie interne détectée lors de la vérification du transfert.'
        );
      }

      return {
        transferGroupId: rawGroupId.trim().toLowerCase(),
        entriesCount: 2,
        transferReference,
        debitReferenceCode,
        creditReferenceCode,
      };
    },
    database
  );
}

export interface CreateCompensationPayload {
  originalTransactionId?: unknown;
}

export interface CompensationTransactionHooks {
  afterAccountLock?: (tx: LedgerTransaction) => Promise<void> | void;
}

export async function createLedgerCompensation(
  database: LedgerDatabase,
  dbUserId: number,
  body: CreateCompensationPayload,
  hooks?: CompensationTransactionHooks
) {
  const validUserId = assertValidDbUserId(dbUserId);
  const originalId = parseRequiredPositiveInt(
    body?.originalTransactionId,
    'Identifiant d’écriture'
  );

  return runAuthenticatedTransaction(
    validUserId,
    async (tx) => {
      // 1. Repérage léger du compte associé afin de respecter l'ordre canonique de verrouillage :
      //    toujours verrouiller financial_accounts AVANT transactions (aucun interblocage possible avec
      //    createLedgerTransaction / createLedgerTransfer).
      const [origLookup] = await tx
        .select({ id: transactions.id, accountId: transactions.accountId })
        .from(transactions)
        .where(
          and(
            eq(transactions.id, originalId),
            eq(transactions.userId, validUserId)
          )
        )
        .limit(1);

      if (!origLookup) {
        throw new LedgerHttpError(
          404,
          'Écriture d’origine introuvable ou inaccessible.'
        );
      }

      // 2. Verrouillage exclusif du compte financier associé
      const [account] = await lockOwnedAccountsForUpdate(
        tx,
        [origLookup.accountId],
        validUserId
      );

      if (!account) {
        throw new LedgerHttpError(
          404,
          'Compte associé introuvable ou inaccessible.'
        );
      }

      if (hooks?.afterAccountLock) {
        await hooks.afterAccountLock(tx);
      }

      // 3. Verrouillage exclusif de l'écriture d'origine via SECURITY DEFINER (lecture minimale, zéro UPDATE sur transactions)
      const lockExec = await tx.execute(
        sql`SELECT id, account_id, space_type, scope_id, personal_space_id, business_space_id, activity_id, direction, entry_kind, amount, currency, label, status, transfer_id, transfer_group_id, reversal_of_id FROM public.fn_lock_transaction_for_compensation(${validUserId}::integer, ${originalId}::integer)`
      );
      const lockRow = extractSqlRows(lockExec)[0];
      const orig = lockRow ? mapLockedTransactionRow(lockRow) : null;

      if (!orig) {
        throw new LedgerHttpError(
          404,
          'Écriture d’origine introuvable ou inaccessible.'
        );
      }

      if (orig.accountId !== account.id) {
        throw new LedgerHttpError(
          409,
          'Incohérence détectée entre l’écriture d’origine et le compte verrouillé.'
        );
      }

      if (account.isArchived) {
        throw new LedgerHttpError(
          409,
          'Ce compte est archivé et ne peut pas recevoir d’écriture compensatoire.'
        );
      }

      const accountScope = resolveAccountScopeInfo(account);

      if (
        orig.spaceType !== accountScope.spaceType ||
        (orig.scopeId !== null && orig.scopeId !== accountScope.scopeId) ||
        (orig.personalSpaceId !== null &&
          orig.personalSpaceId !== accountScope.personalSpaceId) ||
        (orig.businessSpaceId ?? null) !==
          (accountScope.businessSpaceId ?? null) ||
        (orig.activityId ?? null) !== (account.activityId ?? null)
      ) {
        throw new LedgerHttpError(
          409,
          'Incohérence détectée entre l’écriture d’origine et le rattachement du compte.'
        );
      }

      if (orig.status !== 'VALIDATED') {
        throw new LedgerHttpError(
          409,
          'Seule une écriture validée peut faire l’objet d’une compensation.'
        );
      }

      if (orig.entryKind === 'OPENING_BALANCE') {
        throw new LedgerHttpError(
          409,
          'Une écriture de solde initial ne peut pas être compensée.'
        );
      }

      if (orig.entryKind === 'COMPENSATION' || orig.reversalOfId !== null) {
        throw new LedgerHttpError(
          409,
          'Une écriture compensatoire ne peut pas être compensée à son tour.'
        );
      }

      if (
        orig.entryKind === 'TRANSFER' ||
        orig.transferGroupId !== null ||
        orig.transferId !== null
      ) {
        throw new LedgerHttpError(
          409,
          'Une écriture issue d’un transfert interne ne peut pas être compensée individuellement.'
        );
      }

      const [existingReversal] = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.reversalOfId, orig.id))
        .limit(1);

      if (existingReversal) {
        throw new LedgerHttpError(
          409,
          'Cette écriture a déjà fait l’objet d’une compensation.'
        );
      }

      const origAmountCents = decimalStringToCents(orig.amount);
      if (orig.direction === 'CREDIT') {
        const availableCents = await computeAccountBalanceCents(
          tx,
          account.id,
          validUserId
        );
        if (availableCents < origAmountCents) {
          throw new LedgerHttpError(
            409,
            'Solde disponible insuffisant sur le compte pour compenser cette écriture créditrice sans créer de découvert.'
          );
        }
      }

      const compOccurredAt = new Date();
      const referenceCode = await allocateNwReference(tx, {
        dbUserId: validUserId,
        spaceType: accountScope.spaceType,
        scopeId: accountScope.scopeId,
        occurredAt: compOccurredAt,
      });

      try {
        const [created] = await tx
          .insert(transactions)
          .values({
            userId: validUserId,
            accountId: orig.accountId,
            spaceType: accountScope.spaceType,
            scopeId: accountScope.scopeId,
            personalSpaceId: accountScope.personalSpaceId,
            businessSpaceId: accountScope.businessSpaceId,
            activityId: account.activityId,
            direction: orig.direction === 'CREDIT' ? 'DEBIT' : 'CREDIT',
            entryKind: 'COMPENSATION',
            amount: centsToDecimalString(origAmountCents),
            currency: orig.currency,
            category: 'Correction comptable',
            label: `Écriture compensatoire — ${orig.label}`,
            channel: 'MANUAL',
            status: 'VALIDATED',
            referenceCode,
            reversalOfId: orig.id,
            occurredAt: compOccurredAt,
          })
          .returning({
            id: transactions.id,
            referenceCode: transactions.referenceCode,
          });

        if (!created) {
          throw new Error(
            'Création de l’écriture compensatoire sans enregistrement retourné.'
          );
        }

        return {
          id: String(created.id),
          reversalOfId: String(orig.id),
          referenceCode: created.referenceCode ?? referenceCode,
        };
      } catch (error) {
        const pgInfo = extractPostgresErrorDetails(error);
        if (
          pgInfo?.code === '23505' &&
          (pgInfo.constraint === 'uq_transactions_reversal_of_id' ||
            pgInfo.constraint === null)
        ) {
          throw new LedgerHttpError(
            409,
            'Cette écriture a déjà fait l’objet d’une compensation.',
            {
              cause: error,
              sqlState: pgInfo.code,
              constraintName: pgInfo.constraint,
              tableName: pgInfo.table,
              columnName: pgInfo.column,
            }
          );
        }
        throw error;
      }
    },
    database
  );
}

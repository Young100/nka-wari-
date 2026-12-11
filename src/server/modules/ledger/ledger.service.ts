import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import type { db as defaultDb } from '../../../db/index.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  PRE_PHASE1_FINANCIAL_ACCOUNT_COLUMNS,
  PRE_PHASE1_TRANSACTION_COLUMNS,
  transactions,
} from '../../../db/schema.ts';

export type LedgerDatabase = typeof defaultDb;
export type LedgerTransaction = Parameters<Parameters<LedgerDatabase['transaction']>[0]>[0];

export class LedgerHttpError extends Error {
  readonly statusCode: 400 | 401 | 403 | 404 | 409 | 500;

  constructor(
    statusCode: 400 | 401 | 403 | 404 | 409 | 500,
    message: string
  ) {
    super(message);
    this.name = 'LedgerHttpError';
    this.statusCode = statusCode;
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
    .select(PRE_PHASE1_FINANCIAL_ACCOUNT_COLUMNS)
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

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; cause?: { code?: unknown } };
  return errObj.code === '23505' || errObj.cause?.code === '23505';
}

export async function listUserTransactions(
  database: LedgerDatabase,
  dbUserId: number
) {
  const rows = await database
    .select(PRE_PHASE1_TRANSACTION_COLUMNS)
    .from(transactions)
    .where(eq(transactions.userId, dbUserId))
    .orderBy(desc(transactions.occurredAt));

  const accounts = await database
    .select({
      id: financialAccounts.id,
      name: financialAccounts.name,
    })
    .from(financialAccounts)
    .where(eq(financialAccounts.userId, dbUserId));

  const accountMap = new Map(accounts.map((a) => [a.id, a.name]));

  return rows.map((tx) => ({
    id: String(tx.id),
    accountId: String(tx.accountId),
    accountName: accountMap.get(tx.accountId) ?? 'Compte',
    spaceType: tx.spaceType,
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

  return database.transaction(async (tx) => {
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
                eq(personalSpaces.userId, dbUserId)
              )
            : eq(personalSpaces.userId, dbUserId)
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
            eq(businessSpaces.userId, dbUserId)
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
              eq(businessSpaces.userId, dbUserId)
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

    const [created] = await tx
      .insert(financialAccounts)
      .values({
        userId: dbUserId,
        spaceType,
        personalSpaceId: resolvedPersonalSpaceId,
        businessSpaceId: resolvedBusinessSpaceId,
        activityId: resolvedActivityId,
        name,
        accountKind,
        providerName,
        currency,
      })
      .returning(PRE_PHASE1_FINANCIAL_ACCOUNT_COLUMNS);

    let computedBalance = 0;
    if (openingBalanceCents > 0n) {
      await tx.insert(transactions).values({
        userId: dbUserId,
        accountId: created.id,
        spaceType: created.spaceType,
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
      });
      computedBalance = centsToNumber(openingBalanceCents);
    }

    return {
      id: String(created.id),
      spaceType: created.spaceType,
      businessSpaceId: created.businessSpaceId
        ? String(created.businessSpaceId)
        : null,
      activityId: created.activityId ? String(created.activityId) : null,
      name: created.name,
      accountKind: created.accountKind,
      providerName: created.providerName,
      currency: created.currency,
      computedBalance,
      status: created.isArchived ? ('ARCHIVÉ' as const) : ('ACTIF' as const),
    };
  });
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

  let occurredAtDate: Date | undefined;
  if (body?.occurredAt !== undefined && body?.occurredAt !== null && body?.occurredAt !== '') {
    if (typeof body.occurredAt !== 'string') {
      throw new LedgerHttpError(400, 'Date de transaction invalide.');
    }
    const parsedDate = new Date(body.occurredAt);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new LedgerHttpError(400, 'Date de transaction invalide.');
    }
    occurredAtDate = parsedDate;
  }

  return database.transaction(async (tx) => {
    const [account] = await lockOwnedAccountsForUpdate(tx, [accountId], dbUserId);

    if (!account) {
      throw new LedgerHttpError(404, 'Compte introuvable ou inaccessible.');
    }

    if (account.isArchived) {
      throw new LedgerHttpError(
        409,
        'Ce compte est archivé et ne peut plus recevoir de nouvelles écritures.'
      );
    }

    // Règle métier actuelle conservée : aucune validation de solde bloquant un EXPENSE manuel (voir audit).
    const [created] = await tx
      .insert(transactions)
      .values({
        userId: dbUserId,
        accountId: account.id,
        spaceType: account.spaceType,
        businessSpaceId: account.businessSpaceId,
        activityId: account.activityId,
        direction,
        entryKind,
        amount: centsToDecimalString(amountCents),
        currency: account.currency,
        category,
        label,
        channel: rawChannel,
        status: 'VALIDATED',
        ...(occurredAtDate ? { occurredAt: occurredAtDate } : {}),
      })
      .returning(PRE_PHASE1_TRANSACTION_COLUMNS);

    return {
      id: String(created.id),
      accountId: String(created.accountId),
      accountName: account.name,
      spaceType: created.spaceType,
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
  });
}

export interface CreateTransferPayload {
  sourceAccountId?: unknown;
  targetAccountId?: unknown;
  amount?: unknown;
  label?: unknown;
  fees?: unknown;
  exchangeRate?: unknown;
}

export interface TransferTransactionHooks {
  afterAccountLock?: (tx: LedgerTransaction) => Promise<void> | void;
  beforeCreditInsert?: (tx: LedgerTransaction) => Promise<void> | void;
}

export async function createLedgerTransfer(
  database: LedgerDatabase,
  dbUserId: number,
  body: CreateTransferPayload,
  hooks?: TransferTransactionHooks
) {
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

  return database.transaction(async (tx) => {
    // Stratégie commune : verrouillage déterministe des comptes (ordre croissant d'ID)
    // avant toute lecture de solde ou insertion d'écriture.
    const lockedAccounts = await lockOwnedAccountsForUpdate(
      tx,
      [sourceId, targetId],
      dbUserId
    );

    if (hooks?.afterAccountLock) {
      await hooks.afterAccountLock(tx);
    }

    const sourceAcc = lockedAccounts.find((a) => a.id === sourceId);
    const targetAcc = lockedAccounts.find((a) => a.id === targetId);

    if (!sourceAcc || !targetAcc) {
      throw new LedgerHttpError(
        404,
        'Compte source ou destination introuvable ou inaccessible.'
      );
    }

    if (sourceAcc.isArchived || targetAcc.isArchived) {
      throw new LedgerHttpError(
        409,
        'Un compte archivé ne peut pas participer à un transfert.'
      );
    }

    if (sourceAcc.currency !== targetAcc.currency) {
      throw new LedgerHttpError(
        400,
        `Les devises différentes (${sourceAcc.currency} et ${targetAcc.currency}) ne peuvent jamais être additionnées ou transférées sans opération de change dédiée.`
      );
    }

    const availableCents = await computeAccountBalanceCents(
      tx,
      sourceAcc.id,
      dbUserId
    );

    if (availableCents < amountCents) {
      throw new LedgerHttpError(
        409,
        'Solde disponible insuffisant sur le compte source pour effectuer ce transfert.'
      );
    }

    const groupId = crypto.randomUUID();
    const formattedAmount = centsToDecimalString(amountCents);

    await tx.insert(transactions).values({
      userId: dbUserId,
      accountId: sourceAcc.id,
      spaceType: sourceAcc.spaceType,
      businessSpaceId: sourceAcc.businessSpaceId,
      activityId: sourceAcc.activityId,
      direction: 'DEBIT',
      entryKind: 'TRANSFER',
      amount: formattedAmount,
      currency: sourceAcc.currency,
      category: 'Transfert interne',
      label: `${label} (Sortie vers ${targetAcc.name})`,
      channel: 'MANUAL',
      status: 'VALIDATED',
      transferGroupId: groupId,
    });

    if (hooks?.beforeCreditInsert) {
      await hooks.beforeCreditInsert(tx);
    }

    await tx.insert(transactions).values({
      userId: dbUserId,
      accountId: targetAcc.id,
      spaceType: targetAcc.spaceType,
      businessSpaceId: targetAcc.businessSpaceId,
      activityId: targetAcc.activityId,
      direction: 'CREDIT',
      entryKind: 'TRANSFER',
      amount: formattedAmount,
      currency: targetAcc.currency,
      category: 'Transfert interne',
      label: `${label} (Entrée depuis ${sourceAcc.name})`,
      channel: 'MANUAL',
      status: 'VALIDATED',
      transferGroupId: groupId,
    });

    return { transferGroupId: groupId, entriesCount: 2 };
  });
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
  const originalId = parseRequiredPositiveInt(
    body?.originalTransactionId,
    'Identifiant d’écriture'
  );

  return database.transaction(async (tx) => {
    // 1. Repérage léger du compte associé afin de respecter l'ordre canonique de verrouillage :
    //    toujours verrouiller financial_accounts AVANT transactions (aucun interblocage possible avec
    //    createLedgerTransaction / createLedgerTransfer).
    const [origLookup] = await tx
      .select({ id: transactions.id, accountId: transactions.accountId })
      .from(transactions)
      .where(
        and(
          eq(transactions.id, originalId),
          eq(transactions.userId, dbUserId)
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
      dbUserId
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

    // 3. Verrouillage exclusif de l'écriture d'origine
    const [orig] = await tx
      .select(PRE_PHASE1_TRANSACTION_COLUMNS)
      .from(transactions)
      .where(
        and(
          eq(transactions.id, originalId),
          eq(transactions.userId, dbUserId)
        )
      )
      .for('update')
      .limit(1);

    if (!orig) {
      throw new LedgerHttpError(
        404,
        'Écriture d’origine introuvable ou inaccessible.'
      );
    }

    if (account.isArchived) {
      throw new LedgerHttpError(
        409,
        'Ce compte est archivé et ne peut pas recevoir d’écriture compensatoire.'
      );
    }

    if (
      orig.spaceType !== account.spaceType ||
      (orig.businessSpaceId ?? null) !== (account.businessSpaceId ?? null) ||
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

    if (orig.entryKind === 'TRANSFER') {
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
        dbUserId
      );
      if (availableCents < origAmountCents) {
        throw new LedgerHttpError(
          409,
          'Solde disponible insuffisant sur le compte pour compenser cette écriture créditrice sans créer de découvert.'
        );
      }
    }

    try {
      const [created] = await tx
        .insert(transactions)
        .values({
          userId: dbUserId,
          accountId: orig.accountId,
          spaceType: orig.spaceType,
          businessSpaceId: orig.businessSpaceId,
          activityId: orig.activityId,
          direction: orig.direction === 'CREDIT' ? 'DEBIT' : 'CREDIT',
          entryKind: 'COMPENSATION',
          amount: centsToDecimalString(origAmountCents),
          currency: orig.currency,
          category: 'Correction comptable',
          label: `Écriture compensatoire — ${orig.label}`,
          channel: 'MANUAL',
          status: 'VALIDATED',
          reversalOfId: orig.id,
        })
        .returning({ id: transactions.id });

      return { id: String(created.id), reversalOfId: String(orig.id) };
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new LedgerHttpError(
          409,
          'Cette écriture a déjà fait l’objet d’une compensation.'
        );
      }
      throw error;
    }
  });
}

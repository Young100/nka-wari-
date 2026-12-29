import { z } from 'zod';
import type { FinancialAccount } from '../types/domain.ts';
import type { CreateTransferDto } from '../types/dto.ts';
import type { FormValidationOutcome } from '../types/view-models.ts';
import { formatMoney } from '../utils/format.ts';
import {
  currencyCodeSchema,
  exchangeRateInputSchema,
  exchangeRateSchema,
  idSchema,
  nonNegativeAmountInputSchema,
  nonNegativeAmountSchema,
  optionalDateInputSchema,
  optionalTrimmedString,
  positiveAmountInputSchema,
  positiveAmountSchema,
  rawDtoIdSchema,
  requiredTrimmedString,
  validateWithZod,
} from './common.schema.ts';

export const transactionDirectionSchema = z.enum(['CREDIT', 'DEBIT'], {
  message: 'Sens de transaction invalide.',
});

export const entryKindSchema = z.enum(
  [
    'INCOME',
    'EXPENSE',
    'TRANSFER',
    'OPENING_BALANCE',
    'ADJUSTMENT',
    'COMPENSATION',
  ],
  {
    message: 'Nature d’écriture invalide.',
  }
);

export const transactionChannelSchema = z.enum(
  ['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY_MANUAL', 'CARD', 'MANUAL'],
  {
    message: 'Canal de paiement invalide.',
  }
);

export const transactionStatusSchema = z.enum(['DRAFT', 'VALIDATED'], {
  message: 'Statut de transaction invalide.',
});

export const createTransactionSchema = z.object({
  accountId: idSchema.refine((v) => v.length > 0, {
    message: 'Veuillez d’abord créer ou sélectionner un compte actif.',
  }),
  direction: transactionDirectionSchema,
  amount: positiveAmountSchema,
  category: requiredTrimmedString('Veuillez sélectionner une catégorie.', 100),
  label: requiredTrimmedString('Veuillez saisir un libellé pour cette opération.', 180),
  channel: transactionChannelSchema,
  occurredAt: optionalDateInputSchema.transform((val) => {
    if (!val) return undefined;
    // datetime-local values use the user's local timezone; persist a UTC timestamp.
    return val.includes('T') ? new Date(val).toISOString() : `${val}T12:00:00Z`;
  }),
  attachmentName: optionalTrimmedString(255),
  idempotencyKey: z.string().trim().min(8).max(200).optional(),
});

export const createTransactionFormSchema = createTransactionSchema.extend({
  accountId: z
    .string({ message: 'Veuillez d’abord créer ou sélectionner un compte actif.' })
    .trim()
    .min(1, 'Veuillez d’abord créer ou sélectionner un compte actif.'),
  amount: positiveAmountInputSchema,
});

export const transferScopeSchema = z.enum(['INTERNAL', 'INTER_SPACE']);

export const transferStep1Schema = z
  .object({
    sourceAccountId: z
      .string({ message: 'Veuillez sélectionner un compte source.' })
      .trim()
      .min(1, 'Veuillez sélectionner un compte source.'),
    targetAccountId: z
      .string({ message: 'Veuillez sélectionner un compte destination.' })
      .trim()
      .min(1, 'Veuillez sélectionner un compte destination.'),
  })
  .refine((data) => data.sourceAccountId !== data.targetAccountId, {
    message: 'Le compte à débiter et le compte à créditer doivent être différents.',
    path: ['targetAccountId'],
  });

export const transferStep2Schema = z.object({
  amount: positiveAmountInputSchema,
  label: requiredTrimmedString('Veuillez renseigner un motif de transfert.', 180),
  exchangeRate: z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'string' && val.trim() === '') return undefined;
    return val;
  }, exchangeRateInputSchema.optional()),
  fees: nonNegativeAmountInputSchema.optional(),
});

const TRANSFER_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export const transferGroupIdSchema = z
  .string({ message: 'La clé d’idempotence transferGroupId est obligatoire.' })
  .trim()
  .refine(
    (val) => {
      const lower = val.toLowerCase();
      return TRANSFER_UUID_REGEX.test(lower) && lower !== NIL_UUID;
    },
    { message: 'La clé d’idempotence transferGroupId doit être un UUID valide.' }
  )
  .transform((val) => val.toLowerCase());

export const transferOccurredAtSchema = z
  .string({ message: 'La date d’opération occurredAt est obligatoire.' })
  .trim()
  .min(1, 'La date d’opération occurredAt est obligatoire.')
  .refine(
    (val) => {
      if (!val.includes('T')) return false;
      const ymd = val.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
      const ms = Date.parse(val);
      if (Number.isNaN(ms) || !Number.isFinite(ms)) return false;
      const d = new Date(ms);
      const y = d.getUTCFullYear();
      const [inY, inM, inD] = ymd.split('-').map(Number);
      const calendarCheck = new Date(Date.UTC(inY, inM - 1, inD));
      const validYmd =
        calendarCheck.getUTCFullYear() === inY &&
        calendarCheck.getUTCMonth() === inM - 1 &&
        calendarCheck.getUTCDate() === inD;
      return validYmd && y >= 2000 && y <= 9999;
    },
    {
      message:
        'La date d’opération occurredAt doit être un horodatage ISO valide (année UTC entre 2000 et 9999).',
    }
  )
  .transform((val) => new Date(val).toISOString());

const createTransferBaseObject = {
  sourceAccountId: z
    .string({ message: 'Veuillez sélectionner un compte source.' })
    .trim()
    .min(1, 'Veuillez sélectionner un compte source.'),
  targetAccountId: z
    .string({ message: 'Veuillez sélectionner un compte destination.' })
    .trim()
    .min(1, 'Veuillez sélectionner un compte destination.'),
  label: requiredTrimmedString('Veuillez renseigner un motif de transfert.', 180),
  transferScope: transferScopeSchema.optional(),
  sourceCurrency: currencyCodeSchema.optional(),
  targetCurrency: currencyCodeSchema.optional(),
};

export const createTransferSchema = z
  .object({
    ...createTransferBaseObject,
    transferGroupId: transferGroupIdSchema,
    occurredAt: transferOccurredAtSchema,
    amount: positiveAmountSchema,
    sourceAmount: positiveAmountSchema.optional(),
    targetAmount: positiveAmountSchema.optional(),
    exchangeRate: exchangeRateSchema.optional(),
    fees: nonNegativeAmountSchema.optional(),
  })
  .refine((data) => data.sourceAccountId !== data.targetAccountId, {
    message: 'Le compte à débiter et le compte à créditer doivent être différents.',
    path: ['targetAccountId'],
  });

export const createTransferFormSchema = z
  .object({
    ...createTransferBaseObject,
    transferGroupId: transferGroupIdSchema.optional(),
    occurredAt: transferOccurredAtSchema.optional(),
    amount: positiveAmountInputSchema,
    sourceAmount: z.preprocess((val) => {
      if (val === undefined || val === null) return undefined;
      if (typeof val === 'string' && val.trim() === '') return undefined;
      return val;
    }, positiveAmountInputSchema.optional()),
    targetAmount: z.preprocess((val) => {
      if (val === undefined || val === null) return undefined;
      if (typeof val === 'string' && val.trim() === '') return undefined;
      return val;
    }, positiveAmountInputSchema.optional()),
    exchangeRate: z.preprocess((val) => {
      if (val === undefined || val === null) return undefined;
      if (typeof val === 'string' && val.trim() === '') return undefined;
      return val;
    }, exchangeRateInputSchema.optional()),
    fees: nonNegativeAmountInputSchema.optional(),
  })
  .refine((data) => data.sourceAccountId !== data.targetAccountId, {
    message: 'Le compte à débiter et le compte à créditer doivent être différents.',
    path: ['targetAccountId'],
  });

export type TransferFieldKey =
  | 'sourceAccountId'
  | 'targetAccountId'
  | 'amount'
  | 'exchangeRate'
  | 'fees'
  | 'targetAmount'
  | 'label'
  | 'transferGroupId'
  | 'occurredAt';

export interface ValidateTransferOptions {
  /**
   * Pré-validation UX du solde disponible côté client.
   * Ne remplace jamais les contrôles transactionnels du backend et de PostgreSQL.
   */
  checkClientBalance?: boolean;
}

/**
 * Détermine si deux comptes appartiennent au même espace (transfert interne)
 * ou à deux espaces distincts (transfert interespaces).
 */
export function isSameSpaceTransfer(
  src: Pick<FinancialAccount, 'spaceType' | 'businessSpaceId'>,
  tgt: Pick<FinancialAccount, 'spaceType' | 'businessSpaceId'>
): boolean {
  if (src.spaceType !== tgt.spaceType) return false;
  if (src.spaceType === 'PERSONAL') return true;
  return (src.businessSpaceId ?? null) === (tgt.businessSpaceId ?? null);
}

/**
 * Valide un transfert au regard du schéma Zod et des règles de distinction :
 * - Transfert interne (même espace) : même devise obligatoire.
 * - Transfert interespaces (espaces différents) : même devise acceptée, ou devises
 *   différentes autorisées avec un taux de change valide strictement positif.
 * - Préserve les montants source/destination, le taux de change, les frais et les devises.
 * - Le contrôle de solde disponible côté client est uniquement une pré-validation UX
 *   qui ne se substitue jamais aux contrôles transactionnels du backend / PostgreSQL.
 */
function fallbackTransferUuidV4(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID().toLowerCase();
  }
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Source cryptographique indisponible pour générer un UUID de transfert.');
}

export function validateTransferWithAccounts(
  input: {
    sourceAccountId: string;
    targetAccountId: string;
    amount: number | string;
    label: string;
    transferGroupId?: string;
    occurredAt?: string;
    exchangeRate?: number | string;
    fees?: number | string;
    sourceAmount?: number | string;
    targetAmount?: number | string;
  },
  accounts: FinancialAccount[],
  options: ValidateTransferOptions = {}
): FormValidationOutcome<CreateTransferDto, TransferFieldKey> {
  const parsed = validateWithZod<typeof createTransferFormSchema, TransferFieldKey>(
    createTransferFormSchema,
    input
  );
  if (!parsed.ok) {
    return parsed;
  }

  const src = accounts.find((a) => a.id === parsed.data.sourceAccountId);
  const tgt = accounts.find((a) => a.id === parsed.data.targetAccountId);

  if (!src) {
    return {
      ok: false,
      message: 'Compte source introuvable ou inactif.',
      fieldErrors: { sourceAccountId: 'Compte source introuvable.' },
    };
  }
  if (!tgt) {
    return {
      ok: false,
      message: 'Compte destination introuvable ou inactif.',
      fieldErrors: { targetAccountId: 'Compte destination introuvable.' },
    };
  }
  if (src.status === 'ARCHIVÉ') {
    return {
      ok: false,
      message: `Le compte source « ${src.name} » est archivé.`,
      fieldErrors: { sourceAccountId: 'Ce compte est archivé.' },
    };
  }
  if (tgt.status === 'ARCHIVÉ') {
    return {
      ok: false,
      message: `Le compte destination « ${tgt.name} » est archivé.`,
      fieldErrors: { targetAccountId: 'Ce compte est archivé.' },
    };
  }

  const sameSpace = isSameSpaceTransfer(src, tgt);
  const transferScope = sameSpace ? 'INTERNAL' : 'INTER_SPACE';
  const sameCurrency = src.currency === tgt.currency;

  if (sameSpace && !sameCurrency) {
    const msg = `Les transferts internes au sein d’un même espace exigent des comptes dans la même devise (${src.currency} et ${tgt.currency}).`;
    return {
      ok: false,
      message: msg,
      fieldErrors: { targetAccountId: msg },
    };
  }

  if (!sameSpace && !sameCurrency) {
    if (
      parsed.data.exchangeRate === undefined ||
      !Number.isFinite(parsed.data.exchangeRate) ||
      parsed.data.exchangeRate <= 0
    ) {
      const msg = `Veuillez saisir un taux de change valide strictement positif pour ce transfert interespaces (${src.currency} → ${tgt.currency}).`;
      return {
        ok: false,
        message: msg,
        fieldErrors: { exchangeRate: msg },
      };
    }
  }

  const sourceAmount = parsed.data.sourceAmount ?? parsed.data.amount;
  const fees = parsed.data.fees ?? 0;
  const effectiveExchangeRate = sameCurrency
    ? (parsed.data.exchangeRate ?? 1)
    : parsed.data.exchangeRate!;
  const targetAmount =
    parsed.data.targetAmount ??
    Number((sourceAmount * effectiveExchangeRate).toFixed(2));

  if (!Number.isFinite(targetAmount) || targetAmount <= 0) {
    const msg = 'Le montant converti de destination doit être strictement positif.';
    return {
      ok: false,
      message: msg,
      fieldErrors: { targetAmount: msg },
    };
  }

  // Pré-validation UX non autoritaire : les contrôles transactionnels backend/PostgreSQL font foi.
  if (options.checkClientBalance !== false && sourceAmount + fees > src.computedBalance) {
    const msg = `Solde insuffisant sur ${src.name} (disponible : ${formatMoney(
      src.computedBalance,
      src.currency
    )}).`;
    return {
      ok: false,
      message: msg,
      fieldErrors: { amount: msg },
    };
  }

  return {
    ok: true,
    data: {
      sourceAccountId: parsed.data.sourceAccountId,
      targetAccountId: parsed.data.targetAccountId,
      amount: parsed.data.amount,
      label: parsed.data.label,
      transferGroupId: parsed.data.transferGroupId ?? fallbackTransferUuidV4(),
      occurredAt: parsed.data.occurredAt ?? new Date().toISOString(),
      transferScope,
      sourceAmount,
      targetAmount,
      sourceCurrency: src.currency,
      targetCurrency: tgt.currency,
      exchangeRate: effectiveExchangeRate,
      fees,
    },
    fieldErrors: {},
  };
}

export const createCompensationSchema = z.object({
  originalTransactionId: idSchema,
});

export const rawTransactionDtoSchema = z.object({
  id: rawDtoIdSchema,
  referenceCode: z.string().nullable().optional(),
  accountId: rawDtoIdSchema,
  accountName: z.string().nullable().optional(),
  spaceType: z.string().nullable().optional(),
  businessSpaceId: z.union([z.string(), z.number()]).nullable().optional(),
  activityId: z.union([z.string(), z.number()]).nullable().optional(),
  direction: z.string().nullable().optional(),
  entryKind: z.string().nullable().optional(),
  amount: z.union([z.number(), z.string()]),
  currency: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  channel: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  origin: z.string().nullable().optional(),
  reconciled: z.boolean().nullable().optional(),
  attachmentName: z.string().nullable().optional(),
  transferGroupId: z.string().nullable().optional(),
  reversalOfId: z.union([z.string(), z.number()]).nullable().optional(),
  occurredAt: z.string().nullable().optional(),
});

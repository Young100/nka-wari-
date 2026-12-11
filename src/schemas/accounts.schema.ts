import { z } from 'zod';
import {
  currencyCodeSchema,
  idSchema,
  nonNegativeAmountInputSchema,
  nonNegativeAmountSchema,
  nullableIdSchema,
  nullableTrimmedString,
  optionalIdSchema,
  rawDtoIdSchema,
  requiredTrimmedString,
  spaceKindSchema,
} from './common.schema.ts';

export const accountKindSchema = z.enum(
  [
    'CASH',
    'BANK',
    'ORANGE_MONEY',
    'MOOV_MONEY',
    'TELECEL_MONEY',
    'WAVE',
    'MOBILE_MONEY_MANUAL',
    'SAVINGS',
  ],
  {
    message: 'Type de compte invalide.',
  }
);

export const accountStatusSchema = z.enum(['ACTIF', 'ARCHIVÉ'], {
  message: 'Statut de compte invalide.',
});

export const createAccountSchema = z.object({
  name: requiredTrimmedString('Veuillez saisir un nom pour ce compte.', 120),
  accountKind: accountKindSchema,
  providerName: nullableTrimmedString(120),
  currency: currencyCodeSchema,
  openingBalance: nonNegativeAmountSchema,
  spaceType: spaceKindSchema,
  personalSpaceId: nullableIdSchema.optional(),
  businessSpaceId: nullableIdSchema.optional(),
  activityId: nullableIdSchema.optional(),
});

export const createAccountFormSchema = z.object({
  name: requiredTrimmedString('Veuillez saisir un nom pour ce compte.', 120),
  accountKind: accountKindSchema,
  providerName: nullableTrimmedString(120),
  currency: currencyCodeSchema,
  openingBalance: nonNegativeAmountInputSchema,
  activityId: nullableIdSchema.optional(),
});

export const updateAccountSchema = z.object({
  accountId: idSchema,
  name: requiredTrimmedString('Veuillez saisir un nom pour ce compte.', 120).optional(),
  providerName: nullableTrimmedString(120).optional(),
});

export const rawAccountDtoSchema = z.object({
  id: rawDtoIdSchema,
  spaceType: z.string().nullable().optional(),
  businessSpaceId: z.union([z.string(), z.number()]).nullable().optional(),
  activityId: z.union([z.string(), z.number()]).nullable().optional(),
  name: z.string().nullable().optional(),
  accountKind: z.string().nullable().optional(),
  providerName: z.string().nullable().optional(),
  currency: z.string().nullable().optional(),
  computedBalance: z.union([z.number(), z.string()]).nullable().optional(),
  status: z.string().nullable().optional(),
  personalSpaceId: optionalIdSchema.nullable(),
});

export type CreateAccountFormValues = z.input<typeof createAccountFormSchema>;

import { z } from 'zod';
import type {
  FormValidationOutcome,
  ValidationFieldErrors,
} from '../types/view-models.ts';

/* ---------- Helpers de dates & montants ---------- */

const YMD_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidYmdDate(value: string): boolean {
  const match = YMD_DATE_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

export function isValidDateOrIsoString(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (YMD_DATE_REGEX.test(trimmed)) {
    return isValidYmdDate(trimmed);
  }
  const isoPrefix = trimmed.slice(0, 10);
  if (!isValidYmdDate(isoPrefix)) return false;
  if (trimmed.length > 10 && trimmed[10] !== 'T') return false;
  return !Number.isNaN(Date.parse(trimmed));
}

export function hasAtMostTwoDecimals(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const scaled = value * 100;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

export function parseNumericInput(raw: unknown): unknown {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return Number.NaN;
    return Number(trimmed.replace(/\s+/g, '').replace(',', '.'));
  }
  return raw;
}

/* ---------- Primitives Zod réutilisables ---------- */

export const idSchema = z
  .string({ message: 'Identifiant requis.' })
  .trim()
  .min(1, 'Identifiant requis.');

export const rawDtoIdSchema = z
  .union([
    z.string().trim().min(1, 'Identifiant DTO requis.'),
    z.number().finite().nonnegative(),
  ])
  .transform((value) => String(value));

export const optionalIdSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return val;
}, idSchema.optional());

export const nullableIdSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return val;
}, idSchema.nullable());

export const currencyCodeSchema = z.enum(['XOF', 'EUR', 'USD'], {
  message: 'La devise sélectionnée n’est pas prise en charge (XOF, EUR ou USD).',
});

export const spaceKindSchema = z.enum(['PERSONAL', 'BUSINESS'], {
  message: 'Type d’espace invalide.',
});

export const positiveAmountSchema = z
  .number({
    message: 'Veuillez saisir un montant numérique valide.',
  })
  .finite('Le montant saisi est invalide.')
  .gt(0, 'Veuillez saisir un montant strictement positif.')
  .refine(hasAtMostTwoDecimals, {
    message: 'Le montant ne peut pas dépasser 2 décimales.',
  });

export const nonNegativeAmountSchema = z
  .number({
    message: 'Veuillez saisir un montant numérique valide.',
  })
  .finite('Le montant saisi est invalide.')
  .gte(0, 'Le montant doit être positif ou nul.')
  .refine(hasAtMostTwoDecimals, {
    message: 'Le montant ne peut pas dépasser 2 décimales.',
  });

export const positiveAmountInputSchema = z.preprocess(
  parseNumericInput,
  positiveAmountSchema
);

export const nonNegativeAmountInputSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return 0;
  if (typeof val === 'string' && val.trim() === '') return 0;
  return parseNumericInput(val);
}, nonNegativeAmountSchema);

/**
 * Taux de change multidevises : autorise plus de 2 décimales
 * (ex. parité fixe 1 EUR = 655.957 XOF ou inverse 0.001524).
 */
export const exchangeRateSchema = z
  .number({
    message: 'Veuillez saisir un taux de change numérique valide.',
  })
  .finite('Le taux de change saisi est invalide.')
  .gt(0, 'Veuillez saisir un taux de change strictement positif.');

export const exchangeRateInputSchema = z.preprocess(
  parseNumericInput,
  exchangeRateSchema
);

export const dateInputSchema = z
  .string({ message: 'Date requise.' })
  .trim()
  .min(1, 'Veuillez saisir une date valide.')
  .refine(isValidDateOrIsoString, {
    message: 'La date saisie est invalide.',
  });

export const optionalDateInputSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string' && val.trim() === '') return undefined;
  return val;
}, dateInputSchema.optional());

export const requiredTrimmedString = (
  requiredMessage: string,
  maxLength = 160
) =>
  z
    .string({ message: requiredMessage })
    .trim()
    .min(1, requiredMessage)
    .max(maxLength, `Ce champ ne peut pas dépasser ${maxLength} caractères.`);

export const optionalTrimmedString = (maxLength = 240) =>
  z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return val;
  }, z.string().max(maxLength, `Ce champ ne peut pas dépasser ${maxLength} caractères.`).optional());

export const nullableTrimmedString = (maxLength = 240) =>
  z.preprocess((val) => {
    if (val === undefined || val === null) return null;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return val;
  }, z.string().max(maxLength, `Ce champ ne peut pas dépasser ${maxLength} caractères.`).nullable());

export const optionalEmailSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return val;
}, z.string().email('Veuillez saisir une adresse e-mail valide.').optional());

const BURKINA_PHONE_DIGITS_REGEX = /^(?:(?:\+|00)226)?\d{8}$/;

export const burkinaPhoneSchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return val;
  },
  z
    .string()
    .refine(
      (raw) => {
        const compact = raw.replace(/[\s.-]/g, '');
        return BURKINA_PHONE_DIGITS_REGEX.test(compact);
      },
      {
        message:
          'Numéro invalide (format attendu : 8 chiffres ou +226 XX XX XX XX).',
      }
    )
    .optional()
);

/* ---------- Helper de validation centralisé ---------- */

export function validateWithZod<
  TSchema extends z.ZodTypeAny,
  TField extends string = string,
>(
  schema: TSchema,
  input: unknown
): FormValidationOutcome<z.output<TSchema>, TField> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return {
      ok: true,
      data: parsed.data,
      fieldErrors: {},
    };
  }

  const fieldErrors: ValidationFieldErrors<TField> = {};
  let firstMessage = 'Veuillez vérifier les informations saisies.';

  for (const issue of parsed.error.issues) {
    if (firstMessage === 'Veuillez vérifier les informations saisies.') {
      firstMessage = issue.message;
    }
    const key = issue.path[0];
    if (typeof key === 'string' && !(key in fieldErrors)) {
      fieldErrors[key as TField] = issue.message;
    }
  }

  return {
    ok: false,
    message: firstMessage,
    fieldErrors,
  };
}

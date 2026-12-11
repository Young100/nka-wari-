import { z } from 'zod';
import {
  idSchema,
  nullableTrimmedString,
  optionalTrimmedString,
  requiredTrimmedString,
} from './common.schema.ts';
import {
  isValidActivityCode,
  normalizeActivityCode,
} from '../utils/references.ts';

/**
 * Schémas Zod pour les espaces personnels, espaces professionnels et activités.
 * Note : aucun format regex arbitraire n'est imposé sur IFU / RCCM afin de ne pas
 * bloquer de cas réels tant que les règles produit/backend ne sont pas figées.
 */

export const createPersonalSpaceSchema = z.object({
  label: optionalTrimmedString(120),
});

export const createBusinessSpaceSchema = z.object({
  name: requiredTrimmedString('Veuillez saisir le nom de votre entreprise.', 120),
  legalForm: requiredTrimmedString('Veuillez sélectionner une forme juridique.', 80),
  ifuNumber: nullableTrimmedString(60),
  rccmNumber: nullableTrimmedString(60),
  activityName: requiredTrimmedString(
    'Veuillez saisir le nom de la première activité.',
    120
  ),
  sector: requiredTrimmedString('Veuillez saisir le secteur initial.', 120),
});

export const createActivityFormSchema = z.object({
  code: optionalTrimmedString(24)
    .transform((val) => (val ? normalizeActivityCode(val) : undefined))
    .refine((val) => val === undefined || isValidActivityCode(val), {
      message:
        'Code activité invalide : utilisez 2 à 16 caractères alphanumériques majuscules et tirets (ex. ACT-01, ACT-SOL).',
    }),
  name: requiredTrimmedString('Veuillez saisir le nom de l’activité.', 120),
  sector: requiredTrimmedString('Veuillez saisir le secteur d’activité.', 120),
});

export const createActivitySchema = createActivityFormSchema.extend({
  businessSpaceId: idSchema,
});

export type CreatePersonalSpaceFormValues = z.input<typeof createPersonalSpaceSchema>;
export type CreateBusinessSpaceFormValues = z.input<typeof createBusinessSpaceSchema>;
export type CreateActivityFormValues = z.input<typeof createActivityFormSchema>;

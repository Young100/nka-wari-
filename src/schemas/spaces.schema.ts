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

export const BUSINESS_LEGAL_FORMS = [
  'Entreprise Individuelle',
  'SARL',
  'SA',
  'Association / ONG',
] as const;

export const BUSINESS_SECTORS = [
  'Agriculture, pêche & foresterie',
  'Élevage & activités animales',
  'Agroalimentaire & transformation',
  'Commerce & distribution',
  'Artisanat & métiers',
  'Industrie & fabrication',
  'Bâtiment, travaux publics & immobilier',
  'Transport, logistique & livraison',
  'Restauration & métiers de bouche',
  'Hôtellerie, tourisme & loisirs',
  'Santé & action sociale',
  'Éducation & formation',
  'Services professionnels & conseil',
  'Services administratifs & nettoyage',
  'Informatique, numérique & télécommunications',
  'Banque, assurance & services financiers',
  'Médias, communication & création',
  'Énergie, eau & environnement',
  'Culture, sport & divertissement',
  'Autre — saisir manuellement',
] as const;

export const CUSTOM_BUSINESS_SECTOR = 'Autre — saisir manuellement';
export const DEFAULT_BUSINESS_SECTOR = 'Commerce & distribution';

export const ACTIVITY_CODE_VALIDATION_MESSAGE =
  'Code activité invalide : utilisez 2 à 16 caractères alphanumériques majuscules et tirets (ex. ACT-01, ACT-SOL), sans tiret aux extrémités ni valeurs réservées (ACT-0, ACT-00, ACT-000, ACT-1 à ACT-9).';

const optionalNormalizedActivityCodeSchema = optionalTrimmedString(64)
  .transform((val) => (val ? normalizeActivityCode(val) : undefined))
  .refine((val) => val === undefined || isValidActivityCode(val), {
    message: ACTIVITY_CODE_VALIDATION_MESSAGE,
  });

const defaultedTrimmedString = (defaultValue: string, maxLength = 120) =>
  optionalTrimmedString(maxLength).transform((val) => val ?? defaultValue);

export const createPersonalSpaceSchema = z.object({
  label: optionalTrimmedString(120),
});

export const createBusinessSpaceSchema = z.object({
  requestId: z.string().uuid('Identifiant de requête invalide.').optional(),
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

export const createBusinessSpaceRequestSchema = z.object({
  name: requiredTrimmedString('Le nom de l’espace professionnel est requis.', 120),
  legalForm: defaultedTrimmedString('Entreprise Individuelle', 80),
  ifuNumber: nullableTrimmedString(60),
  rccmNumber: nullableTrimmedString(60),
  activityName: defaultedTrimmedString('Activité principale', 120),
  sector: defaultedTrimmedString('Services & Commerce', 120),
});

export const createActivityFormSchema = z.object({
  code: optionalNormalizedActivityCodeSchema,
  name: requiredTrimmedString('Veuillez saisir le nom de l’activité.', 120),
  sector: requiredTrimmedString('Veuillez saisir le secteur d’activité.', 120),
});

export const createActivityRequestSchema = z.object({
  code: optionalNormalizedActivityCodeSchema,
  name: requiredTrimmedString('Le nom de l’activité est requis.', 120),
  sector: defaultedTrimmedString('Activité commerciale', 120),
});

export const createActivitySchema = createActivityFormSchema.extend({
  businessSpaceId: idSchema,
});

export type CreatePersonalSpaceFormValues = z.input<typeof createPersonalSpaceSchema>;
export type CreateBusinessSpaceFormValues = z.input<typeof createBusinessSpaceSchema>;
export type CreateActivityFormValues = z.input<typeof createActivityFormSchema>;
export type CreateBusinessSpaceRequestPayload = z.output<
  typeof createBusinessSpaceRequestSchema
>;
export type CreateActivityRequestPayload = z.output<
  typeof createActivityRequestSchema
>;

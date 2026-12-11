import { z } from 'zod';
import {
  burkinaPhoneSchema,
  dateInputSchema,
  idSchema,
  nonNegativeAmountInputSchema,
  optionalEmailSchema,
  optionalTrimmedString,
  positiveAmountInputSchema,
  requiredTrimmedString,
} from './common.schema.ts';
import { transactionChannelSchema } from './transactions.schema.ts';

export const budgetFormSchema = z.object({
  name: requiredTrimmedString('Veuillez saisir un nom pour ce budget.', 120),
  category: requiredTrimmedString('Veuillez sélectionner une catégorie.', 100),
  allocated: positiveAmountInputSchema,
  periodKind: z.enum(['Semaine', 'Mois', 'Année']),
  rollover: z.boolean(),
  alertThresholds: z.array(z.union([z.literal(50), z.literal(80), z.literal(100), z.literal('OVER')])),
});

export const savingsGoalFormSchema = z
  .object({
    title: requiredTrimmedString(
      'Veuillez saisir un nom pour votre objectif d’épargne.',
      120
    ),
    mode: z.enum(['VIRTUAL_ENVELOPE', 'LINKED_ACCOUNT']),
    targetAmount: positiveAmountInputSchema,
    targetDate: dateInputSchema,
    linkedAccountId: optionalTrimmedString(120),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'LINKED_ACCOUNT' && !data.linkedAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['linkedAccountId'],
        message:
          'Aucun compte disponible à associer. Créez d’abord un compte ou utilisez une enveloppe virtuelle.',
      });
    }
  });

export const savingsContributionFormSchema = z.object({
  goalId: idSchema,
  amount: positiveAmountInputSchema,
  note: optionalTrimmedString(160),
});

export const contactFormSchema = z
  .object({
    businessSpaceId: idSchema,
    activityId: idSchema,
    contactKind: z.enum(['PARTICULIER', 'ENTREPRISE']),
    type: z.enum(['CLIENT', 'PROSPECT']),
    name: optionalTrimmedString(120),
    companyName: optionalTrimmedString(140),
    city: optionalTrimmedString(80),
    phone: burkinaPhoneSchema,
    email: optionalEmailSchema,
    notes: optionalTrimmedString(400),
  })
  .superRefine((data, ctx) => {
    if (data.contactKind === 'ENTREPRISE' && !data.companyName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['companyName'],
        message: 'Veuillez saisir la raison sociale de l’entreprise.',
      });
    }
    if (data.contactKind === 'PARTICULIER' && !data.name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['name'],
        message: 'Veuillez saisir le nom complet du contact.',
      });
    }
  });

export const quoteLineFormSchema = z.object({
  id: idSchema,
  description: requiredTrimmedString(
    'Veuillez renseigner la désignation de chaque ligne du devis.',
    180
  ),
  quantity: z.number().finite().int('La quantité doit être entière.').min(1, 'Quantité minimale : 1.'),
  unitPrice: z.number().finite().gte(0, 'Le prix unitaire ne peut pas être négatif.'),
});

const quoteBaseFormSchema = z.object({
  businessSpaceId: idSchema,
  activityId: idSchema,
  clientName: requiredTrimmedString('Veuillez saisir ou sélectionner un client.', 140),
  validUntil: dateInputSchema,
  lines: z.array(quoteLineFormSchema).min(1, 'Ajoutez au moins une ligne au devis.'),
  paymentConditions: optionalTrimmedString(400),
});

export const quoteStep1FormSchema = quoteBaseFormSchema.pick({
  clientName: true,
  validUntil: true,
});

export const quoteFormSchema = quoteBaseFormSchema.superRefine((data, ctx) => {
  const total = data.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  if (!Number.isFinite(total) || total <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lines'],
      message: 'Le montant total du devis doit être strictement positif.',
    });
  }
});

export const businessPaymentFormSchema = z.object({
  invoiceRef: requiredTrimmedString(
    'Aucune facture disponible pour enregistrer un encaissement.',
    80
  ),
  amount: positiveAmountInputSchema,
  fees: nonNegativeAmountInputSchema,
  method: requiredTrimmedString('Veuillez choisir un moyen de paiement.', 80),
  destinationAccount: requiredTrimmedString(
    'Veuillez sélectionner un compte destinataire actif.',
    120
  ),
  status: z.enum(['Confirmé', 'En attente']),
});

export const businessExpenseFormSchema = z.object({
  label: requiredTrimmedString('Veuillez saisir le libellé de la dépense.', 180),
  vendor: optionalTrimmedString(140),
  category: requiredTrimmedString('Veuillez sélectionner une catégorie.', 100),
  amount: positiveAmountInputSchema,
  stage: z.enum(['Payée', 'Dette fournisseur', 'Engagée']),
  channel: transactionChannelSchema,
});

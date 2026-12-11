import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  integer,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Utilisateurs authentifiés via Firebase Auth
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name'),
  defaultCurrency: text('default_currency').notNull().default('XOF'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Un utilisateur peut posséder au maximum 1 espace personnel
export const personalSpaces = pgTable(
  'personal_spaces',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull()
      .unique(),
    label: text('label').notNull().default('Mon Espace Personnel'),
    primaryCurrency: text('primary_currency').notNull().default('XOF'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique('uq_personal_spaces_id_user').on(table.id, table.userId)]
);

// Un utilisateur peut posséder plusieurs espaces professionnels
export const businessSpaces = pgTable(
  'business_spaces',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    name: text('name').notNull(),
    legalForm: text('legal_form').notNull().default('SARL'),
    ifuNumber: text('ifu_number'),
    rccmNumber: text('rccm_number'),
    primaryCurrency: text('primary_currency').notNull().default('XOF'),
    countryCode: text('country_code').notNull().default('BF'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique('uq_business_spaces_id_user').on(table.id, table.userId)]
);

// Chaque espace professionnel peut contenir plusieurs activités avec séparation stricte
export const activities = pgTable(
  'activities',
  {
    id: serial('id').primaryKey(),
    businessSpaceId: integer('business_space_id')
      .references(() => businessSpaces.id, { onDelete: 'cascade' })
      .notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    sector: text('sector').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('uq_activities_id_business_space').on(table.id, table.businessSpaceId),
    uniqueIndex('uq_activities_business_space_code_norm').on(
      table.businessSpaceId,
      sql`pg_catalog.upper(pg_catalog.btrim(${table.code}))`
    ),
  ]
);

// Comptes financiers (Caisse, Banque, Mobile Money manuel) - solde calculé, jamais flottant
export const financialAccounts = pgTable(
  'financial_accounts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    spaceType: text('space_type').notNull(), // 'PERSONAL' | 'BUSINESS'
    // Phase 1 A2.2b-1 : nullable de transition ; Phase 2 : NOT NULL (= personal_space_id | business_space_id)
    scopeId: integer('scope_id'),
    personalSpaceId: integer('personal_space_id').references(() => personalSpaces.id, {
      onDelete: 'restrict',
    }),
    businessSpaceId: integer('business_space_id').references(() => businessSpaces.id, {
      onDelete: 'restrict',
    }),
    activityId: integer('activity_id').references(() => activities.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    accountKind: text('account_kind').notNull(), // 'CASH' | 'BANK' | 'MOBILE_MONEY_MANUAL' | 'SAVINGS'
    providerName: text('provider_name'), // ex: Orange Money, Moov Money, Coris Bank (saisie manuelle)
    currency: text('currency').notNull().default('XOF'),
    isArchived: boolean('is_archived').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('uq_financial_accounts_id_user').on(table.id, table.userId),
    unique('uq_financial_accounts_id_user_space_scope').on(
      table.id,
      table.userId,
      table.spaceType,
      table.scopeId
    ),
  ]
);

// Compteurs atomiques de références documentaires (NW, TRF, ACT) — A2.2b-1
export const documentCounters = pgTable(
  'document_counters',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    spaceType: text('space_type').notNull(), // 'PERSONAL' | 'BUSINESS'
    scopeId: integer('scope_id').notNull(),
    personalSpaceId: integer('personal_space_id').references(() => personalSpaces.id, {
      onDelete: 'restrict',
    }),
    businessSpaceId: integer('business_space_id').references(() => businessSpaces.id, {
      onDelete: 'restrict',
    }),
    docType: text('doc_type').notNull(), // 'NW' | 'TRF' | 'ACT'
    year: integer('year').notNull(), // 2000..9999 pour NW/TRF, 0 pour ACT
    lastValue: integer('last_value').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('uq_document_counters_scope').on(
      table.userId,
      table.spaceType,
      table.scopeId,
      table.docType,
      table.year
    ),
  ]
);

// Registre maître des transferts mono-devise (Modèle A) — A2.2b-1
export const transfers = pgTable(
  'transfers',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    sourceSpaceType: text('source_space_type').notNull(), // 'PERSONAL' | 'BUSINESS'
    sourceScopeId: integer('source_scope_id').notNull(),
    sourcePersonalSpaceId: integer('source_personal_space_id').references(
      () => personalSpaces.id,
      { onDelete: 'restrict' }
    ),
    sourceBusinessSpaceId: integer('source_business_space_id').references(
      () => businessSpaces.id,
      { onDelete: 'restrict' }
    ),
    sourceAccountId: integer('source_account_id')
      .references(() => financialAccounts.id, { onDelete: 'restrict' })
      .notNull(),
    targetAccountId: integer('target_account_id')
      .references(() => financialAccounts.id, { onDelete: 'restrict' })
      .notNull(),
    transferGroupId: uuid('transfer_group_id').notNull(),
    referenceCode: text('reference_code').notNull(), // TRF-YYYY-NNNNNN
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    currency: text('currency').notNull(),
    label: text('label').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('uq_transfers_transfer_group_id').on(table.transferGroupId),
    unique('uq_transfers_id_group_user').on(
      table.id,
      table.transferGroupId,
      table.userId
    ),
    unique('uq_transfers_scope_reference_code').on(
      table.userId,
      table.sourceSpaceType,
      table.sourceScopeId,
      table.referenceCode
    ),
  ]
);

// Écritures financières immuables une fois validées (montants en NUMERIC(18,2), jamais FLOAT)
export const transactions = pgTable(
  'transactions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    accountId: integer('account_id')
      .references(() => financialAccounts.id, { onDelete: 'restrict' })
      .notNull(),
    spaceType: text('space_type').notNull(), // 'PERSONAL' | 'BUSINESS'
    // Phase 1 A2.2b-1 : nullable de transition ; Phase 2 : NOT NULL
    scopeId: integer('scope_id'),
    // Nullable même en Phase 2 (NULL pour space_type = 'BUSINESS')
    personalSpaceId: integer('personal_space_id').references(() => personalSpaces.id, {
      onDelete: 'restrict',
    }),
    businessSpaceId: integer('business_space_id').references(() => businessSpaces.id, {
      onDelete: 'restrict',
    }),
    activityId: integer('activity_id').references(() => activities.id, {
      onDelete: 'restrict',
    }),
    direction: text('direction').notNull(), // 'CREDIT' | 'DEBIT'
    entryKind: text('entry_kind').notNull(), // 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'COMPENSATION' | 'OPENING_BALANCE'
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('XOF'),
    category: text('category').notNull(),
    label: text('label').notNull(),
    channel: text('channel').notNull().default('MANUAL'), // 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY_MANUAL' | 'MANUAL'
    status: text('status').notNull().default('VALIDATED'), // 'DRAFT' | 'VALIDATED'
    // Phase 1 A2.2b-1 : nullable de transition ; Phase 2 : NOT NULL (format NW-YYYY-NNNNNN)
    referenceCode: text('reference_code'),
    // Nullable hors écritures TRANSFER même en Phase 2
    transferId: integer('transfer_id').references(() => transfers.id, {
      onDelete: 'restrict',
    }),
    transferGroupId: uuid('transfer_group_id'), // Lie les 2 écritures d'un transfert
    reversalOfId: integer('reversal_of_id'), // Référence l'écriture compensée
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('uq_transactions_id_user').on(table.id, table.userId),
    uniqueIndex('uq_transactions_reversal_of_id')
      .on(table.reversalOfId)
      .where(sql`${table.reversalOfId} IS NOT NULL`),
    uniqueIndex('uq_transactions_scope_reference_code')
      .on(
        table.userId,
        table.spaceType,
        table.scopeId,
        table.referenceCode
      )
      .where(sql`${table.referenceCode} IS NOT NULL`),
    uniqueIndex('uq_transactions_transfer_group_direction')
      .on(table.transferGroupId, table.direction)
      .where(sql`${table.transferGroupId} IS NOT NULL`),
  ]
);

// Relations Drizzle
export const usersRelations = relations(users, ({ one, many }) => ({
  personalSpace: one(personalSpaces, {
    fields: [users.id],
    references: [personalSpaces.userId],
  }),
  businessSpaces: many(businessSpaces),
  accounts: many(financialAccounts),
  documentCounters: many(documentCounters),
  transfers: many(transfers),
  transactions: many(transactions),
}));

export const personalSpacesRelations = relations(personalSpaces, ({ one, many }) => ({
  owner: one(users, {
    fields: [personalSpaces.userId],
    references: [users.id],
  }),
  accounts: many(financialAccounts),
  documentCounters: many(documentCounters),
  transactions: many(transactions),
}));

export const businessSpacesRelations = relations(businessSpaces, ({ one, many }) => ({
  owner: one(users, {
    fields: [businessSpaces.userId],
    references: [users.id],
  }),
  activities: many(activities),
  accounts: many(financialAccounts),
  documentCounters: many(documentCounters),
  transactions: many(transactions),
}));

export const activitiesRelations = relations(activities, ({ one, many }) => ({
  businessSpace: one(businessSpaces, {
    fields: [activities.businessSpaceId],
    references: [businessSpaces.id],
  }),
  accounts: many(financialAccounts),
  transactions: many(transactions),
}));

export const financialAccountsRelations = relations(financialAccounts, ({ one, many }) => ({
  user: one(users, {
    fields: [financialAccounts.userId],
    references: [users.id],
  }),
  personalSpace: one(personalSpaces, {
    fields: [financialAccounts.personalSpaceId],
    references: [personalSpaces.id],
  }),
  businessSpace: one(businessSpaces, {
    fields: [financialAccounts.businessSpaceId],
    references: [businessSpaces.id],
  }),
  activity: one(activities, {
    fields: [financialAccounts.activityId],
    references: [activities.id],
  }),
  transactions: many(transactions),
}));

export const documentCountersRelations = relations(documentCounters, ({ one }) => ({
  user: one(users, {
    fields: [documentCounters.userId],
    references: [users.id],
  }),
  personalSpace: one(personalSpaces, {
    fields: [documentCounters.personalSpaceId],
    references: [personalSpaces.id],
  }),
  businessSpace: one(businessSpaces, {
    fields: [documentCounters.businessSpaceId],
    references: [businessSpaces.id],
  }),
}));

export const transfersRelations = relations(transfers, ({ one, many }) => ({
  user: one(users, {
    fields: [transfers.userId],
    references: [users.id],
  }),
  sourceAccount: one(financialAccounts, {
    fields: [transfers.sourceAccountId],
    references: [financialAccounts.id],
  }),
  targetAccount: one(financialAccounts, {
    fields: [transfers.targetAccountId],
    references: [financialAccounts.id],
  }),
  transactions: many(transactions),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  account: one(financialAccounts, {
    fields: [transactions.accountId],
    references: [financialAccounts.id],
  }),
  personalSpace: one(personalSpaces, {
    fields: [transactions.personalSpaceId],
    references: [personalSpaces.id],
  }),
  businessSpace: one(businessSpaces, {
    fields: [transactions.businessSpaceId],
    references: [businessSpaces.id],
  }),
  activity: one(activities, {
    fields: [transactions.activityId],
    references: [activities.id],
  }),
  transfer: one(transfers, {
    fields: [transactions.transferId],
    references: [transfers.id],
  }),
}));

// Projections explicites des colonnes existantes avant déploiement SQL Phase 1 A2.2b-1
export const PRE_PHASE1_FINANCIAL_ACCOUNT_COLUMNS = {
  id: financialAccounts.id,
  userId: financialAccounts.userId,
  spaceType: financialAccounts.spaceType,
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

export const PRE_PHASE1_TRANSACTION_COLUMNS = {
  id: transactions.id,
  userId: transactions.userId,
  accountId: transactions.accountId,
  spaceType: transactions.spaceType,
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
  transferGroupId: transactions.transferGroupId,
  reversalOfId: transactions.reversalOfId,
  occurredAt: transactions.occurredAt,
  createdAt: transactions.createdAt,
};

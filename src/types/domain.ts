import type {
  AccountKind,
  Activity,
  BusinessSpace,
  CurrencyCode,
  EntryKind,
  FinancialAccount,
  PersonalSpace,
  SpaceKind,
  TransactionChannel,
  TransactionDirection,
  TransactionEntry,
  TransactionStatus,
} from '../shared/types.ts';

/**
 * Types métier / Domain
 * Représentent les entités et agrégats manipulés par la logique métier,
 * strictement indépendants des libellés d'affichage français et du formatage visuel.
 */

export type EntityId = string;
export type IsoTimestamp = string;
export type MoneyAmount = number;
export type AccountStatus = 'ACTIF' | 'ARCHIVÉ';

export type {
  AccountKind,
  Activity,
  BusinessSpace,
  CurrencyCode,
  EntryKind,
  FinancialAccount,
  PersonalSpace,
  SpaceKind,
  TransactionChannel,
  TransactionDirection,
  TransactionEntry,
  TransactionStatus,
};

export interface CurrencyBalanceSummary {
  currency: CurrencyCode;
  total: MoneyAmount;
}

export interface AccountRelationalRefs {
  spaceType: SpaceKind;
  businessSpaceId: EntityId | null;
  activityId: EntityId | null;
}

export interface TransactionRelationalRefs {
  accountId: EntityId;
  businessSpaceId: EntityId | null;
  activityId: EntityId | null;
  transferGroupId: EntityId | null;
  reversalOfId: EntityId | null;
}

export interface WorkspaceOverviewDomain {
  personalSpace: PersonalSpace | null;
  businessSpaces: BusinessSpace[];
  accounts: FinancialAccount[];
  currencyTotalsBySpace: {
    personal: CurrencyBalanceSummary[];
    business: CurrencyBalanceSummary[];
  };
}

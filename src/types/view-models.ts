import type {
  AccountRelationalRefs,
  CurrencyCode,
  FinancialAccount,
  MoneyAmount,
  SpaceKind,
  TransactionEntry,
  TransactionRelationalRefs,
} from './domain.ts';

/**
 * Types d'affichage / ViewModels
 * Regroupent les informations prêtes pour l'interface utilisateur :
 * libellés traduits en français, montants formatés, dates lisibles et erreurs de formulaire.
 */

export interface CurrencyTotalViewModel {
  currency: CurrencyCode;
  total: MoneyAmount;
  formatted: string;
}

export interface SpaceSummaryViewModel {
  id: string;
  kind: SpaceKind;
  displayName: string;
  currency: CurrencyCode;
  badgeLabel: string;
}

export interface AccountDisplayMeta {
  kindLabel: string;
  providerDisplayLabel: string;
  statusLabel: string;
}

export interface AccountDetailViewModel {
  account: FinancialAccount;
  meta: AccountDisplayMeta;
  formattedBalance: string;
  relationalRefs: AccountRelationalRefs;
}

export interface TransactionDisplayMeta {
  directionLabel: string;
  entryKindLabel: string;
  channelLabel: string;
  statusLabel: string;
  formattedAmount: string;
  signedDisplayAmount: string;
  occurredAtLabel: string;
}

export interface TransactionDetailViewModel {
  transaction: TransactionEntry;
  meta: TransactionDisplayMeta;
  relationalRefs: TransactionRelationalRefs;
}

export type ValidationFieldErrors<TField extends string = string> = Partial<
  Record<TField, string>
>;

export type FormValidationOutcome<TData, TField extends string = string> =
  | {
      ok: true;
      data: TData;
      fieldErrors: ValidationFieldErrors<TField>;
    }
  | {
      ok: false;
      message: string;
      fieldErrors: ValidationFieldErrors<TField>;
    };

// Alias de compatibilité pour les modules existants
export type CurrencyTotal = CurrencyTotalViewModel;
export type SpaceSummaryMeta = SpaceSummaryViewModel;
export type AccountDetailView = AccountDetailViewModel;
export type TransactionDetailView = TransactionDetailViewModel;

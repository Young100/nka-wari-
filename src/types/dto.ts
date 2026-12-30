/**
 * Types techniques / DTO (Data Transfer Objects)
 * Représentent fidèlement les données échangées avec les endpoints backend Express,
 * en distinguant identifiants, clés étrangères, dates ISO, montants bruts, devises,
 * énumérations techniques et champs nullables/facultatifs.
 */

export type EntityIdDto = string | number;
export type ForeignKeyDto = string | number | null | undefined;
export type IsoDateStringDto = string;
export type RawAmountDto = number | string;

export type CurrencyCodeDto = 'XOF' | 'EUR' | 'USD';
export type SpaceKindDto = 'PERSONAL' | 'BUSINESS';
export type AccountKindDto =
  | 'CASH'
  | 'BANK'
  | 'ORANGE_MONEY'
  | 'MOOV_MONEY'
  | 'TELECEL_MONEY'
  | 'WAVE'
  | 'MOBILE_MONEY_MANUAL'
  | 'SAVINGS';
export type AccountStatusDto = 'ACTIF' | 'ARCHIVÉ';

export type TransactionDirectionDto = 'CREDIT' | 'DEBIT';
export type EntryKindDto =
  | 'INCOME'
  | 'EXPENSE'
  | 'TRANSFER'
  | 'OPENING_BALANCE'
  | 'ADJUSTMENT'
  | 'COMPENSATION';
export type TransactionChannelDto =
  | 'CASH'
  | 'BANK_TRANSFER'
  | 'MOBILE_MONEY_MANUAL'
  | 'CARD'
  | 'MANUAL';
export type TransactionStatusDto = 'DRAFT' | 'VALIDATED';

/* ---------- DTOs entrants (Réponses brutes du backend) ---------- */

export interface RawApiUserDto {
  id: EntityIdDto;
  email?: string | null;
  fullName?: string | null;
  defaultCurrency?: string | null;
}

export interface RawApiPersonalSpaceDto {
  id: EntityIdDto;
  label?: string | null;
  primaryCurrency?: string | null;
}

export interface RawApiActivityDto {
  id: EntityIdDto;
  businessSpaceId: EntityIdDto;
  code?: string | null;
  name?: string | null;
  sector?: string | null;
  isActive?: boolean | null;
}

export interface RawApiBusinessSpaceDto {
  id: EntityIdDto;
  name?: string | null;
  legalForm?: string | null;
  ifuNumber?: string | null;
  rccmNumber?: string | null;
  primaryCurrency?: string | null;
  countryCode?: string | null;
  activities?: RawApiActivityDto[] | null;
}

export interface RawApiAccountDto {
  id: EntityIdDto;
  spaceType?: string | null;
  businessSpaceId?: ForeignKeyDto;
  activityId?: ForeignKeyDto;
  name?: string | null;
  accountKind?: string | null;
  providerName?: string | null;
  currency?: string | null;
  computedBalance?: RawAmountDto | null;
  status?: string | null;
}

export interface RawApiOverviewResponseDto {
  user?: RawApiUserDto | null;
  personalSpace?: RawApiPersonalSpaceDto | null;
  businessSpaces?: RawApiBusinessSpaceDto[] | null;
  accounts?: RawApiAccountDto[] | null;
}

export interface RawApiTransactionDto {
  id: EntityIdDto;
  referenceCode?: string | null;
  accountId: EntityIdDto;
  accountName?: string | null;
  spaceType?: string | null;
  businessSpaceId?: ForeignKeyDto;
  activityId?: ForeignKeyDto;
  direction?: string | null;
  entryKind?: string | null;
  amount: RawAmountDto;
  currency?: string | null;
  category?: string | null;
  label?: string | null;
  channel?: string | null;
  status?: string | null;
  origin?: string | null;
  reconciled?: boolean | null;
  attachmentName?: string | null;
  transferGroupId?: string | null;
  reversalOfId?: ForeignKeyDto;
  occurredAt?: IsoDateStringDto | null;
}

export interface RawApiTransferResultDto {
  transferGroupId: string;
  entriesCount: number;
  transferReference?: string | null;
  debitReferenceCode?: string | null;
  creditReferenceCode?: string | null;
}

export interface TransferExecutionResult extends RawApiTransferResultDto {
  balancesSynced?: boolean;
  sourceBalanceAfter?: number | null;
  targetBalanceAfter?: number | null;
}

export interface RawApiCompensationResultDto {
  id: string;
  reversalOfId: string;
}

/* ---------- DTOs sortants (Payloads envoyés aux endpoints / commandes) ---------- */

export interface CreatePersonalSpaceDto {
  label?: string;
}

export interface CreateBusinessSpaceDto {
  name: string;
  legalForm: string;
  ifuNumber?: string | null;
  rccmNumber?: string | null;
  activityName: string;
  sector: string;
  requestId?: string;
}

export interface CreateActivityDto {
  businessSpaceId: string;
  code?: string;
  name: string;
  sector: string;
}

export interface CreateAccountDto {
  name: string;
  accountKind: AccountKindDto;
  providerName?: string | null;
  currency: CurrencyCodeDto;
  openingBalance: number;
  spaceType: SpaceKindDto;
  personalSpaceId?: string | null;
  businessSpaceId?: string | null;
  activityId?: string | null;
}

export interface UpdateAccountDto {
  accountId: string;
  name?: string;
  providerName?: string | null;
}

export interface CreateTransactionDto {
  accountId: string;
  direction: TransactionDirectionDto;
  amount: number;
  category: string;
  label: string;
  channel: TransactionChannelDto;
  occurredAt?: IsoDateStringDto;
  attachmentName?: string;
  idempotencyKey?: string;
}

export type TransferScopeDto = 'INTERNAL' | 'INTER_SPACE';

export interface CreateTransferDto {
  sourceAccountId: string;
  targetAccountId: string;
  amount: number;
  label: string;
  transferGroupId: string;
  occurredAt: IsoDateStringDto;
  transferScope?: TransferScopeDto;
  sourceAmount?: number;
  targetAmount?: number;
  sourceCurrency?: CurrencyCodeDto;
  targetCurrency?: CurrencyCodeDto;
  exchangeRate?: number;
  fees?: number;
}

export interface CreateCompensationDto {
  originalTransactionId: string;
}

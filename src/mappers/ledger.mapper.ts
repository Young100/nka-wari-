import type {
  EntryKind,
  TransactionChannel,
  TransactionDirection,
  TransactionEntry,
  TransactionStatus,
} from '../types/domain.ts';
import type { RawApiTransactionDto } from '../types/dto.ts';
import type {
  TransactionDetailViewModel,
  TransactionDisplayMeta,
} from '../types/view-models.ts';
import {
  formatChannelLabel,
  formatMoney,
  formatShortDate,
} from '../utils/format.ts';
import {
  normalizeCurrencyCode,
  normalizeNumericAmount,
  normalizeOptionalRefId,
  normalizeSpaceKind,
} from './accounts.mapper.ts';

const VALID_ENTRY_KINDS: ReadonlySet<EntryKind> = new Set([
  'INCOME',
  'EXPENSE',
  'TRANSFER',
  'OPENING_BALANCE',
  'ADJUSTMENT',
  'COMPENSATION',
]);

const VALID_CHANNELS: ReadonlySet<TransactionChannel> = new Set([
  'CASH',
  'BANK_TRANSFER',
  'MOBILE_MONEY_MANUAL',
  'CARD',
  'MANUAL',
]);

export function normalizeDirection(raw?: string | null): TransactionDirection {
  return raw === 'CREDIT' ? 'CREDIT' : 'DEBIT';
}

export function normalizeEntryKind(
  raw: string | null | undefined,
  direction: TransactionDirection
): EntryKind {
  if (typeof raw === 'string' && VALID_ENTRY_KINDS.has(raw as EntryKind)) {
    return raw as EntryKind;
  }
  return direction === 'CREDIT' ? 'INCOME' : 'EXPENSE';
}

export function normalizeChannel(raw?: string | null): TransactionChannel {
  if (typeof raw === 'string' && VALID_CHANNELS.has(raw as TransactionChannel)) {
    return raw as TransactionChannel;
  }
  return 'MANUAL';
}

export function normalizeTransactionStatus(raw?: string | null): TransactionStatus {
  return raw === 'DRAFT' ? 'DRAFT' : 'VALIDATED';
}

export function mapRawTransactionToDomain(
  dto: RawApiTransactionDto
): TransactionEntry {
  const direction = normalizeDirection(dto.direction);
  const amount = Math.abs(normalizeNumericAmount(dto.amount));
  const occurredAt =
    typeof dto.occurredAt === 'string' && dto.occurredAt.trim().length > 0
      ? dto.occurredAt
      : new Date().toISOString();

  return {
    id: String(dto.id),
    referenceCode:
      typeof dto.referenceCode === 'string' && dto.referenceCode.trim().length > 0
        ? dto.referenceCode.trim()
        : undefined,
    accountId: String(dto.accountId),
    accountName:
      typeof dto.accountName === 'string' && dto.accountName.trim().length > 0
        ? dto.accountName.trim()
        : 'Compte',
    spaceType: normalizeSpaceKind(dto.spaceType),
    businessSpaceId: normalizeOptionalRefId(dto.businessSpaceId),
    activityId: normalizeOptionalRefId(dto.activityId),
    direction,
    entryKind: normalizeEntryKind(dto.entryKind, direction),
    amount,
    currency: normalizeCurrencyCode(dto.currency),
    category:
      typeof dto.category === 'string' && dto.category.trim().length > 0
        ? dto.category.trim()
        : 'Opération courante',
    label:
      typeof dto.label === 'string' && dto.label.trim().length > 0
        ? dto.label.trim()
        : 'Écriture sans libellé',
    channel: normalizeChannel(dto.channel),
    status: normalizeTransactionStatus(dto.status),
    origin:
      typeof dto.origin === 'string' && dto.origin.trim().length > 0
        ? dto.origin.trim()
        : undefined,
    reconciled: typeof dto.reconciled === 'boolean' ? dto.reconciled : undefined,
    attachmentName:
      typeof dto.attachmentName === 'string' && dto.attachmentName.trim().length > 0
        ? dto.attachmentName.trim()
        : undefined,
    transferGroupId:
      typeof dto.transferGroupId === 'string' && dto.transferGroupId.trim().length > 0
        ? dto.transferGroupId.trim()
        : null,
    reversalOfId: normalizeOptionalRefId(dto.reversalOfId),
    occurredAt,
  };
}

export function mapRawTransactionsToDomain(
  dtos: RawApiTransactionDto[] | null | undefined
): TransactionEntry[] {
  if (!Array.isArray(dtos)) return [];
  return dtos.map(mapRawTransactionToDomain);
}

export function getTransactionDirectionDisplayLabel(
  direction: TransactionDirection
): string {
  return direction === 'CREDIT' ? 'Entrée (Crédit)' : 'Sortie (Débit)';
}

export function getEntryKindDisplayLabel(kind: EntryKind): string {
  switch (kind) {
    case 'INCOME':
      return 'Recette / Revenu';
    case 'EXPENSE':
      return 'Dépense';
    case 'TRANSFER':
      return 'Transfert interne';
    case 'OPENING_BALANCE':
      return 'Solde initial';
    case 'ADJUSTMENT':
      return 'Ajustement';
    case 'COMPENSATION':
      return 'Écriture compensatoire';
    default:
      return 'Écriture';
  }
}

export function getTransactionStatusDisplayLabel(status: TransactionStatus): string {
  return status === 'DRAFT' ? 'Brouillon' : 'Validée';
}

export function getTransactionDisplayMeta(
  tx: TransactionEntry
): TransactionDisplayMeta {
  const formattedAmount = formatMoney(tx.amount, tx.currency);
  const signedDisplayAmount =
    tx.direction === 'CREDIT' ? `+ ${formattedAmount}` : `- ${formattedAmount}`;

  return {
    directionLabel: getTransactionDirectionDisplayLabel(tx.direction),
    entryKindLabel: getEntryKindDisplayLabel(tx.entryKind),
    channelLabel: formatChannelLabel(tx.channel),
    statusLabel: getTransactionStatusDisplayLabel(tx.status),
    formattedAmount,
    signedDisplayAmount,
    occurredAtLabel: formatShortDate(tx.occurredAt),
  };
}

export function toTransactionDetailView(
  tx: TransactionEntry
): TransactionDetailViewModel {
  return {
    transaction: tx,
    meta: getTransactionDisplayMeta(tx),
    relationalRefs: {
      accountId: tx.accountId,
      businessSpaceId: tx.businessSpaceId ?? null,
      activityId: tx.activityId ?? null,
      transferGroupId: tx.transferGroupId ?? null,
      reversalOfId: tx.reversalOfId ?? null,
    },
  };
}

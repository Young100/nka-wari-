import type {
  AccountKind,
  CurrencyBalanceSummary,
  CurrencyCode,
  FinancialAccount,
  SpaceKind,
} from '../types/domain.ts';
import type { RawApiAccountDto } from '../types/dto.ts';
import type {
  AccountDetailViewModel,
  AccountDisplayMeta,
  CurrencyTotalViewModel,
} from '../types/view-models.ts';
import { formatMoney } from '../utils/format.ts';

const VALID_ACCOUNT_KINDS: ReadonlySet<AccountKind> = new Set([
  'CASH',
  'BANK',
  'ORANGE_MONEY',
  'MOOV_MONEY',
  'TELECEL_MONEY',
  'WAVE',
  'MOBILE_MONEY_MANUAL',
  'SAVINGS',
]);

export function normalizeCurrencyCode(raw?: string | null): CurrencyCode {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (upper === 'EUR' || upper === 'USD' || upper === 'XOF') {
    return upper;
  }
  return 'XOF';
}

export function normalizeSpaceKind(raw?: string | null): SpaceKind {
  return raw === 'BUSINESS' ? 'BUSINESS' : 'PERSONAL';
}

export function normalizeAccountKind(raw?: string | null): AccountKind {
  if (typeof raw === 'string' && VALID_ACCOUNT_KINDS.has(raw as AccountKind)) {
    return raw as AccountKind;
  }
  return 'CASH';
}

export function normalizeNumericAmount(raw: unknown): number {
  const parsed = typeof raw === 'number' ? raw : Number(raw ?? 0);
  if (!Number.isFinite(parsed)) return 0;
  return Number(parsed.toFixed(2));
}

export function normalizeOptionalRefId(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  return str.length > 0 ? str : null;
}

export function mapRawAccountToDomain(dto: RawApiAccountDto): FinancialAccount {
  return {
    id: String(dto.id),
    spaceType: normalizeSpaceKind(dto.spaceType),
    businessSpaceId: normalizeOptionalRefId(dto.businessSpaceId),
    activityId: normalizeOptionalRefId(dto.activityId),
    name:
      typeof dto.name === 'string' && dto.name.trim().length > 0
        ? dto.name.trim()
        : 'Compte sans libellé',
    accountKind: normalizeAccountKind(dto.accountKind),
    providerName:
      typeof dto.providerName === 'string' && dto.providerName.trim().length > 0
        ? dto.providerName.trim()
        : null,
    currency: normalizeCurrencyCode(dto.currency),
    computedBalance: normalizeNumericAmount(dto.computedBalance),
    status: dto.status === 'ARCHIVÉ' ? 'ARCHIVÉ' : 'ACTIF',
  };
}

export function mapRawAccountsToDomain(
  dtos: RawApiAccountDto[] | null | undefined
): FinancialAccount[] {
  if (!Array.isArray(dtos)) return [];
  return dtos.map(mapRawAccountToDomain);
}

export function getAccountKindDisplayLabel(kind: AccountKind): string {
  switch (kind) {
    case 'CASH':
      return 'Espèces / Caisse';
    case 'BANK':
      return 'Compte bancaire';
    case 'ORANGE_MONEY':
      return 'Orange Money';
    case 'MOOV_MONEY':
      return 'Moov Money';
    case 'TELECEL_MONEY':
      return 'Telecel Money';
    case 'WAVE':
      return 'Wave';
    case 'MOBILE_MONEY_MANUAL':
      return 'Mobile Money (saisie manuelle)';
    case 'SAVINGS':
      return 'Épargne';
    default:
      return 'Compte financier';
  }
}

export function getAccountStatusDisplayLabel(status?: 'ACTIF' | 'ARCHIVÉ'): string {
  return status === 'ARCHIVÉ' ? 'Archivé (lecture seule)' : 'Actif';
}

export function getAccountDisplayMeta(account: FinancialAccount): AccountDisplayMeta {
  return {
    kindLabel: getAccountKindDisplayLabel(account.accountKind),
    providerDisplayLabel:
      account.providerName && account.providerName.trim().length > 0
        ? account.providerName
        : getAccountKindDisplayLabel(account.accountKind),
    statusLabel: getAccountStatusDisplayLabel(account.status),
  };
}

export function toAccountDetailView(
  account: FinancialAccount
): AccountDetailViewModel {
  return {
    account,
    meta: getAccountDisplayMeta(account),
    formattedBalance: formatMoney(account.computedBalance, account.currency),
    relationalRefs: {
      spaceType: account.spaceType,
      businessSpaceId: account.businessSpaceId ?? null,
      activityId: account.activityId ?? null,
    },
  };
}

/**
 * Agrège les soldes strictement par devise sans jamais additionner des devises hétérogènes (modèle métier pur).
 */
export function sumAccountBalancesByCurrency(
  accounts: FinancialAccount[]
): CurrencyBalanceSummary[] {
  const totals = new Map<CurrencyCode, number>();
  for (const acc of accounts) {
    const prev = totals.get(acc.currency) ?? 0;
    totals.set(acc.currency, Number((prev + acc.computedBalance).toFixed(2)));
  }
  return Array.from(totals.entries()).map(([currency, total]) => ({
    currency,
    total,
  }));
}

/**
 * Convertit les totaux métier par devise en ViewModels prêts pour l'affichage.
 */
export function toCurrencyTotalViewModels(
  accounts: FinancialAccount[]
): CurrencyTotalViewModel[] {
  return sumAccountBalancesByCurrency(accounts).map((summary) => ({
    ...summary,
    formatted: formatMoney(summary.total, summary.currency),
  }));
}

export function recomputeAccountBalances(
  accounts: FinancialAccount[],
  transactions: Array<{
    accountId: string;
    direction: 'CREDIT' | 'DEBIT';
    status: string;
    amount: number;
  }>
): FinancialAccount[] {
  const map = new Map<string, number>();
  for (const tx of transactions) {
    if (tx.status !== 'VALIDATED') continue;
    const prev = map.get(tx.accountId) ?? 0;
    map.set(
      tx.accountId,
      tx.direction === 'CREDIT' ? prev + tx.amount : prev - tx.amount
    );
  }
  return accounts.map((a) => ({
    ...a,
    computedBalance: Number((map.get(a.id) ?? 0).toFixed(2)),
  }));
}

import type { CurrencyCode, TransactionChannel } from '../shared/types.ts';

export function formatMoney(amount: number, currency: CurrencyCode | string = 'XOF'): string {
  const safe = Number.isFinite(amount) ? amount : 0;

  if (currency === 'XOF') {
    const formatted = new Intl.NumberFormat('fr-FR', {
      maximumFractionDigits: 0,
    }).format(Math.round(safe));
    return `${formatted} FCFA`;
  }

  if (currency === 'EUR') {
    return new Intl.NumberFormat('fr-FR', {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safe);
  }

  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: currency || 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function formatShortDate(isoOrYmd: string): string {
  const date = new Date(isoOrYmd);
  if (Number.isNaN(date.getTime())) {
    return isoOrYmd;
  }
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatShortDateTime(isoOrYmd: string): string {
  const date = new Date(isoOrYmd);
  if (Number.isNaN(date.getTime())) return isoOrYmd;
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
}

export function formatShortTime(isoOrYmd: string): string {
  const date = new Date(isoOrYmd);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('fr-FR', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
}

export function formatChannelLabel(channel: TransactionChannel | string): string {
  switch (channel) {
    case 'MOBILE_MONEY_MANUAL':
      return 'Mobile Money (saisie manuelle)';
    case 'BANK_TRANSFER':
      return 'Virement / Banque';
    case 'CASH':
      return 'Espèces / Caisse';
    default:
      return 'Saisie manuelle';
  }
}

export function groupBalancesByCurrency(
  items: Array<{ currency: CurrencyCode; computedBalance: number }>
): Array<{ currency: CurrencyCode; total: number }> {
  const map = new Map<CurrencyCode, number>();
  for (const item of items) {
    const prev = map.get(item.currency) ?? 0;
    map.set(item.currency, prev + item.computedBalance);
  }
  return Array.from(map.entries()).map(([currency, total]) => ({ currency, total }));
}

export function maskAmount(
  formattedAmount: string,
  hidden: boolean,
  currency: CurrencyCode | string = 'XOF'
): string {
  if (!hidden) return formattedAmount;
  return currency === 'XOF' ? '•••••• FCFA' : `•••••• ${currency}`;
}

export function getInitials(name: string): string {
  const cleaned = name
    .replace(/\(Démo\)/gi, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (cleaned.length === 0) return 'NW';
  if (cleaned.length === 1) return cleaned[0].slice(0, 2).toUpperCase();
  return `${cleaned[0][0] ?? ''}${cleaned[1][0] ?? ''}`.toUpperCase();
}

export function formatDateGroupLabel(isoOrYmd: string): string {
  const d = new Date(isoOrYmd);
  if (Number.isNaN(d.getTime())) return isoOrYmd;
  const now = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  if (sameDay(d, now)) return "Aujourd'hui";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return 'Hier';

  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

export function buildMonthlyEvolutionFromTransactions(
  txs: Array<{
    currency: CurrencyCode;
    status: string;
    entryKind: string;
    direction: string;
    amount: number;
    occurredAt: string;
  }>,
  currency: CurrencyCode = 'XOF',
  monthsCount = 6
): Array<{ month: string; income: number; expense: number }> {
  const relevant = txs.filter(
    (t) =>
      t.currency === currency &&
      t.status === 'VALIDATED' &&
      t.entryKind !== 'TRANSFER' &&
      t.entryKind !== 'OPENING_BALANCE'
  );
  if (relevant.length === 0) return [];

  const now = new Date();
  const buckets: Array<{ key: string; month: string; income: number; expense: number }> = [];
  for (let i = monthsCount - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const rawLabel = new Intl.DateTimeFormat('fr-FR', { month: 'short' }).format(d);
    const cleanLabel = rawLabel.replace(/\.$/, '');
    const month = cleanLabel.charAt(0).toUpperCase() + cleanLabel.slice(1);
    buckets.push({ key, month, income: 0, expense: 0 });
  }

  const bucketMap = new Map(buckets.map((b) => [b.key, b]));
  for (const tx of relevant) {
    const d = new Date(tx.occurredAt);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const bucket = bucketMap.get(key);
    if (!bucket) continue;
    if (tx.direction === 'CREDIT') bucket.income += tx.amount;
    if (tx.direction === 'DEBIT') bucket.expense += tx.amount;
  }

  return buckets.map(({ month, income, expense }) => ({ month, income, expense }));
}

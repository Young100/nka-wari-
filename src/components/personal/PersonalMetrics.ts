import type {
  BudgetItem,
  FinancialAccount,
  TransactionEntry,
} from '../../shared/types.ts';
import {
  formatDateGroupLabel,
  formatMoney,
  groupBalancesByCurrency,
  maskAmount,
} from '../../utils/format.ts';

export interface CurrencyTotalItem {
  currency: string;
  total: number;
}

export interface SecondaryCurrencyItem {
  currency: string;
  formatted: string;
}

export interface PersonalCurrencySummary {
  currencyTotals: CurrencyTotalItem[];
  primaryXofTotal: number;
  secondaryCurrencies: SecondaryCurrencyItem[];
}

export interface PersonalXofStats {
  income: number;
  expense: number;
  net: number;
}

export type PersonalTxTab = 'ALL' | 'INCOME' | 'EXPENSE' | 'TRANSFER';

export interface PersonalTransactionFilters {
  searchQuery: string;
  currencyFilter: string;
  accountFilter: string;
  categoryFilter: string;
  txTab: PersonalTxTab;
}

export interface TransactionDateGroup {
  dateLabel: string;
  items: TransactionEntry[];
}

export interface ExpenseCategorySlice {
  label: string;
  value: number;
  color: string;
}

export interface PersonalBudgetSummary {
  totalBudgetAllocated: number;
  totalBudgetSpent: number;
  totalBudgetRemaining: number;
  totalBudgetPct: number;
}

export function computePersonalCurrencySummary(
  accounts: FinancialAccount[],
  hideBalances: boolean
): PersonalCurrencySummary {
  const currencyTotals = groupBalancesByCurrency(accounts);
  const primaryXofTotal =
    currencyTotals.find((c) => c.currency === 'XOF')?.total ?? 0;
  const secondaryCurrencies = currencyTotals
    .filter((c) => c.currency !== 'XOF')
    .map((c) => ({
      currency: c.currency,
      formatted: maskAmount(
        formatMoney(c.total, c.currency),
        hideBalances,
        c.currency
      ),
    }));

  return {
    currencyTotals,
    primaryXofTotal,
    secondaryCurrencies,
  };
}

// Les écritures OPENING_BALANCE et TRANSFER ne sont jamais comptées comme revenus de la période
export function computePersonalXofStats(
  transactions: TransactionEntry[]
): PersonalXofStats {
  const xofTx = transactions.filter(
    (t) => t.currency === 'XOF' && t.status === 'VALIDATED'
  );
  let income = 0;
  let expense = 0;
  for (const t of xofTx) {
    if (t.entryKind === 'TRANSFER' || t.entryKind === 'OPENING_BALANCE') continue;
    if (t.direction === 'CREDIT') income += t.amount;
    if (t.direction === 'DEBIT') expense += t.amount;
  }
  return { income, expense, net: income - expense };
}

export function extractPersonalTransactionCategories(
  transactions: TransactionEntry[]
): string[] {
  return Array.from(new Set(transactions.map((t) => t.category)));
}

export function filterPersonalTransactions(
  transactions: TransactionEntry[],
  filters: PersonalTransactionFilters
): TransactionEntry[] {
  const { searchQuery, currencyFilter, accountFilter, categoryFilter, txTab } =
    filters;
  return transactions.filter((tx) => {
    if (currencyFilter !== 'ALL' && tx.currency !== currencyFilter) return false;
    if (accountFilter !== 'ALL' && tx.accountId !== accountFilter) return false;
    if (categoryFilter !== 'ALL' && tx.category !== categoryFilter) return false;
    if (
      txTab === 'INCOME' &&
      (tx.entryKind === 'TRANSFER' ||
        tx.entryKind === 'OPENING_BALANCE' ||
        tx.direction !== 'CREDIT')
    ) {
      return false;
    }
    if (
      txTab === 'EXPENSE' &&
      (tx.entryKind === 'TRANSFER' || tx.direction !== 'DEBIT')
    ) {
      return false;
    }
    if (txTab === 'TRANSFER' && tx.entryKind !== 'TRANSFER') return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.trim().toLowerCase();
    return (
      tx.label.toLowerCase().includes(q) ||
      tx.category.toLowerCase().includes(q) ||
      tx.accountName.toLowerCase().includes(q) ||
      (tx.referenceCode ?? '').toLowerCase().includes(q)
    );
  });
}

export function groupTransactionsByDate(
  transactions: TransactionEntry[]
): TransactionDateGroup[] {
  const groups: TransactionDateGroup[] = [];
  for (const tx of transactions) {
    const label = formatDateGroupLabel(tx.occurredAt);
    const existing = groups.find((g) => g.dateLabel === label);
    if (existing) {
      existing.items.push(tx);
    } else {
      groups.push({ dateLabel: label, items: [tx] });
    }
  }
  return groups;
}

export function computePersonalExpenseSlices(
  transactions: TransactionEntry[]
): ExpenseCategorySlice[] {
  const map = new Map<string, number>();
  for (const tx of transactions) {
    if (
      tx.currency === 'XOF' &&
      tx.direction === 'DEBIT' &&
      tx.entryKind !== 'TRANSFER'
    ) {
      map.set(tx.category, (map.get(tx.category) ?? 0) + tx.amount);
    }
  }
  const palette = ['#172A3A', '#208AAE', '#B9314F', '#B7791F', '#21845B'];
  const entries = Array.from(map.entries());
  if (entries.length === 0) {
    return [{ label: 'Aucune dépense', value: 1, color: '#E4E7EC' }];
  }
  return entries.map(([label, value], i) => ({
    label,
    value,
    color: palette[i % palette.length],
  }));
}

export function filterPersonalBudgets(budgets: BudgetItem[]): BudgetItem[] {
  return budgets.filter((b) => b.spaceScope === 'PERSONAL');
}

export function computePersonalBudgetSummary(
  personalBudgets: BudgetItem[]
): PersonalBudgetSummary {
  const totalBudgetAllocated = personalBudgets.reduce(
    (s, b) => s + b.allocated,
    0
  );
  const totalBudgetSpent = personalBudgets.reduce((s, b) => s + b.spent, 0);
  const totalBudgetRemaining = Math.max(
    0,
    totalBudgetAllocated - totalBudgetSpent
  );
  const totalBudgetPct = Math.min(
    100,
    Math.round((totalBudgetSpent / Math.max(1, totalBudgetAllocated)) * 100)
  );

  return {
    totalBudgetAllocated,
    totalBudgetSpent,
    totalBudgetRemaining,
    totalBudgetPct,
  };
}

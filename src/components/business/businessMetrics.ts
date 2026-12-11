import type {
  BusinessPayment,
  ClientProspect,
  ExpenseItem,
  FinancialAccount,
  InvoiceItem,
  ProjectBudget,
  QuoteItem,
  RecurringExpenseTemplate,
  SupplierProfile,
  TransactionEntry,
} from '../../shared/types.ts';
import { formatShortDate, groupBalancesByCurrency } from '../../utils/format.ts';

export interface BusinessCurrencyTotal {
  currency: string;
  total: number;
}

export interface BusinessCurrencySummary {
  currencyTotals: BusinessCurrencyTotal[];
  treasuryXof: number;
}

export interface BusinessExpenseSlice {
  label: string;
  value: number;
  color: string;
}

export function filterScopedAccounts(
  accounts: FinancialAccount[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): FinancialAccount[] {
  if (!businessId) return [];
  return accounts.filter(
    (a) =>
      a.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || a.activityId === selectedActivityId)
  );
}

export function filterScopedTransactions(
  transactions: TransactionEntry[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): TransactionEntry[] {
  if (!businessId) return [];
  return transactions.filter(
    (t) =>
      t.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || t.activityId === selectedActivityId)
  );
}

export function filterScopedClients(
  clients: ClientProspect[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): ClientProspect[] {
  return clients.filter(
    (c) =>
      Boolean(businessId) &&
      c.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || c.activityId === selectedActivityId)
  );
}

export function filterScopedQuotes(
  quotes: QuoteItem[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): QuoteItem[] {
  return quotes.filter(
    (q) =>
      Boolean(businessId) &&
      q.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || q.activityId === selectedActivityId)
  );
}

export function filterScopedInvoices(
  invoices: InvoiceItem[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): InvoiceItem[] {
  return invoices.filter(
    (i) =>
      Boolean(businessId) &&
      i.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || i.activityId === selectedActivityId)
  );
}

export function filterScopedPayments(
  payments: BusinessPayment[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): BusinessPayment[] {
  return payments.filter(
    (p) =>
      Boolean(businessId) &&
      p.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || p.activityId === selectedActivityId)
  );
}

export function filterScopedExpenses(
  expenses: ExpenseItem[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): ExpenseItem[] {
  return expenses.filter(
    (e) =>
      Boolean(businessId) &&
      e.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || e.activityId === selectedActivityId)
  );
}

export function filterScopedSuppliers(
  suppliers: SupplierProfile[],
  businessId: string | null | undefined
): SupplierProfile[] {
  return suppliers.filter(
    (s) => Boolean(businessId) && s.businessSpaceId === businessId
  );
}

export function filterScopedRecurringExpenses(
  recurringExpenses: RecurringExpenseTemplate[],
  businessId: string | null | undefined
): RecurringExpenseTemplate[] {
  return recurringExpenses.filter(
    (r) => Boolean(businessId) && r.businessSpaceId === businessId
  );
}

export function filterScopedProjectBudgets(
  projectBudgets: ProjectBudget[],
  businessId: string | null | undefined,
  selectedActivityId: string | 'ALL'
): ProjectBudget[] {
  return projectBudgets.filter(
    (pb) =>
      Boolean(businessId) &&
      pb.businessSpaceId === businessId &&
      (selectedActivityId === 'ALL' || pb.activityId === selectedActivityId)
  );
}

export function computeBusinessCurrencySummary(
  scopedAccounts: FinancialAccount[]
): BusinessCurrencySummary {
  const currencyTotals = groupBalancesByCurrency(scopedAccounts);
  const treasuryXof =
    currencyTotals.find((c) => c.currency === 'XOF')?.total ?? 0;
  return { currencyTotals, treasuryXof };
}

export function computeCollectedCashXof(
  scopedTransactions: TransactionEntry[]
): number {
  return scopedTransactions
    .filter(
      (t) =>
        t.currency === 'XOF' &&
        t.direction === 'CREDIT' &&
        t.entryKind === 'INCOME' &&
        t.status === 'VALIDATED'
    )
    .reduce((sum, t) => sum + t.amount, 0);
}

export function computePaidExpensesXof(
  scopedTransactions: TransactionEntry[]
): number {
  return scopedTransactions
    .filter(
      (t) =>
        t.currency === 'XOF' &&
        t.direction === 'DEBIT' &&
        t.entryKind !== 'TRANSFER' &&
        t.status === 'VALIDATED'
    )
    .reduce((sum, t) => sum + t.amount, 0);
}

export function computeBilledTotalXof(scopedInvoices: InvoiceItem[]): number {
  return scopedInvoices
    .filter((i) => i.currency === 'XOF' && i.invoiceType !== 'Avoir')
    .reduce((sum, i) => sum + i.amount, 0);
}

export function computeUnpaidReceivablesXof(
  scopedInvoices: InvoiceItem[]
): number {
  return scopedInvoices
    .filter(
      (i) =>
        i.currency === 'XOF' &&
        i.status !== 'ANNULÉE' &&
        i.invoiceType !== 'Avoir'
    )
    .reduce((sum, i) => sum + Math.max(0, i.amount - i.paidAmount), 0);
}

export function filterOverdueInvoices(
  scopedInvoices: InvoiceItem[]
): InvoiceItem[] {
  return scopedInvoices.filter((i) => i.status === 'EN_RETARD');
}

export function computeSupplierDebtsXof(
  scopedExpenses: ExpenseItem[],
  scopedSuppliers: SupplierProfile[]
): number {
  const expDebts = scopedExpenses
    .filter((e) => e.currency === 'XOF' && e.stage === 'Dette fournisseur')
    .reduce((sum, e) => sum + e.amount, 0);
  const supRem = scopedSuppliers.reduce(
    (sum, s) => sum + Math.max(0, s.totalAmount - s.paidAmount),
    0
  );
  return Math.max(expDebts, supRem);
}

export function computePendingQuotesXof(scopedQuotes: QuoteItem[]): number {
  return scopedQuotes
    .filter(
      (q) =>
        q.currency === 'XOF' &&
        ['Émis', 'Envoyé', 'Consulté', 'Accepté'].includes(q.status)
    )
    .reduce((sum, q) => sum + q.amount, 0);
}

export function computeBusinessExpenseCategorySlices(
  scopedExpenses: ExpenseItem[]
): BusinessExpenseSlice[] {
  const map = new Map<string, number>();
  for (const e of scopedExpenses) {
    map.set(e.category, (map.get(e.category) ?? 0) + e.amount);
  }
  const colors = ['#172A3A', '#208AAE', '#B9314F', '#B7791F', '#21845B'];
  const entries = Array.from(map.entries());
  if (entries.length === 0) {
    return [{ label: 'Aucune dépense', value: 1, color: '#E4E7EC' }];
  }
  return entries.map(([label, value], i) => ({
    label,
    value,
    color: colors[i % colors.length],
  }));
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  return `"${raw.replace(/"/g, '""')}"`;
}

export function buildBusinessTransactionsCsv(
  scopedTransactions: readonly TransactionEntry[]
): string {
  const header =
    'Référence,Date,Libelle,Compte,Canal,Sens,Montant,Devise,Statut\n';
  const rows = scopedTransactions
    .map((t) =>
      [
        escapeCsvCell(t.referenceCode ?? ''),
        escapeCsvCell(formatShortDate(t.occurredAt)),
        escapeCsvCell(t.label),
        escapeCsvCell(t.accountName),
        escapeCsvCell(t.channel),
        escapeCsvCell(t.direction),
        escapeCsvCell(t.amount),
        escapeCsvCell(t.currency),
        escapeCsvCell(t.status),
      ].join(',')
    )
    .join('\n');
  return header + rows;
}

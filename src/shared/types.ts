export type SpaceKind = 'PERSONAL' | 'BUSINESS';

export type PersonalModuleKey =
  | 'overview'
  | 'accounts'
  | 'transactions'
  | 'budgets'
  | 'savings'
  | 'reports';

export type BusinessModuleKey =
  | 'overview'
  | 'activities'
  | 'accounts'
  | 'transactions'
  | 'clients'
  | 'quotes'
  | 'invoices'
  | 'payments'
  | 'expenses'
  | 'treasury'
  | 'accounting'
  | 'team'
  | 'subscriptions';

export type PeriodFilter =
  | 'DAY'
  | 'WEEK'
  | 'MONTH'
  | 'QUARTER'
  | 'YEAR'
  | 'CUSTOM';

export type CurrencyCode = 'XOF' | 'EUR' | 'USD';

export type AccountKind =
  | 'CASH'
  | 'BANK'
  | 'ORANGE_MONEY'
  | 'MOOV_MONEY'
  | 'TELECEL_MONEY'
  | 'WAVE'
  | 'MOBILE_MONEY_MANUAL'
  | 'SAVINGS';

export type TransactionDirection = 'CREDIT' | 'DEBIT';

export type EntryKind =
  | 'INCOME'
  | 'EXPENSE'
  | 'TRANSFER'
  | 'OPENING_BALANCE'
  | 'ADJUSTMENT'
  | 'COMPENSATION';

export type TransactionChannel =
  | 'CASH'
  | 'BANK_TRANSFER'
  | 'MOBILE_MONEY_MANUAL'
  | 'CARD'
  | 'MANUAL';

export type TransactionStatus = 'DRAFT' | 'VALIDATED';

export interface PersonalSpace {
  id: string;
  label: string;
  primaryCurrency: CurrencyCode;
}

export interface Activity {
  id: string;
  businessSpaceId: string;
  code: string;
  name: string;
  sector: string;
  isActive: boolean;
}

export interface BusinessSpace {
  id: string;
  name: string;
  legalForm: string;
  ifuNumber?: string | null;
  rccmNumber?: string | null;
  primaryCurrency: CurrencyCode;
  countryCode: string;
  activities: Activity[];
}

export interface FinancialAccount {
  id: string;
  spaceType: SpaceKind;
  businessSpaceId?: string | null;
  activityId?: string | null;
  name: string;
  accountKind: AccountKind;
  providerName?: string | null;
  currency: CurrencyCode;
  computedBalance: number;
  status?: 'ACTIF' | 'ARCHIVÉ';
}

export interface TransactionEntry {
  id: string;
  referenceCode?: string;
  accountId: string;
  accountName: string;
  spaceType: SpaceKind;
  businessSpaceId?: string | null;
  activityId?: string | null;
  direction: TransactionDirection;
  entryKind: EntryKind;
  amount: number;
  currency: CurrencyCode;
  category: string;
  label: string;
  channel: TransactionChannel;
  status: TransactionStatus;
  origin?: string;
  reconciled?: boolean;
  attachmentName?: string;
  transferGroupId?: string | null;
  reversalOfId?: string | null;
  occurredAt: string;
}

export interface BudgetItem {
  id: string;
  name?: string;
  category: string;
  allocated: number;
  spent: number;
  currency: CurrencyCode;
  period: string;
  periodKind?: 'Semaine' | 'Mois' | 'Année';
  spaceScope?: 'PERSONAL' | 'BUSINESS';
  rollover?: boolean;
  alertThreshold: 50 | 80 | 100;
  alertThresholds?: Array<50 | 80 | 100 | 'OVER'>;
}

export interface ProjectBudgetLine {
  id: string;
  label: string;
  allocated: number;
  spent: number;
}

export interface ProjectBudget {
  id: string;
  businessSpaceId: string;
  activityId: string;
  title: string;
  clientName: string;
  totalAllocated: number;
  currency: CurrencyCode;
  status?: 'active' | 'archived';
  lines: ProjectBudgetLine[];
}

export interface SavingsContribution {
  id: string;
  goalId: string;
  amount: number;
  currency: CurrencyCode;
  date: string;
  note: string;
}

export interface SavingsGoal {
  id: string;
  title: string;
  mode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT';
  linkedAccountId?: string;
  linkedAccountName?: string;
  targetAmount: number;
  currentAmount: number;
  currency: CurrencyCode;
  targetDate: string;
  contributions?: SavingsContribution[];
}

export type PipelineStatus =
  | 'Nouveau'
  | 'Contacté'
  | 'Intéressé'
  | 'Proposition envoyée'
  | 'Gagné'
  | 'En discussion'
  | 'Client'
  | 'Perdu';

export type ContactKind = 'PARTICULIER' | 'ENTREPRISE';

export interface ClientProspect {
  id: string;
  businessSpaceId: string;
  activityId: string;
  name: string;
  contactKind?: ContactKind;
  companyName?: string;
  type: 'CLIENT' | 'PROSPECT';
  pipelineStatus: PipelineStatus;
  city: string;
  phone: string;
  email: string;
  notes?: string;
  totalBilled: number;
  currency: CurrencyCode;
}

export type QuoteStatus =
  | 'Brouillon'
  | 'Émis'
  | 'Envoyé'
  | 'Consulté'
  | 'Accepté'
  | 'Refusé'
  | 'Expiré'
  | 'Converti'
  | 'Annulé';

export interface QuoteLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

export interface QuoteItem {
  id: string;
  businessSpaceId: string;
  activityId: string;
  reference?: string;
  clientName: string;
  amount: number;
  currency: CurrencyCode;
  status: QuoteStatus;
  issuedAt: string;
  validUntil: string;
  lines?: QuoteLineItem[];
  paymentConditions?: string;
}

export type InvoiceType =
  | 'Facture standard'
  | 'Facture d’acompte'
  | 'Facture de solde'
  | 'Facture récurrente'
  | 'Avoir';

export interface InvoiceItem {
  id: string;
  businessSpaceId: string;
  activityId: string;
  reference?: string;
  invoiceType: InvoiceType;
  clientName: string;
  amount: number;
  paidAmount: number;
  currency: CurrencyCode;
  status: 'BROUILLON' | 'ÉMISE' | 'PARTIELLE' | 'PAYÉE' | 'EN_RETARD' | 'ANNULÉE';
  locked: boolean;
  issuedAt: string;
  dueDate: string;
  sourceQuoteId?: string;
  quoteRef?: string;
  linkedInvoiceId?: string;
  linkedInvoiceRef?: string;
  creditNoteRef?: string;
}

export type PaymentConfirmationStatus =
  | 'En attente'
  | 'Confirmé'
  | 'Échoué'
  | 'Remboursé'
  | 'Partiellement remboursé';

export interface BusinessPayment {
  id: string;
  businessSpaceId: string;
  activityId: string;
  invoiceId?: string;
  invoiceRef: string;
  referenceCode?: string;
  method: string;
  destinationAccount: string;
  amount: number;
  fees: number;
  currency: CurrencyCode;
  status: PaymentConfirmationStatus;
  paidAt: string;
}

export interface ExpenseItem {
  id: string;
  businessSpaceId: string;
  activityId: string;
  label: string;
  vendor: string;
  supplierId?: string | null;
  projectBudgetId?: string | null;
  projectBudgetLineId?: string | null;
  category: string;
  stage: 'Prévue' | 'Engagée' | 'Payée' | 'Dette fournisseur';
  amount: number;
  currency: CurrencyCode;
  channel: TransactionChannel;
  date: string;
  status: 'VALIDÉE' | 'EN_ATTENTE';
  reservationAccountId?: string | null;
  dueDate?: string | null;
  paidAmount?: number;
  remainingAmount?: number;
}

export interface SupplierProfile {
  id: string;
  businessSpaceId: string;
  name: string;
  category: string;
  phone: string;
  city: string;
  invoiceRef: string;
  totalAmount: number;
  paidAmount: number;
  dueDate: string;
  currency: CurrencyCode;
}

export interface RecurringExpenseTemplate {
  id: string;
  businessSpaceId: string;
  activityId: string;
  label: string;
  vendor: string;
  category: string;
  amount: number;
  currency: CurrencyCode;
  cadence: 'Mensuel' | 'Trimestriel' | 'Annuel';
  nextDueDate: string;
  status: 'active' | 'paused' | 'archived';
  isActive: boolean;
  scheduleDay?: number;
  scheduleMonth?: number;
  isMonthEnd?: boolean;
  lastRecordedAt?: string | null;
  lastExpenseId?: string | null;
}

export type SyncConnectionState =
  | 'Non connecté'
  | 'Connexion active'
  | 'Synchronisation en cours'
  | 'Erreur';

export interface AccountSyncProviderStatus {
  id: string;
  provider: 'Orange Money' | 'Moov Money' | 'Telecel Money' | 'Wave';
  country: string;
  state: SyncConnectionState;
  detail: string;
}

export interface TaxCalendarItem {
  id: string;
  code: string;
  title: string;
  periodLabel: string;
  dueDateLabel: string;
  status: 'À préparer' | 'À calculer' | 'À configurer';
  note: string;
}

export interface MonthlyEvolutionPoint {
  month: string;
  income: number;
  expense: number;
}

export interface ReminderLogEntry {
  id: string;
  invoiceRef: string;
  clientName: string;
  stage: 'J-3' | 'J' | 'J+3' | 'J+7' | 'J+15';
  daysOverdue: number;
  channel: 'Email' | 'WhatsApp / Appel';
  status: 'À valider' | 'Journalisé (manuel)';
  loggedAt?: string;
}

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  timeLabel: string;
  tone: 'warning' | 'danger' | 'info' | 'success';
  read: boolean;
}

export type TeamRole = 'Owner' | 'Admin' | 'Accountant' | 'Member';
export type WorkspaceMemberRole = 'owner' | 'admin' | 'accountant' | 'member';
export type ActivityMemberRole = 'manager' | 'accountant' | 'member';

export interface TeamActivityAssignment {
  activityId: string;
  activityName: string;
  role: ActivityMemberRole;
  status: 'active' | 'suspended';
  permissionOverrides: Record<string, boolean>;
}

export interface TeamMember {
  id: string;
  businessSpaceId: string;
  fullName: string;
  role: TeamRole;
  email: string;
  activityScope: string;
  status: 'Actif' | 'Invité' | 'Suspendu';
  customDeniedModules: string[];
  userId?: string;
  joinedAt?: string | null;
  workspacePermissionOverrides?: Record<string, boolean>;
  activityAssignments?: TeamActivityAssignment[];
}

export interface BusinessWorkspaceInvitation {
  id: string;
  businessSpaceId: string;
  email: string;
  role: Exclude<TeamRole, 'Owner'>;
  status: 'pending' | 'expired' | 'revoked';
  expiresAt: string;
  invitedBy: string;
  activityAssignments: Array<{ activityId: string; role: ActivityMemberRole }>;
}

export interface BusinessTeamCapabilities {
  invite: boolean;
  suspend: boolean;
  managePermissions: boolean;
  manageAdministrators: boolean;
}

export interface BusinessTeamData {
  members: TeamMember[];
  invitations: BusinessWorkspaceInvitation[];
  capabilities: BusinessTeamCapabilities;
}

export interface SubscriptionPlan {
  id: string;
  businessSpaceId: string;
  planName: string;
  scope: 'Personnel' | 'Professionnel';
  cadence: 'Mensuel' | 'Annuel';
  price: number;
  currency: CurrencyCode;
  status: 'Démonstration active';
  nextBillingDate: string;
  includedFeatures: string[];
  plannedFeatures: string[];
}

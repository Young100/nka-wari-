import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeftRight,
  FileText,
  Download,
  Lock,
  Mail,
  Paperclip,
  Phone,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  BusinessPayment,
  BusinessSpace,
  ClientProspect,
  FinancialAccount,
  InvoiceItem,
  PipelineStatus,
  QuoteItem,
  TransactionEntry,
} from '../shared/types.ts';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import { useModalDialogBehavior } from '../hooks/useModalDialogBehavior.ts';
import {
  formatChannelLabel,
  formatMoney,
  formatShortDate,
  formatShortDateTime,
  getInitials,
  maskAmount,
} from '../utils/format.ts';
import { StatusBadge } from './ui/FinancialComponents.tsx';
import { downloadA5Pdf } from '../utils/pdf-document.ts';

/* =========================================================
   1. Account Detail Drawer (Écran 03, PDF Page 9)
   ========================================================= */
export const AccountDetailDrawer: React.FC<{
  account: FinancialAccount | null;
  transactions: TransactionEntry[];
  hideBalances: boolean;
  onClose: () => void;
  onQuickAddTransaction: () => void;
  onQuickTransfer: () => void;
  onToggleArchive: (accountId: string) => Promise<void> | void;
  onSelectTransaction: (tx: TransactionEntry) => void;
}> = ({
  account,
  transactions,
  hideBalances,
  onClose,
  onQuickAddTransaction,
  onQuickTransfer,
  onToggleArchive,
  onSelectTransaction,
}) => {
  const archiveAction = useAsyncAction({
    fallbackError: 'Impossible de modifier le statut de ce compte.',
  });

  const prevAccountIdRef = useRef<string | null>(null);

  useEffect(() => {
    const currentId = account?.id ?? null;
    if (currentId === prevAccountIdRef.current) return;
    prevAccountIdRef.current = currentId;
    archiveAction.clearError();
  }, [account?.id, archiveAction.clearError]);

  const handleSafeClose = () => {
    if (archiveAction.loading) return;
    archiveAction.clearError();
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(account),
    onClose: handleSafeClose,
    isBusy: archiveAction.loading,
    trapFocus: false,
  });

  if (!account) return null;

  const accountTxs = transactions
    .map((transaction, index) => ({ transaction, index }))
    .filter(({ transaction }) => transaction.accountId === account.id)
    .sort((a, b) => {
      const aTime = Date.parse(a.transaction.occurredAt);
      const bTime = Date.parse(b.transaction.occurredAt);
      const safeATime = Number.isFinite(aTime) ? aTime : 0;
      const safeBTime = Number.isFinite(bTime) ? bTime : 0;
      return safeBTime - safeATime || b.index - a.index;
    })
    .map(({ transaction }) => transaction);
  const monthlyIn = accountTxs
    .filter((t) => t.direction === 'CREDIT' && t.entryKind !== 'OPENING_BALANCE')
    .reduce((sum, t) => sum + t.amount, 0);
  const monthlyOut = accountTxs
    .filter((t) => t.direction === 'DEBIT')
    .reduce((sum, t) => sum + t.amount, 0);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0D2149]/50 backdrop-blur-[1px]">
      <div
        ref={containerRef}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-full max-w-lg bg-white dark:bg-[#172A3A] h-full shadow-2xl border-l border-[#E4E7EC] dark:border-[#29384A] flex flex-col focus:outline-none"
      >
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
              {account.providerName || account.accountKind} · {account.currency}
            </p>
            <h2
              id={titleId}
              className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              {account.name}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={archiveAction.loading}
              onClick={() => void archiveAction.run(() => onToggleArchive(account.id))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] px-2.5 py-1.5 text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] disabled:opacity-50"
            >
              <Archive className="w-3.5 h-3.5" />
              {archiveAction.loading
                ? 'Mise à jour...'
                : account.status === 'ARCHIVÉ'
                ? 'Réactiver'
                : 'Archiver'}
            </button>
            <button
              type="button"
              disabled={archiveAction.loading}
              onClick={handleSafeClose}
              className="p-1.5 rounded-lg text-[#667085] hover:text-[#172A3A] dark:text-[#AAB6C5] disabled:opacity-40"
              aria-label="Fermer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {archiveAction.error && (
            <div
              role="alert"
              className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
            >
              {archiveAction.error}
            </div>
          )}

          {/* Dark Balance Card */}
          <div className="rounded-xl bg-[#0D2149] dark:bg-[#101C2B] text-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-300">Solde calculé actuel</span>
              <StatusBadge
                tone={account.status === 'ARCHIVÉ' ? 'warning' : 'success'}
                label={account.status ?? 'ACTIF'}
              />
            </div>
            <p className="font-display text-2xl font-bold tabular-nums">
              {maskAmount(
                formatMoney(account.computedBalance, account.currency),
                hideBalances,
                account.currency
              )}
            </p>
            <div className="grid grid-cols-2 gap-4 pt-3 border-t border-white/15 text-xs">
              <div>
                <p className="text-[11px] text-slate-300">Entrées du mois</p>
                <p className="font-display font-bold text-[#55C99A] tabular-nums mt-0.5">
                  +{' '}
                  {maskAmount(
                    formatMoney(monthlyIn, account.currency),
                    hideBalances,
                    account.currency
                  )}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-300">Sorties du mois</p>
                <p className="font-display font-bold text-[#F07891] tabular-nums mt-0.5">
                  -{' '}
                  {maskAmount(
                    formatMoney(monthlyOut, account.currency),
                    hideBalances,
                    account.currency
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* Actions rapides */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onQuickAddTransaction}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-3 py-2.5 text-xs font-semibold text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              Ajouter une opération
            </button>
            <button
              type="button"
              onClick={onQuickTransfer}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] px-3 py-2.5 text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              Transférer
            </button>
          </div>

          {/* Historique du compte (incluant Solde initial) */}
          <div>
            <h3 className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC] mb-3">
              Historique du compte ({accountTxs.length})
            </h3>
            {accountTxs.length === 0 ? (
              <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                Aucune écriture enregistrée sur ce compte pour le moment.
              </p>
            ) : (
              <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A] rounded-xl border border-[#E4E7EC] dark:border-[#29384A]">
                {accountTxs.map((tx) => (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => onSelectTransaction(tx)}
                    className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50 flex items-center justify-between gap-3 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC] truncate">
                        {tx.label}
                      </p>
                      <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                        {tx.referenceCode ? (
                          <span className="font-mono-code text-[#176C89] dark:text-[#48A9C9] mr-1.5">
                            {tx.referenceCode}
                          </span>
                        ) : null}
                        {formatShortDateTime(tx.occurredAt)} ·{' '}
                        {tx.entryKind === 'OPENING_BALANCE'
                          ? 'Solde initial'
                          : tx.category}
                      </p>
                    </div>
                    <span
                      className={`font-display text-xs font-bold tabular-nums shrink-0 ${
                        tx.direction === 'CREDIT'
                          ? 'text-[#21845B] dark:text-[#55C99A]'
                          : 'text-[#172A3A] dark:text-[#F8FAFC]'
                      }`}
                    >
                      {tx.direction === 'CREDIT' ? '+' : '-'}{' '}
                      {maskAmount(
                        formatMoney(tx.amount, tx.currency),
                        hideBalances,
                        tx.currency
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   2. Transaction Detail Drawer (PDF Page 11)
   ========================================================= */
export const TransactionDetailDrawer: React.FC<{
  transaction: TransactionEntry | null;
  allTransactions: TransactionEntry[];
  hideBalances: boolean;
  onClose: () => void;
  onRequestCompensate: (tx: TransactionEntry) => void;
}> = ({
  transaction,
  allTransactions,
  hideBalances,
  onClose,
  onRequestCompensate,
}) => {
  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(transaction),
    onClose,
    isBusy: false,
    trapFocus: false,
  });

  if (!transaction) return null;

  const isAlreadyReversed = allTransactions.some(
    (other) => other.reversalOfId === transaction.id
  );
  const canCompensate =
    transaction.entryKind !== 'COMPENSATION' &&
    transaction.entryKind !== 'OPENING_BALANCE' &&
    !isAlreadyReversed;

  const refCode =
    transaction.referenceCode?.trim() || 'Référence comptable non attribuée';

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0D2149]/50 backdrop-blur-[1px]">
      <div
        ref={containerRef}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-full max-w-md bg-white dark:bg-[#172A3A] h-full shadow-2xl border-l border-[#E4E7EC] dark:border-[#29384A] flex flex-col focus:outline-none"
      >
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between">
          <div>
            <p className="font-mono-code text-[11px] text-[#667085] dark:text-[#AAB6C5]">
              {refCode}
            </p>
            <h2
              id={titleId}
              className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              Détail de l’opération
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => downloadA5Pdf({
                kind: 'REÇU',
                title: 'Justificatif d’opération',
                reference: transaction.referenceCode ?? transaction.id,
                date: formatShortDateTime(transaction.occurredAt),
                status: 'Validée',
                issuerName: 'Nka Wari',
                issuerDetails: ['Votre argent. Votre maîtrise.'],
                recipientName: transaction.accountName,
                rows: [
                  { label: 'Identifiant de l’écriture', value: transaction.id },
                  { label: 'Compte', value: transaction.accountName },
                  { label: 'Nature', value: transaction.entryKind },
                  { label: 'Sens', value: transaction.direction === 'CREDIT' ? 'Entrée' : 'Sortie' },
                  { label: 'Montant', value: formatMoney(transaction.amount, transaction.currency) },
                  { label: 'Catégorie', value: transaction.category },
                  { label: 'Canal', value: transaction.origin || formatChannelLabel(transaction.channel) },
                  ...(transaction.attachmentName ? [{ label: 'Pièce jointe', value: transaction.attachmentName }] : []),
                ],
                totalLabel: transaction.direction === 'CREDIT' ? 'MONTANT ENTRÉ' : 'MONTANT SORTI',
                totalValue: formatMoney(transaction.amount, transaction.currency),
                totalColor: transaction.direction === 'CREDIT' ? 'income' : 'expense',
                footer: 'Justificatif généré par Nka Wari. Conservez-le avec vos pièces comptables.',
              }, `recu-operation-${transaction.referenceCode ?? transaction.id}`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] px-2.5 py-1.5 text-[11px] font-semibold text-[#176C89] dark:text-[#48A9C9]"
              aria-label="Télécharger le reçu en PDF A5"
            >
              <Download className="w-3.5 h-3.5" />
              PDF A5
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#667085] hover:text-[#172A3A]"
              aria-label="Fermer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 space-y-5 flex-1 overflow-y-auto">
          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-5 text-center space-y-2">
            <StatusBadge tone="success" label="Validée · Immuable" />
            <p
              className={`font-display text-2xl font-bold tabular-nums ${
                transaction.direction === 'CREDIT'
                  ? 'text-[#21845B] dark:text-[#55C99A]'
                  : 'text-[#B9314F] dark:text-[#F07891]'
              }`}
            >
              {transaction.direction === 'CREDIT' ? '+' : '-'}{' '}
              {maskAmount(
                formatMoney(transaction.amount, transaction.currency),
                hideBalances,
                transaction.currency
              )}
            </p>
            <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC]">
              {transaction.label}
            </p>
          </div>

          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] divide-y divide-[#E4E7EC] dark:divide-[#29384A] text-xs">
            <div className="px-4 py-3 flex justify-between">
              <span className="text-[#667085] dark:text-[#AAB6C5]">Date</span>
              <span className="font-medium tabular-nums">
                {formatShortDateTime(transaction.occurredAt)}
              </span>
            </div>
            <div className="px-4 py-3 flex justify-between">
              <span className="text-[#667085] dark:text-[#AAB6C5]">Compte</span>
              <span className="font-medium">{transaction.accountName}</span>
            </div>
            <div className="px-4 py-3 flex justify-between">
              <span className="text-[#667085] dark:text-[#AAB6C5]">Catégorie</span>
              <span className="font-medium">{transaction.category}</span>
            </div>
            <div className="px-4 py-3 flex justify-between">
              <span className="text-[#667085] dark:text-[#AAB6C5]">Canal / Origine</span>
              <span className="font-medium">
                {transaction.origin || formatChannelLabel(transaction.channel)}
              </span>
            </div>
            <div className="px-4 py-3 flex justify-between">
              <span className="text-[#667085] dark:text-[#AAB6C5]">Nature d’écriture</span>
              <span className="font-medium">
                {transaction.entryKind === 'OPENING_BALANCE'
                  ? 'Solde initial'
                  : transaction.entryKind === 'TRANSFER'
                  ? 'Transfert lié'
                  : transaction.entryKind === 'COMPENSATION'
                  ? 'Écriture compensatoire'
                  : transaction.direction === 'CREDIT'
                  ? 'Revenu'
                  : 'Dépense'}
              </span>
            </div>
            {transaction.attachmentName && (
              <div className="px-4 py-3 flex justify-between items-center">
                <span className="text-[#667085] dark:text-[#AAB6C5]">Pièce jointe</span>
                <span className="inline-flex items-center gap-1 font-medium text-[#176C89] dark:text-[#48A9C9]">
                  <Paperclip className="w-3.5 h-3.5" />
                  {transaction.attachmentName}
                </span>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4 text-xs text-[#667085] dark:text-[#AAB6C5] space-y-3">
            <div className="flex items-center gap-2 text-[#172A3A] dark:text-[#F8FAFC] font-semibold">
              <Lock className="w-3.5 h-3.5" />
              Intégrité du journal financier
            </div>
            <p>
              Les écritures validées ne peuvent être ni modifiées ni supprimées. Pour corriger une erreur, créez une écriture compensatoire de sens opposé.
            </p>
            {canCompensate && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRequestCompensate(transaction);
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[#B7791F]/40 bg-[#B7791F]/10 px-4 py-2 text-xs font-semibold text-[#B7791F] dark:text-[#E8B75D]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Créer une écriture compensatoire
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   3. Contact Detail Drawer (PDF Page 26)
   ========================================================= */
export const ContactDetailDrawer: React.FC<{
  contact: ClientProspect | null;
  quotes: QuoteItem[];
  invoices: InvoiceItem[];
  payments: BusinessPayment[];
  hideBalances: boolean;
  onClose: () => void;
  onUpdatePipeline: (contactId: string, stage: PipelineStatus) => Promise<void> | void;
  onConvertProspect: (contactId: string) => Promise<void> | void;
  onCreateQuoteForContact: () => void;
}> = ({
  contact,
  quotes,
  invoices,
  payments,
  hideBalances,
  onClose,
  onUpdatePipeline,
  onConvertProspect,
  onCreateQuoteForContact,
}) => {
  const [tab, setTab] = useState<'aperçu' | 'devis' | 'factures' | 'paiements' | 'notes'>('aperçu');
  const contactAction = useAsyncAction({
    fallbackError: 'Impossible de mettre à jour ce contact.',
  });

  const prevContactIdRef = useRef<string | null>(null);

  useEffect(() => {
    const currentId = contact?.id ?? null;
    if (currentId === prevContactIdRef.current) return;
    prevContactIdRef.current = currentId;
    contactAction.clearError();
    setTab('aperçu');
  }, [contact?.id, contactAction.clearError]);

  const handleSafeClose = () => {
    if (contactAction.loading) return;
    contactAction.clearError();
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(contact),
    onClose: handleSafeClose,
    isBusy: contactAction.loading,
    trapFocus: false,
  });

  if (!contact) return null;

  const contactInvoices = invoices.filter(
    (i) => i.businessSpaceId === contact.businessSpaceId && i.clientName === contact.name
  );
  const contactQuotes = quotes.filter(
    (q) => q.businessSpaceId === contact.businessSpaceId && q.clientName === contact.name
  );
  const contactInvoiceIds = new Set(contactInvoices.map((i) => i.id));
  const contactInvoiceRefs = new Set(
    contactInvoices
      .map((i) => i.reference)
      .filter((r): r is string => Boolean(r && r.trim()))
  );
  const contactPayments = payments.filter(
    (p) =>
      p.businessSpaceId === contact.businessSpaceId &&
      ((p.invoiceId && contactInvoiceIds.has(p.invoiceId)) ||
        contactInvoiceRefs.has(p.invoiceRef))
  );
  const totalBilled = contactInvoices.reduce((s, i) => s + i.amount, 0) || contact.totalBilled;
  const remainingReceivable = contactInvoices.reduce(
    (s, i) => s + Math.max(0, i.amount - i.paidAmount),
    0
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0D2149]/50 backdrop-blur-[1px]">
      <div
        ref={containerRef}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-full max-w-lg bg-white dark:bg-[#172A3A] h-full shadow-2xl border-l border-[#E4E7EC] dark:border-[#29384A] flex flex-col focus:outline-none"
      >
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-[#172A3A] dark:bg-[#208AAE] text-white font-display font-bold text-xs flex items-center justify-center shrink-0">
              {getInitials(contact.name)}
            </div>
            <div className="min-w-0">
              <h2
                id={titleId}
                className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC] truncate"
              >
                {contact.name}
              </h2>
              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                {contact.type === 'CLIENT' ? 'Client' : 'Prospect'} · {contact.city}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={contactAction.loading}
            onClick={handleSafeClose}
            className="p-1.5 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {contactAction.error && (
            <div
              role="alert"
              className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
            >
              {contactAction.error}
            </div>
          )}

          {/* Quick Actions */}
          <div className="grid grid-cols-3 gap-2">
            <a
              href={`tel:${contact.phone}`}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-[#1C2B3D]"
            >
              <Phone className="w-3.5 h-3.5" />
              Appeler
            </a>
            <a
              href={`mailto:${contact.email}`}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-[#1C2B3D]"
            >
              <Mail className="w-3.5 h-3.5" />
              Email
            </a>
            <button
              type="button"
              onClick={() => {
                onClose();
                onCreateQuoteForContact();
              }}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#176C89] dark:bg-[#208AAE] py-2 text-xs font-semibold text-white"
            >
              <FileText className="w-3.5 h-3.5" />
              Devis
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4">
              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">Total facturé</p>
              <p className="font-display text-lg font-bold tabular-nums mt-1">
                {maskAmount(formatMoney(totalBilled, contact.currency), hideBalances, contact.currency)}
              </p>
            </div>
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4">
              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">Reste à recevoir</p>
              <p className="font-display text-lg font-bold tabular-nums text-[#B7791F] dark:text-[#E8B75D] mt-1">
                {maskAmount(
                  formatMoney(remainingReceivable, contact.currency),
                  hideBalances,
                  contact.currency
                )}
              </p>
            </div>
          </div>

          {/* Tabs */}
          <div className="flex items-center gap-1 border-b border-[#E4E7EC] dark:border-[#29384A] overflow-x-auto">
            {(['aperçu', 'devis', 'factures', 'paiements', 'notes'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`px-3 py-2 text-xs font-semibold capitalize border-b-2 whitespace-nowrap transition-colors ${
                  tab === t
                    ? 'border-[#176C89] text-[#176C89] dark:text-[#48A9C9]'
                    : 'border-transparent text-[#667085] dark:text-[#AAB6C5]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          {tab === 'aperçu' && (
            <div className="space-y-4 text-xs">
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4 space-y-2.5">
                <div className="flex justify-between">
                  <span className="text-[#667085]">Téléphone</span>
                  <span className="font-medium">{contact.phone}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Email</span>
                  <span className="font-medium">{contact.email}</span>
                </div>
                <div className="flex justify-between items-center pt-2 border-t border-[#E4E7EC] dark:border-[#29384A]">
                  <span className="text-[#667085]">Étape pipeline</span>
                  <select
                    value={contact.pipelineStatus}
                    disabled={contactAction.loading}
                    onChange={(e) =>
                      void contactAction.run(() =>
                        onUpdatePipeline(contact.id, e.target.value as PipelineStatus)
                      )
                    }
                    className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-2.5 py-1 text-xs disabled:opacity-50"
                  >
                    <option value="Nouveau">Nouveau</option>
                    <option value="Contacté">Contacté</option>
                    <option value="Intéressé">Intéressé</option>
                    <option value="Proposition envoyée">Proposition envoyée</option>
                    <option value="Gagné">Gagné / Client</option>
                    <option value="Perdu">Perdu</option>
                  </select>
                </div>
              </div>
              {contact.type === 'PROSPECT' && (
                <button
                  type="button"
                  disabled={contactAction.loading}
                  onClick={() => void contactAction.run(() => onConvertProspect(contact.id))}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#21845B] py-2.5 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {contactAction.loading && (
                    <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                  )}
                  {contactAction.loading
                    ? 'Conversion en cours...'
                    : 'Convertir ce prospect en client (conserver l’historique)'}
                </button>
              )}
            </div>
          )}

          {tab === 'devis' && (
            <div className="space-y-2">
              {contactQuotes.length === 0 ? (
                <p className="text-xs text-[#667085]">Aucun devis pour ce contact.</p>
              ) : (
                contactQuotes.map((q) => (
                  <div key={q.id} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-mono-code font-semibold">{q.reference ?? 'Référence en attente'}</p>
                      <p className="text-[11px] text-[#667085]">{q.status}</p>
                    </div>
                    <span className="font-display font-bold tabular-nums">
                      {maskAmount(formatMoney(q.amount, q.currency), hideBalances, q.currency)}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'factures' && (
            <div className="space-y-2">
              {contactInvoices.length === 0 ? (
                <p className="text-xs text-[#667085]">Aucune facture pour ce contact.</p>
              ) : (
                contactInvoices.map((i) => (
                  <div key={i.id} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-mono-code font-semibold">{i.reference ?? 'Référence en attente'}</p>
                      <p className="text-[11px] text-[#667085]">Échéance : {formatShortDate(i.dueDate)}</p>
                    </div>
                    <StatusBadge
                      tone={i.status === 'PAYÉE' ? 'success' : i.status === 'PARTIELLE' ? 'warning' : 'danger'}
                      label={i.status}
                    />
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'paiements' && (
            <div className="space-y-2">
              {contactPayments.length === 0 ? (
                <p className="text-xs text-[#667085]">Aucun paiement enregistré.</p>
              ) : (
                contactPayments.map((p) => (
                  <div key={p.id} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-semibold">
                        {p.referenceCode && (
                          <span className="font-mono-code text-[#176C89] dark:text-[#48A9C9] mr-1.5">
                            {p.referenceCode}
                          </span>
                        )}
                        {p.method}
                      </p>
                      <p className="text-[11px] text-[#667085]">
                        {formatShortDate(p.paidAt)} · {p.invoiceRef}
                      </p>
                    </div>
                    <span className="font-display font-bold tabular-nums text-[#21845B]">
                      {maskAmount(formatMoney(p.amount, p.currency), hideBalances, p.currency)}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'notes' && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4 text-xs text-[#667085] dark:text-[#AAB6C5]">
              {contact.notes || 'Aucune note interne enregistrée pour ce contact.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   4. Invoice Detail Drawer (Multi-paiements + Avoir, PDF Page 30)
   ========================================================= */
export const InvoiceDetailDrawer: React.FC<{
  invoice: InvoiceItem | null;
  business?: BusinessSpace | null;
  payments: BusinessPayment[];
  hideBalances: boolean;
  onClose: () => void;
  onRecordPayment: () => void;
  onCreateCreditNote: (invoice: InvoiceItem) => Promise<void> | void;
}> = ({
  invoice,
  business,
  payments,
  hideBalances,
  onClose,
  onRecordPayment,
  onCreateCreditNote,
}) => {
  const creditAction = useAsyncAction({
    fallbackError: 'Impossible d’émettre cet avoir d’annulation.',
  });

  const prevInvoiceIdRef = useRef<string | null>(null);

  useEffect(() => {
    const currentId = invoice?.id ?? null;
    if (currentId === prevInvoiceIdRef.current) return;
    prevInvoiceIdRef.current = currentId;
    creditAction.clearError();
  }, [invoice?.id, creditAction.clearError]);

  const handleSafeClose = () => {
    if (creditAction.loading) return;
    creditAction.clearError();
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(invoice),
    onClose: handleSafeClose,
    isBusy: creditAction.loading,
    trapFocus: false,
  });

  if (!invoice) return null;
  const relatedPayments = payments.filter(
    (p) =>
      p.businessSpaceId === invoice.businessSpaceId &&
      (p.invoiceId ? p.invoiceId === invoice.id : p.invoiceRef === invoice.reference)
  );
  const pct = Math.min(100, Math.round((invoice.paidAmount / Math.max(1, invoice.amount)) * 100));
  const remaining = Math.max(0, invoice.amount - invoice.paidAmount);

  const handleEmitCreditNote = async () => {
    if (creditAction.loading) return;
    const res = await creditAction.run(() => onCreateCreditNote(invoice));
    if (res.ok) {
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0D2149]/50 backdrop-blur-[1px]">
      <div
        ref={containerRef}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-full max-w-md bg-white dark:bg-[#172A3A] h-full shadow-2xl border-l border-[#E4E7EC] dark:border-[#29384A] flex flex-col focus:outline-none"
      >
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between">
          <div>
            <p className="font-mono-code text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]">
              {invoice.reference ?? 'Référence en attente'}
            </p>
            <h2
              id={titleId}
              className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              {invoice.clientName}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => downloadA5Pdf({
                kind: 'FACTURE',
                title: invoice.invoiceType,
                reference: invoice.reference ?? invoice.id,
                date: formatShortDate(invoice.issuedAt),
                status: invoice.status,
                issuerName: business?.name ?? 'Émetteur',
                issuerDetails: [
                  business?.legalForm,
                  business?.ifuNumber ? `IFU : ${business.ifuNumber}` : undefined,
                  business?.rccmNumber ? `RCCM : ${business.rccmNumber}` : undefined,
                  business?.countryCode,
                ].filter((value): value is string => Boolean(value)),
                recipientName: invoice.clientName,
                rows: [
                  { label: 'Date d’échéance', value: formatShortDate(invoice.dueDate) },
                  { label: 'Montant encaissé', value: formatMoney(invoice.paidAmount, invoice.currency) },
                  { label: 'Reste à payer', value: formatMoney(remaining, invoice.currency) },
                  ...(invoice.quoteRef ? [{ label: 'Devis d’origine', value: invoice.quoteRef }] : []),
                  ...relatedPayments.map((payment, index) => ({
                    label: `Paiement ${index + 1} · ${payment.method}`,
                    value: `${formatShortDate(payment.paidAt)} · ${formatMoney(payment.amount, payment.currency)}`,
                  })),
                ],
                items: [{
                  description: invoice.invoiceType,
                  quantity: 1,
                  unitPrice: invoice.amount,
                  total: invoice.amount,
                }],
                totalLabel: 'TOTAL FACTURÉ',
                totalValue: formatMoney(invoice.amount, invoice.currency),
                footer: 'Facture générée par Nka Wari. Vérifiez les mentions légales et fiscales applicables avant émission.',
              }, `facture-${invoice.reference ?? invoice.id}`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] px-2.5 py-1.5 text-[11px] font-semibold text-[#176C89] dark:text-[#48A9C9]"
              aria-label="Télécharger la facture en PDF A5"
            >
              <Download className="w-3.5 h-3.5" />
              PDF A5
            </button>
            <button
              type="button"
              disabled={creditAction.loading}
              onClick={handleSafeClose}
              className="p-1.5 text-[#667085] disabled:opacity-40"
              aria-label="Fermer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {creditAction.error && (
            <div
              role="alert"
              className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
            >
              {creditAction.error}
            </div>
          )}

          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#667085]">
                <Lock className="w-3.5 h-3.5" />
                {invoice.invoiceType} (verrouillée)
              </span>
              <StatusBadge
                tone={invoice.status === 'PAYÉE' ? 'success' : invoice.status === 'PARTIELLE' ? 'warning' : 'danger'}
                label={invoice.status}
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="font-semibold">{pct} % réglé</span>
                <span className="tabular-nums text-[#667085]">
                  {maskAmount(formatMoney(invoice.paidAmount, invoice.currency), hideBalances, invoice.currency)} /{' '}
                  {maskAmount(formatMoney(invoice.amount, invoice.currency), hideBalances, invoice.currency)}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden">
                <div className="h-full rounded-full bg-[#21845B]" style={{ width: `${pct}%` }} />
              </div>
            </div>

            <div className="flex justify-between items-center pt-2 border-t border-[#E4E7EC] dark:border-[#29384A] text-xs">
              <span className="text-[#667085]">Reste à recevoir</span>
              <span className="font-display text-base font-bold tabular-nums text-[#B7791F] dark:text-[#E8B75D]">
                {maskAmount(formatMoney(remaining, invoice.currency), hideBalances, invoice.currency)}
              </span>
            </div>

            {(invoice.quoteRef || invoice.linkedInvoiceRef || invoice.creditNoteRef) && (
              <div className="pt-2 border-t border-[#E4E7EC] dark:border-[#29384A] space-y-1 text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                {invoice.quoteRef && (
                  <p>
                    Devis d’origine :{' '}
                    <span className="font-mono-code font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                      {invoice.quoteRef}
                    </span>
                  </p>
                )}
                {invoice.linkedInvoiceRef && (
                  <p>
                    Facture d’origine :{' '}
                    <span className="font-mono-code font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                      {invoice.linkedInvoiceRef}
                    </span>
                  </p>
                )}
                {invoice.creditNoteRef && invoice.invoiceType !== 'Avoir' && (
                  <p>
                    Annulée par l’avoir :{' '}
                    <span className="font-mono-code font-semibold text-[#B9314F] dark:text-[#F07891]">
                      {invoice.creditNoteRef}
                    </span>
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Paiements associés */}
          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                Historique multi-paiements ({relatedPayments.length})
              </h3>
              {remaining > 0 && invoice.status !== 'ANNULÉE' && (
                <button
                  type="button"
                  disabled={creditAction.loading}
                  onClick={() => {
                    onClose();
                    onRecordPayment();
                  }}
                  className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline disabled:opacity-50"
                >
                  + Enregistrer un paiement
                </button>
              )}
            </div>
            {relatedPayments.length === 0 ? (
              <p className="text-xs text-[#667085]">Aucun encaissement rattaché pour le moment.</p>
            ) : (
              <div className="space-y-2">
                {relatedPayments.map((p, idx) => (
                  <div key={p.id} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium">
                        {idx + 1}.{' '}
                        {p.referenceCode && (
                          <span className="font-mono-code text-[#176C89] dark:text-[#48A9C9] mr-1">
                            {p.referenceCode} ·
                          </span>
                        )}
                        {p.method}
                      </p>
                      <p className="text-[11px] text-[#667085]">
                        {formatShortDate(p.paidAt)} · {p.status}
                      </p>
                    </div>
                    <span className="font-display font-bold tabular-nums text-[#21845B]">
                      {maskAmount(formatMoney(p.amount, p.currency), hideBalances, p.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {invoice.invoiceType !== 'Avoir' && invoice.status !== 'ANNULÉE' && (
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4 space-y-2.5 text-xs">
              <p className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                Procédure d’avoir ou d’annulation traçable
              </p>
              <p className="text-[#667085] dark:text-[#AAB6C5]">
                Une facture émise est verrouillée. Toute correction s’effectue par émission d’un avoir lié.
              </p>
              <button
                type="button"
                disabled={creditAction.loading}
                onClick={handleEmitCreditNote}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[#B9314F]/40 bg-[#B9314F]/10 py-2 text-xs font-semibold text-[#B9314F] dark:text-[#F07891] disabled:opacity-50"
              >
                {creditAction.loading && (
                  <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                )}
                {creditAction.loading ? 'Émission en cours...' : 'Émettre un avoir d’annulation'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

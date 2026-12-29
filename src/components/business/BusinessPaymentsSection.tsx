import React from 'react';
import { CreditCard, Download, Loader2, Plus } from 'lucide-react';
import type {
  BusinessPayment,
  BusinessSpace,
  InvoiceItem,
  ReminderLogEntry,
} from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, formatShortDate, maskAmount } from '../../utils/format.ts';
import { downloadA5Pdf } from '../../utils/pdf-document.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export type BusinessPaymentSubTab = 'payments' | 'methods' | 'receivables';

export interface BusinessPaymentsSectionProps {
  business?: BusinessSpace | null;
  scopedPayments: BusinessPayment[];
  overdueInvoices: InvoiceItem[];
  reminderLogs: ReminderLogEntry[];
  hideBalances: boolean;
  paymentSubTab: BusinessPaymentSubTab;
  onPaymentSubTabChange: (tab: BusinessPaymentSubTab) => void;
  isActionLoading: boolean;
  busyActionId: string | null;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenPaymentModal: () => void;
  onApproveReminder: (actionId: string, invoiceRef: string, stage: string) => void;
}

export const BusinessPaymentsSection: React.FC<BusinessPaymentsSectionProps> = ({
  business,
  scopedPayments,
  overdueInvoices,
  reminderLogs,
  hideBalances,
  paymentSubTab,
  onPaymentSubTabChange,
  isActionLoading,
  busyActionId,
  moduleStates,
  onRetryModule,
  onOpenPaymentModal,
  onApproveReminder,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Paiements et encaissements
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Seul un paiement « Confirmé » produit un encaissement. Les paiements « En attente » ne réduisent pas les créances.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenPaymentModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Nouvel encaissement
        </button>
      </div>

      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des paiements et relances..." rows={3} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Paiements et encaissements indisponibles"
          message={moduleStates.businessOps.error ?? 'Impossible de charger les encaissements.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (
        <>
          <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A] w-fit">
            {(
              [
                { id: 'payments', label: 'Encaissements' },
                { id: 'methods', label: 'Moyens de paiement' },
                { id: 'receivables', label: 'À recevoir & Relances' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onPaymentSubTabChange(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                  paymentSubTab === tab.id
                    ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {paymentSubTab === 'payments' &&
            (scopedPayments.length === 0 ? (
              <EmptyState
                title="Aucun encaissement enregistré"
                description="Enregistrez un encaissement confirmé ou en attente sur une facture."
                actionLabel="Nouvel encaissement"
                onAction={onOpenPaymentModal}
              />
            ) : (
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E7EC] dark:border-[#29384A] text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                        <th className="py-3 px-5">Date</th>
                        <th className="py-3 px-4">Référence</th>
                        <th className="py-3 px-4">Facture</th>
                        <th className="py-3 px-4">Moyen & compte de destination</th>
                        <th className="py-3 px-4">Confirmation</th>
                        <th className="py-3 px-5 text-right">Montant (frais séparés)</th>
                        <th className="py-3 px-4 text-right">Document</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                      {scopedPayments.map((p) => (
                        <tr key={p.id}>
                          <td className="py-3 px-5 text-xs text-[#667085] dark:text-[#AAB6C5] tabular-nums">
                            {formatShortDate(p.paidAt)}
                          </td>
                          <td className="py-3 px-4 font-mono-code text-xs text-[#176C89] dark:text-[#48A9C9]">
                            {p.referenceCode ?? 'En attente'}
                          </td>
                          <td className="py-3 px-4 font-mono-code text-xs text-[#172A3A] dark:text-[#F8FAFC]">
                            {p.invoiceRef}
                          </td>
                          <td className="py-3 px-4">
                            <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                              {p.method}
                            </p>
                            <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                              Vers : {p.destinationAccount}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <StatusBadge
                              tone={
                                p.status === 'Confirmé'
                                  ? 'success'
                                  : p.status === 'En attente'
                                  ? 'warning'
                                  : 'danger'
                              }
                              label={p.status}
                            />
                          </td>
                          <td className="py-3 px-5 text-right">
                            <p className="font-display text-xs font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                              {maskAmount(formatMoney(p.amount, p.currency), hideBalances, p.currency)}
                            </p>
                            {p.fees > 0 && (
                              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] tabular-nums">
                                Frais : {maskAmount(formatMoney(p.fees, p.currency), hideBalances, p.currency)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => downloadA5Pdf({
                                kind: 'REÇU',
                                title: p.status === 'Confirmé' ? 'Reçu d’encaissement' : 'Avis d’encaissement',
                                reference: p.referenceCode ?? p.id,
                                date: formatShortDate(p.paidAt),
                                status: p.status,
                                issuerName: business?.name ?? 'Émetteur',
                                issuerDetails: [
                                  business?.legalForm,
                                  business?.ifuNumber ? `IFU : ${business.ifuNumber}` : undefined,
                                  business?.rccmNumber ? `RCCM : ${business.rccmNumber}` : undefined,
                                  business?.countryCode,
                                ].filter((value): value is string => Boolean(value)),
                                recipientName: 'Client',
                                rows: [
                                  { label: 'Facture concernée', value: p.invoiceRef },
                                  { label: 'Moyen de paiement', value: p.method },
                                  { label: 'Compte destinataire', value: p.destinationAccount },
                                  { label: 'Frais', value: formatMoney(p.fees, p.currency) },
                                  { label: 'Identifiant du paiement', value: p.id },
                                ],
                                totalLabel: 'MONTANT ENCAISSÉ',
                                totalValue: formatMoney(p.amount, p.currency),
                                totalColor: 'income',
                                footer: p.status === 'Confirmé'
                                  ? 'Reçu généré par Nka Wari. Conservez-le avec la facture correspondante.'
                                  : 'Avis provisoire : ce paiement est encore en attente et ne constitue pas un encaissement confirmé.',
                              }, `recu-encaissement-${p.referenceCode ?? p.id}`)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]"
                              aria-label="Télécharger le reçu d’encaissement en PDF A5"
                            >
                              <Download className="w-3.5 h-3.5" />
                              PDF
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}

          {paymentSubTab === 'methods' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { name: 'Mobile Money BF', detail: 'Orange Money, Moov Money, Telecel Money (saisie manuelle)' },
                { name: 'Virement bancaire', detail: 'BOA, Coris Bank, Ecobank (rapprochement manuel)' },
                { name: 'Espèces / Caisse', detail: 'Encaissements comptoir et reçus manuels' },
                { name: 'Carte bancaire', detail: 'TPE / règlement par carte saisi manuellement' },
              ].map((m) => (
                <div key={m.name} className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <CreditCard className="w-4 h-4 text-[#208AAE]" />
                    <StatusBadge tone="success" label="Actif (manuel)" />
                  </div>
                  <h3 className="font-display text-sm font-bold">{m.name}</h3>
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">{m.detail}</p>
                </div>
              ))}
            </div>
          )}

          {paymentSubTab === 'receivables' && (
            <div className="space-y-4">
              {overdueInvoices.map((inv) => (
                <div
                  key={inv.id}
                  className="rounded-xl border border-[#B9314F]/30 bg-[#B9314F]/5 p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <p className="font-mono-code text-xs font-bold text-[#B9314F] dark:text-[#F07891]">
                      {inv.reference ?? 'En attente'} · Échéance dépassée de 8 jours
                    </p>
                    <p className="text-xs font-medium mt-0.5">{inv.clientName}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-display font-bold tabular-nums text-sm">
                      {maskAmount(formatMoney(inv.amount - inv.paidAmount, inv.currency), hideBalances, inv.currency)}
                    </span>
                    <button
                      type="button"
                      disabled={isActionLoading}
                      onClick={() => onApproveReminder(`rem-j7-${inv.id}`, inv.reference ?? inv.id, 'J+7')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-60"
                    >
                      {busyActionId === `rem-j7-${inv.id}` && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      Journaliser relance J+7
                    </button>
                  </div>
                </div>
              ))}

              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3">
                <h3 className="font-display text-sm font-bold">
                  Journal des relances clients (J-3, J, J+3, J+7, J+15)
                </h3>
                <p className="text-[11px] text-[#667085]">
                  L’envoi réel d’e-mail ou WhatsApp reste manuel/externe : chaque relance ci-dessous nécessite une validation humaine pour journalisation.
                </p>
                <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                  {reminderLogs.length === 0 ? (
                    <p className="py-3 text-xs text-[#667085] dark:text-[#AAB6C5]">
                      {overdueInvoices.length === 0
                        ? 'Aucune créance en retard ni relance en attente.'
                        : 'Aucune relance journalisée pour le moment.'}
                    </p>
                  ) : (
                    reminderLogs.map((r) => (
                      <div key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div>
                          <span className="font-mono-code font-semibold">{r.invoiceRef}</span> ·{' '}
                          <span>{r.clientName}</span> · <span className="text-[#667085]">{r.channel}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <StatusBadge
                            tone={r.status === 'Journalisé (manuel)' ? 'success' : 'warning'}
                            label={`${r.stage} · ${r.status}`}
                          />
                          {r.status === 'À valider' && (
                            <button
                              type="button"
                              disabled={isActionLoading}
                              onClick={() => onApproveReminder(`rem-log-${r.id}`, r.invoiceRef, r.stage)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[#176C89] hover:underline disabled:opacity-60"
                            >
                              {busyActionId === `rem-log-${r.id}` && (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              )}
                              Valider
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

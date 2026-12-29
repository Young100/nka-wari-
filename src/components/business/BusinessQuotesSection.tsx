import React from 'react';
import { Download, Loader2, Plus } from 'lucide-react';
import type { BusinessSpace, QuoteItem } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, formatShortDate, maskAmount } from '../../utils/format.ts';
import { downloadA5Pdf } from '../../utils/pdf-document.ts';
import {
  EmptyState,
  MetricCard,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface BusinessQuotesSectionProps {
  business?: BusinessSpace | null;
  scopedQuotes: QuoteItem[];
  pendingQuotesXof: number;
  hideBalances: boolean;
  quoteFilter: string;
  onQuoteFilterChange: (filter: string) => void;
  isActionLoading: boolean;
  busyActionId: string | null;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenQuoteModal: () => void;
  onConvertQuoteToInvoice: (quote: QuoteItem) => void;
}

export const BusinessQuotesSection: React.FC<BusinessQuotesSectionProps> = ({
  business,
  scopedQuotes,
  pendingQuotesXof,
  hideBalances,
  quoteFilter,
  onQuoteFilterChange,
  isActionLoading,
  busyActionId,
  moduleStates,
  onRetryModule,
  onOpenQuoteModal,
  onConvertQuoteToInvoice,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Devis commerciaux
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Une simple consultation ou acceptation via lien ne constitue pas une signature électronique certifiée, ni un encaissement.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenQuoteModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Créer un devis
        </button>
      </div>

      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des devis commerciaux..." rows={3} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Devis commerciaux indisponibles"
          message={moduleStates.businessOps.error ?? 'Impossible de charger les devis.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard label="Total devis" value={String(scopedQuotes.length)} />
            <MetricCard
              label="Montant en attente"
              value={maskAmount(formatMoney(pendingQuotesXof, 'XOF'), hideBalances, 'XOF')}
              tone="info"
            />
            <MetricCard
              label="Devis acceptés"
              value={String(scopedQuotes.filter((q) => q.status === 'Accepté').length)}
              tone="success"
            />
            <MetricCard
              label="Convertis en facture"
              value={String(scopedQuotes.filter((q) => q.status === 'Converti').length)}
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(['ALL', 'Émis', 'Envoyé', 'Consulté', 'Accepté', 'Converti'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => onQuoteFilterChange(st)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium ${
                  quoteFilter === st
                    ? 'border-[#176C89] bg-[#176C89]/10 text-[#176C89] dark:text-[#48A9C9]'
                    : 'border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] text-[#667085]'
                }`}
              >
                {st === 'ALL' ? 'Tous' : st}
              </button>
            ))}
          </div>

          {(() => {
            const filteredQuotes = scopedQuotes.filter(
              (q) => quoteFilter === 'ALL' || q.status === quoteFilter
            );
            if (filteredQuotes.length === 0) {
              return (
                <EmptyState
                  title="Aucun devis enregistré"
                  description="Créez votre premier devis en 4 étapes."
                  actionLabel="Créer un devis"
                  onAction={onOpenQuoteModal}
                />
              );
            }
            return (
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E7EC] dark:border-[#29384A] text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                        <th className="py-3 px-5">Référence</th>
                        <th className="py-3 px-4">Client</th>
                        <th className="py-3 px-4">Validité</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-4 text-right">Montant devis</th>
                        <th className="py-3 px-5 text-right">Conversion</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                      {filteredQuotes.map((q) => (
                        <tr key={q.id}>
                          <td className="py-3 px-5 font-mono-code text-xs text-[#172A3A] dark:text-[#F8FAFC]">
                            {q.reference ?? 'En attente'}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#172A3A] dark:text-[#F8FAFC]">
                            {q.clientName}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#667085] dark:text-[#AAB6C5] tabular-nums">
                            Jusqu’au {formatShortDate(q.validUntil)}
                          </td>
                          <td className="py-3 px-4">
                            <StatusBadge
                              tone={q.status === 'Accepté' || q.status === 'Converti' ? 'success' : 'info'}
                              label={q.status}
                            />
                          </td>
                          <td className="py-3 px-4 text-right font-display text-xs font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                            {maskAmount(formatMoney(q.amount, q.currency), hideBalances, q.currency)}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-3">
                              <button
                                type="button"
                                onClick={() => downloadA5Pdf({
                                  kind: 'DEVIS',
                                  title: 'Devis commercial',
                                  reference: q.reference ?? q.id,
                                  date: formatShortDate(q.issuedAt),
                                  status: q.status,
                                  issuerName: business?.name ?? 'Émetteur',
                                  issuerDetails: [
                                    business?.legalForm,
                                    business?.ifuNumber ? `IFU : ${business.ifuNumber}` : undefined,
                                    business?.rccmNumber ? `RCCM : ${business.rccmNumber}` : undefined,
                                    business?.countryCode,
                                  ].filter((value): value is string => Boolean(value)),
                                  recipientName: q.clientName,
                                  rows: [
                                    { label: 'Valable jusqu’au', value: formatShortDate(q.validUntil) },
                                    ...(q.paymentConditions ? [{ label: 'Conditions de paiement', value: q.paymentConditions }] : []),
                                  ],
                                  items: (q.lines ?? []).map((item) => ({
                                    description: item.description,
                                    quantity: item.quantity,
                                    unitPrice: item.unitPrice,
                                    total: item.quantity * item.unitPrice,
                                  })),
                                  totalLabel: 'TOTAL DU DEVIS',
                                  totalValue: formatMoney(q.amount, q.currency),
                                  footer: 'Devis généré par Nka Wari. Sous réserve des conditions convenues entre les parties.',
                                }, `devis-${q.reference ?? q.id}`)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#667085] hover:text-[#176C89] dark:text-[#AAB6C5] dark:hover:text-[#48A9C9]"
                                aria-label={`Télécharger le devis ${q.reference ?? q.id} en PDF A5`}
                              >
                                <Download className="w-3.5 h-3.5" />
                                PDF
                              </button>
                              {q.status !== 'Converti' ? (
                                <button
                                  type="button"
                                  disabled={isActionLoading}
                                  onClick={() => onConvertQuoteToInvoice(q)}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline disabled:opacity-60"
                                >
                                  {busyActionId === `convert-quote-${q.id}` && (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  )}
                                  Convertir en facture
                                </button>
                              ) : (
                                <span className="text-[11px] text-[#667085]">Facture émise</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
};

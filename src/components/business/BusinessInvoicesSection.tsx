import React from 'react';
import { Lock } from 'lucide-react';
import type { InvoiceItem } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, formatShortDate, maskAmount } from '../../utils/format.ts';
import {
  EmptyState,
  MetricCard,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface BusinessInvoicesSectionProps {
  scopedInvoices: InvoiceItem[];
  billedTotalXof: number;
  unpaidReceivablesXof: number;
  overdueInvoices: InvoiceItem[];
  hideBalances: boolean;
  invoiceFilter: string;
  onInvoiceFilterChange: (filter: string) => void;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onSelectInvoice: (invoice: InvoiceItem) => void;
}

export const BusinessInvoicesSection: React.FC<BusinessInvoicesSectionProps> = ({
  scopedInvoices,
  billedTotalXof,
  unpaidReceivablesXof,
  overdueInvoices,
  hideBalances,
  invoiceFilter,
  onInvoiceFilterChange,
  moduleStates,
  onRetryModule,
  onSelectInvoice,
}) => {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Factures clients
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Cliquez sur une facture pour consulter sa barre de progression, l’historique multi-paiements et la procédure d’avoir.
        </p>
      </div>

      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des factures clients..." rows={3} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Factures indisponibles"
          message={moduleStates.businessOps.error ?? 'Impossible de charger les factures.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard
              label="Total facturé"
              value={maskAmount(formatMoney(billedTotalXof, 'XOF'), hideBalances, 'XOF')}
            />
            <MetricCard
              label="Total encaissé"
              value={maskAmount(
                formatMoney(
                  scopedInvoices.reduce((s, i) => s + i.paidAmount, 0),
                  'XOF'
                ),
                hideBalances,
                'XOF'
              )}
              tone="success"
            />
            <MetricCard
              label="Reste à recevoir"
              value={maskAmount(formatMoney(unpaidReceivablesXof, 'XOF'), hideBalances, 'XOF')}
              tone="warning"
            />
            <MetricCard
              label="En retard"
              value={String(overdueInvoices.length)}
              tone="danger"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(['ALL', 'ÉMISE', 'PARTIELLE', 'PAYÉE', 'EN_RETARD', 'ANNULÉE'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => onInvoiceFilterChange(st)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium ${
                  invoiceFilter === st
                    ? 'border-[#176C89] bg-[#176C89]/10 text-[#176C89] dark:text-[#48A9C9]'
                    : 'border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] text-[#667085]'
                }`}
              >
                {st === 'ALL' ? 'Toutes' : st}
              </button>
            ))}
          </div>

          {(() => {
            const filteredInvoices = scopedInvoices.filter(
              (i) => invoiceFilter === 'ALL' || i.status === invoiceFilter
            );
            if (filteredInvoices.length === 0) {
              return (
                <EmptyState
                  title="Aucune facture enregistrée"
                  description="Les factures verrouillées apparaîtront ici dès leur création ou conversion depuis un devis."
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
                        <th className="py-3 px-4">Client & type</th>
                        <th className="py-3 px-4">Échéance</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-4 text-right">Encaissé</th>
                        <th className="py-3 px-5 text-right">Reste à payer</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                      {filteredInvoices.map((inv) => {
                        const remaining = Math.max(0, inv.amount - inv.paidAmount);
                        return (
                          <tr
                            key={inv.id}
                            onClick={() => onSelectInvoice(inv)}
                            className="hover:bg-slate-50/70 dark:hover:bg-[#1C2B3D]/50 cursor-pointer"
                          >
                            <td className="py-3 px-5 font-mono-code text-xs text-[#172A3A] dark:text-[#F8FAFC]">
                              <span className="inline-flex items-center gap-1">
                                {inv.locked && <Lock className="w-3 h-3 text-[#667085]" />}
                                {inv.reference ?? 'En attente'}
                              </span>
                            </td>
                            <td className="py-3 px-4">
                              <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                                {inv.clientName}
                              </p>
                              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                                {inv.invoiceType}
                                {inv.quoteRef ? ` · Devis ${inv.quoteRef}` : ''}
                                {inv.linkedInvoiceRef
                                  ? ` · Sur ${inv.linkedInvoiceRef}`
                                  : inv.creditNoteRef
                                  ? ` · Avoir ${inv.creditNoteRef}`
                                  : ''}
                              </p>
                            </td>
                            <td className="py-3 px-4 text-xs text-[#667085] dark:text-[#AAB6C5] tabular-nums">
                              {formatShortDate(inv.dueDate)}
                            </td>
                            <td className="py-3 px-4">
                              <StatusBadge
                                tone={
                                  inv.status === 'PAYÉE'
                                    ? 'success'
                                    : inv.status === 'PARTIELLE'
                                    ? 'warning'
                                    : 'danger'
                                }
                                label={inv.status}
                              />
                            </td>
                            <td className="py-3 px-4 text-right font-display text-xs font-semibold tabular-nums text-[#21845B] dark:text-[#55C99A]">
                              {maskAmount(formatMoney(inv.paidAmount, inv.currency), hideBalances, inv.currency)}
                            </td>
                            <td className="py-3 px-5 text-right font-display text-xs font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                              {maskAmount(formatMoney(remaining, inv.currency), hideBalances, inv.currency)}
                            </td>
                          </tr>
                        );
                      })}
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

import React from 'react';
import { Loader2, Plus, UserCheck } from 'lucide-react';
import type { ClientProspect, PipelineStatus } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, getInitials, maskAmount } from '../../utils/format.ts';
import {
  EmptyState,
  MetricCard,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export type BusinessClientTab = 'ALL' | 'CLIENT' | 'PROSPECT';

const PIPELINE_STAGES: Array<{ key: PipelineStatus; label: string }> = [
  { key: 'Nouveau', label: 'Nouveau' },
  { key: 'Contacté', label: 'Contacté' },
  { key: 'Intéressé', label: 'Intéressé' },
  { key: 'Proposition envoyée', label: 'Proposition' },
  { key: 'Gagné', label: 'Gagné' },
];

export interface BusinessClientsSectionProps {
  scopedClients: ClientProspect[];
  hideBalances: boolean;
  clientTab: BusinessClientTab;
  onClientTabChange: (tab: BusinessClientTab) => void;
  isActionLoading: boolean;
  busyActionId: string | null;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenContactModal: () => void;
  onSelectContact: (contact: ClientProspect) => void;
  onConvertProspect: (clientId: string) => void;
}

export const BusinessClientsSection: React.FC<BusinessClientsSectionProps> = ({
  scopedClients,
  hideBalances,
  clientTab,
  onClientTabChange,
  isActionLoading,
  busyActionId,
  moduleStates,
  onRetryModule,
  onOpenContactModal,
  onSelectContact,
  onConvertProspect,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Clients et prospects
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Pipeline commercial 5 étapes et fiche contact complète sans perte d’historique lors de la conversion.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenContactModal}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Nouveau contact
        </button>
      </div>

      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des clients et prospects..." rows={3} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Clients et prospects indisponibles"
          message={moduleStates.businessOps.error ?? 'Impossible de charger vos contacts commerciaux.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <MetricCard label="Total contacts" value={String(scopedClients.length)} />
            <MetricCard
              label="Clients actifs"
              value={String(scopedClients.filter((c) => c.type === 'CLIENT').length)}
              tone="success"
            />
            <MetricCard
              label="Prospects en pipeline"
              value={String(scopedClients.filter((c) => c.type === 'PROSPECT').length)}
              tone="info"
            />
          </div>

          {/* Pipeline commercial visuel (PDF Page 27) */}
          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3">
            <h2 className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Pipeline commercial (5 étapes)
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {PIPELINE_STAGES.map((st) => {
                const count = scopedClients.filter((c) => c.pipelineStatus === st.key).length;
                const pct = Math.round((count / Math.max(1, scopedClients.length)) * 100);
                return (
                  <div key={st.key} className="rounded-lg border border-[#E4E7EC] dark:border-[#29384A] p-3">
                    <div className="flex justify-between text-xs mb-1.5">
                      <span className="font-medium truncate">{st.label}</span>
                      <span className="font-display font-bold">{count}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden">
                      <div className="h-full rounded-full bg-[#208AAE]" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A]">
              {(
                [
                  { id: 'ALL', label: 'Tous' },
                  { id: 'CLIENT', label: 'Clients' },
                  { id: 'PROSPECT', label: 'Prospects' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onClientTabChange(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                    clientTab === tab.id
                      ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                      : 'text-[#667085] dark:text-[#AAB6C5]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {(() => {
            const filteredClients = scopedClients.filter(
              (c) => clientTab === 'ALL' || c.type === clientTab
            );
            if (filteredClients.length === 0) {
              return (
                <EmptyState
                  title="Aucun client ou prospect"
                  description="Ajoutez votre premier contact pour démarrer votre pipeline commercial."
                  actionLabel="Nouveau contact"
                  onAction={onOpenContactModal}
                />
              );
            }
            return (
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E4E7EC] dark:border-[#29384A] text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                        <th className="py-3 px-5">Contact / Organisation</th>
                        <th className="py-3 px-4">Pipeline</th>
                        <th className="py-3 px-4">Localisation</th>
                        <th className="py-3 px-4 text-right">Volume facturé</th>
                        <th className="py-3 px-5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                      {filteredClients.map((c) => (
                        <tr
                          key={c.id}
                          onClick={() => onSelectContact(c)}
                          className="hover:bg-slate-50/70 dark:hover:bg-[#1C2B3D]/50 cursor-pointer"
                        >
                          <td className="py-3 px-5">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full bg-[#172A3A] dark:bg-[#208AAE] text-white text-[11px] font-display font-bold flex items-center justify-center shrink-0">
                                {getInitials(c.name)}
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                                  {c.name}
                                </p>
                                <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                                  {c.phone} · {c.email}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <StatusBadge
                              tone={
                                c.pipelineStatus === 'Gagné' || c.pipelineStatus === 'Client'
                                  ? 'success'
                                  : c.pipelineStatus === 'Perdu'
                                  ? 'danger'
                                  : 'info'
                              }
                              label={c.pipelineStatus}
                            />
                          </td>
                          <td className="py-3 px-4 text-xs text-[#667085] dark:text-[#AAB6C5]">
                            {c.city}
                          </td>
                          <td className="py-3 px-4 text-right font-display text-xs font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                            {maskAmount(formatMoney(c.totalBilled, c.currency), hideBalances, c.currency)}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap">
                            {c.type === 'PROSPECT' ? (
                              <button
                                type="button"
                                disabled={isActionLoading}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onConvertProspect(c.id);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline disabled:opacity-60"
                              >
                                {busyActionId === `convert-client-${c.id}` ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <UserCheck className="w-3.5 h-3.5" />
                                )}
                                Convertir en client
                              </button>
                            ) : (
                              <span className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                                Ouvrir la fiche
                              </span>
                            )}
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

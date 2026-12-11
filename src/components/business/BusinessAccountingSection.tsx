import React from 'react';
import { Building2, Calendar } from 'lucide-react';
import type { BusinessSpace, TaxCalendarItem } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import {
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface BusinessAccountingSectionProps {
  business: BusinessSpace;
  taxCalendar: TaxCalendarItem[];
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const BusinessAccountingSection: React.FC<BusinessAccountingSectionProps> = ({
  business,
  taxCalendar,
  moduleStates,
  onRetryModule,
}) => {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Comptabilité et fiscalité (Burkina Faso · SYSCOHADA)
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Calendrier fiscal indicatif (CGI 2026 / Loi de finances 2026) et état transparent des modules. Le dépôt fiscal reste externe.
        </p>
      </div>

      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement de la comptabilité et fiscalité..." rows={3} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Module comptabilité indisponible"
          message={moduleStates.businessOps.error ?? 'Impossible de charger les échéances fiscales.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-1.5">
              <StatusBadge tone="success" label="Disponible" />
              <h3 className="font-display text-sm font-bold pt-1">Facturation commerciale</h3>
              <p className="text-[11px] text-[#667085]">Devis, factures verrouillées et avoirs traçables.</p>
            </div>
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-1.5">
              <StatusBadge tone="info" label="Prévue" />
              <h3 className="font-display text-sm font-bold pt-1">Préparation FEC / SYSCOHADA</h3>
              <p className="text-[11px] text-[#667085]">Export structuré pour votre expert-comptable.</p>
            </div>
            <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4 space-y-1.5">
              <StatusBadge tone="warning" label="Sous condition" />
              <h3 className="font-display text-sm font-bold pt-1">Certification officielle eSINTAX</h3>
              <p className="text-[11px] text-[#667085]">
                Aucune mention « Facture certifiée » n’est affichée sans homologation DGI réelle.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <Calendar className="w-4 h-4 text-[#208AAE]" />
              <h2 className="font-display text-sm font-bold">
                Calendrier fiscal indicatif — Exemple (TVA & obligations)
              </h2>
            </div>
            <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
              {taxCalendar.length === 0 ? (
                <p className="py-3 text-xs text-[#667085] dark:text-[#AAB6C5]">
                  Aucune échéance fiscale configurée pour cet espace.
                </p>
              ) : (
                taxCalendar.map((item) => (
                  <div key={item.id} className="py-3.5 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono-code text-xs font-bold">{item.code}</span>
                        <span className="text-xs font-semibold">{item.title}</span>
                      </div>
                      <p className="text-[11px] text-[#667085] mt-0.5">
                        {item.periodLabel} · {item.dueDateLabel}
                      </p>
                      <p className="text-[11px] text-[#667085] mt-1">{item.note}</p>
                    </div>
                    <StatusBadge
                      tone={
                        item.status === 'À préparer'
                          ? 'info'
                          : item.status === 'À calculer'
                          ? 'warning'
                          : 'neutral'
                      }
                      label={item.status}
                    />
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 flex items-center gap-3 text-xs">
            <Building2 className="w-5 h-5 text-[#208AAE] shrink-0" />
            <div>
              <p className="font-display font-bold">{business.name}</p>
              <p className="text-[#667085]">
                IFU : {business.ifuNumber || 'Non renseigné'} · RCCM : {business.rccmNumber || 'Non renseigné'} · Régime défini manuellement
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

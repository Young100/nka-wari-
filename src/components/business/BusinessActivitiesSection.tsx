import React from 'react';
import { Plus } from 'lucide-react';
import type {
  Activity,
  BusinessModuleKey,
  FinancialAccount,
} from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import type { ModalKind } from '../SpaceModals.tsx';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface BusinessActivitiesSectionProps {
  businessName: string;
  activities: Activity[];
  accounts: FinancialAccount[];
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
  onOpenModal: (modal: ModalKind) => void;
  onSelectActivity: (activityId: string | 'ALL') => void;
  onNavigateModule: (module: BusinessModuleKey) => void;
}

export const BusinessActivitiesSection: React.FC<BusinessActivitiesSectionProps> = ({
  businessName,
  activities,
  accounts,
  moduleStates,
  onRetryModule,
  onOpenModal,
  onSelectActivity,
  onNavigateModule,
}) => {
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Activités de {businessName}
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
            Aucune donnée n’est mélangée entre activités sans opération explicite et autorisée.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenModal('new_activity')}
          className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Ajouter une activité
        </button>
      </div>

      {moduleStates?.spaces.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des activités..." rows={2} />
      ) : moduleStates?.spaces.status === 'error' ? (
        <ModuleErrorState
          title="Activités indisponibles"
          message={moduleStates.spaces.error ?? 'Impossible de charger les activités.'}
          onRetry={onRetryModule ? () => void onRetryModule('spaces') : undefined}
        />
      ) : activities.length === 0 ? (
        <EmptyState
          title="Aucune activité configurée"
          description="Ajoutez une activité pour isoler ses comptes, clients et écritures."
          actionLabel="Ajouter une activité"
          onAction={() => onOpenModal('new_activity')}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {activities.map((act) => (
            <div
              key={act.id}
              className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5"
            >
              <div className="flex items-center justify-between text-xs text-[#667085] dark:text-[#AAB6C5]">
                <span className="font-mono-code">{act.code}</span>
                <StatusBadge tone="success" label="Active" />
              </div>
              <h3 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-2">
                {act.name}
              </h3>
              <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">{act.sector}</p>
              <div className="mt-4 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between">
                <span className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                  {accounts.filter((a) => a.activityId === act.id).length} compte(s) rattaché(s)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onSelectActivity(act.id);
                    onNavigateModule('overview');
                  }}
                  className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
                >
                  Isoler cette activité
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

import React from 'react';
import type { TeamMember } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface BusinessTeamSectionProps {
  businessId: string;
  team: TeamMember[];
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const BusinessTeamSection: React.FC<BusinessTeamSectionProps> = ({
  businessId,
  team,
  moduleStates,
  onRetryModule,
}) => {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Collaborateurs et permissions (Mode CUSTOM)
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Rôles prédéfinis (Owner, Admin, Accountant, Member). Une permission explicitement refusée est toujours prioritaire sur le rôle.
        </p>
      </div>
      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des collaborateurs..." rows={2} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Collaborateurs indisponibles"
          message={moduleStates.businessOps.error ?? 'Impossible de charger les collaborateurs.'}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (() => {
        const scopedTeam = team.filter((m) => m.businessSpaceId === businessId);
        if (scopedTeam.length === 0) {
          return (
            <EmptyState
              title="Aucun collaborateur rattaché"
              description="Seul votre compte utilisateur est actuellement rattaché à cet espace professionnel."
            />
          );
        }
        return (
          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E4E7EC] dark:border-[#29384A] text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                    <th className="py-3 px-5">Collaborateur</th>
                    <th className="py-3 px-4">Rôle</th>
                    <th className="py-3 px-4">Activités affectées</th>
                    <th className="py-3 px-5">Restrictions explicites</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                  {scopedTeam.map((m) => (
                    <tr key={m.id}>
                      <td className="py-3 px-5">
                        <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                          {m.fullName}
                        </p>
                        <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                          {m.email}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <StatusBadge
                          tone={m.role === 'Owner' ? 'info' : 'neutral'}
                          label={m.role}
                        />
                      </td>
                      <td className="py-3 px-4 text-xs text-[#667085] dark:text-[#AAB6C5]">
                        {m.activityScope}
                      </td>
                      <td className="py-3 px-5 text-xs text-[#B9314F] dark:text-[#F07891]">
                        {m.customDeniedModules.length > 0
                          ? `Refusé : ${m.customDeniedModules.join(', ')}`
                          : 'Aucune restriction'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

import React from 'react';
import type { SubscriptionPlan } from '../../shared/types.ts';
import type {
  ModuleLoadMap,
  WorkspaceModuleKey,
} from '../../hooks/useWorkspaceController.ts';
import { formatMoney, formatShortDate, maskAmount } from '../../utils/format.ts';
import {
  EmptyState,
  ModuleErrorState,
  ModuleLoadingState,
  StatusBadge,
} from '../ui/FinancialComponents.tsx';

export interface BusinessSubscriptionsSectionProps {
  businessId: string;
  subscriptions: SubscriptionPlan[];
  hideBalances: boolean;
  moduleStates?: ModuleLoadMap;
  onRetryModule?: (moduleKey: WorkspaceModuleKey) => Promise<void> | void;
}

export const BusinessSubscriptionsSection: React.FC<BusinessSubscriptionsSectionProps> = ({
  businessId,
  subscriptions,
  hideBalances,
  moduleStates,
  onRetryModule,
}) => {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Abonnement de l’espace (Modèle hybride)
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Distinction transparente entre fonctionnalités disponibles dès maintenant et fonctionnalités prévues.
        </p>
      </div>
      {moduleStates?.businessOps.status === 'loading' ? (
        <ModuleLoadingState label="Chargement des abonnements..." rows={2} />
      ) : moduleStates?.businessOps.status === 'error' ? (
        <ModuleErrorState
          title="Abonnements indisponibles"
          message={moduleStates.businessOps.error ?? "Impossible de charger les informations d'abonnement."}
          onRetry={onRetryModule ? () => void onRetryModule('businessOps') : undefined}
        />
      ) : (() => {
        const scopedSubs = subscriptions.filter((s) => s.businessSpaceId === businessId);
        if (scopedSubs.length === 0) {
          return (
            <EmptyState
              title="Aucun abonnement actif"
              description="Les informations d’abonnement de cet espace apparaîtront ici dès leur activation."
            />
          );
        }
        return (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {scopedSubs.map((sub) => (
              <div
                key={sub.id}
                className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <StatusBadge tone="success" label={sub.status} />
                  <span className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                    {sub.scope}
                  </span>
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                    {sub.planName}
                  </h3>
                  <p className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] tabular-nums mt-2">
                    {maskAmount(formatMoney(sub.price, sub.currency), hideBalances, sub.currency)}
                    <span className="text-xs font-normal text-[#667085] dark:text-[#AAB6C5]">
                      {' '}
                      / {sub.cadence.toLowerCase()}
                    </span>
                  </p>
                  <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
                    Renouvellement indicatif : {formatShortDate(sub.nextBillingDate)}
                  </p>
                </div>
                <div className="border-t border-[#E4E7EC] dark:border-[#29384A] pt-3 space-y-1.5 text-xs">
                  <p className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                    Disponible actuellement :
                  </p>
                  {sub.includedFeatures.map((f) => (
                    <p key={f} className="text-[#21845B] dark:text-[#55C99A]">
                      • {f}
                    </p>
                  ))}
                  <p className="font-semibold text-[#172A3A] dark:text-[#F8FAFC] pt-2">
                    Prévu ultérieurement :
                  </p>
                  {sub.plannedFeatures.map((f) => (
                    <p key={f} className="text-[#667085] dark:text-[#AAB6C5]">
                      • {f}
                    </p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        );
      })()}
    </div>
  );
};

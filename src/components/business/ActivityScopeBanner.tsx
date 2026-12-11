import React from 'react';
import { Layers } from 'lucide-react';
import type { Activity } from '../../shared/types.ts';

export interface ActivityScopeBannerProps {
  activities: Activity[];
  selectedActivityId: string | 'ALL';
  onSelectActivity: (activityId: string | 'ALL') => void;
}

export const ActivityScopeBanner: React.FC<ActivityScopeBannerProps> = ({
  activities,
  selectedActivityId,
  onSelectActivity,
}) => {
  const activeActivityObj =
    selectedActivityId === 'ALL'
      ? null
      : activities.find((a) => a.id === selectedActivityId) ?? null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
      <div className="flex items-center gap-2 text-xs text-[#667085] dark:text-[#AAB6C5]">
        <Layers className="w-3.5 h-3.5 text-[#208AAE] shrink-0" />
        <span>
          Périmètre :{' '}
          <strong className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
            {activeActivityObj
              ? `${activeActivityObj.code} — ${activeActivityObj.name}`
              : 'Toutes les activités'}
          </strong>
        </span>
      </div>
      <div className="flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A] overflow-x-auto">
        <button
          type="button"
          onClick={() => onSelectActivity('ALL')}
          className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            selectedActivityId === 'ALL'
              ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
              : 'text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
          }`}
        >
          Toutes ({activities.length})
        </button>
        {activities.map((act) => (
          <button
            key={act.id}
            type="button"
            onClick={() => onSelectActivity(act.id)}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              selectedActivityId === act.id
                ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                : 'text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
            }`}
          >
            {act.code} · {act.name}
          </button>
        ))}
      </div>
    </div>
  );
};

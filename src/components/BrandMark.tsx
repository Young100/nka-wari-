import React from 'react';

interface BrandMarkProps {
  compact?: boolean;
}

const BrandPulseSvg: React.FC<{ className?: string }> = ({ className = 'w-10 h-6' }) => (
  <svg
    viewBox="0 0 86 54"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="nwPulseGrad" x1="6" y1="42" x2="78" y2="10" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#0D2149" />
        <stop offset="55%" stopColor="#176C89" />
        <stop offset="100%" stopColor="#208AAE" />
      </linearGradient>
    </defs>
    <g className="dark:hidden">
      <path
        d="M11 31C15 41 19 45 23.5 44.5C28.5 44 31.5 23 36.5 23C41.5 23 45.5 43 51.5 43C58.5 43 65.5 28 73 15"
        stroke="url(#nwPulseGrad)"
        strokeWidth="6.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="10.5" cy="30.5" r="5" fill="#0D2149" />
      <circle cx="74" cy="14.5" r="7.2" fill="#208AAE" />
    </g>
    <g className="hidden dark:inline">
      <path
        d="M11 31C15 41 19 45 23.5 44.5C28.5 44 31.5 23 36.5 23C41.5 23 45.5 43 51.5 43C58.5 43 65.5 28 73 15"
        stroke="#FFFFFF"
        strokeWidth="6.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="10.5" cy="30.5" r="5" fill="#FFFFFF" />
      <circle cx="74" cy="14.5" r="7.2" fill="#FFFFFF" />
    </g>
  </svg>
);

export const BrandMark: React.FC<BrandMarkProps> = ({ compact = false }) => {
  return (
    <div
      className="flex items-center gap-2.5 select-none"
      title="Nka Wari — Aperçu du logo (en attente des fichiers SVG/PNG)"
    >
      <BrandPulseSvg className={compact ? 'w-9 h-6 shrink-0' : 'w-10 h-6 shrink-0'} />
      {!compact && (
        <span className="font-display text-[19px] font-bold tracking-tight text-[#0D2149] dark:text-white whitespace-nowrap shrink-0 leading-none">
          nka wari
        </span>
      )}
    </div>
  );
};

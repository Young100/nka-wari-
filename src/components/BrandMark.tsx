import React from 'react';

export type BrandMarkVariant = 'horizontal' | 'full' | 'icon';

interface BrandMarkProps {
  compact?: boolean;
  variant?: BrandMarkVariant;
  className?: string;
}

const BRAND_ASSETS = {
  horizontal: {
    light: '/assets/aistudio/1logotype_couleur_f512e1ae.png',
    dark: '/assets/aistudio/2logotype_blanc_d14be0d6.png',
    width: 1459,
    height: 393,
    defaultClass: 'w-[196px] -ml-3 -my-3',
  },
  full: {
    light: '/assets/aistudio/4logotype_mark_couleur_066dc691.png',
    dark: '/assets/aistudio/6logotype_mark_blanc_60e6f7be.png',
    width: 1718,
    height: 495,
    defaultClass: 'w-[252px] -ml-3.5 -my-2.5',
  },
  icon: {
    light: '/assets/aistudio/7logo_couleur_0e999050.png',
    dark: '/assets/aistudio/9logo_blanc_ba8fe253.png',
    width: 788,
    height: 495,
    defaultClass: 'w-[50px] -my-1',
  },
} as const;

export const BrandMark: React.FC<BrandMarkProps> = ({
  compact = false,
  variant,
  className,
}) => {
  const resolvedVariant: BrandMarkVariant = compact ? 'icon' : (variant ?? 'horizontal');
  const asset = BRAND_ASSETS[resolvedVariant];
  const imgClass = `h-auto object-contain select-none ${className ?? asset.defaultClass}`;

  return (
    <div className="inline-flex items-center select-none" title="Nka Wari">
      <img
        src={asset.light}
        alt="Nka Wari"
        width={asset.width}
        height={asset.height}
        className={`${imgClass} block dark:hidden`}
        draggable={false}
      />
      <img
        src={asset.dark}
        alt="Nka Wari"
        width={asset.width}
        height={asset.height}
        className={`${imgClass} hidden dark:block`}
        draggable={false}
      />
    </div>
  );
};

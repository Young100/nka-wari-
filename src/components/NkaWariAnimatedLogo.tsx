import React, { useId } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  NKA_WARI_MARK_PATH,
  NKA_WARI_TAGLINE_PATH,
  NKA_WARI_WORDMARK_PATHS,
} from './nkaWariLogoPaths.ts';

export type AnimatedLogoVariant = 'horizontal' | 'vertical';

interface NkaWariAnimatedLogoProps {
  variant?: AnimatedLogoVariant;
  dark?: boolean;
  className?: string;
}

const EASE_CLIP: [number, number, number, number] = [0.65, 0, 0.25, 1];
const EASE_MARK: [number, number, number, number] = [0.22, 0.7, 0.2, 1];
const EASE_LETTER: [number, number, number, number] = [0.2, 0.7, 0.2, 1];
const EASE_TAG: [number, number, number, number] = [0, 0, 0.2, 1];

export const NkaWariAnimatedLogo: React.FC<NkaWariAnimatedLogoProps> = ({
  variant = 'horizontal',
  dark = false,
  className = '',
}) => {
  const reactId = useId();
  const safeId = reactId.replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `nw-grad-${safeId}`;
  const clipId = `nw-clip-${safeId}`;
  const prefersReducedMotion = useReducedMotion();

  const isVertical = variant === 'vertical';
  const viewBox = isVertical ? '0 0 216 176' : '0 0 411.86 118.62';
  const wordmarkFill = dark ? '#FFFFFF' : '#0D2149';

  const clipRect = isVertical
    ? { x: 20, y: 15, targetWidth: 150, height: 80 }
    : { x: -4, y: 0, targetWidth: 176, height: 118.62 };

  const markNode = (
    <>
      <clipPath id={clipId}>
        <motion.rect
          y={clipRect.y}
          width={clipRect.targetWidth}
          height={clipRect.height}
          initial={{
            attrX: prefersReducedMotion ? clipRect.x : clipRect.x - clipRect.targetWidth,
          }}
          animate={{ attrX: clipRect.x }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { duration: 1.0, delay: 0.1, ease: EASE_CLIP }
          }
        />
      </clipPath>
      <g clipPath={`url(#${clipId})`}>
        <motion.path
          d={NKA_WARI_MARK_PATH}
          fill={dark ? '#FFFFFF' : `url(#${gradId})`}
          initial={prefersReducedMotion ? { fillOpacity: 1 } : { fillOpacity: 0 }}
          animate={{ fillOpacity: 1 }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { duration: 0.9, delay: 0.1, ease: EASE_MARK }
          }
        />
      </g>
    </>
  );

  const wordmarkAndTagline = (
    <>
      {NKA_WARI_WORDMARK_PATHS.map((d, idx) => (
        <motion.g
          key={idx}
          initial={prefersReducedMotion ? { y: 0 } : { y: 7 }}
          animate={{ y: 0 }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { duration: 0.55, delay: 0.95 + idx * 0.07, ease: EASE_LETTER }
          }
        >
          <motion.path
            d={d}
            fill={wordmarkFill}
            initial={prefersReducedMotion ? { fillOpacity: 1 } : { fillOpacity: 0 }}
            animate={{ fillOpacity: 1 }}
            transition={
              prefersReducedMotion
                ? { duration: 0 }
                : { duration: 0.55, delay: 0.95 + idx * 0.07, ease: EASE_LETTER }
            }
          />
        </motion.g>
      ))}
      <motion.path
        d={NKA_WARI_TAGLINE_PATH}
        fill={wordmarkFill}
        initial={prefersReducedMotion ? { fillOpacity: 1 } : { fillOpacity: 0 }}
        animate={{ fillOpacity: 1 }}
        transition={
          prefersReducedMotion
            ? { duration: 0 }
            : { duration: 0.6, delay: 1.75, ease: EASE_TAG }
        }
      />
    </>
  );

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={viewBox}
      role="img"
      aria-label="Nka Wari — Votre argent. Votre maîtrise"
      className={className}
    >
      {!dark && (
        <defs>
          <linearGradient
            id={gradId}
            gradientUnits="userSpaceOnUse"
            x1="-29.78"
            y1="73.18"
            x2="175.96"
            y2="49.04"
          >
            <stop offset="0" stopColor="#172a3a" />
            <stop offset="0.16" stopColor="#102443" />
            <stop offset="0.35" stopColor="#0d2149" />
            <stop offset="1" stopColor="#208aae" />
          </linearGradient>
        </defs>
      )}

      {isVertical ? (
        <g transform="translate(8, 8)">
          {/* Exact Android vector pivot transform: T(5.7, -16.25 -> -21.75) * T(94.3, 21.75) * S(1.1) * T(-94.3, -21.75) */}
          <motion.g
            initial={prefersReducedMotion ? { y: 0 } : { y: 5.5 }}
            animate={{ y: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0 }
                : { duration: 0.9, delay: 0.1, ease: EASE_MARK }
            }
          >
            <g transform="translate(5.7, -21.75) translate(94.3, 21.75) scale(1.1) translate(-94.3, -21.75)">
              {markNode}
            </g>
          </motion.g>
          <g transform="translate(-188, 74.7)">{wordmarkAndTagline}</g>
        </g>
      ) : (
        <>
          <motion.g
            initial={prefersReducedMotion ? { y: 0 } : { y: 5 }}
            animate={{ y: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0 }
                : { duration: 0.9, delay: 0.1, ease: EASE_MARK }
            }
          >
            {markNode}
          </motion.g>
          {wordmarkAndTagline}
        </>
      )}
    </svg>
  );
};

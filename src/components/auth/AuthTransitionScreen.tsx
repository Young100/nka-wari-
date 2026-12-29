import React, { useEffect } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { CheckCircle2 } from 'lucide-react';
import { NkaWariAnimatedLogo } from '../NkaWariAnimatedLogo.tsx';
import { useWorkspaceContext } from '../../context/WorkspaceContext.tsx';

interface AuthTransitionScreenProps {
  title?: string;
  subtitle?: string;
  onComplete: () => void;
  delayMs?: number;
  ready?: boolean;
}

export const AuthTransitionScreen: React.FC<AuthTransitionScreenProps> = ({
  title = 'Connexion confirmée',
  subtitle = 'Ouverture de votre espace Nka Wari…',
  onComplete,
  delayMs = 900,
  ready = true,
}) => {
  const { darkMode } = useWorkspaceContext();
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(
      onComplete,
      prefersReducedMotion ? 250 : delayMs
    );
    return () => window.clearTimeout(timer);
  }, [onComplete, delayMs, prefersReducedMotion, ready]);

  return (
    <motion.div
      initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: prefersReducedMotion ? 0.15 : 0.3, ease: [0.16, 1, 0.3, 1] }}
      className="py-8 flex flex-col items-center text-center space-y-5"
      role="status"
      aria-live="polite"
    >
      <NkaWariAnimatedLogo
        variant="horizontal"
        dark={darkMode}
        className="w-[210px] h-auto"
      />
      <div className="space-y-1.5">
        <div className="inline-flex items-center justify-center gap-2 text-[#21845B] dark:text-[#55C99A]">
          <CheckCircle2 className="w-5 h-5 shrink-0" aria-hidden="true" />
          <p className="font-display text-lg font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            {title}
          </p>
        </div>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5]">{subtitle}</p>
      </div>
      <div className="w-40 h-1 rounded-full bg-[#E4E7EC] dark:bg-[#29384A] overflow-hidden">
        <motion.div
          initial={{ x: '-100%' }}
          animate={{ x: '0%' }}
          transition={{
            duration: prefersReducedMotion ? 0.2 : delayMs / 1000,
            ease: [0.22, 0.7, 0.2, 1],
          }}
          className="h-full w-full rounded-full bg-[#208AAE]"
        />
      </div>
    </motion.div>
  );
};

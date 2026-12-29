import React, { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowRight } from 'lucide-react';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import { ROUTES } from '../routes/routes.config.ts';
import {
  hasCompletedIntro,
  markIntroCompleted,
} from '../services/auth-flow.adapter.ts';
import {
  type AnimatedLogoVariant,
  NkaWariAnimatedLogo,
} from './NkaWariAnimatedLogo.tsx';

const LOGO_STAGE_DURATION_MS = 2450;

const BYPASS_PATHS = new Set<string>([
  ROUTES.AUTH.INTRO,
  ROUTES.AUTH.WELCOME,
  ROUTES.AUTH.LOGIN,
  ROUTES.AUTH.REGISTER,
  ROUTES.AUTH.FORGOT_PASSWORD,
  ROUTES.AUTH.VERIFY_EMAIL,
  ROUTES.AUTH.RESET_PASSWORD,
  ROUTES.AUTH.DEMO,
  ROUTES.SETUP_SPACE,
]);

export const IntroSplash: React.FC = () => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { darkMode, user } = useWorkspaceContext();
  const prefersReducedMotion = useReducedMotion();

  const [visible, setVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    if (BYPASS_PATHS.has(pathname)) return false;
    return !hasCompletedIntro();
  });
  const [stage, setStage] = useState<'logo' | 'cta'>(() =>
    prefersReducedMotion ? 'cta' : 'logo'
  );
  const [variant] = useState<AnimatedLogoVariant>(() => {
    if (typeof window === 'undefined') return 'horizontal';
    return window.matchMedia('(min-width: 640px)').matches ? 'horizontal' : 'vertical';
  });

  const completeAndNavigate = useCallback(
    (targetWelcome: boolean) => {
      markIntroCompleted();
      setVisible(false);
      if (targetWelcome && !user) {
        navigate(ROUTES.AUTH.WELCOME, { replace: true });
      }
    },
    [navigate, user]
  );

  // Si l'utilisateur ouvre directement une route d'auth ou un lien e-mail, on ne bloque pas.
  useEffect(() => {
    if (visible && BYPASS_PATHS.has(pathname)) {
      setVisible(false);
    }
  }, [pathname, visible]);

  useEffect(() => {
    if (!visible || stage !== 'logo') return;
    const timer = window.setTimeout(() => setStage('cta'), LOGO_STAGE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [visible, stage]);

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        completeAndNavigate(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visible, completeAndNavigate]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="nw-intro-splash"
          aria-label="Introduction Nka Wari"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{
            duration: prefersReducedMotion ? 0.18 : 0.4,
            ease: [0.4, 0, 0.2, 1],
          }}
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#F9EBE0] dark:bg-[#101C2B] select-none px-6 py-10"
        >
          <div className="w-full max-w-md flex flex-col items-center text-center space-y-7">
            <NkaWariAnimatedLogo
              variant={variant}
              dark={darkMode}
              className={
                variant === 'vertical'
                  ? 'w-[min(64vw,230px)] h-auto'
                  : 'w-[min(86vw,360px)] h-auto'
              }
            />

            <AnimatePresence mode="wait">
              {stage === 'logo' ? (
                <motion.p
                  key="splash-tagline"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.25 }}
                  className="text-sm text-[#52606D] dark:text-[#AAB6C5]"
                >
                  Clarté et maîtrise de vos finances personnelles et professionnelles.
                </motion.p>
              ) : (
                <motion.div
                  key="splash-cta"
                  initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -6 }}
                  transition={{
                    duration: prefersReducedMotion ? 0.15 : 0.28,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  className="w-full space-y-5"
                >
                  <div className="space-y-2">
                    <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] [text-wrap:balance]">
                      Votre argent. Votre maîtrise.
                    </h1>
                    <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                      Suivez vos comptes bancaires, espèces, Mobile Money et
                      activités professionnelles en XOF (FCFA).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => completeAndNavigate(true)}
                    className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#176C89] dark:bg-[#208AAE] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#145B74] dark:hover:bg-[#1B7C9D] active:scale-[0.99] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/50"
                  >
                    <span>Commencer</span>
                    <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <button
            type="button"
            onClick={() => completeAndNavigate(false)}
            className="absolute bottom-6 right-6 min-h-[44px] rounded-xl px-4 text-xs font-semibold text-[#52606D] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40"
          >
            Passer
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

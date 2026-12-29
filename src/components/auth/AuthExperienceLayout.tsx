import React from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  BarChart3,
  Briefcase,
  Moon,
  Sun,
  Wallet,
  ArrowLeftRight,
} from 'lucide-react';
import { useWorkspaceContext } from '../../context/WorkspaceContext.tsx';
import { BrandMark } from '../BrandMark.tsx';
import { ROUTES } from '../../routes/routes.config.ts';

const BRAND_PILLARS = [
  {
    icon: Wallet,
    title: 'Finances personnelles',
    description: 'Comptes bancaires, espèces, Mobile Money, budgets et épargne.',
  },
  {
    icon: Briefcase,
    title: 'Espaces professionnels',
    description: 'Clients, devis, factures et paiements cloisonnés par structure.',
  },
  {
    icon: ArrowLeftRight,
    title: 'Suivi des transactions',
    description: 'Écritures tracées et transferts internes sans mélange de devises.',
  },
  {
    icon: BarChart3,
    title: 'Pilotage des activités',
    description: 'Trésorerie et indicateurs par activité pour décider sereinement.',
  },
] as const;

export const AuthExperienceLayout: React.FC = () => {
  const { pathname } = useLocation();
  const { darkMode, setDarkMode } = useWorkspaceContext();
  const prefersReducedMotion = useReducedMotion();

  const isIntro = pathname === ROUTES.AUTH.INTRO;
  const isWelcome = pathname === ROUTES.AUTH.WELCOME;
  const backTarget = isWelcome ? ROUTES.AUTH.INTRO : ROUTES.AUTH.WELCOME;
  const backLabel = isWelcome ? 'Revoir l’introduction' : 'Accueil';

  return (
    <div className="min-h-screen w-full grid grid-cols-1 lg:grid-cols-[minmax(0,1.06fr)_minmax(460px,0.94fr)] bg-[#F9EBE0]/55 dark:bg-[#101C2B] text-[#172A3A] dark:text-[#F8FAFC]">
      {/* Panneau éditorial de marque (Desktop) */}
      <aside className="hidden lg:flex flex-col justify-between relative overflow-hidden bg-[#172A3A] text-white p-10 xl:p-14">
        {/* Accent lumineux très discret fidèle à la palette */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-28 -right-24 w-96 h-96 rounded-full bg-[#208AAE]/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 -left-24 w-96 h-96 rounded-full bg-[#176C89]/25 blur-3xl"
        />
        {/* Onde vectorielle subtile en fond */}
        <svg
          aria-hidden="true"
          viewBox="0 0 600 180"
          fill="none"
          className="pointer-events-none absolute bottom-10 -right-16 w-[540px] opacity-[0.07]"
        >
          <path
            d="M20 110 C 70 165, 115 165, 165 85 C 215 15, 255 15, 315 105 C 375 180, 445 145, 555 30"
            stroke="#FFFFFF"
            strokeWidth="22"
            strokeLinecap="round"
          />
          <circle cx="20" cy="110" r="14" fill="#FFFFFF" />
          <circle cx="555" cy="30" r="22" fill="#48A9C9" />
        </svg>

        <div className="relative z-10 flex items-center justify-between">
          <Link
            to={ROUTES.AUTH.WELCOME}
            className="inline-flex focus:outline-none focus-visible:ring-2 focus-visible:ring-[#48A9C9] rounded-lg"
            aria-label="Nka Wari — Écran de bienvenue"
          >
            <img
              src="/assets/aistudio/2logotype_blanc_d14be0d6.png"
              alt="Nka Wari"
              width={1459}
              height={393}
              className="w-[196px] -ml-3 -my-3 h-auto object-contain select-none"
              draggable={false}
            />
          </Link>
        </div>

        <div className="relative z-10 max-w-lg space-y-10 my-10">
          <div className="space-y-4">
            <p className="text-xs font-semibold tracking-wide text-[#9FD6E8]">
              Votre argent. Votre maîtrise.
            </p>
            <h2 className="font-display text-3xl xl:text-[38px] font-bold leading-[1.15] tracking-tight text-white [text-wrap:balance]">
              Une vision claire de vos finances personnelles et professionnelles.
            </h2>
            <p className="text-sm xl:text-[15px] text-[#C8D4E0] leading-relaxed">
              Centralisez vos comptes, vos saisies Mobile Money et le pilotage de
              vos activités en XOF (FCFA) dans un seul environnement structuré.
            </p>
          </div>

          <ul className="divide-y divide-white/10 border-t border-white/10">
            {BRAND_PILLARS.map(({ icon: Icon, title, description }) => (
              <li key={title} className="py-3.5 flex items-start gap-3.5">
                <span className="w-8 h-8 rounded-lg bg-white/8 text-[#9FD6E8] flex items-center justify-center shrink-0 mt-0.5">
                  <Icon className="w-4 h-4" aria-hidden="true" />
                </span>
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-white">{title}</p>
                  <p className="text-xs text-[#B5C4D3] leading-relaxed">
                    {description}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative z-10 flex items-center justify-between gap-4 text-xs text-[#9FB0C1]">
          <span>Nka Wari · Marché burkinabè (XOF / FCFA)</span>
          <Link
            to={ROUTES.AUTH.INTRO}
            className="text-[#C8D4E0] hover:text-white underline-offset-4 hover:underline transition-colors whitespace-nowrap"
          >
            Voir l’introduction
          </Link>
        </div>
      </aside>

      {/* Colonne principale interactive */}
      <div className="flex flex-col min-h-screen w-full">
        <header className="flex items-center justify-between gap-4 px-5 sm:px-8 h-16 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {isIntro ? (
              <Link
                to={ROUTES.AUTH.WELCOME}
                className="lg:hidden inline-flex items-center"
                aria-label="Nka Wari"
              >
                <BrandMark variant="horizontal" className="w-[152px] -ml-2 -my-2" />
              </Link>
            ) : (
              <Link
                to={backTarget}
                className="inline-flex items-center gap-1.5 min-h-[40px] pr-2 text-xs font-semibold text-[#172A3A] dark:text-[#C8D4E0] hover:text-[#176C89] dark:hover:text-white transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{backLabel}</span>
              </Link>
            )}
          </div>

          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            aria-label={
              darkMode ? 'Passer au thème clair' : 'Passer au thème sombre'
            }
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border border-[#172A3A]/12 dark:border-[#29384A] bg-white/80 dark:bg-[#172A3A] text-[#172A3A] dark:text-[#F8FAFC] hover:bg-white dark:hover:bg-[#1C2B3D] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40"
          >
            {darkMode ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </header>

        <main className="flex-1 flex flex-col justify-center px-5 sm:px-8 pb-8 pt-2">
          <div className="w-full max-w-[464px] mx-auto">
            {/* Logo mobile compact au-dessus de la carte */}
            {!isIntro && (
              <div className="lg:hidden mb-5 flex justify-center">
                <BrandMark variant="full" className="w-[224px] -my-2" />
              </div>
            )}

            <AnimatePresence mode="wait">
              <motion.div
                key={pathname}
                initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -8 }}
                transition={{
                  duration: prefersReducedMotion ? 0.12 : 0.22,
                  ease: [0.16, 1, 0.3, 1],
                }}
                className={
                  isIntro
                    ? 'w-full'
                    : 'rounded-2xl border border-[#172A3A]/10 dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 sm:p-8'
                }
              >
                <Outlet />
              </motion.div>
            </AnimatePresence>
          </div>
        </main>

        <footer className="px-5 sm:px-8 py-4 text-center text-[11px] text-[#52606D] dark:text-[#9FB0C1] shrink-0">
          <span>Nka Wari — Votre argent. Votre maîtrise.</span>
          <span className="mx-2" aria-hidden="true">·</span>
          <Link
            to={ROUTES.AUTH.DEMO}
            className="font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
          >
            Mode démonstration
          </Link>
        </footer>
      </div>
    </div>
  );
};

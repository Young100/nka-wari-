import React, { useState } from 'react';
import { Check, ChevronRight, Moon, Shield, Sun, User } from 'lucide-react';
import { StatusBadge } from './ui/FinancialComponents.tsx';

interface SettingsAndOnboardingViewProps {
  darkMode: boolean;
  onToggleDarkMode: (dark: boolean) => void;
  userEmail: string | null;
  isDemoMode: boolean;
  personalLabel: string | null;
  businessCount: number;
  onOpenNewBusiness: () => void;
  onCreatePersonalSpace?: () => Promise<void>;
  creatingPersonalSpace?: boolean;
}

export const ONBOARDING_STEPS = [
  {
    step: '01',
    title: 'Maîtrisez votre argent',
    body: 'Centralisez vos comptes bancaires, espèces et saisies Mobile Money (Orange Money, Moov Money, Telecel Money, Wave) dans une interface claire, sans mélange de devises.',
  },
  {
    step: '02',
    title: 'Organisez vos finances',
    body: 'Définissez vos budgets mensuels avec seuils d’alerte (50 %, 80 %, 100 %) et suivez vos objectifs d’épargne en enveloppe virtuelle ou sur compte dédié.',
  },
  {
    step: '03',
    title: 'Gérez votre activité',
    body: 'Pilotez vos espaces professionnels multi-activités : clients, devis, factures verrouillées, paiements confirmés, dépenses et trésorerie en toute traçabilité.',
  },
];

export const SettingsAndOnboardingView: React.FC<SettingsAndOnboardingViewProps> = ({
  darkMode,
  onToggleDarkMode,
  userEmail,
  isDemoMode,
  personalLabel,
  businessCount,
  onOpenNewBusiness,
  onCreatePersonalSpace,
  creatingPersonalSpace = false,
}) => {
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [showOnboardingPreview, setShowOnboardingPreview] = useState(false);

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
          Paramètres généraux et aperçu du parcours d’accueil
        </p>
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-1">
          Paramètres et préférences
        </h1>
      </div>

      {/* Apparence (Clair par défaut / Sombre sélectionnable) */}
      <section className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Thème d’affichage
            </h2>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
              Thème clair activé par défaut. Le thème sombre respecte la palette Oxford / Prussian Blue.
            </p>
          </div>
          <div className="flex items-center gap-1.5 p-1 rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A] self-start">
            <button
              type="button"
              onClick={() => onToggleDarkMode(false)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                !darkMode
                  ? 'bg-[#172A3A] text-white'
                  : 'text-[#AAB6C5] hover:text-white'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              Clair
            </button>
            <button
              type="button"
              onClick={() => onToggleDarkMode(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                darkMode
                  ? 'bg-[#208AAE] text-white'
                  : 'text-[#667085] hover:text-[#172A3A]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              Sombre
            </button>
          </div>
        </div>
      </section>

      {/* Compte & Espaces */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-[#208AAE]" />
              <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                Compte utilisateur unique
              </h2>
            </div>
            <StatusBadge
              tone={isDemoMode ? 'warning' : 'success'}
              label={isDemoMode ? 'Démonstration' : 'Connecté'}
            />
          </div>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
            Identifiant : {userEmail ?? 'Session de démonstration locale'}
          </p>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
            Langue : Français · Devise principale : XOF (FCFA)
          </p>
        </section>

        <section className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#208AAE]" />
            <h2 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Séparation des espaces
            </h2>
          </div>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
            Espace personnel : {personalLabel ?? 'Non activé'}
          </p>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
            Espaces professionnels configurés : {businessCount}
          </p>
          <div className="flex flex-col items-start gap-2 pt-0.5">
            {!personalLabel && onCreatePersonalSpace && (
              <button
                type="button"
                disabled={creatingPersonalSpace}
                onClick={() => void onCreatePersonalSpace()}
                className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline disabled:opacity-50"
              >
                {creatingPersonalSpace
                  ? 'Activation de l’espace personnel…'
                  : '+ Activer l’espace personnel'}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenNewBusiness}
              className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
            >
              + Ajouter un espace professionnel
            </button>
          </div>
        </section>
      </div>

      {/* Parcours Onboarding en 3 écrans (§4.1) */}
      <section className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Aperçu du parcours d’accueil (Onboarding)
            </h2>
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
              Présentation en 3 étapes courtes et non intrusives destinée aux nouveaux utilisateurs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setOnboardingStep(0);
              setShowOnboardingPreview((v) => !v);
            }}
            className="px-3.5 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] self-start"
          >
            {showOnboardingPreview ? 'Masquer l’aperçu' : 'Visualiser les 3 écrans'}
          </button>
        </div>

        {showOnboardingPreview && (
          <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-6 space-y-5">
            <div className="flex items-center justify-between text-xs text-[#667085] dark:text-[#AAB6C5]">
              <span>
                Écran {onboardingStep + 1} sur {ONBOARDING_STEPS.length}
              </span>
              <button
                type="button"
                onClick={() => setShowOnboardingPreview(false)}
                className="hover:underline"
              >
                Passer
              </button>
            </div>

            <div className="space-y-2">
              <p className="font-display text-xs font-bold text-[#208AAE]">
                {ONBOARDING_STEPS[onboardingStep].step}. Nka Wari
              </p>
              <h3 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                {ONBOARDING_STEPS[onboardingStep].title}
              </h3>
              <p className="text-sm text-[#667085] dark:text-[#AAB6C5] leading-relaxed max-w-2xl">
                {ONBOARDING_STEPS[onboardingStep].body}
              </p>
            </div>

            <div className="flex items-center justify-between pt-2">
              <div className="flex items-center gap-1.5">
                {ONBOARDING_STEPS.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setOnboardingStep(idx)}
                    aria-label={`Écran ${idx + 1}`}
                    className={`h-1.5 rounded-full transition-all ${
                      idx === onboardingStep
                        ? 'w-6 bg-[#176C89] dark:bg-[#208AAE]'
                        : 'w-2 bg-[#E4E7EC] dark:bg-[#29384A]'
                    }`}
                  />
                ))}
              </div>
              {onboardingStep < ONBOARDING_STEPS.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setOnboardingStep((s) => s + 1)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white"
                >
                  Continuer
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowOnboardingPreview(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#21845B] dark:bg-[#55C99A] px-4 py-2 text-xs font-semibold text-white dark:text-[#101C2B]"
                >
                  <Check className="w-3.5 h-3.5" />
                  Commencer
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

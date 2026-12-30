import React, { useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Wallet,
} from 'lucide-react';
import { useWorkspaceContext } from '../../context/WorkspaceContext.tsx';
import { getBusinessModulePath, ROUTES } from '../../routes/routes.config.ts';
import { validateWithZod } from '../../schemas/common.schema.ts';
import {
  BUSINESS_LEGAL_FORMS,
  BUSINESS_SECTORS,
  CUSTOM_BUSINESS_SECTOR,
  createBusinessSpaceSchema,
  createPersonalSpaceSchema,
  DEFAULT_BUSINESS_SECTOR,
} from '../../schemas/spaces.schema.ts';
import type { ValidationFieldErrors } from '../../types/view-models.ts';
import { normalizeAppError } from '../../utils/errors.ts';
import {
  hasAnySpace,
  resolveAuthenticatedHomePath,
} from '../../utils/space-routing.ts';
import { BrandMark } from '../BrandMark.tsx';
import {
  AuthAlert,
  AuthField,
  AuthPrimaryButton,
  AuthSecondaryButton,
} from './AuthFormPrimitives.tsx';

type SetupChoice = 'personal' | 'business';
type SetupStep = 'choose' | 'configure_personal' | 'configure_business';

const CHOICE_CARDS: ReadonlyArray<{
  id: SetupChoice;
  title: string;
  subtitle: string;
  icon: typeof Wallet;
  bullets: readonly string[];
}> = [
  {
    id: 'personal',
    title: 'Personnel',
    subtitle: 'Pour piloter vos finances individuelles ou familiales.',
    icon: Wallet,
    bullets: [
      'Gestion de vos comptes personnels',
      'Espèces, banques et Mobile Money',
      'Budgets mensuels et objectifs d’épargne',
      'Suivi clair des dépenses et revenus',
    ],
  },
  {
    id: 'business',
    title: 'Professionnel',
    subtitle: 'Pour structurer et suivre votre entreprise ou activité.',
    icon: Briefcase,
    bullets: [
      'Gestion de votre entreprise ou activité',
      'Informations légales de la structure',
      'Création de votre première activité',
      'Gestion financière professionnelle isolée',
    ],
  },
];

export const InitialSpaceSetupPage: React.FC = () => {
  const navigate = useNavigate();
  const prefersReducedMotion = useReducedMotion();
  const {
    user,
    authReady,
    authLoading,
    workspaceReady,
    moduleStates,
    retryModule,
    personalSpace,
    businessSpaces,
    handleCreatePersonalSpace,
    handleCreateBusiness,
    handleLogoutConfirm,
    loggingOut,
    darkMode,
    setDarkMode,
  } = useWorkspaceContext();

  const [step, setStep] = useState<SetupStep>('choose');
  const [selectedChoice, setSelectedChoice] = useState<SetupChoice | null>(null);

  // Formulaire Personnel
  const [personalLabel, setPersonalLabel] = useState('Mon Espace Personnel');
  const [personalError, setPersonalError] = useState<string | null>(null);
  const [personalFieldError, setPersonalFieldError] = useState<string | undefined>(
    undefined
  );
  const [submittingPersonal, setSubmittingPersonal] = useState(false);

  // Formulaire Professionnel (champs strictement alignés sur createBusinessSpaceSchema)
  const [bizName, setBizName] = useState('');
  const [legalForm, setLegalForm] = useState<string>('SARL');
  const [ifuNumber, setIfuNumber] = useState('');
  const [rccmNumber, setRccmNumber] = useState('');
  const [activityName, setActivityName] = useState('');
  const [sector, setSector] = useState<string>(DEFAULT_BUSINESS_SECTOR);
  const [customSector, setCustomSector] = useState('');
  const [bizFieldErrors, setBizFieldErrors] = useState<ValidationFieldErrors>({});
  const [bizError, setBizError] = useState<string | null>(null);
  const [submittingBiz, setSubmittingBiz] = useState(false);
  const businessSubmissionInFlightRef = useRef(false);
  const businessRequestIdRef = useRef<string | null>(null);

  // Garde la destination cible dès la réussite de la création pour éviter toute
  // redirection concurrente pendant la mise à jour du contexte.
  const createdDestinationRef = useRef<string | null>(null);

  const spacesStatus = moduleStates.spaces.status;
  const isBusy = submittingPersonal || submittingBiz || loggingOut;

  const isCheckingSession = !authReady || authLoading;
  const isCheckingSpaces =
    Boolean(user) &&
    (!workspaceReady || spacesStatus === 'idle' || spacesStatus === 'loading');

  if (createdDestinationRef.current) {
    return <Navigate to={createdDestinationRef.current} replace />;
  }

  if (isCheckingSession) {
    return <SetupFullPageStatus label="Vérification de votre session…" />;
  }

  if (!user) {
    return <Navigate to={ROUTES.AUTH.LOGIN} replace />;
  }

  if (isCheckingSpaces) {
    return <SetupFullPageStatus label="Vérification de vos espaces Nka Wari…" />;
  }

  if (spacesStatus === 'error') {
    return (
      <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#F9EBE0]/55 dark:bg-[#101C2B] px-5 py-10">
        <div className="w-full max-w-md rounded-2xl border border-[#172A3A]/10 dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-7 text-center space-y-5">
          <div className="flex justify-center">
            <BrandMark />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
              Impossible de vérifier vos espaces
            </h1>
            <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
              {moduleStates.spaces.error ??
                'Une erreur est survenue lors du chargement de vos espaces existants.'}
            </p>
          </div>
          <div className="flex flex-col gap-2.5">
            <AuthPrimaryButton type="button" onClick={() => retryModule('spaces')}>
              <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Réessayer</span>
            </AuthPrimaryButton>
            <AuthSecondaryButton
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogoutConfirm()}
            >
              <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Se déconnecter</span>
            </AuthSecondaryButton>
          </div>
        </div>
      </div>
    );
  }

  // Un utilisateur possédant déjà au moins un espace ne repasse jamais par cette étape.
  if (hasAnySpace({ personalSpace, businessSpaces })) {
    return (
      <Navigate
        to={resolveAuthenticatedHomePath({ personalSpace, businessSpaces })}
        replace
      />
    );
  }

  const clearBizFieldError = (field: string) => {
    setBizFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleContinueFromChoice = () => {
    if (!selectedChoice) return;
    setPersonalError(null);
    setPersonalFieldError(undefined);
    setBizError(null);
    setBizFieldErrors({});
    setStep(
      selectedChoice === 'personal' ? 'configure_personal' : 'configure_business'
    );
  };

  const handleSubmitPersonal = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submittingPersonal) return;

    setPersonalError(null);
    setPersonalFieldError(undefined);

    const trimmed = personalLabel.trim() || 'Mon Espace Personnel';
    const validation = validateWithZod(createPersonalSpaceSchema, {
      label: trimmed,
    });
    if (!validation.ok) {
      setPersonalFieldError(validation.fieldErrors.label ?? validation.message);
      setPersonalError(validation.message);
      return;
    }

    setSubmittingPersonal(true);
    const result = await handleCreatePersonalSpace({
      label: validation.data.label ?? 'Mon Espace Personnel',
    });
    setSubmittingPersonal(false);

    if (!result.ok) {
      setPersonalError(
        result.error ?? 'Impossible de créer votre espace personnel. Veuillez réessayer.'
      );
      return;
    }

    createdDestinationRef.current = ROUTES.PERSONAL.OVERVIEW;
    navigate(ROUTES.PERSONAL.OVERVIEW, { replace: true });
  };

  const handleSubmitBusiness = async (event: React.FormEvent) => {
    event.preventDefault();
    if (businessSubmissionInFlightRef.current) return;
    businessSubmissionInFlightRef.current = true;

    setBizError(null);
    setBizFieldErrors({});

    const validation = validateWithZod(createBusinessSpaceSchema, {
      name: bizName,
      legalForm,
      ifuNumber,
      rccmNumber,
      activityName,
      sector: sector === CUSTOM_BUSINESS_SECTOR ? customSector : sector,
    });
    if (!validation.ok) {
      setBizFieldErrors(validation.fieldErrors);
      setBizError(validation.message);
      businessSubmissionInFlightRef.current = false;
      return;
    }

    const requestId = businessRequestIdRef.current ?? crypto.randomUUID();
    businessRequestIdRef.current = requestId;
    setSubmittingBiz(true);
    try {
      const created = await handleCreateBusiness({
        name: validation.data.name,
        legalForm: validation.data.legalForm,
        ifuNumber: validation.data.ifuNumber ?? '',
        rccmNumber: validation.data.rccmNumber ?? '',
        activityName: validation.data.activityName,
        sector: validation.data.sector,
        requestId,
      });
      businessRequestIdRef.current = null;
      const destination = getBusinessModulePath(created.id, 'overview');
      createdDestinationRef.current = destination;
      navigate(destination, { replace: true });
    } catch (err: unknown) {
      const appErr = normalizeAppError(
        err,
        'Impossible de créer votre espace professionnel. Veuillez réessayer.'
      );
      setBizError(appErr.message);
    } finally {
      businessSubmissionInFlightRef.current = false;
      setSubmittingBiz(false);
    }
  };

  const stepNumber = step === 'choose' ? 1 : 2;
  const displayName =
    user.displayName?.trim() || user.email?.split('@')[0] || 'bienvenue';

  const selectClass =
    'w-full min-h-[44px] rounded-xl border border-[#172A3A]/15 dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3.5 py-2.5 text-sm text-[#172A3A] dark:text-[#F8FAFC] transition-colors focus:outline-none focus:border-[#208AAE] focus:ring-2 focus:ring-[#208AAE]/25 disabled:opacity-60';

  return (
    <div className="min-h-screen w-full grid grid-cols-1 lg:grid-cols-[minmax(0,0.88fr)_minmax(520px,1.12fr)] bg-[#F9EBE0]/55 dark:bg-[#101C2B] text-[#172A3A] dark:text-[#F8FAFC]">
      {/* Colonne éditoriale gauche (Desktop) */}
      <aside className="hidden lg:flex flex-col justify-between relative overflow-hidden bg-[#172A3A] text-white p-10 xl:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-28 -right-24 w-96 h-96 rounded-full bg-[#208AAE]/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 -left-24 w-96 h-96 rounded-full bg-[#176C89]/25 blur-3xl"
        />

        <div className="relative z-10">
          <img
            src="/assets/aistudio/2logotype_blanc_d14be0d6.png"
            alt="Nka Wari"
            width={1459}
            height={393}
            className="w-[186px] -ml-3 -my-3 h-auto object-contain select-none"
            draggable={false}
          />
        </div>

        <div className="relative z-10 max-w-md space-y-8 my-10">
          <div className="space-y-3">
            <p className="text-xs font-semibold tracking-wide text-[#9FD6E8]">
              Configuration initiale · Étape {stepNumber} sur 2
            </p>
            <h2 className="font-display text-3xl xl:text-[34px] font-bold leading-[1.18] tracking-tight text-white [text-wrap:balance]">
              Commencez par l’espace qui correspond à votre priorité.
            </h2>
            <p className="text-sm text-[#C8D4E0] leading-relaxed">
              Pour garder vos finances parfaitement cloisonnées, vous configurez un
              seul espace au démarrage. Vous pourrez créer le second espace à tout
              moment depuis les paramètres de votre compte.
            </p>
          </div>

          <ol className="space-y-4 border-t border-white/10 pt-6">
            <li className="flex items-start gap-3">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 ${
                  stepNumber > 1
                    ? 'bg-[#208AAE] text-white'
                    : 'bg-white text-[#172A3A]'
                }`}
              >
                {stepNumber > 1 ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : '1'}
              </span>
              <div>
                <p className="text-sm font-semibold text-white">
                  Choisir votre premier espace
                </p>
                <p className="text-xs text-[#B5C4D3] mt-0.5">
                  Personnel ou Professionnel, selon votre besoin immédiat.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 ${
                  stepNumber === 2
                    ? 'bg-white text-[#172A3A]'
                    : 'bg-white/12 text-[#C8D4E0]'
                }`}
              >
                2
              </span>
              <div>
                <p
                  className={`text-sm font-semibold ${
                    stepNumber === 2 ? 'text-white' : 'text-[#B5C4D3]'
                  }`}
                >
                  Configurer et ouvrir le tableau de bord
                </p>
                <p className="text-xs text-[#B5C4D3] mt-0.5">
                  Création effective de votre espace en XOF (FCFA).
                </p>
              </div>
            </li>
          </ol>
        </div>

        <div className="relative z-10 flex items-center gap-2 text-xs text-[#9FB0C1]">
          <ShieldCheck className="w-4 h-4 text-[#9FD6E8] shrink-0" aria-hidden="true" />
          <span>Vos espaces personnel et professionnel restent strictement distincts.</span>
        </div>
      </aside>

      {/* Colonne principale interactive */}
      <div className="flex flex-col min-h-screen w-full">
        <header className="flex items-center justify-between gap-4 px-5 sm:px-8 h-16 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="lg:hidden">
              <BrandMark />
            </div>
            <span className="hidden lg:inline text-xs font-medium text-[#52606D] dark:text-[#AAB6C5] truncate">
              Connecté : {user.email ?? displayName}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleLogoutConfirm()}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-[#172A3A]/12 dark:border-[#29384A] bg-white/80 dark:bg-[#172A3A] text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-white dark:hover:bg-[#1C2B3D] transition-colors disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Déconnexion</span>
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Passer au thème clair' : 'Passer au thème sombre'}
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-xl border border-[#172A3A]/12 dark:border-[#29384A] bg-white/80 dark:bg-[#172A3A] text-[#172A3A] dark:text-[#F8FAFC] hover:bg-white dark:hover:bg-[#1C2B3D] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40"
            >
              {darkMode ? (
                <Sun className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 flex flex-col justify-center px-5 sm:px-8 pb-10 pt-2">
          <div className="w-full max-w-[600px] mx-auto">
            {/* Indicateur de progression épuré */}
            <div className="flex items-center justify-between gap-4 mb-5">
              <span className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]">
                Étape {stepNumber} sur 2
              </span>
              <div className="flex items-center gap-1.5" aria-hidden="true">
                <span className="h-1.5 w-10 rounded-full bg-[#176C89] dark:bg-[#208AAE]" />
                <span
                  className={`h-1.5 w-10 rounded-full transition-colors ${
                    stepNumber === 2
                      ? 'bg-[#176C89] dark:bg-[#208AAE]'
                      : 'bg-[#172A3A]/12 dark:bg-white/15'
                  }`}
                />
              </div>
            </div>

            <div className="rounded-2xl border border-[#172A3A]/10 dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 sm:p-8">
              <AnimatePresence mode="wait">
                {step === 'choose' && (
                  <motion.div
                    key="setup-choose"
                    initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -8 }}
                    transition={{
                      duration: prefersReducedMotion ? 0.12 : 0.22,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    className="space-y-6"
                  >
                    <div className="space-y-2">
                      <h1 className="font-display text-2xl sm:text-[26px] font-bold text-[#172A3A] dark:text-[#F8FAFC] leading-tight [text-wrap:balance]">
                        Quel espace souhaitez-vous configurer en premier ?
                      </h1>
                      <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                        Choisissez un seul espace pour démarrer. L’autre espace pourra
                        être ajouté ultérieurement avec le même compte.
                      </p>
                    </div>

                    <div
                      role="radiogroup"
                      aria-label="Choix du premier espace"
                      className="grid grid-cols-1 sm:grid-cols-2 gap-3.5"
                    >
                      {CHOICE_CARDS.map(({ id, title, subtitle, icon: Icon, bullets }) => {
                        const isSelected = selectedChoice === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            onClick={() => setSelectedChoice(id)}
                            className={`text-left rounded-2xl border p-5 flex flex-col gap-4 transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/45 ${
                              isSelected
                                ? 'border-[#176C89] dark:border-[#208AAE] bg-[#F9EBE0]/45 dark:bg-[#101C2B] ring-1 ring-[#176C89]/30 dark:ring-[#208AAE]/40'
                                : 'border-[#172A3A]/12 dark:border-[#29384A] bg-white dark:bg-[#101C2B]/40 hover:border-[#176C89]/50 dark:hover:border-[#208AAE]/50'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <span
                                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                                  isSelected
                                    ? 'bg-[#176C89] dark:bg-[#208AAE] text-white'
                                    : 'bg-[#F9EBE0] dark:bg-[#172A3A] text-[#176C89] dark:text-[#48A9C9]'
                                }`}
                              >
                                <Icon className="w-5 h-5" aria-hidden="true" />
                              </span>
                              <span
                                aria-hidden="true"
                                className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 mt-1 transition-colors ${
                                  isSelected
                                    ? 'border-[#176C89] dark:border-[#208AAE] bg-[#176C89] dark:bg-[#208AAE] text-white'
                                    : 'border-[#172A3A]/25 dark:border-[#4A5A6D] bg-transparent'
                                }`}
                              >
                                {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
                              </span>
                            </div>

                            <div className="space-y-1">
                              <h2 className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                                {title}
                              </h2>
                              <p className="text-xs text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                                {subtitle}
                              </p>
                            </div>

                            <ul className="space-y-2 border-t border-[#172A3A]/8 dark:border-[#29384A] pt-3.5 text-xs text-[#3F4E5C] dark:text-[#C8D4E0]">
                              {bullets.map((bullet) => (
                                <li key={bullet} className="flex items-start gap-2">
                                  <Check
                                    className="w-3.5 h-3.5 text-[#176C89] dark:text-[#48A9C9] shrink-0 mt-0.5"
                                    aria-hidden="true"
                                  />
                                  <span>{bullet}</span>
                                </li>
                              ))}
                            </ul>
                          </button>
                        );
                      })}
                    </div>

                    <div className="space-y-3 pt-1">
                      <AuthPrimaryButton
                        type="button"
                        disabled={!selectedChoice}
                        onClick={handleContinueFromChoice}
                      >
                        <span>Continuer</span>
                        <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                      </AuthPrimaryButton>
                      <p className="text-[11px] text-center text-[#52606D] dark:text-[#AAB6C5]">
                        Un seul espace est configuré maintenant. Vous pourrez créer le
                        second espace plus tard depuis votre tableau de bord.
                      </p>
                    </div>
                  </motion.div>
                )}

                {step === 'configure_personal' && (
                  <motion.div
                    key="setup-personal"
                    initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -8 }}
                    transition={{
                      duration: prefersReducedMotion ? 0.12 : 0.22,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    className="space-y-6"
                  >
                    <div className="space-y-2">
                      <button
                        type="button"
                        disabled={submittingPersonal}
                        onClick={() => {
                          setPersonalError(null);
                          setPersonalFieldError(undefined);
                          setStep('choose');
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2 disabled:opacity-50"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Changer d’espace</span>
                      </button>
                      <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                        Configurer votre espace personnel
                      </h1>
                      <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                        Centralisez vos comptes, budgets mensuels et objectifs d’épargne
                        dans un espace strictement séparé de toute activité professionnelle.
                      </p>
                    </div>

                    {personalError && <AuthAlert tone="error" message={personalError} />}

                    <form
                      noValidate
                      onSubmit={(event) => void handleSubmitPersonal(event)}
                      className="space-y-4"
                    >
                      <AuthField
                        label="Nom de l’espace personnel"
                        name="personalLabel"
                        type="text"
                        placeholder="Ex. Mon Espace Personnel"
                        value={personalLabel}
                        onChange={(event) => {
                          setPersonalLabel(event.target.value);
                          if (personalFieldError) setPersonalFieldError(undefined);
                        }}
                        error={personalFieldError}
                        disabled={submittingPersonal}
                        hint="Ce libellé vous permet d’identifier votre espace dans le sélecteur."
                      />

                      <div className="space-y-1.5">
                        <span className="block text-xs font-semibold text-[#172A3A] dark:text-[#E2E8F0]">
                          Devise principale
                        </span>
                        <div className="min-h-[44px] rounded-xl border border-[#172A3A]/10 dark:border-[#29384A] bg-[#F9EBE0]/45 dark:bg-[#101C2B] px-3.5 py-2.5 flex items-center justify-between text-sm">
                          <span className="font-medium text-[#172A3A] dark:text-[#F8FAFC]">
                            XOF — Franc CFA (BCEAO)
                          </span>
                          <span className="text-[11px] font-medium text-[#52606D] dark:text-[#AAB6C5]">
                            Par défaut
                          </span>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[#172A3A]/8 dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B]/70 px-4 py-3 text-xs text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                        Une fois votre tableau de bord personnel ouvert, vous pourrez
                        ajouter vos comptes (espèces, banque, Mobile Money) et, si vous
                        le souhaitez plus tard, créer un espace professionnel distinct.
                      </div>

                      <div className="flex flex-col-reverse sm:flex-row gap-2.5 pt-2">
                        <AuthSecondaryButton
                          type="button"
                          disabled={submittingPersonal}
                          onClick={() => setStep('choose')}
                          className="sm:w-auto sm:min-w-[130px]"
                        >
                          Retour
                        </AuthSecondaryButton>
                        <AuthPrimaryButton
                          type="submit"
                          loading={submittingPersonal}
                          loadingLabel="Création de l’espace…"
                          className="sm:flex-1"
                        >
                          Créer mon espace personnel
                        </AuthPrimaryButton>
                      </div>
                    </form>
                  </motion.div>
                )}

                {step === 'configure_business' && (
                  <motion.div
                    key="setup-business"
                    initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -8 }}
                    transition={{
                      duration: prefersReducedMotion ? 0.12 : 0.22,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    className="space-y-6"
                  >
                    <div className="space-y-2">
                      <button
                        type="button"
                        disabled={submittingBiz}
                        onClick={() => {
                          setBizError(null);
                          setBizFieldErrors({});
                          setStep('choose');
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2 disabled:opacity-50"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Changer d’espace</span>
                      </button>
                      <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                        Configurer votre espace professionnel
                      </h1>
                      <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                        Renseignez les informations de votre structure et de sa première
                        activité pour ouvrir votre tableau de bord professionnel.
                      </p>
                    </div>

                    {bizError && <AuthAlert tone="error" message={bizError} />}

                    <form
                      noValidate
                      onSubmit={(event) => void handleSubmitBusiness(event)}
                      className="space-y-4"
                    >
                      <AuthField
                        label="Nom de l’entreprise ou de la structure"
                        name="businessName"
                        type="text"
                        required
                        placeholder="Ex. Faso Énergie Services SARL"
                        value={bizName}
                        onChange={(event) => {
                          setBizName(event.target.value);
                          clearBizFieldError('name');
                        }}
                        error={bizFieldErrors.name}
                        disabled={submittingBiz}
                      />

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="setup-legal-form"
                            className="block text-xs font-semibold text-[#172A3A] dark:text-[#E2E8F0]"
                          >
                            Forme juridique
                          </label>
                          <select
                            id="setup-legal-form"
                            value={legalForm}
                            onChange={(event) => {
                              setLegalForm(event.target.value);
                              clearBizFieldError('legalForm');
                            }}
                            disabled={submittingBiz}
                            className={selectClass}
                          >
                            {BUSINESS_LEGAL_FORMS.map((form) => (
                              <option key={form} value={form}>
                                {form}
                              </option>
                            ))}
                          </select>
                          {bizFieldErrors.legalForm && (
                            <p
                              role="alert"
                              className="text-xs font-medium text-[#B9314F] dark:text-[#F07891]"
                            >
                              {bizFieldErrors.legalForm}
                            </p>
                          )}
                        </div>

                        <AuthField
                          label="Numéro IFU (facultatif)"
                          name="ifuNumber"
                          type="text"
                          placeholder="Ex. 00192837A"
                          value={ifuNumber}
                          onChange={(event) => {
                            setIfuNumber(event.target.value);
                            clearBizFieldError('ifuNumber');
                          }}
                          error={bizFieldErrors.ifuNumber}
                          disabled={submittingBiz}
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <AuthField
                          label="RCCM (facultatif)"
                          name="rccmNumber"
                          type="text"
                          placeholder="Ex. BFOUA2026B..."
                          value={rccmNumber}
                          onChange={(event) => {
                            setRccmNumber(event.target.value);
                            clearBizFieldError('rccmNumber');
                          }}
                          error={bizFieldErrors.rccmNumber}
                          disabled={submittingBiz}
                        />

                        <div className="space-y-1.5">
                          <label htmlFor="sector" className="block text-sm font-semibold text-[#172A3A] dark:text-[#E7EDF4]">
                            Secteur d’activité <span className="text-[#B9314F]">*</span>
                          </label>
                          <select
                            id="sector"
                            name="sector"
                            required
                            value={sector}
                            onChange={(event) => {
                              setSector(event.target.value);
                              clearBizFieldError('sector');
                            }}
                            disabled={submittingBiz}
                            className={selectClass}
                          >
                            {BUSINESS_SECTORS.map((item) => (
                              <option key={item} value={item}>{item}</option>
                            ))}
                          </select>
                          {sector === CUSTOM_BUSINESS_SECTOR && (
                            <AuthField
                              label="Précisez votre secteur"
                              name="customSector"
                              type="text"
                              required
                              placeholder="Saisissez votre secteur d’activité"
                              value={customSector}
                              onChange={(event) => {
                                setCustomSector(event.target.value);
                                clearBizFieldError('sector');
                              }}
                              error={bizFieldErrors.sector}
                              disabled={submittingBiz}
                            />
                          )}
                          {sector !== CUSTOM_BUSINESS_SECTOR && bizFieldErrors.sector && (
                            <p role="alert" className="text-xs font-medium text-[#B9314F] dark:text-[#F07891]">
                              {bizFieldErrors.sector}
                            </p>
                          )}
                        </div>
                      </div>

                      <AuthField
                        label="Nom de la première activité"
                        name="activityName"
                        type="text"
                        required
                        placeholder="Ex. Vente équipements solaires"
                        value={activityName}
                        onChange={(event) => {
                          setActivityName(event.target.value);
                          clearBizFieldError('activityName');
                        }}
                        error={bizFieldErrors.activityName}
                        disabled={submittingBiz}
                        hint="Devise par défaut : XOF (FCFA). Vous pourrez ajouter d’autres activités ensuite."
                      />

                      <div className="flex flex-col-reverse sm:flex-row gap-2.5 pt-2">
                        <AuthSecondaryButton
                          type="button"
                          disabled={submittingBiz}
                          onClick={() => setStep('choose')}
                          className="sm:w-auto sm:min-w-[130px]"
                        >
                          Retour
                        </AuthSecondaryButton>
                        <AuthPrimaryButton
                          type="submit"
                          loading={submittingBiz}
                          loadingLabel="Création de l’espace…"
                          className="sm:flex-1"
                        >
                          Créer mon espace professionnel
                        </AuthPrimaryButton>
                      </div>
                    </form>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};

const SetupFullPageStatus: React.FC<{ label: string }> = ({ label }) => (
  <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#F9EBE0]/55 dark:bg-[#101C2B] px-6 text-center gap-5">
    <BrandMark />
    <div className="inline-flex items-center gap-2.5 text-sm font-medium text-[#52606D] dark:text-[#AAB6C5]">
      <Loader2 className="w-4 h-4 animate-spin text-[#176C89] dark:text-[#48A9C9]" aria-hidden="true" />
      <span>{label}</span>
    </div>
  </div>
);

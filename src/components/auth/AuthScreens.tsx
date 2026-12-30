import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  BarChart3,
  Briefcase,
  CheckCircle2,
  KeyRound,
  MailCheck,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { ROUTES } from '../../routes/routes.config.ts';
import { useAuthFlow } from '../../hooks/useAuthFlow.ts';
import {
  evaluatePasswordStrength,
  isValidEmail,
  markIntroCompleted,
  RESEND_COOLDOWN_SECONDS,
} from '../../services/auth-flow.adapter.ts';
import type { AuthActionResult } from '../../types/auth-flow.ts';
import { NkaWariAnimatedLogo } from '../NkaWariAnimatedLogo.tsx';
import {
  AuthAlert,
  type AuthAlertTone,
  AuthDivider,
  AuthField,
  AuthPrimaryButton,
  AuthSecondaryButton,
  GoogleAuthButton,
  LegalModal,
  PasswordField,
  PasswordStrengthMeter,
} from './AuthFormPrimitives.tsx';
import { AuthTransitionScreen } from './AuthTransitionScreen.tsx';
import {
  getPendingInvitationPath,
  resolveAuthenticatedHomePath,
  resolvePostAuthDestination,
} from '../../utils/space-routing.ts';

const INTRO_SLIDES = [
  {
    kicker: '01 · Clarté financière',
    title: 'Tout votre argent, au même endroit',
    body: 'Regroupez comptes bancaires, espèces et saisies Mobile Money en XOF (FCFA) avec une lecture immédiate de vos soldes.',
  },
  {
    kicker: '02 · Séparation stricte',
    title: 'Personnel et professionnel bien distincts',
    body: 'Gérez vos budgets et objectifs personnels d’un côté, vos clients, devis, factures et dépenses d’activité de l’autre.',
  },
  {
    kicker: '03 · Maîtrise durable',
    title: 'Des écritures tracées, des décisions sereines',
    body: 'Suivez chaque entrée, sortie et transfert interne avec rigueur pour piloter votre trésorerie au quotidien.',
  },
] as const;

const MOBILE_WELCOME_BENEFITS = [
  {
    icon: Wallet,
    title: 'Gestion personnelle',
    text: 'Comptes, budgets et objectifs d’épargne.',
  },
  {
    icon: Briefcase,
    title: 'Gestion professionnelle',
    text: 'Clients, devis, factures et paiements.',
  },
  {
    icon: ArrowLeftRight,
    title: 'Suivi des transactions',
    text: 'Entrées, sorties et transferts tracés.',
  },
  {
    icon: BarChart3,
    title: 'Pilotage des activités',
    text: 'Trésorerie et indicateurs par activité.',
  },
] as const;

function alertToneForStatus(status: AuthActionResult['status']): AuthAlertTone {
  if (status === 'success') return 'success';
  if (status === 'not_configured') return 'warning';
  return 'error';
}

/* ------------------------------------------------------------------ */
/* 1. ANIMATION D'INTRODUCTION (/intro)                                */
/* ------------------------------------------------------------------ */

export const IntroPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    darkMode,
    user,
    workspaceReady,
    moduleStates,
    personalSpace,
    businessSpaces,
  } = useAuthFlow();
  const prefersReducedMotion = useReducedMotion();
  const [stage, setStage] = useState<'logo' | 'value'>(() =>
    prefersReducedMotion ? 'value' : 'logo'
  );
  const [slideIndex, setSlideIndex] = useState(0);
  const [logoVariant] = useState<'horizontal' | 'vertical'>(() => {
    if (typeof window === 'undefined') return 'horizontal';
    return window.matchMedia('(min-width: 640px)').matches ? 'horizontal' : 'vertical';
  });

  useEffect(() => {
    if (stage !== 'logo') return;
    const timer = window.setTimeout(() => setStage('value'), 2450);
    return () => window.clearTimeout(timer);
  }, [stage]);

  const finishIntro = () => {
    markIntroCompleted();
    if (!user) {
      navigate(ROUTES.AUTH.WELCOME, { replace: true });
      return;
    }
    const target =
      workspaceReady && moduleStates.spaces.status === 'ready'
        ? resolveAuthenticatedHomePath({ personalSpace, businessSpaces })
        : ROUTES.ROOT;
    navigate(target, { replace: true });
  };

  const currentSlide = INTRO_SLIDES[slideIndex] ?? INTRO_SLIDES[0];

  return (
    <div className="space-y-8 py-4 sm:py-6">
      <div className="flex flex-col items-center text-center">
        <NkaWariAnimatedLogo
          variant={logoVariant}
          dark={darkMode}
          className={
            logoVariant === 'vertical'
              ? 'w-[min(62vw,220px)] h-auto'
              : 'w-[min(86vw,340px)] h-auto'
          }
        />
      </div>

      <AnimatePresence mode="wait">
        {stage === 'logo' ? (
          <motion.div
            key="intro-stage-logo"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="text-center space-y-5"
          >
            <p className="text-sm text-[#52606D] dark:text-[#AAB6C5]">
              Votre gestion financière personnelle et professionnelle en toute clarté.
            </p>
            <button
              type="button"
              onClick={finishIntro}
              className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-4 min-h-[40px] px-3"
            >
              Passer l’introduction
            </button>
          </motion.div>
        ) : (
          <motion.div
            key="intro-stage-value"
            initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -8 }}
            transition={{ duration: prefersReducedMotion ? 0.15 : 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="rounded-2xl border border-[#172A3A]/10 dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 sm:p-8 space-y-6"
          >
            <AnimatePresence mode="wait">
              <motion.div
                key={slideIndex}
                initial={{ opacity: 0, x: prefersReducedMotion ? 0 : 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: prefersReducedMotion ? 0 : -12 }}
                transition={{ duration: prefersReducedMotion ? 0.12 : 0.2 }}
                className="space-y-2.5 min-h-[124px]"
              >
                <p className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]">
                  {currentSlide.kicker}
                </p>
                <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] leading-tight [text-wrap:balance]">
                  {currentSlide.title}
                </h1>
                <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
                  {currentSlide.body}
                </p>
              </motion.div>
            </AnimatePresence>

            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2" role="tablist" aria-label="Étapes d’introduction">
                {INTRO_SLIDES.map((slide, idx) => (
                  <button
                    key={slide.kicker}
                    type="button"
                    role="tab"
                    aria-selected={idx === slideIndex}
                    aria-label={`Étape ${idx + 1} : ${slide.title}`}
                    onClick={() => setSlideIndex(idx)}
                    className={`h-2 rounded-full transition-all duration-200 ${
                      idx === slideIndex
                        ? 'w-7 bg-[#176C89] dark:bg-[#208AAE]'
                        : 'w-2 bg-[#172A3A]/15 dark:bg-white/20 hover:bg-[#176C89]/45'
                    }`}
                  />
                ))}
              </div>

              <button
                type="button"
                onClick={finishIntro}
                className="text-xs font-semibold text-[#52606D] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-white min-h-[40px] px-2 transition-colors"
              >
                Passer
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              {slideIndex < INTRO_SLIDES.length - 1 ? (
                <>
                  <AuthSecondaryButton
                    type="button"
                    onClick={() => setSlideIndex((prev) => prev + 1)}
                    className="sm:flex-1"
                  >
                    Suivant
                  </AuthSecondaryButton>
                  <AuthPrimaryButton
                    type="button"
                    onClick={finishIntro}
                    className="sm:flex-1"
                  >
                    <span>Commencer</span>
                    <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </AuthPrimaryButton>
                </>
              ) : (
                <AuthPrimaryButton type="button" onClick={finishIntro}>
                  <span>Commencer</span>
                  <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                </AuthPrimaryButton>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 2. ÉCRAN DE BIENVENUE (/welcome)                                    */
/* ------------------------------------------------------------------ */

export const WelcomePage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    authReady,
    authLoading,
    authActionPending,
    authError,
    workspaceReady,
    moduleStates,
    personalSpace,
    businessSpaces,
    capabilities,
    handleSignInWithGoogle,
  } = useAuthFlow();
  const justAuthenticatedRef = useRef(false);
  const initialUserRef = useRef<boolean | null>(null);

  if (authReady && !authLoading && initialUserRef.current === null) {
    initialUserRef.current = Boolean(user);
  }
  if (initialUserRef.current === false && user) {
    justAuthenticatedRef.current = true;
  }

  const spacesStatus = moduleStates.spaces.status;
  const spacesResolved =
    workspaceReady && (spacesStatus === 'ready' || spacesStatus === 'error');
  const postAuthTarget =
    spacesStatus === 'error'
      ? getPendingInvitationPath() ?? ROUTES.ROOT
      : resolvePostAuthDestination(location.state, { personalSpace, businessSpaces });

  if (authReady && !authLoading && user) {
    if (justAuthenticatedRef.current || !spacesResolved) {
      return (
        <AuthTransitionScreen
          ready={spacesResolved}
          subtitle={
            spacesResolved
              ? 'Ouverture de votre espace Nka Wari…'
              : 'Vérification de vos espaces existants…'
          }
          onComplete={() => navigate(postAuthTarget, { replace: true })}
        />
      );
    }
    return <Navigate to={postAuthTarget} replace />;
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]">
          Bienvenue sur Nka Wari
        </p>
        <h1 className="font-display text-2xl sm:text-[26px] font-bold text-[#172A3A] dark:text-[#F8FAFC] leading-tight [text-wrap:balance]">
          Prenez la maîtrise de vos finances
        </h1>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
          Accédez à vos espaces personnel et professionnel pour suivre vos
          comptes, transactions et activités en XOF (FCFA).
        </p>
      </div>

      {/* Résumé concis visible sur smartphone / tablette */}
      <ul className="lg:hidden grid grid-cols-1 sm:grid-cols-2 gap-3 border-y border-[#172A3A]/10 dark:border-[#29384A] py-4">
        {MOBILE_WELCOME_BENEFITS.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex items-start gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-[#F9EBE0] dark:bg-[#101C2B] text-[#176C89] dark:text-[#48A9C9] flex items-center justify-center shrink-0">
              <Icon className="w-4 h-4" aria-hidden="true" />
            </span>
            <div>
              <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                {title}
              </p>
              <p className="text-[11px] text-[#52606D] dark:text-[#AAB6C5] leading-snug">
                {text}
              </p>
            </div>
          </li>
        ))}
      </ul>

      {authError && <AuthAlert tone="error" message={authError} />}

      <div className="space-y-3">
        <AuthPrimaryButton
          type="button"
          onClick={() => navigate(ROUTES.AUTH.REGISTER, { state: location.state })}
        >
          Créer un compte
        </AuthPrimaryButton>
        <AuthSecondaryButton
          type="button"
          onClick={() => navigate(ROUTES.AUTH.LOGIN, { state: location.state })}
        >
          Se connecter
        </AuthSecondaryButton>

        {capabilities.googleOAuth && (
          <>
            <AuthDivider />
            <GoogleAuthButton
              label="Continuer avec Google"
              loading={authActionPending}
              disabled={authLoading}
              onClick={() => void handleSignInWithGoogle()}
            />
          </>
        )}
      </div>

      <p className="text-[11px] text-center text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
        Séparation stricte entre vos données personnelles, vos espaces
        professionnels et l’environnement de démonstration.
      </p>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 3. CONNEXION (/login)                                               */
/* ------------------------------------------------------------------ */

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    authReady,
    authLoading,
    authActionPending,
    authError,
    workspaceReady,
    moduleStates,
    personalSpace,
    businessSpaces,
    adapter,
    capabilities,
    handleSignInWithGoogle,
  } = useAuthFlow();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<AuthActionResult | null>(null);
  const [showSuccessTransition, setShowSuccessTransition] = useState(false);

  const initialUserRef = useRef<boolean | null>(null);
  if (authReady && !authLoading && initialUserRef.current === null) {
    initialUserRef.current = Boolean(user);
  }
  const justSignedIn = initialUserRef.current === false && Boolean(user);
  const spacesStatus = moduleStates.spaces.status;
  const spacesResolved =
    workspaceReady && (spacesStatus === 'ready' || spacesStatus === 'error');
  const postAuthTarget =
    spacesStatus === 'error'
      ? getPendingInvitationPath() ?? ROUTES.ROOT
      : resolvePostAuthDestination(location.state, { personalSpace, businessSpaces });

  if (authReady && !authLoading && user) {
    if (justSignedIn || showSuccessTransition || !spacesResolved) {
      return (
        <AuthTransitionScreen
          ready={spacesResolved}
          subtitle={
            spacesResolved
              ? 'Ouverture de votre espace Nka Wari…'
              : 'Vérification de vos espaces existants…'
          }
          onComplete={() => navigate(postAuthTarget, { replace: true })}
        />
      );
    }
    return <Navigate to={postAuthTarget} replace />;
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    const nextErrors: { email?: string; password?: string } = {};
    if (!email.trim()) {
      nextErrors.email = 'Veuillez saisir votre adresse e-mail.';
    } else if (!isValidEmail(email)) {
      nextErrors.email = 'Le format de l’adresse e-mail est invalide.';
    }
    if (!password) {
      nextErrors.password = 'Veuillez saisir votre mot de passe.';
    }
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    const result = await adapter.signInWithEmail({
      email: email.trim(),
      password,
      rememberMe: capabilities.rememberMeSession ? rememberMe : undefined,
    });
    setSubmitting(false);

    if (result.status === 'success') {
      if (result.requiresEmailVerification) {
        navigate(
          `${ROUTES.AUTH.VERIFY_EMAIL}?email=${encodeURIComponent(email.trim())}`,
          { replace: true }
        );
        return;
      }
      setShowSuccessTransition(true);
      return;
    }
    setFeedback(result);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Connexion
        </h1>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5]">
          Retrouvez vos espaces personnel et professionnel Nka Wari.
        </p>
      </div>

      {authError && <AuthAlert tone="error" message={authError} />}
      {feedback && (
        <AuthAlert
          tone={alertToneForStatus(feedback.status)}
          title={
            feedback.status === 'not_configured'
              ? 'Authentification par e-mail non encore activée'
              : undefined
          }
          message={feedback.message}
        />
      )}

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        <AuthField
          label="Adresse e-mail"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          placeholder="nom@exemple.bf"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
          }}
          error={fieldErrors.email}
          disabled={submitting || authActionPending}
        />

        <PasswordField
          label="Mot de passe"
          name="password"
          autoComplete="current-password"
          placeholder="Votre mot de passe"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
          }}
          error={fieldErrors.password}
          disabled={submitting || authActionPending}
          rightSlot={
            <Link
              to={ROUTES.AUTH.FORGOT_PASSWORD}
              state={{ email: email.trim() }}
              className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2 whitespace-nowrap"
            >
              Mot de passe oublié ?
            </Link>
          }
        />

        {capabilities.rememberMeSession && (
          <label className="flex items-center gap-2.5 min-h-[36px] text-xs text-[#3F4E5C] dark:text-[#C4CED9] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(event) => setRememberMe(event.target.checked)}
              className="w-4 h-4 rounded border-[#172A3A]/25 text-[#176C89] focus:ring-[#208AAE]"
            />
            <span>Se souvenir de moi sur cet appareil</span>
          </label>
        )}

        <AuthPrimaryButton
          type="submit"
          loading={submitting}
          loadingLabel="Connexion en cours..."
          disabled={authActionPending || authLoading}
        >
          Se connecter
        </AuthPrimaryButton>
      </form>

      {capabilities.googleOAuth && (
        <>
          <AuthDivider />
          <GoogleAuthButton
            label="Continuer avec Google"
            loading={authActionPending}
            disabled={submitting || authLoading}
            onClick={() => void handleSignInWithGoogle()}
          />
        </>
      )}

      <p className="text-xs text-center text-[#52606D] dark:text-[#AAB6C5]">
        Pas encore de compte ?{' '}
        <Link
          to={ROUTES.AUTH.REGISTER}
          state={location.state}
          className="font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
        >
          Créer un compte
        </Link>
      </p>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 4. INSCRIPTION (/register)                                          */
/* ------------------------------------------------------------------ */

export const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    authReady,
    authLoading,
    authActionPending,
    authError,
    workspaceReady,
    moduleStates,
    personalSpace,
    businessSpaces,
    adapter,
    capabilities,
    handleSignInWithGoogle,
  } = useAuthFlow();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [legalModal, setLegalModal] = useState<'terms' | 'privacy' | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<'fullName' | 'email' | 'password' | 'confirmPassword' | 'acceptTerms', string>>
  >({});
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<AuthActionResult | null>(null);

  const initialUserRef = useRef<boolean | null>(null);
  if (authReady && !authLoading && initialUserRef.current === null) {
    initialUserRef.current = Boolean(user);
  }
  const justSignedIn = initialUserRef.current === false && Boolean(user);
  const spacesStatus = moduleStates.spaces.status;
  const spacesResolved =
    workspaceReady && (spacesStatus === 'ready' || spacesStatus === 'error');
  const postAuthTarget =
    spacesStatus === 'error'
      ? getPendingInvitationPath() ?? ROUTES.ROOT
      : resolvePostAuthDestination(location.state, { personalSpace, businessSpaces });

  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);

  if (authReady && !authLoading && user) {
    if (justSignedIn || !spacesResolved) {
      return (
        <AuthTransitionScreen
          ready={spacesResolved}
          title="Compte connecté"
          subtitle={
            spacesResolved
              ? 'Préparation de votre espace Nka Wari…'
              : 'Vérification de vos espaces existants…'
          }
          onComplete={() => navigate(postAuthTarget, { replace: true })}
        />
      );
    }
    return <Navigate to={postAuthTarget} replace />;
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    const nextErrors: typeof fieldErrors = {};
    if (fullName.trim().length < 2) {
      nextErrors.fullName = 'Veuillez renseigner votre nom complet.';
    }
    if (!email.trim()) {
      nextErrors.email = 'Veuillez saisir votre adresse e-mail.';
    } else if (!isValidEmail(email)) {
      nextErrors.email = 'Le format de l’adresse e-mail est invalide.';
    }
    if (!password) {
      nextErrors.password = 'Veuillez choisir un mot de passe.';
    } else if (!strength.isAcceptable) {
      nextErrors.password =
        'Utilisez au moins 8 caractères combinant majuscule, minuscule, chiffre ou symbole.';
    }
    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Veuillez confirmer votre mot de passe.';
    } else if (confirmPassword !== password) {
      nextErrors.confirmPassword = 'Les mots de passe ne correspondent pas.';
    }
    if (!acceptTerms) {
      nextErrors.acceptTerms =
        'Veuillez accepter les conditions d’utilisation et la politique de confidentialité.';
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    const result = await adapter.signUpWithEmail({
      fullName: fullName.trim(),
      email: email.trim(),
      password,
      acceptTerms,
    });
    setSubmitting(false);

    if (result.status === 'success') {
      if (result.requiresEmailVerification === false) {
        navigate(ROUTES.SETUP_SPACE, { replace: true });
      } else {
        navigate(
          `${ROUTES.AUTH.VERIFY_EMAIL}?email=${encodeURIComponent(result.email ?? email.trim())}`,
          { state: { email: result.email ?? email.trim() }, replace: true }
        );
      }
      return;
    }
    setFeedback(result);
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Créer un compte
        </h1>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5]">
          Lancez votre gestion financière personnelle et professionnelle.
        </p>
      </div>

      {authError && <AuthAlert tone="error" message={authError} />}
      {feedback && (
        <AuthAlert
          tone={alertToneForStatus(feedback.status)}
          title={
            feedback.status === 'not_configured'
              ? 'Inscription par e-mail non encore activée'
              : undefined
          }
          message={feedback.message}
        />
      )}

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-3.5">
        <AuthField
          label="Nom complet"
          type="text"
          name="fullName"
          autoComplete="name"
          placeholder="Ex. Aminata Ouédraogo"
          value={fullName}
          onChange={(event) => {
            setFullName(event.target.value);
            if (fieldErrors.fullName) setFieldErrors((p) => ({ ...p, fullName: undefined }));
          }}
          error={fieldErrors.fullName}
          disabled={submitting || authActionPending}
        />

        <AuthField
          label="Adresse e-mail"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          placeholder="nom@exemple.bf"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
          }}
          error={fieldErrors.email}
          disabled={submitting || authActionPending}
        />

        <div className="space-y-2">
          <PasswordField
            label="Mot de passe"
            name="password"
            autoComplete="new-password"
            placeholder="8 caractères minimum"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
            }}
            error={fieldErrors.password}
            disabled={submitting || authActionPending}
          />
          {password.length > 0 && <PasswordStrengthMeter strength={strength} />}
        </div>

        <PasswordField
          label="Confirmation du mot de passe"
          name="confirmPassword"
          autoComplete="new-password"
          placeholder="Saisissez à nouveau votre mot de passe"
          value={confirmPassword}
          onChange={(event) => {
            setConfirmPassword(event.target.value);
            if (fieldErrors.confirmPassword) {
              setFieldErrors((p) => ({ ...p, confirmPassword: undefined }));
            }
          }}
          error={fieldErrors.confirmPassword}
          disabled={submitting || authActionPending}
        />

        <div className="space-y-1.5 pt-0.5">
          <label className="flex items-start gap-2.5 text-xs text-[#3F4E5C] dark:text-[#C4CED9] leading-relaxed cursor-pointer select-none">
            <input
              type="checkbox"
              checked={acceptTerms}
              onChange={(event) => {
                setAcceptTerms(event.target.checked);
                if (fieldErrors.acceptTerms) {
                  setFieldErrors((p) => ({ ...p, acceptTerms: undefined }));
                }
              }}
              className="mt-0.5 w-4 h-4 rounded border-[#172A3A]/25 text-[#176C89] focus:ring-[#208AAE] shrink-0"
              disabled={submitting || authActionPending}
            />
            <span>
              J’accepte les{' '}
              <button
                type="button"
                onClick={() => setLegalModal('terms')}
                className="font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
              >
                conditions d’utilisation
              </button>{' '}
              et la{' '}
              <button
                type="button"
                onClick={() => setLegalModal('privacy')}
                className="font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
              >
                politique de confidentialité
              </button>
              .
            </span>
          </label>
          {fieldErrors.acceptTerms && (
            <p role="alert" className="text-xs font-medium text-[#B9314F] dark:text-[#F07891]">
              {fieldErrors.acceptTerms}
            </p>
          )}
        </div>

        <AuthPrimaryButton
          type="submit"
          loading={submitting}
          loadingLabel="Création du compte..."
          disabled={authActionPending || authLoading}
        >
          Créer mon compte
        </AuthPrimaryButton>
      </form>

      {capabilities.googleOAuth && (
        <>
          <AuthDivider />
          <GoogleAuthButton
            label="S’inscrire avec Google"
            loading={authActionPending}
            disabled={submitting || authLoading}
            onClick={() => void handleSignInWithGoogle()}
          />
        </>
      )}

      <p className="text-xs text-center text-[#52606D] dark:text-[#AAB6C5]">
        Déjà inscrit ?{' '}
        <Link
          to={ROUTES.AUTH.LOGIN}
          state={location.state}
          className="font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
        >
          Se connecter
        </Link>
      </p>

      <LegalModal topic={legalModal} onClose={() => setLegalModal(null)} />
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 5. MOT DE PASSE OUBLIÉ (/forgot-password)                           */
/* ------------------------------------------------------------------ */

export const ForgotPasswordPage: React.FC = () => {
  const location = useLocation();
  const { adapter } = useAuthFlow();
  const prefilledEmail = (location.state as { email?: string } | null)?.email ?? '';

  const [email, setEmail] = useState(prefilledEmail);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<AuthActionResult | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    if (!email.trim()) {
      setError('Veuillez saisir votre adresse e-mail.');
      return;
    }
    if (!isValidEmail(email)) {
      setError('Le format de l’adresse e-mail est invalide.');
      return;
    }
    setError(null);

    setSubmitting(true);
    const result = await adapter.requestPasswordReset({ email: email.trim() });
    setSubmitting(false);
    setFeedback(result);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <span className="w-10 h-10 rounded-xl bg-[#F9EBE0] dark:bg-[#101C2B] text-[#176C89] dark:text-[#48A9C9] flex items-center justify-center">
          <KeyRound className="w-5 h-5" aria-hidden="true" />
        </span>
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Mot de passe oublié
        </h1>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
          Indiquez l’adresse e-mail associée à votre compte pour recevoir un lien
          de réinitialisation sécurisé.
        </p>
      </div>

      {feedback && (
        <AuthAlert
          tone={alertToneForStatus(feedback.status)}
          title={
            feedback.status === 'success'
              ? 'Demande prise en compte'
              : feedback.status === 'not_configured'
                ? 'Récupération par e-mail non encore activée'
                : undefined
          }
          message={feedback.message}
        />
      )}

      {feedback?.status === 'success' ? (
        <div className="space-y-3">
          <Link to={ROUTES.AUTH.LOGIN} className="block">
            <AuthPrimaryButton type="button">
              Revenir à la connexion
            </AuthPrimaryButton>
          </Link>
        </div>
      ) : (
        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
          <AuthField
            label="Adresse e-mail"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            placeholder="nom@exemple.bf"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (error) setError(null);
            }}
            error={error}
            disabled={submitting}
          />

          <AuthPrimaryButton
            type="submit"
            loading={submitting}
            loadingLabel="Envoi en cours..."
          >
            Envoyer le lien de récupération
          </AuthPrimaryButton>
        </form>
      )}

      <div className="text-center">
        <Link
          to={ROUTES.AUTH.LOGIN}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Revenir à la connexion</span>
        </Link>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 6. VÉRIFICATION DE L'ADRESSE E-MAIL (/verify-email)                 */
/* ------------------------------------------------------------------ */

export const VerifyEmailPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    adapter,
    capabilities,
    user,
    authReady,
    authLoading,
    workspaceReady,
    moduleStates,
    personalSpace,
    businessSpaces,
  } = useAuthFlow();

  const spacesStatus = moduleStates.spaces.status;
  const spacesResolved =
    workspaceReady && (spacesStatus === 'ready' || spacesStatus === 'error');
  const postAuthTarget =
    spacesStatus === 'error'
      ? getPendingInvitationPath() ?? getPendingInvitationPath() ?? ROUTES.ROOT
      : resolvePostAuthDestination(location.state, { personalSpace, businessSpaces });

  const emailFromState = (location.state as { email?: string } | null)?.email ?? '';
  const targetEmail = (searchParams.get('email') ?? emailFromState).trim();

  const [cooldown, setCooldown] = useState<number>(
    capabilities.emailVerificationResend && targetEmail ? RESEND_COOLDOWN_SECONDS : 0
  );
  const [resending, setResending] = useState(false);
  const [feedback, setFeedback] = useState<AuthActionResult | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  if (authReady && !authLoading && user) {
    return (
      <AuthTransitionScreen
        ready={spacesResolved}
        title="Adresse e-mail confirmée"
        subtitle={
          spacesResolved
            ? 'Ouverture de votre espace Nka Wari…'
            : 'Vérification de vos espaces existants…'
        }
        onComplete={() => navigate(postAuthTarget, { replace: true })}
      />
    );
  }

  const handleResend = async () => {
    if (cooldown > 0 || resending) return;
    setFeedback(null);

    if (!targetEmail || !isValidEmail(targetEmail)) {
      setFeedback({
        status: 'error',
        message: 'Aucune adresse e-mail valide n’est associée à cette vérification.',
      });
      return;
    }

    setResending(true);
    const result = await adapter.resendVerificationEmail(targetEmail);
    setResending(false);
    setFeedback(result);

    if (result.status === 'success') {
      setCooldown(result.retryAfterSeconds ?? RESEND_COOLDOWN_SECONDS);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <span className="w-10 h-10 rounded-xl bg-[#F9EBE0] dark:bg-[#101C2B] text-[#176C89] dark:text-[#48A9C9] flex items-center justify-center">
          <MailCheck className="w-5 h-5" aria-hidden="true" />
        </span>
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Vérifiez votre adresse e-mail
        </h1>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
          {capabilities.emailVerificationResend
            ? 'Un e-mail de confirmation contenant un lien d’activation a été envoyé à l’adresse suivante :'
            : 'Cet écran accueille la confirmation après inscription dès que l’envoi d’e-mails Supabase Auth est raccordé.'}
        </p>
      </div>

      {targetEmail && (
        <div className="rounded-xl border border-[#172A3A]/10 dark:border-[#29384A] bg-[#F9EBE0]/45 dark:bg-[#101C2B] px-4 py-3 text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC] break-all">
          {targetEmail}
        </div>
      )}

      {feedback && (
        <AuthAlert
          tone={alertToneForStatus(feedback.status)}
          title={
            feedback.status === 'not_configured'
              ? 'Renvoi d’e-mail non encore activé'
              : undefined
          }
          message={feedback.message}
        />
      )}

      <div className="space-y-3">
        <AuthSecondaryButton
          type="button"
          onClick={() => void handleResend()}
          disabled={cooldown > 0 || resending || !targetEmail}
        >
          <RefreshCw
            className={`w-4 h-4 shrink-0 ${resending ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>
            {resending
              ? 'Renvoi en cours...'
              : cooldown > 0
                ? `Renvoyer dans ${cooldown} s`
                : 'Renvoyer l’e-mail de vérification'}
          </span>
        </AuthSecondaryButton>

        {cooldown > 0 && (
          <p className="text-[11px] text-center text-[#52606D] dark:text-[#AAB6C5] font-mono-code tabular-nums">
            Nouvelle tentative possible dans {cooldown} secondes
          </p>
        )}

        <Link to={ROUTES.AUTH.LOGIN} className="block pt-1">
          <AuthPrimaryButton type="button">
            Revenir à la connexion
          </AuthPrimaryButton>
        </Link>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 7. RÉINITIALISATION DU MOT DE PASSE (/reset-password)               */
/* ------------------------------------------------------------------ */

export const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { adapter } = useAuthFlow();
  const recoveryToken = searchParams.get('token') ?? searchParams.get('code');

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    newPassword?: string;
    confirmPassword?: string;
  }>({});
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<AuthActionResult | null>(null);

  const strength = useMemo(
    () => evaluatePasswordStrength(newPassword),
    [newPassword]
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedback(null);

    const nextErrors: typeof fieldErrors = {};
    if (!newPassword) {
      nextErrors.newPassword = 'Veuillez saisir un nouveau mot de passe.';
    } else if (!strength.isAcceptable) {
      nextErrors.newPassword =
        'Utilisez au moins 8 caractères combinant majuscule, minuscule, chiffre ou symbole.';
    }
    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Veuillez confirmer votre nouveau mot de passe.';
    } else if (confirmPassword !== newPassword) {
      nextErrors.confirmPassword = 'Les mots de passe ne correspondent pas.';
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    const result = await adapter.updatePassword({
      newPassword,
      token: recoveryToken,
    });
    setSubmitting(false);
    setFeedback(result);
  };

  if (feedback?.status === 'success') {
    return (
      <div className="space-y-6 text-center py-2">
        <div className="w-12 h-12 rounded-2xl bg-[#21845B]/12 text-[#21845B] dark:text-[#55C99A] flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
        </div>
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Mot de passe mis à jour
          </h1>
          <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
            {feedback.message}
          </p>
        </div>
        <Link to={ROUTES.AUTH.LOGIN} className="block">
          <AuthPrimaryButton type="button">
            Se connecter
          </AuthPrimaryButton>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
          Réinitialiser le mot de passe
        </h1>
        <p className="text-sm text-[#52606D] dark:text-[#AAB6C5]">
          Choisissez un nouveau mot de passe sécurisé pour votre compte Nka Wari.
        </p>
      </div>

      {feedback && (
        <AuthAlert
          tone={alertToneForStatus(feedback.status)}
          title={
            feedback.status === 'not_configured'
              ? 'Réinitialisation non encore activée'
              : undefined
          }
          message={feedback.message}
        />
      )}

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
        <div className="space-y-2">
          <PasswordField
            label="Nouveau mot de passe"
            name="newPassword"
            autoComplete="new-password"
            placeholder="8 caractères minimum"
            value={newPassword}
            onChange={(event) => {
              setNewPassword(event.target.value);
              if (fieldErrors.newPassword) {
                setFieldErrors((p) => ({ ...p, newPassword: undefined }));
              }
            }}
            error={fieldErrors.newPassword}
            disabled={submitting}
          />
          {newPassword.length > 0 && <PasswordStrengthMeter strength={strength} />}
        </div>

        <PasswordField
          label="Confirmer le nouveau mot de passe"
          name="confirmPassword"
          autoComplete="new-password"
          placeholder="Saisissez à nouveau le mot de passe"
          value={confirmPassword}
          onChange={(event) => {
            setConfirmPassword(event.target.value);
            if (fieldErrors.confirmPassword) {
              setFieldErrors((p) => ({ ...p, confirmPassword: undefined }));
            }
          }}
          error={fieldErrors.confirmPassword}
          disabled={submitting}
        />

        <AuthPrimaryButton
          type="submit"
          loading={submitting}
          loadingLabel="Validation en cours..."
        >
          Valider le nouveau mot de passe
        </AuthPrimaryButton>
      </form>

      <div className="text-center">
        <Link
          to={ROUTES.AUTH.LOGIN}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline underline-offset-2"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Revenir à la connexion</span>
        </Link>
      </div>
    </div>
  );
};

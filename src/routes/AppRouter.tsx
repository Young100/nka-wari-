import React, { useMemo, useState } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { Check, ChevronRight, Loader2, LogIn } from 'lucide-react';
import { AssistantPanel } from '../components/AssistantPanel.tsx';
import { BrandMark } from '../components/BrandMark.tsx';
import {
  ONBOARDING_STEPS,
  SettingsAndOnboardingView,
} from '../components/SettingsAndOnboardingView.tsx';
import { VisualStudioPanel } from '../components/VisualStudioPanel.tsx';
import { EmptyState } from '../components/ui/FinancialComponents.tsx';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import { AppShellLayout } from '../layouts/AppShellLayout.tsx';
import {
  BusinessEntryRedirect,
  BusinessSpaceLayout,
} from '../layouts/BusinessSpaceLayout.tsx';
import { PersonalSpaceLayout } from '../layouts/PersonalSpaceLayout.tsx';
import { getBusinessModulePath, ROUTES } from './routes.config.ts';

const BusinessWorkspaceIndexRedirect: React.FC = () => {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const { search } = useLocation();

  if (!workspaceId) {
    return <Navigate to={ROUTES.BUSINESS.ROOT} replace />;
  }

  return (
    <Navigate
      to={`${getBusinessModulePath(workspaceId, 'overview')}${search}`}
      replace
    />
  );
};

const AssistantRoutePage: React.FC = () => {
  const location = useLocation();
  const {
    isDemoMode,
    personalSpace,
    personalAccounts,
    activeBusiness,
    selectedActivityId,
  } = useWorkspaceContext();

  const routeState = location.state as { fromSpace?: 'PERSONAL' | 'BUSINESS' } | null;

  const contextSummary = useMemo(() => {
    const modeLabel = isDemoMode ? 'Démonstration fictive' : 'Compte Cloud connecté';
    const personalSummary = `Espace Personnel: ${
      personalSpace?.label ?? 'Non activé'
    } (${personalAccounts.length} comptes)`;

    let businessSummary = 'Contexte professionnel: Aucun espace sélectionné';
    if (routeState?.fromSpace === 'PERSONAL') {
      businessSummary = activeBusiness
        ? `Contexte courant: Espace Personnel (dernier espace pro consulté: ${activeBusiness.name})`
        : 'Contexte courant: Espace Personnel (aucun espace pro sélectionné)';
    } else if (routeState?.fromSpace === 'BUSINESS' && activeBusiness) {
      businessSummary = `Espace Professionnel sélectionné: ${
        activeBusiness.name
      } | Activité: ${selectedActivityId === 'ALL' ? 'Toutes' : selectedActivityId}`;
    } else if (activeBusiness) {
      businessSummary = `Dernier espace professionnel sélectionné: ${
        activeBusiness.name
      } | Activité: ${selectedActivityId === 'ALL' ? 'Toutes' : selectedActivityId}`;
    }

    return `Mode: ${modeLabel} | ${personalSummary} | ${businessSummary}`;
  }, [
    isDemoMode,
    personalSpace,
    personalAccounts.length,
    activeBusiness,
    selectedActivityId,
    routeState?.fromSpace,
  ]);

  return <AssistantPanel contextSummary={contextSummary} />;
};

const SettingsRoutePage: React.FC = () => {
  const {
    darkMode,
    setDarkMode,
    user,
    isDemoMode,
    personalSpace,
    businessSpaces,
    setModal,
  } = useWorkspaceContext();

  return (
    <SettingsAndOnboardingView
      darkMode={darkMode}
      onToggleDarkMode={setDarkMode}
      userEmail={user?.email ?? null}
      isDemoMode={isDemoMode}
      personalLabel={personalSpace?.label ?? null}
      businessCount={businessSpaces.length}
      onOpenNewBusiness={() => setModal('new_business')}
    />
  );
};

const OnboardingRoutePage: React.FC = () => {
  const navigate = useNavigate();
  const [stepIndex, setStepIndex] = useState(0);
  const current = ONBOARDING_STEPS[stepIndex] ?? ONBOARDING_STEPS[0];

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
          Parcours d’accueil Nka Wari
        </p>
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-1">
          Bienvenue sur Nka Wari
        </h1>
      </div>

      <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-5">
        <div className="flex items-center justify-between text-xs text-[#667085] dark:text-[#AAB6C5]">
          <span>
            Écran {stepIndex + 1} sur {ONBOARDING_STEPS.length}
          </span>
          <button
            type="button"
            onClick={() => navigate(ROUTES.PERSONAL.OVERVIEW)}
            className="hover:underline"
          >
            Passer
          </button>
        </div>

        <div className="space-y-2">
          <p className="font-display text-xs font-bold text-[#208AAE]">
            {current.step}. Nka Wari
          </p>
          <h2 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            {current.title}
          </h2>
          <p className="text-sm text-[#667085] dark:text-[#AAB6C5] leading-relaxed">
            {current.body}
          </p>
        </div>

        <div className="flex items-center justify-between pt-2">
          <div className="flex items-center gap-1.5">
            {ONBOARDING_STEPS.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setStepIndex(idx)}
                aria-label={`Écran ${idx + 1}`}
                className={`h-1.5 rounded-full transition-all ${
                  idx === stepIndex
                    ? 'w-6 bg-[#176C89] dark:bg-[#208AAE]'
                    : 'w-2 bg-[#E4E7EC] dark:bg-[#29384A]'
                }`}
              />
            ))}
          </div>
          {stepIndex < ONBOARDING_STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setStepIndex((s) => s + 1)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#176C89] dark:bg-[#208AAE] px-4 py-2 text-xs font-semibold text-white"
            >
              Continuer
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate(ROUTES.PERSONAL.OVERVIEW)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#21845B] dark:bg-[#55C99A] px-4 py-2 text-xs font-semibold text-white dark:text-[#101C2B]"
            >
              <Check className="w-3.5 h-3.5" />
              Commencer
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const LoginRoutePage: React.FC = () => {
  const navigate = useNavigate();
  const {
    user,
    authLoading,
    authActionPending,
    authError,
    handleSignInWithGoogle,
  } = useWorkspaceContext();

  if (!authLoading && user) {
    return <Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />;
  }

  return (
    <div className="max-w-md mx-auto py-8">
      <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 sm:p-8 space-y-5">
        <BrandMark />
        <div className="space-y-1.5">
          <h1 className="font-display text-xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Connexion à votre espace
          </h1>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5] leading-relaxed">
            Connectez votre compte Google pour accéder à vos espaces personnel et professionnel, ou explorez l’application en mode démonstration sans connexion.
          </p>
        </div>

        {authError && (
          <p
            role="alert"
            className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3 py-2 text-xs text-[#B9314F] dark:text-[#F07891]"
          >
            {authError}
          </p>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={authActionPending || authLoading}
            onClick={() => void handleSignInWithGoogle()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] hover:opacity-95 px-4 py-2.5 text-xs font-semibold text-white transition-opacity disabled:opacity-60"
          >
            {authActionPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LogIn className="w-4 h-4" />
            )}
            {authActionPending ? 'Connexion en cours...' : 'Connexion Google'}
          </button>

          {import.meta.env.DEV && (
            <button
              type="button"
              onClick={() => navigate(ROUTES.PERSONAL.OVERVIEW)}
              className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] px-4 py-2.5 text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] transition-colors"
            >
              Continuer en mode démonstration
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const NotFoundRoutePage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="space-y-4">
      <EmptyState
        title="Page introuvable"
        description="L’adresse demandée ne correspond à aucune vue de Nka Wari."
        actionLabel="Revenir à l’espace personnel"
        onAction={() => navigate(ROUTES.PERSONAL.OVERVIEW)}
      />
      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => navigate(ROUTES.BUSINESS.ROOT)}
          className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
        >
          Aller à l’espace professionnel
        </button>
      </div>
    </div>
  );
};

export const AppRouter: React.FC = () => {
  return (
    <Routes>
      <Route element={<AppShellLayout />}>
        <Route
          path={ROUTES.ROOT}
          element={<Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />}
        />

        {/* Espace Personnel */}
        <Route path={ROUTES.PERSONAL.ROOT} element={<PersonalSpaceLayout />}>
          <Route
            index
            element={<Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />}
          />
          <Route path="overview" element={null} />
          <Route path="accounts" element={null} />
          <Route path="transactions" element={null} />
          <Route path="budgets" element={null} />
          <Route path="savings" element={null} />
          <Route path="reports" element={null} />
          <Route
            path="*"
            element={<Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />}
          />
        </Route>

        {/* Espace Professionnel */}
        <Route path={ROUTES.BUSINESS.ROOT}>
          <Route index element={<BusinessEntryRedirect />} />
          <Route path=":workspaceId" element={<BusinessSpaceLayout />}>
            <Route index element={<BusinessWorkspaceIndexRedirect />} />
            <Route path="overview" element={null} />
            <Route path="activities" element={null} />
            <Route path="accounts" element={null} />
            <Route path="transactions" element={null} />
            <Route path="clients" element={null} />
            <Route path="quotes" element={null} />
            <Route path="invoices" element={null} />
            <Route path="payments" element={null} />
            <Route path="expenses" element={null} />
            <Route path="treasury" element={null} />
            <Route path="accounting" element={null} />
            <Route path="team" element={null} />
            <Route path="subscriptions" element={null} />
            <Route path="*" element={<BusinessWorkspaceIndexRedirect />} />
          </Route>
        </Route>

        {/* Routes transversales */}
        <Route path={ROUTES.SETTINGS} element={<SettingsRoutePage />} />
        <Route path={ROUTES.ASSISTANT} element={<AssistantRoutePage />} />
        <Route path={ROUTES.STUDIO} element={<VisualStudioPanel />} />
        <Route path={ROUTES.ONBOARDING} element={<OnboardingRoutePage />} />
        <Route path={ROUTES.AUTH.LOGIN} element={<LoginRoutePage />} />
        <Route
          path={ROUTES.AUTH.DEMO}
          element={<Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />}
        />

        {/* Fallback */}
        <Route path={ROUTES.NOT_FOUND} element={<NotFoundRoutePage />} />
      </Route>
    </Routes>
  );
};

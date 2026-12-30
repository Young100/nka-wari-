import React, { useMemo, useState } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { Check, ChevronRight } from 'lucide-react';
import { AssistantPanel } from '../components/AssistantPanel.tsx';
import { AuthExperienceLayout } from '../components/auth/AuthExperienceLayout.tsx';
import { InviteAcceptancePage } from '../pages/InviteAcceptancePage.tsx';
import {
  ForgotPasswordPage,
  IntroPage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
  VerifyEmailPage,
  WelcomePage,
} from '../components/auth/AuthScreens.tsx';
import { InitialSpaceSetupPage } from '../components/auth/InitialSpaceSetupPage.tsx';
import { WorkspaceRouteGuard } from '../components/auth/WorkspaceRouteGuard.tsx';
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
import {
  getBusinessModulePath,
  ROUTES,
} from './routes.config.ts';
import { resolveAuthenticatedHomePath } from '../utils/space-routing.ts';
import { hasCompletedIntro } from '../services/auth-flow.adapter.ts';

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

const RootEntryRedirect: React.FC = () => {
  const { user, personalSpace, businessSpaces } = useWorkspaceContext();
  if (!hasCompletedIntro()) {
    return <Navigate to={ROUTES.AUTH.INTRO} replace />;
  }
  if (!user) {
    return <Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />;
  }
  return (
    <Navigate
      to={resolveAuthenticatedHomePath({ personalSpace, businessSpaces })}
      replace
    />
  );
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
    handleCreatePersonalSpace,
    creatingPersonalSpace,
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
      onCreatePersonalSpace={async () => {
        await handleCreatePersonalSpace();
      }}
      creatingPersonalSpace={creatingPersonalSpace}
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
      {/* Parcours d'accueil et d'authentification plein écran */}
      <Route element={<AuthExperienceLayout />}>
        <Route path="/invite/accept" element={<InviteAcceptancePage />} />
        <Route path={ROUTES.AUTH.INTRO} element={<IntroPage />} />
        <Route path={ROUTES.AUTH.WELCOME} element={<WelcomePage />} />
        <Route path={ROUTES.AUTH.LOGIN} element={<LoginPage />} />
        <Route path={ROUTES.AUTH.REGISTER} element={<RegisterPage />} />
        <Route
          path={ROUTES.AUTH.FORGOT_PASSWORD}
          element={<ForgotPasswordPage />}
        />
        <Route path={ROUTES.AUTH.VERIFY_EMAIL} element={<VerifyEmailPage />} />
        <Route
          path={ROUTES.AUTH.RESET_PASSWORD}
          element={<ResetPasswordPage />}
        />
      </Route>

      {/* Configuration initiale authentifiée (choix unique Personnel OU Professionnel) */}
      <Route path={ROUTES.SETUP_SPACE} element={<InitialSpaceSetupPage />} />

      {/* Shell applicatif existant protégé par la garde de session et d'espaces */}
      <Route element={<WorkspaceRouteGuard />}>
        <Route element={<AppShellLayout />}>
          <Route path={ROUTES.ROOT} element={<RootEntryRedirect />} />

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
        <Route
          path={ROUTES.AUTH.DEMO}
          element={<Navigate to={ROUTES.PERSONAL.OVERVIEW} replace />}
        />

        {/* Fallback */}
        <Route path={ROUTES.NOT_FOUND} element={<NotFoundRoutePage />} />
        </Route>
      </Route>
    </Routes>
  );
};

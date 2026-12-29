import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Loader2, LogOut, RefreshCw } from 'lucide-react';
import { useWorkspaceContext } from '../../context/WorkspaceContext.tsx';
import { ROUTES } from '../../routes/routes.config.ts';
import { hasAnySpace } from '../../utils/space-routing.ts';
import { hasCompletedIntro } from '../../services/auth-flow.adapter.ts';
import { BrandMark } from '../BrandMark.tsx';
import { AuthPrimaryButton, AuthSecondaryButton } from './AuthFormPrimitives.tsx';

/**
 * Garde de protection autour d'AppShellLayout :
 * - En production, bloque strictement l'accès non authentifié vers /welcome.
 * - En développement, conserve le mode Démonstration existant pour !user.
 * - Pour tout utilisateur authentifié sans aucun espace existant (après chargement
 *   confirmé), redirige vers l'écran de configuration initiale (/setup).
 */
export const WorkspaceRouteGuard: React.FC = () => {
  const location = useLocation();
  const {
    user,
    authReady,
    authLoading,
    workspaceReady,
    moduleStates,
    retryModule,
    personalSpace,
    businessSpaces,
    handleLogoutConfirm,
    loggingOut,
  } = useWorkspaceContext();

  if (!authReady || authLoading) {
    return <GuardStatusScreen label="Vérification de votre session…" />;
  }

  if (!user) {
    if (import.meta.env.PROD) {
      return (
        <Navigate
          to={hasCompletedIntro() ? ROUTES.AUTH.WELCOME : ROUTES.AUTH.INTRO}
          state={{ from: `${location.pathname}${location.search}` }}
          replace
        />
      );
    }
    return <Outlet />;
  }

  const spacesStatus = moduleStates.spaces.status;
  if (!workspaceReady || spacesStatus === 'idle' || spacesStatus === 'loading') {
    return <GuardStatusScreen label="Chargement de vos espaces Nka Wari…" />;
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
              Chargement des espaces indisponible
            </h1>
            <p className="text-sm text-[#52606D] dark:text-[#AAB6C5] leading-relaxed">
              {moduleStates.spaces.error ??
                'Nous n’avons pas pu vérifier vos espaces existants. Aucune modification n’a été effectuée.'}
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

  if (!hasAnySpace({ personalSpace, businessSpaces })) {
    return <Navigate to={ROUTES.SETUP_SPACE} replace />;
  }

  return <Outlet />;
};

const GuardStatusScreen: React.FC<{ label: string }> = ({ label }) => (
  <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#F9EBE0]/55 dark:bg-[#101C2B] px-6 text-center gap-5">
    <BrandMark />
    <div className="inline-flex items-center gap-2.5 text-sm font-medium text-[#52606D] dark:text-[#AAB6C5]">
      <Loader2
        className="w-4 h-4 animate-spin text-[#176C89] dark:text-[#48A9C9]"
        aria-hidden="true"
      />
      <span>{label}</span>
    </div>
  </div>
);

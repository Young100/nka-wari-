import { useMemo } from 'react';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import {
  createAuthFlowAdapter,
  resolveAuthFlowCapabilities,
} from '../services/auth-flow.adapter.ts';
import type { ExternalAuthFlowMethods } from '../types/auth-flow.ts';

/**
 * Point d'intégration unique entre les écrans d'authentification et AuthContext / WorkspaceContext.
 *
 * Dès que Supabase Auth exposera les méthodes e-mail / mot de passe dans AuthContext,
 * il suffira de les passer dans `externalMethods` ci-dessous : les écrans les utiliseront
 * immédiatement sans aucun changement d'interface ni simulation locale.
 */
export function useAuthFlow() {
  const workspace = useWorkspaceContext();

  // Raccordement futur des méthodes Supabase Auth (signInWithEmail, signUpWithEmail,
  // requestPasswordReset, resendVerificationEmail, updatePassword, supportsRememberMe).
  const externalMethods = useMemo<ExternalAuthFlowMethods>(() => ({}), []);

  const adapter = useMemo(
    () => createAuthFlowAdapter(externalMethods),
    [externalMethods]
  );

  const capabilities = useMemo(
    () =>
      resolveAuthFlowCapabilities(
        externalMethods,
        typeof workspace.handleSignInWithGoogle === 'function'
      ),
    [externalMethods, workspace.handleSignInWithGoogle]
  );

  return {
    user: workspace.user,
    authReady: workspace.authReady,
    authLoading: workspace.authLoading,
    authActionPending: workspace.authActionPending,
    authError: workspace.authError,
    workspaceReady: workspace.workspaceReady,
    moduleStates: workspace.moduleStates,
    personalSpace: workspace.personalSpace,
    businessSpaces: workspace.businessSpaces,
    darkMode: workspace.darkMode,
    handleSignInWithGoogle: workspace.handleSignInWithGoogle,
    adapter,
    capabilities,
  };
}

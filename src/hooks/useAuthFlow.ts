import { useMemo } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import { createAuthFlowAdapter, resolveAuthFlowCapabilities } from '../services/auth-flow.adapter.ts';
import type { ExternalAuthFlowMethods } from '../types/auth-flow.ts';

export function useAuthFlow() {
  const auth = useAuth();
  const workspace = useWorkspaceContext();
  const externalMethods = useMemo<ExternalAuthFlowMethods>(() => ({
    signInWithEmail: auth.signInWithEmail,
    signUpWithEmail: auth.signUpWithEmail,
    requestPasswordReset: auth.requestPasswordReset,
    resendVerificationEmail: auth.resendVerificationEmail,
    updatePassword: auth.updatePassword,
    supportsRememberMe: false,
  }), [auth.signInWithEmail, auth.signUpWithEmail, auth.requestPasswordReset, auth.resendVerificationEmail, auth.updatePassword]);
  const adapter = useMemo(() => createAuthFlowAdapter(externalMethods), [externalMethods]);
  const capabilities = useMemo(() => resolveAuthFlowCapabilities(externalMethods, true), [externalMethods]);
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

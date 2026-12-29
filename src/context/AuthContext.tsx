import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthActionResult, PasswordResetRequestInput, ResetPasswordInput, SignInEmailInput, SignUpEmailInput } from '../types/auth-flow.ts';

export interface AppAuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export interface AuthContextValue {
  user: AppAuthUser | null;
  loading: boolean;
  authReady: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (input: SignInEmailInput) => Promise<AuthActionResult>;
  signUpWithEmail: (input: SignUpEmailInput) => Promise<AuthActionResult>;
  requestPasswordReset: (input: PasswordResetRequestInput) => Promise<AuthActionResult>;
  resendVerificationEmail: (email: string) => Promise<AuthActionResult>;
  updatePassword: (input: ResetPasswordInput) => Promise<AuthActionResult>;
  logout: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

interface SupabaseSession {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user: AppAuthUser;
}

interface SupabaseTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: {
    id?: string;
    email?: string | null;
    user_metadata?: { full_name?: string; name?: string };
  };
}

const SESSION_KEY = 'nka-wari.supabase.session';
const SIGNUP_VERIFIER_KEY = 'nka-wari.supabase.pkce_verifier.signup';
const OAUTH_VERIFIER_KEY = 'nka-wari.supabase.pkce_verifier.oauth';
const PASSWORD_RECOVERY_VERIFIER_KEY = 'nka-wari.supabase.pkce_verifier.recovery';
const LEGACY_VERIFIER_KEY = 'nka-wari.supabase.pkce_verifier';

function verifierKeyForCallback(pathname: string): string {
  if (pathname === '/verify-email') return SIGNUP_VERIFIER_KEY;
  if (pathname === '/reset-password') return PASSWORD_RECOVERY_VERIFIER_KEY;
  return OAUTH_VERIFIER_KEY;
}
const PASSWORD_RECOVERY_KEY = 'nka-wari.supabase.password_recovery';
const AuthContext = createContext<AuthContextValue | null>(null);

let supabaseConfigPromise: Promise<{ url: string; key: string } | null> | null = null;

async function getSupabaseConfig(): Promise<{ url: string; key: string } | null> {
  if (!supabaseConfigPromise) {
    supabaseConfigPromise = (async () => {
      // Runtime configuration is authoritative on Cloudflare. VITE_* values
      // remain a fallback for local development and static preview builds.
      try {
        const response = await fetch('/api/public-config', {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (response.ok) {
          const payload = await response.json() as {
            supabaseUrl?: unknown;
            publishableKey?: unknown;
          };
          if (typeof payload.supabaseUrl === 'string' && typeof payload.publishableKey === 'string') {
            const runtimeUrl = payload.supabaseUrl.trim().replace(/\/+$/, '');
            const runtimeKey = payload.publishableKey.trim();
            const parsed = new URL(runtimeUrl);
            if (parsed.protocol === 'https:' && runtimeKey) {
              return { url: runtimeUrl, key: runtimeKey };
            }
          }
        }
      } catch {
        // Continue to the build-time fallback below.
      }

      const url = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
      const key =
        import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ||
        import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
      if (!url || !key) return null;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') return null;
        return { url, key };
      } catch {
        return null;
      }
    })();
  }
  return supabaseConfigPromise;
}

function mapUser(user: SupabaseTokenResponse['user']): AppAuthUser | null {
  if (!user || typeof user.id !== 'string') return null;
  const metadata = user.user_metadata ?? {};
  return {
    uid: user.id,
    email: typeof user.email === 'string' ? user.email : null,
    displayName:
      (typeof metadata.full_name === 'string' && metadata.full_name) ||
      (typeof metadata.name === 'string' && metadata.name) ||
      null,
  };
}

function readSession(): SupabaseSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as SupabaseSession;
    if (
      typeof value.access_token !== 'string' ||
      typeof value.refresh_token !== 'string' ||
      !Number.isFinite(value.expires_at) ||
      !value.user?.uid
    ) return null;
    return value;
  } catch {
    return null;
  }
}

function saveSession(session: SupabaseSession | null) {
  if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else window.localStorage.removeItem(SESSION_KEY);
}

async function requestToken(
  grant: 'pkce' | 'refresh_token' | 'password',
  body: Record<string, string>
): Promise<SupabaseSession> {
  const config = await getSupabaseConfig();
  if (!config) throw new Error('Configuration Supabase manquante : renseignez VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY (ou VITE_SUPABASE_ANON_KEY en compatibilité).');
  const response = await fetch(`${config.url}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: config.key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const payload = (await response.json().catch(() => ({}))) as SupabaseTokenResponse & { msg?: string; message?: string; error_description?: string };
  if (!response.ok || !payload.access_token || !payload.refresh_token) {
    throw new Error(payload.error_description || payload.msg || payload.message || 'Échange du jeton Supabase impossible.');
  }
  const user = mapUser(payload.user);
  if (!user) throw new Error('Supabase n’a pas retourné une identité utilisateur valide.');
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_at: Date.now() + Math.max(0, payload.expires_in ?? 3600) * 1000,
    user,
  };
}


async function verifyEmailTokenHash(tokenHash: string): Promise<SupabaseSession> {
  const config = await getSupabaseConfig();
  if (!config) throw new Error('Configuration Supabase manquante.');
  const response = await fetch(`${config.url}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: config.key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token_hash: tokenHash, type: 'email' }),
    cache: 'no-store',
  });
  const payload = (await response.json().catch(() => ({}))) as SupabaseTokenResponse & { msg?: string; message?: string; error_description?: string };
  if (!response.ok || !payload.access_token || !payload.refresh_token) {
    throw new Error(payload.error_description || payload.msg || payload.message || 'La confirmation de l’adresse e-mail a échoué. Demandez un nouveau lien.');
  }
  const user = mapUser(payload.user);
  if (!user) throw new Error('Supabase n’a pas retourné une identité utilisateur valide après confirmation.');
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_at: Date.now() + Math.max(0, payload.expires_in ?? 3600) * 1000,
    user,
  };
}

async function createPkcePair() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { verifier, challenge };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<SupabaseSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const applySession = useCallback((next: SupabaseSession | null) => {
    saveSession(next);
    setSession(next);
  }, []);

  const refreshSession = useCallback(async (current: SupabaseSession) => {
    const next = await requestToken('refresh_token', { refresh_token: current.refresh_token });
    applySession(next);
    return next;
  }, [applySession]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const tokenHash = params.get('token_hash');
        const code = params.get('code');
        const oauthError = params.get('error_description') || params.get('error');
        if (oauthError) {
          throw new Error(oauthError);
        }
        if (tokenHash) {
          const next = await verifyEmailTokenHash(tokenHash);
          window.history.replaceState({}, document.title, window.location.pathname);
          if (active) applySession(next);
        } else if (code) {
          const callbackVerifierKey = verifierKeyForCallback(window.location.pathname);
          const verifier = window.localStorage.getItem(callbackVerifierKey)
            ?? window.localStorage.getItem(LEGACY_VERIFIER_KEY);
          if (!verifier) {
            const flowLabel = window.location.pathname === '/verify-email'
              ? 'confirmation de l’adresse e-mail'
              : window.location.pathname === '/reset-password'
                ? 'récupération du mot de passe'
                : 'connexion Google';
            throw new Error(`Vérification PKCE absente pour la ${flowLabel}. Recommencez cette opération depuis Nka Wari.`);
          }
          const isPasswordRecovery = window.location.pathname === '/reset-password';
          const next = await requestToken('pkce', { auth_code: code, code_verifier: verifier });
          window.localStorage.removeItem(callbackVerifierKey);
          window.localStorage.removeItem(LEGACY_VERIFIER_KEY);
          if (isPasswordRecovery) window.localStorage.setItem(PASSWORD_RECOVERY_KEY, '1');
          window.history.replaceState({}, document.title, window.location.pathname);
          if (active) applySession(next);
        } else {
          const stored = readSession();
          if (stored) {
            const next = stored.expires_at <= Date.now() + 60_000
              ? await requestToken('refresh_token', { refresh_token: stored.refresh_token })
              : stored;
            if (active) applySession(next);
          }
        }
      } catch (error) {
        saveSession(null);
        if (active) {
          setSession(null);
          setAuthError(error instanceof Error ? error.message : 'Connexion Supabase impossible.');
        }
      } finally {
        if (active) {
          setLoading(false);
          setAuthReady(true);
        }
      }
    };
    void initialize();
    return () => { active = false; };
  }, [applySession]);

  useEffect(() => {
    if (!session) return;
    const delay = Math.max(5_000, session.expires_at - Date.now() - 60_000);
    const timer = window.setTimeout(() => {
      void refreshSession(session).catch((error: unknown) => {
        applySession(null);
        setAuthError(error instanceof Error ? error.message : 'La session Supabase a expiré.');
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [session, refreshSession, applySession]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    const config = await getSupabaseConfig();
    if (!config) {
      setAuthError('Connexion Google indisponible : configurez VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY (ou VITE_SUPABASE_ANON_KEY en compatibilité).');
      return;
    }
    try {
      const { verifier, challenge } = await createPkcePair();
      window.localStorage.setItem(OAUTH_VERIFIER_KEY, verifier);
      const authorizeUrl = new URL(`${config.url}/auth/v1/authorize`);
      authorizeUrl.searchParams.set('provider', 'google');
      authorizeUrl.searchParams.set('redirect_to', window.location.origin);
      authorizeUrl.searchParams.set('code_challenge', challenge);
      authorizeUrl.searchParams.set('code_challenge_method', 's256');
      window.location.assign(authorizeUrl.toString());
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Impossible de démarrer la connexion Google.');
    }
  }, []);


  const signInWithEmail = useCallback(async (input: SignInEmailInput): Promise<AuthActionResult> => {
    setAuthError(null);
    try {
      const next = await requestToken('password', { email: input.email.trim(), password: input.password });
      applySession(next);
      return { status: 'success', message: 'Connexion réussie.' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Connexion impossible.';
      setAuthError(message);
      return { status: 'error', message };
    }
  }, [applySession]);

  const signUpWithEmail = useCallback(async (input: SignUpEmailInput): Promise<AuthActionResult> => {
    setAuthError(null);
    let verifierStored = false;
    try {
      const config = await getSupabaseConfig();
      if (!config) throw new Error('Configuration Supabase manquante.');
      const redirectTo = new URL('/verify-email', window.location.origin).toString();
      const { verifier, challenge } = await createPkcePair();
      window.localStorage.setItem(SIGNUP_VERIFIER_KEY, verifier);
      verifierStored = true;
      const response = await fetch(`${config.url}/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: 'POST',
        headers: { apikey: config.key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: input.email.trim(), password: input.password, data: { full_name: input.fullName.trim(), name: input.fullName.trim() }, code_challenge: challenge, code_challenge_method: 's256' }),
        cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({})) as SupabaseTokenResponse & { msg?: string; message?: string; error_description?: string };
      if (!response.ok) {
        window.localStorage.removeItem(SIGNUP_VERIFIER_KEY);
        verifierStored = false;
        throw new Error(payload.msg || payload.message || payload.error_description || 'Création du compte impossible.');
      }
      if (payload.access_token && payload.refresh_token) {
        const user = mapUser(payload.user);
        if (!user) throw new Error('Supabase n’a pas retourné une identité utilisateur valide.');
        applySession({ access_token: payload.access_token, refresh_token: payload.refresh_token, expires_at: Date.now() + Math.max(0, payload.expires_in ?? 3600) * 1000, user });
        window.localStorage.removeItem(SIGNUP_VERIFIER_KEY);
        verifierStored = false;
        return { status: 'success', message: 'Votre compte a été créé.', email: input.email.trim(), requiresEmailVerification: false };
      }
      // Supabase can return a successful 2xx signup response without a user
      // object (including privacy-preserving responses). Do not mistake it for
      // a failed request or create a local session: route to email verification.
      return {
        status: 'success',
        message: 'Si cette adresse peut être utilisée, consultez votre boîte e-mail pour poursuivre la vérification.',
        email: input.email.trim(),
        requiresEmailVerification: true,
      };
    } catch (error) {
      if (verifierStored) window.localStorage.removeItem(SIGNUP_VERIFIER_KEY);
      const message = error instanceof Error ? error.message : 'Création du compte impossible.';
      setAuthError(message);
      return { status: 'error', message };
    }
  }, [applySession]);

  const requestPasswordReset = useCallback(async (input: PasswordResetRequestInput): Promise<AuthActionResult> => {
    try {
      const config = await getSupabaseConfig();
      if (!config) throw new Error('Configuration Supabase manquante.');
      const redirectTo = new URL('/reset-password', window.location.origin).toString();
      const { verifier, challenge } = await createPkcePair();
      window.localStorage.setItem(PASSWORD_RECOVERY_VERIFIER_KEY, verifier);
      const response = await fetch(`${config.url}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: 'POST', headers: { apikey: config.key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: input.email.trim(), code_challenge: challenge, code_challenge_method: 's256' }), cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({})) as { msg?: string; message?: string; error_description?: string };
      if (!response.ok) throw new Error(payload.msg || payload.message || payload.error_description || 'Envoi du lien impossible.');
      return { status: 'success', message: 'Si cette adresse correspond à un compte, un lien de récupération vient d’être envoyé.' };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : 'Envoi du lien impossible.' };
    }
  }, []);

  const resendVerificationEmail = useCallback(async (email: string): Promise<AuthActionResult> => {
    try {
      const config = await getSupabaseConfig();
      if (!config) throw new Error('Configuration Supabase manquante.');
      const redirectTo = new URL('/verify-email', window.location.origin).toString();
      const response = await fetch(`${config.url}/auth/v1/resend`, {
        method: 'POST', headers: { apikey: config.key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ type: 'signup', email: email.trim(), email_redirect_to: redirectTo }), cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({})) as { msg?: string; message?: string; error_description?: string };
      if (!response.ok) throw new Error(payload.msg || payload.message || payload.error_description || 'Renvoi de l’e-mail impossible.');
      return { status: 'success', message: 'Un nouvel e-mail de confirmation a été demandé.', retryAfterSeconds: 60 };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : 'Renvoi de l’e-mail impossible.' };
    }
  }, []);

  const logout = useCallback(async () => {
    const current = session;
    applySession(null);
    window.localStorage.removeItem(PASSWORD_RECOVERY_KEY);
    setAuthError(null);
    if (!current) return;
    const config = await getSupabaseConfig();
    if (!config) return;
    const response = await fetch(`${config.url}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: config.key, Authorization: `Bearer ${current.access_token}` },
      cache: 'no-store',
    });
    if (!response.ok && response.status !== 401) {
      throw new Error('La session locale a été fermée, mais Supabase n’a pas confirmé la déconnexion distante.');
    }
  }, [session, applySession]);

  const getIdToken = useCallback(async () => {
    if (!session) return null;
    if (session.expires_at > Date.now() + 60_000) return session.access_token;
    try {
      return (await refreshSession(session)).access_token;
    } catch {
      applySession(null);
      return null;
    }
  }, [session, refreshSession, applySession]);

  const updatePassword = useCallback(async (input: ResetPasswordInput): Promise<AuthActionResult> => {
    try {
      if (window.localStorage.getItem(PASSWORD_RECOVERY_KEY) !== '1') {
        throw new Error('Ouvrez le lien de récupération reçu par e-mail avant de choisir un nouveau mot de passe.');
      }
      const token = await getIdToken();
      if (!token) throw new Error('Le lien de récupération est invalide ou expiré. Demandez un nouveau lien.');
      const config = await getSupabaseConfig();
      if (!config) throw new Error('Configuration Supabase manquante.');
      const response = await fetch(`${config.url}/auth/v1/user`, {
        method: 'PUT', headers: { apikey: config.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ password: input.newPassword }), cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({})) as { msg?: string; message?: string; error_description?: string };
      if (!response.ok) throw new Error(payload.msg || payload.message || payload.error_description || 'Mise à jour du mot de passe impossible.');
      window.localStorage.removeItem(PASSWORD_RECOVERY_KEY);
      return { status: 'success', message: 'Votre mot de passe a été mis à jour. Vous pouvez maintenant vous connecter.' };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : 'Mise à jour du mot de passe impossible.' };
    }
  }, [getIdToken]);

  return (
    <AuthContext.Provider value={{
      user: session?.user ?? null,
      loading,
      authReady,
      authError,
      signInWithGoogle,
      signInWithEmail,
      signUpWithEmail,
      requestPasswordReset,
      resendVerificationEmail,
      updatePassword,
      logout,
      getIdToken,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

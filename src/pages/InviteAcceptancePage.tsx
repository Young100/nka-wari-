import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.tsx';
import { createApiService } from '../services/api.service.ts';
import { getBusinessModulePath, ROUTES } from '../routes/routes.config.ts';
import { PENDING_INVITATION_PATH_KEY } from '../utils/space-routing.ts';

interface AcceptanceResult {
  workspace_id: string;
  role: string;
}

export const InviteAcceptancePage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, loading, authReady, getIdToken, logout } = useAuth();
  const api = useMemo(() => createApiService(getIdToken), [getIdToken]);
  const token = new URLSearchParams(location.search).get('token') ?? '';
  const hasValidToken = /^[A-Za-z0-9_-]{40,64}$/.test(token);
  const invitePath = location.pathname + location.search;
  const attemptedUser = useRef<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState<AcceptanceResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changingAccount, setChangingAccount] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!hasValidToken) return;
    try { window.sessionStorage.setItem(PENDING_INVITATION_PATH_KEY, invitePath); } catch { /* URL remains available for manual return. */ }
  }, [hasValidToken, invitePath]);

  useEffect(() => {
    if (!authReady || loading || !user || !hasValidToken || accepted) {
      if (!user) attemptedUser.current = null;
      return;
    }
    if (attemptedUser.current === user.uid) return;
    attemptedUser.current = user.uid;
    let cancelled = false;
    setAccepting(true);
    setError(null);
    void api.post<AcceptanceResult>(
      '/api/business/invitations/accept',
      { token },
      'Impossible d’accepter cette invitation.'
    ).then((result) => {
      if (cancelled) return;
      if (!result.workspace_id) throw new Error('La réponse du serveur ne contient pas l’espace invité.');
      setAccepted(result);
      try { window.sessionStorage.removeItem(PENDING_INVITATION_PATH_KEY); } catch { /* Ignore unavailable storage. */ }
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(cause instanceof Error ? cause.message : 'Cette invitation n’a pas pu être acceptée.');
    }).finally(() => {
      if (!cancelled) setAccepting(false);
    });
    return () => { cancelled = true; };
  }, [accepted, api, authReady, hasValidToken, loading, retryCount, token, user?.uid]);

  const changeAccount = async () => {
    setChangingAccount(true);
    try {
      await logout();
      navigate(ROUTES.AUTH.LOGIN, { replace: true, state: { from: invitePath } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de changer de compte.');
    } finally {
      setChangingAccount(false);
    }
  };

  if (!hasValidToken) {
    return (
      <div className="space-y-4">
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">Invitation invalide</h1>
        <p className="text-sm text-[#667085] dark:text-[#AAB6C5]">Le lien ne contient pas de jeton d’invitation valide. Demandez un nouveau lien au propriétaire de l’espace.</p>
        <Link to={ROUTES.AUTH.LOGIN} className="text-sm font-semibold text-[#176C89] dark:text-[#48A9C9]">Revenir à la connexion</Link>
      </div>
    );
  }

  if (!authReady || loading) {
    return (
      <div className="space-y-3">
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">Vérification de l’invitation</h1>
        <p className="text-sm text-[#667085] dark:text-[#AAB6C5]">Vérification de votre session…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">Vous êtes invité à rejoindre Nka Wari</h1>
          <p className="text-sm text-[#667085] dark:text-[#AAB6C5] mt-2">
            Connectez-vous ou créez un compte avec l’adresse e-mail qui a reçu cette invitation. L’acceptation sera reprise après authentification.
          </p>
        </div>
        <div className="grid gap-3">
          <Link to={ROUTES.AUTH.LOGIN} state={{ from: invitePath }}
            className="rounded-lg bg-[#176C89] px-4 py-3 text-center text-sm font-semibold text-white">Se connecter</Link>
          <Link to={ROUTES.AUTH.REGISTER} state={{ from: invitePath }}
            className="rounded-lg border border-[#D0D5DD] dark:border-[#34465C] px-4 py-3 text-center text-sm font-semibold text-[#176C89] dark:text-[#48A9C9]">Créer un compte</Link>
        </div>
      </div>
    );
  }

  if (accepted) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">Invitation acceptée</h1>
          <p className="text-sm text-[#667085] dark:text-[#AAB6C5] mt-2">
            Votre compte est maintenant membre de l’espace professionnel. Votre rôle : <strong>{accepted.role}</strong>.
          </p>
        </div>
        <button type="button" onClick={() => window.location.assign(getBusinessModulePath(accepted.workspace_id, 'overview'))}
          className="w-full rounded-lg bg-[#176C89] px-4 py-3 text-sm font-semibold text-white">
          Ouvrir l’espace professionnel
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC]">Acceptation de l’invitation</h1>
        <p className="text-sm text-[#667085] dark:text-[#AAB6C5] mt-2">
          Connecté en tant que <strong>{user.email ?? 'compte utilisateur'}</strong>. L’invitation ne peut être acceptée qu’avec l’adresse e-mail destinataire.
        </p>
      </div>
      {accepting && <p className="text-sm text-[#667085] dark:text-[#AAB6C5]">Acceptation en cours…</p>}
      {error && (
        <div className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/5 p-3 space-y-3">
          <p role="alert" className="text-sm text-[#B9314F]">{error}</p>
          <div className="flex flex-wrap gap-4">
            <button type="button" onClick={() => {
              attemptedUser.current = null;
              setRetryCount((value) => value + 1);
              setError(null);
            }} className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9]">
              Réessayer
            </button>
            <button type="button" disabled={changingAccount} onClick={() => void changeAccount()}
              className="text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] disabled:opacity-50">
              {changingAccount ? 'Déconnexion…' : 'Changer de compte'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

import { getBusinessModulePath, ROUTES } from '../routes/routes.config.ts';

export const PENDING_INVITATION_PATH_KEY = 'nkawari:pending-invitation-path';

export interface UserSpacesSummary {
  personalSpace: { id: string } | null | undefined;
  businessSpaces: ReadonlyArray<{ id: string }>;
}

const AUTH_AND_SETUP_PREFIXES = [
  ROUTES.SETUP_SPACE,
  ROUTES.AUTH.INTRO,
  ROUTES.AUTH.WELCOME,
  ROUTES.AUTH.LOGIN,
  ROUTES.AUTH.REGISTER,
  ROUTES.AUTH.FORGOT_PASSWORD,
  ROUTES.AUTH.VERIFY_EMAIL,
  ROUTES.AUTH.RESET_PASSWORD,
] as const;

export function hasAnySpace(spaces: UserSpacesSummary): boolean {
  return Boolean(spaces.personalSpace) || spaces.businessSpaces.length > 0;
}

export function isSafeAppRedirectPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  const pathname = value.split('?')[0]?.split('#')[0] ?? value;
  return !AUTH_AND_SETUP_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/**
 * Détermine la destination principale d'un utilisateur authentifié en fonction
 * des espaces réellement existants :
 * - Aucun espace → écran de configuration initiale (/setup)
 * - Espace personnel existant → /personal/overview
 * - Sinon premier espace professionnel → /business/:id/overview
 */
export function resolveAuthenticatedHomePath(spaces: UserSpacesSummary): string {
  if (spaces.personalSpace) {
    return ROUTES.PERSONAL.OVERVIEW;
  }
  const firstBusiness = spaces.businessSpaces[0];
  if (firstBusiness?.id) {
    return getBusinessModulePath(firstBusiness.id, 'overview');
  }
  return ROUTES.SETUP_SPACE;
}

/**
 * Détermine la destination post-authentification :
 * - Si l'utilisateur n'a encore aucun espace, il est toujours orienté vers /setup.
 * - Sinon, respecte un `state.from` interne et sûr (hors routes auth / setup),
 *   ou bascule vers l'espace existant principal.
 */
export function getPendingInvitationPath(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.sessionStorage.getItem(PENDING_INVITATION_PATH_KEY);
    if (!isSafeAppRedirectPath(value)) return null;
    const pathname = value.split('?')[0]?.split('#')[0] ?? value;
    const query = value.split('?')[1]?.split('#')[0] ?? '';
    return pathname === '/invite/accept' && new URLSearchParams(query).has('token') ? value : null;
  } catch {
    return null;
  }
}

export function resolvePostAuthDestination(
  locationState: unknown,
  spaces: UserSpacesSummary
): string {
  const from = (locationState as { from?: unknown } | null)?.from;
  const pendingInvitation = getPendingInvitationPath();
  const isInvitationPath = (value: unknown): value is string => {
    if (!isSafeAppRedirectPath(value)) return false;
    const pathname = value.split('?')[0]?.split('#')[0] ?? value;
    const query = value.split('?')[1]?.split('#')[0] ?? '';
    return pathname === '/invite/accept' && new URLSearchParams(query).has('token');
  };
  if (isInvitationPath(from)) return from;
  if (pendingInvitation) return pendingInvitation;
  if (!hasAnySpace(spaces)) return ROUTES.SETUP_SPACE;
  if (isSafeAppRedirectPath(from)) return from;
  return resolveAuthenticatedHomePath(spaces);
}

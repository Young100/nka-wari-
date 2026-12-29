import { getBusinessModulePath, ROUTES } from '../routes/routes.config.ts';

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
export function resolvePostAuthDestination(
  locationState: unknown,
  spaces: UserSpacesSummary
): string {
  if (!hasAnySpace(spaces)) {
    return ROUTES.SETUP_SPACE;
  }
  const from = (locationState as { from?: unknown } | null)?.from;
  if (isSafeAppRedirectPath(from)) {
    return from;
  }
  return resolveAuthenticatedHomePath(spaces);
}

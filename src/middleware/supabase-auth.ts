import type { NextFunction, Response } from 'express';
import type { AuthRequest } from './auth.ts';

export interface SupabaseAuthUser {
  /** Canonical Supabase Auth UUID returned by the Auth service. */
  id: string;
  /** Compatibility subject for legacy code; always identical to id. */
  uid: string;
  email: string | null;
  name?: string;
}

interface SupabaseAuthConfig {
  url: string;
  publicKey: string;
}

interface SupabaseAuthMiddlewareOptions {
  getConfig?: () => SupabaseAuthConfig | null;
  fetchImpl?: typeof fetch;
}

function readSupabaseAuthConfig(): SupabaseAuthConfig | null {
  const url = process.env.SUPABASE_URL?.trim();
  const publicKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();

  if (!url || !publicKey) return null;

  try {
    const parsed = new URL(url);
    if (
      !['https:', 'http:'].includes(parsed.protocol) ||
      (parsed.protocol === 'http:' &&
        parsed.hostname !== 'localhost' &&
        parsed.hostname !== '127.0.0.1')
    ) {
      return null;
    }
    return { url: parsed.toString().replace(/\/$/, ''), publicKey };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapVerifiedUser(payload: unknown): SupabaseAuthUser | null {
  if (!isRecord(payload) || typeof payload.id !== 'string') return null;

  const id = payload.id.trim();
  // Supabase Auth subjects are UUIDs. Reject malformed upstream identities.
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
  ) {
    return null;
  }

  // Metadata is display-only. It must never be used for authorization.
  const metadata = isRecord(payload.user_metadata) ? payload.user_metadata : {};
  const nameCandidate =
    typeof metadata.full_name === 'string'
      ? metadata.full_name
      : typeof metadata.name === 'string'
        ? metadata.name
        : undefined;
  const name = nameCandidate?.trim().slice(0, 120) || undefined;
  const email =
    typeof payload.email === 'string' && payload.email.trim()
      ? payload.email.trim()
      : null;

  return { id, uid: id, email, ...(name ? { name } : {}) };
}

/**
 * Verifies a Supabase access token by calling the trusted Auth get-user
 * endpoint. It does not decode JWTs locally or trust caller-provided identity,
 * workspace IDs, roles, or user metadata.
 *
 * This middleware is deliberately opt-in. Existing routes continue using
 * Firebase requireAuth until the backend data layer is migrated to the live
 * Supabase schema and the frontend cutover is tested end-to-end.
 */
export function createRequireSupabaseAuth(
  options: SupabaseAuthMiddlewareOptions = {}
) {
  const getConfig = options.getConfig ?? readSupabaseAuthConfig;
  const fetchImpl = options.fetchImpl ?? fetch;

  return async (
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ): Promise<unknown> => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !/^Bearer\s+\S+$/i.test(authHeader)) {
      return res.status(401).json({
        error: 'Authentification requise : jeton Supabase manquant.',
      });
    }

    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (token.length > 16_384) {
      return res.status(401).json({
        error: 'Jeton d’authentification invalide.',
      });
    }

    const config = getConfig();
    if (!config) {
      return res.status(503).json({
        error: 'Service Supabase Auth non configuré côté serveur.',
      });
    }

    let verifiedUser: SupabaseAuthUser | null;
    try {
      const supabaseUrl = config.url.replace(/\/+$/, '');
      const response = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
        headers: {
          apikey: config.publicKey,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

      if (response.status === 401 || response.status === 403) {
        return res.status(401).json({
          error: 'Authentification invalide ou expirée.',
        });
      }

      if (!response.ok) {
        return res.status(503).json({
          error: 'Service de vérification Supabase temporairement indisponible.',
        });
      }

      verifiedUser = mapVerifiedUser(await response.json());
      if (!verifiedUser) {
        return res.status(401).json({
          error: 'Identité Supabase invalide ou incomplète.',
        });
      }
    } catch {
      return res.status(503).json({
        error: 'Impossible de joindre le service de vérification Supabase.',
      });
    }

    req.user = verifiedUser;
    // Preserve the verified end-user JWT only for this request so downstream
    // Supabase Data API calls can execute under the caller's RLS identity.
    // Never log, persist, or return this token to the client.
    req.supabaseAccessToken = token;
    // Keep next() outside the fetch try/catch so downstream errors are not
    // misreported as an upstream Supabase outage.
    return next();
  };
}

export const requireSupabaseAuth = createRequireSupabaseAuth();

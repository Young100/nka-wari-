import type { AuthRequest } from '../middleware/auth.ts';

export interface SupabaseRestConfig {
  url: string;
  publicKey: string;
}

export interface SupabaseRestClientOptions {
  getConfig?: () => SupabaseRestConfig | null;
  fetchImpl?: typeof fetch;
}

export interface SupabaseRestRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  headers?: HeadersInit;
  prefer?: string;
}

export class SupabaseRestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null = null) {
    super(`Supabase Data API request failed (HTTP ${status}).`);
    this.name = 'SupabaseRestError';
    this.status = status;
    this.code = code;
  }
}

export class SupabaseRestConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseRestConfigurationError';
  }
}

function readConfig(): SupabaseRestConfig | null {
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
    return {
      url: parsed.toString().replace(/\/$/, ''),
      publicKey,
    };
  } catch {
    return null;
  }
}

function isSafeResource(resource: string): boolean {
  return /^(?:[a-z][a-z0-9_]*|rpc\/[a-z][a-z0-9_]*)$/i.test(resource);
}

function extractPostgrestCode(body: string): string | null {
  if (!body) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'code' in parsed &&
      typeof (parsed as { code?: unknown }).code === 'string'
    ) {
      return (parsed as { code: string }).code.slice(0, 32);
    }
  } catch {
    // Do not expose or retain arbitrary upstream response bodies.
  }
  return null;
}

/**
 * Creates a request-scoped Supabase Data API client bound to an access token
 * that must already have been verified by createRequireSupabaseAuth.
 *
 * Uses only a publishable/anon key plus the end-user JWT. It deliberately
 * does not accept service_role keys, database credentials, arbitrary URLs,
 * schema names, or raw resource paths.
 */
export function createSupabaseRestClient(
  accessToken: string,
  options: SupabaseRestClientOptions = {}
) {
  if (
    typeof accessToken !== 'string' ||
    accessToken.trim().length === 0 ||
    accessToken.length > 16_384
  ) {
    throw new SupabaseRestConfigurationError(
      'Un jeton Supabase utilisateur vérifié est requis.'
    );
  }

  const config = (options.getConfig ?? readConfig)();
  if (!config) {
    throw new SupabaseRestConfigurationError(
      'Configuration publique Supabase manquante ou invalide.'
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = config.url.replace(/\/+$/, '');

  return {
    async request<T>(
      resource: string,
      request: SupabaseRestRequestOptions = {}
    ): Promise<T> {
      if (!isSafeResource(resource)) {
        throw new SupabaseRestConfigurationError(
          'Ressource Supabase invalide.'
        );
      }

      const url = new URL(`/rest/v1/${resource}`, baseUrl);
      for (const [key, value] of Object.entries(request.query ?? {})) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }

      const headers = new Headers(request.headers);
      // These identity headers are authoritative and cannot be overridden by
      // a caller-supplied headers object.
      headers.set('apikey', config.publicKey);
      headers.set('Authorization', `Bearer ${accessToken}`);
      headers.set('Accept', 'application/json');
      headers.set('Accept-Profile', 'public');
      headers.set('Content-Profile', 'public');
      headers.set('Cache-Control', 'no-store');

      if (request.prefer) {
        headers.set('Prefer', request.prefer);
      }

      const init: RequestInit = {
        method: request.method ?? 'GET',
        headers,
        cache: 'no-store',
        redirect: 'error',
      };

      if (request.body !== undefined) {
        const serializedBody = JSON.stringify(request.body);
        if (serializedBody === undefined) {
          throw new SupabaseRestConfigurationError(
            'Le corps de la requête Supabase doit être sérialisable en JSON.'
          );
        }
        headers.set('Content-Type', 'application/json');
        init.body = serializedBody;
      }

      const response = await fetchImpl(url, init);
      if (!response.ok) {
        const responseBody = await response.text();
        throw new SupabaseRestError(
          response.status,
          extractPostgrestCode(responseBody)
        );
      }

      if (response.status === 204) {
        return undefined as T;
      }

      const responseBody = await response.text();
      if (!responseBody) {
        return undefined as T;
      }

      try {
        return JSON.parse(responseBody) as T;
      } catch {
        throw new SupabaseRestError(response.status);
      }
    },
  };
}

/** Build a client only from the token attached by verified Supabase middleware. */
export function createSupabaseRestClientForRequest(
  req: Pick<AuthRequest, 'supabaseAccessToken'>,
  options: SupabaseRestClientOptions = {}
) {
  if (!req.supabaseAccessToken) {
    throw new SupabaseRestConfigurationError(
      'Cette requête ne possède pas de session Supabase vérifiée.'
    );
  }
  return createSupabaseRestClient(req.supabaseAccessToken, options);
}

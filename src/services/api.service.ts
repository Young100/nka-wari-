import { AppError, fetchJsonApi } from '../utils/errors.ts';

export type AuthTokenProvider = () => Promise<string | null>;

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  fallbackErrorMessage?: string;
  requireAuth?: boolean;
  headers?: Record<string, string>;
}

/**
 * Service HTTP centralisé pour les appels authentifiés vers le backend Express.
 * Réutilise la gestion des jetons Firebase et la normalisation d'erreurs `fetchJsonApi`.
 */
export class ApiService {
  private readonly getAuthToken: AuthTokenProvider;

  constructor(getAuthToken: AuthTokenProvider) {
    this.getAuthToken = getAuthToken;
  }

  async requireToken(): Promise<string> {
    const token = await this.getAuthToken();
    if (!token) {
      throw new AppError(
        'Session utilisateur introuvable ou expirée. Veuillez vous reconnecter.',
        {
          code: 'UNAUTHORIZED',
          retryable: false,
        }
      );
    }
    return token;
  }

  async request<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
    const {
      method = 'GET',
      body,
      fallbackErrorMessage,
      requireAuth = true,
      headers: extraHeaders,
    } = options;

    const headers: Record<string, string> = {
      ...(extraHeaders ?? {}),
    };

    if (requireAuth) {
      const token = await this.requireToken();
      headers.Authorization = `Bearer ${token}`;
    }

    const init: RequestInit = {
      method,
      headers,
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return fetchJsonApi<T>(path, init, fallbackErrorMessage);
  }

  get<T>(path: string, fallbackErrorMessage?: string): Promise<T> {
    return this.request<T>(path, { method: 'GET', fallbackErrorMessage });
  }

  post<T>(path: string, body: unknown, fallbackErrorMessage?: string): Promise<T> {
    return this.request<T>(path, { method: 'POST', body, fallbackErrorMessage });
  }
}

export function createApiService(getAuthToken: AuthTokenProvider): ApiService {
  return new ApiService(getAuthToken);
}

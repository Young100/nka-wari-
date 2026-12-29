export type AppErrorCode =
  | 'OFFLINE'
  | 'NETWORK'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION'
  | 'SERVER'
  | 'AUTH'
  | 'UNKNOWN';

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options?: {
      code?: AppErrorCode;
      status?: number;
      retryable?: boolean;
    }
  ) {
    super(message);
    this.name = 'AppError';
    this.code = options?.code ?? 'UNKNOWN';
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
  }
}

const FIREBASE_AUTH_MESSAGES: Array<[string, string]> = [
  [
    'auth/popup-closed-by-user',
    'La fenêtre de connexion Google a été fermée avant la validation.',
  ],
  [
    'auth/cancelled-popup-request',
    'Une demande de connexion est déjà en cours. Veuillez patienter.',
  ],
  [
    'auth/popup-blocked',
    'Votre navigateur a bloqué la fenêtre de connexion Google. Autorisez les fenêtres contextuelles puis réessayez.',
  ],
  [
    'auth/network-request-failed',
    'Impossible de contacter le service d’authentification. Vérifiez votre connexion internet.',
  ],
  [
    'auth/too-many-requests',
    'Trop de tentatives récentes. Veuillez patienter quelques instants avant de réessayer.',
  ],
  [
    'auth/user-disabled',
    'Ce compte utilisateur a été désactivé.',
  ],
  [
    'auth/invalid-credential',
    'Les identifiants de session ne sont plus valides. Reconnectez-vous.',
  ],
];

export function mapHttpStatusToError(
  status: number,
  serverMessage?: string
): AppError {
  const cleanMsg = serverMessage?.trim();

  if (status === 401) {
    return new AppError(
      cleanMsg || 'Votre session a expiré. Veuillez vous reconnecter.',
      { code: 'UNAUTHORIZED', status, retryable: false }
    );
  }
  if (status === 403) {
    return new AppError(
      cleanMsg || 'Vous n’avez pas l’autorisation d’effectuer cette action.',
      { code: 'FORBIDDEN', status, retryable: false }
    );
  }
  if (status === 404) {
    return new AppError(
      cleanMsg || 'La ressource demandée est introuvable.',
      { code: 'NOT_FOUND', status, retryable: false }
    );
  }
  if (status === 409) {
    return new AppError(
      cleanMsg || 'Un conflit empêche l’enregistrement de cette opération.',
      { code: 'CONFLICT', status, retryable: false }
    );
  }
  if (status === 400 || status === 422) {
    return new AppError(
      cleanMsg || 'Les informations saisies sont invalides ou incomplètes.',
      { code: 'VALIDATION', status, retryable: false }
    );
  }
  if (status >= 500) {
    return new AppError(
      cleanMsg ||
        'Le serveur rencontre une erreur temporaire. Veuillez réessayer dans un instant.',
      { code: 'SERVER', status, retryable: true }
    );
  }

  return new AppError(
    cleanMsg || `Erreur réseau inattendue (code ${status}).`,
    { code: 'UNKNOWN', status, retryable: true }
  );
}

export async function readErrorFromResponse(
  response: Response,
  fallbackMessage?: string
): Promise<AppError> {
  let serverMessage: string | undefined;
  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as {
        error?: unknown;
        message?: unknown;
        resource?: unknown;
        upstreamStatus?: unknown;
        upstreamCode?: unknown;
        diagnostic?: unknown;
        diagnosticMessage?: unknown;
        stage?: unknown;
        method?: unknown;
        path?: unknown;
      };
      if (payload?.error === 'WORKSPACE_OVERVIEW_QUERY_FAILED') {
        const resource =
          typeof payload.resource === 'string' ? payload.resource : 'inconnue';
        const upstreamStatus =
          typeof payload.upstreamStatus === 'number' ? payload.upstreamStatus : null;
        const upstreamCode =
          typeof payload.upstreamCode === 'string' ? payload.upstreamCode : null;
        serverMessage = [
          'Échec de lecture des espaces dans Supabase.',
          `Ressource : ${resource}.`,
          upstreamStatus !== null ? `HTTP Supabase : ${upstreamStatus}.` : null,
          upstreamCode ? `Code Supabase : ${upstreamCode}.` : null,
        ].filter(Boolean).join(' ');
      } else if (payload?.error === 'WORKSPACE_OVERVIEW_UNAVAILABLE') {
        const diagnostic =
          typeof payload.diagnostic === 'string' ? payload.diagnostic : 'UNKNOWN_ERROR';
        const stage =
          typeof payload.stage === 'string' ? payload.stage : null;
        const diagnosticMessage =
          typeof payload.diagnosticMessage === 'string' ? payload.diagnosticMessage : null;
        serverMessage = [
          `Le Worker n’a pas pu traiter la requête des espaces. Diagnostic : ${diagnostic}.`,
          stage ? `Étape : ${stage}.` : null,
          diagnosticMessage ? `Détail : ${diagnosticMessage}.` : null,
        ].filter(Boolean).join(' ');
      } else if (typeof payload?.error === 'string' && payload.error.trim()) {
        const endpoint =
          typeof payload.method === 'string' && typeof payload.path === 'string'
            ? `${payload.method} ${payload.path}`
            : null;
        serverMessage = endpoint
          ? `${payload.error.trim()} — ${endpoint}`
          : payload.error.trim();
      } else if (typeof payload?.message === 'string' && payload.message.trim()) {
        serverMessage = payload.message.trim();
      }
    } else {
      const text = await response.text();
      if (text && text.trim().length > 0 && text.trim().length < 220 && !text.trim().startsWith('<')) {
        serverMessage = text.trim();
      }
    }
  } catch {
    // Ignore parse failure, status mapping provides clear French message
  }

  return mapHttpStatusToError(response.status, serverMessage || fallbackMessage);
}

export function normalizeAppError(
  error: unknown,
  fallbackMessage = 'Une erreur inattendue est survenue. Veuillez réessayer.'
): AppError {
  if (error instanceof AppError) {
    return error;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return new AppError(
      'Aucune connexion internet détectée. Vérifiez votre réseau et réessayez.',
      { code: 'OFFLINE', retryable: true }
    );
  }

  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : '';

  const rawCode =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';

  const combinedAuthCheck = `${rawCode} ${rawMessage}`.trim();
  if (combinedAuthCheck) {
    for (const [code, friendly] of FIREBASE_AUTH_MESSAGES) {
      if (combinedAuthCheck.includes(code)) {
        return new AppError(friendly, {
          code: 'AUTH',
          retryable: code === 'auth/network-request-failed',
        });
      }
    }
  }

  if (rawMessage) {

    const lower = rawMessage.toLowerCase();
    if (
      lower.includes('failed to fetch') ||
      lower.includes('networkerror') ||
      lower.includes('network request failed') ||
      lower.includes('load failed') ||
      lower.includes('err_internet_disconnected')
    ) {
      return new AppError(
        'Impossible de joindre le serveur. Vérifiez votre connexion internet et réessayez.',
        { code: 'NETWORK', retryable: true }
      );
    }

    if (error instanceof SyntaxError) {
      return new AppError(
        'La réponse du serveur est illisible. Veuillez réessayer.',
        { code: 'SERVER', retryable: true }
      );
    }

    return new AppError(rawMessage, { code: 'UNKNOWN', retryable: true });
  }

  return new AppError(fallbackMessage, { code: 'UNKNOWN', retryable: true });
}

export async function fetchJsonApi<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
  fallbackErrorMessage?: string
): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new AppError(
      'Connexion internet interrompue. Vérifiez votre réseau et réessayez.',
      { code: 'OFFLINE', retryable: true }
    );
  }

  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (err) {
    throw normalizeAppError(err, fallbackErrorMessage);
  }

  if (!response.ok) {
    throw await readErrorFromResponse(response, fallbackErrorMessage);
  }

  try {
    return (await response.json()) as T;
  } catch (err) {
    throw normalizeAppError(
      err,
      fallbackErrorMessage || 'Réponse serveur invalide.'
    );
  }
}

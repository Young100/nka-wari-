import type {
  AuthActionResult,
  AuthFlowCapabilities,
  ExternalAuthFlowMethods,
  PasswordCriterion,
  PasswordResetRequestInput,
  PasswordStrengthResult,
  ResetPasswordInput,
  SignInEmailInput,
  SignUpEmailInput,
} from '../types/auth-flow.ts';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const RESEND_COOLDOWN_SECONDS = 60;
export const INTRO_STORAGE_KEY = 'nkawari:intro_completed:v1';

export function hasCompletedIntro(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(INTRO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markIntroCompleted(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(INTRO_STORAGE_KEY, '1');
  } catch {
    // Stockage local indisponible : on ignore proprement
  }
}

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const criteria: PasswordCriterion[] = [
    { id: 'length', label: 'Au moins 8 caractères', met: password.length >= 8 },
    { id: 'upper', label: 'Une lettre majuscule', met: /[A-Z]/.test(password) },
    { id: 'lower', label: 'Une lettre minuscule', met: /[a-z]/.test(password) },
    { id: 'number', label: 'Un chiffre', met: /[0-9]/.test(password) },
    {
      id: 'symbol',
      label: 'Un caractère spécial (!@#$…)',
      met: /[^A-Za-z0-9]/.test(password),
    },
  ];

  if (!password) {
    return {
      score: 0,
      label: 'Saisissez un mot de passe',
      tone: 'empty',
      criteria,
      isAcceptable: false,
    };
  }

  const metCount = criteria.filter((c) => c.met).length;
  const hasLength = criteria[0].met;
  const classCount = criteria.slice(1).filter((c) => c.met).length;

  if (password.length < 6 || metCount <= 1) {
    return {
      score: 1,
      label: 'Faible',
      tone: 'weak',
      criteria,
      isAcceptable: false,
    };
  }
  if (!hasLength || classCount < 3) {
    return {
      score: 2,
      label: 'Moyen',
      tone: 'fair',
      criteria,
      isAcceptable: false,
    };
  }
  if (classCount === 3) {
    return {
      score: 3,
      label: 'Bon',
      tone: 'good',
      criteria,
      isAcceptable: true,
    };
  }
  return {
    score: 4,
    label: 'Robuste',
    tone: 'strong',
    criteria,
    isAcceptable: true,
  };
}

/**
 * Inspecte les capacités réellement raccordées sur le AuthContext courant.
 * Aucun faux succès n'est simulé lorsqu'une méthode n'est pas encore connectée.
 */
export function resolveAuthFlowCapabilities(
  authMethods: ExternalAuthFlowMethods,
  hasGoogleOAuth: boolean
): AuthFlowCapabilities {
  return {
    emailPasswordSignIn: typeof authMethods.signInWithEmail === 'function',
    emailPasswordSignUp: typeof authMethods.signUpWithEmail === 'function',
    passwordResetRequest: typeof authMethods.requestPasswordReset === 'function',
    passwordUpdate: typeof authMethods.updatePassword === 'function',
    emailVerificationResend: typeof authMethods.resendVerificationEmail === 'function',
    googleOAuth: hasGoogleOAuth,
    rememberMeSession: Boolean(authMethods.supportsRememberMe),
  };
}

const NOT_CONFIGURED_MESSAGE =
  'Ce service d’authentification par e-mail n’est pas encore raccordé à Supabase Auth sur cet environnement. Aucune donnée n’a été envoyée ni aucun compte créé.';

function normalizeAdapterError(error: unknown, fallback: string): AuthActionResult {
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : fallback;
  return { status: 'error', message };
}

/**
 * Crée un adaptateur typé prêt à accueillir les méthodes Supabase Auth du AuthContext
 * sans jamais simuler de connexion, d'inscription ou d'envoi d'e-mail.
 */
export function createAuthFlowAdapter(methods: ExternalAuthFlowMethods) {
  return {
    async signInWithEmail(input: SignInEmailInput): Promise<AuthActionResult> {
      if (!methods.signInWithEmail) {
        return { status: 'not_configured', message: NOT_CONFIGURED_MESSAGE };
      }
      try {
        return await methods.signInWithEmail(input);
      } catch (error) {
        return normalizeAdapterError(
          error,
          'Impossible de vous connecter. Vérifiez vos identifiants et réessayez.'
        );
      }
    },

    async signUpWithEmail(input: SignUpEmailInput): Promise<AuthActionResult> {
      if (!methods.signUpWithEmail) {
        return { status: 'not_configured', message: NOT_CONFIGURED_MESSAGE };
      }
      try {
        return await methods.signUpWithEmail(input);
      } catch (error) {
        return normalizeAdapterError(
          error,
          'Impossible de créer votre compte pour le moment. Veuillez réessayer.'
        );
      }
    },

    async requestPasswordReset(
      input: PasswordResetRequestInput
    ): Promise<AuthActionResult> {
      if (!methods.requestPasswordReset) {
        return { status: 'not_configured', message: NOT_CONFIGURED_MESSAGE };
      }
      try {
        return await methods.requestPasswordReset(input);
      } catch (error) {
        return normalizeAdapterError(
          error,
          'Impossible d’envoyer le lien de récupération. Veuillez réessayer.'
        );
      }
    },

    async resendVerificationEmail(email: string): Promise<AuthActionResult> {
      if (!methods.resendVerificationEmail) {
        return { status: 'not_configured', message: NOT_CONFIGURED_MESSAGE };
      }
      try {
        return await methods.resendVerificationEmail(email);
      } catch (error) {
        return normalizeAdapterError(
          error,
          'Impossible de renvoyer l’e-mail de vérification. Veuillez réessayer.'
        );
      }
    },

    async updatePassword(input: ResetPasswordInput): Promise<AuthActionResult> {
      if (!methods.updatePassword) {
        return { status: 'not_configured', message: NOT_CONFIGURED_MESSAGE };
      }
      try {
        return await methods.updatePassword(input);
      } catch (error) {
        return normalizeAdapterError(
          error,
          'Impossible de mettre à jour votre mot de passe. Veuillez réessayer.'
        );
      }
    },
  };
}

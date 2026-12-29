export type AuthActionStatus = 'success' | 'error' | 'not_configured';

export interface AuthActionResult {
  status: AuthActionStatus;
  message: string;
  requiresEmailVerification?: boolean;
  email?: string;
  retryAfterSeconds?: number;
}

export interface SignInEmailInput {
  email: string;
  password: string;
  rememberMe?: boolean;
}

export interface SignUpEmailInput {
  fullName: string;
  email: string;
  password: string;
  acceptTerms: boolean;
}

export interface PasswordResetRequestInput {
  email: string;
}

export interface ResetPasswordInput {
  newPassword: string;
  token?: string | null;
}

export interface AuthFlowCapabilities {
  emailPasswordSignIn: boolean;
  emailPasswordSignUp: boolean;
  passwordResetRequest: boolean;
  passwordUpdate: boolean;
  emailVerificationResend: boolean;
  googleOAuth: boolean;
  rememberMeSession: boolean;
}

export interface PasswordCriterion {
  id: 'length' | 'upper' | 'lower' | 'number' | 'symbol';
  label: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  tone: 'empty' | 'weak' | 'fair' | 'good' | 'strong';
  criteria: PasswordCriterion[];
  isAcceptable: boolean;
}

export interface ExternalAuthFlowMethods {
  signInWithEmail?: (input: SignInEmailInput) => Promise<AuthActionResult>;
  signUpWithEmail?: (input: SignUpEmailInput) => Promise<AuthActionResult>;
  requestPasswordReset?: (
    input: PasswordResetRequestInput
  ) => Promise<AuthActionResult>;
  resendVerificationEmail?: (email: string) => Promise<AuthActionResult>;
  updatePassword?: (input: ResetPasswordInput) => Promise<AuthActionResult>;
  supportsRememberMe?: boolean;
}

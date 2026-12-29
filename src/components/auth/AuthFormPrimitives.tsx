import React, { useId, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
  X,
} from 'lucide-react';
import type { PasswordStrengthResult } from '../../types/auth-flow.ts';

interface AuthFieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string | null;
  hint?: string;
  rightSlot?: React.ReactNode;
}

export const AuthField: React.FC<AuthFieldProps> = ({
  label,
  error,
  hint,
  id,
  rightSlot,
  className = '',
  ...inputProps
}) => {
  const autoId = useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]"
        >
          {label}
        </label>
        {rightSlot}
      </div>
      <input
        id={inputId}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : hint ? hintId : undefined}
        className={`w-full min-h-[46px] rounded-xl border bg-white dark:bg-[#101C2B] px-3.5 text-sm text-[#172A3A] dark:text-[#F8FAFC] placeholder:text-[#667085]/70 dark:placeholder:text-[#AAB6C5]/60 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40 ${
          error
            ? 'border-[#B9314F] dark:border-[#F07891] focus-visible:border-[#B9314F] focus-visible:ring-[#B9314F]/25'
            : 'border-[#172A3A]/15 dark:border-[#29384A] hover:border-[#176C89]/50 focus-visible:border-[#208AAE]'
        } disabled:opacity-60 disabled:cursor-not-allowed ${className}`}
        {...inputProps}
      />
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-xs font-medium text-[#B9314F] dark:text-[#F07891]"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[11px] text-[#52606D] dark:text-[#AAB6C5]">
          {hint}
        </p>
      ) : null}
    </div>
  );
};

interface PasswordFieldProps extends Omit<AuthFieldProps, 'type'> {
  showToggleLabel?: { show: string; hide: string };
}

export const PasswordField: React.FC<PasswordFieldProps> = ({
  label,
  error,
  hint,
  id,
  rightSlot,
  className = '',
  showToggleLabel = {
    show: 'Afficher le mot de passe',
    hide: 'Masquer le mot de passe',
  },
  ...inputProps
}) => {
  const [visible, setVisible] = useState(false);
  const autoId = useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]"
        >
          {label}
        </label>
        {rightSlot}
      </div>
      <div className="relative">
        <input
          id={inputId}
          type={visible ? 'text' : 'password'}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : hint ? hintId : undefined}
          className={`w-full min-h-[46px] rounded-xl border bg-white dark:bg-[#101C2B] pl-3.5 pr-12 text-sm text-[#172A3A] dark:text-[#F8FAFC] placeholder:text-[#667085]/70 dark:placeholder:text-[#AAB6C5]/60 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40 ${
            error
              ? 'border-[#B9314F] dark:border-[#F07891] focus-visible:border-[#B9314F] focus-visible:ring-[#B9314F]/25'
              : 'border-[#172A3A]/15 dark:border-[#29384A] hover:border-[#176C89]/50 focus-visible:border-[#208AAE]'
          } disabled:opacity-60 disabled:cursor-not-allowed ${className}`}
          {...inputProps}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? showToggleLabel.hide : showToggleLabel.show}
          aria-pressed={visible}
          className="absolute right-0.5 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[#52606D] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/50 transition-colors"
        >
          {visible ? (
            <EyeOff className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Eye className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-xs font-medium text-[#B9314F] dark:text-[#F07891]"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[11px] text-[#52606D] dark:text-[#AAB6C5]">
          {hint}
        </p>
      ) : null}
    </div>
  );
};

interface PasswordStrengthMeterProps {
  strength: PasswordStrengthResult;
  showChecklist?: boolean;
}

const STRENGTH_BAR_CLASSES: Record<PasswordStrengthResult['tone'], string> = {
  empty: 'bg-[#E4E7EC] dark:bg-[#29384A]',
  weak: 'bg-[#B9314F]',
  fair: 'bg-[#B7791F]',
  good: 'bg-[#208AAE]',
  strong: 'bg-[#21845B] dark:bg-[#55C99A]',
};

const STRENGTH_TEXT_CLASSES: Record<PasswordStrengthResult['tone'], string> = {
  empty: 'text-[#52606D] dark:text-[#AAB6C5]',
  weak: 'text-[#B9314F] dark:text-[#F07891]',
  fair: 'text-[#975A16] dark:text-[#E8B75D]',
  good: 'text-[#176C89] dark:text-[#48A9C9]',
  strong: 'text-[#21845B] dark:text-[#55C99A]',
};

export const PasswordStrengthMeter: React.FC<PasswordStrengthMeterProps> = ({
  strength,
  showChecklist = true,
}) => {
  return (
    <div className="space-y-2 pt-0.5" aria-live="polite">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-[#52606D] dark:text-[#AAB6C5]">Robustesse</span>
        <span className={`font-semibold ${STRENGTH_TEXT_CLASSES[strength.tone]}`}>
          {strength.label}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1.5" aria-hidden="true">
        {[1, 2, 3, 4].map((segment) => (
          <span
            key={segment}
            className={`h-1.5 rounded-full transition-colors duration-200 ${
              segment <= strength.score
                ? STRENGTH_BAR_CLASSES[strength.tone]
                : 'bg-[#E4E7EC] dark:bg-[#29384A]'
            }`}
          />
        ))}
      </div>
      {showChecklist && (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 pt-0.5">
          {strength.criteria.map((criterion) => (
            <li
              key={criterion.id}
              className={`flex items-center gap-1.5 text-[11px] transition-colors ${
                criterion.met
                  ? 'text-[#21845B] dark:text-[#55C99A] font-medium'
                  : 'text-[#52606D] dark:text-[#AAB6C5]'
              }`}
            >
              <Check
                className={`w-3 h-3 shrink-0 ${criterion.met ? 'opacity-100' : 'opacity-30'}`}
                aria-hidden="true"
              />
              <span>{criterion.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export type AuthAlertTone = 'error' | 'success' | 'info' | 'warning';

interface AuthAlertProps {
  tone: AuthAlertTone;
  title?: string;
  message: string;
}

const ALERT_STYLES: Record<AuthAlertTone, string> = {
  error:
    'border-[#B9314F]/30 bg-[#B9314F]/8 text-[#91203B] dark:border-[#F07891]/35 dark:bg-[#B9314F]/15 dark:text-[#F8B4C2]',
  success:
    'border-[#21845B]/30 bg-[#21845B]/8 text-[#186445] dark:border-[#55C99A]/35 dark:bg-[#21845B]/15 dark:text-[#8BE0BD]',
  info:
    'border-[#208AAE]/30 bg-[#208AAE]/8 text-[#13536B] dark:border-[#48A9C9]/35 dark:bg-[#208AAE]/15 dark:text-[#9FD6E8]',
  warning:
    'border-[#B7791F]/35 bg-[#F9EBE0] text-[#7D4F12] dark:border-[#E8B75D]/35 dark:bg-[#B7791F]/15 dark:text-[#F0CB85]',
};

export const AuthAlert: React.FC<AuthAlertProps> = ({ tone, title, message }) => {
  const Icon =
    tone === 'error'
      ? AlertCircle
      : tone === 'success'
        ? CheckCircle2
        : Info;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-xl border px-3.5 py-3 flex items-start gap-2.5 text-xs leading-relaxed ${ALERT_STYLES[tone]}`}
    >
      <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-0.5">
        {title && <p className="font-semibold">{title}</p>}
        <p>{message}</p>
      </div>
    </div>
  );
};

interface AuthPrimaryButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  loading?: boolean;
  loadingLabel?: string;
}

export const AuthPrimaryButton: React.FC<AuthPrimaryButtonProps> = ({
  children,
  loading = false,
  loadingLabel,
  disabled,
  className = '',
  ...props
}) => (
  <button
    disabled={disabled || loading}
    className={`w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#176C89] dark:bg-[#208AAE] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#145B74] dark:hover:bg-[#1B7C9D] active:scale-[0.99] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#172A3A] disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap ${className}`}
    {...props}
  >
    {loading && <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />}
    <span className="inline-flex items-center justify-center gap-1.5">
      {loading ? (loadingLabel ?? children) : children}
    </span>
  </button>
);

export const AuthSecondaryButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement>
> = ({ children, className = '', ...props }) => (
  <button
    className={`w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#172A3A]/15 dark:border-[#29384A] bg-white dark:bg-[#101C2B]/60 px-5 py-2.5 text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-[#F9EBE0]/60 dark:hover:bg-[#1C2B3D] active:scale-[0.99] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40 disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap ${className}`}
    {...props}
  >
    {children}
  </button>
);

interface GoogleAuthButtonProps {
  label: string;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export const GoogleAuthButton: React.FC<GoogleAuthButtonProps> = ({
  label,
  loading = false,
  disabled = false,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled || loading}
    className="w-full min-h-[48px] inline-flex items-center justify-center gap-2.5 rounded-xl border border-[#172A3A]/15 dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-5 py-2.5 text-sm font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-[#F8FAFC] dark:hover:bg-[#1C2B3D] active:scale-[0.99] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#208AAE]/40 disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
  >
    {loading ? (
      <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
    ) : (
      <svg
        className="w-4 h-4 shrink-0"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          fill="#4285F4"
          d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
        />
        <path
          fill="#34A853"
          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
        />
        <path
          fill="#FBBC05"
          d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
        />
        <path
          fill="#EA4335"
          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
        />
      </svg>
    )}
    <span>{loading ? 'Connexion en cours...' : label}</span>
  </button>
);

export const AuthDivider: React.FC<{ label?: string }> = ({ label = 'ou' }) => (
  <div className="flex items-center gap-3 text-[11px] font-medium text-[#52606D] dark:text-[#AAB6C5]">
    <span className="flex-1 h-px bg-[#172A3A]/10 dark:bg-[#29384A]" />
    <span>{label}</span>
    <span className="flex-1 h-px bg-[#172A3A]/10 dark:bg-[#29384A]" />
  </div>
);

interface LegalModalProps {
  topic: 'terms' | 'privacy' | null;
  onClose: () => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({ topic, onClose }) => {
  if (!topic) return null;
  const isTerms = topic === 'terms';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="nw-legal-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172A3A]/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#172A3A]/10 dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-4 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <h2
            id="nw-legal-modal-title"
            className="font-display text-lg font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            {isTerms
              ? 'Conditions d’utilisation'
              : 'Politique de confidentialité'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-w-[40px] min-h-[40px] -mt-2 -mr-2 flex items-center justify-center rounded-lg text-[#52606D] dark:text-[#AAB6C5] hover:bg-[#F9EBE0]/60 dark:hover:bg-[#1C2B3D] transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="space-y-3 text-sm text-[#3F4E5C] dark:text-[#C4CED9] leading-relaxed">
          {isTerms ? (
            <>
              <p>
                Nka Wari est un outil de suivi et d’organisation financière
                personnelle et professionnelle destiné aux opérations en XOF
                (FCFA).
              </p>
              <p>
                Les écritures saisies manuellement (banques, espèces et Mobile
                Money) restent sous la responsabilité de l’utilisateur. Nka Wari
                ne déclenche pas de mouvement bancaire externe automatique.
              </p>
              <p>
                L’accès à un compte personnel ou professionnel implique de
                préserver la confidentialité de vos identifiants de connexion.
              </p>
            </>
          ) : (
            <>
              <p>
                Vos informations d’identification (nom et adresse e-mail) servent
                exclusivement à sécuriser votre accès et à séparer vos espaces
                personnel et professionnel.
              </p>
              <p>
                Aucune donnée financière n’est revendue à des tiers. Les accès
                aux écritures sont strictement cloisonnés par utilisateur et par
                espace.
              </p>
              <p>
                Le mode démonstration local reste isolé de tout compte réel et
                ne transmet aucune écriture vers un compte authentifié.
              </p>
            </>
          )}
        </div>
        <div className="pt-2 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-5 rounded-xl bg-[#176C89] dark:bg-[#208AAE] text-sm font-semibold text-white hover:bg-[#145B74] dark:hover:bg-[#1B7C9D] transition-colors"
          >
            Compris
          </button>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import type { PeriodFilter } from '../../shared/types.ts';
import { useModalDialogBehavior } from '../../hooks/useModalDialogBehavior.ts';
import { normalizeAppError } from '../../utils/errors.ts';

interface MetricCardProps {
  label: string;
  value: string;
  hint?: string;
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'info' | 'linen';
}

export const MetricCard: React.FC<MetricCardProps> = ({
  label,
  value,
  hint,
  tone = 'default',
}) => {
  const containerClass =
    tone === 'linen'
      ? 'bg-[#F9EBE0] dark:bg-[#1C2B3D] border-[#E4E7EC] dark:border-[#29384A]'
      : 'bg-white dark:bg-[#172A3A] border-[#E4E7EC] dark:border-[#29384A]';

  const valueColorClass =
    tone === 'success'
      ? 'text-[#21845B] dark:text-[#55C99A]'
      : tone === 'warning'
      ? 'text-[#B7791F] dark:text-[#E8B75D]'
      : tone === 'danger'
      ? 'text-[#B9314F] dark:text-[#F07891]'
      : tone === 'info'
      ? 'text-[#176C89] dark:text-[#48A9C9]'
      : 'text-[#172A3A] dark:text-[#F8FAFC]';

  return (
    <div className={`rounded-2xl border p-5 transition-colors ${containerClass}`}>
      <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5]">{label}</p>
      <p
        className={`font-display text-2xl font-bold tracking-tight tabular-nums mt-2 ${valueColorClass}`}
      >
        {value}
      </p>
      {hint && (
        <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1.5">{hint}</p>
      )}
    </div>
  );
};

interface StatusBadgeProps {
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
  label: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ tone, label }) => {
  const styles = {
    success:
      'text-[#21845B] dark:text-[#55C99A] bg-[#21845B]/10 dark:bg-[#55C99A]/15',
    warning:
      'text-[#B7791F] dark:text-[#E8B75D] bg-[#B7791F]/10 dark:bg-[#E8B75D]/15',
    danger:
      'text-[#B9314F] dark:text-[#F07891] bg-[#B9314F]/10 dark:bg-[#F07891]/15',
    info: 'text-[#176C89] dark:text-[#48A9C9] bg-[#208AAE]/10 dark:bg-[#48A9C9]/15',
    neutral:
      'text-[#667085] dark:text-[#AAB6C5] bg-slate-100 dark:bg-[#1C2B3D]',
  }[tone];

  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
      ? Clock
      : tone === 'danger'
      ? XCircle
      : Info;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${styles}`}
    >
      <Icon className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
};

interface EmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionLoading?: boolean;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  title,
  description,
  actionLabel,
  onAction,
  actionLoading = false,
}) => (
  <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-8 text-center">
    <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
      {title}
    </h3>
    <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1.5 max-w-md mx-auto">
      {description}
    </p>
    {actionLabel && onAction && (
      <button
        type="button"
        disabled={actionLoading}
        onClick={onAction}
        className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] hover:opacity-95 px-4 py-2 text-xs font-semibold text-white transition-opacity disabled:opacity-50"
      >
        {actionLoading && (
          <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
        )}
        {actionLoading ? 'Traitement en cours...' : actionLabel}
      </button>
    )}
  </div>
);

interface PeriodFilterBarProps {
  value: PeriodFilter;
  onChange: (period: PeriodFilter) => void;
}

const PERIOD_OPTIONS: Array<{ key: PeriodFilter; label: string }> = [
  { key: 'DAY', label: 'Jour' },
  { key: 'WEEK', label: 'Semaine' },
  { key: 'MONTH', label: 'Mois' },
  { key: 'QUARTER', label: 'Trimestre' },
  { key: 'YEAR', label: 'Année' },
  { key: 'CUSTOM', label: 'Période personnalisée' },
];

export const PeriodFilterBar: React.FC<PeriodFilterBarProps> = ({
  value,
  onChange,
}) => (
  <div
    role="group"
    aria-label="Filtre de période"
    className="flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#172A3A] border border-[#E4E7EC] dark:border-[#29384A] overflow-x-auto"
  >
    {PERIOD_OPTIONS.map((opt) => (
      <button
        key={opt.key}
        type="button"
        onClick={() => onChange(opt.key)}
        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
          value === opt.key
            ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
            : 'text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
        }`}
      >
        {opt.label}
      </button>
    ))}
  </div>
);

interface FeedbackBannerProps {
  kind: 'success' | 'error' | 'warning';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss: () => void;
}

export const FeedbackBanner: React.FC<FeedbackBannerProps> = ({
  kind,
  message,
  actionLabel,
  onAction,
  onDismiss,
}) => {
  const toneClass =
    kind === 'success'
      ? 'border-[#21845B]/30 bg-[#21845B]/10 text-[#21845B] dark:border-[#55C99A]/30 dark:bg-[#55C99A]/10 dark:text-[#55C99A]'
      : kind === 'warning'
      ? 'border-[#B7791F]/30 bg-[#B7791F]/10 text-[#B7791F] dark:border-[#E8B75D]/30 dark:bg-[#E8B75D]/10 dark:text-[#E8B75D]'
      : 'border-[#B9314F]/30 bg-[#B9314F]/10 text-[#B9314F] dark:border-[#F07891]/30 dark:bg-[#F07891]/10 dark:text-[#F07891]';

  const Icon = kind === 'success' ? CheckCircle2 : AlertTriangle;

  return (
    <div
      role="status"
      className={`rounded-lg border px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-medium ${toneClass}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="rounded-md border border-current/25 bg-white/70 dark:bg-[#172A3A] px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
          >
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          className="p-1 rounded hover:opacity-75"
          aria-label="Fermer la notification"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  loading?: boolean;
  error?: string | null;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel,
  loading = false,
  error = null,
  destructive = false,
  onConfirm,
  onCancel,
}) => {
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      inFlightRef.current = false;
      setInternalLoading(false);
      setInternalError(null);
    }
  }, [open]);

  const isBusy = Boolean(loading || internalLoading);
  const displayedError = error ?? internalError;

  const handleSafeCancel = () => {
    if (isBusy || inFlightRef.current) return;
    setInternalError(null);
    onCancel();
  };

  const handleConfirmClick = async () => {
    if (isBusy || inFlightRef.current) return;
    inFlightRef.current = true;
    setInternalError(null);
    setInternalLoading(true);
    try {
      await onConfirm();
    } catch (err: unknown) {
      const normalized = normalizeAppError(
        err,
        'L’opération n’a pas pu aboutir. Veuillez réessayer.'
      );
      if (mountedRef.current) {
        setInternalError(normalized.message);
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setInternalLoading(false);
      }
    }
  };

  const { containerRef, titleId, descriptionId } = useModalDialogBehavior({
    open,
    onClose: handleSafeCancel,
    isBusy,
    trapFocus: true,
    initialFocusRef: cancelButtonRef,
    preferSafeInitialFocus: true,
  });

  if (!open) return null;
  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 p-4 focus:outline-none"
    >
      <div className="w-full max-w-md rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 shadow-xl">
        <h2
          id={titleId}
          className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
        >
          {title}
        </h2>
        <p
          id={descriptionId}
          className="mt-2 text-xs text-[#667085] dark:text-[#AAB6C5] leading-relaxed"
        >
          {description}
        </p>
        {displayedError && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3 py-2 text-xs text-[#B9314F] dark:text-[#F07891]"
          >
            {displayedError}
          </div>
        )}
        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            ref={cancelButtonRef}
            type="button"
            data-dialog-safe-initial="true"
            disabled={isBusy}
            onClick={handleSafeCancel}
            className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            type="button"
            data-destructive={destructive ? 'true' : undefined}
            disabled={isBusy}
            onClick={() => void handleConfirmClick()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
          >
            {isBusy && (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
            )}
            {isBusy ? 'En cours...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ModuleLoadingStateProps {
  label?: string;
  rows?: number;
}

export const ModuleLoadingState: React.FC<ModuleLoadingStateProps> = ({
  label = 'Synchronisation du module en cours...',
  rows = 3,
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-3"
  >
    <div className="flex items-center gap-2.5 text-xs text-[#667085] dark:text-[#AAB6C5]">
      <span className="w-3.5 h-3.5 rounded-full border-2 border-[#176C89] dark:border-[#48A9C9] border-t-transparent animate-spin shrink-0" />
      <span>{label}</span>
    </div>
    <div className="space-y-2.5 animate-pulse">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="h-10 rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC]/60 dark:border-[#29384A]/60"
        />
      ))}
    </div>
  </div>
);

interface ModuleErrorStateProps {
  title?: string;
  message: string;
  retrying?: boolean;
  onRetry?: () => void;
}

export const ModuleErrorState: React.FC<ModuleErrorStateProps> = ({
  title = 'Synchronisation interrompue',
  message,
  retrying = false,
  onRetry,
}) => (
  <div
    role="alert"
    className="rounded-xl border border-[#B9314F]/30 bg-[#B9314F]/10 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
  >
    <div className="flex items-start gap-3">
      <AlertTriangle className="w-4 h-4 text-[#B9314F] dark:text-[#F07891] shrink-0 mt-0.5" />
      <div>
        <h3 className="font-display text-xs font-bold text-[#B9314F] dark:text-[#F07891]">
          {title}
        </h3>
        <p className="text-xs text-[#172A3A] dark:text-[#F8FAFC] mt-1 leading-relaxed">
          {message}
        </p>
      </div>
    </div>
    {onRetry && (
      <button
        type="button"
        disabled={retrying}
        onClick={onRetry}
        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#B9314F]/30 bg-white dark:bg-[#172A3A] px-3.5 py-2 text-xs font-semibold text-[#B9314F] dark:text-[#F07891] hover:opacity-90 disabled:opacity-50 shrink-0"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
        {retrying ? 'Nouvelle tentative...' : 'Réessayer'}
      </button>
    )}
  </div>
);

/* ---------- UI Kit Standard Buttons (PDF Pages 1–5) ---------- */
interface NWButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export const NWButton: React.FC<NWButtonProps> = ({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  ...rest
}) => {
  const sizeClass =
    size === 'sm'
      ? 'h-9 px-3.5 text-xs'
      : size === 'lg'
      ? 'h-12 px-5 text-sm'
      : 'h-11 px-4 text-xs';

  const variantClass =
    variant === 'primary'
      ? 'bg-[#172A3A] hover:bg-[#0D2149] dark:bg-[#208AAE] dark:hover:opacity-95 text-white'
      : variant === 'secondary'
      ? 'border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]'
      : variant === 'destructive'
      ? 'bg-[#B9314F] hover:opacity-95 text-white'
      : 'bg-transparent text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-[#1C2B3D]';

  return (
    <button
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-display font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${sizeClass} ${variantClass} ${className}`}
      {...rest}
    >
      {loading && (
        <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
      )}
      {children}
    </button>
  );
};

/* ---------- Hero Balance Card (Oxford / Prussian Blue + Eye Mask Toggle) ---------- */
interface HeroBalanceCardProps {
  eyebrow: string;
  primaryBalance: string;
  secondaryCurrencies?: Array<{ currency: string; formatted: string }>;
  subMetrics: Array<{ label: string; value: string; tone?: 'positive' | 'negative' | 'neutral' }>;
  hideBalances: boolean;
  onToggleHide: () => void;
  rightBadge?: string;
}

export const HeroBalanceCard: React.FC<HeroBalanceCardProps> = ({
  eyebrow,
  primaryBalance,
  secondaryCurrencies = [],
  subMetrics,
  hideBalances,
  onToggleHide,
  rightBadge,
}) => (
  <div className="relative overflow-hidden rounded-2xl bg-[#0D2149] dark:bg-[#172A3A] border border-[#172A3A] dark:border-[#29384A] text-white p-6 sm:p-7">
    <div
      aria-hidden="true"
      className="pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full bg-[#208AAE]/15 blur-2xl"
    />
    <div className="relative flex items-start justify-between gap-4">
      <div>
        <div className="flex items-center gap-2 text-xs text-slate-300">
          <span>{eyebrow}</span>
          {rightBadge && (
            <>
              <span aria-hidden="true" className="text-slate-500">·</span>
              <span className="text-slate-300">{rightBadge}</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-3.5 mt-2">
          <p className="font-display text-3xl sm:text-[38px] font-extrabold tracking-tight tabular-nums leading-none">
            {primaryBalance}
          </p>
          <button
            type="button"
            onClick={onToggleHide}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-white transition-colors"
            title={hideBalances ? 'Afficher les montants' : 'Masquer les montants'}
            aria-label={hideBalances ? 'Afficher les montants' : 'Masquer les montants'}
          >
            {hideBalances ? (
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
                <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
                <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
                <line x1="2" x2="22" y1="2" y2="22" />
              </svg>
            ) : (
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
        </div>
        {secondaryCurrencies.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 mt-2.5 text-xs text-slate-300">
            {secondaryCurrencies.map((sc) => (
              <span key={sc.currency} className="tabular-nums">
                Réserve séparée {sc.currency} : <strong className="text-white font-semibold">{sc.formatted}</strong>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>

    <div className="relative mt-6 pt-5 border-t border-white/12 grid grid-cols-2 sm:grid-cols-4 gap-5">
      {subMetrics.map((m) => (
        <div key={m.label}>
          <p className="text-xs text-slate-300">{m.label}</p>
          <p
            className={`font-display text-base sm:text-lg font-bold tracking-tight tabular-nums mt-1 ${
              m.tone === 'positive'
                ? 'text-[#55C99A]'
                : m.tone === 'negative'
                ? 'text-[#F07891]'
                : 'text-white'
            }`}
          >
            {m.value}
          </p>
        </div>
      ))}
    </div>
  </div>
);

/* ---------- Dual-Bar 6-Month Chart (SVG + CSS, PDF Pages 8, 23, 37) ---------- */
interface DualBarEvolutionChartProps {
  title: string;
  subtitle?: string;
  data: Array<{ month: string; income: number; expense: number }>;
  incomeLabel?: string;
  expenseLabel?: string;
  hideBalances?: boolean;
  formatValue: (n: number) => string;
}

export const DualBarEvolutionChart: React.FC<DualBarEvolutionChartProps> = ({
  title,
  subtitle,
  data,
  incomeLabel = 'Revenus',
  expenseLabel = 'Dépenses',
  hideBalances = false,
  formatValue,
}) => {
  const [hoveredMonth, setHoveredMonth] = React.useState<string | null>(null);
  const maxVal = Math.max(
    1,
    ...data.flatMap((d) => [d.income, d.expense])
  );
  const activePoint = hoveredMonth
    ? data.find((d) => d.month === hoveredMonth) ?? null
    : null;

  return (
    <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            {title}
          </h3>
          {subtitle && (
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-0.5">
              {subtitle}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#667085] dark:text-[#AAB6C5]">
          {activePoint ? (
            <span className="font-medium text-[#172A3A] dark:text-[#F8FAFC] tabular-nums">
              {activePoint.month} ·{' '}
              <span className="text-[#176C89] dark:text-[#48A9C9]">
                +{hideBalances ? '••••••' : formatValue(activePoint.income)}
              </span>{' '}
              /{' '}
              <span className="text-[#B9314F] dark:text-[#F07891]">
                -{hideBalances ? '••••••' : formatValue(activePoint.expense)}
              </span>
            </span>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#208AAE]" />
                {incomeLabel}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#B9314F]/85 dark:bg-[#F07891]" />
                {expenseLabel}
              </span>
            </>
          )}
        </div>
      </div>

      {data.length === 0 ? (
        <div className="h-44 rounded-xl border border-dashed border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-center px-4 text-center">
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
            Aucune opération validée sur les 6 derniers mois pour tracer l’évolution.
          </p>
        </div>
      ) : (
        <div className="relative pt-4">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-4 bottom-7 flex flex-col justify-between"
          >
            <div className="border-b border-dashed border-[#E4E7EC] dark:border-[#29384A]" />
            <div className="border-b border-dashed border-[#E4E7EC] dark:border-[#29384A]" />
            <div className="border-b border-[#E4E7EC] dark:border-[#29384A]" />
          </div>
          <div className="relative grid grid-cols-6 gap-2 sm:gap-4 items-end h-44">
            {data.map((point) => {
              const incH = Math.max(8, Math.round((point.income / maxVal) * 100));
              const expH = Math.max(8, Math.round((point.expense / maxVal) * 100));
              const isHovered = hoveredMonth === point.month;
              return (
                <div
                  key={point.month}
                  onMouseEnter={() => setHoveredMonth(point.month)}
                  onMouseLeave={() => setHoveredMonth(null)}
                  className="flex flex-col items-center h-full justify-end cursor-default"
                >
                  <div className="w-full flex items-end justify-center gap-1.5 h-36">
                    <div
                      className={`w-3.5 sm:w-5 rounded-t-md bg-[#208AAE] transition-all duration-150 ${
                        hoveredMonth && !isHovered ? 'opacity-45' : 'opacity-100'
                      }`}
                      style={{ height: `${incH}%` }}
                      title={`${point.month} · ${incomeLabel} : ${
                        hideBalances ? '••••••' : formatValue(point.income)
                      }`}
                    />
                    <div
                      className={`w-3.5 sm:w-5 rounded-t-md bg-[#B9314F]/85 dark:bg-[#F07891] transition-all duration-150 ${
                        hoveredMonth && !isHovered ? 'opacity-45' : 'opacity-100'
                      }`}
                      style={{ height: `${expH}%` }}
                      title={`${point.month} · ${expenseLabel} : ${
                        hideBalances ? '••••••' : formatValue(point.expense)
                      }`}
                    />
                  </div>
                  <span
                    className={`text-xs mt-2 transition-colors ${
                      isHovered
                        ? 'font-semibold text-[#172A3A] dark:text-[#F8FAFC]'
                        : 'font-medium text-[#667085] dark:text-[#AAB6C5]'
                    }`}
                  >
                    {point.month}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

/* ---------- SVG Donut Chart (Analyse des dépenses, PDF Page 39) ---------- */
interface DonutSlice {
  label: string;
  value: number;
  color: string;
}

export const ExpenseDonutChart: React.FC<{
  title: string;
  slices: DonutSlice[];
  hideBalances?: boolean;
  formatValue: (n: number) => string;
}> = ({ title, slices, hideBalances = false, formatValue }) => {
  const total = Math.max(
    1,
    slices.reduce((sum, s) => sum + s.value, 0)
  );
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let offsetAcc = 0;

  return (
    <div className="rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 sm:p-6">
      <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC] mb-4">
        {title}
      </h3>
      <div className="flex flex-col sm:flex-row items-center gap-6">
        <div className="relative w-36 h-36 shrink-0 flex items-center justify-center">
          <svg viewBox="0 0 140 140" className="w-full h-full -rotate-90">
            <circle
              cx="70"
              cy="70"
              r={radius}
              fill="none"
              stroke="currentColor"
              className="text-[#E4E7EC] dark:text-[#29384A]"
              strokeWidth="16"
            />
            {slices.map((slice) => {
              const frac = slice.value / total;
              const dash = frac * circumference;
              const dashOffset = -offsetAcc;
              offsetAcc += dash;
              return (
                <circle
                  key={slice.label}
                  cx="70"
                  cy="70"
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth="16"
                  strokeDasharray={`${dash} ${circumference - dash}`}
                  strokeDashoffset={dashOffset}
                />
              );
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-[10px] text-[#667085] dark:text-[#AAB6C5]">Total</span>
            <span className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC] tabular-nums">
              {hideBalances ? '••••••' : formatValue(total)}
            </span>
          </div>
        </div>

        <div className="flex-1 w-full space-y-2.5">
          {slices.map((s) => {
            const pct = Math.round((s.value / total) * 100);
            return (
              <div key={s.label} className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="truncate text-[#172A3A] dark:text-[#F8FAFC]">{s.label}</span>
                </div>
                <span className="tabular-nums font-semibold text-[#667085] dark:text-[#AAB6C5] shrink-0">
                  {pct}% · {hideBalances ? '••••••' : formatValue(s.value)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/* ---------- SVG Treasury Forecast Line Chart & Delay Simulator (PDF Page 40) ---------- */
export const TreasuryForecastChart: React.FC<{
  baseTreasury: number;
  receivables: number;
  supplierDebts: number;
  delayTwoWeeks: boolean;
  onToggleDelay: (v: boolean) => void;
  hideBalances?: boolean;
  formatValue: (n: number) => string;
}> = ({
  baseTreasury,
  receivables,
  supplierDebts,
  delayTwoWeeks,
  onToggleDelay,
  hideBalances = false,
  formatValue,
}) => {
  const points = delayTwoWeeks
    ? [
        { label: 'Actuel', value: baseTreasury },
        { label: 'Sem. 1', value: baseTreasury - Math.round(supplierDebts * 0.6) },
        { label: 'Sem. 2', value: baseTreasury - supplierDebts },
        { label: 'Sem. 3', value: baseTreasury - supplierDebts + Math.round(receivables * 0.5) },
        { label: 'Sem. 4', value: baseTreasury - supplierDebts + receivables },
      ]
    : [
        { label: 'Actuel', value: baseTreasury },
        { label: 'Sem. 1', value: baseTreasury + Math.round(receivables * 0.4) - Math.round(supplierDebts * 0.5) },
        { label: 'Sem. 2', value: baseTreasury + Math.round(receivables * 0.8) - supplierDebts },
        { label: 'Sem. 3', value: baseTreasury + receivables - supplierDebts },
        { label: 'Sem. 4', value: baseTreasury + receivables - supplierDebts },
      ];

  const minVal = Math.min(...points.map((p) => p.value), 0);
  const maxVal = Math.max(...points.map((p) => p.value), 1);
  const range = Math.max(1, maxVal - minVal);

  const svgCoords = points.map((p, idx) => {
    const x = 24 + (idx * 352) / (points.length - 1);
    const y = 110 - ((p.value - minVal) / range) * 86;
    return { ...p, x, y };
  });

  const polylinePoints = svgCoords.map((c) => `${c.x},${c.y}`).join(' ');

  return (
    <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC]">
            Projection de trésorerie à 4 semaines (Semaine 1–4)
          </h3>
          <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
            Simulateur de tension de trésorerie (données indicatives non garanties).
          </p>
        </div>

        <label className="inline-flex items-center gap-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={delayTwoWeeks}
            onChange={(e) => onToggleDelay(e.target.checked)}
            className="rounded border-[#E4E7EC] text-[#176C89] focus:ring-[#208AAE]"
          />
          <span className="font-medium text-[#172A3A] dark:text-[#F8FAFC]">
            Simuler un retard client de 2 semaines
          </span>
        </label>
      </div>

      <div className="rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] p-4 border border-[#E4E7EC] dark:border-[#29384A]">
        <svg viewBox="0 0 400 135" className="w-full h-36 overflow-visible">
          <line x1="20" y1="115" x2="380" y2="115" stroke="currentColor" className="text-[#E4E7EC] dark:text-[#29384A]" strokeWidth="1" />
          <polyline
            fill="none"
            stroke={delayTwoWeeks ? '#B7791F' : '#208AAE'}
            strokeWidth="2.5"
            points={polylinePoints}
          />
          {svgCoords.map((c) => (
            <g key={c.label}>
              <circle
                cx={c.x}
                cy={c.y}
                r="4"
                fill={delayTwoWeeks ? '#B7791F' : '#208AAE'}
              />
              <text
                x={c.x}
                y="130"
                textAnchor="middle"
                className="fill-[#667085] dark:fill-[#AAB6C5] text-[10px]"
              >
                {c.label}
              </text>
            </g>
          ))}
        </svg>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
          {points.map((p) => (
            <div key={p.label} className="text-xs">
              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">{p.label}</p>
              <p className="font-display font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                {hideBalances ? '••••••' : formatValue(p.value)}
              </p>
            </div>
          ))}
        </div>
      </div>

      {delayTwoWeeks && (
        <div className="rounded-lg border border-[#B7791F]/30 bg-[#B7791F]/10 px-4 py-2.5 text-xs text-[#B7791F] dark:text-[#E8B75D]">
          Scénario simulé : si vos clients règlent avec 2 semaines de retard, les décaissements fournisseurs pèsent sur les semaines 1 et 2 avant le rebond en semaine 3–4.
        </div>
      )}
    </div>
  );
};
